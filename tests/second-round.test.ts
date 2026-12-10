// Ensure regression tests run against the isolated in-memory store, never mutating live SQL Server
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import {
  classifySecondRoundResult,
  computeFirstRoundDashboardStats,
  resolveExplicitAcademicYear,
  splitStudentGradesByRound,
} from '../src/gradesHelper.js';
import { store } from '../src/store.js';

let server: http.Server;
let baseUrl = '';

async function request(
  urlPath: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: BodyInit | null;
    cookie?: string;
  } = {}
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) headers.Cookie = options.cookie;

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ?? undefined,
    redirect: 'manual',
  });

  const setCookie = res.headers.getSetCookie?.()[0];
  const cookiePair = setCookie ? setCookie.split(';')[0] : options.cookie;
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text, cookie: cookiePair };
}

async function loginAs(email: string, password: string): Promise<string> {
  const form = new URLSearchParams({ Email: email, Password: password });
  const res = await request('/Account/Login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  assert.equal(res.status, 302, `Expected 302 login redirect for ${email}`);
  assert.ok(res.cookie, 'Expected session cookie on login');
  return res.cookie!;
}

async function buildExcelBuffer(rows: Array<[string, string, number | string]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Grades');
  ws.addRow(['Code', 'Subject', 'Score']);
  for (const r of rows) {
    ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

async function uploadExcelForm(
  cookie: string,
  opts: { round: number; yearSelect: string; yearCustom?: string; buffer: Buffer; filename?: string }
) {
  const form = new FormData();
  form.append('round', String(opts.round));
  form.append('YearSelect', opts.yearSelect);
  if (opts.yearCustom !== undefined) {
    form.append('YearCustom', opts.yearCustom);
  }
  const blob = new Blob([opts.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  form.append('file', blob, opts.filename ?? 'grades.xlsx');

  const res = await fetch(`${baseUrl}/Import/ImportGrades`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form,
    redirect: 'manual',
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text };
}

describe('Second Round Exam Results Regression Suite', () => {
  before(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Authorization & session handling blocks unauthenticated and student access to Admin/Import/Publish', async () => {
    // Unauthenticated redirects to login
    const anonAdmin = await request('/Admin/Dashboard');
    assert.equal(anonAdmin.status, 302);
    assert.ok(anonAdmin.headers.get('location')?.includes('/Account/Login'));

    const anonStudent = await request('/Student/Grades');
    assert.equal(anonStudent.status, 302);
    assert.ok(anonStudent.headers.get('location')?.includes('/Account/Login'));

    // Student cannot access Admin, Import, or Publish endpoints
    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    for (const protectedPath of [
      '/Admin/Dashboard',
      '/Admin/AddStudentGrade',
      '/Admin/AllStudentsGrades',
      '/Import',
    ]) {
      const r = await request(protectedPath, { cookie: studentCookie });
      assert.equal(r.status, 302);
      assert.ok(r.headers.get('location')?.includes('/Account/AccessDenied'));
    }

    const stuPublish = await request('/Admin/PublishRoundTwoBulk', {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ gradeId: '1', YearSelect: '2026' }).toString(),
    });
    assert.equal(stuPublish.status, 302);
    assert.ok(stuPublish.headers.get('location')?.includes('/Account/AccessDenied'));
  });

  it('2. Existing data preservation & First Round compatibility', () => {
    const firstRoundExisting = store.studentSubjectGrades.filter((g) => g.round === 1);
    assert.ok(firstRoundExisting.length >= 5);
    assert.ok(firstRoundExisting.every((g) => g.isPublished === true));

    const subjForGrade1 = store.subjects.find((s) => s.gradeId === 1)!;
    assert.ok(subjForGrade1);

    // Second round helper classification checks
    assert.equal(classifySecondRoundResult(90, 50, 100).label, 'ممتاز');
    assert.equal(classifySecondRoundResult(78, 50, 100).label, 'جيد جداً');
    assert.equal(classifySecondRoundResult(65, 50, 100).label, 'جيد');
    assert.equal(classifySecondRoundResult(52, 50, 100).label, 'مقبول');
    assert.equal(classifySecondRoundResult(30, 50, 100).label, 'دور ثانٍ / راسب');
    assert.equal(resolveExplicitAcademicYear('', ''), null);
    assert.equal(resolveExplicitAcademicYear('__custom__', '2025'), 2025);
    assert.equal(resolveExplicitAcademicYear('0', ''), 0);
  });

  it('3. Dashboard and First Round calculations remain completely independent of Second Round results', async () => {
    // Student 2 initially has 4 published Round 1 grades (88, 92, 76, 42 -> avg 74.5, passed 3)
    // and 1 unpublished Round 2 grade (68).
    const allForStu2 = store.studentSubjectGrades
      .filter((g) => g.studentId === 2)
      .map((g) => store.hydrateGradeRecord(g));

    const statsBefore = computeFirstRoundDashboardStats(allForStu2);
    assert.equal(statsBefore.firstRoundGrades.length, 4);
    assert.equal(statsBefore.passedCount, 3);
    assert.equal(statsBefore.failedCount, 1);
    assert.equal(statsBefore.avgScore, 74.5);

    const { firstRoundGrades, publishedSecondRoundGrades } = splitStudentGradesByRound(allForStu2);
    assert.equal(firstRoundGrades.length, 4);
    assert.equal(publishedSecondRoundGrades.length, 0);

    // When Round 2 is unpublished, student grades page must NOT show نتيجة الدور الثاني
    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    const gradesPageBefore = await request('/Student/Grades', { cookie: studentCookie });
    assert.equal(gradesPageBefore.status, 200);
    assert.ok(!gradesPageBefore.body.includes('نتيجة الدور الثاني'));
    assert.ok(gradesPageBefore.body.includes('74.5%'));
  });

  it('4. Validation rejects missing Academic Year, student-subject grade mismatch, and duplicates across Add and Edit', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const stuGrade1 = store.users.find((u) => u.id === 2)!; // gradeId = 1
    const subjGrade1 = store.subjects.find((s) => s.gradeId === 1)!;
    const subjGrade3 = store.subjects.find((s) => s.gradeId === 3)!;
    assert.ok(stuGrade1 && subjGrade1 && subjGrade3);

    // Reject missing explicit year
    const missingYearRes = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: String(stuGrade1.id),
        SubjectId: String(subjGrade1.id),
        Score: '70',
        Round: '2',
        YearSelect: '',
        YearCustom: '',
      }).toString(),
    });
    assert.equal(missingYearRes.status, 400);
    assert.ok(missingYearRes.body.includes('تحديد السنة الدراسية'));

    // Reject subject from a different grade
    const mismatchRes = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: String(stuGrade1.id),
        SubjectId: String(subjGrade3.id),
        Score: '70',
        Round: '2',
        YearSelect: '__custom__',
        YearCustom: '2025',
      }).toString(),
    });
    assert.equal(mismatchRes.status, 400);
    assert.ok(mismatchRes.body.includes('لا تنتمي إلى الفرقة'));

    // Reject duplicate (StudentId, SubjectId, GradeId, Year, Round) on Add
    const existingR1 = store.studentSubjectGrades.find((g) => g.studentId === 2 && g.round === 1)!;
    const dupAddRes = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: String(existingR1.studentId),
        SubjectId: String(existingR1.subjectId),
        Score: '75',
        Round: '1',
        YearSelect: '__custom__',
        YearCustom: String(existingR1.year),
      }).toString(),
    });
    assert.equal(dupAddRes.status, 400);
    assert.ok(dupAddRes.body.includes('يوجد سجل مسجل بالفعل'));

    // Insert a valid new Second Round record -> must default to IsPublished = false
    const freeSubject = store.subjects.find(
      (s) =>
        s.gradeId === 1 &&
        !store.studentSubjectGrades.some(
          (g) => g.studentId === 2 && g.subjectId === s.id && g.year === 2025 && g.round === 2
        )
    )!;
    const beforeCount = store.studentSubjectGrades.length;
    const validR2Add = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: '2',
        SubjectId: String(freeSubject.id),
        Score: '86',
        Round: '2',
        YearSelect: '__custom__',
        YearCustom: '2025',
      }).toString(),
    });
    assert.equal(validR2Add.status, 302);
    assert.equal(store.studentSubjectGrades.length, beforeCount + 1);
    const createdR2 = store.studentSubjectGrades[store.studentSubjectGrades.length - 1];
    assert.equal(createdR2.round, 2);
    assert.equal(createdR2.year, 2025);
    assert.equal(createdR2.isPublished, false);

    // Edit validation: cannot edit into duplicate key, can update Year/Round/Score/IsPublished
    const anotherR2 = store.studentSubjectGrades.find((g) => g.studentId === 2 && g.round === 2 && g.id !== createdR2.id)!;
    const dupEditRes = await request('/Grades/EditStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Id: String(createdR2.id),
        StudentId: String(anotherR2.studentId),
        SubjectId: String(anotherR2.subjectId),
        Score: '80',
        Round: String(anotherR2.round),
        YearSelect: '__custom__',
        YearCustom: String(anotherR2.year),
        IsPublished: 'false',
      }).toString(),
    });
    assert.equal(dupEditRes.status, 400);
    assert.ok(dupEditRes.body.includes('يوجد سجل آخر مطابق'));

    const validEditRes = await request('/Grades/EditStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Id: String(createdR2.id),
        StudentId: String(createdR2.studentId),
        SubjectId: String(createdR2.subjectId),
        Score: '89',
        Round: '2',
        YearSelect: '__custom__',
        YearCustom: '2025',
        IsPublished: 'false',
      }).toString(),
    });
    assert.equal(validEditRes.status, 302);
    assert.equal(createdR2.score, 89);
  });

  it('5. Excel import upserts same-round records without affecting the other round and rejects in-file duplicates', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const existingR1 = store.studentSubjectGrades.find((g) => g.studentId === 2 && g.round === 1)!;
    const subj1 = store.subjects.find((s) => s.id === existingR1.subjectId)!;
    const r1ScoreBefore = existingR1.score;

    // Duplicate inside Excel file must be blocked
    const dupBuf = await buildExcelBuffer([
      ['741', subj1.name, 77],
      ['741', subj1.name, 82],
    ]);
    const dupPreview = await uploadExcelForm(adminCookie, {
      round: 2,
      yearSelect: '__custom__',
      yearCustom: String(existingR1.year),
      buffer: dupBuf,
    });
    assert.equal(dupPreview.status, 200);
    assert.ok(dupPreview.body.includes('تكرار مكرر داخل الملف'));
    assert.ok(!dupPreview.body.includes('/Import/ConfirmImport'));

    // Round 2 import inserts a Round 2 record at same (student, subject, year) without altering Round 1
    const r2InsertBuf = await buildExcelBuffer([['741', subj1.name, 79]]);
    const preview1 = await uploadExcelForm(adminCookie, {
      round: 2,
      yearSelect: '__custom__',
      yearCustom: String(existingR1.year),
      buffer: r2InsertBuf,
    });
    assert.equal(preview1.status, 200);
    assert.ok(preview1.body.includes('إضافة جديدة'));
    assert.ok(preview1.body.includes('/Import/ConfirmImport'));

    const confirm1 = await request('/Import/ConfirmImport', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(confirm1.status, 302);
    assert.equal(existingR1.score, r1ScoreBefore, 'Round 1 score must remain untouched');

    const insertedR2 = store.studentSubjectGrades.find(
      (g) =>
        g.studentId === 2 &&
        g.subjectId === subj1.id &&
        g.year === existingR1.year &&
        g.round === 2
    );
    assert.ok(insertedR2);
    assert.equal(insertedR2!.score, 79);
    assert.equal(insertedR2!.isPublished, false);

    // Second Round 2 import with updated score updates ONLY Round 2 record, Round 1 untouched
    const r2UpdateBuf = await buildExcelBuffer([['741', subj1.name, 84]]);
    const preview2 = await uploadExcelForm(adminCookie, {
      round: 2,
      yearSelect: '__custom__',
      yearCustom: String(existingR1.year),
      buffer: r2UpdateBuf,
    });
    assert.equal(preview2.status, 200);
    assert.ok(preview2.body.includes('تحديث نفس الدور'));

    const confirm2 = await request('/Import/ConfirmImport', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(confirm2.status, 302);
    assert.equal(insertedR2!.score, 84);
    assert.equal(existingR1.score, r1ScoreBefore, 'Round 1 score must still be untouched');
  });

  it('6. Publication controls (individual & bulk) reveal Second Round section on Student/Grades while preserving Dashboard isolation', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const studentCookie = await loginAs('student@seminary.edu', 'student123');

    // Dashboard average before publish
    const dashBefore = await request('/Student/Dashboard', { cookie: studentCookie });
    assert.equal(dashBefore.status, 200);
    assert.ok(dashBefore.body.includes('74.5'));

    // Bulk publish Round 2 for Grade 1, Year 2025
    const bulkRes = await request('/Admin/PublishRoundTwoBulk', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        gradeId: '1',
        YearSelect: '__custom__',
        YearCustom: '2025',
      }).toString(),
    });
    assert.equal(bulkRes.status, 302);

    // Now Student/Grades displays نتيجة الدور الثاني with score, percentage, and classification
    const gradesAfter = await request('/Student/Grades', { cookie: studentCookie });
    assert.equal(gradesAfter.status, 200);
    assert.ok(gradesAfter.body.includes('نتيجة الدور الثاني'));
    assert.ok(gradesAfter.body.includes('89 / 100'));
    assert.ok(gradesAfter.body.includes('89%'));
    assert.ok(gradesAfter.body.includes('ممتاز'));
    // First round general average remains 74.5%
    assert.ok(gradesAfter.body.includes('74.5%'));

    // Dashboard First Round stats remain completely isolated
    const dashAfter = await request('/Student/Dashboard', { cookie: studentCookie });
    assert.equal(dashAfter.status, 200);
    assert.ok(dashAfter.body.includes('74.5'));
  });
});

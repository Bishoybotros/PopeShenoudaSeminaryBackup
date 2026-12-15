// Ensure tests run against the isolated in-memory store, never mutating live SQL Server
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import {
  buildStudentYearHistory,
  formatAcademicYearLabel,
  resolveExplicitAcademicYear,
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
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    headers: res.headers,
    body: buf.toString('utf8'),
    buffer: buf,
    cookie: cookiePair,
  };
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

describe('Academic Year History & Multi-Year Grades Management', () => {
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
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('1. Formats academic years cleanly, parses YYYY/YYYY+1 and Arabic digits, and never defaults implicitly', () => {
    assert.equal(formatAcademicYearLabel(2025), '2025/2026');
    assert.equal(formatAcademicYearLabel(2026), '2026/2027');
    assert.equal(formatAcademicYearLabel(2024), '2024/2025');
    assert.equal(formatAcademicYearLabel(0), '2025/2026');
    assert.ok(!formatAcademicYearLabel(0).includes('غير محدد'));
    assert.equal(formatAcademicYearLabel(null), '—');

    assert.equal(resolveExplicitAcademicYear('2025/2026', ''), 2025);
    assert.equal(resolveExplicitAcademicYear('__custom__', '٢٠٢٥/٢٠٢٦'), 2025);
    assert.equal(resolveExplicitAcademicYear('0', ''), 0);
    assert.equal(resolveExplicitAcademicYear('', ''), null);
    assert.equal(resolveExplicitAcademicYear('__custom__', ''), null);
  });

  it('2. Existing seeded cohort is reconciled to Year = 2025 (2025/2026) and SQL migration script is dry-run & reversible', async () => {
    assert.ok(store.studentSubjectGrades.length > 0);
    for (const g of store.studentSubjectGrades) {
      assert.equal(g.year, 2025, `Existing grade id=${g.id} must belong to 2025 (2025/2026)`);
    }

    const sqlPath = path.join(
      process.cwd(),
      'scripts',
      'migrations',
      '002_academic_year_reconciliation.sql'
    );
    const sqlText = await fs.readFile(sqlPath, 'utf8');
    assert.ok(sqlText.includes('DECLARE @ConfirmExecute BIT = 0'), 'SQL migration must default to dry-run');
    assert.ok(sqlText.includes('DECLARE @ExecuteRollback BIT = 0'), 'SQL rollback must exist and stay guarded');
    assert.ok(sqlText.includes('StudentSubjectGrades_YearBackup_2025_2026'), 'SQL migration must create a backup table');
    assert.ok(sqlText.includes('GROUP BY ISNULL([Year], -1)'), 'SQL migration must audit current Year distribution');
    assert.ok(sqlText.includes('IX_StudentSubjectGrades_Student_Year_Grade'), 'SQL migration must include composite multi-year index');
  });

  it('3. Preserves historical GradeId across promotion and isolates Student Grades & Dashboard per selected year', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const studentCookie = await loginAs('student@seminary.edu', 'student123');

    // Promote Student 2 from Grade 1 to Grade 2
    const stu2 = store.users.find((u) => u.id === 2)!;
    const origStuGradeId = stu2.gradeId;
    const promoteRes = await request('/Students/Edit', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Id: String(stu2.id),
        FullName: stu2.fullName,
        Code: stu2.code,
        NationalId: stu2.nationalId,
        Email: stu2.email,
        RoleId: String(stu2.roleId),
        GradeId: '2',
      }).toString(),
    });
    assert.equal(promoteRes.status, 302);
    assert.equal(store.users.find((u) => u.id === 2)!.gradeId, 2);

    // Existing 2025 records must still carry historical gradeId = 1
    const stu2Year2025Records = store.studentSubjectGrades.filter(
      (g) => g.studentId === 2 && g.year === 2025
    );
    assert.ok(stu2Year2025Records.length >= 4);
    for (const r of stu2Year2025Records) {
      assert.equal(r.gradeId, 1, 'Historical 2025 records must keep GradeId=1 after student promotion');
    }

    // Add 2026 (2026/2027) Grade 2 subjects for Student 2:
    // two published Round 1 records (90 passed, 40 failed) + one unpublished Round 2 record (75)
    const grade2Subjects = store.subjects.filter((s) => s.gradeId === 2);
    assert.ok(grade2Subjects.length >= 2, 'Expected at least 2 Grade 2 subjects in seed');
    const g2Sub1 = grade2Subjects[0];
    const g2Sub2 = grade2Subjects[1];

    const add2026Pass = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: '2',
        GradeId: '2',
        SubjectId: String(g2Sub1.id),
        Score: '90',
        Round: '1',
        YearSelect: '__custom__',
        YearCustom: '2026/2027',
        IsPublished: 'true',
      }).toString(),
    });
    assert.equal(add2026Pass.status, 302);

    const add2026Fail = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: '2',
        GradeId: '2',
        SubjectId: String(g2Sub2.id),
        Score: '40',
        Round: '1',
        YearSelect: '__custom__',
        YearCustom: '2026',
        IsPublished: 'true',
      }).toString(),
    });
    assert.equal(add2026Fail.status, 302);

    const add2026R2Unpub = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: '2',
        GradeId: '2',
        SubjectId: String(g2Sub2.id),
        Score: '75',
        Round: '2',
        YearSelect: '__custom__',
        YearCustom: '2026',
        IsPublished: 'false',
      }).toString(),
    });
    assert.equal(add2026R2Unpub.status, 302);

    // Default /Student/Grades loads latest year (2026 -> 2026/2027, historical level الثانية)
    // and hides unpublished Round 2
    const gradesDefault = await request('/Student/Grades', { cookie: studentCookie });
    assert.equal(gradesDefault.status, 200);
    assert.ok(gradesDefault.body.includes('2026/2027'));
    assert.ok(gradesDefault.body.includes('2025/2026'));
    assert.ok(gradesDefault.body.includes('id="historicalLevelBadge"'));
    assert.ok(gradesDefault.body.includes('الثانية'));
    assert.ok(gradesDefault.body.includes('id="overallPassedSubjects" style="color:#16803c">1<'));
    assert.ok(gradesDefault.body.includes('id="overallFailedSubjects" style="color:#dc2626">1<'));
    assert.ok(!gradesDefault.body.includes('نتيجة الدور الثاني'));

    // Switching to ?year=2025 shows 2025/2026 with historical level الأولى (NOT الثانية!)
    const grades2025 = await request('/Student/Grades?year=2025', { cookie: studentCookie });
    assert.equal(grades2025.status, 200);
    assert.ok(grades2025.body.includes('2025/2026'));
    assert.ok(grades2025.body.includes('id="historicalLevelBadge"'));
    assert.ok(grades2025.body.includes('الأولى'));
    assert.ok(grades2025.body.includes('id="overallPassedSubjects" style="color:#16803c">3<'));
    assert.ok(grades2025.body.includes('id="overallFailedSubjects" style="color:#dc2626">1<'));
    assert.ok(grades2025.body.includes('74.5%'));
    // Must not bleed Grade 2 2026 subject scores into 2025 view
    assert.ok(!grades2025.body.includes('90 / 100'));

    // Student Dashboard also switches year accurately
    const dash2025 = await request('/Student/Dashboard?year=2025', { cookie: studentCookie });
    assert.equal(dash2025.status, 200);
    assert.ok(dash2025.body.includes('2025/2026'));
    assert.ok(dash2025.body.includes('74.5'));
    assert.ok(dash2025.body.includes('id="dashPassedSubjectsCount">3<'));

    const dash2026 = await request('/Student/Dashboard?year=2026', { cookie: studentCookie });
    assert.equal(dash2026.status, 200);
    assert.ok(dash2026.body.includes('2026/2027'));
    assert.ok(dash2026.body.includes('id="dashPassedSubjectsCount">1<'));
    assert.ok(dash2026.body.includes('id="dashFailedSubjectsCount" style="color:#dc2626;">1<'));

    // Round 2 validation rejects mismatched historical gradeId vs Round 1 in same year
    const r2MismatchRes = await request('/Admin/AddStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        StudentId: '2',
        GradeId: '1',
        SubjectId: String(g2Sub1.id),
        Score: '80',
        Round: '2',
        YearSelect: '__custom__',
        YearCustom: '2026',
      }).toString(),
    });
    assert.equal(r2MismatchRes.status, 400);

    // Verify Admin can edit a historical 2025 Grade 1 record of promoted Grade 2 student
    const stu2R1Id1 = store.studentSubjectGrades.find(
      (g) => g.studentId === 2 && g.year === 2025 && g.gradeId === 1 && g.round === 1
    )!;
    const origScore = stu2R1Id1.score;
    const editHistoricalRes = await request('/Grades/EditStudentGrade', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Id: String(stu2R1Id1.id),
        StudentId: '2',
        // Deliberately omit GradeId to confirm server preserves existing historical GradeId=1!
        SubjectId: String(stu2R1Id1.subjectId),
        Score: String(origScore),
        Round: '1',
        YearSelect: '2025',
        YearCustom: '',
        IsPublished: 'true',
      }).toString(),
    });
    assert.equal(editHistoricalRes.status, 302);
    assert.equal(
      store.studentSubjectGrades.find((g) => g.id === stu2R1Id1.id)!.gradeId,
      1,
      'Editing historical grade after promotion must preserve historical GradeId=1'
    );

    // Admin multi-mode filtering: Specific Student view + year navigation
    const adminStudentView = await request(
      '/Admin/AllStudentsGrades?viewMode=student&studentId=2&year=2025',
      { cookie: adminCookie }
    );
    assert.equal(adminStudentView.status, 200);
    assert.ok(adminStudentView.body.includes('id="selectedStudentHistoryCard"'));
    assert.ok(adminStudentView.body.includes('2025/2026'));
    assert.ok(adminStudentView.body.includes('2026/2027'));
    assert.ok(adminStudentView.body.includes('الأولى'));

    // Admin multi-mode filtering: By Level + Year + Subject + Round + Published + ScoreBand
    const adminCombinedFilter = await request(
      `/Admin/AllStudentsGrades?viewMode=byLevel&year=2026&gradeId=2&subjectId=${g2Sub1.id}&round=1&published=published&scoreBand=passed`,
      { cookie: adminCookie }
    );
    assert.equal(adminCombinedFilter.status, 200);
    assert.ok(adminCombinedFilter.body.includes(g2Sub1.name));
    assert.ok(adminCombinedFilter.body.includes('2026/2027'));
    assert.ok(!adminCombinedFilter.body.includes('2025/2026</strong>'));

    // Security check on /Admin/ExportGrades (anonymous -> /Account/Login, student -> /Account/AccessDenied)
    const anonExport = await request('/Admin/ExportGrades?year=2025');
    assert.equal(anonExport.status, 302);
    assert.ok((anonExport.headers.get('location') ?? '').includes('/Account/Login'));
    const stuExport = await request('/Admin/ExportGrades?year=2025', { cookie: studentCookie });
    assert.equal(stuExport.status, 302);
    assert.ok((stuExport.headers.get('location') ?? '').includes('/Account/AccessDenied'));

    // Admin Excel export strictly matches active filters and includes historical academic level & 2025/2026 label
    const export2025Res = await request(
      '/Admin/ExportGrades?studentId=2&year=2025&round=1',
      { cookie: adminCookie }
    );
    assert.equal(export2025Res.status, 200);
    assert.equal(
      export2025Res.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(export2025Res.buffer as any);
    const ws = wb.getWorksheet('Grades');
    assert.ok(ws, 'Exported workbook must have Grades worksheet');
    assert.equal(ws!.getRow(1).getCell(1).value, 'كود الطالب');
    assert.equal(ws!.getRow(1).getCell(3).value, 'السنة الدراسية');
    assert.equal(ws!.getRow(1).getCell(4).value, 'الفرقة الدراسية (التاريخية)');
    assert.equal(ws!.getRow(1).getCell(11).value, 'حالة النشر');
    assert.equal(ws!.rowCount, 5, 'Header + 4 Round 1 subjects for Student 2 in 2025');

    for (let r = 2; r <= ws!.rowCount; r++) {
      const row = ws!.getRow(r);
      assert.equal(row.getCell(1).value, stu2.code);
      assert.equal(row.getCell(3).value, '2025/2026');
      assert.equal(row.getCell(4).value, 'الأولى');
      assert.equal(row.getCell(6).value, 'الدور الأول');
      assert.equal(row.getCell(11).value, 'منشور');
    }

    // Cleanup synthetic 2026 records and restore student 2 original gradeId
    store.studentSubjectGrades = store.studentSubjectGrades.filter((g) => g.year === 2025);
    stu2.gradeId = origStuGradeId;
  });

  it('4. Flags missing historical GradeId transparently rather than guessing', async () => {
    const history = buildStudentYearHistory([
      {
        id: 500,
        studentId: 2,
        subjectId: 1,
        gradeId: 0,
        score: 80,
        round: 1,
        year: 2023,
        isPublished: true,
        grade: null,
      },
    ]);
    assert.equal(history.length, 1);
    assert.equal(history[0].year, 2023);
    assert.equal(history[0].label, '2023/2024');
    assert.equal(history[0].hasMissingGradeId, true);
    assert.equal(history[0].historicalLevelLabel, 'غير محددة (بيانات تاريخية ناقصة)');

    // Legacy Year = 0 records must map to 2025 (2025/2026), never "غير محدد"
    const legacyZeroHistory = buildStudentYearHistory([
      {
        id: 501,
        studentId: 2,
        subjectId: 1,
        gradeId: 1,
        score: 85,
        round: 1,
        year: 0,
        isPublished: true,
        grade: { id: 1, name: 'الأولى' },
      },
    ]);
    assert.equal(legacyZeroHistory.length, 1);
    assert.equal(legacyZeroHistory[0].year, 2025);
    assert.equal(legacyZeroHistory[0].label, '2025/2026');
    assert.ok(!legacyZeroHistory[0].label.includes('غير محدد'));
  });
});

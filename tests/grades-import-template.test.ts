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
  DEFAULT_TEMPLATE_YEAR_LABEL,
  GRADE_TEMPLATE_HEADERS,
} from '../src/gradesImportHelper.js';
import { repo } from '../src/repo.js';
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

async function requestBinary(urlPath: string, cookie?: string) {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: 'GET',
    headers,
    redirect: 'manual',
  });
  const arr = await res.arrayBuffer();
  return {
    status: res.status,
    headers: res.headers,
    buffer: Buffer.from(arr),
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

async function uploadExcelFile(
  cookie: string,
  buffer: Buffer,
  opts: { round?: string; yearSelect?: string; yearCustom?: string; filename?: string } = {}
) {
  const form = new FormData();
  if (opts.round !== undefined) form.append('round', opts.round);
  if (opts.yearSelect !== undefined) form.append('YearSelect', opts.yearSelect);
  if (opts.yearCustom !== undefined) form.append('YearCustom', opts.yearCustom);

  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  form.append('file', blob, opts.filename ?? 'grades-import-template.xlsx');

  const res = await fetch(`${baseUrl}/Import/ImportGrades`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form,
    redirect: 'manual',
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text };
}

describe('Dynamic Excel Grades Import Template & Compatibility Suite', () => {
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

  it('1. Enforces Admin-only access on /Import/Template and displays download button & DB level notices on /Import', async () => {
    const anon = await request('/Import/Template');
    assert.equal(anon.status, 302);
    assert.ok(anon.headers.get('location')?.includes('/Account/Login'));

    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    const stuRes = await request('/Import/Template', { cookie: studentCookie });
    assert.equal(stuRes.status, 302);
    assert.ok(stuRes.headers.get('location')?.includes('/Account/AccessDenied'));

    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const importPage = await request('/Import', { cookie: adminCookie });
    assert.equal(importPage.status, 200);
    assert.ok(importPage.body.includes('تحميل نموذج Excel للدرجات'));
    assert.ok(importPage.body.includes('/Import/Template'));
    assert.ok(!importPage.body.includes('class="template-banner"'));

    // Real seeded DB has students in Grade 1 & Grade 3, and reports missing students/subjects for Grade 2, 4, Graduates without inventing data
    const dataset = await repo.getGradesImportTemplateData();
    assert.ok(dataset.coverage.find((c) => c.gradeId === 1)?.representativeStudent?.fullName === 'جورج ميخائيل');
    assert.ok(dataset.coverage.find((c) => c.gradeId === 3)?.representativeStudent?.fullName === 'مرقس عاطف');
    assert.ok(dataset.notices.some((n) => n.includes('لا يوجد طلاب مسجلون حالياً')));
  });

  it('2. Generates dynamic .xlsx workbook from actual DB records with Grades Template + Instructions sheets, cell protection & validations', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const gradesSnapshotBefore = JSON.stringify(store.studentSubjectGrades);

    const dl = await requestBinary('/Import/Template', adminCookie);
    assert.equal(dl.status, 200);
    assert.ok(
      dl.headers
        .get('content-type')
        ?.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    );
    assert.ok(
      dl.headers.get('content-disposition')?.includes('grades-import-template.xlsx')
    );

    // Downloading template must NEVER mutate existing grades
    assert.equal(JSON.stringify(store.studentSubjectGrades), gradesSnapshotBefore);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dl.buffer as any);

    const ws = wb.getWorksheet('Grades Template');
    const infoWs = wb.getWorksheet('Instructions');
    assert.ok(ws, 'Expected worksheet named "Grades Template"');
    assert.ok(infoWs, 'Expected worksheet named "Instructions"');
    assert.equal(ws!.views[0]?.rightToLeft, true);
    assert.equal(ws!.views[0]?.state, 'frozen');
    assert.equal(ws!.views[0]?.ySplit, 1);
    assert.ok(ws!.autoFilter);

    const headers = [1, 2, 3, 4, 5, 6, 7].map((c) =>
      String(ws!.getRow(1).getCell(c).value ?? '')
    );
    assert.deepEqual(headers, [...GRADE_TEMPLATE_HEADERS]);

    const grade1Subjs = store.subjects.filter((s) => s.gradeId === 1);
    const grade3Subjs = store.subjects.filter((s) => s.gradeId === 3);
    const expectedRowCount = grade1Subjs.length + grade3Subjs.length;
    assert.equal(ws!.rowCount - 1, expectedRowCount);

    // Verify real students, all subjects for each included level, blank scores, "2025/2026" year, and Round 1 defaults
    const templateGrade1Subjects: string[] = [];
    const templateGrade3Subjects: string[] = [];

    for (let rIdx = 2; rIdx <= ws!.rowCount; rIdx++) {
      const row = ws!.getRow(rIdx);
      const code = String(row.getCell(1).value ?? '');
      const name = String(row.getCell(2).value ?? '');
      const level = String(row.getCell(3).value ?? '');
      const subjName = String(row.getCell(4).value ?? '');
      const scoreVal = row.getCell(5).value;
      const yearVal = String(row.getCell(6).value ?? '');
      const roundVal = Number(row.getCell(7).value ?? 0);

      assert.equal(scoreVal, null, 'Score cell must start blank');
      assert.equal(yearVal, DEFAULT_TEMPLATE_YEAR_LABEL);
      assert.equal(roundVal, 1);

      // Locked columns 1..4 (OOXML default locked !== false), explicitly unlocked 5..7
      assert.notEqual(row.getCell(1).protection?.locked, false);
      assert.notEqual(row.getCell(4).protection?.locked, false);
      assert.equal(row.getCell(5).protection?.locked, false);
      assert.equal(row.getCell(6).protection?.locked, false);
      assert.equal(row.getCell(7).protection?.locked, false);

      // Validations on Score & Exam Round
      assert.equal(row.getCell(5).dataValidation?.type, 'decimal');
      assert.equal(row.getCell(7).dataValidation?.type, 'list');

      if (code === '741') {
        assert.equal(name, 'جورج ميخائيل');
        assert.equal(level, 'الأولى');
        templateGrade1Subjects.push(subjName);
      } else if (code === '801') {
        assert.equal(name, 'مرقس عاطف');
        assert.equal(level, 'الثالثة');
        templateGrade3Subjects.push(subjName);
      } else {
        assert.fail(`Unexpected student code in template: ${code}`);
      }
    }

    assert.equal(templateGrade1Subjects.length, grade1Subjs.length);
    assert.equal(templateGrade3Subjects.length, grade3Subjs.length);
  });

  it('3. Automatically includes any newly registered student level (e.g., Grade 2) with all its DB subjects', async () => {
    const newId = await repo.createUser({
      fullName: 'كيرلس صبحي',
      code: '2055',
      nationalId: '30201012349999',
      email: 'kyrillos.g2@seminary.edu',
      password: 'Password123',
      roleId: 3,
      gradeId: 2,
    });

    try {
      const dataset = await repo.getGradesImportTemplateData();
      const g2Cov = dataset.coverage.find((c) => c.gradeId === 2);
      assert.ok(g2Cov && g2Cov.included);
      assert.equal(g2Cov!.representativeStudent?.code, '2055');
      const g2SubjsCount = store.subjects.filter((s) => s.gradeId === 2).length;
      assert.equal(g2Cov!.subjectCount, g2SubjsCount);
      assert.equal(
        dataset.rows.filter((r) => r.studentCode === '2055').length,
        g2SubjsCount
      );
    } finally {
      await repo.deleteUser(newId);
    }
  });

  it('4. End-to-end round trip: download template -> fill Scores (Round 1 & Round 2, partial blank rows) -> upload -> confirm import', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const dl = await requestBinary('/Import/Template', adminCookie);
    assert.equal(dl.status, 200);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dl.buffer as any);
    const ws = wb.getWorksheet('Grades Template')!;

    // Pick a Grade 3 subject for student 801 (currently has NO grades) for Round 1,
    // and pick Grade 1 existing Round 1 subject for student 741 as Round 2 (must NOT touch Round 1!)
    const stu801RowIdx = (() => {
      for (let r = 2; r <= ws.rowCount; r++) {
        if (String(ws.getRow(r).getCell(1).value) === '801') return r;
      }
      return -1;
    })();
    assert.ok(stu801RowIdx >= 2, 'Expected Grade 3 student 801 row in template');
    const stu801SubjName = String(ws.getRow(stu801RowIdx).getCell(4).value ?? '');

    const stu741R1Existing = store.studentSubjectGrades.find(
      (g) => g.studentId === 2 && g.round === 1 && g.year === 2025
    )!;
    const stu741R1Subj = store.subjects.find((s) => s.id === stu741R1Existing.subjectId)!;
    const stu741R1ScoreBefore = stu741R1Existing.score;

    let stu741RowIdx = -1;
    for (let r = 2; r <= ws.rowCount; r++) {
      if (
        String(ws.getRow(r).getCell(1).value) === '741' &&
        String(ws.getRow(r).getCell(4).value) === stu741R1Subj.name
      ) {
        stu741RowIdx = r;
        break;
      }
    }
    assert.ok(stu741RowIdx >= 2, 'Expected matching Grade 1 subject row in template');

    // Fill 801 row as Round 1 = 87, and 741 row as Round 2 = 91; leave all other rows blank
    ws.getRow(stu801RowIdx).getCell(5).value = 87;
    ws.getRow(stu801RowIdx).getCell(6).value = '2025/2026';
    ws.getRow(stu801RowIdx).getCell(7).value = 1;

    ws.getRow(stu741RowIdx).getCell(5).value = 91;
    ws.getRow(stu741RowIdx).getCell(6).value = '2025/2026';
    ws.getRow(stu741RowIdx).getCell(7).value = 2;

    const filledBuffer = Buffer.from(await wb.xlsx.writeBuffer());

    // Upload WITHOUT filling form YearSelect/Round -> reads per-row Year & Round directly from template!
    const previewRes = await uploadExcelFile(adminCookie, filledBuffer);
    assert.equal(previewRes.status, 200);
    assert.ok(previewRes.body.includes('/Import/ConfirmImport'));
    assert.ok(previewRes.body.includes('مرقس عاطف'));
    assert.ok(previewRes.body.includes('جورج ميخائيل'));
    assert.ok(previewRes.body.includes('تم تخطي'));

    const confirmRes = await request('/Import/ConfirmImport', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(confirmRes.status, 302);

    // Check Grade 3 student 801 Round 1 grade saved as Published
    const stu801 = store.users.find((u) => u.code === '801')!;
    const subj801 = store.subjects.find(
      (s) => s.gradeId === 3 && s.name === stu801SubjName
    )!;
    const saved801 = store.studentSubjectGrades.find(
      (g) =>
        g.studentId === stu801.id &&
        g.subjectId === subj801.id &&
        g.year === 2025 &&
        g.round === 1
    );
    assert.ok(saved801);
    assert.equal(saved801!.score, 87);
    assert.equal(saved801!.isPublished, true);

    // Check Grade 1 student 741 Round 1 score remained untouched, and Round 2 was saved unpublished
    assert.equal(stu741R1Existing.score, stu741R1ScoreBefore);
    const saved741R2 = store.studentSubjectGrades.find(
      (g) =>
        g.studentId === 2 &&
        g.subjectId === stu741R1Subj.id &&
        g.year === 2025 &&
        g.round === 2
    );
    assert.ok(saved741R2);
    assert.equal(saved741R2!.score, 91);
    assert.equal(saved741R2!.isPublished, false);
  });

  it('5. Rejects invalid Score range, Academic Level mismatch, mismatched Subject, in-file duplicate, and empty-scores template', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const dl = await requestBinary('/Import/Template', adminCookie);

    // 5a. Completely unfilled template (all scores blank) must be blocked from ConfirmImport
    const emptyRes = await uploadExcelFile(adminCookie, dl.buffer);
    assert.equal(emptyRes.status, 200);
    assert.ok(!emptyRes.body.includes('/Import/ConfirmImport'));
    assert.ok(emptyRes.body.includes('لم يتم إدخال أي درجات'));

    // 5b. Invalid score (> maxScore), academic level mismatch, and duplicate row
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dl.buffer as any);
    const ws = wb.getWorksheet('Grades Template')!;
    const subjG1 = store.subjects.find((s) => s.gradeId === 1)!;

    // Clear all template rows and insert explicit test cases under the 7-column header
    while (ws.rowCount > 1) {
      ws.spliceRows(2, 1);
    }
    ws.addRow(['741', 'جورج ميخائيل', 'الأولى', subjG1.name, 150, '2025/2026', 1]); // score > maxScore
    ws.addRow(['741', 'جورج ميخائيل', 'الثالثة', subjG1.name, 75, '2025/2026', 1]); // wrong level
    ws.addRow(['741', 'جورج ميخائيل', 'الأولى', subjG1.name, 70, '2025/2026', 1]); // valid
    ws.addRow(['741', 'جورج ميخائيل', 'الأولى', subjG1.name, 80, '2025/2026', 1]); // duplicate

    const badBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const badRes = await uploadExcelFile(adminCookie, badBuf);
    assert.equal(badRes.status, 200);
    assert.ok(!badRes.body.includes('/Import/ConfirmImport'));
    assert.ok(badRes.body.includes('يجب أن تكون بين 0 و 100'));
    assert.ok(badRes.body.includes('لا تطابق فرقة الطالب'));
    assert.ok(badRes.body.includes('تكرار مكرر داخل الملف'));
  });
});

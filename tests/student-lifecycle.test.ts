// Run student lifecycle tests strictly against isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import { verifyPassword } from '../src/password.js';
import { store } from '../src/store.js';
import {
  DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG,
  STUDENT_EXCEL_COLUMNS,
  resolvePrivateStudentDocPath,
} from '../src/studentLifecycleHelper.js';

let server: http.Server;
let baseUrl = '';
const createdTestDocFiles: string[] = [];

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const SPOOFED_EXE = Buffer.from('MZ\x90\x00NotARealPdfOrExcel', 'ascii');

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
  const arrayBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  return {
    status: res.status,
    headers: res.headers,
    body: buf.toString('utf-8'),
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
  assert.equal(res.status, 302, `Expected login redirect for ${email}`);
  assert.ok(res.cookie, 'Expected session cookie');
  return res.cookie!;
}

async function buildStudentWorkbookBuffer(rows: Array<Record<string, unknown>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.columns = STUDENT_EXCEL_COLUMNS.map((c) => ({
    header: `${c.arHeader} | ${c.enHeader}`,
    key: c.key,
    width: c.width,
  }));
  for (const r of rows) {
    ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('Student Lifecycle: Admission Data, Excel Import & Graduates Classification', () => {
  let adminCookie = '';
  let studentCookie = '';
  let createdStudentId = 0;
  let graduateCandidateId = 0;

  before(async () => {
    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid server address');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    studentCookie = await loginAs('student@seminary.edu', 'student123');
  });

  after(async () => {
    Object.assign(store.studentAdmissionFieldConfig, DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG);
    for (const fname of createdTestDocFiles) {
      const p = resolvePrivateStudentDocPath(fname);
      if (p) {
        await fs.unlink(p).catch(() => {});
      }
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces Admin-only authorization on Admission Create, Import, and Graduates routes', async () => {
    const anonCreate = await request('/Students/Create');
    assert.equal(anonCreate.status, 302);
    assert.ok(anonCreate.headers.get('location')?.includes('/Account/Login'));

    const stuCreate = await request('/Students/Create', { cookie: studentCookie });
    assert.ok(stuCreate.status === 403 || stuCreate.status === 302);

    const stuImport = await request('/Students/Import', { cookie: studentCookie });
    assert.ok(stuImport.status === 403 || stuImport.status === 302);

    const stuGrads = await request('/Admin/Graduates', { cookie: studentCookie });
    assert.ok(stuGrads.status === 403 || stuGrads.status === 302);
  });

  it('renders enhanced Add Student page with all separated sections', async () => {
    const res = await request('/Students/Create', { cookie: adminCookie });
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('البيانات الشخصية'));
    assert.ok(res.body.includes('بيانات التواصل'));
    assert.ok(res.body.includes('بيانات طلب الالتحاق'));
    assert.ok(res.body.includes('البيانات الأكاديمية والحساب'));
    assert.ok(res.body.includes('المستندات والمرفقات الإضافية'));
  });

  it('creates a student with complete Admission Application Data and private documents', async () => {
    const fd = new FormData();
    fd.append('FullName', 'مينا عادل صليب');
    fd.append('FullNameEnglish', 'Mina Adel Salib');
    fd.append('NationalId', '30203041234567');
    fd.append('DateOfBirth', '2002-03-04');
    fd.append('PlaceOfBirth', 'الجيزة');
    fd.append('Gender', 'ذكر');
    fd.append('Email', 'mina.adel@seminary.edu');
    fd.append('MobileNumber', '01223344556');
    fd.append('Address', 'الدقي - الجيزة');
    fd.append('ParentName', 'عادل صليب');
    fd.append('ParentMobile', '01001122334');
    fd.append('ApplicationNumber', 'APP-2026-777');
    fd.append('ApplicationDate', '2026-09-02');
    fd.append('PreviousQualification', 'بكالوريوس علوم');
    fd.append('PreviousSchool', 'جامعة القاهرة');
    fd.append('ChurchName', 'كنيسة مارجرجس');
    fd.append('Diocese', 'إيبارشية الجيزة');
    fd.append('ConfessionFather', 'أبونا يوحنا');
    fd.append('AdmissionStatus', 'Accepted');
    fd.append('AdmissionNotes', 'طلب مستوفٍ بالكامل');
    fd.append('Code', 'STU777');
    fd.append('PasswordHash', 'Pass@2026!');
    fd.append('RoleId', '3');
    fd.append('GradeId', '2');
    fd.append('AcademicStatus', 'Active');
    fd.append(
      'docRecommendationLetter',
      new Blob([VALID_PDF], { type: 'application/pdf' }),
      'rec.pdf'
    );
    fd.append(
      'docPersonalPhoto',
      new Blob([VALID_PNG], { type: 'image/png' }),
      'photo.png'
    );

    const res = await request('/Students/Create', {
      method: 'POST',
      cookie: adminCookie,
      body: fd,
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/Students');

    const created = store.users.find((u) => u.code === 'STU777');
    assert.ok(created, 'Student should exist in store');
    createdStudentId = created!.id;
    assert.equal(created!.gradeId, 2);
    assert.equal(created!.academicStatus, 'Active');

    const prof = store.studentAdmissionProfiles.find((p) => p.studentId === createdStudentId);
    assert.ok(prof, 'Admission profile should be created');
    assert.equal(prof!.applicationNumber, 'APP-2026-777');
    assert.equal(prof!.fullNameEnglish, 'Mina Adel Salib');
    assert.equal(prof!.churchName, 'كنيسة مارجرجس');
    assert.equal(prof!.documents.length, 2);
    for (const d of prof!.documents) createdTestDocFiles.push(d.storedFilename);

    // Non-admin cannot view private admission documents
    const docId = prof!.documents[0].id;
    const stuDocRes = await request(
      `/Students/${createdStudentId}/AdmissionDocuments/${docId}`,
      { cookie: studentCookie }
    );
    assert.ok(stuDocRes.status === 403 || stuDocRes.status === 302);

    // Admin can view private admission document inline
    const admDocRes = await request(
      `/Students/${createdStudentId}/AdmissionDocuments/${docId}`,
      { cookie: adminCookie }
    );
    assert.equal(admDocRes.status, 200);
    assert.equal(admDocRes.headers.get('x-content-type-options'), 'nosniff');
  });

  it('prevents duplicate Student Code, National ID, Email, and Application Number', async () => {
    const fd = new FormData();
    fd.append('FullName', 'مكرر تجريبي');
    fd.append('NationalId', '30203041234567'); // duplicate NationalId
    fd.append('Email', 'mina.adel@seminary.edu'); // duplicate Email
    fd.append('Code', 'STU777'); // duplicate Code
    fd.append('ApplicationNumber', 'APP-2026-777'); // duplicate ApplicationNumber
    fd.append('PasswordHash', 'Pass@2026!');
    fd.append('RoleId', '3');
    fd.append('GradeId', '1');

    const res = await request('/Students/Create', {
      method: 'POST',
      cookie: adminCookie,
      body: fd,
    });
    assert.equal(res.status, 400);
    assert.ok(res.body.includes('الكود مستخدم بالفعل'));
    assert.ok(res.body.includes('الرقم القومي مسجل بالفعل'));
    assert.ok(res.body.includes('البريد الإلكتروني مستخدم بالفعل'));
    assert.ok(res.body.includes('رقم طلب الالتحاق مستخدم بالفعل'));
  });

  it('supports Admin-configurable required admission fields and validates spoofed doc uploads', async () => {
    const cfgRes = await request('/Students/AdmissionConfig', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        returnTo: '/Students/Create',
        requireChurchName: 'true',
        requireConfessionFather: 'true',
      }).toString(),
    });
    assert.equal(cfgRes.status, 302);

    // Attempt creating student without required ChurchName & ConfessionFather + spoofed EXE doc
    const fd = new FormData();
    fd.append('FullName', 'طالب ناقص');
    fd.append('NationalId', '30501011234599');
    fd.append('Email', 'incomplete.stu@seminary.edu');
    fd.append('Code', 'INC100');
    fd.append('PasswordHash', 'Pass@2026!');
    fd.append('RoleId', '3');
    fd.append('GradeId', '1');
    fd.append(
      'docRecommendationLetter',
      new Blob([SPOOFED_EXE], { type: 'application/pdf' }),
      'malware.pdf'
    );

    const failRes = await request('/Students/Create', {
      method: 'POST',
      cookie: adminCookie,
      body: fd,
    });
    assert.equal(failRes.status, 400);
    assert.ok(failRes.body.includes('اسم الكنيسة مطلوب'));
    assert.ok(failRes.body.includes('اسم أب الاعتراف مطلوب'));
    assert.ok(failRes.body.includes('غير صالح'));

    // Reset required config back to defaults
    await request('/Students/AdmissionConfig', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ returnTo: '/Students/Create' }).toString(),
    });
  });

  it('allows Admin to edit admission details and delete a student admission document', async () => {
    const prof = store.studentAdmissionProfiles.find((p) => p.studentId === createdStudentId)!;
    const docIdToDelete = prof.documents[1].id;
    const delRes = await request(
      `/Students/${createdStudentId}/AdmissionDocuments/${docIdToDelete}/Delete`,
      { method: 'POST', cookie: adminCookie }
    );
    assert.equal(delRes.status, 302);
    assert.equal(prof.documents.length, 1);

    const editFd = new FormData();
    editFd.append('Id', String(createdStudentId));
    editFd.append('FullName', 'مينا عادل صليب');
    editFd.append('FullNameEnglish', 'Mina Adel Salib Updated');
    editFd.append('NationalId', '30203041234567');
    editFd.append('Email', 'mina.adel@seminary.edu');
    editFd.append('Code', 'STU777');
    editFd.append('RoleId', '3');
    editFd.append('GradeId', '2');
    editFd.append('ChurchName', 'كنيسة العذراء');
    editFd.append('AdmissionStatus', 'Accepted');

    const editRes = await request('/Students/Edit', {
      method: 'POST',
      cookie: adminCookie,
      body: editFd,
    });
    assert.equal(editRes.status, 302);
    assert.equal(prof.fullNameEnglish, 'Mina Adel Salib Updated');
    assert.equal(prof.churchName, 'كنيسة العذراء');
  });

  it('downloads official Excel student import template and validates upload/preview/confirm flow', async () => {
    const tplRes = await request('/Students/Import/Template', { cookie: adminCookie });
    assert.equal(tplRes.status, 200);
    assert.ok(
      tplRes.headers.get('content-type')?.includes('spreadsheetml.sheet')
    );

    const wbTpl = new ExcelJS.Workbook();
    await wbTpl.xlsx.load(tplRes.buffer as any);
    const tplSheet = wbTpl.worksheets[0];
    assert.ok(tplSheet);
    assert.equal(tplSheet.getRow(1).cellCount, 22);

    // 1) Reject spoofed .xlsx file
    const badFd = new FormData();
    badFd.append(
      'file',
      new Blob([SPOOFED_EXE], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      'bad.xlsx'
    );
    const badUpload = await request('/Students/Import/Upload', {
      method: 'POST',
      cookie: adminCookie,
      body: badFd,
    });
    assert.equal(badUpload.status, 302);
    assert.equal(badUpload.headers.get('location'), '/Students/Import');

    // 2) Reject workbook with duplicate DB row & invalid email / level without overwriting existing students
    const invalidBuf = await buildStudentWorkbookBuffer([
      {
        code: 'STU777', // duplicate existing in DB!
        fullName: 'مكرر مع قاعدة البيانات',
        nationalId: '30901011234567',
        email: 'bad-email-format',
        academicLevel: '5', // invalid level 5
      },
      {
        code: 'NEW201',
        fullName: 'بيشوي عماد',
        nationalId: '30301011234568',
        email: 'bishoy.new@seminary.edu',
        academicLevel: 'الأولى',
      },
      {
        code: 'NEW201', // duplicate in-file!
        fullName: 'مكرر في الملف',
        nationalId: '30301011234569',
        email: 'dup2@seminary.edu',
        academicLevel: 'الأولى',
      },
    ]);
    const invFd = new FormData();
    invFd.append(
      'file',
      new Blob([new Uint8Array(invalidBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      'mixed.xlsx'
    );
    const previewInvalid = await request('/Students/Import/Upload', {
      method: 'POST',
      cookie: adminCookie,
      body: invFd,
    });
    assert.equal(previewInvalid.status, 200);
    assert.ok(previewInvalid.body.includes('تم إيقاف تأكيد الاستيراد'));
    assert.ok(previewInvalid.body.includes('مسجل بالفعل في قاعدة البيانات'));
    assert.ok(previewInvalid.body.includes('مكرر داخل ملف Excel'));
    // Confirm is blocked when invalid/duplicate rows exist
    const confirmBlocked = await request('/Students/Import/Confirm', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(confirmBlocked.status, 302);
    assert.equal(confirmBlocked.headers.get('location'), '/Students/Import/Preview');
    assert.equal(store.users.find((u) => u.code === 'NEW201'), undefined);

    // 3) Valid workbook import -> hashes password & saves student + admission profile atomically
    const validBuf = await buildStudentWorkbookBuffer([
      {
        code: 'IMP301',
        fullName: 'أبانوب مجدي حنا',
        fullNameEnglish: 'Abanoub Magdy Hanna',
        nationalId: '30404041234501',
        dateOfBirth: '2004-04-04',
        placeOfBirth: 'أسيوط',
        gender: 'ذكر',
        mobileNumber: '01200011122',
        email: 'abanoub.imp@seminary.edu',
        address: 'أسيوط - مصر',
        parentName: 'مجدي حنا',
        parentMobile: '01000011122',
        academicLevel: 'الأولى',
        applicationNumber: 'APP-IMP-301',
        applicationDate: '2026-09-05',
        previousQualification: 'ثانوية عامة',
        previousSchool: 'مدرسة السلام',
        churchName: 'كنيسة الملاك',
        diocese: 'إيبارشية أسيوط',
        confessionFather: 'أبونا مرقس',
        studentStatus: 'طالب مقيد',
        admissionNotes: 'استيراد دفعة جديدة',
      },
      {
        code: 'IMP302',
        fullName: 'كيرلس نادي فوزي',
        fullNameEnglish: 'Kyrillos Nady Fawzy',
        nationalId: '30405051234502',
        dateOfBirth: '2004-05-05',
        placeOfBirth: 'الإسكندرية',
        gender: 'ذكر',
        mobileNumber: '01100022233',
        email: 'kyrillos.imp@seminary.edu',
        address: 'سموحة - الإسكندرية',
        parentName: 'نادي فوزي',
        parentMobile: '01500022233',
        academicLevel: '4',
        applicationNumber: 'APP-IMP-302',
        applicationDate: '2026-09-06',
        previousQualification: 'بكالوريوس تجارة',
        previousSchool: 'جامعة الإسكندرية',
        churchName: 'الكاتدرائية المرقسية',
        diocese: 'إيبارشية الإسكندرية',
        confessionFather: 'أبونا بيشوي',
        studentStatus: 'طالب مقيد',
        admissionNotes: 'مرشح للتخرج بعد النجاح',
      },
    ]);

    const valFd = new FormData();
    valFd.append(
      'file',
      new Blob([new Uint8Array(validBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      'valid-students.xlsx'
    );
    valFd.append('DefaultPassword', 'Bulk@2026!');

    const previewOk = await request('/Students/Import/Upload', {
      method: 'POST',
      cookie: adminCookie,
      body: valFd,
    });
    assert.equal(previewOk.status, 200);
    assert.ok(previewOk.body.includes('تأكيد وحفظ (2) طالب'));

    const confirmOk = await request('/Students/Import/Confirm', {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(confirmOk.status, 302);
    assert.equal(confirmOk.headers.get('location'), '/Students/Import');

    const imp1 = store.users.find((u) => u.code === 'IMP301');
    const imp2 = store.users.find((u) => u.code === 'IMP302');
    assert.ok(imp1 && imp2, 'Both imported students should exist');
    assert.notEqual(imp1!.passwordHash, 'Bulk@2026!', 'Password must never be stored in plaintext');
    assert.ok(verifyPassword('Bulk@2026!', imp1!.passwordHash), 'Hashed password must verify');
    assert.equal(imp2!.gradeId, 4);
    graduateCandidateId = imp2!.id;

    const imp1Prof = store.studentAdmissionProfiles.find((p) => p.studentId === imp1!.id);
    assert.ok(imp1Prof);
    assert.equal(imp1Prof!.applicationNumber, 'APP-IMP-301');
    assert.equal(imp1Prof!.diocese, 'إيبارشية أسيوط');
  });

  it('enforces graduation eligibility, preserves history, excludes graduates from active list, and audits restoration', async () => {
    const level4Subject = store.subjects.find((s) => s.gradeId === 4);
    assert.ok(level4Subject, 'Expected Level 4 subject in seed');

    // Add a FAILING Round 1 grade for the Level 4 student
    const r1Id = store.nextId('gradeRecord');
    store.studentSubjectGrades.push({
      id: r1Id,
      studentId: graduateCandidateId,
      subjectId: level4Subject!.id,
      gradeId: 4,
      score: 35,
      round: 1,
      year: 2025,
      isPublished: true,
    });

    // Attempt graduating while failing -> must fail!
    const failGrad = await request(`/Admin/Graduates/${graduateCandidateId}/Graduate`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        GraduationDate: '2026-07-01',
        GraduationYear: '2026',
        GraduationNotes: 'محاولة قبل النجاح',
        returnTo: '/Admin/Graduates',
      }).toString(),
    });
    assert.equal(failGrad.status, 302);
    const candidateBefore = store.users.find((u) => u.id === graduateCandidateId)!;
    assert.equal(candidateBefore.academicStatus, 'Active');

    // Add PUBLISHED Round 2 passing grade -> now eligible!
    store.studentSubjectGrades.push({
      id: store.nextId('gradeRecord'),
      studentId: graduateCandidateId,
      subjectId: level4Subject!.id,
      gradeId: 4,
      score: 78,
      round: 2,
      year: 2025,
      isPublished: true,
    });

    const okGrad = await request(`/Admin/Graduates/${graduateCandidateId}/Graduate`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        GraduationDate: '2026-07-01',
        GraduationYear: '2026',
        GraduationNotes: 'اجتياز الدور الثاني والفرقة الرابعة بنجاح',
      }).toString(),
    });
    assert.equal(okGrad.status, 302);

    const graduatedUser = store.users.find((u) => u.id === graduateCandidateId)!;
    assert.equal(graduatedUser.academicStatus, 'Graduate');
    assert.equal(graduatedUser.gradeId, 4, 'Must preserve Level 4 instead of converting to Grade 5');
    assert.equal(graduatedUser.graduationYear, 2026);
    assert.equal(graduatedUser.graduationDate, '2026-07-01');

    // Default active /Students list excludes Graduate
    const activeList = await request('/Students?q=IMP302', { cookie: adminCookie });
    assert.equal(activeList.status, 200);
    assert.ok(!activeList.body.includes('كيرلس نادي فوزي'), 'Graduate must not appear in default active list');
    assert.ok(activeList.body.includes('لا توجد حسابات مطابقة للبحث الحالي'));

    // Explicit status=Graduate filter shows Graduate
    const gradFilterList = await request('/Students?status=Graduate&q=IMP302', { cookie: adminCookie });
    assert.equal(gradFilterList.status, 200);
    assert.ok(gradFilterList.body.includes('كيرلس نادي فوزي'));

    // Dedicated /Admin/Graduates page & detail page preserve full academic history
    const gradsPage = await request('/Admin/Graduates?year=2026', { cookie: adminCookie });
    assert.equal(gradsPage.status, 200);
    assert.ok(gradsPage.body.includes('IMP302'));

    const gradDetail = await request(`/Admin/Graduates/${graduateCandidateId}`, { cookie: adminCookie });
    assert.equal(gradDetail.status, 200);
    assert.ok(gradDetail.body.includes('كيرلس نادي فوزي'));
    assert.ok(gradDetail.body.includes(level4Subject!.name));

    // Export Graduates to Excel
    const gradExport = await request('/Admin/Graduates/Export?year=2026', { cookie: adminCookie });
    assert.equal(gradExport.status, 200);
    assert.ok(gradExport.headers.get('content-type')?.includes('spreadsheetml.sheet'));
    const expWb = new ExcelJS.Workbook();
    await expWb.xlsx.load(gradExport.buffer as any);
    assert.ok(expWb.worksheets[0].rowCount >= 2);

    // Restore without reason must fail
    const restoreNoReason = await request(`/Admin/Graduates/${graduateCandidateId}/Restore`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ Reason: 'ab' }).toString(),
    });
    assert.equal(restoreNoReason.status, 302);
    assert.equal(graduatedUser.academicStatus, 'Graduate');

    // Restore WITH valid reason succeeds and writes immutable audit log
    const restoreOk = await request(`/Admin/Graduates/${graduateCandidateId}/Restore`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Reason: 'إعادة مراجعة مادة اختيارية بناءً على طلب العميد',
      }).toString(),
    });
    assert.equal(restoreOk.status, 302);
    assert.equal(graduatedUser.academicStatus, 'Active');
    assert.equal(graduatedUser.gradeId, 4);

    const logs = store.studentStatusAuditLogs.filter((l) => l.studentId === graduateCandidateId);
    assert.equal(logs.length, 2);
    assert.equal(logs[0].actionType, 'Graduate');
    assert.equal(logs[1].actionType, 'Restore');
    assert.ok(logs[1].reason.includes('إعادة مراجعة مادة اختيارية'));
  });
});

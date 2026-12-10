// Run admission tests strictly against the isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import {
  PRIVATE_ADMISSIONS_DIR,
  formatPhoneForTel,
  formatPhoneForWhatsApp,
  normalizePhoneDigits,
  resolvePrivateAdmissionFilePath,
} from '../src/admissionHelper.js';
import { createApp } from '../src/app.js';
import { store } from '../src/store.js';

let server: http.Server;
let baseUrl = '';
const createdTestFiles: string[] = [];

// Valid minimal magic-byte payloads
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const SPOOFED_EXE = Buffer.from('MZ\x90\x00This is not an image or pdf', 'ascii');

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

function extractFormToken(html: string): string {
  const match = html.match(/name="formToken"\s+value="([^"]+)"/);
  assert.ok(match && match[1], 'Expected hidden formToken in /Admission page');
  return match[1];
}

function buildAdmissionFormData(
  formToken: string,
  overrides: {
    fullName?: string;
    phone?: string;
    dateOfBirth?: string;
    qualification?: string;
    church?: string;
    diocese?: string;
    serviceName?: string;
    confessionFather?: string;
    files?: Partial<
      Record<
        'recommendationLetter' | 'nationalIdImage' | 'personalPhoto' | 'qualificationCertificate',
        { buf: Buffer; name: string; type: string } | null
      >
    >;
  } = {}
): FormData {
  const fd = new FormData();
  fd.append('formToken', formToken);
  fd.append('fullName', overrides.fullName ?? 'يوحنا سمير حبيب');
  fd.append('phone', overrides.phone ?? '01012345678');
  fd.append('dateOfBirth', overrides.dateOfBirth ?? '1999-05-14');
  fd.append('qualification', overrides.qualification ?? 'بكالوريوس هندسة');
  fd.append('church', overrides.church ?? 'كنيسة الشهيد مار جرجس');
  fd.append('diocese', overrides.diocese ?? 'إيبارشية شبرا الخيمة');
  fd.append('serviceName', overrides.serviceName ?? 'خدمة ثانوي');
  fd.append('confessionFather', overrides.confessionFather ?? 'أبونا بطرس');

  const defaultFiles = {
    recommendationLetter: { buf: VALID_PDF, name: 'letter.pdf', type: 'application/pdf' },
    nationalIdImage: { buf: VALID_JPG, name: 'id.jpg', type: 'image/jpeg' },
    personalPhoto: { buf: VALID_PNG, name: 'photo.png', type: 'image/png' },
    qualificationCertificate: { buf: VALID_PDF, name: 'degree.pdf', type: 'application/pdf' },
  };

  for (const key of Object.keys(defaultFiles) as Array<keyof typeof defaultFiles>) {
    const custom = overrides.files && key in overrides.files ? overrides.files[key] : defaultFiles[key];
    if (custom) {
      fd.append(key, new Blob([custom.buf], { type: custom.type }), custom.name);
    }
  }

  return fd;
}

describe('Admission Request Registration & Admin Approval Workflow', () => {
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
    for (const storedName of createdTestFiles) {
      const p = resolvePrivateAdmissionFilePath(storedName);
      if (p) {
        await fs.unlink(p).catch(() => undefined);
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Helpers normalize phones, format WhatsApp/tel links, and block path traversal', () => {
    assert.equal(normalizePhoneDigits('٠١٠١٢٣٤٥٦٧٨'), '01012345678');
    assert.equal(formatPhoneForWhatsApp('01012345678'), '201012345678');
    assert.equal(formatPhoneForWhatsApp('+20 12-3456-7890'), '201234567890');
    assert.equal(formatPhoneForTel('01012345678'), '+201012345678');
    assert.equal(resolvePrivateAdmissionFilePath('../secret.txt'), null);
    assert.equal(resolvePrivateAdmissionFilePath('sub/file.pdf'), null);
    assert.ok(
      resolvePrivateAdmissionFilePath('abc-123.pdf')?.startsWith(PRIVATE_ADMISSIONS_DIR)
    );
  });

  it('2. Validation blocks missing fields, spoofed files, PDF in personal photo, and keeps ThankYou locked', async () => {
    // Direct visit to ThankYou without submission redirects to /Admission
    const directThankYou = await request('/Admission/ThankYou');
    assert.equal(directThankYou.status, 302);
    assert.equal(directThankYou.headers.get('location'), '/Admission');

    const getForm = await request('/Admission');
    assert.equal(getForm.status, 200);
    assert.ok(getForm.body.includes('جواب التذكية'));
    assert.ok(getForm.body.includes('صورة البطاقة الشخصية'));
    assert.ok(getForm.body.includes('صورة شخصية'));
    assert.ok(getForm.body.includes('المؤهل الدراسي'));
    const token = extractFormToken(getForm.body);
    const initialCount = store.admissionRequests.length;

    // Invalid submission: spoofed magic bytes & PDF uploaded for personal photo
    const badForm = buildAdmissionFormData(token, {
      fullName: 'متقدم تجريبي',
      phone: '01299998888',
      files: {
        recommendationLetter: { buf: SPOOFED_EXE, name: 'fake.pdf', type: 'application/pdf' },
        personalPhoto: { buf: VALID_PDF, name: 'not_a_photo.pdf', type: 'application/pdf' },
      },
    });
    const badRes = await request('/Admission', {
      method: 'POST',
      cookie: getForm.cookie,
      body: badForm,
    });
    assert.equal(badRes.status, 400);
    assert.equal(store.admissionRequests.length, initialCount);
    assert.ok(badRes.body.includes('متقدم تجريبي'));

    // Still cannot access /Admission/ThankYou after validation failure
    const tyAfterFail = await request('/Admission/ThankYou', { cookie: badRes.cookie });
    assert.equal(tyAfterFail.status, 302);
    assert.equal(tyAfterFail.headers.get('location'), '/Admission');
  });

  it('3. Valid submission stores private files, assigns ID, sets Pending, redirects to ThankYou Bible verse page, and blocks duplicate/replay submits', async () => {
    const initialUsersCount = store.users.length;
    const getForm = await request('/Admission');
    const token = extractFormToken(getForm.body);

    const fd = buildAdmissionFormData(token, {
      fullName: 'مارك جرجس عياد',
      phone: '01098765432',
      church: 'كنيسة العذراء مريم',
      diocese: 'شبرا الخيمة',
      serviceName: 'خدمة إعدادي',
      confessionFather: 'أبونا ميخائيل',
    });

    const submitRes = await request('/Admission', {
      method: 'POST',
      cookie: getForm.cookie,
      body: fd,
    });

    assert.equal(submitRes.status, 302);
    assert.equal(submitRes.headers.get('location'), '/Admission/ThankYou');

    // Must NOT automatically create a user account
    assert.equal(store.users.length, initialUsersCount);

    const created = store.admissionRequests.find((r) => r.fullName === 'مارك جرجس عياد');
    assert.ok(created, 'Admission request should be persisted');
    assert.equal(created!.status, 'Pending');
    assert.ok(created!.requestCode.startsWith('ADM-'));

    // Track created private files for cleanup & verify none live in wwwroot
    for (const doc of Object.values(created!.documents)) {
      createdTestFiles.push(doc.storedFilename);
      const privPath = resolvePrivateAdmissionFilePath(doc.storedFilename)!;
      const stat = await fs.stat(privPath);
      assert.ok(stat.size > 0);
      // Verify file is NOT exposed publicly via wwwroot
      const publicProbe = await request(`/private_uploads/admissions/${doc.storedFilename}`);
      assert.equal(publicProbe.status, 404);
    }

    // Visit ThankYou confirmation page
    const tyRes = await request('/Admission/ThankYou', { cookie: submitRes.cookie });
    assert.equal(tyRes.status, 200);
    assert.ok(
      tyRes.body.includes(
        'شكرًا لتقديم طلب الالتحاق، تم استلام طلبك بنجاح وهو الآن قيد المراجعة من إدارة الكلية.'
      )
    );
    assert.ok(
      tyRes.body.includes(
        '«لاَحِظْ نَفْسَكَ وَالتَّعْلِيمَ وَدَاوِمْ عَلَى ذَلِكَ، لأَنَّكَ إِذَا فَعَلْتَ هَذَا، تُخَلِّصُ نَفْسَكَ وَالَّذِينَ يَسْمَعُونَكَ أَيْضًا.»'
      )
    );
    assert.ok(tyRes.body.includes('(١ تيموثاوس ٤: ١٦)'));
    assert.ok(
      tyRes.body.includes('نصلي أن تكون هذه الخطوة بداية مباركة في طريق النمو في المعرفة والخدمة.')
    );
    assert.ok(tyRes.body.includes(created!.requestCode));

    // Refreshing ThankYou must not submit another request
    const countBeforeRefresh = store.admissionRequests.length;
    const tyRefresh = await request('/Admission/ThankYou', { cookie: tyRes.cookie });
    assert.equal(tyRefresh.status, 200);
    assert.equal(store.admissionRequests.length, countBeforeRefresh);

    // Replaying same formToken is blocked
    const replayRes = await request('/Admission', {
      method: 'POST',
      cookie: tyRes.cookie,
      body: buildAdmissionFormData(token, { phone: '01098765432' }),
    });
    assert.equal(store.admissionRequests.length, countBeforeRefresh);
    assert.ok([302, 409].includes(replayRes.status));

    // Duplicate phone submission on fresh form session is blocked
    const freshForm = await request('/Admission');
    const freshToken = extractFormToken(freshForm.body);
    const dupRes = await request('/Admission', {
      method: 'POST',
      cookie: freshForm.cookie,
      body: buildAdmissionFormData(freshToken, { phone: '01098765432' }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal(store.admissionRequests.length, countBeforeRefresh);
  });

  it('4. Authorization protects Admin Admission dashboard, documents, and decisions from anonymous & student users', async () => {
    const reqItem = store.admissionRequests[0];
    assert.ok(reqItem);

    const anonList = await request('/Admin/Admissions');
    assert.equal(anonList.status, 302);
    assert.ok(anonList.headers.get('location')?.includes('/Account/Login'));

    const anonDoc = await request(`/Admin/Admissions/${reqItem.id}/Documents/personalPhoto`);
    assert.equal(anonDoc.status, 302);
    assert.ok(anonDoc.headers.get('location')?.includes('/Account/Login'));

    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    for (const url of [
      '/Admin/Admissions',
      `/Admin/Admissions/${reqItem.id}`,
      `/Admin/Admissions/${reqItem.id}/Documents/personalPhoto`,
    ]) {
      const r = await request(url, { cookie: studentCookie });
      assert.equal(r.status, 302);
      assert.ok(r.headers.get('location')?.includes('/Account/AccessDenied'));
    }

    const stuAccept = await request(`/Admin/Admissions/${reqItem.id}/Accept`, {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '',
    });
    assert.equal(stuAccept.status, 302);
    assert.ok(stuAccept.headers.get('location')?.includes('/Account/AccessDenied'));
  });

  it('5. Admin can review requests, filter/search, contact via WhatsApp/tel, preview/download docs, reject with reason, accept & enroll student', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const target = store.admissionRequests.find((r) => r.fullName === 'مارك جرجس عياد')!;
    assert.ok(target);

    // List view + search & status filtering
    const listRes = await request('/Admin/Admissions?status=Pending&q=01098765432', {
      cookie: adminCookie,
    });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.includes('طلبات الالتحاق'));
    assert.ok(listRes.body.includes('مارك جرجس عياد'));
    assert.ok(listRes.body.includes('https://wa.me/201098765432'));
    assert.ok(listRes.body.includes('tel:+201098765432'));

    // Detail view & secure document preview/download
    const detailRes = await request(`/Admin/Admissions/${target.id}`, { cookie: adminCookie });
    assert.equal(detailRes.status, 200);
    assert.ok(detailRes.body.includes('كنيسة العذراء مريم'));
    assert.ok(detailRes.body.includes('أبونا ميخائيل'));

    const docPreview = await request(
      `/Admin/Admissions/${target.id}/Documents/recommendationLetter`,
      { cookie: adminCookie }
    );
    assert.equal(docPreview.status, 200);
    assert.equal(docPreview.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(docPreview.headers.get('content-disposition')?.startsWith('inline;'));
    assert.deepEqual(docPreview.buffer, VALID_PDF);

    const docDownload = await request(
      `/Admin/Admissions/${target.id}/Documents/personalPhoto?download=1`,
      { cookie: adminCookie }
    );
    assert.equal(docDownload.status, 200);
    assert.ok(docDownload.headers.get('content-disposition')?.startsWith('attachment;'));
    assert.deepEqual(docDownload.buffer, VALID_PNG);

    // Reject without reason must NOT change status
    await request(`/Admin/Admissions/${target.id}/Reject`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ rejectionReason: '   ' }).toString(),
    });
    assert.equal(target.status, 'Pending');

    // Reject with reason updates status & preserves request + documents + logs history
    await request(`/Admin/Admissions/${target.id}/Reject`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ rejectionReason: 'نقص في صورة البطاقة' }).toString(),
    });
    assert.equal(target.status, 'Rejected');
    assert.equal(target.rejectionReason, 'نقص في صورة البطاقة');
    assert.ok(Object.keys(target.documents).length === 4);

    // Accept request -> eligible for student account creation
    await request(`/Admin/Admissions/${target.id}/Accept`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ adminNote: 'تم استيفاء الأوراق والموافقة' }).toString(),
    });
    assert.equal(target.status, 'Accepted');
    assert.equal(target.adminNote, 'تم استيفاء الأوراق والموافقة');

    const detailAccepted = await request(`/Admin/Admissions/${target.id}`, { cookie: adminCookie });
    assert.equal(detailAccepted.status, 200);
    assert.ok(detailAccepted.body.includes(`/Students/Create?admissionId=${target.id}`));
    assert.ok(detailAccepted.body.includes('رفض طلب الالتحاق'));
    assert.ok(detailAccepted.body.includes('قبول طلب الالتحاق'));

    // Create student account from accepted admission request
    const stuCreateRes = await request('/Students/Create', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        FullName: target.fullName,
        Code: 'ADM9001',
        NationalId: '29905141234567',
        Email: 'mark.ayyad@seminary.edu',
        PasswordHash: 'Pass@1234',
        RoleId: '3',
        GradeId: '1',
        AdmissionRequestId: String(target.id),
      }).toString(),
    });
    assert.equal(stuCreateRes.status, 302);
    assert.ok(target.createdStudentId && target.createdStudentId > 0);
  });
});

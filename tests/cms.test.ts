// Run CMS tests strictly against the isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { resolvePrivateCmsMediaPath } from '../src/cmsHelper.js';
import { store } from '../src/store.js';

let server: http.Server;
let baseUrl = '';
const createdCmsFiles: string[] = [];

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const SPOOFED_EXE = Buffer.from('MZ\x90\x00NotAnImagePayload', 'ascii');
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');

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

describe('Admin Website Setup & Content Management System (CMS)', () => {
  before(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const fn of createdCmsFiles) {
      const p = resolvePrivateCmsMediaPath(fn);
      if (p) {
        await fs.unlink(p).catch(() => {});
      }
    }
  });

  it('preserves all initial Home sections and all 26 Teachers on public pages', async () => {
    const homeRes = await request('/');
    assert.equal(homeRes.status, 200);
    assert.ok(homeRes.body.includes('منارة لاهوتية تعليمية'));
    assert.ok(homeRes.body.includes('مواعيد الدراسة ونظام الامتحانات'));
    assert.ok(homeRes.body.includes('مدة الدراسة والدرجة العلمية'));
    assert.ok(homeRes.body.includes('/images/slider/slide-1.jpeg'));

    const teachersRes = await request('/Home/Teachers');
    assert.equal(teachersRes.status, 200);
    assert.ok(teachersRes.body.includes('نيافة الحبر الجليل الأنبا مرقس'));
    assert.ok(teachersRes.body.includes('المُعلم صبحي توفيق'));
    const teacherCardsCount = (teachersRes.body.match(/data-teacher-uid="/g) || []).length;
    assert.equal(teacherCardsCount, 26);

    const aboutRes = await request('/Home/About');
    assert.equal(aboutRes.status, 200);
    assert.ok(aboutRes.body.includes('تأسست الكلية عام 1988'));
  });

  it('blocks non-Admin users from CMS management routes and Draft preview mode', async () => {
    const anonSetup = await request('/Admin/WebsiteSetup');
    assert.equal(anonSetup.status, 302);
    assert.ok(anonSetup.headers.get('location')?.includes('/Account/Login'));

    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    const studentSetup = await request('/Admin/WebsiteSetup', { cookie: studentCookie });
    assert.equal(studentSetup.status, 302);
    assert.ok(studentSetup.headers.get('location')?.includes('/Account/AccessDenied'));

    const studentPublish = await request('/Admin/WebsiteSetup/Publish', {
      method: 'POST',
      cookie: studentCookie,
    });
    assert.equal(studentPublish.status, 302);
    assert.ok(studentPublish.headers.get('location')?.includes('/Account/AccessDenied'));

    // Student passing ?preview=1 must not activate preview banner
    const studentPreview = await request('/?preview=1', { cookie: studentCookie });
    assert.equal(studentPreview.status, 200);
    assert.equal(studentPreview.body.includes('وضع معاينة المسودة'), false);
  });

  it('isolates Draft edits from public visitors until Publish, and supports Discard', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Add a draft Home section
    const saveSecRes = await request('/Admin/WebsiteSetup/Sections/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        pageKey: 'home',
        sectionType: 'custom_card',
        title: 'إعلان مؤتمر الصيف اللاهوتي',
        body: 'تفاصيل مؤتمر الصيف بالكلية الإكليريكية.',
        ctaText: 'سجل الآن',
        ctaUrl: 'javascript:alert(1)',
        isEnabled: true,
      }),
    });
    assert.equal(saveSecRes.status, 200);
    const savePayload = JSON.parse(saveSecRes.body);
    assert.equal(savePayload.ok, true);
    assert.equal(savePayload.publishState.hasUnpublishedChanges, true);
    // Unsafe CTA URL must be sanitized
    assert.equal(savePayload.section.ctaUrl, '#');

    // Public visitors must NOT see the draft section yet
    const publicBeforePublish = await request('/');
    assert.equal(publicBeforePublish.body.includes('إعلان مؤتمر الصيف اللاهوتي'), false);

    // Admin with ?preview=1 MUST see the draft section and preview bar
    const adminPreview = await request('/?preview=1', { cookie: adminCookie });
    assert.equal(adminPreview.status, 200);
    assert.ok(adminPreview.body.includes('وضع معاينة المسودة'));
    assert.ok(adminPreview.body.includes('إعلان مؤتمر الصيف اللاهوتي'));

    // Test Discard reverts Draft cleanly
    const discardRes = await request('/Admin/WebsiteSetup/Discard?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(discardRes.status, 200);
    const adminPreviewAfterDiscard = await request('/?preview=1', { cookie: adminCookie });
    assert.equal(adminPreviewAfterDiscard.body.includes('إعلان مؤتمر الصيف اللاهوتي'), false);

    // Re-add Draft section + update footer text and Publish
    const saveSec2 = await request('/Admin/WebsiteSetup/Sections/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        pageKey: 'home',
        sectionType: 'custom_card',
        title: 'قسم منشور جديد للكلية',
        body: 'نص معتمد بعد النشر مع حماية <script>alert("xss")</script>.',
        isEnabled: true,
      }),
    });
    assert.equal(saveSec2.status, 200);

    const saveTextRes = await request('/Admin/WebsiteSetup/Settings/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        footer_copyright: 'جميع الحقوق محفوظة © 2026 - كلية شبرا الخيمة',
      }),
    });
    assert.equal(saveTextRes.status, 200);

    const publishRes = await request('/Admin/WebsiteSetup/Publish?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(publishRes.status, 200);
    assert.equal(JSON.parse(publishRes.body).publishState.hasUnpublishedChanges, false);

    // Public home now renders published section safely escaped
    const publicAfterPublish = await request('/');
    assert.equal(publicAfterPublish.status, 200);
    assert.ok(publicAfterPublish.body.includes('قسم منشور جديد للكلية'));
    assert.ok(publicAfterPublish.body.includes('&lt;script&gt;alert(&#34;xss&#34;)&lt;/script&gt;'));
    assert.equal(publicAfterPublish.body.includes('<script>alert("xss")</script>'), false);
    assert.ok(publicAfterPublish.body.includes('جميع الحقوق محفوظة © 2026 - كلية شبرا الخيمة'));
  });

  it('supports Teacher CRUD, hide/show without deletion, and reordering without losing UIDs', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Add new teacher in Draft
    const addTeacherRes = await request('/Admin/WebsiteSetup/Teachers/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        name: 'د. بولس جرجس',
        academicTitle: 'أستاذ اللاهوت الرعوي',
        bio: 'مدرس مادة الرعاية الكنسية',
        imageUrl: '/images/teachers/crossiconesec.png',
        isVisible: true,
      }),
    });
    assert.equal(addTeacherRes.status, 200);
    const addedTeacher = JSON.parse(addTeacherRes.body).teacher;
    assert.ok(addedTeacher.uid);

    // Toggle hide on teacher-26 without deleting
    const toggleRes = await request('/Admin/WebsiteSetup/Teachers/teacher-26/Toggle?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(toggleRes.status, 200);
    assert.equal(JSON.parse(toggleRes.body).teacher.isVisible, false);

    // Move newly added teacher to first position
    const allDraftUids = store.cmsTeachers
      .filter((t) => t.stage === 'Draft')
      .map((t) => t.uid)
      .filter((u) => u !== addedTeacher.uid);
    const reordered = [addedTeacher.uid, ...allDraftUids];

    const reorderRes = await request('/Admin/WebsiteSetup/Teachers/Reorder?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderedUids: reordered }),
    });
    assert.equal(reorderRes.status, 200);

    // Publish
    await request('/Admin/WebsiteSetup/Publish?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });

    const teachersPage = await request('/Home/Teachers');
    assert.equal(teachersPage.status, 200);
    assert.ok(teachersPage.body.includes('د. بولس جرجس'));
    // Hidden teacher-26 must not appear publicly, yet still exists in Draft/Admin!
    assert.equal(teachersPage.body.includes('المُعلم صبحي توفيق'), false);
    assert.ok(store.cmsTeachers.some((t) => t.uid === 'teacher-26' && t.stage === 'Draft'));

    // Newly added teacher must appear before teacher-01
    const idxNew = teachersPage.body.indexOf('د. بولس جرجس');
    const idxFirst = teachersPage.body.indexOf('نيافة الحبر الجليل الأنبا مرقس');
    assert.ok(idxNew !== -1 && idxFirst !== -1 && idxNew < idxFirst);
  });

  it('validates Media Library uploads via magic bytes, guards active usage on delete, and serves safely', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Reject spoofed EXE file
    const badForm = new FormData();
    badForm.append('title', 'ملف خبيث');
    badForm.append('category', 'home');
    badForm.append('file', new Blob([SPOOFED_EXE], { type: 'image/png' }), 'bad.png');

    const badUpload = await request('/Admin/WebsiteSetup/Media/Upload?format=json', {
      method: 'POST',
      cookie: adminCookie,
      body: badForm,
    });
    assert.equal(badUpload.status, 400);

    // Reject PDF renamed as JPG
    const pdfForm = new FormData();
    pdfForm.append('title', 'ملف PDF');
    pdfForm.append('category', 'home');
    pdfForm.append('file', new Blob([VALID_PDF], { type: 'image/jpeg' }), 'doc.jpg');
    const pdfUpload = await request('/Admin/WebsiteSetup/Media/Upload?format=json', {
      method: 'POST',
      cookie: adminCookie,
      body: pdfForm,
    });
    assert.equal(pdfUpload.status, 400);

    // Valid PNG upload + responsive thumb
    const goodForm = new FormData();
    goodForm.append('title', 'صورة بانر صيفي');
    goodForm.append('category', 'home');
    goodForm.append('file', new Blob([VALID_PNG], { type: 'image/png' }), 'banner.png');
    goodForm.append('thumbFile', new Blob([VALID_PNG], { type: 'image/png' }), 'banner-thumb.png');

    const goodUpload = await request('/Admin/WebsiteSetup/Media/Upload?format=json', {
      method: 'POST',
      cookie: adminCookie,
      body: goodForm,
    });
    assert.equal(goodUpload.status, 200);
    const media = JSON.parse(goodUpload.body).media;
    createdCmsFiles.push(media.filename);
    if (media.thumbFilename) createdCmsFiles.push(media.thumbFilename);

    // Public read route serves image with nosniff and rejects traversal
    const imgRes = await request(media.url);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(imgRes.headers.get('content-type'), 'image/png');

    const travRes = await request('/CmsMedia/..%2Fpackage.json');
    assert.equal(travRes.status, 404);

    // Attach uploaded image to a section -> deletion must be blocked (409)
    const secRes = await request('/Admin/WebsiteSetup/Sections/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        pageKey: 'home',
        sectionType: 'custom_card',
        title: 'قسم يستخدم صورة مرفوعة',
        imageUrl: media.url,
        isEnabled: true,
      }),
    });
    assert.equal(secRes.status, 200);
    const secUid = JSON.parse(secRes.body).section.uid;

    const blockedDelete = await request(`/Admin/WebsiteSetup/Media/${media.id}/Delete?format=json`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(blockedDelete.status, 409);

    // Delete that draft section -> now media is unused and deletion succeeds + unlinks disk file
    await request(`/Admin/WebsiteSetup/Sections/${encodeURIComponent(secUid)}/Delete?format=json`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });

    const allowedDelete = await request(`/Admin/WebsiteSetup/Media/${media.id}/Delete?format=json`, {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(allowedDelete.status, 200);
    const afterDeleteImg = await request(media.url);
    assert.equal(afterDeleteImg.status, 404);
  });

  it('renders Teachers tab text controls, deferred Bootstrap modal initialization, and persists edited teacher & page text', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    const teachersTabRes = await request('/Admin/WebsiteSetup?tab=teachers', { cookie: adminCookie });
    assert.equal(teachersTabRes.status, 200);
    assert.ok(teachersTabRes.body.includes('التحكم في النصوص المكتوبة لصفحة المعلمين'));
    assert.ok(teachersTabRes.body.includes('name="teachers_page_subtitle"'));
    assert.ok(teachersTabRes.body.includes('name="returnTab" value="teachers"'));
    assert.ok(teachersTabRes.body.includes('js-edit-teacher'));
    assert.ok(teachersTabRes.body.includes('getOrCreateInstance'));
    assert.ok(teachersTabRes.body.includes('DOMContentLoaded'));

    // Ensure embedded JSON payload parses cleanly
    const payloadMatch = teachersTabRes.body.match(
      /<script type="application\/json" id="cmsPayloadData">([\s\S]*?)<\/script>/
    );
    assert.ok(payloadMatch && payloadMatch[1], 'Expected #cmsPayloadData script block');
    const parsedPayload = JSON.parse(payloadMatch[1].replace(/\\u003c/g, '<'));
    assert.ok(Array.isArray(parsedPayload.teachers) && parsedPayload.teachers.length >= 26);

    // Save Teachers page written text from the Teachers tab and check redirect
    const formBody = new URLSearchParams({
      returnTab: 'teachers',
      teachers_page_title: 'هيئة التدريس الموقرة',
      teachers_page_subtitle: 'نخبة من الآباء والأساتذة المتخصصين في العلوم اللاهوتية',
      teachers_meta_description: 'وصف محدث لصفحة المعلمين',
    });
    const saveTextsRes = await request('/Admin/WebsiteSetup/Settings/Save', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody.toString(),
    });
    assert.equal(saveTextsRes.status, 302);
    assert.equal(saveTextsRes.headers.get('location'), '/Admin/WebsiteSetup?tab=teachers');

    // Edit teacher-01 text in Draft
    const editTeacherRes = await request('/Admin/WebsiteSetup/Teachers/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        uid: 'teacher-01',
        name: 'نيافة الحبر الجليل الأنبا مرقس',
        academicTitle: 'عميد الكلية الإكليريكية',
        bio: 'رئيس مجلس الكلية وأستاذ مادة الروحانية واللاهوت الرعوي',
        imageUrl: '/images/teachers/anba-marcos.jpg',
        isVisible: true,
      }),
    });
    assert.equal(editTeacherRes.status, 200);

    // Verify Draft preview renders both updated page text and edited teacher text
    const previewRes = await request('/Home/Teachers?preview=1', { cookie: adminCookie });
    assert.equal(previewRes.status, 200);
    assert.ok(previewRes.body.includes('هيئة التدريس الموقرة'));
    assert.ok(previewRes.body.includes('نخبة من الآباء والأساتذة المتخصصين في العلوم اللاهوتية'));
    assert.ok(previewRes.body.includes('أستاذ مادة الروحانية واللاهوت الرعوي'));

    // Publish and verify public /Home/Teachers reflects edits
    const pubRes = await request('/Admin/WebsiteSetup/Publish?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(pubRes.status, 200);

    const publicTeachers = await request('/Home/Teachers');
    assert.equal(publicTeachers.status, 200);
    assert.ok(publicTeachers.body.includes('هيئة التدريس الموقرة'));
    assert.ok(publicTeachers.body.includes('نخبة من الآباء والأساتذة المتخصصين في العلوم اللاهوتية'));
    assert.ok(publicTeachers.body.includes('أستاذ مادة الروحانية واللاهوت الرعوي'));
  });

  it('supports multi-image modern gallery slider on About page banner with Draft/Publish isolation and URL sanitization', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Initial public About page renders single image cleanly without multi-slide controls
    const initialAbout = await request('/Home/About');
    assert.equal(initialAbout.status, 200);
    assert.ok(initialAbout.body.includes('about-gallery-shell'));
    assert.equal(initialAbout.body.includes('data-gallery-slider="1"'), false);

    // Admin saves multiple slides (including one uploaded PNG and one unsafe URL that must be stripped)
    const fd = new FormData();
    fd.append('uid', 'about-banner-2');
    fd.append('pageKey', 'about');
    fd.append('sectionKey', 'about_banner');
    fd.append('sectionType', 'hero');
    fd.append('title', 'معرض صور مقر الكلية');
    fd.append('isEnabled', 'true');
    fd.append(
      'galleryImagesJson',
      JSON.stringify([
        '/images/slider/slide-5.jpeg',
        '/images/slider/slide-3.jpeg',
        'javascript:alert(1)',
      ])
    );
    fd.append('galleryFiles', new Blob([VALID_PNG], { type: 'image/png' }), 'campus-photo.png');

    const saveRes = await request('/Admin/WebsiteSetup/Sections/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
      body: fd,
    });
    assert.equal(saveRes.status, 200);
    const savePayload = JSON.parse(saveRes.body);
    assert.equal(savePayload.ok, true);
    assert.equal(savePayload.section.items.length, 3);
    assert.equal(savePayload.section.imageUrl, '/images/slider/slide-5.jpeg');
    assert.equal(savePayload.section.items.some((u: string) => u.startsWith('javascript:')), false);
    const uploadedUrl: string = savePayload.section.items[2];
    assert.ok(uploadedUrl.startsWith('/CmsMedia/'));
    createdCmsFiles.push(uploadedUrl.slice('/CmsMedia/'.length));

    // Clean up any generated thumbnail from disk after test
    const mediaMatch = store.cmsMedia.find((m) => m.url === uploadedUrl);
    if (mediaMatch?.thumbFilename) createdCmsFiles.push(mediaMatch.thumbFilename);

    // Admin WebsiteSetup shows the gallery count badge and gallery editor panel
    const setupRes = await request('/Admin/WebsiteSetup?tab=home', { cookie: adminCookie });
    assert.equal(setupRes.status, 200);
    assert.ok(setupRes.body.includes('secGalleryPanel'));
    assert.ok(setupRes.body.includes('معرض صور (3)'));

    // Public About page MUST NOT show the new slides before Publish
    const publicBefore = await request('/Home/About');
    assert.equal(publicBefore.body.includes('data-gallery-slider="1"'), false);

    // Admin Draft preview MUST show the multi-slide slider with all 3 images
    const previewRes = await request('/Home/About?preview=1', { cookie: adminCookie });
    assert.equal(previewRes.status, 200);
    assert.ok(previewRes.body.includes('data-gallery-slider="1"'));
    assert.ok(previewRes.body.includes('1 / 3'));
    assert.ok(previewRes.body.includes('/images/slider/slide-5.jpeg'));
    assert.ok(previewRes.body.includes('/images/slider/slide-3.jpeg'));
    assert.ok(previewRes.body.includes(uploadedUrl));
    assert.ok(previewRes.body.includes('data-gallery-prev'));
    assert.ok(previewRes.body.includes('data-gallery-next'));
    assert.ok(previewRes.body.includes('data-gallery-thumb="2"'));

    // Publish and confirm public About page now displays the 3-image gallery slider
    const pubRes = await request('/Admin/WebsiteSetup/Publish?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
    assert.equal(pubRes.status, 200);

    const publicAfter = await request('/Home/About');
    assert.equal(publicAfter.status, 200);
    assert.ok(publicAfter.body.includes('data-gallery-slider="1"'));
    assert.ok(publicAfter.body.includes('1 / 3'));
    assert.ok(publicAfter.body.includes(uploadedUrl));
  });
});

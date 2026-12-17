// Run performance & smart-search tests against the isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import sharp from 'sharp';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { appCache } from '../src/cache.js';
import { resolvePrivateCmsMediaPath } from '../src/cmsHelper.js';
import { deriveThumbFilename } from '../src/imageService.js';
import {
  ALLOWED_PAGE_SIZES,
  buildPaginationQuery,
  getPaginationWindow,
  normalizePageSize,
  parsePaginationParams,
} from '../src/paginationHelper.js';
import { resolvePrivateAvatarPath } from '../src/profileHelper.js';
import { repo } from '../src/repo.js';
import {
  normalizeDigits,
  normalizeSearchText,
  scoreSearchMatch,
  shouldTriggerSuggest,
} from '../src/searchHelper.js';
import { store } from '../src/store.js';

let server: http.Server;
let baseUrl = '';
const createdAvatarFiles: string[] = [];
const createdCmsFiles: string[] = [];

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

describe('Performance Optimizations & Smart Search System', () => {
  const extraCreatedUserIds: number[] = [];
  const extraCreatedSubjectIds: number[] = [];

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
    for (const id of extraCreatedUserIds) {
      await repo.deleteUser(id).catch(() => {});
    }
    for (const id of extraCreatedSubjectIds) {
      await repo.deleteSubject(id).catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));

    for (const fn of createdAvatarFiles) {
      const p = resolvePrivateAvatarPath(fn);
      if (p) await fs.unlink(p).catch(() => {});
      const tp = resolvePrivateAvatarPath(deriveThumbFilename(fn));
      if (tp) await fs.unlink(tp).catch(() => {});
    }
    for (const fn of createdCmsFiles) {
      const p = resolvePrivateCmsMediaPath(fn);
      if (p) await fs.unlink(p).catch(() => {});
      const tp = resolvePrivateCmsMediaPath(deriveThumbFilename(fn));
      if (tp) await fs.unlink(tp).catch(() => {});
    }
  });

  it('1. Pagination helpers normalize allowed sizes and preserve query params', () => {
    assert.deepEqual(ALLOWED_PAGE_SIZES, [20, 50, 100]);
    assert.equal(normalizePageSize(50), 50);
    assert.equal(normalizePageSize(100), 100);
    assert.equal(normalizePageSize(17), 20);
    assert.equal(normalizePageSize('invalid'), 20);
    assert.deepEqual(parsePaginationParams({ page: '-3', pageSize: '50' }), { page: 1, pageSize: 50, offset: 0 });

    const qs = buildPaginationQuery({ q: 'جورج', gradeId: 1, pageSize: 50 }, { page: 2 });
    assert.ok(qs.includes('page=2'));
    assert.ok(qs.includes('pageSize=50'));
    assert.ok(qs.includes('gradeId=1'));

    const win = getPaginationWindow(5, 10);
    assert.equal(win[0], 1);
    assert.equal(win[win.length - 1], 10);
    assert.ok(win.includes('ellipsis'));
  });

  it('2. Server-side pagination works cleanly across /Students, /Admin/AllStudentsGrades, /Subjects, /Books, /Admin/Admissions, and /Student/Grades', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Seed 24 extra student records to span > 1 page at pageSize=20
    for (let i = 1; i <= 24; i++) {
      const uid = await repo.createUser({
        fullName: i === 5 ? 'إبراهيم ملاك الاختباري' : `طالب اختبار ترقيم ${i}`,
        code: `990${String(i).padStart(2, '0')}`,
        nationalId: `3000101010${String(1000 + i)}`,
        email: `paged.student.${i}@seminary.test`,
        password: 'Student@123',
        roleId: 3,
        gradeId: 4,
      });
      extraCreatedUserIds.push(uid);
    }

    const page1Res = await request('/Students?page=1&pageSize=20', { cookie: adminCookie });
    assert.equal(page1Res.status, 200);
    assert.ok(page1Res.body.includes('data-pagination-bar'));
    assert.ok(page1Res.body.includes('page=2'));
    assert.ok(!page1Res.body.includes('class="preloader"'), 'Blocking preloader must not wrap table');

    const page2Res = await request('/Students?page=2&pageSize=20', { cookie: adminCookie });
    assert.equal(page2Res.status, 200);
    assert.ok(page2Res.body.includes('data-pagination-bar'));

    const size50Res = await request('/Students?page=1&pageSize=50', { cookie: adminCookie });
    assert.equal(size50Res.status, 200);
    assert.ok(size50Res.body.includes('إبراهيم ملاك الاختباري'));

    const gradesAdminRes = await request('/Admin/AllStudentsGrades?page=1&pageSize=20&round=1', { cookie: adminCookie });
    assert.equal(gradesAdminRes.status, 200);
    assert.ok(gradesAdminRes.body.includes('data-pagination-bar'));
    assert.ok(!gradesAdminRes.body.includes('class="preloader"'));

    const subjectsRes = await request('/Subjects?page=1&pageSize=20', { cookie: adminCookie });
    assert.equal(subjectsRes.status, 200);
    assert.ok(subjectsRes.body.includes('data-pagination-bar'));

    const booksRes = await request('/Books?page=1&pageSize=20', { cookie: adminCookie });
    assert.equal(booksRes.status, 200);
    assert.ok(booksRes.body.includes('data-pagination-bar'));

    const admRes = await request('/Admin/Admissions?page=1&pageSize=20', { cookie: adminCookie });
    assert.equal(admRes.status, 200);

    const stuCookie = await loginAs('student@seminary.edu', 'student123');
    const myGradesRes = await request('/Student/Grades?year=2025', { cookie: stuCookie });
    assert.equal(myGradesRes.status, 200);
    assert.ok(myGradesRes.body.includes('overallPassedSubjects'));
    assert.ok(!myGradesRes.body.includes('data-pagination-bar'), '/Student/Grades must not render pagination');
  });

  it('3. sharp image optimization compresses large uploads to WebP, strips EXIF, generates thumbnails, and serves ?size=thumb', async () => {
    const stuCookie = await loginAs('student@seminary.edu', 'student123');
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Create a real 900x900 PNG buffer (~2.4 MB < 5 MB limit) with EXIF metadata using sharp
    const rawPng = await sharp({
      create: {
        width: 900,
        height: 900,
        channels: 3,
        background: { r: 165, g: 112, b: 64 },
      },
    })
      .withMetadata({ exif: { IFD0: { Copyright: 'SecretCameraSerial123' } } })
      .png({ compressionLevel: 0 })
      .toBuffer();

    // 3a. Profile Avatar upload for student id=2
    const avatarForm = new FormData();
    avatarForm.append('avatar', new Blob([rawPng], { type: 'image/png' }), 'big-photo.png');
    const avatarUpload = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: stuCookie,
      body: avatarForm,
    });
    assert.equal(avatarUpload.status, 302);

    const freshStudent = await repo.getUserById(2);
    assert.ok(freshStudent?.profilePicture, 'Avatar filename must be persisted');
    assert.ok(freshStudent!.profilePicture!.endsWith('.webp'), 'Real uploaded avatar must convert to .webp');
    createdAvatarFiles.push(freshStudent!.profilePicture!);

    const diskMain = resolvePrivateAvatarPath(freshStudent!.profilePicture!);
    const diskThumb = resolvePrivateAvatarPath(deriveThumbFilename(freshStudent!.profilePicture!));
    assert.ok(diskMain && diskThumb);

    const mainBytes = await fs.readFile(diskMain!);
    const thumbBytes = await fs.readFile(diskThumb!);
    assert.ok(mainBytes.length < rawPng.length, 'Optimized WebP must be strictly smaller than raw PNG');
    assert.ok(thumbBytes.length > 0 && thumbBytes.length <= mainBytes.length, 'Thumbnail WebP must exist and be compact');

    const mainMeta = await sharp(mainBytes).metadata();
    assert.equal(mainMeta.format, 'webp');
    assert.ok((mainMeta.width ?? 9999) <= 512, 'Avatar width resized to <= 512');
    assert.equal(mainMeta.exif, undefined, 'EXIF metadata must be stripped');

    const thumbRes = await request(
      `/Account/Avatar/2?size=thumb&v=${encodeURIComponent(freshStudent!.profilePicture!)}`,
      { cookie: stuCookie }
    );
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get('content-type'), 'image/webp');
    assert.ok((thumbRes.headers.get('cache-control') ?? '').includes('max-age='));

    // 3b. CMS Media upload produces optimized WebP + _thumb.webp
    const mediaForm = new FormData();
    mediaForm.append('title', 'صورة اختبار الأداء');
    mediaForm.append('category', 'home');
    mediaForm.append('file', new Blob([rawPng], { type: 'image/png' }), 'hero-test.png');
    const mediaUpload = await request('/Admin/WebsiteSetup/Media/Upload?format=json', {
      method: 'POST',
      cookie: adminCookie,
      body: mediaForm,
    });
    assert.equal(mediaUpload.status, 200);
    const json = JSON.parse(mediaUpload.body);
    assert.equal(json.ok, true);
    assert.ok(json.media && typeof json.media.url === 'string');
    assert.ok(String(json.media.url).endsWith('.webp'));
    assert.ok(String(json.media.thumbUrl).endsWith('.webp'));
    assert.notEqual(json.media.thumbUrl, json.media.url);
    assert.ok((json.media.sizeBytes ?? Infinity) < rawPng.length);
    createdCmsFiles.push(path.basename(json.media.url));
    createdCmsFiles.push(path.basename(json.media.thumbUrl));
    if (json.media.id) {
      await repo.deleteCmsMedia(Number(json.media.id)).catch(() => {});
    }

    // 3c. Home, About & Teachers pages emit progressive <picture> WebP + below-the-fold lazy loading + srcset
    const homeRes = await request('/Home/Index');
    assert.equal(homeRes.status, 200);
    assert.ok(homeRes.body.includes('<picture>'));
    assert.ok(homeRes.body.includes('type="image/webp"'));
    assert.ok(homeRes.body.includes('fetchpriority="high"'));

    const aboutRes = await request('/Home/About');
    assert.equal(aboutRes.status, 200);
    assert.ok(aboutRes.body.includes('type="image/webp"'));
    assert.ok(aboutRes.body.includes('loading="lazy"'));

    const teachersRes = await request('/Home/Teachers');
    assert.equal(teachersRes.status, 200);
    assert.ok(teachersRes.body.includes('type="image/webp"'));
    assert.ok(teachersRes.body.includes('loading="lazy"'));
    assert.ok(teachersRes.body.includes('sizes='));

    // 3d. Authenticated navbar uses compact ?size=thumb avatar
    const dashRes = await request('/Admin/Dashboard', { cookie: adminCookie });
    assert.equal(dashRes.status, 200);
    if (dashRes.body.includes('/Account/Avatar/')) {
      assert.ok(dashRes.body.includes('?size=thumb'));
    }

    // 3e. Real >128B admission photo upload compresses to WebP and strips EXIF
    const admPage = await request('/Admission');
    assert.equal(admPage.status, 200);
    const tokMatch = admPage.body.match(/name="formToken"\s+value="([^"]+)"/);
    assert.ok(tokMatch && tokMatch[1]);
    const admFd = new FormData();
    const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
    admFd.append('formToken', tokMatch[1]);
    admFd.append('fullName', 'متقدم اختبار تحسين الصور');
    admFd.append('phone', '01155556666');
    admFd.append('dateOfBirth', '2000-01-01');
    admFd.append('qualification', 'بكالوريوس تجارة');
    admFd.append('church', 'كنيسة مارمرقس');
    admFd.append('diocese', 'شبرا الخيمة');
    admFd.append('serviceName', 'خدمة ابتدائي');
    admFd.append('confessionFather', 'أبونا مرقس');
    admFd.append('recommendationLetter', new Blob([validPdf], { type: 'application/pdf' }), 'rec.pdf');
    admFd.append('nationalIdImage', new Blob([validPdf], { type: 'application/pdf' }), 'id.pdf');
    admFd.append('personalPhoto', new Blob([rawPng], { type: 'image/png' }), 'camera.png');
    admFd.append('qualificationCertificate', new Blob([validPdf], { type: 'application/pdf' }), 'deg.pdf');

    const admPost = await request('/Admission', {
      method: 'POST',
      cookie: admPage.cookie,
      body: admFd,
    });
    assert.equal(admPost.status, 302);
    const createdAdm = store.admissionRequests.find((r) => r.phone === '01155556666');
    assert.ok(createdAdm);
    assert.equal(createdAdm!.documents.personalPhoto.mimeType, 'image/webp');
    assert.ok(createdAdm!.documents.personalPhoto.sizeBytes < rawPng.length);
    const admIdx = store.admissionRequests.indexOf(createdAdm!);
    if (admIdx >= 0) store.admissionRequests.splice(admIdx, 1);
    for (const d of Object.values(createdAdm!.documents)) {
      const admDirFile = path.join(process.cwd(), 'private_uploads', 'admissions', d.storedFilename);
      await fs.unlink(admDirFile).catch(() => {});
    }
  });

  it('4. In-memory TTL caching hits repeatedly on static lookups, invalidates on mutations, and keeps Draft CMS uncached', async () => {
    appCache.clear();
    appCache.resetCacheStats();

    await repo.getAllGrades();
    const afterFirst = appCache.getCacheStats();
    assert.equal(afterFirst.misses, 1);
    assert.equal(afterFirst.hits, 0);

    await repo.getAllGrades();
    const afterSecond = appCache.getCacheStats();
    assert.equal(afterSecond.hits, 1);

    const beforeSubj = await repo.getAllSubjects();
    await repo.getAllSubjects();
    assert.ok(appCache.getCacheStats().hits >= 2);

    const createdId = await repo.createSubject({
      name: 'مادة اختبار الكاش المؤقت',
      gradeId: 4,
      maxScore: 100,
      minScore: 50,
    });
    extraCreatedSubjectIds.push(createdId);

    const afterMutate = await repo.getAllSubjects();
    assert.equal(afterMutate.length, beforeSubj.length + 1);

    const pub1 = await repo.getCmsSettings('Published');
    const pub2 = await repo.getCmsSettings('Published');
    assert.equal(pub1.header_title_ar, pub2.header_title_ar);
    const hitsBeforeDraft = appCache.getCacheStats().hits;
    await repo.getCmsSettings('Draft');
    const hitsAfterDraft = appCache.getCacheStats().hits;
    assert.equal(hitsAfterDraft, hitsBeforeDraft, 'Draft CMS settings must bypass public Published cache');
  });

  it('5. Smart Search Arabic/English/digit normalization, ranking, deduplication, and strict role isolation', async () => {
    assert.equal(normalizeDigits('٧٤١'), '741');
    assert.equal(normalizeSearchText('إبراهيم الكلية'), normalizeSearchText('ابراهيم الكليه'));
    assert.equal(shouldTriggerSuggest('7'), true);
    assert.equal(shouldTriggerSuggest('٧'), true);
    assert.equal(shouldTriggerSuggest('ا'), false);
    assert.equal(shouldTriggerSuggest('اب'), true);
    assert.ok(
      scoreSearchMatch({ queryNorm: '741', primaryText: 'جورج ميخائيل', exactIdentifiers: ['741'] }) >
        scoreSearchMatch({ queryNorm: '741', primaryText: 'طالب آخر 17410' })
    );

    // Unauthenticated API calls blocked
    const unauthApi = await request('/Api/Search/Suggest?q=741');
    assert.equal(unauthApi.status, 401);

    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const stuCookie = await loginAs('student@seminary.edu', 'student123');
    const docCookie = await loginAs('doctor@seminary.edu', 'doctor123');

    // Admin search with Arabic numerals ٧٤١ resolves student code 741 at top, zero duplicates
    const adminSuggestCode = await request('/Api/Search/Suggest?q=' + encodeURIComponent('٧٤١'), {
      cookie: adminCookie,
    });
    assert.equal(adminSuggestCode.status, 200);
    const codeData = JSON.parse(adminSuggestCode.body);
    assert.equal(codeData.ok, true);
    assert.ok(codeData.suggestions.length >= 1);
    assert.equal(codeData.suggestions[0].entityType, 'students');
    assert.ok(
      codeData.suggestions[0].title.includes('جورج') || codeData.suggestions[0].subtitle.includes('741')
    );

    const seenKeys = new Set(codeData.suggestions.map((s: any) => String(s.id)));
    assert.equal(seenKeys.size, codeData.suggestions.length, 'Suggestions must have zero duplicates');

    // Admin Arabic Alef normalization: search 'ابراهيم' matches 'إبراهيم ملاك الاختباري'
    const adminSuggestAlef = await request('/Api/Search/Suggest?q=' + encodeURIComponent('ابراهيم'), {
      cookie: adminCookie,
    });
    assert.equal(adminSuggestAlef.status, 200);
    const alefData = JSON.parse(adminSuggestAlef.body);
    assert.ok(
      alefData.suggestions.some((s: any) => String(s.title).includes('إبراهيم ملاك الاختباري')),
      'Arabic normalization must match إبراهيم when querying ابراهيم'
    );

    // Combined filters on dedicated /Search page
    const adminSearchPage = await request(
      '/Search?q=' + encodeURIComponent('جورج') + '&entity=students&gradeId=1',
      { cookie: adminCookie }
    );
    assert.equal(adminSearchPage.status, 200);
    assert.ok(adminSearchPage.body.includes('البحث الذكي والتصفية المتقدمة'));
    assert.ok(adminSearchPage.body.includes('جورج'));
    assert.ok(adminSearchPage.body.includes('searchPendingSkeleton'));

    // STRICT ROLE ISOLATION:
    // Student (George, id=2, code=741) must NEVER see Student 742 (Mina, id=3) or Admissions or other users
    const stuSuggestOther = await request('/Api/Search/Suggest?q=742', { cookie: stuCookie });
    assert.equal(stuSuggestOther.status, 200);
    const stuOtherData = JSON.parse(stuSuggestOther.body);
    assert.equal(stuOtherData.suggestions.length, 0, 'Student must not see other students in Suggest');

    const stuSearchAdmissions = await request('/Search?q=010&entity=admissions', { cookie: stuCookie });
    assert.equal(stuSearchAdmissions.status, 200);
    assert.ok(!stuSearchAdmissions.body.includes('ADM-'), 'Student must not access admission requests via Search');

    // Student CAN find books in their own grade (grade 1)
    const firstBook = store.books.find((b) => b.gradeId === 1);
    if (firstBook) {
      const stuSuggestBook = await request(
        '/Api/Search/Suggest?q=' + encodeURIComponent(firstBook.title.slice(0, 6)),
        { cookie: stuCookie }
      );
      assert.equal(stuSuggestBook.status, 200);
      const bookData = JSON.parse(stuSuggestBook.body);
      assert.ok(bookData.suggestions.some((s: any) => s.entityType === 'books'));
    }

    // Doctor must NEVER access Student PII (code 741 / nationalId) or Admissions
    const docSuggestStudent = await request('/Api/Search/Suggest?q=741', { cookie: docCookie });
    assert.equal(docSuggestStudent.status, 200);
    const docStudentData = JSON.parse(docSuggestStudent.body);
    assert.equal(
      docStudentData.suggestions.filter(
        (s: any) => s.entityType === 'students' || s.entityType === 'admissions'
      ).length,
      0,
      'Doctor must not access student PII or admissions in search'
    );
  });
});

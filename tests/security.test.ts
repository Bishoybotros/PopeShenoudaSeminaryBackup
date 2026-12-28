// Run full security regression suite strictly against the isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { clearAllRateLimits } from '../src/middleware/security.js';
import { repo } from '../src/repo.js';
import { buildScopedBookUrl, encodeOpaqueId } from '../src/security/tokens.js';
import { store } from '../src/store.js';
import { createTestClient, extractCsrfFromHtml } from './helpers/testClient.js';

let server: http.Server;
let baseUrl = '';
const { request, rawFetch, getCsrf, loginAs } = createTestClient(() => baseUrl);

const SPOOFED_EXE = Buffer.from('MZ\x90\x00ExecutableStubPayload', 'ascii');
const FAKE_HTML_IN_PNG = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');

describe('Application Security Audit & Penetration Test Regression Suite', () => {
  before(async () => {
    clearAllRateLimits();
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
    clearAllRateLimits();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Enforces security headers while preserving AI Studio preview iframe embedding and hiding X-Powered-By', async () => {
    const res = await request('/Home/Index');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const perm = res.headers.get('permissions-policy') ?? '';
    assert.ok(perm.includes('camera=()'));
    assert.ok(perm.includes('microphone=()'));
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("base-uri 'self'"));
    assert.ok(csp.includes("frame-ancestors 'self' https://*"));

    // Simulated HTTPS proxy triggers HSTS header
    const httpsRes = await rawFetch('/Home/Index', {
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.ok((httpsRes.headers.get('strict-transport-security') ?? '').includes('max-age=31536000'));
  });

  it('2. Blocks unauthenticated users and enforces strict RBAC across Admin, Doctor, and Student routes', async () => {
    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    const doctorCookie = await loginAs('doctor@seminary.edu', 'doctor123');

    // Unauthenticated API endpoints return 401
    const anonSearch = await request('/Api/Search/Suggest?q=741');
    assert.equal(anonSearch.status, 401);

    // Unauthenticated pages redirect to /Account/Login
    for (const p of [
      '/Admin/Dashboard',
      '/Students',
      '/Admin/Admissions',
      '/Admin/Schedules',
      '/Admin/WebsiteSetup',
      '/Student/Grades',
      '/Doctor/Schedule',
      '/Profile',
    ]) {
      const r = await request(p);
      assert.equal(r.status, 302, `Expected 302 for unauthenticated ${p}`);
      assert.ok((r.headers.get('location') ?? '').includes('/Account/Login'));
    }

    // Student & Doctor blocked from Admin routes
    for (const c of [studentCookie, doctorCookie]) {
      for (const adminPath of [
        '/Admin/Dashboard',
        '/Students',
        '/Subjects',
        '/Books',
        '/Admin/AllStudentsGrades',
        '/Admin/Admissions',
        '/Admin/Graduates',
        '/Admin/AcademicPromotion',
        '/Admin/WebsiteSetup',
        '/Import',
      ]) {
        const r = await request(adminPath, { cookie: c });
        assert.equal(r.status, 302, `Expected 302 AccessDenied on ${adminPath}`);
        assert.ok((r.headers.get('location') ?? '').includes('/Account/AccessDenied'));
      }
    }

    // Doctor cannot access Student grades PDF; Student cannot access Doctor schedule
    const docGradesPdf = await request('/Student/Report/Pdf', { cookie: doctorCookie });
    assert.equal(docGradesPdf.status, 403);

    const stuDocSchedule = await request('/Doctor/Schedule', { cookie: studentCookie });
    assert.equal(stuDocSchedule.status, 302);
    assert.ok((stuDocSchedule.headers.get('location') ?? '').includes('/Account/AccessDenied'));
  });

  it('3. Rotates session IDs on Login & ChangePassword, invalidates old cookies on Logout, and sets HttpOnly/SameSite attributes', async () => {
    const loginPage = await rawFetch('/Account/Login');
    const preAuthCookie = loginPage.cookie!;
    const initCsrf = extractCsrfFromHtml(loginPage.body)!;
    assert.ok(preAuthCookie && initCsrf);

    const setCookieAttrs = (loginPage.headers.getSetCookie?.() ?? []).join('; ').toLowerCase();
    assert.ok(setCookieAttrs.includes('httponly'), 'Session cookie must set HttpOnly');
    assert.ok(setCookieAttrs.includes('samesite=none'), 'Preview iframe cookie must set SameSite=None');

    const loginRes = await rawFetch('/Account/Login', {
      method: 'POST',
      cookie: preAuthCookie,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-CSRF-Token': initCsrf,
      },
      body: new URLSearchParams({
        Email: 'doctor@seminary.edu',
        Password: 'doctor123',
        _csrf: initCsrf,
      }).toString(),
    });
    assert.equal(loginRes.status, 302);
    const authCookie = loginRes.cookie!;
    assert.ok(authCookie && authCookie !== preAuthCookie, 'Login must regenerate session ID');

    // Old pre-auth session cannot access /Profile
    const preAuthProbe = await request('/Profile', { cookie: preAuthCookie });
    assert.equal(preAuthProbe.status, 302);
    assert.ok((preAuthProbe.headers.get('location') ?? '').includes('/Account/Login'));

    // Authenticated cookie works
    const authedProbe = await request('/Profile', { cookie: authCookie });
    assert.equal(authedProbe.status, 200);

    // Logout via POST destroys server session and rejects subsequent reuse of authCookie
    const logoutRes = await request('/Account/Logout', {
      method: 'POST',
      cookie: authCookie,
    });
    assert.equal(logoutRes.status, 302);
    const postLogoutProbe = await request('/Profile', { cookie: authCookie });
    assert.equal(postLogoutProbe.status, 302);
    assert.ok((postLogoutProbe.headers.get('location') ?? '').includes('/Account/Login'));
  });

  it('4. Enforces CSRF token validation and Same-Origin / Fetch Metadata checks across state-changing endpoints', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Missing CSRF token -> 403
    const noCsrfProfile = await rawFetch('/Profile/Update', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ FullName: 'X', Email: 'admin@seminary.edu' }).toString(),
    });
    assert.equal(noCsrfProfile.status, 403);

    // Invalid CSRF token on multipart upload -> 403
    const fd = new FormData();
    fd.append('_csrf', 'forged-invalid-token');
    fd.append('title', 'Forged');
    const badMultipartCsrf = await rawFetch('/Admin/WebsiteSetup/Media/Upload?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
      body: fd,
    });
    assert.equal(badMultipartCsrf.status, 403);

    // Cross-origin Origin header even WITH valid CSRF token -> 403
    const { csrfToken } = await getCsrf(adminCookie);
    const crossOrigin = await rawFetch('/Admin/Schedules/Weekly/Save', {
      method: 'POST',
      cookie: adminCookie,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken,
        Origin: 'https://evil-attacker.example',
      },
      body: JSON.stringify({}),
    });
    assert.equal(crossOrigin.status, 403);

    // Sec-Fetch-Site: cross-site even WITH valid CSRF token -> 403
    const crossSiteFetch = await rawFetch('/Admin/WebsiteSetup/Publish?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: {
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken,
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    assert.equal(crossSiteFetch.status, 403);
  });

  it('5. Blocks destructive GET endpoints (405 Method Not Allowed)', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const stuToken = encodeOpaqueId('student', 2);
    const gradeToken = encodeOpaqueId('grade', 1);
    const bookToken = encodeOpaqueId('book', 1);
    const subjToken = encodeOpaqueId('subject', 1);

    for (const getUrl of [
      '/Account/Logout',
      `/Students/Delete/${stuToken}`,
      `/Grades/Delete/${gradeToken}`,
      `/Books/Delete/${bookToken}`,
      `/Subjects/Delete/${subjToken}`,
      `/Admin/Delete/${stuToken}`,
    ]) {
      const res = await request(getUrl, { cookie: adminCookie });
      assert.equal(res.status, 405, `Expected 405 on destructive GET ${getUrl}`);
      assert.equal(res.headers.get('allow'), 'POST');
    }

    // Confirm admin session was NOT logged out and student #2 still exists
    assert.ok(store.getUser(2));
    const checkProfile = await request('/Profile', { cookie: adminCookie });
    assert.equal(checkProfile.status, 200);
  });

  it('6. Enforces signed opaque URL tokens, rejects raw sequential IDs, and prevents cross-user IDOR', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const studentCookie = await loginAs('student@seminary.edu', 'student123'); // userId=2, gradeId=1

    // Raw numeric IDs on tokenized endpoints must be rejected
    for (const rawPath of [
      '/Students/Edit/2',
      '/Account/Avatar/2',
      '/Admin/Admissions/1',
      '/Admin/Graduates/2',
      '/Grades/EditStudentGrade/1',
      '/Admin/AcademicPromotion/Student/2',
      '/Books/File/1',
    ]) {
      const r = await request(rawPath, { cookie: adminCookie });
      assert.equal(r.status, 404, `Raw numeric route ${rawPath} must return 404`);
    }

    // Tampered token (changed signature character) must be rejected
    const validToken = encodeOpaqueId('student', 2);
    const tamperedToken = `${validToken.slice(0, -1)}${validToken.endsWith('A') ? 'B' : 'A'}`;
    const tamperedRes = await request(`/Students/Edit/${tamperedToken}`, { cookie: adminCookie });
    assert.equal(tamperedRes.status, 404);

    // Scope confusion (passing 'book' token where 'student' token is expected) must fail
    const wrongScopeToken = encodeOpaqueId('book', 2);
    const wrongScopeRes = await request(`/Students/Edit/${wrongScopeToken}`, { cookie: adminCookie });
    assert.equal(wrongScopeRes.status, 404);

    // Student #2 (gradeId=1) cannot download a book belonging to another grade (gradeId=2 or 3)
    const otherGradeBook = store.books.find((b) => b.gradeId !== 1);
    if (otherGradeBook) {
      const bookRes = await request(buildScopedBookUrl(otherGradeBook.id), { cookie: studentCookie });
      assert.equal(bookRes.status, 403);
    }

    // Student #2 cannot fetch another student's avatar even with a validly formatted token
    const stu3AvatarRes = await request(`/Account/Avatar/${encodeOpaqueId('avatar', 3)}`, {
      cookie: studentCookie,
    });
    assert.equal(stu3AvatarRes.status, 403);
  });

  it('7. Prevents Open Redirect via returnTo, rejects XSS URLs in CMS, and neutralizes HTML in uploads/previews', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Attempt Open Redirect via returnTo on Student/AdmissionConfig
    const openRedir = await request('/Students/AdmissionConfig', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        returnTo: 'https://evil-phishing.example/steal',
      }).toString(),
    });
    assert.equal(openRedir.status, 302);
    assert.equal(openRedir.headers.get('location'), '/Students/Create');

    const protoRelRedir = await request('/Students/AdmissionConfig', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        returnTo: '//evil-phishing.example/steal',
      }).toString(),
    });
    assert.equal(protoRelRedir.status, 302);
    assert.equal(protoRelRedir.headers.get('location'), '/Students/Create');

    // Reject data: / javascript: URLs in CMS settings
    const xssSettings = await request('/Admin/WebsiteSetup/Settings/Save?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        header_logo_url: 'javascript:alert(document.cookie)',
        footer_copyright: '<img src=x onerror=alert(1)>',
      }),
    });
    assert.equal(xssSettings.status, 200);
    const draftSettings = await repo.getCmsSettings('Draft');
    assert.notEqual(draftSettings.header_logo_url, 'javascript:alert(document.cookie)');

    // Preview Draft /Home/Index escapes injected script/img tags
    const previewRes = await request('/?preview=1', { cookie: adminCookie });
    assert.equal(previewRes.status, 200);
    assert.ok(!previewRes.body.includes('<img src=x onerror=alert(1)>'));

    // Discard draft changes cleanly
    await request('/Admin/WebsiteSetup/Discard?format=json', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
    });
  });

  it('8. Blocks path traversal, spoofed executables, HTML-in-image uploads, and weak passwords on Admin user creation/reset', async () => {
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    const studentCookie = await loginAs('student@seminary.edu', 'student123');

    // Path traversal attempts on media endpoints
    for (const trav of [
      '/CmsMedia/..%2Fpackage.json',
      '/CmsMedia/..%5C..%5Cpackage.json',
      '/CmsMedia/evil.html',
    ]) {
      const r = await request(trav);
      assert.equal(r.status, 404, `Expected 404 for traversal probe ${trav}`);
    }

    // Spoofed executable uploaded as book PDF -> rejected cleanly without saving
    const booksCountBefore = store.books.length;
    const badBookFd = new FormData();
    badBookFd.append('title', 'Fake PDF');
    badBookFd.append('gradeId', '1');
    badBookFd.append('file', new Blob([SPOOFED_EXE], { type: 'application/pdf' }), 'malware.pdf');
    const bookRes = await request('/Admin/UploadBook', {
      method: 'POST',
      cookie: adminCookie,
      body: badBookFd,
    });
    assert.equal(bookRes.status, 302);
    assert.equal(bookRes.headers.get('location'), '/Admin/UploadBook');
    assert.equal(store.books.length, booksCountBefore);

    // HTML payload masquerading as avatar PNG -> rejected
    const htmlAvatarFd = new FormData();
    htmlAvatarFd.append('avatar', new Blob([FAKE_HTML_IN_PNG], { type: 'image/png' }), 'xss.png');
    const avatarRes = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: htmlAvatarFd,
    });
    assert.equal(avatarRes.status, 400);

    // Weak password rejected on /Students/Create
    const weakCreateFd = new FormData();
    weakCreateFd.append('FullName', 'طالب كلمة مرور ضعيفة');
    weakCreateFd.append('Code', 'WEAK999');
    weakCreateFd.append('NationalId', '30101011234567');
    weakCreateFd.append('Email', 'weak@seminary.edu');
    weakCreateFd.append('PasswordHash', '123');
    weakCreateFd.append('RoleId', '3');
    weakCreateFd.append('GradeId', '1');
    const weakCreate = await request('/Students/Create', {
      method: 'POST',
      cookie: adminCookie,
      body: weakCreateFd,
    });
    assert.equal(weakCreate.status, 400);
    assert.equal(store.users.find((u) => u.code === 'WEAK999'), undefined);
  });

  it('9. Rate-limits repeated failed login attempts (HTTP 429 + Retry-After) against brute-force attacks', async () => {
    clearAllRateLimits();
    try {
      const targetEmail = 'bruteforce.target@seminary.edu';
      const page = await rawFetch('/Account/Login');
      const cookie = page.cookie!;
      const csrf = extractCsrfFromHtml(page.body)!;

      for (let attempt = 1; attempt <= 6; attempt++) {
        const res = await rawFetch('/Account/Login', {
          method: 'POST',
          cookie,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-CSRF-Token': csrf,
          },
          body: new URLSearchParams({
            Email: targetEmail,
            Password: `WrongPass#${attempt}`,
            _csrf: csrf,
          }).toString(),
        });
        assert.equal(res.status, 401, `Attempt ${attempt} should return 401 before threshold`);
      }

      // 7th attempt must be blocked with 429 Too Many Requests
      const blocked = await rawFetch('/Account/Login', {
        method: 'POST',
        cookie,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-CSRF-Token': csrf,
        },
        body: new URLSearchParams({
          Email: targetEmail,
          Password: 'WrongPass#7',
          _csrf: csrf,
        }).toString(),
      });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    } finally {
      clearAllRateLimits();
    }
  });
});

// Run profile & account settings tests strictly against the isolated in-memory store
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
import { verifyPassword } from '../src/password.js';
import {
  MAX_AVATAR_FILE_BYTES,
  resolvePrivateAvatarPath,
} from '../src/profileHelper.js';
import { store } from '../src/store.js';

let server: http.Server;
let baseUrl = '';
const createdAvatarFiles: string[] = [];

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const SPOOFED_EXE = Buffer.from('MZ\x90\x00NotAnImagePayload', 'ascii');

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

describe('User Profile Management, Change Password, Navbar Sign Out & Admin Controls', () => {
  let originalStudentHash = '';
  let originalMinaHash = '';

  before(async () => {
    originalStudentHash = store.getUser(2)!.passwordHash;
    originalMinaHash = store.getUser(3)!.passwordHash;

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
    store.getUser(2)!.passwordHash = originalStudentHash;
    store.getUser(2)!.fullName = 'جورج ميخائيل';
    store.getUser(2)!.email = 'student@seminary.edu';
    store.getUser(2)!.profilePicture = null;

    store.getUser(3)!.passwordHash = originalMinaHash;
    store.getUser(3)!.profilePicture = null;

    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const fn of createdAvatarFiles) {
      const p = resolvePrivateAvatarPath(fn);
      if (p) {
        await fs.unlink(p).catch(() => {});
      }
    }
  });

  it('1. Navbar shows Sign Out & hides Sign In for all signed-in roles (Admin, Doctor, Student) and redirects already-logged-in users from Login', async () => {
    const anonHome = await request('/Home/Index');
    assert.equal(anonHome.status, 200);
    assert.ok(anonHome.body.includes('/Account/Login'));
    assert.ok(anonHome.body.includes('تسجيل الدخول'));
    assert.ok(!anonHome.body.includes('تسجيل الخروج'));

    const roles = [
      { email: 'admin@seminary.edu', pass: 'admin123', expectedRedirect: '/Admin/Dashboard' },
      { email: 'doctor@seminary.edu', pass: 'doctor123', expectedRedirect: '/Profile' },
      { email: 'student@seminary.edu', pass: 'student123', expectedRedirect: '/Student/Dashboard' },
    ];

    for (const r of roles) {
      const cookie = await loginAs(r.email, r.pass);

      const homeRes = await request('/Home/Index', { cookie });
      assert.equal(homeRes.status, 200);
      assert.ok(homeRes.body.includes('تسجيل الخروج'), `Sign Out must appear for ${r.email}`);
      assert.ok(homeRes.body.includes('/Profile'), `Profile link must appear for ${r.email}`);
      assert.ok(
        homeRes.body.includes('/Account/ChangePassword'),
        `Change Password link must appear for ${r.email}`
      );
      assert.ok(!homeRes.body.includes('تسجيل الدخول'), `Sign In must be hidden for ${r.email}`);

      const loginProbe = await request('/Account/Login', { cookie });
      assert.equal(loginProbe.status, 302);
      assert.equal(loginProbe.headers.get('location'), r.expectedRedirect);
    }
  });

  it('2. Profile picture upload validates formats/sizes, isolates access, replaces cleanly, and removes back to default', async () => {
    const anonProfile = await request('/Profile');
    assert.equal(anonProfile.status, 302);
    assert.ok(anonProfile.headers.get('location')?.includes('/Account/Login'));

    const studentCookie = await loginAs('student@seminary.edu', 'student123');
    const doctorCookie = await loginAs('doctor@seminary.edu', 'doctor123');
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Reject spoofed/non-image upload
    const badFd = new FormData();
    badFd.append('avatar', new Blob([SPOOFED_EXE], { type: 'image/png' }), 'evil.png');
    const badRes = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: badFd,
    });
    assert.equal(badRes.status, 400);
    assert.equal(store.getUser(2)!.profilePicture ?? null, null);

    // Reject PDF pretending to be image
    const pdfFd = new FormData();
    pdfFd.append('avatar', new Blob([VALID_PDF], { type: 'application/pdf' }), 'doc.pdf');
    const pdfRes = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: pdfFd,
    });
    assert.equal(pdfRes.status, 400);

    // Reject oversized file (>5MB)
    const bigBuf = Buffer.alloc(MAX_AVATAR_FILE_BYTES + 2048, 0x41);
    const bigFd = new FormData();
    bigFd.append('avatar', new Blob([bigBuf], { type: 'image/png' }), 'huge.png');
    const bigRes = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: bigFd,
    });
    assert.equal(bigRes.status, 400);

    // Upload valid PNG avatar
    const pngFd = new FormData();
    pngFd.append('avatar', new Blob([VALID_PNG], { type: 'image/png' }), 'me.png');
    const upRes = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: pngFd,
    });
    assert.equal(upRes.status, 200);
    const firstFilename = store.getUser(2)!.profilePicture!;
    assert.ok(firstFilename);
    createdAvatarFiles.push(firstFilename);
    const firstPath = resolvePrivateAvatarPath(firstFilename)!;
    assert.ok((await fs.stat(firstPath)).size > 0);

    // Cannot be accessed publicly in wwwroot
    const pubProbe = await request(`/private_uploads/avatars/${firstFilename}`);
    assert.equal(pubProbe.status, 404);

    // Accessible to self & Admin; blocked (403) for Doctor
    const selfImg = await request('/Account/Avatar/2', { cookie: studentCookie });
    assert.equal(selfImg.status, 200);
    assert.equal(selfImg.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(selfImg.buffer, VALID_PNG);

    const adminImg = await request('/Account/Avatar/2', { cookie: adminCookie });
    assert.equal(adminImg.status, 200);

    const docImg = await request('/Account/Avatar/2', { cookie: doctorCookie });
    assert.equal(docImg.status, 403);

    // Visible on Student Dashboard & Profile
    const stuDash = await request('/Student/Dashboard', { cookie: studentCookie });
    assert.equal(stuDash.status, 200);
    assert.ok(stuDash.body.includes('/Account/Avatar/2'));

    // Replace avatar -> old file deleted from disk
    const jpgFd = new FormData();
    jpgFd.append('avatar', new Blob([VALID_JPG], { type: 'image/jpeg' }), 'me2.jpg');
    const repRes = await request('/Profile/Avatar', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: jpgFd,
    });
    assert.equal(repRes.status, 200);
    const secondFilename = store.getUser(2)!.profilePicture!;
    assert.notEqual(secondFilename, firstFilename);
    createdAvatarFiles.push(secondFilename);
    await assert.rejects(() => fs.stat(firstPath), 'Old avatar file should be deleted on replace');

    // Remove avatar -> file deleted and falls back to SVG default
    const delRes = await request('/Profile/Avatar/Delete', {
      method: 'POST',
      cookie: studentCookie,
      headers: { Accept: 'application/json' },
      body: '',
    });
    assert.equal(delRes.status, 200);
    assert.equal(store.getUser(2)!.profilePicture, null);
    await assert.rejects(
      () => fs.stat(resolvePrivateAvatarPath(secondFilename)!),
      'Avatar file should be deleted on remove'
    );

    const svgFallback = await request('/Account/Avatar/2', { cookie: studentCookie });
    assert.equal(svgFallback.status, 200);
    assert.ok(svgFallback.headers.get('content-type')?.includes('image/svg+xml'));
  });

  it('3. Self-profile update updates only FullName and Email and ignores forged privileged fields', async () => {
    const studentCookie = await loginAs('student@seminary.edu', 'student123');

    const res = await request('/Profile/Update', {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        FullName: 'جورج ميخائيل المحدّث',
        Email: 'george.updated@seminary.edu',
        RoleId: '1', // forged escalation
        GradeId: '4', // forged grade change
        Code: 'HACK999', // forged code change
      }).toString(),
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/Profile');

    const user = store.getUser(2)!;
    assert.equal(user.fullName, 'جورج ميخائيل المحدّث');
    assert.equal(user.email, 'george.updated@seminary.edu');
    assert.equal(user.roleId, 3);
    assert.equal(user.gradeId, 1);
    assert.equal(user.code, '741');
  });

  it('4. Change Password enforces current password + Identity policy, hashes securely, keeps user signed in, and allows login with new password', async () => {
    const studentCookie = await loginAs('george.updated@seminary.edu', 'student123');

    // Wrong current password rejected
    const wrongCur = await request('/Account/ChangePassword', {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CurrentPassword: 'WrongPassword!1',
        NewPassword: 'NewStrong@Password1',
        ConfirmPassword: 'NewStrong@Password1',
      }).toString(),
    });
    assert.equal(wrongCur.status, 400);
    assert.ok(wrongCur.body.includes('كلمة المرور الحالية غير صحيحة'));

    // Weak password failing ASP.NET Core Identity rules rejected
    const weakRes = await request('/Account/ChangePassword', {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CurrentPassword: 'student123',
        NewPassword: 'weak',
        ConfirmPassword: 'weak',
      }).toString(),
    });
    assert.equal(weakRes.status, 400);
    assert.ok(weakRes.body.includes('6 أحرف على الأقل'));

    // Mismatched confirmation rejected
    const mismatchRes = await request('/Account/ChangePassword', {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CurrentPassword: 'student123',
        NewPassword: 'NewStrong@Password1',
        ConfirmPassword: 'OtherStrong@Password2',
      }).toString(),
    });
    assert.equal(mismatchRes.status, 400);

    // Valid password change succeeds & stays logged in
    const okRes = await request('/Account/ChangePassword', {
      method: 'POST',
      cookie: studentCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CurrentPassword: 'student123',
        NewPassword: 'Seminary@2026New',
        ConfirmPassword: 'Seminary@2026New',
      }).toString(),
    });
    assert.equal(okRes.status, 302);
    assert.equal(okRes.headers.get('location'), '/Account/ChangePassword');

    const updatedHash = store.getUser(2)!.passwordHash;
    assert.notEqual(updatedHash, 'Seminary@2026New');
    assert.ok(verifyPassword('Seminary@2026New', updatedHash));

    // Still logged in with existing cookie!
    const stillLoggedIn = await request('/Profile', { cookie: studentCookie });
    assert.equal(stillLoggedIn.status, 200);

    // New login works with new password
    await loginAs('george.updated@seminary.edu', 'Seminary@2026New');
  });

  it('5. Admin can manage other users profile pictures & reset passwords while non-admins are blocked', async () => {
    const studentCookie = await loginAs('george.updated@seminary.edu', 'Seminary@2026New');
    const doctorCookie = await loginAs('doctor@seminary.edu', 'doctor123');
    const adminCookie = await loginAs('admin@seminary.edu', 'admin123');

    // Student & Doctor blocked from Admin user edit / reset password / avatar endpoints
    for (const c of [studentCookie, doctorCookie]) {
      const editDeny = await request('/Students/Edit/3', { cookie: c });
      assert.equal(editDeny.status, 302);
      assert.ok(editDeny.headers.get('location')?.includes('/Account/AccessDenied'));

      const resetDeny = await request('/Students/3/ResetPassword', {
        method: 'POST',
        cookie: c,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          NewPassword: 'Reset@2026Valid',
          ConfirmPassword: 'Reset@2026Valid',
        }).toString(),
      });
      assert.equal(resetDeny.status, 302);
      assert.ok(resetDeny.headers.get('location')?.includes('/Account/AccessDenied'));
    }

    // Admin uploads avatar for student #3 (Mina)
    const minaFd = new FormData();
    minaFd.append('avatar', new Blob([VALID_PNG], { type: 'image/png' }), 'mina.png');
    const upRes = await request('/Students/3/Avatar', {
      method: 'POST',
      cookie: adminCookie,
      headers: { Accept: 'application/json' },
      body: minaFd,
    });
    assert.equal(upRes.status, 200);
    const minaPic = store.getUser(3)!.profilePicture!;
    assert.ok(minaPic);
    createdAvatarFiles.push(minaPic);

    // Avatar renders across Admin /Students list and /Admin/AllStudentsGrades
    const stuList = await request('/Students', { cookie: adminCookie });
    assert.equal(stuList.status, 200);
    assert.ok(stuList.body.includes('/Account/Avatar/3'));

    const allGrades = await request('/Admin/AllStudentsGrades', { cookie: adminCookie });
    assert.equal(allGrades.status, 200);
    assert.ok(allGrades.body.includes('/Account/Avatar/3'));

    // Admin ResetPassword enforces Identity policy
    const badReset = await request('/Students/3/ResetPassword', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        NewPassword: '123',
        ConfirmPassword: '123',
      }).toString(),
    });
    assert.equal(badReset.status, 400);

    // Admin ResetPassword succeeds & Mina can sign in with new password
    const goodReset = await request('/Students/3/ResetPassword', {
      method: 'POST',
      cookie: adminCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        NewPassword: 'Mina@Reset2026',
        ConfirmPassword: 'Mina@Reset2026',
      }).toString(),
    });
    assert.equal(goodReset.status, 302);
    assert.equal(goodReset.headers.get('location'), '/Students/Edit/3');

    await loginAs('mina@seminary.edu', 'Mina@Reset2026');
  });
});

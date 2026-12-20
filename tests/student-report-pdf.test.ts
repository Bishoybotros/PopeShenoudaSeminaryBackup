// Run student PDF academic report tests strictly against the isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { buildStudentYearHistory } from '../src/gradesHelper.js';
import { repo } from '../src/repo.js';
import { store } from '../src/store.js';
import {
  buildReportDownloadFilename,
  buildStudentAcademicReportData,
  generateStudentAcademicReportPdf,
  resolvePdfFontPaths,
  shapeVisualRtl,
} from '../src/studentReportPdf.js';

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

describe('Student Academic Grades Report & PDF Download', () => {
  const createdGradeIds: number[] = [];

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
    for (const id of createdGradeIds) {
      const idx = store.studentSubjectGrades.findIndex((g) => g.id === id);
      if (idx >= 0) store.studentSubjectGrades.splice(idx, 1);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Dashboard & Grades pages show Download My Academic Report (PDF) button and endpoint streams a branded A4 PDF', async () => {
    const stuCookie = await loginAs('student@seminary.edu', 'student123');

    const dashRes = await request('/Student/Dashboard', { cookie: stuCookie });
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.body.includes('Download My Academic Report (PDF)'));
    assert.ok(dashRes.body.includes('/Student/Report/Pdf'));

    const gradesRes = await request('/Student/Grades', { cookie: stuCookie });
    assert.equal(gradesRes.status, 200);
    assert.ok(gradesRes.body.includes('Download My Academic Report (PDF)'));
    assert.ok(gradesRes.body.includes('/Student/Report/Pdf'));

    const pdfRes = await request('/Student/Report/Pdf', { cookie: stuCookie });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.headers.get('x-content-type-options'), 'nosniff');
    const disp = pdfRes.headers.get('content-disposition') ?? '';
    assert.ok(disp.startsWith('attachment;'), `Expected attachment header, got ${disp}`);
    assert.ok(disp.includes('741'), 'Filename should include student code');
    assert.ok(pdfRes.buffer.subarray(0, 5).toString('ascii') === '%PDF-');
    assert.ok(pdfRes.buffer.length > 15_000 && pdfRes.buffer.length < 600_000, `Unexpected PDF byte size: ${pdfRes.buffer.length}`);
  });

  it('2. Backend strictly blocks unauthenticated users, Doctor role, and IDOR attempts on another studentId', async () => {
    const anonRes = await request('/Student/Report/Pdf');
    assert.equal(anonRes.status, 302);
    assert.ok((anonRes.headers.get('location') ?? '').includes('/Account/Login'));

    const docCookie = await loginAs('doctor@seminary.edu', 'doctor123');
    const docRes = await request('/Student/Report/Pdf', { cookie: docCookie });
    assert.equal(docRes.status, 403);

    const stuCookie = await loginAs('student@seminary.edu', 'student123');
    // Student id=2 attempting to download Student id=3's report
    const idorRes = await request('/Student/Report/Pdf?studentId=3', { cookie: stuCookie });
    assert.equal(idorRes.status, 403);

    // Invalid parameters rejected cleanly
    const badIdRes = await request('/Student/Report/Pdf?studentId=abc', { cookie: stuCookie });
    assert.equal(badIdRes.status, 400);
    const badYearRes = await request('/Student/Report/Pdf?year=bad', { cookie: stuCookie });
    assert.equal(badYearRes.status, 400);
  });

  it('3. Respects publication status, separates First & Second Rounds, isolates academic years, and handles empty years', async () => {
    const stuCookie = await loginAs('student@seminary.edu', 'student123');
    const student = (await repo.getUserById(2))!;
    const siteSettings = await repo.getCmsSettings('Published');
    const promotionHistory = await repo.getStudentPromotionHistory(2);

    // Seed an unpublished Round 2 record in year 2025 & a historical year 2024 published record
    const subjId = store.subjects[0].id;
    const unpubR2Id = store.nextId('gradeRecord');
    store.studentSubjectGrades.push({
      id: unpubR2Id,
      studentId: 2,
      subjectId: subjId,
      gradeId: 1,
      score: 99,
      round: 2,
      year: 2025,
      isPublished: false,
    });
    createdGradeIds.push(unpubR2Id);

    const hist2024Id = store.nextId('gradeRecord');
    store.studentSubjectGrades.push({
      id: hist2024Id,
      studentId: 2,
      subjectId: subjId,
      gradeId: 1,
      score: 77,
      round: 1,
      year: 2024,
      isPublished: true,
    });
    createdGradeIds.push(hist2024Id);

    const allGrades = await repo.getStudentGradesByStudentId(2);
    const yearHistory = buildStudentYearHistory(allGrades, { includeUnpublished: false });

    // 3a. Unpublished R2 must NOT appear in report data for 2025
    const r2025Unpub = buildStudentAcademicReportData({
      student,
      allGrades,
      promotionHistory,
      yearHistory,
      requestedYear: 2025,
      siteSettings,
    });
    assert.equal(r2025Unpub.secondRoundRows.length, 0);
    assert.equal(r2025Unpub.hasPublishedSecondRound, false);

    // 3b. Publish R2 -> now it appears in Second Round rows cleanly
    store.studentSubjectGrades.find((g) => g.id === unpubR2Id)!.isPublished = true;
    const allGradesPub = await repo.getStudentGradesByStudentId(2);
    const r2025Pub = buildStudentAcademicReportData({
      student,
      allGrades: allGradesPub,
      promotionHistory,
      yearHistory,
      requestedYear: 2025,
      siteSettings,
    });
    assert.equal(r2025Pub.secondRoundRows.length, 1);
    assert.equal(r2025Pub.secondRoundRows[0].score, 99);
    assert.equal(r2025Pub.hasPublishedSecondRound, true);

    // 3c. Historical year 2024 only includes 2024 grade (score 77), zero leakage from 2025
    const r2024 = buildStudentAcademicReportData({
      student,
      allGrades: allGradesPub,
      promotionHistory,
      yearHistory,
      requestedYear: 2024,
      siteSettings,
    });
    assert.equal(r2024.selectedYearLabel, '2024/2025');
    assert.equal(r2024.totalSubjectsCount, 1);
    assert.equal(r2024.firstRoundRows[0].score, 77);
    assert.equal(r2024.secondRoundRows.length, 0);

    // Verify HTTP download for specific year 2024 includes year in Content-Disposition
    const http2024 = await request('/Student/Report/Pdf?year=2024', { cookie: stuCookie });
    assert.equal(http2024.status, 200);
    assert.ok((http2024.headers.get('content-disposition') ?? '').includes('2024-2025'));

    // 3d. Empty year with zero grades produces valid PDF gracefully
    const httpEmptyYear = await request('/Student/Report/Pdf?year=2099', { cookie: stuCookie });
    assert.equal(httpEmptyYear.status, 200);
    assert.equal(httpEmptyYear.buffer.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('4. Uses exact homepage branding assets, supports Arabic + English names, and builds clean UTF-8 filenames', async () => {
    const student = (await repo.getUserById(2))!;
    const siteSettings = await repo.getCmsSettings('Published');
    const allGrades = await repo.getStudentGradesByStudentId(2);
    const yearHistory = buildStudentYearHistory(allGrades, { includeUnpublished: false });

    const data = buildStudentAcademicReportData({
      student,
      admissionProfile: {
        studentId: 2,
        applicationNumber: 'APP-100',
        applicationDate: '2025-09-01',
        fullNameEnglish: 'George Mikhail',
        placeOfBirth: 'Cairo',
        gender: 'ذكر',
        mobileNumber: '01000000000',
        address: 'Shubra',
        parentName: 'Mikhail',
        parentMobile: '01000000001',
        previousQualification: 'BSc',
        previousSchool: 'Cairo Univ',
        churchName: 'St George',
        diocese: 'Shubra',
        confessionFather: 'Fr Paul',
        admissionStatus: 'Accepted',
        admissionNotes: '',
        documents: [],
        updatedAt: '2025-09-01T00:00:00.000Z',
      },
      allGrades,
      promotionHistory: [],
      yearHistory,
      requestedYear: 2025,
      siteSettings,
    });

    assert.equal(data.branding.logoUrl, '/images/logo.jpg');
    assert.equal(data.branding.leftHeaderImageUrl, '/images/png/pope-2.png');
    assert.equal(data.branding.rightHeaderImageUrl, '/images/png/pope-1.png');
    assert.equal(data.studentNameEnglish, 'George Mikhail');

    // Arabic RTL shaping preserves character shaping + English substring
    const shaped = shapeVisualRtl('جورج ميخائيل (George Mikhail)');
    assert.ok(shaped.includes('George Mikhail'));
    assert.notEqual(shaped, 'جورج ميخائيل (George Mikhail)');

    const fn = buildReportDownloadFilename(data.studentName, data.studentCode, data.selectedYearLabel);
    assert.ok(fn.asciiFallback.endsWith('.pdf'));
    assert.ok(fn.utf8Filename.includes(data.studentName.split(' ')[0]));

    const pdfBuf = await generateStudentAcademicReportPdf(data);
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('5. Resolves bundled Alexandria TTF fonts inside workspace assets and survives non-existent branding paths & control characters', async () => {
    const fonts = resolvePdfFontPaths();
    assert.ok(fonts.regular, 'Expected regular PDF font path to resolve');
    assert.ok(fonts.bold, 'Expected bold PDF font path to resolve');
    assert.ok(fonts.regular!.endsWith('assets/fonts/Alexandria-Regular.ttf'));
    assert.ok(fonts.bold!.endsWith('assets/fonts/Alexandria-Bold.ttf'));
    assert.equal(fs.existsSync(fonts.regular!), true);
    assert.equal(fs.existsSync(fonts.bold!), true);

    const student = (await repo.getUserById(2))!;
    const siteSettings = await repo.getCmsSettings('Published');
    const data = buildStudentAcademicReportData({
      student: { ...student, fullName: 'طالب\u0007 اختبار\u200F' },
      allGrades: [],
      promotionHistory: [],
      yearHistory: [],
      requestedYear: null,
      siteSettings: {
        ...siteSettings,
        header_logo_url: '/CmsMedia/nonexistent-logo.png',
        header_left_image_url: '/images/does-not-exist-left.png',
        header_right_image_url: '/images/does-not-exist-right.png',
      },
    });

    const pdfBuf = await generateStudentAcademicReportPdf(data);
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  });
});

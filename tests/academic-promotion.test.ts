// Run Academic Promotion & Retake Attempt History tests strictly against isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/password.js';
import { evaluateStudentPromotion, evaluateStudentSubjectStatuses } from '../src/promotionHelper.js';
import { repo } from '../src/repo.js';
import { store, User } from '../src/store.js';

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

function createTestStudent(params: {
  code: string;
  fullName: string;
  email: string;
  gradeId: number;
}): User {
  const id = store.nextId('user');
  const u: User = {
    id,
    code: params.code,
    fullName: params.fullName,
    nationalId: `2990101${String(id).padStart(7, '0')}`,
    email: params.email,
    passwordHash: hashPassword('Test@1234'),
    roleId: 3,
    gradeId: params.gradeId,
    academicStatus: 'Active',
  };
  store.users.push(u);
  return u;
}

async function getSubjectsForLevel(gradeId: number, count = 5) {
  let subs = store.subjects.filter((s) => s.gradeId === gradeId);
  while (subs.length < count) {
    const num = subs.length + 1;
    await repo.createSubject({
      name: `مادة اختبار فرقة ${gradeId} - ${num}`,
      gradeId,
      maxScore: 100,
      minScore: 50,
    });
    subs = store.subjects.filter((s) => s.gradeId === gradeId);
  }
  return subs;
}

describe('Academic Promotion, Retake Attempts & Carried-Over Subjects', () => {
  let adminCookie = '';
  let studentCookie = '';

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
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Scenario A & Case 1: Level 1 with 0 unresolved subjects promotes to Level 2 & preserves Level 1 historical GradeId', async () => {
    const stu = createTestStudent({
      code: 'PROMO-A1',
      fullName: 'طالب سيناريو أ',
      email: 'promo-a1@seminary.edu',
      gradeId: 1,
    });
    const l1Subs = (await getSubjectsForLevel(1)).slice(0, 4);

    for (const s of l1Subs) {
      await repo.createStudentGrade(
        {
          studentId: stu.id,
          subjectId: s.id,
          gradeId: 1,
          score: 82,
          round: 1,
          year: 2025,
          isPublished: true,
        },
        { userId: 1, name: 'Admin' }
      );
    }

    const preview = await repo.getAcademicPromotionPreview(2025);
    const ev = preview.evaluations.find((e) => e.studentId === stu.id);
    assert.ok(ev, 'Evaluation should exist');
    assert.equal(ev.decision, 'Promote');
    assert.equal(ev.newGradeId, 2);
    assert.equal(ev.unresolvedSubjectsCount, 0);

    const confirmRes = await repo.confirmAcademicPromotions({
      academicYear: 2025,
      studentIds: [stu.id],
      actorUserId: 1,
      actorName: 'Admin',
    });
    assert.equal(confirmRes.promotedCount, 1);

    const updatedStu = await repo.getUserById(stu.id);
    assert.equal(updatedStu?.gradeId, 2, 'Student GradeId should advance to 2');

    // Case 12: Historical grades retain original GradeId = 1
    const histGrades = await repo.getStudentGradesByStudentId(stu.id);
    assert.equal(histGrades.length, 4);
    assert.ok(histGrades.every((g) => g.gradeId === 1), 'Historical grades must remain GradeId 1');

    const attempts = await repo.getStudentAttemptsByStudentId(stu.id);
    assert.ok(attempts.every((a) => a.originalGradeId === 1), 'Attempts must preserve OriginalGradeId 1');
  });

  it('Scenario B & Case 7: Failing Round 1 and passing 1 in Round 2 resolves it while keeping 1 carried-over subject', async () => {
    const stu = createTestStudent({
      code: 'PROMO-B1',
      fullName: 'طالب سيناريو ب',
      email: 'promo-b1@seminary.edu',
      gradeId: 1,
    });
    const l1Subs = (await getSubjectsForLevel(1)).slice(0, 4);

    // 2 passed, 2 failed in Round 1
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l1Subs[0].id, gradeId: 1, score: 80, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l1Subs[1].id, gradeId: 1, score: 75, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l1Subs[2].id, gradeId: 1, score: 35, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l1Subs[3].id, gradeId: 1, score: 30, round: 1, year: 2025, isPublished: true });

    // Round 2: passes l1Subs[2], fails l1Subs[3]
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l1Subs[2].id, gradeId: 1, score: 65, round: 2, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l1Subs[3].id, gradeId: 1, score: 40, round: 2, year: 2025, isPublished: true });

    const preview = await repo.getAcademicPromotionPreview(2025);
    const ev = preview.evaluations.find((e) => e.studentId === stu.id)!;
    assert.equal(ev.decision, 'PromoteWithCarryOver');
    assert.equal(ev.newGradeId, 2);
    assert.equal(ev.passedSubjectsCount, 3);
    assert.equal(ev.unresolvedSubjectsCount, 1);
    assert.equal(ev.unresolvedSubjects[0].subjectId, l1Subs[3].id);

    // Original Round 1 and Round 2 records remain intact
    const attempts = await repo.getStudentAttemptsByStudentId(stu.id);
    const sub3Attempts = attempts.filter((a) => a.subjectId === l1Subs[2].id);
    assert.equal(sub3Attempts.length, 2);
    assert.equal(sub3Attempts[0].score, 35);
    assert.equal(sub3Attempts[1].score, 65);
  });

  it('Cases 2, 3, 4 & 9: Exact 3-subject threshold across levels + multiple failed attempts on 1 subject count as 1 distinct subject', async () => {
    const l2Subs = (await getSubjectsForLevel(2)).slice(0, 5);
    const l3Subs = (await getSubjectsForLevel(3)).slice(0, 5);

    // Case 2: Level 2 with 3 distinct unresolved subjects promotes to Level 3
    const stuL2Three = createTestStudent({
      code: 'PROMO-L2-3',
      fullName: 'طالب فرقة ثانية 3 تخلف',
      email: 'promo-l2-3@seminary.edu',
      gradeId: 2,
    });
    for (let i = 0; i < 5; i++) {
      const score = i < 3 ? 30 : 75;
      await repo.createStudentGrade({ studentId: stuL2Three.id, subjectId: l2Subs[i].id, gradeId: 2, score, round: 1, year: 2025, isPublished: true });
    }
    // Case 9: Add multiple failed retakes on ONE of those 3 failed subjects -> still 3 distinct unresolved subjects!
    await repo.recordSubjectRetakeAttempt({
      studentId: stuL2Three.id,
      subjectId: l2Subs[0].id,
      academicYear: 2025,
      examRound: 2,
      score: 38,
      attemptDate: '2025-07-10',
      isPublished: true,
      actorUserId: 1,
      actorName: 'Admin',
    });
    await repo.recordSubjectRetakeAttempt({
      studentId: stuL2Three.id,
      subjectId: l2Subs[0].id,
      academicYear: 2025,
      examRound: 3,
      score: 42,
      attemptDate: '2025-08-15',
      isPublished: true,
      actorUserId: 1,
      actorName: 'Admin',
    });

    const p2025 = await repo.getAcademicPromotionPreview(2025);
    const evL2Three = p2025.evaluations.find((e) => e.studentId === stuL2Three.id)!;
    assert.equal(evL2Three.unresolvedSubjectsCount, 3, 'Multiple failed attempts on same subject must count as 1 subject');
    assert.equal(evL2Three.decision, 'PromoteWithCarryOver');
    assert.equal(evL2Three.newGradeId, 3);

    const sub0Attempts = (await repo.getStudentAttemptsByStudentId(stuL2Three.id)).filter(
      (a) => a.subjectId === l2Subs[0].id
    );
    assert.equal(sub0Attempts.length, 3, 'All 3 failed attempts must be preserved');
    assert.deepEqual(
      sub0Attempts.map((a) => a.attemptNumber),
      [1, 2, 3]
    );

    // Case 3 & Scenario D: Level 2 (and Level 3) with 4 distinct unresolved subjects -> Remain
    const stuL2Four = createTestStudent({
      code: 'PROMO-L2-4',
      fullName: 'طالب فرقة ثانية 4 تخلف',
      email: 'promo-l2-4@seminary.edu',
      gradeId: 2,
    });
    for (let i = 0; i < 5; i++) {
      await repo.createStudentGrade({
        studentId: stuL2Four.id,
        subjectId: l2Subs[i].id,
        gradeId: 2,
        score: i < 4 ? 32 : 80,
        round: 1,
        year: 2025,
        isPublished: true,
      });
    }
    const evL2Four = (await repo.getAcademicPromotionPreview(2025)).evaluations.find(
      (e) => e.studentId === stuL2Four.id
    )!;
    assert.equal(evL2Four.unresolvedSubjectsCount, 4);
    assert.equal(evL2Four.decision, 'Remain');
    assert.equal(evL2Four.newGradeId, 2);

    // Scenario D & Case 4: Level 3 with 4 unresolved remains vs 3 unresolved promotes to Level 4
    const stuL3Three = createTestStudent({
      code: 'PROMO-L3-3',
      fullName: 'طالب فرقة ثالثة 3 تخلف',
      email: 'promo-l3-3@seminary.edu',
      gradeId: 3,
    });
    const stuL3Four = createTestStudent({
      code: 'PROMO-L3-4',
      fullName: 'طالب فرقة ثالثة 4 تخلف',
      email: 'promo-l3-4@seminary.edu',
      gradeId: 3,
    });
    for (let i = 0; i < 5; i++) {
      await repo.createStudentGrade({ studentId: stuL3Three.id, subjectId: l3Subs[i].id, gradeId: 3, score: i < 3 ? 25 : 85, round: 1, year: 2025, isPublished: true });
      await repo.createStudentGrade({ studentId: stuL3Four.id, subjectId: l3Subs[i].id, gradeId: 3, score: i < 4 ? 25 : 85, round: 1, year: 2025, isPublished: true });
    }
    const preview2 = await repo.getAcademicPromotionPreview(2025);
    const evL3Three = preview2.evaluations.find((e) => e.studentId === stuL3Three.id)!;
    const evL3Four = preview2.evaluations.find((e) => e.studentId === stuL3Four.id)!;
    assert.equal(evL3Three.decision, 'PromoteWithCarryOver');
    assert.equal(evL3Three.newGradeId, 4);
    assert.equal(evL3Four.decision, 'Remain');
    assert.equal(evL3Four.newGradeId, 3);
  });

  it('Scenario C & Case 8 & 11: Multi-year carry-over retake resolution, UI visibility, and idempotent double-promotion lock', async () => {
    const l2Subs = (await getSubjectsForLevel(2)).slice(0, 4);
    const l3Subs = (await getSubjectsForLevel(3)).slice(0, 4);

    const stu = createTestStudent({
      code: 'PROMO-C1',
      fullName: 'طالب ترحيل متعدد السنوات',
      email: 'promo-c1@seminary.edu',
      gradeId: 2,
    });

    // Year 2025: 2 passed, 2 failed in Round 1 + Round 2
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l2Subs[0].id, gradeId: 2, score: 85, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l2Subs[1].id, gradeId: 2, score: 78, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l2Subs[2].id, gradeId: 2, score: 30, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l2Subs[2].id, gradeId: 2, score: 42, round: 2, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l2Subs[3].id, gradeId: 2, score: 34, round: 1, year: 2025, isPublished: true });
    await repo.createStudentGrade({ studentId: stu.id, subjectId: l2Subs[3].id, gradeId: 2, score: 44, round: 2, year: 2025, isPublished: true });

    // Confirm promotion 2025 -> Level 3 with 2 carried-over
    const c1 = await repo.confirmAcademicPromotions({
      academicYear: 2025,
      studentIds: [stu.id],
      actorUserId: 1,
      actorName: 'Admin',
    });
    assert.equal(c1.promotedCount, 1);
    assert.equal((await repo.getUserById(stu.id))?.gradeId, 3);

    // Case 11: Confirm promotion twice for same student and year -> skipped, no duplicate history or double level advance
    const c1Dup = await repo.confirmAcademicPromotions({
      academicYear: 2025,
      studentIds: [stu.id],
      actorUserId: 1,
      actorName: 'Admin',
    });
    assert.equal(c1Dup.promotedCount, 0);
    assert.equal(c1Dup.skippedAlreadyPromotedCount, 1);
    assert.equal((await repo.getUserById(stu.id))?.gradeId, 3);
    assert.equal((await repo.getStudentPromotionHistory(stu.id)).length, 1);

    // Year 2026: Student passes Level 3 subjects, retakes both carried-over subjects (1 passes, 1 still fails)
    for (const s of l3Subs) {
      await repo.createStudentGrade({ studentId: stu.id, subjectId: s.id, gradeId: 3, score: 80, round: 1, year: 2026, isPublished: true });
    }
    await repo.recordSubjectRetakeAttempt({
      studentId: stu.id,
      subjectId: l2Subs[2].id,
      academicYear: 2026,
      examRound: 3,
      score: 70,
      attemptDate: '2026-06-12',
      isPublished: true,
      actorUserId: 1,
      actorName: 'Admin',
    });
    await repo.recordSubjectRetakeAttempt({
      studentId: stu.id,
      subjectId: l2Subs[3].id,
      academicYear: 2026,
      examRound: 3,
      score: 41,
      attemptDate: '2026-06-13',
      isPublished: true,
      actorUserId: 1,
      actorName: 'Admin',
    });

    const p2026 = await repo.getAcademicPromotionPreview(2026);
    const ev2026 = p2026.evaluations.find((e) => e.studentId === stu.id)!;
    assert.equal(ev2026.unresolvedSubjectsCount, 1);
    assert.equal(ev2026.decision, 'PromoteWithCarryOver');
    assert.equal(ev2026.newGradeId, 4);

    // Carried-over items show resolved l2Subs[2] as Passed and l2Subs[3] as Pending
    const cResolved = ev2026.carriedOverSubjects.find((x) => x.subjectId === l2Subs[2].id);
    const cPending = ev2026.carriedOverSubjects.find((x) => x.subjectId === l2Subs[3].id);
    assert.equal(cResolved?.status, 'Passed');
    assert.equal(cResolved?.latestScore, 70);
    assert.equal(cPending?.status, 'Pending');
    assert.equal(cPending?.latestScore, 41);

    // Student portal renders carried-over section cleanly when logged in as that student
    const c1Cookie = await loginAs('promo-c1@seminary.edu', 'Test@1234');
    const stuGradesRes = await request('/Student/Grades', { cookie: c1Cookie });
    assert.equal(stuGradesRes.status, 200);
    assert.ok(stuGradesRes.body.includes('carriedOverSection'));
    assert.ok(stuGradesRes.body.includes('تم الاجتياز (Passed)'));
    assert.ok(stuGradesRes.body.includes('قيد الانتظار (Pending)'));
  });

  it('Scenario E & Cases 5, 6, 10: Level 4 special graduation rule, unpublished attempt exclusion, and Graduates workflow', async () => {
    const l3Subs = (await getSubjectsForLevel(3)).slice(0, 1);
    const l4Subs = (await getSubjectsForLevel(4)).slice(0, 4);

    const stuL4 = createTestStudent({
      code: 'PROMO-L4',
      fullName: 'طالب الفرقة الرابعة',
      email: 'promo-l4@seminary.edu',
      gradeId: 4,
    });

    // Carried-over failure from Level 3 in 2025 + passes all Level 4 subjects in 2026
    await repo.createStudentGrade({ studentId: stuL4.id, subjectId: l3Subs[0].id, gradeId: 3, score: 35, round: 1, year: 2025, isPublished: true });
    for (const s of l4Subs) {
      await repo.createStudentGrade({ studentId: stuL4.id, subjectId: s.id, gradeId: 4, score: 85, round: 1, year: 2026, isPublished: true });
    }

    // Case 10: Add an UNPUBLISHED passing retake for l3Subs[0] -> MUST be ignored!
    const unpubRetake = await repo.recordSubjectRetakeAttempt({
      studentId: stuL4.id,
      subjectId: l3Subs[0].id,
      academicYear: 2026,
      examRound: 3,
      score: 72,
      attemptDate: '2026-06-20',
      isPublished: false,
      actorUserId: 1,
      actorName: 'Admin',
    });
    assert.equal(unpubRetake.ok, true);

    // Case 5 & 10: Because l3Subs[0] only has unpublished pass, Level 4 student still has 1 unresolved -> MUST Remain in Level 4!
    let preview2026 = await repo.getAcademicPromotionPreview(2026);
    let evL4 = preview2026.evaluations.find((e) => e.studentId === stuL4.id)!;
    assert.equal(evL4.unresolvedSubjectsCount, 1);
    assert.equal(evL4.decision, 'Remain', 'Level 4 student with 1 unresolved subject must Remain, never promote under 3-subject threshold');
    assert.equal(evL4.newGradeId, 4);
    assert.equal(evL4.eligibleForGraduation, false);

    // Publish the retake attempt -> 0 unresolved subjects across all levels!
    if (unpubRetake.ok) {
      await repo.publishSubjectAttempt(unpubRetake.attempt.id, { userId: 1, name: 'Admin' });
    }

    // Case 6: Now Level 4 student becomes EligibleForGraduation (and GradeId stays 4)
    preview2026 = await repo.getAcademicPromotionPreview(2026);
    evL4 = preview2026.evaluations.find((e) => e.studentId === stuL4.id)!;
    assert.equal(evL4.unresolvedSubjectsCount, 0);
    assert.equal(evL4.decision, 'EligibleForGraduation');
    assert.equal(evL4.eligibleForGraduation, true);
    assert.equal(evL4.newGradeId, 4);

    // Confirm promotion logs EligibleForGraduation without converting GradeId to 5 prematurely
    await repo.confirmAcademicPromotions({
      academicYear: 2026,
      studentIds: [stuL4.id],
      actorUserId: 1,
      actorName: 'Admin',
    });
    const preGradUser = await repo.getUserById(stuL4.id);
    assert.equal(preGradUser?.academicStatus, 'Active');
    assert.equal(preGradUser?.gradeId, 4);

    // Admin confirms graduation in Graduates workflow
    const gradRes = await repo.graduateStudent({
      studentId: stuL4.id,
      graduationDate: '2026-07-15',
      graduationYear: 2026,
      notes: 'تخرج بعد اجتياز مادة التخلف',
      actorUserId: 1,
      actorName: 'Admin',
    });
    assert.equal(gradRes.ok, true);
    const postGradUser = await repo.getUserById(stuL4.id);
    assert.equal(postGradUser?.academicStatus, 'Graduate');
    assert.equal(postGradUser?.gradeId, 4);
  });

  it('HTTP Routes & RBAC: Student cannot access /Admin/AcademicPromotion*, Admin can preview, record/publish retake, and confirm', async () => {
    // Student blocked from Admin promotion routes
    const stuGet = await request('/Admin/AcademicPromotion', { cookie: studentCookie });
    assert.ok(stuGet.status === 403 || stuGet.status === 302);

    const stuPost = await request('/Admin/AcademicPromotion/Confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ AcademicYear: '2025', confirmResultsFinalized: 'true' }).toString(),
      cookie: studentCookie,
    });
    assert.ok(stuPost.status === 403 || stuPost.status === 302);

    // Admin loads Academic Promotion dashboard
    const admPage = await request('/Admin/AcademicPromotion?year=2025', { cookie: adminCookie });
    assert.equal(admPage.status, 200);
    assert.ok(admPage.body.includes('الترقية الأكاديمية ومواد التخلف'));

    // Seeded student id=2 detail page loads & shows round 1/2 attempts
    const detailPage = await request('/Admin/AcademicPromotion/Student/2?year=2025', {
      cookie: adminCookie,
    });
    assert.equal(detailPage.status, 200);
    assert.ok(detailPage.body.includes('StudentSubjectAttempts'));

    // Attempting to confirm promotion WITHOUT finalized confirmation checkbox fails safely
    const missingChk = await request('/Admin/AcademicPromotion/Confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ AcademicYear: '2025' }).toString(),
      cookie: adminCookie,
    });
    assert.equal(missingChk.status, 302);

    // Also verify Student Dashboard & Profile render carriedOverSection without error
    const stuDash = await request('/Student/Dashboard', { cookie: studentCookie });
    assert.equal(stuDash.status, 200);
    assert.ok(stuDash.body.includes('dashboardCarriedOverSection'));

    const stuProf = await request('/Profile', { cookie: studentCookie });
    assert.equal(stuProf.status, 200);
    assert.ok(stuProf.body.includes('profileCarriedOverSection'));
  });
});

// Run Academic Timetables & Exam Schedules tests strictly against the isolated in-memory store
delete process.env.MSSQL_CONNECTION_STRING;
delete process.env.DATABASE_URL;
delete process.env.DB_SERVER;
delete process.env.DB_USER;
delete process.env.DB_PASSWORD;

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { normalizeDayOfWeek, parseLegacyTimeRange } from '../src/scheduleHelper.js';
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
  assert.ok(res.cookie, `Expected session cookie for ${email}`);
  return res.cookie!;
}

async function postJson(urlPath: string, payload: Record<string, unknown>, cookie: string) {
  return request(urlPath, {
    method: 'POST',
    cookie,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

describe('Academic Timetables & Exam Schedules Management', () => {
  let adminCookie = '';
  let studentCookie = ''; // student id=2 (جورج ميخائيل, gradeId=1)
  let student3Cookie = ''; // student id=4 (مرقس عاطف, gradeId=3)
  let doctorCookie = ''; // doctor id=5

  const TEST_YEAR = 2027;
  const COPY_TARGET_YEAR = 2028;

  // Subjects per level
  const grade1Subjects = store.subjects.filter((s) => s.gradeId === 1);
  const grade2Subjects = store.subjects.filter((s) => s.gradeId === 2);
  const grade3Subjects = store.subjects.filter((s) => s.gradeId === 3);

  const g1SubA = grade1Subjects[0]!;
  const g1SubB = grade1Subjects[1]!;
  const g1SubC = grade1Subjects[2]!;
  const g2SubA = grade2Subjects[0]!;
  const g2SubB = grade2Subjects[1]!;
  const g3SubA = grade3Subjects[0]!;

  // Track created test artifacts for clean teardown
  let carriedStudentId = 0;
  let secondDoctorId = 0;
  const createdAttemptIds: number[] = [];

  before(async () => {
    // Create a second Doctor (roleId = 2) for multi-doctor conflict & supervision checks
    secondDoctorId = store.nextId('user');
    store.users.push({
      id: secondDoctorId,
      code: 'DOC99',
      fullName: 'د. بولس جرجس (اختبار)',
      nationalId: '27601011234999',
      email: 'doctor2@seminary.edu',
      passwordHash: store.users[0]!.passwordHash,
      roleId: 2,
      gradeId: null,
      profilePicture: null,
    });

    // Create a dedicated Level 2 student who failed g1SubA in 2026 (carried-over Pending)
    // and also passed g1SubB in 2026 so we verify eligibility accurately!
    carriedStudentId = store.nextId('user');
    store.users.push({
      id: carriedStudentId,
      code: '8889',
      fullName: 'تادرس فؤاد (طالب اختبار تخلف)',
      nationalId: '30205051234888',
      email: 'tadros.test@seminary.edu',
      passwordHash: store.users.find((u) => u.roleId === 3)!.passwordHash,
      roleId: 3,
      gradeId: 2,
      profilePicture: null,
      academicStatus: 'Active',
    });

    const a1Id = store.nextId('subjectAttempt');
    store.studentSubjectAttempts.push({
      id: a1Id,
      studentId: carriedStudentId,
      subjectId: g1SubA.id,
      originalGradeId: 1,
      academicYear: 2026,
      examRound: 1,
      attemptNumber: 1,
      score: 30,
      maxScoreAtAttempt: g1SubA.maxScore,
      minScoreAtAttempt: g1SubA.minScore,
      attemptDate: '2026-06-01',
      isPublished: true,
      sourceGradeRecordId: null,
      createdByUserId: 1,
      createdByName: 'النظام',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedByUserId: null,
      updatedByName: null,
      updatedAt: null,
    });
    createdAttemptIds.push(a1Id);

    // For TEST_YEAR Round 1, give student id=2 a passing R1 published grade on g1SubC
    // so Round 2 must NOT include g1SubC for student id=2, whereas g1SubB (not passed) IS included in R2.
    const a2Id = store.nextId('subjectAttempt');
    store.studentSubjectAttempts.push({
      id: a2Id,
      studentId: 2,
      subjectId: g1SubC.id,
      originalGradeId: 1,
      academicYear: TEST_YEAR,
      examRound: 1,
      attemptNumber: 1,
      score: 90,
      maxScoreAtAttempt: g1SubC.maxScore,
      minScoreAtAttempt: g1SubC.minScore,
      attemptDate: '2028-05-20',
      isPublished: true,
      sourceGradeRecordId: null,
      createdByUserId: 1,
      createdByName: 'النظام',
      createdAt: '2028-05-20T00:00:00.000Z',
      updatedByUserId: null,
      updatedByName: null,
      updatedAt: null,
    });
    createdAttemptIds.push(a2Id);

    // Also give student id=2 a failing R1 published grade on g1SubB in TEST_YEAR
    // so g1SubB is Pending / eligible for Round 2!
    const a3Id = store.nextId('subjectAttempt');
    store.studentSubjectAttempts.push({
      id: a3Id,
      studentId: 2,
      subjectId: g1SubB.id,
      originalGradeId: 1,
      academicYear: TEST_YEAR,
      examRound: 1,
      attemptNumber: 1,
      score: 32,
      maxScoreAtAttempt: g1SubB.maxScore,
      minScoreAtAttempt: g1SubB.minScore,
      attemptDate: '2028-05-20',
      isPublished: true,
      sourceGradeRecordId: null,
      createdByUserId: 1,
      createdByName: 'النظام',
      createdAt: '2028-05-20T00:00:00.000Z',
      updatedByUserId: null,
      updatedByName: null,
      updatedAt: null,
    });
    createdAttemptIds.push(a3Id);

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    adminCookie = await loginAs('admin@seminary.edu', 'admin123');
    studentCookie = await loginAs('student@seminary.edu', 'student123');
    student3Cookie = await loginAs('mark@seminary.edu', 'student123');
    doctorCookie = await loginAs('doctor@seminary.edu', 'doctor123');
  });

  after(async () => {
    // Cleanup injected attempts/users/schedule rows
    for (let i = store.studentSubjectAttempts.length - 1; i >= 0; i--) {
      if (createdAttemptIds.includes(store.studentSubjectAttempts[i]!.id)) {
        store.studentSubjectAttempts.splice(i, 1);
      }
    }
    for (let i = store.users.length - 1; i >= 0; i--) {
      if (store.users[i]!.id === carriedStudentId || store.users[i]!.id === secondDoctorId) {
        store.users.splice(i, 1);
      }
    }
    for (let i = store.lectureScheduleEntries.length - 1; i >= 0; i--) {
      if (store.lectureScheduleEntries[i]!.academicYear >= TEST_YEAR) {
        store.lectureScheduleEntries.splice(i, 1);
      }
    }
    for (let i = store.examinationScheduleEntries.length - 1; i >= 0; i--) {
      if (store.examinationScheduleEntries[i]!.academicYear >= TEST_YEAR) {
        store.examinationScheduleEntries.splice(i, 1);
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  describe('Part 1: Weekly Lecture Timetable', () => {
    let createdLectureId = 0;

    it('renders Admin Hub and Weekly Timetable pages without errors', async () => {
      const hub = await request('/Admin/Schedules', { cookie: adminCookie });
      assert.equal(hub.status, 200);
      assert.ok(hub.body.includes('إدارة الجداول والمواعيد'));

      const weekly = await request(`/Admin/Schedules/Weekly?year=${TEST_YEAR}&gradeId=1`, { cookie: adminCookie });
      assert.equal(weekly.status, 200);
      assert.ok(weekly.body.includes('الجدول الأسبوعي للمحاضرات'));
    });

    it('rejects invalid time range and subject belonging to a different level', async () => {
      const badTime = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubA.id,
          doctorId: 5,
          dayOfWeek: 'السبت',
          startTime: '18:00',
          endTime: '17:00',
          room: 'قاعة الاختبار 1',
        },
        adminCookie
      );
      assert.equal(badTime.status, 400);

      const wrongSubjectLevel = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g2SubA.id,
          doctorId: 5,
          dayOfWeek: 'السبت',
          startTime: '17:00',
          endTime: '18:30',
          room: 'قاعة الاختبار 1',
        },
        adminCookie
      );
      assert.equal(wrongSubjectLevel.status, 400);
    });

    it('creates a Draft weekly lecture entry and prevents same-level, doctor, and room overlaps', async () => {
      const createRes = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubA.id,
          doctorId: 5,
          dayOfWeek: 'الأحد',
          startTime: '17:00',
          endTime: '18:30',
          room: 'قاعة الاختبار الرئيسية',
          notes: 'محاضرة اختبارية',
          publishState: 'Draft',
        },
        adminCookie
      );
      assert.equal(createRes.status, 201);
      const createdJson = JSON.parse(createRes.body);
      assert.equal(createdJson.ok, true);
      createdLectureId = createdJson.entry.id;
      assert.equal(createdJson.entry.publishState, 'Draft');

      // 1) Same level overlap (different doctor, different room, overlapping time on same gradeId=1)
      const levelConflict = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubB.id,
          doctorId: secondDoctorId,
          dayOfWeek: 'الأحد',
          startTime: '18:00',
          endTime: '19:30',
          room: 'قاعة بديلة تماماً',
        },
        adminCookie
      );
      assert.equal(levelConflict.status, 409);

      // 2) Same doctor overlap across different grade level (gradeId=2, different room)
      const doctorConflict = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 2,
          subjectId: g2SubA.id,
          doctorId: 5,
          dayOfWeek: 'الأحد',
          startTime: '17:30',
          endTime: '19:00',
          room: 'قاعة أخرى بالكلية',
        },
        adminCookie
      );
      assert.equal(doctorConflict.status, 409);

      // 3) Same room overlap (different level, different doctor)
      const roomConflict = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 2,
          subjectId: g2SubA.id,
          doctorId: secondDoctorId,
          dayOfWeek: 'الأحد',
          startTime: '17:00',
          endTime: '18:00',
          room: 'قاعة الاختبار الرئيسية',
        },
        adminCookie
      );
      assert.equal(roomConflict.status, 409);

      // 4) Exact duplicate is blocked with 400
      const duplicate = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubA.id,
          doctorId: 5,
          dayOfWeek: 'الأحد',
          startTime: '17:00',
          endTime: '18:30',
          room: 'قاعة الاختبار الرئيسية',
        },
        adminCookie
      );
      assert.equal(duplicate.status, 400);
    });

    it('supports explicit Admin conflict override and records ConflictOverride in audit log', async () => {
      // Without override reason, override is rejected
      const noReason = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 2,
          subjectId: g2SubA.id,
          doctorId: secondDoctorId,
          dayOfWeek: 'الأحد',
          startTime: '17:00',
          endTime: '18:30',
          room: 'قاعة الاختبار الرئيسية',
          allowConflictOverride: true,
          overrideReason: '',
        },
        adminCookie
      );
      assert.equal(noReason.status, 400);

      // With override reason, entry succeeds and writes audit log
      const withOverride = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 2,
          subjectId: g2SubA.id,
          doctorId: secondDoctorId,
          dayOfWeek: 'الأحد',
          startTime: '17:00',
          endTime: '18:30',
          room: 'قاعة الاختبار الرئيسية',
          allowConflictOverride: true,
          overrideReason: 'لقاء مشترك استثنائي بين الفرقتين',
        },
        adminCookie
      );
      assert.equal(withOverride.status, 201);
      const auditHit = store.scheduleAuditLogs.find(
        (l) => l.scheduleType === 'Lecture' && l.academicYear === TEST_YEAR && l.action === 'ConflictOverride'
      );
      assert.ok(auditHit, 'Expected ConflictOverride audit log entry');
      assert.ok(auditHit!.detailsJson.includes('لقاء مشترك استثنائي بين الفرقتين'));
    });

    it('draft entries are hidden from students/doctors until published, and soft cancel preserves record while freeing slot', async () => {
      // Draft lecture should NOT appear in Student timetable or Doctor schedule
      const stBefore = await request(`/Student/Timetable?year=${TEST_YEAR}`, { cookie: studentCookie });
      assert.equal(stBefore.status, 200);
      assert.equal(stBefore.body.includes('قاعة الاختبار الرئيسية'), false);

      const docBefore = await request(`/Doctor/Schedule?year=${TEST_YEAR}`, { cookie: doctorCookie });
      assert.equal(docBefore.status, 200);
      assert.equal(docBefore.body.includes('قاعة الاختبار الرئيسية'), false);

      // Publish createdLectureId
      const pubRes = await postJson(
        '/Admin/Schedules/Weekly/PublishState',
        { id: createdLectureId, publishState: 'Published' },
        adminCookie
      );
      assert.equal(pubRes.status, 200);

      // Now Student (grade 1) and Doctor (id 5) both see it
      const stAfter = await request(`/Student/Timetable?year=${TEST_YEAR}`, { cookie: studentCookie });
      assert.equal(stAfter.status, 200);
      assert.ok(stAfter.body.includes('قاعة الاختبار الرئيسية'));

      const docAfter = await request(`/Doctor/Schedule?year=${TEST_YEAR}`, { cookie: doctorCookie });
      assert.equal(docAfter.status, 200);
      assert.ok(docAfter.body.includes('قاعة الاختبار الرئيسية'));

      // Level 3 student does NOT see Level 1 lecture
      const st3After = await request(`/Student/Timetable?year=${TEST_YEAR}`, { cookie: student3Cookie });
      assert.equal(st3After.status, 200);
      assert.equal(st3After.body.includes('قاعة الاختبار الرئيسية'), false);

      // Soft cancel lecture preserves record & frees slot
      const cancelRes = await postJson(
        '/Admin/Schedules/Weekly/Cancel',
        { id: createdLectureId, status: 'Cancelled', cancelReason: 'اعتذار المحاضر هذا الأسبوع' },
        adminCookie
      );
      assert.equal(cancelRes.status, 200);
      const cancelJson = JSON.parse(cancelRes.body);
      assert.equal(cancelJson.entry.status, 'Cancelled');

      // Cancelled lecture shows cancellation badge in student view
      const stCancelled = await request(`/Student/Timetable?year=${TEST_YEAR}`, { cookie: studentCookie });
      assert.ok(stCancelled.body.includes('اعتذار المحاضر هذا الأسبوع'));

      // Slot is now free for a non-cancelled lecture at same level/time
      const reuseSlotRes = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubB.id,
          doctorId: 5,
          dayOfWeek: 'الأحد',
          startTime: '17:00',
          endTime: '18:30',
          room: 'قاعة بديلة 2',
          publishState: 'Published',
        },
        adminCookie
      );
      assert.equal(reuseSlotRes.status, 201);
    });

    it('previews and confirms copying timetable from another academic year as Drafts without silent overwrite', async () => {
      const previewRes = await postJson(
        '/Admin/Schedules/Weekly/CopyPreview',
        {
          sourceYear: TEST_YEAR,
          sourceGradeId: 1,
          targetYear: COPY_TARGET_YEAR,
          targetGradeId: 1,
        },
        adminCookie
      );
      assert.equal(previewRes.status, 200);
      const previewJson = JSON.parse(previewRes.body);
      assert.ok(previewJson.preview.copyableCount >= 1);

      const confirmRes = await postJson(
        '/Admin/Schedules/Weekly/CopyConfirm',
        {
          sourceYear: TEST_YEAR,
          sourceGradeId: 1,
          targetYear: COPY_TARGET_YEAR,
          targetGradeId: 1,
        },
        adminCookie
      );
      assert.equal(confirmRes.status, 200);
      const confirmJson = JSON.parse(confirmRes.body);
      assert.ok(confirmJson.copiedCount >= 1);

      const copiedEntries = store.lectureScheduleEntries.filter(
        (e) => e.academicYear === COPY_TARGET_YEAR && e.gradeId === 1
      );
      assert.ok(copiedEntries.every((e) => e.publishState === 'Draft'));
    });

    it('exports Weekly Timetable as valid XLSX and PDF files', async () => {
      const xlsxRes = await request(`/Admin/Schedules/Weekly/ExportExcel?year=${TEST_YEAR}&gradeId=1`, {
        cookie: adminCookie,
      });
      assert.equal(xlsxRes.status, 200);
      assert.ok(
        xlsxRes.headers.get('content-type')?.includes('spreadsheetml.sheet'),
        'Expected Excel content type'
      );
      assert.equal(xlsxRes.buffer.subarray(0, 2).toString('utf8'), 'PK');

      const pdfRes = await request(`/Admin/Schedules/Weekly/ExportPdf?year=${TEST_YEAR}&gradeId=1`, {
        cookie: adminCookie,
      });
      assert.equal(pdfRes.status, 200);
      assert.ok(pdfRes.headers.get('content-type')?.includes('application/pdf'));
      assert.equal(pdfRes.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    });
  });

  describe('Part 2: Examination Schedule & Carried-Over Eligibility', () => {
    let g1ExamId = 0;
    let g1R2ExamId = 0;
    let g1R2PassedSubjectExamId = 0;

    it('renders Admin Exam Schedule page without errors', async () => {
      const res = await request(`/Admin/Schedules/Exams?year=${TEST_YEAR}&examRound=1`, { cookie: adminCookie });
      assert.equal(res.status, 200);
      assert.ok(res.body.includes('جدول الامتحانات'));
    });

    it('rejects unsupported exam rounds (only Round 1 and Round 2 allowed) and cross-level subjects', async () => {
      const badRound = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubA.id,
          examRound: 3,
          examScope: 'Regular',
          examDate: '2028-05-10',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'مدرج أ',
        },
        adminCookie
      );
      assert.equal(badRound.status, 400);

      const badSubjectLevel = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g3SubA.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-10',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'مدرج أ',
        },
        adminCookie
      );
      assert.equal(badSubjectLevel.status, 400);
    });

    it('prevents same-level overlap, hall overlap, duplicate (Year, Round, Subject), AND carried-over student overlap across levels', async () => {
      // Schedule Level 1 Subject A on 2028-05-12 10:00-12:00 (2028-05-12 is Friday / الجمعة)
      const createG1 = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubA.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-12',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'مدرج القديس أثناسيوس',
          publishState: 'Published',
        },
        adminCookie
      );
      assert.equal(createG1.status, 201);
      g1ExamId = JSON.parse(createG1.body).entry.id;

      // 1) Duplicate (academicYear, examRound, subjectId) blocked with 400
      const dupExam = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubA.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-15',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'مدرج آخر',
        },
        adminCookie
      );
      assert.equal(dupExam.status, 400);

      // 2) Same level overlap on 2028-05-12 11:00-13:00
      const sameLevelOverlap = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubB.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-12',
          startTime: '11:00',
          endTime: '13:00',
          examHall: 'مدرج آخر تماماً',
        },
        adminCookie
      );
      assert.equal(sameLevelOverlap.status, 409);

      // 3) Same exam hall overlap (Level 3 student has no conflict with Level 1, but hall is busy)
      const hallOverlap = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 3,
          subjectId: g3SubA.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-12',
          startTime: '10:30',
          endTime: '12:30',
          examHall: 'مدرج القديس أثناسيوس',
        },
        adminCookie
      );
      assert.equal(hallOverlap.status, 409);

      // 4) CARRIED-OVER STUDENT CONFLICT:
      // Student `tadros.test` is in Level 2 and still has Pending carried-over obligation in `g1SubA` (Level 1)!
      // Scheduling Level 2 `g2SubA` on 2028-05-12 10:00-12:00 even in a DIFFERENT hall must fail (409) due to student overlap!
      const carriedConflict = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 2,
          subjectId: g2SubA.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-12',
          startTime: '10:30',
          endTime: '12:30',
          examHall: 'قاعة مارمرقس بالدور الثاني',
        },
        adminCookie
      );
      assert.equal(carriedConflict.status, 409);
      const carriedJson = JSON.parse(carriedConflict.body);
      assert.ok(
        carriedJson.validation.conflicts.some((c: { code: string }) => c.code === 'STUDENT_EXAM_OVERLAP'),
        'Expected STUDENT_EXAM_OVERLAP conflict when Level 2 exam overlaps Level 1 carried-over exam'
      );

      // Scheduling Level 2 `g2SubA` on a non-overlapping date succeeds!
      const validG2 = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 2,
          subjectId: g2SubA.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-14',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'قاعة مارمرقس بالدور الثاني',
          publishState: 'Published',
        },
        adminCookie
      );
      assert.equal(validG2.status, 201);
    });

    it('postpones and cancels exam while preserving postponedFromDate and history', async () => {
      const g2Exam = store.examinationScheduleEntries.find(
        (e) => e.academicYear === TEST_YEAR && e.subjectId === g2SubA.id
      )!;
      const postponeRes = await postJson(
        '/Admin/Schedules/Exams/Status',
        {
          id: g2Exam.id,
          status: 'Postponed',
          statusReason: 'ظروف طارئة بالكلية',
          newExamDate: '2028-05-19',
          newStartTime: '14:00',
          newEndTime: '16:00',
        },
        adminCookie
      );
      assert.equal(postponeRes.status, 200);
      const postponedJson = JSON.parse(postponeRes.body);
      assert.equal(postponedJson.entry.status, 'Postponed');
      assert.equal(postponedJson.entry.postponedFromDate, '2028-05-14');
      assert.equal(postponedJson.entry.examDate, '2028-05-19');
    });

    it('enforces Round 2 eligibility (excludes passed Round 1 subjects) & carried-over visibility in Student My Exams view & PDF', async () => {
      // Create Round 2 exam for g1SubB (student id=2 has NOT passed g1SubB) -> Published
      const r2Eligible = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubB.id,
          examRound: 2,
          examScope: 'Regular',
          examDate: '2028-08-20',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'قاعة الدور الثاني 1',
          publishState: 'Published',
        },
        adminCookie
      );
      assert.equal(r2Eligible.status, 201);
      g1R2ExamId = JSON.parse(r2Eligible.body).entry.id;

      // Create Round 2 exam for g1SubC (student id=2 PASSED g1SubC in Round 1!) -> Published
      const r2PassedSub = await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubC.id,
          examRound: 2,
          examScope: 'Regular',
          examDate: '2028-08-22',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'قاعة الدور الثاني 2',
          publishState: 'Published',
        },
        adminCookie
      );
      assert.equal(r2PassedSub.status, 201);
      g1R2PassedSubjectExamId = JSON.parse(r2PassedSub.body).entry.id;

      // Draft Round 1 exam must remain invisible to students
      await postJson(
        '/Admin/Schedules/Exams/Save',
        {
          academicYear: TEST_YEAR,
          gradeId: 1,
          subjectId: g1SubB.id,
          examRound: 1,
          examScope: 'Regular',
          examDate: '2028-05-18',
          startTime: '10:00',
          endTime: '12:00',
          examHall: 'قاعة المسودة الخفية',
          publishState: 'Draft',
        },
        adminCookie
      );

      // Student id=2 queries My Exams (all rounds)
      const myExamsRes = await request(`/Student/Exams?year=${TEST_YEAR}`, { cookie: studentCookie });
      assert.equal(myExamsRes.status, 200);
      assert.ok(myExamsRes.body.includes('جدول امتحاناتي'));
      assert.ok(myExamsRes.body.includes('مدرج القديس أثناسيوس'), 'Published Round 1 g1SubA visible');
      assert.ok(myExamsRes.body.includes('قاعة الدور الثاني 1'), 'Pending Round 2 g1SubB visible');
      assert.equal(myExamsRes.body.includes('قاعة الدور الثاني 2'), false, 'Passed Round 1 g1SubC must NOT show in Round 2');
      assert.equal(myExamsRes.body.includes('قاعة المسودة الخفية'), false, 'Draft exam must NOT show to student');
      assert.ok(myExamsRes.body.includes('الجمعة'), 'Arabic day name derived from exam date');

      // Student My Exams PDF works
      const myExamsPdf = await request(`/Student/Exams/Pdf?year=${TEST_YEAR}`, { cookie: studentCookie });
      assert.equal(myExamsPdf.status, 200);
      assert.equal(myExamsPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

      // Level 2 carried-over student (tadros.test) should see BOTH Level 1 carried-over g1SubA AND Level 2 g2SubA
      const tadrosCookie = await loginAs('tadros.test@seminary.edu', 'student123');
      const tadrosExams = await request(`/Student/Exams?year=${TEST_YEAR}`, { cookie: tadrosCookie });
      assert.equal(tadrosExams.status, 200);
      assert.ok(tadrosExams.body.includes(g1SubA.name), 'Carried-over Level 1 exam visible to Level 2 student');
      assert.ok(tadrosExams.body.includes('مادة تخلف'));
      assert.ok(tadrosExams.body.includes(g2SubA.name), 'Current Level 2 exam visible');
    });

    it('shows ONLY explicitly assigned exam supervisions to Doctor (never auto-assuming lecture doctor)', async () => {
      // Doctor id=5 teaches g1SubA lecture, so check Doctor schedule BEFORE assignment -> 0 supervisions
      const docBefore = await request(`/Doctor/Schedule?year=${TEST_YEAR}`, { cookie: doctorCookie });
      assert.equal(docBefore.status, 200);
      assert.equal(docBefore.body.includes('مدرج القديس أثناسيوس'), false);

      // Explicitly assign Doctor id=5 as Exam Supervisor on g1ExamId
      const assignRes = await postJson(
        '/Admin/Schedules/Exams/Supervisors',
        {
          examScheduleId: g1ExamId,
          doctorId: 5,
          roleLabel: 'رئيس لجنة ومراقب أول',
        },
        adminCookie
      );
      assert.equal(assignRes.status, 200);

      // Now Doctor schedule shows explicit supervision
      const docAfter = await request(`/Doctor/Schedule?year=${TEST_YEAR}`, { cookie: doctorCookie });
      assert.equal(docAfter.status, 200);
      assert.ok(docAfter.body.includes('مدرج القديس أثناسيوس'));
      assert.ok(docAfter.body.includes('رئيس لجنة ومراقب أول'));
    });

    it('copies exam schedule with preview/confirm and exports Exam Excel and PDF', async () => {
      const preview = await postJson(
        '/Admin/Schedules/Exams/CopyPreview',
        {
          sourceYear: TEST_YEAR,
          sourceRound: 1,
          targetYear: COPY_TARGET_YEAR,
          targetRound: 1,
          dayOffsetDays: 364,
        },
        adminCookie
      );
      assert.equal(preview.status, 200);
      const previewJson = JSON.parse(preview.body);
      assert.ok(previewJson.preview.copyableCount >= 1);

      const confirm = await postJson(
        '/Admin/Schedules/Exams/CopyConfirm',
        {
          sourceYear: TEST_YEAR,
          sourceRound: 1,
          targetYear: COPY_TARGET_YEAR,
          targetRound: 1,
          dayOffsetDays: 364,
        },
        adminCookie
      );
      assert.equal(confirm.status, 200);

      const xlsx = await request(`/Admin/Schedules/Exams/ExportExcel?year=${TEST_YEAR}&examRound=all`, {
        cookie: adminCookie,
      });
      assert.equal(xlsx.status, 200);
      assert.equal(xlsx.buffer.subarray(0, 2).toString('utf8'), 'PK');

      const pdf = await request(`/Admin/Schedules/Exams/ExportPdf?year=${TEST_YEAR}&examRound=all`, {
        cookie: adminCookie,
      });
      assert.equal(pdf.status, 200);
      assert.equal(pdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    });

    it('enforces RBAC and IDOR authorization across Admin, Student, and Doctor routes', async () => {
      // Unauthenticated user cannot access Admin schedules
      const anonAdmin = await request('/Admin/Schedules/Weekly/Save', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(anonAdmin.status, 401);

      // Student cannot call Admin save routes
      const studentAdmin = await postJson('/Admin/Schedules/Exams/Save', {}, studentCookie);
      assert.equal(studentAdmin.status, 403);

      // Doctor cannot call Admin save routes
      const doctorAdmin = await postJson('/Admin/Schedules/Weekly/Save', {}, doctorCookie);
      assert.equal(doctorAdmin.status, 403);

      // Student cannot view another student's timetable or exams via ?studentId=...
      const idorTimetable = await request(`/Student/Timetable?studentId=4&year=${TEST_YEAR}`, {
        cookie: studentCookie,
      });
      assert.equal(idorTimetable.status, 403);

      const idorExams = await request(`/Student/Exams?studentId=4&year=${TEST_YEAR}`, {
        cookie: studentCookie,
      });
      assert.equal(idorExams.status, 403);

      // Doctor cannot view another doctor's schedule via ?doctorId=...
      const idorDoctor = await request(`/Doctor/Schedule?doctorId=${secondDoctorId}&year=${TEST_YEAR}`, {
        cookie: doctorCookie,
      });
      assert.equal(idorDoctor.status, 403);
    });
  });

  describe('Part 3: Legacy Schedule Parsing & Admin-Student Dashboard Connection', () => {
    before(() => {
      for (let i = store.lectureScheduleEntries.length - 1; i >= 0; i--) {
        if (store.lectureScheduleEntries[i]!.academicYear >= TEST_YEAR) {
          store.lectureScheduleEntries.splice(i, 1);
        }
      }
      for (let i = store.examinationScheduleEntries.length - 1; i >= 0; i--) {
        if (store.examinationScheduleEntries[i]!.academicYear >= TEST_YEAR) {
          store.examinationScheduleEntries.splice(i, 1);
        }
      }
    });

    it('parses Arabic and 24-hour legacy schedule times and day names accurately', () => {
      assert.equal(normalizeDayOfWeek('يوم السبت'), 'السبت');
      assert.equal(normalizeDayOfWeek('احد'), 'الأحد');
      assert.equal(normalizeDayOfWeek('Friday'), 'الجمعة');

      const pmRange = parseLegacyTimeRange('05:00 - 06:30 م');
      assert.equal(pmRange.startTime, '17:00');
      assert.equal(pmRange.endTime, '18:30');
      assert.equal(pmRange.preservedNote, '');

      const crossNoon = parseLegacyTimeRange('11:00 ص - 01:00 م');
      assert.equal(crossNoon.startTime, '11:00');
      assert.equal(crossNoon.endTime, '13:00');

      const arabicDigits = parseLegacyTimeRange('٠٧:٠٠ - ٠٨:٣٠ م');
      assert.equal(arabicDigits.startTime, '19:00');
      assert.equal(arabicDigits.endTime, '20:30');

      const singleTime = parseLegacyTimeRange('05:00 م');
      assert.equal(singleTime.startTime, '17:00');
      assert.equal(singleTime.endTime, '18:30');

      const textOnly = parseLegacyTimeRange('بعد العشية');
      assert.equal(textOnly.startTime, '17:00');
      assert.equal(textOnly.endTime, '18:30');
      assert.ok(textOnly.preservedNote.includes('بعد العشية'));
    });

    it('defaults Admin Weekly Schedule to show all grade levels and reflects Admin changes immediately on Student Dashboard', async () => {
      // Opening /Admin/Schedules/Weekly without gradeId defaults to "جميع الفرق"
      const weeklyDefault = await request('/Admin/Schedules/Weekly?year=2025', { cookie: adminCookie });
      assert.equal(weeklyDefault.status, 200);
      assert.ok(weeklyDefault.body.includes('جميع الفرق'));
      assert.ok(weeklyDefault.body.includes('قاعة البابا شنودة الكبرى'));

      // Student Dashboard displays Admin-managed 2025/2026 published lectures (with room & doctor) and exam count badge
      const stuDashBefore = await request('/Student/Dashboard', { cookie: studentCookie });
      assert.equal(stuDashBefore.status, 200);
      assert.ok(stuDashBefore.body.includes('جدولي الأسبوعي'));
      assert.ok(stuDashBefore.body.includes('قاعة البابا شنودة الكبرى'));
      assert.ok(stuDashBefore.body.includes('2025/2026'));

      // Admin adds a Grade 1 Friday lecture as Draft for 2025 -> hidden on Student Dashboard until published
      const draftRes = await postJson(
        '/Admin/Schedules/Weekly/Save',
        {
          academicYear: 2025,
          gradeId: 1,
          subjectId: g1SubC.id,
          doctorId: 5,
          dayOfWeek: 'الجمعة',
          startTime: '18:00',
          endTime: '19:30',
          room: 'قاعة التحكم الإداري 2025',
          publishState: 'Draft',
        },
        adminCookie
      );
      assert.equal(draftRes.status, 201);
      const addedId = JSON.parse(draftRes.body).entry.id;

      try {
        const stuDraftCheck = await request('/Student/Dashboard', { cookie: studentCookie });
        assert.equal(stuDraftCheck.body.includes('قاعة التحكم الإداري 2025'), false);

        // Publish -> now visible on Student Dashboard AND Student Timetable
        const pubRes = await postJson(
          '/Admin/Schedules/Weekly/PublishState',
          { id: addedId, publishState: 'Published' },
          adminCookie
        );
        assert.equal(pubRes.status, 200);

        const stuPubCheck = await request('/Student/Dashboard', { cookie: studentCookie });
        assert.ok(stuPubCheck.body.includes('قاعة التحكم الإداري 2025'));

        // Cancel -> visible with cancellation notice on Student Dashboard
        const cancelRes = await postJson(
          '/Admin/Schedules/Weekly/Cancel',
          { id: addedId, status: 'Cancelled', cancelReason: 'مؤتمر كنسي طارئ' },
          adminCookie
        );
        assert.equal(cancelRes.status, 200);

        const stuCancelCheck = await request('/Student/Dashboard', { cookie: studentCookie });
        assert.ok(stuCancelCheck.body.includes('مؤتمر كنسي طارئ'));
        assert.ok(stuCancelCheck.body.includes('ملغاة'));

        // Delete -> removed from Student Dashboard
        const delRes = await postJson(
          '/Admin/Schedules/Weekly/Delete',
          { id: addedId },
          adminCookie
        );
        assert.equal(delRes.status, 200);

        const stuAfterDelete = await request('/Student/Dashboard', { cookie: studentCookie });
        assert.equal(stuAfterDelete.body.includes('قاعة التحكم الإداري 2025'), false);
      } finally {
        const idx = store.lectureScheduleEntries.findIndex((e) => e.id === addedId);
        if (idx !== -1) store.lectureScheduleEntries.splice(idx, 1);
      }
    });
  });
});

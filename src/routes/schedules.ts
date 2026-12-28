import { NextFunction, Request, Response, Router } from 'express';
import {
  DEFAULT_LEGACY_ACADEMIC_YEAR,
  formatAcademicYearLabel,
  resolveExplicitAcademicYear,
} from '../gradesHelper.js';
import { setFlash } from '../middleware/auth.js';
import {
  ALLOWED_PAGE_SIZES,
  buildPaginationQuery,
  getPaginationWindow,
  parsePaginationParams,
} from '../paginationHelper.js';
import {
  evaluateStudentSubjectStatuses,
  formatLevelName,
} from '../promotionHelper.js';
import { repo } from '../repo.js';
import { decodeOpaqueId } from '../security/tokens.js';
import {
  generateExamScheduleExcel,
  generateExamSchedulePdf,
  generateWeeklyTimetableExcel,
  generateWeeklyTimetablePdf,
} from '../scheduleExport.js';
import {
  ARABIC_WEEK_DAYS,
  buildScheduleAcademicYearChoices,
  computeDurationMinutes,
  formatExamRoundDisplay,
  formatExamScopeDisplay,
  formatExamStatusLabel,
  formatLectureStatusLabel,
  formatPublishStateLabel,
  getEligibleStudentsForExam,
  normalizeDayOfWeek,
  normalizeTimeHHMM,
  previewExamScheduleCopy,
  previewWeeklyTimetableCopy,
  validateAndDetectExamConflicts,
  validateAndDetectLectureConflicts,
  type ExamRoundNumber,
  type ExamScope,
  type ExamStatus,
  type SchedulePublishState,
} from '../scheduleHelper.js';

const router = Router();

function wantsJson(req: Request): boolean {
  const accept = String(req.get('accept') ?? '');
  const xhr = String(req.get('x-requested-with') ?? '');
  const contentType = String(req.get('content-type') ?? '');
  return (
    req.query.format === 'json' ||
    accept.includes('application/json') ||
    xhr.toLowerCase() === 'xmlhttprequest' ||
    contentType.includes('application/json')
  );
}

function requireScheduleRoles(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.session.userId || !req.session.role) {
      if (wantsJson(req)) {
        return res.status(401).json({ ok: false, message: 'يرجى تسجيل الدخول أولاً.' });
      }
      return res.redirect('/Account/Login');
    }
    if (!allowedRoles.includes(req.session.role)) {
      if (wantsJson(req)) {
        return res.status(403).json({ ok: false, message: 'غير مصرح لك بالوصول إلى هذه الصفحة.' });
      }
      return res.redirect('/Account/AccessDenied');
    }
    next();
  };
}

function getActor(req: Request): { userId: number | null; name: string } {
  return {
    userId: req.session.userId ?? null,
    name: req.session.fullName ?? 'الإدارة',
  };
}

function parseViewYearFilter(raw: unknown, fallback: number | null = DEFAULT_LEGACY_ACADEMIC_YEAR): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = resolveExplicitAcademicYear(raw, '');
  return parsed ?? fallback;
}

function parsePositiveInt(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseBooleanFlag(raw: unknown): boolean {
  if (raw === true || raw === 1) return true;
  const s = String(raw ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'on' || s === 'yes';
}

// =========================================================================
// ADMIN HUB: إدارة الجداول والمواعيد
// =========================================================================

router.get('/Admin/Schedules', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const [distinctYears, allLectures, allExams, auditLogs, grades] = await Promise.all([
      repo.getDistinctScheduleYears(),
      repo.getLectureScheduleEntries({ excludeArchived: false }),
      repo.getExaminationScheduleEntries({ excludeArchived: false }),
      repo.getScheduleAuditLogs({ limit: 25 }),
      repo.getAllGrades(),
    ]);

    const yearOptions = buildScheduleAcademicYearChoices(distinctYears);
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;

    const yearLectures = allLectures.filter(
      (l) => l.academicYear === selectedYear && l.publishState !== 'Archived'
    );
    const yearExams = allExams.filter(
      (e) => e.academicYear === selectedYear && e.publishState !== 'Archived'
    );

    const activeGrades = grades.filter((g) => g.id >= 1 && g.id <= 4);
    const levelStats = activeGrades.map((g) => {
      const lvlLectures = yearLectures.filter((l) => l.gradeId === g.id);
      const lvlExamsR1 = yearExams.filter((e) => e.gradeId === g.id && e.examRound === 1);
      const lvlExamsR2 = yearExams.filter((e) => e.gradeId === g.id && e.examRound === 2);
      return {
        gradeId: g.id,
        gradeName: formatLevelName(g.id),
        lecturesTotal: lvlLectures.length,
        lecturesPublished: lvlLectures.filter((l) => l.publishState === 'Published').length,
        lecturesCancelled: lvlLectures.filter((l) => l.status === 'Cancelled').length,
        examsR1Total: lvlExamsR1.length,
        examsR1Published: lvlExamsR1.filter((e) => e.publishState === 'Published').length,
        examsR2Total: lvlExamsR2.length,
        examsR2Published: lvlExamsR2.filter((e) => e.publishState === 'Published').length,
      };
    });

    res.render('admin/schedulesHub', {
      title: 'إدارة الجداول والمواعيد',
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      yearOptions,
      levelStats,
      totals: {
        lecturesTotal: yearLectures.length,
        lecturesPublished: yearLectures.filter((l) => l.publishState === 'Published').length,
        examsTotal: yearExams.length,
        examsPublished: yearExams.filter((e) => e.publishState === 'Published').length,
      },
      auditLogs,
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PART 1: ADMIN WEEKLY LECTURE TIMETABLE
// =========================================================================

router.get('/Admin/Schedules/Weekly', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const [distinctYears, grades, allSubjects, doctors, auditLogs] = await Promise.all([
      repo.getDistinctScheduleYears(),
      repo.getAllGrades(),
      repo.getAllSubjects(),
      repo.getScheduleDoctors(),
      repo.getScheduleAuditLogs({ scheduleType: 'Lecture', limit: 20 }),
    ]);

    const yearOptions = buildScheduleAcademicYearChoices(distinctYears);
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const rawGradeId = String(req.query.gradeId ?? 'all').trim();
    const selectedGradeId = rawGradeId === 'all' ? null : parsePositiveInt(rawGradeId) ?? null;
    const doctorFilterId = parsePositiveInt(req.query.doctorId);
    const dayFilter = normalizeDayOfWeek(req.query.dayOfWeek);
    const rawPub = String(req.query.publishState ?? 'all').trim();
    const publishStateFilter: SchedulePublishState | 'all' =
      rawPub === 'Draft' || rawPub === 'Published' || rawPub === 'Archived' ? rawPub : 'all';

    const entries = await repo.getLectureScheduleEntries({
      academicYear: selectedYear,
      gradeId: selectedGradeId,
      doctorId: doctorFilterId,
      dayOfWeek: dayFilter,
      publishState: publishStateFilter,
      excludeArchived: publishStateFilter === 'all',
    });

    const groupedByDay = ARABIC_WEEK_DAYS.map((day) => ({
      day,
      entries: entries.filter((e) => e.dayOfWeek === day),
    }));

    const activeGrades = grades.filter((g) => g.id >= 1 && g.id <= 4);

    res.render('admin/weeklySchedule', {
      title: 'الجدول الأسبوعي للمحاضرات',
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      selectedGradeId,
      selectedGradeName: selectedGradeId ? formatLevelName(selectedGradeId) : 'جميع الفرق',
      doctorFilterId,
      dayFilter,
      publishStateFilter,
      yearOptions,
      grades: activeGrades,
      allSubjects,
      doctors,
      entries,
      groupedByDay,
      weekDays: ARABIC_WEEK_DAYS,
      auditLogs,
      formatLevelName,
      formatPublishStateLabel,
      formatLectureStatusLabel,
      isPrintMode: req.query.print === '1',
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/CheckConflicts', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const academicYear = resolveExplicitAcademicYear(req.body.academicYear, req.body.customAcademicYear);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const subjectId = parsePositiveInt(req.body.subjectId);
    const doctorId = parsePositiveInt(req.body.doctorId);

    const [allEntries, subject, doctors] = await Promise.all([
      repo.getLectureScheduleEntries({ academicYear: academicYear ?? undefined }),
      subjectId ? repo.getSubjectById(subjectId) : Promise.resolve(null),
      repo.getScheduleDoctors(),
    ]);

    const doctor = doctors.find((d) => d.id === doctorId) ?? null;
    const result = validateAndDetectLectureConflicts({
      input: {
        id,
        academicYear,
        gradeId,
        subjectId,
        doctorId,
        dayOfWeek: req.body.dayOfWeek ?? null,
        startTime: req.body.startTime ?? null,
        endTime: req.body.endTime ?? null,
        room: req.body.room ?? null,
      },
      existingEntries: allEntries,
      subject,
      doctor,
      allowConflictOverride: parseBooleanFlag(req.body.allowConflictOverride),
      overrideReason: req.body.overrideReason ?? null,
    });

    return res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/Save', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const academicYear = resolveExplicitAcademicYear(req.body.academicYear, req.body.customAcademicYear);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const subjectId = parsePositiveInt(req.body.subjectId);
    const doctorId = parsePositiveInt(req.body.doctorId);
    const dayOfWeek = normalizeDayOfWeek(req.body.dayOfWeek);
    const startTime = normalizeTimeHHMM(req.body.startTime);
    const endTime = normalizeTimeHHMM(req.body.endTime);
    const room = String(req.body.room ?? '').trim();
    const notes = String(req.body.notes ?? '').trim();
    const allowConflictOverride = parseBooleanFlag(req.body.allowConflictOverride);
    const overrideReason = String(req.body.overrideReason ?? '').trim();
    const publishStateRaw = String(req.body.publishState ?? 'Draft').trim();
    const publishState: SchedulePublishState =
      publishStateRaw === 'Published' || publishStateRaw === 'Archived' ? publishStateRaw : 'Draft';

    const backUrl = `/Admin/Schedules/Weekly?year=${academicYear ?? DEFAULT_LEGACY_ACADEMIC_YEAR}&gradeId=${gradeId ?? 1}`;

    const [allEntries, subject, doctors] = await Promise.all([
      repo.getLectureScheduleEntries({ academicYear: academicYear ?? undefined }),
      subjectId ? repo.getSubjectById(subjectId) : Promise.resolve(null),
      repo.getScheduleDoctors(),
    ]);

    const doctor = doctors.find((d) => d.id === doctorId) ?? null;
    const validation = validateAndDetectLectureConflicts({
      input: {
        id,
        academicYear,
        gradeId,
        subjectId,
        doctorId,
        dayOfWeek: req.body.dayOfWeek ?? null,
        startTime: req.body.startTime ?? null,
        endTime: req.body.endTime ?? null,
        room,
      },
      existingEntries: allEntries,
      subject,
      doctor,
      allowConflictOverride,
      overrideReason,
    });

    if (!validation.valid) {
      const msg = validation.conflicts.map((c) => c.message).join(' | ');
      const status = validation.hasHardErrors ? 400 : 409;
      if (wantsJson(req)) {
        return res.status(status).json({ ok: false, message: msg, validation });
      }
      setFlash(req, { alertType: 'danger', alertMessage: msg });
      return res.redirect(backUrl);
    }

    const actor = getActor(req);
    const saved = id
      ? await repo.updateLectureScheduleEntry(
          id,
          {
            gradeId: gradeId!,
            academicYear: academicYear!,
            subjectId: subjectId!,
            doctorId: doctorId!,
            dayOfWeek: dayOfWeek!,
            startTime: startTime!,
            endTime: endTime!,
            room,
            notes,
          },
          actor,
          validation.overrideApplied ? overrideReason : undefined
        )
      : await repo.createLectureScheduleEntry(
          {
            gradeId: gradeId!,
            academicYear: academicYear!,
            subjectId: subjectId!,
            doctorId: doctorId!,
            dayOfWeek: dayOfWeek!,
            startTime: startTime!,
            endTime: endTime!,
            room,
            notes,
            publishState,
          },
          actor,
          validation.overrideApplied
            ? { action: 'ConflictOverride', summaryPrefix: 'إضافة مع تجاوز تعارض', overrideReason }
            : undefined
        );

    if (!saved) {
      if (wantsJson(req)) {
        return res.status(404).json({ ok: false, message: 'لم يتم العثور على المحاضرة المطلوبة.' });
      }
      setFlash(req, { alertType: 'danger', alertMessage: 'لم يتم العثور على المحاضرة المطلوبة.' });
      return res.redirect(backUrl);
    }

    const successMsg = id ? 'تم تحديث بيانات المحاضرة بنجاح.' : 'تمت إضافة المحاضرة إلى الجدول بنجاح.';
    if (wantsJson(req)) {
      return res.status(id ? 200 : 201).json({ ok: true, message: successMsg, entry: saved, validation });
    }
    setFlash(req, { alertType: 'success', alertMessage: successMsg });
    return res.redirect(backUrl);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/Cancel', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const actionStatus = String(req.body.status ?? 'Cancelled').trim() === 'Scheduled' ? 'Scheduled' : 'Cancelled';
    const cancelReason = String(req.body.cancelReason ?? '').trim();
    const existing = id ? await repo.getLectureScheduleEntryById(id) : null;
    if (!existing) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'المحاضرة غير موجودة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'المحاضرة غير موجودة.' });
      return res.redirect('/Admin/Schedules/Weekly');
    }

    if (actionStatus === 'Scheduled') {
      const [allEntries, subject, doctors] = await Promise.all([
        repo.getLectureScheduleEntries({ academicYear: existing.academicYear }),
        repo.getSubjectById(existing.subjectId),
        repo.getScheduleDoctors(),
      ]);
      const doctor = doctors.find((d) => d.id === existing.doctorId) ?? null;
      const check = validateAndDetectLectureConflicts({
        input: {
          id: existing.id,
          academicYear: existing.academicYear,
          gradeId: existing.gradeId,
          subjectId: existing.subjectId,
          doctorId: existing.doctorId,
          dayOfWeek: existing.dayOfWeek,
          startTime: existing.startTime,
          endTime: existing.endTime,
          room: existing.room,
        },
        existingEntries: allEntries,
        subject,
        doctor,
      });
      if (!check.valid) {
        const msg = check.conflicts.map((c) => c.message).join(' | ');
        if (wantsJson(req)) return res.status(409).json({ ok: false, message: msg, validation: check });
        setFlash(req, { alertType: 'danger', alertMessage: msg });
        return res.redirect(`/Admin/Schedules/Weekly?year=${existing.academicYear}&gradeId=${existing.gradeId}`);
      }
    }

    const updated = await repo.setLectureStatus(existing.id, actionStatus, cancelReason, getActor(req));
    const msg = actionStatus === 'Cancelled' ? 'تم إلغاء المحاضرة مع الاحتفاظ بسجلها التاريخي.' : 'تمت إعادة تفعيل المحاضرة.';
    if (wantsJson(req)) return res.json({ ok: true, message: msg, entry: updated });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Weekly?year=${existing.academicYear}&gradeId=${existing.gradeId}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/Delete', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const existing = id ? await repo.getLectureScheduleEntryById(id) : null;
    if (!existing) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'المحاضرة غير موجودة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'المحاضرة غير موجودة.' });
      return res.redirect('/Admin/Schedules/Weekly');
    }
    await repo.deleteLectureScheduleEntry(existing.id, getActor(req));
    if (wantsJson(req)) return res.json({ ok: true, message: 'تم حذف المحاضرة بنجاح.' });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف المحاضرة بنجاح.' });
    return res.redirect(`/Admin/Schedules/Weekly?year=${existing.academicYear}&gradeId=${existing.gradeId}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/PublishState', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const stateRaw = String(req.body.publishState ?? '').trim();
    const state: SchedulePublishState | null =
      stateRaw === 'Draft' || stateRaw === 'Published' || stateRaw === 'Archived' ? stateRaw : null;
    if (!id || !state) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'بيانات حالة النشر غير صالحة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'بيانات حالة النشر غير صالحة.' });
      return res.redirect('/Admin/Schedules/Weekly');
    }

    const updated = await repo.setLecturePublishState(id, state, getActor(req));
    if (!updated) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'المحاضرة غير موجودة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'المحاضرة غير موجودة.' });
      return res.redirect('/Admin/Schedules/Weekly');
    }
    const msg = `تم تغيير حالة المحاضرة إلى "${formatPublishStateLabel(state).label}".`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, entry: updated });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Weekly?year=${updated.academicYear}&gradeId=${updated.gradeId}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/BulkPublish', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const academicYear = resolveExplicitAcademicYear(req.body.academicYear, req.body.customAcademicYear);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const stateRaw = String(req.body.publishState ?? '').trim();
    const state: SchedulePublishState | null =
      stateRaw === 'Draft' || stateRaw === 'Published' || stateRaw === 'Archived' ? stateRaw : null;

    if (!academicYear || !state) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'يجب تحديد السنة الدراسية وحالة النشر.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'يجب تحديد السنة الدراسية وحالة النشر.' });
      return res.redirect('/Admin/Schedules/Weekly');
    }

    const affected = await repo.bulkPublishWeeklySchedule(academicYear, gradeId, state, getActor(req));
    const msg = `تم تحديث ${affected} محاضرة إلى حالة "${formatPublishStateLabel(state).label}".`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, affected });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Weekly?year=${academicYear}&gradeId=${gradeId ?? 'all'}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/CopyPreview', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const sourceYear = resolveExplicitAcademicYear(req.body.sourceYear, '');
    const sourceGradeId = parsePositiveInt(req.body.sourceGradeId);
    const targetYear = resolveExplicitAcademicYear(req.body.targetYear, req.body.customTargetYear);
    const targetGradeId = parsePositiveInt(req.body.targetGradeId);

    if (!sourceYear || !sourceGradeId || !targetYear || !targetGradeId) {
      return res.status(400).json({ ok: false, message: 'يجب تحديد السنة والفرقة للمصدر والهدف.' });
    }
    if (sourceYear === targetYear && sourceGradeId === targetGradeId) {
      return res.status(400).json({ ok: false, message: 'لا يمكن نسخ الجدول إلى نفس السنة ونفس الفرقة.' });
    }

    const [allSource, allTarget, allSubjects, doctors] = await Promise.all([
      repo.getLectureScheduleEntries({ academicYear: sourceYear, gradeId: sourceGradeId }),
      repo.getLectureScheduleEntries({ academicYear: targetYear }),
      repo.getAllSubjects(),
      repo.getScheduleDoctors(),
    ]);

    const preview = previewWeeklyTimetableCopy({
      sourceEntries: allSource,
      existingTargetEntries: allTarget,
      allSubjects,
      doctors,
      sourceAcademicYear: sourceYear,
      sourceGradeId,
      targetAcademicYear: targetYear,
      targetGradeId,
    });

    return res.json({ ok: true, preview });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Weekly/CopyConfirm', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const sourceYear = resolveExplicitAcademicYear(req.body.sourceYear, '');
    const sourceGradeId = parsePositiveInt(req.body.sourceGradeId);
    const targetYear = resolveExplicitAcademicYear(req.body.targetYear, req.body.customTargetYear);
    const targetGradeId = parsePositiveInt(req.body.targetGradeId);
    const backUrl = `/Admin/Schedules/Weekly?year=${targetYear ?? DEFAULT_LEGACY_ACADEMIC_YEAR}&gradeId=${targetGradeId ?? 1}`;

    if (!sourceYear || !sourceGradeId || !targetYear || !targetGradeId) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'بيانات النسخ غير مكتملة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'بيانات النسخ غير مكتملة.' });
      return res.redirect(backUrl);
    }
    if (sourceYear === targetYear && sourceGradeId === targetGradeId) {
      const msg = 'لا يمكن نسخ الجدول إلى نفس السنة ونفس الفرقة.';
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: msg });
      setFlash(req, { alertType: 'danger', alertMessage: msg });
      return res.redirect(backUrl);
    }

    const [allSource, allTarget, allSubjects, doctors] = await Promise.all([
      repo.getLectureScheduleEntries({ academicYear: sourceYear, gradeId: sourceGradeId }),
      repo.getLectureScheduleEntries({ academicYear: targetYear }),
      repo.getAllSubjects(),
      repo.getScheduleDoctors(),
    ]);

    const preview = previewWeeklyTimetableCopy({
      sourceEntries: allSource,
      existingTargetEntries: allTarget,
      allSubjects,
      doctors,
      sourceAcademicYear: sourceYear,
      sourceGradeId,
      targetAcademicYear: targetYear,
      targetGradeId,
    });

    const readyItems = preview.items
      .filter((i) => i.action === 'copy' && i.targetSubjectId !== null)
      .map((i) => ({
        gradeId: targetGradeId,
        academicYear: targetYear,
        subjectId: i.targetSubjectId!,
        doctorId: i.sourceEntry.doctorId,
        dayOfWeek: i.sourceEntry.dayOfWeek,
        startTime: i.sourceEntry.startTime,
        endTime: i.sourceEntry.endTime,
        room: i.sourceEntry.room,
        notes: i.sourceEntry.notes,
      }));

    if (readyItems.length === 0) {
      const msg = 'لا توجد محاضرات صالحة للنسخ (جميع المحاضرات متكررة أو متعارضة أو غير مطابقة).';
      if (wantsJson(req)) return res.status(409).json({ ok: false, message: msg, preview });
      setFlash(req, { alertType: 'danger', alertMessage: msg });
      return res.redirect(backUrl);
    }

    const copiedCount = await repo.copyWeeklyScheduleBatch(
      readyItems,
      { sourceYear, sourceGradeId, targetYear, targetGradeId },
      getActor(req)
    );

    const msg = `تم نسخ ${copiedCount} محاضرة كمسودة بنجاح${preview.conflictCount > 0 ? ` (تم تخطي ${preview.conflictCount} محاضرة متعارضة)` : ''}.`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, copiedCount, preview });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(backUrl);
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Schedules/Weekly/ExportExcel', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const rawGrade = String(req.query.gradeId ?? 'all').trim();
    const gradeId = rawGrade === 'all' ? null : parsePositiveInt(rawGrade);
    const entries = await repo.getLectureScheduleEntries({
      academicYear: selectedYear,
      gradeId,
      excludeArchived: true,
    });
    const gradeName = gradeId ? formatLevelName(gradeId) : 'جميع الفرق';
    const buf = await generateWeeklyTimetableExcel({ entries, academicYear: selectedYear, gradeName });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="weekly-timetable-${selectedYear}-${gradeId ?? 'all'}.xlsx"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Schedules/Weekly/ExportPdf', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const rawGrade = String(req.query.gradeId ?? 'all').trim();
    const gradeId = rawGrade === 'all' ? null : parsePositiveInt(rawGrade);
    const entries = await repo.getLectureScheduleEntries({
      academicYear: selectedYear,
      gradeId,
      excludeArchived: true,
    });
    const gradeName = gradeId ? formatLevelName(gradeId) : 'جميع الفرق';
    const buf = await generateWeeklyTimetablePdf({ entries, academicYear: selectedYear, gradeName });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="weekly-timetable-${selectedYear}-${gradeId ?? 'all'}.pdf"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// PART 2: ADMIN EXAMINATION SCHEDULE (إدارة جدول الامتحانات)
// =========================================================================

router.get('/Admin/Schedules/Exams', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const [distinctYears, grades, allSubjects, doctors, auditLogs] = await Promise.all([
      repo.getDistinctScheduleYears(),
      repo.getAllGrades(),
      repo.getAllSubjects(),
      repo.getScheduleDoctors(),
      repo.getScheduleAuditLogs({ scheduleType: 'Exam', limit: 20 }),
    ]);

    const yearOptions = buildScheduleAcademicYearChoices(distinctYears);
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const gradeFilterId = parsePositiveInt(req.query.gradeId);
    const rawRound = String(req.query.examRound ?? '1').trim();
    const examRoundFilter: ExamRoundNumber | null =
      rawRound === 'all' ? null : Number(rawRound) === 2 ? 2 : 1;
    const subjectFilterId = parsePositiveInt(req.query.subjectId);
    const examDateFilter = String(req.query.examDate ?? '').trim() || null;
    const search = String(req.query.q ?? '').trim();
    const rawPub = String(req.query.publishState ?? 'all').trim();
    const publishStateFilter: SchedulePublishState | 'all' =
      rawPub === 'Draft' || rawPub === 'Published' || rawPub === 'Archived' ? rawPub : 'all';

    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [pagedResult, allForSummary] = await Promise.all([
      repo.getExaminationScheduleEntriesPaged({
        academicYear: selectedYear,
        gradeId: gradeFilterId,
        examRound: examRoundFilter,
        subjectId: subjectFilterId,
        examDate: examDateFilter,
        publishState: publishStateFilter,
        excludeArchived: publishStateFilter === 'all',
        search,
        page,
        pageSize,
      }),
      repo.getExaminationScheduleEntries({
        academicYear: selectedYear,
        excludeArchived: true,
      }),
    ]);

    const baseFilterQuery = {
      year: selectedYear,
      gradeId: gradeFilterId ?? '',
      examRound: examRoundFilter ?? 'all',
      subjectId: subjectFilterId ?? '',
      examDate: examDateFilter ?? '',
      publishState: publishStateFilter,
      q: search,
      pageSize,
    };

    const activeGrades = grades.filter((g) => g.id >= 1 && g.id <= 4);

    res.render('admin/examSchedule', {
      title: 'إدارة جدول الامتحانات',
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      gradeFilterId,
      examRoundFilter,
      subjectFilterId,
      examDateFilter,
      publishStateFilter,
      search,
      yearOptions,
      grades: activeGrades,
      allSubjects,
      doctors,
      pagedResult,
      paginationWindow: getPaginationWindow(pagedResult.page, pagedResult.totalPages),
      allowedPageSizes: ALLOWED_PAGE_SIZES,
      buildPageUrl: (p: number) => `/Admin/Schedules/Exams${buildPaginationQuery(baseFilterQuery, { page: p })}`,
      summaryStats: {
        round1Total: allForSummary.filter((e) => e.examRound === 1).length,
        round1Published: allForSummary.filter((e) => e.examRound === 1 && e.publishState === 'Published').length,
        round2Total: allForSummary.filter((e) => e.examRound === 2).length,
        round2Published: allForSummary.filter((e) => e.examRound === 2 && e.publishState === 'Published').length,
        cancelledOrPostponed: allForSummary.filter((e) => e.status !== 'Scheduled').length,
      },
      auditLogs,
      formatLevelName,
      formatExamRoundDisplay,
      formatExamScopeDisplay,
      formatPublishStateLabel,
      formatExamStatusLabel,
      isPrintMode: req.query.print === '1',
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/CheckConflicts', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const academicYear = resolveExplicitAcademicYear(req.body.academicYear, req.body.customAcademicYear);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const subjectId = parsePositiveInt(req.body.subjectId);
    const examRound = Number(req.body.examRound);

    const [allExams, subject, allSubjects, students, attempts] = await Promise.all([
      repo.getExaminationScheduleEntries({ academicYear: academicYear ?? undefined }),
      subjectId ? repo.getSubjectById(subjectId) : Promise.resolve(null),
      repo.getAllSubjects(),
      repo.getScheduleStudents(),
      repo.getAllStudentAttempts(),
    ]);

    const validation = validateAndDetectExamConflicts({
      input: {
        id,
        academicYear,
        gradeId,
        subjectId,
        examRound: Number.isInteger(examRound) ? examRound : null,
        examScope: req.body.examScope ?? 'Regular',
        examDate: req.body.examDate ?? null,
        startTime: req.body.startTime ?? null,
        endTime: req.body.endTime ?? null,
        durationMinutes: parsePositiveInt(req.body.durationMinutes),
        examHall: req.body.examHall ?? null,
      },
      existingEntries: allExams,
      subject,
      students,
      attempts,
      subjectsCatalog: allSubjects,
      allowConflictOverride: parseBooleanFlag(req.body.allowConflictOverride),
      overrideReason: req.body.overrideReason ?? null,
    });

    return res.json(validation);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/Save', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const academicYear = resolveExplicitAcademicYear(req.body.academicYear, req.body.customAcademicYear);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const subjectId = parsePositiveInt(req.body.subjectId);
    const examRoundRaw = Number(req.body.examRound);
    const examScope: ExamScope = req.body.examScope === 'CarriedOver' ? 'CarriedOver' : 'Regular';
    const examDate = String(req.body.examDate ?? '').trim();
    const startTime = normalizeTimeHHMM(req.body.startTime);
    const endTime = normalizeTimeHHMM(req.body.endTime);
    const examHall = String(req.body.examHall ?? '').trim();
    const notes = String(req.body.notes ?? '').trim();
    const allowConflictOverride = parseBooleanFlag(req.body.allowConflictOverride);
    const overrideReason = String(req.body.overrideReason ?? '').trim();
    const publishStateRaw = String(req.body.publishState ?? 'Draft').trim();
    const publishState: SchedulePublishState =
      publishStateRaw === 'Published' || publishStateRaw === 'Archived' ? publishStateRaw : 'Draft';

    const backUrl = `/Admin/Schedules/Exams?year=${academicYear ?? DEFAULT_LEGACY_ACADEMIC_YEAR}&examRound=${examRoundRaw === 2 ? 2 : 1}`;

    const [allExams, subject, allSubjects, students, attempts] = await Promise.all([
      repo.getExaminationScheduleEntries({ academicYear: academicYear ?? undefined }),
      subjectId ? repo.getSubjectById(subjectId) : Promise.resolve(null),
      repo.getAllSubjects(),
      repo.getScheduleStudents(),
      repo.getAllStudentAttempts(),
    ]);

    const validation = validateAndDetectExamConflicts({
      input: {
        id,
        academicYear,
        gradeId,
        subjectId,
        examRound: Number.isInteger(examRoundRaw) ? examRoundRaw : null,
        examScope: req.body.examScope ?? 'Regular',
        examDate,
        startTime: req.body.startTime ?? null,
        endTime: req.body.endTime ?? null,
        durationMinutes: parsePositiveInt(req.body.durationMinutes),
        examHall,
      },
      existingEntries: allExams,
      subject,
      students,
      attempts,
      subjectsCatalog: allSubjects,
      allowConflictOverride,
      overrideReason,
    });

    if (!validation.valid) {
      const msg = validation.conflicts.map((c) => c.message).join(' | ');
      const status = validation.hasHardErrors ? 400 : 409;
      if (wantsJson(req)) {
        return res.status(status).json({ ok: false, message: msg, validation });
      }
      setFlash(req, { alertType: 'danger', alertMessage: msg });
      return res.redirect(backUrl);
    }

    const durationMinutes =
      parsePositiveInt(req.body.durationMinutes) ?? computeDurationMinutes(startTime!, endTime!);
    const actor = getActor(req);

    const saved = id
      ? await repo.updateExaminationScheduleEntry(
          id,
          {
            academicYear: academicYear!,
            gradeId: gradeId!,
            subjectId: subjectId!,
            examRound: examRoundRaw as ExamRoundNumber,
            examScope,
            examDate,
            startTime: startTime!,
            endTime: endTime!,
            durationMinutes,
            examHall,
            notes,
          },
          actor,
          validation.overrideApplied ? overrideReason : undefined
        )
      : await repo.createExaminationScheduleEntry(
          {
            academicYear: academicYear!,
            gradeId: gradeId!,
            subjectId: subjectId!,
            examRound: examRoundRaw as ExamRoundNumber,
            examScope,
            examDate,
            startTime: startTime!,
            endTime: endTime!,
            durationMinutes,
            examHall,
            notes,
            publishState,
          },
          actor,
          validation.overrideApplied
            ? { action: 'ConflictOverride', overrideReason }
            : undefined
        );

    if (!saved) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'الامتحان غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'الامتحان غير موجود.' });
      return res.redirect(backUrl);
    }

    const msg = id ? 'تم تحديث بيانات الامتحان بنجاح.' : 'تمت إضافة الامتحان إلى الجدول بنجاح.';
    if (wantsJson(req)) {
      return res.status(id ? 200 : 201).json({ ok: true, message: msg, entry: saved, validation });
    }
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(backUrl);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/Status', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const rawStatus = String(req.body.status ?? '').trim();
    const status: ExamStatus | null =
      rawStatus === 'Scheduled' || rawStatus === 'Cancelled' || rawStatus === 'Postponed'
        ? rawStatus
        : null;
    const statusReason = String(req.body.statusReason ?? '').trim();
    const newExamDate = String(req.body.newExamDate ?? '').trim() || null;
    const newStartTime = normalizeTimeHHMM(req.body.newStartTime);
    const newEndTime = normalizeTimeHHMM(req.body.newEndTime);
    const newExamHall = String(req.body.newExamHall ?? '').trim() || null;

    if (!id || !status) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'بيانات الحالة غير صالحة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'بيانات الحالة غير صالحة.' });
      return res.redirect('/Admin/Schedules/Exams');
    }

    const existing = await repo.getExaminationScheduleEntryById(id);
    if (!existing) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'الامتحان غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'الامتحان غير موجود.' });
      return res.redirect('/Admin/Schedules/Exams');
    }

    if (status === 'Postponed' || status === 'Scheduled') {
      const targetDate = newExamDate ?? existing.examDate;
      const targetStart = newStartTime ?? existing.startTime;
      const targetEnd = newEndTime ?? existing.endTime;
      const targetHall = newExamHall ?? existing.examHall;
      const [allExams, subject, allSubjects, students, attempts] = await Promise.all([
        repo.getExaminationScheduleEntries({ academicYear: existing.academicYear }),
        repo.getSubjectById(existing.subjectId),
        repo.getAllSubjects(),
        repo.getScheduleStudents(),
        repo.getAllStudentAttempts(),
      ]);
      const validation = validateAndDetectExamConflicts({
        input: {
          id: existing.id,
          academicYear: existing.academicYear,
          gradeId: existing.gradeId,
          subjectId: existing.subjectId,
          examRound: existing.examRound,
          examScope: existing.examScope,
          examDate: targetDate,
          startTime: targetStart,
          endTime: targetEnd,
          examHall: targetHall,
        },
        existingEntries: allExams,
        subject,
        students,
        attempts,
        subjectsCatalog: allSubjects,
        allowConflictOverride: parseBooleanFlag(req.body.allowConflictOverride),
        overrideReason: statusReason || String(req.body.overrideReason ?? ''),
      });
      if (!validation.valid) {
        const msg = validation.conflicts.map((c) => c.message).join(' | ');
        const code = validation.hasHardErrors ? 400 : 409;
        if (wantsJson(req)) return res.status(code).json({ ok: false, message: msg, validation });
        setFlash(req, { alertType: 'danger', alertMessage: msg });
        return res.redirect(`/Admin/Schedules/Exams?year=${existing.academicYear}&examRound=${existing.examRound}`);
      }
    }

    const updated = await repo.updateExamStatus(
      existing.id,
      {
        status,
        statusReason,
        newExamDate,
        newStartTime,
        newEndTime,
        newExamHall,
      },
      getActor(req)
    );
    const msg =
      status === 'Cancelled'
        ? 'تم إلغاء الامتحان مع الاحتفاظ بسجله التاريخي.'
        : status === 'Postponed'
          ? 'تم تأجيل الامتحان وتحديث موعده مع حفظ التاريخ الأصلي.'
          : 'تمت استعادة حالة الامتحان إلى مجدول.';
    if (wantsJson(req)) return res.json({ ok: true, message: msg, entry: updated });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Exams?year=${existing.academicYear}&examRound=${existing.examRound}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/Delete', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const existing = id ? await repo.getExaminationScheduleEntryById(id) : null;
    if (!existing) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'الامتحان غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'الامتحان غير موجود.' });
      return res.redirect('/Admin/Schedules/Exams');
    }
    await repo.deleteExaminationScheduleEntry(existing.id, getActor(req));
    if (wantsJson(req)) return res.json({ ok: true, message: 'تم حذف الامتحان بنجاح.' });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف الامتحان بنجاح.' });
    return res.redirect(`/Admin/Schedules/Exams?year=${existing.academicYear}&examRound=${existing.examRound}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/PublishState', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.body.id);
    const stateRaw = String(req.body.publishState ?? '').trim();
    const state: SchedulePublishState | null =
      stateRaw === 'Draft' || stateRaw === 'Published' || stateRaw === 'Archived' ? stateRaw : null;
    if (!id || !state) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'بيانات النشر غير صالحة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'بيانات النشر غير صالحة.' });
      return res.redirect('/Admin/Schedules/Exams');
    }
    const updated = await repo.setExamPublishState(id, state, getActor(req));
    if (!updated) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'الامتحان غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'الامتحان غير موجود.' });
      return res.redirect('/Admin/Schedules/Exams');
    }
    const msg = `تم تغيير حالة الامتحان إلى "${formatPublishStateLabel(state).label}".`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, entry: updated });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Exams?year=${updated.academicYear}&examRound=${updated.examRound}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/BulkPublish', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const academicYear = resolveExplicitAcademicYear(req.body.academicYear, req.body.customAcademicYear);
    const examRound = parsePositiveInt(req.body.examRound);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const stateRaw = String(req.body.publishState ?? '').trim();
    const state: SchedulePublishState | null =
      stateRaw === 'Draft' || stateRaw === 'Published' || stateRaw === 'Archived' ? stateRaw : null;
    if (!academicYear || !state) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'يجب تحديد السنة الدراسية وحالة النشر.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'يجب تحديد السنة الدراسية وحالة النشر.' });
      return res.redirect('/Admin/Schedules/Exams');
    }

    const affected = await repo.bulkPublishExamSchedule(
      {
        academicYear,
        examRound: examRound === 1 || examRound === 2 ? examRound : null,
        gradeId,
      },
      state,
      getActor(req)
    );
    const msg = `تم تحديث ${affected} امتحان إلى حالة "${formatPublishStateLabel(state).label}".`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, affected });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Exams?year=${academicYear}&examRound=${examRound ?? 'all'}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/CopyPreview', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const sourceYear = resolveExplicitAcademicYear(req.body.sourceYear, '');
    const sourceRound = Number(req.body.sourceRound);
    const targetYear = resolveExplicitAcademicYear(req.body.targetYear, req.body.customTargetYear);
    const targetRound = Number(req.body.targetRound);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const dayOffsetDays = Number(req.body.dayOffsetDays ?? 0) || 0;

    if (
      !sourceYear ||
      !targetYear ||
      (sourceRound !== 1 && sourceRound !== 2) ||
      (targetRound !== 1 && targetRound !== 2)
    ) {
      return res.status(400).json({ ok: false, message: 'يجب تحديد السنة والدور للمصدر والهدف.' });
    }
    if (sourceYear === targetYear && sourceRound === targetRound) {
      return res.status(400).json({ ok: false, message: 'لا يمكن نسخ جدول الامتحانات إلى نفس السنة والدور.' });
    }

    const [sourceEntries, targetEntries, allSubjects, students, attempts] = await Promise.all([
      repo.getExaminationScheduleEntries({ academicYear: sourceYear, examRound: sourceRound }),
      repo.getExaminationScheduleEntries({ academicYear: targetYear }),
      repo.getAllSubjects(),
      repo.getScheduleStudents(),
      repo.getAllStudentAttempts(),
    ]);

    const preview = previewExamScheduleCopy({
      sourceEntries,
      existingTargetEntries: targetEntries,
      subjectsCatalog: allSubjects,
      students,
      attempts,
      sourceAcademicYear: sourceYear,
      sourceExamRound: sourceRound as ExamRoundNumber,
      targetAcademicYear: targetYear,
      targetExamRound: targetRound as ExamRoundNumber,
      gradeId,
      dayOffsetDays,
    });

    return res.json({ ok: true, preview });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/CopyConfirm', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const sourceYear = resolveExplicitAcademicYear(req.body.sourceYear, '');
    const sourceRound = Number(req.body.sourceRound);
    const targetYear = resolveExplicitAcademicYear(req.body.targetYear, req.body.customTargetYear);
    const targetRound = Number(req.body.targetRound);
    const gradeId = parsePositiveInt(req.body.gradeId);
    const dayOffsetDays = Number(req.body.dayOffsetDays ?? 0) || 0;
    const backUrl = `/Admin/Schedules/Exams?year=${targetYear ?? DEFAULT_LEGACY_ACADEMIC_YEAR}&examRound=${targetRound === 2 ? 2 : 1}`;

    if (
      !sourceYear ||
      !targetYear ||
      (sourceRound !== 1 && sourceRound !== 2) ||
      (targetRound !== 1 && targetRound !== 2)
    ) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'بيانات النسخ غير مكتملة.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'بيانات النسخ غير مكتملة.' });
      return res.redirect(backUrl);
    }
    if (sourceYear === targetYear && sourceRound === targetRound) {
      const msg = 'لا يمكن نسخ جدول الامتحانات إلى نفس السنة والدور.';
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: msg });
      setFlash(req, { alertType: 'danger', alertMessage: msg });
      return res.redirect(backUrl);
    }

    const [sourceEntries, targetEntries, allSubjects, students, attempts] = await Promise.all([
      repo.getExaminationScheduleEntries({ academicYear: sourceYear, examRound: sourceRound }),
      repo.getExaminationScheduleEntries({ academicYear: targetYear }),
      repo.getAllSubjects(),
      repo.getScheduleStudents(),
      repo.getAllStudentAttempts(),
    ]);

    const preview = previewExamScheduleCopy({
      sourceEntries,
      existingTargetEntries: targetEntries,
      subjectsCatalog: allSubjects,
      students,
      attempts,
      sourceAcademicYear: sourceYear,
      sourceExamRound: sourceRound as ExamRoundNumber,
      targetAcademicYear: targetYear,
      targetExamRound: targetRound as ExamRoundNumber,
      gradeId,
      dayOffsetDays,
    });

    const ready = preview.items
      .filter((i) => i.action === 'copy')
      .map((i) => ({
        academicYear: targetYear,
        gradeId: i.sourceEntry.gradeId,
        subjectId: i.sourceEntry.subjectId,
        examRound: targetRound as ExamRoundNumber,
        examScope: i.sourceEntry.examScope,
        examDate: i.targetExamDate,
        startTime: i.sourceEntry.startTime,
        endTime: i.sourceEntry.endTime,
        durationMinutes: i.sourceEntry.durationMinutes,
        examHall: i.sourceEntry.examHall,
        notes: i.sourceEntry.notes,
      }));

    if (ready.length === 0) {
      const msg = 'لا توجد امتحانات صالحة للنسخ (جميعها متكررة أو متعارضة).';
      if (wantsJson(req)) return res.status(409).json({ ok: false, message: msg, preview });
      setFlash(req, { alertType: 'danger', alertMessage: msg });
      return res.redirect(backUrl);
    }

    const copiedCount = await repo.copyExamScheduleBatch(
      ready,
      {
        sourceYear,
        sourceRound: sourceRound as ExamRoundNumber,
        targetYear,
        targetRound: targetRound as ExamRoundNumber,
      },
      getActor(req)
    );
    const msg = `تم نسخ ${copiedCount} امتحان كمسودة بنجاح${preview.conflictCount > 0 ? ` (تم تخطي ${preview.conflictCount} امتحان متعارض)` : ''}.`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, copiedCount, preview });
    setFlash(req, { alertType: 'success', alertMessage: msg });
    return res.redirect(backUrl);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/Supervisors', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const examScheduleId = parsePositiveInt(req.body.examScheduleId);
    const doctorId = parsePositiveInt(req.body.doctorId);
    const roleLabel = String(req.body.roleLabel ?? 'مراقب لجنة امتحان').trim();

    const doctors = await repo.getScheduleDoctors();
    const doc = doctors.find((d) => d.id === doctorId);
    if (!examScheduleId || !doc) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'يجب اختيار الامتحان والدكتور المشرف بشكل صحيح.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'يجب اختيار الامتحان والدكتور المشرف بشكل صحيح.' });
      return res.redirect('/Admin/Schedules/Exams');
    }

    const exam = await repo.getExaminationScheduleEntryById(examScheduleId);
    if (!exam) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'الامتحان غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'الامتحان غير موجود.' });
      return res.redirect('/Admin/Schedules/Exams');
    }

    const result = await repo.assignExamSupervisor(examScheduleId, doctorId!, roleLabel, getActor(req));
    const msg = result.alreadyAssigned
      ? `${doc.fullName} معيّن بالفعل على هذا الامتحان.`
      : `تم تعيين ${doc.fullName} للإشراف على امتحان ${exam.subjectName}.`;
    if (wantsJson(req)) return res.json({ ok: true, message: msg, ...result });
    setFlash(req, { alertType: result.alreadyAssigned ? 'warning' : 'success', alertMessage: msg });
    return res.redirect(`/Admin/Schedules/Exams?year=${exam.academicYear}&examRound=${exam.examRound}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Schedules/Exams/Supervisors/Remove', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const assignmentId = parsePositiveInt(req.body.assignmentId);
    const year = parseViewYearFilter(req.body.year, DEFAULT_LEGACY_ACADEMIC_YEAR);
    const examRound = Number(req.body.examRound) === 2 ? 2 : 1;
    if (!assignmentId) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'معرف التكليف غير صالح.' });
      return res.redirect(`/Admin/Schedules/Exams?year=${year}&examRound=${examRound}`);
    }
    const removed = await repo.removeExamSupervisor(assignmentId, getActor(req));
    if (wantsJson(req)) return res.json({ ok: removed, message: removed ? 'تم إلغاء التكليف.' : 'التكليف غير موجود.' });
    setFlash(req, {
      alertType: removed ? 'success' : 'danger',
      alertMessage: removed ? 'تم إلغاء تكليف المراقب بنجاح.' : 'التكليف غير موجود.',
    });
    return res.redirect(`/Admin/Schedules/Exams?year=${year}&examRound=${examRound}`);
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Schedules/Exams/ExportExcel', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const gradeId = parsePositiveInt(req.query.gradeId);
    const rawRound = String(req.query.examRound ?? 'all').trim();
    const examRound = rawRound === '1' ? 1 : rawRound === '2' ? 2 : null;
    const entries = await repo.getExaminationScheduleEntries({
      academicYear: selectedYear,
      gradeId,
      examRound,
      excludeArchived: true,
    });
    const gradeName = gradeId ? formatLevelName(gradeId) : 'جميع الفرق';
    const buf = await generateExamScheduleExcel({ entries, academicYear: selectedYear, gradeName, examRound });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="exam-schedule-${selectedYear}-r${examRound ?? 'all'}.xlsx"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Schedules/Exams/ExportPdf', requireScheduleRoles('Admin'), async (req, res, next) => {
  try {
    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const gradeId = parsePositiveInt(req.query.gradeId);
    const rawRound = String(req.query.examRound ?? 'all').trim();
    const examRound = rawRound === '1' ? 1 : rawRound === '2' ? 2 : null;
    const entries = await repo.getExaminationScheduleEntries({
      academicYear: selectedYear,
      gradeId,
      examRound,
      excludeArchived: true,
    });
    const gradeName = gradeId ? formatLevelName(gradeId) : 'جميع الفرق';
    const roundLabel = examRound ? formatExamRoundDisplay(examRound) : 'الدورين الأول والثاني';
    const buf = await generateExamSchedulePdf({
      entries,
      academicYear: selectedYear,
      titleSubtitle: `جدول الامتحانات (${gradeName} - ${roundLabel})`,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="exam-schedule-${selectedYear}-r${examRound ?? 'all'}.pdf"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// STUDENT PORTAL: Timetable & My Exams (Read-Only + Published Only + IDOR Guard)
// =========================================================================

router.get('/Student/Timetable', requireScheduleRoles('Student', 'Admin'), async (req, res, next) => {
  try {
    const sessionUserId = req.session.userId!;
    const sessionRole = req.session.role!;
    let targetStudentId = sessionUserId;
    if (req.query.studentId !== undefined && String(req.query.studentId).trim() !== '') {
      return res.status(400).send('Invalid student parameter');
    }
    if (req.query.studentToken !== undefined && String(req.query.studentToken).trim() !== '') {
      const requestedId = decodeOpaqueId('student', req.query.studentToken);
      if (!requestedId) return res.status(400).send('Invalid studentToken parameter');
      if (sessionRole !== 'Admin' && requestedId !== sessionUserId) {
        return res.status(403).send('غير مصرح لك بعرض جدول طالب آخر.');
      }
      targetStudentId = requestedId;
    }

    const [student, publishedLectures, attempts, allSubjects, distinctYears] = await Promise.all([
      repo.getUserById(targetStudentId),
      repo.getLectureScheduleEntries({ publishState: 'Published' }),
      repo.getStudentAttemptsByStudentId(targetStudentId),
      repo.getAllSubjects(),
      repo.getDistinctScheduleYears(),
    ]);

    if (!student) return res.status(404).send('Student not found');

    const publishedYearsSet = new Set<number>(publishedLectures.map((l) => l.academicYear));
    const availableYears = buildScheduleAcademicYearChoices([...distinctYears, ...publishedYearsSet]).filter(
      (y) => publishedYearsSet.has(y) || y === DEFAULT_LEGACY_ACADEMIC_YEAR
    );
    const requestedYear = parseViewYearFilter(req.query.year, null);
    const selectedYear =
      requestedYear !== null
        ? requestedYear
        : availableYears.length > 0
          ? availableYears[0]
          : DEFAULT_LEGACY_ACADEMIC_YEAR;

    const regularLectures = publishedLectures.filter(
      (l) => l.academicYear === selectedYear && l.gradeId === student.gradeId
    );

    const attemptEval = evaluateStudentSubjectStatuses({
      studentId: student.id,
      currentGradeId: student.gradeId,
      attempts,
      subjectsCatalog: allSubjects,
    });
    const pendingCarriedIds = new Set(
      attemptEval.carriedOverSubjects
        .filter((c) => c.status === 'Pending' && c.originalGradeId !== student.gradeId)
        .map((c) => c.subjectId)
    );
    const carriedOverLectures = publishedLectures.filter(
      (l) => l.academicYear === selectedYear && pendingCarriedIds.has(l.subjectId)
    );

    const groupedByDay = ARABIC_WEEK_DAYS.map((day) => ({
      day,
      entries: regularLectures.filter((e) => e.dayOfWeek === day),
    }));

    res.render('student/timetable', {
      title: 'الجدول الأسبوعي للمحاضرات',
      student,
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      availableYears,
      regularLectures,
      carriedOverLectures,
      groupedByDay,
      weekDays: ARABIC_WEEK_DAYS,
      formatLevelName,
      formatLectureStatusLabel,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Student/Exams', requireScheduleRoles('Student', 'Admin'), async (req, res, next) => {
  try {
    const sessionUserId = req.session.userId!;
    const sessionRole = req.session.role!;
    let targetStudentId = sessionUserId;
    if (req.query.studentId !== undefined && String(req.query.studentId).trim() !== '') {
      return res.status(400).send('Invalid student parameter');
    }
    if (req.query.studentToken !== undefined && String(req.query.studentToken).trim() !== '') {
      const requestedId = decodeOpaqueId('student', req.query.studentToken);
      if (!requestedId) return res.status(400).send('Invalid studentToken parameter');
      if (sessionRole !== 'Admin' && requestedId !== sessionUserId) {
        return res.status(403).send('غير مصرح لك بعرض جدول امتحانات طالب آخر.');
      }
      targetStudentId = requestedId;
    }

    const [student, allPublishedExams, attempts, allSubjects, distinctYears] = await Promise.all([
      repo.getUserById(targetStudentId),
      repo.getExaminationScheduleEntries({ publishState: 'Published' }),
      repo.getStudentAttemptsByStudentId(targetStudentId),
      repo.getAllSubjects(),
      repo.getDistinctScheduleYears(),
    ]);
    if (!student) return res.status(404).send('Student not found');

    const publishedYears = Array.from(new Set(allPublishedExams.map((e) => e.academicYear)));
    const availableYears = buildScheduleAcademicYearChoices([...distinctYears, ...publishedYears]);
    const requestedYear = parseViewYearFilter(req.query.year, null);
    const selectedYear =
      requestedYear !== null
        ? requestedYear
        : publishedYears.length > 0
          ? Math.max(...publishedYears)
          : DEFAULT_LEGACY_ACADEMIC_YEAR;

    const rawRound = String(req.query.examRound ?? 'all').trim();
    const examRoundFilter: ExamRoundNumber | null =
      rawRound === '1' ? 1 : rawRound === '2' ? 2 : null;

    const studentRef = [
      {
        id: student.id,
        code: student.code,
        fullName: student.fullName,
        roleId: student.roleId,
        gradeId: student.gradeId,
        academicStatus: student.academicStatus ?? 'Active',
      },
    ];

    const relevantExams = allPublishedExams
      .filter((e) => {
        if (e.academicYear !== selectedYear) return false;
        if (examRoundFilter && e.examRound !== examRoundFilter) return false;
        const elig = getEligibleStudentsForExam({
          exam: {
            academicYear: e.academicYear,
            gradeId: e.gradeId,
            subjectId: e.subjectId,
            examRound: e.examRound,
            examScope: e.examScope,
          },
          students: studentRef,
          attempts,
          subjectsCatalog: allSubjects,
        });
        return elig.eligibleStudents.some((s) => s.id === student.id);
      })
      .map((e) => {
        const elig = getEligibleStudentsForExam({
          exam: {
            academicYear: e.academicYear,
            gradeId: e.gradeId,
            subjectId: e.subjectId,
            examRound: e.examRound,
            examScope: e.examScope,
          },
          students: studentRef,
          attempts,
          subjectsCatalog: allSubjects,
        });
        return {
          ...e,
          isCarriedOverForStudent: elig.carriedOverStudentIds.has(student.id),
        };
      });

    res.render('student/exams', {
      title: 'جدول امتحاناتي',
      student,
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      examRoundFilter,
      availableYears,
      exams: relevantExams,
      formatLevelName,
      formatExamRoundDisplay,
      formatExamStatusLabel,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Student/Exams/Pdf', requireScheduleRoles('Student', 'Admin'), async (req, res, next) => {
  try {
    const sessionUserId = req.session.userId!;
    const sessionRole = req.session.role!;
    let targetStudentId = sessionUserId;
    if (req.query.studentId !== undefined && String(req.query.studentId).trim() !== '') {
      return res.status(400).send('Invalid student parameter');
    }
    if (req.query.studentToken !== undefined && String(req.query.studentToken).trim() !== '') {
      const requestedId = decodeOpaqueId('student', req.query.studentToken);
      if (!requestedId) return res.status(400).send('Invalid studentToken parameter');
      if (sessionRole !== 'Admin' && requestedId !== sessionUserId) {
        return res.status(403).send('Forbidden');
      }
      targetStudentId = requestedId;
    }

    const [student, allPublishedExams, attempts, allSubjects] = await Promise.all([
      repo.getUserById(targetStudentId),
      repo.getExaminationScheduleEntries({ publishState: 'Published' }),
      repo.getStudentAttemptsByStudentId(targetStudentId),
      repo.getAllSubjects(),
    ]);
    if (!student) return res.status(404).send('Student not found');

    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const rawRound = String(req.query.examRound ?? 'all').trim();
    const examRoundFilter: ExamRoundNumber | null =
      rawRound === '1' ? 1 : rawRound === '2' ? 2 : null;

    const studentRef = [
      {
        id: student.id,
        code: student.code,
        fullName: student.fullName,
        roleId: student.roleId,
        gradeId: student.gradeId,
        academicStatus: student.academicStatus ?? 'Active',
      },
    ];

    const relevant = allPublishedExams.filter((e) => {
      if (e.academicYear !== selectedYear) return false;
      if (examRoundFilter && e.examRound !== examRoundFilter) return false;
      const elig = getEligibleStudentsForExam({
        exam: e,
        students: studentRef,
        attempts,
        subjectsCatalog: allSubjects,
      });
      return elig.eligibleStudents.some((s) => s.id === student.id);
    });

    const buf = await generateExamSchedulePdf({
      entries: relevant,
      academicYear: selectedYear,
      titleSubtitle: `جدول امتحانات الطالب: ${student.fullName}`,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="my-exams-${student.code}-${selectedYear}.pdf"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// DOCTOR PORTAL: Assigned Lecture Timetable & Explicit Exam Supervision
// =========================================================================

router.get(['/Doctor/Schedule', '/Doctor/Dashboard'], requireScheduleRoles('Doctor', 'Admin'), async (req, res, next) => {
  try {
    const sessionUserId = req.session.userId!;
    const sessionRole = req.session.role!;
    let targetDoctorId = sessionUserId;
    if (req.query.doctorId !== undefined && String(req.query.doctorId).trim() !== '') {
      return res.status(400).send('Invalid doctor parameter');
    }
    if (req.query.doctorToken !== undefined && String(req.query.doctorToken).trim() !== '') {
      const requestedId = decodeOpaqueId('doctor', req.query.doctorToken);
      if (!requestedId) return res.status(400).send('Invalid doctorToken parameter');
      if (sessionRole !== 'Admin' && requestedId !== sessionUserId) {
        return res.status(403).send('غير مصرح لك بعرض جدول عضو هيئة تدريس آخر.');
      }
      targetDoctorId = requestedId;
    }

    const [doctor, distinctYears] = await Promise.all([
      repo.getUserById(targetDoctorId),
      repo.getDistinctScheduleYears(),
    ]);
    if (!doctor) return res.status(404).send('Doctor not found');

    const selectedYear = parseViewYearFilter(req.query.year, DEFAULT_LEGACY_ACADEMIC_YEAR)!;
    const yearOptions = buildScheduleAcademicYearChoices(distinctYears);

    const [assignedLectures, supervisions] = await Promise.all([
      repo.getLectureScheduleEntries({
        academicYear: selectedYear,
        doctorId: targetDoctorId,
        publishState: 'Published',
      }),
      repo.getExamSupervisionsForDoctor(targetDoctorId, selectedYear),
    ]);

    const groupedByDay = ARABIC_WEEK_DAYS.map((day) => ({
      day,
      entries: assignedLectures.filter((l) => l.dayOfWeek === day),
    }));

    res.render('doctor/schedule', {
      title: 'جدولي ومواعيد الإشراف',
      doctor,
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      yearOptions,
      assignedLectures,
      groupedByDay,
      supervisions,
      weekDays: ARABIC_WEEK_DAYS,
      formatLevelName,
      formatLectureStatusLabel,
      formatExamStatusLabel,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

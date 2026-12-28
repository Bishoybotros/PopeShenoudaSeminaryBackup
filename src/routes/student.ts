import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import {
  DEFAULT_LEGACY_ACADEMIC_YEAR,
  buildStudentYearHistory,
  classifySecondRoundResult,
  computeFirstRoundDashboardStats,
  computeOverallAcademicStatus,
  formatAcademicYearLabel,
  splitStudentGradesByRound,
} from '../gradesHelper.js';
import {
  evaluateStudentSubjectStatuses,
  formatPromotionDecisionLabel,
} from '../promotionHelper.js';
import { requireAuth } from '../middleware/auth.js';
import { repo } from '../repo.js';
import { getEligibleStudentsForExam } from '../scheduleHelper.js';
import { resolvePrivateBookPath } from './admin.js';
import { decodeOpaqueId } from '../security/tokens.js';
import {
  buildReportDownloadFilename,
  buildStudentAcademicReportData,
  generateStudentAcademicReportPdf,
} from '../studentReportPdf.js';

const router = Router();

router.use('/Student', requireAuth);

function parseOptionalYear(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0 || n > 9999) return null;
  return n;
}

router.get('/Student/Dashboard', async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const student = await repo.getUserById(userId);
    if (!student) return res.redirect('/Account/Login');

    const [
      subjects,
      books,
      allGrades,
      schedule,
      attempts,
      allSubjects,
      promotionHistory,
      publishedExams,
    ] = await Promise.all([
      repo.getSubjectsByGrade(student.gradeId),
      repo.getBooksByGrade(student.gradeId),
      repo.getStudentGradesByStudentId(userId),
      repo.getSchedulesByGrade(student.gradeId),
      repo.getStudentAttemptsByStudentId(userId),
      repo.getAllSubjects(),
      repo.getStudentPromotionHistory(userId),
      repo.getExaminationScheduleEntries({ publishState: 'Published' }),
    ]);

    const yearHistory = buildStudentYearHistory(allGrades, { includeUnpublished: false });
    const availableYears = yearHistory.map((y) => y.year);
    const requestedYear = parseOptionalYear(req.query.year);
    const selectedYear =
      requestedYear !== null
        ? requestedYear
        : availableYears.length > 0
          ? availableYears[0]
          : null;

    const yearScopedGrades =
      selectedYear !== null ? allGrades.filter((g) => g.year === selectedYear) : [];
    const selectedYearMeta = yearHistory.find((y) => y.year === selectedYear) ?? null;
    const scopedHistoricalGradeId =
      selectedYearMeta && selectedYearMeta.gradeIds.length === 1
        ? selectedYearMeta.gradeIds[0]
        : null;

    // First Round statistics remain completely unchanged for the selected year
    const dashboardStats = computeFirstRoundDashboardStats(yearScopedGrades);
    // Overall academic status uses latest valid published Round 1 / Round 2 result per distinct subject
    const overallStats = computeOverallAcademicStatus(allGrades, {
      studentId: userId,
      gradeId: scopedHistoricalGradeId,
      year: selectedYear,
    });
    const attemptSummary = evaluateStudentSubjectStatuses({
      studentId: userId,
      currentGradeId: student.gradeId,
      attempts,
      subjectsCatalog: allSubjects,
    });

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
    const latestExamYear =
      publishedExams.length > 0
        ? Math.max(...publishedExams.map((e) => e.academicYear))
        : null;
    const publishedExamsCount =
      latestExamYear !== null
        ? publishedExams.filter((e) => {
            if (e.academicYear !== latestExamYear) return false;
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
          }).length
        : 0;

    const scheduleAcademicYearLabel =
      schedule[0]?.academicYearLabel || formatAcademicYearLabel(DEFAULT_LEGACY_ACADEMIC_YEAR);

    res.render('student/dashboard', {
      title: 'لوحة الطالب',
      model: {
        student,
        subjects,
        books,
        grades: dashboardStats.firstRoundGrades,
        dashboardStats,
        overallStats,
        yearHistory,
        selectedYear,
        selectedYearLabel: formatAcademicYearLabel(selectedYear),
        selectedYearMeta,
        schedule,
        scheduleAcademicYearLabel,
        publishedExamsCount,
        carriedOverSubjects: attemptSummary.carriedOverSubjects,
        promotionHistory,
        formatPromotionDecisionLabel,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Student/Subjects', async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const student = await repo.getUserById(userId);
    if (!student) return res.redirect('/Account/Login');

    const subjects = await repo.getSubjectsByGrade(student.gradeId);
    res.render('student/mySubjects', {
      title: 'المواد الدراسية',
      subjects,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Student/Books', async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const student = await repo.getUserById(userId);
    if (!student) return res.redirect('/Account/Login');

    const books = await repo.getBooksByGrade(student.gradeId);
    res.render('student/books', {
      title: 'كتبي',
      books,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Books/File/:bookToken', requireAuth, async (req, res, next) => {
  try {
    const bookId = decodeOpaqueId('book', req.params.bookToken);
    if (!bookId) {
      return res.status(404).send('الكتاب المطلوب غير موجود.');
    }

    const book = await repo.getBookById(bookId);
    if (!book) {
      return res.status(404).send('الكتاب المطلوب غير موجود.');
    }

    const role = req.session.role;
    if (role !== 'Admin' && role !== 'Doctor') {
      const student = await repo.getUserById(req.session.userId!);
      if (!student || student.gradeId !== book.gradeId) {
        return res.status(403).send('غير مصرح لك بتحميل كتاب لا يتبع فرقتك الدراسية.');
      }
    }

    let resolvedPath: string | null = null;
    if (book.filePath.startsWith('/private-books/')) {
      const fn = book.filePath.slice('/private-books/'.length);
      resolvedPath = resolvePrivateBookPath(fn);
    } else if (book.filePath.startsWith('/files/') || book.filePath.startsWith('/books/')) {
      const wwwrootDir = path.resolve(process.cwd(), 'wwwroot');
      const candidate = path.resolve(wwwrootDir, book.filePath.replace(/^\/+/, ''));
      if (candidate.startsWith(wwwrootDir + path.sep) && candidate.toLowerCase().endsWith('.pdf')) {
        resolvedPath = candidate;
      }
    }

    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      return res.status(404).send('ملف الكتاب غير متوفر على الخادم.');
    }

    const safeTitle = (book.title || 'book').replace(/["\r\n]/g, '').trim() || 'book';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="book-${book.id}.pdf"; filename*=UTF-8''${encodeURIComponent(`${safeTitle}.pdf`)}`
    );
    return res.sendFile(resolvedPath);
  } catch (err) {
    next(err);
  }
});

router.get('/Student/MyGrades', async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const allGrades = await repo.getStudentGradesByStudentId(userId);
    const { allPublishedGrades } = splitStudentGradesByRound(allGrades);
    res.render('student/myGrades', {
      title: 'My Grades',
      grades: allPublishedGrades,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Student/Grades', async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const [student, allGrades, attempts, allSubjects, promotionHistory] = await Promise.all([
      repo.getUserById(userId),
      repo.getStudentGradesByStudentId(userId),
      repo.getStudentAttemptsByStudentId(userId),
      repo.getAllSubjects(),
      repo.getStudentPromotionHistory(userId),
    ]);

    const yearHistory = buildStudentYearHistory(allGrades, { includeUnpublished: false });
    const availableYears = yearHistory.map((y) => y.year);
    const requestedYear = parseOptionalYear(req.query.year);
    const selectedYear =
      requestedYear !== null
        ? requestedYear
        : availableYears.length > 0
          ? availableYears[0]
          : null;

    const scopedGrades =
      selectedYear !== null ? allGrades.filter((g) => g.year === selectedYear) : [];
    const selectedYearMeta = yearHistory.find((y) => y.year === selectedYear) ?? null;
    const scopedHistoricalGradeId =
      selectedYearMeta && selectedYearMeta.gradeIds.length === 1
        ? selectedYearMeta.gradeIds[0]
        : null;
    const hasMissingHistoricalLevel = Boolean(
      selectedYearMeta?.hasMissingGradeId ||
        scopedGrades.some((g) => !Number.isInteger(g.gradeId) || g.gradeId <= 0)
    );
    const historicalLevelLabel = selectedYearMeta
      ? selectedYearMeta.historicalLevelLabel
      : student?.grade?.name || 'غير محددة';

    const { firstRoundGrades, publishedSecondRoundGrades } = splitStudentGradesByRound(scopedGrades);
    const firstRoundStats = computeFirstRoundDashboardStats(scopedGrades);
    const overallStats = computeOverallAcademicStatus(allGrades, {
      studentId: userId,
      gradeId: scopedHistoricalGradeId,
      year: selectedYear,
    });
    const attemptSummary = evaluateStudentSubjectStatuses({
      studentId: userId,
      currentGradeId: student?.gradeId,
      attempts,
      subjectsCatalog: allSubjects,
    });

    const secondRoundViewItems = publishedSecondRoundGrades.map((g) => ({
      ...g,
      classification: classifySecondRoundResult(
        g.score,
        g.subject?.minScore ?? 50,
        g.subject?.maxScore ?? 100
      ),
    }));

    res.render('student/grades', {
      title: 'درجاتي',
      student,
      grades: firstRoundGrades,
      secondRoundGrades: secondRoundViewItems,
      firstRoundStats,
      overallStats,
      availableYears,
      yearHistory,
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      selectedYearMeta,
      historicalLevelLabel,
      hasMissingHistoricalLevel,
      carriedOverSubjects: attemptSummary.carriedOverSubjects,
      promotionHistory,
      formatPromotionDecisionLabel,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Student/Report/Pdf', async (req, res, next) => {
  try {
    const sessionUserId = req.session.userId;
    const sessionRole = req.session.role;
    if (!sessionUserId) {
      return res.redirect('/Account/Login');
    }
    if (sessionRole !== 'Student' && sessionRole !== 'Admin') {
      return res.status(403).send('Forbidden');
    }

    let targetStudentId = sessionUserId;
    if (req.query.studentId !== undefined && String(req.query.studentId).trim() !== '') {
      return res.status(400).send('Invalid student parameter');
    }
    if (req.query.studentToken !== undefined && String(req.query.studentToken).trim() !== '') {
      const parsedId = decodeOpaqueId('student', req.query.studentToken);
      if (!parsedId) {
        return res.status(400).send('Invalid studentToken parameter');
      }
      if (sessionRole !== 'Admin' && parsedId !== sessionUserId) {
        return res.status(403).send('غير مصرح لك بتحميل تقرير درجات طالب آخر.');
      }
      targetStudentId = parsedId;
    }

    let requestedYear: number | null = null;
    if (req.query.year !== undefined && String(req.query.year).trim() !== '') {
      const parsedYear = parseOptionalYear(req.query.year);
      if (parsedYear === null) {
        return res.status(400).send('Invalid academic year parameter');
      }
      requestedYear = parsedYear;
    }

    const [student, admissionProfile, allGrades, promotionHistory, siteSettings] =
      await Promise.all([
        repo.getUserById(targetStudentId),
        repo.getStudentAdmissionProfile(targetStudentId),
        repo.getStudentGradesByStudentId(targetStudentId),
        repo.getStudentPromotionHistory(targetStudentId),
        repo.getCmsSettings('Published'),
      ]);

    if (!student) {
      return res.status(404).send('Student record not found');
    }

    const yearHistory = buildStudentYearHistory(allGrades, { includeUnpublished: false });
    const reportData = buildStudentAcademicReportData({
      student,
      admissionProfile,
      allGrades,
      promotionHistory,
      yearHistory,
      requestedYear,
      siteSettings,
    });

    const pdfBuffer = await generateStudentAcademicReportPdf(reportData);
    const { asciiFallback, utf8Filename } = buildReportDownloadFilename(
      reportData.studentName,
      reportData.studentCode,
      reportData.selectedYearLabel
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(utf8Filename)}`
    );
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('Error generating /Student/Report/Pdf:', {
      userId: req.session?.userId,
      studentIdQuery: req.query.studentId,
      yearQuery: req.query.year,
      err,
    });
    next(err);
  }
});

export default router;

import { Router } from 'express';
import {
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

    const [subjects, books, allGrades, schedule, attempts, allSubjects, promotionHistory] =
      await Promise.all([
        repo.getSubjectsByGrade(student.gradeId),
        repo.getBooksByGrade(student.gradeId),
        repo.getStudentGradesByStudentId(userId),
        repo.getSchedulesByGrade(student.gradeId),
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

export default router;

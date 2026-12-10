import { Router } from 'express';
import {
  classifySecondRoundResult,
  computeFirstRoundDashboardStats,
  splitStudentGradesByRound,
} from '../gradesHelper.js';
import { requireAuth } from '../middleware/auth.js';
import { repo } from '../repo.js';

const router = Router();

router.use('/Student', requireAuth);

router.get('/Student/Dashboard', async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const student = await repo.getUserById(userId);
    if (!student) return res.redirect('/Account/Login');

    const [subjects, books, allGrades, schedule] = await Promise.all([
      repo.getSubjectsByGrade(student.gradeId),
      repo.getBooksByGrade(student.gradeId),
      repo.getStudentGradesByStudentId(userId),
      repo.getSchedulesByGrade(student.gradeId),
    ]);

    // First Round dashboard calculations remain completely independent of Second Round results
    const dashboardStats = computeFirstRoundDashboardStats(allGrades);

    res.render('student/dashboard', {
      title: 'لوحة الطالب',
      model: {
        student,
        subjects,
        books,
        grades: dashboardStats.firstRoundGrades,
        dashboardStats,
        schedule,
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
    const allGrades = await repo.getStudentGradesByStudentId(userId);
    const { firstRoundGrades, publishedSecondRoundGrades } = splitStudentGradesByRound(allGrades);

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
      grades: firstRoundGrades,
      secondRoundGrades: secondRoundViewItems,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

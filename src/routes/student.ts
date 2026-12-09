import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { store } from '../store.js';

const router = Router();

router.use('/Student', requireAuth);

router.get('/Student/Dashboard', (req, res) => {
  const userId = req.session.userId!;
  const student = store.getUser(userId);
  if (!student) return res.redirect('/Account/Login');

  const subjects = store.subjects.filter((s) => s.gradeId === student.gradeId);
  const books = store.books.filter((b) => b.gradeId === student.gradeId);
  const grades = store.studentSubjectGrades
    .filter((g) => g.studentId === userId)
    .map((g) => store.hydrateGradeRecord(g));
  const schedule = store.schedules
    .filter((s) => s.gradeId === student.gradeId)
    .map((s) => store.hydrateSchedule(s));

  res.render('student/dashboard', {
    title: 'لوحة الطالب',
    model: {
      student,
      subjects,
      books,
      grades,
      schedule,
    },
  });
});

router.get('/Student/Subjects', (req, res) => {
  const userId = req.session.userId!;
  const student = store.getUser(userId);
  if (!student) return res.redirect('/Account/Login');

  const subjects = store.subjects.filter((s) => s.gradeId === student.gradeId);
  res.render('student/mySubjects', {
    title: 'المواد الدراسية',
    subjects,
  });
});

router.get('/Student/Books', (req, res) => {
  const userId = req.session.userId!;
  const student = store.getUser(userId);
  if (!student) return res.redirect('/Account/Login');

  const books = store.books.filter((b) => b.gradeId === student.gradeId);
  res.render('student/books', {
    title: 'كتبي',
    books,
  });
});

router.get('/Student/MyGrades', (req, res) => {
  const userId = req.session.userId!;
  const grades = store.studentSubjectGrades
    .filter((g) => g.studentId === userId)
    .map((g) => store.hydrateGradeRecord(g));

  res.render('student/myGrades', {
    title: 'My Grades',
    grades,
  });
});

router.get('/Student/Grades', (req, res) => {
  const userId = req.session.userId!;
  const grades = store.studentSubjectGrades
    .filter((g) => g.studentId === userId)
    .map((g) => store.hydrateGradeRecord(g));

  res.render('student/grades', {
    title: 'درجاتي',
    grades,
  });
});

export default router;

import { Router } from 'express';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { authorizeRoles, setFlash } from '../middleware/auth.js';
import { ImportError, ImportPreview, ImportRow, store } from '../store.js';

const router = Router();

const booksDir = path.join(process.cwd(), 'wwwroot', 'books');
fs.mkdirSync(booksDir, { recursive: true });

const bookStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, booksDir),
  filename: (_req, file, cb) => {
    const safeName = path.basename(file.originalname).replace(/[^\w.\-\u0600-\u06FF]/g, '_');
    cb(null, `${Date.now()}_${safeName}`);
  },
});

const uploadBook = multer({ storage: bookStorage });
const uploadExcel = multer({ storage: multer.memoryStorage() });

// Role lists for dropdowns (matching StudentsController.cs)
const roleOptions = [
  { id: 1, name: 'أدمن' },
  { id: 2, name: 'معلم' },
  { id: 3, name: 'طالب' },
];

const gradeOptions = [
  { id: 1, name: 'الأولى' },
  { id: 2, name: 'الثانية' },
  { id: 3, name: 'الثالثة' },
  { id: 4, name: 'الرابعة' },
];

// Protect all Admin, Students, Grades, Books, Subjects, Import routes
router.use(
  ['/Admin', '/Students', '/Grades', '/Books', '/Subjects', '/Import'],
  authorizeRoles('Admin')
);

// =========================
// ADMIN CONTROLLER
// =========================
router.get('/Admin/Dashboard', (_req, res) => {
  res.render('admin/dashboard', {
    title: 'لوحة الإدارة',
    stats: {
      studentsCount: store.users.filter((u) => u.roleId === 3).length,
      subjectsCount: store.subjects.length,
      gradesCount: store.studentSubjectGrades.length,
      booksCount: store.books.length,
    },
  });
});

router.get('/Admin/AddStudentGrade', (_req, res) => {
  res.render('admin/addStudentGrade', {
    title: 'إضافة درجة',
    students: store.users.filter((u) => u.roleId === 3),
    subjects: store.subjects,
  });
});

router.post('/Admin/AddStudentGrade', (req, res) => {
  const studentId = Number(req.body.StudentId);
  const subjectId = Number(req.body.SubjectId);
  const score = Number(req.body.Score);
  const year = Number(req.body.Year ?? 0);
  const student = store.getUser(studentId);

  store.studentSubjectGrades.push({
    id: store.nextId('gradeRecord'),
    studentId,
    subjectId,
    gradeId: student?.gradeId ?? 1,
    score: Number.isNaN(score) ? 0 : score,
    round: 1,
    year: Number.isNaN(year) ? 0 : year,
    isPublished: true,
  });

  setFlash(req, { alertType: 'success', alertMessage: 'تمت إضافة الدرجة بنجاح.' });
  res.redirect('/Admin/AllStudentsGrades');
});

router.get('/Admin/AllStudentsGrades', (_req, res) => {
  const grades = store.studentSubjectGrades.map((g) => store.hydrateGradeRecord(g));
  res.render('admin/allStudentsGrades', {
    title: 'درجات الطلاب',
    grades,
  });
});

router.post('/Admin/PublishGrade', (req, res) => {
  const id = Number(req.body.id);
  const grade = store.studentSubjectGrades.find((g) => g.id === id);
  if (!grade) return res.status(404).send('Not found');

  grade.isPublished = true;
  setFlash(req, {
    alertType: 'success',
    alertMessage: 'تم اعتماد الدرجة بنجاح.',
    success: 'تم اعتماد الدرجة بنجاح.',
  });
  res.redirect('/Admin/AllStudentsGrades');
});

router.get('/Admin/UploadBook', (_req, res) => {
  res.render('admin/uploadBook', {
    title: 'رفع كتاب',
    grades: store.grades,
    subjects: store.subjects,
  });
});

router.post('/Admin/UploadBook', uploadBook.single('file'), (req, res) => {
  const title = String(req.body.title ?? '').trim();
  const gradeId = Number(req.body.gradeId ?? 1) || 1;
  const subjectId = Number(req.body.subjectId ?? 1) || 1;

  if (!req.file || !title) {
    setFlash(req, { alertType: 'error', alertMessage: 'يرجى إدخال اسم الكتاب واختيار ملف PDF.' });
    return res.redirect('/Admin/UploadBook');
  }

  store.books.push({
    id: store.nextId('book'),
    title,
    filePath: `/books/${req.file.filename}`,
    gradeId,
    subjectId,
  });

  setFlash(req, { alertType: 'success', alertMessage: 'تم رفع الكتاب بنجاح.' });
  res.redirect('/Books');
});

router.get('/Admin/EditStudentGrade/:id', (req, res) => {
  res.redirect(`/Grades/EditStudentGrade/${req.params.id}`);
});

router.get('/Admin/Delete/:id', (req, res) => {
  res.redirect(`/Grades/Delete/${req.params.id}`);
});

// =========================
// STUDENTS CONTROLLER
// =========================
router.get(['/Students', '/Students/Index'], (_req, res) => {
  const students = store.users
    .filter((u) => u.roleId === 3)
    .map((u) => store.hydrateUser(u));

  res.render('students/index', {
    title: 'إدارة الطلاب',
    students,
  });
});

router.get('/Students/Create', (_req, res) => {
  res.render('students/create', {
    title: 'إضافة طالب',
    student: { fullName: '', code: '', nationalId: '', email: '', roleId: 3, gradeId: 1 },
    roleOptions,
    gradeOptions,
    fieldErrors: {} as Record<string, string>,
  });
});

router.post('/Students/Create', (req, res) => {
  const fullName = String(req.body.FullName ?? '').trim();
  const code = String(req.body.Code ?? '').trim();
  const nationalId = String(req.body.NationalId ?? '').trim();
  const email = String(req.body.Email ?? '').trim();
  const password = String(req.body.PasswordHash ?? '');
  const roleId = Number(req.body.RoleId ?? 3);
  const gradeId = Number(req.body.GradeId ?? 1);

  const fieldErrors: Record<string, string> = {};
  if (!fullName) fieldErrors.FullName = 'الاسم الكامل مطلوب';
  if (!code) fieldErrors.Code = 'الكود مطلوب';
  if (!nationalId) fieldErrors.NationalId = 'الرقم القومي مطلوب';
  if (!email) fieldErrors.Email = 'البريد الإلكتروني مطلوب';
  if (!password) fieldErrors.PasswordHash = 'كلمة المرور مطلوبة';

  if (email && store.users.some((x) => x.email.toLowerCase() === email.toLowerCase())) {
    fieldErrors.Email = 'البريد الإلكتروني مستخدم بالفعل';
  }
  if (code && store.users.some((x) => x.code === code)) {
    fieldErrors.Code = 'الكود مستخدم بالفعل';
  }

  if (Object.keys(fieldErrors).length > 0) {
    return res.render('students/create', {
      title: 'إضافة طالب',
      student: { fullName, code, nationalId, email, roleId, gradeId },
      roleOptions,
      gradeOptions,
      fieldErrors,
    });
  }

  store.users.push({
    id: store.nextId('user'),
    fullName,
    code,
    nationalId,
    email,
    passwordHash: bcrypt.hashSync(password, 10),
    roleId,
    gradeId,
  });

  res.redirect('/Students');
});

router.get('/Students/Edit/:id', (req, res) => {
  const id = Number(req.params.id);
  const student = store.getUser(id);
  if (!student) return res.status(404).send('Not found');

  res.render('students/edit', {
    title: 'تعديل بيانات الطالب',
    student,
    roleOptions,
    gradeOptions,
    fieldErrors: {} as Record<string, string>,
  });
});

router.post(['/Students/Edit', '/Students/Edit/:id'], (req, res) => {
  const id = Number(req.body.Id ?? req.params.id);
  const existing = store.getUser(id);
  if (!existing) return res.status(404).send('Not found');

  existing.fullName = String(req.body.FullName ?? existing.fullName).trim();
  existing.code = String(req.body.Code ?? existing.code).trim();
  existing.email = String(req.body.Email ?? existing.email).trim();
  existing.nationalId = String(req.body.NationalId ?? existing.nationalId).trim();
  existing.roleId = Number(req.body.RoleId ?? existing.roleId);
  existing.gradeId = Number(req.body.GradeId ?? existing.gradeId);

  const newPass = String(req.body.PasswordHash ?? '').trim();
  if (newPass) {
    existing.passwordHash = bcrypt.hashSync(newPass, 10);
  }

  res.redirect('/Students');
});

router.get('/Students/Delete/:id', (req, res) => {
  const id = Number(req.params.id);
  const idx = store.users.findIndex((u) => u.id === id);
  if (idx === -1) return res.status(404).send('Not found');
  store.users.splice(idx, 1);
  res.redirect('/Students');
});

// =========================
// GRADES CONTROLLER
// =========================
router.get(['/Grades', '/Grades/Index'], (_req, res) => {
  res.redirect('/Admin/AllStudentsGrades');
});

router.get('/Grades/Create', (_req, res) => {
  res.redirect('/Admin/AddStudentGrade');
});

router.get('/Grades/EditStudentGrade/:id', (req, res) => {
  const id = Number(req.params.id);
  const grade = store.studentSubjectGrades.find((g) => g.id === id);
  if (!grade) return res.status(404).send('Not found');

  res.render('grades/editStudentGrade', {
    title: 'تعديل درجة',
    grade,
    students: store.users.filter((u) => u.roleId === 3),
    subjects: store.subjects,
  });
});

router.post('/Grades/EditStudentGrade', (req, res) => {
  const id = Number(req.body.Id);
  const grade = store.studentSubjectGrades.find((g) => g.id === id);
  if (!grade) return res.status(404).send('Not found');

  grade.studentId = Number(req.body.StudentId);
  grade.subjectId = Number(req.body.SubjectId);
  grade.score = Number(req.body.Score);

  setFlash(req, {
    alertType: 'success',
    alertMessage: 'تم تعديل الدرجة بنجاح',
    success: 'تم تعديل الدرجة بنجاح',
  });
  res.redirect('/Admin/AllStudentsGrades');
});

router.get('/Grades/Delete/:id', (req, res) => {
  const id = Number(req.params.id);
  const idx = store.studentSubjectGrades.findIndex((g) => g.id === id);
  if (idx === -1) return res.status(404).send('Not found');
  store.studentSubjectGrades.splice(idx, 1);
  setFlash(req, { alertType: 'success', alertMessage: 'تم حذف الدرجة بنجاح.' });
  res.redirect('/Admin/AllStudentsGrades');
});

// =========================
// BOOKS CONTROLLER
// =========================
router.get(['/Books', '/Books/Index'], (_req, res) => {
  const books = store.books.map((b) => store.hydrateBook(b));
  res.render('books/index', {
    title: 'إدارة الكتب',
    books,
  });
});

router.get('/Books/Create', (_req, res) => {
  res.redirect('/Admin/UploadBook');
});

router.get('/Books/Delete/:id', (req, res) => {
  const id = Number(req.params.id);
  const idx = store.books.findIndex((b) => b.id === id);
  if (idx !== -1) store.books.splice(idx, 1);
  res.redirect('/Books');
});

// =========================
// SUBJECTS CONTROLLER
// =========================
router.get(['/Subjects', '/Subjects/Index'], (_req, res) => {
  const subjects = store.subjects.map((s) => ({
    ...s,
    grade: store.getGrade(s.gradeId) ?? null,
  }));
  res.render('subjects/index', {
    title: 'إدارة المواد',
    subjects,
    grades: store.grades,
  });
});

router.post('/Subjects/Create', (req, res) => {
  const name = String(req.body.Name ?? '').trim();
  const gradeId = Number(req.body.GradeId ?? 1);
  const maxScore = Number(req.body.MaxScore ?? 100);
  const minScore = Number(req.body.MinScore ?? 50);

  if (name) {
    store.subjects.push({
      id: store.nextId('subject'),
      name,
      gradeId,
      maxScore,
      minScore,
    });
  }
  res.redirect('/Subjects');
});

router.get('/Subjects/Delete/:id', (req, res) => {
  const id = Number(req.params.id);
  const idx = store.subjects.findIndex((s) => s.id === id);
  if (idx !== -1) store.subjects.splice(idx, 1);
  res.redirect('/Subjects');
});

// =========================
// IMPORT CONTROLLER
// =========================
router.get(['/Import', '/Import/Index'], (_req, res) => {
  res.render('import/index', {
    title: 'استيراد الدرجات',
  });
});

router.post('/Import/ImportGrades', uploadExcel.single('file'), (req, res) => {
  try {
    const file = req.file;
    const round = Number(req.body.round);
    const year = Number(req.body.year ?? 0);

    if (!file || file.size === 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'لم يتم اختيار ملف.' });
      return res.redirect('/Import/Index');
    }

    if (!file.originalname.toLowerCase().endsWith('.xlsx')) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى رفع ملف Excel بصيغة .xlsx' });
      return res.redirect('/Import/Index');
    }

    if (round !== 1 && round !== 2) {
      setFlash(req, { alertType: 'error', alertMessage: 'يجب تحديد الدور (1 للأول أو 2 للثاني).' });
      return res.redirect('/Import/Index');
    }

    const workbook = XLSX.read(file.buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      setFlash(req, { alertType: 'error', alertMessage: 'الملف لا يحتوي على بيانات.' });
      return res.redirect('/Import/Index');
    }

    const sheet = workbook.Sheets[firstSheetName];
    const rows = XLSX.utils.sheet_to_json<Array<string | number | undefined>>(sheet, {
      header: 1,
      defval: '',
    });

    if (rows.length <= 1) {
      setFlash(req, { alertType: 'error', alertMessage: 'الملف لا يحتوي على بيانات.' });
      return res.redirect('/Import/Index');
    }

    const validRows: ImportRow[] = [];
    const errors: ImportError[] = [];
    const seenKeys = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const excelRowNum = i + 1;
      const r = rows[i] ?? [];
      const studentCode = String(r[0] ?? '').trim();
      const subjectName = String(r[1] ?? '').trim();
      const scoreText = String(r[2] ?? '').trim();

      if (!studentCode && !subjectName && !scoreText) continue;

      if (!studentCode) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: كود الطالب فارغ.`,
          isConflict: false,
        });
        continue;
      }

      if (!subjectName) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: اسم المادة فارغ.`,
          isConflict: false,
        });
        continue;
      }

      const parsedScore = Number(scoreText);
      const score = scoreText !== '' && !Number.isNaN(parsedScore) ? parsedScore : 0;

      const student = store.users.find((x) => x.code === studentCode);
      if (!student) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: الطالب بالكود (${studentCode}) غير موجود.`,
          isConflict: false,
        });
        continue;
      }

      if (!student.gradeId || student.gradeId <= 0) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: الطالب (${student.fullName}) ليس له GradeId.`,
          isConflict: false,
        });
        continue;
      }

      const subject = store.subjects.find(
        (x) => x.gradeId === student.gradeId && x.name.trim() === subjectName
      );
      if (!subject) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: المادة (${subjectName}) غير موجودة للصف رقم (${student.gradeId}).`,
          isConflict: false,
        });
        continue;
      }

      if (score > subject.maxScore) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: درجة مادة (${subject.name}) يجب أن تكون أقل من أو تساوي ${subject.maxScore}.`,
          isConflict: false,
        });
        continue;
      }

      const dupKey = `${student.id}|${subject.id}|${student.gradeId}|${year}|${round}`;
      if (seenKeys.has(dupKey)) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: تكرار مكرر داخل الملف للطالب (${student.fullName}) - المادة (${subject.name}) - السنة (${year}) - الدور (${round}).`,
          isConflict: true,
        });
        continue;
      }

      const existing = store.studentSubjectGrades.find(
        (x) =>
          x.studentId === student.id &&
          x.subjectId === subject.id &&
          x.gradeId === student.gradeId &&
          x.year === year &&
          x.round === round
      );
      if (existing) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: يوجد سجل قائم للطالب (${student.fullName}) - المادة (${subject.name}) - السنة (${year}) - الدور (${round}). البيانات القائمة محفوظة ولن تُ overriden.`,
          isConflict: true,
        });
        continue;
      }

      seenKeys.add(dupKey);
      validRows.push({
        row: excelRowNum,
        studentCode,
        studentName: student.fullName,
        subjectName: subject.name,
        score,
        studentId: student.id,
        subjectId: subject.id,
        gradeId: student.gradeId,
      });
    }

    const preview: ImportPreview = {
      round,
      year,
      validRows,
      errors,
      hasConflicts: errors.some((e) => e.isConflict),
      canImport: !errors.some((e) => e.isConflict) && validRows.length > 0,
    };

    req.session.tempData = {
      ...(req.session.tempData ?? {}),
      importPreview: JSON.stringify(preview),
    };

    let alertMessage: string | null = null;
    if (preview.errors.length > 0) {
      alertMessage =
        `تم التعرف على ${preview.validRows.length} سجل صالح.<br>` +
        `تم العثور على ${preview.errors.length} خطأ/تضارب.<br><br>` +
        `<strong>الأخطاء والتضادات:</strong><br>` +
        preview.errors.map((e) => `• الصف ${e.row}: ${e.message}<br>`).join('');
    }

    return res.render('import/preview', {
      title: 'معاينة الاستيراد',
      preview,
      alertType: preview.errors.length > 0 ? 'error' : null,
      alertMessage,
    });
  } catch (err: any) {
    setFlash(req, {
      alertType: 'error',
      alertMessage: `حدث خطأ أثناء استيراد الملف: ${err?.message ?? err}`,
    });
    return res.redirect('/Import/Index');
  }
});

router.get('/Import/Preview', (req, res) => {
  const json = req.session.tempData?.importPreview;
  if (!json) {
    setFlash(req, { alertType: 'error', alertMessage: 'لا توجد بيانات استيراد للمراجعة.' });
    return res.redirect('/Import/Index');
  }
  const preview = JSON.parse(json) as ImportPreview;
  res.render('import/preview', {
    title: 'معاينة الاستيراد',
    preview,
    alertType: null,
    alertMessage: null,
  });
});

router.post('/Import/ConfirmImport', (req, res) => {
  const json = req.session.tempData?.importPreview;
  if (!json) {
    setFlash(req, { alertType: 'error', alertMessage: 'لا توجد بيانات استيراد للتأكيد.' });
    return res.redirect('/Import/Index');
  }

  const preview = JSON.parse(json) as ImportPreview;
  if (!preview || !preview.canImport) {
    setFlash(req, {
      alertType: 'error',
      alertMessage: 'لا يمكن الاستيراد بسبب وجود تضادات أو عدم وجود سجلات صالحة.',
    });
    return res.redirect('/Import/Index');
  }

  let importedCount = 0;
  for (const row of preview.validRows) {
    store.studentSubjectGrades.push({
      id: store.nextId('gradeRecord'),
      studentId: row.studentId,
      subjectId: row.subjectId,
      gradeId: row.gradeId,
      score: row.score,
      year: preview.year,
      round: preview.round,
      isPublished: preview.round === 1,
    });
    importedCount++;
  }

  if (req.session.tempData) {
    delete req.session.tempData.importPreview;
  }

  setFlash(req, {
    alertType: 'success',
    alertMessage: `تم استيراد ${importedCount} درجة بنجاح للدور ${preview.round}، السنة ${preview.year}.`,
  });
  res.redirect('/Admin/AllStudentsGrades');
});

export default router;

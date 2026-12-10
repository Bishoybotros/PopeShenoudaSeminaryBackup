import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { authorizeRoles, setFlash } from '../middleware/auth.js';
import { repo } from '../repo.js';
import { ImportError, ImportPreview, ImportRow } from '../store.js';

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

const uploadBook = multer({
  storage: bookStorage,
  limits: { fileSize: 50 * 1024 * 1024 },
});
const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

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

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

router.use(
  ['/Admin', '/Students', '/Grades', '/Books', '/Subjects', '/Import'],
  authorizeRoles('Admin')
);

// =========================
// ADMIN CONTROLLER
// =========================
router.get('/Admin/Dashboard', async (_req, res, next) => {
  try {
    const stats = await repo.getAdminDashboardStats();
    res.render('admin/dashboard', {
      title: 'لوحة الإدارة',
      stats,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/AddStudentGrade', async (_req, res, next) => {
  try {
    const [students, subjects] = await Promise.all([
      repo.getStudentsOnly(),
      repo.getAllSubjects(),
    ]);
    res.render('admin/addStudentGrade', {
      title: 'إضافة درجة',
      students,
      subjects,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/AddStudentGrade', async (req, res, next) => {
  try {
    const studentId = Number(req.body.StudentId);
    const subjectId = Number(req.body.SubjectId);
    const score = Number(req.body.Score);
    const round = Number(req.body.Round ?? 1) === 2 ? 2 : 1;
    const year = Number(req.body.Year ?? 0);
    const isPublished = String(req.body.IsPublished ?? 'true') !== 'false';

    if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(subjectId) || subjectId <= 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى اختيار الطالب والمادة بشكل صحيح.' });
      return res.redirect('/Admin/AddStudentGrade');
    }

    const student = await repo.getUserById(studentId);
    if (!student) {
      setFlash(req, { alertType: 'error', alertMessage: 'الطالب غير موجود.' });
      return res.redirect('/Admin/AddStudentGrade');
    }

    await repo.createStudentGrade({
      studentId,
      subjectId,
      gradeId: student.gradeId ?? 1,
      score: Number.isFinite(score) ? score : 0,
      round,
      year: Number.isFinite(year) ? year : 0,
      isPublished,
    });

    setFlash(req, { alertType: 'success', alertMessage: 'تمت إضافة الدرجة بنجاح.' });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/AllStudentsGrades', async (_req, res, next) => {
  try {
    const grades = await repo.getAllStudentGrades();
    res.render('admin/allStudentsGrades', {
      title: 'درجات الطلاب',
      grades,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/PublishGrade', async (req, res, next) => {
  try {
    const id = Number(req.body.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Invalid id');

    const ok = await repo.publishStudentGrade(id);
    if (!ok) return res.status(404).send('Not found');

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم اعتماد الدرجة بنجاح.',
      success: 'تم اعتماد الدرجة بنجاح.',
    });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/UploadBook', async (_req, res, next) => {
  try {
    const [grades, subjects] = await Promise.all([repo.getAllGrades(), repo.getAllSubjects()]);
    res.render('admin/uploadBook', {
      title: 'رفع كتاب',
      grades,
      subjects,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/UploadBook', uploadBook.single('file'), async (req, res, next) => {
  try {
    const title = String(req.body.title ?? '').trim();
    const gradeId = Number(req.body.gradeId ?? 1) || 1;
    let subjectId = Number(req.body.subjectId ?? 0) || 0;

    if (!req.file || !title) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى إدخال اسم الكتاب واختيار ملف PDF.' });
      return res.redirect('/Admin/UploadBook');
    }

    if (!req.file.originalname.toLowerCase().endsWith('.pdf')) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى اختيار ملف PDF فقط.' });
      return res.redirect('/Admin/UploadBook');
    }

    if (subjectId <= 0) {
      const gradeSubjects = await repo.getSubjectsByGrade(gradeId);
      if (gradeSubjects.length > 0) {
        subjectId = gradeSubjects[0].id;
      } else {
        const allSubjects = await repo.getAllSubjects();
        subjectId = allSubjects[0]?.id ?? 1;
      }
    }

    await repo.createBook({
      title,
      filePath: `/books/${req.file.filename}`,
      gradeId,
      subjectId,
    });

    setFlash(req, { alertType: 'success', alertMessage: 'تم رفع الكتاب بنجاح.' });
    res.redirect('/Books');
  } catch (err) {
    next(err);
  }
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
router.get(['/Students', '/Students/Index'], async (_req, res, next) => {
  try {
    const students = await repo.getAllUsersForManagement();
    res.render('students/index', {
      title: 'إدارة الطلاب',
      students,
    });
  } catch (err) {
    next(err);
  }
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

router.post('/Students/Create', async (req, res, next) => {
  try {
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

    if (email || code) {
      const conflicts = await repo.checkUserEmailOrCodeConflict(email, code);
      if (email && conflicts.emailExists) {
        fieldErrors.Email = 'البريد الإلكتروني مستخدم بالفعل';
      }
      if (code && conflicts.codeExists) {
        fieldErrors.Code = 'الكود مستخدم بالفعل';
      }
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

    await repo.createUser({
      fullName,
      code,
      nationalId,
      email,
      password,
      roleId,
      gradeId,
    });

    res.redirect('/Students');
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Edit/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const student = await repo.getUserById(id);
    if (!student) return res.status(404).send('Not found');

    res.render('students/edit', {
      title: 'تعديل بيانات الطالب',
      student,
      roleOptions,
      gradeOptions,
      fieldErrors: {} as Record<string, string>,
    });
  } catch (err) {
    next(err);
  }
});

router.post(['/Students/Edit', '/Students/Edit/:id'], async (req, res, next) => {
  try {
    const id = Number(req.body.Id ?? req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const existing = await repo.getUserById(id);
    if (!existing) return res.status(404).send('Not found');

    const ok = await repo.updateUser(id, {
      fullName: String(req.body.FullName ?? existing.fullName).trim(),
      code: String(req.body.Code ?? existing.code).trim(),
      email: String(req.body.Email ?? existing.email).trim(),
      nationalId: String(req.body.NationalId ?? existing.nationalId).trim(),
      roleId: Number(req.body.RoleId ?? existing.roleId),
      gradeId: Number(req.body.GradeId ?? existing.gradeId ?? 1),
      newPassword: String(req.body.PasswordHash ?? '').trim() || undefined,
    });

    if (!ok) return res.status(404).send('Not found');
    res.redirect('/Students');
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Delete/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');
    const ok = await repo.deleteUser(id);
    if (!ok) return res.status(404).send('Not found');
    res.redirect('/Students');
  } catch (err) {
    next(err);
  }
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

router.get('/Grades/EditStudentGrade/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const [grade, students, subjects] = await Promise.all([
      repo.getStudentGradeById(id),
      repo.getStudentsOnly(),
      repo.getAllSubjects(),
    ]);
    if (!grade) return res.status(404).send('Not found');

    res.render('grades/editStudentGrade', {
      title: 'تعديل درجة',
      grade,
      students,
      subjects,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Grades/EditStudentGrade', async (req, res, next) => {
  try {
    const id = Number(req.body.Id);
    const studentId = Number(req.body.StudentId);
    const subjectId = Number(req.body.SubjectId);
    const score = Number(req.body.Score);

    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const ok = await repo.updateStudentGrade(id, {
      studentId,
      subjectId,
      score: Number.isFinite(score) ? score : 0,
    });
    if (!ok) return res.status(404).send('Not found');

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم تعديل الدرجة بنجاح',
      success: 'تم تعديل الدرجة بنجاح',
    });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

router.get('/Grades/Delete/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const ok = await repo.deleteStudentGrade(id);
    if (!ok) return res.status(404).send('Not found');

    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف الدرجة بنجاح.' });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

// =========================
// BOOKS CONTROLLER
// =========================
router.get(['/Books', '/Books/Index'], async (_req, res, next) => {
  try {
    const books = await repo.getAllBooks();
    res.render('books/index', {
      title: 'إدارة الكتب',
      books,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Books/Create', (_req, res) => {
  res.redirect('/Admin/UploadBook');
});

router.get('/Books/Delete/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (Number.isInteger(id) && id > 0) {
      await repo.deleteBook(id);
    }
    res.redirect('/Books');
  } catch (err) {
    next(err);
  }
});

// =========================
// SUBJECTS CONTROLLER
// =========================
router.get(['/Subjects', '/Subjects/Index'], async (_req, res, next) => {
  try {
    const [subjects, grades] = await Promise.all([repo.getAllSubjects(), repo.getAllGrades()]);
    res.render('subjects/index', {
      title: 'إدارة المواد',
      subjects,
      grades,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Subjects/Create', async (req, res, next) => {
  try {
    const name = String(req.body.Name ?? '').trim();
    const gradeId = Number(req.body.GradeId ?? 1);
    const maxScore = Number(req.body.MaxScore ?? 100);
    const minScore = Number(req.body.MinScore ?? 50);

    if (name) {
      await repo.createSubject({
        name,
        gradeId: Number.isInteger(gradeId) && gradeId > 0 ? gradeId : 1,
        maxScore: Number.isFinite(maxScore) ? maxScore : 100,
        minScore: Number.isFinite(minScore) ? minScore : 50,
      });
    }
    res.redirect('/Subjects');
  } catch (err) {
    next(err);
  }
});

router.get('/Subjects/Delete/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (Number.isInteger(id) && id > 0) {
      await repo.deleteSubject(id);
    }
    res.redirect('/Subjects');
  } catch (err) {
    next(err);
  }
});

// =========================
// IMPORT CONTROLLER
// =========================
router.get(['/Import', '/Import/Index'], (_req, res) => {
  res.render('import/index', {
    title: 'استيراد الدرجات',
  });
});

router.post('/Import/ImportGrades', uploadExcel.single('file'), async (req, res) => {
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

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer as any);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      setFlash(req, { alertType: 'error', alertMessage: 'الملف لا يحتوي على بيانات.' });
      return res.redirect('/Import/Index');
    }

    const rows: Array<Array<string>> = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      rows.push([
        String(row.getCell(1).text ?? row.getCell(1).value ?? '').trim(),
        String(row.getCell(2).text ?? row.getCell(2).value ?? '').trim(),
        String(row.getCell(3).text ?? row.getCell(3).value ?? '').trim(),
      ]);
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

      const student = await repo.findUserByCode(studentCode);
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

      const subject = await repo.findSubjectByGradeAndName(student.gradeId, subjectName);
      if (!subject) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: المادة (${subjectName}) غير موجودة للصف رقم (${student.gradeId}).`,
          isConflict: false,
        });
        continue;
      }

      if (score > subject.maxScore || score < 0) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: درجة مادة (${subject.name}) يجب أن تكون بين 0 و ${subject.maxScore}.`,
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

      const existing = await repo.findExistingGradeConflict({
        studentId: student.id,
        subjectId: subject.id,
        gradeId: student.gradeId,
        year,
        round,
      });
      if (existing) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: يوجد سجل قائم للطالب (${student.fullName}) - المادة (${subject.name}) - السنة (${year}) - الدور (${round}). البيانات القائمة محفوظة ولن تُ overridden.`,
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
        preview.errors
          .map((e) => `• الصف ${e.row}: ${escapeHtml(e.message)}<br>`)
          .join('');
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
      alertMessage: `حدث خطأ أثناء استيراد الملف: ${escapeHtml(String(err?.message ?? err))}`,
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

router.post('/Import/ConfirmImport', async (req, res, next) => {
  try {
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

    const importedCount = await repo.bulkImportGrades(
      preview.validRows.map((row) => ({
        studentId: row.studentId,
        subjectId: row.subjectId,
        gradeId: row.gradeId,
        score: row.score,
      })),
      preview.year,
      preview.round
    );

    if (req.session.tempData) {
      delete req.session.tempData.importPreview;
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم استيراد ${importedCount} درجة بنجاح للدور ${preview.round}، السنة ${preview.year}.`,
    });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

export default router;

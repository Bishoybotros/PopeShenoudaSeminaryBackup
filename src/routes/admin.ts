import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {
  buildStudentYearHistory,
  classifySecondRoundResult,
  computeAllStudentsAcademicSummaries,
  formatAcademicYearLabel,
  resolveExplicitAcademicYear,
} from '../gradesHelper.js';
import { deriveThumbFilename, optimizeUploadedImage } from '../imageService.js';
import { authorizeRoles, setFlash } from '../middleware/auth.js';
import {
  buildPaginationQuery,
  getPaginationWindow,
  parsePaginationParams,
} from '../paginationHelper.js';
import { hashPassword } from '../password.js';
import {
  MAX_AVATAR_FILE_BYTES,
  PRIVATE_AVATARS_DIR,
  buildAvatarUrl,
  getRoleArabicLabel,
  resolvePrivateAvatarPath,
  validateAvatarUpload,
  validateIdentityPasswordPolicy,
} from '../profileHelper.js';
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

const uploadUserAvatar = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AVATAR_FILE_BYTES + 1024, files: 1 },
});

function wantsJson(req: Request): boolean {
  const xhr = String(req.get('x-requested-with') ?? '').toLowerCase() === 'xmlhttprequest';
  const accept = String(req.get('accept') ?? '').toLowerCase();
  return xhr || accept.includes('application/json');
}

function handleAdminAvatarMulter(req: Request, res: Response, next: NextFunction) {
  uploadUserAvatar.single('avatar')(req, res, (err: any) => {
    if (err) {
      const msg =
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'حجم الصورة الشخصية يتجاوز الحد الأقصى المسموح به (5 ميجابايت).'
          : 'حدث خطأ أثناء رفع الصورة الشخصية.';
      if (wantsJson(req)) {
        return res.status(400).json({ ok: false, message: msg });
      }
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect(`/Students/Edit/${req.params.id}`);
    }
    next();
  });
}

function safeUnlinkOldAvatar(previousFilename: string | null, newFilename: string | null) {
  if (!previousFilename || previousFilename === newFilename) return;
  const oldPath = resolvePrivateAvatarPath(previousFilename);
  if (oldPath && fs.existsSync(oldPath)) {
    try {
      fs.unlinkSync(oldPath);
    } catch {
      // ignore cleanup failures
    }
  }
  const thumbPath = resolvePrivateAvatarPath(deriveThumbFilename(previousFilename));
  if (thumbPath && fs.existsSync(thumbPath)) {
    try {
      fs.unlinkSync(thumbPath);
    } catch {
      // ignore cleanup failures
    }
  }
}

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
    const [students, subjects, availableYears] = await Promise.all([
      repo.getStudentsOnly(),
      repo.getAllSubjects(),
      repo.getDistinctGradeYears(),
    ]);
    res.render('admin/addStudentGrade', {
      title: 'إضافة درجة',
      students,
      subjects,
      availableYears,
      gradeOptions,
      formError: null as string | null,
      formValues: null as Record<string, string> | null,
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
    const round = Number(req.body.Round ?? 1);
    const year = resolveExplicitAcademicYear(req.body.YearSelect, req.body.YearCustom ?? req.body.Year);
    const isPublished =
      round === 2
        ? String(req.body.IsPublished ?? 'false') === 'true'
        : String(req.body.IsPublished ?? 'true') !== 'false';

    const renderWithError = async (msg: string) => {
      const [students, subjects, availableYears] = await Promise.all([
        repo.getStudentsOnly(),
        repo.getAllSubjects(),
        repo.getDistinctGradeYears(),
      ]);
      return res.status(400).render('admin/addStudentGrade', {
        title: 'إضافة درجة',
        students,
        subjects,
        availableYears,
        gradeOptions,
        formError: msg,
        formValues: {
          StudentId: String(req.body.StudentId ?? ''),
          GradeId: String(req.body.GradeId ?? ''),
          SubjectId: String(req.body.SubjectId ?? ''),
          Score: String(req.body.Score ?? ''),
          Round: String(req.body.Round ?? '1'),
          YearSelect: String(req.body.YearSelect ?? ''),
          YearCustom: String(req.body.YearCustom ?? req.body.Year ?? ''),
          IsPublished: String(isPublished),
        },
      });
    };

    if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(subjectId) || subjectId <= 0) {
      return renderWithError('يرجى اختيار الطالب والمادة بشكل صحيح.');
    }

    if (round !== 1 && round !== 2) {
      return renderWithError('يرجى اختيار الدور الدراسي الصحيح (1 للأول أو 2 للثاني).');
    }

    if (year === null) {
      return renderWithError('يرجى تحديد السنة الدراسية صراحةً من القائمة أو بإدخال قيمة صحيحة.');
    }

    const targetGradeIdRaw = Number(req.body.GradeId ?? 0);
    const studentPromise = repo.getUserById(studentId);
    const subjectPromise = repo.getSubjectById(subjectId);
    const [student, subject] = await Promise.all([studentPromise, subjectPromise]);

    const effectiveGradeId =
      Number.isInteger(targetGradeIdRaw) && targetGradeIdRaw > 0
        ? targetGradeIdRaw
        : student?.gradeId ?? 0;

    if (!student || !effectiveGradeId || effectiveGradeId <= 0) {
      return renderWithError('الطالب المحدد غير موجود أو غير مسجل في فرقة دراسية.');
    }

    if (!subject) {
      return renderWithError('المادة الدراسية المحددة غير موجودة.');
    }

    if (subject.gradeId !== effectiveGradeId) {
      return renderWithError(
        `المادة (${subject.name}) لا تنتمي إلى الفرقة الدراسية الخاصة بالطالب (${student.fullName}).`
      );
    }

    if (!Number.isFinite(score) || score < 0 || score > subject.maxScore) {
      return renderWithError(`يجب أن تكون الدرجة بين 0 و ${subject.maxScore}.`);
    }

    // Ensure Round 2 uses the same academic year and historical academic level as Round 1 if present
    if (round === 2) {
      const studentGrades = await repo.getStudentGradesByStudentId(studentId);
      const existingR1ForSubjYear = studentGrades.find(
        (g) => g.subjectId === subjectId && g.year === year && g.round === 1
      );
      if (existingR1ForSubjYear && existingR1ForSubjYear.gradeId !== effectiveGradeId) {
        return renderWithError(
          `يجب أن يطابق الدور الثاني نفس الفرقة التاريخية للدور الأول للسنة (${formatAcademicYearLabel(year)}).`
        );
      }
    }

    const hasDup = await repo.findExistingGradeConflict({
      studentId,
      subjectId,
      gradeId: effectiveGradeId,
      year,
      round,
    });
    if (hasDup) {
      return renderWithError(
        `يوجد سجل مسجل بالفعل لنفس الطالب والمادة والفرقة والسنة (${formatAcademicYearLabel(year)}) والدور (${round === 2 ? 'الثاني' : 'الأول'}).`
      );
    }

    await repo.createStudentGrade({
      studentId,
      subjectId,
      gradeId: effectiveGradeId,
      score,
      round,
      year,
      isPublished,
    });

    setFlash(req, { alertType: 'success', alertMessage: 'تمت إضافة الدرجة بنجاح.' });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

function parseAdminGradesFilters(query: Record<string, unknown>) {
  const viewModeRaw = String(query.viewMode ?? 'all').trim();
  const viewMode = (['all', 'byLevel', 'student'].includes(viewModeRaw)
    ? viewModeRaw
    : 'all') as 'all' | 'byLevel' | 'student';
  const search = String(query.q ?? '').trim();
  const studentIdRaw = Number(query.studentId ?? 0);
  const studentId = Number.isInteger(studentIdRaw) && studentIdRaw > 0 ? studentIdRaw : null;
  const gradeIdRaw = Number(query.gradeId ?? 0);
  const gradeId = Number.isInteger(gradeIdRaw) && gradeIdRaw > 0 ? gradeIdRaw : null;
  const subjectIdRaw = Number(query.subjectId ?? 0);
  const subjectId = Number.isInteger(subjectIdRaw) && subjectIdRaw > 0 ? subjectIdRaw : null;
  const yearStr = query.year !== undefined && query.year !== null ? String(query.year).trim() : '';
  const yearParsed = yearStr !== '' ? Number(yearStr) : NaN;
  const year =
    yearStr !== '' && Number.isInteger(yearParsed) && yearParsed >= 0 && yearParsed <= 9999
      ? yearParsed
      : null;
  const roundRaw = Number(query.round ?? 0);
  const round = roundRaw === 1 || roundRaw === 2 ? roundRaw : null;
  const pubRaw = String(query.published ?? 'all').trim();
  const published = (['all', 'published', 'pending'].includes(pubRaw)
    ? pubRaw
    : 'all') as 'all' | 'published' | 'pending';
  const bandRaw = String(query.scoreBand ?? 'all').trim();
  const scoreBand = (['all', 'passed', 'failed'].includes(bandRaw)
    ? bandRaw
    : 'all') as 'all' | 'passed' | 'failed';

  return {
    viewMode,
    search,
    studentId,
    gradeId,
    subjectId,
    year,
    round,
    published,
    scoreBand,
  };
}

router.get('/Admin/AllStudentsGrades', async (req, res, next) => {
  try {
    const f = parseAdminGradesFilters(req.query as Record<string, unknown>);
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [{ paged, kpis }, allGradesList, availableYears, allStudents, allSubjects, selectedStudent, selectedStudentAllGrades] =
      await Promise.all([
        repo.getStudentGradesPaged({
          search: f.search,
          studentId: f.studentId,
          gradeId: f.gradeId,
          subjectId: f.subjectId,
          year: f.year,
          round: f.round,
          published: f.published,
          scoreBand: f.scoreBand,
          page,
          pageSize,
        }),
        repo.getAllGrades(),
        repo.getDistinctGradeYears(),
        repo.getStudentsOnly(),
        repo.getAllSubjects(),
        f.studentId ? repo.getUserById(f.studentId) : Promise.resolve(null),
        f.studentId ? repo.getStudentGradesByStudentId(f.studentId) : Promise.resolve([]),
      ]);

    const visibleStudentIds = Array.from(
      new Set(paged.items.map((g) => g.studentId).filter((id) => id > 0))
    );
    const summaryGrades = f.studentId
      ? selectedStudentAllGrades.filter((g) => f.year === null || g.year === f.year)
      : await repo.getStudentGradesByStudentIds(visibleStudentIds, f.year);
    const studentSummaries = computeAllStudentsAcademicSummaries(summaryGrades);
    const selectedStudentHistory = f.studentId
      ? buildStudentYearHistory(selectedStudentAllGrades, { includeUnpublished: true })
      : [];

    const exportQuery = buildPaginationQuery({
      q: f.search || null,
      studentId: f.studentId ?? null,
      gradeId: f.gradeId ?? null,
      subjectId: f.subjectId ?? null,
      year: f.year !== null ? f.year : null,
      round: f.round ?? null,
      published: f.published !== 'all' ? f.published : null,
      scoreBand: f.scoreBand !== 'all' ? f.scoreBand : null,
    });

    res.render('admin/allStudentsGrades', {
      title: 'درجات الطلاب',
      grades: paged.items,
      kpis,
      studentSummaries,
      gradeOptions: allGradesList.filter((g) => g.id >= 1 && g.id <= 4),
      availableYears,
      studentOptions: allStudents,
      subjectOptions: allSubjects,
      selectedStudent,
      selectedStudentHistory,
      exportQuery,
      filters: {
        viewMode: f.viewMode,
        q: f.search,
        studentId: f.studentId ? String(f.studentId) : '',
        gradeId: f.gradeId ? String(f.gradeId) : '',
        subjectId: f.subjectId ? String(f.subjectId) : '',
        year: f.year !== null ? String(f.year) : '',
        round: f.round ? String(f.round) : '',
        published: f.published,
        scoreBand: f.scoreBand,
      },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Admin/AllStudentsGrades',
      paginationQuery: {
        viewMode: f.viewMode !== 'all' ? f.viewMode : null,
        q: f.search || null,
        studentId: f.studentId ?? null,
        gradeId: f.gradeId ?? null,
        subjectId: f.subjectId ?? null,
        year: f.year !== null ? f.year : null,
        round: f.round ?? null,
        published: f.published !== 'all' ? f.published : null,
        scoreBand: f.scoreBand !== 'all' ? f.scoreBand : null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/ExportGrades', async (req, res, next) => {
  try {
    const f = parseAdminGradesFilters(req.query as Record<string, unknown>);
    const records = await repo.getStudentGradesForExport({
      search: f.search,
      studentId: f.studentId,
      gradeId: f.gradeId,
      subjectId: f.subjectId,
      year: f.year,
      round: f.round,
      published: f.published,
      scoreBand: f.scoreBand,
    });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Grades', {
      views: [{ rightToLeft: true }],
    });

    ws.columns = [
      { header: 'كود الطالب', key: 'code', width: 16 },
      { header: 'اسم الطالب', key: 'fullName', width: 28 },
      { header: 'السنة الدراسية', key: 'yearLabel', width: 16 },
      { header: 'الفرقة الدراسية (التاريخية)', key: 'gradeName', width: 22 },
      { header: 'المادة الدراسية', key: 'subjectName', width: 28 },
      { header: 'الدور', key: 'roundLabel', width: 14 },
      { header: 'الدرجة', key: 'score', width: 12 },
      { header: 'الدرجة العظمى', key: 'maxScore', width: 14 },
      { header: 'النسبة المئوية', key: 'percentage', width: 15 },
      { header: 'التقدير', key: 'appreciation', width: 18 },
      { header: 'حالة النشر', key: 'pubStatus', width: 16 },
    ];

    ws.getRow(1).font = { bold: true };

    for (const r of records) {
      const minS = r.subject?.minScore ?? 50;
      const maxS = r.subject?.maxScore ?? 100;
      const cls = classifySecondRoundResult(r.score, minS, maxS);
      const appreciation =
        !cls.isPassed && r.round === 1 ? 'راسب' : cls.label;

      ws.addRow({
        code: r.student?.code ?? '',
        fullName: r.student?.fullName ?? `طالب #${r.studentId}`,
        yearLabel: formatAcademicYearLabel(r.year),
        gradeName: r.grade?.name ?? `الفرقة ${r.gradeId}`,
        subjectName: r.subject?.name ?? `مادة #${r.subjectId}`,
        roundLabel: r.round === 2 ? 'الدور الثاني' : 'الدور الأول',
        score: r.score,
        maxScore: cls.maxScore,
        percentage: `${cls.roundedPercentage}%`,
        appreciation,
        pubStatus: r.isPublished ? 'منشور' : 'قيد المراجعة',
      });
    }

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const yearSlug = f.year !== null ? formatAcademicYearLabel(f.year).replace('/', '-') : 'all';
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="grades-export-${yearSlug}.xlsx"`
    );
    return res.send(buf);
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
      alertMessage: 'تم اعتماد ونشر الدرجة بنجاح.',
      success: 'تم اعتماد ونشر الدرجة بنجاح.',
    });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/PublishRoundTwoBulk', async (req, res, next) => {
  try {
    const gradeId = Number(req.body.gradeId);
    const year = resolveExplicitAcademicYear(req.body.YearSelect, req.body.YearCustom ?? req.body.year);

    if (!Number.isInteger(gradeId) || gradeId <= 0 || year === null) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'يرجى تحديد الفرقة الدراسية والسنة الدراسية صراحةً لنشر نتائج الدور الثاني.',
      });
      return res.redirect('/Admin/AllStudentsGrades');
    }

    const publishedCount = await repo.publishRoundTwoBulk({ gradeId, year });
    if (publishedCount === 0) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'لا توجد نتائج دور ثانٍ قيد المراجعة لهذه الفرقة والسنة.',
      });
    } else {
      setFlash(req, {
        alertType: 'success',
        alertMessage: `تم اعتماد ونشر ${publishedCount} نتيجة من الدور الثاني بنجاح.`,
      });
    }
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
router.get(['/Students', '/Students/Index'], async (req, res, next) => {
  try {
    const search = String(req.query.q ?? '').trim();
    const gradeIdRaw = Number(req.query.gradeId ?? 0);
    const gradeId = Number.isInteger(gradeIdRaw) && gradeIdRaw > 0 ? gradeIdRaw : null;
    const roleIdRaw = Number(req.query.roleId ?? 0);
    const roleId = Number.isInteger(roleIdRaw) && roleIdRaw > 0 ? roleIdRaw : null;
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const paged = await repo.getUsersPaged({
      search,
      gradeId,
      roleId,
      page,
      pageSize,
    });

    res.render('students/index', {
      title: 'إدارة الطلاب',
      students: paged.items,
      gradeOptions,
      roleOptions,
      filters: {
        q: search,
        gradeId: gradeId ? String(gradeId) : '',
        roleId: roleId ? String(roleId) : '',
      },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Students',
      paginationQuery: {
        q: search || null,
        gradeId: gradeId ?? null,
        roleId: roleId ?? null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Create', async (req, res, next) => {
  try {
    const admissionId = Number(req.query.admissionId);
    let admissionRef: { id: number; requestCode: string; fullName: string } | null = null;
    let prefillName = '';

    if (Number.isInteger(admissionId) && admissionId > 0) {
      const adm = await repo.getAdmissionRequestById(admissionId);
      if (adm && adm.status === 'Accepted') {
        admissionRef = { id: adm.id, requestCode: adm.requestCode, fullName: adm.fullName };
        prefillName = adm.fullName;
      }
    }

    res.render('students/create', {
      title: 'إضافة طالب',
      student: { fullName: prefillName, code: '', nationalId: '', email: '', roleId: 3, gradeId: 1 },
      roleOptions,
      gradeOptions,
      fieldErrors: {} as Record<string, string>,
      admissionRef,
    });
  } catch (err) {
    next(err);
  }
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
    const admissionId = Number(req.body.AdmissionRequestId ?? 0);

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

    let admissionRef: { id: number; requestCode: string; fullName: string } | null = null;
    if (Number.isInteger(admissionId) && admissionId > 0) {
      const adm = await repo.getAdmissionRequestById(admissionId);
      if (adm && adm.status === 'Accepted') {
        admissionRef = { id: adm.id, requestCode: adm.requestCode, fullName: adm.fullName };
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.render('students/create', {
        title: 'إضافة طالب',
        student: { fullName, code, nationalId, email, roleId, gradeId },
        roleOptions,
        gradeOptions,
        fieldErrors,
        admissionRef,
      });
    }

    const newUserId = await repo.createUser({
      fullName,
      code,
      nationalId,
      email,
      password,
      roleId,
      gradeId,
    });

    if (admissionRef && newUserId > 0) {
      await repo.markAdmissionStudentCreated(
        admissionRef.id,
        newUserId,
        req.session.fullName || 'إدارة الكلية'
      );
    }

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
      title: 'إدارة وتعديل بيانات المستخدم',
      student,
      roleOptions,
      gradeOptions,
      roleLabel: getRoleArabicLabel(student.role?.name),
      avatarUrl: buildAvatarUrl(student.id, student.profilePicture),
      fieldErrors: {} as Record<string, string>,
      formError: null as string | null,
      resetErrors: [] as string[],
      resetFieldErrors: {} as Record<string, string>,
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

    const fullName = String(req.body.FullName ?? existing.fullName).trim();
    const code = String(req.body.Code ?? existing.code).trim();
    const email = String(req.body.Email ?? existing.email).trim().toLowerCase();
    const nationalId = String(req.body.NationalId ?? existing.nationalId).trim();
    const roleId = Number(req.body.RoleId ?? existing.roleId);
    const gradeId = roleId === 3 ? Number(req.body.GradeId ?? existing.gradeId ?? 1) : null;

    const fieldErrors: Record<string, string> = {};
    if (!fullName) fieldErrors.FullName = 'الاسم الكامل مطلوب';
    if (!code) fieldErrors.Code = 'الكود مطلوب';
    if (!nationalId) fieldErrors.NationalId = 'الرقم القومي مطلوب';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fieldErrors.Email = 'يرجى إدخال بريد إلكتروني صحيح';
    }

    if (email || code) {
      const conflicts = await repo.checkUserEmailOrCodeConflict(email, code, id);
      if (email && conflicts.emailExists) {
        fieldErrors.Email = 'البريد الإلكتروني مستخدم بالفعل لحساب آخر';
      }
      if (code && conflicts.codeExists) {
        fieldErrors.Code = 'الكود مستخدم بالفعل لحساب آخر';
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).render('students/edit', {
        title: 'إدارة وتعديل بيانات المستخدم',
        student: {
          ...existing,
          fullName,
          code,
          email,
          nationalId,
          roleId,
          gradeId,
        },
        roleOptions,
        gradeOptions,
        roleLabel: getRoleArabicLabel(existing.role?.name),
        avatarUrl: buildAvatarUrl(existing.id, existing.profilePicture),
        fieldErrors,
        formError: 'يرجى مراجعة البيانات المدخلة.',
        resetErrors: [] as string[],
        resetFieldErrors: {} as Record<string, string>,
      });
    }

    const ok = await repo.updateUser(id, {
      fullName,
      code,
      email,
      nationalId,
      roleId,
      gradeId,
    });

    if (!ok) return res.status(404).send('Not found');
    setFlash(req, { alertType: 'success', alertMessage: 'تم تحديث بيانات المستخدم بنجاح.' });
    res.redirect(`/Students/Edit/${id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:id/ResetPassword', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const student = await repo.getUserById(id);
    if (!student) return res.status(404).send('Not found');

    const newPassword = String(req.body.NewPassword ?? req.body.newPassword ?? '');
    const confirmPassword = String(req.body.ConfirmPassword ?? req.body.confirmPassword ?? '');

    const resetErrors: string[] = [];
    const resetFieldErrors: Record<string, string> = {};

    if (!newPassword) {
      resetFieldErrors.NewPassword = 'يرجى إدخال كلمة المرور الجديدة.';
    }
    if (!confirmPassword) {
      resetFieldErrors.ConfirmPassword = 'يرجى تأكيد كلمة المرور الجديدة.';
    }
    if (newPassword && confirmPassword && newPassword !== confirmPassword) {
      resetFieldErrors.ConfirmPassword = 'كلمة المرور الجديدة وتأكيدها غير متطابقين.';
    }
    if (newPassword) {
      const policy = validateIdentityPasswordPolicy(newPassword);
      if (!policy.valid) {
        resetErrors.push(...policy.errors);
        if (!resetFieldErrors.NewPassword) {
          resetFieldErrors.NewPassword = policy.errors[0];
        }
      }
    }

    if (resetErrors.length > 0 || Object.keys(resetFieldErrors).length > 0) {
      return res.status(400).render('students/edit', {
        title: 'إدارة وتعديل بيانات المستخدم',
        student,
        roleOptions,
        gradeOptions,
        roleLabel: getRoleArabicLabel(student.role?.name),
        avatarUrl: buildAvatarUrl(student.id, student.profilePicture),
        fieldErrors: {} as Record<string, string>,
        formError: null as string | null,
        resetErrors,
        resetFieldErrors,
      });
    }

    const hashed = hashPassword(newPassword);
    await repo.updateUserPassword(id, hashed);

    setFlash(req, {
      alertType: 'success',
      alertMessage: `تمت إعادة تعيين كلمة المرور لحساب (${student.fullName}) بنجاح.`,
    });
    res.redirect(`/Students/Edit/${id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:id/Avatar', handleAdminAvatarMulter, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return wantsJson(req)
        ? res.status(404).json({ ok: false, message: 'المستخدم غير موجود.' })
        : res.status(404).send('Not found');
    }

    const targetUser = await repo.getUserById(id);
    if (!targetUser) {
      return wantsJson(req)
        ? res.status(404).json({ ok: false, message: 'المستخدم غير موجود.' })
        : res.status(404).send('Not found');
    }

    const validation = validateAvatarUpload(req.file);
    if (!validation.ok) {
      if (wantsJson(req)) {
        return res.status(400).json({ ok: false, message: validation.message });
      }
      setFlash(req, { alertType: 'error', alertMessage: validation.message });
      return res.redirect(`/Students/Edit/${id}`);
    }

    let optimized;
    try {
      optimized = await optimizeUploadedImage(req.file!.buffer, {
        maxWidth: 512,
        maxHeight: 512,
        thumbWidth: 96,
        thumbHeight: 96,
        quality: 84,
        fallbackExt: validation.ext,
        fallbackMime: validation.mime,
      });
    } catch {
      const msg = 'تعذر معالجة الصورة المرفوعة.';
      if (wantsJson(req)) {
        return res.status(400).json({ ok: false, message: msg });
      }
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect(`/Students/Edit/${id}`);
    }

    fs.mkdirSync(PRIVATE_AVATARS_DIR, { recursive: true });
    const storedFilename = `u${id}_${crypto.randomUUID()}${optimized.mainExt}`;
    fs.writeFileSync(path.join(PRIVATE_AVATARS_DIR, storedFilename), optimized.mainBuffer);
    if (optimized.thumbBuffer) {
      fs.writeFileSync(
        path.join(PRIVATE_AVATARS_DIR, deriveThumbFilename(storedFilename)),
        optimized.thumbBuffer
      );
    }

    const { updated, previousFilename } = await repo.updateUserAvatar(id, storedFilename);
    if (!updated) {
      safeUnlinkOldAvatar(storedFilename, null);
      return res.status(404).send('Not found');
    }

    safeUnlinkOldAvatar(previousFilename, storedFilename);
    if (req.session.userId === id) {
      req.session.profilePicture = storedFilename;
    }

    const newAvatarUrl = buildAvatarUrl(id, storedFilename);
    if (wantsJson(req)) {
      return res.json({
        ok: true,
        message: 'تم تحديث الصورة الشخصية للمستخدم بنجاح.',
        avatarUrl: newAvatarUrl,
        optimizedBytes: optimized.optimizedSizeBytes,
        originalBytes: optimized.originalSizeBytes,
      });
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم تحديث الصورة الشخصية للمستخدم بنجاح.',
    });
    res.redirect(`/Students/Edit/${id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:id/Avatar/Delete', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');

    const { updated, previousFilename } = await repo.updateUserAvatar(id, null);
    if (!updated) return res.status(404).send('Not found');

    safeUnlinkOldAvatar(previousFilename, null);
    if (req.session.userId === id) {
      req.session.profilePicture = null;
    }

    if (wantsJson(req)) {
      return res.json({
        ok: true,
        message: 'تمت إزالة الصورة الشخصية للمستخدم.',
      });
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تمت إزالة الصورة الشخصية للمستخدم.',
    });
    res.redirect(`/Students/Edit/${id}`);
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Delete/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');
    const existing = await repo.getUserById(id);
    const ok = await repo.deleteUser(id);
    if (!ok) return res.status(404).send('Not found');
    if (existing?.profilePicture) {
      safeUnlinkOldAvatar(existing.profilePicture, null);
    }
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

    const [grade, students, subjects, availableYears] = await Promise.all([
      repo.getStudentGradeById(id),
      repo.getStudentsOnly(),
      repo.getAllSubjects(),
      repo.getDistinctGradeYears(),
    ]);
    if (!grade) return res.status(404).send('Not found');

    res.render('grades/editStudentGrade', {
      title: 'تعديل درجة',
      grade,
      students,
      subjects,
      availableYears,
      gradeOptions,
      formError: null as string | null,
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
    const round = Number(req.body.Round ?? 1);
    const year = resolveExplicitAcademicYear(req.body.YearSelect, req.body.YearCustom ?? req.body.Year);
    const isPublished = String(req.body.IsPublished ?? 'true') === 'true';

    if (!Number.isInteger(id) || id <= 0) return res.status(404).send('Not found');
    const existingGrade = await repo.getStudentGradeById(id);
    if (!existingGrade) return res.status(404).send('Not found');

    const renderEditError = async (msg: string) => {
      const [students, subjects, availableYears] = await Promise.all([
        repo.getStudentsOnly(),
        repo.getAllSubjects(),
        repo.getDistinctGradeYears(),
      ]);
      return res.status(400).render('grades/editStudentGrade', {
        title: 'تعديل درجة',
        grade: {
          ...existingGrade,
          studentId: Number.isInteger(studentId) && studentId > 0 ? studentId : existingGrade.studentId,
          subjectId: Number.isInteger(subjectId) && subjectId > 0 ? subjectId : existingGrade.subjectId,
          gradeId: Number(req.body.GradeId) > 0 ? Number(req.body.GradeId) : existingGrade.gradeId,
          score: Number.isFinite(score) ? score : existingGrade.score,
          round: round === 1 || round === 2 ? round : existingGrade.round,
          year: year ?? existingGrade.year,
          isPublished,
        },
        students,
        subjects,
        availableYears,
        gradeOptions,
        formError: msg,
      });
    };

    if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(subjectId) || subjectId <= 0) {
      return renderEditError('يرجى اختيار الطالب والمادة بشكل صحيح.');
    }

    if (round !== 1 && round !== 2) {
      return renderEditError('يرجى اختيار الدور الدراسي الصحيح (1 للأول أو 2 للثاني).');
    }

    if (year === null) {
      return renderEditError('يرجى تحديد السنة الدراسية صراحةً.');
    }

    const requestedGradeId = Number(req.body.GradeId ?? 0);
    const [student, subject] = await Promise.all([
      repo.getUserById(studentId),
      repo.getSubjectById(subjectId),
    ]);

    const targetGradeId =
      Number.isInteger(requestedGradeId) && requestedGradeId > 0
        ? requestedGradeId
        : studentId === existingGrade.studentId && existingGrade.gradeId > 0
          ? existingGrade.gradeId
          : student?.gradeId ?? 0;

    if (!student || !targetGradeId || targetGradeId <= 0) {
      return renderEditError('الطالب المحدد غير موجود أو ليس له فرقة دراسية.');
    }

    if (!subject) {
      return renderEditError('المادة الدراسية المحددة غير موجودة.');
    }

    if (subject.gradeId !== targetGradeId) {
      return renderEditError(
        `المادة (${subject.name}) لا تنتمي إلى الفرقة التاريخية المحددة للسجل.`
      );
    }

    if (!Number.isFinite(score) || score < 0 || score > subject.maxScore) {
      return renderEditError(`يجب أن تكون الدرجة بين 0 و ${subject.maxScore}.`);
    }

    const hasDup = await repo.findExistingGradeConflict({
      studentId,
      subjectId,
      gradeId: targetGradeId,
      year,
      round,
      excludeId: id,
    });
    if (hasDup) {
      return renderEditError(
        `يوجد سجل آخر مطابق لنفس الطالب والمادة والفرقة والسنة (${formatAcademicYearLabel(year)}) والدور (${round === 2 ? 'الثاني' : 'الأول'}).`
      );
    }

    const ok = await repo.updateStudentGrade(id, {
      studentId,
      subjectId,
      gradeId: targetGradeId,
      score,
      round,
      year,
      isPublished,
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
router.get(['/Books', '/Books/Index'], async (req, res, next) => {
  try {
    const search = String(req.query.q ?? '').trim();
    const gradeIdRaw = Number(req.query.gradeId ?? 0);
    const gradeId = Number.isInteger(gradeIdRaw) && gradeIdRaw > 0 ? gradeIdRaw : null;
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [paged, grades] = await Promise.all([
      repo.getBooksPaged({ search, gradeId, page, pageSize }),
      repo.getAllGrades(),
    ]);

    res.render('books/index', {
      title: 'إدارة الكتب',
      books: paged.items,
      grades,
      filters: { q: search, gradeId: gradeId ? String(gradeId) : '' },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Books',
      paginationQuery: {
        q: search || null,
        gradeId: gradeId ?? null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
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
router.get(['/Subjects', '/Subjects/Index'], async (req, res, next) => {
  try {
    const search = String(req.query.q ?? '').trim();
    const gradeIdRaw = Number(req.query.gradeId ?? 0);
    const gradeId = Number.isInteger(gradeIdRaw) && gradeIdRaw > 0 ? gradeIdRaw : null;
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [paged, grades] = await Promise.all([
      repo.getSubjectsPaged({ search, gradeId, page, pageSize }),
      repo.getAllGrades(),
    ]);
    res.render('subjects/index', {
      title: 'إدارة المواد',
      subjects: paged.items,
      grades,
      filters: { q: search, gradeId: gradeId ? String(gradeId) : '' },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Subjects',
      paginationQuery: {
        q: search || null,
        gradeId: gradeId ?? null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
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
router.get(['/Import', '/Import/Index'], async (_req, res, next) => {
  try {
    const availableYears = await repo.getDistinctGradeYears();
    res.render('import/index', {
      title: 'استيراد الدرجات',
      availableYears,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Import/ImportGrades', uploadExcel.single('file'), async (req, res) => {
  try {
    const file = req.file;
    const round = Number(req.body.round);
    const year = resolveExplicitAcademicYear(req.body.YearSelect, req.body.YearCustom ?? req.body.year);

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

    if (year === null) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'يرجى تحديد السنة الدراسية صراحةً قبل استيراد الملف.',
      });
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
      if (scoreText === '' || Number.isNaN(parsedScore)) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: الدرجة (${scoreText || 'فارغة'}) غير صالحة.`,
          isConflict: false,
        });
        continue;
      }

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
          message: `الصف ${excelRowNum}: الطالب (${student.fullName}) ليس له فرقة دراسية (GradeId).`,
          isConflict: false,
        });
        continue;
      }

      const subject = await repo.findSubjectByGradeAndName(student.gradeId, subjectName);
      if (!subject) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: المادة (${subjectName}) غير موجودة أو لا تنتمي إلى فرقة الطالب رقم (${student.gradeId}).`,
          isConflict: false,
        });
        continue;
      }

      if (parsedScore > subject.maxScore || parsedScore < 0) {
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

      // Check existing record ONLY in the selected round (same-round upsert, other round untouched)
      const existingSameRound = await repo.findExistingGradeRecord({
        studentId: student.id,
        subjectId: subject.id,
        gradeId: student.gradeId,
        year,
        round,
      });

      seenKeys.add(dupKey);
      validRows.push({
        row: excelRowNum,
        studentCode,
        studentName: student.fullName,
        subjectName: subject.name,
        score: parsedScore,
        studentId: student.id,
        subjectId: subject.id,
        gradeId: student.gradeId,
        action: existingSameRound ? 'update' : 'insert',
        existingId: existingSameRound?.id,
        oldScore: existingSameRound?.score,
      });
    }

    const hasFileConflicts = errors.some((e) => e.isConflict);
    const preview: ImportPreview = {
      round,
      year,
      validRows,
      errors,
      hasConflicts: hasFileConflicts,
      canImport: !hasFileConflicts && errors.length === 0 && validRows.length > 0,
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
        alertMessage: 'لا يمكن الاستيراد بسبب وجود أخطاء أو تضادات أو عدم وجود سجلات صالحة.',
      });
      return res.redirect('/Import/Index');
    }

    const { insertedCount, updatedCount } = await repo.bulkImportGrades(
      preview.validRows.map((row) => ({
        studentId: row.studentId,
        subjectId: row.subjectId,
        gradeId: row.gradeId,
        score: row.score,
        action: row.action,
        existingId: row.existingId,
      })),
      preview.year,
      preview.round
    );

    if (req.session.tempData) {
      delete req.session.tempData.importPreview;
    }

    const roundLabel = preview.round === 2 ? 'الدور الثاني' : 'الدور الأول';
    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم حفظ نتائج ${roundLabel} للسنة (${formatAcademicYearLabel(preview.year)}) بنجاح: إضافة ${insertedCount} وتحديث ${updatedCount}.`,
    });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

export default router;

import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {
  detectFileFormatByMagicBytes,
  formatFileSizeArabic,
  toAsciiDigits,
} from '../admissionHelper.js';
import {
  buildStudentYearHistory,
  classifySecondRoundResult,
  computeAllStudentsAcademicSummaries,
  formatAcademicYearLabel,
  resolveExplicitAcademicYear,
} from '../gradesHelper.js';
import {
  buildGradesTemplateWorkbookBuffer,
  extractGradesWorkbookRows,
  resolveTemplateAcademicYearCell,
  resolveTemplateExamRoundCell,
} from '../gradesImportHelper.js';
import { deriveThumbFilename, optimizeUploadedImage } from '../imageService.js';
import { authorizeRoles, setFlash } from '../middleware/auth.js';
import { verifyCsrfAfterMulter } from '../middleware/security.js';
import {
  buildPaginationQuery,
  getPaginationWindow,
  parsePaginationParams,
} from '../paginationHelper.js';
import { hashPassword } from '../password.js';
import { normalizeSearchText } from '../searchHelper.js';
import {
  MAX_AVATAR_FILE_BYTES,
  PRIVATE_AVATARS_DIR,
  buildAvatarUrl,
  getRoleArabicLabel,
  resolveLegacyAvatarPath,
  resolvePrivateAvatarPath,
  validateAvatarUpload,
  validateIdentityPasswordPolicy,
} from '../profileHelper.js';
import {
  evaluateStudentPromotion,
  evaluateStudentSubjectStatuses,
  formatExamRoundLabel,
  formatLevelName,
  formatPromotionDecisionLabel,
  hydrateAttempt,
  type ExamRoundType,
} from '../promotionHelper.js';
import { repo } from '../repo.js';
import { decodeOpaqueId, encodeOpaqueId } from '../security/tokens.js';
import { ImportError, ImportPreview, ImportRow } from '../store.js';
import {
  AcademicStatus,
  CONFIGURABLE_ADMISSION_FIELD_LABELS,
  DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG,
  PRIVATE_STUDENT_ADMISSIONS_DIR,
  STUDENT_ADMISSION_IMAGES_DIR,
  STUDENT_DOC_CATEGORIES,
  StudentAdmissionDocument,
  StudentAdmissionRequiredConfig,
  StudentDocCategory,
  StudentImportPreview,
  buildStudentImportTemplateBuffer,
  emptyStudentAdmissionValues,
  formatAcademicStatusArabic,
  formatGraduationSummaryYear,
  getAcademicStatusMeta,
  isValidXlsxMagicBytes,
  normalizeAcademicStatusInput,
  normalizeDateInput,
  parseAndValidateStudentExcel,
  resolveLegacyStudentDocPath,
  resolvePrivateStudentDocPath,
  validateStudentAdmissionFields,
  validateStudentDocUpload,
} from '../studentLifecycleHelper.js';

const router = Router();

export const PRIVATE_BOOKS_DIR = path.join(process.cwd(), 'private_uploads', 'books');
fs.mkdirSync(PRIVATE_BOOKS_DIR, { recursive: true });

export function resolvePrivateBookPath(storedFilename: string): string | null {
  const safeName = String(storedFilename ?? '').trim();
  if (!safeName || !/^[a-zA-Z0-9._-]+\.pdf$/i.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(PRIVATE_BOOKS_DIR);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

const uploadBook = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});
const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

const uploadUserAvatar = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AVATAR_FILE_BYTES + 1024, files: 1 },
});

const uploadStudentAdmissionDocs = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
}).fields([
  { name: 'docRecommendationLetter', maxCount: 1 },
  { name: 'docNationalIdImage', maxCount: 1 },
  { name: 'docPersonalPhoto', maxCount: 1 },
  { name: 'docQualificationCertificate', maxCount: 1 },
  { name: 'docExtraAttachments', maxCount: 5 },
]);

const uploadStudentExcel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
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
      const validId = decodeOpaqueId('student', req.params.token);
      return res.redirect(
        validId ? `/Students/Edit/${encodeOpaqueId('student', validId)}` : '/Students'
      );
    }
    next();
  });
}

function handleStudentAdmissionMulter(req: Request, res: Response, next: NextFunction) {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  uploadStudentAdmissionDocs(req, res, (err: any) => {
    if (err) {
      const msg =
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'أحد المستندات المرفوعة يتجاوز الحد الأقصى المسموح به (5 ميجابايت).'
          : 'حدث خطأ أثناء معالجة المستندات المرفوعة.';
      setFlash(req, { alertType: 'error', alertMessage: msg });
      const rawToken = req.params.token || req.body?.Id;
      const validId = decodeOpaqueId('student', rawToken);
      return res.redirect(
        validId ? `/Students/Edit/${encodeOpaqueId('student', validId)}` : '/Students/Create'
      );
    }
    next();
  });
}

function handleBookMulter(req: Request, res: Response, next: NextFunction) {
  uploadBook.single('file')(req, res, (err: any) => {
    if (err) {
      const msg =
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'حجم ملف الكتاب يتجاوز الحد الأقصى المسموح به (25 ميجابايت).'
          : 'حدث خطأ أثناء رفع ملف الكتاب.';
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect('/Admin/UploadBook');
    }
    next();
  });
}

function handleGradesExcelMulter(req: Request, res: Response, next: NextFunction) {
  uploadExcel.single('file')(req, res, (err: any) => {
    if (err) {
      const msg =
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'حجم ملف Excel يتجاوز الحد الأقصى المسموح به (15 ميجابايت).'
          : 'حدث خطأ أثناء رفع ملف Excel.';
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect('/Import/Index');
    }
    next();
  });
}

function handleStudentExcelMulter(req: Request, res: Response, next: NextFunction) {
  uploadStudentExcel.single('file')(req, res, (err: any) => {
    if (err) {
      const msg =
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'حجم ملف Excel يتجاوز الحد الأقصى المسموح به (10 ميجابايت).'
          : 'حدث خطأ أثناء رفع ملف Excel.';
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect('/Students/Import');
    }
    next();
  });
}

function extractAndValidateStudentDocs(req: Request): {
  validatedFiles: Array<{
    category: StudentDocCategory;
    label: string;
    file: Express.Multer.File;
    ext: string;
    mime: string;
  }>;
  docErrors: Record<string, string>;
} {
  const filesMap = (req.files && typeof req.files === 'object' ? req.files : {}) as Record<
    string,
    Express.Multer.File[]
  >;
  const validatedFiles: Array<{
    category: StudentDocCategory;
    label: string;
    file: Express.Multer.File;
    ext: string;
    mime: string;
  }> = [];
  const docErrors: Record<string, string> = {};

  for (const cat of STUDENT_DOC_CATEGORIES) {
    const arr = filesMap[cat.inputName] ?? [];
    for (const file of arr) {
      const check = validateStudentDocUpload(cat.key, file);
      if (!check.ok) {
        docErrors[`doc_${cat.key}`] = check.message;
      } else {
        validatedFiles.push({
          category: cat.key,
          label: cat.label,
          file,
          ext: check.ext,
          mime: check.mime,
        });
      }
    }
  }
  return { validatedFiles, docErrors };
}

async function persistValidatedStudentDocs(
  studentKey: string | number,
  validatedFiles: Array<{
    category: StudentDocCategory;
    label: string;
    file: Express.Multer.File;
    ext: string;
    mime: string;
  }>
): Promise<StudentAdmissionDocument[]> {
  if (validatedFiles.length === 0) return [];
  fs.mkdirSync(PRIVATE_STUDENT_ADMISSIONS_DIR, { recursive: true });
  fs.mkdirSync(STUDENT_ADMISSION_IMAGES_DIR, { recursive: true });
  const nowIso = new Date().toISOString();
  const saved: StudentAdmissionDocument[] = [];
  for (const item of validatedFiles) {
    let fileBuffer = item.file.buffer;
    let finalExt = item.ext;
    let finalMime = item.mime;

    if (item.ext !== '.pdf') {
      const isPhoto = item.category === 'personalPhoto';
      const optimized = await optimizeUploadedImage(item.file.buffer, {
        maxWidth: isPhoto ? 800 : 1600,
        maxHeight: isPhoto ? 800 : 1600,
        quality: 84,
        fallbackExt: item.ext,
        fallbackMime: item.mime,
      });
      fileBuffer = optimized.mainBuffer;
      finalExt = optimized.mainExt;
      finalMime = optimized.mainMime;
    }

    const docId = crypto.randomUUID();
    const storedFilename = `stu_${studentKey}_${docId}${finalExt}`;
    const targetPath = resolvePrivateStudentDocPath(storedFilename);
    if (!targetPath) {
      throw new Error('Failed to resolve safe storage path for student document.');
    }
    fs.writeFileSync(targetPath, fileBuffer);
    saved.push({
      id: docId,
      category: item.category,
      label: item.label,
      storedFilename,
      originalFilename: path.basename(item.file.originalname || `document${finalExt}`),
      mimeType: finalMime,
      sizeBytes: fileBuffer.length,
      uploadedAt: nowIso,
    });
  }
  return saved;
}

function cleanupStoredStudentDocs(docs: StudentAdmissionDocument[]) {
  for (const d of docs) {
    for (const absPath of [
      resolvePrivateStudentDocPath(d.storedFilename),
      resolveLegacyStudentDocPath(d.storedFilename),
    ]) {
      if (absPath && fs.existsSync(absPath)) {
        try {
          fs.unlinkSync(absPath);
        } catch {
          // ignore cleanup error
        }
      }
    }
  }
}

function safeReturnTo(raw: unknown, fallback: string): string {
  const s = String(raw ?? '').trim();
  if (s.startsWith('/') && !s.startsWith('//') && !s.includes('\\')) {
    return s;
  }
  return fallback;
}

function safeUnlinkOldAvatar(previousFilename: string | null, newFilename: string | null) {
  if (!previousFilename || previousFilename === newFilename) return;
  const thumbName = deriveThumbFilename(previousFilename);
  for (const target of [
    resolvePrivateAvatarPath(previousFilename),
    resolveLegacyAvatarPath(previousFilename),
    resolvePrivateAvatarPath(thumbName),
    resolveLegacyAvatarPath(thumbName),
  ]) {
    if (target && fs.existsSync(target)) {
      try {
        fs.unlinkSync(target);
      } catch {
        // ignore cleanup failures
      }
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

    await repo.createStudentGrade(
      {
        studentId,
        subjectId,
        gradeId: effectiveGradeId,
        score,
        round,
        year,
        isPublished,
      },
      { userId: req.session.userId ?? null, name: req.session.fullName || 'الإدارة' }
    );

    setFlash(req, { alertType: 'success', alertMessage: 'تمت إضافة الدرجة بنجاح.' });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

function parseAdminGradesFilters(query: Record<string, unknown>): {
  invalidStudentParam: boolean;
  viewMode: 'all' | 'byLevel' | 'student';
  search: string;
  studentId: number | null;
  studentToken: string;
  gradeId: number | null;
  subjectId: number | null;
  year: number | null;
  round: 1 | 2 | null;
  published: 'all' | 'published' | 'pending';
  scoreBand: 'all' | 'passed' | 'failed';
} {
  const viewModeRaw = String(query.viewMode ?? 'all').trim();
  const viewMode = (['all', 'byLevel', 'student'].includes(viewModeRaw)
    ? viewModeRaw
    : 'all') as 'all' | 'byLevel' | 'student';
  const search = String(query.q ?? '').trim();
  const hasRawStudentId = query.studentId !== undefined && String(query.studentId).trim() !== '';
  const rawStudentToken =
    query.studentToken !== undefined && query.studentToken !== null
      ? String(query.studentToken).trim()
      : '';
  let invalidStudentParam = hasRawStudentId;
  let studentId: number | null = null;
  if (!invalidStudentParam && rawStudentToken !== '') {
    const decoded = decodeOpaqueId('student', rawStudentToken);
    if (!decoded) {
      invalidStudentParam = true;
    } else {
      studentId = decoded;
    }
  }
  const studentToken = studentId ? encodeOpaqueId('student', studentId) : '';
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
    invalidStudentParam,
    viewMode,
    search,
    studentId,
    studentToken,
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
    if (f.invalidStudentParam) {
      return res.status(400).send('Invalid student filter parameter');
    }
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
      studentToken: f.studentToken || null,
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
        studentToken: f.studentToken,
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
        studentToken: f.studentToken || null,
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
    if (f.invalidStudentParam) {
      return res.status(400).send('Invalid student filter parameter');
    }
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

router.post('/Admin/UploadBook', handleBookMulter, verifyCsrfAfterMulter, async (req, res, next) => {
  try {
    const title = String(req.body.title ?? '').trim();
    const gradeId = Number(req.body.gradeId ?? 1) || 1;
    let subjectId = Number(req.body.subjectId ?? 0) || 0;

    if (!req.file || !req.file.buffer || req.file.size <= 0 || !title) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى إدخال اسم الكتاب واختيار ملف PDF.' });
      return res.redirect('/Admin/UploadBook');
    }

    if (!req.file.originalname.toLowerCase().endsWith('.pdf')) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى اختيار ملف PDF فقط.' });
      return res.redirect('/Admin/UploadBook');
    }

    const detected = detectFileFormatByMagicBytes(req.file.buffer);
    if (!detected || detected.ext !== '.pdf') {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'محتوى الملف المرفوع لا يطابق ملف PDF صالح.',
      });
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

    fs.mkdirSync(PRIVATE_BOOKS_DIR, { recursive: true });
    const storedFilename = `book_${crypto.randomUUID()}.pdf`;
    const destPath = resolvePrivateBookPath(storedFilename);
    if (!destPath) {
      throw new Error('Failed to resolve private book storage path.');
    }
    fs.writeFileSync(destPath, req.file.buffer);

    await repo.createBook({
      title,
      filePath: `/private-books/${storedFilename}`,
      gradeId,
      subjectId,
    });

    setFlash(req, { alertType: 'success', alertMessage: 'تم رفع الكتاب بنجاح.' });
    res.redirect('/Books');
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/EditStudentGrade/:token', (req, res) => {
  const id = decodeOpaqueId('grade', req.params.token);
  if (!id) return res.status(404).send('Not found');
  res.redirect(`/Grades/EditStudentGrade/${encodeOpaqueId('grade', id)}`);
});

router.get('/Admin/Delete/:token', (_req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).send('يجب استخدام طلب POST لحذف الدرجات.');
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
    const statusRaw = String(req.query.status ?? 'active_only').trim();
    const statusFilter = (
      ['active_only', 'Active', 'Graduate', 'Withdrawn', 'all'].includes(statusRaw)
        ? statusRaw
        : 'active_only'
    ) as 'active_only' | 'Active' | 'Graduate' | 'Withdrawn' | 'all';
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [paged, dashStats, requiredConfig] = await Promise.all([
      repo.getUsersPaged({
        search,
        gradeId,
        roleId,
        academicStatus: statusFilter,
        page,
        pageSize,
      }),
      repo.getAdminDashboardStats(),
      repo.getStudentAdmissionRequiredConfig(),
    ]);

    res.render('students/index', {
      title: 'إدارة الطلاب',
      students: paged.items,
      graduatesCount: dashStats.graduatesCount,
      requiredConfig,
      configurableFieldLabels: CONFIGURABLE_ADMISSION_FIELD_LABELS,
      getAcademicStatusMeta,
      gradeOptions,
      roleOptions,
      filters: {
        q: search,
        gradeId: gradeId ? String(gradeId) : '',
        roleId: roleId ? String(roleId) : '',
        status: statusFilter,
      },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Students',
      paginationQuery: {
        q: search || null,
        gradeId: gradeId ?? null,
        roleId: roleId ?? null,
        status: statusFilter !== 'active_only' ? statusFilter : null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Students/AdmissionConfig', async (req, res, next) => {
  try {
    const cfg: Partial<StudentAdmissionRequiredConfig> = {};
    for (const item of CONFIGURABLE_ADMISSION_FIELD_LABELS) {
      const val = String(req.body[item.key] ?? '').toLowerCase();
      cfg[item.key] = val === 'true' || val === 'on' || val === '1';
    }
    await repo.saveStudentAdmissionRequiredConfig(cfg);
    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم تحديث إعدادات الحقول الإلزامية لبيانات طلب الالتحاق بنجاح.',
    });
    res.redirect(safeReturnTo(req.body.returnTo, '/Students/Create'));
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Import', async (req, res, next) => {
  try {
    const requiredConfig = await repo.getStudentAdmissionRequiredConfig();
    const summaryJson = req.session.tempData?.studentImportSummary;
    let importSummary: { insertedCount: number; rejectedCount: number; duplicateCount: number; fileName: string } | null = null;
    if (summaryJson) {
      try {
        importSummary = JSON.parse(summaryJson);
      } catch {
        importSummary = null;
      }
      if (req.session.tempData) {
        delete req.session.tempData.studentImportSummary;
      }
    }
    res.render('students/import', {
      title: 'استيراد بيانات الطلاب من Excel',
      requiredConfig,
      configurableFieldLabels: CONFIGURABLE_ADMISSION_FIELD_LABELS,
      importSummary,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Import/Template', async (_req, res, next) => {
  try {
    const buf = await buildStudentImportTemplateBuffer();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="students-admission-template.xlsx"'
    );
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/Import/Upload', handleStudentExcelMulter, verifyCsrfAfterMulter, async (req, res, next) => {
  try {
    const file = req.file;
    if (!file || file.size === 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى اختيار ملف Excel (.xlsx) للرفع.' });
      return res.redirect('/Students/Import');
    }
    if (!file.originalname.toLowerCase().endsWith('.xlsx')) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى رفع ملف Excel بصيغة .xlsx فقط.' });
      return res.redirect('/Students/Import');
    }

    const defaultPassword = String(req.body.DefaultPassword ?? '');
    const [requiredConfig, existingSets] = await Promise.all([
      repo.getStudentAdmissionRequiredConfig(),
      repo.getExistingStudentIdentifierSets(),
    ]);

    const parsed = await parseAndValidateStudentExcel({
      buffer: file.buffer,
      fileName: file.originalname,
      requiredConfig,
      defaultPassword,
      existingCodes: existingSets.codes,
      existingNationalIds: existingSets.nationalIds,
      existingEmails: existingSets.emails,
      existingApplicationNumbers: existingSets.applicationNumbers,
    });

    if (!parsed.ok) {
      setFlash(req, { alertType: 'error', alertMessage: parsed.message });
      return res.redirect('/Students/Import');
    }

    req.session.tempData = {
      ...(req.session.tempData ?? {}),
      studentImportPreview: JSON.stringify(parsed.preview),
    };

    return res.render('students/importPreview', {
      title: 'معاينة استيراد الطلاب',
      preview: parsed.preview,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Import/Preview', (req, res) => {
  const json = req.session.tempData?.studentImportPreview;
  if (!json) {
    setFlash(req, { alertType: 'error', alertMessage: 'لا توجد بيانات استيراد طلاب للمعاينة حالياً.' });
    return res.redirect('/Students/Import');
  }
  const preview = JSON.parse(json) as StudentImportPreview;
  res.render('students/importPreview', {
    title: 'معاينة استيراد الطلاب',
    preview,
  });
});

router.post('/Students/Import/Confirm', async (req, res) => {
  try {
    const json = req.session.tempData?.studentImportPreview;
    if (!json) {
      setFlash(req, { alertType: 'error', alertMessage: 'انتهت جلسة المعاينة؛ يرجى رفع الملف مرة أخرى.' });
      return res.redirect('/Students/Import');
    }
    const preview = JSON.parse(json) as StudentImportPreview;
    if (!preview || !preview.canImport) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'لا يمكن تأكيد الاستيراد لوجود صفوف مرفوضة أو مكررة. يرجى تصحيح الملف وإعادة الرفع.',
      });
      return res.redirect('/Students/Import/Preview');
    }

    const { insertedCount } = await repo.bulkImportStudentsWithAdmissions(preview.validRows);
    if (req.session.tempData) {
      delete req.session.tempData.studentImportPreview;
      req.session.tempData.studentImportSummary = JSON.stringify({
        insertedCount,
        rejectedCount: preview.rejectedRows.length,
        duplicateCount: preview.duplicateRows.length,
        fileName: preview.fileName,
      });
    }
    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم استيراد ${insertedCount} طالب بنجاح وتشفير كلمات المرور وحفظ بيانات طلبات الالتحاق.`,
    });
    return res.redirect('/Students/Import');
  } catch (err: any) {
    console.error('Student import confirm error:', err);
    setFlash(req, {
      alertType: 'error',
      alertMessage: 'تعذر إتمام عملية استيراد الطلاب. يرجى التحقق من البيانات والمحاولة مرة أخرى.',
    });
    return res.redirect('/Students/Import');
  }
});

router.get('/Students/Create', async (req, res, next) => {
  try {
    if (req.query.admissionId !== undefined && String(req.query.admissionId).trim() !== '') {
      return res.status(404).send('Not found');
    }
    const rawAdmToken = String(req.query.admissionToken ?? '').trim();
    const admissionId = rawAdmToken ? decodeOpaqueId('admission', rawAdmToken) : null;
    if (rawAdmToken && !admissionId) {
      return res.status(404).send('Not found');
    }
    const requiredConfig = await repo.getStudentAdmissionRequiredConfig();
    let admissionRef: { id: number; requestCode: string; fullName: string } | null = null;
    let prefillName = '';
    const admission = emptyStudentAdmissionValues();

    if (admissionId) {
      const adm = await repo.getAdmissionRequestById(admissionId);
      if (adm && adm.status === 'Accepted') {
        admissionRef = { id: adm.id, requestCode: adm.requestCode, fullName: adm.fullName };
        prefillName = adm.fullName;
        admission.applicationNumber = adm.requestCode;
        admission.applicationDate = adm.submittedAt ? adm.submittedAt.slice(0, 10) : '';
        admission.dateOfBirth = adm.dateOfBirth || '';
        admission.mobileNumber = adm.phone || '';
        admission.previousQualification = adm.qualification || '';
        admission.churchName = adm.church || '';
        admission.diocese = adm.diocese || '';
        admission.confessionFather = adm.confessionFather || '';
        admission.admissionNotes = adm.adminNote || '';
        admission.admissionStatus = adm.status;
      }
    }

    res.render('students/create', {
      title: 'إضافة طالب',
      student: {
        fullName: prefillName,
        code: '',
        nationalId: '',
        email: '',
        roleId: 3,
        gradeId: 1,
        academicStatus: 'Active',
      },
      admission,
      requiredConfig,
      configurableFieldLabels: CONFIGURABLE_ADMISSION_FIELD_LABELS,
      docCategories: STUDENT_DOC_CATEGORIES,
      roleOptions,
      gradeOptions,
      fieldErrors: {} as Record<string, string>,
      formError: null as string | null,
      admissionRef,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Students/Create', handleStudentAdmissionMulter, verifyCsrfAfterMulter, async (req, res, next) => {
  let savedDocs: StudentAdmissionDocument[] = [];
  try {
    const fullName = String(req.body.FullName ?? '').trim().replace(/\s+/g, ' ');
    const code = toAsciiDigits(String(req.body.Code ?? '')).trim();
    const nationalId = toAsciiDigits(String(req.body.NationalId ?? '')).replace(/\s+/g, '');
    const email = String(req.body.Email ?? '').trim().toLowerCase();
    const password = String(req.body.PasswordHash ?? '');
    const roleId = Number(req.body.RoleId ?? 3);
    const gradeIdRaw = Number(req.body.GradeId ?? 1);
    const gradeId = roleId === 3 ? (Number.isInteger(gradeIdRaw) && gradeIdRaw >= 1 && gradeIdRaw <= 4 ? gradeIdRaw : 1) : null;
    const academicStatusNorm = normalizeAcademicStatusInput(req.body.AcademicStatus ?? 'Active');
    const rawAdmReqToken = String(req.body.AdmissionRequestToken ?? '').trim();
    const admissionId = rawAdmReqToken ? decodeOpaqueId('admission', rawAdmReqToken) ?? 0 : 0;

    const requiredConfig = await repo.getStudentAdmissionRequiredConfig();
    const effectiveConfig =
      roleId === 3 ? requiredConfig : DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG;
    const admValidation = validateStudentAdmissionFields(req.body, effectiveConfig);
    const { validatedFiles, docErrors } = extractAndValidateStudentDocs(req);

    const fieldErrors: Record<string, string> = {
      ...admValidation.fieldErrors,
      ...docErrors,
    };
    if (!fullName) fieldErrors.FullName = 'الاسم الكامل مطلوب';
    if (!code) fieldErrors.Code = 'الكود مطلوب';
    if (!nationalId) {
      fieldErrors.NationalId = 'الرقم القومي مطلوب';
    } else if (!/^\d{10,14}$/.test(nationalId)) {
      fieldErrors.NationalId = 'الرقم القومي يجب أن يتكون من أرقام صحيحة (10 إلى 14 رقماً).';
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fieldErrors.Email = 'يرجى إدخال بريد إلكتروني صحيح';
    }
    if (!password) {
      fieldErrors.PasswordHash = 'كلمة المرور مطلوبة';
    } else {
      const policy = validateIdentityPasswordPolicy(password);
      if (!policy.valid) {
        fieldErrors.PasswordHash = policy.errors[0];
      }
    }
    if (!academicStatusNorm) {
      fieldErrors.AcademicStatus = 'حالة الطالب الأكاديمية غير صالحة.';
    } else if (academicStatusNorm === 'Graduate') {
      fieldErrors.AcademicStatus = 'لا يمكن إنشاء حساب طالب جديد بحالة "خريج" مباشرة بدون استيفاء التخرج.';
    }

    if (email || code || nationalId || admValidation.values.applicationNumber) {
      const conflicts = await repo.checkUserConflicts({
        email,
        code,
        nationalId,
        applicationNumber: admValidation.values.applicationNumber,
      });
      if (email && conflicts.emailExists) {
        fieldErrors.Email = 'البريد الإلكتروني مستخدم بالفعل';
      }
      if (code && conflicts.codeExists) {
        fieldErrors.Code = 'الكود مستخدم بالفعل';
      }
      if (nationalId && conflicts.nationalIdExists) {
        fieldErrors.NationalId = 'الرقم القومي مسجل بالفعل لطالب آخر';
      }
      if (admValidation.values.applicationNumber && conflicts.applicationNumberExists) {
        fieldErrors.ApplicationNumber = 'رقم طلب الالتحاق مستخدم بالفعل لطالب آخر';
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
      return res.status(400).render('students/create', {
        title: 'إضافة طالب',
        student: {
          fullName,
          code,
          nationalId,
          email,
          roleId,
          gradeId: gradeId ?? 1,
          academicStatus: academicStatusNorm ?? 'Active',
        },
        admission: admValidation.values,
        requiredConfig,
        configurableFieldLabels: CONFIGURABLE_ADMISSION_FIELD_LABELS,
        docCategories: STUDENT_DOC_CATEGORIES,
        roleOptions,
        gradeOptions,
        fieldErrors,
        formError: 'يرجى مراجعة الحقول الموضحة أدناه قبل الحفظ.',
        admissionRef,
      });
    }

    savedDocs = await persistValidatedStudentDocs(code || 'new', validatedFiles);

    const newUserId = await repo.createUserWithAdmission({
      user: {
        fullName,
        code,
        nationalId,
        email,
        password,
        roleId,
        gradeId,
        academicStatus: academicStatusNorm ?? 'Active',
      },
      admission: roleId === 3 ? admValidation.values : null,
      sourceAdmissionRequestId: admissionRef?.id ?? null,
      documents: savedDocs,
    });

    if (admissionRef && newUserId > 0) {
      await repo.markAdmissionStudentCreated(
        admissionRef.id,
        newUserId,
        req.session.fullName || 'إدارة الكلية'
      );
    }

    setFlash(req, { alertType: 'success', alertMessage: `تم تسجيل (${fullName}) وحفظ بيانات طلب الالتحاق بنجاح.` });
    res.redirect('/Students');
  } catch (err) {
    cleanupStoredStudentDocs(savedDocs);
    next(err);
  }
});

router.get('/Students/Edit/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const [detail, requiredConfig] = await Promise.all([
      repo.getStudentLifecycleDetail(id),
      repo.getStudentAdmissionRequiredConfig(),
    ]);
    if (!detail) return res.status(404).send('Not found');

    res.render('students/edit', {
      title: 'إدارة وتعديل بيانات المستخدم',
      student: detail.student,
      admission: detail.admissionProfile ?? emptyStudentAdmissionValues(),
      documents: detail.admissionProfile?.documents ?? [],
      auditLogs: detail.auditLogs,
      eligibility: detail.eligibility,
      overallStats: detail.overallStats,
      requiredConfig,
      docCategories: STUDENT_DOC_CATEGORIES,
      formatFileSizeArabic,
      academicStatusMeta: getAcademicStatusMeta(detail.student.academicStatus),
      formatAcademicYearLabel,
      formatGraduationSummaryYear,
      currentDefaultYear: new Date().getFullYear(),
      roleOptions,
      gradeOptions,
      roleLabel: getRoleArabicLabel(detail.student.role?.name),
      avatarUrl: buildAvatarUrl(detail.student.id, detail.student.profilePicture),
      fieldErrors: {} as Record<string, string>,
      formError: null as string | null,
      resetErrors: [] as string[],
      resetFieldErrors: {} as Record<string, string>,
    });
  } catch (err) {
    next(err);
  }
});

router.post(['/Students/Edit', '/Students/Edit/:token'], handleStudentAdmissionMulter, verifyCsrfAfterMulter, async (req, res, next) => {
  let savedDocs: StudentAdmissionDocument[] = [];
  try {
    const id = decodeOpaqueId('student', req.params.token ?? req.body.Id);
    if (!id) return res.status(404).send('Not found');

    const [detail, requiredConfig] = await Promise.all([
      repo.getStudentLifecycleDetail(id),
      repo.getStudentAdmissionRequiredConfig(),
    ]);
    if (!detail) return res.status(404).send('Not found');
    const existing = detail.student;

    const fullName = String(req.body.FullName ?? existing.fullName).trim().replace(/\s+/g, ' ');
    const code = toAsciiDigits(String(req.body.Code ?? existing.code)).trim();
    const email = String(req.body.Email ?? existing.email).trim().toLowerCase();
    const nationalId = toAsciiDigits(String(req.body.NationalId ?? existing.nationalId)).replace(/\s+/g, '');
    const roleId = Number(req.body.RoleId ?? existing.roleId);
    const gradeId =
      roleId === 3
        ? Number(req.body.GradeId ?? existing.gradeId ?? 1)
        : null;
    const requestedStatus = req.body.AcademicStatus
      ? normalizeAcademicStatusInput(req.body.AcademicStatus)
      : existing.academicStatus ?? 'Active';

    const effectiveConfig =
      roleId === 3 ? requiredConfig : DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG;
    const hasAdmissionInputs =
      req.body.ApplicationNumber !== undefined ||
      req.body.MobileNumber !== undefined ||
      req.body.ChurchName !== undefined ||
      req.body.AdmissionStatus !== undefined;
    const admValidation = hasAdmissionInputs
      ? validateStudentAdmissionFields(req.body, effectiveConfig)
      : {
          values: detail.admissionProfile
            ? {
                applicationNumber: detail.admissionProfile.applicationNumber,
                applicationDate: detail.admissionProfile.applicationDate,
                fullNameEnglish: detail.admissionProfile.fullNameEnglish,
                dateOfBirth: detail.admissionProfile.dateOfBirth,
                placeOfBirth: detail.admissionProfile.placeOfBirth,
                gender: detail.admissionProfile.gender,
                address: detail.admissionProfile.address,
                mobileNumber: detail.admissionProfile.mobileNumber,
                parentName: detail.admissionProfile.parentName,
                parentMobile: detail.admissionProfile.parentMobile,
                previousQualification: detail.admissionProfile.previousQualification,
                previousSchool: detail.admissionProfile.previousSchool,
                churchName: detail.admissionProfile.churchName,
                diocese: detail.admissionProfile.diocese,
                confessionFather: detail.admissionProfile.confessionFather,
                admissionNotes: detail.admissionProfile.admissionNotes,
                admissionStatus: detail.admissionProfile.admissionStatus,
              }
            : emptyStudentAdmissionValues(),
          fieldErrors: {} as Record<string, string>,
        };

    const { validatedFiles, docErrors } = extractAndValidateStudentDocs(req);

    const fieldErrors: Record<string, string> = {
      ...admValidation.fieldErrors,
      ...docErrors,
    };
    if (!fullName) fieldErrors.FullName = 'الاسم الكامل مطلوب';
    if (!code) fieldErrors.Code = 'الكود مطلوب';
    if (!nationalId) {
      fieldErrors.NationalId = 'الرقم القومي مطلوب';
    } else if (!/^\d{10,14}$/.test(nationalId)) {
      fieldErrors.NationalId = 'الرقم القومي يجب أن يتكون من أرقام صحيحة (10 إلى 14 رقماً).';
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fieldErrors.Email = 'يرجى إدخال بريد إلكتروني صحيح';
    }
    if (!requestedStatus) {
      fieldErrors.AcademicStatus = 'الحالة الأكاديمية غير صالحة.';
    } else if (existing.academicStatus !== 'Graduate' && requestedStatus === 'Graduate') {
      fieldErrors.AcademicStatus = 'لتحويل الطالب إلى خريج يجب استخدام زر "تخريج الطالب" بعد استيفاء الشروط الأكاديمية.';
    }

    if (email || code || nationalId || admValidation.values.applicationNumber) {
      const conflicts = await repo.checkUserConflicts({
        email,
        code,
        nationalId,
        applicationNumber: admValidation.values.applicationNumber,
        excludeUserId: id,
      });
      if (email && conflicts.emailExists) {
        fieldErrors.Email = 'البريد الإلكتروني مستخدم بالفعل لحساب آخر';
      }
      if (code && conflicts.codeExists) {
        fieldErrors.Code = 'الكود مستخدم بالفعل لحساب آخر';
      }
      if (nationalId && conflicts.nationalIdExists) {
        fieldErrors.NationalId = 'الرقم القومي مستخدم بالفعل لحساب آخر';
      }
      if (admValidation.values.applicationNumber && conflicts.applicationNumberExists) {
        fieldErrors.ApplicationNumber = 'رقم طلب الالتحاق مستخدم بالفعل لطالب آخر';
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
        admission: admValidation.values,
        documents: detail.admissionProfile?.documents ?? [],
        auditLogs: detail.auditLogs,
        eligibility: detail.eligibility,
        overallStats: detail.overallStats,
        requiredConfig,
        docCategories: STUDENT_DOC_CATEGORIES,
        formatFileSizeArabic,
        academicStatusMeta: getAcademicStatusMeta(existing.academicStatus),
        formatAcademicYearLabel,
        formatGraduationSummaryYear,
        currentDefaultYear: new Date().getFullYear(),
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

    savedDocs = await persistValidatedStudentDocs(id, validatedFiles);

    const ok = await repo.updateUserWithAdmission(id, {
      user: {
        fullName,
        code,
        email,
        nationalId,
        roleId,
        gradeId,
        academicStatus:
          existing.academicStatus === 'Graduate'
            ? 'Graduate'
            : (requestedStatus as AcademicStatus),
      },
      admission: roleId === 3 && (hasAdmissionInputs || savedDocs.length > 0) ? admValidation.values : null,
      addedDocuments: savedDocs,
    });

    if (!ok) {
      cleanupStoredStudentDocs(savedDocs);
      return res.status(404).send('Not found');
    }
    setFlash(req, { alertType: 'success', alertMessage: 'تم تحديث بيانات الطالب وطلب الالتحاق بنجاح.' });
    res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
  } catch (err) {
    cleanupStoredStudentDocs(savedDocs);
    next(err);
  }
});

router.get('/Students/:token/AdmissionDocuments/:docId', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    const docId = String(req.params.docId ?? '').trim();
    if (!id || !docId) {
      return res.status(404).send('Not found');
    }

    const profile = await repo.getStudentAdmissionProfile(id);
    const doc = profile?.documents.find((d) => d.id === docId);
    if (!doc) return res.status(404).send('Not found');

    const primaryPath = resolvePrivateStudentDocPath(doc.storedFilename);
    const legacyPath = resolveLegacyStudentDocPath(doc.storedFilename);
    const absPath =
      primaryPath && fs.existsSync(primaryPath)
        ? primaryPath
        : legacyPath && fs.existsSync(legacyPath)
          ? legacyPath
          : null;
    if (!absPath) {
      return res.status(404).send('File not found');
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.query.download === '1') {
      return res.download(absPath, doc.originalFilename);
    }
    res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(doc.originalFilename)}`
    );
    return res.sendFile(absPath);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:token/AdmissionDocuments/:docId/Delete', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    const docId = String(req.params.docId ?? '').trim();
    if (!id || !docId) {
      return res.status(404).send('Not found');
    }
    const { deleted, removedDoc } = await repo.deleteStudentAdmissionDocument(id, docId);
    if (!deleted) {
      setFlash(req, { alertType: 'error', alertMessage: 'المستند المطلوب غير موجود.' });
      return res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
    }
    if (removedDoc) {
      cleanupStoredStudentDocs([removedDoc]);
    }
    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف المستند بنجاح.' });
    res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:token/ResetPassword', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const [detail, requiredConfig] = await Promise.all([
      repo.getStudentLifecycleDetail(id),
      repo.getStudentAdmissionRequiredConfig(),
    ]);
    if (!detail) return res.status(404).send('Not found');
    const student = detail.student;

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
        admission: detail.admissionProfile ?? emptyStudentAdmissionValues(),
        documents: detail.admissionProfile?.documents ?? [],
        auditLogs: detail.auditLogs,
        eligibility: detail.eligibility,
        overallStats: detail.overallStats,
        requiredConfig,
        docCategories: STUDENT_DOC_CATEGORIES,
        formatFileSizeArabic,
        academicStatusMeta: getAcademicStatusMeta(student.academicStatus),
        formatAcademicYearLabel,
        formatGraduationSummaryYear,
        currentDefaultYear: new Date().getFullYear(),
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
    res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:token/Avatar', handleAdminAvatarMulter, verifyCsrfAfterMulter, async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) {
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
      return res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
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
      return res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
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
    res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
  } catch (err) {
    next(err);
  }
});

router.post('/Students/:token/Avatar/Delete', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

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
    res.redirect(`/Students/Edit/${encodeOpaqueId('student', id)}`);
  } catch (err) {
    next(err);
  }
});

router.get('/Students/Delete/:token', (_req, res) => {
  res.setHeader('Allow', 'POST');
  return res.status(405).send('يجب استخدام طلب POST لحذف الطالب.');
});

router.post('/Students/Delete/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');
    const existing = await repo.getUserById(id);
    const prof = await repo.getStudentAdmissionProfile(id);
    const ok = await repo.deleteUser(id);
    if (!ok) return res.status(404).send('Not found');
    if (existing?.profilePicture) {
      safeUnlinkOldAvatar(existing.profilePicture, null);
    }
    if (prof?.documents?.length) {
      cleanupStoredStudentDocs(prof.documents);
    }
    res.redirect('/Students');
  } catch (err) {
    next(err);
  }
});

// =========================
// GRADUATES (الخريجون) CONTROLLER
// =========================
router.get('/Admin/Graduates', async (req, res, next) => {
  try {
    const search = String(req.query.q ?? '').trim();
    const yearRaw = Number(req.query.year ?? 0);
    const graduationYear = Number.isInteger(yearRaw) && yearRaw > 2000 && yearRaw <= 2100 ? yearRaw : null;
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [paged, graduationYears, dashStats, candidates] = await Promise.all([
      repo.getGraduatesPaged({ search, graduationYear, page, pageSize }),
      repo.getDistinctGraduationYears(),
      repo.getAdminDashboardStats(),
      repo.getEligibleGraduationCandidates(),
    ]);

    res.render('admin/graduates', {
      title: 'إدارة الخريجين',
      graduates: paged.items,
      graduatesCount: dashStats.graduatesCount,
      graduationYears,
      candidates,
      eligibleCount: candidates.filter((c) => c.eligibility.eligible).length,
      formatAcademicYearLabel,
      formatGraduationSummaryYear,
      currentDefaultYear: new Date().getFullYear(),
      filters: {
        q: search,
        year: graduationYear ? String(graduationYear) : '',
      },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Admin/Graduates',
      paginationQuery: {
        q: search || null,
        year: graduationYear ?? null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Graduates/Export', async (req, res, next) => {
  try {
    const search = String(req.query.q ?? '').trim();
    const yearRaw = Number(req.query.year ?? 0);
    const graduationYear = Number.isInteger(yearRaw) && yearRaw > 2000 && yearRaw <= 2100 ? yearRaw : null;

    const rows = await repo.getGraduatesForExport({ search, graduationYear });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('الخريجون', { views: [{ rightToLeft: true }] });
    ws.columns = [
      { header: 'كود الطالب', key: 'code', width: 15 },
      { header: 'الاسم الكامل بالعربية', key: 'fullName', width: 28 },
      { header: 'الاسم بالإنجليزية', key: 'fullNameEnglish', width: 24 },
      { header: 'الرقم القومي', key: 'nationalId', width: 18 },
      { header: 'البريد الإلكتروني', key: 'email', width: 26 },
      { header: 'الفرقة النهائية', key: 'gradeName', width: 16 },
      { header: 'سنة التخرج', key: 'graduationYear', width: 16 },
      { header: 'تاريخ التخرج', key: 'graduationDate', width: 15 },
      { header: 'المواد المجتازة', key: 'passedCount', width: 15 },
      { header: 'المعدل التراكمي', key: 'overallAvg', width: 15 },
      { header: 'الكنيسة', key: 'churchName', width: 22 },
      { header: 'الإيبارشية', key: 'diocese', width: 18 },
      { header: 'ملاحظات التخرج', key: 'graduationNotes', width: 28 },
    ];

    const hdr = ws.getRow(1);
    hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hdr.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4B3621' } };
    });

    for (const g of rows) {
      ws.addRow({
        code: g.code,
        fullName: g.fullName,
        fullNameEnglish: g.admissionProfile?.fullNameEnglish ?? '',
        nationalId: g.nationalId,
        email: g.email,
        gradeName: g.grade?.name ?? 'الرابعة',
        graduationYear: formatGraduationSummaryYear(g.graduationYear),
        graduationDate: g.graduationDate ?? '',
        passedCount: g.overallStats.passedSubjectsCount,
        overallAvg: `${g.overallStats.overallAvgPercent}%`,
        churchName: g.admissionProfile?.churchName ?? '',
        diocese: g.admissionProfile?.diocese ?? '',
        graduationNotes: g.graduationNotes ?? '',
      });
    }

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="graduates-export${graduationYear ? `-${graduationYear}` : ''}.xlsx"`
    );
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Graduates/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const detail = await repo.getStudentLifecycleDetail(id);
    if (!detail) return res.status(404).send('Not found');

    res.render('admin/graduateDetail', {
      title: `ملف الخريج / السجل الأكاديمي — ${detail.student.fullName}`,
      detail,
      academicStatusMeta: getAcademicStatusMeta(detail.student.academicStatus),
      formatAcademicYearLabel,
      formatGraduationSummaryYear,
      formatFileSizeArabic,
      avatarUrl: buildAvatarUrl(detail.student.id, detail.student.profilePicture),
    });
  } catch (err) {
    next(err);
  }
});

router.post(['/Admin/Graduates/:token/Graduate', '/Students/:token/Graduate'], async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const rawDate = String(req.body.GraduationDate ?? '').trim() || new Date().toISOString().slice(0, 10);
    const dateCheck = normalizeDateInput(rawDate);
    const rawYearNum = Number(req.body.GraduationYear ?? req.body.YearSelect ?? new Date().getFullYear());
    const graduationYear =
      Number.isInteger(rawYearNum) && rawYearNum >= 2000 && rawYearNum <= 2100
        ? rawYearNum
        : resolveExplicitAcademicYear(req.body.YearSelect, req.body.GraduationYear);
    const notes = String(req.body.GraduationNotes ?? '').trim();
    const redirectBack = safeReturnTo(req.body.returnTo, `/Admin/Graduates`);

    if (!dateCheck.valid || !dateCheck.value) {
      setFlash(req, { alertType: 'error', alertMessage: 'تاريخ التخرج المدخل غير صالح.' });
      return res.redirect(redirectBack);
    }
    if (graduationYear === null) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى تحديد سنة التخرج بشكل صحيح.' });
      return res.redirect(redirectBack);
    }

    const result = await repo.graduateStudent({
      studentId: id,
      graduationDate: dateCheck.value,
      graduationYear,
      notes,
      actorUserId: req.session.userId ?? null,
      actorName: req.session.fullName || 'إدارة الكلية',
    });

    if (!result.ok) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: `تعذر إتمام التخرج: ${result.errors.join(' • ')}`,
      });
      return res.redirect(redirectBack);
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم اعتماد تخرج الطالب بنجاح ونقله إلى قسم الخريجين مع الحفاظ على كامل سجله الأكاديمي.',
    });
    return res.redirect(safeReturnTo(req.body.returnTo, `/Admin/Graduates/${encodeOpaqueId('student', id)}`));
  } catch (err) {
    next(err);
  }
});

router.post(['/Admin/Graduates/:token/Restore', '/Students/:token/Restore'], async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const reason = String(req.body.Reason ?? '').trim();
    const stuToken = encodeOpaqueId('student', id);
    const redirectBack = safeReturnTo(req.body.returnTo, `/Admin/Graduates/${stuToken}`);

    const result = await repo.restoreGraduateStudent({
      studentId: id,
      reason,
      actorUserId: req.session.userId ?? null,
      actorName: req.session.fullName || 'إدارة الكلية',
    });

    if (!result.ok) {
      setFlash(req, { alertType: 'error', alertMessage: result.message });
      return res.redirect(redirectBack);
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تمت إعادة الخريج إلى حالة طالب مقيد وتوثيق السبب في سجل المراجعة.',
    });
    return res.redirect(safeReturnTo(req.body.returnTo, `/Students/Edit/${stuToken}`));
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

router.get('/Grades/EditStudentGrade/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('grade', req.params.token);
    if (!id) return res.status(404).send('Not found');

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
    const id = decodeOpaqueId('grade', req.body.Id);
    const studentId = Number(req.body.StudentId);
    const subjectId = Number(req.body.SubjectId);
    const score = Number(req.body.Score);
    const round = Number(req.body.Round ?? 1);
    const year = resolveExplicitAcademicYear(req.body.YearSelect, req.body.YearCustom ?? req.body.Year);
    const isPublished = String(req.body.IsPublished ?? 'true') === 'true';

    if (!id) return res.status(404).send('Not found');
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

    const ok = await repo.updateStudentGrade(
      id,
      {
        studentId,
        subjectId,
        gradeId: targetGradeId,
        score,
        round,
        year,
        isPublished,
      },
      { userId: req.session.userId ?? null, name: req.session.fullName || 'الإدارة' }
    );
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

router.get('/Grades/Delete/:token', (_req, res) => {
  res.setHeader('Allow', 'POST');
  return res.status(405).send('يجب استخدام طلب POST لحذف الدرجة.');
});

router.post('/Grades/Delete/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('grade', req.params.token);
    if (!id) return res.status(404).send('Not found');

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

router.get('/Books/Delete/:token', (_req, res) => {
  res.setHeader('Allow', 'POST');
  return res.status(405).send('يجب استخدام طلب POST لحذف الكتاب.');
});

router.post('/Books/Delete/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('book', req.params.token);
    if (!id) return res.status(404).send('Not found');
    const existingBook = await repo.getBookById(id);
    if (existingBook?.filePath?.startsWith('/private-books/')) {
      const fn = existingBook.filePath.slice('/private-books/'.length);
      const bookPath = resolvePrivateBookPath(fn);
      if (bookPath && fs.existsSync(bookPath)) {
        try {
          fs.unlinkSync(bookPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
    await repo.deleteBook(id);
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

router.get('/Subjects/Delete/:token', (_req, res) => {
  res.setHeader('Allow', 'POST');
  return res.status(405).send('يجب استخدام طلب POST لحذف المادة.');
});

router.post('/Subjects/Delete/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('subject', req.params.token);
    if (!id) return res.status(404).send('Not found');
    await repo.deleteSubject(id);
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
    const [availableYears, templateData] = await Promise.all([
      repo.getDistinctGradeYears(),
      repo.getGradesImportTemplateData(),
    ]);
    res.render('import/index', {
      title: 'استيراد الدرجات',
      availableYears,
      templateCoverage: templateData.coverage,
      templateNotices: templateData.notices,
      templateDefaultYearLabel: templateData.defaultYearLabel,
      templateRowCount: templateData.rows.length,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Import/Template', async (_req, res, next) => {
  try {
    const templateData = await repo.getGradesImportTemplateData();
    const buf = await buildGradesTemplateWorkbookBuffer(templateData);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="grades-import-template.xlsx"'
    );
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

router.post('/Import/ImportGrades', handleGradesExcelMulter, verifyCsrfAfterMulter, async (req, res) => {
  try {
    const file = req.file;
    const formRoundRaw = Number(req.body.round ?? 0);
    const formRound = formRoundRaw === 1 || formRoundRaw === 2 ? formRoundRaw : null;
    const formYear = resolveExplicitAcademicYear(
      req.body.YearSelect,
      req.body.YearCustom ?? req.body.year
    );

    if (!file || file.size === 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'لم يتم اختيار ملف.' });
      return res.redirect('/Import/Index');
    }

    if (!file.originalname.toLowerCase().endsWith('.xlsx') || !isValidXlsxMagicBytes(file.buffer)) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى رفع ملف Excel صالح بصيغة .xlsx فقط.' });
      return res.redirect('/Import/Index');
    }

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer as any);
    const parsedWorkbook = extractGradesWorkbookRows(workbook);
    if (!parsedWorkbook || parsedWorkbook.rows.length === 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'الملف لا يحتوي على بيانات.' });
      return res.redirect('/Import/Index');
    }

    // Legacy 3-column Excel files must still specify explicit form Round and Academic Year
    if (!parsedWorkbook.isTemplateFormat) {
      if (formRound !== 1 && formRound !== 2) {
        setFlash(req, {
          alertType: 'error',
          alertMessage: 'يجب تحديد الدور (1 للأول أو 2 للثاني).',
        });
        return res.redirect('/Import/Index');
      }

      if (formYear === null) {
        setFlash(req, {
          alertType: 'error',
          alertMessage: 'يرجى تحديد السنة الدراسية صراحةً قبل استيراد الملف.',
        });
        return res.redirect('/Import/Index');
      }
    }

    const validRows: ImportRow[] = [];
    const errors: ImportError[] = [];
    const seenKeys = new Set<string>();
    let skippedBlankScoreCount = 0;

    for (const candidate of parsedWorkbook.rows) {
      const excelRowNum = candidate.excelRowNum;
      const studentCode = candidate.studentCode.trim();
      const subjectName = candidate.subjectName.trim();
      const scoreText = candidate.scoreText.trim();

      // In the pre-populated 7-column template, blank Score cells are intentionally skipped
      if (parsedWorkbook.isTemplateFormat && scoreText === '') {
        skippedBlankScoreCount++;
        continue;
      }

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
      if (scoreText === '' || !Number.isFinite(parsedScore)) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: الدرجة (${scoreText || 'فارغة'}) غير صالحة.`,
          isConflict: false,
        });
        continue;
      }

      let rowYear: number;
      let rowRound: number;
      if (parsedWorkbook.isTemplateFormat) {
        const yearRes = resolveTemplateAcademicYearCell(candidate.yearText, formYear);
        if (!yearRes.valid || yearRes.year === null) {
          errors.push({
            row: excelRowNum,
            message: `الصف ${excelRowNum}: السنة الدراسية (${candidate.yearText || 'فارغة'}) غير صالحة.`,
            isConflict: false,
          });
          continue;
        }
        rowYear = yearRes.year;

        const roundRes = resolveTemplateExamRoundCell(candidate.roundText, formRound);
        if (!roundRes.valid || roundRes.round === null) {
          errors.push({
            row: excelRowNum,
            message: `الصف ${excelRowNum}: الدور (${candidate.roundText || 'فارغ'}) غير صالح (يجب أن يكون 1 للأول أو 2 للثاني).`,
            isConflict: false,
          });
          continue;
        }
        rowRound = roundRes.round;
      } else {
        rowYear = formYear as number;
        rowRound = formRound as number;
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

      if (student.roleId !== 3 || !student.gradeId || student.gradeId <= 0) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: الطالب (${student.fullName}) ليس له فرقة دراسية (GradeId).`,
          isConflict: false,
        });
        continue;
      }

      if (parsedWorkbook.isTemplateFormat && candidate.studentNameFromExcel) {
        if (
          normalizeSearchText(candidate.studentNameFromExcel) !==
          normalizeSearchText(student.fullName)
        ) {
          errors.push({
            row: excelRowNum,
            message: `الصف ${excelRowNum}: اسم الطالب في الملف (${candidate.studentNameFromExcel}) لا يطابق الاسم المسجل للكود (${student.code}: ${student.fullName}).`,
            isConflict: false,
          });
          continue;
        }
      }

      if (parsedWorkbook.isTemplateFormat && candidate.academicLevelText) {
        if (candidate.academicLevelGradeId === null) {
          errors.push({
            row: excelRowNum,
            message: `الصف ${excelRowNum}: الفرقة الدراسية (${candidate.academicLevelText}) غير معروفة.`,
            isConflict: false,
          });
          continue;
        }
        if (candidate.academicLevelGradeId !== student.gradeId) {
          errors.push({
            row: excelRowNum,
            message: `الصف ${excelRowNum}: الفرقة الدراسية في الملف (${candidate.academicLevelText}) لا تطابق فرقة الطالب (${formatLevelName(student.gradeId)}).`,
            isConflict: false,
          });
          continue;
        }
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

      const dupKey = `${student.id}|${subject.id}|${student.gradeId}|${rowYear}|${rowRound}`;
      if (seenKeys.has(dupKey)) {
        errors.push({
          row: excelRowNum,
          message: `الصف ${excelRowNum}: تكرار مكرر داخل الملف للطالب (${student.fullName}) - المادة (${subject.name}) - السنة (${rowYear}) - الدور (${rowRound}).`,
          isConflict: true,
        });
        continue;
      }

      // Check existing record ONLY in the matching round (same-round upsert, other round untouched)
      const existingSameRound = await repo.findExistingGradeRecord({
        studentId: student.id,
        subjectId: subject.id,
        gradeId: student.gradeId,
        year: rowYear,
        round: rowRound,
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
        year: rowYear,
        round: rowRound,
        levelName: formatLevelName(student.gradeId),
        action: existingSameRound ? 'update' : 'insert',
        existingId: existingSameRound?.id,
        oldScore: existingSameRound?.score,
      });
    }

    if (
      parsedWorkbook.isTemplateFormat &&
      validRows.length === 0 &&
      errors.length === 0 &&
      skippedBlankScoreCount > 0
    ) {
      errors.push({
        row: 2,
        message:
          'لم يتم إدخال أي درجات في عمود Score داخل النموذج. يرجى إدخال الدرجات المطلوبة ثم إعادة الرفع.',
        isConflict: false,
      });
    }

    const previewRound = validRows[0]?.round ?? formRound ?? 1;
    const previewYear = validRows[0]?.year ?? formYear ?? 2025;
    const hasFileConflicts = errors.some((e) => e.isConflict);
    const preview: ImportPreview = {
      round: previewRound,
      year: previewYear,
      validRows,
      errors,
      hasConflicts: hasFileConflicts,
      canImport: !hasFileConflicts && errors.length === 0 && validRows.length > 0,
      isTemplateFormat: parsedWorkbook.isTemplateFormat,
      skippedBlankScoreCount,
    };

    req.session.tempData = {
      ...(req.session.tempData ?? {}),
      importPreview: JSON.stringify(preview),
    };

    let alertMessage: string | null = null;
    if (preview.errors.length > 0) {
      alertMessage =
        `تم التعرف على ${preview.validRows.length} سجل صالح.\n` +
        `تم العثور على ${preview.errors.length} خطأ/تضارب.\n\n` +
        `الأخطاء والتضادات:\n` +
        preview.errors.map((e) => `• الصف ${e.row}: ${e.message}`).join('\n');
    }

    return res.render('import/preview', {
      title: 'معاينة الاستيراد',
      preview,
      alertType: preview.errors.length > 0 ? 'error' : null,
      alertMessage,
    });
  } catch (err: any) {
    console.error('Grades import error:', err);
    setFlash(req, {
      alertType: 'error',
      alertMessage: 'حدث خطأ أثناء معالجة ملف Excel. يرجى التحقق من تنسيق الملف وصحة البيانات.',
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
        year: row.year ?? preview.year,
        round: row.round ?? preview.round,
        action: row.action,
        existingId: row.existingId,
      })),
      preview.year,
      preview.round,
      { userId: req.session.userId ?? null, name: req.session.fullName || 'الإدارة' }
    );

    if (req.session.tempData) {
      delete req.session.tempData.importPreview;
    }

    const distinctRounds = Array.from(
      new Set(preview.validRows.map((r) => r.round ?? preview.round))
    );
    const distinctYears = Array.from(
      new Set(preview.validRows.map((r) => r.year ?? preview.year))
    );
    const roundSummary =
      distinctRounds.length > 1
        ? 'الدور الأول والثاني'
        : distinctRounds[0] === 2
          ? 'الدور الثاني'
          : 'الدور الأول';
    const yearSummary = distinctYears.map((y) => formatAcademicYearLabel(y)).join(' و ');

    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم حفظ نتائج ${roundSummary} للسنة (${yearSummary}) بنجاح: إضافة ${insertedCount} وتحديث ${updatedCount}.`,
    });
    res.redirect('/Admin/AllStudentsGrades');
  } catch (err) {
    next(err);
  }
});

// =========================
// ACADEMIC PROMOTION & ATTEMPT HISTORY
// =========================
router.get('/Admin/AcademicPromotion', async (req, res, next) => {
  try {
    const availableYears = await repo.getDistinctGradeYears();
    const explicitYear = resolveExplicitAcademicYear(req.query.year, req.query.yearCustom);
    const selectedYear =
      explicitYear !== null
        ? explicitYear
        : availableYears.length > 0
          ? availableYears[0]
          : 2025;

    const gradeFilterRaw = Number(req.query.gradeId ?? 0);
    const gradeFilter =
      Number.isInteger(gradeFilterRaw) && gradeFilterRaw >= 1 && gradeFilterRaw <= 4
        ? gradeFilterRaw
        : null;
    const decisionFilter = String(req.query.decision ?? 'all').trim();

    const [preview, promotionHistoryAll] = await Promise.all([
      repo.getAcademicPromotionPreview(selectedYear),
      repo.getPromotionHistoryList(null),
    ]);

    const filteredEvaluations = preview.evaluations.filter((ev) => {
      if (gradeFilter !== null && ev.currentGradeId !== gradeFilter) return false;
      if (decisionFilter !== 'all' && ev.decision !== decisionFilter) return false;
      return true;
    });

    const summaryCounts = {
      total: preview.evaluations.length,
      promoteClean: preview.evaluations.filter((e) => e.decision === 'Promote').length,
      promoteCarryOver: preview.evaluations.filter((e) => e.decision === 'PromoteWithCarryOver').length,
      remain: preview.evaluations.filter((e) => e.decision === 'Remain').length,
      eligibleForGraduation: preview.evaluations.filter(
        (e) => e.decision === 'EligibleForGraduation'
      ).length,
      pendingConfirmation: preview.evaluations.filter((e) => !e.alreadyFinalizedForYear).length,
      alreadyFinalized: preview.evaluations.filter((e) => e.alreadyFinalizedForYear).length,
    };

    const yearOptions = Array.from(new Set([...availableYears, selectedYear, 2025, 2026])).sort(
      (a, b) => b - a
    );

    res.render('admin/academicPromotion', {
      title: 'الترقية الأكاديمية ومواد التخلف',
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      yearOptions,
      gradeOptions,
      gradeFilter: gradeFilter ? String(gradeFilter) : '',
      decisionFilter,
      readiness: preview.readiness,
      summaryCounts,
      evaluations: filteredEvaluations,
      promotionHistory: promotionHistoryAll,
      formatAcademicYearLabel,
      formatPromotionDecisionLabel,
      formatLevelName,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/AcademicPromotion/Confirm', async (req, res, next) => {
  try {
    const academicYear = resolveExplicitAcademicYear(
      req.body.AcademicYear,
      req.body.AcademicYearCustom
    );
    const confirmFinalized = String(req.body.confirmResultsFinalized ?? '').toLowerCase();

    if (academicYear === null) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'يرجى تحديد السنة الدراسية صراحةً قبل تأكيد الترقية الأكاديمية.',
      });
      return res.redirect('/Admin/AcademicPromotion');
    }

    if (!['true', 'on', '1', 'yes'].includes(confirmFinalized)) {
      setFlash(req, {
        alertType: 'error',
        alertMessage:
          'يجب تأكيد أن نتائج الدور الثاني لهذه السنة معتمدة ونهائية قبل تنفيذ قرارات الترقية.',
      });
      return res.redirect(`/Admin/AcademicPromotion?year=${academicYear}`);
    }

    let studentIds: number[] | null = null;
    const rawStudentIds = req.body.studentIds;
    if (Array.isArray(rawStudentIds)) {
      studentIds = rawStudentIds
        .map((x) => Number(x))
        .filter((n) => Number.isInteger(n) && n > 0);
    } else if (typeof rawStudentIds === 'string' && rawStudentIds.trim()) {
      studentIds = rawStudentIds
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    }

    const result = await repo.confirmAcademicPromotions({
      academicYear,
      studentIds,
      actorUserId: req.session.userId ?? null,
      actorName: req.session.fullName || 'إدارة الكلية',
    });

    const msg =
      `تم حفظ واعتماد قرارات الترقية للسنة (${formatAcademicYearLabel(academicYear)}): ` +
      `ترقية ${result.promotedCount} طالب، بقاء ${result.remainCount}، مؤهلون للتخرج ${result.graduationEligibleCount}` +
      (result.skippedAlreadyPromotedCount > 0
        ? ` (تم تخطي ${result.skippedAlreadyPromotedCount} سجل معتمد مسبقاً لمنع التكرار).`
        : '.');

    setFlash(req, { alertType: 'success', alertMessage: msg });
    res.redirect(`/Admin/AcademicPromotion?year=${academicYear}`);
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/AcademicPromotion/Student/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('student', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const [student, attempts, allSubjects, promotionHistory, availableYears] = await Promise.all([
      repo.getUserById(id),
      repo.getStudentAttemptsByStudentId(id),
      repo.getAllSubjects(),
      repo.getStudentPromotionHistory(id),
      repo.getDistinctGradeYears(),
    ]);
    if (!student || student.roleId !== 3) return res.status(404).send('Not found');

    const explicitYear = resolveExplicitAcademicYear(req.query.year, req.query.yearCustom);
    const attemptYears = Array.from(new Set(attempts.map((a) => a.academicYear)));
    const allYearOpts = Array.from(new Set([...availableYears, ...attemptYears, 2025, 2026])).sort(
      (a, b) => b - a
    );
    const selectedYear =
      explicitYear !== null
        ? explicitYear
        : attemptYears.length > 0
          ? Math.max(...attemptYears)
          : allYearOpts[0] ?? 2025;

    const subjectsMap = new Map(allSubjects.map((s) => [s.id, s]));
    const hydratedAttempts = attempts
      .slice()
      .sort(
        (a, b) =>
          a.academicYear - b.academicYear ||
          a.subjectId - b.subjectId ||
          a.attemptNumber - b.attemptNumber ||
          a.id - b.id
      )
      .map((a) => hydrateAttempt(a, subjectsMap));

    const subjectSummary = evaluateStudentSubjectStatuses({
      studentId: id,
      currentGradeId: student.gradeId,
      attempts,
      subjectsCatalog: allSubjects,
    });

    const promotionEval = evaluateStudentPromotion({
      student,
      academicYear: selectedYear,
      attempts,
      subjectsCatalog: allSubjects,
      existingHistory: promotionHistory.find((h) => h.academicYear === selectedYear) ?? null,
    });

    res.render('admin/studentProgressionDetail', {
      title: `سجل المحاولات والتقدم الأكاديمي — ${student.fullName}`,
      student,
      selectedYear,
      selectedYearLabel: formatAcademicYearLabel(selectedYear),
      yearOptions: allYearOpts,
      allSubjects,
      hydratedAttempts,
      subjectStatuses: subjectSummary.subjectStatuses,
      carriedOverSubjects: subjectSummary.carriedOverSubjects,
      promotionEval,
      promotionHistory,
      todayIso: new Date().toISOString().slice(0, 10),
      formatAcademicYearLabel,
      formatExamRoundLabel,
      formatLevelName,
      formatPromotionDecisionLabel,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/AcademicPromotion/RecordAttempt', async (req, res, next) => {
  try {
    const studentId = Number(req.body.StudentId);
    const subjectId = Number(req.body.SubjectId);
    const academicYear = resolveExplicitAcademicYear(
      req.body.YearSelect,
      req.body.YearCustom ?? req.body.AcademicYear
    );
    const roundRaw = Number(req.body.ExamRound ?? 3);
    const examRound: ExamRoundType = roundRaw === 1 ? 1 : roundRaw === 2 ? 2 : 3;
    const score = Number(req.body.Score);
    const rawDate = String(req.body.AttemptDate ?? '').trim() || new Date().toISOString().slice(0, 10);
    const dateCheck = normalizeDateInput(rawDate);
    const isPublished = ['true', 'on', '1'].includes(
      String(req.body.IsPublished ?? 'false').toLowerCase()
    );

    const fallbackUrl =
      Number.isInteger(studentId) && studentId > 0
        ? `/Admin/AcademicPromotion/Student/${encodeOpaqueId('student', studentId)}`
        : '/Admin/AcademicPromotion';
    const redirectBack = safeReturnTo(req.body.returnTo, fallbackUrl);

    if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(subjectId) || subjectId <= 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى تحديد الطالب والمادة بشكل صحيح.' });
      return res.redirect(redirectBack);
    }

    if (academicYear === null) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'يرجى تحديد السنة الدراسية للمحاولة صراحةً.',
      });
      return res.redirect(redirectBack);
    }

    if (!dateCheck.valid || !dateCheck.value) {
      setFlash(req, { alertType: 'error', alertMessage: 'تاريخ المحاولة غير صالح.' });
      return res.redirect(redirectBack);
    }

    if (!Number.isFinite(score)) {
      setFlash(req, { alertType: 'error', alertMessage: 'يرجى إدخال درجة رقمية صالحة.' });
      return res.redirect(redirectBack);
    }

    const result = await repo.recordSubjectRetakeAttempt({
      studentId,
      subjectId,
      academicYear,
      examRound,
      score,
      attemptDate: dateCheck.value,
      isPublished,
      actorUserId: req.session.userId ?? null,
      actorName: req.session.fullName || 'إدارة الكلية',
    });

    if (!result.ok) {
      setFlash(req, { alertType: 'error', alertMessage: result.error });
      return res.redirect(redirectBack);
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم تسجيل المحاولة رقم #${result.attempt.attemptNumber} بنجاح مع الحفاظ الكامل على المحاولات السابقة.`,
    });
    return res.redirect(redirectBack);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/AcademicPromotion/PublishAttempt', async (req, res, next) => {
  try {
    const attemptId = Number(req.body.AttemptId);
    const redirectBack = safeReturnTo(req.body.returnTo, '/Admin/AcademicPromotion');

    if (!Number.isInteger(attemptId) || attemptId <= 0) {
      setFlash(req, { alertType: 'error', alertMessage: 'معرف المحاولة غير صالح.' });
      return res.redirect(redirectBack);
    }

    const ok = await repo.publishSubjectAttempt(attemptId, {
      userId: req.session.userId ?? null,
      name: req.session.fullName || 'إدارة الكلية',
    });
    if (!ok) {
      setFlash(req, { alertType: 'error', alertMessage: 'المحاولة المطلوبة غير موجودة.' });
      return res.redirect(redirectBack);
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم اعتماد ونشر نتيجة المحاولة وإعادة احتساب الحالة الأكاديمية تلقائياً.',
    });
    return res.redirect(redirectBack);
  } catch (err) {
    next(err);
  }
});

export default router;

import crypto from 'crypto';
import path from 'path';
import ExcelJS from 'exceljs';
import {
  AdmissionStatus,
  detectFileFormatByMagicBytes,
  isValidPhoneNumber,
  MAX_ADMISSION_FILE_BYTES,
  toAsciiDigits,
} from './admissionHelper.js';
import {
  computeOverallAcademicStatus,
  formatAcademicYearLabel,
  GradeRecordLike,
} from './gradesHelper.js';
import { hashPassword } from './password.js';
import { validateIdentityPasswordPolicy } from './profileHelper.js';
import {
  evaluateStudentSubjectStatuses,
  type StudentSubjectAttempt,
  type SubjectCatalogInfo,
} from './promotionHelper.js';

export type AcademicStatus = 'Active' | 'Graduate' | 'Withdrawn';

export type StudentDocCategory =
  | 'recommendationLetter'
  | 'nationalIdImage'
  | 'personalPhoto'
  | 'qualificationCertificate'
  | 'otherAttachment';

export interface StudentAdmissionDocument {
  id: string;
  category: StudentDocCategory;
  label: string;
  storedFilename: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface StudentAdmissionProfile {
  studentId: number;
  applicationNumber: string;
  applicationDate: string;
  fullNameEnglish: string;
  dateOfBirth: string;
  placeOfBirth: string;
  gender: string;
  address: string;
  mobileNumber: string;
  parentName: string;
  parentMobile: string;
  previousQualification: string;
  previousSchool: string;
  churchName: string;
  diocese: string;
  confessionFather: string;
  admissionNotes: string;
  admissionStatus: AdmissionStatus;
  sourceAdmissionRequestId: number | null;
  documents: StudentAdmissionDocument[];
  createdAt: string;
  updatedAt: string;
}

export interface StudentStatusAuditLog {
  id: number;
  studentId: number;
  fromStatus: AcademicStatus;
  toStatus: AcademicStatus;
  actionType: 'Graduate' | 'Restore' | 'Withdraw' | 'StatusChange';
  reason: string;
  graduationDate: string | null;
  graduationYear: number | null;
  changedByUserId: number | null;
  changedByName: string;
  changedAt: string;
}

export interface StudentAdmissionRequiredConfig {
  requireApplicationNumber: boolean;
  requireApplicationDate: boolean;
  requireFullNameEnglish: boolean;
  requireDateOfBirth: boolean;
  requirePlaceOfBirth: boolean;
  requireGender: boolean;
  requireMobileNumber: boolean;
  requireAddress: boolean;
  requireParentName: boolean;
  requireParentMobile: boolean;
  requirePreviousQualification: boolean;
  requirePreviousSchool: boolean;
  requireChurchName: boolean;
  requireDiocese: boolean;
  requireConfessionFather: boolean;
}

export const DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG: StudentAdmissionRequiredConfig = {
  requireApplicationNumber: false,
  requireApplicationDate: false,
  requireFullNameEnglish: false,
  requireDateOfBirth: false,
  requirePlaceOfBirth: false,
  requireGender: false,
  requireMobileNumber: false,
  requireAddress: false,
  requireParentName: false,
  requireParentMobile: false,
  requirePreviousQualification: false,
  requirePreviousSchool: false,
  requireChurchName: false,
  requireDiocese: false,
  requireConfessionFather: false,
};

export const CONFIGURABLE_ADMISSION_FIELD_LABELS: Array<{
  key: keyof StudentAdmissionRequiredConfig;
  label: string;
  formField: string;
}> = [
  { key: 'requireApplicationNumber', label: 'رقم طلب الالتحاق', formField: 'ApplicationNumber' },
  { key: 'requireApplicationDate', label: 'تاريخ تقديم الطلب', formField: 'ApplicationDate' },
  { key: 'requireFullNameEnglish', label: 'الاسم الكامل بالإنجليزية', formField: 'FullNameEnglish' },
  { key: 'requireDateOfBirth', label: 'تاريخ الميلاد', formField: 'DateOfBirth' },
  { key: 'requirePlaceOfBirth', label: 'محل الميلاد', formField: 'PlaceOfBirth' },
  { key: 'requireGender', label: 'النوع (ذكر / أنثى)', formField: 'Gender' },
  { key: 'requireMobileNumber', label: 'رقم الموبايل', formField: 'MobileNumber' },
  { key: 'requireAddress', label: 'العنوان', formField: 'Address' },
  { key: 'requireParentName', label: 'اسم ولي الأمر', formField: 'ParentName' },
  { key: 'requireParentMobile', label: 'رقم موبايل ولي الأمر', formField: 'ParentMobile' },
  { key: 'requirePreviousQualification', label: 'المؤهل الدراسي السابق', formField: 'PreviousQualification' },
  { key: 'requirePreviousSchool', label: 'المدرسة / المعهد / الجامعة السابقة', formField: 'PreviousSchool' },
  { key: 'requireChurchName', label: 'اسم الكنيسة', formField: 'ChurchName' },
  { key: 'requireDiocese', label: 'الإيبارشية', formField: 'Diocese' },
  { key: 'requireConfessionFather', label: 'أب الاعتراف', formField: 'ConfessionFather' },
];

export const PRIVATE_STUDENT_ADMISSIONS_DIR = path.join(
  process.cwd(),
  'private_uploads',
  'student_admissions'
);
export const STUDENT_ADMISSION_IMAGES_DIR = path.join(
  process.cwd(),
  'wwwroot',
  'images',
  'student_admissions'
);
const STUDENT_DOC_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export function isStudentDocImageFilename(filename: string): boolean {
  return STUDENT_DOC_IMAGE_EXTS.has(path.extname(String(filename ?? '')).toLowerCase());
}

export const STUDENT_DOC_CATEGORIES: Array<{
  key: StudentDocCategory;
  inputName: string;
  label: string;
  acceptAttr: string;
  allowedExts: string[];
}> = [
  {
    key: 'recommendationLetter',
    inputName: 'docRecommendationLetter',
    label: 'جواب التزكية الكنسي',
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  },
  {
    key: 'nationalIdImage',
    inputName: 'docNationalIdImage',
    label: 'صورة البطاقة الشخصية',
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  },
  {
    key: 'personalPhoto',
    inputName: 'docPersonalPhoto',
    label: 'صورة شخصية حديثة',
    acceptAttr: '.jpg,.jpeg,.png,.webp',
    allowedExts: ['.jpg', '.jpeg', '.png', '.webp'],
  },
  {
    key: 'qualificationCertificate',
    inputName: 'docQualificationCertificate',
    label: 'شهادة المؤهل الدراسي',
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  },
  {
    key: 'otherAttachment',
    inputName: 'docExtraAttachments',
    label: 'مستند / مرفق إضافي',
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  },
];

function resolveStudentDocInDir(dirPath: string, storedFilename: string): string | null {
  const safeName = String(storedFilename ?? '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(safeName)) return null;
  const baseDir = path.resolve(dirPath);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

export function resolvePrivateStudentDocPath(storedFilename: string): string | null {
  const targetDir = isStudentDocImageFilename(storedFilename)
    ? STUDENT_ADMISSION_IMAGES_DIR
    : PRIVATE_STUDENT_ADMISSIONS_DIR;
  return resolveStudentDocInDir(targetDir, storedFilename);
}

export function resolveLegacyStudentDocPath(storedFilename: string): string | null {
  return resolveStudentDocInDir(PRIVATE_STUDENT_ADMISSIONS_DIR, storedFilename);
}

export function validateStudentDocUpload(
  category: StudentDocCategory,
  file: { originalname: string; size: number; buffer: Buffer }
): { ok: true; ext: string; mime: string } | { ok: false; message: string } {
  const spec = STUDENT_DOC_CATEGORIES.find((c) => c.key === category) ?? STUDENT_DOC_CATEGORIES[4];
  if (!file || !file.buffer || file.size <= 0) {
    return { ok: false, message: `ملف "${spec.label}" فارغ أو تالف.` };
  }
  if (file.size > MAX_ADMISSION_FILE_BYTES) {
    return { ok: false, message: `حجم ملف "${spec.label}" يتجاوز 5 ميجابايت.` };
  }
  const origExt = path.extname(file.originalname || '').toLowerCase();
  if (!origExt || !spec.allowedExts.includes(origExt)) {
    return { ok: false, message: `امتداد ملف "${spec.label}" غير مدعوم.` };
  }
  const detected = detectFileFormatByMagicBytes(file.buffer);
  if (!detected) {
    return { ok: false, message: `محتوى ملف "${spec.label}" غير صالح أو لا يطابق PDF أو صورة معتمدة.` };
  }
  const normalizedDetectedExt = detected.ext === '.jpg' && origExt === '.jpeg' ? '.jpeg' : detected.ext;
  if (!spec.allowedExts.includes(normalizedDetectedExt)) {
    return { ok: false, message: `نوع ملف "${spec.label}" الفعلي غير مسموح.` };
  }
  return { ok: true, ext: detected.ext, mime: detected.mime };
}

export function getAcademicStatusMeta(status: AcademicStatus | string | null | undefined): {
  value: AcademicStatus;
  label: string;
  badgeClass: string;
  icon: string;
} {
  switch (status) {
    case 'Graduate':
      return {
        value: 'Graduate',
        label: 'خريج',
        badgeClass: 'status-graduate',
        icon: 'bi-mortarboard-fill',
      };
    case 'Withdrawn':
      return {
        value: 'Withdrawn',
        label: 'منسحب',
        badgeClass: 'status-withdrawn',
        icon: 'bi-person-dash-fill',
      };
    default:
      return {
        value: 'Active',
        label: 'طالب مقيد',
        badgeClass: 'status-active',
        icon: 'bi-person-check-fill',
      };
  }
}

export function normalizeAcademicStatusInput(raw: unknown): AcademicStatus | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'active' || s === 'طالب مقيد' || s === 'مقيد' || s === 'نشط') return 'Active';
  if (s === 'graduate' || s === 'خريج' || s === 'متخرج') return 'Graduate';
  if (s === 'withdrawn' || s === 'منسحب') return 'Withdrawn';
  return null;
}

export function normalizeAdmissionStatusInput(raw: unknown): AdmissionStatus | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'accepted' || s === 'مقبول') return 'Accepted';
  if (s === 'pending' || s === 'قيد المراجعة' || s === 'معلق') return 'Pending';
  if (s === 'rejected' || s === 'مرفوض') return 'Rejected';
  return null;
}

export function normalizeGenderInput(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'male' || s === 'm' || s === 'ذكر') return 'ذكر';
  if (s === 'female' || s === 'f' || s === 'أنثى' || s === 'انثى' || s === 'انثي') return 'أنثى';
  return null;
}

export function normalizeDateInput(raw: unknown): { valid: boolean; value: string } {
  if (raw === null || raw === undefined) return { valid: true, value: '' };
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const yyyy = raw.getUTCFullYear();
    const mm = String(raw.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(raw.getUTCDate()).padStart(2, '0');
    return { valid: true, value: `${yyyy}-${mm}-${dd}` };
  }
  const s = toAsciiDigits(String(raw)).trim();
  if (!s) return { valid: true, value: '' };

  let yyyy = 0;
  let mm = 0;
  let dd = 0;

  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
    const parts = s.split('-').map(Number);
    yyyy = parts[0];
    mm = parts[1];
    dd = parts[2];
  } else if (/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(s)) {
    const parts = s.split(/[/-]/).map(Number);
    dd = parts[0];
    mm = parts[1];
    yyyy = parts[2];
  } else {
    return { valid: false, value: s };
  }

  if (yyyy < 1920 || yyyy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return { valid: false, value: s };
  }
  const d = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (
    d.getUTCFullYear() !== yyyy ||
    d.getUTCMonth() !== mm - 1 ||
    d.getUTCDate() !== dd
  ) {
    return { valid: false, value: s };
  }
  return {
    valid: true,
    value: `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
  };
}

export function isDateInPast(isoDate: string): boolean {
  if (!isoDate) return false;
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const today = new Date();
  today.setUTCHours(23, 59, 59, 999);
  return d <= today && d.getUTCFullYear() >= 1920;
}

export interface StudentAdmissionFormValues {
  applicationNumber: string;
  applicationDate: string;
  fullNameEnglish: string;
  dateOfBirth: string;
  placeOfBirth: string;
  gender: string;
  address: string;
  mobileNumber: string;
  parentName: string;
  parentMobile: string;
  previousQualification: string;
  previousSchool: string;
  churchName: string;
  diocese: string;
  confessionFather: string;
  admissionNotes: string;
  admissionStatus: AdmissionStatus;
}

export function emptyStudentAdmissionValues(): StudentAdmissionFormValues {
  return {
    applicationNumber: '',
    applicationDate: '',
    fullNameEnglish: '',
    dateOfBirth: '',
    placeOfBirth: '',
    gender: '',
    address: '',
    mobileNumber: '',
    parentName: '',
    parentMobile: '',
    previousQualification: '',
    previousSchool: '',
    churchName: '',
    diocese: '',
    confessionFather: '',
    admissionNotes: '',
    admissionStatus: 'Accepted',
  };
}

export function validateStudentAdmissionFields(
  rawBody: Record<string, unknown>,
  requiredConfig: StudentAdmissionRequiredConfig
): {
  values: StudentAdmissionFormValues;
  fieldErrors: Record<string, string>;
} {
  const clean = (k: string) => String(rawBody[k] ?? '').trim().replace(/\s+/g, ' ');
  const dobCheck = normalizeDateInput(rawBody.DateOfBirth ?? rawBody.dateOfBirth);
  const appDateCheck = normalizeDateInput(rawBody.ApplicationDate ?? rawBody.applicationDate);
  const genderNorm = normalizeGenderInput(rawBody.Gender ?? rawBody.gender);
  const admStatusNorm = normalizeAdmissionStatusInput(
    rawBody.AdmissionStatus ?? rawBody.admissionStatus
  );

  const values: StudentAdmissionFormValues = {
    applicationNumber: clean('ApplicationNumber'),
    applicationDate: appDateCheck.valid ? appDateCheck.value : clean('ApplicationDate'),
    fullNameEnglish: clean('FullNameEnglish'),
    dateOfBirth: dobCheck.valid ? dobCheck.value : clean('DateOfBirth'),
    placeOfBirth: clean('PlaceOfBirth'),
    gender: genderNorm ?? clean('Gender'),
    address: clean('Address'),
    mobileNumber: toAsciiDigits(String(rawBody.MobileNumber ?? '')).trim(),
    parentName: clean('ParentName'),
    parentMobile: toAsciiDigits(String(rawBody.ParentMobile ?? '')).trim(),
    previousQualification: clean('PreviousQualification'),
    previousSchool: clean('PreviousSchool'),
    churchName: clean('ChurchName'),
    diocese: clean('Diocese'),
    confessionFather: clean('ConfessionFather'),
    admissionNotes: String(rawBody.AdmissionNotes ?? '').trim(),
    admissionStatus: admStatusNorm ?? 'Accepted',
  };

  const fieldErrors: Record<string, string> = {};

  if (requiredConfig.requireApplicationNumber && !values.applicationNumber) {
    fieldErrors.ApplicationNumber = 'رقم طلب الالتحاق مطلوب.';
  }
  if (values.applicationNumber.length > 60) {
    fieldErrors.ApplicationNumber = 'رقم طلب الالتحاق يجب ألا يتجاوز 60 حرفاً.';
  }

  if (requiredConfig.requireApplicationDate && !values.applicationDate) {
    fieldErrors.ApplicationDate = 'تاريخ تقديم الطلب مطلوب.';
  } else if (values.applicationDate && !appDateCheck.valid) {
    fieldErrors.ApplicationDate = 'صيغة تاريخ تقديم الطلب غير صحيحة.';
  }

  if (requiredConfig.requireFullNameEnglish && !values.fullNameEnglish) {
    fieldErrors.FullNameEnglish = 'الاسم الكامل بالإنجليزية مطلوب.';
  } else if (values.fullNameEnglish && values.fullNameEnglish.length > 200) {
    fieldErrors.FullNameEnglish = 'الاسم الإنجليزي طويل جداً.';
  }

  if (requiredConfig.requireDateOfBirth && !values.dateOfBirth) {
    fieldErrors.DateOfBirth = 'تاريخ الميلاد مطلوب.';
  } else if (values.dateOfBirth && (!dobCheck.valid || !isDateInPast(dobCheck.value))) {
    fieldErrors.DateOfBirth = 'تاريخ الميلاد غير صحيح ويجب أن يكون في الماضي.';
  }

  if (requiredConfig.requirePlaceOfBirth && !values.placeOfBirth) {
    fieldErrors.PlaceOfBirth = 'محل الميلاد مطلوب.';
  }

  if (requiredConfig.requireGender && !values.gender) {
    fieldErrors.Gender = 'يرجى تحديد النوع.';
  } else if (genderNorm === null) {
    fieldErrors.Gender = 'قيمة النوع غير صالحة (ذكر أو أنثى).';
  }

  if (requiredConfig.requireMobileNumber && !values.mobileNumber) {
    fieldErrors.MobileNumber = 'رقم الموبايل مطلوب.';
  } else if (values.mobileNumber && !isValidPhoneNumber(values.mobileNumber)) {
    fieldErrors.MobileNumber = 'رقم الموبايل غير صحيح (من 8 إلى 15 رقماً).';
  }

  if (requiredConfig.requireAddress && !values.address) {
    fieldErrors.Address = 'العنوان مطلوب.';
  }

  if (requiredConfig.requireParentName && !values.parentName) {
    fieldErrors.ParentName = 'اسم ولي الأمر مطلوب.';
  }

  if (requiredConfig.requireParentMobile && !values.parentMobile) {
    fieldErrors.ParentMobile = 'رقم موبايل ولي الأمر مطلوب.';
  } else if (values.parentMobile && !isValidPhoneNumber(values.parentMobile)) {
    fieldErrors.ParentMobile = 'رقم موبايل ولي الأمر غير صحيح (من 8 إلى 15 رقماً).';
  }

  if (requiredConfig.requirePreviousQualification && !values.previousQualification) {
    fieldErrors.PreviousQualification = 'المؤهل الدراسي السابق مطلوب.';
  }

  if (requiredConfig.requirePreviousSchool && !values.previousSchool) {
    fieldErrors.PreviousSchool = 'المدرسة / المعهد / الجامعة السابقة مطلوبة.';
  }

  if (requiredConfig.requireChurchName && !values.churchName) {
    fieldErrors.ChurchName = 'اسم الكنيسة مطلوب.';
  }

  if (requiredConfig.requireDiocese && !values.diocese) {
    fieldErrors.Diocese = 'اسم الإيبارشية مطلوب.';
  }

  if (requiredConfig.requireConfessionFather && !values.confessionFather) {
    fieldErrors.ConfessionFather = 'اسم أب الاعتراف مطلوب.';
  }

  if (admStatusNorm === null) {
    fieldErrors.AdmissionStatus = 'حالة طلب الالتحاق غير صالحة.';
  }

  return { values, fieldErrors };
}

export interface GraduationEligibility {
  eligible: boolean;
  reasons: string[];
  level4TotalRecorded: number;
  level4PassedCount: number;
  level4FailedCount: number;
  catalogLevel4Count: number;
  overallPassedCount: number;
  overallFailedCount: number;
  overallTotalSubjects: number;
  overallAvgPercent: string;
}

/**
 * Verifies graduation eligibility strictly from verified academic requirements:
 * - User must be a Student (roleId === 3) and not already Graduate
 * - Academic Level must be Level 4 (final level)
 * - Student must have published passed grades in Level 4
 * - Zero unresolved failed subjects across Level 4 and overall academic history
 */
export function evaluateGraduationEligibility(
  student: {
    id: number;
    roleId: number;
    gradeId: number | null;
    academicStatus?: AcademicStatus;
  },
  allGrades: GradeRecordLike[],
  catalogLevel4Count: number,
  options?: {
    attempts?: StudentSubjectAttempt[];
    subjectsCatalog?: SubjectCatalogInfo[];
  }
): GraduationEligibility {
  const reasons: string[] = [];

  if (student.roleId !== 3) {
    reasons.push('الحساب المحدد ليس حساب طالب.');
  }
  if (student.academicStatus === 'Graduate') {
    reasons.push('الطالب مصنف بالفعل كخريج.');
  }
  if (student.gradeId !== 4) {
    reasons.push('يجب أن يكون الطالب مسجلاً في الفرقة الرابعة (الفرقة النهائية) لإتمام التخرج.');
  }

  const level4Overall = computeOverallAcademicStatus(allGrades, {
    studentId: student.id,
    gradeId: 4,
    includeUnpublished: false,
  });

  const overallAll = computeOverallAcademicStatus(allGrades, {
    studentId: student.id,
    includeUnpublished: false,
  });

  if (options?.attempts && options.attempts.length > 0 && options.subjectsCatalog) {
    const attemptEval = evaluateStudentSubjectStatuses({
      studentId: student.id,
      currentGradeId: student.gradeId,
      attempts: options.attempts,
      subjectsCatalog: options.subjectsCatalog,
    });

    const level4Statuses = attemptEval.subjectStatuses.filter((s) => s.originalGradeId === 4);
    const level4Passed = level4Statuses.filter((s) => s.isPassed).length;
    const level4Failed = level4Statuses.filter((s) => !s.isPassed).length;

    if (level4Statuses.length === 0) {
      reasons.push('لا توجد درجات منشورة مسجلة للطالب في الفرقة الرابعة.');
    }
    if (level4Failed > 0) {
      reasons.push(
        `لا يزال لدى الطالب ${level4Failed} مادة راسبة غير مجتازة في الفرقة الرابعة.`
      );
    }
    if (
      attemptEval.unresolvedSubjectsCount > 0 &&
      attemptEval.unresolvedSubjectsCount !== level4Failed
    ) {
      reasons.push(
        `لا يزال لدى الطالب إجمالي ${attemptEval.unresolvedSubjectsCount} مادة متبقية/غير مجتازة عبر سجله الدراسي.`
      );
    }

    const publishedFinal = attemptEval.subjectStatuses
      .map((s) => s.latestPublishedAttempt)
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    const avgPct =
      publishedFinal.length > 0
        ? Math.round(
            (publishedFinal.reduce((acc, a) => {
              const max = a.maxScoreAtAttempt > 0 ? a.maxScoreAtAttempt : 100;
              return acc + (a.score / max) * 100;
            }, 0) /
              publishedFinal.length) *
              10
          ) /
            10 +
          '%'
        : '—';

    return {
      eligible: reasons.length === 0,
      reasons,
      level4TotalRecorded: level4Statuses.length,
      level4PassedCount: level4Passed,
      level4FailedCount: level4Failed,
      catalogLevel4Count,
      overallPassedCount: attemptEval.passedSubjectsCount,
      overallFailedCount: attemptEval.unresolvedSubjectsCount,
      overallTotalSubjects: attemptEval.subjectStatuses.length,
      overallAvgPercent: avgPct,
    };
  }

  if (level4Overall.totalSubjectsCount === 0) {
    reasons.push('لا توجد درجات منشورة مسجلة للطالب في الفرقة الرابعة.');
  }
  if (level4Overall.failedSubjectsCount > 0) {
    reasons.push(
      `لا يزال لدى الطالب ${level4Overall.failedSubjectsCount} مادة راسبة غير مجتازة في الفرقة الرابعة.`
    );
  }
  if (overallAll.failedSubjectsCount > 0 && overallAll.failedSubjectsCount !== level4Overall.failedSubjectsCount) {
    reasons.push(
      `لا يزال لدى الطالب إجمالي ${overallAll.failedSubjectsCount} مادة راسبة غير مجتازة في سجله الدراسي.`
    );
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    level4TotalRecorded: level4Overall.totalSubjectsCount,
    level4PassedCount: level4Overall.passedSubjectsCount,
    level4FailedCount: level4Overall.failedSubjectsCount,
    catalogLevel4Count,
    overallPassedCount: overallAll.passedSubjectsCount,
    overallFailedCount: overallAll.failedSubjectsCount,
    overallTotalSubjects: overallAll.totalSubjectsCount,
    overallAvgPercent: overallAll.overallAvgPercent,
  };
}

// =========================================================================
// EXCEL IMPORT FOR NEW STUDENT ADMISSIONS
// =========================================================================
export interface StudentExcelColumnDef {
  key: string;
  enHeader: string;
  arHeader: string;
  width: number;
  aliases: string[];
}

export const STUDENT_EXCEL_COLUMNS: StudentExcelColumnDef[] = [
  { key: 'code', enHeader: 'Student Code', arHeader: 'كود الطالب', width: 16, aliases: ['student code', 'code', 'كود الطالب', 'الكود'] },
  { key: 'fullName', enHeader: 'Full Name (Arabic)', arHeader: 'الاسم الكامل بالعربية', width: 28, aliases: ['full name (arabic)', 'full name arabic', 'fullname', 'الاسم الكامل بالعربية', 'الاسم بالعربية', 'الاسم الكامل'] },
  { key: 'fullNameEnglish', enHeader: 'Full Name (English)', arHeader: 'الاسم الكامل بالإنجليزية', width: 26, aliases: ['full name (english)', 'full name english', 'fullnameenglish', 'الاسم الكامل بالإنجليزية', 'الاسم بالإنجليزية'] },
  { key: 'nationalId', enHeader: 'National ID', arHeader: 'الرقم القومي', width: 18, aliases: ['national id', 'nationalid', 'الرقم القومي'] },
  { key: 'dateOfBirth', enHeader: 'Date of Birth', arHeader: 'تاريخ الميلاد', width: 15, aliases: ['date of birth', 'dob', 'dateofbirth', 'تاريخ الميلاد'] },
  { key: 'placeOfBirth', enHeader: 'Place of Birth', arHeader: 'محل الميلاد', width: 18, aliases: ['place of birth', 'placeofbirth', 'محل الميلاد', 'مكان الميلاد'] },
  { key: 'gender', enHeader: 'Gender', arHeader: 'النوع', width: 12, aliases: ['gender', 'النوع', 'الجنس'] },
  { key: 'mobileNumber', enHeader: 'Mobile Number', arHeader: 'رقم الموبايل', width: 16, aliases: ['mobile number', 'mobile', 'phone', 'mobilenumber', 'رقم الموبايل', 'الموبايل', 'رقم التليفون'] },
  { key: 'email', enHeader: 'Email', arHeader: 'البريد الإلكتروني', width: 26, aliases: ['email', 'البريد الإلكتروني', 'البريد الالكتروني'] },
  { key: 'address', enHeader: 'Address', arHeader: 'العنوان', width: 28, aliases: ['address', 'العنوان'] },
  { key: 'parentName', enHeader: 'Parent/Guardian Name', arHeader: 'اسم ولي الأمر', width: 24, aliases: ['parent/guardian name', 'parent name', 'guardian name', 'اسم ولي الأمر'] },
  { key: 'parentMobile', enHeader: 'Parent/Guardian Mobile', arHeader: 'موبايل ولي الأمر', width: 18, aliases: ['parent/guardian mobile', 'parent mobile', 'guardian mobile', 'موبايل ولي الأمر', 'رقم ولي الأمر'] },
  { key: 'academicLevel', enHeader: 'Academic Level', arHeader: 'الفرقة الدراسية', width: 16, aliases: ['academic level', 'grade', 'level', 'الفرقة الدراسية', 'الفرقة', 'السنة الدراسية'] },
  { key: 'applicationNumber', enHeader: 'Admission Application Number', arHeader: 'رقم طلب الالتحاق', width: 22, aliases: ['admission application number', 'application number', 'رقم طلب الالتحاق', 'رقم الطلب'] },
  { key: 'applicationDate', enHeader: 'Application Date', arHeader: 'تاريخ تقديم الطلب', width: 16, aliases: ['application date', 'تاريخ تقديم الطلب', 'تاريخ الطلب'] },
  { key: 'previousQualification', enHeader: 'Previous Educational Qualification', arHeader: 'المؤهل الدراسي السابق', width: 24, aliases: ['previous educational qualification', 'previous qualification', 'qualification', 'المؤهل الدراسي السابق', 'المؤهل'] },
  { key: 'previousSchool', enHeader: 'Previous School / Institution', arHeader: 'المدرسة / المعهد / الجامعة السابقة', width: 26, aliases: ['previous school / institution', 'previous school', 'school', 'المدرسة / المعهد / الجامعة السابقة', 'المدرسة السابقة'] },
  { key: 'churchName', enHeader: 'Church Name', arHeader: 'اسم الكنيسة', width: 22, aliases: ['church name', 'church', 'اسم الكنيسة', 'الكنيسة'] },
  { key: 'diocese', enHeader: 'Diocese', arHeader: 'الإيبارشية', width: 18, aliases: ['diocese', 'الإيبارشية', 'الايبارشية'] },
  { key: 'confessionFather', enHeader: 'Confession Father', arHeader: 'أب الاعتراف', width: 22, aliases: ['confession father', 'أب الاعتراف', 'اب الاعتراف'] },
  { key: 'studentStatus', enHeader: 'Student Status', arHeader: 'حالة الطالب', width: 16, aliases: ['student status', 'academic status', 'status', 'حالة الطالب', 'الحالة'] },
  { key: 'admissionNotes', enHeader: 'Additional Notes', arHeader: 'ملاحظات إضافية', width: 28, aliases: ['additional notes', 'notes', 'ملاحظات إضافية', 'ملاحظات'] },
];

export interface StudentImportParsedRow {
  row: number;
  code: string;
  fullName: string;
  fullNameEnglish: string;
  nationalId: string;
  dateOfBirth: string;
  placeOfBirth: string;
  gender: string;
  mobileNumber: string;
  email: string;
  address: string;
  parentName: string;
  parentMobile: string;
  gradeId: number;
  gradeLabel: string;
  applicationNumber: string;
  applicationDate: string;
  previousQualification: string;
  previousSchool: string;
  churchName: string;
  diocese: string;
  confessionFather: string;
  academicStatus: AcademicStatus;
  admissionStatus: AdmissionStatus;
  admissionNotes: string;
  passwordHash: string;
}

export interface StudentImportErrorRow {
  row: number;
  code: string;
  fullName: string;
  nationalId: string;
  email: string;
  isDuplicate: boolean;
  duplicateScope?: 'file' | 'database';
  reasons: string[];
}

export interface StudentImportPreview {
  totalDataRows: number;
  validRows: StudentImportParsedRow[];
  rejectedRows: StudentImportErrorRow[];
  duplicateRows: StudentImportErrorRow[];
  canImport: boolean;
  fileName: string;
  uploadedAt: string;
}

export function isValidXlsxMagicBytes(buf: Buffer): boolean {
  return (
    Boolean(buf) &&
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

export function parseAcademicLevelInput(raw: unknown): { gradeId: number; label: string } | null {
  const s = toAsciiDigits(String(raw ?? '')).trim().toLowerCase();
  if (!s) return null;
  if (s === '1' || s === 'الأولى' || s === 'الأولي' || s === 'الاولى' || s === 'الاولي' || s === 'الفرقة الأولى' || s === 'level 1') {
    return { gradeId: 1, label: 'الأولى' };
  }
  if (s === '2' || s === 'الثانية' || s === 'الثانيه' || s === 'الفرقة الثانية' || s === 'level 2') {
    return { gradeId: 2, label: 'الثانية' };
  }
  if (s === '3' || s === 'الثالثة' || s === 'الثالثه' || s === 'الفرقة الثالثة' || s === 'level 3') {
    return { gradeId: 3, label: 'الثالثة' };
  }
  if (s === '4' || s === 'الرابعة' || s === 'الرابعه' || s === 'الفرقة الرابعة' || s === 'level 4') {
    return { gradeId: 4, label: 'الرابعة' };
  }
  return null;
}

export async function buildStudentImportTemplateBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Pope Shenouda Seminary';
  wb.created = new Date();

  const ws = wb.addWorksheet('نموذج استيراد الطلاب', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
  });

  ws.columns = STUDENT_EXCEL_COLUMNS.map((col) => ({
    header: `${col.arHeader} | ${col.enHeader}`,
    key: col.key,
    width: col.width,
  }));

  const headerRow = ws.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4B3621' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD7B899' } },
      bottom: { style: 'thin', color: { argb: 'FFD7B899' } },
      left: { style: 'thin', color: { argb: 'FFD7B899' } },
      right: { style: 'thin', color: { argb: 'FFD7B899' } },
    };
  });

  // Add a clean illustrative row 2 (commented/example values admins can replace or overwrite)
  ws.addRow({
    code: '2026001',
    fullName: 'مثال: بيشوي جرجس ميخائيل',
    fullNameEnglish: 'Bishoy Gerges Mikhail',
    nationalId: '30101011234567',
    dateOfBirth: '2001-01-15',
    placeOfBirth: 'القاهرة',
    gender: 'ذكر',
    mobileNumber: '01234567890',
    email: 'bishoy.example@seminary.edu',
    address: 'شبرا الخيمة - القليوبية',
    parentName: 'جرجس ميخائيل',
    parentMobile: '01012345678',
    academicLevel: 'الأولى',
    applicationNumber: 'APP-2026-001',
    applicationDate: '2026-09-01',
    previousQualification: 'بكالوريوس هندسة',
    previousSchool: 'جامعة عين شمس',
    churchName: 'كنيسة الشهيد مارجرجس',
    diocese: 'إيبارشية شبرا الخيمة',
    confessionFather: 'أبونا بطرس صليب',
    studentStatus: 'طالب مقيد',
    admissionNotes: 'ملف مكتمل',
  });

  // Add dropdown validations for rows 2..500 on Gender, Academic Level, Student Status
  for (let r = 2; r <= 200; r++) {
    ws.getCell(r, 7).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"ذكر,أنثى"'],
    };
    ws.getCell(r, 13).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"الأولى,الثانية,الثالثة,الرابعة"'],
    };
    ws.getCell(r, 21).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"طالب مقيد,منسحب"'],
    };
  }

  const guideSheet = wb.addWorksheet('تعليمات التعبئة', {
    views: [{ rightToLeft: true }],
  });
  guideSheet.columns = [
    { header: 'العمود', key: 'col', width: 32 },
    { header: 'التعليمات والقيود', key: 'note', width: 65 },
  ];
  guideSheet.getRow(1).font = { bold: true };
  guideSheet.addRows([
    { col: 'كود الطالب (Student Code)', note: 'إلزامي وفريد لكل طالب ولا يتكرر داخل الملف أو النظام.' },
    { col: 'الاسم الكامل بالعربية', note: 'إلزامي (لا يقل عن 3 أحرف).' },
    { col: 'الرقم القومي (National ID)', note: 'إلزامي وفريد (14 رقماً) ولا يتكرر داخل الملف أو النظام.' },
    { col: 'البريد الإلكتروني (Email)', note: 'إلزامي وفريد وبصيغة بريد إلكتروني صالحة.' },
    { col: 'الفرقة الدراسية (Academic Level)', note: 'إلزامي: الأولى، الثانية، الثالثة، أو الرابعة (أو الأرقام 1 إلى 4). لا يُستخدم مستوى 5 للخريجين.' },
    { col: 'التواريخ (تاريخ الميلاد / التقديم)', note: 'يُفضل صيغة YYYY-MM-DD مثل 2001-01-15.' },
    { col: 'حالة الطالب (Student Status)', note: 'الافتراضي: طالب مقيد (Active)، ويمكن أيضاً منسحب (Withdrawn).' },
    { col: 'تحذير هام', note: 'يرجى حذف صف المثال قبل رفع الملف النهائي أو استبداله ببيانات الطلاب الفعليين.' },
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

function cellToText(cell: ExcelJS.Cell): unknown {
  const val = cell.value;
  if (val instanceof Date) return val;
  if (val && typeof val === 'object') {
    if ('text' in val && typeof (val as any).text === 'string') return (val as any).text;
    if ('result' in val) return (val as any).result;
    if ('richText' in val && Array.isArray((val as any).richText)) {
      return (val as any).richText.map((rt: any) => rt.text ?? '').join('');
    }
  }
  return cell.text || val || '';
}

function normalizeHeaderToken(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[|]/g, ' ')
    .replace(/\s+/g, ' ');
}

export async function parseAndValidateStudentExcel(params: {
  buffer: Buffer;
  fileName: string;
  requiredConfig: StudentAdmissionRequiredConfig;
  defaultPassword?: string;
  existingCodes: Set<string>;
  existingNationalIds: Set<string>;
  existingEmails: Set<string>;
  existingApplicationNumbers: Set<string>;
}): Promise<{ ok: true; preview: StudentImportPreview } | { ok: false; message: string }> {
  const {
    buffer,
    fileName,
    requiredConfig,
    defaultPassword,
    existingCodes,
    existingNationalIds,
    existingEmails,
    existingApplicationNumbers,
  } = params;

  if (!isValidXlsxMagicBytes(buffer)) {
    return { ok: false, message: 'محتوى الملف تالف أو لا يطابق صيغة ملف Excel (.xlsx) صالحة.' };
  }

  let defaultHashedPassword = '';
  if (defaultPassword && defaultPassword.trim()) {
    const policy = validateIdentityPasswordPolicy(defaultPassword);
    if (!policy.valid) {
      return { ok: false, message: `كلمة المرور الافتراضية غير مطابقة للسياسة: ${policy.errors[0]}` };
    }
    defaultHashedPassword = hashPassword(defaultPassword);
  }

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as any);
  } catch {
    return { ok: false, message: 'تعذر قراءة ملف Excel؛ يرجى التأكد من سلامة الملف وبنيته.' };
  }

  const sheet = wb.worksheets[0];
  if (!sheet || sheet.rowCount < 1) {
    return { ok: false, message: 'ورقة العمل الأولى فارغة أو غير موجودة في الملف.' };
  }

  if (sheet.rowCount > 2005) {
    return { ok: false, message: 'الحد الأقصى المسموح به للاستيراد في الملف الواحد هو 2000 صف.' };
  }

  // Map header row columns flexibly by bilingual header or alias, falling back to exact template position
  const headerRow = sheet.getRow(1);
  const colIndexByKey = new Map<string, number>();
  const rawHeaders: string[] = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const hText = String(cellToText(cell) ?? '').trim();
    rawHeaders.push(hText);
    const norm = normalizeHeaderToken(hText);
    for (const colDef of STUDENT_EXCEL_COLUMNS) {
      if (colIndexByKey.has(colDef.key)) continue;
      if (
        colDef.aliases.some(
          (alias) => norm === alias || norm.includes(alias)
        )
      ) {
        colIndexByKey.set(colDef.key, colNumber);
      }
    }
  });

  // Require at least Student Code, Full Name, National ID, Email, Academic Level headers
  const criticalKeys = ['code', 'fullName', 'nationalId', 'email', 'academicLevel'];
  const missingCritical = criticalKeys.filter((k) => !colIndexByKey.has(k));
  if (missingCritical.length > 0) {
    return {
      ok: false,
      message:
        'هيكل أعمدة ملف Excel لا يطابق القالب المعتمد. يرجى تحميل القالب الرسمي والتأكد من وجود أعمدة: كود الطالب، الاسم الكامل، الرقم القومي، البريد الإلكتروني، والفرقة الدراسية.',
    };
  }

  const validRows: StudentImportParsedRow[] = [];
  const rejectedRows: StudentImportErrorRow[] = [];
  const duplicateRows: StudentImportErrorRow[] = [];

  const seenCodes = new Set<string>();
  const seenNationalIds = new Set<string>();
  const seenEmails = new Set<string>();
  const seenAppNumbers = new Set<string>();

  let totalDataRows = 0;

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    const getVal = (key: string): unknown => {
      const idx = colIndexByKey.get(key);
      if (!idx) return '';
      return cellToText(row.getCell(idx));
    };
    const getStr = (key: string): string => String(getVal(key) ?? '').trim();

    // Skip completely blank rows
    const hasAnyValue = STUDENT_EXCEL_COLUMNS.some((c) => getStr(c.key) !== '');
    if (!hasAnyValue) continue;

    totalDataRows++;

    const code = toAsciiDigits(getStr('code')).trim();
    const fullName = getStr('fullName').replace(/\s+/g, ' ');
    const fullNameEnglish = getStr('fullNameEnglish').replace(/\s+/g, ' ');
    const nationalId = toAsciiDigits(getStr('nationalId')).replace(/\s+/g, '');
    const dobRaw = getVal('dateOfBirth');
    const placeOfBirth = getStr('placeOfBirth');
    const genderRaw = getStr('gender');
    const mobileNumber = toAsciiDigits(getStr('mobileNumber')).trim();
    const email = getStr('email').trim().toLowerCase();
    const address = getStr('address');
    const parentName = getStr('parentName').replace(/\s+/g, ' ');
    const parentMobile = toAsciiDigits(getStr('parentMobile')).trim();
    const academicLevelRaw = getStr('academicLevel');
    const applicationNumber = getStr('applicationNumber');
    const appDateRaw = getVal('applicationDate');
    const previousQualification = getStr('previousQualification');
    const previousSchool = getStr('previousSchool');
    const churchName = getStr('churchName');
    const diocese = getStr('diocese');
    const confessionFather = getStr('confessionFather');
    const studentStatusRaw = getStr('studentStatus');
    const admissionNotes = getStr('admissionNotes');

    const reasons: string[] = [];
    let isDuplicate = false;
    let duplicateScope: 'file' | 'database' | undefined;

    if (!code) reasons.push('كود الطالب مطلوب');
    if (!fullName || fullName.length < 3) reasons.push('الاسم الكامل بالعربية مطلوب (3 أحرف على الأقل)');
    if (!nationalId) {
      reasons.push('الرقم القومي مطلوب');
    } else if (!/^\d{10,14}$/.test(nationalId)) {
      reasons.push('الرقم القومي يجب أن يتكون من أرقام صحيحة (14 رقماً)');
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      reasons.push('البريد الإلكتروني غير صالح');
    }

    const levelParsed = parseAcademicLevelInput(academicLevelRaw);
    if (!levelParsed) {
      reasons.push(
        `الفرقة الدراسية غير صالحة (${academicLevelRaw || 'فارغة'}). القيم المسموحة: الأولى، الثانية، الثالثة، الرابعة`
      );
    }

    const statusParsed = normalizeAcademicStatusInput(studentStatusRaw);
    if (!statusParsed) {
      reasons.push(`حالة الطالب غير صالحة (${studentStatusRaw})`);
    } else if (statusParsed === 'Graduate') {
      reasons.push('لا يمكن استيراد طلاب جدد بحالة "خريج" مباشرة بدون سجل تخرج معتمد');
    }

    const dobCheck = normalizeDateInput(dobRaw);
    if (requiredConfig.requireDateOfBirth && !dobCheck.value) {
      reasons.push('تاريخ الميلاد مطلوب حسب إعدادات القبول');
    } else if (dobCheck.value && (!dobCheck.valid || !isDateInPast(dobCheck.value))) {
      reasons.push('تاريخ الميلاد غير صالح');
    }

    const appDateCheck = normalizeDateInput(appDateRaw);
    if (requiredConfig.requireApplicationDate && !appDateCheck.value) {
      reasons.push('تاريخ تقديم الطلب مطلوب حسب إعدادات القبول');
    } else if (appDateCheck.value && !appDateCheck.valid) {
      reasons.push('تاريخ تقديم الطلب غير صالح');
    }

    const genderNorm = normalizeGenderInput(genderRaw);
    if (requiredConfig.requireGender && !genderNorm) {
      reasons.push('النوع مطلوب حسب إعدادات القبول');
    } else if (genderNorm === null) {
      reasons.push(`قيمة النوع غير صالحة (${genderRaw})`);
    }

    if (requiredConfig.requireMobileNumber && !mobileNumber) {
      reasons.push('رقم الموبايل مطلوب حسب إعدادات القبول');
    } else if (mobileNumber && !isValidPhoneNumber(mobileNumber)) {
      reasons.push('رقم الموبايل غير صالح (8 إلى 15 رقماً)');
    }

    if (requiredConfig.requireParentMobile && !parentMobile) {
      reasons.push('موبايل ولي الأمر مطلوب حسب إعدادات القبول');
    } else if (parentMobile && !isValidPhoneNumber(parentMobile)) {
      reasons.push('موبايل ولي الأمر غير صالح (8 إلى 15 رقماً)');
    }

    if (requiredConfig.requireFullNameEnglish && !fullNameEnglish) reasons.push('الاسم بالإنجليزية مطلوب');
    if (requiredConfig.requirePlaceOfBirth && !placeOfBirth) reasons.push('محل الميلاد مطلوب');
    if (requiredConfig.requireAddress && !address) reasons.push('العنوان مطلوب');
    if (requiredConfig.requireParentName && !parentName) reasons.push('اسم ولي الأمر مطلوب');
    if (requiredConfig.requireApplicationNumber && !applicationNumber) reasons.push('رقم طلب الالتحاق مطلوب');
    if (requiredConfig.requirePreviousQualification && !previousQualification) reasons.push('المؤهل الدراسي السابق مطلوب');
    if (requiredConfig.requirePreviousSchool && !previousSchool) reasons.push('المدرسة / المعهد السابق مطلوب');
    if (requiredConfig.requireChurchName && !churchName) reasons.push('اسم الكنيسة مطلوب');
    if (requiredConfig.requireDiocese && !diocese) reasons.push('الإيبارشية مطلوبة');
    if (requiredConfig.requireConfessionFather && !confessionFather) reasons.push('اسم أب الاعتراف مطلوب');

    // Duplicate checks: in-file and in-DB (never overwrite existing students!)
    const codeKey = code.toLowerCase();
    const appNumKey = applicationNumber.toLowerCase();

    if (code && seenCodes.has(codeKey)) {
      isDuplicate = true;
      duplicateScope = 'file';
      reasons.push(`كود الطالب (${code}) مكرر داخل ملف Excel`);
    } else if (code && existingCodes.has(codeKey)) {
      isDuplicate = true;
      duplicateScope = 'database';
      reasons.push(`كود الطالب (${code}) مسجل بالفعل في قاعدة البيانات`);
    }

    if (nationalId && seenNationalIds.has(nationalId)) {
      isDuplicate = true;
      duplicateScope = duplicateScope ?? 'file';
      reasons.push(`الرقم القومي (${nationalId}) مكرر داخل ملف Excel`);
    } else if (nationalId && existingNationalIds.has(nationalId)) {
      isDuplicate = true;
      duplicateScope = duplicateScope ?? 'database';
      reasons.push(`الرقم القومي (${nationalId}) مسجل بالفعل في قاعدة البيانات`);
    }

    if (email && seenEmails.has(email)) {
      isDuplicate = true;
      duplicateScope = duplicateScope ?? 'file';
      reasons.push(`البريد الإلكتروني (${email}) مكرر داخل ملف Excel`);
    } else if (email && existingEmails.has(email)) {
      isDuplicate = true;
      duplicateScope = duplicateScope ?? 'database';
      reasons.push(`البريد الإلكتروني (${email}) مسجل بالفعل في قاعدة البيانات`);
    }

    if (applicationNumber && seenAppNumbers.has(appNumKey)) {
      isDuplicate = true;
      duplicateScope = duplicateScope ?? 'file';
      reasons.push(`رقم طلب الالتحاق (${applicationNumber}) مكرر داخل ملف Excel`);
    } else if (applicationNumber && existingApplicationNumbers.has(appNumKey)) {
      isDuplicate = true;
      duplicateScope = duplicateScope ?? 'database';
      reasons.push(`رقم طلب الالتحاق (${applicationNumber}) مسجل بالفعل في قاعدة البيانات`);
    }

    if (code) seenCodes.add(codeKey);
    if (nationalId) seenNationalIds.add(nationalId);
    if (email) seenEmails.add(email);
    if (applicationNumber) seenAppNumbers.add(appNumKey);

    if (reasons.length > 0) {
      const errObj: StudentImportErrorRow = {
        row: rowNumber,
        code,
        fullName,
        nationalId,
        email,
        isDuplicate,
        duplicateScope,
        reasons,
      };
      if (isDuplicate) {
        duplicateRows.push(errObj);
      } else {
        rejectedRows.push(errObj);
      }
      continue;
    }

    // Hash password on server immediately — never store plain-text password
    const rowPasswordHash =
      defaultHashedPassword ||
      hashPassword(`${crypto.randomBytes(16).toString('hex')}Aa1!`);

    validRows.push({
      row: rowNumber,
      code,
      fullName,
      fullNameEnglish,
      nationalId,
      dateOfBirth: dobCheck.value,
      placeOfBirth,
      gender: genderNorm ?? '',
      mobileNumber,
      email,
      address,
      parentName,
      parentMobile,
      gradeId: levelParsed!.gradeId,
      gradeLabel: levelParsed!.label,
      applicationNumber,
      applicationDate: appDateCheck.value,
      previousQualification,
      previousSchool,
      churchName,
      diocese,
      confessionFather,
      academicStatus: statusParsed ?? 'Active',
      admissionStatus: 'Accepted',
      admissionNotes,
      passwordHash: rowPasswordHash,
    });
  }

  if (totalDataRows === 0) {
    return { ok: false, message: 'الملف لا يحتوي على أي صفوف بيانات للاستيراد.' };
  }

  const canImport =
    validRows.length > 0 && rejectedRows.length === 0 && duplicateRows.length === 0;

  return {
    ok: true,
    preview: {
      totalDataRows,
      validRows,
      rejectedRows,
      duplicateRows,
      canImport,
      fileName: path.basename(fileName || 'students.xlsx'),
      uploadedAt: new Date().toISOString(),
    },
  };
}

export function formatAcademicStatusArabic(status: AcademicStatus): string {
  return getAcademicStatusMeta(status).label;
}

export function formatGraduationSummaryYear(year: number | null | undefined): string {
  return year ? formatAcademicYearLabel(year) : 'غير محدد';
}

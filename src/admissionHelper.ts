import path from 'path';

export type AdmissionStatus = 'Pending' | 'Accepted' | 'Rejected';

export type AdmissionDocKey =
  | 'recommendationLetter'
  | 'nationalIdImage'
  | 'personalPhoto'
  | 'qualificationCertificate';

export interface AdmissionDocumentMeta {
  docKey: AdmissionDocKey;
  label: string;
  storedFilename: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface AdmissionHistoryEntry {
  id: number;
  admissionRequestId: number;
  fromStatus: AdmissionStatus | null;
  toStatus: AdmissionStatus;
  actionLabel: string;
  note: string;
  changedBy: string;
  changedAt: string;
}

export interface AdmissionRequest {
  id: number;
  requestCode: string;
  fullName: string;
  phone: string;
  normalizedPhone: string;
  dateOfBirth: string;
  qualification: string;
  church: string;
  diocese: string;
  serviceName: string;
  confessionFather: string;
  status: AdmissionStatus;
  adminNote: string;
  rejectionReason: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdStudentId: number | null;
  documents: Record<AdmissionDocKey, AdmissionDocumentMeta>;
  submittedAt: string;
  updatedAt: string;
  history: AdmissionHistoryEntry[];
}

export const MAX_ADMISSION_FILE_BYTES = 5 * 1024 * 1024; // 5 MB per document

export const ADMISSION_DOC_SPECS: Record<
  AdmissionDocKey,
  {
    label: string;
    allowedExts: string[];
    acceptAttr: string;
    hint: string;
  }
> = {
  recommendationLetter: {
    label: 'جواب التذكية',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp',
    hint: 'PDF أو صورة (JPG, PNG, WEBP) - بحد أقصى 5 ميجابايت',
  },
  nationalIdImage: {
    label: 'صورة البطاقة الشخصية',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp',
    hint: 'PDF أو صورة (JPG, PNG, WEBP) - بحد أقصى 5 ميجابايت',
  },
  personalPhoto: {
    label: 'صورة شخصية',
    allowedExts: ['.jpg', '.jpeg', '.png', '.webp'],
    acceptAttr: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    hint: 'صورة حديثة (JPG, PNG, WEBP) - بحد أقصى 5 ميجابايت',
  },
  qualificationCertificate: {
    label: 'شهادة المؤهل الدراسي',
    allowedExts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
    acceptAttr: '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp',
    hint: 'PDF أو صورة (JPG, PNG, WEBP) - بحد أقصى 5 ميجابايت',
  },
};

export const PRIVATE_ADMISSIONS_DIR = path.join(process.cwd(), 'private_uploads', 'admissions');
export const ADMISSION_IMAGES_DIR = path.join(process.cwd(), 'wwwroot', 'images', 'admissions');
const ADMISSION_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export function isAdmissionImageFilename(filename: string): boolean {
  return ADMISSION_IMAGE_EXTS.has(path.extname(String(filename ?? '')).toLowerCase());
}

export function toAsciiDigits(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

export function normalizePhoneDigits(raw: string): string {
  const ascii = toAsciiDigits(raw).trim();
  let digits = ascii.replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  return digits;
}

export function formatPhoneForWhatsApp(raw: string): string {
  const digits = normalizePhoneDigits(raw);
  if (!digits) return '';
  // Egyptian mobile numbers: 010/011/012/015 (11 digits) -> 201...
  if (/^01[0125]\d{8}$/.test(digits)) {
    return `20${digits.slice(1)}`;
  }
  // Egyptian landline or local 0-prefixed number (9-11 digits) -> 20...
  if (/^0\d{8,10}$/.test(digits)) {
    return `20${digits.slice(1)}`;
  }
  return digits;
}

export function formatPhoneForTel(raw: string): string {
  const trimmed = toAsciiDigits(raw).trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (/^01[0125]\d{8}$/.test(digits)) return `+20${digits.slice(1)}`;
  return digits;
}

export function isValidPhoneNumber(raw: string): boolean {
  const digits = normalizePhoneDigits(raw);
  return digits.length >= 8 && digits.length <= 15;
}

export function detectFileFormatByMagicBytes(
  buffer: Buffer
): { ext: string; mime: string } | null {
  if (!buffer || buffer.length < 4) return null;

  // PDF: %PDF-
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { ext: '.pdf', mime: 'application/pdf' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }

  return null;
}

export function validateUploadedDocument(
  docKey: AdmissionDocKey,
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined
): { ok: true; ext: string; mime: string } | { ok: false; message: string } {
  const spec = ADMISSION_DOC_SPECS[docKey];
  if (!file || !file.buffer || file.size <= 0) {
    return { ok: false, message: `يرجى إرفاق ملف "${spec.label}".` };
  }

  if (file.size > MAX_ADMISSION_FILE_BYTES) {
    return {
      ok: false,
      message: `حجم ملف "${spec.label}" يتجاوز الحد الأقصى المسموح به (5 ميجابايت).`,
    };
  }

  const origExt = path.extname(file.originalname || '').toLowerCase();
  if (!origExt || !spec.allowedExts.includes(origExt)) {
    return {
      ok: false,
      message: `صيغة ملف "${spec.label}" غير مدعومة. المسموح: ${spec.hint}`,
    };
  }

  const detected = detectFileFormatByMagicBytes(file.buffer);
  if (!detected) {
    return {
      ok: false,
      message: `محتوى ملف "${spec.label}" تالف أو لا يطابق صيغة ملف معتمدة.`,
    };
  }

  const normalizedDetectedExt = detected.ext === '.jpg' && origExt === '.jpeg' ? '.jpeg' : detected.ext;
  if (!spec.allowedExts.includes(normalizedDetectedExt)) {
    return {
      ok: false,
      message: `نوع ملف "${spec.label}" الفعلي غير مسموح لهذا الحقل (${spec.hint}).`,
    };
  }

  return { ok: true, ext: detected.ext, mime: detected.mime };
}

export interface AdmissionTextFields {
  fullName: string;
  phone: string;
  dateOfBirth: string;
  qualification: string;
  church: string;
  diocese: string;
  serviceName: string;
  confessionFather: string;
}

export function validateAdmissionTextFields(rawBody: Record<string, unknown>): {
  values: AdmissionTextFields;
  fieldErrors: Partial<Record<keyof AdmissionTextFields, string>>;
} {
  const clean = (k: string) => String(rawBody[k] ?? '').trim().replace(/\s+/g, ' ');
  const values: AdmissionTextFields = {
    fullName: clean('fullName'),
    phone: toAsciiDigits(String(rawBody.phone ?? '')).trim(),
    dateOfBirth: clean('dateOfBirth'),
    qualification: clean('qualification'),
    church: clean('church'),
    diocese: clean('diocese'),
    serviceName: clean('serviceName'),
    confessionFather: clean('confessionFather'),
  };

  const fieldErrors: Partial<Record<keyof AdmissionTextFields, string>> = {};

  if (!values.fullName || values.fullName.length < 3 || values.fullName.length > 150) {
    fieldErrors.fullName = 'يرجى إدخال الاسم بالكامل (من 3 إلى 150 حرفاً).';
  }

  if (!values.phone || !isValidPhoneNumber(values.phone)) {
    fieldErrors.phone = 'يرجى إدخال رقم تليفون صحيح (من 8 إلى 15 رقماً).';
  }

  if (!values.dateOfBirth || !/^\d{4}-\d{2}-\d{2}$/.test(values.dateOfBirth)) {
    fieldErrors.dateOfBirth = 'يرجى تحديد تاريخ الميلاد بشكل صحيح.';
  } else {
    const dob = new Date(`${values.dateOfBirth}T00:00:00Z`);
    const now = new Date();
    if (Number.isNaN(dob.getTime()) || dob >= now || dob.getUTCFullYear() < 1920) {
      fieldErrors.dateOfBirth = 'تاريخ الميلاد يجب أن يكون تاريخاً صحيحاً في الماضي.';
    }
  }

  if (!values.qualification || values.qualification.length < 2 || values.qualification.length > 200) {
    fieldErrors.qualification = 'يرجى إدخال المؤهل الدراسي.';
  }

  if (!values.church || values.church.length < 2 || values.church.length > 150) {
    fieldErrors.church = 'يرجى إدخال اسم الكنيسة.';
  }

  if (!values.diocese || values.diocese.length < 2 || values.diocese.length > 150) {
    fieldErrors.diocese = 'يرجى إدخال اسم الإيبارشية.';
  }

  if (!values.serviceName || values.serviceName.length < 2 || values.serviceName.length > 150) {
    fieldErrors.serviceName = 'يرجى إدخال اسم الخدمة.';
  }

  if (!values.confessionFather || values.confessionFather.length < 2 || values.confessionFather.length > 150) {
    fieldErrors.confessionFather = 'يرجى إدخال اسم أب الاعتراف.';
  }

  return { values, fieldErrors };
}

export function getAdmissionStatusMeta(status: AdmissionStatus): {
  label: string;
  cssClass: string;
  icon: string;
} {
  switch (status) {
    case 'Accepted':
      return { label: 'مقبول', cssClass: 'adm-status-accepted', icon: 'bi-check-circle-fill' };
    case 'Rejected':
      return { label: 'مرفوض', cssClass: 'adm-status-rejected', icon: 'bi-x-circle-fill' };
    default:
      return { label: 'قيد المراجعة', cssClass: 'adm-status-pending', icon: 'bi-hourglass-split' };
  }
}

function resolveAdmissionFileInDir(dirPath: string, storedFilename: string): string | null {
  const safeName = String(storedFilename ?? '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(dirPath);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function resolvePrivateAdmissionFilePath(storedFilename: string): string | null {
  const targetDir = isAdmissionImageFilename(storedFilename)
    ? ADMISSION_IMAGES_DIR
    : PRIVATE_ADMISSIONS_DIR;
  return resolveAdmissionFileInDir(targetDir, storedFilename);
}

export function resolveLegacyAdmissionFilePath(storedFilename: string): string | null {
  return resolveAdmissionFileInDir(PRIVATE_ADMISSIONS_DIR, storedFilename);
}

export function formatFileSizeArabic(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 بايت';
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} كيلوبايت`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ميجابايت`;
}

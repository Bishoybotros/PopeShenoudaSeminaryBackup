import { encodeOpaqueId } from './security/tokens.js';
import path from 'path';
import { detectFileFormatByMagicBytes } from './admissionHelper.js';

export const AVATARS_IMAGES_DIR = path.join(process.cwd(), 'wwwroot', 'images', 'avatars');
export const LEGACY_PRIVATE_AVATARS_DIR = path.join(process.cwd(), 'private_uploads', 'avatars');
export const PRIVATE_AVATARS_DIR = AVATARS_IMAGES_DIR;
export const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_AVATAR_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

function resolveAvatarInDir(dirPath: string, storedFilename: string): string | null {
  const safeName = String(storedFilename ?? '').trim();
  if (!safeName || !/^[a-zA-Z0-9._-]+$/.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(dirPath);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function resolvePrivateAvatarPath(storedFilename: string): string | null {
  return resolveAvatarInDir(AVATARS_IMAGES_DIR, storedFilename);
}

export function resolveLegacyAvatarPath(storedFilename: string): string | null {
  return resolveAvatarInDir(LEGACY_PRIVATE_AVATARS_DIR, storedFilename);
}

export function validateAvatarUpload(
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined
): { ok: true; ext: string; mime: string } | { ok: false; message: string } {
  if (!file || !file.buffer || file.size <= 0) {
    return { ok: false, message: 'يرجى اختيار صورة صالحة للرفع.' };
  }

  if (file.size > MAX_AVATAR_FILE_BYTES) {
    return {
      ok: false,
      message: 'حجم الصورة الشخصية يتجاوز الحد الأقصى المسموح به (5 ميجابايت).',
    };
  }

  const origExt = path.extname(file.originalname || '').toLowerCase();
  const mimeLower = String(file.mimetype || '').toLowerCase();
  const mimeMap: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
  };

  if (origExt && !ALLOWED_AVATAR_EXTS.includes(origExt)) {
    return {
      ok: false,
      message: 'صيغة الصورة غير مدعومة. الصيغ المسموحة: JPG, JPEG, PNG, WEBP.',
    };
  }

  if (!origExt && !mimeMap[mimeLower]) {
    return {
      ok: false,
      message: 'صيغة الصورة غير مدعومة. الصيغ المسموحة: JPG, JPEG, PNG, WEBP.',
    };
  }

  const detected = detectFileFormatByMagicBytes(file.buffer);
  if (!detected || !ALLOWED_AVATAR_EXTS.includes(detected.ext)) {
    return {
      ok: false,
      message: 'الملف المرفوع ليس صورة صالحة (JPG أو PNG أو WEBP).',
    };
  }

  return { ok: true, ext: detected.ext, mime: detected.mime };
}

/**
 * Enforces standard ASP.NET Core Identity PasswordOptions:
 * - Minimum length: 6 characters (max 100)
 * - At least one lowercase letter (a-z)
 * - At least one uppercase letter (A-Z)
 * - At least one digit (0-9)
 * - At least one non-alphanumeric symbol
 */
export function validateIdentityPasswordPolicy(password: string): {
  valid: boolean;
  errors: string[];
} {
  const pwd = String(password ?? '');
  const errors: string[] = [];

  if (pwd.length < 6) {
    errors.push('يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.');
  }
  if (pwd.length > 100) {
    errors.push('يجب ألا تتجاوز كلمة المرور 100 حرف.');
  }
  if (!/[a-z]/.test(pwd)) {
    errors.push('يجب أن تحتوي كلمة المرور على حرف إنجليزي صغير واحد على الأقل (a-z).');
  }
  if (!/[A-Z]/.test(pwd)) {
    errors.push('يجب أن تحتوي كلمة المرور على حرف إنجليزي كبير واحد على الأقل (A-Z).');
  }
  if (!/[0-9]/.test(pwd)) {
    errors.push('يجب أن تحتوي كلمة المرور على رقم واحد على الأقل (0-9).');
  }
  if (!/[^A-Za-z0-9]/.test(pwd)) {
    errors.push('يجب أن تحتوي كلمة المرور على رمز خاص واحد على الأقل (مثل ! @ # $ % _).');
  }

  return { valid: errors.length === 0, errors };
}

export function validateProfileUpdateFields(rawBody: Record<string, unknown>): {
  fullName: string;
  email: string;
  fieldErrors: { FullName?: string; Email?: string };
} {
  const fullName = String(rawBody.FullName ?? rawBody.fullName ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  const email = String(rawBody.Email ?? rawBody.email ?? '')
    .trim()
    .toLowerCase();

  const fieldErrors: { FullName?: string; Email?: string } = {};

  if (!fullName || fullName.length < 3 || fullName.length > 150) {
    fieldErrors.FullName = 'يرجى إدخال الاسم الكامل بشكل صحيح (من 3 إلى 150 حرفاً).';
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fieldErrors.Email = 'يرجى إدخال بريد إلكتروني صحيح.';
  }

  return { fullName, email, fieldErrors };
}

export function getRoleArabicLabel(roleName: string | null | undefined): string {
  switch (roleName) {
    case 'Admin':
      return 'مدير النظام';
    case 'Doctor':
      return 'عضو هيئة تدريس';
    case 'Student':
      return 'طالب';
    default:
      return roleName || 'مستخدم';
  }
}

export function buildAvatarUrl(userId: number, profilePicture: string | null | undefined): string | null {
  if (!profilePicture) return null;
  return `/Account/Avatar/${encodeOpaqueId('avatar', userId)}?v=${encodeURIComponent(profilePicture)}`;
}

import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { deriveThumbFilename, optimizeUploadedImage } from '../imageService.js';
import { requireAuth, setFlash } from '../middleware/auth.js';
import {
  getOrCreateCsrfToken,
  sensitiveActionRateLimiter,
  verifyCsrfAfterMulter,
} from '../middleware/security.js';
import { hashPassword, verifyPassword } from '../password.js';
import {
  MAX_AVATAR_FILE_BYTES,
  PRIVATE_AVATARS_DIR,
  buildAvatarUrl,
  getRoleArabicLabel,
  resolveLegacyAvatarPath,
  resolvePrivateAvatarPath,
  validateAvatarUpload,
  validateIdentityPasswordPolicy,
  validateProfileUpdateFields,
} from '../profileHelper.js';
import {
  evaluateStudentSubjectStatuses,
  formatPromotionDecisionLabel,
} from '../promotionHelper.js';
import { repo } from '../repo.js';

fs.mkdirSync(PRIVATE_AVATARS_DIR, { recursive: true });

const uploadAvatar = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AVATAR_FILE_BYTES + 1024, // let validateAvatarUpload produce clean Arabic message up to 5MB
    files: 1,
  },
});

function wantsJson(req: Request): boolean {
  const xhr = String(req.get('x-requested-with') ?? '').toLowerCase() === 'xmlhttprequest';
  const accept = String(req.get('accept') ?? '').toLowerCase();
  return xhr || accept.includes('application/json');
}

function handleAvatarMulter(req: Request, res: Response, next: NextFunction) {
  uploadAvatar.single('avatar')(req, res, (err: any) => {
    if (err) {
      const msg =
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'حجم الصورة الشخصية يتجاوز الحد الأقصى المسموح به (5 ميجابايت).'
          : 'حدث خطأ أثناء رفع الصورة الشخصية.';
      if (wantsJson(req)) {
        return res.status(400).json({ ok: false, message: msg });
      }
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect('/Profile');
    }
    next();
  });
}

function safeDeleteOldAvatar(previousFilename: string | null, newFilename: string | null) {
  if (!previousFilename || previousFilename === newFilename) return;
  const thumbName = deriveThumbFilename(previousFilename);
  const pathsToDelete = [
    resolvePrivateAvatarPath(previousFilename),
    resolveLegacyAvatarPath(previousFilename),
    resolvePrivateAvatarPath(thumbName),
    resolveLegacyAvatarPath(thumbName),
  ];
  for (const target of pathsToDelete) {
    if (target && fs.existsSync(target)) {
      try {
        fs.unlinkSync(target);
      } catch {
        // ignore cleanup failures
      }
    }
  }
}

const router = Router();

router.get(['/Profile', '/Account/Profile'], requireAuth, async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const user = await repo.getUserById(userId);
    if (!user) return res.redirect('/Account/Login');

    let carriedOverSubjects: ReturnType<typeof evaluateStudentSubjectStatuses>['carriedOverSubjects'] = [];
    let promotionHistory: Awaited<ReturnType<typeof repo.getStudentPromotionHistory>> = [];
    if (user.roleId === 3) {
      const [attempts, allSubjects, hist] = await Promise.all([
        repo.getStudentAttemptsByStudentId(userId),
        repo.getAllSubjects(),
        repo.getStudentPromotionHistory(userId),
      ]);
      const summary = evaluateStudentSubjectStatuses({
        studentId: userId,
        currentGradeId: user.gradeId,
        attempts,
        subjectsCatalog: allSubjects,
      });
      carriedOverSubjects = summary.carriedOverSubjects;
      promotionHistory = hist;
    }

    res.render('profile/index', {
      title: 'الملف الشخصي',
      user,
      roleLabel: getRoleArabicLabel(user.role?.name),
      avatarUrl: buildAvatarUrl(user.id, user.profilePicture),
      fieldErrors: {} as Record<string, string>,
      formError: null as string | null,
      carriedOverSubjects,
      promotionHistory,
      formatPromotionDecisionLabel,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/Profile/Update', requireAuth, async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const existing = await repo.getUserById(userId);
    if (!existing) return res.redirect('/Account/Login');

    const { fullName, email, fieldErrors } = validateProfileUpdateFields(req.body ?? {});

    if (!fieldErrors.Email) {
      const conflict = await repo.checkUserEmailOrCodeConflict(email, '', userId);
      if (conflict.emailExists) {
        fieldErrors.Email = 'البريد الإلكتروني مستخدم بالفعل لحساب آخر.';
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).render('profile/index', {
        title: 'الملف الشخصي',
        user: {
          ...existing,
          fullName: fullName || existing.fullName,
          email: email || existing.email,
        },
        roleLabel: getRoleArabicLabel(existing.role?.name),
        avatarUrl: buildAvatarUrl(existing.id, existing.profilePicture),
        fieldErrors,
        formError: 'يرجى مراجعة الحقول المطلوبة.',
        carriedOverSubjects: [],
        promotionHistory: [],
        formatPromotionDecisionLabel,
      });
    }

    await repo.updateUserProfile(userId, { fullName, email });
    req.session.fullName = fullName;
    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم تحديث بيانات الملف الشخصي بنجاح.',
    });
    res.redirect('/Profile');
  } catch (err) {
    next(err);
  }
});

router.post('/Profile/Avatar', requireAuth, handleAvatarMulter, verifyCsrfAfterMulter, async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const validation = validateAvatarUpload(req.file);

    if (!validation.ok) {
      if (wantsJson(req)) {
        return res.status(400).json({ ok: false, message: validation.message });
      }
      setFlash(req, { alertType: 'error', alertMessage: validation.message });
      return res.redirect('/Profile');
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
      const msg = 'تعذر معالجة الصورة المرفوعة. يرجى التأكد من سلامة ملف الصورة.';
      if (wantsJson(req)) {
        return res.status(400).json({ ok: false, message: msg });
      }
      setFlash(req, { alertType: 'error', alertMessage: msg });
      return res.redirect('/Profile');
    }

    fs.mkdirSync(PRIVATE_AVATARS_DIR, { recursive: true });
    const storedFilename = `u${userId}_${crypto.randomUUID()}${optimized.mainExt}`;
    const targetPath = path.join(PRIVATE_AVATARS_DIR, storedFilename);
    fs.writeFileSync(targetPath, optimized.mainBuffer);

    if (optimized.thumbBuffer) {
      const thumbPath = path.join(PRIVATE_AVATARS_DIR, deriveThumbFilename(storedFilename));
      fs.writeFileSync(thumbPath, optimized.thumbBuffer);
    }

    const { updated, previousFilename } = await repo.updateUserAvatar(userId, storedFilename);
    if (!updated) {
      safeDeleteOldAvatar(storedFilename, null);
      if (wantsJson(req)) {
        return res.status(404).json({ ok: false, message: 'المستخدم غير موجود.' });
      }
      return res.redirect('/Account/Login');
    }

    safeDeleteOldAvatar(previousFilename, storedFilename);
    req.session.profilePicture = storedFilename;

    const newAvatarUrl = buildAvatarUrl(userId, storedFilename);
    if (wantsJson(req)) {
      return res.json({
        ok: true,
        message: 'تم تحديث الصورة الشخصية بنجاح.',
        avatarUrl: newAvatarUrl,
        optimizedBytes: optimized.optimizedSizeBytes,
        originalBytes: optimized.originalSizeBytes,
      });
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم تحديث الصورة الشخصية بنجاح.',
    });
    res.redirect('/Profile');
  } catch (err) {
    next(err);
  }
});

router.post(['/Profile/Avatar/Delete', '/Profile/RemoveAvatar'], requireAuth, async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const { updated, previousFilename } = await repo.updateUserAvatar(userId, null);
    if (updated) {
      safeDeleteOldAvatar(previousFilename, null);
    }
    req.session.profilePicture = null;

    if (wantsJson(req)) {
      return res.json({
        ok: true,
        message: 'تمت إزالة الصورة الشخصية والعودة للصورة الافتراضية.',
      });
    }

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تمت إزالة الصورة الشخصية والعودة للصورة الافتراضية.',
    });
    res.redirect('/Profile');
  } catch (err) {
    next(err);
  }
});

router.get(
  ['/Account/ChangePassword', '/Account/Settings', '/Profile/ChangePassword'],
  requireAuth,
  async (req, res, next) => {
    try {
      const user = await repo.getUserById(req.session.userId!);
      if (!user) return res.redirect('/Account/Login');

      res.render('profile/changePassword', {
        title: 'تغيير كلمة المرور وإعدادات الحساب',
        user,
        roleLabel: getRoleArabicLabel(user.role?.name),
        errors: [] as string[],
        fieldErrors: {} as Record<string, string>,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  ['/Account/ChangePassword', '/Profile/ChangePassword'],
  requireAuth,
  sensitiveActionRateLimiter,
  async (req, res, next) => {
    try {
      const userId = req.session.userId!;
      const user = await repo.getUserById(userId);
      if (!user) return res.redirect('/Account/Login');

      const currentPassword = String(req.body.CurrentPassword ?? req.body.currentPassword ?? '');
      const newPassword = String(req.body.NewPassword ?? req.body.newPassword ?? '');
      const confirmPassword = String(req.body.ConfirmPassword ?? req.body.confirmPassword ?? '');

      const errors: string[] = [];
      const fieldErrors: Record<string, string> = {};

      if (!currentPassword) {
        fieldErrors.CurrentPassword = 'يرجى إدخال كلمة المرور الحالية.';
      }
      if (!newPassword) {
        fieldErrors.NewPassword = 'يرجى إدخال كلمة المرور الجديدة.';
      }
      if (!confirmPassword) {
        fieldErrors.ConfirmPassword = 'يرجى تأكيد كلمة المرور الجديدة.';
      }

      if (currentPassword && !verifyPassword(currentPassword, user.passwordHash)) {
        fieldErrors.CurrentPassword = 'كلمة المرور الحالية غير صحيحة.';
      }

      if (newPassword && confirmPassword && newPassword !== confirmPassword) {
        fieldErrors.ConfirmPassword = 'كلمة المرور الجديدة وتأكيدها غير متطابقين.';
      }

      if (newPassword && currentPassword && newPassword === currentPassword && !fieldErrors.CurrentPassword) {
        fieldErrors.NewPassword = 'يجب أن تختلف كلمة المرور الجديدة عن كلمة المرور الحالية.';
      }

      if (newPassword) {
        const policy = validateIdentityPasswordPolicy(newPassword);
        if (!policy.valid) {
          errors.push(...policy.errors);
          if (!fieldErrors.NewPassword) {
            fieldErrors.NewPassword = policy.errors[0];
          }
        }
      }

      if (errors.length > 0 || Object.keys(fieldErrors).length > 0) {
        return res.status(400).render('profile/changePassword', {
          title: 'تغيير كلمة المرور وإعدادات الحساب',
          user,
          roleLabel: getRoleArabicLabel(user.role?.name),
          errors,
          fieldErrors,
        });
      }

      const newHash = hashPassword(newPassword);
      await repo.updateUserPassword(userId, newHash);

      const preservedUser = {
        userId: user.id,
        role: user.role?.name,
        fullName: user.fullName,
        profilePicture: user.profilePicture ?? null,
      };
      req.session.regenerate((regenErr) => {
        if (regenErr) return next(regenErr);
        req.session.userId = preservedUser.userId;
        req.session.role = preservedUser.role;
        req.session.fullName = preservedUser.fullName;
        req.session.profilePicture = preservedUser.profilePicture;
        getOrCreateCsrfToken(req);
        setFlash(req, {
          alertType: 'success',
          alertMessage: 'تم تغيير كلمة المرور بنجاح، وما زال حسابك مسجّلاً للدخول.',
        });
        req.session.save((saveErr) => {
          if (saveErr) return next(saveErr);
          return res.redirect('/Account/ChangePassword');
        });
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;

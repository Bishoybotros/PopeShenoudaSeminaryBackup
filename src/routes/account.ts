import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { deriveThumbFilename } from '../imageService.js';
import { requireAuth } from '../middleware/auth.js';
import {
  getOrCreateCsrfToken,
  isLoginRateLimited,
  recordFailedLoginAttempt,
  resetLoginRateLimit,
} from '../middleware/security.js';
import { verifyPassword } from '../password.js';
import { resolveLegacyAvatarPath, resolvePrivateAvatarPath } from '../profileHelper.js';
import { repo } from '../repo.js';
import { decodeOpaqueId } from '../security/tokens.js';

const router = Router();

function getPostLoginRedirect(roleName: string | undefined): string {
  if (roleName === 'Admin') return '/Admin/Dashboard';
  if (roleName === 'Student') return '/Student/Dashboard';
  if (roleName === 'Doctor') return '/Profile';
  return '/Home/Index';
}

router.get('/Account/Login', (req, res) => {
  if (req.session.userId && req.session.role) {
    return res.redirect(getPostLoginRedirect(req.session.role));
  }
  res.render('account/login', {
    title: 'تسجيل الدخول',
    email: '',
    errors: [] as string[],
    fieldErrors: {} as Record<string, string>,
  });
});

router.post('/Account/Login', async (req, res, next) => {
  try {
    const rawEmail = String(req.body.Email ?? req.body.email ?? '').trim().toLowerCase();
    const password = String(req.body.Password ?? req.body.password ?? '');

    const errors: string[] = [];
    const fieldErrors: Record<string, string> = {};

    const limitCheck = isLoginRateLimited(req, rawEmail);
    if (limitCheck.limited) {
      res.setHeader('Retry-After', String(limitCheck.retryAfterSec));
      return res.status(429).render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors: ['تم تجاوز الحد المسموح من محاولات تسجيل الدخول الفاشلة. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.'],
        fieldErrors: {},
      });
    }

    if (!rawEmail) {
      fieldErrors.Email = 'برجاء إدخال البريد الإلكتروني';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      fieldErrors.Email = 'صيغة البريد الإلكتروني غير صحيحة';
    }

    if (!password) {
      fieldErrors.Password = 'برجاء إدخال كلمة المرور';
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors,
        fieldErrors,
      });
    }

    const user = await repo.findUserByEmail(rawEmail);
    if (!user || !user.role) {
      recordFailedLoginAttempt(req, rawEmail);
      errors.push('Invalid email or password');
      return res.status(401).render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors,
        fieldErrors,
      });
    }

    const valid = verifyPassword(password, user.passwordHash);
    if (!valid) {
      recordFailedLoginAttempt(req, rawEmail);
      errors.push('Invalid email or password');
      return res.status(401).render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors,
        fieldErrors,
      });
    }

    resetLoginRateLimit(req, rawEmail);
    const targetRoleName = user.role.name;

    req.session.regenerate((regenErr) => {
      if (regenErr) return next(regenErr);
      req.session.userId = user.id;
      req.session.role = targetRoleName;
      req.session.fullName = user.fullName;
      req.session.profilePicture = user.profilePicture ?? null;
      getOrCreateCsrfToken(req);

      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        return res.redirect(getPostLoginRedirect(targetRoleName));
      });
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Account/Avatar/:userToken', requireAuth, async (req, res, next) => {
  try {
    const targetUserId = decodeOpaqueId('avatar', req.params.userToken);
    if (!targetUserId) {
      return res.status(404).send('Not found');
    }

    if (req.session.userId !== targetUserId && req.session.role !== 'Admin') {
      return res.status(403).send('Forbidden');
    }

    const user = await repo.getUserById(targetUserId);
    if (!user) {
      return res.status(404).send('Not found');
    }

    if (user.profilePicture) {
      const wantThumb = String(req.query.size ?? '') === 'thumb';
      const candidates: Array<string | null> = [];
      if (wantThumb) {
        const thumbName = deriveThumbFilename(user.profilePicture);
        candidates.push(resolvePrivateAvatarPath(thumbName), resolveLegacyAvatarPath(thumbName));
      }
      candidates.push(
        resolvePrivateAvatarPath(user.profilePicture),
        resolveLegacyAvatarPath(user.profilePicture)
      );
      const filePath = candidates.find((p) => p && fs.existsSync(p)) ?? null;
      if (filePath) {
        const ext = path.extname(filePath).toLowerCase();
        const mimeMap: Record<string, string> = {
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.png': 'image/png',
          '.webp': 'image/webp',
        };
        res.setHeader('Content-Type', mimeMap[ext] || 'image/jpeg');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.sendFile(filePath);
      }
    }

    const initial = (user.fullName?.trim()?.[0] || '؟')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#5C4033"/>
      <stop offset="100%" stop-color="#A67B5B"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="64" fill="url(#bg)"/>
  <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#FFFDF9" font-family="sans-serif" font-size="52" font-weight="700">${initial}</text>
</svg>`;
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(svg);
  } catch (err) {
    next(err);
  }
});

router.get('/Account/Logout', (_req, res) => {
  res.setHeader('Allow', 'POST');
  return res.status(405).send('يجب استخدام طلب POST لتسجيل الخروج.');
});

router.post('/Account/Logout', (req, res) => {
  const isHttps =
    req.secure || String(req.get('x-forwarded-proto') ?? '').toLowerCase() === 'https';
  req.session.destroy(() => {
    res.clearCookie('pss.sid', {
      path: '/',
      httpOnly: true,
      sameSite: 'none',
      secure: isHttps,
    });
    res.redirect('/Account/Login');
  });
});

router.get('/Account/AccessDenied', (_req, res) => {
  res.status(403).render('account/accessDenied', {
    title: 'غير مصرح به',
  });
});

export default router;

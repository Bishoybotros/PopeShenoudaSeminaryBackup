import { Router } from 'express';
import { verifyPassword } from '../password.js';
import { repo } from '../repo.js';

const router = Router();

router.get('/Account/Login', (_req, res) => {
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

    if (!rawEmail) {
      fieldErrors.Email = 'برجاء إدخال البريد الإلكتروني';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      fieldErrors.Email = 'صيغة البريد الإلكتروني غير صحيحة';
    }

    if (!password) {
      fieldErrors.Password = 'برجاء إدخال كلمة المرور';
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors,
        fieldErrors,
      });
    }

    const user = await repo.findUserByEmail(rawEmail);
    if (!user || !user.role) {
      errors.push('Invalid email or password');
      return res.render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors,
        fieldErrors,
      });
    }

    const valid = verifyPassword(password, user.passwordHash);
    if (!valid) {
      errors.push('Invalid email or password');
      return res.render('account/login', {
        title: 'تسجيل الدخول',
        email: rawEmail,
        errors,
        fieldErrors,
      });
    }

    req.session.userId = user.id;
    req.session.role = user.role.name;
    req.session.fullName = user.fullName;

    if (user.role.name === 'Admin') return res.redirect('/Admin/Dashboard');
    if (user.role.name === 'Student') return res.redirect('/Student/Dashboard');
    return res.redirect('/Home/Index');
  } catch (err) {
    next(err);
  }
});

router.get('/Account/Logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/Account/Login');
  });
});

router.post('/Account/Logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/Account/Login');
  });
});

router.get('/Account/AccessDenied', (_req, res) => {
  res.status(403).render('account/accessDenied', {
    title: 'غير مصرح به',
  });
});

export default router;

import crypto from 'crypto';
import express from 'express';
import session from 'express-session';
import path from 'path';
import { attachLocals } from './src/middleware/auth.js';
import { isSqlConfigured } from './src/db.js';
import homeRoutes from './src/routes/home.js';
import accountRoutes from './src/routes/account.js';
import studentRoutes from './src/routes/student.js';
import adminRoutes from './src/routes/admin.js';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(process.cwd(), 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(process.cwd(), 'wwwroot')));

app.use(
  session({
    secret: sessionSecret,
    proxy: true,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'none',
      secure: 'auto',
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

// Same-origin verification for authenticated state-changing requests
app.use((req, res, next) => {
  if (
    req.session.userId &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())
  ) {
    const origin = req.get('origin');
    const host = req.get('x-forwarded-host') || req.get('host');
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host) {
          return res.status(403).send('Forbidden cross-origin request');
        }
      } catch {
        return res.status(403).send('Invalid request origin');
      }
    }
  }
  next();
});

app.use(attachLocals);

app.use(homeRoutes);
app.use(accountRoutes);
app.use(studentRoutes);
app.use(adminRoutes);

app.use((_req, res) => {
  res.status(404).render('home/index', {
    title: 'الصفحة الرئيسية',
    description: 'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
  });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled request error:', err);
  res.status(500).send('حدث خطأ أثناء معالجة الطلب.');
});

app.listen(PORT, '0.0.0.0', () => {
  const mode = isSqlConfigured() ? 'SQL Server' : 'local preview fallback store';
  console.log(`Pope Shenouda Seminary server listening on http://0.0.0.0:${PORT} (${mode})`);
});

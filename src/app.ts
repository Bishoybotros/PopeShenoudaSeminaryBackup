import crypto from 'crypto';
import express from 'express';
import session from 'express-session';
import path from 'path';
import { attachLocals } from './middleware/auth.js';
import homeRoutes from './routes/home.js';
import accountRoutes from './routes/account.js';
import profileRoutes from './routes/profile.js';
import studentRoutes from './routes/student.js';
import adminRoutes from './routes/admin.js';
import admissionRoutes from './routes/admission.js';
import cmsRoutes from './routes/cms.js';
import searchRoutes from './routes/search.js';
import schedulesRoutes from './routes/schedules.js';
import { repo } from './repo.js';
import { formatAcademicYearLabel } from './gradesHelper.js';
import { resolveStaticThumbWebpUrl, resolveStaticWebpUrl } from './imageService.js';

export function createApp() {
  const app = express();
  const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(process.cwd(), 'views'));

  app.locals.resolveStaticWebpUrl = resolveStaticWebpUrl;
  app.locals.resolveStaticThumbWebpUrl = resolveStaticThumbWebpUrl;
  app.locals.formatAcademicYearLabel = formatAcademicYearLabel;

  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(
    express.static(path.join(process.cwd(), 'wwwroot'), {
      maxAge: '7d',
      etag: true,
      setHeaders: (res, filePath) => {
        if (/\.(webp|jpg|jpeg|png|woff2|ico)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=604800');
        } else if (/\.(js|css)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        }
      },
    })
  );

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
  app.use(profileRoutes);
  app.use(studentRoutes);
  app.use(admissionRoutes);
  app.use(cmsRoutes);
  app.use(searchRoutes);
  app.use(schedulesRoutes);
  app.use(adminRoutes);

  app.use(async (_req, res, next) => {
    try {
      const sections = await repo.getCmsSections('home', 'Published', false);
      const settings = res.locals.siteSettings ?? (await repo.getCmsSettings('Published'));
      res.status(404).render('home/index', {
        title: settings.home_page_title || 'الصفحة الرئيسية',
        description:
          settings.home_meta_description ||
          'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
        sections,
      });
    } catch (err) {
      next(err);
    }
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled request error:', err);
    res.status(500).send('حدث خطأ أثناء معالجة الطلب.');
  });

  return app;
}

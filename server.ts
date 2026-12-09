import express from 'express';
import session from 'express-session';
import path from 'path';
import { attachLocals } from './src/middleware/auth.js';
import homeRoutes from './src/routes/home.js';
import accountRoutes from './src/routes/account.js';
import studentRoutes from './src/routes/student.js';
import adminRoutes from './src/routes/admin.js';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(process.cwd(), 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(process.cwd(), 'wwwroot')));

app.use(
  session({
    secret: process.env.SESSION_SECRET || 'pope-shenouda-seminary-dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Pope Shenouda Seminary server listening on http://0.0.0.0:${PORT}`);
});

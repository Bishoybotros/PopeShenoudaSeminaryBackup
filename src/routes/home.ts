import { Router } from 'express';

const router = Router();

const renderHome = (res: any, view: string, title: string, description?: string) => {
  res.render(view, {
    title,
    description:
      description ??
      'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
    styles: '',
    scripts: '',
  });
};

router.get('/', (_req, res) => {
  renderHome(res, 'home/index', 'الصفحة الرئيسية');
});

router.get('/Home', (_req, res) => {
  renderHome(res, 'home/index', 'الصفحة الرئيسية');
});

router.get('/Home/Index', (_req, res) => {
  renderHome(res, 'home/index', 'الصفحة الرئيسية');
});

router.get('/Home/About', (_req, res) => {
  renderHome(res, 'home/about', 'عن الكلية');
});

router.get('/Home/Teachers', (_req, res) => {
  renderHome(res, 'home/teachers', 'أعضاء هيئة التدريس');
});

router.get('/Home/Student', (_req, res) => {
  renderHome(res, 'home/student', 'عن الكلية');
});

router.get('/Home/Privacy', (_req, res) => {
  renderHome(res, 'home/privacy', 'Privacy Policy');
});

export default router;

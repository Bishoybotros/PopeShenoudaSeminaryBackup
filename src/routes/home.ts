import { Router, type Request, type Response } from 'express';
import { getSectionGalleryImages } from '../cmsHelper.js';
import { repo } from '../repo.js';

const router = Router();

function getStageForRequest(req: Request): 'Draft' | 'Published' {
  return req.query.preview === '1' && req.session.role === 'Admin' ? 'Draft' : 'Published';
}

const renderHomeIndex = async (req: Request, res: Response, next: (err?: unknown) => void) => {
  try {
    const stage = getStageForRequest(req);
    const [sections, settings] = await Promise.all([
      repo.getCmsSections('home', stage, false),
      repo.getCmsSettings(stage),
    ]);
    res.render('home/index', {
      title: settings.home_page_title || 'الصفحة الرئيسية',
      description:
        settings.home_meta_description ||
        'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
      styles: '',
      scripts: '',
      sections,
    });
  } catch (err) {
    next(err);
  }
};

router.get('/', renderHomeIndex);
router.get('/Home', renderHomeIndex);
router.get('/Home/Index', renderHomeIndex);

router.get('/Home/About', async (req, res, next) => {
  try {
    const stage = getStageForRequest(req);
    const [sections, settings] = await Promise.all([
      repo.getCmsSections('about', stage, false),
      repo.getCmsSettings(stage),
    ]);
    res.render('home/about', {
      title: settings.about_page_title || 'عن الكلية',
      description:
        settings.about_meta_description ||
        'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
      styles: '',
      scripts: '',
      sections,
      getSectionGalleryImages,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Home/Teachers', async (req, res, next) => {
  try {
    const stage = getStageForRequest(req);
    const [teachers, settings, homeSections] = await Promise.all([
      repo.getCmsTeachers(stage, false),
      repo.getCmsSettings(stage),
      repo.getCmsSections('home', stage, true),
    ]);
    const alertSection =
      homeSections.find((s) => s.sectionKey === 'duration_alert') ?? null;
    res.render('home/teachers', {
      title: settings.teachers_page_title || 'أعضاء هيئة التدريس',
      description:
        settings.teachers_meta_description ||
        'أعضاء هيئة التدريس بكلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة',
      styles: '',
      scripts: '',
      teachers,
      teachersSubtitle: settings.teachers_page_subtitle || '',
      alertSection,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Home/Student', async (req, res, next) => {
  try {
    const stage = getStageForRequest(req);
    const settings = await repo.getCmsSettings(stage);
    res.render('home/student', {
      title: settings.about_page_title || 'عن الكلية',
      description:
        settings.about_meta_description ||
        'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
      styles: '',
      scripts: '',
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Home/Privacy', (_req, res) => {
  res.render('home/privacy', {
    title: 'Privacy Policy',
    description: 'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
    styles: '',
    scripts: '',
  });
});

export default router;

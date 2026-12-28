import path from 'path';
import { detectFileFormatByMagicBytes } from './admissionHelper.js';

export type CmsStage = 'Draft' | 'Published';
export type CmsPageKey = 'home' | 'about';
export type CmsSectionType =
  | 'hero'
  | 'about_intro'
  | 'media_pair'
  | 'schedule_list'
  | 'alert_banner'
  | 'admission_cta'
  | 'custom_card'
  | 'rich_banner';

export type CmsMediaCategory = 'home' | 'teachers' | 'about' | 'general';

export interface CmsSection {
  uid: string;
  stage: CmsStage;
  pageKey: CmsPageKey;
  sectionKey: string;
  sectionType: CmsSectionType;
  title: string;
  subtitle: string;
  body: string;
  items: string[];
  imageUrl: string;
  secondaryImageUrl: string;
  videoUrl: string;
  ctaText: string;
  ctaUrl: string;
  displayOrder: number;
  isEnabled: boolean;
  updatedAt: string;
}

export interface CmsTeacher {
  uid: string;
  stage: CmsStage;
  name: string;
  academicTitle: string;
  bio: string;
  imageUrl: string;
  thumbUrl: string;
  displayOrder: number;
  isVisible: boolean;
  updatedAt: string;
}

export interface CmsMediaItem {
  id: number;
  title: string;
  category: CmsMediaCategory;
  filename: string;
  thumbFilename: string | null;
  url: string;
  thumbUrl: string;
  mimeType: string;
  sizeBytes: number;
  isSeedAsset: boolean;
  createdAt: string;
}

export interface CmsSettingEntry {
  key: string;
  category: 'header' | 'footer' | 'pages' | 'social';
  label: string;
  draftValue: string;
  publishedValue: string;
  updatedAt: string;
}

export type CmsSiteSettingsMap = Record<string, string>;

export interface CmsPublishState {
  hasUnpublishedChanges: boolean;
  lastPublishedAt: string | null;
  lastPublishedBy: string | null;
  lastDraftUpdatedAt: string | null;
}

export const CMS_IMAGES_DIR = path.join(process.cwd(), 'wwwroot', 'images', 'cms');
export const LEGACY_PRIVATE_CMS_MEDIA_DIR = path.join(process.cwd(), 'private_uploads', 'cms');
export const PRIVATE_CMS_MEDIA_DIR = CMS_IMAGES_DIR;
export const MAX_CMS_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB
const ALLOWED_CMS_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

export function validateCmsImageUpload(
  file: { originalname?: string; mimetype?: string; size?: number; buffer?: Buffer } | undefined
): { ok: true; ext: string; mime: string } | { ok: false; message: string } {
  if (!file || !file.buffer || !file.size || file.size <= 0) {
    return { ok: false, message: 'يرجى اختيار ملف صورة صالح.' };
  }
  if (file.size > MAX_CMS_IMAGE_BYTES) {
    return { ok: false, message: 'حجم الصورة يتجاوز الحد الأقصى المسموح به (8 ميجابايت).' };
  }

  const origExt = path.extname(file.originalname || '').toLowerCase();
  if (origExt && !ALLOWED_CMS_IMAGE_EXTS.includes(origExt)) {
    return { ok: false, message: 'صيغة الصورة غير مدعومة. الصيغ المسموحة: JPG, PNG, WEBP.' };
  }

  const detected = detectFileFormatByMagicBytes(file.buffer);
  if (!detected || !ALLOWED_CMS_IMAGE_EXTS.includes(detected.ext)) {
    return { ok: false, message: 'محتوى الملف لا يطابق صورة صالحة (JPG, PNG, WEBP).' };
  }

  return { ok: true, ext: detected.ext, mime: detected.mime };
}

function resolveFileInDir(dirPath: string, storedFilename: string): string | null {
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

export function resolvePrivateCmsMediaPath(storedFilename: string): string | null {
  return resolveFileInDir(CMS_IMAGES_DIR, storedFilename);
}

export function resolveLegacyCmsMediaPath(storedFilename: string): string | null {
  return resolveFileInDir(LEGACY_PRIVATE_CMS_MEDIA_DIR, storedFilename);
}

export function sanitizeCmsImageUrl(raw: unknown): string {
  const val = String(raw ?? '').trim();
  if (!val) return '';
  if (val.startsWith('/images/') || val.startsWith('/CmsMedia/')) {
    return val;
  }
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return val;
    }
  } catch {
    return '';
  }
  return '';
}

export function sanitizeCmsLinkUrl(raw: unknown): string {
  const val = String(raw ?? '').trim();
  if (!val || val === '#') return '#';
  if (val.startsWith('/') && !val.startsWith('//')) {
    return val;
  }
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return val;
    }
  } catch {
    return '#';
  }
  return '#';
}

export function normalizeYouTubeEmbedUrl(raw: unknown): string {
  const val = String(raw ?? '').trim();
  if (!val) return '';
  try {
    const parsed = new URL(val);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    let videoId = '';

    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    } else if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'm.youtube.com') {
      if (parsed.pathname.startsWith('/embed/')) {
        videoId = parsed.pathname.split('/')[2] ?? '';
      } else if (parsed.pathname === '/watch') {
        videoId = parsed.searchParams.get('v') ?? '';
      } else if (parsed.pathname.startsWith('/shorts/')) {
        videoId = parsed.pathname.split('/')[2] ?? '';
      }
    }

    if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
      return '';
    }
    const si = parsed.searchParams.get('si');
    const cleanHost = host === 'youtube-nocookie.com' ? 'www.youtube-nocookie.com' : 'www.youtube.com';
    const base = `https://${cleanHost}/embed/${videoId}`;
    return si && /^[a-zA-Z0-9_-]{4,40}$/.test(si) ? `${base}?si=${si}` : base;
  } catch {
    return '';
  }
}

export function cleanCmsText(raw: unknown, maxLen = 4000): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

export function parseSectionListItems(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((x) => String(x ?? '').trim())
      .filter(Boolean)
      .slice(0, 40);
  }
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 40);
}

export function getSectionGalleryImages(
  sec: Pick<CmsSection, 'imageUrl' | 'items'>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  if (Array.isArray(sec.items)) {
    for (const raw of sec.items) {
      const clean = sanitizeCmsImageUrl(raw);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }

  if (out.length === 0) {
    const primary = sanitizeCmsImageUrl(sec.imageUrl);
    if (primary) {
      out.push(primary);
    }
  }

  return out;
}

export function formatSectionTypeLabel(type: CmsSectionType): string {
  switch (type) {
    case 'hero':
      return 'صورة الواجهة الرئيسية (Hero)';
    case 'about_intro':
      return 'نبذة تعريفية + فيديو';
    case 'media_pair':
      return 'بطاقتا صور مزدوجة';
    case 'schedule_list':
      return 'قائمة نقاط + صورة جانبية';
    case 'alert_banner':
      return 'تنبيه أو شريط معلومات';
    case 'admission_cta':
      return 'دعوة التقديم الإلكتروني';
    case 'rich_banner':
      return 'قسم نصي بصورة عريضة';
    case 'custom_card':
    default:
      return 'قسم محتوى إضافي';
  }
}

const SEED_TS = '2026-01-01T00:00:00.000Z';

export const SEED_HOME_SECTIONS_BASE: Array<Omit<CmsSection, 'stage' | 'updatedAt'>> = [
  {
    uid: 'home-hero-1',
    pageKey: 'home',
    sectionKey: 'hero',
    sectionType: 'hero',
    title: 'كلية البابا شنودة الثالث الإكليريكية',
    subtitle: 'منارة تعليمية ولاهوتية بشبرا الخيمة',
    body: '',
    items: [],
    imageUrl: '/images/slider/slide-1.jpeg',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 1,
    isEnabled: true,
  },
  {
    uid: 'home-about-2',
    pageKey: 'home',
    sectionKey: 'about',
    sectionType: 'about_intro',
    title: 'منارة لاهوتية تعليمية',
    subtitle: 'نبذة عن الكلية',
    body: 'تُعد كلية البابا شنودة الثالث الإكليريكية من أهم الكليات اللاهوتية، وتقع في شبرا الخيمة داخل كنيسة الشهيد العظيم مار جرجس بمقر مطرانية شبرا الخيمة وتوابعها بجوار المطافئ بمحطة كلية الزراعة. تأسست الكلية سنة 1988 ثم أصدر قداسة البابا شنودة قرار اعتمادها كلية رسمية عام 2002م. تقدم الكلية برنامج بكالوريوس العلوم اللاهوتية المعتمد من الكنيسة.',
    items: [],
    imageUrl: '',
    secondaryImageUrl: '',
    videoUrl: 'https://www.youtube.com/embed/5umtdeIeHJ0?si=T4RZLz8ryrxIJv8s',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 2,
    isEnabled: true,
  },
  {
    uid: 'home-media-pair-3',
    pageKey: 'home',
    sectionKey: 'academy_media_cards',
    sectionType: 'media_pair',
    title: 'فعاليات وإعلانات الكلية',
    subtitle: '',
    body: '',
    items: [],
    imageUrl: '/images/about/about-41.jpeg',
    secondaryImageUrl: '/images/png/davertaisinreg.jpg',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 3,
    isEnabled: true,
  },
  {
    uid: 'home-schedule-4',
    pageKey: 'home',
    sectionKey: 'study_schedule',
    sectionType: 'schedule_list',
    title: 'مواعيد الدراسة ونظام الامتحانات',
    subtitle: '',
    body: '',
    items: [
      'تبدأ الدراسة يوم رأس السنة القبطية في الأول من أكتوبر من كل عام بحفل كبير يرأسه نيافة الأنبا مرقس.',
      'تنتهي الدراسة في النصف الأول من شهر مايو.',
      'أيام الدراسة: السبت – الاثنين – الثلاثاء – الخميس من 5 مساءً حتى 9 مساءً.',
      'يحرم الطالب من دخول الامتحان إذا تجاوز نسبة الغياب عن 25%.',
      'يعتبر الطالب باقياً للإعادة إذا رسب في ثلاث مواد أو أكثر.',
      'امتحانات آخر العام في الأول من مايو.',
      'امتحانات التخلف لسنوات النقل في أول سبتمبر.',
    ],
    imageUrl: '/images/about/about-40.jpeg',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 4,
    isEnabled: true,
  },
  {
    uid: 'home-duration-5',
    pageKey: 'home',
    sectionKey: 'duration_alert',
    sectionType: 'alert_banner',
    title: 'مدة الدراسة والدرجة العلمية',
    subtitle: '',
    body: 'عدد سنوات الدراسة بالكلية أربع سنوات يحصل الطالب بعد اجتيازها بنجاح على بكالوريوس في العلوم اللاهوتية.',
    items: [],
    imageUrl: '',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 5,
    isEnabled: true,
  },
  {
    uid: 'home-admission-cta-6',
    pageKey: 'home',
    sectionKey: 'admission_cta',
    sectionType: 'admission_cta',
    title: 'التقديم الإلكتروني للالتحاق بالكلية الإكليريكية',
    subtitle: '',
    body: 'يمكن للراغبين في الالتحاق بالدراسة اللاهوتية تعبئة استمارة الالتحاق وإرفاق المستندات المطلوبة إلكترونياً للمراجعة من إدارة الكلية.',
    items: [],
    imageUrl: '',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: 'تقديم طلب الالتحاق الآن',
    ctaUrl: '/Admission',
    displayOrder: 6,
    isEnabled: true,
  },
];

export const SEED_ABOUT_SECTIONS_BASE: Array<Omit<CmsSection, 'stage' | 'updatedAt'>> = [
  {
    uid: 'about-story-1',
    pageKey: 'about',
    sectionKey: 'about_story',
    sectionType: 'about_intro',
    title: 'كلية البابا شنودة الثالث الإكليريكية والتعليم اللاهوتي المعتمد',
    subtitle: 'نشأة الكلية وتاريخها',
    body: [
      'تأسست الكلية عام 1988، وبدأت مسيرتها التعليمية وتُعد كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة إحدى فروع الكلية الإكليريكية بالقاهرة، وقد جاءت نشأتها انطلاقًا من معهد البابا شنودة الثالث للعلوم اللاهوتية والخدمة الكنسية بشبرا الخيمة.',
      'وأصدر قداسة البابا المعظم الأنبا شنودة الثالث، بابا الإسكندرية وبطريرك الكرازة المرقسية والرئيس الأعلى للكلية الإكليريكية، قرارًا باعتبار معهد البابا شنودة الثالث للعلوم اللاهوتية والخدمة الكنسية بشبرا الخيمة فرعًا من فروع الكلية الإكليريكية بالقاهرة، تحت اسم «كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة»، وذلك تحت رعاية وإدارة صاحب النيافة الحبر الجليل الأنبا مرقس، أسقف شبرا الخيمة وتوابعها.',
      'وتقوم الكلية بدور تعليمي ولاهوتي في إعداد الدارسين وتقديم الدراسات المرتبطة بالكتاب المقدس والعلوم اللاهوتية والكنسية، وقد نُشرت مواد ومقررات دراسية باسم الكلية في عدد من المجالات، من بينها علم الأبقطي، واللاهوت المقارن، وأسرار الكنيسة السبعة، ودراسة الكتاب المقدس.',
      'وتأتي كلية شبرا الخيمة ضمن فروع الكلية الإكليريكية التي شهدت توسعًا خلال عهد قداسة البابا شنودة الثالث، حيث امتدت الكلية الإكليريكية إلى عدد من الإيبارشيات داخل مصر وخارجها، وكان من بينها فرع شبرا الخيمة.',
    ].join('\n\n'),
    items: [],
    imageUrl: '',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 1,
    isEnabled: true,
  },
  {
    uid: 'about-banner-2',
    pageKey: 'about',
    sectionKey: 'about_banner',
    sectionType: 'hero',
    title: 'صورة مقر الكلية الإكليريكية',
    subtitle: '',
    body: '',
    items: [],
    imageUrl: '/images/slider/slide-5.jpeg',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 2,
    isEnabled: true,
  },
  {
    uid: 'about-details-3',
    pageKey: 'about',
    sectionKey: 'about_details',
    sectionType: 'rich_banner',
    title: 'الكلية الإكليريكية هي كلية لاهوتية كنسية هدفها إعداد الخدام',
    subtitle: '',
    body: '',
    items: [],
    imageUrl: '/images/slider/slide-3.jpeg',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 3,
    isEnabled: true,
  },
  {
    uid: 'about-duration-4',
    pageKey: 'about',
    sectionKey: 'about_duration_alert',
    sectionType: 'alert_banner',
    title: 'مدة الدراسة والدرجة العلمية',
    subtitle: '',
    body: 'عدد سنوات الدراسة بالكلية أربع سنوات يحصل الطالب بعدها على بكالوريوس في العلوم اللاهوتية.',
    items: [],
    imageUrl: '',
    secondaryImageUrl: '',
    videoUrl: '',
    ctaText: '',
    ctaUrl: '',
    displayOrder: 4,
    isEnabled: true,
  },
];

export const SEED_TEACHERS_BASE: Array<Omit<CmsTeacher, 'stage' | 'updatedAt'>> = [
  {
    uid: 'teacher-01',
    name: 'نيافة الحبر الجليل الأنبا مرقس',
    academicTitle: 'مطران شبرا الخيمة وتوابعها وعميد الكلية',
    bio: 'مطران شبرا الخيمة وتوابعها\nعميد كلية البابا شنودة الثالث\nمدرس مادة اللاهوت الروحي',
    imageUrl: '/images/teachers/teacher-1.jpeg',
    thumbUrl: '/images/teachers/teacher-1.jpeg',
    displayOrder: 1,
    isVisible: true,
  },
  {
    uid: 'teacher-02',
    name: 'القمص يوسف صابر',
    academicTitle: 'وكيل كلية البابا شنودة الثالث',
    bio: 'وكيل كلية البابا شنودة الثالث\nمدرس مادتي قوانين كنسية وتاريخ أديان',
    imageUrl: '/images/teachers/teacher-18.jpeg',
    thumbUrl: '/images/teachers/teacher-18.jpeg',
    displayOrder: 2,
    isVisible: true,
  },
  {
    uid: 'teacher-03',
    name: 'القمص ميصائيل يعقوب',
    academicTitle: 'أستاذ العهد القديم',
    bio: 'مدرس مقدمات عهد قديم\nوتفسير العهد القديم والنقد الكتابي',
    imageUrl: '/images/teachers/frmesailyakopjp.jpg',
    thumbUrl: '/images/teachers/frmesailyakopjp.jpg',
    displayOrder: 3,
    isVisible: true,
  },
  {
    uid: 'teacher-04',
    name: 'القمص الدكتور مكاري القمص تادرس',
    academicTitle: 'أستاذ اللاهوت العقيدي',
    bio: 'مدرس مادة اللاهوت العقيدي والنظري',
    imageUrl: '/images/teachers/teacher-9.jpeg',
    thumbUrl: '/images/teachers/teacher-9.jpeg',
    displayOrder: 4,
    isVisible: true,
  },
  {
    uid: 'teacher-05',
    name: 'القمص إبراهيم إبراهيم',
    academicTitle: 'أستاذ تفسير العهد الجديد',
    bio: 'مدرس مادة تفسير عهد جديد',
    imageUrl: '/images/teachers/teacher-5.jpeg',
    thumbUrl: '/images/teachers/teacher-5.jpeg',
    displayOrder: 5,
    isVisible: true,
  },
  {
    uid: 'teacher-06',
    name: 'القس أنطونيوس كمال حلمي',
    academicTitle: 'أستاذ المشورة',
    bio: 'مدرس مادة المشورة',
    imageUrl: '/images/teachers/frantoniouskamalfahmy.png',
    thumbUrl: '/images/teachers/frantoniouskamalfahmy.png',
    displayOrder: 6,
    isVisible: true,
  },
  {
    uid: 'teacher-07',
    name: 'القمص أنطونيوس عزوز',
    academicTitle: 'أستاذ اللاهوت المقارن',
    bio: 'مدرس مادة اللاهوت المقارن والحوارات المسكونية',
    imageUrl: '/images/teachers/teacher-6.jpeg',
    thumbUrl: '/images/teachers/teacher-6.jpeg',
    displayOrder: 7,
    isVisible: true,
  },
  {
    uid: 'teacher-08',
    name: 'القس أندراوس فؤاد',
    academicTitle: 'مدرس اللغة اليونانية',
    bio: 'مدرس مادة اللغة اليونانية',
    imageUrl: '/images/teachers/teacher-3.jpeg',
    thumbUrl: '/images/teachers/teacher-3.jpeg',
    displayOrder: 8,
    isVisible: true,
  },
  {
    uid: 'teacher-09',
    name: 'القس بطرس عاطف',
    academicTitle: 'مدرس اللاهوت الطقسي',
    bio: 'مدرس مادة اللاهوت الطقسي',
    imageUrl: '/images/teachers/teacher-4.jpeg',
    thumbUrl: '/images/teachers/teacher-4.jpeg',
    displayOrder: 9,
    isVisible: true,
  },
  {
    uid: 'teacher-10',
    name: 'القمص إينيانوس صليب',
    academicTitle: 'مدرس العلم والكتاب',
    bio: 'مدرس مادة العلم والكتاب',
    imageUrl: '/images/teachers/teacher-7.jpeg',
    thumbUrl: '/images/teachers/teacher-7.jpeg',
    displayOrder: 10,
    isVisible: true,
  },
  {
    uid: 'teacher-11',
    name: 'القمص حزقيال لطفي',
    academicTitle: 'مدرس الأحوال الشخصية',
    bio: 'مدرس مادة الأحوال الشخصية',
    imageUrl: '/images/teachers/teacher-8.jpeg',
    thumbUrl: '/images/teachers/teacher-8.jpeg',
    displayOrder: 11,
    isVisible: true,
  },
  {
    uid: 'teacher-12',
    name: 'القمص ويصا عزيز',
    academicTitle: 'مدرس اللاهوت الطقسي',
    bio: 'مدرس مادة اللاهوت الطقسي',
    imageUrl: '/images/teachers/teacher-10.jpeg',
    thumbUrl: '/images/teachers/teacher-10.jpeg',
    displayOrder: 12,
    isVisible: true,
  },
  {
    uid: 'teacher-13',
    name: 'القمص يسطس فوزي',
    academicTitle: 'مدرس تاريخ الكنيسة',
    bio: 'مدرس مادة تاريخ الكنيسة',
    imageUrl: '/images/teachers/teacher-11.jpeg',
    thumbUrl: '/images/teachers/teacher-11.jpeg',
    displayOrder: 13,
    isVisible: true,
  },
  {
    uid: 'teacher-14',
    name: 'القمص ميخائيل جريس',
    academicTitle: 'مدرس تاريخ الكنيسة',
    bio: 'مدرس مادة تاريخ الكنيسة',
    imageUrl: '/images/teachers/teacher-14.jpeg',
    thumbUrl: '/images/teachers/teacher-14.jpeg',
    displayOrder: 14,
    isVisible: true,
  },
  {
    uid: 'teacher-15',
    name: 'القمص دوماديوس بسخرون',
    academicTitle: 'مدرس اللاهوت الأدبي',
    bio: 'مدرس مادة اللاهوت الأدبي',
    imageUrl: '/images/teachers/frdomadiosabs5iron.jpeg',
    thumbUrl: '/images/teachers/frdomadiosabs5iron.jpeg',
    displayOrder: 15,
    isVisible: true,
  },
  {
    uid: 'teacher-16',
    name: 'القس سيلا وديع',
    academicTitle: 'مدرس اللغة الإنجليزية',
    bio: 'مدرس مادة اللغة الإنجليزية',
    imageUrl: '/images/teachers/teacher-17.jpeg',
    thumbUrl: '/images/teachers/teacher-17.jpeg',
    displayOrder: 16,
    isVisible: true,
  },
  {
    uid: 'teacher-17',
    name: 'القس فيلبس صبري',
    academicTitle: 'مدرس مقدمات العهد الجديد',
    bio: 'مدرس مادة مقدمات العهد الجديد',
    imageUrl: '/images/teachers/frfelopoussabry.png',
    thumbUrl: '/images/teachers/frfelopoussabry.png',
    displayOrder: 17,
    isVisible: true,
  },
  {
    uid: 'teacher-18',
    name: 'القس نوفير عزت',
    academicTitle: 'مدرس جغرافيا الكتاب المقدس',
    bio: 'مدرس مادة جغرافيا الكتاب مقدس',
    imageUrl: '/images/teachers/crossiconesec.png',
    thumbUrl: '/images/teachers/crossiconesec.png',
    displayOrder: 18,
    isVisible: true,
  },
  {
    uid: 'teacher-19',
    name: 'أ.د أشرف جميل',
    academicTitle: 'أستاذ مناهج البحث',
    bio: 'مدرس مادة مناهج البحث',
    imageUrl: '/images/teachers/teacher-2.jpeg',
    thumbUrl: '/images/teachers/teacher-2.jpeg',
    displayOrder: 19,
    isVisible: true,
  },
  {
    uid: 'teacher-20',
    name: 'د.عادل كمال',
    academicTitle: 'دكتوراه في اللغة العربية',
    bio: 'مدرس اللغة العربية',
    imageUrl: '/images/teachers/adel.jpg',
    thumbUrl: '/images/teachers/adel.jpg',
    displayOrder: 20,
    isVisible: true,
  },
  {
    uid: 'teacher-21',
    name: 'د. لويز لبيب',
    academicTitle: 'دكتوراه في علم النفس والاجتماع',
    bio: 'مدرس مادة علم النفس والاجتماع',
    imageUrl: '/images/teachers/teacher-12.jpeg',
    thumbUrl: '/images/teachers/teacher-12.jpeg',
    displayOrder: 21,
    isVisible: true,
  },
  {
    uid: 'teacher-22',
    name: 'د. نرمين رزق الله',
    academicTitle: 'دكتوراه في علم المخطوطات',
    bio: 'مدرس مادة علم المخطوطات',
    imageUrl: '/images/teachers/teacher-13.jpeg',
    thumbUrl: '/images/teachers/teacher-13.jpeg',
    displayOrder: 22,
    isVisible: true,
  },
  {
    uid: 'teacher-23',
    name: 'أ. هبة رفعت',
    academicTitle: 'مدرس اللغة العبرية',
    bio: 'مدرس مادة اللغة العبرية',
    imageUrl: '/images/teachers/crossiconesec.png',
    thumbUrl: '/images/teachers/crossiconesec.png',
    displayOrder: 23,
    isVisible: true,
  },
  {
    uid: 'teacher-24',
    name: 'بيشوي إسحاق',
    academicTitle: 'مدرس اللغة القبطية والآبائيات',
    bio: 'مدرس اللغة القبطية والآبائيات',
    imageUrl: '/images/teachers/teacher-15.jpeg',
    thumbUrl: '/images/teachers/teacher-15.jpeg',
    displayOrder: 24,
    isVisible: true,
  },
  {
    uid: 'teacher-25',
    name: 'المُعلم إسحاق حنا',
    academicTitle: 'معلم الألحان والتسبحة',
    bio: 'مدرس مادة الألحان والتسبحة',
    imageUrl: '/images/teachers/teacher-16.jpeg',
    thumbUrl: '/images/teachers/teacher-16.jpeg',
    displayOrder: 25,
    isVisible: true,
  },
  {
    uid: 'teacher-26',
    name: 'المُعلم صبحي توفيق',
    academicTitle: 'معلم الألحان والتسبحة',
    bio: 'مدرس مادة الألحان والتسبحة',
    imageUrl: '/images/teachers/sobhyp.png',
    thumbUrl: '/images/teachers/sobhyp.png',
    displayOrder: 26,
    isVisible: true,
  },
];

export const SEED_SITE_SETTINGS_LIST: Array<{
  key: string;
  category: 'header' | 'footer' | 'pages' | 'social';
  label: string;
  defaultValue: string;
}> = [
  {
    key: 'header_title_ar',
    category: 'header',
    label: 'عنوان الكلية في الهيدر',
    defaultValue: 'كلية البابا شنودة الثالث الإكليريكية',
  },
  {
    key: 'header_subtitle_en',
    category: 'header',
    label: 'العنوان الإنجليزي في الهيدر',
    defaultValue: 'Pope Shenouda III Theological Seminary',
  },
  {
    key: 'header_logo_url',
    category: 'header',
    label: 'شعار الكلية في الهيدر',
    defaultValue: '/images/logo.jpg',
  },
  {
    key: 'header_left_image_url',
    category: 'header',
    label: 'الصورة الجانبية اليمنى بالهيدر',
    defaultValue: '/images/png/pope-2.png',
  },
  {
    key: 'header_right_image_url',
    category: 'header',
    label: 'الصورة الجانبية اليسرى بالهيدر',
    defaultValue: '/images/png/pope-1.png',
  },
  {
    key: 'home_page_title',
    category: 'pages',
    label: 'عنوان صفحة الرئيسية (Title)',
    defaultValue: 'الصفحة الرئيسية',
  },
  {
    key: 'home_meta_description',
    category: 'pages',
    label: 'وصف الصفحة الرئيسية (SEO Description)',
    defaultValue: 'كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary',
  },
  {
    key: 'teachers_page_title',
    category: 'pages',
    label: 'عنوان صفحة أعضاء هيئة التدريس',
    defaultValue: 'أعضاء هيئة التدريس',
  },
  {
    key: 'teachers_page_subtitle',
    category: 'pages',
    label: 'وصف تمهيدي أسفل عنوان صفحة المعلمين',
    defaultValue: '',
  },
  {
    key: 'teachers_meta_description',
    category: 'pages',
    label: 'وصف صفحة المعلمين (SEO Description)',
    defaultValue: 'أعضاء هيئة التدريس بكلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة',
  },
  {
    key: 'about_page_title',
    category: 'pages',
    label: 'عنوان صفحة عن الكلية',
    defaultValue: 'عن الكلية',
  },
  {
    key: 'about_meta_description',
    category: 'pages',
    label: 'وصف صفحة عن الكلية (SEO Description)',
    defaultValue: 'نبذة عن كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة',
  },
  {
    key: 'footer_title',
    category: 'footer',
    label: 'عنوان الكلية في التذييل (Footer)',
    defaultValue: 'كلية البابا شنودة الثالث',
  },
  {
    key: 'footer_logo_url',
    category: 'footer',
    label: 'شعار الكلية في التذييل',
    defaultValue: '/images/logo.jpg',
  },
  {
    key: 'footer_contact_title',
    category: 'footer',
    label: 'عنوان قسم التواصل',
    defaultValue: 'اتصل بنا',
  },
  {
    key: 'footer_address',
    category: 'footer',
    label: 'العنوان الكامل للكلية',
    defaultValue: 'مطرانية شبرا الخيمة وتوابعها بجوار المطافئ – محطة كلية الزراعة',
  },
  {
    key: 'footer_website_url',
    category: 'footer',
    label: 'رابط الموقع الرسمي',
    defaultValue: 'http://www.alanbamarcos.com',
  },
  {
    key: 'footer_website_label',
    category: 'footer',
    label: 'النص الظاهر لرابط الموقع',
    defaultValue: 'http://www.alanbamarcos.com',
  },
  {
    key: 'footer_copyright',
    category: 'footer',
    label: 'نص حقوق الملكية',
    defaultValue: 'جميع الحقوق محفوظة © 2026',
  },
  {
    key: 'social_facebook_url',
    category: 'social',
    label: 'رابط فيسبوك',
    defaultValue: '#',
  },
  {
    key: 'social_twitter_url',
    category: 'social',
    label: 'رابط منصة إكس / تويتر',
    defaultValue: '#',
  },
  {
    key: 'social_youtube_url',
    category: 'social',
    label: 'رابط يوتيوب',
    defaultValue: '#',
  },
  {
    key: 'social_instagram_url',
    category: 'social',
    label: 'رابط إنستغرام',
    defaultValue: '#',
  },
];

export function buildDefaultSiteSettingsMap(): CmsSiteSettingsMap {
  const out: CmsSiteSettingsMap = {};
  for (const s of SEED_SITE_SETTINGS_LIST) {
    out[s.key] = s.defaultValue;
  }
  return out;
}

export function buildSeedSections(stage: CmsStage): CmsSection[] {
  return [...SEED_HOME_SECTIONS_BASE, ...SEED_ABOUT_SECTIONS_BASE].map((s) => ({
    ...s,
    items: [...s.items],
    stage,
    updatedAt: SEED_TS,
  }));
}

export function buildSeedTeachers(stage: CmsStage): CmsTeacher[] {
  return SEED_TEACHERS_BASE.map((t) => ({
    ...t,
    stage,
    updatedAt: SEED_TS,
  }));
}

export function buildSeedSettingsEntries(): CmsSettingEntry[] {
  return SEED_SITE_SETTINGS_LIST.map((s) => ({
    key: s.key,
    category: s.category,
    label: s.label,
    draftValue: s.defaultValue,
    publishedValue: s.defaultValue,
    updatedAt: SEED_TS,
  }));
}

export function buildSeedMediaItems(): CmsMediaItem[] {
  const catalog: Array<{ title: string; category: CmsMediaCategory; url: string; mime: string }> = [
    { title: 'شعار الكلية الإكليريكية', category: 'general', url: '/images/logo.jpg', mime: 'image/jpeg' },
    { title: 'صورة الواجهة الرئيسية 1', category: 'home', url: '/images/slider/slide-1.jpeg', mime: 'image/jpeg' },
    { title: 'صورة عرض 2', category: 'home', url: '/images/slider/slide-2.jpeg', mime: 'image/jpeg' },
    { title: 'صورة مقر الكلية 3', category: 'about', url: '/images/slider/slide-3.jpeg', mime: 'image/jpeg' },
    { title: 'صورة عرض 4', category: 'home', url: '/images/slider/slide-4.png', mime: 'image/png' },
    { title: 'بانر عن الكلية', category: 'about', url: '/images/slider/slide-5.jpeg', mime: 'image/jpeg' },
    { title: 'جدول ومواعيد الدراسة', category: 'home', url: '/images/about/about-40.jpeg', mime: 'image/jpeg' },
    { title: 'أنشطة الطلاب', category: 'home', url: '/images/about/about-41.jpeg', mime: 'image/jpeg' },
    { title: 'إعلان التقديم بالكلية', category: 'home', url: '/images/png/davertaisinreg.jpg', mime: 'image/jpeg' },
    { title: 'صورة قداسة البابا 1', category: 'general', url: '/images/png/pope-1.png', mime: 'image/png' },
    { title: 'صورة قداسة البابا 2', category: 'general', url: '/images/png/pope-2.png', mime: 'image/png' },
  ];

  for (const t of SEED_TEACHERS_BASE) {
    if (!catalog.some((c) => c.url === t.imageUrl)) {
      const ext = path.extname(t.imageUrl).toLowerCase();
      catalog.push({
        title: `صورة: ${t.name}`,
        category: 'teachers',
        url: t.imageUrl,
        mime: ext === '.png' ? 'image/png' : 'image/jpeg',
      });
    }
  }

  return catalog.map((item, idx) => ({
    id: idx + 1,
    title: item.title,
    category: item.category,
    filename: path.basename(item.url),
    thumbFilename: null,
    url: item.url,
    thumbUrl: item.url,
    mimeType: item.mime,
    sizeBytes: 0,
    isSeedAsset: true,
    createdAt: SEED_TS,
  }));
}

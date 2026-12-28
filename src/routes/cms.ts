import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import {
  formatSectionTypeLabel,
  getSectionGalleryImages,
  MAX_CMS_IMAGE_BYTES,
  normalizeYouTubeEmbedUrl,
  PRIVATE_CMS_MEDIA_DIR,
  resolveLegacyCmsMediaPath,
  resolvePrivateCmsMediaPath,
  sanitizeCmsImageUrl,
  sanitizeCmsLinkUrl,
  validateCmsImageUpload,
  type CmsMediaCategory,
  type CmsPageKey,
  type CmsSectionType,
} from '../cmsHelper.js';
import { authorizeRoles, setFlash } from '../middleware/auth.js';
import { verifyCsrfAfterMulter } from '../middleware/security.js';
import { optimizeUploadedImage } from '../imageService.js';
import { repo } from '../repo.js';
import { decodeOpaqueId } from '../security/tokens.js';

const router = Router();

const uploadCms = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CMS_IMAGE_BYTES,
    files: 24,
  },
});

const ALLOWED_MEDIA_CATEGORIES: CmsMediaCategory[] = ['home', 'teachers', 'about', 'general'];
const ALLOWED_SECTION_TYPES: CmsSectionType[] = [
  'hero',
  'about_intro',
  'media_pair',
  'schedule_list',
  'alert_banner',
  'admission_cta',
  'rich_banner',
  'custom_card',
];

function wantsJson(req: Request): boolean {
  return (
    req.query.format === 'json' ||
    req.is('application/json') === 'application/json' ||
    (req.get('accept') || '').includes('application/json')
  );
}

function saveCmsBufferToDisk(buffer: Buffer, ext: string, prefix = 'cms'): string {
  fs.mkdirSync(PRIVATE_CMS_MEDIA_DIR, { recursive: true });
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
  const fullPath = resolvePrivateCmsMediaPath(filename);
  if (!fullPath) {
    throw new Error('Invalid destination path for CMS image.');
  }
  fs.writeFileSync(fullPath, buffer);
  return filename;
}

function safeUnlinkCmsFile(filename: string | null | undefined) {
  if (!filename) return;
  for (const fullPath of [resolvePrivateCmsMediaPath(filename), resolveLegacyCmsMediaPath(filename)]) {
    if (fullPath && fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Non-fatal cleanup warning
      }
    }
  }
}

function parseCategory(raw: unknown): CmsMediaCategory {
  const val = String(raw ?? 'general').trim() as CmsMediaCategory;
  return ALLOWED_MEDIA_CATEGORIES.includes(val) ? val : 'general';
}

function parsePageKey(raw: unknown): CmsPageKey {
  return String(raw ?? 'home').trim() === 'about' ? 'about' : 'home';
}

function parseSectionType(raw: unknown): CmsSectionType {
  const val = String(raw ?? 'custom_card').trim() as CmsSectionType;
  return ALLOWED_SECTION_TYPES.includes(val) ? val : 'custom_card';
}

// Backward-compatible read endpoint for CMS media files (serves wwwroot/images/cms or legacy private_uploads/cms)
router.get('/CmsMedia/:filename', (req: Request, res: Response) => {
  const filename = String(req.params.filename || '').trim();
  const primaryPath = resolvePrivateCmsMediaPath(filename);
  const legacyPath = resolveLegacyCmsMediaPath(filename);
  const fullPath =
    primaryPath && fs.existsSync(primaryPath)
      ? primaryPath
      : legacyPath && fs.existsSync(legacyPath)
        ? legacyPath
        : null;
  if (!fullPath) {
    return res.status(404).send('Image not found');
  }
  const ext = path.extname(filename).toLowerCase();
  const mimeMap: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  const mime = mimeMap[ext];
  if (!mime) {
    return res.status(404).send('Unsupported image format');
  }
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(fullPath);
});

// Admin Website Setup Dashboard
router.get('/Admin/WebsiteSetup', authorizeRoles('Admin'), async (req: Request, res: Response, next) => {
  try {
    const validTabs = ['home', 'teachers', 'media', 'texts', 'layout'] as const;
    const rawTab = String(req.query.tab ?? 'home').trim();
    const activeTab = (validTabs as readonly string[]).includes(rawTab) ? rawTab : 'home';
    const mediaCatRaw = String(req.query.cat ?? 'all').trim();
    const mediaFilter = (['all', ...ALLOWED_MEDIA_CATEGORIES] as string[]).includes(mediaCatRaw)
      ? (mediaCatRaw as CmsMediaCategory | 'all')
      : 'all';

    const [
      publishState,
      homeSections,
      aboutSections,
      teachers,
      settingEntries,
      mediaItems,
      stats,
    ] = await Promise.all([
      repo.getCmsPublishState(),
      repo.getCmsSections('home', 'Draft', true),
      repo.getCmsSections('about', 'Draft', true),
      repo.getCmsTeachers('Draft', true),
      repo.getCmsSettingEntries(),
      repo.getCmsMedia(mediaFilter),
      repo.getAdminDashboardStats(),
    ]);

    const allMediaItems =
      mediaFilter === 'all' ? mediaItems : await repo.getCmsMedia('all');

    res.render('admin/websiteSetup', {
      title: 'إعدادات الموقع وإدارة المحتوى',
      description: 'إدارة محتوى الصفحة الرئيسية وهيئة التدريس والوسائط والنصوص والترتيب',
      activeTab,
      mediaFilter,
      publishState,
      homeSections,
      aboutSections,
      teachers,
      settingEntries,
      mediaItems,
      allMediaItems,
      stats,
      formatSectionTypeLabel,
      getSectionGalleryImages,
    });
  } catch (err) {
    next(err);
  }
});

// Save or Add Home/About Section (Draft)
router.post(
  '/Admin/WebsiteSetup/Sections/Save',
  authorizeRoles('Admin'),
  (req, res, next) => {
    uploadCms.fields([
      { name: 'imageFile', maxCount: 1 },
      { name: 'secondaryImageFile', maxCount: 1 },
      { name: 'galleryFiles', maxCount: 20 },
    ])(req, res, (err) => {
      if (err) {
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'فشل رفع الصورة أو تجاوز الحجم المسموح.' });
        setFlash(req, { alertType: 'danger', alertMessage: 'فشل رفع الصورة أو تجاوز الحجم المسموح (8 ميجابايت للصورة، بحد أقصى 20 صورة).' });
        return res.redirect('/Admin/WebsiteSetup?tab=home');
      }
      next();
    });
  },
  verifyCsrfAfterMulter,
  async (req: Request, res: Response, next) => {
    try {
      const files = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {};
      const pageKey = parsePageKey(req.body.pageKey);
      const sectionType = parseSectionType(req.body.sectionType);
      const uid = String(req.body.uid ?? '').trim() || undefined;
      const title = String(req.body.title ?? '').trim();
      const subtitle = String(req.body.subtitle ?? '').trim();
      const body = String(req.body.body ?? '').trim();
      const itemsRaw = req.body.itemsText ?? req.body.items ?? '';
      let imageUrl = sanitizeCmsImageUrl(req.body.imageUrl);
      let secondaryImageUrl = sanitizeCmsImageUrl(req.body.secondaryImageUrl);
      const rawVideoUrl = String(req.body.videoUrl ?? '').trim();
      const videoUrl = rawVideoUrl ? normalizeYouTubeEmbedUrl(rawVideoUrl) : '';
      const ctaText = String(req.body.ctaText ?? '').trim();
      const rawCtaUrl = String(req.body.ctaUrl ?? '').trim();
      const ctaUrl = rawCtaUrl ? sanitizeCmsLinkUrl(rawCtaUrl) : '';
      const isEnabled =
        req.body.isEnabled === true ||
        req.body.isEnabled === 'true' ||
        req.body.isEnabled === '1' ||
        req.body.isEnabled === 'on';

      if (files.imageFile?.[0]) {
        const val = validateCmsImageUpload(files.imageFile[0]);
        if (!val.ok) {
          if (wantsJson(req)) return res.status(400).json({ ok: false, message: val.message });
          setFlash(req, { alertType: 'danger', alertMessage: val.message });
          return res.redirect('/Admin/WebsiteSetup?tab=home');
        }
        const opt = await optimizeUploadedImage(files.imageFile[0].buffer, {
          maxWidth: 1600,
          maxHeight: 1000,
          thumbWidth: 420,
          thumbHeight: 280,
          quality: 82,
          fallbackExt: val.ext,
          fallbackMime: val.mime,
        });
        const fn = saveCmsBufferToDisk(opt.mainBuffer, opt.mainExt, 'sec');
        const thumbFn = opt.thumbBuffer ? saveCmsBufferToDisk(opt.thumbBuffer, '.webp', 'sec-thumb') : null;
        const createdMedia = await repo.createCmsMedia({
          title: title || 'صورة قسم بالموقع',
          category: pageKey === 'about' ? 'about' : 'home',
          filename: fn,
          thumbFilename: thumbFn,
          url: `/images/cms/${fn}`,
          thumbUrl: thumbFn ? `/images/cms/${thumbFn}` : `/images/cms/${fn}`,
          mimeType: opt.mainMime,
          sizeBytes: opt.optimizedSizeBytes,
        });
        imageUrl = createdMedia.url;
      }

      if (files.secondaryImageFile?.[0]) {
        const val = validateCmsImageUpload(files.secondaryImageFile[0]);
        if (!val.ok) {
          if (wantsJson(req)) return res.status(400).json({ ok: false, message: val.message });
          setFlash(req, { alertType: 'danger', alertMessage: val.message });
          return res.redirect('/Admin/WebsiteSetup?tab=home');
        }
        const opt2 = await optimizeUploadedImage(files.secondaryImageFile[0].buffer, {
          maxWidth: 1600,
          maxHeight: 1000,
          thumbWidth: 420,
          thumbHeight: 280,
          quality: 82,
          fallbackExt: val.ext,
          fallbackMime: val.mime,
        });
        const fn2 = saveCmsBufferToDisk(opt2.mainBuffer, opt2.mainExt, 'sec2');
        const thumbFn2 = opt2.thumbBuffer ? saveCmsBufferToDisk(opt2.thumbBuffer, '.webp', 'sec2-thumb') : null;
        const createdMedia2 = await repo.createCmsMedia({
          title: (title ? `${title} - صورة ثانوية` : 'صورة ثانوية لقسم'),
          category: pageKey === 'about' ? 'about' : 'home',
          filename: fn2,
          thumbFilename: thumbFn2,
          url: `/images/cms/${fn2}`,
          thumbUrl: thumbFn2 ? `/images/cms/${thumbFn2}` : `/images/cms/${fn2}`,
          mimeType: opt2.mainMime,
          sizeBytes: opt2.optimizedSizeBytes,
        });
        secondaryImageUrl = createdMedia2.url;
      }

      const galleryUploads = files.galleryFiles ?? [];
      const hasGalleryPayload =
        Object.prototype.hasOwnProperty.call(req.body, 'galleryImagesJson') ||
        Object.prototype.hasOwnProperty.call(req.body, 'galleryImages') ||
        galleryUploads.length > 0;

      let finalItems: string[] = Array.isArray(itemsRaw)
        ? itemsRaw.map((x) => String(x))
        : String(itemsRaw).split('\n');

      if (sectionType === 'hero' && hasGalleryPayload) {
        let baseGallery: string[] = [];
        if (Array.isArray(req.body.galleryImages)) {
          baseGallery = req.body.galleryImages.map((x: unknown) => String(x ?? ''));
        } else if (typeof req.body.galleryImagesJson === 'string' && req.body.galleryImagesJson.trim()) {
          try {
            const parsed = JSON.parse(req.body.galleryImagesJson);
            if (Array.isArray(parsed)) {
              baseGallery = parsed.map((x) => String(x ?? ''));
            }
          } catch {
            baseGallery = [];
          }
        } else if (typeof req.body.galleryImages === 'string' && req.body.galleryImages.trim()) {
          baseGallery = req.body.galleryImages.split('\n');
        }

        const deduped: string[] = [];
        const seen = new Set<string>();
        const pushUnique = (rawUrl: string) => {
          const clean = sanitizeCmsImageUrl(rawUrl);
          if (clean && !seen.has(clean)) {
            seen.add(clean);
            deduped.push(clean);
          }
        };

        for (const u of baseGallery) pushUnique(u);

        for (let gIdx = 0; gIdx < galleryUploads.length; gIdx++) {
          const gf = galleryUploads[gIdx];
          const val = validateCmsImageUpload(gf);
          if (!val.ok) {
            if (wantsJson(req)) return res.status(400).json({ ok: false, message: val.message });
            setFlash(req, { alertType: 'danger', alertMessage: val.message });
            return res.redirect('/Admin/WebsiteSetup?tab=home');
          }
          const optG = await optimizeUploadedImage(gf.buffer, {
            maxWidth: 1600,
            maxHeight: 1000,
            thumbWidth: 420,
            thumbHeight: 280,
            quality: 84,
            fallbackExt: val.ext,
            fallbackMime: val.mime,
          });
          const fnG = saveCmsBufferToDisk(optG.mainBuffer, optG.mainExt, 'gallery');
          const thumbFnG = optG.thumbBuffer
            ? saveCmsBufferToDisk(optG.thumbBuffer, '.webp', 'gallery-thumb')
            : null;
          const createdGalleryMedia = await repo.createCmsMedia({
            title: title ? `${title} - صورة ${deduped.length + 1}` : `صورة معرض ${deduped.length + 1}`,
            category: pageKey === 'about' ? 'about' : 'home',
            filename: fnG,
            thumbFilename: thumbFnG,
            url: `/images/cms/${fnG}`,
            thumbUrl: thumbFnG ? `/images/cms/${thumbFnG}` : `/images/cms/${fnG}`,
            mimeType: optG.mainMime,
            sizeBytes: optG.optimizedSizeBytes,
          });
          pushUnique(createdGalleryMedia.url);
        }

        if (imageUrl && deduped.length === 0) {
          pushUnique(imageUrl);
        }
        finalItems = deduped.slice(0, 40);
        imageUrl = finalItems[0] || '';
      }

      if (!title && !body && !imageUrl && finalItems.filter((x) => String(x).trim()).length === 0) {
        const msg = 'يرجى إدخال عنوان أو نص أو صورة أو عناصر للقسم قبل الحفظ.';
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: msg });
        setFlash(req, { alertType: 'danger', alertMessage: msg });
        return res.redirect('/Admin/WebsiteSetup?tab=home');
      }

      const section = await repo.saveCmsSection({
        uid,
        pageKey,
        sectionKey: String(req.body.sectionKey ?? '').trim() || sectionType,
        sectionType,
        title,
        subtitle,
        body,
        items: finalItems,
        imageUrl,
        secondaryImageUrl,
        videoUrl,
        ctaText,
        ctaUrl,
        isEnabled,
      });

      const publishState = await repo.getCmsPublishState();
      if (wantsJson(req)) {
        return res.json({ ok: true, section, publishState });
      }
      setFlash(req, {
        alertType: 'success',
        alertMessage: 'تم حفظ تعديلات القسم في المسودة بنجاح. اضغط "نشر التعديلات" لاعتمادها على الموقع.',
      });
      return res.redirect('/Admin/WebsiteSetup?tab=home');
    } catch (err) {
      next(err);
    }
  }
);

// Toggle Section Enable/Disable (Draft)
router.post('/Admin/WebsiteSetup/Sections/:uid/Toggle', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const updated = await repo.toggleCmsSection(uid);
    if (!updated) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'القسم غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'القسم المطلوب غير موجود.' });
      return res.redirect('/Admin/WebsiteSetup?tab=home');
    }
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, section: updated, publishState });
    setFlash(req, {
      alertType: 'success',
      alertMessage: updated.isEnabled ? 'تم تفعيل القسم في المسودة.' : 'تم تعطيل القسم مؤقتاً في المسودة مع الحفاظ على بياناته.',
    });
    const backTab = String(req.body.returnTab ?? 'home') === 'layout' ? 'layout' : 'home';
    return res.redirect(`/Admin/WebsiteSetup?tab=${backTab}`);
  } catch (err) {
    next(err);
  }
});

// Delete Section (Draft)
router.post('/Admin/WebsiteSetup/Sections/:uid/Delete', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const ok = await repo.deleteCmsSection(uid);
    if (!ok) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'القسم غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'القسم غير موجود.' });
      return res.redirect('/Admin/WebsiteSetup?tab=home');
    }
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, publishState });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف القسم من المسودة بنجاح.' });
    return res.redirect('/Admin/WebsiteSetup?tab=home');
  } catch (err) {
    next(err);
  }
});

// Reorder Sections (Draft)
router.post('/Admin/WebsiteSetup/Sections/Reorder', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const pageKey = parsePageKey(req.body.pageKey);
    const rawOrder = req.body.orderedUids;
    const orderedUids = Array.isArray(rawOrder)
      ? rawOrder.map((x) => String(x))
      : String(rawOrder ?? '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);

    const sections = await repo.reorderCmsSections(pageKey, orderedUids);
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, sections, publishState });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حفظ ترتيب الأقسام في المسودة بنجاح.' });
    return res.redirect('/Admin/WebsiteSetup?tab=layout');
  } catch (err) {
    next(err);
  }
});

// Save or Add Teacher (Draft)
router.post(
  '/Admin/WebsiteSetup/Teachers/Save',
  authorizeRoles('Admin'),
  (req, res, next) => {
    uploadCms.fields([
      { name: 'imageFile', maxCount: 1 },
      { name: 'thumbFile', maxCount: 1 },
    ])(req, res, (err) => {
      if (err) {
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'فشل رفع صورة المعلم أو تجاوز الحجم المسموح.' });
        setFlash(req, { alertType: 'danger', alertMessage: 'فشل رفع صورة المعلم أو تجاوز الحجم المسموح (8 ميجابايت).' });
        return res.redirect('/Admin/WebsiteSetup?tab=teachers');
      }
      next();
    });
  },
  verifyCsrfAfterMulter,
  async (req: Request, res: Response, next) => {
    try {
      const files = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {};
      const uid = String(req.body.uid ?? '').trim() || undefined;
      const name = String(req.body.name ?? '').trim();
      const academicTitle = String(req.body.academicTitle ?? '').trim();
      const bio = String(req.body.bio ?? '').trim();
      let imageUrl = sanitizeCmsImageUrl(req.body.imageUrl);
      let thumbUrl = sanitizeCmsImageUrl(req.body.thumbUrl) || imageUrl;
      const isVisible =
        req.body.isVisible === undefined ||
        req.body.isVisible === true ||
        req.body.isVisible === 'true' ||
        req.body.isVisible === '1' ||
        req.body.isVisible === 'on';

      if (!name || name.length < 2) {
        const msg = 'يرجى إدخال اسم المعلم.';
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: msg });
        setFlash(req, { alertType: 'danger', alertMessage: msg });
        return res.redirect('/Admin/WebsiteSetup?tab=teachers');
      }

      if (files.imageFile?.[0]) {
        const val = validateCmsImageUpload(files.imageFile[0]);
        if (!val.ok) {
          if (wantsJson(req)) return res.status(400).json({ ok: false, message: val.message });
          setFlash(req, { alertType: 'danger', alertMessage: val.message });
          return res.redirect('/Admin/WebsiteSetup?tab=teachers');
        }
        const opt = await optimizeUploadedImage(files.imageFile[0].buffer, {
          maxWidth: 800,
          maxHeight: 800,
          thumbWidth: 260,
          thumbHeight: 260,
          quality: 84,
          fallbackExt: val.ext,
          fallbackMime: val.mime,
        });
        const fn = saveCmsBufferToDisk(opt.mainBuffer, opt.mainExt, 'teacher');
        let thumbFn: string | null = opt.thumbBuffer
          ? saveCmsBufferToDisk(opt.thumbBuffer, '.webp', 'teacher-thumb')
          : null;
        if (files.thumbFile?.[0]) {
          const thumbVal = validateCmsImageUpload(files.thumbFile[0]);
          if (thumbVal.ok) {
            const optThumb = await optimizeUploadedImage(files.thumbFile[0].buffer, {
              maxWidth: 300,
              maxHeight: 300,
              quality: 80,
              fallbackExt: thumbVal.ext,
              fallbackMime: thumbVal.mime,
            });
            safeUnlinkCmsFile(thumbFn);
            thumbFn = saveCmsBufferToDisk(optThumb.mainBuffer, optThumb.mainExt, 'teacher-thumb');
          }
        }
        const media = await repo.createCmsMedia({
          title: `صورة: ${name}`,
          category: 'teachers',
          filename: fn,
          thumbFilename: thumbFn,
          url: `/images/cms/${fn}`,
          thumbUrl: thumbFn ? `/images/cms/${thumbFn}` : `/images/cms/${fn}`,
          mimeType: opt.mainMime,
          sizeBytes: opt.optimizedSizeBytes,
        });
        imageUrl = media.url;
        thumbUrl = media.thumbUrl;
      }

      const teacher = await repo.saveCmsTeacher({
        uid,
        name,
        academicTitle,
        bio,
        imageUrl,
        thumbUrl,
        isVisible,
      });

      const publishState = await repo.getCmsPublishState();
      if (wantsJson(req)) return res.json({ ok: true, teacher, publishState });
      setFlash(req, {
        alertType: 'success',
        alertMessage: uid
          ? 'تم تحديث بيانات المعلم في المسودة بنجاح.'
          : 'تم إضافة المعلم الجديد إلى المسودة بنجاح.',
      });
      return res.redirect('/Admin/WebsiteSetup?tab=teachers');
    } catch (err) {
      next(err);
    }
  }
);

// Toggle Teacher Visibility (Draft)
router.post('/Admin/WebsiteSetup/Teachers/:uid/Toggle', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const updated = await repo.toggleCmsTeacherVisibility(uid);
    if (!updated) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'المعلم غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'سجل المعلم غير موجود.' });
      return res.redirect('/Admin/WebsiteSetup?tab=teachers');
    }
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, teacher: updated, publishState });
    setFlash(req, {
      alertType: 'success',
      alertMessage: updated.isVisible
        ? `تم إظهار "${updated.name}" في المسودة.`
        : `تم إخفاء "${updated.name}" مؤقتاً في المسودة دون حذف بياناته.`,
    });
    return res.redirect('/Admin/WebsiteSetup?tab=teachers');
  } catch (err) {
    next(err);
  }
});

// Delete Teacher (Draft)
router.post('/Admin/WebsiteSetup/Teachers/:uid/Delete', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const uid = String(req.params.uid || '').trim();
    const ok = await repo.deleteCmsTeacher(uid);
    if (!ok) {
      if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'المعلم غير موجود.' });
      setFlash(req, { alertType: 'danger', alertMessage: 'سجل المعلم غير موجود.' });
      return res.redirect('/Admin/WebsiteSetup?tab=teachers');
    }
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, publishState });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف المعلم من المسودة بنجاح.' });
    return res.redirect('/Admin/WebsiteSetup?tab=teachers');
  } catch (err) {
    next(err);
  }
});

// Reorder Teachers (Draft)
router.post('/Admin/WebsiteSetup/Teachers/Reorder', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const rawOrder = req.body.orderedUids;
    const orderedUids = Array.isArray(rawOrder)
      ? rawOrder.map((x) => String(x))
      : String(rawOrder ?? '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);

    const teachers = await repo.reorderCmsTeachers(orderedUids);
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, teachers, publishState });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حفظ ترتيب أعضاء هيئة التدريس في المسودة بنجاح.' });
    return res.redirect('/Admin/WebsiteSetup?tab=teachers');
  } catch (err) {
    next(err);
  }
});

// Save Global Site Texts & Settings (Draft)
router.post('/Admin/WebsiteSetup/Settings/Save', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const entries = await repo.getCmsSettingEntries();
    const updates: Record<string, string> = {};
    for (const e of entries) {
      if (Object.prototype.hasOwnProperty.call(req.body, e.key)) {
        updates[e.key] = String(req.body[e.key] ?? '');
      }
    }
    await repo.saveCmsSettings(updates);
    const publishState = await repo.getCmsPublishState();
    if (wantsJson(req)) return res.json({ ok: true, publishState });
    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم حفظ النصوص والإعدادات في المسودة بنجاح. اضغط "نشر التعديلات" لتطبيقها.',
    });
    const validReturnTabs = ['home', 'teachers', 'media', 'texts', 'layout'];
    const rawReturnTab = String(req.body.returnTab ?? 'texts').trim();
    const backTab = validReturnTabs.includes(rawReturnTab) ? rawReturnTab : 'texts';
    return res.redirect(`/Admin/WebsiteSetup?tab=${backTab}`);
  } catch (err) {
    next(err);
  }
});

// Upload New Media Item (supports main file + optional optimized thumbnail)
router.post(
  '/Admin/WebsiteSetup/Media/Upload',
  authorizeRoles('Admin'),
  (req, res, next) => {
    uploadCms.fields([
      { name: 'file', maxCount: 1 },
      { name: 'thumbFile', maxCount: 1 },
    ])(req, res, (err) => {
      if (err) {
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'فشل رفع الملف أو تجاوز 8 ميجابايت.' });
        setFlash(req, { alertType: 'danger', alertMessage: 'فشل رفع الملف أو تجاوز الحد الأقصى (8 ميجابايت).' });
        return res.redirect('/Admin/WebsiteSetup?tab=media');
      }
      next();
    });
  },
  verifyCsrfAfterMulter,
  async (req: Request, res: Response, next) => {
    try {
      const files = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {};
      const mainFile = files.file?.[0];
      const val = validateCmsImageUpload(mainFile);
      if (!val.ok || !mainFile) {
        const msg = val.ok ? 'يرجى اختيار ملف صورة صالح.' : val.message;
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: msg });
        setFlash(req, { alertType: 'danger', alertMessage: msg });
        return res.redirect('/Admin/WebsiteSetup?tab=media');
      }

      const category = parseCategory(req.body.category);
      const title = String(req.body.title ?? '').trim() || mainFile.originalname || 'صورة بالموقع';
      const opt = await optimizeUploadedImage(mainFile.buffer, {
        maxWidth: 1600,
        maxHeight: 1200,
        thumbWidth: 360,
        thumbHeight: 260,
        quality: 82,
        fallbackExt: val.ext,
        fallbackMime: val.mime,
      });
      const filename = saveCmsBufferToDisk(opt.mainBuffer, opt.mainExt, 'media');
      let thumbFilename: string | null = opt.thumbBuffer
        ? saveCmsBufferToDisk(opt.thumbBuffer, '.webp', 'media-thumb')
        : null;
      if (files.thumbFile?.[0]) {
        const thumbVal = validateCmsImageUpload(files.thumbFile[0]);
        if (thumbVal.ok) {
          const optThumb = await optimizeUploadedImage(files.thumbFile[0].buffer, {
            maxWidth: 360,
            maxHeight: 260,
            quality: 80,
            fallbackExt: thumbVal.ext,
            fallbackMime: thumbVal.mime,
          });
          safeUnlinkCmsFile(thumbFilename);
          thumbFilename = saveCmsBufferToDisk(optThumb.mainBuffer, optThumb.mainExt, 'media-thumb');
        }
      }

      const media = await repo.createCmsMedia({
        title,
        category,
        filename,
        thumbFilename,
        url: `/images/cms/${filename}`,
        thumbUrl: thumbFilename ? `/images/cms/${thumbFilename}` : `/images/cms/${filename}`,
        mimeType: opt.mainMime,
        sizeBytes: opt.optimizedSizeBytes,
      });

      if (wantsJson(req)) return res.json({ ok: true, media });
      setFlash(req, { alertType: 'success', alertMessage: `تم رفع الصورة "${media.title}" إلى مكتبة الوسائط بنجاح.` });
      return res.redirect('/Admin/WebsiteSetup?tab=media');
    } catch (err) {
      next(err);
    }
  }
);

// Replace Media File
router.post(
  '/Admin/WebsiteSetup/Media/:token/Replace',
  authorizeRoles('Admin'),
  (req, res, next) => {
    uploadCms.fields([
      { name: 'file', maxCount: 1 },
      { name: 'thumbFile', maxCount: 1 },
    ])(req, res, (err) => {
      if (err) {
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: 'فشل استبدال الملف أو تجاوز 8 ميجابايت.' });
        setFlash(req, { alertType: 'danger', alertMessage: 'فشل استبدال الملف أو تجاوز الحد الأقصى.' });
        return res.redirect('/Admin/WebsiteSetup?tab=media');
      }
      next();
    });
  },
  verifyCsrfAfterMulter,
  async (req: Request, res: Response, next) => {
    try {
      const id = decodeOpaqueId('media', req.params.token);
      if (!id) {
        return res.status(404).send('معرف صورة غير صالح.');
      }

      const files = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {};
      const mainFile = files.file?.[0];
      const val = validateCmsImageUpload(mainFile);
      if (!val.ok || !mainFile) {
        const msg = val.ok ? 'يرجى اختيار ملف صورة صالح للاستبدال.' : val.message;
        if (wantsJson(req)) return res.status(400).json({ ok: false, message: msg });
        setFlash(req, { alertType: 'danger', alertMessage: msg });
        return res.redirect('/Admin/WebsiteSetup?tab=media');
      }

      const opt = await optimizeUploadedImage(mainFile.buffer, {
        maxWidth: 1600,
        maxHeight: 1200,
        thumbWidth: 360,
        thumbHeight: 260,
        quality: 82,
        fallbackExt: val.ext,
        fallbackMime: val.mime,
      });
      const filename = saveCmsBufferToDisk(opt.mainBuffer, opt.mainExt, 'media');
      let thumbFilename: string | null = opt.thumbBuffer
        ? saveCmsBufferToDisk(opt.thumbBuffer, '.webp', 'media-thumb')
        : null;
      if (files.thumbFile?.[0]) {
        const thumbVal = validateCmsImageUpload(files.thumbFile[0]);
        if (thumbVal.ok) {
          const optThumb = await optimizeUploadedImage(files.thumbFile[0].buffer, {
            maxWidth: 360,
            maxHeight: 260,
            quality: 80,
            fallbackExt: thumbVal.ext,
            fallbackMime: thumbVal.mime,
          });
          safeUnlinkCmsFile(thumbFilename);
          thumbFilename = saveCmsBufferToDisk(optThumb.mainBuffer, optThumb.mainExt, 'media-thumb');
        }
      }

      const result = await repo.replaceCmsMedia(id, {
        title: String(req.body.title ?? '').trim() || undefined,
        category: req.body.category ? parseCategory(req.body.category) : undefined,
        filename,
        thumbFilename,
        url: `/images/cms/${filename}`,
        thumbUrl: thumbFilename ? `/images/cms/${thumbFilename}` : `/images/cms/${filename}`,
        mimeType: opt.mainMime,
        sizeBytes: opt.optimizedSizeBytes,
      });

      if (!result) {
        safeUnlinkCmsFile(filename);
        safeUnlinkCmsFile(thumbFilename);
        if (wantsJson(req)) return res.status(404).json({ ok: false, message: 'الصورة غير موجودة.' });
        setFlash(req, { alertType: 'danger', alertMessage: 'الصورة غير موجودة.' });
        return res.redirect('/Admin/WebsiteSetup?tab=media');
      }

      if (!result.oldWasSeedAsset && !result.oldStillReferencedInPublished) {
        safeUnlinkCmsFile(result.oldFilename);
        safeUnlinkCmsFile(result.oldThumbFilename);
      }

      const publishState = await repo.getCmsPublishState();
      if (wantsJson(req)) return res.json({ ok: true, media: result.updated, publishState });
      setFlash(req, {
        alertType: 'success',
        alertMessage: 'تم استبدال الصورة وتحديث استخدامها في المسودة بنجاح.',
      });
      return res.redirect('/Admin/WebsiteSetup?tab=media');
    } catch (err) {
      next(err);
    }
  }
);

// Delete Unused Media Item
router.post('/Admin/WebsiteSetup/Media/:token/Delete', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const id = decodeOpaqueId('media', req.params.token);
    if (!id) {
      return res.status(404).send('معرف صورة غير صالح.');
    }

    const result = await repo.deleteCmsMedia(id);
    if (!result.deleted) {
      if (wantsJson(req)) return res.status(409).json({ ok: false, message: result.reason });
      setFlash(req, { alertType: 'danger', alertMessage: result.reason || 'تعذر حذف الصورة.' });
      return res.redirect('/Admin/WebsiteSetup?tab=media');
    }

    if (result.item && !result.item.isSeedAsset) {
      safeUnlinkCmsFile(result.item.filename);
      safeUnlinkCmsFile(result.item.thumbFilename);
    }

    if (wantsJson(req)) return res.json({ ok: true });
    setFlash(req, { alertType: 'success', alertMessage: 'تم حذف الصورة غير المستخدمة من مكتبة الوسائط.' });
    return res.redirect('/Admin/WebsiteSetup?tab=media');
  } catch (err) {
    next(err);
  }
});

// Publish All Draft Changes to Live Public Site
router.post('/Admin/WebsiteSetup/Publish', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const actor = req.session.fullName || 'الإدارة';
    const publishState = await repo.publishAllCmsDrafts(actor);
    if (wantsJson(req)) return res.json({ ok: true, publishState });
    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم نشر كافة التعديلات بنجاح وأصبحت ظاهرة الآن للزوار على الموقع العام.',
    });
    const backTab = String(req.body.returnTab ?? 'home').trim();
    return res.redirect(`/Admin/WebsiteSetup?tab=${encodeURIComponent(backTab)}`);
  } catch (err) {
    next(err);
  }
});

// Discard Draft Changes (Revert to Last Published Snapshot)
router.post('/Admin/WebsiteSetup/Discard', authorizeRoles('Admin'), async (req, res, next) => {
  try {
    const publishState = await repo.discardCmsDrafts();
    if (wantsJson(req)) return res.json({ ok: true, publishState });
    setFlash(req, {
      alertType: 'info',
      alertMessage: 'تم تجاهل تعديلات المسودة واستعادة النسخة المنشورة الحالية.',
    });
    const backTab = String(req.body.returnTab ?? 'home').trim();
    return res.redirect(`/Admin/WebsiteSetup?tab=${encodeURIComponent(backTab)}`);
  } catch (err) {
    next(err);
  }
});

export default router;

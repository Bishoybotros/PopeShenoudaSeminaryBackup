import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import {
  ADMISSION_DOC_SPECS,
  AdmissionDocKey,
  AdmissionDocumentMeta,
  ADMISSION_IMAGES_DIR,
  PRIVATE_ADMISSIONS_DIR,
  MAX_ADMISSION_FILE_BYTES,
  formatFileSizeArabic,
  formatPhoneForTel,
  formatPhoneForWhatsApp,
  getAdmissionStatusMeta,
  normalizePhoneDigits,
  resolveLegacyAdmissionFilePath,
  resolvePrivateAdmissionFilePath,
  validateAdmissionTextFields,
  validateUploadedDocument,
} from '../admissionHelper.js';
import { authorizeRoles, setFlash } from '../middleware/auth.js';
import { publicFormRateLimiter, verifyCsrfAfterMulter } from '../middleware/security.js';
import { optimizeUploadedImage } from '../imageService.js';
import { buildPaginationQuery, getPaginationWindow, parsePaginationParams } from '../paginationHelper.js';
import { repo } from '../repo.js';
import { decodeOpaqueId, encodeOpaqueId } from '../security/tokens.js';

const router = Router();

const uploadAdmissionFiles = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ADMISSION_FILE_BYTES,
    files: 4,
  },
}).fields([
  { name: 'recommendationLetter', maxCount: 1 },
  { name: 'nationalIdImage', maxCount: 1 },
  { name: 'personalPhoto', maxCount: 1 },
  { name: 'qualificationCertificate', maxCount: 1 },
]);

const DOC_KEYS: AdmissionDocKey[] = [
  'recommendationLetter',
  'nationalIdImage',
  'personalPhoto',
  'qualificationCertificate',
];

function ensureFormToken(req: Request): string {
  if (!req.session.admissionFormToken) {
    req.session.admissionFormToken = crypto.randomUUID();
  }
  return req.session.admissionFormToken;
}

function emptyFormValues() {
  return {
    fullName: '',
    phone: '',
    dateOfBirth: '',
    qualification: '',
    church: '',
    diocese: '',
    serviceName: '',
    confessionFather: '',
  };
}

// ==========================================
// PUBLIC APPLICANT ROUTES
// ==========================================
router.get(
  ['/Admission', '/Admission/Index', '/Admission/Apply', '/Home/Admission'],
  (req, res) => {
    const formToken = ensureFormToken(req);
    res.render('admission/apply', {
      title: 'طلب الالتحاق بالكلية',
      description: 'نموذج التقديم الإلكتروني للالتحاق بكلية البابا شنودة الثالث الإكليريكية',
      docSpecs: ADMISSION_DOC_SPECS,
      maxFileSizeMb: 5,
      formToken,
      values: emptyFormValues(),
      fieldErrors: {} as Record<string, string>,
      docErrors: {} as Record<string, string>,
      formError: null as string | null,
    });
  }
);

router.post('/Admission', publicFormRateLimiter, (req: Request, res: Response, next: NextFunction) => {
  uploadAdmissionFiles(req, res, (uploadErr: unknown) => {
    verifyCsrfAfterMulter(req, res, async () => {
      try {
        const { values, fieldErrors } = validateAdmissionTextFields(
          (req.body ?? {}) as Record<string, unknown>
        );
        const docErrors: Partial<Record<AdmissionDocKey, string>> = {};

      const renderFormError = (statusCode: number, message: string) => {
        const formToken = ensureFormToken(req);
        return res.status(statusCode).render('admission/apply', {
          title: 'طلب الالتحاق بالكلية',
          description: 'نموذج التقديم الإلكتروني للالتحاق بكلية البابا شنودة الثالث الإكليريكية',
          docSpecs: ADMISSION_DOC_SPECS,
          maxFileSizeMb: 5,
          formToken,
          values,
          fieldErrors,
          docErrors,
          formError: message,
        });
      };

      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError) {
          if (uploadErr.code === 'LIMIT_FILE_SIZE') {
            if (uploadErr.field && DOC_KEYS.includes(uploadErr.field as AdmissionDocKey)) {
              const key = uploadErr.field as AdmissionDocKey;
              docErrors[key] = `حجم ملف "${ADMISSION_DOC_SPECS[key].label}" يتجاوز 5 ميجابايت.`;
            }
            return renderFormError(
              400,
              'أحد الملفات المرفقة يتجاوز الحد الأقصى المسموح به (5 ميجابايت لكل مستند).'
            );
          }
          return renderFormError(400, 'حدث خطأ أثناء رفع الملفات. يرجى التأكد من الحقول والمحاولة مجدداً.');
        }
        return next(uploadErr);
      }

      // Prevent duplicate submission / replay of an already-submitted form token
      const submittedToken = String(req.body?.formToken ?? '').trim();
      const sessionToken = req.session.admissionFormToken;
      if (!submittedToken || !sessionToken || submittedToken !== sessionToken) {
        if (req.session.admissionConfirmation) {
          return res.redirect('/Admission/ThankYou');
        }
        req.session.admissionFormToken = crypto.randomUUID();
        return renderFormError(
          409,
          'انتهت صلاحية جلسة النموذج أو تم إرساله مسبقاً. يرجى مراجعة البيانات والمحاولة مرة أخرى.'
        );
      }

      const filesMap = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      const validatedDocs: Partial<
        Record<
          AdmissionDocKey,
          { file: Express.Multer.File; ext: string; mime: string }
        >
      > = {};

      for (const key of DOC_KEYS) {
        const uploaded = filesMap[key]?.[0];
        const check = validateUploadedDocument(key, uploaded);
        if (!check.ok) {
          docErrors[key] = check.message;
        } else if (uploaded) {
          validatedDocs[key] = { file: uploaded, ext: check.ext, mime: check.mime };
        }
      }

      if (Object.keys(fieldErrors).length > 0 || Object.keys(docErrors).length > 0) {
        return renderFormError(
          400,
          'يرجى استكمال جميع البيانات والمستندات المطلوبة بشكل صحيح قبل إرسال الطلب.'
        );
      }

      const normalizedPhone = normalizePhoneDigits(values.phone);
      const duplicate = await repo.findDuplicateActiveAdmission(normalizedPhone);
      if (duplicate) {
        return renderFormError(
          409,
          `تم تقديم طلب التحاق مسبقاً بنفس رقم التليفون (رقم الطلب: ${duplicate.requestCode} — الحالة: ${getAdmissionStatusMeta(duplicate.status).label}). لا يمكن تكرار التقديم لنفس الطلب.`
        );
      }

      // Persist uploaded admission photos inside wwwroot/images/admissions (blocked from direct static access) and PDFs in private_uploads/admissions
      await Promise.all([
        fs.mkdir(PRIVATE_ADMISSIONS_DIR, { recursive: true }),
        fs.mkdir(ADMISSION_IMAGES_DIR, { recursive: true }),
      ]);
      const writtenFilePaths: string[] = [];
      const documentsMeta = {} as Record<AdmissionDocKey, AdmissionDocumentMeta>;
      const nowIso = new Date().toISOString();

      try {
        for (const key of DOC_KEYS) {
          const item = validatedDocs[key]!;
          let fileBuffer = item.file.buffer;
          let finalExt = item.ext;
          let finalMime = item.mime;

          if (item.ext !== '.pdf') {
            try {
              const isPhoto = key === 'personalPhoto';
              const optimized = await optimizeUploadedImage(item.file.buffer, {
                maxWidth: isPhoto ? 800 : 1600,
                maxHeight: isPhoto ? 800 : 1600,
                quality: 84,
                fallbackExt: item.ext,
                fallbackMime: item.mime,
              });
              fileBuffer = optimized.mainBuffer;
              finalExt = optimized.mainExt;
              finalMime = optimized.mainMime;
            } catch {
              docErrors[key] = `تعذر معالجة ملف "${ADMISSION_DOC_SPECS[key].label}". يرجى التأكد من سلامة الصورة.`;
              return renderFormError(
                400,
                'يرجى التأكد من سلامة جميع الصور المرفقة وإعادة المحاولة.'
              );
            }
          }

          const storedFilename = `${crypto.randomUUID()}${finalExt}`;
          const targetPath = resolvePrivateAdmissionFilePath(storedFilename);
          if (!targetPath) {
            throw new Error('Failed to resolve safe storage path.');
          }
          await fs.writeFile(targetPath, fileBuffer);
          writtenFilePaths.push(targetPath);

          documentsMeta[key] = {
            docKey: key,
            label: ADMISSION_DOC_SPECS[key].label,
            storedFilename,
            originalFilename: path.basename(item.file.originalname || storedFilename),
            mimeType: finalMime,
            sizeBytes: fileBuffer.length,
            uploadedAt: nowIso,
          };
        }

        const created = await repo.createAdmissionRequest({
          fullName: values.fullName,
          phone: values.phone,
          normalizedPhone,
          dateOfBirth: values.dateOfBirth,
          qualification: values.qualification,
          church: values.church,
          diocese: values.diocese,
          serviceName: values.serviceName,
          confessionFather: values.confessionFather,
          documents: documentsMeta,
        });

        // Consume one-time form token so back/double-submit cannot create duplicates
        delete req.session.admissionFormToken;
        req.session.admissionConfirmation = {
          requestCode: created.requestCode,
          fullName: created.fullName,
          submittedAt: created.submittedAt,
        };

        return res.redirect('/Admission/ThankYou');
      } catch (persistErr) {
        await Promise.all(
          writtenFilePaths.map((p) => fs.unlink(p).catch(() => undefined))
        );
        throw persistErr;
      }
    } catch (err) {
      next(err);
    }
    });
  });
});

router.get('/Admission/ThankYou', (req, res) => {
  const confirmation = req.session.admissionConfirmation;
  if (!confirmation) {
    return res.redirect('/Admission');
  }

  return res.render('admission/thankYou', {
    title: 'تم استلام طلب الالتحاق بنجاح',
    description: 'تأكيد استلام طلب الالتحاق بكلية البابا شنودة الثالث الإكليريكية',
    confirmation,
  });
});

// ==========================================
// ADMIN ADMISSION MANAGEMENT ROUTES
// ==========================================
router.use('/Admin/Admissions', authorizeRoles('Admin'));

router.get('/Admin/Admissions', async (req, res, next) => {
  try {
    const rawStatus = String(req.query.status ?? 'all').trim();
    const statusFilter = ['Pending', 'Accepted', 'Rejected'].includes(rawStatus)
      ? rawStatus
      : 'all';
    const searchQuery = String(req.query.q ?? '').trim();
    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

    const [paged, counts] = await Promise.all([
      repo.getAdmissionRequestsPaged({ status: statusFilter, search: searchQuery, page, pageSize }),
      repo.getAdmissionStatusCounts(),
    ]);

    res.render('admin/admissions', {
      title: 'طلبات الالتحاق',
      requests: paged.items,
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Admin/Admissions',
      paginationQuery: {
        status: statusFilter !== 'all' ? statusFilter : null,
        q: searchQuery || null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
      counts,
      statusFilter,
      searchQuery,
      getAdmissionStatusMeta,
      formatPhoneForWhatsApp,
      formatPhoneForTel,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Admissions/:token', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('admission', req.params.token);
    if (!id) {
      return res.status(404).send('طلب الالتحاق غير موجود');
    }

    const requestItem = await repo.getAdmissionRequestById(id);
    if (!requestItem) {
      return res.status(404).send('طلب الالتحاق غير موجود');
    }

    res.render('admin/admissionDetail', {
      title: `تفاصيل طلب الالتحاق - ${requestItem.fullName}`,
      requestItem,
      docKeys: DOC_KEYS,
      getAdmissionStatusMeta,
      formatPhoneForWhatsApp,
      formatPhoneForTel,
      formatFileSizeArabic,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/Admin/Admissions/:token/Documents/:docKey', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('admission', req.params.token);
    const docKey = String(req.params.docKey ?? '') as AdmissionDocKey;
    if (!id || !DOC_KEYS.includes(docKey)) {
      return res.status(404).send('المستند غير موجود');
    }

    const requestItem = await repo.getAdmissionRequestById(id);
    const docMeta = requestItem?.documents?.[docKey];
    if (!requestItem || !docMeta) {
      return res.status(404).send('المستند غير موجود');
    }

    const filePath = resolvePrivateAdmissionFilePath(docMeta.storedFilename);
    const legacyPath = resolveLegacyAdmissionFilePath(docMeta.storedFilename);
    if (!filePath && !legacyPath) {
      return res.status(404).send('المستند غير موجود');
    }

    let fileBuffer: Buffer | null = null;
    for (const candidate of [filePath, legacyPath]) {
      if (!candidate) continue;
      try {
        fileBuffer = await fs.readFile(candidate);
        break;
      } catch {
        // try next fallback location
      }
    }
    if (!fileBuffer) {
      return res.status(404).send('تعذر العثور على الملف على الخادم');
    }

    const isDownload = String(req.query.download ?? '') === '1';
    const encodedName = encodeURIComponent(docMeta.originalFilename || `${docKey}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', docMeta.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodedName}`
    );
    return res.send(fileBuffer);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Admissions/:token/Accept', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('admission', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const adminNote = String(req.body.adminNote ?? '').trim();
    const reviewer = req.session.fullName || 'إدارة الكلية';
    const updated = await repo.updateAdmissionDecision({
      id,
      decision: 'Accepted',
      adminNote: req.body.adminNote !== undefined ? adminNote : undefined,
      reviewedBy: reviewer,
    });
    if (!updated) return res.status(404).send('Not found');

    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم قبول طلب الالتحاق الخاص بـ "${updated.fullName}" وأصبح مؤهلاً لإنشاء حساب طالب.`,
    });

    const redirectTarget =
      String(req.body.returnTo ?? '') === 'list'
        ? '/Admin/Admissions'
        : `/Admin/Admissions/${encodeOpaqueId('admission', id)}`;
    res.redirect(redirectTarget);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Admissions/:token/Reject', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('admission', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const rejectionReason = String(req.body.rejectionReason ?? '').trim();
    const adminNote = String(req.body.adminNote ?? '').trim();
    if (!rejectionReason) {
      setFlash(req, {
        alertType: 'error',
        alertMessage: 'يرجى إدخال سبب رفض طلب الالتحاق قبل تأكيد الرفض.',
      });
      return res.redirect(`/Admin/Admissions/${encodeOpaqueId('admission', id)}`);
    }

    const reviewer = req.session.fullName || 'إدارة الكلية';
    const updated = await repo.updateAdmissionDecision({
      id,
      decision: 'Rejected',
      rejectionReason,
      adminNote: req.body.adminNote !== undefined ? adminNote : undefined,
      reviewedBy: reviewer,
    });
    if (!updated) return res.status(404).send('Not found');

    setFlash(req, {
      alertType: 'success',
      alertMessage: `تم رفض طلب الالتحاق الخاص بـ "${updated.fullName}" وحفظ سبب الرفض في السجل.`,
    });

    const redirectTarget =
      String(req.body.returnTo ?? '') === 'list'
        ? '/Admin/Admissions'
        : `/Admin/Admissions/${encodeOpaqueId('admission', id)}`;
    res.redirect(redirectTarget);
  } catch (err) {
    next(err);
  }
});

router.post('/Admin/Admissions/:token/Note', async (req, res, next) => {
  try {
    const id = decodeOpaqueId('admission', req.params.token);
    if (!id) return res.status(404).send('Not found');

    const adminNote = String(req.body.adminNote ?? '').trim();
    const actorName = req.session.fullName || 'إدارة الكلية';
    const updated = await repo.addAdmissionNote({ id, adminNote, actorName });
    if (!updated) return res.status(404).send('Not found');

    setFlash(req, {
      alertType: 'success',
      alertMessage: 'تم حفظ الملاحظة الإدارية وتحديث سجل الطلب.',
    });
    res.redirect(`/Admin/Admissions/${encodeOpaqueId('admission', id)}`);
  } catch (err) {
    next(err);
  }
});

export default router;

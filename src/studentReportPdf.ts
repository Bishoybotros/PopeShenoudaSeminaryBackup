import fs from 'fs';
import path from 'path';
import bidiFactory from 'bidi-js';
import reshaper from 'arabic-persian-reshaper';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { resolvePrivateCmsMediaPath, type CmsSiteSettingsMap } from './cmsHelper.js';
import {
  DEFAULT_LEGACY_ACADEMIC_YEAR,
  classifySecondRoundResult,
  computeFirstRoundDashboardStats,
  computeOverallAcademicStatus,
  formatAcademicYearLabel,
  splitStudentGradesByRound,
  type GradeRecordLike,
  type StudentAcademicYearSummary,
} from './gradesHelper.js';
import {
  formatPromotionDecisionLabel,
  type AcademicPromotionHistory,
} from './promotionHelper.js';
import type { StudentAdmissionProfile } from './studentLifecycleHelper.js';
import type { HydratedUser } from './repo.js';

const bidi = bidiFactory();

export function resolvePdfFontPaths(): { regular: string | null; bold: string | null } {
  const baseDir = typeof __dirname === 'string' ? __dirname : process.cwd();
  const regularCandidates = [
    path.resolve(process.cwd(), 'assets/fonts/Alexandria-Regular.ttf'),
    path.resolve(baseDir, '..', 'assets/fonts/Alexandria-Regular.ttf'),
    path.resolve(baseDir, '..', '..', 'assets/fonts/Alexandria-Regular.ttf'),
    path.resolve(process.cwd(), 'wwwroot/fonts/Alexandria-Regular.ttf'),
    path.resolve(process.cwd(), 'assets/fonts/DejaVuSans.ttf'),
    path.resolve(baseDir, '..', 'assets/fonts/DejaVuSans.ttf'),
    path.resolve(baseDir, '..', '..', 'assets/fonts/DejaVuSans.ttf'),
    path.resolve(process.cwd(), 'wwwroot/fonts/DejaVuSans.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  ];
  const boldCandidates = [
    path.resolve(process.cwd(), 'assets/fonts/Alexandria-Bold.ttf'),
    path.resolve(baseDir, '..', 'assets/fonts/Alexandria-Bold.ttf'),
    path.resolve(baseDir, '..', '..', 'assets/fonts/Alexandria-Bold.ttf'),
    path.resolve(process.cwd(), 'wwwroot/fonts/Alexandria-Bold.ttf'),
    path.resolve(process.cwd(), 'assets/fonts/DejaVuSans-Bold.ttf'),
    path.resolve(baseDir, '..', 'assets/fonts/DejaVuSans-Bold.ttf'),
    path.resolve(baseDir, '..', '..', 'assets/fonts/DejaVuSans-Bold.ttf'),
    path.resolve(process.cwd(), 'wwwroot/fonts/DejaVuSans-Bold.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  ];

  const regular = regularCandidates.find((p) => fs.existsSync(p)) ?? null;
  const bold = boldCandidates.find((p) => fs.existsSync(p)) ?? regular;
  return { regular, bold };
}

export interface ReportGradeRow {
  index: number;
  subjectId: number;
  subjectName: string;
  round: number;
  maxScore: number;
  minScore: number;
  score: number;
  percentage: number;
  percentageText: string;
  statusLabel: string;
  isPassed: boolean;
  pillColor: string;
}

export interface StudentAcademicReportData {
  studentId: number;
  studentName: string;
  studentNameEnglish: string | null;
  studentCode: string;
  academicLevelLabel: string;
  selectedYear: number | null;
  selectedYearLabel: string;
  totalSubjectsCount: number;
  passedSubjectsCount: number;
  failedSubjectsCount: number;
  totalObtainedScore: number;
  totalMaxScore: number;
  overallAvgScore: number | string;
  overallAvgPercent: string;
  firstRoundPassedCount: number;
  firstRoundFailedCount: number;
  firstRoundAvgPercent: string;
  hasPublishedSecondRound: boolean;
  promotedBySecondRoundCount: number;
  stillFailedInSecondRoundCount: number;
  academicStatusText: string;
  promotionDecisionText: string | null;
  firstRoundRows: ReportGradeRow[];
  secondRoundRows: ReportGradeRow[];
  generatedAtIso: string;
  generatedDateDisplay: string;
  branding: {
    collegeTitleAr: string;
    collegeSubtitleEn: string;
    footerAddress: string;
    logoUrl: string;
    leftHeaderImageUrl: string;
    rightHeaderImageUrl: string;
  };
}

function normalizeReportGradeYear(rawYear: number): number {
  return Number.isInteger(rawYear) && rawYear > 0 ? rawYear : DEFAULT_LEGACY_ACADEMIC_YEAR;
}

function classifyRoundOneLabel(score: number, minScore: number, maxScore: number): {
  label: string;
  isPassed: boolean;
  percentage: number;
  pillColor: string;
} {
  const safeMax = maxScore > 0 ? maxScore : 100;
  const pct = (score / safeMax) * 100;
  const isPassed = score >= minScore;
  if (!isPassed) {
    return { label: 'راسب', isPassed: false, percentage: pct, pillColor: '#DC2626' };
  }
  if (pct >= 85) return { label: 'ممتاز', isPassed: true, percentage: pct, pillColor: '#16803C' };
  if (pct >= 75) return { label: 'جيد جداً', isPassed: true, percentage: pct, pillColor: '#1D4ED8' };
  if (pct >= 60) return { label: 'جيد', isPassed: true, percentage: pct, pillColor: '#92400E' };
  return { label: 'مقبول', isPassed: true, percentage: pct, pillColor: '#7C2D12' };
}

export function buildStudentAcademicReportData(params: {
  student: HydratedUser;
  admissionProfile?: StudentAdmissionProfile | null;
  allGrades: Array<GradeRecordLike & { grade?: { id?: number; name?: string } | null }>;
  promotionHistory: AcademicPromotionHistory[];
  yearHistory: StudentAcademicYearSummary[];
  requestedYear: number | null;
  siteSettings: CmsSiteSettingsMap;
  now?: Date;
}): StudentAcademicReportData {
  const {
    student,
    admissionProfile,
    allGrades,
    promotionHistory,
    yearHistory,
    requestedYear,
    siteSettings,
  } = params;
  const now = params.now ?? new Date();

  // Enforce strictly published grades only
  const publishedOnly = allGrades.filter((g) => g.isPublished === true);
  const availableYears = yearHistory.map((y) => y.year);
  const selectedYear =
    requestedYear !== null
      ? requestedYear
      : availableYears.length > 0
        ? availableYears[0]
        : null;

  const yearScopedPublished =
    selectedYear !== null
      ? publishedOnly.filter((g) => normalizeReportGradeYear(g.year) === selectedYear)
      : [];

  const selectedYearMeta = yearHistory.find((y) => y.year === selectedYear) ?? null;
  const scopedHistoricalGradeId =
    selectedYearMeta && selectedYearMeta.gradeIds.length === 1
      ? selectedYearMeta.gradeIds[0]
      : null;

  const academicLevelLabel = selectedYearMeta
    ? selectedYearMeta.historicalLevelLabel
    : student.grade?.name || 'غير محددة';

  const { firstRoundGrades, publishedSecondRoundGrades } =
    splitStudentGradesByRound(yearScopedPublished);

  const firstRoundStats = computeFirstRoundDashboardStats(yearScopedPublished);
  const overallStats = computeOverallAcademicStatus(
    yearScopedPublished.map((g) => ({
      ...g,
      year: selectedYear ?? g.year,
    })),
    {
      studentId: student.id,
      gradeId: scopedHistoricalGradeId,
      year: selectedYear,
      includeUnpublished: false,
    }
  );

  const firstRoundRows: ReportGradeRow[] = [...firstRoundGrades]
    .sort((a, b) => {
      const pa = a.subject?.maxScore && a.subject.maxScore > 0 ? a.score / a.subject.maxScore : 0;
      const pb = b.subject?.maxScore && b.subject.maxScore > 0 ? b.score / b.subject.maxScore : 0;
      if (pb !== pa) return pb - pa;
      return (a.subject?.name || '').localeCompare(b.subject?.name || '', 'ar');
    })
    .map((g, idx) => {
      const maxScore = g.subject?.maxScore && g.subject.maxScore > 0 ? g.subject.maxScore : 100;
      const minScore = g.subject?.minScore ?? 50;
      const cls = classifyRoundOneLabel(g.score, minScore, maxScore);
      const roundedPct = Math.round(cls.percentage * 10) / 10;
      return {
        index: idx + 1,
        subjectId: g.subjectId,
        subjectName: g.subject?.name || `مادة #${g.subjectId}`,
        round: 1,
        maxScore,
        minScore,
        score: g.score,
        percentage: roundedPct,
        percentageText: `${roundedPct}%`,
        statusLabel: cls.label,
        isPassed: cls.isPassed,
        pillColor: cls.pillColor,
      };
    });

  const secondRoundRows: ReportGradeRow[] = [...publishedSecondRoundGrades]
    .sort((a, b) => (a.subject?.name || '').localeCompare(b.subject?.name || '', 'ar'))
    .map((g, idx) => {
      const maxScore = g.subject?.maxScore && g.subject.maxScore > 0 ? g.subject.maxScore : 100;
      const minScore = g.subject?.minScore ?? 50;
      const cls = classifySecondRoundResult(g.score, minScore, maxScore);
      return {
        index: idx + 1,
        subjectId: g.subjectId,
        subjectName: g.subject?.name || `مادة #${g.subjectId}`,
        round: 2,
        maxScore: cls.maxScore,
        minScore: cls.minScore,
        score: g.score,
        percentage: cls.roundedPercentage,
        percentageText: `${cls.roundedPercentage}%`,
        statusLabel: cls.isPassed ? cls.label : 'راسب (دور ثانٍ)',
        isPassed: cls.isPassed,
        pillColor: cls.barColor,
      };
    });

  let totalObtainedScore = 0;
  let totalMaxScore = 0;
  for (const rec of overallStats.finalSubjectResults) {
    totalObtainedScore += rec.score;
    totalMaxScore += rec.subject?.maxScore && rec.subject.maxScore > 0 ? rec.subject.maxScore : 100;
  }
  totalObtainedScore = Math.round(totalObtainedScore * 10) / 10;
  totalMaxScore = Math.round(totalMaxScore * 10) / 10;

  const yearPromotion =
    selectedYear !== null
      ? promotionHistory.find((p) => normalizeReportGradeYear(p.academicYear) === selectedYear) ?? null
      : null;

  const promotionDecisionText = yearPromotion
    ? formatPromotionDecisionLabel(yearPromotion.decision).label
    : null;

  let academicStatusText = 'لا توجد نتائج منشورة لهذا العام الدراسي';
  if (student.academicStatus === 'Graduate' && (selectedYear === null || availableYears[0] === selectedYear)) {
    academicStatusText = 'خريج (Graduate)';
  } else if (yearPromotion) {
    academicStatusText = promotionDecisionText!;
  } else if (overallStats.totalSubjectsCount > 0) {
    if (overallStats.failedSubjectsCount === 0) {
      academicStatusText = 'ناجح في جميع المواد (Passed All Subjects)';
    } else if (!overallStats.hasPublishedSecondRound) {
      academicStatusText = `دور ثانٍ في ${overallStats.failedSubjectsCount} مادة`;
    } else if (overallStats.failedSubjectsCount <= 3 && scopedHistoricalGradeId !== 4) {
      academicStatusText = `منقول بمواد تخلف (${overallStats.failedSubjectsCount})`;
    } else {
      academicStatusText = `مواد غير مجتازة (${overallStats.failedSubjectsCount})`;
    }
  }

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const generatedDateDisplay = `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}-${pad2(
    now.getUTCDate()
  )} ${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())} UTC`;

  return {
    studentId: student.id,
    studentName: student.fullName,
    studentNameEnglish: admissionProfile?.fullNameEnglish?.trim() || null,
    studentCode: student.code || String(student.id),
    academicLevelLabel,
    selectedYear,
    selectedYearLabel: formatAcademicYearLabel(selectedYear),
    totalSubjectsCount: overallStats.totalSubjectsCount,
    passedSubjectsCount: overallStats.passedSubjectsCount,
    failedSubjectsCount: overallStats.failedSubjectsCount,
    totalObtainedScore,
    totalMaxScore,
    overallAvgScore: overallStats.overallAvgScore,
    overallAvgPercent: overallStats.overallAvgPercent,
    firstRoundPassedCount: firstRoundStats.passedCount,
    firstRoundFailedCount: firstRoundStats.failedCount,
    firstRoundAvgPercent: firstRoundStats.generalAvgPercent,
    hasPublishedSecondRound: overallStats.hasPublishedSecondRound,
    promotedBySecondRoundCount: overallStats.promotedBySecondRoundCount,
    stillFailedInSecondRoundCount: overallStats.stillFailedInSecondRoundCount,
    academicStatusText,
    promotionDecisionText,
    firstRoundRows,
    secondRoundRows,
    generatedAtIso: now.toISOString(),
    generatedDateDisplay,
    branding: {
      collegeTitleAr: siteSettings.header_title_ar || 'كلية البابا شنودة الثالث الإكليريكية',
      collegeSubtitleEn:
        siteSettings.header_subtitle_en || 'Pope Shenouda III Theological Seminary',
      footerAddress:
        siteSettings.footer_address ||
        'مطرانية شبرا الخيمة وتوابعها بجوار المطافئ – محطة كلية الزراعة',
      logoUrl: siteSettings.header_logo_url || '/images/logo.jpg',
      leftHeaderImageUrl: siteSettings.header_left_image_url || '/images/png/pope-2.png',
      rightHeaderImageUrl: siteSettings.header_right_image_url || '/images/png/pope-1.png',
    },
  };
}

export function buildReportDownloadFilename(
  studentName: string,
  studentCode: string,
  yearLabel: string
): { asciiFallback: string; utf8Filename: string } {
  const cleanYear = String(yearLabel || 'report')
    .replace(/\//g, '-')
    .replace(/[^\w.-]/g, '') || 'all';
  const safeAsciiCode = String(studentCode || 'student').replace(/[^\w.-]/g, '_') || 'student';
  const cleanStudentName = String(studentName || 'student')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '_');

  return {
    asciiFallback: `Academic_Report_${safeAsciiCode}_${cleanYear}.pdf`,
    utf8Filename: `Academic_Report_${cleanStudentName}_${safeAsciiCode}_${cleanYear}.pdf`,
  };
}

// =========================================================================
// Arabic RTL + BiDi Text Shaping Helpers for PDFKit
// =========================================================================

const ARABIC_CHAR_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const PDFKIT_BIDI_OPTS: PDFKit.Mixins.TextOptions = { lineBreak: false, features: [] };
const RTL_MIRROR_MAP: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
  '<': '>',
  '>': '<',
};

export function containsArabicText(text: string): boolean {
  return ARABIC_CHAR_REGEX.test(text);
}

export function shapeVisualRtl(text: string): string {
  const clean = String(text ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E]/g, '');
  if (!clean) return '';
  if (!containsArabicText(clean)) {
    return clean;
  }
  const reshaped = reshaper.ArabicShaper.convertArabic(clean);
  const levels = bidi.getEmbeddingLevels(reshaped, 'rtl');
  return bidi.getReorderedString(reshaped, levels);
}

interface VisualBidiRun {
  text: string;
  isRtl: boolean;
}

export function splitVisualBidiRuns(logicalLine: string): VisualBidiRun[] {
  const clean = String(logicalLine ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E]/g, '');
  if (!clean) return [];
  if (!containsArabicText(clean)) {
    return [{ text: clean, isRtl: false }];
  }

  const embed = bidi.getEmbeddingLevels(clean, 'rtl');
  const visualIndices = bidi.getReorderedIndices(clean, embed);

  const grouped: Array<{ isRtl: boolean; chars: Array<{ ch: string; idx: number }> }> = [];
  for (const idx of visualIndices) {
    const level = embed.levels[idx];
    const isRtl = level % 2 === 1;
    let ch = clean[idx];
    if (isRtl && RTL_MIRROR_MAP[ch]) {
      ch = RTL_MIRROR_MAP[ch];
    }
    const prev = grouped[grouped.length - 1];
    if (prev && prev.isRtl === isRtl) {
      prev.chars.push({ ch, idx });
    } else {
      grouped.push({ isRtl, chars: [{ ch, idx }] });
    }
  }

  return grouped.map((g) => {
    if (g.isRtl) {
      // Pass contiguous Arabic runs in logical order with features: [] so PDFKit/fontkit
      // shapes OpenType ligatures & reverses the run once cleanly without word-splitting.
      const logical = [...g.chars]
        .sort((a, b) => a.idx - b.idx)
        .map((c) => c.ch)
        .join('');
      if (containsArabicText(logical)) {
        return { text: logical, isRtl: true };
      }
      return { text: g.chars.map((c) => c.ch).join(''), isRtl: false };
    }
    return { text: g.chars.map((c) => c.ch).join(''), isRtl: false };
  });
}

function measureBidiLineWidth(doc: PDFKit.PDFDocument, logicalLine: string): number {
  const runs = splitVisualBidiRuns(logicalLine);
  let total = 0;
  for (const run of runs) {
    total += doc.widthOfString(run.text, PDFKIT_BIDI_OPTS);
  }
  return total;
}

function drawBidiSingleLine(
  doc: PDFKit.PDFDocument,
  logicalLine: string,
  x: number,
  y: number,
  width: number,
  align: 'right' | 'left' | 'center'
): void {
  const runs = splitVisualBidiRuns(logicalLine);
  if (runs.length === 0) return;
  const widths = runs.map((r) => doc.widthOfString(r.text, PDFKIT_BIDI_OPTS));
  const totalW = widths.reduce((sum, w) => sum + w, 0);

  let curX = x;
  if (align === 'right') {
    curX = x + (width - totalW);
  } else if (align === 'center') {
    curX = x + (width - totalW) / 2;
  }

  for (let i = 0; i < runs.length; i++) {
    doc.text(runs[i].text, curX, y, PDFKIT_BIDI_OPTS);
    curX += widths[i];
  }
}

function wrapLogicalRtlLines(
  doc: PDFKit.PDFDocument,
  logicalText: string,
  maxWidth: number
): string[] {
  const paragraphs = String(logicalText ?? '').split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      const candidateWidth = measureBidiLineWidth(doc, candidate);
      if (current && candidateWidth > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) {
      lines.push(current);
    }
  }
  return lines.length > 0 ? lines : [''];
}

function drawBidiText(
  doc: PDFKit.PDFDocument,
  logicalText: string,
  x: number,
  y: number,
  opts: {
    width: number;
    align?: 'right' | 'left' | 'center';
    lineGap?: number;
  }
): number {
  const align = opts.align ?? (containsArabicText(logicalText) ? 'right' : 'left');
  const lines = wrapLogicalRtlLines(doc, logicalText, opts.width);
  const lineHeight = doc.currentLineHeight(true) + (opts.lineGap ?? 2);
  let curY = y;

  for (const line of lines) {
    drawBidiSingleLine(doc, line, x, curY, opts.width, align);
    curY += lineHeight;
  }
  return curY;
}

// =========================================================================
// Cached Brand Asset Loader (Reuses exact Homepage Header Assets)
// =========================================================================

interface CachedPdfImage {
  buffer: Buffer;
  width: number;
  height: number;
}

const pdfAssetCache = new Map<string, CachedPdfImage>();

function resolveAssetDiskPath(rawUrl: string, defaultRel: string): string | null {
  const wwwroot = path.resolve(process.cwd(), 'wwwroot');
  const tryUrl = (url: string): string | null => {
    const clean = String(url ?? '').split('?')[0].trim();
    if (clean.startsWith('/CmsMedia/')) {
      const fn = clean.slice('/CmsMedia/'.length);
      const p = resolvePrivateCmsMediaPath(fn);
      return p && fs.existsSync(p) ? p : null;
    }
    if (clean.startsWith('/images/')) {
      const p = path.resolve(wwwroot, clean.replace(/^\/+/, ''));
      if (p.startsWith(wwwroot + path.sep) && fs.existsSync(p)) {
        return p;
      }
    }
    return null;
  };

  return tryUrl(rawUrl) ?? tryUrl(defaultRel);
}

async function loadOptimizedPdfImage(
  rawUrl: string,
  defaultRel: string,
  maxWidth: number,
  maxHeight: number,
  asJpeg = false
): Promise<CachedPdfImage | null> {
  const resolvedPath = resolveAssetDiskPath(rawUrl, defaultRel);
  if (!resolvedPath) return null;

  const cacheKey = `${resolvedPath}|${maxWidth}x${maxHeight}|${asJpeg ? 'jpg' : 'png'}`;
  const cached = pdfAssetCache.get(cacheKey);
  if (cached) return cached;

  try {
    const srcBuf = await fs.promises.readFile(resolvedPath);
    let data: Buffer;
    let width = maxWidth;
    let height = maxHeight;

    try {
      const pipeline = sharp(srcBuf, { failOn: 'none' }).rotate().resize({
        width: maxWidth,
        height: maxHeight,
        fit: 'inside',
        withoutEnlargement: true,
      });

      const out = asJpeg
        ? await pipeline.flatten({ background: '#FAF5EE' }).jpeg({ quality: 86, mozjpeg: true }).toBuffer({ resolveWithObject: true })
        : await pipeline.png({ compressionLevel: 9, palette: true }).toBuffer({ resolveWithObject: true });

      data = out.data;
      width = out.info.width || maxWidth;
      height = out.info.height || maxHeight;
    } catch (sharpErr) {
      const isPng = srcBuf.length > 8 && srcBuf[0] === 0x89 && srcBuf[1] === 0x50 && srcBuf[2] === 0x4e && srcBuf[3] === 0x47;
      const isJpg = srcBuf.length > 3 && srcBuf[0] === 0xff && srcBuf[1] === 0xd8;
      if (!isPng && !isJpg) {
        console.warn('Skipping incompatible PDF header image:', resolvedPath, sharpErr);
        return null;
      }
      data = srcBuf;
    }

    const item: CachedPdfImage = { buffer: data, width, height };
    if (pdfAssetCache.size < 32) {
      pdfAssetCache.set(cacheKey, item);
    }
    return item;
  } catch (err) {
    console.warn('Unable to load PDF brand image:', resolvedPath, err);
    return null;
  }
}

function fitWithin(
  naturalW: number,
  naturalH: number,
  boxW: number,
  boxH: number
): { w: number; h: number } {
  const scale = Math.min(boxW / Math.max(naturalW, 1), boxH / Math.max(naturalH, 1));
  return { w: naturalW * scale, h: naturalH * scale };
}

// =========================================================================
// Official A4 PDF Renderer
// =========================================================================

const PALETTE = {
  walnutDark: '#4B3621',
  mocha: '#6F4E37',
  gold: '#C69C6D',
  goldSoft: '#E9DCCB',
  creamBg: '#FAF5EE',
  cardBg: '#FFFDF9',
  zebraBg: '#F8F3EC',
  border: '#DFD0BE',
  textMuted: '#7A6550',
  textDark: '#2D1E12',
  green: '#16803C',
  greenBg: '#ECFDF5',
  red: '#DC2626',
  redBg: '#FEF2F2',
  blue: '#1D4ED8',
};

export async function generateStudentAcademicReportPdf(
  report: StudentAcademicReportData
): Promise<Buffer> {
  const [logoImg, rightFatherImg, leftFatherImg] = await Promise.all([
    loadOptimizedPdfImage(report.branding.logoUrl, '/images/logo.jpg', 320, 320, true),
    loadOptimizedPdfImage(report.branding.rightHeaderImageUrl, '/images/png/pope-1.png', 300, 360, false),
    loadOptimizedPdfImage(report.branding.leftHeaderImageUrl, '/images/png/pope-2.png', 300, 360, false),
  ]);

  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 28, bottom: 28, left: 32, right: 32 },
    bufferPages: true,
    info: {
      Title: `Academic Report - ${report.studentName} (${report.selectedYearLabel})`,
      Author: report.branding.collegeSubtitleEn,
      Subject: 'Official Student Academic Grades Report',
    },
  });

  const fonts = resolvePdfFontPaths();
  if (fonts.regular) {
    doc.registerFont('Body', fonts.regular);
    doc.registerFont('Bold', fonts.bold || fonts.regular);
  } else {
    doc.registerFont('Body', 'Helvetica');
    doc.registerFont('Bold', 'Helvetica-Bold');
  }

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const donePromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const LEFT = 32;
  const RIGHT = 595.28 - 32;
  const CONTENT_W = RIGHT - LEFT; // 531.28
  const PAGE_BOTTOM_LIMIT = 782;

  const safeDrawPdfImage = (
    img: CachedPdfImage | null,
    x: number,
    y: number,
    maxW: number,
    maxH: number,
    centerInW?: number
  ): { w: number; h: number } | null => {
    if (!img) return null;
    const fitted = fitWithin(img.width, img.height, maxW, maxH);
    const drawX = centerInW !== undefined ? x + (centerInW - fitted.w) / 2 : x;
    try {
      doc.image(img.buffer, drawX, y, { width: fitted.w, height: fitted.h });
      return fitted;
    } catch (imgErr) {
      console.warn('Skipping incompatible PDF image during draw:', imgErr);
      return null;
    }
  };

  const drawHeaderBanner = (compact = false) => {
    if (compact) {
      doc.save();
      doc.roundedRect(LEFT, 24, CONTENT_W, 42, 6).fillAndStroke(PALETTE.creamBg, PALETTE.gold);
      safeDrawPdfImage(logoImg, RIGHT - 40, 30, 30, 30);
      doc.font('Bold').fontSize(10.5).fillColor(PALETTE.walnutDark);
      drawBidiText(
        doc,
        `${report.branding.collegeTitleAr} — تابع كشف الدرجات (${report.studentName})`,
        LEFT + 12,
        36,
        { width: CONTENT_W - 60, align: 'right' }
      );
      doc.restore();
      return 76;
    }

    const boxTop = 24;
    const boxH = 104;

    doc.save();
    doc.roundedRect(LEFT, boxTop, CONTENT_W, boxH, 8).fillAndStroke(PALETTE.creamBg, PALETTE.gold);
    doc
      .lineWidth(0.5)
      .roundedRect(LEFT + 3, boxTop + 3, CONTENT_W - 6, boxH - 6, 6)
      .stroke(PALETTE.walnutDark);

    // Right portrait: H.E. Metropolitan Anba Marcos (matching homepage RTL right col)
    if (rightFatherImg) {
      const fitted = fitWithin(rightFatherImg.width, rightFatherImg.height, 74, 92);
      const px = RIGHT - 10 - fitted.w;
      const py = boxTop + (boxH - fitted.h) / 2;
      safeDrawPdfImage(rightFatherImg, px, py, 74, 92);
    }

    // Left portrait: H.H. Pope Tawadros II (matching homepage RTL left col)
    if (leftFatherImg) {
      const fitted = fitWithin(leftFatherImg.width, leftFatherImg.height, 74, 92);
      const px = LEFT + 10;
      const py = boxTop + (boxH - fitted.h) / 2;
      safeDrawPdfImage(leftFatherImg, px, py, 74, 92);
    }

    // Center college logo & official bilingual titles
    const centerX = LEFT + 92;
    const centerW = CONTENT_W - 184;
    let cy = boxTop + 8;

    const drawnLogo = safeDrawPdfImage(logoImg, centerX, cy, 50, 50, centerW);
    if (drawnLogo) {
      cy += drawnLogo.h + 4;
    }

    doc.font('Bold').fontSize(11.5).fillColor(PALETTE.walnutDark);
    cy = drawBidiText(doc, report.branding.collegeTitleAr, centerX, cy, {
      width: centerW,
      align: 'center',
    });

    doc.font('Body').fontSize(8.2).fillColor(PALETTE.mocha);
    doc.text(report.branding.collegeSubtitleEn, centerX, cy - 1, {
      width: centerW,
      align: 'center',
      lineBreak: false,
    });
    doc.restore();

    // Report title ribbon directly below header
    const ribbonTop = boxTop + boxH + 6;
    const ribbonH = 22;
    doc.save();
    doc.roundedRect(LEFT, ribbonTop, CONTENT_W, ribbonH, 5).fill(PALETTE.walnutDark);
    doc.font('Bold').fontSize(9.5).fillColor('#FFFDF9');
    drawBidiText(
      doc,
      'كشف الدرجات والتقرير الأكاديمي الرسمي  |  Official Academic Grades Report',
      LEFT + 8,
      ribbonTop + 5,
      { width: CONTENT_W - 16, align: 'center' }
    );
    doc.restore();

    return ribbonTop + ribbonH + 10;
  };

  let curY = drawHeaderBanner(false);

  // =======================================================================
  // Student Information Section (2-column RTL card)
  // =======================================================================
  const displayName = report.studentNameEnglish
    ? `${report.studentName} (${report.studentNameEnglish})`.length > 26
      ? `${report.studentName}\n${report.studentNameEnglish}`
      : `${report.studentName} (${report.studentNameEnglish})`
    : report.studentName;

  const infoRows: Array<{
    rightLabel: string;
    rightValue: string;
    leftLabel: string;
    leftValue: string;
  }> = [
    {
      rightLabel: 'اسم الطالب:',
      rightValue: displayName,
      leftLabel: 'رقم التسجيل / الكود:',
      leftValue: `${report.studentCode}  (#${report.studentId})`,
    },
    {
      rightLabel: 'الفرقة / المستوى الدراسي:',
      rightValue: report.academicLevelLabel,
      leftLabel: 'العام الدراسي:',
      leftValue: report.selectedYearLabel,
    },
    {
      rightLabel: 'الحالة / النتيجة النهائية:',
      rightValue: report.academicStatusText,
      leftLabel: 'تاريخ إصدار التقرير:',
      leftValue: report.generatedDateDisplay,
    },
  ];

  const halfW = (CONTENT_W - 24) / 2;
  const rightColX = LEFT + 12 + halfW + 8;
  const leftColX = LEFT + 10;
  const rightLabelW = 114;
  const rightValueW = halfW - rightLabelW - 4;
  const leftLabelW = 100;
  const leftValueW = halfW - leftLabelW - 4;

  const computedRowHeights = infoRows.map((row) => {
    doc.font('Bold').fontSize(8.0);
    const rl = wrapLogicalRtlLines(doc, row.rightLabel, rightLabelW).length;
    const ll = wrapLogicalRtlLines(doc, row.leftLabel, leftLabelW).length;
    doc.font('Bold').fontSize(8.4);
    const rv = wrapLogicalRtlLines(doc, row.rightValue, rightValueW).length;
    const lv = wrapLogicalRtlLines(doc, row.leftValue, leftValueW).length;
    const maxLines = Math.max(rl, ll, rv, lv);
    return Math.max(22, maxLines * 11.5 + 9);
  });

  const infoBoxH = computedRowHeights.reduce((s, h) => s + h, 0) + 10;
  doc.save();
  doc
    .roundedRect(LEFT, curY, CONTENT_W, infoBoxH, 6)
    .fillAndStroke(PALETTE.cardBg, PALETTE.border);

  let ry = curY + 7;
  for (let i = 0; i < infoRows.length; i++) {
    const row = infoRows[i];
    const rowH = computedRowHeights[i];
    if (i > 0) {
      doc
        .lineWidth(0.4)
        .moveTo(LEFT + 10, ry - 4)
        .lineTo(RIGHT - 10, ry - 4)
        .stroke(PALETTE.border);
    }

    // Right column (label on right, value to its left)
    doc.font('Bold').fontSize(8.0).fillColor(PALETTE.textMuted);
    drawBidiText(doc, row.rightLabel, rightColX + halfW - rightLabelW, ry, {
      width: rightLabelW,
      align: 'right',
      lineGap: 1.5,
    });
    doc.font('Bold').fontSize(8.4).fillColor(PALETTE.textDark);
    drawBidiText(doc, row.rightValue, rightColX, ry, {
      width: rightValueW,
      align: 'right',
      lineGap: 1.5,
    });

    // Left column
    doc.font('Bold').fontSize(8.0).fillColor(PALETTE.textMuted);
    drawBidiText(doc, row.leftLabel, leftColX + halfW - leftLabelW, ry, {
      width: leftLabelW,
      align: 'right',
      lineGap: 1.5,
    });
    doc.font('Bold').fontSize(8.4).fillColor(PALETTE.textDark);
    drawBidiText(doc, row.leftValue, leftColX, ry, {
      width: leftValueW,
      align: containsArabicText(row.leftValue) ? 'right' : 'left',
      lineGap: 1.5,
    });

    ry += rowH;
  }
  doc.restore();
  curY += infoBoxH + 10;

  // =======================================================================
  // Academic Statistics Cards (4 across)
  // =======================================================================
  const statGap = 8;
  const statW = (CONTENT_W - statGap * 3) / 4;
  const statH = 50;

  const statsCards = [
    {
      value: report.overallAvgPercent,
      sub:
        report.totalMaxScore > 0
          ? `${report.totalObtainedScore} / ${report.totalMaxScore}`
          : 'المتوسط العام',
      label: 'المتوسط العام والنسبة',
      color: PALETTE.mocha,
      bg: PALETTE.creamBg,
    },
    {
      value: String(report.failedSubjectsCount),
      sub: 'غير مجتازة',
      label: 'المواد الراسبة',
      color: report.failedSubjectsCount > 0 ? PALETTE.red : PALETTE.textMuted,
      bg: report.failedSubjectsCount > 0 ? PALETTE.redBg : PALETTE.cardBg,
    },
    {
      value: String(report.passedSubjectsCount),
      sub: 'مجتازة بنجاح',
      label: 'المواد الناجحة',
      color: PALETTE.green,
      bg: PALETTE.greenBg,
    },
    {
      value: String(report.totalSubjectsCount),
      sub: 'مادة دراسية',
      label: 'إجمالي المواد',
      color: PALETTE.walnutDark,
      bg: PALETTE.cardBg,
    },
  ];

  for (let i = 0; i < statsCards.length; i++) {
    const c = statsCards[i];
    const cx = LEFT + i * (statW + statGap);
    doc.save();
    doc.roundedRect(cx, curY, statW, statH, 6).fillAndStroke(c.bg, PALETTE.border);
    doc.font('Bold').fontSize(14).fillColor(c.color);
    doc.text(c.value, cx + 4, curY + 7, { width: statW - 8, align: 'center', lineBreak: false });
    doc.font('Bold').fontSize(8).fillColor(PALETTE.textDark);
    drawBidiText(doc, c.label, cx + 4, curY + 26, { width: statW - 8, align: 'center' });
    doc.font('Body').fontSize(7).fillColor(PALETTE.textMuted);
    drawBidiText(doc, c.sub, cx + 4, curY + 37, { width: statW - 8, align: 'center' });
    doc.restore();
  }
  curY += statH + 12;

  // =======================================================================
  // Grades Table Renderer (supports First Round, Second Round, Pagination)
  // =======================================================================
  // Columns (Visual Left -> Right in RTL layout):
  // [Status: 102pt] [Percentage: 64pt] [Score: 64pt] [Max: 64pt] [Subject Name: 209.28pt] [#: 28pt]
  const cols = {
    status: { x: LEFT, w: 102 },
    pct: { x: LEFT + 102, w: 64 },
    score: { x: LEFT + 166, w: 64 },
    max: { x: LEFT + 230, w: 64 },
    subject: { x: LEFT + 294, w: 209.28 },
    num: { x: LEFT + 503.28, w: 28 },
  };

  const drawSectionBar = (title: string, badge: string) => {
    doc.save();
    doc.roundedRect(LEFT, curY, CONTENT_W, 22, 4).fill(PALETTE.mocha);
    doc.font('Bold').fontSize(9.5).fillColor('#FFFDF9');
    drawBidiText(doc, title, LEFT + 96, curY + 5, { width: CONTENT_W - 106, align: 'right' });
    doc.font('Bold').fontSize(8.2).fillColor(PALETTE.goldSoft);
    drawBidiText(doc, badge, LEFT + 8, curY + 6, { width: 84, align: 'left' });
    doc.restore();
    curY += 24;
  };

  const drawTableHeader = () => {
    const h = 22;
    doc.save();
    doc.rect(LEFT, curY, CONTENT_W, h).fillAndStroke(PALETTE.goldSoft, PALETTE.border);
    doc.font('Bold').fontSize(8).fillColor(PALETTE.walnutDark);
    drawBidiText(doc, '#', cols.num.x, curY + 6, { width: cols.num.w, align: 'center' });
    drawBidiText(doc, 'المادة الدراسية', cols.subject.x + 6, curY + 6, {
      width: cols.subject.w - 12,
      align: 'right',
    });
    drawBidiText(doc, 'العظمى', cols.max.x, curY + 6, { width: cols.max.w, align: 'center' });
    drawBidiText(doc, 'الدرجة', cols.score.x, curY + 6, { width: cols.score.w, align: 'center' });
    drawBidiText(doc, 'النسبة', cols.pct.x, curY + 6, { width: cols.pct.w, align: 'center' });
    drawBidiText(doc, 'التقدير والحالة', cols.status.x, curY + 6, {
      width: cols.status.w,
      align: 'center',
    });
    doc.restore();
    curY += h;
  };

  const renderGradesTable = (
    sectionTitle: string,
    sectionBadge: string,
    rows: ReportGradeRow[]
  ) => {
    if (curY + 70 > PAGE_BOTTOM_LIMIT) {
      doc.addPage();
      curY = drawHeaderBanner(true);
    }

    drawSectionBar(sectionTitle, sectionBadge);
    drawTableHeader();

    if (rows.length === 0) {
      doc.save();
      doc.rect(LEFT, curY, CONTENT_W, 30).fillAndStroke(PALETTE.cardBg, PALETTE.border);
      doc.font('Body').fontSize(8.5).fillColor(PALETTE.textMuted);
      drawBidiText(
        doc,
        'لا توجد درجات منشورة مسجلة في هذا الدور لهذه السنة الدراسية.',
        LEFT + 10,
        curY + 9,
        { width: CONTENT_W - 20, align: 'center' }
      );
      doc.restore();
      curY += 38;
      return;
    }

    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx];
      doc.font('Bold').fontSize(8.5);
      const wrappedSubj = wrapLogicalRtlLines(doc, r.subjectName, cols.subject.w - 14);
      const rowH = Math.max(22, wrappedSubj.length * 13 + 8);

      if (curY + rowH > PAGE_BOTTOM_LIMIT) {
        doc.addPage();
        curY = drawHeaderBanner(true);
        drawSectionBar(`${sectionTitle} (تابع)`, sectionBadge);
        drawTableHeader();
      }

      const bg = idx % 2 === 1 ? PALETTE.zebraBg : PALETTE.cardBg;
      doc.save();
      doc.rect(LEFT, curY, CONTENT_W, rowH).fillAndStroke(bg, PALETTE.border);

      const midY = curY + (rowH - 10) / 2;

      // #
      doc.font('Body').fontSize(8.2).fillColor(PALETTE.textMuted);
      doc.text(String(r.index), cols.num.x, midY, {
        width: cols.num.w,
        align: 'center',
        lineBreak: false,
      });

      // Subject name (may wrap multi-line cleanly)
      doc.font('Bold').fontSize(8.5).fillColor(PALETTE.textDark);
      let sy = curY + (wrappedSubj.length === 1 ? (rowH - 10) / 2 : 5);
      for (const sline of wrappedSubj) {
        drawBidiSingleLine(
          doc,
          sline,
          cols.subject.x + 6,
          sy,
          cols.subject.w - 12,
          containsArabicText(sline) ? 'right' : 'left'
        );
        sy += 13;
      }

      // Max Score
      doc.font('Body').fontSize(8.5).fillColor(PALETTE.textMuted);
      doc.text(String(r.maxScore), cols.max.x, midY, {
        width: cols.max.w,
        align: 'center',
        lineBreak: false,
      });

      // Actual Score
      doc.font('Bold').fontSize(9).fillColor(r.isPassed ? PALETTE.textDark : PALETTE.red);
      doc.text(String(r.score), cols.score.x, midY, {
        width: cols.score.w,
        align: 'center',
        lineBreak: false,
      });

      // Percentage
      doc.font('Body').fontSize(8.5).fillColor(PALETTE.textDark);
      doc.text(r.percentageText, cols.pct.x, midY, {
        width: cols.pct.w,
        align: 'center',
        lineBreak: false,
      });

      // Status Pill
      const pillBg = r.isPassed ? '#EEF7F1' : PALETTE.redBg;
      doc
        .roundedRect(cols.status.x + 6, curY + (rowH - 15) / 2, cols.status.w - 12, 15, 4)
        .fill(pillBg);
      doc.font('Bold').fontSize(7.6).fillColor(r.pillColor);
      drawBidiText(
        doc,
        r.statusLabel,
        cols.status.x + 6,
        curY + (rowH - 15) / 2 + 3,
        { width: cols.status.w - 12, align: 'center' }
      );

      doc.restore();
      curY += rowH;
    }

    // Compact totals footer for this table
    const sumObtained = Math.round(rows.reduce((s, x) => s + x.score, 0) * 10) / 10;
    const sumMax = Math.round(rows.reduce((s, x) => s + x.maxScore, 0) * 10) / 10;
    const avgPct =
      rows.length > 0
        ? `${Math.round((rows.reduce((s, x) => s + x.percentage, 0) / rows.length) * 10) / 10}%`
        : '—';

    doc.save();
    doc.rect(LEFT, curY, CONTENT_W, 20).fillAndStroke(PALETTE.creamBg, PALETTE.border);
    doc.font('Bold').fontSize(8).fillColor(PALETTE.walnutDark);
    drawBidiText(doc, 'مجموع الدور ومتوسط النسبة:', cols.subject.x + 6, curY + 5, {
      width: cols.subject.w - 12,
      align: 'right',
    });
    doc.text(String(sumMax), cols.max.x, curY + 5, {
      width: cols.max.w,
      align: 'center',
      lineBreak: false,
    });
    doc.text(String(sumObtained), cols.score.x, curY + 5, {
      width: cols.score.w,
      align: 'center',
      lineBreak: false,
    });
    doc.text(avgPct, cols.pct.x, curY + 5, {
      width: cols.pct.w,
      align: 'center',
      lineBreak: false,
    });
    doc.restore();

    curY += 28;
  };

  renderGradesTable(
    'نتائج الدور الأول (First Round Results)',
    `${report.firstRoundRows.length} مادة`,
    report.firstRoundRows
  );

  // Only include Second Round table when officially published Round 2 grades exist
  if (report.secondRoundRows.length > 0) {
    renderGradesTable(
      'نتائج الدور الثاني (Second Round Results)',
      `${report.secondRoundRows.length} مادة`,
      report.secondRoundRows
    );
  }

  // =======================================================================
  // Overall Result Summary Box
  // =======================================================================
  const summaryTitle = `الخلاصة الأكاديمية للعام الدراسي ${report.selectedYearLabel}: ${report.academicStatusText}`;
  const summaryLine2 =
    report.totalSubjectsCount > 0
      ? `إجمالي المواد: ${report.totalSubjectsCount}   |   الناجحة: ${report.passedSubjectsCount}   |   الراسبة: ${report.failedSubjectsCount}   |   المجموع: ${report.totalObtainedScore} / ${report.totalMaxScore}   |   النسبة العامة: ${report.overallAvgPercent}`
      : 'لم يتم نشر نتائج نهائية لهذا العام الدراسي بعد.';

  doc.font('Bold').fontSize(9.5);
  const sumLines1 = wrapLogicalRtlLines(doc, summaryTitle, CONTENT_W - 24).length;
  doc.font('Body').fontSize(8.2);
  const sumLines2 = wrapLogicalRtlLines(doc, summaryLine2, CONTENT_W - 24).length;
  const summaryBoxH = Math.max(54, sumLines1 * 14 + sumLines2 * 13 + 22);

  if (curY + summaryBoxH + 8 > PAGE_BOTTOM_LIMIT) {
    doc.addPage();
    curY = drawHeaderBanner(true);
  }

  doc.save();
  doc
    .roundedRect(LEFT, curY, CONTENT_W, summaryBoxH, 6)
    .fillAndStroke(PALETTE.creamBg, PALETTE.gold);
  doc.font('Bold').fontSize(9.5).fillColor(PALETTE.walnutDark);
  const nextSumY = drawBidiText(doc, summaryTitle, LEFT + 12, curY + 9, {
    width: CONTENT_W - 24,
    align: 'right',
    lineGap: 2,
  });

  doc.font('Body').fontSize(8.2).fillColor(PALETTE.textDark);
  drawBidiText(doc, summaryLine2, LEFT + 12, nextSumY + 3, {
    width: CONTENT_W - 24,
    align: 'right',
    lineGap: 2,
  });
  doc.restore();

  // =======================================================================
  // Page Footer on Every Page
  // =======================================================================
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const footerY = 804;
    doc.save();
    doc
      .lineWidth(0.6)
      .moveTo(LEFT, footerY - 6)
      .lineTo(RIGHT, footerY - 6)
      .stroke(PALETTE.border);
    doc.font('Body').fontSize(7.2).fillColor(PALETTE.textMuted);
    drawBidiText(doc, report.branding.footerAddress, LEFT + 190, footerY, {
      width: CONTENT_W - 190,
      align: 'right',
    });
    doc.text(
      `Issued: ${report.generatedDateDisplay}  |  Page ${i + 1} / ${range.count}`,
      LEFT,
      footerY,
      { width: 185, align: 'left', lineBreak: false }
    );
    doc.restore();
  }

  doc.end();
  return donePromise;
}

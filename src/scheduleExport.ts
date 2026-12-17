import fs from 'fs';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { formatAcademicYearLabel } from './gradesHelper.js';
import {
  ARABIC_WEEK_DAYS,
  formatExamRoundDisplay,
  formatExamScopeDisplay,
  formatExamStatusLabel,
  formatLectureStatusLabel,
  formatPublishStateLabel,
  type HydratedExaminationScheduleEntry,
  type HydratedLectureScheduleEntry,
} from './scheduleHelper.js';
import { splitVisualBidiRuns } from './studentReportPdf.js';

const FONT_REGULAR_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const FONT_BOLD_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

const PDFKIT_BIDI_OPTS: PDFKit.Mixins.TextOptions = { lineBreak: false, features: [] };

function drawBidiCellText(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  y: number,
  width: number,
  align: 'right' | 'center' | 'left' = 'right'
): void {
  const clean = String(text ?? '').trim();
  if (!clean) return;
  const runs = splitVisualBidiRuns(clean);
  if (runs.length === 0) return;
  const widths = runs.map((r) => doc.widthOfString(r.text, PDFKIT_BIDI_OPTS));
  const totalW = widths.reduce((sum, w) => sum + w, 0);

  let curX = x;
  if (align === 'right') {
    curX = x + Math.max(0, width - totalW);
  } else if (align === 'center') {
    curX = x + Math.max(0, (width - totalW) / 2);
  }

  for (let i = 0; i < runs.length; i++) {
    doc.text(runs[i].text, curX, y, PDFKIT_BIDI_OPTS);
    curX += widths[i];
  }
}

export async function generateWeeklyTimetableExcel(params: {
  entries: HydratedLectureScheduleEntry[];
  academicYear: number;
  gradeName: string;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Pope Shenouda Seminary';
  const sheet = workbook.addWorksheet('Weekly Timetable', {
    views: [{ rightToLeft: true }],
  });

  sheet.mergeCells('A1:I1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = `الجدول الأسبوعي للمحاضرات - ${params.gradeName} - العام الدراسي ${formatAcademicYearLabel(params.academicYear)}`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FF4B3621' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 28;

  const headers = [
    'اليوم',
    'الفرقة',
    'المادة',
    'المحاضر / الدكتور',
    'وقت البداية',
    'وقت النهاية',
    'القاعة',
    'الحالة',
    'حالة النشر',
  ];
  const headerRow = sheet.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4B3621' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  headerRow.height = 24;

  const dayOrder = new Map<string, number>(ARABIC_WEEK_DAYS.map((d, i) => [d, i]));
  const sorted = [...params.entries].sort(
    (a, b) =>
      (dayOrder.get(a.dayOfWeek) ?? 99) - (dayOrder.get(b.dayOfWeek) ?? 99) ||
      a.startTime.localeCompare(b.startTime)
  );

  for (const item of sorted) {
    const row = sheet.addRow([
      item.dayOfWeek,
      item.gradeName,
      item.subjectName,
      item.doctorName,
      item.startTime,
      item.endTime,
      item.room,
      formatLectureStatusLabel(item.status).label,
      formatPublishStateLabel(item.publishState).label,
    ]);
    row.eachCell((cell) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE6D8C9' } },
        bottom: { style: 'thin', color: { argb: 'FFE6D8C9' } },
        left: { style: 'thin', color: { argb: 'FFE6D8C9' } },
        right: { style: 'thin', color: { argb: 'FFE6D8C9' } },
      };
    });
  }

  sheet.columns = [
    { width: 14 },
    { width: 16 },
    { width: 26 },
    { width: 24 },
    { width: 13 },
    { width: 13 },
    { width: 20 },
    { width: 12 },
    { width: 12 },
  ];

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export async function generateExamScheduleExcel(params: {
  entries: HydratedExaminationScheduleEntry[];
  academicYear: number;
  gradeName?: string;
  examRound?: number | null;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Pope Shenouda Seminary';
  const sheet = workbook.addWorksheet('Exam Schedule', {
    views: [{ rightToLeft: true }],
  });

  const roundLabel = params.examRound ? formatExamRoundDisplay(params.examRound) : 'جميع الأدوار';
  const gradeLabel = params.gradeName || 'جميع الفرق';

  sheet.mergeCells('A1:K1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = `جدول الامتحانات - ${gradeLabel} - ${roundLabel} - ${formatAcademicYearLabel(params.academicYear)}`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FF4B3621' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 28;

  const headers = [
    'التاريخ',
    'اليوم',
    'الفرقة',
    'الدور',
    'النطاق',
    'المادة',
    'من',
    'إلى',
    'المدة (د)',
    'اللجنة / القاعة',
    'الحالة',
  ];
  const headerRow = sheet.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4B3621' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  headerRow.height = 24;

  const sorted = [...params.entries].sort(
    (a, b) =>
      a.examDate.localeCompare(b.examDate) ||
      a.startTime.localeCompare(b.startTime) ||
      a.gradeId - b.gradeId
  );

  for (const item of sorted) {
    const row = sheet.addRow([
      item.examDate,
      item.dayName,
      item.gradeName,
      item.examRoundLabel,
      formatExamScopeDisplay(item.examScope),
      item.subjectName,
      item.startTime,
      item.endTime,
      item.durationMinutes,
      item.examHall,
      formatExamStatusLabel(item.status).label,
    ]);
    row.eachCell((cell) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE6D8C9' } },
        bottom: { style: 'thin', color: { argb: 'FFE6D8C9' } },
        left: { style: 'thin', color: { argb: 'FFE6D8C9' } },
        right: { style: 'thin', color: { argb: 'FFE6D8C9' } },
      };
    });
  }

  sheet.columns = [
    { width: 14 },
    { width: 12 },
    { width: 15 },
    { width: 13 },
    { width: 20 },
    { width: 25 },
    { width: 10 },
    { width: 10 },
    { width: 11 },
    { width: 22 },
    { width: 13 },
  ];

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

function createArabicPdfDoc(layout: 'landscape' | 'portrait' = 'landscape'): PDFKit.PDFDocument {
  const doc = new PDFDocument({
    size: 'A4',
    layout,
    margin: 32,
  });
  const hasRegular = fs.existsSync(FONT_REGULAR_PATH);
  const hasBold = fs.existsSync(FONT_BOLD_PATH);
  if (hasRegular) doc.registerFont('ArRegular', FONT_REGULAR_PATH);
  if (hasBold) doc.registerFont('ArBold', FONT_BOLD_PATH);
  else if (hasRegular) doc.registerFont('ArBold', FONT_REGULAR_PATH);
  if (hasRegular) doc.font('ArRegular');
  return doc;
}

export async function generateWeeklyTimetablePdf(params: {
  entries: HydratedLectureScheduleEntry[];
  academicYear: number;
  gradeName: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = createArabicPdfDoc('landscape');
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width - 64;
    const x0 = 32;

    const drawHeader = () => {
      doc.rect(x0, 26, pageW, 50).fill('#4B3621');
      doc.fillColor('#FFFDF9').font('ArBold').fontSize(14);
      drawBidiCellText(
        doc,
        `كلية البابا شنودة الثالث الإكليريكية — الجدول الأسبوعي للمحاضرات (${params.gradeName})`,
        x0 + 12,
        35,
        pageW - 24,
        'center'
      );
      doc.fillColor('#F3D2A2').font('ArRegular').fontSize(10);
      drawBidiCellText(
        doc,
        `العام الدراسي ${formatAcademicYearLabel(params.academicYear)}`,
        x0 + 12,
        56,
        pageW - 24,
        'center'
      );
    };

    drawHeader();

    // Columns (right-to-left visual order in RTL table)
    const cols = [
      { title: 'الحالة', width: 75 },
      { title: 'القاعة', width: 120 },
      { title: 'الموعد', width: 115 },
      { title: 'المحاضر', width: 155 },
      { title: 'المادة', width: 205 },
      { title: 'اليوم', width: pageW - (75 + 120 + 115 + 155 + 205) },
    ];

    const drawTableHeader = (y: number): number => {
      doc.rect(x0, y, pageW, 24).fill('#6F4E37');
      doc.fillColor('#FFFDF9').font('ArBold').fontSize(9.5);
      let cx = x0;
      for (const col of cols) {
        drawBidiCellText(doc, col.title, cx + 4, y + 6, col.width - 8, 'center');
        cx += col.width;
      }
      return y + 24;
    };

    let y = drawTableHeader(86);

    const dayOrder = new Map<string, number>(ARABIC_WEEK_DAYS.map((d, i) => [d, i]));
    const sorted = [...params.entries].sort(
      (a, b) =>
        (dayOrder.get(a.dayOfWeek) ?? 99) - (dayOrder.get(b.dayOfWeek) ?? 99) ||
        a.startTime.localeCompare(b.startTime)
    );

    if (sorted.length === 0) {
      doc.fillColor('#4B3621').font('ArRegular').fontSize(11);
      drawBidiCellText(doc, 'لا توجد محاضرات مسجلة في هذا الجدول.', x0, y + 18, pageW, 'center');
    } else {
      sorted.forEach((item, idx) => {
        if (y > doc.page.height - 54) {
          doc.addPage();
          drawHeader();
          y = drawTableHeader(86);
        }
        const rowBg = idx % 2 === 0 ? '#FFFDF9' : '#FAF5EE';
        doc.rect(x0, y, pageW, 22).fill(rowBg).stroke('#E6D8C9');
        doc.fillColor('#2B1E12').font('ArRegular').fontSize(9);

        const cells = [
          formatLectureStatusLabel(item.status).label,
          item.room,
          `${item.startTime} - ${item.endTime}`,
          item.doctorName,
          item.subjectName,
          item.dayOfWeek,
        ];
        let cx = x0;
        cells.forEach((val, ci) => {
          const align = containsArabic(val) ? 'center' : 'center';
          drawBidiCellText(doc, val, cx + 4, y + 6, cols[ci].width - 8, align);
          cx += cols[ci].width;
        });
        y += 22;
      });
    }

    doc.end();
  });
}

export async function generateExamSchedulePdf(params: {
  entries: HydratedExaminationScheduleEntry[];
  academicYear: number;
  titleSubtitle: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = createArabicPdfDoc('landscape');
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width - 64;
    const x0 = 32;

    const drawHeader = () => {
      doc.rect(x0, 26, pageW, 50).fill('#4B3621');
      doc.fillColor('#FFFDF9').font('ArBold').fontSize(14);
      drawBidiCellText(
        doc,
        `كلية البابا شنودة الثالث الإكليريكية — ${params.titleSubtitle}`,
        x0 + 12,
        35,
        pageW - 24,
        'center'
      );
      doc.fillColor('#F3D2A2').font('ArRegular').fontSize(10);
      drawBidiCellText(
        doc,
        `العام الدراسي ${formatAcademicYearLabel(params.academicYear)}`,
        x0 + 12,
        56,
        pageW - 24,
        'center'
      );
    };

    drawHeader();

    const cols = [
      { title: 'الحالة', width: 65 },
      { title: 'اللجنة / القاعة', width: 115 },
      { title: 'الوقت', width: 95 },
      { title: 'الدور', width: 75 },
      { title: 'الفرقة', width: 80 },
      { title: 'المادة', width: 185 },
      { title: 'اليوم', width: 65 },
      { title: 'التاريخ', width: pageW - (65 + 115 + 95 + 75 + 80 + 185 + 65) },
    ];

    const drawTableHeader = (y: number): number => {
      doc.rect(x0, y, pageW, 24).fill('#6F4E37');
      doc.fillColor('#FFFDF9').font('ArBold').fontSize(9.5);
      let cx = x0;
      for (const col of cols) {
        drawBidiCellText(doc, col.title, cx + 4, y + 6, col.width - 8, 'center');
        cx += col.width;
      }
      return y + 24;
    };

    let y = drawTableHeader(86);

    const sorted = [...params.entries].sort(
      (a, b) =>
        a.examDate.localeCompare(b.examDate) ||
        a.startTime.localeCompare(b.startTime) ||
        a.gradeId - b.gradeId
    );

    if (sorted.length === 0) {
      doc.fillColor('#4B3621').font('ArRegular').fontSize(11);
      drawBidiCellText(doc, 'لا توجد امتحانات مجدولة في هذا الجدول.', x0, y + 18, pageW, 'center');
    } else {
      sorted.forEach((item, idx) => {
        if (y > doc.page.height - 54) {
          doc.addPage();
          drawHeader();
          y = drawTableHeader(86);
        }
        const rowBg = idx % 2 === 0 ? '#FFFDF9' : '#FAF5EE';
        doc.rect(x0, y, pageW, 22).fill(rowBg).stroke('#E6D8C9');
        doc.fillColor('#2B1E12').font('ArRegular').fontSize(9);

        const cells = [
          formatExamStatusLabel(item.status).label,
          item.examHall,
          `${item.startTime} - ${item.endTime}`,
          item.examRoundLabel,
          item.gradeName,
          item.subjectName,
          item.dayName,
          item.examDate,
        ];
        let cx = x0;
        cells.forEach((val, ci) => {
          drawBidiCellText(doc, val, cx + 4, y + 6, cols[ci].width - 8, 'center');
          cx += cols[ci].width;
        });
        y += 22;
      });
    }

    doc.end();
  });
}

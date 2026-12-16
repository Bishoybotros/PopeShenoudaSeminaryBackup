import ExcelJS from 'exceljs';
import { formatAcademicYearLabel, resolveExplicitAcademicYear } from './gradesHelper.js';
import { normalizeSearchText } from './searchHelper.js';

export const GRADE_TEMPLATE_HEADERS = [
  'Student Code',
  'Student Name',
  'Academic Level',
  'Subject Name',
  'Score',
  'Academic Year',
  'Exam Round',
] as const;

export const DEFAULT_TEMPLATE_YEAR = 2025;
export const DEFAULT_TEMPLATE_YEAR_LABEL = formatAcademicYearLabel(DEFAULT_TEMPLATE_YEAR); // "2025/2026"

export interface GradesTemplateLevelCoverage {
  gradeId: number;
  levelLabel: string;
  gradeName: string;
  hasStudents: boolean;
  hasSubjects: boolean;
  representativeStudent: {
    id: number;
    code: string;
    fullName: string;
    gradeId: number;
  } | null;
  subjectCount: number;
  rowCount: number;
  included: boolean;
  notice: string | null;
}

export interface GradesTemplateRow {
  studentCode: string;
  studentName: string;
  academicLevel: string;
  gradeId: number;
  subjectName: string;
  maxScore: number;
  minScore: number;
  academicYearLabel: string;
  examRound: number;
}

export interface GradesTemplateDataset {
  defaultYear: number;
  defaultYearLabel: string;
  defaultRound: number;
  rows: GradesTemplateRow[];
  coverage: GradesTemplateLevelCoverage[];
  notices: string[];
}

export function getLevelDisplayLabel(gradeId: number): string {
  switch (gradeId) {
    case 1:
      return 'الفرقة الأولى / First Year';
    case 2:
      return 'الفرقة الثانية / Second Year';
    case 3:
      return 'الفرقة الثالثة / Third Year';
    case 4:
      return 'الفرقة الرابعة / Fourth Year';
    case 5:
      return 'الخريجون / Graduates';
    default:
      return `الفرقة ${gradeId}`;
  }
}

export function parseAcademicLevelGradeId(raw: string): number | null {
  const norm = normalizeSearchText(raw);
  if (!norm) return null;

  if (/^\d+$/.test(norm)) {
    const n = Number(norm);
    return n >= 1 && n <= 5 ? n : null;
  }

  if (
    norm === 'الاولي' ||
    norm === 'الفرقه الاولي' ||
    norm === 'فرقه اولي' ||
    norm === 'اولي' ||
    norm.includes('first year') ||
    norm === 'level 1' ||
    norm === 'grade 1'
  ) {
    return 1;
  }

  if (
    norm === 'الثانيه' ||
    norm === 'الفرقه الثانيه' ||
    norm === 'فرقه ثانيه' ||
    norm === 'ثانيه' ||
    norm.includes('second year') ||
    norm === 'level 2' ||
    norm === 'grade 2'
  ) {
    return 2;
  }

  if (
    norm === 'الثالثه' ||
    norm === 'الفرقه الثالثه' ||
    norm === 'فرقه ثالثه' ||
    norm === 'ثالثه' ||
    norm.includes('third year') ||
    norm === 'level 3' ||
    norm === 'grade 3'
  ) {
    return 3;
  }

  if (
    norm === 'الرابعه' ||
    norm === 'الفرقه الرابعه' ||
    norm === 'فرقه رابعه' ||
    norm === 'رابعه' ||
    norm.includes('fourth year') ||
    norm === 'level 4' ||
    norm === 'grade 4'
  ) {
    return 4;
  }

  if (
    norm === 'خريج' ||
    norm === 'الخريجين' ||
    norm === 'الخريجون' ||
    norm.includes('graduate')
  ) {
    return 5;
  }

  return null;
}

export async function buildGradesTemplateWorkbookBuffer(
  dataset: GradesTemplateDataset
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Pope Shenouda Seminary Portal';
  wb.created = new Date();

  const ws = wb.addWorksheet('Grades Template', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
  });

  ws.columns = [
    { header: GRADE_TEMPLATE_HEADERS[0], key: 'studentCode', width: 16 },
    { header: GRADE_TEMPLATE_HEADERS[1], key: 'studentName', width: 28 },
    { header: GRADE_TEMPLATE_HEADERS[2], key: 'academicLevel', width: 18 },
    { header: GRADE_TEMPLATE_HEADERS[3], key: 'subjectName', width: 30 },
    { header: GRADE_TEMPLATE_HEADERS[4], key: 'score', width: 14 },
    { header: GRADE_TEMPLATE_HEADERS[5], key: 'academicYear', width: 16 },
    { header: GRADE_TEMPLATE_HEADERS[6], key: 'examRound', width: 14 },
  ];

  const headerRow = ws.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4B3621' } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFC69C6D' } },
      bottom: { style: 'medium', color: { argb: 'FFC69C6D' } },
      left: { style: 'thin', color: { argb: 'FF6F4E37' } },
      right: { style: 'thin', color: { argb: 'FF6F4E37' } },
    };
    cell.protection = { locked: true };
  });

  for (let idx = 0; idx < dataset.rows.length; idx++) {
    const r = dataset.rows[idx];
    const rowNum = idx + 2;
    const excelRow = ws.addRow({
      studentCode: r.studentCode,
      studentName: r.studentName,
      academicLevel: r.academicLevel,
      subjectName: r.subjectName,
      score: null,
      academicYear: r.academicYearLabel,
      examRound: r.examRound,
    });
    excelRow.height = 22;

    const lockedFill =
      idx % 2 === 0
        ? ({ type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF9F3EC' } } as const)
        : ({ type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFDF9' } } as const);

    const cellBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFE6D8C9' } },
      bottom: { style: 'thin', color: { argb: 'FFE6D8C9' } },
      left: { style: 'thin', color: { argb: 'FFE6D8C9' } },
      right: { style: 'thin', color: { argb: 'FFE6D8C9' } },
    };

    // Lock pre-filled identity & subject columns (1..4)
    for (let col = 1; col <= 4; col++) {
      const c = excelRow.getCell(col);
      c.fill = lockedFill;
      c.border = cellBorder;
      c.font = { color: { argb: 'FF33210D' }, size: 10.5 };
      c.alignment = { horizontal: col === 1 || col === 3 ? 'center' : 'right', vertical: 'middle' };
      c.protection = { locked: true };
    }

    // Column 5: Score (Blank & Editable + MaxScore validation)
    const scoreCell = excelRow.getCell(5);
    scoreCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
    scoreCell.border = {
      top: { style: 'thin', color: { argb: 'FFC69C6D' } },
      bottom: { style: 'thin', color: { argb: 'FFC69C6D' } },
      left: { style: 'thin', color: { argb: 'FFC69C6D' } },
      right: { style: 'thin', color: { argb: 'FFC69C6D' } },
    };
    scoreCell.alignment = { horizontal: 'center', vertical: 'middle' };
    scoreCell.protection = { locked: false };
    scoreCell.dataValidation = {
      type: 'decimal',
      operator: 'between',
      allowBlank: true,
      formulae: [0, r.maxScore],
      showInputMessage: true,
      promptTitle: 'الدرجة (Score)',
      prompt: `أدخل درجة بين 0 و ${r.maxScore} (درجة النجاح: ${r.minScore})`,
      showErrorMessage: true,
      errorStyle: 'error',
      errorTitle: 'درجة خارج النطاق',
      error: `يجب أن تكون الدرجة بين 0 و ${r.maxScore}.`,
    };

    // Column 6: Academic Year (Pre-filled "2025/2026", text formatted, editable)
    const yearCell = excelRow.getCell(6);
    yearCell.numFmt = '@';
    yearCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
    yearCell.border = cellBorder;
    yearCell.alignment = { horizontal: 'center', vertical: 'middle' };
    yearCell.protection = { locked: false };

    // Column 7: Exam Round (Pre-filled 1, dropdown 1 or 2, editable)
    const roundCell = excelRow.getCell(7);
    roundCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
    roundCell.border = cellBorder;
    roundCell.alignment = { horizontal: 'center', vertical: 'middle' };
    roundCell.protection = { locked: false };
    roundCell.dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"1,2"'],
      showInputMessage: true,
      promptTitle: 'الدور (Exam Round)',
      prompt: '1 = الدور الأول (يُنشر تلقائياً)، 2 = الدور الثاني (قيد المراجعة حتى الاعتماد)',
      showErrorMessage: true,
      errorStyle: 'error',
      errorTitle: 'قيمة دور غير صالحة',
      error: 'يرجى اختيار 1 للدور الأول أو 2 للدور الثاني.',
    };

    // Ensure rowNum reference stays explicit
    void rowNum;
  }

  const lastRow = Math.max(1, dataset.rows.length + 1);
  ws.autoFilter = `A1:G${lastRow}`;

  await ws.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
    autoFilter: true,
    sort: true,
    formatCells: false,
    insertRows: true,
    deleteRows: false,
  });

  // Worksheet 2: Instructions & Live Database Coverage
  const infoWs = wb.addWorksheet('Instructions', {
    views: [{ rightToLeft: true }],
  });
  infoWs.columns = [
    { header: 'البند / Section', key: 'section', width: 28 },
    { header: 'التفاصيل والتعليمات / Details & Rules', key: 'details', width: 78 },
  ];

  const infoHdr = infoWs.getRow(1);
  infoHdr.height = 26;
  infoHdr.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4B3621' } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
  });

  const instructionRows: Array<[string, string]> = [
    ['اسم ورقة البيانات', 'يجب إدخال الدرجات في ورقة "Grades Template" وعدم تغيير أسماء الأعمدة.'],
    ['Student Code', 'كود الطالب الفعلي المسجل في قاعدة البيانات (محمي من التعديل العرضي).'],
    ['Student Name', 'اسم الطالب الفعلي المرتبط بالكود في قاعدة البيانات.'],
    ['Academic Level', 'الفرقة الدراسية الفعلية للطالب (يجب أن تتطابق مع الفرقة المسجلة للمادة).'],
    ['Subject Name', 'اسم المادة الدراسية المسندة لفرقة الطالب في جدول المواد.'],
    ['Score', 'الدرجة المستحقة (اترك الخانة فارغة لأي صف لا تريد استيراده، أو أدخل رقم من 0 إلى الدرجة العظمى للمادة).'],
    ['Academic Year', `السنة الدراسية بصيغة "2025/2026" (مملوءة افتراضياً بـ ${dataset.defaultYearLabel} وفق بيانات الكلية الحالية).`],
    ['Exam Round', '1 = الدور الأول (First Round - يُنشر تلقائياً)، 2 = الدور الثاني (Second Round - يحفظ كقيد المراجعة حتى تنشره الإدارة).'],
    ['الحفاظ على الدور الأول', 'استيراد درجات الدور الثاني لا يمس أو يعدل درجات الدور الأول المسجلة مسبقاً.'],
    ['منع التكرار', 'يرفض النظام وجود سجلين مكررين لنفس (الطالب + المادة + الفرقة + السنة + الدور) داخل نفس الملف.'],
  ];

  for (const [sec, det] of instructionRows) {
    const r = infoWs.addRow({ section: sec, details: det });
    r.getCell(1).font = { bold: true, color: { argb: 'FF4B3621' } };
    r.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
  }

  infoWs.addRow({ section: '', details: '' });
  const covHdr = infoWs.addRow({
    section: 'تغطية الفرق من قاعدة البيانات',
    details: 'الطلاب الممثلون والمواد الفعلية المسترجعة ديناميكياً عند توليد هذا النموذج',
  });
  covHdr.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6D8C9' } };
    cell.font = { bold: true, color: { argb: 'FF33210D' } };
  });

  for (const c of dataset.coverage) {
    const summary = c.included && c.representativeStudent
      ? `تم التضمين: الطالب ${c.representativeStudent.fullName} (كود ${c.representativeStudent.code}) — ${c.subjectCount} مادة دراسية.`
      : c.notice || 'غير مضمّن.';
    const row = infoWs.addRow({ section: c.levelLabel, details: summary });
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
    if (!c.included) {
      row.getCell(2).font = { color: { argb: 'FFB42318' } };
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

export interface ParsedExcelRowCandidate {
  excelRowNum: number;
  studentCode: string;
  studentNameFromExcel: string;
  academicLevelText: string;
  academicLevelGradeId: number | null;
  subjectName: string;
  scoreText: string;
  yearText: string;
  roundText: string;
}

export interface ParsedExcelWorkbook {
  isTemplateFormat: boolean;
  worksheetName: string;
  rows: ParsedExcelRowCandidate[];
}

function readCellText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('text' in val && val.text !== undefined) return String(val.text).trim();
    if ('result' in val && val.result !== undefined) return String(val.result).trim();
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((x) => x.text ?? '').join('').trim();
    }
  }
  return String(cell.text ?? val ?? '').trim();
}

export function extractGradesWorkbookRows(wb: ExcelJS.Workbook): ParsedExcelWorkbook | null {
  const sheet =
    wb.getWorksheet('Grades Template') ??
    wb.worksheets.find((w) => normalizeSearchText(w.name) !== 'instructions') ??
    wb.worksheets[0];
  if (!sheet) return null;

  const headerRow = sheet.getRow(1);
  const headerCells: string[] = [];
  const colCount = Math.max(sheet.columnCount || 0, 7);
  for (let c = 1; c <= colCount; c++) {
    headerCells.push(readCellText(headerRow.getCell(c)));
  }

  const normHeaders = headerCells.map((h) => normalizeSearchText(h));

  const findCol = (candidates: string[]): number => {
    for (let i = 0; i < normHeaders.length; i++) {
      const h = normHeaders[i];
      if (!h) continue;
      if (candidates.some((cand) => h === cand || h.includes(cand))) {
        return i + 1; // 1-indexed
      }
    }
    return -1;
  };

  const colCode = findCol(['student code', 'كود الطالب']);
  const colName = findCol(['student name', 'اسم الطالب']);
  const colLevel = findCol(['academic level', 'الفرقة الدراسية', 'الفرقة', 'المستوى']);
  const colSubject = findCol(['subject name', 'اسم المادة', 'المادة']);
  const colScore = findCol(['score', 'الدرجة']);
  const colYear = findCol(['academic year', 'السنة الدراسية', 'السنة']);
  const colRound = findCol(['exam round', 'الدور']);

  const isTemplateFormat =
    colCode > 0 && colSubject > 0 && colScore > 0 && (colLevel > 0 || colYear > 0 || colRound > 0);

  const rows: ParsedExcelRowCandidate[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;

    if (isTemplateFormat) {
      const studentCode = colCode > 0 ? readCellText(row.getCell(colCode)) : '';
      const studentNameFromExcel = colName > 0 ? readCellText(row.getCell(colName)) : '';
      const academicLevelText = colLevel > 0 ? readCellText(row.getCell(colLevel)) : '';
      const subjectName = colSubject > 0 ? readCellText(row.getCell(colSubject)) : '';
      const scoreText = colScore > 0 ? readCellText(row.getCell(colScore)) : '';
      const yearText = colYear > 0 ? readCellText(row.getCell(colYear)) : '';
      const roundText = colRound > 0 ? readCellText(row.getCell(colRound)) : '';

      if (
        !studentCode &&
        !studentNameFromExcel &&
        !academicLevelText &&
        !subjectName &&
        !scoreText &&
        !yearText &&
        !roundText
      ) {
        return;
      }

      rows.push({
        excelRowNum: rowNumber,
        studentCode,
        studentNameFromExcel,
        academicLevelText,
        academicLevelGradeId: academicLevelText ? parseAcademicLevelGradeId(academicLevelText) : null,
        subjectName,
        scoreText,
        yearText,
        roundText,
      });
    } else {
      // Backward-compatible 3-column format: Col 1 = Code, Col 2 = Subject Name, Col 3 = Score
      const studentCode = readCellText(row.getCell(1));
      const subjectName = readCellText(row.getCell(2));
      const scoreText = readCellText(row.getCell(3));
      if (!studentCode && !subjectName && !scoreText) return;
      rows.push({
        excelRowNum: rowNumber,
        studentCode,
        studentNameFromExcel: '',
        academicLevelText: '',
        academicLevelGradeId: null,
        subjectName,
        scoreText,
        yearText: '',
        roundText: '',
      });
    }
  });

  return {
    isTemplateFormat,
    worksheetName: sheet.name,
    rows,
  };
}

export function resolveTemplateAcademicYearCell(
  yearCellText: string,
  fallbackFormYear: number | null
): { valid: boolean; year: number | null } {
  const trimmed = yearCellText.trim();
  if (!trimmed) {
    return fallbackFormYear !== null ? { valid: true, year: fallbackFormYear } : { valid: false, year: null };
  }
  const parsed = resolveExplicitAcademicYear(null, trimmed);
  return parsed !== null ? { valid: true, year: parsed } : { valid: false, year: null };
}

export function resolveTemplateExamRoundCell(
  roundCellText: string,
  fallbackFormRound: number | null
): { valid: boolean; round: 1 | 2 | null } {
  const trimmed = normalizeSearchText(roundCellText);
  if (!trimmed) {
    return fallbackFormRound === 1 || fallbackFormRound === 2
      ? { valid: true, round: fallbackFormRound }
      : { valid: false, round: null };
  }
  if (trimmed === '1' || trimmed.includes('اول') || trimmed.includes('first')) {
    return { valid: true, round: 1 };
  }
  if (trimmed === '2' || trimmed.includes('ثان') || trimmed.includes('second')) {
    return { valid: true, round: 2 };
  }
  return { valid: false, round: null };
}

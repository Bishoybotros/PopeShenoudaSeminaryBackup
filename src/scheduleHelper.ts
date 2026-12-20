import { formatAcademicYearLabel } from './gradesHelper.js';
import {
  evaluateStudentSubjectStatuses,
  formatLevelName,
  type StudentSubjectAttempt,
  type SubjectCatalogInfo,
} from './promotionHelper.js';
import type { AcademicStatus } from './studentLifecycleHelper.js';

export const ARABIC_WEEK_DAYS = [
  'السبت',
  'الأحد',
  'الاثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
] as const;

export type ArabicWeekDay = (typeof ARABIC_WEEK_DAYS)[number];
export type LectureStatus = 'Scheduled' | 'Cancelled';
export type ExamStatus = 'Scheduled' | 'Cancelled' | 'Postponed';
export type SchedulePublishState = 'Draft' | 'Published' | 'Archived';
export type ExamRoundNumber = 1 | 2;
export type ExamScope = 'Regular' | 'CarriedOver';
export type ScheduleDomainType = 'Lecture' | 'Exam';

export type ScheduleAuditAction =
  | 'Create'
  | 'Update'
  | 'Cancel'
  | 'Postpone'
  | 'Restore'
  | 'Publish'
  | 'Unpublish'
  | 'Archive'
  | 'Delete'
  | 'Copy'
  | 'ConflictOverride'
  | 'AssignSupervisor'
  | 'RemoveSupervisor';

export interface LectureScheduleEntry {
  id: number;
  gradeId: number;
  academicYear: number;
  subjectId: number;
  doctorId: number;
  dayOfWeek: ArabicWeekDay;
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  room: string;
  notes: string;
  status: LectureStatus;
  cancelReason: string | null;
  publishState: SchedulePublishState;
  isPublished: boolean;
  createdByUserId: number | null;
  createdByName: string;
  createdAt: string;
  updatedByUserId: number | null;
  updatedByName: string | null;
  updatedAt: string | null;
  publishedByUserId: number | null;
  publishedByName: string | null;
  publishedAt: string | null;
}

export interface HydratedLectureScheduleEntry extends LectureScheduleEntry {
  gradeName: string;
  academicYearLabel: string;
  subjectName: string;
  doctorName: string;
  doctorCode: string;
  timeDisplay: string;
}

export interface ExaminationScheduleEntry {
  id: number;
  academicYear: number;
  gradeId: number;
  subjectId: number;
  examRound: ExamRoundNumber;
  examScope: ExamScope;
  examDate: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  durationMinutes: number;
  examHall: string;
  notes: string;
  status: ExamStatus;
  statusReason: string | null;
  postponedFromDate: string | null;
  publishState: SchedulePublishState;
  isPublished: boolean;
  createdByUserId: number | null;
  createdByName: string;
  createdAt: string;
  updatedByUserId: number | null;
  updatedByName: string | null;
  updatedAt: string | null;
  publishedByUserId: number | null;
  publishedByName: string | null;
  publishedAt: string | null;
}

export interface ExamSupervisorAssignment {
  id: number;
  examScheduleId: number;
  doctorId: number;
  roleLabel: string;
  assignedByUserId: number | null;
  assignedByName: string;
  assignedAt: string;
}

export interface HydratedExamSupervisorAssignment extends ExamSupervisorAssignment {
  doctorName: string;
  doctorCode: string;
  doctorEmail: string;
}

export interface HydratedExaminationScheduleEntry extends ExaminationScheduleEntry {
  gradeName: string;
  academicYearLabel: string;
  examRoundLabel: string;
  examScopeLabel: string;
  dayName: string;
  subjectName: string;
  timeDisplay: string;
  supervisors: HydratedExamSupervisorAssignment[];
}

export interface ScheduleAuditLog {
  id: number;
  scheduleType: ScheduleDomainType;
  entityId: number;
  academicYear: number;
  action: ScheduleAuditAction;
  summary: string;
  detailsJson: string;
  performedByUserId: number | null;
  performedByName: string;
  performedAt: string;
}

export interface ScheduleConflictItem {
  code: string;
  severity: 'hard' | 'overridable';
  category:
    | 'validation'
    | 'duplicate'
    | 'level'
    | 'doctor'
    | 'room'
    | 'hall'
    | 'student';
  message: string;
  conflictingEntryId?: number;
  affectedStudents?: Array<{ id: number; code: string; fullName: string }>;
}

export interface ScheduleValidationResult {
  valid: boolean;
  hasHardErrors: boolean;
  hasOverridableConflicts: boolean;
  overrideApplied: boolean;
  conflicts: ScheduleConflictItem[];
}

export interface ScheduleDoctorOption {
  id: number;
  code: string;
  fullName: string;
  email: string;
  roleId: number;
}

export interface ScheduleStudentRef {
  id: number;
  code: string;
  fullName: string;
  roleId: number;
  gradeId: number | null;
  academicStatus?: AcademicStatus;
}

const ARABIC_DIGITS_MAP: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

export function normalizeDigits(val: unknown): string {
  return String(val ?? '').replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGITS_MAP[ch] ?? ch);
}

export function normalizeLocationKey(val: unknown): string {
  return normalizeDigits(val)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

export function normalizeDayOfWeek(raw: unknown): ArabicWeekDay | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^يوم\s+/i, '')
    .replace(/أ/g, 'ا')
    .replace(/إ/g, 'ا')
    .replace(/آ/g, 'ا')
    .toLowerCase();
  const map: Record<string, ArabicWeekDay> = {
    'السبت': 'السبت',
    'سبت': 'السبت',
    'saturday': 'السبت',
    'الاحد': 'الأحد',
    'الأحد': 'الأحد',
    'احد': 'الأحد',
    'sunday': 'الأحد',
    'الاثنين': 'الاثنين',
    'الإثنين': 'الاثنين',
    'اثنين': 'الاثنين',
    'monday': 'الاثنين',
    'الثلاثاء': 'الثلاثاء',
    'ثلاثاء': 'الثلاثاء',
    'tuesday': 'الثلاثاء',
    'الاربعاء': 'الأربعاء',
    'الأربعاء': 'الأربعاء',
    'اربعاء': 'الأربعاء',
    'wednesday': 'الأربعاء',
    'الخميس': 'الخميس',
    'خميس': 'الخميس',
    'thursday': 'الخميس',
    'الجمعة': 'الجمعة',
    'الجمعه': 'الجمعة',
    'جمعة': 'الجمعة',
    'جمعه': 'الجمعة',
    'friday': 'الجمعة',
  };
  const direct = String(raw ?? '').trim();
  if ((ARABIC_WEEK_DAYS as readonly string[]).includes(direct)) {
    return direct as ArabicWeekDay;
  }
  return map[cleaned] ?? null;
}

function formatMinutesAsHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Parses legacy display time ranges such as "05:00 - 06:30 م", "11:00 ص - 01:00 م",
 * "17:00 - 18:30", or Arabic digits "٠٥:٠٠ - ٠٦:٣٠ م" into 24-hour HH:mm values.
 */
export function parseLegacyTimeRange(rawTime: unknown): {
  startTime: string;
  endTime: string;
  preservedNote: string;
} {
  const cleanRaw = normalizeDigits(rawTime).replace(/\s+/g, ' ').trim();
  if (!cleanRaw) {
    return { startTime: '17:00', endTime: '18:30', preservedNote: '' };
  }

  const tokenRegex = /(\d{1,2})(?::(\d{2}))?\s*(صباحاً|صباحا|مساءً|مساءا|مساء|ظهراً|ظهرا|am|pm|ص|م)?/gi;
  const matches: Array<{ hour: number; minute: number; period: 'am' | 'pm' | null }> = [];

  for (const m of cleanRaw.matchAll(tokenRegex)) {
    const hRaw = Number(m[1]);
    const minRaw = m[2] !== undefined ? Number(m[2]) : 0;
    if (!Number.isInteger(hRaw) || !Number.isInteger(minRaw) || hRaw < 0 || hRaw > 23 || minRaw < 0 || minRaw > 59) {
      continue;
    }
    const marker = (m[3] ?? '').toLowerCase();
    let period: 'am' | 'pm' | null = null;
    if (marker === 'ص' || marker === 'am' || marker.startsWith('صباح')) {
      period = 'am';
    } else if (marker === 'م' || marker === 'pm' || marker.startsWith('مساء') || marker.startsWith('ظهر')) {
      period = 'pm';
    }
    matches.push({ hour: hRaw, minute: minRaw, period });
  }

  const toMinsWithPeriod = (tok: { hour: number; minute: number }, period: 'am' | 'pm' | null): number => {
    let h = tok.hour;
    if (period === 'pm' && h < 12) h += 12;
    else if (period === 'am' && h === 12) h = 0;
    return h * 60 + tok.minute;
  };

  if (matches.length === 0) {
    return {
      startTime: '17:00',
      endTime: '18:30',
      preservedNote: `التوقيت الأصلي: ${cleanRaw}`,
    };
  }

  if (matches.length === 1) {
    const t = matches[0]!;
    const effectivePeriod: 'am' | 'pm' | null =
      t.period ?? (t.hour >= 1 && t.hour <= 6 ? 'pm' : null);
    const startMins = toMinsWithPeriod(t, effectivePeriod);
    const endMins = Math.min(23 * 60 + 59, startMins + 90);
    if (endMins <= startMins) {
      return {
        startTime: '17:00',
        endTime: '18:30',
        preservedNote: `التوقيت الأصلي: ${cleanRaw}`,
      };
    }
    return {
      startTime: formatMinutesAsHHMM(startMins),
      endTime: formatMinutesAsHHMM(endMins),
      preservedNote: '',
    };
  }

  const first = matches[0]!;
  const second = matches[1]!;

  // Handle shared trailing period marker (e.g. "05:00 - 06:30 م" -> both PM,
  // while "11:00 - 01:00 م" keeps 11:00 AM so start < end).
  let endPeriod: 'am' | 'pm' | null = second.period;
  let startPeriod: 'am' | 'pm' | null = first.period;
  if (!startPeriod && endPeriod === 'pm' && first.hour <= 12) {
    const candidateStartPm = toMinsWithPeriod(first, 'pm');
    const candidateEndPm = toMinsWithPeriod(second, 'pm');
    if (candidateStartPm < candidateEndPm) {
      startPeriod = 'pm';
    } else {
      startPeriod = 'am';
    }
  } else if (!startPeriod && !endPeriod) {
    // No explicit AM/PM: if hours are small (< 12) in 24h comparison and look reversed only when flipped, keep 24h
    startPeriod = null;
    endPeriod = null;
  }

  let startMins = toMinsWithPeriod(first, startPeriod);
  let endMins = toMinsWithPeriod(second, endPeriod);

  // If still end <= start because user wrote end-start in RTL or second wrapped across noon without AM/PM
  if (endMins <= startMins) {
    const swappedDiff = startMins - endMins;
    if (swappedDiff > 0 && swappedDiff <= 6 * 60) {
      const tmp = startMins;
      startMins = endMins;
      endMins = tmp;
    } else if (!second.period && second.hour < 12 && second.hour + 12 <= 23) {
      const shiftedEnd = (second.hour + 12) * 60 + second.minute;
      if (shiftedEnd > startMins) {
        endMins = shiftedEnd;
      }
    }
  }

  if (endMins <= startMins) {
    return {
      startTime: '17:00',
      endTime: '18:30',
      preservedNote: `التوقيت الأصلي: ${cleanRaw}`,
    };
  }

  return {
    startTime: formatMinutesAsHHMM(startMins),
    endTime: formatMinutesAsHHMM(endMins),
    preservedNote: '',
  };
}

export function parseTimeToMinutes(raw: unknown): number | null {
  const clean = normalizeDigits(raw).trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(clean);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

export function normalizeTimeHHMM(raw: unknown): string | null {
  const mins = parseTimeToMinutes(raw);
  if (mins === null) return null;
  const hh = Math.floor(mins / 60);
  const mm = mins % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatTimeArabic12h(hhmm: string): string {
  const mins = parseTimeToMinutes(hhmm);
  if (mins === null) return hhmm;
  const h24 = Math.floor(mins / 60);
  const mm = mins % 60;
  const suffix = h24 >= 12 ? 'م' : 'ص';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${suffix}`;
}

export function formatTimeRangeArabic(startTime: string, endTime: string): string {
  return `${formatTimeArabic12h(startTime)} - ${formatTimeArabic12h(endTime)}`;
}

export function computeDurationMinutes(startTime: string, endTime: string): number {
  const s = parseTimeToMinutes(startTime);
  const e = parseTimeToMinutes(endTime);
  if (s === null || e === null || e <= s) return 0;
  return e - s;
}

export function timesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  const sa = parseTimeToMinutes(startA);
  const ea = parseTimeToMinutes(endA);
  const sb = parseTimeToMinutes(startB);
  const eb = parseTimeToMinutes(endB);
  if (sa === null || ea === null || sb === null || eb === null) return false;
  return sa < eb && sb < ea;
}

export function isValidIsoDate(raw: unknown): boolean {
  const s = normalizeDigits(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function getArabicDayNameFromIsoDate(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return '—';
  const [y, m, d] = normalizeDigits(isoDate).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const byGetDay: ArabicWeekDay[] = [
    'الأحد',
    'الاثنين',
    'الثلاثاء',
    'الأربعاء',
    'الخميس',
    'الجمعة',
    'السبت',
  ];
  return byGetDay[dt.getUTCDay()] ?? '—';
}

export function formatPublishStateLabel(state: SchedulePublishState): {
  label: string;
  cssClass: string;
} {
  switch (state) {
    case 'Published':
      return { label: 'منشور', cssClass: 'bg-success-subtle text-success border border-success-subtle' };
    case 'Archived':
      return { label: 'مؤرشف', cssClass: 'bg-secondary-subtle text-secondary border border-secondary-subtle' };
    case 'Draft':
    default:
      return { label: 'مسودة', cssClass: 'bg-warning-subtle text-dark border border-warning-subtle' };
  }
}

export function formatLectureStatusLabel(status: LectureStatus): {
  label: string;
  cssClass: string;
} {
  if (status === 'Cancelled') {
    return { label: 'ملغاة', cssClass: 'bg-danger-subtle text-danger border border-danger-subtle' };
  }
  return { label: 'مجدولة', cssClass: 'bg-primary-subtle text-primary border border-primary-subtle' };
}

export function formatExamStatusLabel(status: ExamStatus): {
  label: string;
  cssClass: string;
} {
  if (status === 'Cancelled') {
    return { label: 'ملغى', cssClass: 'bg-danger-subtle text-danger border border-danger-subtle' };
  }
  if (status === 'Postponed') {
    return { label: 'مؤجل', cssClass: 'bg-warning-subtle text-dark border border-warning-subtle' };
  }
  return { label: 'مجدول', cssClass: 'bg-primary-subtle text-primary border border-primary-subtle' };
}

export function formatExamRoundDisplay(round: number): string {
  return round === 2 ? 'الدور الثاني' : 'الدور الأول';
}

export function formatExamScopeDisplay(scope: ExamScope): string {
  return scope === 'CarriedOver' ? 'مواد تخلف / إعادة' : 'نظامى (الفرقة الحالية)';
}

export function buildScheduleAcademicYearChoices(existingYears: number[] = []): number[] {
  const base = new Set<number>([2024, 2025, 2026, 2027, ...existingYears]);
  return Array.from(base)
    .filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100)
    .sort((a, b) => b - a);
}

// =========================================================================
// Weekly Lecture Timetable Validation & Conflict Engine
// =========================================================================

export interface LectureValidationInput {
  id?: number | null;
  academicYear: number | null;
  gradeId: number | null;
  subjectId: number | null;
  doctorId: number | null;
  dayOfWeek: string | null;
  startTime: string | null;
  endTime: string | null;
  room: string | null;
}

export function validateAndDetectLectureConflicts(params: {
  input: LectureValidationInput;
  existingEntries: HydratedLectureScheduleEntry[];
  subject: SubjectCatalogInfo | null;
  doctor: ScheduleDoctorOption | null;
  allowConflictOverride?: boolean;
  overrideReason?: string | null;
}): ScheduleValidationResult {
  const { input, existingEntries, subject, doctor, allowConflictOverride, overrideReason } = params;
  const conflicts: ScheduleConflictItem[] = [];

  if (!input.academicYear || !Number.isInteger(input.academicYear) || input.academicYear < 2000 || input.academicYear > 2100) {
    conflicts.push({
      code: 'MISSING_YEAR',
      severity: 'hard',
      category: 'validation',
      message: 'يجب تحديد السنة الدراسية بشكل صريح.',
    });
  }

  if (!input.gradeId || ![1, 2, 3, 4].includes(input.gradeId)) {
    conflicts.push({
      code: 'INVALID_GRADE',
      severity: 'hard',
      category: 'validation',
      message: 'الفرقة الدراسية غير صالحة (المسموح: الأولى حتى الرابعة).',
    });
  }

  if (!subject) {
    conflicts.push({
      code: 'SUBJECT_NOT_FOUND',
      severity: 'hard',
      category: 'validation',
      message: 'المادة الدراسية المختارة غير موجودة.',
    });
  } else if (input.gradeId && subject.gradeId !== input.gradeId) {
    conflicts.push({
      code: 'SUBJECT_GRADE_MISMATCH',
      severity: 'hard',
      category: 'validation',
      message: `المادة "${subject.name}" تتبع ${formatLevelName(subject.gradeId)} ولا تتبع ${formatLevelName(input.gradeId)}.`,
    });
  }

  if (!doctor || doctor.roleId !== 2) {
    conflicts.push({
      code: 'INVALID_DOCTOR',
      severity: 'hard',
      category: 'validation',
      message: 'يجب اختيار محاضر / دكتور مسجل بصلاحية معلم (Doctor).',
    });
  }

  const normalizedDay = normalizeDayOfWeek(input.dayOfWeek);
  if (!normalizedDay) {
    conflicts.push({
      code: 'INVALID_DAY',
      severity: 'hard',
      category: 'validation',
      message: 'يوم الأسبوع غير صالح.',
    });
  }

  const startNorm = normalizeTimeHHMM(input.startTime);
  const endNorm = normalizeTimeHHMM(input.endTime);
  if (!startNorm || !endNorm) {
    conflicts.push({
      code: 'INVALID_TIME_FORMAT',
      severity: 'hard',
      category: 'validation',
      message: 'صيغة وقت البداية أو النهاية غير صالحة (مطلوب HH:MM).',
    });
  } else if (parseTimeToMinutes(endNorm)! <= parseTimeToMinutes(startNorm)!) {
    conflicts.push({
      code: 'INVALID_TIME_RANGE',
      severity: 'hard',
      category: 'validation',
      message: 'وقت نهاية المحاضرة يجب أن يكون بعد وقت البداية.',
    });
  }

  const cleanRoom = String(input.room ?? '').trim();
  if (!cleanRoom) {
    conflicts.push({
      code: 'MISSING_ROOM',
      severity: 'hard',
      category: 'validation',
      message: 'يجب تحديد القاعة أو مكان المحاضرة.',
    });
  }

  // Only inspect active non-cancelled/non-archived slots in same year & day
  if (
    input.academicYear &&
    normalizedDay &&
    startNorm &&
    endNorm &&
    parseTimeToMinutes(endNorm)! > parseTimeToMinutes(startNorm)!
  ) {
    const excludeId = input.id ?? -1;
    const roomKey = normalizeLocationKey(cleanRoom);
    const activeSameDay = existingEntries.filter(
      (e) =>
        e.id !== excludeId &&
        e.academicYear === input.academicYear &&
        e.dayOfWeek === normalizedDay &&
        e.status !== 'Cancelled' &&
        e.publishState !== 'Archived'
    );

    for (const other of activeSameDay) {
      if (
        input.gradeId &&
        input.subjectId &&
        other.gradeId === input.gradeId &&
        other.subjectId === input.subjectId &&
        other.startTime === startNorm &&
        other.endTime === endNorm
      ) {
        conflicts.push({
          code: 'DUPLICATE_LECTURE_ENTRY',
          severity: 'hard',
          category: 'duplicate',
          conflictingEntryId: other.id,
          message: `يوجد إدخال مطابق مسبقاً لمادة "${other.subjectName}" لنفس الفرقة واليوم والتوقيت (${formatTimeRangeArabic(other.startTime, other.endTime)}).`,
        });
        continue;
      }

      if (!timesOverlap(startNorm, endNorm, other.startTime, other.endTime)) {
        continue;
      }

      if (input.gradeId && other.gradeId === input.gradeId) {
        conflicts.push({
          code: 'LEVEL_TIME_OVERLAP',
          severity: 'overridable',
          category: 'level',
          conflictingEntryId: other.id,
          message: `تعارض في جدول ${formatLevelName(input.gradeId)}: تتداخل مع محاضرة "${other.subjectName}" (${formatTimeRangeArabic(other.startTime, other.endTime)}) في ${other.room}.`,
        });
      }

      if (input.doctorId && other.doctorId === input.doctorId) {
        conflicts.push({
          code: 'DOCTOR_TIME_OVERLAP',
          severity: 'overridable',
          category: 'doctor',
          conflictingEntryId: other.id,
          message: `تعارض في جدول المحاضر (${other.doctorName}): لديه محاضرة "${other.subjectName}" (${formatLevelName(other.gradeId)}) في نفس التوقيت (${formatTimeRangeArabic(other.startTime, other.endTime)}).`,
        });
      }

      if (roomKey && normalizeLocationKey(other.room) === roomKey) {
        conflicts.push({
          code: 'ROOM_TIME_OVERLAP',
          severity: 'overridable',
          category: 'room',
          conflictingEntryId: other.id,
          message: `تعارض في القاعة (${cleanRoom}): محجوزة لمحاضرة "${other.subjectName}" (${formatLevelName(other.gradeId)}) في نفس التوقيت (${formatTimeRangeArabic(other.startTime, other.endTime)}).`,
        });
      }
    }
  }

  const hasHardErrors = conflicts.some((c) => c.severity === 'hard');
  const hasOverridableConflicts = conflicts.some((c) => c.severity === 'overridable');
  const reasonOk = String(overrideReason ?? '').trim().length >= 3;
  const overrideApplied = Boolean(
    !hasHardErrors && hasOverridableConflicts && allowConflictOverride && reasonOk
  );

  if (hasOverridableConflicts && allowConflictOverride && !reasonOk) {
    conflicts.push({
      code: 'OVERRIDE_REASON_REQUIRED',
      severity: 'hard',
      category: 'validation',
      message: 'لتجاوز تعارض المواعيد إدارياً يجب إدخال سبب واضح للتجاوز.',
    });
  }

  const finalHasHard = conflicts.some((c) => c.severity === 'hard');
  const valid = !finalHasHard && (!hasOverridableConflicts || overrideApplied);

  return {
    valid,
    hasHardErrors: finalHasHard,
    hasOverridableConflicts,
    overrideApplied,
    conflicts,
  };
}

// =========================================================================
// Student Eligibility Engine (Shared by Exam Conflicts & Student Exam View)
// =========================================================================

/**
 * Determines which students are eligible to sit a specific exam entry
 * (current-level students for Regular exams + students carrying unresolved/retake obligations).
 */
export function getEligibleStudentsForExam(params: {
  exam: {
    academicYear: number;
    gradeId: number;
    subjectId: number;
    examRound: ExamRoundNumber;
    examScope: ExamScope;
  };
  students: ScheduleStudentRef[];
  attempts: StudentSubjectAttempt[];
  subjectsCatalog: SubjectCatalogInfo[];
}): {
  eligibleStudents: ScheduleStudentRef[];
  carriedOverStudentIds: Set<number>;
  regularStudentIds: Set<number>;
} {
  const { exam, students, attempts, subjectsCatalog } = params;
  const eligibleStudents: ScheduleStudentRef[] = [];
  const carriedOverStudentIds = new Set<number>();
  const regularStudentIds = new Set<number>();

  // For Round 1 eligibility evaluation:
  // Inspect attempts BEFORE this year (and any Round 1 attempts only if checking carry-over status).
  // For Round 2 eligibility evaluation:
  // Inspect attempts up to this year EXCLUDING Round 2 attempts of this year (so a Round 1 pass in
  // the same academic year excludes the student from needing Round 2, while Round 1 failure or prior
  // unresolved carry-over makes them eligible!).
  const relevantAttempts = attempts.filter((a) => {
    if (a.academicYear > exam.academicYear) return false;
    if (exam.examRound === 1 && a.academicYear === exam.academicYear) return false;
    if (exam.examRound === 2 && a.academicYear === exam.academicYear && a.examRound >= 2) {
      return false;
    }
    return true;
  });

  // Also check if student already has an unpublished Round 1 failure in `exam.academicYear`
  // so Admin conflict check can catch Round 2 conflicts reliably.
  const activeStudents = students.filter(
    (s) => s.roleId === 3 && (s.academicStatus ?? 'Active') === 'Active'
  );

  const attemptsByStudent = new Map<number, StudentSubjectAttempt[]>();
  for (const att of relevantAttempts) {
    const arr = attemptsByStudent.get(att.studentId);
    if (arr) arr.push(att);
    else attemptsByStudent.set(att.studentId, [att]);
  }

  for (const stu of activeStudents) {
    const stuAttempts = attemptsByStudent.get(stu.id) ?? [];
    const evalRes = evaluateStudentSubjectStatuses({
      studentId: stu.id,
      currentGradeId: stu.gradeId,
      attempts: stuAttempts,
      subjectsCatalog,
      upToAcademicYear: exam.academicYear,
    });

    const subjectStatus = evalRes.subjectStatuses.find((st) => st.subjectId === exam.subjectId);
    const alreadyPassedSubject = Boolean(subjectStatus?.isPassed);
    const isPendingUnresolved = subjectStatus?.status === 'Pending';

    if (alreadyPassedSubject) {
      // Student already passed this subject previously (e.g., passed in Round 1 or prior year)
      continue;
    }

    if (exam.examRound === 1) {
      if (exam.examScope === 'CarriedOver') {
        if (isPendingUnresolved) {
          eligibleStudents.push(stu);
          carriedOverStudentIds.add(stu.id);
        }
      } else {
        // Regular Round 1 exam: current-level students + any student with unresolved carry-over for that subject
        if (stu.gradeId === exam.gradeId) {
          eligibleStudents.push(stu);
          regularStudentIds.add(stu.id);
        } else if (isPendingUnresolved) {
          eligibleStudents.push(stu);
          carriedOverStudentIds.add(stu.id);
        }
      }
    } else {
      // Round 2 exam: students with Pending / unresolved obligation (failed Round 1 or carried-over pending)
      if (isPendingUnresolved) {
        eligibleStudents.push(stu);
        if (stu.gradeId === exam.gradeId && subjectStatus.originalAcademicYear === exam.academicYear) {
          regularStudentIds.add(stu.id);
        } else {
          carriedOverStudentIds.add(stu.id);
        }
      }
    }
  }

  return { eligibleStudents, carriedOverStudentIds, regularStudentIds };
}

// =========================================================================
// Examination Schedule Validation & Conflict Engine
// =========================================================================

export interface ExamValidationInput {
  id?: number | null;
  academicYear: number | null;
  gradeId: number | null;
  subjectId: number | null;
  examRound: number | null;
  examScope: string | null;
  examDate: string | null;
  startTime: string | null;
  endTime: string | null;
  durationMinutes?: number | null;
  examHall: string | null;
}

export function validateAndDetectExamConflicts(params: {
  input: ExamValidationInput;
  existingEntries: HydratedExaminationScheduleEntry[];
  subject: SubjectCatalogInfo | null;
  students: ScheduleStudentRef[];
  attempts: StudentSubjectAttempt[];
  subjectsCatalog: SubjectCatalogInfo[];
  allowConflictOverride?: boolean;
  overrideReason?: string | null;
}): ScheduleValidationResult {
  const {
    input,
    existingEntries,
    subject,
    students,
    attempts,
    subjectsCatalog,
    allowConflictOverride,
    overrideReason,
  } = params;
  const conflicts: ScheduleConflictItem[] = [];

  if (
    !input.academicYear ||
    !Number.isInteger(input.academicYear) ||
    input.academicYear < 2000 ||
    input.academicYear > 2100
  ) {
    conflicts.push({
      code: 'MISSING_YEAR',
      severity: 'hard',
      category: 'validation',
      message: 'يجب تحديد السنة الدراسية بشكل صريح.',
    });
  }

  if (!input.gradeId || ![1, 2, 3, 4].includes(input.gradeId)) {
    conflicts.push({
      code: 'INVALID_GRADE',
      severity: 'hard',
      category: 'validation',
      message: 'الفرقة الدراسية غير صالحة (المسموح: الأولى حتى الرابعة).',
    });
  }

  if (!subject) {
    conflicts.push({
      code: 'SUBJECT_NOT_FOUND',
      severity: 'hard',
      category: 'validation',
      message: 'المادة الدراسية المختارة غير موجودة.',
    });
  } else if (input.gradeId && subject.gradeId !== input.gradeId) {
    conflicts.push({
      code: 'SUBJECT_GRADE_MISMATCH',
      severity: 'hard',
      category: 'validation',
      message: `المادة "${subject.name}" تتبع ${formatLevelName(subject.gradeId)} ولا تتبع ${formatLevelName(input.gradeId)}. لا يجوز تكرار المواد لمواد التخلف — اختر الفرقة الأصلية للمادة.`,
    });
  }

  if (input.examRound !== 1 && input.examRound !== 2) {
    conflicts.push({
      code: 'INVALID_EXAM_ROUND',
      severity: 'hard',
      category: 'validation',
      message: 'الدور الامتحاني غير مدعوم. المسموح فقط: الدور الأول (1) أو الدور الثاني (2). تُجدول مواد التخلف ضمن الدور الأول أو الثاني.',
    });
  }

  const scope: ExamScope = input.examScope === 'CarriedOver' ? 'CarriedOver' : 'Regular';
  if (input.examScope && input.examScope !== 'Regular' && input.examScope !== 'CarriedOver') {
    conflicts.push({
      code: 'INVALID_EXAM_SCOPE',
      severity: 'hard',
      category: 'validation',
      message: 'نطاق الامتحان غير صالح (نظامي أو تخلف/إعادة).',
    });
  }

  const examDate = normalizeDigits(input.examDate).trim();
  if (!isValidIsoDate(examDate)) {
    conflicts.push({
      code: 'INVALID_EXAM_DATE',
      severity: 'hard',
      category: 'validation',
      message: 'تاريخ الامتحان غير صالح (المطلوب YYYY-MM-DD).',
    });
  }

  const startNorm = normalizeTimeHHMM(input.startTime);
  const endNorm = normalizeTimeHHMM(input.endTime);
  if (!startNorm || !endNorm) {
    conflicts.push({
      code: 'INVALID_TIME_FORMAT',
      severity: 'hard',
      category: 'validation',
      message: 'صيغة وقت بداية أو نهاية الامتحان غير صالحة.',
    });
  } else if (parseTimeToMinutes(endNorm)! <= parseTimeToMinutes(startNorm)!) {
    conflicts.push({
      code: 'INVALID_TIME_RANGE',
      severity: 'hard',
      category: 'validation',
      message: 'وقت نهاية الامتحان يجب أن يكون بعد وقت البداية.',
    });
  }

  const cleanHall = String(input.examHall ?? '').trim();
  if (!cleanHall) {
    conflicts.push({
      code: 'MISSING_HALL',
      severity: 'hard',
      category: 'validation',
      message: 'يجب تحديد لجنة / قاعة الامتحان.',
    });
  }

  const excludeId = input.id ?? -1;

  // Duplicate check: same AcademicYear + ExamRound + SubjectId (across non-cancelled, non-archived entries)
  if (input.academicYear && (input.examRound === 1 || input.examRound === 2) && input.subjectId) {
    const dup = existingEntries.find(
      (e) =>
        e.id !== excludeId &&
        e.academicYear === input.academicYear &&
        e.examRound === input.examRound &&
        e.subjectId === input.subjectId &&
        e.status !== 'Cancelled' &&
        e.publishState !== 'Archived'
    );
    if (dup) {
      conflicts.push({
        code: 'DUPLICATE_EXAM_SUBJECT',
        severity: 'hard',
        category: 'duplicate',
        conflictingEntryId: dup.id,
        message: `المادة "${dup.subjectName}" مجدولة بالفعل في ${formatExamRoundDisplay(dup.examRound)} للعام ${formatAcademicYearLabel(dup.academicYear)} بتاريخ ${dup.examDate}.`,
      });
    }
  }

  // Overlap checks on same AcademicYear & ExamDate
  if (
    input.academicYear &&
    (input.examRound === 1 || input.examRound === 2) &&
    isValidIsoDate(examDate) &&
    startNorm &&
    endNorm &&
    parseTimeToMinutes(endNorm)! > parseTimeToMinutes(startNorm)!
  ) {
    const hallKey = normalizeLocationKey(cleanHall);
    const sameDayActive = existingEntries.filter(
      (e) =>
        e.id !== excludeId &&
        e.academicYear === input.academicYear &&
        e.examDate === examDate &&
        e.status !== 'Cancelled' &&
        e.publishState !== 'Archived' &&
        timesOverlap(startNorm, endNorm, e.startTime, e.endTime)
    );

    const candidateEligible =
      input.gradeId && input.subjectId
        ? getEligibleStudentsForExam({
            exam: {
              academicYear: input.academicYear,
              gradeId: input.gradeId,
              subjectId: input.subjectId,
              examRound: input.examRound,
              examScope: scope,
            },
            students,
            attempts,
            subjectsCatalog,
          })
        : null;
    const candidateIdSet = new Set(
      candidateEligible?.eligibleStudents.map((s) => s.id) ?? []
    );

    for (const other of sameDayActive) {
      if (input.gradeId && other.gradeId === input.gradeId) {
        conflicts.push({
          code: 'EXAM_LEVEL_OVERLAP',
          severity: 'overridable',
          category: 'level',
          conflictingEntryId: other.id,
          message: `تعارض في جدول ${formatLevelName(input.gradeId)}: امتحان "${other.subjectName}" مجدول في نفس اليوم والتوقيت (${formatTimeRangeArabic(other.startTime, other.endTime)}).`,
        });
      }

      if (hallKey && normalizeLocationKey(other.examHall) === hallKey) {
        conflicts.push({
          code: 'EXAM_HALL_OVERLAP',
          severity: 'overridable',
          category: 'hall',
          conflictingEntryId: other.id,
          message: `تعارض في لجنة الامتحان (${cleanHall}): محجوزة لامتحان "${other.subjectName}" (${formatLevelName(other.gradeId)}) في نفس التوقيت (${formatTimeRangeArabic(other.startTime, other.endTime)}).`,
        });
      }

      // Check actual student-level overlap (including carried-over / retake students across levels!)
      if (candidateIdSet.size > 0) {
        const otherEligible = getEligibleStudentsForExam({
          exam: {
            academicYear: other.academicYear,
            gradeId: other.gradeId,
            subjectId: other.subjectId,
            examRound: other.examRound,
            examScope: other.examScope,
          },
          students,
          attempts,
          subjectsCatalog,
        });
        const overlappingStudents = otherEligible.eligibleStudents.filter((s) =>
          candidateIdSet.has(s.id)
        );
        if (overlappingStudents.length > 0) {
          const sampleNames = overlappingStudents
            .slice(0, 3)
            .map((s) => `${s.fullName} (${s.code})`)
            .join('، ');
          const extra = overlappingStudents.length > 3 ? ` وآخرين (${overlappingStudents.length})` : '';
          conflicts.push({
            code: 'STUDENT_EXAM_OVERLAP',
            severity: 'overridable',
            category: 'student',
            conflictingEntryId: other.id,
            affectedStudents: overlappingStudents.map((s) => ({
              id: s.id,
              code: s.code,
              fullName: s.fullName,
            })),
            message: `تعارض للطلاب (${overlappingStudents.length} طالب): يوجد طلاب مقرر لهم امتحان "${other.subjectName}" (${formatLevelName(other.gradeId)}) في نفس التوقيت مثل: ${sampleNames}${extra}.`,
          });
        }
      }
    }
  }

  const hasHardErrors = conflicts.some((c) => c.severity === 'hard');
  const hasOverridableConflicts = conflicts.some((c) => c.severity === 'overridable');
  const reasonOk = String(overrideReason ?? '').trim().length >= 3;
  const overrideApplied = Boolean(
    !hasHardErrors && hasOverridableConflicts && allowConflictOverride && reasonOk
  );

  if (hasOverridableConflicts && allowConflictOverride && !reasonOk) {
    conflicts.push({
      code: 'OVERRIDE_REASON_REQUIRED',
      severity: 'hard',
      category: 'validation',
      message: 'لتجاوز تعارض الامتحانات إدارياً يجب إدخال سبب واضح للتجاوز.',
    });
  }

  const finalHasHard = conflicts.some((c) => c.severity === 'hard');
  const valid = !finalHasHard && (!hasOverridableConflicts || overrideApplied);

  return {
    valid,
    hasHardErrors: finalHasHard,
    hasOverridableConflicts,
    overrideApplied,
    conflicts,
  };
}

// =========================================================================
// Copy Preview Builders (Weekly Timetable & Exam Schedule)
// =========================================================================

export interface WeeklyCopyPreviewItem {
  sourceEntry: HydratedLectureScheduleEntry;
  targetSubjectId: number | null;
  targetSubjectName: string;
  action: 'copy' | 'skip_unmapped' | 'skip_duplicate' | 'conflict';
  reasons: string[];
}

export interface WeeklyCopyPreviewResult {
  sourceAcademicYear: number;
  sourceGradeId: number;
  targetAcademicYear: number;
  targetGradeId: number;
  items: WeeklyCopyPreviewItem[];
  copyableCount: number;
  conflictCount: number;
  duplicateCount: number;
  unmappedCount: number;
}

export function previewWeeklyTimetableCopy(params: {
  sourceEntries: HydratedLectureScheduleEntry[];
  existingTargetEntries: HydratedLectureScheduleEntry[];
  allSubjects: SubjectCatalogInfo[];
  doctors: ScheduleDoctorOption[];
  sourceAcademicYear: number;
  sourceGradeId: number;
  targetAcademicYear: number;
  targetGradeId: number;
}): WeeklyCopyPreviewResult {
  const {
    sourceEntries,
    existingTargetEntries,
    allSubjects,
    doctors,
    sourceAcademicYear,
    sourceGradeId,
    targetAcademicYear,
    targetGradeId,
  } = params;

  const targetSubjects = allSubjects.filter((s) => s.gradeId === targetGradeId);
  const doctorMap = new Map(doctors.map((d) => [d.id, d]));
  const simulatedExisting = [...existingTargetEntries];

  const items: WeeklyCopyPreviewItem[] = [];
  let copyableCount = 0;
  let conflictCount = 0;
  let duplicateCount = 0;
  let unmappedCount = 0;

  const eligibleSource = sourceEntries.filter(
    (e) =>
      e.academicYear === sourceAcademicYear &&
      e.gradeId === sourceGradeId &&
      e.publishState !== 'Archived'
  );

  for (const src of eligibleSource) {
    let targetSubject: SubjectCatalogInfo | null = null;
    if (sourceGradeId === targetGradeId) {
      targetSubject = targetSubjects.find((s) => s.id === src.subjectId) ?? null;
    } else {
      const srcNorm = normalizeLocationKey(src.subjectName);
      targetSubject =
        targetSubjects.find((s) => normalizeLocationKey(s.name) === srcNorm) ?? null;
    }

    if (!targetSubject) {
      unmappedCount++;
      items.push({
        sourceEntry: src,
        targetSubjectId: null,
        targetSubjectName: src.subjectName,
        action: 'skip_unmapped',
        reasons: [`لا توجد مادة مطابقة بالاسم في ${formatLevelName(targetGradeId)}.`],
      });
      continue;
    }

    const doc = doctorMap.get(src.doctorId) ?? null;
    const validation = validateAndDetectLectureConflicts({
      input: {
        academicYear: targetAcademicYear,
        gradeId: targetGradeId,
        subjectId: targetSubject.id,
        doctorId: src.doctorId,
        dayOfWeek: src.dayOfWeek,
        startTime: src.startTime,
        endTime: src.endTime,
        room: src.room,
      },
      existingEntries: simulatedExisting,
      subject: targetSubject,
      doctor: doc,
    });

    if (validation.conflicts.some((c) => c.category === 'duplicate')) {
      duplicateCount++;
      items.push({
        sourceEntry: src,
        targetSubjectId: targetSubject.id,
        targetSubjectName: targetSubject.name,
        action: 'skip_duplicate',
        reasons: validation.conflicts.map((c) => c.message),
      });
      continue;
    }

    if (!validation.valid) {
      conflictCount++;
      items.push({
        sourceEntry: src,
        targetSubjectId: targetSubject.id,
        targetSubjectName: targetSubject.name,
        action: 'conflict',
        reasons: validation.conflicts.map((c) => c.message),
      });
      continue;
    }

    copyableCount++;
    items.push({
      sourceEntry: src,
      targetSubjectId: targetSubject.id,
      targetSubjectName: targetSubject.name,
      action: 'copy',
      reasons: [],
    });

    // Reserve slot in simulation so subsequent rows within copied set also detect intra-batch conflicts
    simulatedExisting.push({
      ...src,
      id: -10000 - items.length,
      academicYear: targetAcademicYear,
      gradeId: targetGradeId,
      subjectId: targetSubject.id,
      subjectName: targetSubject.name,
      gradeName: formatLevelName(targetGradeId),
      publishState: 'Draft',
      isPublished: false,
      status: 'Scheduled',
    });
  }

  return {
    sourceAcademicYear,
    sourceGradeId,
    targetAcademicYear,
    targetGradeId,
    items,
    copyableCount,
    conflictCount,
    duplicateCount,
    unmappedCount,
  };
}

export interface ExamCopyPreviewItem {
  sourceEntry: HydratedExaminationScheduleEntry;
  targetExamDate: string;
  action: 'copy' | 'skip_duplicate' | 'conflict';
  reasons: string[];
}

export interface ExamCopyPreviewResult {
  sourceAcademicYear: number;
  sourceExamRound: ExamRoundNumber;
  targetAcademicYear: number;
  targetExamRound: ExamRoundNumber;
  targetGradeId: number | null;
  dayOffsetDays: number;
  items: ExamCopyPreviewItem[];
  copyableCount: number;
  conflictCount: number;
  duplicateCount: number;
}

function shiftIsoDate(isoDate: string, deltaYears: number, deltaDays: number): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y + deltaYears, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function previewExamScheduleCopy(params: {
  sourceEntries: HydratedExaminationScheduleEntry[];
  existingTargetEntries: HydratedExaminationScheduleEntry[];
  subjectsCatalog: SubjectCatalogInfo[];
  students: ScheduleStudentRef[];
  attempts: StudentSubjectAttempt[];
  sourceAcademicYear: number;
  sourceExamRound: ExamRoundNumber;
  targetAcademicYear: number;
  targetExamRound: ExamRoundNumber;
  gradeId?: number | null;
  dayOffsetDays?: number;
}): ExamCopyPreviewResult {
  const {
    sourceEntries,
    existingTargetEntries,
    subjectsCatalog,
    students,
    attempts,
    sourceAcademicYear,
    sourceExamRound,
    targetAcademicYear,
    targetExamRound,
    gradeId = null,
    dayOffsetDays = 0,
  } = params;

  const subjectMap = new Map(subjectsCatalog.map((s) => [s.id, s]));
  const yearDelta = targetAcademicYear - sourceAcademicYear;
  const simulatedExisting = [...existingTargetEntries];

  const filteredSource = sourceEntries.filter(
    (e) =>
      e.academicYear === sourceAcademicYear &&
      e.examRound === sourceExamRound &&
      e.publishState !== 'Archived' &&
      (!gradeId || e.gradeId === gradeId)
  );

  const items: ExamCopyPreviewItem[] = [];
  let copyableCount = 0;
  let conflictCount = 0;
  let duplicateCount = 0;

  for (const src of filteredSource) {
    const targetDate = shiftIsoDate(src.examDate, yearDelta, dayOffsetDays);
    const sub = subjectMap.get(src.subjectId) ?? null;

    const validation = validateAndDetectExamConflicts({
      input: {
        academicYear: targetAcademicYear,
        gradeId: src.gradeId,
        subjectId: src.subjectId,
        examRound: targetExamRound,
        examScope: src.examScope,
        examDate: targetDate,
        startTime: src.startTime,
        endTime: src.endTime,
        durationMinutes: src.durationMinutes,
        examHall: src.examHall,
      },
      existingEntries: simulatedExisting,
      subject: sub,
      students,
      attempts,
      subjectsCatalog,
    });

    if (validation.conflicts.some((c) => c.category === 'duplicate')) {
      duplicateCount++;
      items.push({
        sourceEntry: src,
        targetExamDate: targetDate,
        action: 'skip_duplicate',
        reasons: validation.conflicts.map((c) => c.message),
      });
      continue;
    }

    if (!validation.valid) {
      conflictCount++;
      items.push({
        sourceEntry: src,
        targetExamDate: targetDate,
        action: 'conflict',
        reasons: validation.conflicts.map((c) => c.message),
      });
      continue;
    }

    copyableCount++;
    items.push({
      sourceEntry: src,
      targetExamDate: targetDate,
      action: 'copy',
      reasons: [],
    });

    simulatedExisting.push({
      ...src,
      id: -20000 - items.length,
      academicYear: targetAcademicYear,
      examRound: targetExamRound,
      examDate: targetDate,
      dayName: getArabicDayNameFromIsoDate(targetDate),
      publishState: 'Draft',
      isPublished: false,
      status: 'Scheduled',
    });
  }

  return {
    sourceAcademicYear,
    sourceExamRound,
    targetAcademicYear,
    targetExamRound,
    targetGradeId: gradeId,
    dayOffsetDays,
    items,
    copyableCount,
    conflictCount,
    duplicateCount,
  };
}

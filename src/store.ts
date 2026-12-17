import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import type { AdmissionHistoryEntry, AdmissionRequest } from './admissionHelper.js';
import {
  buildSeedMediaItems,
  buildSeedSections,
  buildSeedSettingsEntries,
  buildSeedTeachers,
  type CmsMediaItem,
  type CmsPublishState,
  type CmsSection,
  type CmsSettingEntry,
  type CmsTeacher,
} from './cmsHelper.js';
import {
  DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG,
  type AcademicStatus,
  type StudentAdmissionProfile,
  type StudentAdmissionRequiredConfig,
  type StudentStatusAuditLog,
} from './studentLifecycleHelper.js';
import type {
  AcademicPromotionHistory,
  ExamRoundType,
  StudentSubjectAttempt,
} from './promotionHelper.js';
import {
  formatAcademicYearLabel,
} from './gradesHelper.js';
import {
  formatExamRoundDisplay,
  formatExamScopeDisplay,
  formatTimeRangeArabic,
  getArabicDayNameFromIsoDate,
  type ExamSupervisorAssignment,
  type ExaminationScheduleEntry,
  type HydratedExamSupervisorAssignment,
  type HydratedExaminationScheduleEntry,
  type HydratedLectureScheduleEntry,
  type LectureScheduleEntry,
  type ScheduleAuditLog,
} from './scheduleHelper.js';
import { formatLevelName } from './promotionHelper.js';

export interface Role {
  id: number;
  name: string;
}

export interface Grade {
  id: number;
  name: string;
}

export interface User {
  id: number;
  code: string;
  fullName: string;
  nationalId: string;
  email: string;
  passwordHash: string;
  roleId: number;
  gradeId: number | null;
  profilePicture?: string | null;
  academicStatus?: AcademicStatus;
  graduationDate?: string | null;
  graduationYear?: number | null;
  graduationNotes?: string | null;
}

export interface Subject {
  id: number;
  name: string;
  maxScore: number;
  minScore: number;
  gradeId: number;
}

export interface Book {
  id: number;
  title: string;
  filePath: string;
  subjectId: number;
  gradeId: number;
}

export interface Schedule {
  id: number;
  day: string;
  time: string;
  subjectId: number;
  gradeId: number;
}

export interface StudentSubjectGrade {
  id: number;
  studentId: number;
  subjectId: number;
  gradeId: number;
  score: number;
  round: number;
  year: number;
  isPublished: boolean;
}

export interface ImportRow {
  row: number;
  studentCode: string;
  studentName: string;
  subjectName: string;
  score: number;
  studentId: number;
  subjectId: number;
  gradeId: number;
  year?: number;
  round?: number;
  levelName?: string;
  action: 'insert' | 'update';
  existingId?: number;
  oldScore?: number;
}

export interface ImportError {
  row: number;
  message: string;
  isConflict: boolean;
}

export interface ImportPreview {
  round: number;
  year: number;
  validRows: ImportRow[];
  errors: ImportError[];
  hasConflicts: boolean;
  canImport: boolean;
  isTemplateFormat?: boolean;
  skippedBlankScoreCount?: number;
}

const roles: Role[] = [
  { id: 1, name: 'Admin' },
  { id: 2, name: 'Doctor' },
  { id: 3, name: 'Student' },
];

const grades: Grade[] = [
  { id: 1, name: 'الأولى' },
  { id: 2, name: 'الثانية' },
  { id: 3, name: 'الثالثة' },
  { id: 4, name: 'الرابعة' },
  { id: 5, name: 'خريج' },
];

function loadInitialSubjects(): Subject[] {
  const result: Subject[] = [];
  let nextId = 1;
  const gradeMap: Record<string, number> = {
    'الأولي': 1,
    'الأولى': 1,
    'الثانية': 2,
    'الثالثة': 3,
    'الرابعة': 4,
  };

  try {
    const jsonPath = path.join(process.cwd(), 'wwwroot', 'data', 'subject.json');
    if (fs.existsSync(jsonPath)) {
      const raw = fs.readFileSync(jsonPath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<
        string,
        Record<string, Array<{ name: string }>>
      >;
      for (const [gradeKey, categories] of Object.entries(parsed)) {
        const gradeId = gradeMap[gradeKey] ?? 1;
        for (const items of Object.values(categories)) {
          for (const item of items) {
            result.push({
              id: nextId++,
              name: item.name.trim(),
              maxScore: 100,
              minScore: 50,
              gradeId,
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn('Could not load subject.json, using fallback subjects:', err);
  }

  if (result.length === 0) {
    result.push(
      { id: 1, name: 'مقدمات عهد جديد', maxScore: 100, minScore: 50, gradeId: 1 },
      { id: 2, name: 'ل. عقيدي', maxScore: 100, minScore: 50, gradeId: 1 },
      { id: 3, name: 'ابائيات', maxScore: 100, minScore: 50, gradeId: 1 },
      { id: 4, name: 'الحان', maxScore: 100, minScore: 50, gradeId: 1 },
      { id: 5, name: 'تاريخ كنيسة', maxScore: 100, minScore: 50, gradeId: 1 },
      { id: 6, name: 'لغة قبطية', maxScore: 100, minScore: 50, gradeId: 1 }
    );
  }

  return result;
}

const subjects: Subject[] = loadInitialSubjects();

const adminHash = bcrypt.hashSync('admin123', 10);
const studentHash = bcrypt.hashSync('student123', 10);
const doctorHash = bcrypt.hashSync('doctor123', 10);

const users: User[] = [
  {
    id: 1,
    code: 'ADMIN01',
    fullName: 'إدارة الكلية الإكليريكية',
    nationalId: '28001011234567',
    email: 'admin@seminary.edu',
    passwordHash: adminHash,
    roleId: 1,
    gradeId: null,
    profilePicture: null,
  },
  {
    id: 2,
    code: '741',
    fullName: 'جورج ميخائيل',
    nationalId: '30101012345678',
    email: 'student@seminary.edu',
    passwordHash: studentHash,
    roleId: 3,
    gradeId: 1,
    profilePicture: null,
  },
  {
    id: 3,
    code: '742',
    fullName: 'مينا بطرس',
    nationalId: '30102012345679',
    email: 'mina@seminary.edu',
    passwordHash: studentHash,
    roleId: 3,
    gradeId: 1,
    profilePicture: null,
  },
  {
    id: 4,
    code: '801',
    fullName: 'مرقس عاطف',
    nationalId: '30005012345680',
    email: 'mark@seminary.edu',
    passwordHash: studentHash,
    roleId: 3,
    gradeId: 3,
    profilePicture: null,
  },
  {
    id: 5,
    code: 'DOC01',
    fullName: 'د. أنطونيوس صليب',
    nationalId: '27503151234561',
    email: 'doctor@seminary.edu',
    passwordHash: doctorHash,
    roleId: 2,
    gradeId: null,
    profilePicture: null,
  },
];

const books: Book[] = [
  {
    id: 1,
    title: 'العلم والكتاب - الفرقة الأولى',
    filePath: '/files/application.pdf',
    subjectId: subjects[0]?.id ?? 1,
    gradeId: 1,
  },
  {
    id: 2,
    title: 'مقدمة في اللاهوت العقيدي',
    filePath: '/files/application.pdf',
    subjectId: subjects[4]?.id ?? 1,
    gradeId: 1,
  },
  {
    id: 3,
    title: 'تاريخ الكنيسة القبطية',
    filePath: '/files/application.pdf',
    subjectId: subjects[9]?.id ?? 1,
    gradeId: 1,
  },
];

const schedules: Schedule[] = [
  { id: 1, day: 'السبت', time: '05:00 - 06:30 م', subjectId: subjects[0]?.id ?? 1, gradeId: 1 },
  { id: 2, day: 'السبت', time: '07:00 - 08:30 م', subjectId: subjects[4]?.id ?? 1, gradeId: 1 },
  { id: 3, day: 'الاثنين', time: '05:00 - 06:30 م', subjectId: subjects[7]?.id ?? 1, gradeId: 1 },
  { id: 4, day: 'الثلاثاء', time: '05:00 - 06:30 م', subjectId: subjects[9]?.id ?? 1, gradeId: 1 },
  { id: 5, day: 'الخميس', time: '05:00 - 06:30 م', subjectId: subjects[10]?.id ?? 1, gradeId: 1 },
];

const findSubj = (namePart: string, gradeId: number) =>
  subjects.find((s) => s.gradeId === gradeId && s.name.includes(namePart))?.id ??
  subjects.find((s) => s.gradeId === gradeId)?.id ??
  1;

const studentSubjectGrades: StudentSubjectGrade[] = [
  {
    id: 1,
    studentId: 2,
    subjectId: findSubj('مقدمات عهد جديد', 1),
    gradeId: 1,
    score: 88,
    round: 1,
    year: 2025,
    isPublished: true,
  },
  {
    id: 2,
    studentId: 2,
    subjectId: findSubj('عقيدي', 1),
    gradeId: 1,
    score: 92,
    round: 1,
    year: 2025,
    isPublished: true,
  },
  {
    id: 3,
    studentId: 2,
    subjectId: findSubj('ابائيات', 1),
    gradeId: 1,
    score: 76,
    round: 1,
    year: 2025,
    isPublished: true,
  },
  {
    id: 4,
    studentId: 2,
    subjectId: findSubj('قبطية', 1),
    gradeId: 1,
    score: 42,
    round: 1,
    year: 2025,
    isPublished: true,
  },
  {
    id: 5,
    studentId: 2,
    subjectId: findSubj('قبطية', 1),
    gradeId: 1,
    score: 68,
    round: 2,
    year: 2025,
    isPublished: false,
  },
  {
    id: 6,
    studentId: 3,
    subjectId: findSubj('العلم والكتاب', 1),
    gradeId: 1,
    score: 81,
    round: 1,
    year: 2025,
    isPublished: true,
  },
];

const admissionRequests: AdmissionRequest[] = [];
const admissionHistory: AdmissionHistoryEntry[] = [];

const cmsSections: CmsSection[] = [
  ...buildSeedSections('Draft'),
  ...buildSeedSections('Published'),
];
const cmsTeachers: CmsTeacher[] = [
  ...buildSeedTeachers('Draft'),
  ...buildSeedTeachers('Published'),
];
const cmsSettings: CmsSettingEntry[] = buildSeedSettingsEntries();
const cmsMedia: CmsMediaItem[] = buildSeedMediaItems();
const cmsPublishState: CmsPublishState = {
  hasUnpublishedChanges: false,
  lastPublishedAt: '2026-01-01T00:00:00.000Z',
  lastPublishedBy: 'النظام',
  lastDraftUpdatedAt: null,
};

const studentAdmissionProfiles: StudentAdmissionProfile[] = [];
const studentStatusAuditLogs: StudentStatusAuditLog[] = [];
const studentAdmissionFieldConfig: StudentAdmissionRequiredConfig = {
  ...DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG,
};

function buildSeededAttempts(): StudentSubjectAttempt[] {
  const attemptCounts = new Map<string, number>();
  const sorted = [...studentSubjectGrades].sort((a, b) => {
    if (a.year !== b.year) return a.year - b.year;
    if (a.round !== b.round) return a.round - b.round;
    return a.id - b.id;
  });
  return sorted.map((g, idx) => {
    const key = `${g.studentId}|${g.subjectId}`;
    const num = (attemptCounts.get(key) ?? 0) + 1;
    attemptCounts.set(key, num);
    const sub = subjects.find((s) => s.id === g.subjectId);
    return {
      id: idx + 1,
      studentId: g.studentId,
      subjectId: g.subjectId,
      originalGradeId: g.gradeId,
      academicYear: g.year,
      examRound: (g.round === 2 ? 2 : 1) as ExamRoundType,
      attemptNumber: num,
      score: g.score,
      maxScoreAtAttempt: sub?.maxScore ?? 100,
      minScoreAtAttempt: sub?.minScore ?? 50,
      attemptDate: '2026-06-01',
      isPublished: g.isPublished,
      sourceGradeRecordId: g.id,
      createdByUserId: 1,
      createdByName: 'النظام',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedByUserId: null,
      updatedByName: null,
      updatedAt: null,
    };
  });
}

const studentSubjectAttempts: StudentSubjectAttempt[] = buildSeededAttempts();
const academicPromotionHistories: AcademicPromotionHistory[] = [];

const lectureScheduleEntries: LectureScheduleEntry[] = [
  {
    id: 1,
    gradeId: 1,
    academicYear: 2025,
    subjectId: subjects[0]?.id ?? 1,
    doctorId: 5,
    dayOfWeek: 'السبت',
    startTime: '17:00',
    endTime: '18:30',
    room: 'قاعة البابا شنودة الكبرى',
    notes: '',
    status: 'Scheduled',
    cancelReason: null,
    publishState: 'Published',
    isPublished: true,
    createdByUserId: 1,
    createdByName: 'النظام',
    createdAt: '2025-10-01T09:00:00.000Z',
    updatedByUserId: null,
    updatedByName: null,
    updatedAt: null,
    publishedByUserId: 1,
    publishedByName: 'النظام',
    publishedAt: '2025-10-01T09:00:00.000Z',
  },
  {
    id: 2,
    gradeId: 1,
    academicYear: 2025,
    subjectId: subjects[4]?.id ?? 1,
    doctorId: 5,
    dayOfWeek: 'السبت',
    startTime: '19:00',
    endTime: '20:30',
    room: 'قاعة مارمرقس',
    notes: '',
    status: 'Scheduled',
    cancelReason: null,
    publishState: 'Published',
    isPublished: true,
    createdByUserId: 1,
    createdByName: 'النظام',
    createdAt: '2025-10-01T09:00:00.000Z',
    updatedByUserId: null,
    updatedByName: null,
    updatedAt: null,
    publishedByUserId: 1,
    publishedByName: 'النظام',
    publishedAt: '2025-10-01T09:00:00.000Z',
  },
  {
    id: 3,
    gradeId: 1,
    academicYear: 2025,
    subjectId: subjects[7]?.id ?? 1,
    doctorId: 5,
    dayOfWeek: 'الاثنين',
    startTime: '17:00',
    endTime: '18:30',
    room: 'قاعة البابا شنودة الكبرى',
    notes: '',
    status: 'Scheduled',
    cancelReason: null,
    publishState: 'Published',
    isPublished: true,
    createdByUserId: 1,
    createdByName: 'النظام',
    createdAt: '2025-10-01T09:00:00.000Z',
    updatedByUserId: null,
    updatedByName: null,
    updatedAt: null,
    publishedByUserId: 1,
    publishedByName: 'النظام',
    publishedAt: '2025-10-01T09:00:00.000Z',
  },
  {
    id: 4,
    gradeId: 1,
    academicYear: 2025,
    subjectId: subjects[9]?.id ?? 1,
    doctorId: 5,
    dayOfWeek: 'الثلاثاء',
    startTime: '17:00',
    endTime: '18:30',
    room: 'قاعة الأنبا بولا',
    notes: '',
    status: 'Scheduled',
    cancelReason: null,
    publishState: 'Published',
    isPublished: true,
    createdByUserId: 1,
    createdByName: 'النظام',
    createdAt: '2025-10-01T09:00:00.000Z',
    updatedByUserId: null,
    updatedByName: null,
    updatedAt: null,
    publishedByUserId: 1,
    publishedByName: 'النظام',
    publishedAt: '2025-10-01T09:00:00.000Z',
  },
  {
    id: 5,
    gradeId: 1,
    academicYear: 2025,
    subjectId: subjects[10]?.id ?? 1,
    doctorId: 5,
    dayOfWeek: 'الخميس',
    startTime: '17:00',
    endTime: '18:30',
    room: 'قاعة البابا شنودة الكبرى',
    notes: '',
    status: 'Scheduled',
    cancelReason: null,
    publishState: 'Published',
    isPublished: true,
    createdByUserId: 1,
    createdByName: 'النظام',
    createdAt: '2025-10-01T09:00:00.000Z',
    updatedByUserId: null,
    updatedByName: null,
    updatedAt: null,
    publishedByUserId: 1,
    publishedByName: 'النظام',
    publishedAt: '2025-10-01T09:00:00.000Z',
  },
];

const examinationScheduleEntries: ExaminationScheduleEntry[] = [];
const examSupervisorAssignments: ExamSupervisorAssignment[] = [];
const scheduleAuditLogs: ScheduleAuditLog[] = [];

let nextIds = {
  user: users.length + 1,
  subject: subjects.length + 1,
  book: books.length + 1,
  schedule: schedules.length + 1,
  gradeRecord: studentSubjectGrades.length + 1,
  admissionRequest: 1,
  admissionHistory: 1,
  cmsMedia: cmsMedia.length + 1,
  studentStatusAuditLog: 1,
  subjectAttempt: studentSubjectAttempts.length + 1,
  promotionHistory: 1,
  lectureSchedule: lectureScheduleEntries.length + 1,
  examSchedule: 1,
  examSupervisor: 1,
  scheduleAuditLog: 1,
};

export const store = {
  roles,
  grades,
  users,
  subjects,
  books,
  schedules,
  studentSubjectGrades,
  studentSubjectAttempts,
  academicPromotionHistories,
  admissionRequests,
  admissionHistory,
  cmsSections,
  cmsTeachers,
  cmsSettings,
  cmsMedia,
  cmsPublishState,
  studentAdmissionProfiles,
  studentStatusAuditLogs,
  studentAdmissionFieldConfig,
  lectureScheduleEntries,
  examinationScheduleEntries,
  examSupervisorAssignments,
  scheduleAuditLogs,
  nextId(key: keyof typeof nextIds): number {
    return nextIds[key]++;
  },
  getRole(roleId: number): Role | undefined {
    return roles.find((r) => r.id === roleId);
  },
  getGrade(gradeId: number | null): Grade | undefined {
    if (gradeId == null) return undefined;
    return grades.find((g) => g.id === gradeId);
  },
  getSubject(subjectId: number): Subject | undefined {
    return subjects.find((s) => s.id === subjectId);
  },
  getUser(userId: number): User | undefined {
    return users.find((u) => u.id === userId);
  },
  hydrateUser(u: User) {
    return {
      ...u,
      academicStatus: u.academicStatus ?? 'Active',
      role: this.getRole(u.roleId) ?? null,
      grade: this.getGrade(u.gradeId) ?? null,
    };
  },
  hydrateGradeRecord(g: StudentSubjectGrade) {
    return {
      ...g,
      student: this.getUser(g.studentId) ?? null,
      subject: this.getSubject(g.subjectId) ?? null,
      grade: this.getGrade(g.gradeId) ?? null,
    };
  },
  hydrateBook(b: Book) {
    return {
      ...b,
      grade: this.getGrade(b.gradeId) ?? null,
      subject: this.getSubject(b.subjectId) ?? null,
    };
  },
  hydrateSchedule(s: Schedule) {
    return {
      ...s,
      subject: this.getSubject(s.subjectId) ?? null,
      grade: this.getGrade(s.gradeId) ?? null,
    };
  },
  hydrateLectureSchedule(e: LectureScheduleEntry): HydratedLectureScheduleEntry {
    const sub = this.getSubject(e.subjectId);
    const gr = this.getGrade(e.gradeId);
    const doc = this.getUser(e.doctorId);
    return {
      ...e,
      gradeName: gr?.name ?? formatLevelName(e.gradeId),
      academicYearLabel: formatAcademicYearLabel(e.academicYear),
      subjectName: sub?.name ?? `مادة #${e.subjectId}`,
      doctorName: doc?.fullName ?? `محاضر #${e.doctorId}`,
      doctorCode: doc?.code ?? '',
      timeDisplay: formatTimeRangeArabic(e.startTime, e.endTime),
    };
  },
  hydrateExamSchedule(e: ExaminationScheduleEntry): HydratedExaminationScheduleEntry {
    const sub = this.getSubject(e.subjectId);
    const gr = this.getGrade(e.gradeId);
    const sups: HydratedExamSupervisorAssignment[] = examSupervisorAssignments
      .filter((a) => a.examScheduleId === e.id)
      .map((a) => {
        const doc = this.getUser(a.doctorId);
        return {
          ...a,
          doctorName: doc?.fullName ?? `دكتور #${a.doctorId}`,
          doctorCode: doc?.code ?? '',
          doctorEmail: doc?.email ?? '',
        };
      });
    return {
      ...e,
      gradeName: gr?.name ?? formatLevelName(e.gradeId),
      academicYearLabel: formatAcademicYearLabel(e.academicYear),
      examRoundLabel: formatExamRoundDisplay(e.examRound),
      examScopeLabel: formatExamScopeDisplay(e.examScope),
      dayName: getArabicDayNameFromIsoDate(e.examDate),
      subjectName: sub?.name ?? `مادة #${e.subjectId}`,
      timeDisplay: formatTimeRangeArabic(e.startTime, e.endTime),
      supervisors: sups,
    };
  },
};

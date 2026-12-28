import crypto from 'crypto';
import { encodeOpaqueId } from './security/tokens.js';
import type {
  AdmissionDocKey,
  AdmissionDocumentMeta,
  AdmissionHistoryEntry,
  AdmissionRequest,
  AdmissionStatus,
} from './admissionHelper.js';
import {
  buildDefaultSiteSettingsMap,
  buildSeedMediaItems,
  buildSeedSections,
  buildSeedSettingsEntries,
  buildSeedTeachers,
  cleanCmsText,
  normalizeYouTubeEmbedUrl,
  parseSectionListItems,
  sanitizeCmsImageUrl,
  sanitizeCmsLinkUrl,
  type CmsMediaCategory,
  type CmsMediaItem,
  type CmsPageKey,
  type CmsPublishState,
  type CmsSection,
  type CmsSectionType,
  type CmsSettingEntry,
  type CmsSiteSettingsMap,
  type CmsStage,
  type CmsTeacher,
} from './cmsHelper.js';
import {
  CACHE_KEYS,
  CACHE_TTL,
  appCache,
} from './cache.js';
import { getGradeSchemaCaps, getSqlPool, isSqlConfigured, sql } from './db.js';
import {
  buildStudentYearHistory,
  computeOverallAcademicStatus,
  formatAcademicYearLabel,
} from './gradesHelper.js';
import {
  DEFAULT_TEMPLATE_YEAR,
  DEFAULT_TEMPLATE_YEAR_LABEL,
  getLevelDisplayLabel,
  type GradesTemplateDataset,
  type GradesTemplateLevelCoverage,
  type GradesTemplateRow,
} from './gradesImportHelper.js';
import { buildThumbAvatarUrl } from './imageService.js';
import {
  AllowedPageSize,
  PagedResult,
  buildPagedResult,
  sliceInMemoryPage,
} from './paginationHelper.js';
import { hashPassword } from './password.js';
import { buildAvatarUrl } from './profileHelper.js';
import {
  SearchEntityType,
  SearchSuggestionItem,
  UnifiedSearchItem,
  getAllowedSearchEntitiesForRole,
  getEntityArabicLabel,
  normalizeSearchText,
  scoreSearchMatch,
  sqlNormalizeExpr,
} from './searchHelper.js';
import {
  Book,
  Grade,
  Role,
  Schedule,
  StudentSubjectGrade,
  Subject,
  User,
  store,
} from './store.js';
import {
  DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG,
  evaluateGraduationEligibility,
  type AcademicStatus,
  type GraduationEligibility,
  type StudentAdmissionDocument,
  type StudentAdmissionFormValues,
  type StudentAdmissionProfile,
  type StudentAdmissionRequiredConfig,
  type StudentImportParsedRow,
  type StudentStatusAuditLog,
} from './studentLifecycleHelper.js';
import {
  evaluateStudentPromotion,
  evaluateStudentSubjectStatuses,
  formatLevelName,
  type AcademicPromotionHistory,
  type ExamRoundType,
  type PromotionDecisionType,
  type StudentPromotionEvaluation,
  type StudentSubjectAttempt,
  type SubjectCatalogInfo,
} from './promotionHelper.js';
import {
  ARABIC_WEEK_DAYS,
  computeDurationMinutes,
  formatExamRoundDisplay,
  formatExamScopeDisplay,
  formatTimeRangeArabic,
  getArabicDayNameFromIsoDate,
  normalizeDayOfWeek,
  parseLegacyTimeRange,
  type ArabicWeekDay,
  type ExamRoundNumber,
  type ExamScope,
  type ExamStatus,
  type ExamSupervisorAssignment,
  type ExaminationScheduleEntry,
  type HydratedExamSupervisorAssignment,
  type HydratedExaminationScheduleEntry,
  type HydratedLectureScheduleEntry,
  type LectureScheduleEntry,
  type LectureStatus,
  type ScheduleAuditAction,
  type ScheduleAuditLog,
  type ScheduleDoctorOption,
  type ScheduleDomainType,
  type SchedulePublishState,
  type ScheduleStudentRef,
} from './scheduleHelper.js';

export type HydratedUser = User & {
  role: Role | null;
  grade: Grade | null;
};

export type HydratedGradeRecord = StudentSubjectGrade & {
  student: User | null;
  subject: Subject | null;
  grade: Grade | null;
};

export type HydratedBook = Book & {
  grade: Grade | null;
  subject: Subject | null;
};

export type HydratedSchedule = Schedule & {
  subject: Subject | null;
  grade: Grade | null;
  doctorName?: string;
  room?: string;
  academicYear?: number;
  academicYearLabel?: string;
  status?: LectureStatus;
  cancelReason?: string | null;
  notes?: string;
};

export type HydratedSubject = Subject & {
  grade: Grade | null;
};

export function sanitizeSafeUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '#';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    return '#';
  }
  return '#';
}

function mapUserRow(r: any): User {
  const rawStatus = String(r.AcademicStatus ?? 'Active').trim();
  const academicStatus: AcademicStatus =
    rawStatus === 'Graduate' || rawStatus === 'Withdrawn' ? rawStatus : 'Active';
  return {
    id: Number(r.Id),
    code: String(r.Code ?? ''),
    fullName: String(r.FullName ?? ''),
    nationalId: String(r.NationalId ?? ''),
    email: String(r.Email ?? ''),
    passwordHash: String(r.PasswordHash ?? ''),
    roleId: Number(r.RoleId),
    gradeId: r.GradeId !== null && r.GradeId !== undefined ? Number(r.GradeId) : null,
    profilePicture: r.ProfilePicture ? String(r.ProfilePicture) : null,
    academicStatus,
    graduationDate: r.GraduationDate ? String(r.GraduationDate) : null,
    graduationYear:
      r.GraduationYear !== null && r.GraduationYear !== undefined
        ? Number(r.GraduationYear)
        : null,
    graduationNotes: r.GraduationNotes ? String(r.GraduationNotes) : null,
  };
}

function mapHydratedUserRow(r: any): HydratedUser {
  const u = mapUserRow(r);
  return {
    ...u,
    role: r.RoleName ? { id: u.roleId, name: String(r.RoleName) } : null,
    grade: u.gradeId && r.GradeName ? { id: u.gradeId, name: String(r.GradeName) } : null,
  };
}

function mapSubjectRow(r: any): Subject {
  return {
    id: Number(r.Id),
    name: String(r.Name ?? ''),
    maxScore: Number(r.MaxScore ?? 100),
    minScore: Number(r.MinScore ?? 50),
    gradeId: Number(r.GradeId),
  };
}

function mapBookRow(r: any): HydratedBook {
  const gradeId = Number(r.GradeId);
  const subjectId = Number(r.SubjectId);
  return {
    id: Number(r.Id),
    title: String(r.Title ?? ''),
    filePath: sanitizeSafeUrl(String(r.FilePath ?? '')),
    subjectId,
    gradeId,
    grade: r.GradeName ? { id: gradeId, name: String(r.GradeName) } : null,
    subject: r.SubjectName
      ? {
          id: subjectId,
          name: String(r.SubjectName),
          maxScore: Number(r.SubjectMaxScore ?? 100),
          minScore: Number(r.SubjectMinScore ?? 50),
          gradeId,
        }
      : null,
  };
}

function normalizeStoredAcademicYear(rawYear: unknown): number {
  const parsed = Number(rawYear ?? 0);
  if (!Number.isFinite(parsed) || parsed <= 0) return 2025;
  return parsed;
}

function mapGradeRecordRow(r: any): HydratedGradeRecord {
  const studentId = Number(r.StudentId);
  const subjectId = Number(r.SubjectId);
  const gradeId = Number(r.GradeId);
  return {
    id: Number(r.Id),
    studentId,
    subjectId,
    gradeId,
    score: Number(r.Score ?? 0),
    round: r.Round !== null && r.Round !== undefined ? Number(r.Round) : 1,
    year: normalizeStoredAcademicYear(r.Year),
    isPublished: r.IsPublished !== null && r.IsPublished !== undefined ? Boolean(r.IsPublished) : true,
    student: r.StudentFullName
      ? {
          id: studentId,
          code: String(r.StudentCode ?? ''),
          fullName: String(r.StudentFullName ?? ''),
          nationalId: String(r.StudentNationalId ?? ''),
          email: String(r.StudentEmail ?? ''),
          passwordHash: '',
          roleId: 3,
          gradeId: r.StudentGradeId !== null && r.StudentGradeId !== undefined ? Number(r.StudentGradeId) : null,
          profilePicture: r.StudentProfilePicture ? String(r.StudentProfilePicture) : null,
        }
      : null,
    subject: r.SubjectName
      ? {
          id: subjectId,
          name: String(r.SubjectName),
          maxScore: Number(r.SubjectMaxScore ?? 100),
          minScore: Number(r.SubjectMinScore ?? 50),
          gradeId: Number(r.SubjectGradeId ?? gradeId),
        }
      : null,
    grade: r.GradeName ? { id: gradeId, name: String(r.GradeName) } : null,
  };
}

export const repo = {
  isSqlEnabled(): boolean {
    return isSqlConfigured();
  },

  async findUserByEmail(email: string): Promise<HydratedUser | null> {
    if (!isSqlConfigured()) {
      const u = store.users.find((x) => x.email.toLowerCase() === email.toLowerCase());
      return u ? store.hydrateUser(u) : null;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('email', sql.NVarChar(256), email.trim().toLowerCase())
      .query(`
        SELECT TOP 1 u.*, r.Name AS RoleName, g.Name AS GradeName
        FROM dbo.Users u
        LEFT JOIN dbo.Roles r ON u.RoleId = r.Id
        LEFT JOIN dbo.Grades g ON u.GradeId = g.Id
        WHERE LOWER(LTRIM(RTRIM(u.Email))) = @email
      `);
    return res.recordset[0] ? mapHydratedUserRow(res.recordset[0]) : null;
  },

  async getUserById(id: number): Promise<HydratedUser | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    return appCache.getOrSet(CACHE_KEYS.userById(id), CACHE_TTL.USER_AUTH, async () => {
      if (!isSqlConfigured()) {
        const u = store.getUser(id);
        return u ? store.hydrateUser(u) : null;
      }

      await ensureUserProfileSchema();
      const pool = await getSqlPool();
      const res = await pool
        .request()
        .input('id', sql.Int, id)
        .query(`
          SELECT TOP 1 u.*, r.Name AS RoleName, g.Name AS GradeName
          FROM dbo.Users u
          LEFT JOIN dbo.Roles r ON u.RoleId = r.Id
          LEFT JOIN dbo.Grades g ON u.GradeId = g.Id
          WHERE u.Id = @id
        `);
      return res.recordset[0] ? mapHydratedUserRow(res.recordset[0]) : null;
    });
  },

  async getAllRoles(): Promise<Role[]> {
    return appCache.getOrSet(CACHE_KEYS.ROLES, CACHE_TTL.ROLES, async () => {
      if (!isSqlConfigured()) return store.roles;
      const pool = await getSqlPool();
      const res = await pool.request().query('SELECT Id, Name FROM dbo.Roles ORDER BY Id');
      return res.recordset.map((r) => ({ id: Number(r.Id), name: String(r.Name) }));
    });
  },

  async getAllGrades(): Promise<Grade[]> {
    return appCache.getOrSet(CACHE_KEYS.GRADES, CACHE_TTL.GRADES, async () => {
      if (!isSqlConfigured()) return store.grades;
      const pool = await getSqlPool();
      const res = await pool.request().query('SELECT Id, Name FROM dbo.Grades ORDER BY Id');
      return res.recordset.map((r) => ({ id: Number(r.Id), name: String(r.Name) }));
    });
  },

  async getAllUsersForManagement(): Promise<HydratedUser[]> {
    if (!isSqlConfigured()) {
      return store.users.map((u) => store.hydrateUser(u));
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT u.*, r.Name AS RoleName, g.Name AS GradeName
      FROM dbo.Users u
      LEFT JOIN dbo.Roles r ON u.RoleId = r.Id
      LEFT JOIN dbo.Grades g ON u.GradeId = g.Id
      ORDER BY u.Id DESC
    `);
    return res.recordset.map(mapHydratedUserRow);
  },

  async getUsersPaged(params: {
    search?: string;
    gradeId?: number | null;
    roleId?: number | null;
    academicStatus?: 'active_only' | 'Active' | 'Graduate' | 'Withdrawn' | 'all';
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<PagedResult<HydratedUser>> {
    const searchNorm = normalizeSearchText(params.search);
    const gradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;
    const roleId = params.roleId && params.roleId > 0 ? params.roleId : null;
    const statusMode = params.academicStatus ?? 'active_only';

    if (!isSqlConfigured()) {
      const filtered = store.users
        .map((u) => store.hydrateUser(u))
        .filter((u) => {
          const st = u.academicStatus ?? 'Active';
          if (statusMode === 'active_only' && st === 'Graduate') return false;
          if (statusMode === 'Active' && st !== 'Active') return false;
          if (statusMode === 'Graduate' && st !== 'Graduate') return false;
          if (statusMode === 'Withdrawn' && st !== 'Withdrawn') return false;
          if (gradeId && u.gradeId !== gradeId) return false;
          if (roleId && u.roleId !== roleId) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(
              `${u.fullName} ${u.code} ${u.nationalId} ${u.email} ${u.role?.name ?? ''} ${u.grade?.name ?? ''}`
            );
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        });
      return sliceInMemoryPage(filtered, params.page, params.pageSize);
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const conditions: string[] = [];
    const bindInputs = (req: sql.Request) => {
      if (gradeId) req.input('GradeId', sql.Int, gradeId);
      if (roleId) req.input('RoleId', sql.Int, roleId);
      if (searchNorm) req.input('Q', sql.NVarChar(250), `%${searchNorm}%`);
      return req;
    };

    if (statusMode === 'active_only') {
      conditions.push(`ISNULL(u.AcademicStatus, N'Active') <> N'Graduate'`);
    } else if (statusMode === 'Active') {
      conditions.push(`ISNULL(u.AcademicStatus, N'Active') = N'Active'`);
    } else if (statusMode === 'Graduate') {
      conditions.push(`u.AcademicStatus = N'Graduate'`);
    } else if (statusMode === 'Withdrawn') {
      conditions.push(`u.AcademicStatus = N'Withdrawn'`);
    }

    if (gradeId) conditions.push('u.GradeId = @GradeId');
    if (roleId) conditions.push('u.RoleId = @RoleId');
    if (searchNorm) {
      conditions.push(
        `(${sqlNormalizeExpr('u.FullName')} LIKE @Q OR LOWER(u.Code) LIKE @Q OR LOWER(u.NationalId) LIKE @Q OR LOWER(u.Email) LIKE @Q)`
      );
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await bindInputs(pool.request()).query(
      `SELECT COUNT(*) AS TotalCount FROM dbo.Users u ${whereSql}`
    );
    const totalCount = Number(countRes.recordset[0]?.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const dataReq = bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize);
    const res = await dataReq.query(`
      SELECT u.*, r.Name AS RoleName, g.Name AS GradeName
      FROM dbo.Users u
      LEFT JOIN dbo.Roles r ON u.RoleId = r.Id
      LEFT JOIN dbo.Grades g ON u.GradeId = g.Id
      ${whereSql}
      ORDER BY u.Id DESC
      OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
    `);
    return buildPagedResult(
      res.recordset.map(mapHydratedUserRow),
      totalCount,
      safePage,
      params.pageSize
    );
  },

  async getStudentsOnly(): Promise<User[]> {
    if (!isSqlConfigured()) {
      return store.users.filter((u) => u.roleId === 3);
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT * FROM dbo.Users WHERE RoleId = 3 ORDER BY FullName
    `);
    return res.recordset.map(mapUserRow);
  },

  async findUserByCode(code: string): Promise<User | null> {
    if (!isSqlConfigured()) {
      return store.users.find((u) => u.code === code) ?? null;
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('code', sql.NVarChar(100), code.trim())
      .query('SELECT TOP 1 * FROM dbo.Users WHERE LTRIM(RTRIM(Code)) = @code');
    return res.recordset[0] ? mapUserRow(res.recordset[0]) : null;
  },

  async checkUserEmailOrCodeConflict(
    email: string,
    code: string,
    excludeUserId?: number
  ): Promise<{ emailExists: boolean; codeExists: boolean }> {
    const res = await this.checkUserConflicts({ email, code, excludeUserId });
    return { emailExists: res.emailExists, codeExists: res.codeExists };
  },

  async checkUserConflicts(params: {
    email?: string;
    code?: string;
    nationalId?: string;
    applicationNumber?: string;
    excludeUserId?: number;
  }): Promise<{
    emailExists: boolean;
    codeExists: boolean;
    nationalIdExists: boolean;
    applicationNumberExists: boolean;
  }> {
    const email = (params.email ?? '').trim().toLowerCase();
    const code = (params.code ?? '').trim();
    const nationalId = (params.nationalId ?? '').trim();
    const applicationNumber = (params.applicationNumber ?? '').trim().toLowerCase();
    const excludeId = params.excludeUserId ?? -1;

    if (!isSqlConfigured()) {
      const emailExists = Boolean(
        email && store.users.some((x) => x.id !== excludeId && x.email.toLowerCase() === email)
      );
      const codeExists = Boolean(
        code && store.users.some((x) => x.id !== excludeId && x.code.trim().toLowerCase() === code.toLowerCase())
      );
      const nationalIdExists = Boolean(
        nationalId && store.users.some((x) => x.id !== excludeId && x.nationalId.trim() === nationalId)
      );
      const applicationNumberExists = Boolean(
        applicationNumber &&
          store.studentAdmissionProfiles.some(
            (p) => p.studentId !== excludeId && p.applicationNumber.trim().toLowerCase() === applicationNumber
          )
      );
      return { emailExists, codeExists, nationalIdExists, applicationNumberExists };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const [emailRes, codeRes, natRes, appRes] = await Promise.all([
      email
        ? pool
            .request()
            .input('email', sql.NVarChar(256), email)
            .input('excludeId', sql.Int, excludeId)
            .query('SELECT TOP 1 Id FROM dbo.Users WHERE LOWER(LTRIM(RTRIM(Email))) = @email AND Id <> @excludeId')
        : Promise.resolve({ recordset: [] }),
      code
        ? pool
            .request()
            .input('code', sql.NVarChar(100), code)
            .input('excludeId', sql.Int, excludeId)
            .query('SELECT TOP 1 Id FROM dbo.Users WHERE LOWER(LTRIM(RTRIM(Code))) = LOWER(@code) AND Id <> @excludeId')
        : Promise.resolve({ recordset: [] }),
      nationalId
        ? pool
            .request()
            .input('nationalId', sql.NVarChar(100), nationalId)
            .input('excludeId', sql.Int, excludeId)
            .query('SELECT TOP 1 Id FROM dbo.Users WHERE LTRIM(RTRIM(NationalId)) = @nationalId AND Id <> @excludeId')
        : Promise.resolve({ recordset: [] }),
      applicationNumber
        ? pool
            .request()
            .input('appNum', sql.NVarChar(60), applicationNumber)
            .input('excludeId', sql.Int, excludeId)
            .query(
              'SELECT TOP 1 Id FROM dbo.StudentAdmissionProfiles WHERE LOWER(LTRIM(RTRIM(ApplicationNumber))) = @appNum AND StudentId <> @excludeId'
            )
        : Promise.resolve({ recordset: [] }),
    ]);

    return {
      emailExists: emailRes.recordset.length > 0,
      codeExists: codeRes.recordset.length > 0,
      nationalIdExists: natRes.recordset.length > 0,
      applicationNumberExists: appRes.recordset.length > 0,
    };
  },

  async getExistingStudentIdentifierSets(): Promise<{
    codes: Set<string>;
    nationalIds: Set<string>;
    emails: Set<string>;
    applicationNumbers: Set<string>;
  }> {
    if (!isSqlConfigured()) {
      return {
        codes: new Set(store.users.map((u) => u.code.trim().toLowerCase()).filter(Boolean)),
        nationalIds: new Set(store.users.map((u) => u.nationalId.trim()).filter(Boolean)),
        emails: new Set(store.users.map((u) => u.email.trim().toLowerCase()).filter(Boolean)),
        applicationNumbers: new Set(
          store.studentAdmissionProfiles
            .map((p) => p.applicationNumber.trim().toLowerCase())
            .filter(Boolean)
        ),
      };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const [uRes, pRes] = await Promise.all([
      pool.request().query('SELECT Code, NationalId, Email FROM dbo.Users'),
      pool
        .request()
        .query('SELECT ApplicationNumber FROM dbo.StudentAdmissionProfiles WHERE ApplicationNumber IS NOT NULL'),
    ]);
    return {
      codes: new Set(
        uRes.recordset.map((r) => String(r.Code ?? '').trim().toLowerCase()).filter(Boolean)
      ),
      nationalIds: new Set(
        uRes.recordset.map((r) => String(r.NationalId ?? '').trim()).filter(Boolean)
      ),
      emails: new Set(
        uRes.recordset.map((r) => String(r.Email ?? '').trim().toLowerCase()).filter(Boolean)
      ),
      applicationNumbers: new Set(
        pRes.recordset
          .map((r) => String(r.ApplicationNumber ?? '').trim().toLowerCase())
          .filter(Boolean)
      ),
    };
  },

  async createUser(input: {
    fullName: string;
    code: string;
    nationalId: string;
    email: string;
    password: string;
    roleId: number;
    gradeId: number | null;
    academicStatus?: AcademicStatus;
  }): Promise<number> {
    const hashed = hashPassword(input.password);
    const academicStatus = input.academicStatus ?? 'Active';
    if (!isSqlConfigured()) {
      const id = store.nextId('user');
      store.users.push({
        id,
        fullName: input.fullName,
        code: input.code,
        nationalId: input.nationalId,
        email: input.email,
        passwordHash: hashed,
        roleId: input.roleId,
        gradeId: input.gradeId,
        profilePicture: null,
        academicStatus,
        graduationDate: null,
        graduationYear: null,
        graduationNotes: null,
      });
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return id;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('FullName', sql.NVarChar(256), input.fullName)
      .input('Code', sql.NVarChar(100), input.code)
      .input('NationalId', sql.NVarChar(100), input.nationalId)
      .input('Email', sql.NVarChar(256), input.email)
      .input('PasswordHash', sql.NVarChar(sql.MAX), hashed)
      .input('RoleId', sql.Int, input.roleId)
      .input('GradeId', sql.Int, input.gradeId)
      .input('AcademicStatus', sql.NVarChar(20), academicStatus)
      .query(`
        INSERT INTO dbo.Users (Code, FullName, NationalId, Email, PasswordHash, RoleId, GradeId, AcademicStatus)
        OUTPUT INSERTED.Id
        VALUES (@Code, @FullName, @NationalId, @Email, @PasswordHash, @RoleId, @GradeId, @AcademicStatus)
      `);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return Number(res.recordset[0]?.Id ?? 0);
  },

  async createUserWithAdmission(input: {
    user: {
      fullName: string;
      code: string;
      nationalId: string;
      email: string;
      password: string;
      roleId: number;
      gradeId: number | null;
      academicStatus?: AcademicStatus;
    };
    admission?: StudentAdmissionFormValues | null;
    sourceAdmissionRequestId?: number | null;
    documents?: StudentAdmissionDocument[];
  }): Promise<number> {
    const hashed = hashPassword(input.user.password);
    const academicStatus = input.user.academicStatus ?? 'Active';
    const docs = input.documents ?? [];
    const hasAdmissionPayload = Boolean(input.admission || docs.length > 0 || input.sourceAdmissionRequestId);
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      const id = store.nextId('user');
      store.users.push({
        id,
        fullName: input.user.fullName,
        code: input.user.code,
        nationalId: input.user.nationalId,
        email: input.user.email,
        passwordHash: hashed,
        roleId: input.user.roleId,
        gradeId: input.user.gradeId,
        profilePicture: null,
        academicStatus,
        graduationDate: null,
        graduationYear: null,
        graduationNotes: null,
      });

      if (hasAdmissionPayload && input.admission) {
        store.studentAdmissionProfiles.push({
          studentId: id,
          ...input.admission,
          sourceAdmissionRequestId: input.sourceAdmissionRequestId ?? null,
          documents: docs,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return id;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const uRes = await new sql.Request(tx)
        .input('FullName', sql.NVarChar(256), input.user.fullName)
        .input('Code', sql.NVarChar(100), input.user.code)
        .input('NationalId', sql.NVarChar(100), input.user.nationalId)
        .input('Email', sql.NVarChar(256), input.user.email)
        .input('PasswordHash', sql.NVarChar(sql.MAX), hashed)
        .input('RoleId', sql.Int, input.user.roleId)
        .input('GradeId', sql.Int, input.user.gradeId)
        .input('AcademicStatus', sql.NVarChar(20), academicStatus)
        .query(`
          INSERT INTO dbo.Users (Code, FullName, NationalId, Email, PasswordHash, RoleId, GradeId, AcademicStatus)
          OUTPUT INSERTED.Id
          VALUES (@Code, @FullName, @NationalId, @Email, @PasswordHash, @RoleId, @GradeId, @AcademicStatus)
        `);
      const newId = Number(uRes.recordset[0]?.Id ?? 0);

      if (hasAdmissionPayload && input.admission && newId > 0) {
        const adm = input.admission;
        await new sql.Request(tx)
          .input('StudentId', sql.Int, newId)
          .input('ApplicationNumber', sql.NVarChar(60), adm.applicationNumber || null)
          .input('ApplicationDate', sql.NVarChar(20), adm.applicationDate || null)
          .input('FullNameEnglish', sql.NVarChar(200), adm.fullNameEnglish || null)
          .input('DateOfBirth', sql.NVarChar(20), adm.dateOfBirth || null)
          .input('PlaceOfBirth', sql.NVarChar(150), adm.placeOfBirth || null)
          .input('Gender', sql.NVarChar(20), adm.gender || null)
          .input('Address', sql.NVarChar(400), adm.address || null)
          .input('MobileNumber', sql.NVarChar(40), adm.mobileNumber || null)
          .input('ParentName', sql.NVarChar(200), adm.parentName || null)
          .input('ParentMobile', sql.NVarChar(40), adm.parentMobile || null)
          .input('PreviousQualification', sql.NVarChar(250), adm.previousQualification || null)
          .input('PreviousSchool', sql.NVarChar(250), adm.previousSchool || null)
          .input('ChurchName', sql.NVarChar(200), adm.churchName || null)
          .input('Diocese', sql.NVarChar(200), adm.diocese || null)
          .input('ConfessionFather', sql.NVarChar(200), adm.confessionFather || null)
          .input('AdmissionNotes', sql.NVarChar(sql.MAX), adm.admissionNotes || null)
          .input('AdmissionStatus', sql.NVarChar(20), adm.admissionStatus || 'Accepted')
          .input('SourceAdmissionRequestId', sql.Int, input.sourceAdmissionRequestId ?? null)
          .input('DocumentsJson', sql.NVarChar(sql.MAX), JSON.stringify(docs))
          .query(`
            INSERT INTO dbo.StudentAdmissionProfiles (
              StudentId, ApplicationNumber, ApplicationDate, FullNameEnglish, DateOfBirth, PlaceOfBirth,
              Gender, Address, MobileNumber, ParentName, ParentMobile, PreviousQualification, PreviousSchool,
              ChurchName, Diocese, ConfessionFather, AdmissionNotes, AdmissionStatus, SourceAdmissionRequestId, DocumentsJson
            )
            VALUES (
              @StudentId, @ApplicationNumber, @ApplicationDate, @FullNameEnglish, @DateOfBirth, @PlaceOfBirth,
              @Gender, @Address, @MobileNumber, @ParentName, @ParentMobile, @PreviousQualification, @PreviousSchool,
              @ChurchName, @Diocese, @ConfessionFather, @AdmissionNotes, @AdmissionStatus, @SourceAdmissionRequestId, @DocumentsJson
            )
          `);
      }

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return newId;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async updateUser(
    id: number,
    input: {
      fullName: string;
      code: string;
      nationalId: string;
      email: string;
      newPassword?: string;
      roleId: number;
      gradeId: number | null;
    }
  ): Promise<boolean> {
    if (!isSqlConfigured()) {
      const existing = store.getUser(id);
      if (!existing) return false;
      existing.fullName = input.fullName;
      existing.code = input.code;
      existing.nationalId = input.nationalId;
      existing.email = input.email;
      existing.roleId = input.roleId;
      existing.gradeId = input.gradeId;
      if (input.newPassword) {
        existing.passwordHash = hashPassword(input.newPassword);
      }
      appCache.invalidate(CACHE_KEYS.userById(id));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const request = pool
      .request()
      .input('Id', sql.Int, id)
      .input('FullName', sql.NVarChar(256), input.fullName)
      .input('Code', sql.NVarChar(100), input.code)
      .input('NationalId', sql.NVarChar(100), input.nationalId)
      .input('Email', sql.NVarChar(256), input.email)
      .input('RoleId', sql.Int, input.roleId)
      .input('GradeId', sql.Int, input.gradeId);

    if (input.newPassword && input.newPassword.trim()) {
      request.input('PasswordHash', sql.NVarChar(sql.MAX), hashPassword(input.newPassword.trim()));
      const res = await request.query(`
        UPDATE dbo.Users
        SET FullName = @FullName, Code = @Code, NationalId = @NationalId, Email = @Email,
            RoleId = @RoleId, GradeId = @GradeId, PasswordHash = @PasswordHash
        WHERE Id = @Id
      `);
      appCache.invalidate(CACHE_KEYS.userById(id));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return (res.rowsAffected[0] ?? 0) > 0;
    }

    const res = await request.query(`
      UPDATE dbo.Users
      SET FullName = @FullName, Code = @Code, NationalId = @NationalId, Email = @Email,
          RoleId = @RoleId, GradeId = @GradeId
      WHERE Id = @Id
    `);
    appCache.invalidate(CACHE_KEYS.userById(id));
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async updateUserProfile(
    userId: number,
    input: { fullName: string; email: string }
  ): Promise<boolean> {
    if (!isSqlConfigured()) {
      const existing = store.getUser(userId);
      if (!existing) return false;
      existing.fullName = input.fullName;
      existing.email = input.email;
      appCache.invalidate(CACHE_KEYS.userById(userId));
      return true;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, userId)
      .input('FullName', sql.NVarChar(256), input.fullName)
      .input('Email', sql.NVarChar(256), input.email)
      .query(`
        UPDATE dbo.Users
        SET FullName = @FullName, Email = @Email
        WHERE Id = @Id
      `);
    appCache.invalidate(CACHE_KEYS.userById(userId));
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async updateUserAvatar(
    userId: number,
    storedFilename: string | null
  ): Promise<{ updated: boolean; previousFilename: string | null }> {
    if (!isSqlConfigured()) {
      const existing = store.getUser(userId);
      if (!existing) return { updated: false, previousFilename: null };
      const previousFilename = existing.profilePicture ?? null;
      existing.profilePicture = storedFilename;
      appCache.invalidate(CACHE_KEYS.userById(userId));
      return { updated: true, previousFilename };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const prevRes = await pool
      .request()
      .input('Id', sql.Int, userId)
      .query('SELECT TOP 1 ProfilePicture FROM dbo.Users WHERE Id = @Id');
    if (prevRes.recordset.length === 0) {
      return { updated: false, previousFilename: null };
    }
    const previousFilename = prevRes.recordset[0]?.ProfilePicture
      ? String(prevRes.recordset[0].ProfilePicture)
      : null;

    const res = await pool
      .request()
      .input('Id', sql.Int, userId)
      .input('ProfilePicture', sql.NVarChar(500), storedFilename)
      .query('UPDATE dbo.Users SET ProfilePicture = @ProfilePicture WHERE Id = @Id');
    appCache.invalidate(CACHE_KEYS.userById(userId));
    return {
      updated: (res.rowsAffected[0] ?? 0) > 0,
      previousFilename,
    };
  },

  async updateUserPassword(userId: number, newPasswordHash: string): Promise<boolean> {
    if (!isSqlConfigured()) {
      const existing = store.getUser(userId);
      if (!existing) return false;
      existing.passwordHash = newPasswordHash;
      appCache.invalidate(CACHE_KEYS.userById(userId));
      return true;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, userId)
      .input('PasswordHash', sql.NVarChar(sql.MAX), newPasswordHash)
      .query('UPDATE dbo.Users SET PasswordHash = @PasswordHash WHERE Id = @Id');
    appCache.invalidate(CACHE_KEYS.userById(userId));
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async deleteUser(id: number): Promise<boolean> {
    if (!isSqlConfigured()) {
      const idx = store.users.findIndex((u) => u.id === id);
      if (idx === -1) return false;
      store.users.splice(idx, 1);
      appCache.invalidate(CACHE_KEYS.userById(id));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

    const pool = await getSqlPool();
    await pool
      .request()
      .input('Id', sql.Int, id)
      .query('DELETE FROM dbo.StudentSubjectGrades WHERE StudentId = @Id');
    await pool
      .request()
      .input('Id', sql.Int, id)
      .query('DELETE FROM dbo.StudentGrades WHERE StudentId = @Id');
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query('DELETE FROM dbo.Users WHERE Id = @Id');
    appCache.invalidate(CACHE_KEYS.userById(id));
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async getAllSubjects(): Promise<HydratedSubject[]> {
    return appCache.getOrSet(CACHE_KEYS.SUBJECTS_ALL, CACHE_TTL.SUBJECTS, async () => {
      if (!isSqlConfigured()) {
        return store.subjects.map((s) => ({
          ...s,
          grade: store.getGrade(s.gradeId) ?? null,
        }));
      }

      const pool = await getSqlPool();
      const res = await pool.request().query(`
        SELECT s.*, g.Name AS GradeName
        FROM dbo.Subjects s
        LEFT JOIN dbo.Grades g ON s.GradeId = g.Id
        ORDER BY s.GradeId, s.Id
      `);
      return res.recordset.map((r) => {
        const s = mapSubjectRow(r);
        return {
          ...s,
          grade: r.GradeName ? { id: s.gradeId, name: String(r.GradeName) } : null,
        };
      });
    });
  },

  async getSubjectsPaged(params: {
    search?: string;
    gradeId?: number | null;
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<PagedResult<HydratedSubject>> {
    const searchNorm = normalizeSearchText(params.search);
    const gradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;

    if (!isSqlConfigured()) {
      const all = await this.getAllSubjects();
      const filtered = all.filter((s) => {
        if (gradeId && s.gradeId !== gradeId) return false;
        if (searchNorm) {
          const hay = normalizeSearchText(`${s.name} ${s.grade?.name ?? ''}`);
          if (!hay.includes(searchNorm)) return false;
        }
        return true;
      });
      return sliceInMemoryPage(filtered, params.page, params.pageSize);
    }

    const pool = await getSqlPool();
    const conditions: string[] = [];
    const bindInputs = (req: sql.Request) => {
      if (gradeId) req.input('GradeId', sql.Int, gradeId);
      if (searchNorm) req.input('Q', sql.NVarChar(250), `%${searchNorm}%`);
      return req;
    };
    if (gradeId) conditions.push('s.GradeId = @GradeId');
    if (searchNorm) {
      conditions.push(`(${sqlNormalizeExpr('s.Name')} LIKE @Q OR ${sqlNormalizeExpr('ISNULL(g.Name, N\'\')')} LIKE @Q)`);
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await bindInputs(pool.request()).query(
      `SELECT COUNT(*) AS TotalCount FROM dbo.Subjects s LEFT JOIN dbo.Grades g ON s.GradeId = g.Id ${whereSql}`
    );
    const totalCount = Number(countRes.recordset[0]?.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const dataRes = await bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize)
      .query(`
        SELECT s.*, g.Name AS GradeName
        FROM dbo.Subjects s
        LEFT JOIN dbo.Grades g ON s.GradeId = g.Id
        ${whereSql}
        ORDER BY s.GradeId ASC, s.Id ASC
        OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
      `);

    const items = dataRes.recordset.map((r) => {
      const s = mapSubjectRow(r);
      return {
        ...s,
        grade: r.GradeName ? { id: s.gradeId, name: String(r.GradeName) } : null,
      };
    });
    return buildPagedResult(items, totalCount, safePage, params.pageSize);
  },

  async getSubjectsByGrade(gradeId: number | null): Promise<Subject[]> {
    if (!gradeId) return [];
    return appCache.getOrSet(CACHE_KEYS.subjectsByGrade(gradeId), CACHE_TTL.SUBJECTS, async () => {
      if (!isSqlConfigured()) {
        return store.subjects.filter((s) => s.gradeId === gradeId);
      }
      const pool = await getSqlPool();
      const res = await pool
        .request()
        .input('GradeId', sql.Int, gradeId)
        .query('SELECT * FROM dbo.Subjects WHERE GradeId = @GradeId ORDER BY Id');
      return res.recordset.map(mapSubjectRow);
    });
  },

  async getSubjectById(id: number): Promise<Subject | null> {
    if (!isSqlConfigured()) {
      return store.getSubject(id) ?? null;
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query('SELECT TOP 1 * FROM dbo.Subjects WHERE Id = @Id');
    return res.recordset[0] ? mapSubjectRow(res.recordset[0]) : null;
  },

  async findSubjectByGradeAndName(gradeId: number, name: string): Promise<Subject | null> {
    const trimmed = name.trim();
    if (!isSqlConfigured()) {
      return (
        store.subjects.find((x) => x.gradeId === gradeId && x.name.trim() === trimmed) ?? null
      );
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('GradeId', sql.Int, gradeId)
      .input('Name', sql.NVarChar(256), trimmed)
      .query(
        'SELECT TOP 1 * FROM dbo.Subjects WHERE GradeId = @GradeId AND LTRIM(RTRIM(Name)) = @Name'
      );
    return res.recordset[0] ? mapSubjectRow(res.recordset[0]) : null;
  },

  async createSubject(input: {
    name: string;
    gradeId: number;
    maxScore: number;
    minScore: number;
  }): Promise<void> {
    if (!isSqlConfigured()) {
      store.subjects.push({
        id: store.nextId('subject'),
        ...input,
      });
      appCache.invalidatePrefix('lookup:subjects:');
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return;
    }
    const pool = await getSqlPool();
    await pool
      .request()
      .input('Name', sql.NVarChar(256), input.name)
      .input('GradeId', sql.Int, input.gradeId)
      .input('MaxScore', sql.Int, input.maxScore)
      .input('MinScore', sql.Int, input.minScore)
      .query(`
        INSERT INTO dbo.Subjects (Name, GradeId, MaxScore, MinScore)
        VALUES (@Name, @GradeId, @MaxScore, @MinScore)
      `);
    appCache.invalidatePrefix('lookup:subjects:');
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
  },

  async deleteSubject(id: number): Promise<void> {
    if (!isSqlConfigured()) {
      const idx = store.subjects.findIndex((s) => s.id === id);
      if (idx !== -1) store.subjects.splice(idx, 1);
      appCache.invalidatePrefix('lookup:subjects:');
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return;
    }
    const pool = await getSqlPool();
    await pool.request().input('Id', sql.Int, id).query('DELETE FROM dbo.Subjects WHERE Id = @Id');
    appCache.invalidatePrefix('lookup:subjects:');
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
  },

  async getAllBooks(): Promise<HydratedBook[]> {
    if (!isSqlConfigured()) {
      return store.books.map((b) => store.hydrateBook(b));
    }
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT b.*, g.Name AS GradeName, s.Name AS SubjectName,
             s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore
      FROM dbo.Books b
      LEFT JOIN dbo.Grades g ON b.GradeId = g.Id
      LEFT JOIN dbo.Subjects s ON b.SubjectId = s.Id
      ORDER BY b.Id DESC
    `);
    return res.recordset.map(mapBookRow);
  },

  async getBooksPaged(params: {
    search?: string;
    gradeId?: number | null;
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<PagedResult<HydratedBook>> {
    const searchNorm = normalizeSearchText(params.search);
    const gradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;

    if (!isSqlConfigured()) {
      const all = store.books
        .slice()
        .sort((a, b) => b.id - a.id)
        .map((b) => store.hydrateBook(b))
        .filter((b) => {
          if (gradeId && b.gradeId !== gradeId) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(
              `${b.title} ${b.subject?.name ?? ''} ${b.grade?.name ?? ''}`
            );
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        });
      return sliceInMemoryPage(all, params.page, params.pageSize);
    }

    const pool = await getSqlPool();
    const conditions: string[] = [];
    const bindInputs = (req: sql.Request) => {
      if (gradeId) req.input('GradeId', sql.Int, gradeId);
      if (searchNorm) req.input('Q', sql.NVarChar(250), `%${searchNorm}%`);
      return req;
    };
    if (gradeId) conditions.push('b.GradeId = @GradeId');
    if (searchNorm) {
      conditions.push(
        `(${sqlNormalizeExpr('b.Title')} LIKE @Q OR ${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q)`
      );
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await bindInputs(pool.request()).query(`
      SELECT COUNT(*) AS TotalCount
      FROM dbo.Books b
      LEFT JOIN dbo.Subjects s ON b.SubjectId = s.Id
      ${whereSql}
    `);
    const totalCount = Number(countRes.recordset[0]?.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const res = await bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize)
      .query(`
        SELECT b.*, g.Name AS GradeName, s.Name AS SubjectName,
               s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore
        FROM dbo.Books b
        LEFT JOIN dbo.Grades g ON b.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON b.SubjectId = s.Id
        ${whereSql}
        ORDER BY b.Id DESC
        OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
      `);
    return buildPagedResult(res.recordset.map(mapBookRow), totalCount, safePage, params.pageSize);
  },

  async getBooksByGrade(gradeId: number | null): Promise<HydratedBook[]> {
    if (!gradeId) return [];
    if (!isSqlConfigured()) {
      return store.books
        .filter((b) => b.gradeId === gradeId)
        .map((b) => store.hydrateBook(b));
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('GradeId', sql.Int, gradeId)
      .query(`
        SELECT b.*, g.Name AS GradeName, s.Name AS SubjectName,
               s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore
        FROM dbo.Books b
        LEFT JOIN dbo.Grades g ON b.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON b.SubjectId = s.Id
        WHERE b.GradeId = @GradeId
        ORDER BY b.Id DESC
      `);
    return res.recordset.map(mapBookRow);
  },

  async getBookById(id: number): Promise<HydratedBook | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    if (!isSqlConfigured()) {
      const b = store.books.find((x) => x.id === id);
      return b ? store.hydrateBook(b) : null;
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query(`
        SELECT TOP 1 b.Id, b.Title, b.FilePath, b.SubjectId, b.GradeId,
               g.Name AS GradeName,
               s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore
        FROM dbo.Books b
        LEFT JOIN dbo.Grades g ON b.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON b.SubjectId = s.Id
        WHERE b.Id = @Id
      `);
    return res.recordset[0] ? mapBookRow(res.recordset[0]) : null;
  },

  async createBook(input: {
    title: string;
    filePath: string;
    subjectId: number;
    gradeId: number;
  }): Promise<void> {
    if (!isSqlConfigured()) {
      store.books.push({
        id: store.nextId('book'),
        ...input,
      });
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return;
    }
    const pool = await getSqlPool();
    await pool
      .request()
      .input('Title', sql.NVarChar(256), input.title)
      .input('FilePath', sql.NVarChar(sql.MAX), input.filePath)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('GradeId', sql.Int, input.gradeId)
      .query(`
        INSERT INTO dbo.Books (Title, FilePath, SubjectId, GradeId)
        VALUES (@Title, @FilePath, @SubjectId, @GradeId)
      `);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
  },

  async deleteBook(id: number): Promise<void> {
    if (!isSqlConfigured()) {
      const idx = store.books.findIndex((b) => b.id === id);
      if (idx !== -1) store.books.splice(idx, 1);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return;
    }
    const pool = await getSqlPool();
    await pool.request().input('Id', sql.Int, id).query('DELETE FROM dbo.Books WHERE Id = @Id');
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
  },

  async getSchedulesByGrade(gradeId: number | null): Promise<HydratedSchedule[]> {
    if (!gradeId) return [];
    const lectureEntries = await this.getLectureScheduleEntries({
      gradeId,
      publishState: 'Published',
    });
    if (lectureEntries.length === 0) return [];

    const latestYear = Math.max(...lectureEntries.map((e) => e.academicYear));
    const forLatestYear = lectureEntries.filter((e) => e.academicYear === latestYear);
    const dayOrder = new Map<string, number>(ARABIC_WEEK_DAYS.map((d, i) => [d, i]));
    forLatestYear.sort(
      (a, b) =>
        (dayOrder.get(a.dayOfWeek) ?? 99) - (dayOrder.get(b.dayOfWeek) ?? 99) ||
        a.startTime.localeCompare(b.startTime)
    );
    return forLatestYear.map((e) => ({
      id: e.id,
      day: e.dayOfWeek,
      time: e.timeDisplay,
      subjectId: e.subjectId,
      gradeId: e.gradeId,
      grade: { id: e.gradeId, name: e.gradeName },
      subject: {
        id: e.subjectId,
        name: e.subjectName,
        maxScore: 100,
        minScore: 50,
        gradeId: e.gradeId,
      },
      doctorName: e.doctorName,
      room: e.room,
      academicYear: e.academicYear,
      academicYearLabel: e.academicYearLabel,
      status: e.status,
      cancelReason: e.cancelReason,
      notes: e.notes,
    }));
  },

  async getAllStudentGrades(): Promise<HydratedGradeRecord[]> {
    if (!isSqlConfigured()) {
      return store.studentSubjectGrades.map((g) => store.hydrateGradeRecord(g));
    }
    await ensureUserProfileSchema();
    await ensureAcademicYearReconciled();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const roundCol = caps.hasRound ? 'ssg.Round' : '1 AS Round';
    const pubCol = caps.hasIsPublished ? 'ssg.IsPublished' : 'CAST(1 AS BIT) AS IsPublished';

    const res = await pool.request().query(`
      SELECT ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.Year,
             ${roundCol}, ${pubCol},
             u.Code AS StudentCode, u.FullName AS StudentFullName,
             u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
             u.ProfilePicture AS StudentProfilePicture,
             s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore, s.GradeId AS SubjectGradeId,
             g.Name AS GradeName
      FROM dbo.StudentSubjectGrades ssg
      LEFT JOIN dbo.Users u ON ssg.StudentId = u.Id
      LEFT JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
      LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
      ORDER BY ssg.Id DESC
    `);
    return res.recordset.map(mapGradeRecordRow);
  },

  async getStudentGradesByStudentId(studentId: number): Promise<HydratedGradeRecord[]> {
    if (!isSqlConfigured()) {
      return store.studentSubjectGrades
        .filter((g) => g.studentId === studentId)
        .map((g) => ({
          ...store.hydrateGradeRecord(g),
          year: normalizeStoredAcademicYear(g.year),
        }));
    }
    await ensureUserProfileSchema();
    await ensureAcademicYearReconciled();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const roundCol = caps.hasRound ? 'ssg.Round' : '1 AS Round';
    const pubCol = caps.hasIsPublished ? 'ssg.IsPublished' : 'CAST(1 AS BIT) AS IsPublished';

    const res = await pool
      .request()
      .input('StudentId', sql.Int, studentId)
      .query(`
        SELECT ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.Year,
               ${roundCol}, ${pubCol},
               u.Code AS StudentCode, u.FullName AS StudentFullName,
               u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
               u.ProfilePicture AS StudentProfilePicture,
               s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore, s.GradeId AS SubjectGradeId,
               g.Name AS GradeName
        FROM dbo.StudentSubjectGrades ssg
        LEFT JOIN dbo.Users u ON ssg.StudentId = u.Id
        LEFT JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
        LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
        WHERE ssg.StudentId = @StudentId
        ORDER BY ssg.Id
      `);
    return res.recordset.map(mapGradeRecordRow);
  },

  async getStudentGradesPaged(params: {
    search?: string;
    studentId?: number | null;
    gradeId?: number | null;
    subjectId?: number | null;
    year?: number | null;
    round?: number | null;
    published?: 'all' | 'published' | 'pending';
    scoreBand?: 'all' | 'passed' | 'failed';
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<{
    paged: PagedResult<HydratedGradeRecord>;
    kpis: {
      totalCount: number;
      passedCount: number;
      failedCount: number;
      pendingR2Count: number;
      avgPercent: number;
    };
  }> {
    const searchNorm = normalizeSearchText(params.search);
    const studentId = params.studentId && params.studentId > 0 ? params.studentId : null;
    const gradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;
    const subjectId = params.subjectId && params.subjectId > 0 ? params.subjectId : null;
    const year =
      params.year !== undefined && params.year !== null && Number.isInteger(params.year) && params.year >= 0
        ? params.year
        : null;
    const round = params.round === 1 || params.round === 2 ? params.round : null;
    const published = params.published ?? 'all';
    const scoreBand = params.scoreBand ?? 'all';

    if (!isSqlConfigured()) {
      const allHydrated = store.studentSubjectGrades
        .slice()
        .sort((a, b) => b.id - a.id)
        .map((g) => store.hydrateGradeRecord(g))
        .filter((g) => {
          if (studentId && g.studentId !== studentId) return false;
          if (gradeId && g.gradeId !== gradeId) return false;
          if (subjectId && g.subjectId !== subjectId) return false;
          if (year !== null && g.year !== year) return false;
          if (round && g.round !== round) return false;
          if (published === 'published' && !g.isPublished) return false;
          if (published === 'pending' && g.isPublished) return false;
          const minS = g.subject?.minScore ?? 50;
          if (scoreBand === 'passed' && g.score < minS) return false;
          if (scoreBand === 'failed' && g.score >= minS) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(
              `${g.student?.fullName ?? ''} ${g.student?.code ?? ''} ${g.subject?.name ?? ''} ${g.grade?.name ?? ''}`
            );
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        });

      let passedCount = 0;
      let failedCount = 0;
      let pendingR2Count = 0;
      let pctSum = 0;
      for (const g of allHydrated) {
        const minS = g.subject?.minScore ?? 50;
        const maxS = g.subject?.maxScore ?? 100;
        if (g.score >= minS) passedCount++;
        else failedCount++;
        if (g.round === 2 && !g.isPublished) pendingR2Count++;
        pctSum += maxS > 0 ? (g.score / maxS) * 100 : 0;
      }

      return {
        paged: sliceInMemoryPage(allHydrated, params.page, params.pageSize),
        kpis: {
          totalCount: allHydrated.length,
          passedCount,
          failedCount,
          pendingR2Count,
          avgPercent: allHydrated.length > 0 ? Math.round(pctSum / allHydrated.length) : 0,
        },
      };
    }

    await ensureUserProfileSchema();
    await ensureAcademicYearReconciled();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();

    const conditions: string[] = [];
    const bindInputs = (req: sql.Request) => {
      if (studentId) req.input('StudentId', sql.Int, studentId);
      if (gradeId) req.input('GradeId', sql.Int, gradeId);
      if (subjectId) req.input('SubjectId', sql.Int, subjectId);
      if (year !== null) req.input('Year', sql.Int, year);
      if (round && caps.hasRound) req.input('Round', sql.Int, round);
      if (searchNorm) req.input('Q', sql.NVarChar(250), `%${searchNorm}%`);
      return req;
    };

    if (studentId) conditions.push('ssg.StudentId = @StudentId');
    if (gradeId) conditions.push('ssg.GradeId = @GradeId');
    if (subjectId) conditions.push('ssg.SubjectId = @SubjectId');
    if (year !== null) {
      conditions.push('CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END = @Year');
    }
    if (round) {
      if (caps.hasRound) conditions.push('ssg.[Round] = @Round');
      else if (round === 2) conditions.push('1 = 0');
    }
    if (published === 'published' && caps.hasIsPublished) conditions.push('ssg.IsPublished = 1');
    if (published === 'pending') {
      if (caps.hasIsPublished) conditions.push('ssg.IsPublished = 0');
      else conditions.push('1 = 0');
    }
    if (scoreBand === 'passed') conditions.push('ssg.Score >= ISNULL(s.MinScore, 50)');
    if (scoreBand === 'failed') conditions.push('ssg.Score < ISNULL(s.MinScore, 50)');
    if (searchNorm) {
      conditions.push(
        `(${sqlNormalizeExpr("ISNULL(u.FullName, N'')")} LIKE @Q OR LOWER(ISNULL(u.Code, N'')) LIKE @Q OR ${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q)`
      );
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const fromJoinSql = `
      FROM dbo.StudentSubjectGrades ssg
      LEFT JOIN dbo.Users u ON ssg.StudentId = u.Id
      LEFT JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
      LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
      ${whereSql}
    `;

    const pendingExpr =
      caps.hasRound && caps.hasIsPublished
        ? 'SUM(CASE WHEN ssg.[Round] = 2 AND ssg.IsPublished = 0 THEN 1 ELSE 0 END)'
        : '0';

    const kpiRes = await bindInputs(pool.request()).query(`
      SELECT
        COUNT(*) AS TotalCount,
        SUM(CASE WHEN ssg.Score >= ISNULL(s.MinScore, 50) THEN 1 ELSE 0 END) AS PassedCount,
        SUM(CASE WHEN ssg.Score < ISNULL(s.MinScore, 50) THEN 1 ELSE 0 END) AS FailedCount,
        ${pendingExpr} AS PendingR2Count,
        AVG(CASE WHEN ISNULL(s.MaxScore, 100) > 0 THEN (CAST(ssg.Score AS FLOAT) / ISNULL(s.MaxScore, 100)) * 100.0 ELSE 0 END) AS AvgPct
      ${fromJoinSql}
    `);

    const kRow = kpiRes.recordset[0] || {};
    const totalCount = Number(kRow.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const roundSelect = caps.hasRound ? 'ssg.[Round] AS [Round]' : '1 AS [Round]';
    const pubSelect = caps.hasIsPublished ? 'ssg.IsPublished AS IsPublished' : 'CAST(1 AS BIT) AS IsPublished';

    const dataRes = await bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize)
      .query(`
        SELECT ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.[Year],
               ${roundSelect}, ${pubSelect},
               u.Code AS StudentCode, u.FullName AS StudentFullName,
               u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
               u.ProfilePicture AS StudentProfilePicture,
               s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore, s.GradeId AS SubjectGradeId,
               g.Name AS GradeName
        ${fromJoinSql}
        ORDER BY ssg.Id DESC
        OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
      `);

    return {
      paged: buildPagedResult(
        dataRes.recordset.map(mapGradeRecordRow),
        totalCount,
        safePage,
        params.pageSize
      ),
      kpis: {
        totalCount,
        passedCount: Number(kRow.PassedCount ?? 0),
        failedCount: Number(kRow.FailedCount ?? 0),
        pendingR2Count: Number(kRow.PendingR2Count ?? 0),
        avgPercent: Math.round(Number(kRow.AvgPct ?? 0)),
      },
    };
  },

  async getStudentGradesForExport(params: {
    search?: string;
    studentId?: number | null;
    gradeId?: number | null;
    subjectId?: number | null;
    year?: number | null;
    round?: number | null;
    published?: 'all' | 'published' | 'pending';
    scoreBand?: 'all' | 'passed' | 'failed';
  }): Promise<HydratedGradeRecord[]> {
    const searchNorm = normalizeSearchText(params.search);
    const studentId = params.studentId && params.studentId > 0 ? params.studentId : null;
    const gradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;
    const subjectId = params.subjectId && params.subjectId > 0 ? params.subjectId : null;
    const year =
      params.year !== undefined && params.year !== null && Number.isInteger(params.year) && params.year >= 0
        ? params.year
        : null;
    const round = params.round === 1 || params.round === 2 ? params.round : null;
    const published = params.published ?? 'all';
    const scoreBand = params.scoreBand ?? 'all';

    if (!isSqlConfigured()) {
      return store.studentSubjectGrades
        .map((g) => store.hydrateGradeRecord(g))
        .filter((g) => {
          if (studentId && g.studentId !== studentId) return false;
          if (gradeId && g.gradeId !== gradeId) return false;
          if (subjectId && g.subjectId !== subjectId) return false;
          if (year !== null && g.year !== year) return false;
          if (round && g.round !== round) return false;
          if (published === 'published' && !g.isPublished) return false;
          if (published === 'pending' && g.isPublished) return false;
          const minS = g.subject?.minScore ?? 50;
          if (scoreBand === 'passed' && g.score < minS) return false;
          if (scoreBand === 'failed' && g.score >= minS) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(
              `${g.student?.fullName ?? ''} ${g.student?.code ?? ''} ${g.subject?.name ?? ''} ${g.grade?.name ?? ''}`
            );
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        })
        .sort((a, b) => {
          if (b.year !== a.year) return b.year - a.year;
          if (a.gradeId !== b.gradeId) return a.gradeId - b.gradeId;
          const nameCmp = (a.student?.fullName ?? '').localeCompare(b.student?.fullName ?? '', 'ar');
          if (nameCmp !== 0) return nameCmp;
          if (a.round !== b.round) return a.round - b.round;
          return (a.subject?.name ?? '').localeCompare(b.subject?.name ?? '', 'ar');
        });
    }

    await ensureUserProfileSchema();
    await ensureAcademicYearReconciled();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const conditions: string[] = [];
    const req = pool.request();

    if (studentId) {
      req.input('StudentId', sql.Int, studentId);
      conditions.push('ssg.StudentId = @StudentId');
    }
    if (gradeId) {
      req.input('GradeId', sql.Int, gradeId);
      conditions.push('ssg.GradeId = @GradeId');
    }
    if (subjectId) {
      req.input('SubjectId', sql.Int, subjectId);
      conditions.push('ssg.SubjectId = @SubjectId');
    }
    if (year !== null) {
      req.input('Year', sql.Int, year);
      conditions.push('CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END = @Year');
    }
    if (round) {
      if (caps.hasRound) {
        req.input('Round', sql.Int, round);
        conditions.push('ssg.[Round] = @Round');
      } else if (round === 2) {
        conditions.push('1 = 0');
      }
    }
    if (published === 'published' && caps.hasIsPublished) conditions.push('ssg.IsPublished = 1');
    if (published === 'pending') {
      if (caps.hasIsPublished) conditions.push('ssg.IsPublished = 0');
      else conditions.push('1 = 0');
    }
    if (scoreBand === 'passed') conditions.push('ssg.Score >= ISNULL(s.MinScore, 50)');
    if (scoreBand === 'failed') conditions.push('ssg.Score < ISNULL(s.MinScore, 50)');
    if (searchNorm) {
      req.input('Q', sql.NVarChar(250), `%${searchNorm}%`);
      conditions.push(
        `(${sqlNormalizeExpr("ISNULL(u.FullName, N'')")} LIKE @Q OR LOWER(ISNULL(u.Code, N'')) LIKE @Q OR ${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q)`
      );
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const roundSelect = caps.hasRound ? 'ssg.[Round] AS [Round]' : '1 AS [Round]';
    const pubSelect = caps.hasIsPublished ? 'ssg.IsPublished AS IsPublished' : 'CAST(1 AS BIT) AS IsPublished';
    const roundOrder = caps.hasRound ? 'ssg.[Round] ASC,' : '';

    const res = await req.query(`
      SELECT ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.[Year],
             ${roundSelect}, ${pubSelect},
             u.Code AS StudentCode, u.FullName AS StudentFullName,
             u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
             u.ProfilePicture AS StudentProfilePicture,
             s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore, s.GradeId AS SubjectGradeId,
             g.Name AS GradeName
      FROM dbo.StudentSubjectGrades ssg
      LEFT JOIN dbo.Users u ON ssg.StudentId = u.Id
      LEFT JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
      LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
      ${whereSql}
      ORDER BY ssg.[Year] DESC, ssg.GradeId ASC, u.FullName ASC, ${roundOrder} s.Name ASC
    `);
    return res.recordset.map(mapGradeRecordRow);
  },

  async getStudentGradesByStudentIds(
    studentIds: number[],
    year?: number | null
  ): Promise<HydratedGradeRecord[]> {
    const cleanIds = Array.from(new Set(studentIds.filter((x) => Number.isInteger(x) && x > 0)));
    if (cleanIds.length === 0) return [];
    const hasYearFilter = year !== undefined && year !== null && Number.isInteger(year) && year >= 0;
    if (!isSqlConfigured()) {
      const idSet = new Set(cleanIds);
      return store.studentSubjectGrades
        .filter((g) => idSet.has(g.studentId) && (!hasYearFilter || g.year === year))
        .map((g) => store.hydrateGradeRecord(g));
    }
    await ensureUserProfileSchema();
    await ensureAcademicYearReconciled();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const roundCol = caps.hasRound ? 'ssg.[Round]' : '1 AS [Round]';
    const pubCol = caps.hasIsPublished ? 'ssg.IsPublished' : 'CAST(1 AS BIT) AS IsPublished';

    const req = pool.request();
    const placeholders = cleanIds.map((id, idx) => {
      const p = `sid${idx}`;
      req.input(p, sql.Int, id);
      return `@${p}`;
    });
    let yearClause = '';
    if (hasYearFilter) {
      req.input('Year', sql.Int, year);
      yearClause = 'AND CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END = @Year';
    }
    const res = await req.query(`
      SELECT ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.[Year],
             ${roundCol}, ${pubCol},
             u.Code AS StudentCode, u.FullName AS StudentFullName,
             u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
             u.ProfilePicture AS StudentProfilePicture,
             s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore, s.GradeId AS SubjectGradeId,
             g.Name AS GradeName
      FROM dbo.StudentSubjectGrades ssg
      LEFT JOIN dbo.Users u ON ssg.StudentId = u.Id
      LEFT JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
      LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
      WHERE ssg.StudentId IN (${placeholders.join(', ')}) ${yearClause}
      ORDER BY ssg.Id DESC
    `);
    return res.recordset.map(mapGradeRecordRow);
  },

  async getStudentGradeById(id: number): Promise<StudentSubjectGrade | null> {
    if (!isSqlConfigured()) {
      return store.studentSubjectGrades.find((g) => g.id === id) ?? null;
    }
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const roundCol = caps.hasRound ? 'Round' : '1 AS Round';
    const pubCol = caps.hasIsPublished ? 'IsPublished' : 'CAST(1 AS BIT) AS IsPublished';
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query(
        `SELECT Id, StudentId, SubjectId, GradeId, Score, Year, ${roundCol}, ${pubCol} FROM dbo.StudentSubjectGrades WHERE Id = @Id`
      );
    const r = res.recordset[0];
    if (!r) return null;
    return {
      id: Number(r.Id),
      studentId: Number(r.StudentId),
      subjectId: Number(r.SubjectId),
      gradeId: Number(r.GradeId),
      score: Number(r.Score),
      round: Number(r.Round ?? 1),
      year: normalizeStoredAcademicYear(r.Year),
      isPublished: Boolean(r.IsPublished ?? true),
    };
  },

  async createStudentGrade(
    input: {
      studentId: number;
      subjectId: number;
      gradeId: number;
      score: number;
      round: number;
      year: number;
      isPublished: boolean;
    },
    actor?: { userId?: number | null; name?: string }
  ): Promise<void> {
    const todayIso = new Date().toISOString().slice(0, 10);
    const actorUserId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';

    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      const newGradeId = store.nextId('gradeRecord');
      store.studentSubjectGrades.push({
        id: newGradeId,
        ...input,
      });
      const sub = store.getSubject(input.subjectId);
      const nextNum =
        store.studentSubjectAttempts
          .filter((a) => a.studentId === input.studentId && a.subjectId === input.subjectId)
          .reduce((m, a) => Math.max(m, a.attemptNumber), 0) + 1;
      store.studentSubjectAttempts.push({
        id: store.nextId('subjectAttempt'),
        studentId: input.studentId,
        subjectId: input.subjectId,
        originalGradeId: input.gradeId,
        academicYear: input.year,
        examRound: (input.round === 2 ? 2 : input.round === 3 ? 3 : 1) as ExamRoundType,
        attemptNumber: nextNum,
        score: input.score,
        maxScoreAtAttempt: sub?.maxScore ?? 100,
        minScoreAtAttempt: sub?.minScore ?? 50,
        attemptDate: todayIso,
        isPublished: input.isPublished,
        sourceGradeRecordId: newGradeId,
        createdByUserId: actorUserId,
        createdByName: actorName,
        createdAt: new Date().toISOString(),
        updatedByUserId: null,
        updatedByName: null,
        updatedAt: null,
      });
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return;
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const req = pool
      .request()
      .input('StudentId', sql.Int, input.studentId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('GradeId', sql.Int, input.gradeId)
      .input('Score', sql.Float, input.score)
      .input('Year', sql.Int, input.year);

    let insertedGradeId: number | null = null;
    if (caps.hasRound && caps.hasIsPublished) {
      req
        .input('Round', sql.Int, input.round)
        .input('IsPublished', sql.Bit, input.isPublished);
      const ins = await req.query(`
        INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, Year, Round, IsPublished)
        OUTPUT INSERTED.Id AS NewId
        VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year, @Round, @IsPublished)
      `);
      insertedGradeId = Number(ins.recordset[0]?.NewId ?? 0) || null;
    } else {
      const ins = await req.query(`
        INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, Year)
        OUTPUT INSERTED.Id AS NewId
        VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year)
      `);
      insertedGradeId = Number(ins.recordset[0]?.NewId ?? 0) || null;
    }

    const sub = await this.getSubjectById(input.subjectId);
    await pool
      .request()
      .input('StudentId', sql.Int, input.studentId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('OriginalGradeId', sql.Int, input.gradeId)
      .input('AcademicYear', sql.Int, input.year)
      .input('ExamRound', sql.Int, input.round === 2 ? 2 : input.round === 3 ? 3 : 1)
      .input('Score', sql.Float, input.score)
      .input('MaxScore', sql.Float, sub?.maxScore ?? 100)
      .input('MinScore', sql.Float, sub?.minScore ?? 50)
      .input('AttemptDate', sql.NVarChar(30), todayIso)
      .input('IsPublished', sql.Bit, input.isPublished)
      .input('SourceGradeRecordId', sql.Int, insertedGradeId)
      .input('CreatedByUserId', sql.Int, actorUserId)
      .input('CreatedByName', sql.NVarChar(200), actorName)
      .query(`
        DECLARE @NextAttempt INT = (
          SELECT ISNULL(MAX(AttemptNumber), 0) + 1
          FROM dbo.StudentSubjectAttempts
          WHERE StudentId = @StudentId AND SubjectId = @SubjectId
        );
        INSERT INTO dbo.StudentSubjectAttempts (
          StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
          Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
          SourceGradeRecordId, CreatedByUserId, CreatedByName
        )
        VALUES (
          @StudentId, @SubjectId, @OriginalGradeId, @AcademicYear, @ExamRound, @NextAttempt,
          @Score, @MaxScore, @MinScore, @AttemptDate, @IsPublished,
          @SourceGradeRecordId, @CreatedByUserId, @CreatedByName
        );
      `);

    appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
  },

  async getDistinctGradeYears(): Promise<number[]> {
    return appCache.getOrSet(CACHE_KEYS.GRADE_YEARS, CACHE_TTL.GRADE_YEARS, async () => {
      if (!isSqlConfigured()) {
        const set = new Set<number>(
          store.studentSubjectGrades.map((g) => normalizeStoredAcademicYear(g.year))
        );
        return Array.from(set).sort((a, b) => b - a);
      }
      await ensureAcademicYearReconciled();
      const pool = await getSqlPool();
      const res = await pool
        .request()
        .query(`
          SELECT DISTINCT CASE WHEN ISNULL([Year], 0) = 0 THEN 2025 ELSE [Year] END AS [Year]
          FROM dbo.StudentSubjectGrades
          ORDER BY [Year] DESC
        `);
      return res.recordset.map((r) => normalizeStoredAcademicYear(r.Year));
    });
  },

  async updateStudentGrade(
    id: number,
    input: {
      studentId: number;
      subjectId: number;
      gradeId: number;
      score: number;
      round: number;
      year: number;
      isPublished: boolean;
    },
    actor?: { userId?: number | null; name?: string }
  ): Promise<boolean> {
    const actorUserId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const nowIso = new Date().toISOString();
    const todayIso = nowIso.slice(0, 10);

    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      const grade = store.studentSubjectGrades.find((g) => g.id === id);
      if (!grade) return false;
      grade.studentId = input.studentId;
      grade.subjectId = input.subjectId;
      grade.gradeId = input.gradeId;
      grade.score = input.score;
      grade.round = input.round;
      grade.year = input.year;
      grade.isPublished = input.isPublished;

      const linkedAttempt = store.studentSubjectAttempts.find((a) => a.sourceGradeRecordId === id);
      if (linkedAttempt) {
        if (!linkedAttempt.isPublished) {
          linkedAttempt.studentId = input.studentId;
          linkedAttempt.subjectId = input.subjectId;
          linkedAttempt.originalGradeId = input.gradeId;
          linkedAttempt.score = input.score;
          linkedAttempt.examRound = (input.round === 2 ? 2 : input.round === 3 ? 3 : 1) as ExamRoundType;
          linkedAttempt.academicYear = input.year;
          linkedAttempt.isPublished = input.isPublished;
          linkedAttempt.updatedByUserId = actorUserId;
          linkedAttempt.updatedByName = actorName;
          linkedAttempt.updatedAt = nowIso;
        } else if (linkedAttempt.score !== input.score) {
          // Never overwrite a previously published historical attempt score — preserve it & append a new attempt
          const sub = store.getSubject(input.subjectId);
          const nextNum =
            store.studentSubjectAttempts
              .filter((a) => a.studentId === input.studentId && a.subjectId === input.subjectId)
              .reduce((m, a) => Math.max(m, a.attemptNumber), 0) + 1;
          store.studentSubjectAttempts.push({
            id: store.nextId('subjectAttempt'),
            studentId: input.studentId,
            subjectId: input.subjectId,
            originalGradeId: input.gradeId,
            academicYear: input.year,
            examRound: (input.round === 2 ? 2 : input.round === 3 ? 3 : 1) as ExamRoundType,
            attemptNumber: nextNum,
            score: input.score,
            maxScoreAtAttempt: sub?.maxScore ?? 100,
            minScoreAtAttempt: sub?.minScore ?? 50,
            attemptDate: todayIso,
            isPublished: input.isPublished,
            sourceGradeRecordId: null,
            createdByUserId: actorUserId,
            createdByName: actorName,
            createdAt: nowIso,
            updatedByUserId: null,
            updatedByName: null,
            updatedAt: null,
          });
        }
      }

      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const req = pool
      .request()
      .input('Id', sql.Int, id)
      .input('StudentId', sql.Int, input.studentId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('GradeId', sql.Int, input.gradeId)
      .input('Score', sql.Float, input.score)
      .input('Year', sql.Int, input.year);

    let updated = false;
    if (caps.hasRound && caps.hasIsPublished) {
      req.input('Round', sql.Int, input.round).input('IsPublished', sql.Bit, input.isPublished);
      const res = await req.query(`
        UPDATE dbo.StudentSubjectGrades
        SET StudentId = @StudentId,
            SubjectId = @SubjectId,
            GradeId = @GradeId,
            Score = @Score,
            [Year] = @Year,
            [Round] = @Round,
            IsPublished = @IsPublished
        WHERE Id = @Id
      `);
      updated = (res.rowsAffected[0] ?? 0) > 0;
    } else {
      const res = await req.query(`
        UPDATE dbo.StudentSubjectGrades
        SET StudentId = @StudentId, SubjectId = @SubjectId, GradeId = @GradeId, Score = @Score, [Year] = @Year
        WHERE Id = @Id
      `);
      updated = (res.rowsAffected[0] ?? 0) > 0;
    }

    if (updated) {
      const existingAtt = await pool
        .request()
        .input('SourceId', sql.Int, id)
        .query(`
          SELECT TOP 1 Id, Score, IsPublished
          FROM dbo.StudentSubjectAttempts
          WHERE SourceGradeRecordId = @SourceId
        `);
      const att = existingAtt.recordset[0];
      if (att && !Boolean(att.IsPublished)) {
        await pool
          .request()
          .input('AttId', sql.Int, Number(att.Id))
          .input('Score', sql.Float, input.score)
          .input('AcademicYear', sql.Int, input.year)
          .input('ExamRound', sql.Int, input.round === 2 ? 2 : input.round === 3 ? 3 : 1)
          .input('IsPublished', sql.Bit, input.isPublished)
          .input('UpdatedByUserId', sql.Int, actorUserId)
          .input('UpdatedByName', sql.NVarChar(200), actorName)
          .query(`
            UPDATE dbo.StudentSubjectAttempts
            SET Score = @Score,
                AcademicYear = @AcademicYear,
                ExamRound = @ExamRound,
                IsPublished = @IsPublished,
                UpdatedByUserId = @UpdatedByUserId,
                UpdatedByName = @UpdatedByName,
                UpdatedAtUtc = SYSUTCDATETIME()
            WHERE Id = @AttId AND IsPublished = 0
          `);
      } else if (att && Boolean(att.IsPublished) && Number(att.Score) !== input.score) {
        const sub = await this.getSubjectById(input.subjectId);
        await pool
          .request()
          .input('StudentId', sql.Int, input.studentId)
          .input('SubjectId', sql.Int, input.subjectId)
          .input('OriginalGradeId', sql.Int, input.gradeId)
          .input('AcademicYear', sql.Int, input.year)
          .input('ExamRound', sql.Int, input.round === 2 ? 2 : input.round === 3 ? 3 : 1)
          .input('Score', sql.Float, input.score)
          .input('MaxScore', sql.Float, sub?.maxScore ?? 100)
          .input('MinScore', sql.Float, sub?.minScore ?? 50)
          .input('AttemptDate', sql.NVarChar(30), todayIso)
          .input('IsPublished', sql.Bit, input.isPublished)
          .input('CreatedByUserId', sql.Int, actorUserId)
          .input('CreatedByName', sql.NVarChar(200), actorName)
          .query(`
            DECLARE @NextAttempt INT = (
              SELECT ISNULL(MAX(AttemptNumber), 0) + 1
              FROM dbo.StudentSubjectAttempts
              WHERE StudentId = @StudentId AND SubjectId = @SubjectId
            );
            INSERT INTO dbo.StudentSubjectAttempts (
              StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
              Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
              SourceGradeRecordId, CreatedByUserId, CreatedByName
            )
            VALUES (
              @StudentId, @SubjectId, @OriginalGradeId, @AcademicYear, @ExamRound, @NextAttempt,
              @Score, @MaxScore, @MinScore, @AttemptDate, @IsPublished,
              NULL, @CreatedByUserId, @CreatedByName
            );
          `);
      }
    }

    appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return updated;
  },

  async publishStudentGrade(id: number): Promise<boolean> {
    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      const grade = store.studentSubjectGrades.find((g) => g.id === id);
      if (!grade) return false;
      grade.isPublished = true;
      for (const a of store.studentSubjectAttempts) {
        if (a.sourceGradeRecordId === id) {
          a.isPublished = true;
          a.updatedAt = new Date().toISOString();
        }
      }
      return true;
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    if (!caps.hasIsPublished) {
      const check = await pool
        .request()
        .input('Id', sql.Int, id)
        .query('SELECT Id FROM dbo.StudentSubjectGrades WHERE Id = @Id');
      return check.recordset.length > 0;
    }

    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query(`
        UPDATE dbo.StudentSubjectGrades SET IsPublished = 1 WHERE Id = @Id;
        UPDATE dbo.StudentSubjectAttempts SET IsPublished = 1, UpdatedAtUtc = SYSUTCDATETIME() WHERE SourceGradeRecordId = @Id;
      `);
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async publishRoundTwoBulk(params: { gradeId: number; year: number }): Promise<number> {
    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      let count = 0;
      for (const g of store.studentSubjectGrades) {
        if (
          g.round === 2 &&
          g.gradeId === params.gradeId &&
          g.year === params.year &&
          !g.isPublished
        ) {
          g.isPublished = true;
          count++;
        }
      }
      for (const a of store.studentSubjectAttempts) {
        if (
          a.examRound === 2 &&
          a.originalGradeId === params.gradeId &&
          a.academicYear === params.year &&
          !a.isPublished
        ) {
          a.isPublished = true;
          a.updatedAt = new Date().toISOString();
        }
      }
      return count;
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    if (!caps.hasRound || !caps.hasIsPublished) return 0;

    const res = await pool
      .request()
      .input('GradeId', sql.Int, params.gradeId)
      .input('Year', sql.Int, params.year)
      .query(`
        UPDATE dbo.StudentSubjectGrades
        SET IsPublished = 1
        WHERE [Round] = 2 AND GradeId = @GradeId AND [Year] = @Year AND IsPublished = 0;

        UPDATE dbo.StudentSubjectAttempts
        SET IsPublished = 1, UpdatedAtUtc = SYSUTCDATETIME()
        WHERE ExamRound = 2 AND OriginalGradeId = @GradeId AND AcademicYear = @Year AND IsPublished = 0;
      `);
    return res.rowsAffected[0] ?? 0;
  },

  async deleteStudentGrade(id: number): Promise<boolean> {
    if (!isSqlConfigured()) {
      const idx = store.studentSubjectGrades.findIndex((g) => g.id === id);
      if (idx === -1) return false;
      for (const a of store.studentSubjectAttempts) {
        if (a.sourceGradeRecordId === id) {
          a.sourceGradeRecordId = null;
        }
      }
      store.studentSubjectGrades.splice(idx, 1);
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    await pool
      .request()
      .input('Id', sql.Int, id)
      .query('UPDATE dbo.StudentSubjectAttempts SET SourceGradeRecordId = NULL WHERE SourceGradeRecordId = @Id');
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query('DELETE FROM dbo.StudentSubjectGrades WHERE Id = @Id');
    appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async findExistingGradeRecord(params: {
    studentId: number;
    subjectId: number;
    gradeId: number;
    year: number;
    round: number;
    excludeId?: number;
  }): Promise<StudentSubjectGrade | null> {
    if (!isSqlConfigured()) {
      return (
        store.studentSubjectGrades.find(
          (x) =>
            x.id !== (params.excludeId ?? -1) &&
            x.studentId === params.studentId &&
            x.subjectId === params.subjectId &&
            x.gradeId === params.gradeId &&
            x.year === params.year &&
            x.round === params.round
        ) ?? null
      );
    }

    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const req = pool
      .request()
      .input('StudentId', sql.Int, params.studentId)
      .input('SubjectId', sql.Int, params.subjectId)
      .input('GradeId', sql.Int, params.gradeId)
      .input('Year', sql.Int, params.year)
      .input('ExcludeId', sql.Int, params.excludeId ?? -1);

    if (caps.hasRound) {
      req.input('Round', sql.Int, params.round);
      const pubCol = caps.hasIsPublished ? 'IsPublished' : 'CAST(1 AS BIT) AS IsPublished';
      const res = await req.query(`
        SELECT TOP 1 Id, StudentId, SubjectId, GradeId, Score, [Year], [Round], ${pubCol}
        FROM dbo.StudentSubjectGrades
        WHERE StudentId = @StudentId AND SubjectId = @SubjectId
          AND GradeId = @GradeId AND [Year] = @Year AND [Round] = @Round
          AND Id <> @ExcludeId
      `);
      const r = res.recordset[0];
      if (!r) return null;
      return {
        id: Number(r.Id),
        studentId: Number(r.StudentId),
        subjectId: Number(r.SubjectId),
        gradeId: Number(r.GradeId),
        score: Number(r.Score),
        round: Number(r.Round ?? 1),
        year: Number(r.Year ?? 0),
        isPublished: Boolean(r.IsPublished ?? true),
      };
    }

    const res = await req.query(`
      SELECT TOP 1 Id, StudentId, SubjectId, GradeId, Score, [Year]
      FROM dbo.StudentSubjectGrades
      WHERE StudentId = @StudentId AND SubjectId = @SubjectId
        AND GradeId = @GradeId AND [Year] = @Year
        AND Id <> @ExcludeId
    `);
    const r = res.recordset[0];
    if (!r) return null;
    return {
      id: Number(r.Id),
      studentId: Number(r.StudentId),
      subjectId: Number(r.SubjectId),
      gradeId: Number(r.GradeId),
      score: Number(r.Score),
      round: 1,
      year: Number(r.Year ?? 0),
      isPublished: true,
    };
  },

  async findExistingGradeConflict(params: {
    studentId: number;
    subjectId: number;
    gradeId: number;
    year: number;
    round: number;
    excludeId?: number;
  }): Promise<boolean> {
    const existing = await this.findExistingGradeRecord(params);
    return existing !== null;
  },

  async bulkImportGrades(
    rows: Array<{
      studentId: number;
      subjectId: number;
      gradeId: number;
      score: number;
      year?: number;
      round?: number;
      action?: 'insert' | 'update';
      existingId?: number;
    }>,
    year: number,
    round: number,
    actor?: { userId?: number | null; name?: string }
  ): Promise<{ insertedCount: number; updatedCount: number }> {
    const todayIso = new Date().toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const actorUserId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة (استيراد Excel)';

    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      let insertedCount = 0;
      let updatedCount = 0;
      for (const row of rows) {
        const rowYear = row.year ?? year;
        const rowRound = row.round ?? round;
        const existing =
          row.action === 'update' && row.existingId
            ? store.studentSubjectGrades.find((g) => g.id === row.existingId && g.round === rowRound)
            : store.studentSubjectGrades.find(
                (g) =>
                  g.studentId === row.studentId &&
                  g.subjectId === row.subjectId &&
                  g.gradeId === row.gradeId &&
                  g.year === rowYear &&
                  g.round === rowRound
              );

        const sub = store.getSubject(row.subjectId);
        if (existing) {
          existing.score = row.score;
          if (rowRound === 2) existing.isPublished = false;
          const linked = store.studentSubjectAttempts.find(
            (a) => a.sourceGradeRecordId === existing.id
          );
          if (linked && !linked.isPublished) {
            linked.score = row.score;
            linked.updatedByUserId = actorUserId;
            linked.updatedByName = actorName;
            linked.updatedAt = nowIso;
          } else if (linked && linked.isPublished && linked.score !== row.score) {
            const nextNum =
              store.studentSubjectAttempts
                .filter((a) => a.studentId === row.studentId && a.subjectId === row.subjectId)
                .reduce((m, a) => Math.max(m, a.attemptNumber), 0) + 1;
            store.studentSubjectAttempts.push({
              id: store.nextId('subjectAttempt'),
              studentId: row.studentId,
              subjectId: row.subjectId,
              originalGradeId: row.gradeId,
              academicYear: rowYear,
              examRound: (rowRound === 2 ? 2 : 1) as ExamRoundType,
              attemptNumber: nextNum,
              score: row.score,
              maxScoreAtAttempt: sub?.maxScore ?? 100,
              minScoreAtAttempt: sub?.minScore ?? 50,
              attemptDate: todayIso,
              isPublished: rowRound === 1,
              sourceGradeRecordId: null,
              createdByUserId: actorUserId,
              createdByName: actorName,
              createdAt: nowIso,
              updatedByUserId: null,
              updatedByName: null,
              updatedAt: null,
            });
          }
          updatedCount++;
        } else {
          const newGradeId = store.nextId('gradeRecord');
          store.studentSubjectGrades.push({
            id: newGradeId,
            studentId: row.studentId,
            subjectId: row.subjectId,
            gradeId: row.gradeId,
            score: row.score,
            year: rowYear,
            round: rowRound,
            isPublished: rowRound === 1,
          });
          const nextNum =
            store.studentSubjectAttempts
              .filter((a) => a.studentId === row.studentId && a.subjectId === row.subjectId)
              .reduce((m, a) => Math.max(m, a.attemptNumber), 0) + 1;
          store.studentSubjectAttempts.push({
            id: store.nextId('subjectAttempt'),
            studentId: row.studentId,
            subjectId: row.subjectId,
            originalGradeId: row.gradeId,
            academicYear: rowYear,
            examRound: (rowRound === 2 ? 2 : 1) as ExamRoundType,
            attemptNumber: nextNum,
            score: row.score,
            maxScoreAtAttempt: sub?.maxScore ?? 100,
            minScoreAtAttempt: sub?.minScore ?? 50,
            attemptDate: todayIso,
            isPublished: rowRound === 1,
            sourceGradeRecordId: newGradeId,
            createdByUserId: actorUserId,
            createdByName: actorName,
            createdAt: nowIso,
            updatedByUserId: null,
            updatedByName: null,
            updatedAt: null,
          });
          insertedCount++;
        }
      }
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { insertedCount, updatedCount };
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const allSubjects = await this.getAllSubjects();
    const subjectsById = new Map(allSubjects.map((s) => [s.id, s]));
    const tx = new sql.Transaction(pool);
    await tx.begin();
    let insertedCount = 0;
    let updatedCount = 0;
    try {
      for (const row of rows) {
        const rowYear = row.year ?? year;
        const rowRound = row.round ?? round;
        const sub = subjectsById.get(row.subjectId);
        if (row.action === 'update' && row.existingId) {
          const updateReq = new sql.Request(tx)
            .input('Id', sql.Int, row.existingId)
            .input('Score', sql.Float, row.score)
            .input('Round', sql.Int, rowRound);

          if (caps.hasRound && caps.hasIsPublished) {
            updateReq.input('IsPublished', sql.Bit, rowRound === 1);
            await updateReq.query(`
              UPDATE dbo.StudentSubjectGrades
              SET Score = @Score, IsPublished = @IsPublished
              WHERE Id = @Id AND [Round] = @Round
            `);
          } else {
            await updateReq.query(`
              UPDATE dbo.StudentSubjectGrades
              SET Score = @Score
              WHERE Id = @Id
            `);
          }

          const linkedRes = await new sql.Request(tx)
            .input('SourceId', sql.Int, row.existingId)
            .query(`
              SELECT TOP 1 Id, Score, IsPublished
              FROM dbo.StudentSubjectAttempts
              WHERE SourceGradeRecordId = @SourceId
            `);
          const linked = linkedRes.recordset[0];
          if (linked && !Boolean(linked.IsPublished)) {
            await new sql.Request(tx)
              .input('AttId', sql.Int, Number(linked.Id))
              .input('Score', sql.Float, row.score)
              .input('IsPublished', sql.Bit, rowRound === 1)
              .input('UpdatedByUserId', sql.Int, actorUserId)
              .input('UpdatedByName', sql.NVarChar(200), actorName)
              .query(`
                UPDATE dbo.StudentSubjectAttempts
                SET Score = @Score, IsPublished = @IsPublished,
                    UpdatedByUserId = @UpdatedByUserId, UpdatedByName = @UpdatedByName, UpdatedAtUtc = SYSUTCDATETIME()
                WHERE Id = @AttId AND IsPublished = 0
              `);
          } else if (linked && Boolean(linked.IsPublished) && Number(linked.Score) !== row.score) {
            await new sql.Request(tx)
              .input('StudentId', sql.Int, row.studentId)
              .input('SubjectId', sql.Int, row.subjectId)
              .input('OriginalGradeId', sql.Int, row.gradeId)
              .input('AcademicYear', sql.Int, rowYear)
              .input('ExamRound', sql.Int, rowRound === 2 ? 2 : 1)
              .input('Score', sql.Float, row.score)
              .input('MaxScore', sql.Float, sub?.maxScore ?? 100)
              .input('MinScore', sql.Float, sub?.minScore ?? 50)
              .input('AttemptDate', sql.NVarChar(30), todayIso)
              .input('IsPublished', sql.Bit, rowRound === 1)
              .input('CreatedByUserId', sql.Int, actorUserId)
              .input('CreatedByName', sql.NVarChar(200), actorName)
              .query(`
                DECLARE @NextAttempt INT = (
                  SELECT ISNULL(MAX(AttemptNumber), 0) + 1
                  FROM dbo.StudentSubjectAttempts
                  WHERE StudentId = @StudentId AND SubjectId = @SubjectId
                );
                INSERT INTO dbo.StudentSubjectAttempts (
                  StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
                  Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
                  SourceGradeRecordId, CreatedByUserId, CreatedByName
                )
                VALUES (
                  @StudentId, @SubjectId, @OriginalGradeId, @AcademicYear, @ExamRound, @NextAttempt,
                  @Score, @MaxScore, @MinScore, @AttemptDate, @IsPublished,
                  NULL, @CreatedByUserId, @CreatedByName
                );
              `);
          }

          updatedCount++;
          continue;
        }

        const insertReq = new sql.Request(tx)
          .input('StudentId', sql.Int, row.studentId)
          .input('SubjectId', sql.Int, row.subjectId)
          .input('GradeId', sql.Int, row.gradeId)
          .input('Score', sql.Float, row.score)
          .input('Year', sql.Int, rowYear);

        let insertedGradeId: number | null = null;
        if (caps.hasRound && caps.hasIsPublished) {
          insertReq.input('Round', sql.Int, rowRound).input('IsPublished', sql.Bit, rowRound === 1);
          const ins = await insertReq.query(`
            INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, [Year], [Round], IsPublished)
            OUTPUT INSERTED.Id AS NewId
            VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year, @Round, @IsPublished)
          `);
          insertedGradeId = Number(ins.recordset[0]?.NewId ?? 0) || null;
        } else {
          const ins = await insertReq.query(`
            INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, [Year])
            OUTPUT INSERTED.Id AS NewId
            VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year)
          `);
          insertedGradeId = Number(ins.recordset[0]?.NewId ?? 0) || null;
        }

        await new sql.Request(tx)
          .input('StudentId', sql.Int, row.studentId)
          .input('SubjectId', sql.Int, row.subjectId)
          .input('OriginalGradeId', sql.Int, row.gradeId)
          .input('AcademicYear', sql.Int, rowYear)
          .input('ExamRound', sql.Int, rowRound === 2 ? 2 : 1)
          .input('Score', sql.Float, row.score)
          .input('MaxScore', sql.Float, sub?.maxScore ?? 100)
          .input('MinScore', sql.Float, sub?.minScore ?? 50)
          .input('AttemptDate', sql.NVarChar(30), todayIso)
          .input('IsPublished', sql.Bit, rowRound === 1)
          .input('SourceGradeRecordId', sql.Int, insertedGradeId)
          .input('CreatedByUserId', sql.Int, actorUserId)
          .input('CreatedByName', sql.NVarChar(200), actorName)
          .query(`
            DECLARE @NextAttempt INT = (
              SELECT ISNULL(MAX(AttemptNumber), 0) + 1
              FROM dbo.StudentSubjectAttempts
              WHERE StudentId = @StudentId AND SubjectId = @SubjectId
            );
            INSERT INTO dbo.StudentSubjectAttempts (
              StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
              Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
              SourceGradeRecordId, CreatedByUserId, CreatedByName
            )
            VALUES (
              @StudentId, @SubjectId, @OriginalGradeId, @AcademicYear, @ExamRound, @NextAttempt,
              @Score, @MaxScore, @MinScore, @AttemptDate, @IsPublished,
              @SourceGradeRecordId, @CreatedByUserId, @CreatedByName
            );
          `);

        insertedCount++;
      }
      await tx.commit();
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { insertedCount, updatedCount };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async getAdminDashboardStats(): Promise<{
    studentsCount: number;
    graduatesCount: number;
    subjectsCount: number;
    gradesCount: number;
    booksCount: number;
    pendingAdmissionsCount: number;
    totalAdmissionsCount: number;
  }> {
    return appCache.getOrSet(CACHE_KEYS.ADMIN_DASHBOARD_STATS, CACHE_TTL.ADMIN_STATS, async () => {
      if (!isSqlConfigured()) {
        return {
          studentsCount: store.users.filter(
            (u) => u.roleId === 3 && (u.academicStatus ?? 'Active') !== 'Graduate'
          ).length,
          graduatesCount: store.users.filter(
            (u) => u.roleId === 3 && u.academicStatus === 'Graduate'
          ).length,
          subjectsCount: store.subjects.length,
          gradesCount: store.studentSubjectGrades.length,
          booksCount: store.books.length,
          pendingAdmissionsCount: store.admissionRequests.filter((a) => a.status === 'Pending').length,
          totalAdmissionsCount: store.admissionRequests.length,
        };
      }

      const pool = await getSqlPool();
      await ensureUserProfileSchema();
      await ensureAdmissionTables();
      const res = await pool.request().query(`
        SELECT
          (SELECT COUNT(*) FROM dbo.Users WHERE RoleId = 3 AND ISNULL(AcademicStatus, N'Active') <> N'Graduate') AS StudentsCount,
          (SELECT COUNT(*) FROM dbo.Users WHERE RoleId = 3 AND AcademicStatus = N'Graduate') AS GraduatesCount,
          (SELECT COUNT(*) FROM dbo.Subjects) AS SubjectsCount,
          (SELECT COUNT(*) FROM dbo.StudentSubjectGrades) AS GradesCount,
          (SELECT COUNT(*) FROM dbo.Books) AS BooksCount,
          (SELECT COUNT(*) FROM dbo.AdmissionRequests WHERE Status = N'Pending') AS PendingAdmissionsCount,
          (SELECT COUNT(*) FROM dbo.AdmissionRequests) AS TotalAdmissionsCount
      `);
      const r = res.recordset[0] || {};
      return {
        studentsCount: Number(r.StudentsCount ?? 0),
        graduatesCount: Number(r.GraduatesCount ?? 0),
        subjectsCount: Number(r.SubjectsCount ?? 0),
        gradesCount: Number(r.GradesCount ?? 0),
        booksCount: Number(r.BooksCount ?? 0),
        pendingAdmissionsCount: Number(r.PendingAdmissionsCount ?? 0),
        totalAdmissionsCount: Number(r.TotalAdmissionsCount ?? 0),
      };
    });
  },

  async findDuplicateActiveAdmission(normalizedPhone: string): Promise<AdmissionRequest | null> {
    if (!normalizedPhone) return null;
    if (!isSqlConfigured()) {
      const match = store.admissionRequests.find(
        (r) =>
          r.normalizedPhone === normalizedPhone &&
          (r.status === 'Pending' || r.status === 'Accepted')
      );
      return match ? hydrateStoreAdmission(match) : null;
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('NormalizedPhone', sql.NVarChar(32), normalizedPhone)
      .query(`
        SELECT TOP 1 *
        FROM dbo.AdmissionRequests
        WHERE NormalizedPhone = @NormalizedPhone AND Status IN (N'Pending', N'Accepted')
        ORDER BY Id DESC
      `);
    if (!res.recordset[0]) return null;
    const reqObj = mapAdmissionRow(res.recordset[0]);
    reqObj.history = await fetchAdmissionHistorySql(pool, reqObj.id);
    return reqObj;
  },

  async createAdmissionRequest(input: {
    fullName: string;
    phone: string;
    normalizedPhone: string;
    dateOfBirth: string;
    qualification: string;
    church: string;
    diocese: string;
    serviceName: string;
    confessionFather: string;
    documents: Record<AdmissionDocKey, AdmissionDocumentMeta>;
  }): Promise<AdmissionRequest> {
    const nowIso = new Date().toISOString();
    const uniqueSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const yearPart = new Date().getUTCFullYear();

    if (!isSqlConfigured()) {
      const id = store.nextId('admissionRequest');
      const requestCode = `ADM-${yearPart}-${String(id).padStart(4, '0')}-${uniqueSuffix}`;
      const record: AdmissionRequest = {
        id,
        requestCode,
        fullName: input.fullName,
        phone: input.phone,
        normalizedPhone: input.normalizedPhone,
        dateOfBirth: input.dateOfBirth,
        qualification: input.qualification,
        church: input.church,
        diocese: input.diocese,
        serviceName: input.serviceName,
        confessionFather: input.confessionFather,
        status: 'Pending',
        adminNote: '',
        rejectionReason: '',
        reviewedBy: null,
        reviewedAt: null,
        createdStudentId: null,
        documents: input.documents,
        submittedAt: nowIso,
        updatedAt: nowIso,
        history: [],
      };
      store.admissionRequests.push(record);
      store.admissionHistory.push({
        id: store.nextId('admissionHistory'),
        admissionRequestId: id,
        fromStatus: null,
        toStatus: 'Pending',
        actionLabel: 'تقديم طلب الالتحاق',
        note: 'تم استلام طلب الالتحاق إلكترونياً وهو قيد المراجعة.',
        changedBy: input.fullName,
        changedAt: nowIso,
      });
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return hydrateStoreAdmission(record);
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const tempCode = `ADM-${yearPart}-${uniqueSuffix}-${Date.now().toString().slice(-4)}`;
      const insertReq = await new sql.Request(tx)
        .input('RequestCode', sql.NVarChar(40), tempCode)
        .input('FullName', sql.NVarChar(200), input.fullName)
        .input('Phone', sql.NVarChar(40), input.phone)
        .input('NormalizedPhone', sql.NVarChar(32), input.normalizedPhone)
        .input('DateOfBirth', sql.NVarChar(20), input.dateOfBirth)
        .input('Qualification', sql.NVarChar(250), input.qualification)
        .input('Church', sql.NVarChar(200), input.church)
        .input('Diocese', sql.NVarChar(200), input.diocese)
        .input('ServiceName', sql.NVarChar(200), input.serviceName)
        .input('ConfessionFather', sql.NVarChar(200), input.confessionFather)
        .input('DocumentsJson', sql.NVarChar(sql.MAX), JSON.stringify(input.documents))
        .query(`
          INSERT INTO dbo.AdmissionRequests (
            RequestCode, FullName, Phone, NormalizedPhone, DateOfBirth, Qualification,
            Church, Diocese, ServiceName, ConfessionFather, Status, AdminNote, RejectionReason,
            DocumentsJson, SubmittedAt, UpdatedAt
          )
          OUTPUT INSERTED.*
          VALUES (
            @RequestCode, @FullName, @Phone, @NormalizedPhone, @DateOfBirth, @Qualification,
            @Church, @Diocese, @ServiceName, @ConfessionFather, N'Pending', N'', N'',
            @DocumentsJson, SYSUTCDATETIME(), SYSUTCDATETIME()
          )
        `);

      const insertedRow = insertReq.recordset[0];
      const insertedId = Number(insertedRow.Id);
      const finalCode = `ADM-${yearPart}-${String(insertedId).padStart(4, '0')}-${uniqueSuffix}`;

      await new sql.Request(tx)
        .input('Id', sql.Int, insertedId)
        .input('RequestCode', sql.NVarChar(40), finalCode)
        .query('UPDATE dbo.AdmissionRequests SET RequestCode = @RequestCode WHERE Id = @Id');

      await new sql.Request(tx)
        .input('AdmissionRequestId', sql.Int, insertedId)
        .input('ToStatus', sql.NVarChar(20), 'Pending')
        .input('ActionLabel', sql.NVarChar(150), 'تقديم طلب الالتحاق')
        .input('Note', sql.NVarChar(sql.MAX), 'تم استلام طلب الالتحاق إلكترونياً وهو قيد المراجعة.')
        .input('ChangedBy', sql.NVarChar(200), input.fullName)
        .query(`
          INSERT INTO dbo.AdmissionRequestHistory (
            AdmissionRequestId, FromStatus, ToStatus, ActionLabel, Note, ChangedBy, ChangedAt
          )
          VALUES (@AdmissionRequestId, NULL, @ToStatus, @ActionLabel, @Note, @ChangedBy, SYSUTCDATETIME())
        `);

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      const created = await this.getAdmissionRequestById(insertedId);
      if (!created) throw new Error('Failed to retrieve created admission request.');
      return created;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async getAllAdmissionRequests(filters?: {
    status?: string;
    search?: string;
  }): Promise<AdmissionRequest[]> {
    const statusFilter = filters?.status && ['Pending', 'Accepted', 'Rejected'].includes(filters.status)
      ? filters.status
      : null;
    const searchNorm = normalizeSearchText(filters?.search);

    if (!isSqlConfigured()) {
      return store.admissionRequests
        .slice()
        .sort((a, b) => b.id - a.id)
        .map(hydrateStoreAdmission)
        .filter((r) => {
          if (statusFilter && r.status !== statusFilter) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(`${r.fullName} ${r.phone} ${r.normalizedPhone} ${r.requestCode}`);
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        });
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const req = pool.request();
    const conditions: string[] = [];
    if (statusFilter) {
      req.input('Status', sql.NVarChar(20), statusFilter);
      conditions.push('Status = @Status');
    }
    if (searchNorm) {
      req.input('Search', sql.NVarChar(200), `%${searchNorm}%`);
      conditions.push(
        `(${sqlNormalizeExpr('FullName')} LIKE @Search OR Phone LIKE @Search OR NormalizedPhone LIKE @Search OR LOWER(RequestCode) LIKE @Search)`
      );
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await req.query(`
      SELECT * FROM dbo.AdmissionRequests
      ${whereSql}
      ORDER BY SubmittedAt DESC, Id DESC
    `);

    const items = res.recordset.map(mapAdmissionRow);
    return items;
  },

  async getAdmissionRequestsPaged(params: {
    status?: string;
    search?: string;
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<PagedResult<AdmissionRequest>> {
    const statusFilter =
      params.status && ['Pending', 'Accepted', 'Rejected'].includes(params.status)
        ? params.status
        : null;
    const searchNorm = normalizeSearchText(params.search);

    if (!isSqlConfigured()) {
      const filtered = store.admissionRequests
        .slice()
        .sort((a, b) => b.id - a.id)
        .map(hydrateStoreAdmission)
        .filter((r) => {
          if (statusFilter && r.status !== statusFilter) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(
              `${r.fullName} ${r.phone} ${r.normalizedPhone} ${r.requestCode} ${r.church} ${r.diocese}`
            );
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        });
      return sliceInMemoryPage(filtered, params.page, params.pageSize);
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const conditions: string[] = [];
    const bindInputs = (req: sql.Request) => {
      if (statusFilter) req.input('Status', sql.NVarChar(20), statusFilter);
      if (searchNorm) req.input('Search', sql.NVarChar(200), `%${searchNorm}%`);
      return req;
    };
    if (statusFilter) conditions.push('Status = @Status');
    if (searchNorm) {
      conditions.push(
        `(${sqlNormalizeExpr('FullName')} LIKE @Search OR Phone LIKE @Search OR NormalizedPhone LIKE @Search OR LOWER(RequestCode) LIKE @Search)`
      );
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await bindInputs(pool.request()).query(
      `SELECT COUNT(*) AS TotalCount FROM dbo.AdmissionRequests ${whereSql}`
    );
    const totalCount = Number(countRes.recordset[0]?.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const res = await bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize)
      .query(`
        SELECT * FROM dbo.AdmissionRequests
        ${whereSql}
        ORDER BY SubmittedAt DESC, Id DESC
        OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
      `);

    return buildPagedResult(res.recordset.map(mapAdmissionRow), totalCount, safePage, params.pageSize);
  },

  async getAdmissionStatusCounts(): Promise<{
    total: number;
    pending: number;
    accepted: number;
    rejected: number;
  }> {
    if (!isSqlConfigured()) {
      return {
        total: store.admissionRequests.length,
        pending: store.admissionRequests.filter((r) => r.status === 'Pending').length,
        accepted: store.admissionRequests.filter((r) => r.status === 'Accepted').length,
        rejected: store.admissionRequests.filter((r) => r.status === 'Rejected').length,
      };
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT
        COUNT(*) AS TotalCount,
        SUM(CASE WHEN Status = N'Pending' THEN 1 ELSE 0 END) AS PendingCount,
        SUM(CASE WHEN Status = N'Accepted' THEN 1 ELSE 0 END) AS AcceptedCount,
        SUM(CASE WHEN Status = N'Rejected' THEN 1 ELSE 0 END) AS RejectedCount
      FROM dbo.AdmissionRequests
    `);
    const r = res.recordset[0] || {};
    return {
      total: Number(r.TotalCount ?? 0),
      pending: Number(r.PendingCount ?? 0),
      accepted: Number(r.AcceptedCount ?? 0),
      rejected: Number(r.RejectedCount ?? 0),
    };
  },

  async getAdmissionRequestById(id: number): Promise<AdmissionRequest | null> {
    if (!isSqlConfigured()) {
      const found = store.admissionRequests.find((r) => r.id === id);
      return found ? hydrateStoreAdmission(found) : null;
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query('SELECT TOP 1 * FROM dbo.AdmissionRequests WHERE Id = @Id');
    if (!res.recordset[0]) return null;
    const reqObj = mapAdmissionRow(res.recordset[0]);
    reqObj.history = await fetchAdmissionHistorySql(pool, reqObj.id);
    return reqObj;
  },

  async updateAdmissionDecision(params: {
    id: number;
    decision: 'Accepted' | 'Rejected';
    adminNote?: string;
    rejectionReason?: string;
    reviewedBy: string;
  }): Promise<AdmissionRequest | null> {
    const nowIso = new Date().toISOString();
    const cleanNote = (params.adminNote ?? '').trim();
    const cleanReason = (params.rejectionReason ?? '').trim();

    if (!isSqlConfigured()) {
      const found = store.admissionRequests.find((r) => r.id === params.id);
      if (!found) return null;
      const prevStatus = found.status;
      found.status = params.decision;
      if (cleanNote || params.adminNote !== undefined) {
        found.adminNote = cleanNote;
      }
      if (params.decision === 'Rejected') {
        found.rejectionReason = cleanReason;
      } else {
        found.rejectionReason = '';
      }
      found.reviewedBy = params.reviewedBy;
      found.reviewedAt = nowIso;
      found.updatedAt = nowIso;

      const historyNote =
        params.decision === 'Rejected'
          ? [cleanReason ? `سبب الرفض: ${cleanReason}` : '', cleanNote ? `ملاحظة: ${cleanNote}` : '']
              .filter(Boolean)
              .join(' | ')
          : cleanNote || 'تم قبول طلب الالتحاق وتأهيله لإجراءات القيد.';

      store.admissionHistory.push({
        id: store.nextId('admissionHistory'),
        admissionRequestId: found.id,
        fromStatus: prevStatus,
        toStatus: params.decision,
        actionLabel: params.decision === 'Accepted' ? 'قبول طلب الالتحاق' : 'رفض طلب الالتحاق',
        note: historyNote,
        changedBy: params.reviewedBy,
        changedAt: nowIso,
      });
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return hydrateStoreAdmission(found);
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const existing = await this.getAdmissionRequestById(params.id);
    if (!existing) return null;

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const nextNote = params.adminNote !== undefined ? cleanNote : existing.adminNote;
      const nextReason = params.decision === 'Rejected' ? cleanReason : '';

      await new sql.Request(tx)
        .input('Id', sql.Int, params.id)
        .input('Status', sql.NVarChar(20), params.decision)
        .input('AdminNote', sql.NVarChar(sql.MAX), nextNote)
        .input('RejectionReason', sql.NVarChar(sql.MAX), nextReason)
        .input('ReviewedBy', sql.NVarChar(200), params.reviewedBy)
        .query(`
          UPDATE dbo.AdmissionRequests
          SET Status = @Status,
              AdminNote = @AdminNote,
              RejectionReason = @RejectionReason,
              ReviewedBy = @ReviewedBy,
              ReviewedAt = SYSUTCDATETIME(),
              UpdatedAt = SYSUTCDATETIME()
          WHERE Id = @Id
        `);

      const historyNote =
        params.decision === 'Rejected'
          ? [cleanReason ? `سبب الرفض: ${cleanReason}` : '', cleanNote ? `ملاحظة: ${cleanNote}` : '']
              .filter(Boolean)
              .join(' | ')
          : cleanNote || 'تم قبول طلب الالتحاق وتأهيله لإجراءات القيد.';

      await new sql.Request(tx)
        .input('AdmissionRequestId', sql.Int, params.id)
        .input('FromStatus', sql.NVarChar(20), existing.status)
        .input('ToStatus', sql.NVarChar(20), params.decision)
        .input(
          'ActionLabel',
          sql.NVarChar(150),
          params.decision === 'Accepted' ? 'قبول طلب الالتحاق' : 'رفض طلب الالتحاق'
        )
        .input('Note', sql.NVarChar(sql.MAX), historyNote)
        .input('ChangedBy', sql.NVarChar(200), params.reviewedBy)
        .query(`
          INSERT INTO dbo.AdmissionRequestHistory (
            AdmissionRequestId, FromStatus, ToStatus, ActionLabel, Note, ChangedBy, ChangedAt
          )
          VALUES (@AdmissionRequestId, @FromStatus, @ToStatus, @ActionLabel, @Note, @ChangedBy, SYSUTCDATETIME())
        `);

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return this.getAdmissionRequestById(params.id);
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async addAdmissionNote(params: {
    id: number;
    adminNote: string;
    actorName: string;
  }): Promise<AdmissionRequest | null> {
    const cleanNote = params.adminNote.trim();
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      const found = store.admissionRequests.find((r) => r.id === params.id);
      if (!found) return null;
      found.adminNote = cleanNote;
      found.updatedAt = nowIso;
      store.admissionHistory.push({
        id: store.nextId('admissionHistory'),
        admissionRequestId: found.id,
        fromStatus: found.status,
        toStatus: found.status,
        actionLabel: 'تحديث ملاحظة الإدارة',
        note: cleanNote || 'تم مسح الملاحظة الإدارية',
        changedBy: params.actorName,
        changedAt: nowIso,
      });
      return hydrateStoreAdmission(found);
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const existing = await this.getAdmissionRequestById(params.id);
    if (!existing) return null;

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx)
        .input('Id', sql.Int, params.id)
        .input('AdminNote', sql.NVarChar(sql.MAX), cleanNote)
        .query(`
          UPDATE dbo.AdmissionRequests
          SET AdminNote = @AdminNote, UpdatedAt = SYSUTCDATETIME()
          WHERE Id = @Id
        `);

      await new sql.Request(tx)
        .input('AdmissionRequestId', sql.Int, params.id)
        .input('FromStatus', sql.NVarChar(20), existing.status)
        .input('ToStatus', sql.NVarChar(20), existing.status)
        .input('ActionLabel', sql.NVarChar(150), 'تحديث ملاحظة الإدارة')
        .input('Note', sql.NVarChar(sql.MAX), cleanNote || 'تم مسح الملاحظة الإدارية')
        .input('ChangedBy', sql.NVarChar(200), params.actorName)
        .query(`
          INSERT INTO dbo.AdmissionRequestHistory (
            AdmissionRequestId, FromStatus, ToStatus, ActionLabel, Note, ChangedBy, ChangedAt
          )
          VALUES (@AdmissionRequestId, @FromStatus, @ToStatus, @ActionLabel, @Note, @ChangedBy, SYSUTCDATETIME())
        `);

      await tx.commit();
      return this.getAdmissionRequestById(params.id);
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async markAdmissionStudentCreated(
    admissionId: number,
    studentUserId: number,
    actorName: string
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const found = store.admissionRequests.find((r) => r.id === admissionId);
      if (!found) return;
      found.createdStudentId = studentUserId;
      found.updatedAt = nowIso;
      store.admissionHistory.push({
        id: store.nextId('admissionHistory'),
        admissionRequestId: found.id,
        fromStatus: found.status,
        toStatus: found.status,
        actionLabel: 'إنشاء حساب الطالب',
        note: `تم إنشاء حساب الطالب بالنظام (رقم المستخدم: ${studentUserId}).`,
        changedBy: actorName,
        changedAt: nowIso,
      });
      return;
    }

    await ensureAdmissionTables();
    const pool = await getSqlPool();
    const existing = await this.getAdmissionRequestById(admissionId);
    if (!existing) return;

    await pool
      .request()
      .input('Id', sql.Int, admissionId)
      .input('CreatedStudentId', sql.Int, studentUserId)
      .query(`
        UPDATE dbo.AdmissionRequests
        SET CreatedStudentId = @CreatedStudentId, UpdatedAt = SYSUTCDATETIME()
        WHERE Id = @Id
      `);

    await pool
      .request()
      .input('AdmissionRequestId', sql.Int, admissionId)
      .input('FromStatus', sql.NVarChar(20), existing.status)
      .input('ToStatus', sql.NVarChar(20), existing.status)
      .input('ActionLabel', sql.NVarChar(150), 'إنشاء حساب الطالب')
      .input('Note', sql.NVarChar(sql.MAX), `تم إنشاء حساب الطالب بالنظام (رقم المستخدم: ${studentUserId}).`)
      .input('ChangedBy', sql.NVarChar(200), actorName)
      .query(`
        INSERT INTO dbo.AdmissionRequestHistory (
          AdmissionRequestId, FromStatus, ToStatus, ActionLabel, Note, ChangedBy, ChangedAt
        )
        VALUES (@AdmissionRequestId, @FromStatus, @ToStatus, @ActionLabel, @Note, @ChangedBy, SYSUTCDATETIME())
      `);
  },

  // =========================================================================
  // CMS / Website Setup Repository Methods
  // =========================================================================

  async getCmsPublishState(): Promise<CmsPublishState> {
    if (!isSqlConfigured()) {
      return { ...store.cmsPublishState };
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .query('SELECT TOP 1 * FROM dbo.CmsPublishState WHERE Id = 1');
    const row = res.recordset[0];
    if (!row) {
      return {
        hasUnpublishedChanges: false,
        lastPublishedAt: null,
        lastPublishedBy: null,
        lastDraftUpdatedAt: null,
      };
    }
    return {
      hasUnpublishedChanges: Boolean(row.HasUnpublishedChanges),
      lastPublishedAt: row.LastPublishedAt ? new Date(row.LastPublishedAt).toISOString() : null,
      lastPublishedBy: row.LastPublishedBy ? String(row.LastPublishedBy) : null,
      lastDraftUpdatedAt: row.LastDraftUpdatedAt ? new Date(row.LastDraftUpdatedAt).toISOString() : null,
    };
  },

  async getCmsSections(
    pageKey: CmsPageKey,
    stage: CmsStage,
    includeDisabled = false
  ): Promise<CmsSection[]> {
    const loader = async (): Promise<CmsSection[]> => {
      if (!isSqlConfigured()) {
        return store.cmsSections
          .filter((s) => s.pageKey === pageKey && s.stage === stage && (includeDisabled || s.isEnabled))
          .slice()
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((s) => ({ ...s, items: [...s.items] }));
      }
      await ensureCmsTables();
      const pool = await getSqlPool();
      const req = pool
        .request()
        .input('PageKey', sql.NVarChar(40), pageKey)
        .input('Stage', sql.NVarChar(20), stage);
      const enabledClause = includeDisabled ? '' : 'AND IsEnabled = 1';
      const res = await req.query(`
        SELECT *
        FROM dbo.CmsSections
        WHERE PageKey = @PageKey AND Stage = @Stage ${enabledClause}
        ORDER BY DisplayOrder ASC, Id ASC
      `);
      return res.recordset.map(mapCmsSectionRow);
    };

    // Never cache Draft CMS data
    if (stage === 'Published') {
      return appCache.getOrSet(
        CACHE_KEYS.cmsPublishedSections(pageKey, !includeDisabled),
        CACHE_TTL.CMS_PUBLISHED,
        loader
      );
    }
    return loader();
  },

  async saveCmsSection(input: {
    uid?: string;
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
    isEnabled: boolean;
  }): Promise<CmsSection> {
    const nowIso = new Date().toISOString();
    const cleanUid = (input.uid || '').trim() || `sec-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const cleanKey = cleanCmsText(input.sectionKey || cleanUid, 90) || cleanUid;
    const cleanTitle = cleanCmsText(input.title, 350);
    const cleanSubtitle = cleanCmsText(input.subtitle, 350);
    const cleanBody = cleanCmsText(input.body, 8000);
    const cleanItems = parseSectionListItems(input.items);
    const cleanImg = sanitizeCmsImageUrl(input.imageUrl);
    const cleanImg2 = sanitizeCmsImageUrl(input.secondaryImageUrl);
    const cleanVideo = normalizeYouTubeEmbedUrl(input.videoUrl);
    const cleanCtaText = cleanCmsText(input.ctaText, 160);
    const cleanCtaUrl = input.ctaText.trim() ? sanitizeCmsLinkUrl(input.ctaUrl) : '';

    if (!isSqlConfigured()) {
      const existing = store.cmsSections.find((s) => s.uid === cleanUid && s.stage === 'Draft');
      if (existing) {
        existing.pageKey = input.pageKey;
        existing.sectionKey = cleanKey;
        existing.sectionType = input.sectionType;
        existing.title = cleanTitle;
        existing.subtitle = cleanSubtitle;
        existing.body = cleanBody;
        existing.items = cleanItems;
        existing.imageUrl = cleanImg;
        existing.secondaryImageUrl = cleanImg2;
        existing.videoUrl = cleanVideo;
        existing.ctaText = cleanCtaText;
        existing.ctaUrl = cleanCtaUrl;
        existing.isEnabled = input.isEnabled;
        existing.updatedAt = nowIso;
        markStoreCmsDirty(nowIso);
        return { ...existing, items: [...existing.items] };
      }

      const maxOrder = store.cmsSections
        .filter((s) => s.pageKey === input.pageKey && s.stage === 'Draft')
        .reduce((acc, s) => Math.max(acc, s.displayOrder), 0);

      const created: CmsSection = {
        uid: cleanUid,
        stage: 'Draft',
        pageKey: input.pageKey,
        sectionKey: cleanKey,
        sectionType: input.sectionType,
        title: cleanTitle,
        subtitle: cleanSubtitle,
        body: cleanBody,
        items: cleanItems,
        imageUrl: cleanImg,
        secondaryImageUrl: cleanImg2,
        videoUrl: cleanVideo,
        ctaText: cleanCtaText,
        ctaUrl: cleanCtaUrl,
        displayOrder: maxOrder + 1,
        isEnabled: input.isEnabled,
        updatedAt: nowIso,
      };
      store.cmsSections.push(created);
      markStoreCmsDirty(nowIso);
      return { ...created, items: [...created.items] };
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const existingRes = await pool
      .request()
      .input('UID', sql.NVarChar(100), cleanUid)
      .query(`SELECT TOP 1 DisplayOrder FROM dbo.CmsSections WHERE UID = @UID AND Stage = N'Draft'`);

    if (existingRes.recordset[0]) {
      await pool
        .request()
        .input('UID', sql.NVarChar(100), cleanUid)
        .input('PageKey', sql.NVarChar(40), input.pageKey)
        .input('SectionKey', sql.NVarChar(100), cleanKey)
        .input('SectionType', sql.NVarChar(50), input.sectionType)
        .input('Title', sql.NVarChar(400), cleanTitle)
        .input('Subtitle', sql.NVarChar(400), cleanSubtitle)
        .input('Body', sql.NVarChar(sql.MAX), cleanBody)
        .input('ItemsJson', sql.NVarChar(sql.MAX), JSON.stringify(cleanItems))
        .input('ImageUrl', sql.NVarChar(500), cleanImg)
        .input('SecondaryImageUrl', sql.NVarChar(500), cleanImg2)
        .input('VideoUrl', sql.NVarChar(500), cleanVideo)
        .input('CtaText', sql.NVarChar(200), cleanCtaText)
        .input('CtaUrl', sql.NVarChar(500), cleanCtaUrl)
        .input('IsEnabled', sql.Bit, input.isEnabled)
        .query(`
          UPDATE dbo.CmsSections
          SET PageKey = @PageKey,
              SectionKey = @SectionKey,
              SectionType = @SectionType,
              Title = @Title,
              Subtitle = @Subtitle,
              Body = @Body,
              ItemsJson = @ItemsJson,
              ImageUrl = @ImageUrl,
              SecondaryImageUrl = @SecondaryImageUrl,
              VideoUrl = @VideoUrl,
              CtaText = @CtaText,
              CtaUrl = @CtaUrl,
              IsEnabled = @IsEnabled,
              UpdatedAt = SYSUTCDATETIME()
          WHERE UID = @UID AND Stage = N'Draft'
        `);
    } else {
      const orderRes = await pool
        .request()
        .input('PageKey', sql.NVarChar(40), input.pageKey)
        .query(`SELECT ISNULL(MAX(DisplayOrder), 0) + 1 AS NextOrder FROM dbo.CmsSections WHERE PageKey = @PageKey AND Stage = N'Draft'`);
      const nextOrder = Number(orderRes.recordset[0]?.NextOrder ?? 1);

      await pool
        .request()
        .input('UID', sql.NVarChar(100), cleanUid)
        .input('PageKey', sql.NVarChar(40), input.pageKey)
        .input('SectionKey', sql.NVarChar(100), cleanKey)
        .input('SectionType', sql.NVarChar(50), input.sectionType)
        .input('Title', sql.NVarChar(400), cleanTitle)
        .input('Subtitle', sql.NVarChar(400), cleanSubtitle)
        .input('Body', sql.NVarChar(sql.MAX), cleanBody)
        .input('ItemsJson', sql.NVarChar(sql.MAX), JSON.stringify(cleanItems))
        .input('ImageUrl', sql.NVarChar(500), cleanImg)
        .input('SecondaryImageUrl', sql.NVarChar(500), cleanImg2)
        .input('VideoUrl', sql.NVarChar(500), cleanVideo)
        .input('CtaText', sql.NVarChar(200), cleanCtaText)
        .input('CtaUrl', sql.NVarChar(500), cleanCtaUrl)
        .input('DisplayOrder', sql.Int, nextOrder)
        .input('IsEnabled', sql.Bit, input.isEnabled)
        .query(`
          INSERT INTO dbo.CmsSections (
            UID, Stage, PageKey, SectionKey, SectionType, Title, Subtitle, Body, ItemsJson,
            ImageUrl, SecondaryImageUrl, VideoUrl, CtaText, CtaUrl, DisplayOrder, IsEnabled, UpdatedAt
          )
          VALUES (
            @UID, N'Draft', @PageKey, @SectionKey, @SectionType, @Title, @Subtitle, @Body, @ItemsJson,
            @ImageUrl, @SecondaryImageUrl, @VideoUrl, @CtaText, @CtaUrl, @DisplayOrder, @IsEnabled, SYSUTCDATETIME()
          )
        `);
    }

    await markSqlCmsDirty(pool);
    const saved = await pool
      .request()
      .input('UID', sql.NVarChar(100), cleanUid)
      .query(`SELECT TOP 1 * FROM dbo.CmsSections WHERE UID = @UID AND Stage = N'Draft'`);
    return mapCmsSectionRow(saved.recordset[0]);
  },

  async toggleCmsSection(uid: string): Promise<CmsSection | null> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const found = store.cmsSections.find((s) => s.uid === uid && s.stage === 'Draft');
      if (!found) return null;
      found.isEnabled = !found.isEnabled;
      found.updatedAt = nowIso;
      markStoreCmsDirty(nowIso);
      return { ...found, items: [...found.items] };
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('UID', sql.NVarChar(100), uid)
      .query(`
        UPDATE dbo.CmsSections
        SET IsEnabled = CASE WHEN IsEnabled = 1 THEN 0 ELSE 1 END,
            UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE UID = @UID AND Stage = N'Draft'
      `);
    if (!res.recordset[0]) return null;
    await markSqlCmsDirty(pool);
    return mapCmsSectionRow(res.recordset[0]);
  },

  async deleteCmsSection(uid: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const idx = store.cmsSections.findIndex((s) => s.uid === uid && s.stage === 'Draft');
      if (idx === -1) return false;
      const pageKey = store.cmsSections[idx].pageKey;
      store.cmsSections.splice(idx, 1);
      store.cmsSections
        .filter((s) => s.pageKey === pageKey && s.stage === 'Draft')
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .forEach((s, i) => {
          s.displayOrder = i + 1;
        });
      markStoreCmsDirty(nowIso);
      return true;
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('UID', sql.NVarChar(100), uid)
      .query(`DELETE FROM dbo.CmsSections WHERE UID = @UID AND Stage = N'Draft'`);
    if ((res.rowsAffected[0] ?? 0) === 0) return false;
    await markSqlCmsDirty(pool);
    return true;
  },

  async reorderCmsSections(pageKey: CmsPageKey, orderedUids: string[]): Promise<CmsSection[]> {
    const nowIso = new Date().toISOString();
    const uniqueOrder = Array.from(new Set(orderedUids.map((u) => String(u).trim()).filter(Boolean)));
    if (!isSqlConfigured()) {
      const draftSections = store.cmsSections
        .filter((s) => s.pageKey === pageKey && s.stage === 'Draft')
        .sort((a, b) => a.displayOrder - b.displayOrder);
      const map = new Map(draftSections.map((s) => [s.uid, s]));
      let pos = 1;
      for (const uid of uniqueOrder) {
        const s = map.get(uid);
        if (s) {
          s.displayOrder = pos++;
          s.updatedAt = nowIso;
          map.delete(uid);
        }
      }
      for (const leftover of map.values()) {
        leftover.displayOrder = pos++;
        leftover.updatedAt = nowIso;
      }
      markStoreCmsDirty(nowIso);
      return this.getCmsSections(pageKey, 'Draft', true);
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const current = await this.getCmsSections(pageKey, 'Draft', true);
    const map = new Map(current.map((s) => [s.uid, s]));
    const finalOrder: string[] = [];
    for (const uid of uniqueOrder) {
      if (map.has(uid)) {
        finalOrder.push(uid);
        map.delete(uid);
      }
    }
    for (const leftover of map.keys()) {
      finalOrder.push(leftover);
    }

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (let i = 0; i < finalOrder.length; i++) {
        await new sql.Request(tx)
          .input('UID', sql.NVarChar(100), finalOrder[i])
          .input('PageKey', sql.NVarChar(40), pageKey)
          .input('DisplayOrder', sql.Int, i + 1)
          .query(`
            UPDATE dbo.CmsSections
            SET DisplayOrder = @DisplayOrder, UpdatedAt = SYSUTCDATETIME()
            WHERE UID = @UID AND PageKey = @PageKey AND Stage = N'Draft'
          `);
      }
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }

    await markSqlCmsDirty(pool);
    return this.getCmsSections(pageKey, 'Draft', true);
  },

  async getCmsTeachers(stage: CmsStage, includeHidden = false): Promise<CmsTeacher[]> {
    const loader = async (): Promise<CmsTeacher[]> => {
      if (!isSqlConfigured()) {
        return store.cmsTeachers
          .filter((t) => t.stage === stage && (includeHidden || t.isVisible))
          .slice()
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((t) => ({ ...t }));
      }
      await ensureCmsTables();
      const pool = await getSqlPool();
      const visibleClause = includeHidden ? '' : 'AND IsVisible = 1';
      const res = await pool
        .request()
        .input('Stage', sql.NVarChar(20), stage)
        .query(`
          SELECT *
          FROM dbo.CmsTeachers
          WHERE Stage = @Stage ${visibleClause}
          ORDER BY DisplayOrder ASC, Id ASC
        `);
      return res.recordset.map(mapCmsTeacherRow);
    };

    if (stage === 'Published') {
      return appCache.getOrSet(
        CACHE_KEYS.cmsPublishedTeachers(!includeHidden),
        CACHE_TTL.CMS_PUBLISHED,
        loader
      );
    }
    return loader();
  },

  async saveCmsTeacher(input: {
    uid?: string;
    name: string;
    academicTitle: string;
    bio: string;
    imageUrl: string;
    thumbUrl?: string;
    isVisible: boolean;
  }): Promise<CmsTeacher> {
    const nowIso = new Date().toISOString();
    const cleanUid = (input.uid || '').trim() || `teacher-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const cleanName = cleanCmsText(input.name, 200);
    const cleanTitle = cleanCmsText(input.academicTitle, 220);
    const cleanBio = cleanCmsText(input.bio, 4000);
    const cleanImg = sanitizeCmsImageUrl(input.imageUrl) || '/images/teachers/crossiconesec.png';
    const cleanThumb = sanitizeCmsImageUrl(input.thumbUrl || input.imageUrl) || cleanImg;

    if (!isSqlConfigured()) {
      const existing = store.cmsTeachers.find((t) => t.uid === cleanUid && t.stage === 'Draft');
      if (existing) {
        existing.name = cleanName;
        existing.academicTitle = cleanTitle;
        existing.bio = cleanBio;
        existing.imageUrl = cleanImg;
        existing.thumbUrl = cleanThumb;
        existing.isVisible = input.isVisible;
        existing.updatedAt = nowIso;
        markStoreCmsDirty(nowIso);
        return { ...existing };
      }
      const maxOrder = store.cmsTeachers
        .filter((t) => t.stage === 'Draft')
        .reduce((acc, t) => Math.max(acc, t.displayOrder), 0);
      const created: CmsTeacher = {
        uid: cleanUid,
        stage: 'Draft',
        name: cleanName,
        academicTitle: cleanTitle,
        bio: cleanBio,
        imageUrl: cleanImg,
        thumbUrl: cleanThumb,
        displayOrder: maxOrder + 1,
        isVisible: input.isVisible,
        updatedAt: nowIso,
      };
      store.cmsTeachers.push(created);
      markStoreCmsDirty(nowIso);
      return { ...created };
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const existingRes = await pool
      .request()
      .input('UID', sql.NVarChar(100), cleanUid)
      .query(`SELECT TOP 1 Id FROM dbo.CmsTeachers WHERE UID = @UID AND Stage = N'Draft'`);

    if (existingRes.recordset[0]) {
      await pool
        .request()
        .input('UID', sql.NVarChar(100), cleanUid)
        .input('Name', sql.NVarChar(250), cleanName)
        .input('AcademicTitle', sql.NVarChar(250), cleanTitle)
        .input('Bio', sql.NVarChar(sql.MAX), cleanBio)
        .input('ImageUrl', sql.NVarChar(500), cleanImg)
        .input('ThumbUrl', sql.NVarChar(500), cleanThumb)
        .input('IsVisible', sql.Bit, input.isVisible)
        .query(`
          UPDATE dbo.CmsTeachers
          SET Name = @Name,
              AcademicTitle = @AcademicTitle,
              Bio = @Bio,
              ImageUrl = @ImageUrl,
              ThumbUrl = @ThumbUrl,
              IsVisible = @IsVisible,
              UpdatedAt = SYSUTCDATETIME()
          WHERE UID = @UID AND Stage = N'Draft'
        `);
    } else {
      const orderRes = await pool
        .request()
        .query(`SELECT ISNULL(MAX(DisplayOrder), 0) + 1 AS NextOrder FROM dbo.CmsTeachers WHERE Stage = N'Draft'`);
      const nextOrder = Number(orderRes.recordset[0]?.NextOrder ?? 1);
      await pool
        .request()
        .input('UID', sql.NVarChar(100), cleanUid)
        .input('Name', sql.NVarChar(250), cleanName)
        .input('AcademicTitle', sql.NVarChar(250), cleanTitle)
        .input('Bio', sql.NVarChar(sql.MAX), cleanBio)
        .input('ImageUrl', sql.NVarChar(500), cleanImg)
        .input('ThumbUrl', sql.NVarChar(500), cleanThumb)
        .input('DisplayOrder', sql.Int, nextOrder)
        .input('IsVisible', sql.Bit, input.isVisible)
        .query(`
          INSERT INTO dbo.CmsTeachers (
            UID, Stage, Name, AcademicTitle, Bio, ImageUrl, ThumbUrl, DisplayOrder, IsVisible, UpdatedAt
          )
          VALUES (
            @UID, N'Draft', @Name, @AcademicTitle, @Bio, @ImageUrl, @ThumbUrl, @DisplayOrder, @IsVisible, SYSUTCDATETIME()
          )
        `);
    }

    await markSqlCmsDirty(pool);
    const saved = await pool
      .request()
      .input('UID', sql.NVarChar(100), cleanUid)
      .query(`SELECT TOP 1 * FROM dbo.CmsTeachers WHERE UID = @UID AND Stage = N'Draft'`);
    return mapCmsTeacherRow(saved.recordset[0]);
  },

  async toggleCmsTeacherVisibility(uid: string): Promise<CmsTeacher | null> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const found = store.cmsTeachers.find((t) => t.uid === uid && t.stage === 'Draft');
      if (!found) return null;
      found.isVisible = !found.isVisible;
      found.updatedAt = nowIso;
      markStoreCmsDirty(nowIso);
      return { ...found };
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('UID', sql.NVarChar(100), uid)
      .query(`
        UPDATE dbo.CmsTeachers
        SET IsVisible = CASE WHEN IsVisible = 1 THEN 0 ELSE 1 END,
            UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.*
        WHERE UID = @UID AND Stage = N'Draft'
      `);
    if (!res.recordset[0]) return null;
    await markSqlCmsDirty(pool);
    return mapCmsTeacherRow(res.recordset[0]);
  },

  async deleteCmsTeacher(uid: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const idx = store.cmsTeachers.findIndex((t) => t.uid === uid && t.stage === 'Draft');
      if (idx === -1) return false;
      store.cmsTeachers.splice(idx, 1);
      store.cmsTeachers
        .filter((t) => t.stage === 'Draft')
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .forEach((t, i) => {
          t.displayOrder = i + 1;
        });
      markStoreCmsDirty(nowIso);
      return true;
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('UID', sql.NVarChar(100), uid)
      .query(`DELETE FROM dbo.CmsTeachers WHERE UID = @UID AND Stage = N'Draft'`);
    if ((res.rowsAffected[0] ?? 0) === 0) return false;
    await markSqlCmsDirty(pool);
    return true;
  },

  async reorderCmsTeachers(orderedUids: string[]): Promise<CmsTeacher[]> {
    const nowIso = new Date().toISOString();
    const uniqueOrder = Array.from(new Set(orderedUids.map((u) => String(u).trim()).filter(Boolean)));
    if (!isSqlConfigured()) {
      const draftTeachers = store.cmsTeachers
        .filter((t) => t.stage === 'Draft')
        .sort((a, b) => a.displayOrder - b.displayOrder);
      const map = new Map(draftTeachers.map((t) => [t.uid, t]));
      let pos = 1;
      for (const uid of uniqueOrder) {
        const t = map.get(uid);
        if (t) {
          t.displayOrder = pos++;
          t.updatedAt = nowIso;
          map.delete(uid);
        }
      }
      for (const leftover of map.values()) {
        leftover.displayOrder = pos++;
        leftover.updatedAt = nowIso;
      }
      markStoreCmsDirty(nowIso);
      return this.getCmsTeachers('Draft', true);
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const current = await this.getCmsTeachers('Draft', true);
    const map = new Map(current.map((t) => [t.uid, t]));
    const finalOrder: string[] = [];
    for (const uid of uniqueOrder) {
      if (map.has(uid)) {
        finalOrder.push(uid);
        map.delete(uid);
      }
    }
    for (const leftover of map.keys()) {
      finalOrder.push(leftover);
    }

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (let i = 0; i < finalOrder.length; i++) {
        await new sql.Request(tx)
          .input('UID', sql.NVarChar(100), finalOrder[i])
          .input('DisplayOrder', sql.Int, i + 1)
          .query(`
            UPDATE dbo.CmsTeachers
            SET DisplayOrder = @DisplayOrder, UpdatedAt = SYSUTCDATETIME()
            WHERE UID = @UID AND Stage = N'Draft'
          `);
      }
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }

    await markSqlCmsDirty(pool);
    return this.getCmsTeachers('Draft', true);
  },

  async getCmsSettings(stage: CmsStage): Promise<CmsSiteSettingsMap> {
    const loader = async (): Promise<CmsSiteSettingsMap> => {
      const defaults = buildDefaultSiteSettingsMap();
      if (!isSqlConfigured()) {
        for (const s of store.cmsSettings) {
          defaults[s.key] = stage === 'Draft' ? s.draftValue : s.publishedValue;
        }
        return defaults;
      }
      await ensureCmsTables();
      const pool = await getSqlPool();
      const res = await pool.request().query('SELECT SettingKey, DraftValue, PublishedValue FROM dbo.CmsSettings');
      for (const r of res.recordset) {
        const k = String(r.SettingKey);
        defaults[k] = stage === 'Draft' ? String(r.DraftValue ?? '') : String(r.PublishedValue ?? '');
      }
      return defaults;
    };

    if (stage === 'Published') {
      return appCache.getOrSet(
        CACHE_KEYS.CMS_PUBLISHED_SETTINGS,
        CACHE_TTL.CMS_PUBLISHED,
        loader
      );
    }
    return loader();
  },

  async getCmsSettingEntries(): Promise<CmsSettingEntry[]> {
    if (!isSqlConfigured()) {
      return store.cmsSettings.map((s) => ({ ...s }));
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool.request().query('SELECT * FROM dbo.CmsSettings');
    return res.recordset.map((r) => ({
      key: String(r.SettingKey),
      category: String(r.Category) as CmsSettingEntry['category'],
      label: String(r.Label),
      draftValue: String(r.DraftValue ?? ''),
      publishedValue: String(r.PublishedValue ?? ''),
      updatedAt: r.UpdatedAt ? new Date(r.UpdatedAt).toISOString() : new Date().toISOString(),
    }));
  },

  async saveCmsSettings(updates: Record<string, string>): Promise<void> {
    const nowIso = new Date().toISOString();
    const sanitizeSetting = (key: string, val: string): string => {
      if (key.endsWith('_logo_url') || key.endsWith('_image_url')) {
        return sanitizeCmsImageUrl(val) || buildDefaultSiteSettingsMap()[key] || '';
      }
      if (key.endsWith('_url')) {
        return sanitizeCmsLinkUrl(val);
      }
      return cleanCmsText(val, 1500);
    };

    if (!isSqlConfigured()) {
      let changed = false;
      for (const entry of store.cmsSettings) {
        if (Object.prototype.hasOwnProperty.call(updates, entry.key)) {
          entry.draftValue = sanitizeSetting(entry.key, updates[entry.key]);
          entry.updatedAt = nowIso;
          changed = true;
        }
      }
      if (changed) markStoreCmsDirty(nowIso);
      return;
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const validEntries = await this.getCmsSettingEntries();
    const validKeys = new Set(validEntries.map((e) => e.key));
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (const [key, rawVal] of Object.entries(updates)) {
        if (!validKeys.has(key)) continue;
        const cleanVal = sanitizeSetting(key, rawVal);
        await new sql.Request(tx)
          .input('SettingKey', sql.NVarChar(100), key)
          .input('DraftValue', sql.NVarChar(sql.MAX), cleanVal)
          .query(`
            UPDATE dbo.CmsSettings
            SET DraftValue = @DraftValue, UpdatedAt = SYSUTCDATETIME()
            WHERE SettingKey = @SettingKey
          `);
      }
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }
    await markSqlCmsDirty(pool);
  },

  async getCmsMedia(category?: CmsMediaCategory | 'all'): Promise<CmsMediaItem[]> {
    const catFilter = category && category !== 'all' ? category : null;
    if (!isSqlConfigured()) {
      return store.cmsMedia
        .filter((m) => !catFilter || m.category === catFilter)
        .slice()
        .sort((a, b) => Number(a.isSeedAsset) - Number(b.isSeedAsset) || b.id - a.id)
        .map((m) => ({ ...m }));
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const req = pool.request();
    let whereSql = '';
    if (catFilter) {
      req.input('Category', sql.NVarChar(40), catFilter);
      whereSql = 'WHERE Category = @Category';
    }
    const res = await req.query(`
      SELECT *
      FROM dbo.CmsMedia
      ${whereSql}
      ORDER BY IsSeedAsset ASC, Id DESC
    `);
    return res.recordset.map(mapCmsMediaRow);
  },

  async getCmsMediaById(id: number): Promise<CmsMediaItem | null> {
    if (!isSqlConfigured()) {
      const m = store.cmsMedia.find((x) => x.id === id);
      return m ? { ...m } : null;
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query('SELECT TOP 1 * FROM dbo.CmsMedia WHERE Id = @Id');
    return res.recordset[0] ? mapCmsMediaRow(res.recordset[0]) : null;
  },

  async createCmsMedia(input: {
    title: string;
    category: CmsMediaCategory;
    filename: string;
    thumbFilename: string | null;
    url: string;
    thumbUrl: string;
    mimeType: string;
    sizeBytes: number;
  }): Promise<CmsMediaItem> {
    const nowIso = new Date().toISOString();
    const cleanTitle = cleanCmsText(input.title, 200) || 'صورة جديدة';
    if (!isSqlConfigured()) {
      const item: CmsMediaItem = {
        id: store.nextId('cmsMedia'),
        title: cleanTitle,
        category: input.category,
        filename: input.filename,
        thumbFilename: input.thumbFilename,
        url: input.url,
        thumbUrl: input.thumbUrl,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        isSeedAsset: false,
        createdAt: nowIso,
      };
      store.cmsMedia.push(item);
      return { ...item };
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Title', sql.NVarChar(250), cleanTitle)
      .input('Category', sql.NVarChar(40), input.category)
      .input('Filename', sql.NVarChar(260), input.filename)
      .input('ThumbFilename', sql.NVarChar(260), input.thumbFilename)
      .input('Url', sql.NVarChar(500), input.url)
      .input('ThumbUrl', sql.NVarChar(500), input.thumbUrl)
      .input('MimeType', sql.NVarChar(100), input.mimeType)
      .input('SizeBytes', sql.Int, input.sizeBytes)
      .query(`
        INSERT INTO dbo.CmsMedia (Title, Category, Filename, ThumbFilename, Url, ThumbUrl, MimeType, SizeBytes, IsSeedAsset, CreatedAt)
        OUTPUT INSERTED.*
        VALUES (@Title, @Category, @Filename, @ThumbFilename, @Url, @ThumbUrl, @MimeType, @SizeBytes, 0, SYSUTCDATETIME())
      `);
    return mapCmsMediaRow(res.recordset[0]);
  },

  async replaceCmsMedia(
    id: number,
    input: {
      title?: string;
      category?: CmsMediaCategory;
      filename: string;
      thumbFilename: string | null;
      url: string;
      thumbUrl: string;
      mimeType: string;
      sizeBytes: number;
    }
  ): Promise<{
    updated: CmsMediaItem;
    oldUrl: string;
    oldFilename: string;
    oldThumbFilename: string | null;
    oldWasSeedAsset: boolean;
    oldStillReferencedInPublished: boolean;
  } | null> {
    const existing = await this.getCmsMediaById(id);
    if (!existing) return null;

    const oldUrl = existing.url;
    const oldFilename = existing.filename;
    const oldThumbFilename = existing.thumbFilename;
    const oldWasSeedAsset = existing.isSeedAsset;
    const nextTitle = input.title ? cleanCmsText(input.title, 200) : existing.title;
    const nextCategory = input.category ?? existing.category;
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      const target = store.cmsMedia.find((m) => m.id === id)!;
      target.title = nextTitle;
      target.category = nextCategory;
      target.filename = input.filename;
      target.thumbFilename = input.thumbFilename;
      target.url = input.url;
      target.thumbUrl = input.thumbUrl;
      target.mimeType = input.mimeType;
      target.sizeBytes = input.sizeBytes;
      target.isSeedAsset = false;

      // Update Draft references only so Published remains intact until Admin clicks Publish
      for (const s of store.cmsSections) {
        if (s.stage === 'Draft') {
          if (s.imageUrl === oldUrl) s.imageUrl = input.url;
          if (s.secondaryImageUrl === oldUrl) s.secondaryImageUrl = input.url;
          if (Array.isArray(s.items) && s.items.includes(oldUrl)) {
            s.items = s.items.map((item) => (item === oldUrl ? input.url : item));
          }
        }
      }
      for (const t of store.cmsTeachers) {
        if (t.stage === 'Draft' && t.imageUrl === oldUrl) {
          t.imageUrl = input.url;
          t.thumbUrl = input.thumbUrl;
        }
      }
      for (const st of store.cmsSettings) {
        if (st.draftValue === oldUrl) {
          st.draftValue = input.url;
        }
      }
      markStoreCmsDirty(nowIso);

      const oldStillReferencedInPublished =
        store.cmsSections.some(
          (s) =>
            s.stage === 'Published' &&
            (s.imageUrl === oldUrl ||
              s.secondaryImageUrl === oldUrl ||
              (Array.isArray(s.items) && s.items.includes(oldUrl)))
        ) ||
        store.cmsTeachers.some((t) => t.stage === 'Published' && t.imageUrl === oldUrl) ||
        store.cmsSettings.some((st) => st.publishedValue === oldUrl);

      return {
        updated: { ...target },
        oldUrl,
        oldFilename,
        oldThumbFilename,
        oldWasSeedAsset,
        oldStillReferencedInPublished,
      };
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const updRes = await new sql.Request(tx)
        .input('Id', sql.Int, id)
        .input('Title', sql.NVarChar(250), nextTitle)
        .input('Category', sql.NVarChar(40), nextCategory)
        .input('Filename', sql.NVarChar(260), input.filename)
        .input('ThumbFilename', sql.NVarChar(260), input.thumbFilename)
        .input('Url', sql.NVarChar(500), input.url)
        .input('ThumbUrl', sql.NVarChar(500), input.thumbUrl)
        .input('MimeType', sql.NVarChar(100), input.mimeType)
        .input('SizeBytes', sql.Int, input.sizeBytes)
        .query(`
          UPDATE dbo.CmsMedia
          SET Title = @Title,
              Category = @Category,
              Filename = @Filename,
              ThumbFilename = @ThumbFilename,
              Url = @Url,
              ThumbUrl = @ThumbUrl,
              MimeType = @MimeType,
              SizeBytes = @SizeBytes,
              IsSeedAsset = 0
          OUTPUT INSERTED.*
          WHERE Id = @Id
        `);

      // Update Draft references only (including gallery URLs inside ItemsJson)
      await new sql.Request(tx)
        .input('OldUrl', sql.NVarChar(500), oldUrl)
        .input('NewUrl', sql.NVarChar(500), input.url)
        .query(`
          UPDATE dbo.CmsSections
          SET ImageUrl = CASE WHEN ImageUrl = @OldUrl THEN @NewUrl ELSE ImageUrl END,
              SecondaryImageUrl = CASE WHEN SecondaryImageUrl = @OldUrl THEN @NewUrl ELSE SecondaryImageUrl END,
              UpdatedAt = SYSUTCDATETIME()
          WHERE Stage = N'Draft' AND (ImageUrl = @OldUrl OR SecondaryImageUrl = @OldUrl)
        `);

      const draftItemsRes = await new sql.Request(tx)
        .input('LikeUrl', sql.NVarChar(510), `%${oldUrl}%`)
        .query(`SELECT Id, ItemsJson FROM dbo.CmsSections WHERE Stage = N'Draft' AND ItemsJson LIKE @LikeUrl`);
      for (const row of draftItemsRes.recordset) {
        try {
          const parsed = JSON.parse(String(row.ItemsJson || '[]'));
          if (Array.isArray(parsed) && parsed.includes(oldUrl)) {
            const updatedItems = parsed.map((v) => (v === oldUrl ? input.url : v));
            await new sql.Request(tx)
              .input('Id', sql.Int, Number(row.Id))
              .input('ItemsJson', sql.NVarChar(sql.MAX), JSON.stringify(updatedItems))
              .query(`UPDATE dbo.CmsSections SET ItemsJson = @ItemsJson, UpdatedAt = SYSUTCDATETIME() WHERE Id = @Id`);
          }
        } catch {
          // Skip malformed JSON
        }
      }

      await new sql.Request(tx)
        .input('OldUrl', sql.NVarChar(500), oldUrl)
        .input('NewUrl', sql.NVarChar(500), input.url)
        .input('NewThumbUrl', sql.NVarChar(500), input.thumbUrl)
        .query(`
          UPDATE dbo.CmsTeachers
          SET ImageUrl = @NewUrl, ThumbUrl = @NewThumbUrl, UpdatedAt = SYSUTCDATETIME()
          WHERE Stage = N'Draft' AND ImageUrl = @OldUrl
        `);

      await new sql.Request(tx)
        .input('OldUrl', sql.NVarChar(500), oldUrl)
        .input('NewUrl', sql.NVarChar(500), input.url)
        .query(`
          UPDATE dbo.CmsSettings
          SET DraftValue = @NewUrl, UpdatedAt = SYSUTCDATETIME()
          WHERE DraftValue = @OldUrl
        `);

      const refCheck = await new sql.Request(tx)
        .input('OldUrl', sql.NVarChar(500), oldUrl)
        .input('LikeUrl', sql.NVarChar(510), `%${oldUrl}%`)
        .query(`
          SELECT
            (SELECT COUNT(*) FROM dbo.CmsSections WHERE Stage = N'Published' AND (ImageUrl = @OldUrl OR SecondaryImageUrl = @OldUrl OR ItemsJson LIKE @LikeUrl))
            + (SELECT COUNT(*) FROM dbo.CmsTeachers WHERE Stage = N'Published' AND ImageUrl = @OldUrl)
            + (SELECT COUNT(*) FROM dbo.CmsSettings WHERE PublishedValue = @OldUrl) AS RefCount
        `);

      await tx.commit();
      await markSqlCmsDirty(pool);
      return {
        updated: mapCmsMediaRow(updRes.recordset[0]),
        oldUrl,
        oldFilename,
        oldThumbFilename,
        oldWasSeedAsset,
        oldStillReferencedInPublished: Number(refCheck.recordset[0]?.RefCount ?? 0) > 0,
      };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async findCmsMediaUsage(url: string): Promise<string[]> {
    const usages: string[] = [];
    if (!url) return usages;
    if (!isSqlConfigured()) {
      for (const s of store.cmsSections) {
        if (
          s.imageUrl === url ||
          s.secondaryImageUrl === url ||
          (Array.isArray(s.items) && s.items.includes(url))
        ) {
          usages.push(`قسم: ${s.title || s.sectionKey} (${s.stage === 'Draft' ? 'مسودة' : 'منشور'})`);
        }
      }
      for (const t of store.cmsTeachers) {
        if (t.imageUrl === url || t.thumbUrl === url) {
          usages.push(`معلم: ${t.name} (${t.stage === 'Draft' ? 'مسودة' : 'منشور'})`);
        }
      }
      for (const st of store.cmsSettings) {
        if (st.draftValue === url || st.publishedValue === url) {
          usages.push(`إعدادات الموقع: ${st.label}`);
        }
      }
      return Array.from(new Set(usages));
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Url', sql.NVarChar(500), url)
      .input('LikeUrl', sql.NVarChar(510), `%${url}%`)
      .query(`
        SELECT N'قسم: ' + Title + N' (' + Stage + N')' AS UsageLabel
        FROM dbo.CmsSections
        WHERE ImageUrl = @Url OR SecondaryImageUrl = @Url OR ItemsJson LIKE @LikeUrl
        UNION
        SELECT N'معلم: ' + Name + N' (' + Stage + N')' AS UsageLabel
        FROM dbo.CmsTeachers
        WHERE ImageUrl = @Url OR ThumbUrl = @Url
        UNION
        SELECT N'إعدادات: ' + Label AS UsageLabel
        FROM dbo.CmsSettings
        WHERE DraftValue = @Url OR PublishedValue = @Url
      `);
    return res.recordset.map((r) => String(r.UsageLabel));
  },

  async deleteCmsMedia(
    id: number
  ): Promise<{ deleted: boolean; reason?: string; item?: CmsMediaItem }> {
    const item = await this.getCmsMediaById(id);
    if (!item) return { deleted: false, reason: 'الملف غير موجود.' };
    if (item.isSeedAsset) {
      return {
        deleted: false,
        reason: 'لا يمكن حذف الأصول الأساسية المضمنة للنظام، يمكنك رفع صورة بديلة أو استبدالها.',
      };
    }
    const usages = await this.findCmsMediaUsage(item.url);
    if (usages.length > 0) {
      return {
        deleted: false,
        reason: `لا يمكن حذف الصورة لأنها مستخدمة حالياً في (${usages.slice(0, 3).join('، ')}).`,
      };
    }

    if (!isSqlConfigured()) {
      const idx = store.cmsMedia.findIndex((m) => m.id === id);
      if (idx === -1) return { deleted: false, reason: 'الملف غير موجود.' };
      store.cmsMedia.splice(idx, 1);
      return { deleted: true, item };
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    await pool.request().input('Id', sql.Int, id).query('DELETE FROM dbo.CmsMedia WHERE Id = @Id');
    return { deleted: true, item };
  },

  async publishAllCmsDrafts(actorName: string): Promise<CmsPublishState> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const draftSections = store.cmsSections
        .filter((s) => s.stage === 'Draft')
        .map((s) => ({ ...s, items: [...s.items], stage: 'Published' as const, updatedAt: nowIso }));
      store.cmsSections.splice(
        0,
        store.cmsSections.length,
        ...store.cmsSections.filter((s) => s.stage === 'Draft'),
        ...draftSections
      );

      const draftTeachers = store.cmsTeachers
        .filter((t) => t.stage === 'Draft')
        .map((t) => ({ ...t, stage: 'Published' as const, updatedAt: nowIso }));
      store.cmsTeachers.splice(
        0,
        store.cmsTeachers.length,
        ...store.cmsTeachers.filter((t) => t.stage === 'Draft'),
        ...draftTeachers
      );

      for (const s of store.cmsSettings) {
        s.publishedValue = s.draftValue;
        s.updatedAt = nowIso;
      }

      store.cmsPublishState.hasUnpublishedChanges = false;
      store.cmsPublishState.lastPublishedAt = nowIso;
      store.cmsPublishState.lastPublishedBy = actorName;
      appCache.invalidatePrefix('cms:published:');
      return { ...store.cmsPublishState };
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx).query(`DELETE FROM dbo.CmsSections WHERE Stage = N'Published'`);
      await new sql.Request(tx).query(`
        INSERT INTO dbo.CmsSections (
          UID, Stage, PageKey, SectionKey, SectionType, Title, Subtitle, Body, ItemsJson,
          ImageUrl, SecondaryImageUrl, VideoUrl, CtaText, CtaUrl, DisplayOrder, IsEnabled, UpdatedAt
        )
        SELECT
          UID, N'Published', PageKey, SectionKey, SectionType, Title, Subtitle, Body, ItemsJson,
          ImageUrl, SecondaryImageUrl, VideoUrl, CtaText, CtaUrl, DisplayOrder, IsEnabled, SYSUTCDATETIME()
        FROM dbo.CmsSections
        WHERE Stage = N'Draft'
      `);

      await new sql.Request(tx).query(`DELETE FROM dbo.CmsTeachers WHERE Stage = N'Published'`);
      await new sql.Request(tx).query(`
        INSERT INTO dbo.CmsTeachers (
          UID, Stage, Name, AcademicTitle, Bio, ImageUrl, ThumbUrl, DisplayOrder, IsVisible, UpdatedAt
        )
        SELECT
          UID, N'Published', Name, AcademicTitle, Bio, ImageUrl, ThumbUrl, DisplayOrder, IsVisible, SYSUTCDATETIME()
        FROM dbo.CmsTeachers
        WHERE Stage = N'Draft'
      `);

      await new sql.Request(tx).query(`
        UPDATE dbo.CmsSettings
        SET PublishedValue = DraftValue, UpdatedAt = SYSUTCDATETIME()
      `);

      await new sql.Request(tx)
        .input('Actor', sql.NVarChar(200), actorName)
        .query(`
          UPDATE dbo.CmsPublishState
          SET HasUnpublishedChanges = 0,
              LastPublishedAt = SYSUTCDATETIME(),
              LastPublishedBy = @Actor
          WHERE Id = 1
        `);

      await tx.commit();
      appCache.invalidatePrefix('cms:published:');
      return this.getCmsPublishState();
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async discardCmsDrafts(): Promise<CmsPublishState> {
    const nowIso = new Date().toISOString();
    if (!isSqlConfigured()) {
      const publishedSections = store.cmsSections
        .filter((s) => s.stage === 'Published')
        .map((s) => ({ ...s, items: [...s.items], stage: 'Draft' as const, updatedAt: nowIso }));
      store.cmsSections.splice(
        0,
        store.cmsSections.length,
        ...publishedSections,
        ...store.cmsSections.filter((s) => s.stage === 'Published')
      );

      const publishedTeachers = store.cmsTeachers
        .filter((t) => t.stage === 'Published')
        .map((t) => ({ ...t, stage: 'Draft' as const, updatedAt: nowIso }));
      store.cmsTeachers.splice(
        0,
        store.cmsTeachers.length,
        ...publishedTeachers,
        ...store.cmsTeachers.filter((t) => t.stage === 'Published')
      );

      for (const s of store.cmsSettings) {
        s.draftValue = s.publishedValue;
        s.updatedAt = nowIso;
      }

      store.cmsPublishState.hasUnpublishedChanges = false;
      store.cmsPublishState.lastDraftUpdatedAt = null;
      return { ...store.cmsPublishState };
    }

    await ensureCmsTables();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx).query(`DELETE FROM dbo.CmsSections WHERE Stage = N'Draft'`);
      await new sql.Request(tx).query(`
        INSERT INTO dbo.CmsSections (
          UID, Stage, PageKey, SectionKey, SectionType, Title, Subtitle, Body, ItemsJson,
          ImageUrl, SecondaryImageUrl, VideoUrl, CtaText, CtaUrl, DisplayOrder, IsEnabled, UpdatedAt
        )
        SELECT
          UID, N'Draft', PageKey, SectionKey, SectionType, Title, Subtitle, Body, ItemsJson,
          ImageUrl, SecondaryImageUrl, VideoUrl, CtaText, CtaUrl, DisplayOrder, IsEnabled, SYSUTCDATETIME()
        FROM dbo.CmsSections
        WHERE Stage = N'Published'
      `);

      await new sql.Request(tx).query(`DELETE FROM dbo.CmsTeachers WHERE Stage = N'Draft'`);
      await new sql.Request(tx).query(`
        INSERT INTO dbo.CmsTeachers (
          UID, Stage, Name, AcademicTitle, Bio, ImageUrl, ThumbUrl, DisplayOrder, IsVisible, UpdatedAt
        )
        SELECT
          UID, N'Draft', Name, AcademicTitle, Bio, ImageUrl, ThumbUrl, DisplayOrder, IsVisible, SYSUTCDATETIME()
        FROM dbo.CmsTeachers
        WHERE Stage = N'Published'
      `);

      await new sql.Request(tx).query(`
        UPDATE dbo.CmsSettings
        SET DraftValue = PublishedValue, UpdatedAt = SYSUTCDATETIME()
      `);

      await new sql.Request(tx).query(`
        UPDATE dbo.CmsPublishState
        SET HasUnpublishedChanges = 0,
            LastDraftUpdatedAt = NULL
        WHERE Id = 1
      `);

      await tx.commit();
      return this.getCmsPublishState();
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  // =========================================================================
  // Role-Scoped Smart Search & Autocomplete (Arabic + English Normalized)
  // =========================================================================

  async searchUnified(params: {
    role: string;
    userId: number;
    studentGradeId: number | null;
    query: string;
    entity: SearchEntityType;
    gradeId?: number | null;
    year?: number | null;
    round?: number | null;
    isPublished?: 'all' | '1' | '0';
    roleId?: number | null;
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<{
    paged: PagedResult<UnifiedSearchItem>;
    entityCounts: Record<string, number>;
  }> {
    const allowedEntities = getAllowedSearchEntitiesForRole(params.role);
    const requestedEntity: SearchEntityType = allowedEntities.includes(params.entity)
      ? params.entity
      : 'all';
    const queryNorm = normalizeSearchText(params.query);
    const filterGradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;
    const filterYear = params.year && params.year > 0 ? params.year : null;
    const filterRound = params.round === 1 || params.round === 2 ? params.round : null;
    const filterPub = params.isPublished ?? 'all';
    const filterRoleId = params.roleId && params.roleId > 0 ? params.roleId : null;

    const shouldRun = (e: Exclude<SearchEntityType, 'all'>) =>
      allowedEntities.includes(e) && (requestedEntity === 'all' || requestedEntity === e);

    // Enforce Student scope: Student can only search subjects/books in own grade, public teachers, and own published grades
    const effectiveGradeIdForStudentScoped =
      params.role === 'Student' && params.studentGradeId
        ? params.studentGradeId
        : filterGradeId;

    const candidates: UnifiedSearchItem[] = [];
    const seenKeys = new Set<string>();
    const addCandidate = (item: UnifiedSearchItem) => {
      if (seenKeys.has(item.key)) return;
      seenKeys.add(item.key);
      candidates.push(item);
    };

    if (!isSqlConfigured()) {
      // 1. Students & Users (Admin only)
      if (shouldRun('students') || shouldRun('users')) {
        for (const rawU of store.users) {
          const u = store.hydrateUser(rawU);
          const isStudent = u.roleId === 3;
          const entityType: 'students' | 'users' = isStudent ? 'students' : 'users';
          if (!shouldRun(entityType)) continue;
          if (filterGradeId && u.gradeId !== filterGradeId) continue;
          if (filterRoleId && u.roleId !== filterRoleId) continue;
          if (filterYear || filterRound || filterPub !== 'all') {
            if (requestedEntity === 'grades') continue;
          }

          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: u.fullName,
            exactIdentifiers: [u.code, u.nationalId, u.email],
            secondaryTexts: [u.grade?.name, u.role?.name],
            baseWeight: isStudent ? 25 : 20,
          });
          if (rel <= 0) continue;

          const thumb =
            buildThumbAvatarUrl(u.id, u.profilePicture) ||
            buildAvatarUrl(u.id, u.profilePicture) ||
            `/Account/Avatar/${encodeOpaqueId('avatar', u.id)}`;
          const isGrad = isStudent && u.academicStatus === 'Graduate';
          const stuToken = encodeOpaqueId('student', u.id);
          addCandidate({
            key: `user:${u.id}`,
            entityType,
            entityLabel: isGrad ? 'خريج' : isStudent ? 'طالب' : u.role?.name === 'Doctor' ? 'عضو هيئة تدريس' : 'إدارة / مستخدم',
            title: u.fullName,
            subtitle: `الكود: ${u.code}${u.grade ? ` • الفرقة ${u.grade.name}` : ''}`,
            meta: `${u.email} • الرقم القومي: ${u.nationalId}`,
            badgeText: isGrad ? 'خريج' : isStudent ? 'طالب' : u.role?.name || 'مستخدم',
            badgeClass: isGrad ? 'bg-dark' : isStudent ? 'bg-primary' : 'bg-secondary',
            url: isGrad ? `/Admin/Graduates/${stuToken}` : `/Students/Edit/${stuToken}`,
            thumbUrl: thumb,
            relevanceScore: rel,
          });
        }
      }

      // 2. Public Published Teachers (Admin / Doctor / Student)
      if (shouldRun('teachers') && !filterYear && !filterRound && !filterRoleId) {
        const teachers = await this.getCmsTeachers('Published', false);
        for (const t of teachers) {
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: t.name,
            secondaryTexts: [t.academicTitle, t.bio],
            baseWeight: 18,
          });
          if (rel <= 0) continue;
          addCandidate({
            key: `teacher:${t.uid}`,
            entityType: 'teachers',
            entityLabel: getEntityArabicLabel('teachers'),
            title: t.name,
            subtitle: t.academicTitle || 'عضو هيئة تدريس',
            meta: t.bio.split('\n')[0] || '',
            badgeText: 'هيئة التدريس',
            badgeClass: 'bg-info text-dark',
            url: params.role === 'Admin' ? '/Admin/WebsiteSetup?tab=teachers' : '/Home/Teachers',
            thumbUrl: t.thumbUrl || t.imageUrl || null,
            relevanceScore: rel,
          });
        }
      }

      // 3. Subjects
      if (shouldRun('subjects') && !filterYear && !filterRound && !filterRoleId) {
        const allSubjects = await this.getAllSubjects();
        for (const s of allSubjects) {
          if (effectiveGradeIdForStudentScoped && s.gradeId !== effectiveGradeIdForStudentScoped) continue;
          if (filterGradeId && s.gradeId !== filterGradeId) continue;
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: s.name,
            secondaryTexts: [s.grade?.name],
            baseWeight: 15,
          });
          if (rel <= 0) continue;
          addCandidate({
            key: `subject:${s.id}`,
            entityType: 'subjects',
            entityLabel: getEntityArabicLabel('subjects'),
            title: s.name,
            subtitle: `الفرقة ${s.grade?.name ?? s.gradeId}`,
            meta: `النهاية العظمى: ${s.maxScore} • الصغرى: ${s.minScore}`,
            badgeText: 'مادة دراسية',
            badgeClass: 'bg-success',
            url:
              params.role === 'Admin'
                ? `/Subjects?q=${encodeURIComponent(s.name)}`
                : params.role === 'Student'
                  ? '/Student/Subjects'
                  : '/Home/Index',
            thumbUrl: null,
            relevanceScore: rel,
          });
        }
      }

      // 4. Books
      if (shouldRun('books') && !filterYear && !filterRound && !filterRoleId) {
        for (const rawB of store.books) {
          const b = store.hydrateBook(rawB);
          if (effectiveGradeIdForStudentScoped && b.gradeId !== effectiveGradeIdForStudentScoped) continue;
          if (filterGradeId && b.gradeId !== filterGradeId) continue;
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: b.title,
            secondaryTexts: [b.subject?.name, b.grade?.name],
            baseWeight: 14,
          });
          if (rel <= 0) continue;
          addCandidate({
            key: `book:${b.id}`,
            entityType: 'books',
            entityLabel: getEntityArabicLabel('books'),
            title: b.title,
            subtitle: `${b.subject?.name ?? 'مقرر'} • الفرقة ${b.grade?.name ?? b.gradeId}`,
            meta: 'كتاب PDF',
            badgeText: 'كتاب',
            badgeClass: 'bg-warning text-dark',
            url: params.role === 'Student' ? '/Student/Books' : `/Books?q=${encodeURIComponent(b.title)}`,
            thumbUrl: null,
            relevanceScore: rel,
          });
        }
      }

      // 5. Grades (Admin: all grades; Student: OWN published grades ONLY)
      if (shouldRun('grades')) {
        for (const rawG of store.studentSubjectGrades) {
          if (params.role === 'Student') {
            if (rawG.studentId !== params.userId || !rawG.isPublished) continue;
          }
          if (filterGradeId && rawG.gradeId !== filterGradeId) continue;
          const gYear = normalizeStoredAcademicYear(rawG.year);
          if (filterYear && gYear !== filterYear) continue;
          if (filterRound && rawG.round !== filterRound) continue;
          if (filterPub === '1' && !rawG.isPublished) continue;
          if (filterPub === '0' && rawG.isPublished) continue;
          const g = store.hydrateGradeRecord(rawG);
          const gYearLabel = formatAcademicYearLabel(gYear);
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText:
              params.role === 'Admin'
                ? `${g.student?.fullName ?? ''} — ${g.subject?.name ?? ''}`
                : g.subject?.name ?? 'مادة',
            exactIdentifiers: params.role === 'Admin' ? [g.student?.code, String(gYear), gYearLabel] : [String(gYear), gYearLabel],
            secondaryTexts: [g.subject?.name, g.grade?.name, g.round === 2 ? 'الدور الثاني' : 'الدور الأول'],
            baseWeight: 12,
          });
          if (rel <= 0) continue;
          const maxS = g.subject?.maxScore ?? 100;
          const minS = g.subject?.minScore ?? 50;
          const passed = g.score >= minS;
          addCandidate({
            key: `grade:${g.id}`,
            entityType: 'grades',
            entityLabel: getEntityArabicLabel('grades'),
            title:
              params.role === 'Admin'
                ? `${g.student?.fullName ?? 'طالب'} — ${g.subject?.name ?? 'مادة'}`
                : `${g.subject?.name ?? 'مادة'} (${gYearLabel})`,
            subtitle: `الدرجة: ${g.score} / ${maxS} • ${g.round === 2 ? 'الدور الثاني' : 'الدور الأول'} • ${gYearLabel}`,
            meta: `${g.grade?.name ?? ''} • ${g.isPublished ? 'منشورة' : 'قيد المراجعة'}`,
            badgeText: passed ? 'ناجح' : 'راسب',
            badgeClass: passed ? 'bg-success' : 'bg-danger',
            url:
              params.role === 'Admin'
                ? `/Admin/AllStudentsGrades?q=${encodeURIComponent(g.student?.code || g.student?.fullName || '')}`
                : `/Student/Grades?year=${gYear}`,
            thumbUrl: null,
            relevanceScore: rel,
          });
        }
      }

      // 6. Admissions (Admin only)
      if (shouldRun('admissions') && !filterYear && !filterRound && !filterRoleId) {
        for (const r of store.admissionRequests) {
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: r.fullName,
            exactIdentifiers: [r.requestCode, r.phone, r.normalizedPhone],
            secondaryTexts: [r.church, r.diocese, r.qualification],
            baseWeight: 16,
          });
          if (rel <= 0) continue;
          const statusLabel =
            r.status === 'Accepted' ? 'مقبول' : r.status === 'Rejected' ? 'مرفوض' : 'قيد المراجعة';
          const badgeClass =
            r.status === 'Accepted'
              ? 'bg-success'
              : r.status === 'Rejected'
                ? 'bg-danger'
                : 'bg-warning text-dark';
          addCandidate({
            key: `admission:${r.id}`,
            entityType: 'admissions',
            entityLabel: getEntityArabicLabel('admissions'),
            title: r.fullName,
            subtitle: `رقم الطلب: ${r.requestCode} • الهاتف: ${r.phone}`,
            meta: `${r.church} — ${r.diocese}`,
            badgeText: statusLabel,
            badgeClass,
            url: `/Admin/Admissions/${encodeOpaqueId('admission', r.id)}`,
            thumbUrl: null,
            relevanceScore: rel,
          });
        }
      }
    } else {
      // SQL Server pushdown queries with TOP limits per category + SQL-side Arabic normalization
      await ensureUserProfileSchema();
      const pool = await getSqlPool();
      const qLike = queryNorm ? `%${queryNorm}%` : null;

      // 1. Students & Users (Admin only)
      if ((shouldRun('students') || shouldRun('users')) && !filterYear && !filterRound && filterPub === 'all') {
        const req = pool.request();
        const conds: string[] = [];
        if (filterGradeId) {
          req.input('GradeId', sql.Int, filterGradeId);
          conds.push('u.GradeId = @GradeId');
        }
        if (filterRoleId) {
          req.input('RoleId', sql.Int, filterRoleId);
          conds.push('u.RoleId = @RoleId');
        } else if (shouldRun('students') && !shouldRun('users')) {
          conds.push('u.RoleId = 3');
        } else if (!shouldRun('students') && shouldRun('users')) {
          conds.push('u.RoleId <> 3');
        }
        if (qLike) {
          req.input('Q', sql.NVarChar(250), qLike);
          conds.push(
            `(${sqlNormalizeExpr('u.FullName')} LIKE @Q OR LOWER(u.Code) LIKE @Q OR LOWER(u.NationalId) LIKE @Q OR LOWER(u.Email) LIKE @Q)`
          );
        }
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const userRows = await req.query(`
          SELECT TOP 60 u.Id, u.Code, u.FullName, u.NationalId, u.Email, u.RoleId, u.GradeId, u.ProfilePicture,
                 u.AcademicStatus, u.GraduationDate, u.GraduationYear, u.GraduationNotes,
                 r.Name AS RoleName, g.Name AS GradeName
          FROM dbo.Users u
          LEFT JOIN dbo.Roles r ON u.RoleId = r.Id
          LEFT JOIN dbo.Grades g ON u.GradeId = g.Id
          ${whereSql}
          ORDER BY u.Id DESC
        `);

        for (const r of userRows.recordset) {
          const u = mapHydratedUserRow(r);
          const isStudent = u.roleId === 3;
          const entityType: 'students' | 'users' = isStudent ? 'students' : 'users';
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: u.fullName,
            exactIdentifiers: [u.code, u.nationalId, u.email],
            secondaryTexts: [u.grade?.name, u.role?.name],
            baseWeight: isStudent ? 25 : 20,
          });
          if (queryNorm && rel <= 0) continue;
          const thumb =
            buildThumbAvatarUrl(u.id, u.profilePicture) ||
            buildAvatarUrl(u.id, u.profilePicture) ||
            `/Account/Avatar/${encodeOpaqueId('avatar', u.id)}`;
          const isGrad = isStudent && u.academicStatus === 'Graduate';
          const stuToken = encodeOpaqueId('student', u.id);
          addCandidate({
            key: `user:${u.id}`,
            entityType,
            entityLabel: isGrad ? 'خريج' : isStudent ? 'طالب' : u.role?.name === 'Doctor' ? 'عضو هيئة تدريس' : 'إدارة / مستخدم',
            title: u.fullName,
            subtitle: `الكود: ${u.code}${u.grade ? ` • الفرقة ${u.grade.name}` : ''}`,
            meta: `${u.email} • الرقم القومي: ${u.nationalId}`,
            badgeText: isGrad ? 'خريج' : isStudent ? 'طالب' : u.role?.name || 'مستخدم',
            badgeClass: isGrad ? 'bg-dark' : isStudent ? 'bg-primary' : 'bg-secondary',
            url: isGrad ? `/Admin/Graduates/${stuToken}` : `/Students/Edit/${stuToken}`,
            thumbUrl: thumb,
            relevanceScore: rel || 20,
          });
        }
      }

      // 2. Public Published Teachers (cached, tiny list)
      if (shouldRun('teachers') && !filterYear && !filterRound && !filterRoleId) {
        const teachers = await this.getCmsTeachers('Published', false);
        for (const t of teachers) {
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: t.name,
            secondaryTexts: [t.academicTitle, t.bio],
            baseWeight: 18,
          });
          if (rel <= 0) continue;
          addCandidate({
            key: `teacher:${t.uid}`,
            entityType: 'teachers',
            entityLabel: getEntityArabicLabel('teachers'),
            title: t.name,
            subtitle: t.academicTitle || 'عضو هيئة تدريس',
            meta: t.bio.split('\n')[0] || '',
            badgeText: 'هيئة التدريس',
            badgeClass: 'bg-info text-dark',
            url: params.role === 'Admin' ? '/Admin/WebsiteSetup?tab=teachers' : '/Home/Teachers',
            thumbUrl: t.thumbUrl || t.imageUrl || null,
            relevanceScore: rel,
          });
        }
      }

      // 3. Subjects (cached)
      if (shouldRun('subjects') && !filterYear && !filterRound && !filterRoleId) {
        const allSubjects = await this.getAllSubjects();
        for (const s of allSubjects) {
          if (effectiveGradeIdForStudentScoped && s.gradeId !== effectiveGradeIdForStudentScoped) continue;
          if (filterGradeId && s.gradeId !== filterGradeId) continue;
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: s.name,
            secondaryTexts: [s.grade?.name],
            baseWeight: 15,
          });
          if (rel <= 0) continue;
          addCandidate({
            key: `subject:${s.id}`,
            entityType: 'subjects',
            entityLabel: getEntityArabicLabel('subjects'),
            title: s.name,
            subtitle: `الفرقة ${s.grade?.name ?? s.gradeId}`,
            meta: `النهاية العظمى: ${s.maxScore} • الصغرى: ${s.minScore}`,
            badgeText: 'مادة دراسية',
            badgeClass: 'bg-success',
            url:
              params.role === 'Admin'
                ? `/Subjects?q=${encodeURIComponent(s.name)}`
                : params.role === 'Student'
                  ? '/Student/Subjects'
                  : '/Home/Index',
            thumbUrl: null,
            relevanceScore: rel,
          });
        }
      }

      // 4. Books (SQL filtered TOP 60)
      if (shouldRun('books') && !filterYear && !filterRound && !filterRoleId) {
        const req = pool.request();
        const conds: string[] = [];
        const effGrade = effectiveGradeIdForStudentScoped || filterGradeId;
        if (effGrade) {
          req.input('GradeId', sql.Int, effGrade);
          conds.push('b.GradeId = @GradeId');
        }
        if (qLike) {
          req.input('Q', sql.NVarChar(250), qLike);
          conds.push(`(${sqlNormalizeExpr('b.Title')} LIKE @Q OR ${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q)`);
        }
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const bookRows = await req.query(`
          SELECT TOP 60 b.*, g.Name AS GradeName, s.Name AS SubjectName,
                 s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore
          FROM dbo.Books b
          LEFT JOIN dbo.Grades g ON b.GradeId = g.Id
          LEFT JOIN dbo.Subjects s ON b.SubjectId = s.Id
          ${whereSql}
          ORDER BY b.Id DESC
        `);
        for (const r of bookRows.recordset) {
          const b = mapBookRow(r);
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: b.title,
            secondaryTexts: [b.subject?.name, b.grade?.name],
            baseWeight: 14,
          });
          if (queryNorm && rel <= 0) continue;
          addCandidate({
            key: `book:${b.id}`,
            entityType: 'books',
            entityLabel: getEntityArabicLabel('books'),
            title: b.title,
            subtitle: `${b.subject?.name ?? 'مقرر'} • الفرقة ${b.grade?.name ?? b.gradeId}`,
            meta: 'كتاب PDF',
            badgeText: 'كتاب',
            badgeClass: 'bg-warning text-dark',
            url: params.role === 'Student' ? '/Student/Books' : `/Books?q=${encodeURIComponent(b.title)}`,
            thumbUrl: null,
            relevanceScore: rel || 14,
          });
        }
      }

      // 5. Grades (SQL filtered TOP 60; Student restricted to own published records ONLY)
      if (shouldRun('grades') && !filterRoleId) {
        await ensureAcademicYearReconciled();
        const caps = await getGradeSchemaCaps();
        const roundCol = caps.hasRound ? 'ssg.[Round] AS [Round]' : '1 AS [Round]';
        const pubCol = caps.hasIsPublished ? 'ssg.IsPublished AS IsPublished' : 'CAST(1 AS BIT) AS IsPublished';
        const req = pool.request();
        const conds: string[] = [];
        if (params.role === 'Student') {
          req.input('SelfId', sql.Int, params.userId);
          conds.push('ssg.StudentId = @SelfId');
          if (caps.hasIsPublished) conds.push('ssg.IsPublished = 1');
        }
        if (filterGradeId) {
          req.input('GradeId', sql.Int, filterGradeId);
          conds.push('ssg.GradeId = @GradeId');
        }
        if (filterYear) {
          req.input('Year', sql.Int, filterYear);
          conds.push('CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END = @Year');
        }
        if (filterRound && caps.hasRound) {
          req.input('Round', sql.Int, filterRound);
          conds.push('ssg.[Round] = @Round');
        }
        if (filterPub === '1' && caps.hasIsPublished) conds.push('ssg.IsPublished = 1');
        if (filterPub === '0' && caps.hasIsPublished) conds.push('ssg.IsPublished = 0');
        if (qLike) {
          req.input('Q', sql.NVarChar(250), qLike);
          if (params.role === 'Admin') {
            conds.push(
              `(${sqlNormalizeExpr("ISNULL(u.FullName, N'')")} LIKE @Q OR LOWER(ISNULL(u.Code, N'')) LIKE @Q OR ${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q OR CAST(CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END AS NVARCHAR(10)) LIKE @Q)`
            );
          } else {
            conds.push(
              `(${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q OR CAST(CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END AS NVARCHAR(10)) LIKE @Q)`
            );
          }
        }
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const gRows = await req.query(`
          SELECT TOP 60 ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.[Year],
                 ${roundCol}, ${pubCol},
                 u.Code AS StudentCode, u.FullName AS StudentFullName,
                 u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
                 u.ProfilePicture AS StudentProfilePicture,
                 s.Name AS SubjectName, s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore, s.GradeId AS SubjectGradeId,
                 g.Name AS GradeName
          FROM dbo.StudentSubjectGrades ssg
          LEFT JOIN dbo.Users u ON ssg.StudentId = u.Id
          LEFT JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
          LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
          ${whereSql}
          ORDER BY ssg.Id DESC
        `);

        for (const r of gRows.recordset) {
          const g = mapGradeRecordRow(r);
          const gYearLabel = formatAcademicYearLabel(g.year);
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText:
              params.role === 'Admin'
                ? `${g.student?.fullName ?? ''} — ${g.subject?.name ?? ''}`
                : g.subject?.name ?? 'مادة',
            exactIdentifiers: params.role === 'Admin' ? [g.student?.code, String(g.year), gYearLabel] : [String(g.year), gYearLabel],
            secondaryTexts: [g.subject?.name, g.grade?.name],
            baseWeight: 12,
          });
          if (queryNorm && rel <= 0) continue;
          const maxS = g.subject?.maxScore ?? 100;
          const minS = g.subject?.minScore ?? 50;
          const passed = g.score >= minS;
          addCandidate({
            key: `grade:${g.id}`,
            entityType: 'grades',
            entityLabel: getEntityArabicLabel('grades'),
            title:
              params.role === 'Admin'
                ? `${g.student?.fullName ?? 'طالب'} — ${g.subject?.name ?? 'مادة'}`
                : `${g.subject?.name ?? 'مادة'} (${gYearLabel})`,
            subtitle: `الدرجة: ${g.score} / ${maxS} • ${g.round === 2 ? 'الدور الثاني' : 'الدور الأول'} • ${gYearLabel}`,
            meta: `${g.grade?.name ?? ''} • ${g.isPublished ? 'منشورة' : 'قيد المراجعة'}`,
            badgeText: passed ? 'ناجح' : 'راسب',
            badgeClass: passed ? 'bg-success' : 'bg-danger',
            url:
              params.role === 'Admin'
                ? `/Admin/AllStudentsGrades?q=${encodeURIComponent(g.student?.code || g.student?.fullName || '')}`
                : `/Student/Grades?year=${g.year}`,
            thumbUrl: null,
            relevanceScore: rel || 12,
          });
        }
      }

      // 6. Admissions (Admin only)
      if (shouldRun('admissions') && !filterYear && !filterRound && !filterRoleId) {
        await ensureAdmissionTables();
        const req = pool.request();
        let whereSql = '';
        if (qLike) {
          req.input('Q', sql.NVarChar(250), qLike);
          whereSql = `WHERE ${sqlNormalizeExpr('FullName')} LIKE @Q OR Phone LIKE @Q OR NormalizedPhone LIKE @Q OR LOWER(RequestCode) LIKE @Q OR ${sqlNormalizeExpr('Church')} LIKE @Q`;
        }
        const admRows = await req.query(`
          SELECT TOP 60 * FROM dbo.AdmissionRequests ${whereSql} ORDER BY SubmittedAt DESC, Id DESC
        `);
        for (const raw of admRows.recordset) {
          const r = mapAdmissionRow(raw);
          const rel = scoreSearchMatch({
            queryNorm,
            primaryText: r.fullName,
            exactIdentifiers: [r.requestCode, r.phone, r.normalizedPhone],
            secondaryTexts: [r.church, r.diocese, r.qualification],
            baseWeight: 16,
          });
          if (queryNorm && rel <= 0) continue;
          const statusLabel =
            r.status === 'Accepted' ? 'مقبول' : r.status === 'Rejected' ? 'مرفوض' : 'قيد المراجعة';
          const badgeClass =
            r.status === 'Accepted'
              ? 'bg-success'
              : r.status === 'Rejected'
                ? 'bg-danger'
                : 'bg-warning text-dark';
          addCandidate({
            key: `admission:${r.id}`,
            entityType: 'admissions',
            entityLabel: getEntityArabicLabel('admissions'),
            title: r.fullName,
            subtitle: `رقم الطلب: ${r.requestCode} • الهاتف: ${r.phone}`,
            meta: `${r.church} — ${r.diocese}`,
            badgeText: statusLabel,
            badgeClass,
            url: `/Admin/Admissions/${encodeOpaqueId('admission', r.id)}`,
            thumbUrl: null,
            relevanceScore: rel || 16,
          });
        }
      }
    }

    candidates.sort((a, b) => b.relevanceScore - a.relevanceScore || a.title.localeCompare(b.title, 'ar'));

    const entityCounts: Record<string, number> = { all: candidates.length };
    for (const item of candidates) {
      entityCounts[item.entityType] = (entityCounts[item.entityType] ?? 0) + 1;
    }

    return {
      paged: sliceInMemoryPage(candidates, params.page, params.pageSize),
      entityCounts,
    };
  },

  async searchSuggestions(params: {
    role: string;
    userId: number;
    studentGradeId: number | null;
    query: string;
    limit?: number;
  }): Promise<SearchSuggestionItem[]> {
    const limit = Math.min(Math.max(1, params.limit ?? 8), 15);
    const { paged } = await this.searchUnified({
      role: params.role,
      userId: params.userId,
      studentGradeId: params.studentGradeId,
      query: params.query,
      entity: 'all',
      page: 1,
      pageSize: 20,
    });
    return paged.items.slice(0, limit).map((item) => ({
      id: item.key,
      entityType: item.entityType,
      entityLabel: item.entityLabel,
      title: item.title,
      subtitle: item.subtitle,
      meta: item.meta,
      url: item.url,
      thumbUrl: item.thumbUrl,
      score: item.relevanceScore,
    }));
  },

  // =========================================================================
  // STUDENT ADMISSION PROFILE, EXCEL STUDENT IMPORT & GRADUATES REPOSITORY
  // =========================================================================

  async getStudentAdmissionRequiredConfig(): Promise<StudentAdmissionRequiredConfig> {
    if (!isSqlConfigured()) {
      return { ...store.studentAdmissionFieldConfig };
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Key', sql.NVarChar(100), 'student_admission_required_fields')
      .query('SELECT TOP 1 PublishedValue FROM dbo.CmsSettings WHERE SettingKey = @Key');
    const raw = res.recordset[0]?.PublishedValue;
    if (!raw) return { ...DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG };
    try {
      const parsed = JSON.parse(String(raw)) as Partial<StudentAdmissionRequiredConfig>;
      const merged: StudentAdmissionRequiredConfig = { ...DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG };
      for (const k of Object.keys(merged) as Array<keyof StudentAdmissionRequiredConfig>) {
        if (typeof parsed[k] === 'boolean') merged[k] = parsed[k]!;
      }
      return merged;
    } catch {
      return { ...DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG };
    }
  },

  async saveStudentAdmissionRequiredConfig(
    config: Partial<StudentAdmissionRequiredConfig>
  ): Promise<StudentAdmissionRequiredConfig> {
    const merged: StudentAdmissionRequiredConfig = { ...DEFAULT_STUDENT_ADMISSION_REQUIRED_CONFIG };
    for (const k of Object.keys(merged) as Array<keyof StudentAdmissionRequiredConfig>) {
      merged[k] = Boolean(config[k]);
    }
    if (!isSqlConfigured()) {
      Object.assign(store.studentAdmissionFieldConfig, merged);
      return { ...store.studentAdmissionFieldConfig };
    }
    await ensureCmsTables();
    const pool = await getSqlPool();
    const jsonVal = JSON.stringify(merged);
    await pool
      .request()
      .input('SettingKey', sql.NVarChar(100), 'student_admission_required_fields')
      .input('Category', sql.NVarChar(40), 'general')
      .input('Label', sql.NVarChar(200), 'إعدادات الحقول المطلوبة لبيانات طلب الالتحاق')
      .input('Val', sql.NVarChar(sql.MAX), jsonVal)
      .query(`
        IF EXISTS (SELECT 1 FROM dbo.CmsSettings WHERE SettingKey = @SettingKey)
        BEGIN
            UPDATE dbo.CmsSettings SET DraftValue = @Val, PublishedValue = @Val, UpdatedAt = SYSUTCDATETIME()
            WHERE SettingKey = @SettingKey;
        END
        ELSE
        BEGIN
            INSERT INTO dbo.CmsSettings (SettingKey, Category, Label, DraftValue, PublishedValue, UpdatedAt)
            VALUES (@SettingKey, @Category, @Label, @Val, @Val, SYSUTCDATETIME());
        END;
      `);
    return merged;
  },

  async getStudentAdmissionProfile(studentId: number): Promise<StudentAdmissionProfile | null> {
    if (!Number.isInteger(studentId) || studentId <= 0) return null;
    if (!isSqlConfigured()) {
      const p = store.studentAdmissionProfiles.find((x) => x.studentId === studentId);
      return p ? { ...p, documents: [...p.documents] } : null;
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('StudentId', sql.Int, studentId)
      .query('SELECT TOP 1 * FROM dbo.StudentAdmissionProfiles WHERE StudentId = @StudentId');
    const r = res.recordset[0];
    if (!r) return null;
    let docs: StudentAdmissionDocument[] = [];
    try {
      const parsed = JSON.parse(String(r.DocumentsJson ?? '[]'));
      if (Array.isArray(parsed)) docs = parsed;
    } catch {
      docs = [];
    }
    return {
      studentId: Number(r.StudentId),
      applicationNumber: String(r.ApplicationNumber ?? ''),
      applicationDate: String(r.ApplicationDate ?? ''),
      fullNameEnglish: String(r.FullNameEnglish ?? ''),
      dateOfBirth: String(r.DateOfBirth ?? ''),
      placeOfBirth: String(r.PlaceOfBirth ?? ''),
      gender: String(r.Gender ?? ''),
      address: String(r.Address ?? ''),
      mobileNumber: String(r.MobileNumber ?? ''),
      parentName: String(r.ParentName ?? ''),
      parentMobile: String(r.ParentMobile ?? ''),
      previousQualification: String(r.PreviousQualification ?? ''),
      previousSchool: String(r.PreviousSchool ?? ''),
      churchName: String(r.ChurchName ?? ''),
      diocese: String(r.Diocese ?? ''),
      confessionFather: String(r.ConfessionFather ?? ''),
      admissionNotes: String(r.AdmissionNotes ?? ''),
      admissionStatus: (String(r.AdmissionStatus ?? 'Accepted') as 'Pending' | 'Accepted' | 'Rejected'),
      sourceAdmissionRequestId:
        r.SourceAdmissionRequestId !== null && r.SourceAdmissionRequestId !== undefined
          ? Number(r.SourceAdmissionRequestId)
          : null,
      documents: docs,
      createdAt: r.CreatedAtUtc ? new Date(r.CreatedAtUtc).toISOString() : new Date().toISOString(),
      updatedAt: r.UpdatedAtUtc ? new Date(r.UpdatedAtUtc).toISOString() : new Date().toISOString(),
    };
  },

  async updateUserWithAdmission(
    id: number,
    input: {
      user: {
        fullName: string;
        code: string;
        nationalId: string;
        email: string;
        roleId: number;
        gradeId: number | null;
        academicStatus?: AcademicStatus;
      };
      admission?: StudentAdmissionFormValues | null;
      addedDocuments?: StudentAdmissionDocument[];
    }
  ): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const addedDocs = input.addedDocuments ?? [];

    if (!isSqlConfigured()) {
      const existing = store.getUser(id);
      if (!existing) return false;
      existing.fullName = input.user.fullName;
      existing.code = input.user.code;
      existing.nationalId = input.user.nationalId;
      existing.email = input.user.email;
      existing.roleId = input.user.roleId;
      existing.gradeId = input.user.gradeId;
      if (input.user.academicStatus && existing.academicStatus !== 'Graduate') {
        existing.academicStatus = input.user.academicStatus;
      }

      if (input.admission || addedDocs.length > 0) {
        const existingProf = store.studentAdmissionProfiles.find((p) => p.studentId === id);
        if (existingProf) {
          if (input.admission) {
            Object.assign(existingProf, input.admission);
          }
          existingProf.documents.push(...addedDocs);
          existingProf.updatedAt = nowIso;
        } else if (input.admission) {
          store.studentAdmissionProfiles.push({
            studentId: id,
            ...input.admission,
            sourceAdmissionRequestId: null,
            documents: [...addedDocs],
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }
      appCache.invalidate(CACHE_KEYS.userById(id));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const uRes = await new sql.Request(tx)
        .input('Id', sql.Int, id)
        .input('FullName', sql.NVarChar(256), input.user.fullName)
        .input('Code', sql.NVarChar(100), input.user.code)
        .input('NationalId', sql.NVarChar(100), input.user.nationalId)
        .input('Email', sql.NVarChar(256), input.user.email)
        .input('RoleId', sql.Int, input.user.roleId)
        .input('GradeId', sql.Int, input.user.gradeId)
        .query(`
          UPDATE dbo.Users
          SET FullName = @FullName, Code = @Code, NationalId = @NationalId, Email = @Email,
              RoleId = @RoleId, GradeId = @GradeId
          WHERE Id = @Id
        `);

      if ((uRes.rowsAffected[0] ?? 0) === 0) {
        await tx.rollback();
        return false;
      }

      if (input.user.academicStatus) {
        await new sql.Request(tx)
          .input('Id', sql.Int, id)
          .input('AcademicStatus', sql.NVarChar(20), input.user.academicStatus)
          .query(`
            UPDATE dbo.Users
            SET AcademicStatus = @AcademicStatus
            WHERE Id = @Id AND ISNULL(AcademicStatus, N'Active') <> N'Graduate'
          `);
      }

      if (input.admission || addedDocs.length > 0) {
        const profRes = await new sql.Request(tx)
          .input('StudentId', sql.Int, id)
          .query('SELECT TOP 1 DocumentsJson FROM dbo.StudentAdmissionProfiles WHERE StudentId = @StudentId');
        let currentDocs: StudentAdmissionDocument[] = [];
        if (profRes.recordset[0]?.DocumentsJson) {
          try {
            const parsed = JSON.parse(String(profRes.recordset[0].DocumentsJson));
            if (Array.isArray(parsed)) currentDocs = parsed;
          } catch {
            currentDocs = [];
          }
        }
        const mergedDocs = [...currentDocs, ...addedDocs];
        const adm = input.admission;
        if (profRes.recordset.length > 0 && adm) {
          await new sql.Request(tx)
            .input('StudentId', sql.Int, id)
            .input('ApplicationNumber', sql.NVarChar(60), adm.applicationNumber || null)
            .input('ApplicationDate', sql.NVarChar(20), adm.applicationDate || null)
            .input('FullNameEnglish', sql.NVarChar(200), adm.fullNameEnglish || null)
            .input('DateOfBirth', sql.NVarChar(20), adm.dateOfBirth || null)
            .input('PlaceOfBirth', sql.NVarChar(150), adm.placeOfBirth || null)
            .input('Gender', sql.NVarChar(20), adm.gender || null)
            .input('Address', sql.NVarChar(400), adm.address || null)
            .input('MobileNumber', sql.NVarChar(40), adm.mobileNumber || null)
            .input('ParentName', sql.NVarChar(200), adm.parentName || null)
            .input('ParentMobile', sql.NVarChar(40), adm.parentMobile || null)
            .input('PreviousQualification', sql.NVarChar(250), adm.previousQualification || null)
            .input('PreviousSchool', sql.NVarChar(250), adm.previousSchool || null)
            .input('ChurchName', sql.NVarChar(200), adm.churchName || null)
            .input('Diocese', sql.NVarChar(200), adm.diocese || null)
            .input('ConfessionFather', sql.NVarChar(200), adm.confessionFather || null)
            .input('AdmissionNotes', sql.NVarChar(sql.MAX), adm.admissionNotes || null)
            .input('AdmissionStatus', sql.NVarChar(20), adm.admissionStatus || 'Accepted')
            .input('DocumentsJson', sql.NVarChar(sql.MAX), JSON.stringify(mergedDocs))
            .query(`
              UPDATE dbo.StudentAdmissionProfiles
              SET ApplicationNumber = @ApplicationNumber, ApplicationDate = @ApplicationDate,
                  FullNameEnglish = @FullNameEnglish, DateOfBirth = @DateOfBirth,
                  PlaceOfBirth = @PlaceOfBirth, Gender = @Gender, Address = @Address,
                  MobileNumber = @MobileNumber, ParentName = @ParentName, ParentMobile = @ParentMobile,
                  PreviousQualification = @PreviousQualification, PreviousSchool = @PreviousSchool,
                  ChurchName = @ChurchName, Diocese = @Diocese, ConfessionFather = @ConfessionFather,
                  AdmissionNotes = @AdmissionNotes, AdmissionStatus = @AdmissionStatus,
                  DocumentsJson = @DocumentsJson, UpdatedAtUtc = SYSUTCDATETIME()
              WHERE StudentId = @StudentId
            `);
        } else if (adm) {
          await new sql.Request(tx)
            .input('StudentId', sql.Int, id)
            .input('ApplicationNumber', sql.NVarChar(60), adm.applicationNumber || null)
            .input('ApplicationDate', sql.NVarChar(20), adm.applicationDate || null)
            .input('FullNameEnglish', sql.NVarChar(200), adm.fullNameEnglish || null)
            .input('DateOfBirth', sql.NVarChar(20), adm.dateOfBirth || null)
            .input('PlaceOfBirth', sql.NVarChar(150), adm.placeOfBirth || null)
            .input('Gender', sql.NVarChar(20), adm.gender || null)
            .input('Address', sql.NVarChar(400), adm.address || null)
            .input('MobileNumber', sql.NVarChar(40), adm.mobileNumber || null)
            .input('ParentName', sql.NVarChar(200), adm.parentName || null)
            .input('ParentMobile', sql.NVarChar(40), adm.parentMobile || null)
            .input('PreviousQualification', sql.NVarChar(250), adm.previousQualification || null)
            .input('PreviousSchool', sql.NVarChar(250), adm.previousSchool || null)
            .input('ChurchName', sql.NVarChar(200), adm.churchName || null)
            .input('Diocese', sql.NVarChar(200), adm.diocese || null)
            .input('ConfessionFather', sql.NVarChar(200), adm.confessionFather || null)
            .input('AdmissionNotes', sql.NVarChar(sql.MAX), adm.admissionNotes || null)
            .input('AdmissionStatus', sql.NVarChar(20), adm.admissionStatus || 'Accepted')
            .input('DocumentsJson', sql.NVarChar(sql.MAX), JSON.stringify(mergedDocs))
            .query(`
              INSERT INTO dbo.StudentAdmissionProfiles (
                StudentId, ApplicationNumber, ApplicationDate, FullNameEnglish, DateOfBirth, PlaceOfBirth,
                Gender, Address, MobileNumber, ParentName, ParentMobile, PreviousQualification, PreviousSchool,
                ChurchName, Diocese, ConfessionFather, AdmissionNotes, AdmissionStatus, DocumentsJson
              )
              VALUES (
                @StudentId, @ApplicationNumber, @ApplicationDate, @FullNameEnglish, @DateOfBirth, @PlaceOfBirth,
                @Gender, @Address, @MobileNumber, @ParentName, @ParentMobile, @PreviousQualification, @PreviousSchool,
                @ChurchName, @Diocese, @ConfessionFather, @AdmissionNotes, @AdmissionStatus, @DocumentsJson
              )
            `);
        }
      }

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.userById(id));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async deleteStudentAdmissionDocument(
    studentId: number,
    docId: string
  ): Promise<{ deleted: boolean; removedDoc: StudentAdmissionDocument | null }> {
    if (!isSqlConfigured()) {
      const prof = store.studentAdmissionProfiles.find((p) => p.studentId === studentId);
      if (!prof) return { deleted: false, removedDoc: null };
      const idx = prof.documents.findIndex((d) => d.id === docId);
      if (idx === -1) return { deleted: false, removedDoc: null };
      const [removedDoc] = prof.documents.splice(idx, 1);
      prof.updatedAt = new Date().toISOString();
      return { deleted: true, removedDoc };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const prof = await this.getStudentAdmissionProfile(studentId);
    if (!prof) return { deleted: false, removedDoc: null };
    const idx = prof.documents.findIndex((d) => d.id === docId);
    if (idx === -1) return { deleted: false, removedDoc: null };
    const removedDoc = prof.documents[idx];
    const nextDocs = prof.documents.filter((d) => d.id !== docId);
    await pool
      .request()
      .input('StudentId', sql.Int, studentId)
      .input('DocumentsJson', sql.NVarChar(sql.MAX), JSON.stringify(nextDocs))
      .query(`
        UPDATE dbo.StudentAdmissionProfiles
        SET DocumentsJson = @DocumentsJson, UpdatedAtUtc = SYSUTCDATETIME()
        WHERE StudentId = @StudentId
      `);
    return { deleted: true, removedDoc };
  },

  async bulkImportStudentsWithAdmissions(rows: StudentImportParsedRow[]): Promise<{
    insertedCount: number;
  }> {
    if (rows.length === 0) return { insertedCount: 0 };
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      // Atomic verification before mutating in-memory store
      const existingCodes = new Set(store.users.map((u) => u.code.trim().toLowerCase()));
      const existingNats = new Set(store.users.map((u) => u.nationalId.trim()));
      const existingEmails = new Set(store.users.map((u) => u.email.trim().toLowerCase()));
      const existingApps = new Set(
        store.studentAdmissionProfiles.map((p) => p.applicationNumber.trim().toLowerCase()).filter(Boolean)
      );

      for (const r of rows) {
        if (existingCodes.has(r.code.trim().toLowerCase())) {
          throw new Error(`تضارب في كود الطالب (${r.code}) أثناء الحفظ.`);
        }
        if (existingNats.has(r.nationalId.trim())) {
          throw new Error(`تضارب في الرقم القومي (${r.nationalId}) أثناء الحفظ.`);
        }
        if (existingEmails.has(r.email.trim().toLowerCase())) {
          throw new Error(`تضارب في البريد الإلكتروني (${r.email}) أثناء الحفظ.`);
        }
        if (r.applicationNumber && existingApps.has(r.applicationNumber.trim().toLowerCase())) {
          throw new Error(`تضارب في رقم طلب الالتحاق (${r.applicationNumber}) أثناء الحفظ.`);
        }
      }

      for (const r of rows) {
        const id = store.nextId('user');
        store.users.push({
          id,
          code: r.code,
          fullName: r.fullName,
          nationalId: r.nationalId,
          email: r.email,
          passwordHash: r.passwordHash,
          roleId: 3,
          gradeId: r.gradeId,
          profilePicture: null,
          academicStatus: r.academicStatus,
          graduationDate: null,
          graduationYear: null,
          graduationNotes: null,
        });
        store.studentAdmissionProfiles.push({
          studentId: id,
          applicationNumber: r.applicationNumber,
          applicationDate: r.applicationDate,
          fullNameEnglish: r.fullNameEnglish,
          dateOfBirth: r.dateOfBirth,
          placeOfBirth: r.placeOfBirth,
          gender: r.gender,
          address: r.address,
          mobileNumber: r.mobileNumber,
          parentName: r.parentName,
          parentMobile: r.parentMobile,
          previousQualification: r.previousQualification,
          previousSchool: r.previousSchool,
          churchName: r.churchName,
          diocese: r.diocese,
          confessionFather: r.confessionFather,
          admissionNotes: r.admissionNotes,
          admissionStatus: r.admissionStatus,
          sourceAdmissionRequestId: null,
          documents: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { insertedCount: rows.length };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (const r of rows) {
        const dupCheck = await new sql.Request(tx)
          .input('Code', sql.NVarChar(100), r.code)
          .input('NationalId', sql.NVarChar(100), r.nationalId)
          .input('Email', sql.NVarChar(256), r.email.toLowerCase())
          .query(`
            SELECT TOP 1 Id FROM dbo.Users
            WHERE LOWER(LTRIM(RTRIM(Code))) = LOWER(@Code)
               OR LTRIM(RTRIM(NationalId)) = @NationalId
               OR LOWER(LTRIM(RTRIM(Email))) = @Email
          `);
        if (dupCheck.recordset.length > 0) {
          throw new Error(`تم اكتشاف سجل مكرر في قاعدة البيانات للكود (${r.code}) أو الرقم القومي.`);
        }

        const uRes = await new sql.Request(tx)
          .input('Code', sql.NVarChar(100), r.code)
          .input('FullName', sql.NVarChar(256), r.fullName)
          .input('NationalId', sql.NVarChar(100), r.nationalId)
          .input('Email', sql.NVarChar(256), r.email)
          .input('PasswordHash', sql.NVarChar(sql.MAX), r.passwordHash)
          .input('RoleId', sql.Int, 3)
          .input('GradeId', sql.Int, r.gradeId)
          .input('AcademicStatus', sql.NVarChar(20), r.academicStatus)
          .query(`
            INSERT INTO dbo.Users (Code, FullName, NationalId, Email, PasswordHash, RoleId, GradeId, AcademicStatus)
            OUTPUT INSERTED.Id
            VALUES (@Code, @FullName, @NationalId, @Email, @PasswordHash, @RoleId, @GradeId, @AcademicStatus)
          `);
        const newStudentId = Number(uRes.recordset[0]?.Id ?? 0);

        await new sql.Request(tx)
          .input('StudentId', sql.Int, newStudentId)
          .input('ApplicationNumber', sql.NVarChar(60), r.applicationNumber || null)
          .input('ApplicationDate', sql.NVarChar(20), r.applicationDate || null)
          .input('FullNameEnglish', sql.NVarChar(200), r.fullNameEnglish || null)
          .input('DateOfBirth', sql.NVarChar(20), r.dateOfBirth || null)
          .input('PlaceOfBirth', sql.NVarChar(150), r.placeOfBirth || null)
          .input('Gender', sql.NVarChar(20), r.gender || null)
          .input('Address', sql.NVarChar(400), r.address || null)
          .input('MobileNumber', sql.NVarChar(40), r.mobileNumber || null)
          .input('ParentName', sql.NVarChar(200), r.parentName || null)
          .input('ParentMobile', sql.NVarChar(40), r.parentMobile || null)
          .input('PreviousQualification', sql.NVarChar(250), r.previousQualification || null)
          .input('PreviousSchool', sql.NVarChar(250), r.previousSchool || null)
          .input('ChurchName', sql.NVarChar(200), r.churchName || null)
          .input('Diocese', sql.NVarChar(200), r.diocese || null)
          .input('ConfessionFather', sql.NVarChar(200), r.confessionFather || null)
          .input('AdmissionNotes', sql.NVarChar(sql.MAX), r.admissionNotes || null)
          .input('AdmissionStatus', sql.NVarChar(20), r.admissionStatus || 'Accepted')
          .query(`
            INSERT INTO dbo.StudentAdmissionProfiles (
              StudentId, ApplicationNumber, ApplicationDate, FullNameEnglish, DateOfBirth, PlaceOfBirth,
              Gender, Address, MobileNumber, ParentName, ParentMobile, PreviousQualification, PreviousSchool,
              ChurchName, Diocese, ConfessionFather, AdmissionNotes, AdmissionStatus, DocumentsJson
            )
            VALUES (
              @StudentId, @ApplicationNumber, @ApplicationDate, @FullNameEnglish, @DateOfBirth, @PlaceOfBirth,
              @Gender, @Address, @MobileNumber, @ParentName, @ParentMobile, @PreviousQualification, @PreviousSchool,
              @ChurchName, @Diocese, @ConfessionFather, @AdmissionNotes, @AdmissionStatus, N'[]'
            )
          `);
      }

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { insertedCount: rows.length };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async getStudentStatusAuditLogs(studentId: number): Promise<StudentStatusAuditLog[]> {
    if (!Number.isInteger(studentId) || studentId <= 0) return [];
    if (!isSqlConfigured()) {
      return store.studentStatusAuditLogs
        .filter((l) => l.studentId === studentId)
        .slice()
        .sort((a, b) => b.id - a.id);
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('StudentId', sql.Int, studentId)
      .query(`
        SELECT * FROM dbo.StudentStatusAuditLogs
        WHERE StudentId = @StudentId
        ORDER BY ChangedAtUtc DESC, Id DESC
      `);
    return res.recordset.map((r) => ({
      id: Number(r.Id),
      studentId: Number(r.StudentId),
      fromStatus: (String(r.FromStatus ?? 'Active') as AcademicStatus),
      toStatus: (String(r.ToStatus ?? 'Active') as AcademicStatus),
      actionType: (String(r.ActionType ?? 'StatusChange') as StudentStatusAuditLog['actionType']),
      reason: String(r.Reason ?? ''),
      graduationDate: r.GraduationDate ? String(r.GraduationDate) : null,
      graduationYear:
        r.GraduationYear !== null && r.GraduationYear !== undefined
          ? Number(r.GraduationYear)
          : null,
      changedByUserId:
        r.ChangedByUserId !== null && r.ChangedByUserId !== undefined
          ? Number(r.ChangedByUserId)
          : null,
      changedByName: String(r.ChangedByName ?? ''),
      changedAt: r.ChangedAtUtc ? new Date(r.ChangedAtUtc).toISOString() : new Date().toISOString(),
    }));
  },

  async getDistinctGraduationYears(): Promise<number[]> {
    if (!isSqlConfigured()) {
      const years = Array.from(
        new Set(
          store.users
            .filter((u) => u.roleId === 3 && u.academicStatus === 'Graduate' && u.graduationYear)
            .map((u) => u.graduationYear as number)
        )
      );
      return years.sort((a, b) => b - a);
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT DISTINCT GraduationYear
      FROM dbo.Users
      WHERE RoleId = 3 AND AcademicStatus = N'Graduate' AND GraduationYear IS NOT NULL
      ORDER BY GraduationYear DESC
    `);
    return res.recordset.map((r) => Number(r.GraduationYear)).filter((y) => Number.isInteger(y) && y > 0);
  },

  async getGraduatesPaged(params: {
    search?: string;
    graduationYear?: number | null;
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<
    PagedResult<
      HydratedUser & {
        overallStats: ReturnType<typeof computeOverallAcademicStatus>;
        admissionProfile: StudentAdmissionProfile | null;
      }
    >
  > {
    const searchNorm = normalizeSearchText(params.search);
    const graduationYear =
      params.graduationYear && params.graduationYear > 0 ? params.graduationYear : null;

    if (!isSqlConfigured()) {
      const matched = store.users
        .filter((u) => u.roleId === 3 && u.academicStatus === 'Graduate')
        .map((u) => store.hydrateUser(u))
        .filter((u) => {
          if (graduationYear && u.graduationYear !== graduationYear) return false;
          if (searchNorm) {
            const hay = normalizeSearchText(`${u.fullName} ${u.code} ${u.nationalId} ${u.email}`);
            if (!hay.includes(searchNorm)) return false;
          }
          return true;
        })
        .sort((a, b) => (b.graduationYear ?? 0) - (a.graduationYear ?? 0) || b.id - a.id);

      const pageSlice = sliceInMemoryPage(matched, params.page, params.pageSize);
      const enriched = await Promise.all(
        pageSlice.items.map(async (u) => {
          const [grades, admissionProfile] = await Promise.all([
            this.getStudentGradesByStudentId(u.id),
            this.getStudentAdmissionProfile(u.id),
          ]);
          return {
            ...u,
            overallStats: computeOverallAcademicStatus(grades, {
              studentId: u.id,
              includeUnpublished: false,
            }),
            admissionProfile,
          };
        })
      );
      return buildPagedResult(enriched, pageSlice.totalCount, pageSlice.page, pageSlice.pageSize);
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const conditions = [`u.RoleId = 3`, `u.AcademicStatus = N'Graduate'`];
    const bindInputs = (req: sql.Request) => {
      if (graduationYear) req.input('GradYear', sql.Int, graduationYear);
      if (searchNorm) req.input('Q', sql.NVarChar(250), `%${searchNorm}%`);
      return req;
    };
    if (graduationYear) conditions.push('u.GraduationYear = @GradYear');
    if (searchNorm) {
      conditions.push(
        `(${sqlNormalizeExpr('u.FullName')} LIKE @Q OR LOWER(u.Code) LIKE @Q OR LOWER(u.NationalId) LIKE @Q)`
      );
    }
    const whereSql = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await bindInputs(pool.request()).query(
      `SELECT COUNT(*) AS TotalCount FROM dbo.Users u ${whereSql}`
    );
    const totalCount = Number(countRes.recordset[0]?.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const dataRes = await bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize)
      .query(`
        SELECT u.*, r.Name AS RoleName, g.Name AS GradeName
        FROM dbo.Users u
        LEFT JOIN dbo.Roles r ON u.RoleId = r.Id
        LEFT JOIN dbo.Grades g ON u.GradeId = g.Id
        ${whereSql}
        ORDER BY ISNULL(u.GraduationYear, 0) DESC, u.Id DESC
        OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
      `);

    const usersList = dataRes.recordset.map(mapHydratedUserRow);
    const studentIds = usersList.map((u) => u.id);
    const batchGrades = await this.getStudentGradesByStudentIds(studentIds, null);
    const enriched = await Promise.all(
      usersList.map(async (u) => {
        const myGrades = batchGrades.filter((g) => g.studentId === u.id);
        const admissionProfile = await this.getStudentAdmissionProfile(u.id);
        return {
          ...u,
          overallStats: computeOverallAcademicStatus(myGrades, {
            studentId: u.id,
            includeUnpublished: false,
          }),
          admissionProfile,
        };
      })
    );
    return buildPagedResult(enriched, totalCount, safePage, params.pageSize);
  },

  async getGraduatesForExport(params: {
    search?: string;
    graduationYear?: number | null;
  }) {
    const res = await this.getGraduatesPaged({
      search: params.search,
      graduationYear: params.graduationYear,
      page: 1,
      pageSize: 100,
    });
    if (res.totalPages <= 1) return res.items;
    const all = [...res.items];
    for (let p = 2; p <= res.totalPages; p++) {
      const nextP = await this.getGraduatesPaged({
        search: params.search,
        graduationYear: params.graduationYear,
        page: p,
        pageSize: 100,
      });
      all.push(...nextP.items);
    }
    return all;
  },

  async getEligibleGraduationCandidates(): Promise<
    Array<{
      student: HydratedUser;
      eligibility: GraduationEligibility;
    }>
  > {
    const [allSubjects, allUsers] = await Promise.all([
      this.getAllSubjects(),
      this.getAllUsersForManagement(),
    ]);
    const level4CatalogCount = allSubjects.filter((s) => s.gradeId === 4).length;
    const activeLevel4Students = allUsers.filter(
      (u) => u.roleId === 3 && (u.academicStatus ?? 'Active') === 'Active' && u.gradeId === 4
    );
    if (activeLevel4Students.length === 0) return [];
    const ids = activeLevel4Students.map((u) => u.id);
    const [batchGrades, batchAttempts] = await Promise.all([
      this.getStudentGradesByStudentIds(ids, null),
      this.getAllAttemptsForStudents(ids),
    ]);
    return activeLevel4Students.map((student) => {
      const grades = batchGrades.filter((g) => g.studentId === student.id);
      const attempts = batchAttempts.filter((a) => a.studentId === student.id);
      return {
        student,
        eligibility: evaluateGraduationEligibility(student, grades, level4CatalogCount, {
          attempts,
          subjectsCatalog: allSubjects,
        }),
      };
    });
  },

  async getStudentLifecycleDetail(studentId: number): Promise<{
    student: HydratedUser;
    admissionProfile: StudentAdmissionProfile | null;
    auditLogs: StudentStatusAuditLog[];
    allGrades: HydratedGradeRecord[];
    attempts: StudentSubjectAttempt[];
    promotionHistory: AcademicPromotionHistory[];
    yearHistory: Array<
      ReturnType<typeof buildStudentYearHistory>[number] & {
        yearLabel: string;
        gradeName: string;
        stats: ReturnType<typeof computeOverallAcademicStatus<HydratedGradeRecord>>;
        roundOneRows: Array<{ subjectId: number; score: number; maxScore: number }>;
        roundTwoRows: Array<{ subjectId: number; score: number; maxScore: number; isPublished: boolean }>;
        finalRows: Array<{
          subjectId: number;
          subjectName: string;
          score: number;
          maxScore: number;
          isPassed: boolean;
        }>;
      }
    >;
    overallStats: ReturnType<typeof computeOverallAcademicStatus>;
    eligibility: GraduationEligibility;
  } | null> {
    const student = await this.getUserById(studentId);
    if (!student) return null;

    const [admissionProfile, auditLogs, allGrades, attempts, promotionHistory, allSubjects] =
      await Promise.all([
        this.getStudentAdmissionProfile(studentId),
        this.getStudentStatusAuditLogs(studentId),
        this.getStudentGradesByStudentId(studentId),
        this.getStudentAttemptsByStudentId(studentId),
        this.getStudentPromotionHistory(studentId),
        this.getAllSubjects(),
      ]);
    const level4Subjects = allSubjects.filter((s) => s.gradeId === 4);

    const yearHistory = buildStudentYearHistory(allGrades, { includeUnpublished: true }).map((yr) => {
      const yearGrades = allGrades.filter((g) => {
        const ny = Number.isInteger(g.year) && g.year > 0 ? g.year : 2025;
        return ny === yr.year;
      });
      const stats = computeOverallAcademicStatus(yearGrades, {
        studentId,
        includeUnpublished: true,
      });
      const roundOneRows = yearGrades
        .filter((g) => g.round === 1)
        .map((g) => ({
          subjectId: g.subjectId,
          score: g.score,
          maxScore: g.subject?.maxScore ?? 100,
        }));
      const roundTwoRows = yearGrades
        .filter((g) => g.round === 2)
        .map((g) => ({
          subjectId: g.subjectId,
          score: g.score,
          maxScore: g.subject?.maxScore ?? 100,
          isPublished: g.isPublished,
        }));
      const finalRows = stats.finalSubjectResults.map((fr) => {
        const minScore = fr.subject?.minScore ?? 50;
        const maxScore = fr.subject?.maxScore ?? 100;
        return {
          subjectId: fr.subjectId,
          subjectName: fr.subject?.name ?? `مادة #${fr.subjectId}`,
          score: fr.score,
          maxScore,
          isPassed: fr.score >= minScore,
        };
      });
      return {
        ...yr,
        yearLabel: yr.label,
        gradeName: yr.historicalLevelLabel,
        stats,
        roundOneRows,
        roundTwoRows,
        finalRows,
      };
    });
    const overallStats = computeOverallAcademicStatus(allGrades, {
      studentId,
      includeUnpublished: false,
    });
    const eligibility = evaluateGraduationEligibility(
      student,
      allGrades,
      level4Subjects.length,
      {
        attempts,
        subjectsCatalog: allSubjects,
      }
    );

    return {
      student,
      admissionProfile,
      auditLogs,
      allGrades,
      attempts,
      promotionHistory,
      yearHistory,
      overallStats,
      eligibility,
    };
  },

  async graduateStudent(params: {
    studentId: number;
    graduationDate: string;
    graduationYear: number;
    notes?: string;
    actorUserId: number | null;
    actorName: string;
  }): Promise<{ ok: true } | { ok: false; errors: string[] }> {
    const detail = await this.getStudentLifecycleDetail(params.studentId);
    if (!detail) return { ok: false, errors: ['الطالب غير موجود.'] };

    if (!detail.eligibility.eligible) {
      return { ok: false, errors: detail.eligibility.reasons };
    }

    const fromStatus: AcademicStatus = detail.student.academicStatus ?? 'Active';
    const notes = (params.notes ?? '').trim();

    if (!isSqlConfigured()) {
      const u = store.getUser(params.studentId);
      if (!u) return { ok: false, errors: ['الطالب غير موجود.'] };
      u.academicStatus = 'Graduate';
      u.graduationDate = params.graduationDate;
      u.graduationYear = params.graduationYear;
      u.graduationNotes = notes || null;
      // Preserve u.gradeId (remains 4), all studentSubjectGrades, admissionProfile, code, and account!
      store.studentStatusAuditLogs.push({
        id: store.nextId('studentStatusAuditLog'),
        studentId: u.id,
        fromStatus,
        toStatus: 'Graduate',
        actionType: 'Graduate',
        reason: notes || `اعتماد تخرج الطالب للدفعة ${formatAcademicYearLabel(params.graduationYear)}`,
        graduationDate: params.graduationDate,
        graduationYear: params.graduationYear,
        changedByUserId: params.actorUserId,
        changedByName: params.actorName,
        changedAt: new Date().toISOString(),
      });
      appCache.invalidate(CACHE_KEYS.userById(params.studentId));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { ok: true };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx)
        .input('Id', sql.Int, params.studentId)
        .input('AcademicStatus', sql.NVarChar(20), 'Graduate')
        .input('GraduationDate', sql.NVarChar(20), params.graduationDate)
        .input('GraduationYear', sql.Int, params.graduationYear)
        .input('GraduationNotes', sql.NVarChar(sql.MAX), notes || null)
        .query(`
          UPDATE dbo.Users
          SET AcademicStatus = @AcademicStatus,
              GraduationDate = @GraduationDate,
              GraduationYear = @GraduationYear,
              GraduationNotes = @GraduationNotes
          WHERE Id = @Id
        `);

      await new sql.Request(tx)
        .input('StudentId', sql.Int, params.studentId)
        .input('FromStatus', sql.NVarChar(20), fromStatus)
        .input('ToStatus', sql.NVarChar(20), 'Graduate')
        .input('ActionType', sql.NVarChar(30), 'Graduate')
        .input(
          'Reason',
          sql.NVarChar(sql.MAX),
          notes || `اعتماد تخرج الطالب للدفعة ${formatAcademicYearLabel(params.graduationYear)}`
        )
        .input('GraduationDate', sql.NVarChar(20), params.graduationDate)
        .input('GraduationYear', sql.Int, params.graduationYear)
        .input('ChangedByUserId', sql.Int, params.actorUserId)
        .input('ChangedByName', sql.NVarChar(200), params.actorName)
        .query(`
          INSERT INTO dbo.StudentStatusAuditLogs (
            StudentId, FromStatus, ToStatus, ActionType, Reason, GraduationDate, GraduationYear, ChangedByUserId, ChangedByName
          )
          VALUES (
            @StudentId, @FromStatus, @ToStatus, @ActionType, @Reason, @GraduationDate, @GraduationYear, @ChangedByUserId, @ChangedByName
          )
        `);

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.userById(params.studentId));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { ok: true };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async restoreGraduateStudent(params: {
    studentId: number;
    reason: string;
    actorUserId: number | null;
    actorName: string;
  }): Promise<{ ok: true } | { ok: false; message: string }> {
    const cleanReason = params.reason.trim();
    if (!cleanReason || cleanReason.length < 5) {
      return {
        ok: false,
        message: 'يرجى كتابة سبب واضح (5 أحرف على الأقل) لتوثيق إعادة الخريج إلى حالة طالب مقيد.',
      };
    }

    const user = await this.getUserById(params.studentId);
    if (!user) return { ok: false, message: 'الطالب غير موجود.' };
    if (user.academicStatus !== 'Graduate') {
      return { ok: false, message: 'هذا الحساب ليس مصنفاً كخريج حالياً.' };
    }

    const prevGradDate = user.graduationDate ?? null;
    const prevGradYear = user.graduationYear ?? null;

    if (!isSqlConfigured()) {
      const u = store.getUser(params.studentId);
      if (!u) return { ok: false, message: 'الطالب غير موجود.' };
      u.academicStatus = 'Active';
      u.graduationDate = null;
      u.graduationYear = null;
      u.graduationNotes = null;
      store.studentStatusAuditLogs.push({
        id: store.nextId('studentStatusAuditLog'),
        studentId: u.id,
        fromStatus: 'Graduate',
        toStatus: 'Active',
        actionType: 'Restore',
        reason: cleanReason,
        graduationDate: prevGradDate,
        graduationYear: prevGradYear,
        changedByUserId: params.actorUserId,
        changedByName: params.actorName,
        changedAt: new Date().toISOString(),
      });
      appCache.invalidate(CACHE_KEYS.userById(params.studentId));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { ok: true };
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx)
        .input('Id', sql.Int, params.studentId)
        .query(`
          UPDATE dbo.Users
          SET AcademicStatus = N'Active',
              GraduationDate = NULL,
              GraduationYear = NULL,
              GraduationNotes = NULL
          WHERE Id = @Id
        `);

      await new sql.Request(tx)
        .input('StudentId', sql.Int, params.studentId)
        .input('FromStatus', sql.NVarChar(20), 'Graduate')
        .input('ToStatus', sql.NVarChar(20), 'Active')
        .input('ActionType', sql.NVarChar(30), 'Restore')
        .input('Reason', sql.NVarChar(sql.MAX), cleanReason)
        .input('GraduationDate', sql.NVarChar(20), prevGradDate)
        .input('GraduationYear', sql.Int, prevGradYear)
        .input('ChangedByUserId', sql.Int, params.actorUserId)
        .input('ChangedByName', sql.NVarChar(200), params.actorName)
        .query(`
          INSERT INTO dbo.StudentStatusAuditLogs (
            StudentId, FromStatus, ToStatus, ActionType, Reason, GraduationDate, GraduationYear, ChangedByUserId, ChangedByName
          )
          VALUES (
            @StudentId, @FromStatus, @ToStatus, @ActionType, @Reason, @GraduationDate, @GraduationYear, @ChangedByUserId, @ChangedByName
          )
        `);

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.userById(params.studentId));
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { ok: true };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  // =========================
  // ACADEMIC PROMOTION & ATTEMPTS
  // =========================
  async getStudentAttemptsByStudentId(studentId: number): Promise<StudentSubjectAttempt[]> {
    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      return store.studentSubjectAttempts
        .filter((a) => a.studentId === studentId)
        .sort((a, b) => a.attemptNumber - b.attemptNumber || a.id - b.id);
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('StudentId', sql.Int, studentId)
      .query(`
        SELECT Id, StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
               Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
               SourceGradeRecordId, CreatedByUserId, CreatedByName, CreatedAtUtc,
               UpdatedByUserId, UpdatedByName, UpdatedAtUtc
        FROM dbo.StudentSubjectAttempts
        WHERE StudentId = @StudentId
        ORDER BY SubjectId ASC, AttemptNumber ASC, Id ASC
      `);
    return res.recordset.map(mapAttemptRow);
  },

  async getAllAttemptsForStudents(studentIds: number[]): Promise<StudentSubjectAttempt[]> {
    if (studentIds.length === 0) return [];
    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      const set = new Set(studentIds);
      return store.studentSubjectAttempts
        .filter((a) => set.has(a.studentId))
        .sort((a, b) => a.attemptNumber - b.attemptNumber || a.id - b.id);
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const req = pool.request();
    const placeholders = studentIds.map((id, i) => {
      const p = `Sid${i}`;
      req.input(p, sql.Int, id);
      return `@${p}`;
    });
    const res = await req.query(`
      SELECT Id, StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
             Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
             SourceGradeRecordId, CreatedByUserId, CreatedByName, CreatedAtUtc,
             UpdatedByUserId, UpdatedByName, UpdatedAtUtc
      FROM dbo.StudentSubjectAttempts
      WHERE StudentId IN (${placeholders.join(', ')})
      ORDER BY StudentId ASC, SubjectId ASC, AttemptNumber ASC, Id ASC
    `);
    return res.recordset.map(mapAttemptRow);
  },

  async recordSubjectRetakeAttempt(params: {
    studentId: number;
    subjectId: number;
    academicYear: number;
    examRound: ExamRoundType;
    score: number;
    attemptDate: string;
    isPublished: boolean;
    actorUserId: number | null;
    actorName: string;
  }): Promise<{ ok: true; attempt: StudentSubjectAttempt } | { ok: false; error: string }> {
    const [student, subject] = await Promise.all([
      this.getUserById(params.studentId),
      this.getSubjectById(params.subjectId),
    ]);
    if (!student || student.roleId !== 3) {
      return { ok: false, error: 'الطالب المحدد غير موجود.' };
    }
    if (!subject) {
      return { ok: false, error: 'المادة الدراسية المحددة غير موجودة.' };
    }
    if (!Number.isFinite(params.score) || params.score < 0 || params.score > subject.maxScore) {
      return { ok: false, error: `يجب أن تكون الدرجة بين 0 و ${subject.maxScore}.` };
    }
    if (![1, 2, 3].includes(params.examRound)) {
      return { ok: false, error: 'نوع الدور غير صالح.' };
    }

    const nowIso = new Date().toISOString();
    const attemptDate = params.attemptDate.trim() || nowIso.slice(0, 10);

    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      const prevAttempts = store.studentSubjectAttempts.filter(
        (a) => a.studentId === params.studentId && a.subjectId === params.subjectId
      );
      const nextNum = prevAttempts.reduce((m, a) => Math.max(m, a.attemptNumber), 0) + 1;
      const attempt: StudentSubjectAttempt = {
        id: store.nextId('subjectAttempt'),
        studentId: params.studentId,
        subjectId: params.subjectId,
        originalGradeId: subject.gradeId,
        academicYear: params.academicYear,
        examRound: params.examRound,
        attemptNumber: nextNum,
        score: params.score,
        maxScoreAtAttempt: subject.maxScore,
        minScoreAtAttempt: subject.minScore,
        attemptDate,
        isPublished: params.isPublished,
        sourceGradeRecordId: null,
        createdByUserId: params.actorUserId,
        createdByName: params.actorName,
        createdAt: nowIso,
        updatedByUserId: null,
        updatedByName: null,
        updatedAt: null,
      };
      store.studentSubjectAttempts.push(attempt);
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { ok: true, attempt };
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('StudentId', sql.Int, params.studentId)
      .input('SubjectId', sql.Int, params.subjectId)
      .input('OriginalGradeId', sql.Int, subject.gradeId)
      .input('AcademicYear', sql.Int, params.academicYear)
      .input('ExamRound', sql.Int, params.examRound)
      .input('Score', sql.Float, params.score)
      .input('MaxScore', sql.Float, subject.maxScore)
      .input('MinScore', sql.Float, subject.minScore)
      .input('AttemptDate', sql.NVarChar(30), attemptDate)
      .input('IsPublished', sql.Bit, params.isPublished)
      .input('CreatedByUserId', sql.Int, params.actorUserId)
      .input('CreatedByName', sql.NVarChar(200), params.actorName)
      .query(`
        DECLARE @NextAttempt INT = (
          SELECT ISNULL(MAX(AttemptNumber), 0) + 1
          FROM dbo.StudentSubjectAttempts
          WHERE StudentId = @StudentId AND SubjectId = @SubjectId
        );
        INSERT INTO dbo.StudentSubjectAttempts (
          StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
          Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
          SourceGradeRecordId, CreatedByUserId, CreatedByName
        )
        OUTPUT INSERTED.*
        VALUES (
          @StudentId, @SubjectId, @OriginalGradeId, @AcademicYear, @ExamRound, @NextAttempt,
          @Score, @MaxScore, @MinScore, @AttemptDate, @IsPublished,
          NULL, @CreatedByUserId, @CreatedByName
        );
      `);
    appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return { ok: true, attempt: mapAttemptRow(res.recordset[0]) };
  },

  async publishSubjectAttempt(
    attemptId: number,
    actor: { userId: number | null; name: string }
  ): Promise<boolean> {
    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      const att = store.studentSubjectAttempts.find((a) => a.id === attemptId);
      if (!att) return false;
      att.isPublished = true;
      att.updatedByUserId = actor.userId;
      att.updatedByName = actor.name;
      att.updatedAt = new Date().toISOString();
      if (att.sourceGradeRecordId) {
        const g = store.studentSubjectGrades.find((x) => x.id === att.sourceGradeRecordId);
        if (g) g.isPublished = true;
      }
      return true;
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, attemptId)
      .input('UpdatedByUserId', sql.Int, actor.userId)
      .input('UpdatedByName', sql.NVarChar(200), actor.name)
      .query(`
        UPDATE dbo.StudentSubjectAttempts
        SET IsPublished = 1,
            UpdatedByUserId = @UpdatedByUserId,
            UpdatedByName = @UpdatedByName,
            UpdatedAtUtc = SYSUTCDATETIME()
        OUTPUT INSERTED.SourceGradeRecordId AS SourceGradeRecordId
        WHERE Id = @Id;
      `);
    if (res.recordset.length === 0) return false;
    const srcId = Number(res.recordset[0]?.SourceGradeRecordId ?? 0);
    if (srcId > 0) {
      await pool
        .request()
        .input('SrcId', sql.Int, srcId)
        .query('UPDATE dbo.StudentSubjectGrades SET IsPublished = 1 WHERE Id = @SrcId');
    }
    return true;
  },

  async getPromotionHistoryList(
    academicYear?: number | null
  ): Promise<AcademicPromotionHistory[]> {
    if (!isSqlConfigured()) {
      return store.academicPromotionHistories
        .filter((h) => academicYear === undefined || academicYear === null || h.academicYear === academicYear)
        .slice()
        .sort((a, b) => b.academicYear - a.academicYear || b.id - a.id)
        .map((h) => {
          const u = store.getUser(h.studentId);
          return {
            ...h,
            studentCode: u?.code ?? h.studentCode ?? '',
            studentName: u?.fullName ?? h.studentName ?? `طالب #${h.studentId}`,
            previousGradeName: formatLevelName(h.previousGradeId),
            newGradeName: formatLevelName(h.newGradeId),
            academicYearLabel: formatAcademicYearLabel(h.academicYear),
          };
        });
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const req = pool.request();
    const whereClause =
      academicYear !== undefined && academicYear !== null
        ? (req.input('AcademicYear', sql.Int, academicYear), 'WHERE h.AcademicYear = @AcademicYear')
        : '';
    const res = await req.query(`
      SELECT h.*, u.Code AS StudentCode, u.FullName AS StudentName
      FROM dbo.AcademicPromotionHistories h
      LEFT JOIN dbo.Users u ON h.StudentId = u.Id
      ${whereClause}
      ORDER BY h.AcademicYear DESC, h.Id DESC
    `);
    return res.recordset.map(mapPromotionHistoryRow);
  },

  async getStudentPromotionHistory(studentId: number): Promise<AcademicPromotionHistory[]> {
    if (!isSqlConfigured()) {
      return store.academicPromotionHistories
        .filter((h) => h.studentId === studentId)
        .slice()
        .sort((a, b) => b.academicYear - a.academicYear || b.id - a.id)
        .map((h) => ({
          ...h,
          previousGradeName: formatLevelName(h.previousGradeId),
          newGradeName: formatLevelName(h.newGradeId),
          academicYearLabel: formatAcademicYearLabel(h.academicYear),
        }));
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('StudentId', sql.Int, studentId)
      .query(`
        SELECT h.*, u.Code AS StudentCode, u.FullName AS StudentName
        FROM dbo.AcademicPromotionHistories h
        LEFT JOIN dbo.Users u ON h.StudentId = u.Id
        WHERE h.StudentId = @StudentId
        ORDER BY h.AcademicYear DESC, h.Id DESC
      `);
    return res.recordset.map(mapPromotionHistoryRow);
  },

  async getAcademicPromotionPreview(academicYear: number): Promise<{
    academicYear: number;
    academicYearLabel: string;
    readiness: {
      publishedRound1Count: number;
      publishedRound2Count: number;
      publishedRetakeCount: number;
      unpublishedRound1Count: number;
      unpublishedRound2Count: number;
      unpublishedRetakeCount: number;
      alreadyFinalizedStudentsCount: number;
      totalActiveStudentsCount: number;
    };
    evaluations: StudentPromotionEvaluation[];
    historyForYear: AcademicPromotionHistory[];
  }> {
    const [allUsers, allSubjects, historyForYear] = await Promise.all([
      this.getAllUsersForManagement(),
      this.getAllSubjects(),
      this.getPromotionHistoryList(academicYear),
    ]);

    const activeStudents = allUsers
      .filter((u) => u.roleId === 3 && (u.academicStatus ?? 'Active') === 'Active')
      .sort((a, b) => (a.gradeId ?? 1) - (b.gradeId ?? 1) || a.fullName.localeCompare(b.fullName, 'ar'));

    const allAttempts = await this.getAllAttemptsForStudents(activeStudents.map((s) => s.id));
    const historyByStudent = new Map<number, AcademicPromotionHistory>(
      historyForYear.map((h) => [h.studentId, h])
    );

    const yearAttempts = allAttempts.filter((a) => a.academicYear === academicYear);
    const readiness = {
      publishedRound1Count: yearAttempts.filter((a) => a.examRound === 1 && a.isPublished).length,
      publishedRound2Count: yearAttempts.filter((a) => a.examRound === 2 && a.isPublished).length,
      publishedRetakeCount: yearAttempts.filter((a) => a.examRound === 3 && a.isPublished).length,
      unpublishedRound1Count: yearAttempts.filter((a) => a.examRound === 1 && !a.isPublished).length,
      unpublishedRound2Count: yearAttempts.filter((a) => a.examRound === 2 && !a.isPublished).length,
      unpublishedRetakeCount: yearAttempts.filter((a) => a.examRound === 3 && !a.isPublished).length,
      alreadyFinalizedStudentsCount: historyForYear.length,
      totalActiveStudentsCount: activeStudents.length,
    };

    const evaluations = activeStudents.map((student) =>
      evaluateStudentPromotion({
        student,
        academicYear,
        attempts: allAttempts.filter((a) => a.studentId === student.id),
        subjectsCatalog: allSubjects,
        existingHistory: historyByStudent.get(student.id) ?? null,
      })
    );

    return {
      academicYear,
      academicYearLabel: formatAcademicYearLabel(academicYear),
      readiness,
      evaluations,
      historyForYear,
    };
  },

  async confirmAcademicPromotions(params: {
    academicYear: number;
    studentIds?: number[] | null;
    actorUserId: number | null;
    actorName: string;
  }): Promise<{
    ok: boolean;
    promotedCount: number;
    remainCount: number;
    graduationEligibleCount: number;
    skippedAlreadyPromotedCount: number;
    error?: string;
  }> {
    const preview = await this.getAcademicPromotionPreview(params.academicYear);
    const filterSet =
      params.studentIds && params.studentIds.length > 0 ? new Set(params.studentIds) : null;

    const candidates = preview.evaluations.filter(
      (e) => !filterSet || filterSet.has(e.studentId)
    );

    let promotedCount = 0;
    let remainCount = 0;
    let graduationEligibleCount = 0;
    let skippedAlreadyPromotedCount = 0;
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      for (const ev of candidates) {
        const alreadyExists = store.academicPromotionHistories.some(
          (h) => h.studentId === ev.studentId && h.academicYear === params.academicYear
        );
        if (alreadyExists) {
          skippedAlreadyPromotedCount++;
          continue;
        }
        const carriedIds = ev.unresolvedSubjects.map((s) => s.subjectId);
        const carriedSummary = ev.unresolvedSubjects
          .map((s) => `${s.subjectName} (${s.originalGradeName})`)
          .join('، ');

        store.academicPromotionHistories.push({
          id: store.nextId('promotionHistory'),
          studentId: ev.studentId,
          studentCode: ev.studentCode,
          studentName: ev.studentName,
          previousGradeId: ev.currentGradeId,
          previousGradeName: ev.currentGradeName,
          newGradeId: ev.newGradeId,
          newGradeName: ev.newGradeName,
          academicYear: params.academicYear,
          academicYearLabel: ev.academicYearLabel,
          unresolvedSubjectsCount: ev.unresolvedSubjectsCount,
          passedSubjectsCount: ev.passedSubjectsCount,
          carriedOverSubjectIds: carriedIds,
          carriedOverSubjectsSummary: carriedSummary,
          decision: ev.decision,
          decisionReason: ev.decisionReason,
          decisionDate: nowIso,
          confirmedByUserId: params.actorUserId,
          confirmedByName: params.actorName,
        });

        if (ev.decision === 'Promote' || ev.decision === 'PromoteWithCarryOver') {
          const u = store.getUser(ev.studentId);
          if (u) u.gradeId = ev.newGradeId;
          promotedCount++;
        } else if (ev.decision === 'EligibleForGraduation') {
          graduationEligibleCount++;
        } else {
          remainCount++;
        }
      }
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return {
        ok: true,
        promotedCount,
        remainCount,
        graduationEligibleCount,
        skippedAlreadyPromotedCount,
      };
    }

    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (const ev of candidates) {
        const dupRes = await new sql.Request(tx)
          .input('StudentId', sql.Int, ev.studentId)
          .input('AcademicYear', sql.Int, params.academicYear)
          .query(`
            SELECT 1 FROM dbo.AcademicPromotionHistories
            WHERE StudentId = @StudentId AND AcademicYear = @AcademicYear
          `);
        if (dupRes.recordset.length > 0) {
          skippedAlreadyPromotedCount++;
          continue;
        }

        const carriedIds = ev.unresolvedSubjects.map((s) => s.subjectId);
        const carriedSummary = ev.unresolvedSubjects
          .map((s) => `${s.subjectName} (${s.originalGradeName})`)
          .join('، ');

        await new sql.Request(tx)
          .input('StudentId', sql.Int, ev.studentId)
          .input('PreviousGradeId', sql.Int, ev.currentGradeId)
          .input('NewGradeId', sql.Int, ev.newGradeId)
          .input('AcademicYear', sql.Int, params.academicYear)
          .input('UnresolvedCount', sql.Int, ev.unresolvedSubjectsCount)
          .input('PassedCount', sql.Int, ev.passedSubjectsCount)
          .input('CarriedJson', sql.NVarChar(sql.MAX), JSON.stringify(carriedIds))
          .input('CarriedSummary', sql.NVarChar(sql.MAX), carriedSummary)
          .input('Decision', sql.NVarChar(40), ev.decision)
          .input('DecisionReason', sql.NVarChar(sql.MAX), ev.decisionReason)
          .input('ConfirmedByUserId', sql.Int, params.actorUserId)
          .input('ConfirmedByName', sql.NVarChar(200), params.actorName)
          .query(`
            INSERT INTO dbo.AcademicPromotionHistories (
              StudentId, PreviousGradeId, NewGradeId, AcademicYear,
              UnresolvedSubjectsCount, PassedSubjectsCount,
              CarriedOverSubjectIdsJson, CarriedOverSubjectsSummary,
              Decision, DecisionReason, ConfirmedByUserId, ConfirmedByName
            )
            VALUES (
              @StudentId, @PreviousGradeId, @NewGradeId, @AcademicYear,
              @UnresolvedCount, @PassedCount,
              @CarriedJson, @CarriedSummary,
              @Decision, @DecisionReason, @ConfirmedByUserId, @ConfirmedByName
            );
          `);

        if (ev.decision === 'Promote' || ev.decision === 'PromoteWithCarryOver') {
          await new sql.Request(tx)
            .input('StudentId', sql.Int, ev.studentId)
            .input('NewGradeId', sql.Int, ev.newGradeId)
            .query(`
              UPDATE dbo.Users SET GradeId = @NewGradeId WHERE Id = @StudentId;
            `);
          promotedCount++;
        } else if (ev.decision === 'EligibleForGraduation') {
          graduationEligibleCount++;
        } else {
          remainCount++;
        }
        appCache.invalidate(CACHE_KEYS.userById(ev.studentId));
      }

      await tx.commit();
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return {
        ok: true,
        promotedCount,
        remainCount,
        graduationEligibleCount,
        skippedAlreadyPromotedCount,
      };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  },

  async getGradesImportTemplateData(): Promise<GradesTemplateDataset> {
    let gradesList: Grade[] = [];
    let allSubjects: Subject[] = [];
    let allStudents: User[] = [];

    if (!isSqlConfigured()) {
      gradesList = [...store.grades].sort((a, b) => a.id - b.id);
      allSubjects = [...store.subjects].sort((a, b) => a.gradeId - b.gradeId || a.id - b.id);
      allStudents = [...store.users]
        .filter((u) => u.roleId === 3)
        .sort((a, b) => a.id - b.id);
    } else {
      await ensureUserProfileSchema();
      const pool = await getSqlPool();
      const [gRes, sRes, uRes] = await Promise.all([
        pool.request().query('SELECT Id, Name FROM dbo.Grades ORDER BY Id ASC'),
        pool
          .request()
          .query('SELECT Id, Name, MaxScore, MinScore, GradeId FROM dbo.Subjects ORDER BY GradeId ASC, Id ASC'),
        pool
          .request()
          .query(
            'SELECT Id, Code, FullName, NationalId, Email, PasswordHash, RoleId, GradeId, ProfilePicture, AcademicStatus, GraduationDate, GraduationYear, GraduationNotes FROM dbo.Users WHERE RoleId = 3 ORDER BY Id ASC'
          ),
      ]);
      gradesList = gRes.recordset.map((r) => ({ id: Number(r.Id), name: String(r.Name) }));
      allSubjects = sRes.recordset.map(mapSubjectRow);
      allStudents = uRes.recordset.map(mapUserRow);
    }

    const gradeMap = new Map<number, Grade>(gradesList.map((g) => [g.id, g]));
    const targetGradeIds = Array.from(new Set([...gradesList.map((g) => g.id), 1, 2, 3, 4]))
      .filter((id) => id >= 1 && id <= 5)
      .sort((a, b) => a - b);

    const rows: GradesTemplateRow[] = [];
    const coverage: GradesTemplateLevelCoverage[] = [];
    const notices: string[] = [];

    for (const gradeId of targetGradeIds) {
      const gradeRow = gradeMap.get(gradeId);
      const gradeName = gradeRow?.name || getLevelDisplayLabel(gradeId);
      const levelLabel = getLevelDisplayLabel(gradeId);
      const levelSubjects = allSubjects.filter((s) => s.gradeId === gradeId);

      // For levels 1..4 prefer Active students; for level 5 (Graduates) check Graduate/GradeId=5 students
      const levelStudents =
        gradeId === 5
          ? allStudents.filter(
              (u) => u.gradeId === 5 || (u.academicStatus ?? 'Active') === 'Graduate'
            )
          : allStudents.filter(
              (u) =>
                u.gradeId === gradeId &&
                (u.academicStatus ?? 'Active') !== 'Graduate' &&
                (u.academicStatus ?? 'Active') !== 'Withdrawn'
            );

      const repStudent = levelStudents[0] ?? null;
      const hasStudents = repStudent !== null;
      const hasSubjects = levelSubjects.length > 0;

      if (gradeId === 5 && !hasSubjects) {
        const notice = hasStudents
          ? `${levelLabel}: يوجد ${levelStudents.length} خريج مسجل، لكن جدول المواد لا يحتوي على مواد دراسية مخصصة لمستوى الخريجين (نظام الدرجات الحالي يغطي الفرق 1 إلى 4 فقط).`
          : `${levelLabel}: لا توجد مواد دراسية مسجلة لمستوى الخريجين في جدول المواد (غير مطبق على نظام الدرجات الحالي).`;
        coverage.push({
          gradeId,
          levelLabel,
          gradeName,
          hasStudents,
          hasSubjects,
          representativeStudent: repStudent
            ? { id: repStudent.id, code: repStudent.code, fullName: repStudent.fullName, gradeId }
            : null,
          subjectCount: 0,
          rowCount: 0,
          included: false,
          notice,
        });
        notices.push(notice);
        continue;
      }

      if (!hasStudents || !hasSubjects) {
        let notice = '';
        if (!hasStudents && !hasSubjects) {
          notice = `${levelLabel}: لا يوجد طلاب مسجلون ولا مواد دراسية مسندة لهذه الفرقة في قاعدة البيانات.`;
        } else if (!hasStudents) {
          notice = `${levelLabel}: لا يوجد طلاب مسجلون حالياً في قاعدة البيانات (رغم وجود ${levelSubjects.length} مادة مسندة للفرقة).`;
        } else {
          notice = `${levelLabel}: لا توجد مواد دراسية مسندة لهذه الفرقة في جدول المواد.`;
        }
        coverage.push({
          gradeId,
          levelLabel,
          gradeName,
          hasStudents,
          hasSubjects,
          representativeStudent: repStudent
            ? {
                id: repStudent.id,
                code: repStudent.code,
                fullName: repStudent.fullName,
                gradeId: repStudent.gradeId ?? gradeId,
              }
            : null,
          subjectCount: levelSubjects.length,
          rowCount: 0,
          included: false,
          notice,
        });
        notices.push(notice);
        continue;
      }

      for (const subj of levelSubjects) {
        rows.push({
          studentCode: repStudent.code,
          studentName: repStudent.fullName,
          academicLevel: gradeName,
          gradeId,
          subjectName: subj.name,
          maxScore: subj.maxScore,
          minScore: subj.minScore,
          academicYearLabel: DEFAULT_TEMPLATE_YEAR_LABEL,
          examRound: 1,
        });
      }

      coverage.push({
        gradeId,
        levelLabel,
        gradeName,
        hasStudents: true,
        hasSubjects: true,
        representativeStudent: {
          id: repStudent.id,
          code: repStudent.code,
          fullName: repStudent.fullName,
          gradeId: repStudent.gradeId ?? gradeId,
        },
        subjectCount: levelSubjects.length,
        rowCount: levelSubjects.length,
        included: true,
        notice: null,
      });
    }

    return {
      defaultYear: DEFAULT_TEMPLATE_YEAR,
      defaultYearLabel: DEFAULT_TEMPLATE_YEAR_LABEL,
      defaultRound: 1,
      rows,
      coverage,
      notices,
    };
  },

  // =========================================================================
  // Academic Timetables & Examination Schedules Management
  // =========================================================================

  async getScheduleDoctors(): Promise<ScheduleDoctorOption[]> {
    if (!isSqlConfigured()) {
      return store.users
        .filter((u) => u.roleId === 2)
        .map((u) => ({
          id: u.id,
          code: u.code,
          fullName: u.fullName,
          email: u.email,
          roleId: u.roleId,
        }))
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT Id, Code, FullName, Email, RoleId
      FROM dbo.Users
      WHERE RoleId = 2
      ORDER BY FullName ASC
    `);
    return res.recordset.map((r) => ({
      id: Number(r.Id),
      code: String(r.Code ?? ''),
      fullName: String(r.FullName ?? ''),
      email: String(r.Email ?? ''),
      roleId: Number(r.RoleId ?? 2),
    }));
  },

  async getScheduleStudents(): Promise<ScheduleStudentRef[]> {
    if (!isSqlConfigured()) {
      return store.users
        .filter((u) => u.roleId === 3)
        .map((u) => ({
          id: u.id,
          code: u.code,
          fullName: u.fullName,
          roleId: u.roleId,
          gradeId: u.gradeId,
          academicStatus: u.academicStatus ?? 'Active',
        }));
    }
    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT Id, Code, FullName, RoleId, GradeId, ISNULL(AcademicStatus, N'Active') AS AcademicStatus
      FROM dbo.Users
      WHERE RoleId = 3
    `);
    return res.recordset.map((r) => ({
      id: Number(r.Id),
      code: String(r.Code ?? ''),
      fullName: String(r.FullName ?? ''),
      roleId: Number(r.RoleId ?? 3),
      gradeId: r.GradeId !== null && r.GradeId !== undefined ? Number(r.GradeId) : null,
      academicStatus:
        r.AcademicStatus === 'Graduate' || r.AcademicStatus === 'Withdrawn'
          ? r.AcademicStatus
          : 'Active',
    }));
  },

  async getAllStudentAttempts(): Promise<StudentSubjectAttempt[]> {
    if (!isSqlConfigured()) {
      syncInMemoryMissingAttempts();
      return [...store.studentSubjectAttempts];
    }
    await ensurePromotionAndAttemptSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT *
      FROM dbo.StudentSubjectAttempts
      ORDER BY StudentId ASC, AcademicYear ASC, ExamRound ASC, AttemptNumber ASC, Id ASC
    `);
    return res.recordset.map(mapAttemptRow);
  },

  async getDistinctScheduleYears(): Promise<number[]> {
    if (!isSqlConfigured()) {
      const set = new Set<number>();
      for (const e of store.lectureScheduleEntries) set.add(e.academicYear);
      for (const e of store.examinationScheduleEntries) set.add(e.academicYear);
      for (const g of store.studentSubjectGrades) set.add(normalizeStoredAcademicYear(g.year));
      return Array.from(set).sort((a, b) => b - a);
    }
    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT DISTINCT AcademicYear FROM dbo.LectureScheduleEntries
      UNION
      SELECT DISTINCT AcademicYear FROM dbo.ExaminationScheduleEntries
      ORDER BY AcademicYear DESC
    `);
    return res.recordset
      .map((r) => Number(r.AcademicYear))
      .filter((n) => Number.isInteger(n) && n > 0);
  },

  async addScheduleAuditLog(
    input: {
      scheduleType: ScheduleDomainType;
      entityId: number;
      academicYear: number;
      action: ScheduleAuditAction;
      summary: string;
      details?: Record<string, unknown>;
    },
    actor?: { userId?: number | null; name?: string }
  ): Promise<ScheduleAuditLog> {
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const detailsJson = JSON.stringify(input.details ?? {});
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      const entry: ScheduleAuditLog = {
        id: store.nextId('scheduleAuditLog'),
        scheduleType: input.scheduleType,
        entityId: input.entityId,
        academicYear: input.academicYear,
        action: input.action,
        summary: input.summary,
        detailsJson,
        performedByUserId: actorId,
        performedByName: actorName,
        performedAt: nowIso,
      };
      store.scheduleAuditLogs.unshift(entry);
      return entry;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('ScheduleType', sql.NVarChar(20), input.scheduleType)
      .input('EntityId', sql.Int, input.entityId)
      .input('AcademicYear', sql.Int, input.academicYear)
      .input('Action', sql.NVarChar(40), input.action)
      .input('Summary', sql.NVarChar(500), input.summary)
      .input('DetailsJson', sql.NVarChar(sql.MAX), detailsJson)
      .input('PerformedByUserId', sql.Int, actorId)
      .input('PerformedByName', sql.NVarChar(200), actorName)
      .query(`
        INSERT INTO dbo.ScheduleAuditLogs (
          ScheduleType, EntityId, AcademicYear, Action, Summary, DetailsJson,
          PerformedByUserId, PerformedByName, PerformedAtUtc
        )
        OUTPUT INSERTED.*
        VALUES (
          @ScheduleType, @EntityId, @AcademicYear, @Action, @Summary, @DetailsJson,
          @PerformedByUserId, @PerformedByName, SYSUTCDATETIME()
        )
      `);
    return mapScheduleAuditLogRow(res.recordset[0]);
  },

  async getScheduleAuditLogs(filters?: {
    scheduleType?: ScheduleDomainType | null;
    academicYear?: number | null;
    limit?: number;
  }): Promise<ScheduleAuditLog[]> {
    const limit = Math.min(Math.max(1, filters?.limit ?? 40), 200);
    if (!isSqlConfigured()) {
      return store.scheduleAuditLogs
        .filter((l) => {
          if (filters?.scheduleType && l.scheduleType !== filters.scheduleType) return false;
          if (filters?.academicYear && l.academicYear !== filters.academicYear) return false;
          return true;
        })
        .slice(0, limit);
    }
    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const req = pool.request().input('Limit', sql.Int, limit);
    const conds: string[] = [];
    if (filters?.scheduleType) {
      req.input('ScheduleType', sql.NVarChar(20), filters.scheduleType);
      conds.push('ScheduleType = @ScheduleType');
    }
    if (filters?.academicYear) {
      req.input('AcademicYear', sql.Int, filters.academicYear);
      conds.push('AcademicYear = @AcademicYear');
    }
    const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await req.query(`
      SELECT TOP (@Limit) *
      FROM dbo.ScheduleAuditLogs
      ${whereSql}
      ORDER BY PerformedAtUtc DESC, Id DESC
    `);
    return res.recordset.map(mapScheduleAuditLogRow);
  },

  async getLectureScheduleEntries(filters?: {
    academicYear?: number | null;
    gradeId?: number | null;
    doctorId?: number | null;
    dayOfWeek?: string | null;
    publishState?: SchedulePublishState | 'all' | null;
    status?: LectureStatus | 'all' | null;
    excludeArchived?: boolean;
  }): Promise<HydratedLectureScheduleEntry[]> {
    const dayOrder = new Map<string, number>(ARABIC_WEEK_DAYS.map((d, i) => [d, i]));
    const sortEntries = (list: HydratedLectureScheduleEntry[]) =>
      list.sort(
        (a, b) =>
          b.academicYear - a.academicYear ||
          a.gradeId - b.gradeId ||
          (dayOrder.get(a.dayOfWeek) ?? 99) - (dayOrder.get(b.dayOfWeek) ?? 99) ||
          a.startTime.localeCompare(b.startTime)
      );

    if (!isSqlConfigured()) {
      const filtered = store.lectureScheduleEntries
        .filter((e) => {
          if (filters?.academicYear && e.academicYear !== filters.academicYear) return false;
          if (filters?.gradeId && e.gradeId !== filters.gradeId) return false;
          if (filters?.doctorId && e.doctorId !== filters.doctorId) return false;
          if (filters?.dayOfWeek && e.dayOfWeek !== filters.dayOfWeek) return false;
          if (filters?.publishState && filters.publishState !== 'all' && e.publishState !== filters.publishState) {
            return false;
          }
          if (filters?.excludeArchived && e.publishState === 'Archived') return false;
          if (filters?.status && filters.status !== 'all' && e.status !== filters.status) return false;
          return true;
        })
        .map((e) => store.hydrateLectureSchedule(e));
      return sortEntries(filtered);
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const req = pool.request();
    const conds: string[] = [];
    if (filters?.academicYear) {
      req.input('AcademicYear', sql.Int, filters.academicYear);
      conds.push('l.AcademicYear = @AcademicYear');
    }
    if (filters?.gradeId) {
      req.input('GradeId', sql.Int, filters.gradeId);
      conds.push('l.GradeId = @GradeId');
    }
    if (filters?.doctorId) {
      req.input('DoctorId', sql.Int, filters.doctorId);
      conds.push('l.DoctorId = @DoctorId');
    }
    if (filters?.dayOfWeek) {
      req.input('DayOfWeek', sql.NVarChar(30), filters.dayOfWeek);
      conds.push('l.DayOfWeek = @DayOfWeek');
    }
    if (filters?.publishState && filters.publishState !== 'all') {
      req.input('PublishState', sql.NVarChar(20), filters.publishState);
      conds.push('l.PublishState = @PublishState');
    }
    if (filters?.excludeArchived) {
      conds.push("l.PublishState <> N'Archived'");
    }
    if (filters?.status && filters.status !== 'all') {
      req.input('Status', sql.NVarChar(20), filters.status);
      conds.push('l.Status = @Status');
    }
    const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await req.query(`
      SELECT l.*, g.Name AS GradeName, s.Name AS SubjectName,
             u.FullName AS DoctorName, u.Code AS DoctorCode
      FROM dbo.LectureScheduleEntries l
      LEFT JOIN dbo.Grades g ON l.GradeId = g.Id
      LEFT JOIN dbo.Subjects s ON l.SubjectId = s.Id
      LEFT JOIN dbo.Users u ON l.DoctorId = u.Id
      ${whereSql}
    `);
    return sortEntries(res.recordset.map(mapLectureScheduleRow));
  },

  async getLectureScheduleEntryById(id: number): Promise<HydratedLectureScheduleEntry | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    if (!isSqlConfigured()) {
      const found = store.lectureScheduleEntries.find((e) => e.id === id);
      return found ? store.hydrateLectureSchedule(found) : null;
    }
    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query(`
        SELECT TOP 1 l.*, g.Name AS GradeName, s.Name AS SubjectName,
               u.FullName AS DoctorName, u.Code AS DoctorCode
        FROM dbo.LectureScheduleEntries l
        LEFT JOIN dbo.Grades g ON l.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON l.SubjectId = s.Id
        LEFT JOIN dbo.Users u ON l.DoctorId = u.Id
        WHERE l.Id = @Id
      `);
    return res.recordset[0] ? mapLectureScheduleRow(res.recordset[0]) : null;
  },

  async createLectureScheduleEntry(
    input: {
      gradeId: number;
      academicYear: number;
      subjectId: number;
      doctorId: number;
      dayOfWeek: ArabicWeekDay;
      startTime: string;
      endTime: string;
      room: string;
      notes?: string;
      publishState?: SchedulePublishState;
    },
    actor?: { userId?: number | null; name?: string },
    auditExtra?: { action?: ScheduleAuditAction; summaryPrefix?: string; overrideReason?: string }
  ): Promise<HydratedLectureScheduleEntry> {
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const publishState: SchedulePublishState = input.publishState ?? 'Draft';
    const isPublished = publishState === 'Published';

    if (!isSqlConfigured()) {
      const entry: LectureScheduleEntry = {
        id: store.nextId('lectureSchedule'),
        gradeId: input.gradeId,
        academicYear: input.academicYear,
        subjectId: input.subjectId,
        doctorId: input.doctorId,
        dayOfWeek: input.dayOfWeek,
        startTime: input.startTime,
        endTime: input.endTime,
        room: input.room.trim(),
        notes: (input.notes ?? '').trim(),
        status: 'Scheduled',
        cancelReason: null,
        publishState,
        isPublished,
        createdByUserId: actorId,
        createdByName: actorName,
        createdAt: nowIso,
        updatedByUserId: null,
        updatedByName: null,
        updatedAt: null,
        publishedByUserId: isPublished ? actorId : null,
        publishedByName: isPublished ? actorName : null,
        publishedAt: isPublished ? nowIso : null,
      };
      store.lectureScheduleEntries.push(entry);
      const hydrated = store.hydrateLectureSchedule(entry);
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: hydrated.id,
          academicYear: hydrated.academicYear,
          action: auditExtra?.action ?? 'Create',
          summary: `${auditExtra?.summaryPrefix ?? 'إضافة محاضرة'}: ${hydrated.subjectName} (${hydrated.gradeName}) - ${hydrated.dayOfWeek} ${hydrated.timeDisplay}`,
          details: auditExtra?.overrideReason ? { overrideReason: auditExtra.overrideReason } : {},
        },
        actor
      );
      return hydrated;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('GradeId', sql.Int, input.gradeId)
      .input('AcademicYear', sql.Int, input.academicYear)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('DoctorId', sql.Int, input.doctorId)
      .input('DayOfWeek', sql.NVarChar(30), input.dayOfWeek)
      .input('StartTime', sql.NVarChar(10), input.startTime)
      .input('EndTime', sql.NVarChar(10), input.endTime)
      .input('Room', sql.NVarChar(150), input.room.trim())
      .input('Notes', sql.NVarChar(500), (input.notes ?? '').trim())
      .input('PublishState', sql.NVarChar(20), publishState)
      .input('IsPublished', sql.Bit, isPublished)
      .input('CreatedByUserId', sql.Int, actorId)
      .input('CreatedByName', sql.NVarChar(200), actorName)
      .input('PublishedByUserId', sql.Int, isPublished ? actorId : null)
      .input('PublishedByName', sql.NVarChar(200), isPublished ? actorName : null)
      .query(`
        INSERT INTO dbo.LectureScheduleEntries (
          GradeId, AcademicYear, SubjectId, DoctorId, DayOfWeek, StartTime, EndTime, Room, Notes,
          Status, CancelReason, PublishState, IsPublished,
          CreatedByUserId, CreatedByName, CreatedAtUtc,
          PublishedByUserId, PublishedByName, PublishedAtUtc
        )
        OUTPUT INSERTED.Id AS NewId
        VALUES (
          @GradeId, @AcademicYear, @SubjectId, @DoctorId, @DayOfWeek, @StartTime, @EndTime, @Room, @Notes,
          N'Scheduled', NULL, @PublishState, @IsPublished,
          @CreatedByUserId, @CreatedByName, SYSUTCDATETIME(),
          @PublishedByUserId, @PublishedByName, CASE WHEN @IsPublished = 1 THEN SYSUTCDATETIME() ELSE NULL END
        )
      `);
    const newId = Number(res.recordset[0]?.NewId);
    const created = (await this.getLectureScheduleEntryById(newId))!;
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Lecture',
        entityId: created.id,
        academicYear: created.academicYear,
        action: auditExtra?.action ?? 'Create',
        summary: `${auditExtra?.summaryPrefix ?? 'إضافة محاضرة'}: ${created.subjectName} (${created.gradeName}) - ${created.dayOfWeek} ${created.timeDisplay}`,
        details: auditExtra?.overrideReason ? { overrideReason: auditExtra.overrideReason } : {},
      },
      actor
    );
    return created;
  },

  async updateLectureScheduleEntry(
    id: number,
    input: {
      gradeId: number;
      academicYear: number;
      subjectId: number;
      doctorId: number;
      dayOfWeek: ArabicWeekDay;
      startTime: string;
      endTime: string;
      room: string;
      notes?: string;
    },
    actor?: { userId?: number | null; name?: string },
    overrideReason?: string
  ): Promise<HydratedLectureScheduleEntry | null> {
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';

    if (!isSqlConfigured()) {
      const entry = store.lectureScheduleEntries.find((e) => e.id === id);
      if (!entry) return null;
      entry.gradeId = input.gradeId;
      entry.academicYear = input.academicYear;
      entry.subjectId = input.subjectId;
      entry.doctorId = input.doctorId;
      entry.dayOfWeek = input.dayOfWeek;
      entry.startTime = input.startTime;
      entry.endTime = input.endTime;
      entry.room = input.room.trim();
      entry.notes = (input.notes ?? '').trim();
      entry.updatedByUserId = actorId;
      entry.updatedByName = actorName;
      entry.updatedAt = nowIso;
      const hydrated = store.hydrateLectureSchedule(entry);
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: hydrated.id,
          academicYear: hydrated.academicYear,
          action: overrideReason ? 'ConflictOverride' : 'Update',
          summary: `تعديل محاضرة: ${hydrated.subjectName} (${hydrated.gradeName}) - ${hydrated.dayOfWeek} ${hydrated.timeDisplay}`,
          details: overrideReason ? { overrideReason } : {},
        },
        actor
      );
      return hydrated;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .input('GradeId', sql.Int, input.gradeId)
      .input('AcademicYear', sql.Int, input.academicYear)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('DoctorId', sql.Int, input.doctorId)
      .input('DayOfWeek', sql.NVarChar(30), input.dayOfWeek)
      .input('StartTime', sql.NVarChar(10), input.startTime)
      .input('EndTime', sql.NVarChar(10), input.endTime)
      .input('Room', sql.NVarChar(150), input.room.trim())
      .input('Notes', sql.NVarChar(500), (input.notes ?? '').trim())
      .input('UpdatedByUserId', sql.Int, actorId)
      .input('UpdatedByName', sql.NVarChar(200), actorName)
      .query(`
        UPDATE dbo.LectureScheduleEntries
        SET GradeId = @GradeId,
            AcademicYear = @AcademicYear,
            SubjectId = @SubjectId,
            DoctorId = @DoctorId,
            DayOfWeek = @DayOfWeek,
            StartTime = @StartTime,
            EndTime = @EndTime,
            Room = @Room,
            Notes = @Notes,
            UpdatedByUserId = @UpdatedByUserId,
            UpdatedByName = @UpdatedByName,
            UpdatedAtUtc = SYSUTCDATETIME()
        WHERE Id = @Id
      `);
    if ((res.rowsAffected[0] ?? 0) === 0) return null;
    const updated = await this.getLectureScheduleEntryById(id);
    if (updated) {
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: updated.id,
          academicYear: updated.academicYear,
          action: overrideReason ? 'ConflictOverride' : 'Update',
          summary: `تعديل محاضرة: ${updated.subjectName} (${updated.gradeName}) - ${updated.dayOfWeek} ${updated.timeDisplay}`,
          details: overrideReason ? { overrideReason } : {},
        },
        actor
      );
    }
    return updated;
  },

  async setLectureStatus(
    id: number,
    status: LectureStatus,
    cancelReason: string | null,
    actor?: { userId?: number | null; name?: string }
  ): Promise<HydratedLectureScheduleEntry | null> {
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const cleanReason = status === 'Cancelled' ? (cancelReason ?? '').trim() || 'إلغاء إداري' : null;

    if (!isSqlConfigured()) {
      const entry = store.lectureScheduleEntries.find((e) => e.id === id);
      if (!entry) return null;
      entry.status = status;
      entry.cancelReason = cleanReason;
      entry.updatedByUserId = actorId;
      entry.updatedByName = actorName;
      entry.updatedAt = nowIso;
      const hydrated = store.hydrateLectureSchedule(entry);
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: id,
          academicYear: hydrated.academicYear,
          action: status === 'Cancelled' ? 'Cancel' : 'Restore',
          summary: `${status === 'Cancelled' ? 'إلغاء' : 'إعادة تفعيل'} محاضرة ${hydrated.subjectName} (${hydrated.dayOfWeek})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
          details: { status, cancelReason: cleanReason },
        },
        actor
      );
      return hydrated;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .input('Status', sql.NVarChar(20), status)
      .input('CancelReason', sql.NVarChar(400), cleanReason)
      .input('UpdatedByUserId', sql.Int, actorId)
      .input('UpdatedByName', sql.NVarChar(200), actorName)
      .query(`
        UPDATE dbo.LectureScheduleEntries
        SET Status = @Status,
            CancelReason = @CancelReason,
            UpdatedByUserId = @UpdatedByUserId,
            UpdatedByName = @UpdatedByName,
            UpdatedAtUtc = SYSUTCDATETIME()
        WHERE Id = @Id
      `);
    if ((res.rowsAffected[0] ?? 0) === 0) return null;
    const updated = await this.getLectureScheduleEntryById(id);
    if (updated) {
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: id,
          academicYear: updated.academicYear,
          action: status === 'Cancelled' ? 'Cancel' : 'Restore',
          summary: `${status === 'Cancelled' ? 'إلغاء' : 'إعادة تفعيل'} محاضرة ${updated.subjectName} (${updated.dayOfWeek})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
          details: { status, cancelReason: cleanReason },
        },
        actor
      );
    }
    return updated;
  },

  async deleteLectureScheduleEntry(
    id: number,
    actor?: { userId?: number | null; name?: string }
  ): Promise<boolean> {
    const existing = await this.getLectureScheduleEntryById(id);
    if (!existing) return false;
    if (!isSqlConfigured()) {
      const idx = store.lectureScheduleEntries.findIndex((e) => e.id === id);
      if (idx === -1) return false;
      store.lectureScheduleEntries.splice(idx, 1);
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const res = await pool
        .request()
        .input('Id', sql.Int, id)
        .query('DELETE FROM dbo.LectureScheduleEntries WHERE Id = @Id');
      if ((res.rowsAffected[0] ?? 0) === 0) return false;
    }
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Lecture',
        entityId: id,
        academicYear: existing.academicYear,
        action: 'Delete',
        summary: `حذف محاضرة ${existing.subjectName} (${existing.gradeName}) - ${existing.dayOfWeek}`,
      },
      actor
    );
    return true;
  },

  async setLecturePublishState(
    id: number,
    publishState: SchedulePublishState,
    actor?: { userId?: number | null; name?: string }
  ): Promise<HydratedLectureScheduleEntry | null> {
    const isPublished = publishState === 'Published';
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';

    if (!isSqlConfigured()) {
      const entry = store.lectureScheduleEntries.find((e) => e.id === id);
      if (!entry) return null;
      entry.publishState = publishState;
      entry.isPublished = isPublished;
      entry.updatedByUserId = actorId;
      entry.updatedByName = actorName;
      entry.updatedAt = nowIso;
      if (isPublished) {
        entry.publishedByUserId = actorId;
        entry.publishedByName = actorName;
        entry.publishedAt = nowIso;
      }
      const hydrated = store.hydrateLectureSchedule(entry);
      const action: ScheduleAuditAction =
        publishState === 'Published' ? 'Publish' : publishState === 'Archived' ? 'Archive' : 'Unpublish';
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: id,
          academicYear: hydrated.academicYear,
          action,
          summary: `${action === 'Publish' ? 'نشر' : action === 'Archive' ? 'أرشفة' : 'إلغاء نشر'} محاضرة ${hydrated.subjectName}`,
        },
        actor
      );
      return hydrated;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .input('PublishState', sql.NVarChar(20), publishState)
      .input('IsPublished', sql.Bit, isPublished)
      .input('ActorId', sql.Int, actorId)
      .input('ActorName', sql.NVarChar(200), actorName)
      .query(`
        UPDATE dbo.LectureScheduleEntries
        SET PublishState = @PublishState,
            IsPublished = @IsPublished,
            UpdatedByUserId = @ActorId,
            UpdatedByName = @ActorName,
            UpdatedAtUtc = SYSUTCDATETIME(),
            PublishedByUserId = CASE WHEN @IsPublished = 1 THEN @ActorId ELSE PublishedByUserId END,
            PublishedByName = CASE WHEN @IsPublished = 1 THEN @ActorName ELSE PublishedByName END,
            PublishedAtUtc = CASE WHEN @IsPublished = 1 THEN SYSUTCDATETIME() ELSE PublishedAtUtc END
        WHERE Id = @Id
      `);
    if ((res.rowsAffected[0] ?? 0) === 0) return null;
    const updated = await this.getLectureScheduleEntryById(id);
    if (updated) {
      const action: ScheduleAuditAction =
        publishState === 'Published' ? 'Publish' : publishState === 'Archived' ? 'Archive' : 'Unpublish';
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Lecture',
          entityId: id,
          academicYear: updated.academicYear,
          action,
          summary: `${action === 'Publish' ? 'نشر' : action === 'Archive' ? 'أرشفة' : 'إلغاء نشر'} محاضرة ${updated.subjectName}`,
        },
        actor
      );
    }
    return updated;
  },

  async bulkPublishWeeklySchedule(
    academicYear: number,
    gradeId: number | null,
    publishState: SchedulePublishState,
    actor?: { userId?: number | null; name?: string }
  ): Promise<number> {
    const isPublished = publishState === 'Published';
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    let affected = 0;

    if (!isSqlConfigured()) {
      for (const e of store.lectureScheduleEntries) {
        if (e.academicYear !== academicYear) continue;
        if (gradeId && e.gradeId !== gradeId) continue;
        if (publishState !== 'Archived' && e.publishState === 'Archived') continue;
        if (e.publishState === publishState) continue;
        e.publishState = publishState;
        e.isPublished = isPublished;
        e.updatedByUserId = actorId;
        e.updatedByName = actorName;
        e.updatedAt = nowIso;
        if (isPublished) {
          e.publishedByUserId = actorId;
          e.publishedByName = actorName;
          e.publishedAt = nowIso;
        }
        affected++;
      }
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const req = pool
        .request()
        .input('AcademicYear', sql.Int, academicYear)
        .input('PublishState', sql.NVarChar(20), publishState)
        .input('IsPublished', sql.Bit, isPublished)
        .input('ActorId', sql.Int, actorId)
        .input('ActorName', sql.NVarChar(200), actorName);
      let gradeClause = '';
      if (gradeId) {
        req.input('GradeId', sql.Int, gradeId);
        gradeClause = 'AND GradeId = @GradeId';
      }
      const archiveGuard = publishState === 'Archived' ? '' : "AND PublishState <> N'Archived'";
      const res = await req.query(`
        UPDATE dbo.LectureScheduleEntries
        SET PublishState = @PublishState,
            IsPublished = @IsPublished,
            UpdatedByUserId = @ActorId,
            UpdatedByName = @ActorName,
            UpdatedAtUtc = SYSUTCDATETIME(),
            PublishedByUserId = CASE WHEN @IsPublished = 1 THEN @ActorId ELSE PublishedByUserId END,
            PublishedByName = CASE WHEN @IsPublished = 1 THEN @ActorName ELSE PublishedByName END,
            PublishedAtUtc = CASE WHEN @IsPublished = 1 THEN SYSUTCDATETIME() ELSE PublishedAtUtc END
        WHERE AcademicYear = @AcademicYear ${gradeClause} ${archiveGuard} AND PublishState <> @PublishState
      `);
      affected = res.rowsAffected[0] ?? 0;
    }

    const action: ScheduleAuditAction =
      publishState === 'Published' ? 'Publish' : publishState === 'Archived' ? 'Archive' : 'Unpublish';
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Lecture',
        entityId: gradeId ?? 0,
        academicYear,
        action,
        summary: `تحديث حالة النشر (${publishState}) للجدول الأسبوعي (${gradeId ? formatLevelName(gradeId) : 'كل الفرق'}) - ${affected} محاضرة`,
      },
      actor
    );
    return affected;
  },

  async copyWeeklyScheduleBatch(
    items: Array<{
      gradeId: number;
      academicYear: number;
      subjectId: number;
      doctorId: number;
      dayOfWeek: ArabicWeekDay;
      startTime: string;
      endTime: string;
      room: string;
      notes: string;
    }>,
    meta: { sourceYear: number; sourceGradeId: number; targetYear: number; targetGradeId: number },
    actor?: { userId?: number | null; name?: string }
  ): Promise<number> {
    if (items.length === 0) return 0;
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';

    if (!isSqlConfigured()) {
      for (const item of items) {
        store.lectureScheduleEntries.push({
          id: store.nextId('lectureSchedule'),
          gradeId: item.gradeId,
          academicYear: item.academicYear,
          subjectId: item.subjectId,
          doctorId: item.doctorId,
          dayOfWeek: item.dayOfWeek,
          startTime: item.startTime,
          endTime: item.endTime,
          room: item.room,
          notes: item.notes,
          status: 'Scheduled',
          cancelReason: null,
          publishState: 'Draft',
          isPublished: false,
          createdByUserId: actorId,
          createdByName: actorName,
          createdAt: nowIso,
          updatedByUserId: null,
          updatedByName: null,
          updatedAt: null,
          publishedByUserId: null,
          publishedByName: null,
          publishedAt: null,
        });
      }
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        for (const item of items) {
          await new sql.Request(tx)
            .input('GradeId', sql.Int, item.gradeId)
            .input('AcademicYear', sql.Int, item.academicYear)
            .input('SubjectId', sql.Int, item.subjectId)
            .input('DoctorId', sql.Int, item.doctorId)
            .input('DayOfWeek', sql.NVarChar(30), item.dayOfWeek)
            .input('StartTime', sql.NVarChar(10), item.startTime)
            .input('EndTime', sql.NVarChar(10), item.endTime)
            .input('Room', sql.NVarChar(150), item.room)
            .input('Notes', sql.NVarChar(500), item.notes)
            .input('CreatedByUserId', sql.Int, actorId)
            .input('CreatedByName', sql.NVarChar(200), actorName)
            .query(`
              INSERT INTO dbo.LectureScheduleEntries (
                GradeId, AcademicYear, SubjectId, DoctorId, DayOfWeek, StartTime, EndTime, Room, Notes,
                Status, PublishState, IsPublished, CreatedByUserId, CreatedByName, CreatedAtUtc
              )
              VALUES (
                @GradeId, @AcademicYear, @SubjectId, @DoctorId, @DayOfWeek, @StartTime, @EndTime, @Room, @Notes,
                N'Scheduled', N'Draft', 0, @CreatedByUserId, @CreatedByName, SYSUTCDATETIME()
              )
            `);
        }
        await tx.commit();
      } catch (err) {
        await tx.rollback();
        throw err;
      }
    }

    await this.addScheduleAuditLog(
      {
        scheduleType: 'Lecture',
        entityId: meta.targetGradeId,
        academicYear: meta.targetYear,
        action: 'Copy',
        summary: `نسخ ${items.length} محاضرة من ${formatLevelName(meta.sourceGradeId)} (${formatAcademicYearLabel(meta.sourceYear)}) إلى ${formatLevelName(meta.targetGradeId)} (${formatAcademicYearLabel(meta.targetYear)}) كمسودة`,
        details: meta,
      },
      actor
    );
    return items.length;
  },

  // ------------------ Examination Schedules ------------------

  async getExaminationScheduleEntries(filters?: {
    academicYear?: number | null;
    gradeId?: number | null;
    examRound?: number | null;
    subjectId?: number | null;
    examDate?: string | null;
    publishState?: SchedulePublishState | 'all' | null;
    status?: ExamStatus | 'all' | null;
    excludeArchived?: boolean;
    search?: string | null;
  }): Promise<HydratedExaminationScheduleEntry[]> {
    const qNorm = normalizeSearchText(filters?.search);
    const sortEntries = (list: HydratedExaminationScheduleEntry[]) =>
      list.sort(
        (a, b) =>
          a.examDate.localeCompare(b.examDate) ||
          a.startTime.localeCompare(b.startTime) ||
          a.gradeId - b.gradeId ||
          a.subjectName.localeCompare(b.subjectName, 'ar')
      );

    if (!isSqlConfigured()) {
      const list = store.examinationScheduleEntries
        .filter((e) => {
          if (filters?.academicYear && e.academicYear !== filters.academicYear) return false;
          if (filters?.gradeId && e.gradeId !== filters.gradeId) return false;
          if (filters?.examRound && e.examRound !== filters.examRound) return false;
          if (filters?.subjectId && e.subjectId !== filters.subjectId) return false;
          if (filters?.examDate && e.examDate !== filters.examDate) return false;
          if (filters?.publishState && filters.publishState !== 'all' && e.publishState !== filters.publishState) {
            return false;
          }
          if (filters?.excludeArchived && e.publishState === 'Archived') return false;
          if (filters?.status && filters.status !== 'all' && e.status !== filters.status) return false;
          return true;
        })
        .map((e) => store.hydrateExamSchedule(e))
        .filter((h) => {
          if (!qNorm) return true;
          const hay = normalizeSearchText(`${h.subjectName} ${h.examHall} ${h.notes} ${h.gradeName}`);
          return hay.includes(qNorm);
        });
      return sortEntries(list);
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const req = pool.request();
    const conds: string[] = [];
    if (filters?.academicYear) {
      req.input('AcademicYear', sql.Int, filters.academicYear);
      conds.push('e.AcademicYear = @AcademicYear');
    }
    if (filters?.gradeId) {
      req.input('GradeId', sql.Int, filters.gradeId);
      conds.push('e.GradeId = @GradeId');
    }
    if (filters?.examRound) {
      req.input('ExamRound', sql.Int, filters.examRound);
      conds.push('e.ExamRound = @ExamRound');
    }
    if (filters?.subjectId) {
      req.input('SubjectId', sql.Int, filters.subjectId);
      conds.push('e.SubjectId = @SubjectId');
    }
    if (filters?.examDate) {
      req.input('ExamDate', sql.NVarChar(20), filters.examDate);
      conds.push('e.ExamDate = @ExamDate');
    }
    if (filters?.publishState && filters.publishState !== 'all') {
      req.input('PublishState', sql.NVarChar(20), filters.publishState);
      conds.push('e.PublishState = @PublishState');
    }
    if (filters?.excludeArchived) {
      conds.push("e.PublishState <> N'Archived'");
    }
    if (filters?.status && filters.status !== 'all') {
      req.input('Status', sql.NVarChar(20), filters.status);
      conds.push('e.Status = @Status');
    }
    if (qNorm) {
      req.input('Q', sql.NVarChar(250), `%${qNorm}%`);
      conds.push(
        `(${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q OR ${sqlNormalizeExpr("ISNULL(e.ExamHall, N'')")} LIKE @Q OR ${sqlNormalizeExpr("ISNULL(e.Notes, N'')")} LIKE @Q)`
      );
    }

    const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await req.query(`
      SELECT e.*, g.Name AS GradeName, s.Name AS SubjectName
      FROM dbo.ExaminationScheduleEntries e
      LEFT JOIN dbo.Grades g ON e.GradeId = g.Id
      LEFT JOIN dbo.Subjects s ON e.SubjectId = s.Id
      ${whereSql}
      ORDER BY e.ExamDate ASC, e.StartTime ASC, e.GradeId ASC
    `);

    const rows = res.recordset;
    const examIds = rows.map((r) => Number(r.Id)).filter((id) => id > 0);
    const supMap = await getExamSupervisorsBatch(examIds);
    return sortEntries(rows.map((r) => mapExamScheduleRow(r, supMap.get(Number(r.Id)) ?? [])));
  },

  async getExaminationScheduleEntriesPaged(params: {
    academicYear?: number | null;
    gradeId?: number | null;
    examRound?: number | null;
    subjectId?: number | null;
    examDate?: string | null;
    publishState?: SchedulePublishState | 'all' | null;
    status?: ExamStatus | 'all' | null;
    excludeArchived?: boolean;
    search?: string | null;
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<PagedResult<HydratedExaminationScheduleEntry>> {
    if (!isSqlConfigured()) {
      const all = await this.getExaminationScheduleEntries(params);
      return sliceInMemoryPage(all, params.page, params.pageSize);
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const qNorm = normalizeSearchText(params.search);

    const bindInputs = (req: sql.Request) => {
      if (params.academicYear) req.input('AcademicYear', sql.Int, params.academicYear);
      if (params.gradeId) req.input('GradeId', sql.Int, params.gradeId);
      if (params.examRound) req.input('ExamRound', sql.Int, params.examRound);
      if (params.subjectId) req.input('SubjectId', sql.Int, params.subjectId);
      if (params.examDate) req.input('ExamDate', sql.NVarChar(20), params.examDate);
      if (params.publishState && params.publishState !== 'all') {
        req.input('PublishState', sql.NVarChar(20), params.publishState);
      }
      if (params.status && params.status !== 'all') req.input('Status', sql.NVarChar(20), params.status);
      if (qNorm) req.input('Q', sql.NVarChar(250), `%${qNorm}%`);
      return req;
    };

    const conds: string[] = [];
    if (params.academicYear) conds.push('e.AcademicYear = @AcademicYear');
    if (params.gradeId) conds.push('e.GradeId = @GradeId');
    if (params.examRound) conds.push('e.ExamRound = @ExamRound');
    if (params.subjectId) conds.push('e.SubjectId = @SubjectId');
    if (params.examDate) conds.push('e.ExamDate = @ExamDate');
    if (params.publishState && params.publishState !== 'all') conds.push('e.PublishState = @PublishState');
    if (params.excludeArchived) conds.push("e.PublishState <> N'Archived'");
    if (params.status && params.status !== 'all') conds.push('e.Status = @Status');
    if (qNorm) {
      conds.push(
        `(${sqlNormalizeExpr("ISNULL(s.Name, N'')")} LIKE @Q OR ${sqlNormalizeExpr("ISNULL(e.ExamHall, N'')")} LIKE @Q OR ${sqlNormalizeExpr("ISNULL(e.Notes, N'')")} LIKE @Q)`
      );
    }
    const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

    const countRes = await bindInputs(pool.request()).query(`
      SELECT COUNT(*) AS TotalCount
      FROM dbo.ExaminationScheduleEntries e
      LEFT JOIN dbo.Subjects s ON e.SubjectId = s.Id
      ${whereSql}
    `);
    const totalCount = Number(countRes.recordset[0]?.TotalCount ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / params.pageSize));
    const safePage = Math.min(Math.max(1, params.page), totalPages);
    const offset = (safePage - 1) * params.pageSize;

    const dataRes = await bindInputs(pool.request())
      .input('Offset', sql.Int, offset)
      .input('PageSize', sql.Int, params.pageSize)
      .query(`
        SELECT e.*, g.Name AS GradeName, s.Name AS SubjectName
        FROM dbo.ExaminationScheduleEntries e
        LEFT JOIN dbo.Grades g ON e.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON e.SubjectId = s.Id
        ${whereSql}
        ORDER BY e.ExamDate ASC, e.StartTime ASC, e.GradeId ASC, s.Name ASC
        OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
      `);

    const rows = dataRes.recordset;
    const examIds = rows.map((r) => Number(r.Id)).filter((id) => id > 0);
    const supMap = await getExamSupervisorsBatch(examIds);
    const items = rows.map((r) => mapExamScheduleRow(r, supMap.get(Number(r.Id)) ?? []));
    return buildPagedResult(items, totalCount, safePage, params.pageSize);
  },

  async getExaminationScheduleEntryById(id: number): Promise<HydratedExaminationScheduleEntry | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    if (!isSqlConfigured()) {
      const found = store.examinationScheduleEntries.find((e) => e.id === id);
      return found ? store.hydrateExamSchedule(found) : null;
    }
    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query(`
        SELECT TOP 1 e.*, g.Name AS GradeName, s.Name AS SubjectName
        FROM dbo.ExaminationScheduleEntries e
        LEFT JOIN dbo.Grades g ON e.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON e.SubjectId = s.Id
        WHERE e.Id = @Id
      `);
    if (!res.recordset[0]) return null;
    const supMap = await getExamSupervisorsBatch([id]);
    return mapExamScheduleRow(res.recordset[0], supMap.get(id) ?? []);
  },

  async createExaminationScheduleEntry(
    input: {
      academicYear: number;
      gradeId: number;
      subjectId: number;
      examRound: ExamRoundNumber;
      examScope: ExamScope;
      examDate: string;
      startTime: string;
      endTime: string;
      durationMinutes?: number;
      examHall: string;
      notes?: string;
      publishState?: SchedulePublishState;
    },
    actor?: { userId?: number | null; name?: string },
    auditExtra?: { action?: ScheduleAuditAction; overrideReason?: string }
  ): Promise<HydratedExaminationScheduleEntry> {
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const publishState: SchedulePublishState = input.publishState ?? 'Draft';
    const isPublished = publishState === 'Published';
    const duration =
      input.durationMinutes && input.durationMinutes > 0
        ? input.durationMinutes
        : computeDurationMinutes(input.startTime, input.endTime);

    if (!isSqlConfigured()) {
      const entry: ExaminationScheduleEntry = {
        id: store.nextId('examSchedule'),
        academicYear: input.academicYear,
        gradeId: input.gradeId,
        subjectId: input.subjectId,
        examRound: input.examRound,
        examScope: input.examScope,
        examDate: input.examDate,
        startTime: input.startTime,
        endTime: input.endTime,
        durationMinutes: duration,
        examHall: input.examHall.trim(),
        notes: (input.notes ?? '').trim(),
        status: 'Scheduled',
        statusReason: null,
        postponedFromDate: null,
        publishState,
        isPublished,
        createdByUserId: actorId,
        createdByName: actorName,
        createdAt: nowIso,
        updatedByUserId: null,
        updatedByName: null,
        updatedAt: null,
        publishedByUserId: isPublished ? actorId : null,
        publishedByName: isPublished ? actorName : null,
        publishedAt: isPublished ? nowIso : null,
      };
      store.examinationScheduleEntries.push(entry);
      const hydrated = store.hydrateExamSchedule(entry);
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Exam',
          entityId: hydrated.id,
          academicYear: hydrated.academicYear,
          action: auditExtra?.action ?? 'Create',
          summary: `إضافة امتحان: ${hydrated.subjectName} (${hydrated.gradeName} - ${hydrated.examRoundLabel}) يوم ${hydrated.examDate} في ${hydrated.examHall}`,
          details: auditExtra?.overrideReason ? { overrideReason: auditExtra.overrideReason } : {},
        },
        actor
      );
      return hydrated;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('AcademicYear', sql.Int, input.academicYear)
      .input('GradeId', sql.Int, input.gradeId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('ExamRound', sql.Int, input.examRound)
      .input('ExamScope', sql.NVarChar(20), input.examScope)
      .input('ExamDate', sql.NVarChar(20), input.examDate)
      .input('StartTime', sql.NVarChar(10), input.startTime)
      .input('EndTime', sql.NVarChar(10), input.endTime)
      .input('DurationMinutes', sql.Int, duration)
      .input('ExamHall', sql.NVarChar(150), input.examHall.trim())
      .input('Notes', sql.NVarChar(500), (input.notes ?? '').trim())
      .input('PublishState', sql.NVarChar(20), publishState)
      .input('IsPublished', sql.Bit, isPublished)
      .input('CreatedByUserId', sql.Int, actorId)
      .input('CreatedByName', sql.NVarChar(200), actorName)
      .input('PublishedByUserId', sql.Int, isPublished ? actorId : null)
      .input('PublishedByName', sql.NVarChar(200), isPublished ? actorName : null)
      .query(`
        INSERT INTO dbo.ExaminationScheduleEntries (
          AcademicYear, GradeId, SubjectId, ExamRound, ExamScope, ExamDate, StartTime, EndTime,
          DurationMinutes, ExamHall, Notes, Status, PublishState, IsPublished,
          CreatedByUserId, CreatedByName, CreatedAtUtc,
          PublishedByUserId, PublishedByName, PublishedAtUtc
        )
        OUTPUT INSERTED.Id AS NewId
        VALUES (
          @AcademicYear, @GradeId, @SubjectId, @ExamRound, @ExamScope, @ExamDate, @StartTime, @EndTime,
          @DurationMinutes, @ExamHall, @Notes, N'Scheduled', @PublishState, @IsPublished,
          @CreatedByUserId, @CreatedByName, SYSUTCDATETIME(),
          @PublishedByUserId, @PublishedByName, CASE WHEN @IsPublished = 1 THEN SYSUTCDATETIME() ELSE NULL END
        )
      `);
    const newId = Number(res.recordset[0]?.NewId);
    const created = (await this.getExaminationScheduleEntryById(newId))!;
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: created.id,
        academicYear: created.academicYear,
        action: auditExtra?.action ?? 'Create',
        summary: `إضافة امتحان: ${created.subjectName} (${created.gradeName} - ${created.examRoundLabel}) يوم ${created.examDate} في ${created.examHall}`,
        details: auditExtra?.overrideReason ? { overrideReason: auditExtra.overrideReason } : {},
      },
      actor
    );
    return created;
  },

  async updateExaminationScheduleEntry(
    id: number,
    input: {
      academicYear: number;
      gradeId: number;
      subjectId: number;
      examRound: ExamRoundNumber;
      examScope: ExamScope;
      examDate: string;
      startTime: string;
      endTime: string;
      durationMinutes?: number;
      examHall: string;
      notes?: string;
    },
    actor?: { userId?: number | null; name?: string },
    overrideReason?: string
  ): Promise<HydratedExaminationScheduleEntry | null> {
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const duration =
      input.durationMinutes && input.durationMinutes > 0
        ? input.durationMinutes
        : computeDurationMinutes(input.startTime, input.endTime);

    if (!isSqlConfigured()) {
      const entry = store.examinationScheduleEntries.find((e) => e.id === id);
      if (!entry) return null;
      entry.academicYear = input.academicYear;
      entry.gradeId = input.gradeId;
      entry.subjectId = input.subjectId;
      entry.examRound = input.examRound;
      entry.examScope = input.examScope;
      entry.examDate = input.examDate;
      entry.startTime = input.startTime;
      entry.endTime = input.endTime;
      entry.durationMinutes = duration;
      entry.examHall = input.examHall.trim();
      entry.notes = (input.notes ?? '').trim();
      entry.updatedByUserId = actorId;
      entry.updatedByName = actorName;
      entry.updatedAt = nowIso;
      const hydrated = store.hydrateExamSchedule(entry);
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Exam',
          entityId: hydrated.id,
          academicYear: hydrated.academicYear,
          action: overrideReason ? 'ConflictOverride' : 'Update',
          summary: `تعديل امتحان: ${hydrated.subjectName} (${hydrated.examDate})`,
          details: overrideReason ? { overrideReason } : {},
        },
        actor
      );
      return hydrated;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .input('AcademicYear', sql.Int, input.academicYear)
      .input('GradeId', sql.Int, input.gradeId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('ExamRound', sql.Int, input.examRound)
      .input('ExamScope', sql.NVarChar(20), input.examScope)
      .input('ExamDate', sql.NVarChar(20), input.examDate)
      .input('StartTime', sql.NVarChar(10), input.startTime)
      .input('EndTime', sql.NVarChar(10), input.endTime)
      .input('DurationMinutes', sql.Int, duration)
      .input('ExamHall', sql.NVarChar(150), input.examHall.trim())
      .input('Notes', sql.NVarChar(500), (input.notes ?? '').trim())
      .input('UpdatedByUserId', sql.Int, actorId)
      .input('UpdatedByName', sql.NVarChar(200), actorName)
      .query(`
        UPDATE dbo.ExaminationScheduleEntries
        SET AcademicYear = @AcademicYear,
            GradeId = @GradeId,
            SubjectId = @SubjectId,
            ExamRound = @ExamRound,
            ExamScope = @ExamScope,
            ExamDate = @ExamDate,
            StartTime = @StartTime,
            EndTime = @EndTime,
            DurationMinutes = @DurationMinutes,
            ExamHall = @ExamHall,
            Notes = @Notes,
            UpdatedByUserId = @UpdatedByUserId,
            UpdatedByName = @UpdatedByName,
            UpdatedAtUtc = SYSUTCDATETIME()
        WHERE Id = @Id
      `);
    if ((res.rowsAffected[0] ?? 0) === 0) return null;
    const updated = await this.getExaminationScheduleEntryById(id);
    if (updated) {
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Exam',
          entityId: updated.id,
          academicYear: updated.academicYear,
          action: overrideReason ? 'ConflictOverride' : 'Update',
          summary: `تعديل امتحان: ${updated.subjectName} (${updated.examDate})`,
          details: overrideReason ? { overrideReason } : {},
        },
        actor
      );
    }
    return updated;
  },

  async updateExamStatus(
    id: number,
    input: {
      status: ExamStatus;
      statusReason: string | null;
      newExamDate?: string | null;
      newStartTime?: string | null;
      newEndTime?: string | null;
      newExamHall?: string | null;
    },
    actor?: { userId?: number | null; name?: string }
  ): Promise<HydratedExaminationScheduleEntry | null> {
    const existing = await this.getExaminationScheduleEntryById(id);
    if (!existing) return null;
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const cleanReason =
      input.status === 'Scheduled'
        ? null
        : (input.statusReason ?? '').trim() || (input.status === 'Cancelled' ? 'إلغاء إداري' : 'تأجيل إداري');

    const nextDate = input.newExamDate?.trim() || existing.examDate;
    const nextStart = input.newStartTime?.trim() || existing.startTime;
    const nextEnd = input.newEndTime?.trim() || existing.endTime;
    const nextHall = input.newExamHall?.trim() || existing.examHall;
    const nextDuration = computeDurationMinutes(nextStart, nextEnd) || existing.durationMinutes;
    const postponedFromDate =
      input.status === 'Postponed'
        ? existing.postponedFromDate || existing.examDate
        : input.status === 'Scheduled'
          ? null
          : existing.postponedFromDate;

    if (!isSqlConfigured()) {
      const entry = store.examinationScheduleEntries.find((e) => e.id === id);
      if (!entry) return null;
      entry.status = input.status;
      entry.statusReason = cleanReason;
      entry.postponedFromDate = postponedFromDate;
      entry.examDate = nextDate;
      entry.startTime = nextStart;
      entry.endTime = nextEnd;
      entry.durationMinutes = nextDuration;
      entry.examHall = nextHall;
      entry.updatedByUserId = actorId;
      entry.updatedByName = actorName;
      entry.updatedAt = nowIso;
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      await pool
        .request()
        .input('Id', sql.Int, id)
        .input('Status', sql.NVarChar(20), input.status)
        .input('StatusReason', sql.NVarChar(400), cleanReason)
        .input('PostponedFromDate', sql.NVarChar(20), postponedFromDate)
        .input('ExamDate', sql.NVarChar(20), nextDate)
        .input('StartTime', sql.NVarChar(10), nextStart)
        .input('EndTime', sql.NVarChar(10), nextEnd)
        .input('DurationMinutes', sql.Int, nextDuration)
        .input('ExamHall', sql.NVarChar(150), nextHall)
        .input('UpdatedByUserId', sql.Int, actorId)
        .input('UpdatedByName', sql.NVarChar(200), actorName)
        .query(`
          UPDATE dbo.ExaminationScheduleEntries
          SET Status = @Status,
              StatusReason = @StatusReason,
              PostponedFromDate = @PostponedFromDate,
              ExamDate = @ExamDate,
              StartTime = @StartTime,
              EndTime = @EndTime,
              DurationMinutes = @DurationMinutes,
              ExamHall = @ExamHall,
              UpdatedByUserId = @UpdatedByUserId,
              UpdatedByName = @UpdatedByName,
              UpdatedAtUtc = SYSUTCDATETIME()
          WHERE Id = @Id
        `);
    }

    const updated = await this.getExaminationScheduleEntryById(id);
    const action: ScheduleAuditAction =
      input.status === 'Cancelled' ? 'Cancel' : input.status === 'Postponed' ? 'Postpone' : 'Restore';
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: id,
        academicYear: existing.academicYear,
        action,
        summary: `${action === 'Cancel' ? 'إلغاء' : action === 'Postpone' ? 'تأجيل' : 'استعادة'} امتحان ${existing.subjectName} (${existing.examRoundLabel})${cleanReason ? ` - ${cleanReason}` : ''}`,
        details: { previousDate: existing.examDate, nextDate, status: input.status, reason: cleanReason },
      },
      actor
    );
    return updated;
  },

  async deleteExaminationScheduleEntry(
    id: number,
    actor?: { userId?: number | null; name?: string }
  ): Promise<boolean> {
    const existing = await this.getExaminationScheduleEntryById(id);
    if (!existing) return false;
    if (!isSqlConfigured()) {
      const idx = store.examinationScheduleEntries.findIndex((e) => e.id === id);
      if (idx === -1) return false;
      store.examinationScheduleEntries.splice(idx, 1);
      for (let i = store.examSupervisorAssignments.length - 1; i >= 0; i--) {
        if (store.examSupervisorAssignments[i].examScheduleId === id) {
          store.examSupervisorAssignments.splice(i, 1);
        }
      }
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const res = await pool
        .request()
        .input('Id', sql.Int, id)
        .query('DELETE FROM dbo.ExaminationScheduleEntries WHERE Id = @Id');
      if ((res.rowsAffected[0] ?? 0) === 0) return false;
    }

    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: id,
        academicYear: existing.academicYear,
        action: 'Delete',
        summary: `حذف امتحان ${existing.subjectName} (${existing.gradeName} - ${existing.examRoundLabel})`,
      },
      actor
    );
    return true;
  },

  async setExamPublishState(
    id: number,
    publishState: SchedulePublishState,
    actor?: { userId?: number | null; name?: string }
  ): Promise<HydratedExaminationScheduleEntry | null> {
    const isPublished = publishState === 'Published';
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';

    if (!isSqlConfigured()) {
      const entry = store.examinationScheduleEntries.find((e) => e.id === id);
      if (!entry) return null;
      entry.publishState = publishState;
      entry.isPublished = isPublished;
      entry.updatedByUserId = actorId;
      entry.updatedByName = actorName;
      entry.updatedAt = nowIso;
      if (isPublished) {
        entry.publishedByUserId = actorId;
        entry.publishedByName = actorName;
        entry.publishedAt = nowIso;
      }
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const res = await pool
        .request()
        .input('Id', sql.Int, id)
        .input('PublishState', sql.NVarChar(20), publishState)
        .input('IsPublished', sql.Bit, isPublished)
        .input('ActorId', sql.Int, actorId)
        .input('ActorName', sql.NVarChar(200), actorName)
        .query(`
          UPDATE dbo.ExaminationScheduleEntries
          SET PublishState = @PublishState,
              IsPublished = @IsPublished,
              UpdatedByUserId = @ActorId,
              UpdatedByName = @ActorName,
              UpdatedAtUtc = SYSUTCDATETIME(),
              PublishedByUserId = CASE WHEN @IsPublished = 1 THEN @ActorId ELSE PublishedByUserId END,
              PublishedByName = CASE WHEN @IsPublished = 1 THEN @ActorName ELSE PublishedByName END,
              PublishedAtUtc = CASE WHEN @IsPublished = 1 THEN SYSUTCDATETIME() ELSE PublishedAtUtc END
          WHERE Id = @Id
        `);
      if ((res.rowsAffected[0] ?? 0) === 0) return null;
    }

    const updated = await this.getExaminationScheduleEntryById(id);
    if (updated) {
      const action: ScheduleAuditAction =
        publishState === 'Published' ? 'Publish' : publishState === 'Archived' ? 'Archive' : 'Unpublish';
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Exam',
          entityId: id,
          academicYear: updated.academicYear,
          action,
          summary: `${action === 'Publish' ? 'نشر' : action === 'Archive' ? 'أرشفة' : 'إلغاء نشر'} امتحان ${updated.subjectName}`,
        },
        actor
      );
    }
    return updated;
  },

  async bulkPublishExamSchedule(
    params: { academicYear: number; examRound?: number | null; gradeId?: number | null },
    publishState: SchedulePublishState,
    actor?: { userId?: number | null; name?: string }
  ): Promise<number> {
    const isPublished = publishState === 'Published';
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    let affected = 0;

    if (!isSqlConfigured()) {
      for (const e of store.examinationScheduleEntries) {
        if (e.academicYear !== params.academicYear) continue;
        if (params.examRound && e.examRound !== params.examRound) continue;
        if (params.gradeId && e.gradeId !== params.gradeId) continue;
        if (publishState !== 'Archived' && e.publishState === 'Archived') continue;
        if (e.publishState === publishState) continue;
        e.publishState = publishState;
        e.isPublished = isPublished;
        e.updatedByUserId = actorId;
        e.updatedByName = actorName;
        e.updatedAt = nowIso;
        if (isPublished) {
          e.publishedByUserId = actorId;
          e.publishedByName = actorName;
          e.publishedAt = nowIso;
        }
        affected++;
      }
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const req = pool
        .request()
        .input('AcademicYear', sql.Int, params.academicYear)
        .input('PublishState', sql.NVarChar(20), publishState)
        .input('IsPublished', sql.Bit, isPublished)
        .input('ActorId', sql.Int, actorId)
        .input('ActorName', sql.NVarChar(200), actorName);
      const clauses: string[] = ['AcademicYear = @AcademicYear', 'PublishState <> @PublishState'];
      if (params.examRound) {
        req.input('ExamRound', sql.Int, params.examRound);
        clauses.push('ExamRound = @ExamRound');
      }
      if (params.gradeId) {
        req.input('GradeId', sql.Int, params.gradeId);
        clauses.push('GradeId = @GradeId');
      }
      if (publishState !== 'Archived') {
        clauses.push("PublishState <> N'Archived'");
      }
      const res = await req.query(`
        UPDATE dbo.ExaminationScheduleEntries
        SET PublishState = @PublishState,
            IsPublished = @IsPublished,
            UpdatedByUserId = @ActorId,
            UpdatedByName = @ActorName,
            UpdatedAtUtc = SYSUTCDATETIME(),
            PublishedByUserId = CASE WHEN @IsPublished = 1 THEN @ActorId ELSE PublishedByUserId END,
            PublishedByName = CASE WHEN @IsPublished = 1 THEN @ActorName ELSE PublishedByName END,
            PublishedAtUtc = CASE WHEN @IsPublished = 1 THEN SYSUTCDATETIME() ELSE PublishedAtUtc END
        WHERE ${clauses.join(' AND ')}
      `);
      affected = res.rowsAffected[0] ?? 0;
    }

    const action: ScheduleAuditAction =
      publishState === 'Published' ? 'Publish' : publishState === 'Archived' ? 'Archive' : 'Unpublish';
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: params.gradeId ?? 0,
        academicYear: params.academicYear,
        action,
        summary: `تحديث حالة النشر (${publishState}) لجدول الامتحانات - ${affected} مادة`,
      },
      actor
    );
    return affected;
  },

  async copyExamScheduleBatch(
    items: Array<{
      academicYear: number;
      gradeId: number;
      subjectId: number;
      examRound: ExamRoundNumber;
      examScope: ExamScope;
      examDate: string;
      startTime: string;
      endTime: string;
      durationMinutes: number;
      examHall: string;
      notes: string;
    }>,
    meta: { sourceYear: number; sourceRound: ExamRoundNumber; targetYear: number; targetRound: ExamRoundNumber },
    actor?: { userId?: number | null; name?: string }
  ): Promise<number> {
    if (items.length === 0) return 0;
    const nowIso = new Date().toISOString();
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';

    if (!isSqlConfigured()) {
      for (const item of items) {
        store.examinationScheduleEntries.push({
          id: store.nextId('examSchedule'),
          academicYear: item.academicYear,
          gradeId: item.gradeId,
          subjectId: item.subjectId,
          examRound: item.examRound,
          examScope: item.examScope,
          examDate: item.examDate,
          startTime: item.startTime,
          endTime: item.endTime,
          durationMinutes: item.durationMinutes,
          examHall: item.examHall,
          notes: item.notes,
          status: 'Scheduled',
          statusReason: null,
          postponedFromDate: null,
          publishState: 'Draft',
          isPublished: false,
          createdByUserId: actorId,
          createdByName: actorName,
          createdAt: nowIso,
          updatedByUserId: null,
          updatedByName: null,
          updatedAt: null,
          publishedByUserId: null,
          publishedByName: null,
          publishedAt: null,
        });
      }
    } else {
      await ensureSchedulesSchema();
      const pool = await getSqlPool();
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        for (const item of items) {
          await new sql.Request(tx)
            .input('AcademicYear', sql.Int, item.academicYear)
            .input('GradeId', sql.Int, item.gradeId)
            .input('SubjectId', sql.Int, item.subjectId)
            .input('ExamRound', sql.Int, item.examRound)
            .input('ExamScope', sql.NVarChar(20), item.examScope)
            .input('ExamDate', sql.NVarChar(20), item.examDate)
            .input('StartTime', sql.NVarChar(10), item.startTime)
            .input('EndTime', sql.NVarChar(10), item.endTime)
            .input('DurationMinutes', sql.Int, item.durationMinutes)
            .input('ExamHall', sql.NVarChar(150), item.examHall)
            .input('Notes', sql.NVarChar(500), item.notes)
            .input('CreatedByUserId', sql.Int, actorId)
            .input('CreatedByName', sql.NVarChar(200), actorName)
            .query(`
              INSERT INTO dbo.ExaminationScheduleEntries (
                AcademicYear, GradeId, SubjectId, ExamRound, ExamScope, ExamDate, StartTime, EndTime,
                DurationMinutes, ExamHall, Notes, Status, PublishState, IsPublished,
                CreatedByUserId, CreatedByName, CreatedAtUtc
              )
              VALUES (
                @AcademicYear, @GradeId, @SubjectId, @ExamRound, @ExamScope, @ExamDate, @StartTime, @EndTime,
                @DurationMinutes, @ExamHall, @Notes, N'Scheduled', N'Draft', 0,
                @CreatedByUserId, @CreatedByName, SYSUTCDATETIME()
              )
            `);
        }
        await tx.commit();
      } catch (err) {
        await tx.rollback();
        throw err;
      }
    }

    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: meta.targetRound,
        academicYear: meta.targetYear,
        action: 'Copy',
        summary: `نسخ ${items.length} امتحان من ${formatExamRoundDisplay(meta.sourceRound)} (${formatAcademicYearLabel(meta.sourceYear)}) إلى ${formatExamRoundDisplay(meta.targetRound)} (${formatAcademicYearLabel(meta.targetYear)}) كمسودة`,
        details: meta,
      },
      actor
    );
    return items.length;
  },

  async assignExamSupervisor(
    examScheduleId: number,
    doctorId: number,
    roleLabel: string,
    actor?: { userId?: number | null; name?: string }
  ): Promise<{ assignment: HydratedExamSupervisorAssignment | null; alreadyAssigned: boolean }> {
    const exam = await this.getExaminationScheduleEntryById(examScheduleId);
    if (!exam) return { assignment: null, alreadyAssigned: false };
    const cleanRole = roleLabel.trim() || 'مراقب لجنة امتحان';
    const actorId = actor?.userId ?? null;
    const actorName = actor?.name?.trim() || 'الإدارة';
    const nowIso = new Date().toISOString();

    if (!isSqlConfigured()) {
      const exists = store.examSupervisorAssignments.find(
        (a) => a.examScheduleId === examScheduleId && a.doctorId === doctorId
      );
      if (exists) {
        const doc = store.getUser(doctorId);
        return {
          assignment: {
            ...exists,
            doctorName: doc?.fullName ?? '',
            doctorCode: doc?.code ?? '',
            doctorEmail: doc?.email ?? '',
          },
          alreadyAssigned: true,
        };
      }
      const created: ExamSupervisorAssignment = {
        id: store.nextId('examSupervisor'),
        examScheduleId,
        doctorId,
        roleLabel: cleanRole,
        assignedByUserId: actorId,
        assignedByName: actorName,
        assignedAt: nowIso,
      };
      store.examSupervisorAssignments.push(created);
      const doc = store.getUser(doctorId);
      const hydrated: HydratedExamSupervisorAssignment = {
        ...created,
        doctorName: doc?.fullName ?? `دكتور #${doctorId}`,
        doctorCode: doc?.code ?? '',
        doctorEmail: doc?.email ?? '',
      };
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Exam',
          entityId: examScheduleId,
          academicYear: exam.academicYear,
          action: 'AssignSupervisor',
          summary: `تعيين ${hydrated.doctorName} (${cleanRole}) لإشراف امتحان ${exam.subjectName}`,
        },
        actor
      );
      return { assignment: hydrated, alreadyAssigned: false };
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const check = await pool
      .request()
      .input('ExamScheduleId', sql.Int, examScheduleId)
      .input('DoctorId', sql.Int, doctorId)
      .query(`
        SELECT TOP 1 s.*, u.FullName AS DoctorName, u.Code AS DoctorCode, u.Email AS DoctorEmail
        FROM dbo.ExamSupervisorAssignments s
        LEFT JOIN dbo.Users u ON s.DoctorId = u.Id
        WHERE s.ExamScheduleId = @ExamScheduleId AND s.DoctorId = @DoctorId
      `);
    if (check.recordset[0]) {
      return { assignment: mapExamSupervisorRow(check.recordset[0]), alreadyAssigned: true };
    }
    const ins = await pool
      .request()
      .input('ExamScheduleId', sql.Int, examScheduleId)
      .input('DoctorId', sql.Int, doctorId)
      .input('RoleLabel', sql.NVarChar(120), cleanRole)
      .input('AssignedByUserId', sql.Int, actorId)
      .input('AssignedByName', sql.NVarChar(200), actorName)
      .query(`
        INSERT INTO dbo.ExamSupervisorAssignments (
          ExamScheduleId, DoctorId, RoleLabel, AssignedByUserId, AssignedByName, AssignedAtUtc
        )
        OUTPUT INSERTED.Id AS NewId
        VALUES (@ExamScheduleId, @DoctorId, @RoleLabel, @AssignedByUserId, @AssignedByName, SYSUTCDATETIME())
      `);
    const newId = Number(ins.recordset[0]?.NewId);
    const loaded = await pool
      .request()
      .input('Id', sql.Int, newId)
      .query(`
        SELECT TOP 1 s.*, u.FullName AS DoctorName, u.Code AS DoctorCode, u.Email AS DoctorEmail
        FROM dbo.ExamSupervisorAssignments s
        LEFT JOIN dbo.Users u ON s.DoctorId = u.Id
        WHERE s.Id = @Id
      `);
    const hydrated = mapExamSupervisorRow(loaded.recordset[0]);
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: examScheduleId,
        academicYear: exam.academicYear,
        action: 'AssignSupervisor',
        summary: `تعيين ${hydrated.doctorName} (${cleanRole}) لإشراف امتحان ${exam.subjectName}`,
      },
      actor
    );
    return { assignment: hydrated, alreadyAssigned: false };
  },

  async removeExamSupervisor(
    assignmentId: number,
    actor?: { userId?: number | null; name?: string }
  ): Promise<boolean> {
    if (!isSqlConfigured()) {
      const idx = store.examSupervisorAssignments.findIndex((a) => a.id === assignmentId);
      if (idx === -1) return false;
      const target = store.examSupervisorAssignments[idx];
      const exam = store.examinationScheduleEntries.find((e) => e.id === target.examScheduleId);
      store.examSupervisorAssignments.splice(idx, 1);
      await this.addScheduleAuditLog(
        {
          scheduleType: 'Exam',
          entityId: target.examScheduleId,
          academicYear: exam?.academicYear ?? 2025,
          action: 'RemoveSupervisor',
          summary: `إلغاء تكليف إشراف امتحان رقم #${target.examScheduleId}`,
        },
        actor
      );
      return true;
    }

    await ensureSchedulesSchema();
    const pool = await getSqlPool();
    const existingRes = await pool
      .request()
      .input('Id', sql.Int, assignmentId)
      .query(`
        SELECT TOP 1 s.ExamScheduleId, e.AcademicYear
        FROM dbo.ExamSupervisorAssignments s
        LEFT JOIN dbo.ExaminationScheduleEntries e ON s.ExamScheduleId = e.Id
        WHERE s.Id = @Id
      `);
    const existing = existingRes.recordset[0];
    if (!existing) return false;
    await pool.request().input('Id', sql.Int, assignmentId).query('DELETE FROM dbo.ExamSupervisorAssignments WHERE Id = @Id');
    await this.addScheduleAuditLog(
      {
        scheduleType: 'Exam',
        entityId: Number(existing.ExamScheduleId),
        academicYear: Number(existing.AcademicYear ?? 2025),
        action: 'RemoveSupervisor',
        summary: `إلغاء تكليف إشراف امتحان رقم #${existing.ExamScheduleId}`,
      },
      actor
    );
    return true;
  },

  async getExamSupervisionsForDoctor(
    doctorId: number,
    academicYear?: number | null
  ): Promise<Array<{ exam: HydratedExaminationScheduleEntry; assignment: HydratedExamSupervisorAssignment }>> {
    const allExams = await this.getExaminationScheduleEntries({
      academicYear: academicYear ?? null,
      publishState: 'Published',
    });
    const out: Array<{ exam: HydratedExaminationScheduleEntry; assignment: HydratedExamSupervisorAssignment }> = [];
    for (const exam of allExams) {
      for (const sup of exam.supervisors) {
        if (sup.doctorId === doctorId) {
          out.push({ exam, assignment: sup });
        }
      }
    }
    return out;
  },
};

let userProfileSchemaEnsured = false;
let userProfileSchemaPromise: Promise<void> | null = null;

async function ensureUserProfileSchema(): Promise<void> {
  if (userProfileSchemaEnsured) return;
  if (!userProfileSchemaPromise) {
    userProfileSchemaPromise = (async () => {
      const pool = await getSqlPool();
      await pool.request().query(`
        IF COL_LENGTH('dbo.Users', 'ProfilePicture') IS NULL
        BEGIN
            ALTER TABLE dbo.Users ADD ProfilePicture NVARCHAR(500) NULL;
        END;

        IF COL_LENGTH('dbo.Users', 'AcademicStatus') IS NULL
        BEGIN
            ALTER TABLE dbo.Users ADD AcademicStatus NVARCHAR(20) NOT NULL CONSTRAINT DF_Users_AcademicStatus DEFAULT (N'Active');
        END;

        IF COL_LENGTH('dbo.Users', 'GraduationDate') IS NULL
        BEGIN
            ALTER TABLE dbo.Users ADD GraduationDate NVARCHAR(20) NULL;
        END;

        IF COL_LENGTH('dbo.Users', 'GraduationYear') IS NULL
        BEGIN
            ALTER TABLE dbo.Users ADD GraduationYear INT NULL;
        END;

        IF COL_LENGTH('dbo.Users', 'GraduationNotes') IS NULL
        BEGIN
            ALTER TABLE dbo.Users ADD GraduationNotes NVARCHAR(MAX) NULL;
        END;

        IF OBJECT_ID('dbo.StudentAdmissionProfiles', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.StudentAdmissionProfiles (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StudentAdmissionProfiles PRIMARY KEY,
                StudentId INT NOT NULL,
                ApplicationNumber NVARCHAR(60) NULL,
                ApplicationDate NVARCHAR(20) NULL,
                FullNameEnglish NVARCHAR(200) NULL,
                DateOfBirth NVARCHAR(20) NULL,
                PlaceOfBirth NVARCHAR(150) NULL,
                Gender NVARCHAR(20) NULL,
                Address NVARCHAR(400) NULL,
                MobileNumber NVARCHAR(40) NULL,
                ParentName NVARCHAR(200) NULL,
                ParentMobile NVARCHAR(40) NULL,
                PreviousQualification NVARCHAR(250) NULL,
                PreviousSchool NVARCHAR(250) NULL,
                ChurchName NVARCHAR(200) NULL,
                Diocese NVARCHAR(200) NULL,
                ConfessionFather NVARCHAR(200) NULL,
                AdmissionNotes NVARCHAR(MAX) NULL,
                AdmissionStatus NVARCHAR(20) NOT NULL CONSTRAINT DF_StudentAdmissionProfiles_Status DEFAULT (N'Accepted'),
                SourceAdmissionRequestId INT NULL,
                DocumentsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_StudentAdmissionProfiles_Docs DEFAULT (N'[]'),
                CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_StudentAdmissionProfiles_Created DEFAULT (SYSUTCDATETIME()),
                UpdatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_StudentAdmissionProfiles_Updated DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT UQ_StudentAdmissionProfiles_StudentId UNIQUE (StudentId),
                CONSTRAINT FK_StudentAdmissionProfiles_Users
                    FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE
            );
        END;

        IF OBJECT_ID('dbo.StudentStatusAuditLogs', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.StudentStatusAuditLogs (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StudentStatusAuditLogs PRIMARY KEY,
                StudentId INT NOT NULL,
                FromStatus NVARCHAR(20) NOT NULL,
                ToStatus NVARCHAR(20) NOT NULL,
                ActionType NVARCHAR(30) NOT NULL,
                Reason NVARCHAR(MAX) NOT NULL,
                GraduationDate NVARCHAR(20) NULL,
                GraduationYear INT NULL,
                ChangedByUserId INT NULL,
                ChangedByName NVARCHAR(200) NOT NULL,
                ChangedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_StudentStatusAuditLogs_At DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT FK_StudentStatusAuditLogs_Users
                    FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE
            );
        END;
      `);
      userProfileSchemaEnsured = true;
    })().catch((err) => {
      userProfileSchemaPromise = null;
      throw err;
    });
  }
  await userProfileSchemaPromise;
}

let academicYearReconciled = false;
let academicYearReconcilePromise: Promise<void> | null = null;

async function ensureAcademicYearReconciled(): Promise<void> {
  if (academicYearReconciled) return;
  if (!academicYearReconcilePromise) {
    academicYearReconcilePromise = (async () => {
      try {
        const pool = await getSqlPool();
        const caps = await getGradeSchemaCaps();
        const roundCol = caps.hasRound ? '[Round]' : 'NULL';
        const pubCol = caps.hasIsPublished ? 'IsPublished' : 'NULL';
        const roundMatch = caps.hasRound
          ? 'AND ISNULL(dup.[Round], 1) = ISNULL(ssg.[Round], 1)'
          : '';

        await pool.request().query(`
          SET XACT_ABORT ON;
          IF OBJECT_ID('dbo.StudentSubjectGrades', 'U') IS NOT NULL
             AND EXISTS (SELECT 1 FROM dbo.StudentSubjectGrades WHERE [Year] IS NULL OR [Year] = 0)
          BEGIN
              BEGIN TRANSACTION;

              IF OBJECT_ID('dbo.StudentSubjectGrades_YearBackup_2025_2026', 'U') IS NULL
              BEGIN
                  CREATE TABLE dbo.StudentSubjectGrades_YearBackup_2025_2026 (
                      BackupId INT IDENTITY(1, 1) PRIMARY KEY,
                      GradeRecordId INT NOT NULL,
                      StudentId INT NOT NULL,
                      SubjectId INT NOT NULL,
                      GradeId INT NOT NULL,
                      Score FLOAT NOT NULL,
                      PreviousYear INT NULL,
                      ReconciledYear INT NOT NULL,
                      [Round] INT NULL,
                      IsPublished BIT NULL,
                      MigrationBatch NVARCHAR(64) NOT NULL,
                      BackedUpAtUtc DATETIME2 NOT NULL CONSTRAINT DF_YearBackup_AtUtc DEFAULT (SYSUTCDATETIME())
                  );
              END;

              INSERT INTO dbo.StudentSubjectGrades_YearBackup_2025_2026 (
                  GradeRecordId, StudentId, SubjectId, GradeId, Score, PreviousYear, ReconciledYear, [Round], IsPublished, MigrationBatch
              )
              SELECT
                  ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.[Year], 2025,
                  ${roundCol}, ${pubCol}, N'AUTO_RECONCILE_2025_2026'
              FROM dbo.StudentSubjectGrades ssg
              WHERE (ssg.[Year] IS NULL OR ssg.[Year] = 0)
                AND NOT EXISTS (
                  SELECT 1 FROM dbo.StudentSubjectGrades_YearBackup_2025_2026 b
                  WHERE b.GradeRecordId = ssg.Id
                )
                AND NOT EXISTS (
                  SELECT 1 FROM dbo.StudentSubjectGrades dup
                  WHERE dup.StudentId = ssg.StudentId
                    AND dup.SubjectId = ssg.SubjectId
                    AND dup.GradeId = ssg.GradeId
                    AND dup.[Year] = 2025
                    ${roundMatch}
                );

              UPDATE ssg
              SET ssg.[Year] = 2025
              FROM dbo.StudentSubjectGrades ssg
              WHERE (ssg.[Year] IS NULL OR ssg.[Year] = 0)
                AND NOT EXISTS (
                  SELECT 1 FROM dbo.StudentSubjectGrades dup
                  WHERE dup.StudentId = ssg.StudentId
                    AND dup.SubjectId = ssg.SubjectId
                    AND dup.GradeId = ssg.GradeId
                    AND dup.[Year] = 2025
                    ${roundMatch}
                );

              COMMIT TRANSACTION;
          END;
        `);
      } catch (err) {
        // Non-fatal fallback: SQL query expressions and mapGradeRecordRow still treat Year = 0/NULL as 2025 ("2025/2026").
        console.warn('Academic year reconciliation check skipped/fallback:', (err as Error)?.message || err);
      }
      academicYearReconciled = true;
    })();
  }
  await academicYearReconcilePromise;
}

let admissionSchemaEnsured = false;
let admissionSchemaPromise: Promise<void> | null = null;

async function ensureAdmissionTables(): Promise<void> {
  if (admissionSchemaEnsured) return;
  if (!admissionSchemaPromise) {
    admissionSchemaPromise = (async () => {
      const pool = await getSqlPool();
      await pool.request().query(`
        IF OBJECT_ID('dbo.AdmissionRequests', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.AdmissionRequests (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AdmissionRequests PRIMARY KEY,
                RequestCode NVARCHAR(40) NOT NULL,
                FullName NVARCHAR(200) NOT NULL,
                Phone NVARCHAR(40) NOT NULL,
                NormalizedPhone NVARCHAR(32) NOT NULL,
                DateOfBirth NVARCHAR(20) NOT NULL,
                Qualification NVARCHAR(250) NOT NULL,
                Church NVARCHAR(200) NOT NULL,
                Diocese NVARCHAR(200) NOT NULL,
                ServiceName NVARCHAR(200) NOT NULL,
                ConfessionFather NVARCHAR(200) NOT NULL,
                Status NVARCHAR(20) NOT NULL CONSTRAINT DF_AdmissionRequests_Status DEFAULT (N'Pending'),
                AdminNote NVARCHAR(MAX) NOT NULL CONSTRAINT DF_AdmissionRequests_AdminNote DEFAULT (N''),
                RejectionReason NVARCHAR(MAX) NOT NULL CONSTRAINT DF_AdmissionRequests_RejectionReason DEFAULT (N''),
                ReviewedBy NVARCHAR(200) NULL,
                ReviewedAt DATETIME2 NULL,
                CreatedStudentId INT NULL,
                DocumentsJson NVARCHAR(MAX) NOT NULL,
                SubmittedAt DATETIME2 NOT NULL CONSTRAINT DF_AdmissionRequests_SubmittedAt DEFAULT (SYSUTCDATETIME()),
                UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_AdmissionRequests_UpdatedAt DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT CK_AdmissionRequests_Status CHECK (Status IN (N'Pending', N'Accepted', N'Rejected'))
            );
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'UX_AdmissionRequests_RequestCode'
              AND object_id = OBJECT_ID('dbo.AdmissionRequests')
        )
        BEGIN
            CREATE UNIQUE NONCLUSTERED INDEX UX_AdmissionRequests_RequestCode
            ON dbo.AdmissionRequests (RequestCode);
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'IX_AdmissionRequests_NormalizedPhone_Status'
              AND object_id = OBJECT_ID('dbo.AdmissionRequests')
        )
        BEGIN
            CREATE NONCLUSTERED INDEX IX_AdmissionRequests_NormalizedPhone_Status
            ON dbo.AdmissionRequests (NormalizedPhone, Status);
        END;

        IF OBJECT_ID('dbo.AdmissionRequestHistory', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.AdmissionRequestHistory (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AdmissionRequestHistory PRIMARY KEY,
                AdmissionRequestId INT NOT NULL,
                FromStatus NVARCHAR(20) NULL,
                ToStatus NVARCHAR(20) NOT NULL,
                ActionLabel NVARCHAR(150) NOT NULL,
                Note NVARCHAR(MAX) NOT NULL CONSTRAINT DF_AdmissionRequestHistory_Note DEFAULT (N''),
                ChangedBy NVARCHAR(200) NOT NULL,
                ChangedAt DATETIME2 NOT NULL CONSTRAINT DF_AdmissionRequestHistory_ChangedAt DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT FK_AdmissionRequestHistory_AdmissionRequests
                    FOREIGN KEY (AdmissionRequestId) REFERENCES dbo.AdmissionRequests(Id) ON DELETE CASCADE
            );
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'IX_AdmissionRequestHistory_RequestId'
              AND object_id = OBJECT_ID('dbo.AdmissionRequestHistory')
        )
        BEGIN
            CREATE NONCLUSTERED INDEX IX_AdmissionRequestHistory_RequestId
            ON dbo.AdmissionRequestHistory (AdmissionRequestId, ChangedAt);
        END;
      `);
      admissionSchemaEnsured = true;
    })().catch((err) => {
      admissionSchemaPromise = null;
      throw err;
    });
  }
  await admissionSchemaPromise;
}

function hydrateStoreAdmission(r: AdmissionRequest): AdmissionRequest {
  const history = store.admissionHistory
    .filter((h) => h.admissionRequestId === r.id)
    .slice()
    .sort((a, b) => a.id - b.id);
  return {
    ...r,
    documents: { ...r.documents },
    history,
  };
}

function mapAdmissionRow(r: any): AdmissionRequest {
  let docs: Record<AdmissionDocKey, AdmissionDocumentMeta>;
  try {
    docs = JSON.parse(String(r.DocumentsJson ?? '{}'));
  } catch {
    docs = {} as Record<AdmissionDocKey, AdmissionDocumentMeta>;
  }
  return {
    id: Number(r.Id),
    requestCode: String(r.RequestCode ?? ''),
    fullName: String(r.FullName ?? ''),
    phone: String(r.Phone ?? ''),
    normalizedPhone: String(r.NormalizedPhone ?? ''),
    dateOfBirth: String(r.DateOfBirth ?? ''),
    qualification: String(r.Qualification ?? ''),
    church: String(r.Church ?? ''),
    diocese: String(r.Diocese ?? ''),
    serviceName: String(r.ServiceName ?? ''),
    confessionFather: String(r.ConfessionFather ?? ''),
    status: (String(r.Status ?? 'Pending') as AdmissionStatus),
    adminNote: String(r.AdminNote ?? ''),
    rejectionReason: String(r.RejectionReason ?? ''),
    reviewedBy: r.ReviewedBy ? String(r.ReviewedBy) : null,
    reviewedAt: r.ReviewedAt ? new Date(r.ReviewedAt).toISOString() : null,
    createdStudentId:
      r.CreatedStudentId !== null && r.CreatedStudentId !== undefined
        ? Number(r.CreatedStudentId)
        : null,
    documents: docs,
    submittedAt: r.SubmittedAt ? new Date(r.SubmittedAt).toISOString() : new Date().toISOString(),
    updatedAt: r.UpdatedAt ? new Date(r.UpdatedAt).toISOString() : new Date().toISOString(),
    history: [],
  };
}

async function fetchAdmissionHistorySql(
  pool: sql.ConnectionPool,
  admissionRequestId: number
): Promise<AdmissionHistoryEntry[]> {
  const res = await pool
    .request()
    .input('AdmissionRequestId', sql.Int, admissionRequestId)
    .query(`
      SELECT *
      FROM dbo.AdmissionRequestHistory
      WHERE AdmissionRequestId = @AdmissionRequestId
      ORDER BY ChangedAt ASC, Id ASC
    `);
  return res.recordset.map((h) => ({
    id: Number(h.Id),
    admissionRequestId: Number(h.AdmissionRequestId),
    fromStatus: h.FromStatus ? (String(h.FromStatus) as AdmissionStatus) : null,
    toStatus: String(h.ToStatus) as AdmissionStatus,
    actionLabel: String(h.ActionLabel ?? ''),
    note: String(h.Note ?? ''),
    changedBy: String(h.ChangedBy ?? ''),
    changedAt: h.ChangedAt ? new Date(h.ChangedAt).toISOString() : new Date().toISOString(),
  }));
}

function markStoreCmsDirty(nowIso: string) {
  store.cmsPublishState.hasUnpublishedChanges = true;
  store.cmsPublishState.lastDraftUpdatedAt = nowIso;
}

async function markSqlCmsDirty(pool: sql.ConnectionPool): Promise<void> {
  await pool.request().query(`
    UPDATE dbo.CmsPublishState
    SET HasUnpublishedChanges = 1,
        LastDraftUpdatedAt = SYSUTCDATETIME()
    WHERE Id = 1
  `);
}

function mapCmsSectionRow(r: any): CmsSection {
  let items: string[] = [];
  try {
    const parsed = JSON.parse(String(r.ItemsJson ?? '[]'));
    if (Array.isArray(parsed)) {
      items = parsed.map((x) => String(x));
    }
  } catch {
    items = [];
  }
  return {
    uid: String(r.UID ?? ''),
    stage: (String(r.Stage ?? 'Published') as CmsStage),
    pageKey: (String(r.PageKey ?? 'home') as CmsPageKey),
    sectionKey: String(r.SectionKey ?? ''),
    sectionType: (String(r.SectionType ?? 'custom_card') as CmsSectionType),
    title: String(r.Title ?? ''),
    subtitle: String(r.Subtitle ?? ''),
    body: String(r.Body ?? ''),
    items,
    imageUrl: String(r.ImageUrl ?? ''),
    secondaryImageUrl: String(r.SecondaryImageUrl ?? ''),
    videoUrl: String(r.VideoUrl ?? ''),
    ctaText: String(r.CtaText ?? ''),
    ctaUrl: String(r.CtaUrl ?? ''),
    displayOrder: Number(r.DisplayOrder ?? 1),
    isEnabled: Boolean(r.IsEnabled ?? true),
    updatedAt: r.UpdatedAt ? new Date(r.UpdatedAt).toISOString() : new Date().toISOString(),
  };
}

function mapCmsTeacherRow(r: any): CmsTeacher {
  return {
    uid: String(r.UID ?? ''),
    stage: (String(r.Stage ?? 'Published') as CmsStage),
    name: String(r.Name ?? ''),
    academicTitle: String(r.AcademicTitle ?? ''),
    bio: String(r.Bio ?? ''),
    imageUrl: String(r.ImageUrl ?? ''),
    thumbUrl: String(r.ThumbUrl ?? r.ImageUrl ?? ''),
    displayOrder: Number(r.DisplayOrder ?? 1),
    isVisible: Boolean(r.IsVisible ?? true),
    updatedAt: r.UpdatedAt ? new Date(r.UpdatedAt).toISOString() : new Date().toISOString(),
  };
}

function mapCmsMediaRow(r: any): CmsMediaItem {
  return {
    id: Number(r.Id),
    title: String(r.Title ?? ''),
    category: (String(r.Category ?? 'general') as CmsMediaCategory),
    filename: String(r.Filename ?? ''),
    thumbFilename: r.ThumbFilename ? String(r.ThumbFilename) : null,
    url: String(r.Url ?? ''),
    thumbUrl: String(r.ThumbUrl ?? r.Url ?? ''),
    mimeType: String(r.MimeType ?? 'image/jpeg'),
    sizeBytes: Number(r.SizeBytes ?? 0),
    isSeedAsset: Boolean(r.IsSeedAsset),
    createdAt: r.CreatedAt ? new Date(r.CreatedAt).toISOString() : new Date().toISOString(),
  };
}

let cmsSchemaEnsured = false;
let cmsSchemaPromise: Promise<void> | null = null;

async function ensureCmsTables(): Promise<void> {
  if (cmsSchemaEnsured) return;
  if (!cmsSchemaPromise) {
    cmsSchemaPromise = (async () => {
      const pool = await getSqlPool();
      await pool.request().query(`
        IF OBJECT_ID('dbo.CmsSections', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.CmsSections (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CmsSections PRIMARY KEY,
                UID NVARCHAR(100) NOT NULL,
                Stage NVARCHAR(20) NOT NULL,
                PageKey NVARCHAR(40) NOT NULL,
                SectionKey NVARCHAR(100) NOT NULL,
                SectionType NVARCHAR(50) NOT NULL,
                Title NVARCHAR(400) NOT NULL CONSTRAINT DF_CmsSections_Title DEFAULT (N''),
                Subtitle NVARCHAR(400) NOT NULL CONSTRAINT DF_CmsSections_Subtitle DEFAULT (N''),
                Body NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CmsSections_Body DEFAULT (N''),
                ItemsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CmsSections_ItemsJson DEFAULT (N'[]'),
                ImageUrl NVARCHAR(500) NOT NULL CONSTRAINT DF_CmsSections_ImageUrl DEFAULT (N''),
                SecondaryImageUrl NVARCHAR(500) NOT NULL CONSTRAINT DF_CmsSections_SecondaryImageUrl DEFAULT (N''),
                VideoUrl NVARCHAR(500) NOT NULL CONSTRAINT DF_CmsSections_VideoUrl DEFAULT (N''),
                CtaText NVARCHAR(200) NOT NULL CONSTRAINT DF_CmsSections_CtaText DEFAULT (N''),
                CtaUrl NVARCHAR(500) NOT NULL CONSTRAINT DF_CmsSections_CtaUrl DEFAULT (N''),
                DisplayOrder INT NOT NULL CONSTRAINT DF_CmsSections_DisplayOrder DEFAULT (1),
                IsEnabled BIT NOT NULL CONSTRAINT DF_CmsSections_IsEnabled DEFAULT (1),
                UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_CmsSections_UpdatedAt DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT CK_CmsSections_Stage CHECK (Stage IN (N'Draft', N'Published'))
            );
            CREATE UNIQUE NONCLUSTERED INDEX UX_CmsSections_UID_Stage ON dbo.CmsSections (UID, Stage);
        END;

        IF OBJECT_ID('dbo.CmsTeachers', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.CmsTeachers (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CmsTeachers PRIMARY KEY,
                UID NVARCHAR(100) NOT NULL,
                Stage NVARCHAR(20) NOT NULL,
                Name NVARCHAR(250) NOT NULL,
                AcademicTitle NVARCHAR(250) NOT NULL CONSTRAINT DF_CmsTeachers_AcademicTitle DEFAULT (N''),
                Bio NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CmsTeachers_Bio DEFAULT (N''),
                ImageUrl NVARCHAR(500) NOT NULL CONSTRAINT DF_CmsTeachers_ImageUrl DEFAULT (N''),
                ThumbUrl NVARCHAR(500) NOT NULL CONSTRAINT DF_CmsTeachers_ThumbUrl DEFAULT (N''),
                DisplayOrder INT NOT NULL CONSTRAINT DF_CmsTeachers_DisplayOrder DEFAULT (1),
                IsVisible BIT NOT NULL CONSTRAINT DF_CmsTeachers_IsVisible DEFAULT (1),
                UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_CmsTeachers_UpdatedAt DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT CK_CmsTeachers_Stage CHECK (Stage IN (N'Draft', N'Published'))
            );
            CREATE UNIQUE NONCLUSTERED INDEX UX_CmsTeachers_UID_Stage ON dbo.CmsTeachers (UID, Stage);
        END;

        IF OBJECT_ID('dbo.CmsSettings', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.CmsSettings (
                SettingKey NVARCHAR(100) NOT NULL CONSTRAINT PK_CmsSettings PRIMARY KEY,
                Category NVARCHAR(40) NOT NULL,
                Label NVARCHAR(200) NOT NULL,
                DraftValue NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CmsSettings_DraftValue DEFAULT (N''),
                PublishedValue NVARCHAR(MAX) NOT NULL CONSTRAINT DF_CmsSettings_PublishedValue DEFAULT (N''),
                UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_CmsSettings_UpdatedAt DEFAULT (SYSUTCDATETIME())
            );
        END;

        IF OBJECT_ID('dbo.CmsMedia', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.CmsMedia (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CmsMedia PRIMARY KEY,
                Title NVARCHAR(250) NOT NULL,
                Category NVARCHAR(40) NOT NULL CONSTRAINT DF_CmsMedia_Category DEFAULT (N'general'),
                Filename NVARCHAR(260) NOT NULL,
                ThumbFilename NVARCHAR(260) NULL,
                Url NVARCHAR(500) NOT NULL,
                ThumbUrl NVARCHAR(500) NOT NULL,
                MimeType NVARCHAR(100) NOT NULL,
                SizeBytes INT NOT NULL CONSTRAINT DF_CmsMedia_SizeBytes DEFAULT (0),
                IsSeedAsset BIT NOT NULL CONSTRAINT DF_CmsMedia_IsSeedAsset DEFAULT (0),
                CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_CmsMedia_CreatedAt DEFAULT (SYSUTCDATETIME())
            );
        END;

        IF OBJECT_ID('dbo.CmsPublishState', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.CmsPublishState (
                Id INT NOT NULL CONSTRAINT PK_CmsPublishState PRIMARY KEY,
                HasUnpublishedChanges BIT NOT NULL CONSTRAINT DF_CmsPublishState_Dirty DEFAULT (0),
                LastPublishedAt DATETIME2 NULL,
                LastPublishedBy NVARCHAR(200) NULL,
                LastDraftUpdatedAt DATETIME2 NULL
            );
            INSERT INTO dbo.CmsPublishState (Id, HasUnpublishedChanges) VALUES (1, 0);
        END;
      `);

      // Seed Sections if empty
      const secCountRes = await pool.request().query('SELECT COUNT(*) AS Cnt FROM dbo.CmsSections');
      if (Number(secCountRes.recordset[0]?.Cnt ?? 0) === 0) {
        const allSeedSections = [...buildSeedSections('Draft'), ...buildSeedSections('Published')];
        for (const s of allSeedSections) {
          await pool
            .request()
            .input('UID', sql.NVarChar(100), s.uid)
            .input('Stage', sql.NVarChar(20), s.stage)
            .input('PageKey', sql.NVarChar(40), s.pageKey)
            .input('SectionKey', sql.NVarChar(100), s.sectionKey)
            .input('SectionType', sql.NVarChar(50), s.sectionType)
            .input('Title', sql.NVarChar(400), s.title)
            .input('Subtitle', sql.NVarChar(400), s.subtitle)
            .input('Body', sql.NVarChar(sql.MAX), s.body)
            .input('ItemsJson', sql.NVarChar(sql.MAX), JSON.stringify(s.items))
            .input('ImageUrl', sql.NVarChar(500), s.imageUrl)
            .input('SecondaryImageUrl', sql.NVarChar(500), s.secondaryImageUrl)
            .input('VideoUrl', sql.NVarChar(500), s.videoUrl)
            .input('CtaText', sql.NVarChar(200), s.ctaText)
            .input('CtaUrl', sql.NVarChar(500), s.ctaUrl)
            .input('DisplayOrder', sql.Int, s.displayOrder)
            .input('IsEnabled', sql.Bit, s.isEnabled)
            .query(`
              INSERT INTO dbo.CmsSections (
                UID, Stage, PageKey, SectionKey, SectionType, Title, Subtitle, Body, ItemsJson,
                ImageUrl, SecondaryImageUrl, VideoUrl, CtaText, CtaUrl, DisplayOrder, IsEnabled, UpdatedAt
              )
              VALUES (
                @UID, @Stage, @PageKey, @SectionKey, @SectionType, @Title, @Subtitle, @Body, @ItemsJson,
                @ImageUrl, @SecondaryImageUrl, @VideoUrl, @CtaText, @CtaUrl, @DisplayOrder, @IsEnabled, SYSUTCDATETIME()
              )
            `);
        }
      }

      // Seed Teachers if empty
      const teachersCountRes = await pool.request().query('SELECT COUNT(*) AS Cnt FROM dbo.CmsTeachers');
      if (Number(teachersCountRes.recordset[0]?.Cnt ?? 0) === 0) {
        const allSeedTeachers = [...buildSeedTeachers('Draft'), ...buildSeedTeachers('Published')];
        for (const t of allSeedTeachers) {
          await pool
            .request()
            .input('UID', sql.NVarChar(100), t.uid)
            .input('Stage', sql.NVarChar(20), t.stage)
            .input('Name', sql.NVarChar(250), t.name)
            .input('AcademicTitle', sql.NVarChar(250), t.academicTitle)
            .input('Bio', sql.NVarChar(sql.MAX), t.bio)
            .input('ImageUrl', sql.NVarChar(500), t.imageUrl)
            .input('ThumbUrl', sql.NVarChar(500), t.thumbUrl)
            .input('DisplayOrder', sql.Int, t.displayOrder)
            .input('IsVisible', sql.Bit, t.isVisible)
            .query(`
              INSERT INTO dbo.CmsTeachers (
                UID, Stage, Name, AcademicTitle, Bio, ImageUrl, ThumbUrl, DisplayOrder, IsVisible, UpdatedAt
              )
              VALUES (
                @UID, @Stage, @Name, @AcademicTitle, @Bio, @ImageUrl, @ThumbUrl, @DisplayOrder, @IsVisible, SYSUTCDATETIME()
              )
            `);
        }
      }

      // Seed Settings missing keys idempotently
      for (const st of buildSeedSettingsEntries()) {
        await pool
          .request()
          .input('SettingKey', sql.NVarChar(100), st.key)
          .input('Category', sql.NVarChar(40), st.category)
          .input('Label', sql.NVarChar(200), st.label)
          .input('DraftValue', sql.NVarChar(sql.MAX), st.draftValue)
          .input('PublishedValue', sql.NVarChar(sql.MAX), st.publishedValue)
          .query(`
            IF NOT EXISTS (SELECT 1 FROM dbo.CmsSettings WHERE SettingKey = @SettingKey)
            BEGIN
              INSERT INTO dbo.CmsSettings (SettingKey, Category, Label, DraftValue, PublishedValue, UpdatedAt)
              VALUES (@SettingKey, @Category, @Label, @DraftValue, @PublishedValue, SYSUTCDATETIME());
            END;
          `);
      }

      // Seed Media catalog if empty
      const mediaCountRes = await pool.request().query('SELECT COUNT(*) AS Cnt FROM dbo.CmsMedia');
      if (Number(mediaCountRes.recordset[0]?.Cnt ?? 0) === 0) {
        for (const m of buildSeedMediaItems()) {
          await pool
            .request()
            .input('Title', sql.NVarChar(250), m.title)
            .input('Category', sql.NVarChar(40), m.category)
            .input('Filename', sql.NVarChar(260), m.filename)
            .input('ThumbFilename', sql.NVarChar(260), m.thumbFilename)
            .input('Url', sql.NVarChar(500), m.url)
            .input('ThumbUrl', sql.NVarChar(500), m.thumbUrl)
            .input('MimeType', sql.NVarChar(100), m.mimeType)
            .input('SizeBytes', sql.Int, m.sizeBytes)
            .input('IsSeedAsset', sql.Bit, m.isSeedAsset)
            .query(`
              INSERT INTO dbo.CmsMedia (Title, Category, Filename, ThumbFilename, Url, ThumbUrl, MimeType, SizeBytes, IsSeedAsset, CreatedAt)
              VALUES (@Title, @Category, @Filename, @ThumbFilename, @Url, @ThumbUrl, @MimeType, @SizeBytes, @IsSeedAsset, SYSUTCDATETIME())
            `);
        }
      }

      cmsSchemaEnsured = true;
    })().catch((err) => {
      cmsSchemaPromise = null;
      throw err;
    });
  }
  await cmsSchemaPromise;
}

function syncInMemoryMissingAttempts(): void {
  const existingSourceIds = new Set<number>();
  const maxAttemptByKey = new Map<string, number>();

  for (const att of store.studentSubjectAttempts) {
    if (att.sourceGradeRecordId !== null && att.sourceGradeRecordId !== undefined) {
      existingSourceIds.add(att.sourceGradeRecordId);
    }
    const key = `${att.studentId}:${att.subjectId}`;
    const prev = maxAttemptByKey.get(key) ?? 0;
    if (att.attemptNumber > prev) {
      maxAttemptByKey.set(key, att.attemptNumber);
    }
  }

  const orderedGrades = store.studentSubjectGrades
    .slice()
    .sort((a, b) => a.year - b.year || a.round - b.round || a.id - b.id);

  const nowIso = new Date().toISOString();
  const todayIso = nowIso.slice(0, 10);

  for (const g of orderedGrades) {
    if (existingSourceIds.has(g.id)) continue;
    const key = `${g.studentId}:${g.subjectId}`;
    const nextAttempt = (maxAttemptByKey.get(key) ?? 0) + 1;
    maxAttemptByKey.set(key, nextAttempt);
    existingSourceIds.add(g.id);

    const sub = store.getSubject(g.subjectId);
    const yr = normalizeStoredAcademicYear(g.year);
    const round: ExamRoundType = g.round === 2 ? 2 : g.round === 3 ? 3 : 1;

    store.studentSubjectAttempts.push({
      id: store.nextId('subjectAttempt'),
      studentId: g.studentId,
      subjectId: g.subjectId,
      originalGradeId: g.gradeId > 0 ? g.gradeId : sub?.gradeId ?? 1,
      academicYear: yr,
      examRound: round,
      attemptNumber: nextAttempt,
      score: g.score,
      maxScoreAtAttempt: sub?.maxScore ?? 100,
      minScoreAtAttempt: sub?.minScore ?? 50,
      attemptDate: todayIso,
      isPublished: Boolean(g.isPublished),
      sourceGradeRecordId: g.id,
      createdByUserId: null,
      createdByName: 'النظام',
      createdAt: nowIso,
      updatedByUserId: null,
      updatedByName: null,
      updatedAt: null,
    });
  }
}

function mapAttemptRow(r: Record<string, any>): StudentSubjectAttempt {
  const roundRaw = Number(r.ExamRound ?? 1);
  const examRound: ExamRoundType = roundRaw === 2 ? 2 : roundRaw === 3 ? 3 : 1;
  return {
    id: Number(r.Id),
    studentId: Number(r.StudentId),
    subjectId: Number(r.SubjectId),
    originalGradeId: Number(r.OriginalGradeId ?? 1),
    academicYear: normalizeStoredAcademicYear(r.AcademicYear),
    examRound,
    attemptNumber: Number(r.AttemptNumber ?? 1),
    score: Number(r.Score ?? 0),
    maxScoreAtAttempt: Number(r.MaxScoreAtAttempt ?? 100),
    minScoreAtAttempt: Number(r.MinScoreAtAttempt ?? 50),
    attemptDate: String(r.AttemptDate ?? '').slice(0, 30),
    isPublished: Boolean(r.IsPublished),
    sourceGradeRecordId:
      r.SourceGradeRecordId !== null && r.SourceGradeRecordId !== undefined
        ? Number(r.SourceGradeRecordId)
        : null,
    createdByUserId:
      r.CreatedByUserId !== null && r.CreatedByUserId !== undefined
        ? Number(r.CreatedByUserId)
        : null,
    createdByName: String(r.CreatedByName ?? 'الإدارة'),
    createdAt: r.CreatedAtUtc ? new Date(r.CreatedAtUtc).toISOString() : new Date().toISOString(),
    updatedByUserId:
      r.UpdatedByUserId !== null && r.UpdatedByUserId !== undefined
        ? Number(r.UpdatedByUserId)
        : null,
    updatedByName: r.UpdatedByName ? String(r.UpdatedByName) : null,
    updatedAt: r.UpdatedAtUtc ? new Date(r.UpdatedAtUtc).toISOString() : null,
  };
}

function mapPromotionHistoryRow(r: Record<string, any>): AcademicPromotionHistory {
  let carriedIds: number[] = [];
  try {
    const parsed = JSON.parse(String(r.CarriedOverSubjectIdsJson ?? '[]'));
    if (Array.isArray(parsed)) {
      carriedIds = parsed.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);
    }
  } catch {
    carriedIds = [];
  }

  const prevGradeId = Number(r.PreviousGradeId ?? 1);
  const newGradeId = Number(r.NewGradeId ?? prevGradeId);
  const academicYear = normalizeStoredAcademicYear(r.AcademicYear);
  const decisionRaw = String(r.Decision ?? 'Remain') as PromotionDecisionType;

  return {
    id: Number(r.Id),
    studentId: Number(r.StudentId),
    studentCode: r.StudentCode ? String(r.StudentCode) : '',
    studentName: r.StudentName ? String(r.StudentName) : `طالب #${r.StudentId}`,
    previousGradeId: prevGradeId,
    previousGradeName: formatLevelName(prevGradeId),
    newGradeId,
    newGradeName: formatLevelName(newGradeId),
    academicYear,
    academicYearLabel: formatAcademicYearLabel(academicYear),
    unresolvedSubjectsCount: Number(r.UnresolvedSubjectsCount ?? 0),
    passedSubjectsCount: Number(r.PassedSubjectsCount ?? 0),
    carriedOverSubjectIds: carriedIds,
    carriedOverSubjectsSummary: String(r.CarriedOverSubjectsSummary ?? ''),
    decision: decisionRaw,
    decisionReason: String(r.DecisionReason ?? ''),
    decisionDate: r.DecisionDateUtc
      ? new Date(r.DecisionDateUtc).toISOString()
      : new Date().toISOString(),
    confirmedByUserId:
      r.ConfirmedByUserId !== null && r.ConfirmedByUserId !== undefined
        ? Number(r.ConfirmedByUserId)
        : null,
    confirmedByName: String(r.ConfirmedByName ?? 'الإدارة'),
  };
}

let promotionSchemaEnsured = false;
let promotionSchemaPromise: Promise<void> | null = null;

async function ensurePromotionAndAttemptSchema(): Promise<void> {
  if (promotionSchemaEnsured) return;
  if (!promotionSchemaPromise) {
    promotionSchemaPromise = (async () => {
      await ensureAcademicYearReconciled();
      const pool = await getSqlPool();
      const caps = await getGradeSchemaCaps();
      const roundExpr = caps.hasRound ? 'ISNULL(ssg.[Round], 1)' : '1';
      const pubExpr = caps.hasIsPublished ? 'ISNULL(ssg.IsPublished, CAST(1 AS BIT))' : 'CAST(1 AS BIT)';

      await pool.request().query(`
        IF OBJECT_ID('dbo.StudentSubjectAttempts', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.StudentSubjectAttempts (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StudentSubjectAttempts PRIMARY KEY,
                StudentId INT NOT NULL,
                SubjectId INT NOT NULL,
                OriginalGradeId INT NOT NULL,
                AcademicYear INT NOT NULL,
                ExamRound INT NOT NULL CONSTRAINT DF_StudentSubjectAttempts_Round DEFAULT (1),
                AttemptNumber INT NOT NULL,
                Score FLOAT NOT NULL,
                MaxScoreAtAttempt FLOAT NOT NULL CONSTRAINT DF_StudentSubjectAttempts_MaxScore DEFAULT (100),
                MinScoreAtAttempt FLOAT NOT NULL CONSTRAINT DF_StudentSubjectAttempts_MinScore DEFAULT (50),
                AttemptDate NVARCHAR(30) NOT NULL,
                IsPublished BIT NOT NULL CONSTRAINT DF_StudentSubjectAttempts_IsPub DEFAULT (0),
                SourceGradeRecordId INT NULL,
                CreatedByUserId INT NULL,
                CreatedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_StudentSubjectAttempts_CreatedBy DEFAULT (N'النظام'),
                CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_StudentSubjectAttempts_CreatedAt DEFAULT (SYSUTCDATETIME()),
                UpdatedByUserId INT NULL,
                UpdatedByName NVARCHAR(200) NULL,
                UpdatedAtUtc DATETIME2 NULL,
                CONSTRAINT CK_StudentSubjectAttempts_Round CHECK (ExamRound IN (1, 2, 3)),
                CONSTRAINT UQ_StudentSubjectAttempts_StuSubNum UNIQUE (StudentId, SubjectId, AttemptNumber),
                CONSTRAINT FK_StudentSubjectAttempts_Users FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE,
                CONSTRAINT FK_StudentSubjectAttempts_Subjects FOREIGN KEY (SubjectId) REFERENCES dbo.Subjects(Id)
            );
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'IX_StudentSubjectAttempts_Student_Year_Pub'
              AND object_id = OBJECT_ID('dbo.StudentSubjectAttempts')
        )
        BEGIN
            CREATE NONCLUSTERED INDEX IX_StudentSubjectAttempts_Student_Year_Pub
            ON dbo.StudentSubjectAttempts (StudentId, AcademicYear, IsPublished, SubjectId, AttemptNumber);
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'IX_StudentSubjectAttempts_Subject_Year'
              AND object_id = OBJECT_ID('dbo.StudentSubjectAttempts')
        )
        BEGIN
            CREATE NONCLUSTERED INDEX IX_StudentSubjectAttempts_Subject_Year
            ON dbo.StudentSubjectAttempts (SubjectId, AcademicYear, ExamRound);
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'IX_StudentSubjectAttempts_SourceGradeRecordId'
              AND object_id = OBJECT_ID('dbo.StudentSubjectAttempts')
        )
        BEGIN
            CREATE NONCLUSTERED INDEX IX_StudentSubjectAttempts_SourceGradeRecordId
            ON dbo.StudentSubjectAttempts (SourceGradeRecordId)
            WHERE SourceGradeRecordId IS NOT NULL;
        END;

        IF OBJECT_ID('dbo.AcademicPromotionHistories', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.AcademicPromotionHistories (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AcademicPromotionHistories PRIMARY KEY,
                StudentId INT NOT NULL,
                PreviousGradeId INT NOT NULL,
                NewGradeId INT NOT NULL,
                AcademicYear INT NOT NULL,
                UnresolvedSubjectsCount INT NOT NULL CONSTRAINT DF_AcademicPromotionHistories_Unres DEFAULT (0),
                PassedSubjectsCount INT NOT NULL CONSTRAINT DF_AcademicPromotionHistories_Pass DEFAULT (0),
                CarriedOverSubjectIdsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_AcademicPromotionHistories_CarriedJson DEFAULT (N'[]'),
                CarriedOverSubjectsSummary NVARCHAR(MAX) NOT NULL CONSTRAINT DF_AcademicPromotionHistories_CarriedSum DEFAULT (N''),
                Decision NVARCHAR(40) NOT NULL,
                DecisionReason NVARCHAR(MAX) NOT NULL CONSTRAINT DF_AcademicPromotionHistories_Reason DEFAULT (N''),
                DecisionDateUtc DATETIME2 NOT NULL CONSTRAINT DF_AcademicPromotionHistories_Date DEFAULT (SYSUTCDATETIME()),
                ConfirmedByUserId INT NULL,
                ConfirmedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_AcademicPromotionHistories_By DEFAULT (N'الإدارة'),
                CONSTRAINT UQ_AcademicPromotionHistories_StuYear UNIQUE (StudentId, AcademicYear),
                CONSTRAINT FK_AcademicPromotionHistories_Users FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE
            );
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE name = 'IX_AcademicPromotionHistories_Year_Decision'
              AND object_id = OBJECT_ID('dbo.AcademicPromotionHistories')
        )
        BEGIN
            CREATE NONCLUSTERED INDEX IX_AcademicPromotionHistories_Year_Decision
            ON dbo.AcademicPromotionHistories (AcademicYear, Decision);
        END;

        IF OBJECT_ID('dbo.StudentSubjectGrades', 'U') IS NOT NULL
        BEGIN
            ;WITH MissingGrades AS (
                SELECT
                    ssg.Id AS GradeRecordId,
                    ssg.StudentId,
                    ssg.SubjectId,
                    CASE WHEN ssg.GradeId > 0 THEN ssg.GradeId ELSE ISNULL(sub.GradeId, 1) END AS OriginalGradeId,
                    CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END AS AcademicYear,
                    CASE WHEN ${roundExpr} IN (1, 2, 3) THEN ${roundExpr} ELSE 1 END AS ExamRound,
                    ssg.Score,
                    ISNULL(sub.MaxScore, 100) AS MaxScoreAtAttempt,
                    ISNULL(sub.MinScore, 50) AS MinScoreAtAttempt,
                    ${pubExpr} AS IsPublished,
                    ROW_NUMBER() OVER (
                        PARTITION BY ssg.StudentId, ssg.SubjectId
                        ORDER BY CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END ASC,
                                 ${roundExpr} ASC,
                                 ssg.Id ASC
                    ) AS RowNum
                FROM dbo.StudentSubjectGrades ssg
                LEFT JOIN dbo.Subjects sub ON ssg.SubjectId = sub.Id
                WHERE NOT EXISTS (
                    SELECT 1 FROM dbo.StudentSubjectAttempts att
                    WHERE att.SourceGradeRecordId = ssg.Id
                )
            ),
            BaseAttempt AS (
                SELECT
                    StudentId,
                    SubjectId,
                    ISNULL(MAX(AttemptNumber), 0) AS BaseNum
                FROM dbo.StudentSubjectAttempts
                GROUP BY StudentId, SubjectId
            )
            INSERT INTO dbo.StudentSubjectAttempts (
                StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
                Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
                SourceGradeRecordId, CreatedByName
            )
            SELECT
                m.StudentId,
                m.SubjectId,
                m.OriginalGradeId,
                m.AcademicYear,
                m.ExamRound,
                ISNULL(b.BaseNum, 0) + m.RowNum AS AttemptNumber,
                m.Score,
                m.MaxScoreAtAttempt,
                m.MinScoreAtAttempt,
                CONVERT(NVARCHAR(10), SYSUTCDATETIME(), 23),
                m.IsPublished,
                m.GradeRecordId,
                N'ترحيل تلقائي للسجل التاريخي'
            FROM MissingGrades m
            LEFT JOIN BaseAttempt b ON b.StudentId = m.StudentId AND b.SubjectId = m.SubjectId;
        END;
      `);

      promotionSchemaEnsured = true;
    })().catch((err) => {
      promotionSchemaPromise = null;
      throw err;
    });
  }
  await promotionSchemaPromise;
}

function mapLectureScheduleRow(r: Record<string, any>): HydratedLectureScheduleEntry {
  const gradeId = Number(r.GradeId ?? 1);
  const subjectId = Number(r.SubjectId ?? 0);
  const doctorId = Number(r.DoctorId ?? 0);
  const academicYear = normalizeStoredAcademicYear(r.AcademicYear);
  const startTime = String(r.StartTime ?? '17:00');
  const endTime = String(r.EndTime ?? '18:30');
  const rawPub = String(r.PublishState ?? 'Draft');
  const publishState: SchedulePublishState =
    rawPub === 'Published' || rawPub === 'Archived' ? rawPub : 'Draft';
  const status: LectureStatus = String(r.Status) === 'Cancelled' ? 'Cancelled' : 'Scheduled';
  const dayOfWeek = (String(r.DayOfWeek ?? 'السبت') as ArabicWeekDay);

  return {
    id: Number(r.Id),
    gradeId,
    academicYear,
    subjectId,
    doctorId,
    dayOfWeek,
    startTime,
    endTime,
    room: String(r.Room ?? ''),
    notes: String(r.Notes ?? ''),
    status,
    cancelReason: r.CancelReason ? String(r.CancelReason) : null,
    publishState,
    isPublished: publishState === 'Published' || Boolean(r.IsPublished),
    createdByUserId: r.CreatedByUserId != null ? Number(r.CreatedByUserId) : null,
    createdByName: String(r.CreatedByName ?? 'الإدارة'),
    createdAt: r.CreatedAtUtc ? new Date(r.CreatedAtUtc).toISOString() : new Date().toISOString(),
    updatedByUserId: r.UpdatedByUserId != null ? Number(r.UpdatedByUserId) : null,
    updatedByName: r.UpdatedByName ? String(r.UpdatedByName) : null,
    updatedAt: r.UpdatedAtUtc ? new Date(r.UpdatedAtUtc).toISOString() : null,
    publishedByUserId: r.PublishedByUserId != null ? Number(r.PublishedByUserId) : null,
    publishedByName: r.PublishedByName ? String(r.PublishedByName) : null,
    publishedAt: r.PublishedAtUtc ? new Date(r.PublishedAtUtc).toISOString() : null,
    gradeName: r.GradeName ? String(r.GradeName) : formatLevelName(gradeId),
    academicYearLabel: formatAcademicYearLabel(academicYear),
    subjectName: r.SubjectName ? String(r.SubjectName) : `مادة #${subjectId}`,
    doctorName: r.DoctorName ? String(r.DoctorName) : `محاضر #${doctorId}`,
    doctorCode: r.DoctorCode ? String(r.DoctorCode) : '',
    timeDisplay: formatTimeRangeArabic(startTime, endTime),
  };
}

function mapExamSupervisorRow(r: Record<string, any>): HydratedExamSupervisorAssignment {
  return {
    id: Number(r.Id),
    examScheduleId: Number(r.ExamScheduleId),
    doctorId: Number(r.DoctorId),
    roleLabel: String(r.RoleLabel ?? 'مراقب لجنة امتحان'),
    assignedByUserId: r.AssignedByUserId != null ? Number(r.AssignedByUserId) : null,
    assignedByName: String(r.AssignedByName ?? 'الإدارة'),
    assignedAt: r.AssignedAtUtc ? new Date(r.AssignedAtUtc).toISOString() : new Date().toISOString(),
    doctorName: r.DoctorName ? String(r.DoctorName) : `دكتور #${r.DoctorId}`,
    doctorCode: r.DoctorCode ? String(r.DoctorCode) : '',
    doctorEmail: r.DoctorEmail ? String(r.DoctorEmail) : '',
  };
}

function mapExamScheduleRow(
  r: Record<string, any>,
  supervisors: HydratedExamSupervisorAssignment[]
): HydratedExaminationScheduleEntry {
  const gradeId = Number(r.GradeId ?? 1);
  const subjectId = Number(r.SubjectId ?? 0);
  const academicYear = normalizeStoredAcademicYear(r.AcademicYear);
  const examRound: ExamRoundNumber = Number(r.ExamRound) === 2 ? 2 : 1;
  const examScope: ExamScope = String(r.ExamScope) === 'CarriedOver' ? 'CarriedOver' : 'Regular';
  const examDate = String(r.ExamDate ?? '');
  const startTime = String(r.StartTime ?? '09:00');
  const endTime = String(r.EndTime ?? '11:00');
  const rawPub = String(r.PublishState ?? 'Draft');
  const publishState: SchedulePublishState =
    rawPub === 'Published' || rawPub === 'Archived' ? rawPub : 'Draft';
  const rawStatus = String(r.Status ?? 'Scheduled');
  const status: ExamStatus =
    rawStatus === 'Cancelled' || rawStatus === 'Postponed' ? rawStatus : 'Scheduled';

  return {
    id: Number(r.Id),
    academicYear,
    gradeId,
    subjectId,
    examRound,
    examScope,
    examDate,
    startTime,
    endTime,
    durationMinutes: Number(r.DurationMinutes ?? computeDurationMinutes(startTime, endTime)),
    examHall: String(r.ExamHall ?? ''),
    notes: String(r.Notes ?? ''),
    status,
    statusReason: r.StatusReason ? String(r.StatusReason) : null,
    postponedFromDate: r.PostponedFromDate ? String(r.PostponedFromDate) : null,
    publishState,
    isPublished: publishState === 'Published' || Boolean(r.IsPublished),
    createdByUserId: r.CreatedByUserId != null ? Number(r.CreatedByUserId) : null,
    createdByName: String(r.CreatedByName ?? 'الإدارة'),
    createdAt: r.CreatedAtUtc ? new Date(r.CreatedAtUtc).toISOString() : new Date().toISOString(),
    updatedByUserId: r.UpdatedByUserId != null ? Number(r.UpdatedByUserId) : null,
    updatedByName: r.UpdatedByName ? String(r.UpdatedByName) : null,
    updatedAt: r.UpdatedAtUtc ? new Date(r.UpdatedAtUtc).toISOString() : null,
    publishedByUserId: r.PublishedByUserId != null ? Number(r.PublishedByUserId) : null,
    publishedByName: r.PublishedByName ? String(r.PublishedByName) : null,
    publishedAt: r.PublishedAtUtc ? new Date(r.PublishedAtUtc).toISOString() : null,
    gradeName: r.GradeName ? String(r.GradeName) : formatLevelName(gradeId),
    academicYearLabel: formatAcademicYearLabel(academicYear),
    examRoundLabel: formatExamRoundDisplay(examRound),
    examScopeLabel: formatExamScopeDisplay(examScope),
    dayName: getArabicDayNameFromIsoDate(examDate),
    subjectName: r.SubjectName ? String(r.SubjectName) : `مادة #${subjectId}`,
    timeDisplay: formatTimeRangeArabic(startTime, endTime),
    supervisors,
  };
}

function mapScheduleAuditLogRow(r: Record<string, any>): ScheduleAuditLog {
  return {
    id: Number(r.Id),
    scheduleType: (String(r.ScheduleType ?? 'Lecture') as ScheduleDomainType),
    entityId: Number(r.EntityId ?? 0),
    academicYear: normalizeStoredAcademicYear(r.AcademicYear),
    action: String(r.Action ?? 'Update') as ScheduleAuditAction,
    summary: String(r.Summary ?? ''),
    detailsJson: String(r.DetailsJson ?? '{}'),
    performedByUserId: r.PerformedByUserId != null ? Number(r.PerformedByUserId) : null,
    performedByName: String(r.PerformedByName ?? 'الإدارة'),
    performedAt: r.PerformedAtUtc
      ? new Date(r.PerformedAtUtc).toISOString()
      : new Date().toISOString(),
  };
}

async function getExamSupervisorsBatch(
  examIds: number[]
): Promise<Map<number, HydratedExamSupervisorAssignment[]>> {
  const map = new Map<number, HydratedExamSupervisorAssignment[]>();
  const cleanIds = Array.from(new Set(examIds.filter((x) => Number.isInteger(x) && x > 0)));
  if (cleanIds.length === 0) return map;

  const pool = await getSqlPool();
  const req = pool.request();
  const placeholders = cleanIds.map((id, idx) => {
    const p = `eid${idx}`;
    req.input(p, sql.Int, id);
    return `@${p}`;
  });

  const res = await req.query(`
    SELECT s.*, u.FullName AS DoctorName, u.Code AS DoctorCode, u.Email AS DoctorEmail
    FROM dbo.ExamSupervisorAssignments s
    LEFT JOIN dbo.Users u ON s.DoctorId = u.Id
    WHERE s.ExamScheduleId IN (${placeholders.join(', ')})
    ORDER BY s.Id ASC
  `);

  for (const r of res.recordset) {
    const hydrated = mapExamSupervisorRow(r);
    const arr = map.get(hydrated.examScheduleId);
    if (arr) arr.push(hydrated);
    else map.set(hydrated.examScheduleId, [hydrated]);
  }
  return map;
}

let schedulesSchemaEnsured = false;
let schedulesSchemaPromise: Promise<void> | null = null;

async function ensureSchedulesSchema(): Promise<void> {
  if (schedulesSchemaEnsured) return;
  if (!schedulesSchemaPromise) {
    schedulesSchemaPromise = (async () => {
      await ensureUserProfileSchema();
      const pool = await getSqlPool();
      await pool.request().query(`
        IF OBJECT_ID('dbo.LectureScheduleEntries', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.LectureScheduleEntries (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_LectureScheduleEntries PRIMARY KEY,
                GradeId INT NOT NULL,
                AcademicYear INT NOT NULL,
                SubjectId INT NOT NULL,
                DoctorId INT NOT NULL,
                DayOfWeek NVARCHAR(30) NOT NULL,
                StartTime NVARCHAR(10) NOT NULL,
                EndTime NVARCHAR(10) NOT NULL,
                Room NVARCHAR(150) NOT NULL,
                Notes NVARCHAR(500) NOT NULL CONSTRAINT DF_LectureScheduleEntries_Notes DEFAULT (N''),
                Status NVARCHAR(20) NOT NULL CONSTRAINT DF_LectureScheduleEntries_Status DEFAULT (N'Scheduled'),
                CancelReason NVARCHAR(400) NULL,
                PublishState NVARCHAR(20) NOT NULL CONSTRAINT DF_LectureScheduleEntries_PubState DEFAULT (N'Draft'),
                IsPublished BIT NOT NULL CONSTRAINT DF_LectureScheduleEntries_IsPub DEFAULT (0),
                CreatedByUserId INT NULL,
                CreatedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_LectureScheduleEntries_CreatedBy DEFAULT (N'الإدارة'),
                CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_LectureScheduleEntries_CreatedAt DEFAULT (SYSUTCDATETIME()),
                UpdatedByUserId INT NULL,
                UpdatedByName NVARCHAR(200) NULL,
                UpdatedAtUtc DATETIME2 NULL,
                PublishedByUserId INT NULL,
                PublishedByName NVARCHAR(200) NULL,
                PublishedAtUtc DATETIME2 NULL,
                CONSTRAINT CK_LectureScheduleEntries_Status CHECK (Status IN (N'Scheduled', N'Cancelled')),
                CONSTRAINT CK_LectureScheduleEntries_PubState CHECK (PublishState IN (N'Draft', N'Published', N'Archived')),
                CONSTRAINT FK_LectureScheduleEntries_Grades FOREIGN KEY (GradeId) REFERENCES dbo.Grades(Id),
                CONSTRAINT FK_LectureScheduleEntries_Subjects FOREIGN KEY (SubjectId) REFERENCES dbo.Subjects(Id),
                CONSTRAINT FK_LectureScheduleEntries_Doctors FOREIGN KEY (DoctorId) REFERENCES dbo.Users(Id)
            );
            CREATE NONCLUSTERED INDEX IX_LectureScheduleEntries_YearGradeDay
                ON dbo.LectureScheduleEntries (AcademicYear, GradeId, DayOfWeek, PublishState);
            CREATE NONCLUSTERED INDEX IX_LectureScheduleEntries_DoctorYear
                ON dbo.LectureScheduleEntries (DoctorId, AcademicYear, PublishState);
        END;

        IF OBJECT_ID('dbo.ExaminationScheduleEntries', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.ExaminationScheduleEntries (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ExaminationScheduleEntries PRIMARY KEY,
                AcademicYear INT NOT NULL,
                GradeId INT NOT NULL,
                SubjectId INT NOT NULL,
                ExamRound INT NOT NULL,
                ExamScope NVARCHAR(20) NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_Scope DEFAULT (N'Regular'),
                ExamDate NVARCHAR(20) NOT NULL,
                StartTime NVARCHAR(10) NOT NULL,
                EndTime NVARCHAR(10) NOT NULL,
                DurationMinutes INT NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_Dur DEFAULT (120),
                ExamHall NVARCHAR(150) NOT NULL,
                Notes NVARCHAR(500) NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_Notes DEFAULT (N''),
                Status NVARCHAR(20) NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_Status DEFAULT (N'Scheduled'),
                StatusReason NVARCHAR(400) NULL,
                PostponedFromDate NVARCHAR(20) NULL,
                PublishState NVARCHAR(20) NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_PubState DEFAULT (N'Draft'),
                IsPublished BIT NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_IsPub DEFAULT (0),
                CreatedByUserId INT NULL,
                CreatedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_CreatedBy DEFAULT (N'الإدارة'),
                CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_ExaminationScheduleEntries_CreatedAt DEFAULT (SYSUTCDATETIME()),
                UpdatedByUserId INT NULL,
                UpdatedByName NVARCHAR(200) NULL,
                UpdatedAtUtc DATETIME2 NULL,
                PublishedByUserId INT NULL,
                PublishedByName NVARCHAR(200) NULL,
                PublishedAtUtc DATETIME2 NULL,
                CONSTRAINT CK_ExaminationScheduleEntries_Round CHECK (ExamRound IN (1, 2)),
                CONSTRAINT CK_ExaminationScheduleEntries_Scope CHECK (ExamScope IN (N'Regular', N'CarriedOver')),
                CONSTRAINT CK_ExaminationScheduleEntries_Status CHECK (Status IN (N'Scheduled', N'Cancelled', N'Postponed')),
                CONSTRAINT CK_ExaminationScheduleEntries_PubState CHECK (PublishState IN (N'Draft', N'Published', N'Archived')),
                CONSTRAINT FK_ExaminationScheduleEntries_Grades FOREIGN KEY (GradeId) REFERENCES dbo.Grades(Id),
                CONSTRAINT FK_ExaminationScheduleEntries_Subjects FOREIGN KEY (SubjectId) REFERENCES dbo.Subjects(Id)
            );
            CREATE NONCLUSTERED INDEX IX_ExaminationScheduleEntries_YearRoundGradeDate
                ON dbo.ExaminationScheduleEntries (AcademicYear, ExamRound, GradeId, ExamDate, PublishState);
            CREATE NONCLUSTERED INDEX IX_ExaminationScheduleEntries_YearSubRound
                ON dbo.ExaminationScheduleEntries (AcademicYear, ExamRound, SubjectId, Status, PublishState);
        END;

        IF OBJECT_ID('dbo.ExamSupervisorAssignments', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.ExamSupervisorAssignments (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ExamSupervisorAssignments PRIMARY KEY,
                ExamScheduleId INT NOT NULL,
                DoctorId INT NOT NULL,
                RoleLabel NVARCHAR(120) NOT NULL CONSTRAINT DF_ExamSupervisorAssignments_Role DEFAULT (N'مراقب لجنة امتحان'),
                AssignedByUserId INT NULL,
                AssignedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_ExamSupervisorAssignments_By DEFAULT (N'الإدارة'),
                AssignedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_ExamSupervisorAssignments_At DEFAULT (SYSUTCDATETIME()),
                CONSTRAINT UQ_ExamSupervisorAssignments_ExamDoctor UNIQUE (ExamScheduleId, DoctorId),
                CONSTRAINT FK_ExamSupervisorAssignments_Exam FOREIGN KEY (ExamScheduleId) REFERENCES dbo.ExaminationScheduleEntries(Id) ON DELETE CASCADE,
                CONSTRAINT FK_ExamSupervisorAssignments_Doctor FOREIGN KEY (DoctorId) REFERENCES dbo.Users(Id)
            );
            CREATE NONCLUSTERED INDEX IX_ExamSupervisorAssignments_Doctor
                ON dbo.ExamSupervisorAssignments (DoctorId);
        END;

        IF OBJECT_ID('dbo.ScheduleAuditLogs', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.ScheduleAuditLogs (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ScheduleAuditLogs PRIMARY KEY,
                ScheduleType NVARCHAR(20) NOT NULL,
                EntityId INT NOT NULL,
                AcademicYear INT NOT NULL,
                Action NVARCHAR(40) NOT NULL,
                Summary NVARCHAR(500) NOT NULL,
                DetailsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_ScheduleAuditLogs_Details DEFAULT (N'{}'),
                PerformedByUserId INT NULL,
                PerformedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_ScheduleAuditLogs_By DEFAULT (N'الإدارة'),
                PerformedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_ScheduleAuditLogs_At DEFAULT (SYSUTCDATETIME())
            );
            CREATE NONCLUSTERED INDEX IX_ScheduleAuditLogs_TypeYear
                ON dbo.ScheduleAuditLogs (ScheduleType, AcademicYear, PerformedAtUtc DESC);
        END;

        IF OBJECT_ID('dbo.LectureScheduleEntries', 'U') IS NOT NULL
           AND OBJECT_ID('dbo.LectureScheduleEntries_YearBackup_2025_2026', 'U') IS NULL
        BEGIN
            SET XACT_ABORT ON;
            BEGIN TRANSACTION;

            CREATE TABLE dbo.LectureScheduleEntries_YearBackup_2025_2026 (
                BackupId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_LectureYearBackup_2025 PRIMARY KEY,
                LectureEntryId INT NOT NULL,
                PreviousAcademicYear INT NULL,
                ReconciledAcademicYear INT NOT NULL,
                GradeId INT NOT NULL,
                SubjectId INT NOT NULL,
                DoctorId INT NOT NULL,
                DayOfWeek NVARCHAR(30) NOT NULL,
                StartTime NVARCHAR(10) NOT NULL,
                EndTime NVARCHAR(10) NOT NULL,
                MigrationBatch NVARCHAR(64) NOT NULL,
                BackedUpAtUtc DATETIME2 NOT NULL CONSTRAINT DF_LectureYearBackup_2025_AtUtc DEFAULT (SYSUTCDATETIME())
            );

            INSERT INTO dbo.LectureScheduleEntries_YearBackup_2025_2026 (
                LectureEntryId, PreviousAcademicYear, ReconciledAcademicYear,
                GradeId, SubjectId, DoctorId, DayOfWeek, StartTime, EndTime, MigrationBatch
            )
            SELECT
                l.Id, l.AcademicYear, 2025,
                l.GradeId, l.SubjectId, l.DoctorId, l.DayOfWeek, l.StartTime, l.EndTime,
                N'LECTURES_ASSIGN_2025_2026'
            FROM dbo.LectureScheduleEntries l
            WHERE l.AcademicYear IS NULL OR l.AcademicYear <> 2025;

            DECLARE @UpdatedLectures INT = @@ROWCOUNT;

            IF @UpdatedLectures > 0
            BEGIN
                UPDATE dbo.LectureScheduleEntries
                SET AcademicYear = 2025
                WHERE AcademicYear IS NULL OR AcademicYear <> 2025;

                INSERT INTO dbo.ScheduleAuditLogs (
                    ScheduleType, EntityId, AcademicYear, Action, Summary, DetailsJson, PerformedByUserId, PerformedByName
                )
                VALUES (
                    N'Lecture', 0, 2025, N'Update',
                    N'تم إسناد جداول المحاضرات الحالية إلى العام الدراسي 2025/2026',
                    CONCAT(N'{"updatedCount":', @UpdatedLectures, N',"batch":"LECTURES_ASSIGN_2025_2026"}'),
                    NULL, N'النظام'
                );
            END;

            COMMIT TRANSACTION;
        END;
      `);

      await pool.request().query(`
        IF OBJECT_ID('dbo.LegacySchedulesMigration_2025_2026', 'U') IS NULL
        BEGIN
            CREATE TABLE dbo.LegacySchedulesMigration_2025_2026 (
                LegacyScheduleId INT NOT NULL CONSTRAINT PK_LegacySchedulesMigration_2025 PRIMARY KEY,
                NewLectureEntryId INT NULL,
                LegacyDay NVARCHAR(100) NULL,
                LegacyTime NVARCHAR(200) NULL,
                GradeId INT NULL,
                SubjectId INT NULL,
                Notes NVARCHAR(400) NULL,
                MigratedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_LegacySchedulesMigration_AtUtc DEFAULT (SYSUTCDATETIME())
            );
        END;
      `);

      await migrateLegacySchedulesToLectureEntries(pool);

      schedulesSchemaEnsured = true;
    })().catch((err) => {
      schedulesSchemaPromise = null;
      throw err;
    });
  }
  await schedulesSchemaPromise;
}

async function migrateLegacySchedulesToLectureEntries(pool: sql.ConnectionPool): Promise<void> {
  const tableCheck = await pool
    .request()
    .query(`SELECT OBJECT_ID('dbo.Schedules', 'U') AS LegacyTableId`);
  if (!tableCheck.recordset[0]?.LegacyTableId) {
    return;
  }

  const unmigrated = await pool.request().query(`
    SELECT sc.Id, sc.Day, sc.Time, sc.SubjectId, sc.GradeId,
           s.Id AS ResolvedSubjectId, s.GradeId AS SubjectGradeId,
           gDirect.Id AS DirectGradeId, gSubject.Id AS FallbackGradeId
    FROM dbo.Schedules sc
    LEFT JOIN dbo.Subjects s ON sc.SubjectId = s.Id
    LEFT JOIN dbo.Grades gDirect ON sc.GradeId = gDirect.Id
    LEFT JOIN dbo.Grades gSubject ON s.GradeId = gSubject.Id
    WHERE NOT EXISTS (
      SELECT 1 FROM dbo.LegacySchedulesMigration_2025_2026 m WHERE m.LegacyScheduleId = sc.Id
    )
    ORDER BY sc.Id ASC
  `);

  if (unmigrated.recordset.length === 0) {
    return;
  }

  const docRes = await pool.request().query(`
    SELECT TOP 1 Id
    FROM dbo.Users
    ORDER BY CASE WHEN RoleId = 2 THEN 0 WHEN RoleId = 1 THEN 1 ELSE 2 END, Id ASC
  `);
  const fallbackDoctorId = docRes.recordset[0]?.Id ? Number(docRes.recordset[0].Id) : null;
  if (!fallbackDoctorId) {
    return;
  }

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const existingRes = await new sql.Request(tx).query(`
      SELECT Id, GradeId, SubjectId, DayOfWeek, StartTime, EndTime
      FROM dbo.LectureScheduleEntries
      WHERE AcademicYear = 2025
        AND Status <> N'Cancelled'
        AND PublishState <> N'Archived'
    `);
    const existingByKey = new Map<string, number>();
    for (const r of existingRes.recordset) {
      const k = `${Number(r.GradeId)}|${Number(r.SubjectId)}|${String(r.DayOfWeek)}|${String(r.StartTime)}|${String(r.EndTime)}`;
      if (!existingByKey.has(k)) {
        existingByKey.set(k, Number(r.Id));
      }
    }

    let importedCount = 0;

    for (const row of unmigrated.recordset) {
      const legacyId = Number(row.Id);
      const rawDay = String(row.Day ?? '').trim();
      const rawTime = String(row.Time ?? '').trim();
      const subjectId = row.ResolvedSubjectId ? Number(row.ResolvedSubjectId) : null;
      const gradeId = row.DirectGradeId
        ? Number(row.DirectGradeId)
        : row.FallbackGradeId
          ? Number(row.FallbackGradeId)
          : null;

      if (!subjectId || !gradeId) {
        await new sql.Request(tx)
          .input('LegacyScheduleId', sql.Int, legacyId)
          .input('NewLectureEntryId', sql.Int, null)
          .input('LegacyDay', sql.NVarChar(100), rawDay.slice(0, 100))
          .input('LegacyTime', sql.NVarChar(200), rawTime.slice(0, 200))
          .input('GradeId', sql.Int, row.GradeId !== null && row.GradeId !== undefined ? Number(row.GradeId) : null)
          .input('SubjectId', sql.Int, row.SubjectId !== null && row.SubjectId !== undefined ? Number(row.SubjectId) : null)
          .input('Notes', sql.NVarChar(400), 'تخطي: المادة أو الفرقة غير موجودة')
          .query(`
            INSERT INTO dbo.LegacySchedulesMigration_2025_2026
              (LegacyScheduleId, NewLectureEntryId, LegacyDay, LegacyTime, GradeId, SubjectId, Notes)
            VALUES
              (@LegacyScheduleId, @NewLectureEntryId, @LegacyDay, @LegacyTime, @GradeId, @SubjectId, @Notes)
          `);
        continue;
      }

      const normalizedDay = normalizeDayOfWeek(rawDay);
      const dayOfWeek: ArabicWeekDay = normalizedDay ?? 'السبت';
      const { startTime, endTime, preservedNote } = parseLegacyTimeRange(rawTime);
      const notesParts: string[] = [];
      if (!normalizedDay && rawDay) notesParts.push(`اليوم الأصلي: ${rawDay}`);
      if (preservedNote) notesParts.push(preservedNote);
      const notes = notesParts.join(' · ').slice(0, 500);

      const dedupKey = `${gradeId}|${subjectId}|${dayOfWeek}|${startTime}|${endTime}`;
      let entryId = existingByKey.get(dedupKey) ?? null;

      if (!entryId) {
        const insertRes = await new sql.Request(tx)
          .input('GradeId', sql.Int, gradeId)
          .input('AcademicYear', sql.Int, 2025)
          .input('SubjectId', sql.Int, subjectId)
          .input('DoctorId', sql.Int, fallbackDoctorId)
          .input('DayOfWeek', sql.NVarChar(30), dayOfWeek)
          .input('StartTime', sql.NVarChar(10), startTime)
          .input('EndTime', sql.NVarChar(10), endTime)
          .input('Room', sql.NVarChar(150), 'قاعة المحاضرات الرئيسية')
          .input('Notes', sql.NVarChar(500), notes)
          .query(`
            INSERT INTO dbo.LectureScheduleEntries (
              GradeId, AcademicYear, SubjectId, DoctorId, DayOfWeek, StartTime, EndTime, Room, Notes,
              Status, CancelReason, PublishState, IsPublished,
              CreatedByUserId, CreatedByName, CreatedAtUtc,
              PublishedByUserId, PublishedByName, PublishedAtUtc
            )
            OUTPUT INSERTED.Id AS NewId
            VALUES (
              @GradeId, @AcademicYear, @SubjectId, @DoctorId, @DayOfWeek, @StartTime, @EndTime, @Room, @Notes,
              N'Scheduled', NULL, N'Published', 1,
              NULL, N'النظام (ترحيل تلقائي)', SYSUTCDATETIME(),
              NULL, N'النظام (ترحيل تلقائي)', SYSUTCDATETIME()
            )
          `);
        entryId = Number(insertRes.recordset[0]?.NewId);
        existingByKey.set(dedupKey, entryId);
        importedCount++;
      }

      await new sql.Request(tx)
        .input('LegacyScheduleId', sql.Int, legacyId)
        .input('NewLectureEntryId', sql.Int, entryId)
        .input('LegacyDay', sql.NVarChar(100), rawDay.slice(0, 100))
        .input('LegacyTime', sql.NVarChar(200), rawTime.slice(0, 200))
        .input('GradeId', sql.Int, gradeId)
        .input('SubjectId', sql.Int, subjectId)
        .input('Notes', sql.NVarChar(400), 'تم الربط بجدول 2025/2026 بنجاح')
        .query(`
          INSERT INTO dbo.LegacySchedulesMigration_2025_2026
            (LegacyScheduleId, NewLectureEntryId, LegacyDay, LegacyTime, GradeId, SubjectId, Notes)
          VALUES
            (@LegacyScheduleId, @NewLectureEntryId, @LegacyDay, @LegacyTime, @GradeId, @SubjectId, @Notes)
        `);
    }

    if (importedCount > 0) {
      await new sql.Request(tx)
        .input('DetailsJson', sql.NVarChar(sql.MAX), JSON.stringify({ importedCount, batch: 'LEGACY_SCHEDULES_2025_2026' }))
        .query(`
          INSERT INTO dbo.ScheduleAuditLogs (
            ScheduleType, EntityId, AcademicYear, Action, Summary, DetailsJson, PerformedByUserId, PerformedByName
          )
          VALUES (
            N'Lecture', 0, 2025, N'Create',
            N'تم ربط واستيراد جداول المحاضرات المسجلة مسبقاً إلى لوحة تحكم الإدارة للعام 2025/2026',
            @DetailsJson, NULL, N'النظام'
          )
        `);
    }

    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}




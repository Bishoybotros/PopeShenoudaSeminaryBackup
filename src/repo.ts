import crypto from 'crypto';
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
import { formatAcademicYearLabel } from './gradesHelper.js';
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
};

export type HydratedSubject = Subject & {
  grade: Grade | null;
};

export function sanitizeSafeUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '#';
  if (trimmed.startsWith('/')) return trimmed;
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

function mapScheduleRow(r: any): HydratedSchedule {
  const gradeId = Number(r.GradeId);
  const subjectId = Number(r.SubjectId);
  return {
    id: Number(r.Id),
    day: String(r.Day ?? ''),
    time: String(r.Time ?? ''),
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
    page: number;
    pageSize: AllowedPageSize;
  }): Promise<PagedResult<HydratedUser>> {
    const searchNorm = normalizeSearchText(params.search);
    const gradeId = params.gradeId && params.gradeId > 0 ? params.gradeId : null;
    const roleId = params.roleId && params.roleId > 0 ? params.roleId : null;

    if (!isSqlConfigured()) {
      const filtered = store.users
        .map((u) => store.hydrateUser(u))
        .filter((u) => {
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
    if (!isSqlConfigured()) {
      const emailExists = store.users.some(
        (x) => x.id !== excludeUserId && x.email.toLowerCase() === email.toLowerCase()
      );
      const codeExists = store.users.some((x) => x.id !== excludeUserId && x.code === code);
      return { emailExists, codeExists };
    }

    const pool = await getSqlPool();
    const req1 = pool
      .request()
      .input('email', sql.NVarChar(256), email.trim().toLowerCase())
      .input('excludeId', sql.Int, excludeUserId ?? -1);
    const emailRes = await req1.query(
      'SELECT TOP 1 Id FROM dbo.Users WHERE LOWER(LTRIM(RTRIM(Email))) = @email AND Id <> @excludeId'
    );

    const req2 = pool
      .request()
      .input('code', sql.NVarChar(100), code.trim())
      .input('excludeId', sql.Int, excludeUserId ?? -1);
    const codeRes = await req2.query(
      'SELECT TOP 1 Id FROM dbo.Users WHERE LTRIM(RTRIM(Code)) = @code AND Id <> @excludeId'
    );

    return {
      emailExists: emailRes.recordset.length > 0,
      codeExists: codeRes.recordset.length > 0,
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
  }): Promise<number> {
    const hashed = hashPassword(input.password);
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
      .query(`
        INSERT INTO dbo.Users (Code, FullName, NationalId, Email, PasswordHash, RoleId, GradeId)
        OUTPUT INSERTED.Id
        VALUES (@Code, @FullName, @NationalId, @Email, @PasswordHash, @RoleId, @GradeId)
      `);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return Number(res.recordset[0]?.Id ?? 0);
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
    if (!isSqlConfigured()) {
      return store.schedules
        .filter((s) => s.gradeId === gradeId)
        .map((s) => store.hydrateSchedule(s));
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('GradeId', sql.Int, gradeId)
      .query(`
        SELECT sc.*, g.Name AS GradeName, s.Name AS SubjectName,
               s.MaxScore AS SubjectMaxScore, s.MinScore AS SubjectMinScore
        FROM dbo.Schedules sc
        LEFT JOIN dbo.Grades g ON sc.GradeId = g.Id
        LEFT JOIN dbo.Subjects s ON sc.SubjectId = s.Id
        WHERE sc.GradeId = @GradeId
        ORDER BY sc.Id
      `);
    return res.recordset.map(mapScheduleRow);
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

  async createStudentGrade(input: {
    studentId: number;
    subjectId: number;
    gradeId: number;
    score: number;
    round: number;
    year: number;
    isPublished: boolean;
  }): Promise<void> {
    if (!isSqlConfigured()) {
      store.studentSubjectGrades.push({
        id: store.nextId('gradeRecord'),
        ...input,
      });
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return;
    }

    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const req = pool
      .request()
      .input('StudentId', sql.Int, input.studentId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('GradeId', sql.Int, input.gradeId)
      .input('Score', sql.Float, input.score)
      .input('Year', sql.Int, input.year);

    if (caps.hasRound && caps.hasIsPublished) {
      req
        .input('Round', sql.Int, input.round)
        .input('IsPublished', sql.Bit, input.isPublished);
      await req.query(`
        INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, Year, Round, IsPublished)
        VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year, @Round, @IsPublished)
      `);
    } else {
      await req.query(`
        INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, Year)
        VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year)
      `);
    }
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
    }
  ): Promise<boolean> {
    if (!isSqlConfigured()) {
      const grade = store.studentSubjectGrades.find((g) => g.id === id);
      if (!grade) return false;
      grade.studentId = input.studentId;
      grade.subjectId = input.subjectId;
      grade.gradeId = input.gradeId;
      grade.score = input.score;
      grade.round = input.round;
      grade.year = input.year;
      grade.isPublished = input.isPublished;
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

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
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return (res.rowsAffected[0] ?? 0) > 0;
    }

    const res = await req.query(`
      UPDATE dbo.StudentSubjectGrades
      SET StudentId = @StudentId, SubjectId = @SubjectId, GradeId = @GradeId, Score = @Score, [Year] = @Year
      WHERE Id = @Id
    `);
    appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
    appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async publishStudentGrade(id: number): Promise<boolean> {
    if (!isSqlConfigured()) {
      const grade = store.studentSubjectGrades.find((g) => g.id === id);
      if (!grade) return false;
      grade.isPublished = true;
      return true;
    }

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
      .query('UPDATE dbo.StudentSubjectGrades SET IsPublished = 1 WHERE Id = @Id');
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async publishRoundTwoBulk(params: { gradeId: number; year: number }): Promise<number> {
    if (!isSqlConfigured()) {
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
      return count;
    }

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
        WHERE [Round] = 2 AND GradeId = @GradeId AND [Year] = @Year AND IsPublished = 0
      `);
    return res.rowsAffected[0] ?? 0;
  },

  async deleteStudentGrade(id: number): Promise<boolean> {
    if (!isSqlConfigured()) {
      const idx = store.studentSubjectGrades.findIndex((g) => g.id === id);
      if (idx === -1) return false;
      store.studentSubjectGrades.splice(idx, 1);
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return true;
    }

    const pool = await getSqlPool();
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
      action?: 'insert' | 'update';
      existingId?: number;
    }>,
    year: number,
    round: number
  ): Promise<{ insertedCount: number; updatedCount: number }> {
    if (!isSqlConfigured()) {
      let insertedCount = 0;
      let updatedCount = 0;
      for (const row of rows) {
        const existing =
          row.action === 'update' && row.existingId
            ? store.studentSubjectGrades.find((g) => g.id === row.existingId && g.round === round)
            : store.studentSubjectGrades.find(
                (g) =>
                  g.studentId === row.studentId &&
                  g.subjectId === row.subjectId &&
                  g.gradeId === row.gradeId &&
                  g.year === year &&
                  g.round === round
              );

        if (existing) {
          existing.score = row.score;
          if (round === 2) existing.isPublished = false;
          updatedCount++;
        } else {
          store.studentSubjectGrades.push({
            id: store.nextId('gradeRecord'),
            studentId: row.studentId,
            subjectId: row.subjectId,
            gradeId: row.gradeId,
            score: row.score,
            year,
            round,
            isPublished: round === 1,
          });
          insertedCount++;
        }
      }
      appCache.invalidate(CACHE_KEYS.GRADE_YEARS);
      appCache.invalidate(CACHE_KEYS.ADMIN_DASHBOARD_STATS);
      return { insertedCount, updatedCount };
    }

    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    let insertedCount = 0;
    let updatedCount = 0;
    try {
      for (const row of rows) {
        if (row.action === 'update' && row.existingId) {
          const updateReq = new sql.Request(tx)
            .input('Id', sql.Int, row.existingId)
            .input('Score', sql.Float, row.score)
            .input('Round', sql.Int, round);

          if (caps.hasRound && caps.hasIsPublished) {
            updateReq.input('IsPublished', sql.Bit, round === 1);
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
          updatedCount++;
          continue;
        }

        const insertReq = new sql.Request(tx)
          .input('StudentId', sql.Int, row.studentId)
          .input('SubjectId', sql.Int, row.subjectId)
          .input('GradeId', sql.Int, row.gradeId)
          .input('Score', sql.Float, row.score)
          .input('Year', sql.Int, year);

        if (caps.hasRound && caps.hasIsPublished) {
          insertReq.input('Round', sql.Int, round).input('IsPublished', sql.Bit, round === 1);
          await insertReq.query(`
            INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, [Year], [Round], IsPublished)
            VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year, @Round, @IsPublished)
          `);
        } else {
          await insertReq.query(`
            INSERT INTO dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, Score, [Year])
            VALUES (@StudentId, @SubjectId, @GradeId, @Score, @Year)
          `);
        }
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
    subjectsCount: number;
    gradesCount: number;
    booksCount: number;
    pendingAdmissionsCount: number;
    totalAdmissionsCount: number;
  }> {
    return appCache.getOrSet(CACHE_KEYS.ADMIN_DASHBOARD_STATS, CACHE_TTL.ADMIN_STATS, async () => {
      if (!isSqlConfigured()) {
        return {
          studentsCount: store.users.filter((u) => u.roleId === 3).length,
          subjectsCount: store.subjects.length,
          gradesCount: store.studentSubjectGrades.length,
          booksCount: store.books.length,
          pendingAdmissionsCount: store.admissionRequests.filter((a) => a.status === 'Pending').length,
          totalAdmissionsCount: store.admissionRequests.length,
        };
      }

      const pool = await getSqlPool();
      await ensureAdmissionTables();
      const res = await pool.request().query(`
        SELECT
          (SELECT COUNT(*) FROM dbo.Users WHERE RoleId = 3) AS StudentsCount,
          (SELECT COUNT(*) FROM dbo.Subjects) AS SubjectsCount,
          (SELECT COUNT(*) FROM dbo.StudentSubjectGrades) AS GradesCount,
          (SELECT COUNT(*) FROM dbo.Books) AS BooksCount,
          (SELECT COUNT(*) FROM dbo.AdmissionRequests WHERE Status = N'Pending') AS PendingAdmissionsCount,
          (SELECT COUNT(*) FROM dbo.AdmissionRequests) AS TotalAdmissionsCount
      `);
      const r = res.recordset[0] || {};
      return {
        studentsCount: Number(r.StudentsCount ?? 0),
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
          (s) => s.stage === 'Published' && (s.imageUrl === oldUrl || s.secondaryImageUrl === oldUrl)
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

      // Update Draft references only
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
        .query(`
          SELECT
            (SELECT COUNT(*) FROM dbo.CmsSections WHERE Stage = N'Published' AND (ImageUrl = @OldUrl OR SecondaryImageUrl = @OldUrl))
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
        if (s.imageUrl === url || s.secondaryImageUrl === url) {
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
      .query(`
        SELECT N'قسم: ' + Title + N' (' + Stage + N')' AS UsageLabel
        FROM dbo.CmsSections
        WHERE ImageUrl = @Url OR SecondaryImageUrl = @Url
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
            `/Account/Avatar/${u.id}`;
          addCandidate({
            key: `user:${u.id}`,
            entityType,
            entityLabel: isStudent ? 'طالب' : u.role?.name === 'Doctor' ? 'عضو هيئة تدريس' : 'إدارة / مستخدم',
            title: u.fullName,
            subtitle: `الكود: ${u.code}${u.grade ? ` • الفرقة ${u.grade.name}` : ''}`,
            meta: `${u.email} • الرقم القومي: ${u.nationalId}`,
            badgeText: isStudent ? 'طالب' : u.role?.name || 'مستخدم',
            badgeClass: isStudent ? 'bg-primary' : 'bg-secondary',
            url: `/Students/Edit/${u.id}`,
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
            url: `/Admin/Admissions/${r.id}`,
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
            `/Account/Avatar/${u.id}`;
          addCandidate({
            key: `user:${u.id}`,
            entityType,
            entityLabel: isStudent ? 'طالب' : u.role?.name === 'Doctor' ? 'عضو هيئة تدريس' : 'إدارة / مستخدم',
            title: u.fullName,
            subtitle: `الكود: ${u.code}${u.grade ? ` • الفرقة ${u.grade.name}` : ''}`,
            meta: `${u.email} • الرقم القومي: ${u.nationalId}`,
            badgeText: isStudent ? 'طالب' : u.role?.name || 'مستخدم',
            badgeClass: isStudent ? 'bg-primary' : 'bg-secondary',
            url: `/Students/Edit/${u.id}`,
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
            url: `/Admin/Admissions/${r.id}`,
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


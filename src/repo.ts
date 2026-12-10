import crypto from 'crypto';
import type {
  AdmissionDocKey,
  AdmissionDocumentMeta,
  AdmissionHistoryEntry,
  AdmissionRequest,
  AdmissionStatus,
} from './admissionHelper.js';
import { getGradeSchemaCaps, getSqlPool, isSqlConfigured, sql } from './db.js';
import { hashPassword } from './password.js';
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
    year: Number(r.Year ?? 0),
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
  },

  async getAllRoles(): Promise<Role[]> {
    if (!isSqlConfigured()) return store.roles;
    const pool = await getSqlPool();
    const res = await pool.request().query('SELECT Id, Name FROM dbo.Roles ORDER BY Id');
    return res.recordset.map((r) => ({ id: Number(r.Id), name: String(r.Name) }));
  },

  async getAllGrades(): Promise<Grade[]> {
    if (!isSqlConfigured()) return store.grades;
    const pool = await getSqlPool();
    const res = await pool.request().query('SELECT Id, Name FROM dbo.Grades ORDER BY Id');
    return res.recordset.map((r) => ({ id: Number(r.Id), name: String(r.Name) }));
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
      return (res.rowsAffected[0] ?? 0) > 0;
    }

    const res = await request.query(`
      UPDATE dbo.Users
      SET FullName = @FullName, Code = @Code, NationalId = @NationalId, Email = @Email,
          RoleId = @RoleId, GradeId = @GradeId
      WHERE Id = @Id
    `);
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
      return true;
    }

    await ensureUserProfileSchema();
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, userId)
      .input('PasswordHash', sql.NVarChar(sql.MAX), newPasswordHash)
      .query('UPDATE dbo.Users SET PasswordHash = @PasswordHash WHERE Id = @Id');
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async deleteUser(id: number): Promise<boolean> {
    if (!isSqlConfigured()) {
      const idx = store.users.findIndex((u) => u.id === id);
      if (idx === -1) return false;
      store.users.splice(idx, 1);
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
    return (res.rowsAffected[0] ?? 0) > 0;
  },

  async getAllSubjects(): Promise<HydratedSubject[]> {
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
  },

  async getSubjectsByGrade(gradeId: number | null): Promise<Subject[]> {
    if (!gradeId) return [];
    if (!isSqlConfigured()) {
      return store.subjects.filter((s) => s.gradeId === gradeId);
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('GradeId', sql.Int, gradeId)
      .query('SELECT * FROM dbo.Subjects WHERE GradeId = @GradeId ORDER BY Id');
    return res.recordset.map(mapSubjectRow);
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
  },

  async deleteSubject(id: number): Promise<void> {
    if (!isSqlConfigured()) {
      const idx = store.subjects.findIndex((s) => s.id === id);
      if (idx !== -1) store.subjects.splice(idx, 1);
      return;
    }
    const pool = await getSqlPool();
    await pool.request().input('Id', sql.Int, id).query('DELETE FROM dbo.Subjects WHERE Id = @Id');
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
  },

  async deleteBook(id: number): Promise<void> {
    if (!isSqlConfigured()) {
      const idx = store.books.findIndex((b) => b.id === id);
      if (idx !== -1) store.books.splice(idx, 1);
      return;
    }
    const pool = await getSqlPool();
    await pool.request().input('Id', sql.Int, id).query('DELETE FROM dbo.Books WHERE Id = @Id');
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
        .map((g) => store.hydrateGradeRecord(g));
    }
    await ensureUserProfileSchema();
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
      year: Number(r.Year ?? 0),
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
  },

  async getDistinctGradeYears(): Promise<number[]> {
    if (!isSqlConfigured()) {
      const set = new Set<number>(store.studentSubjectGrades.map((g) => g.year));
      return Array.from(set).sort((a, b) => a - b);
    }
    const pool = await getSqlPool();
    const res = await pool
      .request()
      .query('SELECT DISTINCT [Year] FROM dbo.StudentSubjectGrades ORDER BY [Year] ASC');
    return res.recordset.map((r) => Number(r.Year));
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
      return (res.rowsAffected[0] ?? 0) > 0;
    }

    const res = await req.query(`
      UPDATE dbo.StudentSubjectGrades
      SET StudentId = @StudentId, SubjectId = @SubjectId, GradeId = @GradeId, Score = @Score, [Year] = @Year
      WHERE Id = @Id
    `);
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
      return true;
    }

    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .query('DELETE FROM dbo.StudentSubjectGrades WHERE Id = @Id');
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
    const searchTrim = (filters?.search ?? '').trim().toLowerCase();

    if (!isSqlConfigured()) {
      return store.admissionRequests
        .slice()
        .sort((a, b) => b.id - a.id)
        .map(hydrateStoreAdmission)
        .filter((r) => {
          if (statusFilter && r.status !== statusFilter) return false;
          if (searchTrim) {
            const hay = `${r.fullName} ${r.phone} ${r.normalizedPhone} ${r.requestCode}`.toLowerCase();
            if (!hay.includes(searchTrim)) return false;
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
    if (searchTrim) {
      req.input('Search', sql.NVarChar(200), `%${searchTrim}%`);
      conditions.push(
        '(LOWER(FullName) LIKE @Search OR Phone LIKE @Search OR NormalizedPhone LIKE @Search OR LOWER(RequestCode) LIKE @Search)'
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

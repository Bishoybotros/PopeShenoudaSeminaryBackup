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
  }): Promise<void> {
    const hashed = hashPassword(input.password);
    if (!isSqlConfigured()) {
      store.users.push({
        id: store.nextId('user'),
        fullName: input.fullName,
        code: input.code,
        nationalId: input.nationalId,
        email: input.email,
        passwordHash: hashed,
        roleId: input.roleId,
        gradeId: input.gradeId,
      });
      return;
    }

    const pool = await getSqlPool();
    await pool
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
        VALUES (@Code, @FullName, @NationalId, @Email, @PasswordHash, @RoleId, @GradeId)
      `);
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
    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const roundCol = caps.hasRound ? 'ssg.Round' : '1 AS Round';
    const pubCol = caps.hasIsPublished ? 'ssg.IsPublished' : 'CAST(1 AS BIT) AS IsPublished';

    const res = await pool.request().query(`
      SELECT ssg.Id, ssg.StudentId, ssg.SubjectId, ssg.GradeId, ssg.Score, ssg.Year,
             ${roundCol}, ${pubCol},
             u.Code AS StudentCode, u.FullName AS StudentFullName,
             u.NationalId AS StudentNationalId, u.Email AS StudentEmail, u.GradeId AS StudentGradeId,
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

  async updateStudentGrade(
    id: number,
    input: { studentId: number; subjectId: number; score: number }
  ): Promise<boolean> {
    if (!isSqlConfigured()) {
      const grade = store.studentSubjectGrades.find((g) => g.id === id);
      if (!grade) return false;
      grade.studentId = input.studentId;
      grade.subjectId = input.subjectId;
      grade.score = input.score;
      return true;
    }

    const pool = await getSqlPool();
    const res = await pool
      .request()
      .input('Id', sql.Int, id)
      .input('StudentId', sql.Int, input.studentId)
      .input('SubjectId', sql.Int, input.subjectId)
      .input('Score', sql.Float, input.score)
      .query(`
        UPDATE dbo.StudentSubjectGrades
        SET StudentId = @StudentId, SubjectId = @SubjectId, Score = @Score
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

  async findExistingGradeConflict(params: {
    studentId: number;
    subjectId: number;
    gradeId: number;
    year: number;
    round: number;
  }): Promise<boolean> {
    if (!isSqlConfigured()) {
      return store.studentSubjectGrades.some(
        (x) =>
          x.studentId === params.studentId &&
          x.subjectId === params.subjectId &&
          x.gradeId === params.gradeId &&
          x.year === params.year &&
          x.round === params.round
      );
    }

    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const req = pool
      .request()
      .input('StudentId', sql.Int, params.studentId)
      .input('SubjectId', sql.Int, params.subjectId)
      .input('GradeId', sql.Int, params.gradeId)
      .input('Year', sql.Int, params.year);

    if (caps.hasRound) {
      req.input('Round', sql.Int, params.round);
      const res = await req.query(`
        SELECT TOP 1 Id FROM dbo.StudentSubjectGrades
        WHERE StudentId = @StudentId AND SubjectId = @SubjectId
          AND GradeId = @GradeId AND Year = @Year AND Round = @Round
      `);
      return res.recordset.length > 0;
    }

    const res = await req.query(`
      SELECT TOP 1 Id FROM dbo.StudentSubjectGrades
      WHERE StudentId = @StudentId AND SubjectId = @SubjectId
        AND GradeId = @GradeId AND Year = @Year
    `);
    return res.recordset.length > 0;
  },

  async bulkImportGrades(
    rows: Array<{
      studentId: number;
      subjectId: number;
      gradeId: number;
      score: number;
    }>,
    year: number,
    round: number
  ): Promise<number> {
    if (!isSqlConfigured()) {
      let count = 0;
      for (const row of rows) {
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
        count++;
      }
      return count;
    }

    const pool = await getSqlPool();
    const caps = await getGradeSchemaCaps();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    let count = 0;
    try {
      for (const row of rows) {
        const req = new sql.Request(tx)
          .input('StudentId', sql.Int, row.studentId)
          .input('SubjectId', sql.Int, row.subjectId)
          .input('GradeId', sql.Int, row.gradeId)
          .input('Score', sql.Float, row.score)
          .input('Year', sql.Int, year);

        if (caps.hasRound && caps.hasIsPublished) {
          req.input('Round', sql.Int, round).input('IsPublished', sql.Bit, round === 1);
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
        count++;
      }
      await tx.commit();
      return count;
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
  }> {
    if (!isSqlConfigured()) {
      return {
        studentsCount: store.users.filter((u) => u.roleId === 3).length,
        subjectsCount: store.subjects.length,
        gradesCount: store.studentSubjectGrades.length,
        booksCount: store.books.length,
      };
    }

    const pool = await getSqlPool();
    const res = await pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.Users WHERE RoleId = 3) AS StudentsCount,
        (SELECT COUNT(*) FROM dbo.Subjects) AS SubjectsCount,
        (SELECT COUNT(*) FROM dbo.StudentSubjectGrades) AS GradesCount,
        (SELECT COUNT(*) FROM dbo.Books) AS BooksCount
    `);
    const r = res.recordset[0] || {};
    return {
      studentsCount: Number(r.StudentsCount ?? 0),
      subjectsCount: Number(r.SubjectsCount ?? 0),
      gradesCount: Number(r.GradesCount ?? 0),
      booksCount: Number(r.BooksCount ?? 0),
    };
  },
};

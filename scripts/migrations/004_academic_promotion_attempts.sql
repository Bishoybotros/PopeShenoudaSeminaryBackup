-- =============================================================================
-- Pope Shenouda III Seminary — Academic Promotion, Retake Attempts & Carry-Over
-- Target: Microsoft SQL Server (mssql)
-- Preserves all existing Users, Grades, Subjects, and StudentSubjectGrades rows.
-- Non-destructive & idempotent:
--   1) Creates dbo.StudentSubjectAttempts for independent multi-attempt tracking
--   2) Backfills existing dbo.StudentSubjectGrades rows safely without deleting
--      or mutating any historical grade record
--   3) Creates dbo.AcademicPromotionHistories with UNIQUE(StudentId, AcademicYear)
-- =============================================================================

SET NOCOUNT ON;
SET XACT_ABORT ON;

-- 1) Independent Subject Attempt History Table
IF OBJECT_ID('dbo.StudentSubjectAttempts', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.StudentSubjectAttempts (
        Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StudentSubjectAttempts PRIMARY KEY,
        StudentId INT NOT NULL,
        SubjectId INT NOT NULL,
        OriginalGradeId INT NOT NULL,
        AcademicYear INT NOT NULL,
        ExamRound INT NOT NULL,
        AttemptNumber INT NOT NULL,
        Score FLOAT NOT NULL,
        MaxScoreAtAttempt FLOAT NOT NULL,
        MinScoreAtAttempt FLOAT NOT NULL,
        AttemptDate NVARCHAR(30) NOT NULL,
        IsPublished BIT NOT NULL CONSTRAINT DF_StudentSubjectAttempts_IsPublished DEFAULT (0),
        SourceGradeRecordId INT NULL,
        CreatedByUserId INT NULL,
        CreatedByName NVARCHAR(200) NOT NULL CONSTRAINT DF_StudentSubjectAttempts_CreatedBy DEFAULT (N'النظام'),
        CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_StudentSubjectAttempts_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedByUserId INT NULL,
        UpdatedByName NVARCHAR(200) NULL,
        UpdatedAtUtc DATETIME2 NULL,
        CONSTRAINT FK_StudentSubjectAttempts_Users
            FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE,
        CONSTRAINT FK_StudentSubjectAttempts_Subjects
            FOREIGN KEY (SubjectId) REFERENCES dbo.Subjects(Id),
        CONSTRAINT UQ_StudentSubjectAttempts_Student_Subject_AttemptNumber
            UNIQUE (StudentId, SubjectId, AttemptNumber),
        CONSTRAINT CK_StudentSubjectAttempts_Round
            CHECK (ExamRound IN (1, 2, 3)),
        CONSTRAINT CK_StudentSubjectAttempts_AttemptNum
            CHECK (AttemptNumber >= 1)
    );
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectAttempts_Student_Year_Pub'
      AND object_id = OBJECT_ID('dbo.StudentSubjectAttempts')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectAttempts_Student_Year_Pub
    ON dbo.StudentSubjectAttempts (StudentId ASC, AcademicYear DESC, IsPublished ASC, AttemptNumber DESC)
    INCLUDE (SubjectId, OriginalGradeId, ExamRound, Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, SourceGradeRecordId);
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectAttempts_Subject_Year'
      AND object_id = OBJECT_ID('dbo.StudentSubjectAttempts')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectAttempts_Subject_Year
    ON dbo.StudentSubjectAttempts (SubjectId ASC, AcademicYear DESC, IsPublished ASC);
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

-- 2) Non-destructive Backfill from existing StudentSubjectGrades
IF OBJECT_ID('dbo.StudentSubjectGrades', 'U') IS NOT NULL
   AND EXISTS (SELECT 1 FROM dbo.StudentSubjectGrades)
BEGIN
    DECLARE @RoundExpr NVARCHAR(50) = CASE WHEN COL_LENGTH('dbo.StudentSubjectGrades', 'Round') IS NOT NULL THEN N'ISNULL(ssg.[Round], 1)' ELSE N'1' END;
    DECLARE @PubExpr NVARCHAR(50) = CASE WHEN COL_LENGTH('dbo.StudentSubjectGrades', 'IsPublished') IS NOT NULL THEN N'ISNULL(ssg.IsPublished, CAST(1 AS BIT))' ELSE N'CAST(1 AS BIT)' END;

    DECLARE @BackfillSql NVARCHAR(MAX) = N'
    ;WITH ExistingMax AS (
        SELECT StudentId, SubjectId, ISNULL(MAX(AttemptNumber), 0) AS BaseAttempt
        FROM dbo.StudentSubjectAttempts
        GROUP BY StudentId, SubjectId
    ),
    MissingGrades AS (
        SELECT
            ssg.Id AS SourceGradeRecordId,
            ssg.StudentId,
            ssg.SubjectId,
            CASE WHEN ISNULL(ssg.GradeId, 0) > 0 THEN ssg.GradeId ELSE ISNULL(s.GradeId, 1) END AS OriginalGradeId,
            CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END AS AcademicYear,
            ' + @RoundExpr + N' AS ExamRound,
            ssg.Score,
            ISNULL(s.MaxScore, 100) AS MaxScoreAtAttempt,
            ISNULL(s.MinScore, 50) AS MinScoreAtAttempt,
            CONVERT(NVARCHAR(10), SYSUTCDATETIME(), 23) AS AttemptDate,
            ' + @PubExpr + N' AS IsPublished,
            ISNULL(em.BaseAttempt, 0) + ROW_NUMBER() OVER (
                PARTITION BY ssg.StudentId, ssg.SubjectId
                ORDER BY (CASE WHEN ISNULL(ssg.[Year], 0) = 0 THEN 2025 ELSE ssg.[Year] END) ASC,
                         ' + @RoundExpr + N' ASC,
                         ssg.Id ASC
            ) AS NextAttemptNumber
        FROM dbo.StudentSubjectGrades ssg
        INNER JOIN dbo.Users u ON ssg.StudentId = u.Id
        INNER JOIN dbo.Subjects s ON ssg.SubjectId = s.Id
        LEFT JOIN ExistingMax em ON em.StudentId = ssg.StudentId AND em.SubjectId = ssg.SubjectId
        WHERE NOT EXISTS (
            SELECT 1 FROM dbo.StudentSubjectAttempts a WHERE a.SourceGradeRecordId = ssg.Id
        )
    )
    INSERT INTO dbo.StudentSubjectAttempts (
        StudentId, SubjectId, OriginalGradeId, AcademicYear, ExamRound, AttemptNumber,
        Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate, IsPublished,
        SourceGradeRecordId, CreatedByName
    )
    SELECT
        StudentId, SubjectId, OriginalGradeId, AcademicYear,
        CASE WHEN ExamRound IN (1, 2, 3) THEN ExamRound ELSE 1 END,
        NextAttemptNumber, Score, MaxScoreAtAttempt, MinScoreAtAttempt, AttemptDate,
        IsPublished, SourceGradeRecordId, N''النظام (ترحيل تلقائي)''
    FROM MissingGrades;';

    EXEC sp_executesql @BackfillSql;
END;

-- 3) Academic Promotion History & Audit Table
IF OBJECT_ID('dbo.AcademicPromotionHistories', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.AcademicPromotionHistories (
        Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AcademicPromotionHistories PRIMARY KEY,
        StudentId INT NOT NULL,
        PreviousGradeId INT NOT NULL,
        NewGradeId INT NOT NULL,
        AcademicYear INT NOT NULL,
        UnresolvedSubjectsCount INT NOT NULL,
        PassedSubjectsCount INT NOT NULL,
        CarriedOverSubjectIdsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_PromotionHistories_IdsJson DEFAULT (N'[]'),
        CarriedOverSubjectsSummary NVARCHAR(MAX) NOT NULL CONSTRAINT DF_PromotionHistories_Summary DEFAULT (N''),
        Decision NVARCHAR(40) NOT NULL,
        DecisionReason NVARCHAR(MAX) NOT NULL,
        DecisionDateUtc DATETIME2 NOT NULL CONSTRAINT DF_PromotionHistories_Date DEFAULT (SYSUTCDATETIME()),
        ConfirmedByUserId INT NULL,
        ConfirmedByName NVARCHAR(200) NOT NULL,
        CONSTRAINT FK_AcademicPromotionHistories_Users
            FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE,
        CONSTRAINT UQ_AcademicPromotionHistories_Student_Year
            UNIQUE (StudentId, AcademicYear),
        CONSTRAINT CK_AcademicPromotionHistories_Decision
            CHECK (Decision IN (N'Promote', N'PromoteWithCarryOver', N'Remain', N'EligibleForGraduation'))
    );
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_AcademicPromotionHistories_Year_Decision'
      AND object_id = OBJECT_ID('dbo.AcademicPromotionHistories')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_AcademicPromotionHistories_Year_Decision
    ON dbo.AcademicPromotionHistories (AcademicYear DESC, Decision ASC, Id DESC)
    INCLUDE (StudentId, PreviousGradeId, NewGradeId, UnresolvedSubjectsCount, PassedSubjectsCount, DecisionDateUtc);
END;

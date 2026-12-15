-- =============================================================================
-- Pope Shenouda III Seminary — Academic Year History & Data Reconciliation
-- Target: Microsoft SQL Server (mssql)
-- Convention: Integer [Year] stores the starting calendar year of the
--             academic year (e.g., 2025 => "2025/2026", 2026 => "2026/2027").
-- SAFETY:
--   1. Defaults to DRY-RUN (@ConfirmExecute = 0). No live data is modified
--      until an administrator explicitly inspects Phase 1 output, verifies a
--      database backup, and sets @ConfirmExecute = 1.
--   2. Stores every modified row's original [Year] in an auditable backup table
--      (dbo.StudentSubjectGrades_YearBackup_2025_2026) for full reversibility.
--   3. Preserves Score, StudentId, SubjectId, GradeId, Round, and IsPublished.
-- =============================================================================

SET NOCOUNT ON;
SET XACT_ABORT ON;

-- -----------------------------------------------------------------------------
-- PHASE 1: READ-ONLY SCHEMA & DATA INSPECTION (Always Safe)
-- -----------------------------------------------------------------------------
SELECT
    OBJECT_ID('dbo.StudentSubjectGrades', 'U') AS StudentSubjectGradesObjectId,
    COL_LENGTH('dbo.StudentSubjectGrades', 'Year') AS YearColLen,
    COL_LENGTH('dbo.StudentSubjectGrades', 'Round') AS RoundColLen,
    COL_LENGTH('dbo.StudentSubjectGrades', 'IsPublished') AS IsPublishedColLen,
    COL_LENGTH('dbo.StudentSubjectGrades', 'GradeId') AS GradeIdColLen;

-- Total count & distribution by current [Year] and [Round]
SELECT
    ISNULL([Year], -1) AS CurrentYearValue,
    COUNT(*) AS RecordCount,
    COUNT(DISTINCT StudentId) AS DistinctStudents,
    SUM(CASE WHEN GradeId IS NULL OR GradeId <= 0 THEN 1 ELSE 0 END) AS MissingGradeIdCount
FROM dbo.StudentSubjectGrades
GROUP BY ISNULL([Year], -1)
ORDER BY CurrentYearValue ASC;

-- Integrity check: Flag any grade records lacking a valid historical GradeId
-- (Must be reported/resolved explicitly — never guessed or overwritten)
SELECT
    ssg.Id,
    ssg.StudentId,
    ssg.SubjectId,
    ssg.GradeId,
    ssg.[Year],
    ssg.Score
FROM dbo.StudentSubjectGrades ssg
LEFT JOIN dbo.Grades g ON ssg.GradeId = g.Id
WHERE ssg.GradeId IS NULL OR ssg.GradeId <= 0 OR g.Id IS NULL;

-- Pre-flight collision check: Detect if reconciling legacy rows to Year = 2025
-- would collide with an already-existing Year = 2025 record on the unique key.
SELECT
    ssg.StudentId,
    ssg.SubjectId,
    ssg.GradeId,
    COUNT(*) AS CandidateRows
FROM dbo.StudentSubjectGrades ssg
WHERE ISNULL(ssg.[Year], 0) IN (0, 2025)
GROUP BY ssg.StudentId, ssg.SubjectId, ssg.GradeId, ISNULL(TRY_CAST(COLUMNPROPERTY(OBJECT_ID('dbo.StudentSubjectGrades'), 'Round', 'ColumnId') AS INT), 1)
HAVING COUNT(*) > 1;

-- -----------------------------------------------------------------------------
-- PHASE 2: CREATE AUDITABLE BACKUP TABLE (Idempotent)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- PHASE 3: GUARDED RECONCILIATION TO Year = 2025 ("2025/2026")
--   Set @ConfirmExecute = 1 ONLY AFTER explicit approval and DB backup.
--   Set @IncludeEndYear2026 = 1 ONLY if existing 2025/2026 rows were stored
--   with end-year 2026 and no 2026/2027 academic year rows exist yet.
-- -----------------------------------------------------------------------------
DECLARE @ConfirmExecute BIT = 0;
DECLARE @IncludeEndYear2026 BIT = 0;
DECLARE @MigrationBatch NVARCHAR(64) = N'RECONCILE_2025_2026_INITIAL';

IF @ConfirmExecute = 1
BEGIN
    BEGIN TRANSACTION;

    -- Safety check: abort if any GradeId is missing on candidate rows
    IF EXISTS (
        SELECT 1 FROM dbo.StudentSubjectGrades
        WHERE (ISNULL([Year], 0) = 0 OR (@IncludeEndYear2026 = 1 AND [Year] = 2026))
          AND (GradeId IS NULL OR GradeId <= 0)
    )
    BEGIN
        ROLLBACK TRANSACTION;
        RAISERROR('Aborted: Candidate records with missing GradeId found. Resolve historical GradeId manually before reconciliation.', 16, 1);
        RETURN;
    END;

    -- Safety check: abort if updating would violate unique constraint on Year = 2025
    IF COL_LENGTH('dbo.StudentSubjectGrades', 'Round') IS NOT NULL
    BEGIN
        IF EXISTS (
            SELECT 1
            FROM dbo.StudentSubjectGrades src
            INNER JOIN dbo.StudentSubjectGrades existing2025
                ON existing2025.StudentId = src.StudentId
               AND existing2025.SubjectId = src.SubjectId
               AND existing2025.GradeId = src.GradeId
               AND existing2025.[Round] = src.[Round]
               AND existing2025.[Year] = 2025
            WHERE ISNULL(src.[Year], 0) = 0
               OR (@IncludeEndYear2026 = 1 AND src.[Year] = 2026)
        )
        BEGIN
            ROLLBACK TRANSACTION;
            RAISERROR('Aborted: Target Year = 2025 already has conflicting records for one or more candidate rows.', 16, 1);
            RETURN;
        END;
    END;

    -- Snapshot candidate rows into backup table before update
    INSERT INTO dbo.StudentSubjectGrades_YearBackup_2025_2026 (
        GradeRecordId, StudentId, SubjectId, GradeId, Score, PreviousYear, ReconciledYear, [Round], IsPublished, MigrationBatch
    )
    SELECT
        ssg.Id,
        ssg.StudentId,
        ssg.SubjectId,
        ssg.GradeId,
        ssg.Score,
        ssg.[Year],
        2025,
        CASE WHEN COL_LENGTH('dbo.StudentSubjectGrades', 'Round') IS NOT NULL THEN ssg.[Round] ELSE 1 END,
        CASE WHEN COL_LENGTH('dbo.StudentSubjectGrades', 'IsPublished') IS NOT NULL THEN ssg.IsPublished ELSE CAST(1 AS BIT) END,
        @MigrationBatch
    FROM dbo.StudentSubjectGrades ssg
    WHERE (ISNULL(ssg.[Year], 0) = 0 OR (@IncludeEndYear2026 = 1 AND ssg.[Year] = 2026))
      AND NOT EXISTS (
          SELECT 1 FROM dbo.StudentSubjectGrades_YearBackup_2025_2026 b
          WHERE b.GradeRecordId = ssg.Id AND b.MigrationBatch = @MigrationBatch
      );

    -- Reconcile ONLY confirmed candidate rows to Year = 2025 ("2025/2026")
    UPDATE ssg
    SET ssg.[Year] = 2025
    FROM dbo.StudentSubjectGrades ssg
    INNER JOIN dbo.StudentSubjectGrades_YearBackup_2025_2026 b
        ON b.GradeRecordId = ssg.Id
       AND b.MigrationBatch = @MigrationBatch
    WHERE ISNULL(ssg.[Year], 0) = 0
       OR (@IncludeEndYear2026 = 1 AND ssg.[Year] = 2026);

    COMMIT TRANSACTION;
END;

-- -----------------------------------------------------------------------------
-- PHASE 4: REVERSIBLE ROLLBACK TEMPLATE (Keep @ExecuteRollback = 0 unless reverting)
-- -----------------------------------------------------------------------------
DECLARE @ExecuteRollback BIT = 0;

IF @ExecuteRollback = 1
BEGIN
    BEGIN TRANSACTION;

    UPDATE ssg
    SET ssg.[Year] = ISNULL(b.PreviousYear, 0)
    FROM dbo.StudentSubjectGrades ssg
    INNER JOIN dbo.StudentSubjectGrades_YearBackup_2025_2026 b
        ON b.GradeRecordId = ssg.Id
       AND b.MigrationBatch = @MigrationBatch
    WHERE ssg.[Year] = b.ReconciledYear;

    COMMIT TRANSACTION;
END;

-- -----------------------------------------------------------------------------
-- PHASE 5: MULTI-YEAR COMPOSITE INDEXES (Idempotent)
-- -----------------------------------------------------------------------------
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectGrades_Year_Grade_Round_Pub'
      AND object_id = OBJECT_ID('dbo.StudentSubjectGrades')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectGrades_Year_Grade_Round_Pub
    ON dbo.StudentSubjectGrades ([Year] DESC, GradeId ASC, [Round] ASC, IsPublished ASC, Id DESC)
    INCLUDE (StudentId, SubjectId, Score);
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectGrades_Student_Year_Grade'
      AND object_id = OBJECT_ID('dbo.StudentSubjectGrades')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectGrades_Student_Year_Grade
    ON dbo.StudentSubjectGrades (StudentId ASC, [Year] DESC, GradeId ASC, [Round] ASC)
    INCLUDE (SubjectId, Score, IsPublished);
END;

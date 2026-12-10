-- Idempotent SQL Server migration for Second Round Exam Results (Round & IsPublished)
-- Preserves all existing First Round records as Round = 1, IsPublished = 1.

SET XACT_ABORT ON;

IF COL_LENGTH('dbo.StudentSubjectGrades', 'Round') IS NULL
BEGIN
    ALTER TABLE dbo.StudentSubjectGrades
    ADD [Round] INT NOT NULL
        CONSTRAINT DF_StudentSubjectGrades_Round DEFAULT (1);
END;

IF COL_LENGTH('dbo.StudentSubjectGrades', 'IsPublished') IS NULL
BEGIN
    ALTER TABLE dbo.StudentSubjectGrades
    ADD [IsPublished] BIT NOT NULL
        CONSTRAINT DF_StudentSubjectGrades_IsPublished DEFAULT (1);
END;

IF OBJECT_ID('dbo.CK_StudentSubjectGrades_Round', 'C') IS NULL
BEGIN
    EXEC sp_executesql N'
        ALTER TABLE dbo.StudentSubjectGrades
        ADD CONSTRAINT CK_StudentSubjectGrades_Round CHECK ([Round] IN (1, 2));
    ';
END;

EXEC sp_executesql N'
    IF EXISTS (
        SELECT 1
        FROM dbo.StudentSubjectGrades
        GROUP BY StudentId, SubjectId, GradeId, [Year], [Round]
        HAVING COUNT(*) > 1
    )
    BEGIN
        RAISERROR(''Duplicate records detected on (StudentId, SubjectId, GradeId, Year, Round). Resolve duplicates before creating unique index.'', 16, 1);
    END;
';

IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'UX_StudentSubjectGrades_Student_Subject_Grade_Year_Round'
      AND object_id = OBJECT_ID('dbo.StudentSubjectGrades')
)
BEGIN
    EXEC sp_executesql N'
        CREATE UNIQUE NONCLUSTERED INDEX UX_StudentSubjectGrades_Student_Subject_Grade_Year_Round
        ON dbo.StudentSubjectGrades (StudentId, SubjectId, GradeId, [Year], [Round]);
    ';
END;

IF OBJECT_ID('dbo.__EFMigrationsHistory', 'U') IS NOT NULL
   AND NOT EXISTS (
       SELECT 1 FROM dbo.__EFMigrationsHistory
       WHERE MigrationId = N'20261206195338_AddRoundAndIsPublishedToStudentSubjectGrades'
   )
BEGIN
    INSERT INTO dbo.__EFMigrationsHistory (MigrationId, ProductVersion)
    VALUES (N'20261206195338_AddRoundAndIsPublishedToStudentSubjectGrades', N'9.0.1');
END;

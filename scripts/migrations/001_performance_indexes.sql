-- =============================================================================
-- Pope Shenouda III Seminary — Performance & Search Indexing Migration
-- Target: Microsoft SQL Server (mssql)
-- Safe & Idempotent: Checks sys.indexes before creating each index.
-- =============================================================================

SET NOCOUNT ON;
GO

-- 1. StudentSubjectGrades: Composite & Covering Indexes
-- Supports student gradebook, overall Round 1/Round 2 recalculation, year/round filters, and KPI aggregations
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectGrades_Student_Grade_Year_Round'
      AND object_id = OBJECT_ID('dbo.StudentSubjectGrades')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectGrades_Student_Grade_Year_Round
    ON dbo.StudentSubjectGrades (StudentId ASC, GradeId ASC, [Year] DESC, [Round] ASC, IsPublished ASC)
    INCLUDE (SubjectId, Score);
END
GO

-- Supports Admin paginated /Admin/AllStudentsGrades filtering by GradeId, Year, Round, IsPublished
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectGrades_AdminFilter_Pagination'
      AND object_id = OBJECT_ID('dbo.StudentSubjectGrades')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectGrades_AdminFilter_Pagination
    ON dbo.StudentSubjectGrades (GradeId ASC, [Year] DESC, [Round] ASC, IsPublished ASC, Id DESC)
    INCLUDE (StudentId, SubjectId, Score);
END
GO

-- Supports FK joins / Subject deletion checks / Subject-scoped grade lookups
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentSubjectGrades_SubjectId'
      AND object_id = OBJECT_ID('dbo.StudentSubjectGrades')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentSubjectGrades_SubjectId
    ON dbo.StudentSubjectGrades (SubjectId ASC)
    INCLUDE (StudentId, GradeId, Score, [Year], [Round], IsPublished);
END
GO

-- 2. Users: Code, RoleId, GradeId, Email, NationalId, FullName
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_RoleId_GradeId_Id'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_RoleId_GradeId_Id
    ON dbo.Users (RoleId ASC, GradeId ASC, Id DESC)
    INCLUDE (Code, FullName, NationalId, Email, ProfilePicture);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_Code'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_Code
    ON dbo.Users (Code ASC)
    INCLUDE (FullName, RoleId, GradeId, Email, NationalId, ProfilePicture);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_Email'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_Email
    ON dbo.Users (Email ASC)
    INCLUDE (FullName, Code, RoleId, GradeId, PasswordHash, ProfilePicture);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_FullName_NationalId'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_FullName_NationalId
    ON dbo.Users (FullName ASC, NationalId ASC)
    INCLUDE (Code, RoleId, GradeId, Email);
END
GO

-- 3. Subjects & Books: GradeId / SubjectId lookup & pagination
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Subjects_GradeId_Name'
      AND object_id = OBJECT_ID('dbo.Subjects')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Subjects_GradeId_Name
    ON dbo.Subjects (GradeId ASC, Name ASC)
    INCLUDE (MaxScore, MinScore);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Books_GradeId_SubjectId'
      AND object_id = OBJECT_ID('dbo.Books')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Books_GradeId_SubjectId
    ON dbo.Books (GradeId ASC, SubjectId ASC, Id DESC)
    INCLUDE (Title, FilePath);
END
GO

-- 4. AdmissionRequests: Status filtering, phone deduplication & chronological pagination
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_AdmissionRequests_Status_SubmittedAt'
      AND object_id = OBJECT_ID('dbo.AdmissionRequests')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_AdmissionRequests_Status_SubmittedAt
    ON dbo.AdmissionRequests (Status ASC, SubmittedAt DESC)
    INCLUDE (RequestCode, FullName, Phone, NormalizedPhone, Church, Diocese);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_AdmissionRequests_NormalizedPhone'
      AND object_id = OBJECT_ID('dbo.AdmissionRequests')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_AdmissionRequests_NormalizedPhone
    ON dbo.AdmissionRequests (NormalizedPhone ASC, Status ASC);
END
GO

-- 5. CMS Tables: Stage / PageKey / DisplayOrder covering indexes
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_CmsSections_PageKey_Stage_Order'
      AND object_id = OBJECT_ID('dbo.CmsSections')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_CmsSections_PageKey_Stage_Order
    ON dbo.CmsSections (PageKey ASC, Stage ASC, IsEnabled ASC, DisplayOrder ASC);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_CmsTeachers_Stage_Order'
      AND object_id = OBJECT_ID('dbo.CmsTeachers')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_CmsTeachers_Stage_Order
    ON dbo.CmsTeachers (Stage ASC, IsVisible ASC, DisplayOrder ASC)
    INCLUDE (Name, AcademicTitle, ImageUrl, ThumbUrl);
END
GO

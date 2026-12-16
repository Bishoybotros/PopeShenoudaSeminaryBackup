-- Idempotent SQL Server migration for:
-- 1) Student Academic Status & Graduation fields on dbo.Users
-- 2) Student Admission Application Profiles & Documents (dbo.StudentAdmissionProfiles)
-- 3) Student Status & Graduation/Restoration Audit Trail (dbo.StudentStatusAuditLogs)
-- Preserves all existing Users, Grades, Subjects, StudentSubjectGrades, and AdmissionRequests records.

SET XACT_ABORT ON;

IF COL_LENGTH('dbo.Users', 'AcademicStatus') IS NULL
BEGIN
    ALTER TABLE dbo.Users
    ADD AcademicStatus NVARCHAR(20) NOT NULL CONSTRAINT DF_Users_AcademicStatus DEFAULT (N'Active');
END;

IF COL_LENGTH('dbo.Users', 'GraduationDate') IS NULL
BEGIN
    ALTER TABLE dbo.Users
    ADD GraduationDate NVARCHAR(20) NULL;
END;

IF COL_LENGTH('dbo.Users', 'GraduationYear') IS NULL
BEGIN
    ALTER TABLE dbo.Users
    ADD GraduationYear INT NULL;
END;

IF COL_LENGTH('dbo.Users', 'GraduationNotes') IS NULL
BEGIN
    ALTER TABLE dbo.Users
    ADD GraduationNotes NVARCHAR(MAX) NULL;
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = 'CK_Users_AcademicStatus'
      AND parent_object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    ALTER TABLE dbo.Users
    ADD CONSTRAINT CK_Users_AcademicStatus CHECK (AcademicStatus IN (N'Active', N'Graduate', N'Withdrawn'));
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_RoleId_AcademicStatus_GradeId'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_RoleId_AcademicStatus_GradeId
    ON dbo.Users (RoleId, AcademicStatus, GradeId)
    INCLUDE (Code, FullName, NationalId, Email, GraduationDate, GraduationYear);
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_NationalId'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_NationalId
    ON dbo.Users (NationalId);
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_Users_GraduationYear'
      AND object_id = OBJECT_ID('dbo.Users')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Users_GraduationYear
    ON dbo.Users (GraduationYear, AcademicStatus)
    WHERE AcademicStatus = N'Graduate';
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
            FOREIGN KEY (StudentId) REFERENCES dbo.Users(Id) ON DELETE CASCADE,
        CONSTRAINT CK_StudentAdmissionProfiles_Status
            CHECK (AdmissionStatus IN (N'Pending', N'Accepted', N'Rejected'))
    );
END;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentAdmissionProfiles_ApplicationNumber'
      AND object_id = OBJECT_ID('dbo.StudentAdmissionProfiles')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentAdmissionProfiles_ApplicationNumber
    ON dbo.StudentAdmissionProfiles (ApplicationNumber)
    WHERE ApplicationNumber IS NOT NULL;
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

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudentStatusAuditLogs_StudentId_ChangedAt'
      AND object_id = OBJECT_ID('dbo.StudentStatusAuditLogs')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_StudentStatusAuditLogs_StudentId_ChangedAt
    ON dbo.StudentStatusAuditLogs (StudentId, ChangedAtUtc DESC);
END;

-- Idempotent SQL Server migration for Admission Requests (طلبات الالتحاق) and Decision History
-- Stores applicant personal, educational, and church info, private document metadata, and status history.

SET XACT_ABORT ON;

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

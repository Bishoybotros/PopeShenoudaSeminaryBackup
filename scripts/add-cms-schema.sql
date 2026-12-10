-- Idempotent Website Setup & CMS Schema Migration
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

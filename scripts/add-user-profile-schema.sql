-- Idempotent SQL Server migration for User Profile Picture support on dbo.Users
-- Preserves all existing user accounts, roles, passwords, and profile data.

SET XACT_ABORT ON;

IF COL_LENGTH('dbo.Users', 'ProfilePicture') IS NULL
BEGIN
    ALTER TABLE dbo.Users
    ADD ProfilePicture NVARCHAR(500) NULL;
END;

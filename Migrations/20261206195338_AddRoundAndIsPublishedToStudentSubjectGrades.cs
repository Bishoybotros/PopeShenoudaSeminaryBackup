using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PopeShenoudaSeminary.Migrations
{
    /// <inheritdoc />
    public partial class AddRoundAndIsPublishedToStudentSubjectGrades : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_StudentSubjectGrades_StudentId",
                table: "StudentSubjectGrades");

            migrationBuilder.AddColumn<bool>(
                name: "IsPublished",
                table: "StudentSubjectGrades",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<int>(
                name: "Round",
                table: "StudentSubjectGrades",
                type: "int",
                nullable: false,
                defaultValue: 0);

            // Backfill all existing records as Round 1 and IsPublished = true
            // (do not rely solely on column defaults)
            migrationBuilder.Sql(
                "UPDATE StudentSubjectGrades SET Round = 1, IsPublished = 1 WHERE Round <> 1 OR IsPublished <> 1;");

            migrationBuilder.CreateIndex(
                name: "IX_StudentSubjectGrades_StudentId_SubjectId_GradeId_Year_Round",
                table: "StudentSubjectGrades",
                columns: new[] { "StudentId", "SubjectId", "GradeId", "Year", "Round" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_StudentSubjectGrades_StudentId_SubjectId_GradeId_Year_Round",
                table: "StudentSubjectGrades");

            migrationBuilder.DropColumn(
                name: "IsPublished",
                table: "StudentSubjectGrades");

            migrationBuilder.DropColumn(
                name: "Round",
                table: "StudentSubjectGrades");

            migrationBuilder.CreateIndex(
                name: "IX_StudentSubjectGrades_StudentId",
                table: "StudentSubjectGrades",
                column: "StudentId");
        }
    }
}

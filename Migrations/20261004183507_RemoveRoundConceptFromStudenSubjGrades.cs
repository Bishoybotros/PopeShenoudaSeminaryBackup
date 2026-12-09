using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PopeShenoudaSeminary.Migrations
{
    /// <inheritdoc />
    public partial class RemoveRoundConceptFromStudenSubjGrades : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "Round",
                table: "StudentSubjectGrades");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "Round",
                table: "StudentSubjectGrades",
                type: "int",
                nullable: false,
                defaultValue: 0);
        }
    }
}

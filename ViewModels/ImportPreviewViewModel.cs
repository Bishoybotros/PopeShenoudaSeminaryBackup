using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;

namespace PopeShenoudaSeminary.ViewModels
{
    public class ImportPreviewViewModel
    {
        [Required]
        public int Round { get; set; }

        [Required]
        public int Year { get; set; }

        public List<ImportRowViewModel> ValidRows { get; set; } = new();
        public List<ImportErrorViewModel> Errors { get; set; } = new();

        public int ImportedCount => ValidRows.Count;
        public int ErrorCount => Errors.Count;
        public bool HasConflicts => Errors.Any(e => e.IsConflict);
        public bool CanImport => !HasConflicts && ValidRows.Any();
    }

    public class ImportRowViewModel
    {
        public int Row { get; set; }
        public string StudentCode { get; set; } = "";
        public string StudentName { get; set; } = "";
        public string SubjectName { get; set; } = "";
        public double Score { get; set; }
        public int StudentId { get; set; }
        public int SubjectId { get; set; }
        public int GradeId { get; set; }
    }

    public class ImportErrorViewModel
    {
        public int Row { get; set; }
        public string Message { get; set; } = "";
        public bool IsConflict { get; set; }
    }
}

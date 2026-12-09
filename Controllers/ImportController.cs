using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using OfficeOpenXml;
using PopeShenoudaSeminary.Authorization;
using PopeShenoudaSeminary.Data;
using PopeShenoudaSeminary.Models;
using PopeShenoudaSeminary.ViewModels;
using System.Text;
using System.Text.Json;

namespace PopeShenoudaSeminary.Controllers
{
    [AuthorizeRoles("Admin")]
    public class ImportController : Controller
    {
        private readonly AppDbContext _context;

        public ImportController(AppDbContext context)
        {
            _context = context;
        }

        [HttpGet]
        public IActionResult Index()
        {
            return View();
        }

        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> ImportGrades(IFormFile file, int round, int year)
        {
            try
            {
                // ==========================================
                // Validate File
                // ==========================================

            if (file == null || file.Length == 0)
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = "لم يتم اختيار ملف.";

                return RedirectToAction("Index");
            }

            if (!Path.GetExtension(file.FileName)
                .Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] =
                    "يرجى رفع ملف Excel بصيغة .xlsx";

                return RedirectToAction("Index");
            }

            if (round != 1 && round != 2)
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = "يجب تحديد الدور (1 للأول أو 2 للثاني).";
                return RedirectToAction("Index");
            }

            ExcelPackage.License.SetNonCommercialOrganization(
                "Pope Shenouda Seminary");

            var preview = new ImportPreviewViewModel { Round = round, Year = year };
            var seenKeys = new HashSet<string>();

                // ==========================================
                // Open Excel
                // ==========================================

                using (var package = new ExcelPackage(file.OpenReadStream()))
                {
                    var sheet = package.Workbook.Worksheets.FirstOrDefault();

                    if (sheet == null || sheet.Dimension == null)
                    {
                        TempData["AlertType"] = "error";
                        TempData["AlertMessage"] =
                            "الملف لا يحتوي على بيانات.";

                        return RedirectToAction("Index");
                    }

                    // ==========================================
                    // Excel Columns
                    //
                    // Column 1 = Student Code
                    // Column 2 = Subject Name
                    // Column 3 = Score
                    // ==========================================

                    for (int row = 2; row <= sheet.Dimension.Rows; row++)
                    {
                        var studentCodeText =
                            sheet.Cells[row, 1].Text.Trim();

                        var subjectName =
                            sheet.Cells[row, 2].Text.Trim();

                        var scoreText =
                            sheet.Cells[row, 3].Text.Trim();

                        // Skip completely empty rows
                        if (string.IsNullOrWhiteSpace(studentCodeText) &&
                            string.IsNullOrWhiteSpace(subjectName) &&
                            string.IsNullOrWhiteSpace(scoreText))
                        {
                            continue;
                        }

                        // ==========================================
                        // Validate Student Code
                        // ==========================================
                        var studentCode = studentCodeText;
                        if (string.IsNullOrWhiteSpace(studentCode))
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: كود الطالب فارغ.",
                                IsConflict = false
                            });

                            continue;
                        }

                        // ==========================================
                        // Validate Subject Name
                        // ==========================================

                        if (string.IsNullOrWhiteSpace(subjectName))
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: اسم المادة فارغ.",
                                IsConflict = false
                            });

                            continue;
                        }

                        // ==========================================
                        // Validate Score
                        // ==========================================

                        double score;

                        if (!double.TryParse(scoreText, out score))
                        {
                            // Any text value such as "غياب" will be treated as 0
                            score = 0;
                        }

                        // ==========================================
                        // Find Student By Code
                        // ==========================================

                        var student = await _context.Users
                            .FirstOrDefaultAsync(x =>
                                x.Code == studentCode);

                        if (student == null)
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: الطالب بالكود ({studentCode}) غير موجود.",
                                IsConflict = false
                            });

                            continue;
                        }

                        // ==========================================
                        // Validate Student Grade
                        // ==========================================

                        if (student.GradeId <= 0)
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: الطالب ({student.FullName}) ليس له GradeId.",
                                IsConflict = false
                            });

                            continue;
                        }

                        // ==========================================
                        // Find Subject
                        //
                        // Subject is identified by:
                        //
                        // Subject.Name
                        // +
                        // Student.GradeId
                        // ==========================================

                        var subject = await _context.Subjects
                            .FirstOrDefaultAsync(x =>
                                x.GradeId == student.GradeId &&
                                x.Name.Trim() == subjectName);

                        if (subject == null)
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: المادة ({subjectName}) غير موجودة للصف رقم ({student.GradeId}).",
                                IsConflict = false
                            });

                            continue;
                        }

                        // ==========================================
                        // Validate Score
                        // ==========================================

                        if (score > subject.MaxScore)
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: درجة مادة ({subject.Name}) يجب أن تكون أقل من أو تساوي {subject.MaxScore}.",
                                IsConflict = false
                            });

                            continue;
                        }

                        // ==========================================
                        // Duplicate detection: student/subject/year/round
                        // ==========================================

                        var dupKey = $"{student.Id}|{subject.Id}|{student.GradeId}|{year}|{round}";

                        // Duplicate within the uploaded Excel file
                        if (seenKeys.Contains(dupKey))
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: تكرار مكرر داخل الملف للطالب ({student.FullName}) - المادة ({subject.Name}) - السنة ({year}) - الدور ({round}).",
                                IsConflict = true
                            });

                            continue;
                        }

                        // Duplicate against existing database (same student/subject/grade/year/round)
                        var existing = await _context.StudentSubjectGrades
                            .FirstOrDefaultAsync(x =>
                                x.StudentId == student.Id &&
                                x.SubjectId == subject.Id &&
                                x.GradeId == student.GradeId &&
                                x.Year == year &&
                                x.Round == round);

                        if (existing != null)
                        {
                            preview.Errors.Add(new ImportErrorViewModel
                            {
                                Row = row,
                                Message = $"الصف {row}: يوجد سجل قائم للطالب ({student.FullName}) - المادة ({subject.Name}) - السنة ({year}) - الدور ({round}). البيانات القائمة محفوظة ولن تُ overriden.",
                                IsConflict = true
                            });

                            continue;
                        }

                        seenKeys.Add(dupKey);

                        preview.ValidRows.Add(new ImportRowViewModel
                        {
                            Row = row,
                            StudentCode = studentCode,
                            StudentName = student.FullName,
                            SubjectName = subject.Name,
                            Score = score,
                            StudentId = student.Id,
                            SubjectId = subject.Id,
                            GradeId = student.GradeId.Value
                        });
                    }

                // Serialize preview to TempData for the confirmation step
                TempData["ImportPreview"] = JsonSerializer.Serialize(preview);

                if (preview.Errors.Any())
                {
                    var sb = new StringBuilder();
                    sb.AppendLine($"تم التعرف على {preview.ValidRows.Count} سجل صالح.<br>");
                    sb.AppendLine($"تم العثور على {preview.Errors.Count} خطأ/تضارب.<br><br>");
                    sb.AppendLine("<strong>الأخطاء والتضادات:</strong><br>");
                    foreach (var err in preview.Errors)
                    {
                        sb.AppendLine($"• الصف {err.Row}: {err.Message}<br>");
                    }
                    TempData["AlertType"] = "error";
                    TempData["AlertMessage"] = sb.ToString();
                }

                return View("Preview", preview);
            }
            }
            catch (Exception ex)
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = $"حدث خطأ أثناء استيراد الملف: {ex.Message}";
                return RedirectToAction("Index");
            }
        }

        // ==========================================
        // Step 2: Preview page (GET) — shows valid rows + conflicts
        // ==========================================
        [HttpGet]
        public IActionResult Preview()
        {
            var json = TempData["ImportPreview"] as string;
            if (string.IsNullOrEmpty(json))
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = "لا توجد بيانات استيراد للمراجعة.";
                return RedirectToAction("Index");
            }

            var preview = JsonSerializer.Deserialize<ImportPreviewViewModel>(json);
            if (preview == null)
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = "فشل في قراءة بيانات المعاينة.";
                return RedirectToAction("Index");
            }

            return View(preview);
        }

        // ==========================================
        // Step 3: Confirm and persist (POST)
        // ==========================================
        [HttpPost]
        [ValidateAntiForgeryToken]
        public async Task<IActionResult> ConfirmImport()
        {
            var json = TempData["ImportPreview"] as string;
            if (string.IsNullOrEmpty(json))
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = "لا توجد بيانات استيراد للتأكيد.";
                return RedirectToAction("Index");
            }

            var preview = JsonSerializer.Deserialize<ImportPreviewViewModel>(json);
            if (preview == null || !preview.CanImport)
            {
                TempData["AlertType"] = "error";
                TempData["AlertMessage"] = "لا يمكن الاستيراد بسبب وجود تضادات أو عدم وجود سجلات صالحة.";
                return RedirectToAction("Index");
            }

            int importedCount = 0;

            foreach (var row in preview.ValidRows)
            {
                // Round 1 -> IsPublished = true; Round 2 -> IsPublished = false
                bool isPublished = preview.Round == 1;

                _context.StudentSubjectGrades.Add(new StudentSubjectGrade
                {
                    StudentId = row.StudentId,
                    SubjectId = row.SubjectId,
                    GradeId = row.GradeId,
                    Score = row.Score,
                    Year = preview.Year,
                    Round = preview.Round,
                    IsPublished = isPublished
                });

                importedCount++;
            }

            await _context.SaveChangesAsync();

            TempData["AlertType"] = "success";
            TempData["AlertMessage"] = $"تم استيراد {importedCount} درجة بنجاح للدور {preview.Round}، السنة {preview.Year}.";

            return RedirectToAction("AllStudentsGrades", "Admin");
        }
    }
}


using Microsoft.EntityFrameworkCore;
using PopeShenoudaSeminary.Models;
using System.Data;
using System.Diagnostics;

namespace PopeShenoudaSeminary.Data
{
    public class AppDbContext : DbContext
    {
        public AppDbContext(DbContextOptions<AppDbContext> options)
            : base(options)
        {
        }

        public DbSet<User> Users { get; set; }
        public DbSet<Role> Roles { get; set; }
        public DbSet<Grade> Grades { get; set; }
        public DbSet<StudentGrade> StudentGrades { get; set; }
        public DbSet<Subject> Subjects { get; set; }
        public DbSet<StudentSubjectGrade> StudentSubjectGrades { get; set; }
        public DbSet<Book> Books { get; set; }
        public DbSet<Schedule> Schedules { get; set; }

       

        protected override void OnModelCreating(ModelBuilder modelBuilder)
        {
            base.OnModelCreating(modelBuilder);

            modelBuilder.Entity<User>()
                .HasOne(u => u.Role)
                .WithMany(r => r.Users)
                .HasForeignKey(u => u.RoleId);

            modelBuilder.Entity<StudentGrade>()
                .HasOne(sg => sg.Student)
                .WithMany(u => u.StudentGrades)
                .HasForeignKey(sg => sg.StudentId)
                .OnDelete(DeleteBehavior.NoAction); // Recommended to prevent User cascade issues

            // --- Fixed: Books ---
            modelBuilder.Entity<Book>()
                .HasOne(b => b.Grade)
                .WithMany()
                .HasForeignKey(b => b.GradeId)
                .OnDelete(DeleteBehavior.NoAction);

            // --- Fixed: Schedules ---
            modelBuilder.Entity<Schedule>()
                .HasOne(s => s.Grade)
                .WithMany()
                .HasForeignKey(s => s.GradeId)
                .OnDelete(DeleteBehavior.NoAction);

            // --- Fixed: StudentSubjectGrades ---
            modelBuilder.Entity<StudentSubjectGrade>()
                .HasOne(ssg => ssg.Grade)
                .WithMany()
                .HasForeignKey(ssg => ssg.GradeId)
                .OnDelete(DeleteBehavior.NoAction);

            modelBuilder.Entity<StudentSubjectGrade>()
                .HasOne(ssg => ssg.Student)
                .WithMany()
                .HasForeignKey(ssg => ssg.StudentId)
                .OnDelete(DeleteBehavior.NoAction);

            modelBuilder.Entity<StudentSubjectGrade>()
                .HasOne(ssg => ssg.Subject)
                .WithMany()
                .HasForeignKey(ssg => ssg.SubjectId)
                .OnDelete(DeleteBehavior.NoAction);

            // Prevent duplicate grade for the same student,
            // subject, grade year and exam round
            modelBuilder.Entity<StudentSubjectGrade>()
                .HasIndex(x => new
                {
                    x.StudentId,
                    x.SubjectId,
                    x.GradeId,
                    x.Year,
                    x.Round
                })
                .IsUnique();
        }



    }
}
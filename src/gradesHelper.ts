export interface GradeRecordLike {
  id: number;
  studentId: number;
  subjectId: number;
  gradeId: number;
  score: number;
  round: number;
  year: number;
  isPublished: boolean;
  subject?: {
    id: number;
    name: string;
    maxScore: number;
    minScore: number;
    gradeId: number;
  } | null;
}

export interface GradeClassification {
  maxScore: number;
  minScore: number;
  percentage: number;
  roundedPercentage: number;
  progressWidth: number;
  isPassed: boolean;
  barColor: string;
  pillClass: string;
  label: string;
}

export function classifySecondRoundResult(
  score: number,
  minScore = 50,
  maxScore = 100
): GradeClassification {
  const safeMax = maxScore > 0 ? maxScore : 100;
  const safeMin = minScore >= 0 ? minScore : 50;
  const percentage = (score / safeMax) * 100;
  const roundedPercentage = Math.round(percentage * 10) / 10;
  const progressWidth = Math.min(Math.max(percentage, 0), 100);
  const isPassed = score >= safeMin;

  if (!isPassed) {
    return {
      maxScore: safeMax,
      minScore: safeMin,
      percentage,
      roundedPercentage,
      progressWidth,
      isPassed: false,
      barColor: '#dc2626',
      pillClass: 'score-fail',
      label: 'دور ثانٍ / راسب',
    };
  }

  if (percentage >= 85) {
    return {
      maxScore: safeMax,
      minScore: safeMin,
      percentage,
      roundedPercentage,
      progressWidth,
      isPassed: true,
      barColor: '#16803c',
      pillClass: 'score-excellent',
      label: 'ممتاز',
    };
  }

  if (percentage >= 75) {
    return {
      maxScore: safeMax,
      minScore: safeMin,
      percentage,
      roundedPercentage,
      progressWidth,
      isPassed: true,
      barColor: '#2563eb',
      pillClass: 'score-good',
      label: 'جيد جداً',
    };
  }

  if (percentage >= 60) {
    return {
      maxScore: safeMax,
      minScore: safeMin,
      percentage,
      roundedPercentage,
      progressWidth,
      isPassed: true,
      barColor: '#b8933a',
      pillClass: 'score-average',
      label: 'جيد',
    };
  }

  return {
    maxScore: safeMax,
    minScore: safeMin,
    percentage,
    roundedPercentage,
    progressWidth,
    isPassed: true,
    barColor: '#92400e',
    pillClass: 'score-pass',
    label: 'مقبول',
  };
}

export function splitStudentGradesByRound<T extends GradeRecordLike>(allGrades: T[]): {
  firstRoundGrades: T[];
  publishedSecondRoundGrades: T[];
  allPublishedGrades: T[];
} {
  const firstRoundGrades = allGrades.filter((g) => g.round === 1 && g.isPublished);
  const publishedSecondRoundGrades = allGrades.filter((g) => g.round === 2 && g.isPublished);
  const allPublishedGrades = allGrades.filter((g) => g.isPublished);
  return { firstRoundGrades, publishedSecondRoundGrades, allPublishedGrades };
}

export function computeFirstRoundDashboardStats<T extends GradeRecordLike>(allGrades: T[]): {
  firstRoundGrades: T[];
  passedCount: number;
  failedCount: number;
  avgScore: number | string;
  generalAvgPercent: string;
} {
  const firstRoundGrades = allGrades.filter((g) => g.round === 1 && g.isPublished);
  const passedCount = firstRoundGrades.filter(
    (g) => g.score >= (g.subject?.minScore ?? 50)
  ).length;
  const failedCount = firstRoundGrades.filter(
    (g) => g.score < (g.subject?.minScore ?? 50)
  ).length;

  const avgScore =
    firstRoundGrades.length > 0
      ? Math.round(
          (firstRoundGrades.reduce((s, g) => s + g.score, 0) / firstRoundGrades.length) * 10
        ) / 10
      : '—';

  const generalAvgPercent =
    firstRoundGrades.length > 0
      ? Math.round(
          (firstRoundGrades.reduce(
            (acc, g) => acc + (g.score / (g.subject?.maxScore || 100)) * 100,
            0
          ) /
            firstRoundGrades.length) *
            10
        ) /
          10 +
        '%'
      : '—';

  return {
    firstRoundGrades,
    passedCount,
    failedCount,
    avgScore,
    generalAvgPercent,
  };
}

export interface OverallAcademicStatus<T extends GradeRecordLike> {
  totalSubjectsCount: number;
  passedSubjectsCount: number;
  failedSubjectsCount: number;
  overallAvgScore: number | string;
  overallAvgPercent: string;
  finalSubjectResults: T[];
  hasPublishedSecondRound: boolean;
  promotedBySecondRoundCount: number;
  stillFailedInSecondRoundCount: number;
}

function isMoreRecentAttempt(candidate: GradeRecordLike, current: GradeRecordLike): boolean {
  if (candidate.year !== current.year) {
    return candidate.year > current.year;
  }
  if (candidate.round !== current.round) {
    return candidate.round > current.round;
  }
  return candidate.id > current.id;
}

/**
 * Computes a student's overall academic status directly from grade records:
 * - Scopes to studentId, gradeId (when 1..4), and explicit academic year (when provided).
 * - Excludes unpublished results by default so unpublished Second Round results never count as final passes.
 * - Counts distinct subjects (never double-counting subjects that have both Round 1 and Round 2).
 * - Resolves each distinct subject using the latest valid published result (Round 2 overrides Round 1 in same/later year).
 */
export function computeOverallAcademicStatus<T extends GradeRecordLike>(
  allGrades: T[],
  options: {
    studentId?: number;
    gradeId?: number | null;
    year?: number | null;
    includeUnpublished?: boolean;
  } = {}
): OverallAcademicStatus<T> {
  let scoped = allGrades;

  if (options.studentId !== undefined) {
    scoped = scoped.filter((g) => g.studentId === options.studentId);
  }
  if (
    options.gradeId !== undefined &&
    options.gradeId !== null &&
    options.gradeId >= 1 &&
    options.gradeId <= 4
  ) {
    scoped = scoped.filter((g) => g.gradeId === options.gradeId);
  }
  if (options.year !== undefined && options.year !== null) {
    scoped = scoped.filter((g) => g.year === options.year);
  }

  const validRecords = options.includeUnpublished
    ? scoped
    : scoped.filter((g) => g.isPublished);

  const firstRoundBySubject = new Map<number, T>();
  const latestBySubject = new Map<number, T>();

  for (const rec of validRecords) {
    if (rec.round === 1) {
      const prevR1 = firstRoundBySubject.get(rec.subjectId);
      if (!prevR1 || isMoreRecentAttempt(rec, prevR1)) {
        firstRoundBySubject.set(rec.subjectId, rec);
      }
    }
    const prev = latestBySubject.get(rec.subjectId);
    if (!prev || isMoreRecentAttempt(rec, prev)) {
      latestBySubject.set(rec.subjectId, rec);
    }
  }

  const finalSubjectResults = Array.from(latestBySubject.values());
  const totalSubjectsCount = finalSubjectResults.length;

  let passedSubjectsCount = 0;
  let failedSubjectsCount = 0;
  let scoreSum = 0;
  let pctSum = 0;
  let hasPublishedSecondRound = false;
  let promotedBySecondRoundCount = 0;
  let stillFailedInSecondRoundCount = 0;

  for (const finalRec of finalSubjectResults) {
    const minScore = finalRec.subject?.minScore ?? 50;
    const maxScore = finalRec.subject?.maxScore && finalRec.subject.maxScore > 0 ? finalRec.subject.maxScore : 100;
    const isPassed = finalRec.score >= minScore;

    if (isPassed) {
      passedSubjectsCount++;
    } else {
      failedSubjectsCount++;
    }

    scoreSum += finalRec.score;
    pctSum += (finalRec.score / maxScore) * 100;

    if (finalRec.round === 2) {
      hasPublishedSecondRound = true;
      const r1 = firstRoundBySubject.get(finalRec.subjectId);
      const r1Failed = r1 ? r1.score < (r1.subject?.minScore ?? minScore) : false;
      if (r1Failed && isPassed) {
        promotedBySecondRoundCount++;
      } else if (r1Failed && !isPassed) {
        stillFailedInSecondRoundCount++;
      }
    }
  }

  const overallAvgScore =
    totalSubjectsCount > 0
      ? Math.round((scoreSum / totalSubjectsCount) * 10) / 10
      : '—';

  const overallAvgPercent =
    totalSubjectsCount > 0
      ? Math.round((pctSum / totalSubjectsCount) * 10) / 10 + '%'
      : '—';

  return {
    totalSubjectsCount,
    passedSubjectsCount,
    failedSubjectsCount,
    overallAvgScore,
    overallAvgPercent,
    finalSubjectResults,
    hasPublishedSecondRound,
    promotedBySecondRoundCount,
    stillFailedInSecondRoundCount,
  };
}

export interface StudentAcademicSummaryRow {
  studentId: number;
  studentCode: string;
  studentName: string;
  studentProfilePicture: string | null;
  gradeId: number;
  gradeName: string;
  year: number;
  yearLabel: string;
  totalSubjectsCount: number;
  passedSubjectsCount: number;
  failedSubjectsCount: number;
  overallAvgPercent: string;
  pendingRoundTwoCount: number;
  promotedBySecondRoundCount: number;
}

const ARABIC_DIGITS_MAP: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

function normalizeDigits(val: string): string {
  return val.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGITS_MAP[ch] ?? ch);
}

export const DEFAULT_LEGACY_ACADEMIC_YEAR = 2025;

/**
 * Formats an integer starting academic year into its display label:
 * e.g., 2025 -> "2025/2026", 2026 -> "2026/2027".
 * Legacy Year = 0 records belong to 2025/2026 per confirmed business rules.
 */
export function formatAcademicYearLabel(year: number | null | undefined): string {
  if (year === null || year === undefined) return '—';
  const y = Number(year);
  if (!Number.isFinite(y)) return '—';
  if (y === 0) return `${DEFAULT_LEGACY_ACADEMIC_YEAR}/${DEFAULT_LEGACY_ACADEMIC_YEAR + 1}`;
  if (Number.isInteger(y) && y >= 1900 && y <= 9998) {
    return `${y}/${y + 1}`;
  }
  return String(y);
}

export interface StudentAcademicYearSummary {
  year: number;
  label: string;
  gradeIds: number[];
  gradeNames: string[];
  historicalLevelLabel: string;
  hasMissingGradeId: boolean;
  recordCount: number;
}

const DEFAULT_GRADE_NAMES: Record<number, string> = {
  1: 'الأولى',
  2: 'الثانية',
  3: 'الثالثة',
  4: 'الرابعة',
  5: 'خريج',
};

/**
 * Derives distinct academic years and historical academic levels strictly from
 * actual grade records (never from User.GradeId).
 */
export function buildStudentYearHistory<
  T extends GradeRecordLike & { grade?: { id?: number; name?: string } | null }
>(
  allGrades: T[],
  options: { includeUnpublished?: boolean } = {}
): StudentAcademicYearSummary[] {
  const source = options.includeUnpublished
    ? allGrades
    : allGrades.filter((g) => g.isPublished);

  const byYear = new Map<number, T[]>();
  for (const g of source) {
    const normalizedYear =
      Number.isInteger(g.year) && g.year > 0 ? g.year : DEFAULT_LEGACY_ACADEMIC_YEAR;
    const arr = byYear.get(normalizedYear);
    if (arr) arr.push(g);
    else byYear.set(normalizedYear, [g]);
  }

  return Array.from(byYear.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([year, recs]) => {
      const gradeIdSet = new Set<number>();
      const gradeNameSet = new Set<string>();
      let hasMissingGradeId = false;

      for (const r of recs) {
        if (!Number.isInteger(r.gradeId) || r.gradeId <= 0) {
          hasMissingGradeId = true;
          continue;
        }
        gradeIdSet.add(r.gradeId);
        const name = r.grade?.name || DEFAULT_GRADE_NAMES[r.gradeId] || `الفرقة ${r.gradeId}`;
        gradeNameSet.add(name);
      }

      const gradeIds = Array.from(gradeIdSet).sort((a, b) => a - b);
      const gradeNames = Array.from(gradeNameSet);
      const historicalLevelLabel =
        gradeNames.length > 0
          ? gradeNames.join(' / ')
          : 'غير محددة (بيانات تاريخية ناقصة)';

      return {
        year,
        label: formatAcademicYearLabel(year),
        gradeIds,
        gradeNames,
        historicalLevelLabel,
        hasMissingGradeId,
        recordCount: recs.length,
      };
    });
}

export function computeAllStudentsAcademicSummaries<
  T extends GradeRecordLike & {
    student?: { code?: string; fullName?: string; profilePicture?: string | null } | null;
    grade?: { name?: string } | null;
  }
>(allGrades: T[]): StudentAcademicSummaryRow[] {
  const buckets = new Map<string, T[]>();
  for (const g of allGrades) {
    const key = `${g.studentId}|${g.gradeId}|${g.year}`;
    const arr = buckets.get(key);
    if (arr) arr.push(g);
    else buckets.set(key, [g]);
  }

  const summaries: StudentAcademicSummaryRow[] = [];
  for (const group of buckets.values()) {
    const sample = group[0];
    if (!sample) continue;
    const status = computeOverallAcademicStatus(group, {
      studentId: sample.studentId,
      gradeId: sample.gradeId,
      year: sample.year,
    });
    const pendingRoundTwoCount = group.filter((g) => g.round === 2 && !g.isPublished).length;
    summaries.push({
      studentId: sample.studentId,
      studentCode: sample.student?.code || '',
      studentName: sample.student?.fullName || `طالب #${sample.studentId}`,
      studentProfilePicture: sample.student?.profilePicture ?? null,
      gradeId: sample.gradeId,
      gradeName: sample.grade?.name || DEFAULT_GRADE_NAMES[sample.gradeId] || `الفرقة ${sample.gradeId}`,
      year: sample.year,
      yearLabel: formatAcademicYearLabel(sample.year),
      totalSubjectsCount: status.totalSubjectsCount,
      passedSubjectsCount: status.passedSubjectsCount,
      failedSubjectsCount: status.failedSubjectsCount,
      overallAvgPercent: status.overallAvgPercent,
      pendingRoundTwoCount,
      promotedBySecondRoundCount: status.promotedBySecondRoundCount,
    });
  }

  return summaries.sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year;
    if (a.gradeId !== b.gradeId) return a.gradeId - b.gradeId;
    return a.studentName.localeCompare(b.studentName, 'ar');
  });
}

export function resolveExplicitAcademicYear(
  selectVal: unknown,
  customVal: unknown
): number | null {
  const sel = normalizeDigits(String(selectVal ?? '').trim());
  const custom = normalizeDigits(String(customVal ?? '').trim());

  let raw = sel;
  if (sel === '__custom__' || sel === '') {
    raw = custom;
  }

  if (raw === '') return null;

  // Support explicit "YYYY/YYYY+1" format (e.g. "2025/2026" => 2025)
  const rangeMatch = /^(\d{4})\s*\/\s*(\d{4})$/.exec(raw);
  if (rangeMatch) {
    const startYear = Number(rangeMatch[1]);
    const endYear = Number(rangeMatch[2]);
    if (endYear === startYear + 1 && startYear >= 1900 && startYear <= 9998) {
      return startYear;
    }
    return null;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 9999) {
    return null;
  }
  return parsed;
}

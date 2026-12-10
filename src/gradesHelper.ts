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

export function resolveExplicitAcademicYear(
  selectVal: unknown,
  customVal: unknown
): number | null {
  const sel = String(selectVal ?? '').trim();
  const custom = String(customVal ?? '').trim();

  let raw = sel;
  if (sel === '__custom__' || sel === '') {
    raw = custom;
  }

  if (raw === '') return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 9999) {
    return null;
  }
  return parsed;
}

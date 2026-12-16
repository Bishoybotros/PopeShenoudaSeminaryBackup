import { formatAcademicYearLabel } from './gradesHelper.js';

export type ExamRoundType = 1 | 2 | 3; // 1: First Round, 2: Second Round, 3: Retake / Carried-Over
export type PromotionDecisionType =
  | 'Promote'
  | 'PromoteWithCarryOver'
  | 'Remain'
  | 'EligibleForGraduation';

export interface StudentSubjectAttempt {
  id: number;
  studentId: number;
  subjectId: number;
  originalGradeId: number;
  academicYear: number;
  examRound: ExamRoundType;
  attemptNumber: number;
  score: number;
  maxScoreAtAttempt: number;
  minScoreAtAttempt: number;
  attemptDate: string;
  isPublished: boolean;
  sourceGradeRecordId?: number | null;
  createdByUserId?: number | null;
  createdByName: string;
  createdAt: string;
  updatedByUserId?: number | null;
  updatedByName?: string | null;
  updatedAt?: string | null;
}

export interface HydratedSubjectAttempt extends StudentSubjectAttempt {
  subjectName: string;
  originalGradeName: string;
  academicYearLabel: string;
  roundLabel: string;
  isPassed: boolean;
  percentage: number;
}

export interface AcademicPromotionHistory {
  id: number;
  studentId: number;
  studentCode?: string;
  studentName?: string;
  previousGradeId: number;
  previousGradeName?: string;
  newGradeId: number;
  newGradeName?: string;
  academicYear: number;
  academicYearLabel?: string;
  unresolvedSubjectsCount: number;
  passedSubjectsCount: number;
  carriedOverSubjectIds: number[];
  carriedOverSubjectsSummary: string;
  decision: PromotionDecisionType;
  decisionReason: string;
  decisionDate: string;
  confirmedByUserId: number | null;
  confirmedByName: string;
}

export interface SubjectCatalogInfo {
  id: number;
  name: string;
  maxScore: number;
  minScore: number;
  gradeId: number;
}

export interface SubjectResolutionStatus {
  subjectId: number;
  subjectName: string;
  originalGradeId: number;
  originalGradeName: string;
  originalAcademicYear: number;
  originalAcademicYearLabel: string;
  attemptsCount: number;
  publishedAttemptsCount: number;
  unpublishedAttemptsCount: number;
  latestPublishedAttempt: HydratedSubjectAttempt | null;
  latestRecordedAttempt: HydratedSubjectAttempt | null;
  hasAnyPublishedFailure: boolean;
  status: 'Passed' | 'Pending';
  isPassed: boolean;
  isCarriedOver: boolean;
  attempts: HydratedSubjectAttempt[];
}

export interface CarriedOverSubjectItem {
  subjectId: number;
  subjectName: string;
  originalGradeId: number;
  originalGradeName: string;
  originalAcademicYear: number;
  originalAcademicYearLabel: string;
  latestAttemptNumber: number;
  latestExamRound: ExamRoundType;
  latestExamRoundLabel: string;
  latestAcademicYear: number;
  latestAcademicYearLabel: string;
  latestScore: number;
  minPassingScore: number;
  maxScore: number;
  attemptsCount: number;
  status: 'Pending' | 'Passed';
  attempts: HydratedSubjectAttempt[];
}

export interface StudentPromotionEvaluation {
  studentId: number;
  studentCode: string;
  studentName: string;
  currentGradeId: number;
  currentGradeName: string;
  newGradeId: number;
  newGradeName: string;
  academicYear: number;
  academicYearLabel: string;
  totalEvaluatedSubjects: number;
  passedSubjectsCount: number;
  unresolvedSubjectsCount: number;
  carriedOverSubjects: CarriedOverSubjectItem[];
  unresolvedSubjects: SubjectResolutionStatus[];
  subjectStatuses: SubjectResolutionStatus[];
  decision: PromotionDecisionType;
  decisionLabel: string;
  decisionBadgeClass: string;
  decisionReason: string;
  eligibleForGraduation: boolean;
  alreadyFinalizedForYear: boolean;
  existingHistoryRecord: AcademicPromotionHistory | null;
  unpublishedAttemptsCountInYear: number;
}

export const LEVEL_NAMES: Record<number, string> = {
  1: 'الفرقة الأولى',
  2: 'الفرقة الثانية',
  3: 'الفرقة الثالثة',
  4: 'الفرقة الرابعة',
};

export function formatLevelName(gradeId: number | null | undefined): string {
  if (!gradeId || gradeId <= 0) return 'غير محددة';
  return LEVEL_NAMES[gradeId] ?? `الفرقة ${gradeId}`;
}

export function formatExamRoundLabel(round: number): string {
  if (round === 2) return 'الدور الثاني';
  if (round === 3) return 'إعادة / تخلف';
  return 'الدور الأول';
}

export function formatPromotionDecisionLabel(decision: PromotionDecisionType): {
  label: string;
  badgeClass: string;
} {
  switch (decision) {
    case 'Promote':
      return { label: 'ترقية للفرقة التالية', badgeClass: 'bg-success' };
    case 'PromoteWithCarryOver':
      return { label: 'ترقية مع مواد تخلف', badgeClass: 'bg-info text-dark' };
    case 'EligibleForGraduation':
      return { label: 'مؤهل للتخرج (الفرقة الرابعة)', badgeClass: 'bg-purple text-white' };
    case 'Remain':
    default:
      return { label: 'بقاء في نفس الفرقة', badgeClass: 'bg-danger' };
  }
}

function compareAttemptsAsc(a: StudentSubjectAttempt, b: StudentSubjectAttempt): number {
  if (a.academicYear !== b.academicYear) return a.academicYear - b.academicYear;
  if (a.examRound !== b.examRound) return a.examRound - b.examRound;
  if (a.attemptNumber !== b.attemptNumber) return a.attemptNumber - b.attemptNumber;
  return a.id - b.id;
}

export function hydrateAttempt(
  attempt: StudentSubjectAttempt,
  subjectsMap: Map<number, SubjectCatalogInfo>
): HydratedSubjectAttempt {
  const sub = subjectsMap.get(attempt.subjectId);
  const maxS = attempt.maxScoreAtAttempt > 0 ? attempt.maxScoreAtAttempt : sub?.maxScore ?? 100;
  const minS = attempt.minScoreAtAttempt >= 0 ? attempt.minScoreAtAttempt : sub?.minScore ?? 50;
  return {
    ...attempt,
    subjectName: sub?.name ?? `مادة #${attempt.subjectId}`,
    originalGradeName: formatLevelName(attempt.originalGradeId),
    academicYearLabel: formatAcademicYearLabel(attempt.academicYear),
    roundLabel: formatExamRoundLabel(attempt.examRound),
    isPassed: attempt.score >= minS,
    percentage: maxS > 0 ? Math.round((attempt.score / maxS) * 1000) / 10 : 0,
  };
}

/**
 * Evaluates every distinct subject in a student's attempt history.
 * - Counts distinct subjects (never failed attempt count).
 * - Never considers unpublished attempts for official resolution.
 * - Uses the latest officially published attempt per subject to determine Passed vs Pending.
 */
export function evaluateStudentSubjectStatuses(params: {
  studentId: number;
  currentGradeId?: number | null;
  attempts: StudentSubjectAttempt[];
  subjectsCatalog: SubjectCatalogInfo[];
  upToAcademicYear?: number | null;
}): {
  subjectStatuses: SubjectResolutionStatus[];
  carriedOverSubjects: CarriedOverSubjectItem[];
  unresolvedSubjects: SubjectResolutionStatus[];
  passedSubjectsCount: number;
  unresolvedSubjectsCount: number;
  unpublishedAttemptsCountInYear: number;
} {
  const subjectsMap = new Map<number, SubjectCatalogInfo>(
    params.subjectsCatalog.map((s) => [s.id, s])
  );

  const scopedAttempts = params.attempts.filter((a) => {
    if (a.studentId !== params.studentId) return false;
    if (
      params.upToAcademicYear !== undefined &&
      params.upToAcademicYear !== null &&
      a.academicYear > params.upToAcademicYear
    ) {
      return false;
    }
    return true;
  });

  const unpublishedAttemptsCountInYear = scopedAttempts.filter(
    (a) =>
      !a.isPublished &&
      (params.upToAcademicYear === undefined ||
        params.upToAcademicYear === null ||
        a.academicYear === params.upToAcademicYear)
  ).length;

  const bySubject = new Map<number, StudentSubjectAttempt[]>();
  for (const att of scopedAttempts) {
    const arr = bySubject.get(att.subjectId);
    if (arr) arr.push(att);
    else bySubject.set(att.subjectId, [att]);
  }

  const subjectStatuses: SubjectResolutionStatus[] = [];

  for (const [subjectId, rawList] of bySubject.entries()) {
    const sortedAsc = [...rawList].sort(compareAttemptsAsc);
    const hydratedAll = sortedAsc.map((a) => hydrateAttempt(a, subjectsMap));
    const publishedAsc = hydratedAll.filter((a) => a.isPublished);

    if (publishedAsc.length === 0) {
      // Unpublished-only subject must not affect official status or be treated as failed
      continue;
    }

    const earliest = publishedAsc[0];
    const latestPublished = publishedAsc[publishedAsc.length - 1];
    const latestRecorded = hydratedAll[hydratedAll.length - 1] ?? latestPublished;
    const sub = subjectsMap.get(subjectId);

    const originalGradeId =
      earliest.originalGradeId > 0 ? earliest.originalGradeId : sub?.gradeId ?? 1;
    const originalAcademicYear = earliest.academicYear;
    const hasAnyPublishedFailure = publishedAsc.some((a) => !a.isPassed);
    const isPassed = latestPublished.isPassed;

    // Carried-over applies to:
    // 1. Any currently unresolved (Pending) subject across previous or current years, OR
    // 2. Any subject previously failed/carried over from a lower level or earlier year/retake
    //    that is now resolved (Passed) via a published later attempt.
    const carriedOverFromPriorLevelOrYear =
      hasAnyPublishedFailure &&
      (latestPublished.examRound === 3 ||
        latestPublished.academicYear > originalAcademicYear ||
        (params.currentGradeId !== null &&
          params.currentGradeId !== undefined &&
          originalGradeId < params.currentGradeId));

    const isCarriedOver = !isPassed || carriedOverFromPriorLevelOrYear;

    subjectStatuses.push({
      subjectId,
      subjectName: sub?.name ?? latestPublished.subjectName,
      originalGradeId,
      originalGradeName: formatLevelName(originalGradeId),
      originalAcademicYear,
      originalAcademicYearLabel: formatAcademicYearLabel(originalAcademicYear),
      attemptsCount: publishedAsc.length,
      publishedAttemptsCount: publishedAsc.length,
      unpublishedAttemptsCount: hydratedAll.length - publishedAsc.length,
      latestPublishedAttempt: latestPublished,
      latestRecordedAttempt: latestRecorded,
      hasAnyPublishedFailure,
      status: isPassed ? 'Passed' : 'Pending',
      isPassed,
      isCarriedOver,
      attempts: hydratedAll,
    });
  }

  subjectStatuses.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'Pending' ? -1 : 1;
    if (a.originalGradeId !== b.originalGradeId) return a.originalGradeId - b.originalGradeId;
    return a.subjectName.localeCompare(b.subjectName, 'ar');
  });

  const unresolvedSubjects = subjectStatuses.filter((s) => s.status === 'Pending');
  const carriedOverSubjects: CarriedOverSubjectItem[] = subjectStatuses
    .filter((s) => s.isCarriedOver)
    .map((s) => {
      const latest = s.latestPublishedAttempt!;
      return {
        subjectId: s.subjectId,
        subjectName: s.subjectName,
        originalGradeId: s.originalGradeId,
        originalGradeName: s.originalGradeName,
        originalAcademicYear: s.originalAcademicYear,
        originalAcademicYearLabel: s.originalAcademicYearLabel,
        latestAttemptNumber: latest.attemptNumber,
        latestExamRound: latest.examRound,
        latestExamRoundLabel: latest.roundLabel,
        latestAcademicYear: latest.academicYear,
        latestAcademicYearLabel: latest.academicYearLabel,
        latestScore: latest.score,
        minPassingScore: latest.minScoreAtAttempt,
        maxScore: latest.maxScoreAtAttempt,
        attemptsCount: s.publishedAttemptsCount,
        status: s.status,
        attempts: s.attempts.filter((a) => a.isPublished),
      };
    });

  return {
    subjectStatuses,
    carriedOverSubjects,
    unresolvedSubjects,
    passedSubjectsCount: subjectStatuses.filter((s) => s.isPassed).length,
    unresolvedSubjectsCount: unresolvedSubjects.length,
    unpublishedAttemptsCountInYear,
  };
}

/**
 * Applies the official Pope Shenouda Seminary promotion policy:
 * - Levels 1, 2, 3: <= 3 distinct unresolved subjects -> Promote (with carry-over if 1..3), >= 4 -> Remain
 * - Level 4: Special graduation rule takes priority; must pass ALL subjects (0 unresolved) to be
 *   EligibleForGraduation; never promoted beyond Level 4 and never graduated under 3-subject threshold.
 */
export function evaluateStudentPromotion(params: {
  student: {
    id: number;
    code: string;
    fullName: string;
    gradeId: number | null;
    academicStatus?: string;
  };
  academicYear: number;
  attempts: StudentSubjectAttempt[];
  subjectsCatalog: SubjectCatalogInfo[];
  existingHistory?: AcademicPromotionHistory | null;
}): StudentPromotionEvaluation {
  const currentGradeId = params.student.gradeId && params.student.gradeId >= 1 && params.student.gradeId <= 4
    ? params.student.gradeId
    : 1;

  const evalRes = evaluateStudentSubjectStatuses({
    studentId: params.student.id,
    currentGradeId,
    attempts: params.attempts,
    subjectsCatalog: params.subjectsCatalog,
    upToAcademicYear: params.academicYear,
  });

  const unresolvedCount = evalRes.unresolvedSubjectsCount;
  const passedCount = evalRes.passedSubjectsCount;

  let newGradeId = currentGradeId;
  let decision: PromotionDecisionType = 'Remain';
  let decisionReason = '';
  let eligibleForGraduation = false;

  if (currentGradeId === 4) {
    // Special Rule: Academic Level 4 — never uses the 3-subject threshold
    const level4PassedCount = evalRes.subjectStatuses.filter(
      (s) => s.originalGradeId === 4 && s.isPassed
    ).length;

    if (unresolvedCount === 0 && level4PassedCount > 0) {
      newGradeId = 4; // Preserves Level 4 until Admin confirms graduation
      decision = 'EligibleForGraduation';
      eligibleForGraduation = true;
      decisionReason =
        'اجتياز جميع مقررات الفرقة الرابعة وكافة مواد التخلف من الفرق السابقة — مؤهل لاعتماد التخرج.';
    } else if (unresolvedCount > 0) {
      newGradeId = 4;
      decision = 'Remain';
      eligibleForGraduation = false;
      decisionReason =
        `البقاء في الفرقة الرابعة لوجود ${unresolvedCount} مادة غير مجتازة (يشترط اجتياز جميع المواد للتخرج ولا ينطبق حد الـ 3 مواد على الفرقة الرابعة).`;
    } else {
      newGradeId = 4;
      decision = 'Remain';
      eligibleForGraduation = false;
      decisionReason = 'لا توجد درجات منشورة مسجلة لمقررات الفرقة الرابعة بعد.';
    }
  } else {
    // Levels 1, 2, 3: <= 3 distinct unresolved subjects -> Promote
    const hasPublishedInYear = evalRes.subjectStatuses.some((s) =>
      s.attempts.some((a) => a.isPublished && a.academicYear === params.academicYear)
    );

    if (evalRes.subjectStatuses.length === 0 || !hasPublishedInYear) {
      newGradeId = currentGradeId;
      decision = 'Remain';
      decisionReason =
        'لا توجد نتائج منشورة مسجلة في هذا العام الدراسي بعد لتأهيل الطالب للترقية.';
    } else if (unresolvedCount === 0) {
      newGradeId = currentGradeId + 1;
      decision = 'Promote';
      decisionReason = `اجتياز جميع المواد بنجاح — ترقية إلى ${formatLevelName(newGradeId)}.`;
    } else if (unresolvedCount <= 3) {
      newGradeId = currentGradeId + 1;
      decision = 'PromoteWithCarryOver';
      decisionReason = `ترقية إلى ${formatLevelName(newGradeId)} مع ترحيل ${unresolvedCount} ${unresolvedCount === 1 ? 'مادة تخلف' : 'مواد تخلف'} (ضمن الحد الأقصى المسموح 3 مواد).`;
    } else {
      newGradeId = currentGradeId;
      decision = 'Remain';
      decisionReason = `البقاء في ${formatLevelName(currentGradeId)} لوجود ${unresolvedCount} مواد غير مجتازة (يتجاوز الحد الأقصى المسموح 3 مواد).`;
    }
  }

  const badge = formatPromotionDecisionLabel(decision);

  return {
    studentId: params.student.id,
    studentCode: params.student.code,
    studentName: params.student.fullName,
    currentGradeId,
    currentGradeName: formatLevelName(currentGradeId),
    newGradeId,
    newGradeName: formatLevelName(newGradeId),
    academicYear: params.academicYear,
    academicYearLabel: formatAcademicYearLabel(params.academicYear),
    totalEvaluatedSubjects: evalRes.subjectStatuses.length,
    passedSubjectsCount: passedCount,
    unresolvedSubjectsCount: unresolvedCount,
    carriedOverSubjects: evalRes.carriedOverSubjects,
    unresolvedSubjects: evalRes.unresolvedSubjects,
    subjectStatuses: evalRes.subjectStatuses,
    decision,
    decisionLabel: badge.label,
    decisionBadgeClass: badge.badgeClass,
    decisionReason,
    eligibleForGraduation,
    alreadyFinalizedForYear: Boolean(params.existingHistory),
    existingHistoryRecord: params.existingHistory ?? null,
    unpublishedAttemptsCountInYear: evalRes.unpublishedAttemptsCountInYear,
  };
}

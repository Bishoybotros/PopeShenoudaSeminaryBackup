export type SearchEntityType =
  | 'all'
  | 'students'
  | 'users'
  | 'teachers'
  | 'subjects'
  | 'books'
  | 'grades'
  | 'admissions';

export interface SearchSuggestionItem {
  id: string;
  entityType: Exclude<SearchEntityType, 'all'>;
  entityLabel: string;
  title: string;
  subtitle: string;
  meta: string;
  url: string;
  thumbUrl: string | null;
  score: number;
}

export interface UnifiedSearchItem {
  key: string;
  entityType: Exclude<SearchEntityType, 'all'>;
  entityLabel: string;
  title: string;
  subtitle: string;
  meta: string;
  badgeText: string;
  badgeClass: string;
  url: string;
  thumbUrl: string | null;
  relevanceScore: number;
}

const ARABIC_INDIC_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

export function normalizeDigits(input: string): string {
  return input.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_INDIC_MAP[ch] ?? ch);
}

/**
 * Normalizes Arabic & English text for consistent fuzzy/exact matching:
 * - Converts Arabic-Indic digits to ASCII 0-9
 * - Removes Arabic diacritics (tashkeel) and tatweel
 * - Normalizes Alef variants (أ إ آ ٱ -> ا)
 * - Normalizes Teh Marbuta (ة -> ه) and Alef Maksura (ى -> ي)
 * - Lowercases English and collapses whitespace
 */
export function normalizeSearchText(raw: unknown): string {
  const base = normalizeDigits(String(raw ?? ''))
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return base;
}

/**
 * Produces a parameterized-safe SQL expression wrapping a column name
 * with equivalent Arabic character normalizations for SQL Server predicates.
 */
export function sqlNormalizeExpr(columnSql: string): string {
  return (
    `LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(` +
    `CAST(${columnSql} AS NVARCHAR(400)), N'أ', N'ا'), N'إ', N'ا'), N'آ', N'ا'), N'ٱ', N'ا'), N'ة', N'ه'), N'ى', N'ي'), N'ـ', N''))`
  );
}

export function isNumericOrCodeLike(rawQuery: string): boolean {
  const norm = normalizeDigits(rawQuery).trim();
  return /^[0-9]+$/.test(norm) || /^[a-z0-9_-]{2,}$/i.test(norm);
}

export function shouldTriggerSuggest(rawQuery: string): boolean {
  const trimmed = String(rawQuery ?? '').trim();
  if (!trimmed) return false;
  if (/^[0-9٠-٩]+$/.test(trimmed)) return trimmed.length >= 1;
  return trimmed.length >= 2;
}

export function scoreSearchMatch(opts: {
  queryNorm: string;
  primaryText: string;
  secondaryTexts?: Array<string | null | undefined>;
  exactIdentifiers?: Array<string | null | undefined>;
  baseWeight?: number;
}): number {
  const q = opts.queryNorm;
  if (!q) return opts.baseWeight ?? 1;

  let score = 0;
  const primaryNorm = normalizeSearchText(opts.primaryText);
  const identifiers = (opts.exactIdentifiers ?? [])
    .map((x) => normalizeSearchText(x))
    .filter(Boolean);

  for (const ident of identifiers) {
    if (ident === q) {
      score = Math.max(score, 1000);
    } else if (ident.startsWith(q)) {
      score = Math.max(score, 750);
    } else if (ident.includes(q)) {
      score = Math.max(score, 320);
    }
  }

  if (primaryNorm) {
    if (primaryNorm === q) {
      score = Math.max(score, 650);
    } else if (primaryNorm.startsWith(q)) {
      score = Math.max(score, 440);
    } else if (primaryNorm.split(' ').some((w) => w.startsWith(q))) {
      score = Math.max(score, 300);
    } else if (primaryNorm.includes(q)) {
      score = Math.max(score, 180);
    }
  }

  // Multi-word AND match across primary + secondary
  const tokens = q.split(' ').filter(Boolean);
  const secondaryNorms = (opts.secondaryTexts ?? [])
    .map((x) => normalizeSearchText(x))
    .filter(Boolean);
  const combinedNorm = [primaryNorm, ...identifiers, ...secondaryNorms].join(' ');

  if (tokens.length > 1 && tokens.every((tok) => combinedNorm.includes(tok))) {
    score = Math.max(score, 260);
  }

  for (const sec of secondaryNorms) {
    if (sec === q) {
      score = Math.max(score, 240);
    } else if (sec.startsWith(q)) {
      score = Math.max(score, 160);
    } else if (sec.includes(q)) {
      score = Math.max(score, 100);
    }
  }

  if (score === 0) return 0;
  return score + (opts.baseWeight ?? 0);
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/**
 * Splits display text into safe segments without mutating characters,
 * highlighting Arabic-normalized matches cleanly.
 */
export function tokenizeHighlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  const source = String(text ?? '');
  const qNorm = normalizeSearchText(rawQuery);
  if (!source || !qNorm) {
    return [{ text: source, match: false }];
  }

  // Map each character index in source to normalized character offsets
  const normChars: string[] = [];
  const origIndices: number[] = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (/[\u064B-\u065F\u0670\u0640]/.test(ch)) continue;
    const mapped = normalizeSearchText(ch);
    if (!mapped) continue;
    normChars.push(mapped);
    origIndices.push(i);
  }

  const normStr = normChars.join('');
  const matchIdx = normStr.indexOf(qNorm);
  if (matchIdx === -1) {
    return [{ text: source, match: false }];
  }

  const startOrig = origIndices[matchIdx];
  const lastNormPos = Math.min(origIndices.length - 1, matchIdx + qNorm.length - 1);
  let endOrig = origIndices[lastNormPos] + 1;
  while (endOrig < source.length && /[\u064B-\u065F\u0670]/.test(source[endOrig])) {
    endOrig++;
  }

  const segments: HighlightSegment[] = [];
  if (startOrig > 0) {
    segments.push({ text: source.slice(0, startOrig), match: false });
  }
  segments.push({ text: source.slice(startOrig, endOrig), match: true });
  if (endOrig < source.length) {
    segments.push({ text: source.slice(endOrig), match: false });
  }
  return segments;
}

export function getAllowedSearchEntitiesForRole(role: string | null | undefined): SearchEntityType[] {
  if (role === 'Admin') {
    return ['all', 'students', 'users', 'teachers', 'subjects', 'books', 'grades', 'admissions'];
  }
  if (role === 'Doctor') {
    return ['all', 'teachers', 'subjects', 'books'];
  }
  if (role === 'Student') {
    return ['all', 'subjects', 'books', 'grades', 'teachers'];
  }
  return [];
}

export function getEntityArabicLabel(entityType: Exclude<SearchEntityType, 'all'>): string {
  switch (entityType) {
    case 'students':
      return 'طالب';
    case 'users':
      return 'مستخدم / معلم';
    case 'teachers':
      return 'هيئة التدريس';
    case 'subjects':
      return 'مادة دراسية';
    case 'books':
      return 'كتاب دراسي';
    case 'grades':
      return 'نتيجة مادة';
    case 'admissions':
      return 'طلب التحاق';
    default:
      return 'نتيجة';
  }
}

export const ALLOWED_PAGE_SIZES = [20, 50, 100] as const;
export type AllowedPageSize = (typeof ALLOWED_PAGE_SIZES)[number];

export interface PaginationParams {
  page: number;
  pageSize: AllowedPageSize;
  offset: number;
}

export interface PagedResult<T> {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: AllowedPageSize;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  startItem: number;
  endItem: number;
}

export function normalizePageSize(raw: unknown, defaultSize: AllowedPageSize = 20): AllowedPageSize {
  const num = Number(raw);
  if (ALLOWED_PAGE_SIZES.includes(num as AllowedPageSize)) {
    return num as AllowedPageSize;
  }
  return defaultSize;
}

export function parsePaginationParams(
  query: Record<string, unknown>,
  defaultSize: AllowedPageSize = 20
): PaginationParams {
  const rawPage = Number(query.page ?? 1);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, 10_000) : 1;
  const pageSize = normalizePageSize(query.pageSize, defaultSize);
  return {
    page,
    pageSize,
    offset: (page - 1) * pageSize,
  };
}

export function buildPagedResult<T>(
  items: T[],
  totalCount: number,
  page: number,
  pageSize: AllowedPageSize
): PagedResult<T> {
  const safeTotal = Math.max(0, totalCount);
  const totalPages = Math.max(1, Math.ceil(safeTotal / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startItem = safeTotal === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endItem = safeTotal === 0 ? 0 : Math.min(safeTotal, (safePage - 1) * pageSize + items.length);

  return {
    items,
    totalCount: safeTotal,
    page: safePage,
    pageSize,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
    startItem,
    endItem,
  };
}

export function sliceInMemoryPage<T>(
  allMatching: T[],
  page: number,
  pageSize: AllowedPageSize
): PagedResult<T> {
  const totalCount = allMatching.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;
  const items = allMatching.slice(offset, offset + pageSize);
  return buildPagedResult(items, totalCount, safePage, pageSize);
}

export function getPaginationWindow(
  currentPage: number,
  totalPages: number,
  delta = 2
): Array<number | 'ellipsis'> {
  if (totalPages <= 1) return [1];
  const pages: Array<number | 'ellipsis'> = [];
  const left = Math.max(2, currentPage - delta);
  const right = Math.min(totalPages - 1, currentPage + delta);

  pages.push(1);
  if (left > 2) pages.push('ellipsis');
  for (let p = left; p <= right; p++) {
    pages.push(p);
  }
  if (right < totalPages - 1) pages.push('ellipsis');
  if (totalPages > 1) pages.push(totalPages);
  return pages;
}

export function buildPaginationQuery(
  baseQuery: Record<string, string | number | boolean | null | undefined>,
  overrides: Record<string, string | number | null | undefined> = {}
): string {
  const params = new URLSearchParams();
  const merged: Record<string, string | number | boolean | null | undefined> = {
    ...baseQuery,
    ...overrides,
  };
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (!str) continue;
    params.set(k, str);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

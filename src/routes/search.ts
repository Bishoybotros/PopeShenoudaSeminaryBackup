import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { apiSearchRateLimiter } from '../middleware/security.js';
import {
  buildPaginationQuery,
  getPaginationWindow,
  parsePaginationParams,
} from '../paginationHelper.js';
import { repo } from '../repo.js';
import {
  SearchEntityType,
  getAllowedSearchEntitiesForRole,
  getEntityArabicLabel,
  shouldTriggerSuggest,
} from '../searchHelper.js';

const router = Router();

function parseOptionalInt(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// =========================================================================
// Live Global Autocomplete / Suggestion API (Role-Scoped & Normalized)
// =========================================================================
router.get('/Api/Search/Suggest', apiSearchRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.session.userId || !req.session.role) {
      return res.status(401).json({ ok: false, message: 'يرجى تسجيل الدخول لاستخدام البحث.', suggestions: [] });
    }

    const q = String(req.query.q ?? '').trim();
    if (!shouldTriggerSuggest(q)) {
      return res.json({ ok: true, query: q, suggestions: [] });
    }

    const currentUser = await repo.getUserById(req.session.userId);
    if (!currentUser || !currentUser.role) {
      return res.status(401).json({ ok: false, message: 'الجلسة غير صالحة.', suggestions: [] });
    }

    const suggestions = await repo.searchSuggestions({
      role: currentUser.role.name,
      userId: currentUser.id,
      studentGradeId: currentUser.gradeId ?? null,
      query: q,
      limit: 8,
    });

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      ok: true,
      query: q,
      role: currentUser.role.name,
      suggestions,
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// Dedicated Smart Search & Combined Filters Page (/Search)
// =========================================================================
router.get('/Search', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const currentUser = await repo.getUserById(req.session.userId!);
    if (!currentUser || !currentUser.role) {
      return res.redirect('/Account/Login');
    }

    const role = currentUser.role.name;
    const allowedEntities = getAllowedSearchEntitiesForRole(role);
    const rawEntity = String(req.query.entity ?? 'all').trim() as SearchEntityType;
    const entity: SearchEntityType = allowedEntities.includes(rawEntity) ? rawEntity : 'all';

    const query = String(req.query.q ?? '').trim();
    const gradeId = parseOptionalInt(req.query.gradeId);
    const year = parseOptionalInt(req.query.year);
    const roundRaw = parseOptionalInt(req.query.round);
    const round = roundRaw === 1 || roundRaw === 2 ? roundRaw : null;
    const roleId = role === 'Admin' ? parseOptionalInt(req.query.roleId) : null;
    const pubRaw = String(req.query.isPublished ?? 'all').trim();
    const isPublished = (
      role === 'Admin' && ['all', '1', '0'].includes(pubRaw) ? pubRaw : 'all'
    ) as 'all' | '1' | '0';

    const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);
    const hasCriteria = Boolean(
      query || gradeId || year || round || roleId || isPublished !== 'all' || entity !== 'all'
    );

    const [{ paged, entityCounts }, grades, availableYears, roles] = await Promise.all([
      hasCriteria
        ? repo.searchUnified({
            role,
            userId: currentUser.id,
            studentGradeId: currentUser.gradeId ?? null,
            query,
            entity,
            gradeId,
            year,
            round,
            isPublished,
            roleId,
            page,
            pageSize,
          })
        : Promise.resolve({
            paged: {
              items: [],
              totalCount: 0,
              page: 1,
              pageSize,
              totalPages: 1,
              hasPrev: false,
              hasNext: false,
              startItem: 0,
              endItem: 0,
            },
            entityCounts: { all: 0 } as Record<string, number>,
          }),
      repo.getAllGrades(),
      repo.getDistinctGradeYears(),
      role === 'Admin' ? repo.getAllRoles() : Promise.resolve([]),
    ]);

    const entityTabs = allowedEntities.map((key) => ({
      key,
      label: key === 'all' ? 'الكل' : getEntityArabicLabel(key),
      count: entityCounts[key] ?? 0,
    }));

    res.render('search/index', {
      title: query ? `نتائج البحث: ${query}` : 'البحث الذكي والتصفية',
      role,
      hasCriteria,
      results: paged.items,
      entityTabs,
      entityCounts,
      grades: grades.filter((g) => g.id >= 1 && g.id <= 4),
      availableYears,
      roles,
      filters: {
        q: query,
        entity,
        gradeId: gradeId ? String(gradeId) : '',
        year: year ? String(year) : '',
        round: round ? String(round) : '',
        isPublished,
        roleId: roleId ? String(roleId) : '',
      },
      pagination: paged,
      pageWindow: getPaginationWindow(paged.page, paged.totalPages),
      paginationBasePath: '/Search',
      paginationQuery: {
        q: query || null,
        entity: entity !== 'all' ? entity : null,
        gradeId: gradeId ?? null,
        year: year ?? null,
        round: round ?? null,
        isPublished: isPublished !== 'all' ? isPublished : null,
        roleId: roleId ?? null,
        pageSize: paged.pageSize,
      },
      buildPaginationQuery,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

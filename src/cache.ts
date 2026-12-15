interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  createdAt: number;
}

export interface CacheStats {
  hits: number;
  misses: number;
  sets: number;
  invalidations: number;
  evictions: number;
  size: number;
  hitRate: number;
}

class AppCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private hits = 0;
  private misses = 0;
  private sets = 0;
  private invalidations = 0;
  private evictions = 0;
  private readonly maxEntries: number;

  constructor(maxEntries = 2000) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.evictions++;
      this.misses++;
      return undefined;
    }
    this.hits++;
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = 60_000): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.evictions++;
      }
    }
    const now = Date.now();
    this.store.set(key, {
      value,
      createdAt: now,
      expiresAt: now + Math.max(100, ttlMs),
    });
    this.sets++;
  }

  async getOrSet<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
    const value = await loader();
    this.set(key, value, ttlMs);
    return value;
  }

  invalidate(key: string): boolean {
    const deleted = this.store.delete(key);
    if (deleted) {
      this.invalidations++;
    }
    return deleted;
  }

  invalidatePrefix(prefix: string): number {
    let count = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        count++;
      }
    }
    this.invalidations += count;
    return count;
  }

  clear(): void {
    const count = this.store.size;
    this.store.clear();
    this.invalidations += count;
  }

  getCacheStats(): CacheStats {
    const totalLookups = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      sets: this.sets,
      invalidations: this.invalidations,
      evictions: this.evictions,
      size: this.store.size,
      hitRate: totalLookups > 0 ? Number(((this.hits / totalLookups) * 100).toFixed(2)) : 0,
    };
  }

  resetCacheStats(): void {
    this.hits = 0;
    this.misses = 0;
    this.sets = 0;
    this.invalidations = 0;
    this.evictions = 0;
  }
}

export const appCache = new AppCache();

export const CACHE_TTL = {
  ROLES: 10 * 60_000,
  GRADES: 10 * 60_000,
  SUBJECTS: 5 * 60_000,
  GRADE_YEARS: 2 * 60_000,
  CMS_PUBLISHED: 5 * 60_000,
  USER_AUTH: 60_000,
  ADMIN_STATS: 30_000,
} as const;

export const CACHE_KEYS = {
  ROLES: 'lookup:roles',
  GRADES: 'lookup:grades',
  SUBJECTS_ALL: 'lookup:subjects:all',
  subjectsByGrade: (gradeId: number | null | undefined) =>
    `lookup:subjects:grade:${gradeId ?? 'none'}`,
  GRADE_YEARS: 'lookup:grade_years',
  CMS_PUBLISHED_SETTINGS: 'cms:published:settings',
  cmsPublishedSections: (pageKey: string, enabledOnly: boolean) =>
    `cms:published:sections:${pageKey}:${enabledOnly ? '1' : '0'}`,
  cmsPublishedTeachers: (visibleOnly: boolean) =>
    `cms:published:teachers:${visibleOnly ? '1' : '0'}`,
  userById: (id: number) => `auth:user:${id}`,
  ADMIN_DASHBOARD_STATS: 'stats:admin:dashboard',
} as const;

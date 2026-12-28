import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { getTokenSecret } from '../security/tokens.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function safeEqualStrings(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Security headers configured for Express + EJS while preserving AI Studio preview iframe embedding.
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction) {
  res.removeHeader('X-Powered-By');

  const cspDirectives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "script-src 'self' 'unsafe-inline' https://unpkg.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'self' https://*",
  ];

  res.setHeader('Content-Security-Policy', cspDirectives.join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

  const forwardedProto = String(req.get('x-forwarded-proto') ?? '').toLowerCase();
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
}

export function getOrCreateCsrfToken(req: Request): string {
  if (!req.session.csrfSecret) {
    req.session.csrfSecret = crypto.randomBytes(32).toString('hex');
  }
  return crypto
    .createHmac('sha256', getTokenSecret())
    .update(`csrf:${req.session.csrfSecret}`)
    .digest('base64url');
}

export function attachCsrfLocals(req: Request, res: Response, next: NextFunction) {
  res.locals.csrfToken = getOrCreateCsrfToken(req);
  next();
}

function wantsJsonResponse(req: Request): boolean {
  const xhr = String(req.get('x-requested-with') ?? '').toLowerCase() === 'xmlhttprequest';
  const accept = String(req.get('accept') ?? '').toLowerCase();
  return xhr || accept.includes('application/json');
}

function sendCsrfForbidden(req: Request, res: Response, message: string) {
  if (wantsJsonResponse(req)) {
    return res.status(403).json({ ok: false, message });
  }
  return res.status(403).send(message);
}

function validateSameOriginHeaders(req: Request): { ok: boolean; message?: string } {
  const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  const secFetchSite = String(req.get('sec-fetch-site') ?? '').toLowerCase().trim();
  if (secFetchSite === 'cross-site') {
    return { ok: false, message: 'Forbidden cross-site request' };
  }

  const origin = req.get('origin');
  if (origin) {
    if (origin === 'null') {
      return { ok: false, message: 'Invalid request origin' };
    }
    try {
      const originHost = new URL(origin).host;
      if (expectedHost && originHost !== expectedHost) {
        return { ok: false, message: 'Forbidden cross-origin request' };
      }
    } catch {
      return { ok: false, message: 'Invalid request origin' };
    }
  } else {
    const referer = req.get('referer');
    if (referer && expectedHost) {
      try {
        const refererHost = new URL(referer).host;
        if (refererHost !== expectedHost) {
          return { ok: false, message: 'Forbidden cross-origin referer' };
        }
      } catch {
        return { ok: false, message: 'Invalid request referer' };
      }
    }
  }

  return { ok: true };
}

function extractCsrfTokenFromRequest(req: Request): string {
  const headerToken = req.get('x-csrf-token') || req.get('x-xsrf-token');
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const bodyToken = req.body && typeof req.body._csrf === 'string' ? req.body._csrf : '';
  if (bodyToken.trim()) {
    return bodyToken.trim();
  }
  const queryToken = typeof req.query?._csrf === 'string' ? req.query._csrf : '';
  return queryToken.trim();
}

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction) {
  const token = getOrCreateCsrfToken(req);
  res.locals.csrfToken = token;

  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  const originCheck = validateSameOriginHeaders(req);
  if (!originCheck.ok) {
    return sendCsrfForbidden(req, res, originCheck.message || 'Forbidden cross-origin request');
  }

  const contentType = String(req.get('content-type') ?? '').toLowerCase();
  const provided = extractCsrfTokenFromRequest(req);

  // Multipart form-data bodies are parsed later by route-level multer middleware.
  // If header/query token is already supplied, validate it now; otherwise defer until verifyCsrfAfterMulter.
  if (contentType.startsWith('multipart/form-data') && !provided) {
    res.locals.pendingMultipartCsrf = true;
    return next();
  }

  if (!safeEqualStrings(provided, token)) {
    return sendCsrfForbidden(
      req,
      res,
      'رمز الحماية (CSRF) غير صالح أو منتهي الصلاحية. يرجى تحديث الصفحة والمحاولة مرة أخرى.'
    );
  }

  next();
}

export function verifyCsrfAfterMulter(req: Request, res: Response, next: NextFunction) {
  const expected = res.locals.csrfToken || getOrCreateCsrfToken(req);
  const provided = extractCsrfTokenFromRequest(req);
  if (!safeEqualStrings(provided, expected)) {
    return sendCsrfForbidden(
      req,
      res,
      'رمز الحماية (CSRF) غير صالح أو منتهي الصلاحية. يرجى تحديث الصفحة والمحاولة مرة أخرى.'
    );
  }
  res.locals.pendingMultipartCsrf = false;
  next();
}

// =========================================================================
// In-Memory Sliding-Window Rate Limiter & Brute-Force Protection
// =========================================================================

interface RateBucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateBucket>();

function pruneAndCount(key: string, windowMs: number, now = Date.now()): number {
  const bucket = rateBuckets.get(key);
  if (!bucket) return 0;
  const cutoff = now - windowMs;
  bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
  if (bucket.timestamps.length === 0) {
    rateBuckets.delete(key);
    return 0;
  }
  return bucket.timestamps.length;
}

function recordAttempt(key: string, windowMs: number, now = Date.now()): number {
  const bucket = rateBuckets.get(key) ?? { timestamps: [] };
  const cutoff = now - windowMs;
  bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
  bucket.timestamps.push(now);
  rateBuckets.set(key, bucket);
  return bucket.timestamps.length;
}

function clearBucket(key: string) {
  rateBuckets.delete(key);
}

export function getClientIp(req: Request): string {
  const raw = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(raw).replace(/^::ffff:/, '');
}

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILS_PER_ACCOUNT_IP = 6;
const LOGIN_MAX_FAILS_PER_IP = 25;

export function isLoginRateLimited(req: Request, email: string): { limited: boolean; retryAfterSec: number } {
  const ip = getClientIp(req);
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();

  const ipCount = pruneAndCount(`login_ip:${ip}`, LOGIN_WINDOW_MS, now);
  if (ipCount >= LOGIN_MAX_FAILS_PER_IP) {
    const oldest = rateBuckets.get(`login_ip:${ip}`)?.timestamps[0] ?? now;
    return {
      limited: true,
      retryAfterSec: Math.max(1, Math.ceil((oldest + LOGIN_WINDOW_MS - now) / 1000)),
    };
  }

  if (normEmail) {
    const acctKey = `login_acct:${ip}:${normEmail}`;
    const acctCount = pruneAndCount(acctKey, LOGIN_WINDOW_MS, now);
    if (acctCount >= LOGIN_MAX_FAILS_PER_ACCOUNT_IP) {
      const oldest = rateBuckets.get(acctKey)?.timestamps[0] ?? now;
      return {
        limited: true,
        retryAfterSec: Math.max(1, Math.ceil((oldest + LOGIN_WINDOW_MS - now) / 1000)),
      };
    }
  }

  return { limited: false, retryAfterSec: 0 };
}

export function recordFailedLoginAttempt(req: Request, email: string) {
  const ip = getClientIp(req);
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  recordAttempt(`login_ip:${ip}`, LOGIN_WINDOW_MS, now);
  if (normEmail) {
    recordAttempt(`login_acct:${ip}:${normEmail}`, LOGIN_WINDOW_MS, now);
  }
}

export function resetLoginRateLimit(req: Request, email: string) {
  const ip = getClientIp(req);
  const normEmail = email.trim().toLowerCase();
  if (normEmail) {
    clearBucket(`login_acct:${ip}:${normEmail}`);
  }
}

export function createFixedRateLimiter(opts: {
  name: string;
  windowMs: number;
  maxRequests: number;
  message: string;
  keyByUser?: boolean;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const identity = opts.keyByUser && req.session?.userId ? `u${req.session.userId}:${ip}` : ip;
    const key = `rl:${opts.name}:${identity}`;
    const count = recordAttempt(key, opts.windowMs);
    if (count > opts.maxRequests) {
      res.setHeader('Retry-After', String(Math.ceil(opts.windowMs / 1000)));
      if (wantsJsonResponse(req)) {
        return res.status(429).json({ ok: false, message: opts.message });
      }
      return res.status(429).send(opts.message);
    }
    next();
  };
}

export const sensitiveActionRateLimiter = createFixedRateLimiter({
  name: 'sensitive',
  windowMs: 15 * 60 * 1000,
  maxRequests: 20,
  message: 'تم تجاوز الحد المسموح من المحاولات. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.',
  keyByUser: true,
});

export const publicFormRateLimiter = createFixedRateLimiter({
  name: 'public_form',
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  message: 'تم إرسال عدد كبير من الطلبات خلال وقت قصير. يرجى المحاولة لاحقاً.',
});

export const apiSearchRateLimiter = createFixedRateLimiter({
  name: 'api_search',
  windowMs: 60 * 1000,
  maxRequests: 120,
  message: 'تم تجاوز الحد المسموح لطلبات البحث السريع. يرجى الانتظار لحظة.',
  keyByUser: true,
});

export function clearAllRateLimits() {
  rateBuckets.clear();
}

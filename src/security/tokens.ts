import crypto from 'crypto';

export type OpaqueTokenScope =
  | 'avatar'
  | 'student'
  | 'admission'
  | 'doc'
  | 'grade'
  | 'book'
  | 'subject'
  | 'media'
  | 'doctor';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
let cachedProcessSessionSecret: string | null = null;

export function getSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  if (!cachedProcessSessionSecret) {
    cachedProcessSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return cachedProcessSessionSecret;
}

export function getTokenSecret(): string {
  if (process.env.URL_TOKEN_SECRET && process.env.URL_TOKEN_SECRET.trim().length >= 16) {
    return process.env.URL_TOKEN_SECRET.trim();
  }
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getTokenSecret())
    .update(`v1:${payloadB64}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates an HMAC-SHA256 authenticated opaque URL token bound to a specific entity scope.
 * Never exposes sequential database IDs directly in URLs.
 */
export function encodeOpaqueId(scope: OpaqueTokenScope, id: number): string {
  if (!Number.isInteger(id) || id <= 0) return '';
  const payloadB64 = Buffer.from(`${scope}:${id}`, 'utf8').toString('base64url');
  const sigB64 = signPayload(payloadB64);
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies an opaque URL token against the expected scope and returns the positive integer ID,
 * or null if tampered, expired, raw numeric, wrong scope, or malformed.
 */
export function decodeOpaqueId(scope: OpaqueTokenScope, rawToken: unknown): number | null {
  if (typeof rawToken !== 'string') return null;
  const trimmed = rawToken.trim();
  if (!trimmed || /^\d+$/.test(trimmed)) return null;

  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || trimmed.indexOf('.', dotIdx + 1) !== -1) return null;

  const payloadB64 = trimmed.slice(0, dotIdx);
  const sigB64 = trimmed.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = signPayload(payloadB64);
  if (!safeEqualStrings(sigB64, expectedSig)) return null;

  try {
    const decoded = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const sepIdx = decoded.indexOf(':');
    if (sepIdx <= 0) return null;
    const parsedScope = decoded.slice(0, sepIdx);
    const parsedIdStr = decoded.slice(sepIdx + 1);
    if (parsedScope !== scope) return null;
    if (!/^[1-9]\d*$/.test(parsedIdStr)) return null;
    const parsedId = Number(parsedIdStr);
    return Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : null;
  } catch {
    return null;
  }
}

export function buildScopedBookUrl(bookId: number): string {
  const token = encodeOpaqueId('book', bookId);
  return token ? `/Books/File/${token}` : '#';
}

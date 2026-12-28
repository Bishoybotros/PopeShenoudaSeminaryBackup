import assert from 'node:assert/strict';

export interface TestRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  cookie?: string;
  skipAutoCsrf?: boolean;
}

export interface TestResponse {
  status: number;
  headers: Headers;
  body: string;
  buffer: Buffer;
  cookie: string | undefined;
}

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function extractCsrfFromHtml(html: string): string | null {
  const metaMatch = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
  if (metaMatch?.[1]) return metaMatch[1];
  const inputMatch = html.match(/name="_csrf"\s+value="([^"]+)"/i);
  if (inputMatch?.[1]) return inputMatch[1];
  return null;
}

export function createTestClient(getBaseUrl: () => string) {
  const csrfByCookie = new Map<string, string>();

  async function rawFetch(urlPath: string, options: TestRequestOptions = {}): Promise<TestResponse> {
    const baseUrl = getBaseUrl();
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.cookie) headers.Cookie = options.cookie;

    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body ?? undefined,
      redirect: 'manual',
    });

    const setCookies = res.headers.getSetCookie?.() ?? [];
    let cookiePair = options.cookie;
    for (const sc of setCookies) {
      const part = sc.split(';')[0];
      if (part && part.startsWith('pss.sid=')) {
        cookiePair = part;
      }
    }

    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf-8');

    if (cookiePair) {
      const extracted = extractCsrfFromHtml(text);
      if (extracted) {
        csrfByCookie.set(cookiePair, extracted);
      }
    }

    return {
      status: res.status,
      headers: res.headers,
      body: text,
      buffer: buf,
      cookie: cookiePair,
    };
  }

  async function getCsrf(cookie?: string): Promise<{ cookie: string; csrfToken: string }> {
    if (cookie && csrfByCookie.has(cookie)) {
      return { cookie, csrfToken: csrfByCookie.get(cookie)! };
    }
    const probe = await rawFetch('/Account/Login', { method: 'GET', cookie });
    const effectiveCookie = probe.cookie || cookie || '';
    let token = csrfByCookie.get(effectiveCookie) || extractCsrfFromHtml(probe.body);
    if (!token) {
      // Already logged-in cookies redirect /Account/Login -> 302; fetch /Home/Index instead
      const home = await rawFetch('/Home/Index', { method: 'GET', cookie: effectiveCookie });
      token = csrfByCookie.get(home.cookie || effectiveCookie) || extractCsrfFromHtml(home.body);
      if (token && (home.cookie || effectiveCookie)) {
        csrfByCookie.set(home.cookie || effectiveCookie, token);
      }
    }
    assert.ok(effectiveCookie, 'Expected session cookie while acquiring CSRF token');
    assert.ok(token, 'Expected CSRF token in HTML response');
    csrfByCookie.set(effectiveCookie, token);
    return { cookie: effectiveCookie, csrfToken: token };
  }

  async function request(urlPath: string, options: TestRequestOptions = {}): Promise<TestResponse> {
    const method = (options.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    let cookie = options.cookie;

    if (STATE_CHANGING.has(method) && !options.skipAutoCsrf) {
      const hasExplicitCsrf = Boolean(
        headers['X-CSRF-Token'] || headers['x-csrf-token'] || headers['X-XSRF-Token']
      );
      if (!hasExplicitCsrf) {
        const sessionCtx = await getCsrf(cookie);
        cookie = sessionCtx.cookie;
        headers['X-CSRF-Token'] = sessionCtx.csrfToken;
      }
    }

    return rawFetch(urlPath, { ...options, method, headers, cookie });
  }

  async function loginAs(email: string, password: string): Promise<string> {
    const init = await rawFetch('/Account/Login', { method: 'GET' });
    const initCookie = init.cookie;
    const initCsrf = extractCsrfFromHtml(init.body);
    assert.ok(initCookie, 'Expected session cookie on GET /Account/Login');
    assert.ok(initCsrf, 'Expected CSRF token on GET /Account/Login');

    const form = new URLSearchParams({
      Email: email,
      Password: password,
      _csrf: initCsrf,
    });
    const res = await rawFetch('/Account/Login', {
      method: 'POST',
      cookie: initCookie,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-CSRF-Token': initCsrf,
      },
      body: form.toString(),
    });
    assert.equal(res.status, 302, `Expected 302 login redirect for ${email}, got ${res.status}`);
    assert.ok(res.cookie, 'Expected rotated session cookie on login');
    assert.notEqual(res.cookie, initCookie, 'Expected session regeneration on login');

    // Warm CSRF cache for the newly regenerated session cookie
    await getCsrf(res.cookie);
    return res.cookie!;
  }

  return {
    request,
    rawFetch,
    getCsrf,
    loginAs,
    csrfByCookie,
  };
}

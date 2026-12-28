# Security Summary

**Reviewed Files**: 56
**Issues Resolved**: 11

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Cross-Site Request Forgery (CSRF) | `src/middleware/security.ts` | 127 | State-changing routes (`POST`, `PUT`, `PATCH`, `DELETE`) did not validate an anti-forgery token or request origin headers. | High | Fixed | Added session-bound HMAC CSRF tokens (`_csrf` / `X-CSRF-Token`), multipart post-parse CSRF validation (`verifyCsrfAfterMulter`), and `Origin`/`Referer`/`Sec-Fetch-Site` enforcement across all HTML forms, fetch calls, and upload handlers. |
| Destructive `GET` Endpoints | `src/routes/account.ts`, `src/routes/admin.ts` | 184, 907 | Logout and delete operations (`/Account/Logout`, `/Students/Delete/:token`, `/Grades/Delete/:token`, `/Books/Delete/:token`, `/Subjects/Delete/:token`) could be triggered via `GET` requests. | Medium | Fixed | Restricted logout and delete endpoints to `POST` only and returned `405 Method Not Allowed` (`Allow: POST`) on `GET` probes while converting UI links into CSRF-protected `POST` forms. |
| Sequential Numeric ID Exposure & Scope Bypass | `src/security/tokens.ts`, `src/routes/admin.ts`, `src/routes/student.ts`, `src/routes/schedules.ts` | 1, 1333, 195, 1350 | User, student, admission, grade, book, subject, media, and doctor identifiers used sequential integer IDs in URL paths and query strings, easing enumeration and parameter tampering. | Medium | Fixed | Introduced scope-isolated HMAC-SHA256 signed opaque tokens (`encodeOpaqueId` / `decodeOpaqueId`), rejected raw numeric IDs (`404`/`400`), and retained strict server-side role and ownership checks. |
| Session Fixation & Missing Regeneration | `src/routes/account.ts`, `src/routes/profile.ts` | 103, 361 | Authentication and password changes reused the pre-existing session ID instead of issuing a fresh session identifier. | High | Fixed | Called `req.session.regenerate(...)` on login and password change, rotated the CSRF secret, and destroyed the server session and cookie (`pss.sid`) on logout. |
| Missing Brute-Force & Form Rate Limiting | `src/middleware/security.ts`, `src/routes/account.ts`, `src/routes/admission.ts` | 219, 46, 91 | Repeated login guesses, password resets, public admission submissions, and search API requests had no rate-limiting controls. | High | Fixed | Added sliding-window rate limiters (`isLoginRateLimited`, `sensitiveActionRateLimiter`, `publicFormRateLimiter`, `apiSearchRateLimiter`) returning HTTP `429` with `Retry-After`. |
| Missing Security Headers | `src/middleware/security.ts`, `src/app.ts` | 18, 24 | Responses lacked `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and conditional `Strict-Transport-Security`, and exposed `X-Powered-By`. | Medium | Fixed | Disabled `X-Powered-By` and added `securityHeadersMiddleware` enforcing strict CSP (allowing preview `frame-ancestors 'self' https://*` without `X-Frame-Options`), `nosniff`, `Referrer-Policy`, `Permissions-Policy`, and conditional HTTPS HSTS. |
| Open Redirect via `returnTo` | `src/routes/admin.ts` | 323 | Redirect targets read from `req.body.returnTo` in admission configuration, graduation/restoration, and academic promotion routes were not constrained to relative local paths. | Medium | Fixed | Added `safeReturnTo()` allowing only single-leading-slash relative paths (`/...` and rejecting `//...` or external schemes), falling back safely to local routes. |
| Weak Password Policy on Admin Reset/Create | `src/routes/admin.ts` | 1235, 1635 | Admin student creation and password reset accepted arbitrary short passwords whereas self-service password change enforced complexity rules. | Medium | Fixed | Applied `validateIdentityPasswordPolicy()` consistently across student creation and admin password resets, rejecting weak passwords with `400`. |
| Unsafe URL & HTML Preview Handling | `src/cmsHelper.ts`, `wwwroot/js/main.js`, `wwwroot/js/search.js` | 1, 1, 1 | Unvalidated `javascript:`/`data:` links in CMS inputs or unescaped client DOM rendering in search suggestions could trigger script execution. | High | Fixed | Sanitized CMS URLs against safe allowlisted paths/protocols, escaped EJS template outputs, and replaced unsafe DOM HTML concatenation in frontend scripts with safe DOM node text helpers. |
| Spoofed File Uploads & Path Traversal Probes | `src/routes/admin.ts`, `src/routes/profile.ts`, `src/routes/cms.ts`, `src/routes/admission.ts` | 860, 173, 94, 91 | Uploaded PDFs, avatars, admission documents, and CMS media required strict magic-byte verification, sanitized storage paths outside `wwwroot/`, and traversal guards. | High | Fixed | Verified magic bytes (`detectFileFormatByMagicBytes`, `validateAvatarUpload`), re-encoded uploaded images via `sharp` stripping EXIF metadata, stored private files outside `wwwroot/`, generated UUID server filenames, and served downloads with `X-Content-Type-Options: nosniff`. |
| Transitive Dependency Advisories in Excel Library | `package.json` | 27 | `bun audit` reported 3 upstream transitive advisories under `exceljs@4.4.0` (`unzipper <=0.12.4`, `glob <=14.0.5`, `uuid <11.1.1`). | Low | Needs Follow-Up | Verified `.xlsx` uploads check ZIP signatures (`PK`), enforce size caps, and parse in-memory via `ExcelJS.Workbook.xlsx.load(buffer)` without writing/extracting archives to disk via `unzipper`; monitor `exceljs` for an upstream release or replace if policy requires zero transitive advisories. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| SQL Injection Prevention | `src/db.ts`, `src/repo.ts` | All SQL Server queries use `mssql` parameterized `.input(...)` bindings or strict numeric/allowlisted parameters with zero raw SQL string interpolation of user input. |
| Cross-User Data Isolation (IDOR) | `src/routes/student.ts`, `src/routes/schedules.ts`, `src/routes/account.ts`, `src/routes/search.ts` | Routes decode scoped opaque tokens and explicitly verify `req.session.userId === targetId` (or `Admin` role) and grade-level eligibility before returning student grades, PDFs, timetables, avatars, or library books. |
| Role-Based Access Control (RBAC) | `src/middleware/auth.ts`, `src/routes/admin.ts`, `src/routes/cms.ts`, `src/routes/schedules.ts` | Server-side middleware enforces authenticated sessions and `Admin` / `Doctor` / `Student` roles independently of UI visibility on every endpoint and API route. |
| Password Storage | `src/password.ts` | Passwords are hashed using `bcryptjs` with per-user salts and constant-time comparison; plain-text passwords are never stored or returned in responses. |
| Session Cookie Hardening | `src/app.ts`, `src/routes/account.ts` | Session cookie `pss.sid` uses `httpOnly: true`, `sameSite: 'none'`, `secure: 'auto'`, `trust proxy: 1`, and 8-hour `maxAge`, preserving iframe preview login while blocking JavaScript cookie theft. |
| Error Handling & Environment Secrets | `src/app.ts`, `src/security/tokens.ts`, `.env.example` | Unhandled errors return a generic localized `500` message without stack traces to clients; `SESSION_SECRET`, `URL_TOKEN_SECRET`, and DB TLS flags are externalized to `.env.example`. |

---

## PoC Verification

### 1. Cross-Site Request Forgery & Cross-Origin POST Rejection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Anti-CSRF Token & Origin Validation |
| Impact | High |
| Affected File | `src/middleware/security.ts:127` |
| Test Scenario | Send `POST /Profile/Update` without `_csrf`/`X-CSRF-Token`, `POST /Admin/WebsiteSetup/Media/Upload` with forged `_csrf`, and `POST /Admin/Schedules/Weekly/Save` with valid CSRF token alongside `Origin: https://evil-attacker.example` or `Sec-Fetch-Site: cross-site`. |

#### How It Was Fixed
Added `csrfProtectionMiddleware` globally for all state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`), validating `Origin`/`Referer`/`Sec-Fetch-Site` headers and comparing the request token against the session-bound HMAC token (with post-`multer` validation via `verifyCsrfAfterMulter`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Requests arrive at `app.use(csrfProtectionMiddleware)` in `src/app.ts:68` | Global CSRF middleware intercepts before any route handler |
| 2 | `validateSameOriginHeaders(req)` in `src/middleware/security.ts:77` detects mismatched `Origin` or `Sec-Fetch-Site: cross-site`; `safeEqualStrings(provided, token)` at line 150 rejects missing/invalid tokens | Forbidden `403` returned immediately |
| 3 | Test suite `tests/security.test.ts` subtest 4 asserts `403` across all four probes | **Handled Safely** |

#### Conclusion
**Fix Verified** - Forged or cross-site state-changing requests cannot invoke backend mutations even when cookies are present.

---

### 2. Destructive GET Endpoints Blocking

#### Summary
| Field | Value |
|---|---|
| Issue Type | State-Changing GET Endpoints |
| Impact | Medium |
| Affected File | `src/routes/account.ts:184`, `src/routes/admin.ts:907` |
| Test Scenario | Authenticated admin/user requests `GET /Account/Logout`, `GET /Students/Delete/<token>`, `GET /Grades/Delete/<token>`, `GET /Books/Delete/<token>`, `GET /Subjects/Delete/<token>`, and `GET /Admin/Delete/<token>`. |

#### How It Was Fixed
Replaced destructive `GET` handlers with `405 Method Not Allowed` (`Allow: POST`) responses and updated EJS views to submit `POST` forms containing `_csrf`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `GET` probe enters route handler (e.g., `src/routes/account.ts:184`, `src/routes/admin.ts:1793`) | Handler sets `Allow: POST` |
| 2 | Response returns HTTP `405` without modifying database records or destroying the session | Mutation blocked |
| 3 | `tests/security.test.ts` subtest 5 verifies `405` and confirms the user session and records remain intact | **Handled Safely** |

#### Conclusion
**Fix Verified** - `GET` prefetchers, image tags, and links cannot trigger logout or record deletion.

---

### 3. Signed Opaque URL Tokens & Cross-User IDOR Prevention

#### Summary
| Field | Value |
|---|---|
| Issue Type | Predictable Sequential IDs / Broken Object-Level Authorization |
| Impact | Medium |
| Affected File | `src/security/tokens.ts:1`, `src/routes/student.ts:195`, `src/routes/schedules.ts:1345` |
| Test Scenario | Probe raw sequential IDs (`/Students/Edit/2`, `/Account/Avatar/2`, `/Books/File/1`, `?studentId=3`, `?doctorId=6`), tamper with token signature characters, swap token scopes (`book` token sent to `student` route), and request another student's grades PDF, avatar, or higher-grade book. |

#### How It Was Fixed
Encoded resource identifiers with scope-bound HMAC-SHA256 tokens (`encodeOpaqueId` / `decodeOpaqueId`), rejected raw integers (`404`/`400`), and enforced user/grade ownership checks on decoded IDs.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Route calls `decodeOpaqueId(expectedScope, token)` in `src/security/tokens.ts` | Raw numeric IDs, wrong-scope tokens, and tampered signatures fail HMAC verification and return `null` (`404`/`400`) |
| 2 | For validly signed tokens of another user/grade, routes check `req.session.userId !== targetId` (`src/routes/account.ts:128`, `src/routes/student.ts:210`, `src/routes/schedules.ts:1356`) | Returns HTTP `403 Forbidden` |
| 3 | Verified across `tests/security.test.ts` subtest 6, `tests/student-report-pdf.test.ts`, and `tests/schedules.test.ts` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Sequential resource enumeration and cross-user horizontal access are blocked at both token verification and authorization checks.

---

### 4. Session Fixation, Logout Invalidation & Brute-Force Rate Limiting

#### Summary
| Field | Value |
|---|---|
| Issue Type | Session Fixation & Unthrottled Login Guessing |
| Impact | High |
| Affected File | `src/routes/account.ts:46`, `src/routes/account.ts:103`, `src/routes/profile.ts:361` |
| Test Scenario | Capture pre-login session cookie, authenticate via `POST /Account/Login`, test old cookie reuse; change password and test pre-change cookie reuse; logout via `POST /Account/Logout` and test cookie reuse; submit 7 consecutive invalid passwords to `/Account/Login`. |

#### How It Was Fixed
Added sliding-window failed-login throttling (`isLoginRateLimited`) and called `req.session.regenerate` on login and password change, plus `req.session.destroy` and cookie clearing on logout.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Failed logins increment IP and `(IP, Email)` counters via `recordFailedLoginAttempt` (`src/routes/account.ts:90`) | 7th attempt triggers `429` with `Retry-After` at line 48 |
| 2 | Successful login or password change executes `req.session.regenerate(...)` (`src/routes/account.ts:103`, `src/routes/profile.ts:361`) | Issues new `pss.sid` cookie and invalidates prior cookie (`302` redirect to `/Account/Login` on reuse) |
| 3 | Verified in `tests/security.test.ts` subtests 3 & 9 and `tests/profile.test.ts` subtest 4 | **Handled Safely** |

#### Conclusion
**Fix Verified** - Pre-auth and pre-password-change sessions cannot be hijacked or reused, and brute-force login attempts are throttled with HTTP `429`.

---

### 5. Open Redirect, Unsafe URL Sanitization, Spoofed Uploads & Traversal Blocking

#### Summary
| Field | Value |
|---|---|
| Issue Type | Open Redirect, XSS Injection & Malicious File Upload / Traversal |
| Impact | High |
| Affected File | `src/routes/admin.ts:323`, `src/routes/admin.ts:860`, `src/routes/cms.ts:94` |
| Test Scenario | Submit `returnTo=https://evil-phishing.example/steal` and `returnTo=//evil-phishing.example/steal`; save `javascript:alert(document.cookie)` and `<img src=x onerror=alert(1)>` in CMS settings; probe `/CmsMedia/..%2Fpackage.json`; upload `MZ...` executable bytes as `.pdf` and HTML `<script>` bytes as `.png`. |

#### How It Was Fixed
Added `safeReturnTo` relative-path allowlisting, CMS URL protocol sanitization with EJS escaping, magic-byte inspection (`detectFileFormatByMagicBytes`, `validateAvatarUpload`), `sharp` image re-encoding, and strict filename resolution (`resolvePrivateCmsMediaPath`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `safeReturnTo` (`src/routes/admin.ts:323`) rejects external protocols and `//` hosts | Redirect falls back safely to `/Students/Create` |
| 2 | Upload handlers verify magic bytes (`src/routes/admin.ts:860`, `src/routes/profile.ts:173`) and traversal paths (`src/routes/cms.ts:94`) | Spoofed payloads rejected (`400`/`302` error without storing); traversal probes return `404` |
| 3 | Verified in `tests/security.test.ts` subtests 7 & 8 and `tests/cms.test.ts` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Malicious redirects, unsafe URL schemes, traversal paths, and spoofed uploads are rejected before storage or rendering.

---

## Verification & Production Notes
- **Automated Test Suite**: `npm test` ran all 12 suites (84 tests across functional and security regression checks) with **84 passed, 0 failed**.
- **Type Check & Production Build**: Both `npm run build` (`tsc`) and `npm run lint` (`tsc --noEmit`) succeeded with zero errors.
- **Production Deployment Checklist**: Set strong random values for `SESSION_SECRET` and `URL_TOKEN_SECRET`, keep `NODE_ENV=production`, configure `DB_ENCRYPT=true` and `DB_TRUST_CERT=false` when connecting to production SQL Server, and review default seeded account passwords before public go-live.

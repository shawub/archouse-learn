# Spec: OAuth completion: keep the pending token in the cookie only, with no secret in the URL

## Summary
Keep the pending OAuth registration token in the httpOnly binding cookie only; remove the raw token from the /complete-registration URL and ignore any stray ?token= parameter.

## Acceptance Criteria
- Built on the archouse-learn develop branch, which already includes #25's OAuth completion flow (PR #26).
- The OAuth callback redirects to the plain path /complete-registration with NO token (or any secret) in the query string. `completeRegistrationUrl` no longer appends a token.
- The raw pending token lives only in the existing httpOnly, Secure (in production), SameSite=Lax binding cookie; the server still stores only the SHA-256 hash of the token (no plaintext token stored or logged).
- The /complete-registration page reads the token from the binding cookie alone to render the pending name/email; it does not read or trust any URL token.
- The oauth-completion Credentials provider (authorize path) reads the token from the binding cookie alone to look up, consume, and complete the pending registration.
- The token-vs-cookie comparison (`tokenMatchesCookie`) is removed from the lookup and completion paths; token presence/validity is determined solely by the cookie value matching a stored hash.
- Single-use consumption still happens inside the user-creation transaction via the conditional delete, unchanged.
- The 10-minute TTL, verified-email-only rule, no-linking rule, and IP rate limiting are all unchanged.
- The binding cookie is cleared once the token is used successfully, and also cleared on expiry or failure.
- A missing cookie, or a cookie whose token is unknown, expired, or already used, redirects to /login?error=OAuthExpired (page) or is rejected (provider), exactly as today.
- A `token` query parameter from an old link is ignored entirely: it is never treated as a credential, and with no cookie present the result is still OAuthExpired.
- The internal oauth-completion provider still accepts only the cookie token plus the role, never an email/password, and still cannot sign in an existing user.
- The PR description references #25.
- Typecheck passes and all tests (existing #25 tests plus new ones) pass.

## Implementation Plan
### 1. `src/lib/oauth-policy.ts`
Change `completeRegistrationUrl` to take no token and always return the plain `COMPLETE_REGISTRATION_PATH`. Simplest: remove the `token` parameter and the URLSearchParams branch so the function returns `COMPLETE_REGISTRATION_PATH`. Alternatively inline `COMPLETE_REGISTRATION_PATH` at the single call site and delete the helper. Keep `COMPLETE_REGISTRATION_PATH` exported. Update the surrounding comment that mentions the token travelling in the URL.
*Lines: completeRegistrationUrl*

### 2. `src/lib/pending-oauth-registration.ts`
In `resolveOAuthSignIn`, still set the binding cookie with the raw token, but change the final return to the plain completion path (`return completeRegistrationUrl()` / `COMPLETE_REGISTRATION_PATH`) with no token. Remove the `tokenMatchesCookie` export/function and the `timingSafeEqual` import. Change `findPendingRegistration` to accept `{ cookieToken }` only (drop the `token` field and the `tokenMatchesCookie` guard); if `cookieToken` is not a non-empty string, return null, otherwise look up `store.findByTokenHash(hashToken(cookieToken))`. Change `completeRegistration` to accept `{ cookieToken, role }` only (drop `token`), validating role then using `hashToken(cookieToken)`; if `cookieToken` is not a non-empty string return `{ ok:false, reason:'invalid' }`. Update `authorizeOAuthCompletion` so it derives the token from `cookieToken` rather than from `credentials.token`; the credentials now only need `role`. Update the module header comment that describes the URL+cookie dual-binding to say the token is carried only in the httpOnly cookie. Ensure the cookie-clear-on-failure/expiry behaviour is honoured: the provider clears the cookie on success (in auth.ts); clearing on failure/expiry must also happen (see auth.ts change).
*Lines: tokenMatchesCookie, findPendingRegistration, completeRegistration, resolveOAuthSignIn, authorizeOAuthCompletion, module header comment*

### 3. `src/app/(auth)/complete-registration/page.tsx`
Stop reading `token` from `searchParams` as a credential. Read the binding cookie via `readPendingCookie()` and call `findPendingRegistration(pendingOAuthStore, { cookieToken })`. A `?token=` param is ignored entirely. On no pending record, redirect to `loginErrorUrl('OAuthExpired')`. Render `<CompleteRegistrationForm name={pending.name} email={pending.email} />` with no token prop. `searchParams` can be dropped from the signature (or kept and ignored). Keep `referrer: 'no-referrer'` metadata (defence in depth) but update its comment since the URL no longer carries the token.
*Lines: CompleteRegistrationPage, metadata comment*

### 4. `src/components/forms/complete-registration-form.tsx`
Remove the `token` prop from the component props and remove the `<input type="hidden" name="token" .../>` field. The form submits only the role; the token comes from the cookie server-side.
*Lines: CompleteRegistrationForm props, hidden token input*

### 5. `src/lib/actions/complete-registration.ts`
Remove reading/validating `formData.get('token')` and the `redirect(completionFailureUrl('invalid'))` guard for a missing token. Call `signIn('oauth-completion', { role: role.data, redirect: false })` with no token. The provider reads the token from the cookie. Keep all error-code handling (rate-limited, invalid-role, conflict, default -> completionFailureUrl). Update the doc comment that says the provider checks the token against the cookie to say it reads the token from the cookie.
*Lines: completeRegistrationAction, token handling, signIn call*

### 6. `src/auth.ts`
In the oauth-completion provider's authorize(): read the binding cookie via `readPendingCookie()` and pass it as `cookieToken`; credentials now only carry `role`. Ensure the cookie is cleared on failure/expiry as well as success: clear it in the catch block and when `result.ok` is false, in addition to clearing on success. Update `credentials: { token: {}, role: {} }` to `credentials: { role: {} }`. Update the provider comment that says it checks the token against the binding cookie to say it reads the token from the binding cookie. Still throw OAuthCompletionError on failure so the raw body is never logged; the token is no longer in the request body at all.
*Lines: oauth-completion Credentials provider authorize(), credentials declaration, comment, cookie clearing on failure*

### 7. `src/lib/pending-oauth-cookie.ts`
Update the file header comment to say the cookie is now the sole carrier of the raw pending token (no matching URL token). Optionally scope the cookie with `path: '/complete-registration'` if it fits the flow; keep `path: '/'` if the cookie must also be readable by the oauth-completion provider's authorize route (/api/auth/callback). Decide based on where the cookie is read: because the provider authorize runs under /api/auth and the page under /complete-registration, keep `path: '/'` so both can read it. Document that choice in the comment.
*Lines: file header comment, pendingCookieOptions path*

### 8. `tests/pending-oauth-registration.test.ts`
Update tests to the cookie-only model: `startCompletion` returns the redirect URL (assert it has NO `token` param) plus the cookie token. Replace all `findPendingRegistration(store, { token, cookieToken })` calls with `{ cookieToken }`, and `completeRegistration`/`authorizeOAuthCompletion` calls to pass the token via the cookie only (credentials carry only role). Add/adjust tests: callback redirect URL contains no token; a valid cookie completes registration and clears the cookie; missing/unknown/expired/reused cookie token is rejected; a `?token=` query param with no cookie is rejected (OAuthExpired); raw token never appears in captured console output. Keep all existing #25 assertions that remain valid.
*Lines: startCompletion helper, findPendingRegistration/completeRegistration/authorizeOAuthCompletion call sites, new cookie-only tests*

### 9. `tests (page/provider cookie-only coverage)`
Add or extend tests (DI with the fake pending store, no Prisma mocks) asserting: (a) the page redirects to /login?error=OAuthExpired when no cookie is present even if a `?token=` is supplied; (b) the provider authorize completes using the cookie token alone and clears the cookie on success and on failure; (c) the raw token never appears in logs via the existing captureConsole helper.
*Lines: new test cases*

## Test Plan
- The callback redirect URL contains no token (parse the redirect URL from resolveOAuthSignIn and assert `searchParams.get('token') === null` and pathname === '/complete-registration').
- A valid cookie completes registration: the User and Account are created, the token is consumed (pending row deleted, conditional single-use), and the binding cookie is cleared.
- A missing cookie is rejected -> OAuthExpired (page) / invalid (provider).
- An unknown cookie token (no matching hash) is rejected.
- An expired cookie token (past 10-minute TTL) is rejected and expired rows are cleaned up.
- A reused/already-consumed cookie token is rejected on the second attempt.
- A `token` query parameter supplied with NO cookie is rejected: the page redirects to /login?error=OAuthExpired and never treats the query token as a credential.
- The raw token never appears in captured console output across success and failure paths (captureConsole helper).
- No-linking preserved: email already in use at callback time -> OAuthEmailInUse, no pending row, no cookie, no account; conflict inside the completion transaction -> rejected and nothing linked.
- Verified-email-only preserved: unverified email creates no pending row and no cookie and keeps the /register prefill path.
- Rate limiting preserved: the IP limiter still gates authorizeOAuthCompletion.
- The oauth-completion provider cannot sign in an existing user (still refuses any path that would attach to or authenticate an existing account).
- /register?oauth=1 register-intent flow unchanged: signs in directly with no pending row and no cookie.
- All existing #25 tests in tests/oauth-policy.test.ts, tests/oauth-adapter.test.ts and tests/pending-oauth-registration.test.ts pass after updates.
- Typecheck passes (no references to removed `token` props/params or `tokenMatchesCookie`).

## Edge Cases
# Spec: Improve federated login: collect role inline after OAuth for new users (#25, rerun of fX9_rup__9SH)

## Summary
After OAuth, send verified new users to a hardened /complete-registration page that collects only their role, then atomically creates the account and signs them in via a single-use, cookie-bound, hashed pending token.

## Acceptance Criteria
- PR body includes the exact string "Fixes #25".
- The design follows the hardened approach from the job body (random hashed cookie-bound single-use token), NOT the original issue's cuid-in-URL design.
- When a new OAuth user (no account by provider or email) has a provider-verified email, the signIn callback creates a PendingOAuthRegistration row and redirects to /complete-registration instead of /register.
- The pending token is a cryptographically random value (crypto.randomBytes(32), base64url); only its SHA-256 hash is stored as the PendingOAuthRegistration key. The raw token is never stored and never logged.
- The token is single-use with a 10-minute TTL: it is deleted/consumed inside the same transaction that creates the user.
- The token is bound to the browser via an httpOnly, Secure (in production), SameSite=Lax cookie that is required alongside the token on submit; a leaked URL alone is insufficient.
- A pending registration is created only when the provider reports the email as verified (isEmailVerified); unverified emails follow the existing rejection path with a clear error and create no pending row.
- If the email already belongs to any existing account (including credentials), nothing is created or linked; a clear conflict message is shown. This conflict is re-checked at submit time inside the transaction.
- Sessions are issued by a dedicated internal-only Credentials provider (id 'oauth-completion') whose authorize() accepts only a valid, unexpired, unused pending token plus its matching cookie, consumes it atomically, and returns the newly created user. It accepts no other input and cannot be used to bypass normal login.
- PendingOAuthRegistration stores tokenHash (key/unique), provider, providerAccountId, name (optional), email, expiresAt, with an index on expiresAt. Provider access/refresh tokens are never stored.
- Expired pending rows are deleted opportunistically on create and on lookup.
- The Prisma migration only ADDS the new table/index and is timestamped after 20261122000000 (the latest existing migration).
- Exactly one completion URL is used: /complete-registration (from route group src/app/(auth)/complete-registration/page.tsx). The signIn redirect target, the page route, and middleware public paths all agree on it.
- A token that is not found, expired, used, or missing/mismatched cookie redirects to /login?error=OAuthExpired; 'OAuthExpired' is added to oauthErrorMessages in the login form.
- An email conflict shows the conflict message; the role is required and validated against TEACHER/STUDENT.
- Completion attempts are rate limited using the existing limiter.
- The existing /register?oauth=1 flow is unchanged and still works.
- Microsoft OAuth is out of scope but the code is structured (provider-agnostic) so it can reuse this flow.
- Core logic is tested with dependency-injected fake stores (no direct Prisma mocking), mirroring the password-reset tests. Typecheck and existing tests pass.

## Implementation Plan
### 1. `prisma/schema.prisma`
Add model PendingOAuthRegistration { id String @id @default(cuid()); tokenHash String @unique; provider String; providerAccountId String; name String?; email String; expiresAt DateTime; createdAt DateTime @default(now()); @@index([expiresAt]) }. Do NOT add any provider access/refresh token fields. No changes to User/Account relations are required (pending rows are standalone until the user is created).
*Lines: after the PasswordResetToken model*

### 2. `prisma/migrations/20261123000000_add_pending_oauth_registration/migration.sql`
New additive migration (timestamp after 20261122000000): CREATE TABLE "PendingOAuthRegistration" with columns id (PK), tokenHash, provider, providerAccountId, name (nullable), email, expiresAt, createdAt (default CURRENT_TIMESTAMP); CREATE UNIQUE INDEX on tokenHash; CREATE INDEX on expiresAt. Adds only — no ALTER/DROP of existing tables.
*Lines: new file*

### 3. `src/lib/pending-oauth-registration.ts`
New core module (pure/DI, mirrors password-reset.ts). Export: PENDING_TTL_MS = 10*60*1000; generateToken() (randomBytes(32).base64url) and hashToken() (sha256 hex) — reuse the same primitives as password-reset; PendingRegistrationRecord type { id, tokenHash, provider, providerAccountId, name, email, expiresAt }; PendingOAuthStore interface with findByTokenHash, create, deleteByTokenHash (consume), deleteExpired(now), findUserByEmail (case-insensitive, for conflict re-check), createUserWithAccount({ name, email, role, provider, providerAccountId }), and transaction<T>. Export createPendingRegistration(store, { provider, providerAccountId, name, email }, now) -> raw token (deletes expired first, then creates with hashed token + expiresAt). Export completeRegistration(store, { rawToken, role }, now) that: validates role via zod enum ['TEACHER','STUDENT']; looks up by hashToken(rawToken), opportunistically deletes expired; inside a transaction: re-check email conflict (findUserByEmail) and refuse with code 'conflict'; consume the token (deleteByTokenHash, must affect exactly one row) and create the user+account atomically; returns { ok:true, user } | { ok:false, reason:'invalid'|'expired'|'conflict'|'invalid-role' }. Never log the raw token; derive RATE_LIMITS for completion here.
*Lines: new file*

### 4. `src/lib/pending-oauth-registration-store.ts`
New Prisma implementation of PendingOAuthStore (mirrors password-reset-store.ts). createPrismaPendingStore(db): findByTokenHash via findUnique; create via create; deleteByTokenHash via delete returning whether a row was removed (use deleteMany + count for atomic single-use); deleteExpired via deleteMany where expiresAt < now; findUserByEmail via user.findFirst case-insensitive; createUserWithAccount creating User (role from input, normalized email, emailVerified set since provider verified) and linked Account (type 'oauth', provider, providerAccountId) in one call; transaction via db.$transaction. Export a default instance bound to prisma.
*Lines: new file*

### 5. `src/auth.ts`
1) In the signIn callback, when decideOAuthSignIn returns the 'new unverified-intent user -> /register' path, add a new branch: for a NEW user (no userByAccount, no userByEmail) whose profile email is verified, call createPendingRegistration(...) and return a redirect to '/complete-registration' instead of the register prefill. Keep unverified/new users and existing /register?oauth=1 intent behavior unchanged per policy (see oauth-policy change). 2) Add a new internal Credentials provider with id 'oauth-completion' whose authorize(credentials) reads only { token } from input plus the browser cookie (via cookies()), calls completeRegistration with the matching cookie value required, and returns the created user on success or null otherwise. It must ignore email/password and never be surfaced as a login option. 3) Ensure the raw token is never logged.
*Lines: providers array and callbacks.signIn*

### 6. `src/lib/oauth-policy.ts`
Extend the decision model so the signIn callback can distinguish 'new verified user -> start completion' from 'new unverified-intent user -> register prefill'. Add OAuthErrorCode 'OAuthExpired'. Add a helper completeRegistrationUrl() returning '/complete-registration'. Add a decision reason/action (e.g. action:'complete-registration') returned when userByAccount and userByEmail are both null, intent.source !== 'register', and isEmailVerified(profile) is true; otherwise keep existing register-prefill redirect for unverified. Keep intent.source==='register' allow path unchanged so /register?oauth=1 still works. Update decideOAuthSignIn and its exported types accordingly.
*Lines: decideOAuthSignIn and OAuthDecision/OAuthErrorCode*

### 7. `src/app/(auth)/complete-registration/page.tsx`
New server component page at /complete-registration. Reads the pending registration name/email for display (optional, by reading the token's record only to show the welcome name — do NOT consume it on GET). Renders a role-picker-only form (teacher/student) that posts to the new server action. Shows 'Welcome, [name]. One last thing — are you a teacher or a student?'. If no valid pending token/cookie, it is acceptable to let the action handle rejection; page must not consume the token.
*Lines: new file*

### 8. `src/lib/actions/complete-registration.ts`
New 'use server' action. Reads the role from FormData and the browser-binding cookie, applies the existing rate limiter (checkRateLimit) keyed by IP, then calls signIn('oauth-completion', { ... }) to issue the session using the internal provider (which performs the atomic completeRegistration). On invalid/expired/missing-cookie, redirect('/login?error=OAuthExpired'); on conflict, redirect to the conflict message; on invalid role, return a validation error. Never log the raw token. On success, redirect to the role-appropriate dashboard (STUDENT -> /student/dashboard else /teacher/dashboard).
*Lines: new file*

### 9. `src/lib/pending-oauth-cookie.ts`
New small module defining the binding cookie name (e.g. 'oauth_completion') and TTL (10 min), plus helpers to set it (httpOnly, Secure in production, SameSite=Lax, path '/') when a pending registration is created in the signIn callback, and to read/clear it. Raw token lives in this cookie (the browser binding); the URL carries a separate opaque lookup token OR the same token — design: the cookie holds the raw token, so the token is bound to the browser and never needs to appear in the URL. The page looks up by the cookie-held token; the URL carries no secret. Clear the cookie after successful completion.
*Lines: new file*

### 10. `src/lib/public-paths.ts`
Add '/complete-registration' to PUBLIC_PATHS so the page is reachable pre-session and middleware agrees with the signIn redirect target.
*Lines: PUBLIC_PATHS array*

### 11. `src/components/forms/login-form.tsx`
Add OAuthExpired to oauthErrorMessages with a clear message, e.g. 'Your sign-up link has expired or was already used. Please sign in with Google again.'
*Lines: oauthErrorMessages map*

### 12. `tests/helpers/fake-pending-oauth-store.ts`
New in-memory PendingOAuthStore mirroring the Prisma semantics (standalone users list + pending rows), supporting findByTokenHash, create, deleteByTokenHash (single-use), deleteExpired, findUserByEmail (case-insensitive), createUserWithAccount, and transaction(fn)=>fn(store). Models conflict re-check and atomic consume+create.
*Lines: new file*

### 13. `tests/pending-oauth-registration.test.ts`
New test suite using the fake store (no Prisma mocking) covering every listed test case.
*Lines: new file*

## Test Plan

## Edge Cases
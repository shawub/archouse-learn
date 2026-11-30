import { z } from 'zod'
import type { RateLimitOptions } from '@/lib/rate-limit'
import { generateToken, hashToken } from '@/lib/password-reset'
import {
  completeRegistrationUrl,
  decideOAuthSignIn,
  isEmailVerified,
  loginErrorUrl,
  normalizeEmail,
  type OAuthSignInInput,
} from '@/lib/oauth-policy'

// Completing an OAuth sign-up inline: after a new user with a provider-verified
// email finishes OAuth, we hold their identity in a short-lived pending
// registration and ask only for their role on /complete-registration.
//
// Security model
// - The token is 32 bytes from the CSPRNG (base64url). Only its SHA-256 hash is
//   stored, as the PendingOAuthRegistration key. The raw token is never stored
//   and never logged.
// - The raw token is carried only in an httpOnly, SameSite=Lax (Secure in
//   production) binding cookie. The /complete-registration URL carries no
//   secret, so nothing sensitive reaches browser history, referrers or access
//   logs. Any `token` query parameter (e.g. from an old link) is ignored and is
//   never treated as a credential.
// - The cookie is cleared once the token is used, and on expiry or failure.
// - It is single-use with a 10-minute TTL, and it is consumed in the same
//   transaction that creates the User and Account.
// - Nothing is ever linked to an existing account: if the email is already
//   taken (including by a password account) we refuse, at callback time and
//   again inside the submit transaction.
// - Provider access/refresh tokens are never stored on the pending row.
//
// Provider-agnostic: Google uses it today; Microsoft can reuse it unchanged
// because the policy only relies on `isEmailVerified`.
//
// Database access goes through `PendingOAuthStore` so the flow can be
// unit-tested without Postgres; the Prisma store lives in
// `pending-oauth-registration-store.ts`.

export const PENDING_TTL_MS = 10 * 60 * 1000

export const RATE_LIMITS = {
  ip: { limit: 10, windowMs: 15 * 60 * 1000 },
} as const

export const ROLES = ['TEACHER', 'STUDENT'] as const
export type CompletionRole = (typeof ROLES)[number]
const roleSchema = z.enum(ROLES)

export { generateToken, hashToken }

// ─── Storage ──────────────────────────────────────────────────────────────────

export type PendingRegistrationRecord = {
  id: string
  tokenHash: string
  provider: string
  providerAccountId: string
  name: string | null
  email: string
  expiresAt: Date
}

export type CreatedUser = { id: string; email: string; name: string | null; role: CompletionRole }

/** Thrown by a store when the email or provider account was taken concurrently (unique violation). */
export class PendingConflictError extends Error {
  constructor() {
    super('Email or provider account already in use')
    this.name = 'PendingConflictError'
  }
}

export interface PendingOAuthStore {
  findByTokenHash(tokenHash: string): Promise<PendingRegistrationRecord | null>
  create(data: Omit<PendingRegistrationRecord, 'id'>): Promise<void>
  /** Deletes the row only if it is still unexpired. Returns whether exactly one row was consumed. */
  deleteByTokenHash(tokenHash: string, now: Date): Promise<boolean>
  deleteExpired(now: Date): Promise<void>
  /** Case-insensitive lookup across every account type. */
  findUserByEmail(email: string): Promise<{ id: string } | null>
  /** Creates the User and its linked OAuth Account together. May throw PendingConflictError. */
  createUserWithAccount(data: {
    name: string | null
    email: string
    role: CompletionRole
    provider: string
    providerAccountId: string
  }): Promise<CreatedUser>
  transaction<T>(fn: (tx: PendingOAuthStore) => Promise<T>): Promise<T>
}

// ─── Starting a pending registration (OAuth callback) ────────────────────────

export type CreatePendingResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'unverified' | 'conflict' }

/** Opens a pending registration and returns the raw token. Refuses unverified or already-used emails. */
export async function createPendingRegistration(
  store: PendingOAuthStore,
  input: { provider: string; providerAccountId: string; name: string | null; email: string; emailVerified: boolean },
  now: Date = new Date(),
): Promise<CreatePendingResult> {
  if (!input.emailVerified) return { ok: false, reason: 'unverified' }
  const email = normalizeEmail(input.email)
  if (!email) return { ok: false, reason: 'unverified' }

  await store.deleteExpired(now)
  if (await store.findUserByEmail(email)) return { ok: false, reason: 'conflict' }

  const token = generateToken()
  await store.create({
    tokenHash: hashToken(token),
    provider: input.provider,
    providerAccountId: input.providerAccountId,
    name: input.name,
    email,
    expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
  })
  return { ok: true, token }
}

export type OAuthSignInDeps = {
  store: PendingOAuthStore
  /** Sets the browser-binding cookie holding the raw token. */
  setBindingCookie: (token: string, expires: Date) => Promise<void> | void
  now?: () => Date
}

/**
 * Everything the Auth.js signIn callback does once the database lookups are
 * done. Returns `true` to let Auth.js continue, or a URL to redirect to.
 */
export async function resolveOAuthSignIn(input: OAuthSignInInput, deps: OAuthSignInDeps): Promise<true | string> {
  const decision = decideOAuthSignIn(input)
  if (decision.action === 'allow') return true
  if (decision.action === 'redirect') return decision.to

  const now = deps.now?.() ?? new Date()
  const result = await createPendingRegistration(
    deps.store,
    {
      provider: input.provider,
      providerAccountId: input.providerAccountId,
      name: decision.name,
      email: decision.email,
      emailVerified: isEmailVerified(input.profile),
    },
    now,
  )
  if (!result.ok) {
    return result.reason === 'conflict'
      ? loginErrorUrl('OAuthEmailInUse', decision.email)
      : loginErrorUrl('OAuthEmailNotVerified', decision.email)
  }
  await deps.setBindingCookie(result.token, new Date(now.getTime() + PENDING_TTL_MS))
  return completeRegistrationUrl()
}

// ─── Looking up / completing ─────────────────────────────────────────────────

const isToken = (value: unknown): value is string => typeof value === 'string' && value !== ''

/**
 * Read-only lookup for rendering the completion page, keyed by the binding
 * cookie alone. Never consumes the token. Opportunistically deletes expired rows.
 */
export async function findPendingRegistration(
  store: PendingOAuthStore,
  input: { cookieToken: unknown },
  now: Date = new Date(),
): Promise<PendingRegistrationRecord | null> {
  if (!isToken(input.cookieToken)) return null
  const record = await store.findByTokenHash(hashToken(input.cookieToken))
  await store.deleteExpired(now)
  if (!record || record.expiresAt.getTime() <= now.getTime()) return null
  return record
}

export type CompletionPageResult =
  | { ok: true; pending: PendingRegistrationRecord }
  | { ok: false; redirectTo: string }

/**
 * Everything the /complete-registration page decides. It takes only the
 * binding cookie: a `token` query parameter is never read, so an old link
 * without the cookie always ends at /login?error=OAuthExpired.
 */
export async function loadCompletionPage(
  store: PendingOAuthStore,
  input: { cookieToken: unknown },
  now: Date = new Date(),
): Promise<CompletionPageResult> {
  const pending = await findPendingRegistration(store, { cookieToken: input.cookieToken }, now)
  return pending ? { ok: true, pending } : { ok: false, redirectTo: loginErrorUrl('OAuthExpired') }
}

export type CompleteResult =
  | { ok: true; user: CreatedUser }
  | { ok: false; reason: 'invalid' | 'expired' | 'conflict' | 'invalid-role'; email?: string }

/**
 * Consumes the pending token and creates the User + Account in one
 * transaction. The token is claimed with a conditional delete, so two
 * concurrent submissions can't both succeed.
 */
export async function completeRegistration(
  store: PendingOAuthStore,
  input: { cookieToken: unknown; role: unknown },
  now: Date = new Date(),
): Promise<CompleteResult> {
  const role = roleSchema.safeParse(input.role)
  if (!role.success) return { ok: false, reason: 'invalid-role' }

  if (!isToken(input.cookieToken)) return { ok: false, reason: 'invalid' }
  const tokenHash = hashToken(input.cookieToken)

  const record = await store.findByTokenHash(tokenHash)
  await store.deleteExpired(now)
  if (!record) return { ok: false, reason: 'invalid' }
  if (record.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' }

  try {
    return await store.transaction(async (tx): Promise<CompleteResult> => {
      // Single use: whoever deletes the row owns the registration.
      if (!(await tx.deleteByTokenHash(tokenHash, now))) return { ok: false, reason: 'invalid' }
      // Re-check: the email may have been registered since the callback.
      if (await tx.findUserByEmail(record.email)) return { ok: false, reason: 'conflict', email: record.email }
      const user = await tx.createUserWithAccount({
        name: record.name,
        email: record.email,
        role: role.data,
        provider: record.provider,
        providerAccountId: record.providerAccountId,
      })
      return { ok: true, user }
    })
  } catch (err) {
    if (err instanceof PendingConflictError) return { ok: false, reason: 'conflict', email: record.email }
    throw err
  }
}

// ─── Internal 'oauth-completion' Credentials provider ────────────────────────

export type AuthorizeCompletionDeps = {
  store: PendingOAuthStore
  checkRateLimit: (key: string, opts: RateLimitOptions) => { allowed: boolean }
  now?: () => Date
}

export type AuthorizeCompletionResult = CompleteResult | { ok: false; reason: 'rate-limited'; email?: string }

const completionCredentialsSchema = z.object({ role: z.unknown() })

/**
 * The core of the 'oauth-completion' provider's authorize(). It reads only
 * `role` from the submitted credentials (anything else, such as a token, an
 * email or a password, is ignored) and takes the pending token from the
 * binding cookie alone. It succeeds only for a valid, unexpired, unused
 * pending token. It can never sign in an existing user: it only returns the
 * user it just created.
 */
export async function authorizeOAuthCompletion(
  input: { credentials: unknown; cookieToken: string | undefined; ip: string },
  deps: AuthorizeCompletionDeps,
): Promise<AuthorizeCompletionResult> {
  const now = deps.now?.() ?? new Date()
  const limited = deps.checkRateLimit(`oauth-completion:ip:${input.ip}`, { ...RATE_LIMITS.ip, now: now.getTime() })
  if (!limited.allowed) return { ok: false, reason: 'rate-limited' }

  const parsed = completionCredentialsSchema.safeParse(input.credentials)
  if (!parsed.success) return { ok: false, reason: 'invalid' }

  const result = await completeRegistration(
    deps.store,
    { cookieToken: input.cookieToken, role: parsed.data.role },
    now,
  )
  if (!result.ok) console.warn(`[oauth-completion] rejected: ${result.reason}`)
  return result
}

export type RunCompletionDeps = AuthorizeCompletionDeps & {
  readCookie: () => Promise<string | undefined> | string | undefined
  clearCookie: () => Promise<void> | void
}

/**
 * The provider's authorize() with cookie handling: reads the token from the
 * binding cookie, and clears the cookie once the token is used, and on expiry
 * or any other terminal failure (unknown/used token, conflict, unexpected
 * error). The cookie is kept only for `invalid-role` and `rate-limited`, where
 * the token is still valid and the user can simply try again. Unexpected
 * errors are logged and reported as `invalid`; the raw token is never logged.
 */
export async function runOAuthCompletion(
  input: { credentials: unknown; ip: string },
  deps: RunCompletionDeps,
): Promise<AuthorizeCompletionResult> {
  let result: AuthorizeCompletionResult
  try {
    const cookieToken = await deps.readCookie()
    result = await authorizeOAuthCompletion({ credentials: input.credentials, cookieToken, ip: input.ip }, deps)
  } catch (err) {
    console.error('[oauth-completion] failed to complete registration', err)
    result = { ok: false, reason: 'invalid' }
  }
  if (result.ok || (result.reason !== 'invalid-role' && result.reason !== 'rate-limited')) await deps.clearCookie()
  return result
}

/** Where the completion action sends the user for each failure. */
export function completionFailureUrl(reason: Exclude<AuthorizeCompletionResult, { ok: true }>['reason'], email?: string) {
  return reason === 'conflict' ? loginErrorUrl('OAuthEmailInUse', email) : loginErrorUrl('OAuthExpired')
}

export function dashboardFor(role: CompletionRole) {
  return role === 'STUDENT' ? '/student/dashboard' : '/teacher/dashboard'
}

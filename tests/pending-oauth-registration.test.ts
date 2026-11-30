import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { OAuthSignInInput } from '@/lib/oauth-policy'
import { COMPLETE_REGISTRATION_PATH } from '@/lib/oauth-policy'
import { isPublicPath } from '@/lib/public-paths'
import { createRateLimiter } from '@/lib/rate-limit'
import {
  PENDING_TTL_MS,
  RATE_LIMITS,
  authorizeOAuthCompletion,
  completeRegistration,
  completionFailureUrl,
  createPendingRegistration,
  dashboardFor,
  findPendingRegistration,
  hashToken,
  loadCompletionPage,
  resolveOAuthSignIn,
  runOAuthCompletion,
  type AuthorizeCompletionDeps,
  type RunCompletionDeps,
} from '@/lib/pending-oauth-registration'
import { createFakePendingStore, type FakeUser } from './helpers/fake-pending-oauth-store'

const T0 = new Date('2026-11-30T09:00:00Z')
const later = (ms: number) => new Date(T0.getTime() + ms)

const googleSignIn: OAuthSignInInput = {
  provider: 'google',
  providerAccountId: 'g-123',
  profile: { email: 'New.Teacher@School.uk', name: 'Nia Teacher', email_verified: true },
  intent: { source: 'login' },
  userByAccount: null,
  userByEmail: null,
}

function setup(users: FakeUser[] = []) {
  const fake = createFakePendingStore(users)
  const cookies: { token: string; expires: Date }[] = []
  const limiter = createRateLimiter()
  const signInDeps = {
    store: fake.store,
    setBindingCookie: (token: string, expires: Date) => void cookies.push({ token, expires }),
    now: () => T0,
  }
  const authDeps: AuthorizeCompletionDeps = { store: fake.store, checkRateLimit: limiter.checkRateLimit, now: () => T0 }
  return { ...fake, cookies, signInDeps, authDeps }
}

/** Runs the OAuth callback and returns the redirect URL and the token set in the binding cookie. */
async function startCompletion(ctx: ReturnType<typeof setup>, input: OAuthSignInInput = googleSignIn) {
  const to = await resolveOAuthSignIn(input, ctx.signInDeps)
  assert.equal(typeof to, 'string')
  const url = new URL(to as string, 'http://x')
  const cookie = ctx.cookies.at(-1)!.token
  return { url, token: cookie, cookie }
}

/** A browser cookie jar for runOAuthCompletion: tracks reads and clears. */
function cookieJar(ctx: ReturnType<typeof setup>, value: string | undefined) {
  const jar = { value, cleared: 0 }
  const deps: RunCompletionDeps = {
    ...ctx.authDeps,
    readCookie: () => jar.value,
    clearCookie: () => {
      jar.value = undefined
      jar.cleared++
    },
  }
  return { jar, deps }
}

function captureConsole() {
  const lines: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const originals = methods.map(m => console[m])
  for (const m of methods) console[m] = (...args: unknown[]) => void lines.push(args.map(a => String(a instanceof Error ? a.stack : typeof a === 'object' ? JSON.stringify(a) : a)).join(' '))
  return {
    lines,
    restore: () => methods.forEach((m, i) => (console[m] = originals[i])),
  }
}

// ─── Callback ─────────────────────────────────────────────────────────────────

test('a new verified Google user is redirected to plain /complete-registration; the token is only in the cookie', async () => {
  const ctx = setup()
  const { url, token } = await startCompletion(ctx)

  assert.equal(url.pathname, '/complete-registration')
  assert.equal(url.pathname, COMPLETE_REGISTRATION_PATH)
  assert.equal(url.search, '', 'the redirect carries no query string at all')
  assert.equal(url.searchParams.get('token'), null)
  assert.ok(!url.href.includes(token), 'the raw token is not in the URL')
  assert.ok(isPublicPath(url.pathname), 'middleware must let the completion page through')
  assert.match(token, /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url')
  assert.equal(ctx.cookies[0].expires.getTime(), T0.getTime() + PENDING_TTL_MS)

  const rows = ctx.pending()
  assert.equal(rows.length, 1)
  assert.deepEqual(
    { ...rows[0], id: undefined },
    {
      id: undefined,
      tokenHash: hashToken(token),
      provider: 'google',
      providerAccountId: 'g-123',
      name: 'Nia Teacher',
      email: 'new.teacher@school.uk',
      expiresAt: later(PENDING_TTL_MS),
    },
  )
  assert.ok(!JSON.stringify(rows).includes(token), 'raw token is never stored')
  assert.equal(ctx.users.length, 0, 'no user is created until the role is chosen')
})

test('each sign-in gets a different random token', async () => {
  const ctx = setup()
  const a = await startCompletion(ctx)
  const b = await startCompletion(ctx)
  assert.notEqual(a.token, b.token)
})

test('an unverified email creates no pending row and keeps the existing /register path', async () => {
  const ctx = setup()
  const to = await resolveOAuthSignIn(
    { ...googleSignIn, profile: { ...googleSignIn.profile, email_verified: false } },
    ctx.signInDeps,
  )
  assert.match(to as string, /^\/register\?/)
  assert.equal(ctx.pending().length, 0)
  assert.equal(ctx.cookies.length, 0)

  // The core refuses on its own too.
  const direct = await createPendingRegistration(
    ctx.store,
    { provider: 'google', providerAccountId: 'g-9', name: null, email: 'x@school.uk', emailVerified: false },
    T0,
  )
  assert.deepEqual(direct, { ok: false, reason: 'unverified' })
  assert.equal(ctx.pending().length, 0)
})

test('email conflict at callback time is refused without creating or linking anything', async () => {
  // e.g. a password account registered between the callback lookups and the pending insert.
  const ctx = setup([{ id: 'pw', email: 'NEW.TEACHER@school.uk', name: 'Existing', role: 'TEACHER', passwordHash: 'h' }])
  const to = await resolveOAuthSignIn(googleSignIn, ctx.signInDeps)
  const url = new URL(to as string, 'http://x')
  assert.equal(url.pathname, '/login')
  assert.equal(url.searchParams.get('error'), 'OAuthEmailInUse')
  assert.equal(ctx.pending().length, 0)
  assert.equal(ctx.cookies.length, 0)
  assert.equal(ctx.accounts.length, 0)
})

test('/register?oauth=1 flow is unchanged: register intent signs in directly with no pending row', async () => {
  const ctx = setup()
  for (const role of ['TEACHER', 'STUDENT'] as const) {
    const result = await resolveOAuthSignIn({ ...googleSignIn, intent: { source: 'register', role } }, ctx.signInDeps)
    assert.equal(result, true)
  }
  assert.equal(ctx.pending().length, 0)
  assert.equal(ctx.cookies.length, 0)
})

test('existing users still sign in as before', async () => {
  const ctx = setup()
  assert.equal(await resolveOAuthSignIn({ ...googleSignIn, userByAccount: { id: 'u1' } }, ctx.signInDeps), true)
  assert.equal(ctx.pending().length, 0)
})

test('expired rows are deleted opportunistically on create and on lookup', async () => {
  const ctx = setup()
  await startCompletion(ctx)
  ctx.signInDeps.now = () => later(PENDING_TTL_MS + 1)
  await startCompletion(ctx, { ...googleSignIn, providerAccountId: 'g-2', profile: { ...googleSignIn.profile, email: 'b@school.uk' } })
  assert.equal(ctx.pending().length, 1, 'the expired row was removed when the new one was created')

  const { token } = await startCompletion(ctx, { ...googleSignIn, providerAccountId: 'g-3', profile: { ...googleSignIn.profile, email: 'c@school.uk' } })
  assert.equal(ctx.pending().length, 2)
  assert.equal(await findPendingRegistration(ctx.store, { cookieToken: token }, later(3 * PENDING_TTL_MS)), null)
  assert.equal(ctx.pending().length, 0, 'lookup removed the expired rows')
})

// ─── Completion page ──────────────────────────────────────────────────────────

test('the page lookup reads the cookie alone, shows the pending name and does not consume the token', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  const record = await findPendingRegistration(ctx.store, { cookieToken: cookie }, T0)
  assert.equal(record?.name, 'Nia Teacher')
  const page = await loadCompletionPage(ctx.store, { cookieToken: cookie }, T0)
  assert.equal(page.ok && page.pending.email, 'new.teacher@school.uk')
  assert.equal(ctx.pending().length, 1)
})

test('the page redirects to OAuthExpired for a missing, unknown, expired or used cookie', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  const expired = { ok: false, redirectTo: '/login?error=OAuthExpired' }

  for (const cookieToken of [undefined, '', 'not-a-real-token']) {
    assert.deepEqual(await loadCompletionPage(ctx.store, { cookieToken }, T0), expired)
  }
  assert.deepEqual(await loadCompletionPage(ctx.store, { cookieToken: cookie }, later(PENDING_TTL_MS)), expired)

  const used = await startCompletion(ctx, { ...googleSignIn, providerAccountId: 'g-2', profile: { ...googleSignIn.profile, email: 'b@school.uk' } })
  assert.equal((await completeRegistration(ctx.store, { cookieToken: used.cookie, role: 'STUDENT' }, T0)).ok, true)
  assert.deepEqual(await loadCompletionPage(ctx.store, { cookieToken: used.cookie }, T0), expired)
})

test('a ?token= query parameter from an old link is ignored: without the cookie it is OAuthExpired', async () => {
  const ctx = setup()
  const { token } = await startCompletion(ctx)
  // An old-style link carrying the valid token in the URL.
  const oldLink = new URL(`${COMPLETE_REGISTRATION_PATH}?${new URLSearchParams({ token })}`, 'http://x')
  assert.equal(oldLink.searchParams.get('token'), token)

  // The page takes only the cookie; there is no way to pass the query token in.
  assert.deepEqual(await loadCompletionPage(ctx.store, { cookieToken: undefined }, T0), {
    ok: false,
    redirectTo: '/login?error=OAuthExpired',
  })
  // Submitting it as a credential to the provider is ignored too.
  const { jar, deps } = cookieJar(ctx, undefined)
  const result = await runOAuthCompletion({ credentials: { token, role: 'STUDENT' }, ip: '1.1.1.1' }, deps)
  assert.deepEqual(result, { ok: false, reason: 'invalid' })
  assert.equal(completionFailureUrl('invalid'), '/login?error=OAuthExpired')
  assert.equal(jar.cleared, 1)
  assert.equal(ctx.users.length, 0)
  assert.equal(ctx.pending().length, 1, 'the pending row is untouched')
})

// ─── Submit ───────────────────────────────────────────────────────────────────

test('a valid completion creates the User and Account, uses up the token and returns the user to sign in', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)

  const result = await authorizeOAuthCompletion(
    { credentials: { role: 'TEACHER', callbackUrl: '/' }, cookieToken: cookie, ip: '1.1.1.1' },
    ctx.authDeps,
  )
  assert.equal(result.ok, true)
  const user = (result as { ok: true; user: { id: string; email: string; name: string | null; role: string } }).user
  assert.deepEqual({ ...user, id: undefined }, { id: undefined, email: 'new.teacher@school.uk', name: 'Nia Teacher', role: 'TEACHER' })

  assert.equal(ctx.users.length, 1)
  assert.deepEqual(ctx.accounts, [{ userId: user.id, type: 'oauth', provider: 'google', providerAccountId: 'g-123' }])
  assert.equal(ctx.pending().length, 0, 'token consumed')
  assert.equal(dashboardFor('TEACHER'), '/teacher/dashboard')
  assert.equal(dashboardFor('STUDENT'), '/student/dashboard')
})

test('a reused token is rejected and creates nothing more', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  assert.equal((await completeRegistration(ctx.store, { cookieToken: cookie, role: 'STUDENT' }, T0)).ok, true)
  assert.deepEqual(await completeRegistration(ctx.store, { cookieToken: cookie, role: 'STUDENT' }, T0), {
    ok: false,
    reason: 'invalid',
  })
  assert.equal(ctx.users.length, 1)
  assert.equal(ctx.accounts.length, 1)
})

test('concurrent submissions: only one wins the single-use token', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  const results = await Promise.all([
    completeRegistration(ctx.store, { cookieToken: cookie, role: 'STUDENT' }, T0),
    completeRegistration(ctx.store, { cookieToken: cookie, role: 'TEACHER' }, T0),
  ])
  assert.equal(results.filter(r => r.ok).length, 1)
  assert.equal(ctx.users.length, 1)
})

test('an expired token is rejected', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  const result = await completeRegistration(ctx.store, { cookieToken: cookie, role: 'STUDENT' }, later(PENDING_TTL_MS))
  assert.deepEqual(result, { ok: false, reason: 'expired' })
  assert.equal(ctx.users.length, 0)
  assert.equal(ctx.pending().length, 0, 'expired row removed on lookup')
})

test('a tampered (unknown) cookie token is rejected', async () => {
  const ctx = setup()
  const { token } = await startCompletion(ctx)
  const tampered = (token[0] === 'A' ? 'B' : 'A') + token.slice(1)
  const result = await completeRegistration(ctx.store, { cookieToken: tampered, role: 'STUDENT' }, T0)
  assert.deepEqual(result, { ok: false, reason: 'invalid' })
  assert.equal(ctx.users.length, 0)
  assert.equal(ctx.pending().length, 1)
})

test('a missing or non-string cookie is rejected', async () => {
  const ctx = setup()
  await startCompletion(ctx)
  for (const cookieToken of [undefined, '', null, 42]) {
    const result = await completeRegistration(ctx.store, { cookieToken, role: 'STUDENT' }, T0)
    assert.deepEqual(result, { ok: false, reason: 'invalid' })
  }
  assert.equal(ctx.users.length, 0)
  assert.equal(ctx.pending().length, 1)
})

// ─── Provider authorize() with the binding cookie ─────────────────────────────

test('provider: a valid cookie completes registration, uses up the token and clears the cookie', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  const { jar, deps } = cookieJar(ctx, cookie)

  const result = await runOAuthCompletion({ credentials: { role: 'STUDENT' }, ip: '1.1.1.1' }, deps)
  assert.equal(result.ok, true)
  assert.equal(ctx.users.length, 1)
  assert.equal(ctx.accounts.length, 1)
  assert.equal(ctx.pending().length, 0, 'token consumed')
  assert.equal(jar.cleared, 1)
  assert.equal(jar.value, undefined, 'cookie cleared')
})

test('provider: missing, unknown, expired or reused cookie tokens are rejected and the cookie is cleared', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)

  // Missing / unknown.
  for (const value of [undefined, 'not-a-real-token']) {
    const { jar, deps } = cookieJar(ctx, value)
    assert.deepEqual(await runOAuthCompletion({ credentials: { role: 'STUDENT' }, ip: '1.1.1.1' }, deps), { ok: false, reason: 'invalid' })
    assert.equal(jar.cleared, 1)
  }

  // Expired.
  {
    const { jar, deps } = cookieJar(ctx, cookie)
    const result = await runOAuthCompletion({ credentials: { role: 'STUDENT' }, ip: '1.1.1.1' }, { ...deps, now: () => later(PENDING_TTL_MS) })
    assert.deepEqual(result, { ok: false, reason: 'expired' })
    assert.equal(jar.cleared, 1)
    assert.equal(jar.value, undefined)
  }

  // Reused: the browser kept a copy of the cookie and replays it.
  const fresh = await startCompletion(ctx, { ...googleSignIn, providerAccountId: 'g-2', profile: { ...googleSignIn.profile, email: 'b@school.uk' } })
  const first = cookieJar(ctx, fresh.cookie)
  assert.equal((await runOAuthCompletion({ credentials: { role: 'STUDENT' }, ip: '1.1.1.1' }, first.deps)).ok, true)
  const replay = cookieJar(ctx, fresh.cookie)
  assert.deepEqual(await runOAuthCompletion({ credentials: { role: 'STUDENT' }, ip: '1.1.1.1' }, replay.deps), { ok: false, reason: 'invalid' })
  assert.equal(replay.jar.cleared, 1)
  assert.equal(ctx.users.length, 1)
})

test('provider: conflict and unexpected errors clear the cookie; an invalid role or rate limit keeps it for a retry', async () => {
  const users: FakeUser[] = []
  const ctx = setup(users)
  const { cookie } = await startCompletion(ctx)

  const badRole = cookieJar(ctx, cookie)
  assert.deepEqual(await runOAuthCompletion({ credentials: { role: 'ADMIN' }, ip: '1.1.1.1' }, badRole.deps), { ok: false, reason: 'invalid-role' })
  assert.equal(badRole.jar.cleared, 0)

  const limited = cookieJar(ctx, cookie)
  const blocked = await runOAuthCompletion(
    { credentials: { role: 'STUDENT' }, ip: '1.1.1.1' },
    { ...limited.deps, checkRateLimit: () => ({ allowed: false }) },
  )
  assert.deepEqual(blocked, { ok: false, reason: 'rate-limited' })
  assert.equal(limited.jar.cleared, 0)

  const capture = captureConsole()
  const broken = cookieJar(ctx, cookie)
  let thrown
  try {
    thrown = await runOAuthCompletion(
      { credentials: { role: 'STUDENT' }, ip: '1.1.1.1' },
      { ...broken.deps, store: { ...ctx.store, findByTokenHash: async () => { throw new Error('db down') } } },
    )
  } finally {
    capture.restore()
  }
  assert.deepEqual(thrown, { ok: false, reason: 'invalid' })
  assert.equal(broken.jar.cleared, 1)
  for (const line of capture.lines) assert.ok(!line.includes(cookie), 'token not logged on unexpected errors')

  users.push({ id: 'pw', email: 'new.teacher@school.uk', name: 'Existing', role: 'STUDENT', passwordHash: 'h' })
  const conflict = cookieJar(ctx, cookie)
  const result = await runOAuthCompletion({ credentials: { role: 'STUDENT' }, ip: '1.1.1.1' }, conflict.deps)
  assert.equal(result.ok, false)
  assert.equal((result as { reason: string }).reason, 'conflict')
  assert.equal(conflict.jar.cleared, 1)
  assert.equal(ctx.accounts.length, 0)
})

test('every token failure maps to /login?error=OAuthExpired', () => {
  for (const reason of ['invalid', 'expired'] as const) {
    assert.equal(completionFailureUrl(reason), '/login?error=OAuthExpired')
  }
})

test('email conflict at submit time is refused inside the transaction without linking', async () => {
  const users: FakeUser[] = []
  const ctx = setup(users)
  const { cookie } = await startCompletion(ctx)
  // Someone registers the same email with a password before the role is submitted.
  users.push({ id: 'pw', email: 'New.Teacher@School.UK', name: 'Existing', role: 'STUDENT', passwordHash: 'h' })

  const result = await completeRegistration(ctx.store, { cookieToken: cookie, role: 'TEACHER' }, T0)
  assert.deepEqual(result, { ok: false, reason: 'conflict', email: 'new.teacher@school.uk' })
  assert.equal(ctx.accounts.length, 0, 'nothing linked to the existing account')
  assert.equal(users.length, 1)
  const url = new URL(completionFailureUrl('conflict'), 'http://x')
  assert.equal(url.searchParams.get('error'), 'OAuthEmailInUse')
})

test('a unique-constraint race on create is reported as a conflict and rolled back', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  ctx.accounts.push({ userId: 'other', type: 'oauth', provider: 'google', providerAccountId: 'g-123' })
  const result = await completeRegistration(ctx.store, { cookieToken: cookie, role: 'TEACHER' }, T0)
  assert.equal(result.ok, false)
  assert.equal((result as { reason: string }).reason, 'conflict')
  assert.equal(ctx.users.length, 0)
})

test('an invalid or missing role is rejected and the token stays usable', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  for (const role of ['ADMIN', 'teacher', '', null, undefined]) {
    const result = await completeRegistration(ctx.store, { cookieToken: cookie, role }, T0)
    assert.deepEqual(result, { ok: false, reason: 'invalid-role' })
  }
  assert.equal(ctx.users.length, 0)
  assert.equal(ctx.pending().length, 1)
  assert.equal((await completeRegistration(ctx.store, { cookieToken: cookie, role: 'STUDENT' }, T0)).ok, true)
})

test('the internal provider ignores email/password and cannot sign in an existing user', async () => {
  const ctx = setup([{ id: 'pw', email: 'teacher@school.uk', name: 'T', role: 'TEACHER', passwordHash: 'h' }])
  for (const credentials of [
    { email: 'teacher@school.uk', password: 'anything' },
    { email: 'teacher@school.uk', password: 'anything', role: 'TEACHER' },
    { token: 'guess', role: 'TEACHER' },
    null,
  ]) {
    for (const cookieToken of ['guess', undefined]) {
      const result = await authorizeOAuthCompletion({ credentials, cookieToken, ip: '1.1.1.1' }, ctx.authDeps)
      assert.equal(result.ok, false)
    }
  }
  assert.equal(ctx.users.length, 1)
  assert.equal(ctx.accounts.length, 0)
})

test('completion attempts are rate limited per IP with the existing limiter', async () => {
  const ctx = setup()
  const { cookie } = await startCompletion(ctx)
  for (let i = 0; i < RATE_LIMITS.ip.limit; i++) {
    const r = await authorizeOAuthCompletion({ credentials: { role: 'STUDENT' }, cookieToken: `wrong-${i}`, ip: '6.6.6.6' }, ctx.authDeps)
    assert.deepEqual(r, { ok: false, reason: 'invalid' })
  }
  const blocked = await authorizeOAuthCompletion({ credentials: { role: 'STUDENT' }, cookieToken: cookie, ip: '6.6.6.6' }, ctx.authDeps)
  assert.deepEqual(blocked, { ok: false, reason: 'rate-limited' })
  assert.equal(ctx.users.length, 0, 'a blocked attempt does not consume the token')

  const otherIp = await authorizeOAuthCompletion({ credentials: { role: 'STUDENT' }, cookieToken: cookie, ip: '7.7.7.7' }, ctx.authDeps)
  assert.equal(otherIp.ok, true)
})

test('the raw token never appears in logs', async () => {
  const capture = captureConsole()
  let token = ''
  try {
    const ctx = setup()
    const started = await startCompletion(ctx)
    token = started.token
    const run = (credentials: unknown, cookieToken: string | undefined, now = T0) =>
      runOAuthCompletion({ credentials, ip: '1.1.1.1' }, { ...cookieJar(ctx, cookieToken).deps, now: () => now })

    await run({ role: 'ADMIN' }, token)
    await run({ token, role: 'STUDENT' }, undefined)
    await run({ role: 'STUDENT' }, token + 'x')
    await run({ role: 'STUDENT' }, token, later(PENDING_TTL_MS + 1))
    const again = await startCompletion(ctx)
    await loadCompletionPage(ctx.store, { cookieToken: again.cookie }, T0)
    await run({ role: 'STUDENT' }, again.cookie)
    await run({ role: 'STUDENT' }, again.cookie)
    token += '|' + again.token
  } finally {
    capture.restore()
  }
  assert.ok(capture.lines.length > 0, 'failures are logged')
  for (const t of token.split('|')) {
    for (const line of capture.lines) assert.ok(!line.includes(t), `token leaked in log line: ${line}`)
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { EnvVars } from '../../scripts/db-env'
import { run } from '../../scripts/db-remove-users'
import {
  DEV_DB_URL,
  LIVE_DB_URL,
  LIVE_SECRET_PASSWORD,
  createCapture,
  createFakeRemoveDb,
  createFakeSecrets,
  emptyState,
  type FakeState,
} from '../helpers/fake-script-db'

const NOW = new Date('2026-12-04T12:00:00Z')
const TARGET = 'carol@school.org'
const LIVE_ENV: EnvVars = { LIVE_DB_SECRET_ID: 'archouse-learn/env', DATABASE_URL: DEV_DB_URL }

function seedState(opts: { pendingRequest?: boolean; processedRequest?: boolean } = { pendingRequest: true }): FakeState {
  const s = emptyState()
  s.users = [
    { id: 'u_teacher', email: 'teacher@example.com', role: 'TEACHER', createdAt: new Date('2026-11-20T00:00:00Z') },
    { id: 'u_alice', email: 'alice@example.com', role: 'STUDENT', createdAt: new Date('2026-11-20T00:00:00Z') },
    { id: 'u_bob', email: 'bob@example.com', role: 'STUDENT', createdAt: new Date('2026-11-20T00:00:00Z') },
    { id: 'u_carol', email: TARGET, role: 'TEACHER', createdAt: new Date('2026-11-21T00:00:00Z') },
    { id: 'u_dave', email: 'dave@mail.com', role: 'STUDENT', createdAt: new Date('2026-11-22T00:00:00Z') },
  ]
  s.accounts = [{ userId: 'u_carol' }, { userId: 'u_carol' }, { userId: 'u_alice' }]
  s.sessions = [{ userId: 'u_carol' }]
  s.subscriptions = [
    { subscriberId: 'u_carol', teacherId: 'u_teacher' },
    { subscriberId: 'u_alice', teacherId: 'u_carol' },
    { subscriberId: 'u_bob', teacherId: 'u_carol' },
  ]
  s.interests = [{ userId: 'u_carol' }, { userId: 'u_carol' }, { userId: 'u_carol' }]
  s.reports = [
    { id: 'r1', reporterId: 'u_carol' },
    { id: 'r2', reporterId: 'u_alice' },
  ]
  s.pendingOAuth = [{ email: TARGET }, { email: 'someone@else.com' }]
  if (opts.processedRequest) {
    s.deletionRequests.push({ id: 'dr_old', userId: 'u_carol', status: 'processed', requestedAt: new Date('2026-11-01T00:00:00Z'), processedAt: new Date('2026-11-02T00:00:00Z') })
  }
  if (opts.pendingRequest) {
    s.deletionRequests.push({ id: 'dr1', userId: 'u_carol', status: 'pending', requestedAt: new Date('2026-12-01T00:00:00Z'), processedAt: null })
  }
  return s
}

type SetupOpts = {
  state?: FakeState
  env?: EnvVars
  tty?: boolean
  answer?: string
  failOn?: string
}

function setup({ state = seedState(), env = LIVE_ENV, tty = true, answer = TARGET, failOn }: SetupOpts = {}) {
  const cap = createCapture()
  const fake = createFakeRemoveDb(state, { failOn })
  const secrets = createFakeSecrets()
  const prompts: string[] = []
  const go = (argv: string[]) =>
    run({
      argv,
      io: cap.io,
      stdinIsTTY: tty,
      prompt: async q => {
        prompts.push(q)
        return answer
      },
      prismaFactory: fake.factory,
      secretsClient: secrets.client,
      processEnv: env,
      now: () => NOW,
      operator: () => 'opsuser',
    })
  return { cap, fake, secrets, prompts, go }
}

const live = (...rest: string[]) => ['--env', 'live', '--email', TARGET, ...rest]

// ─── Live guards ─────────────────────────────────────────────────────────────

test('live: --all is refused with a non-zero exit and no connection', async () => {
  const { cap, fake, secrets, go } = setup()
  assert.equal(await go(['--env', 'live', '--all']), 1)
  assert.equal(await go(['--env', 'live', '--all', '--confirm']), 1)
  assert.match(cap.stderr.join('\n'), /--all is not allowed with --env live/)
  assert.equal(secrets.calls.length, 0)
  assert.equal(fake.factoryCalls.length, 0)
})

test('live: refuses to run when CI is set (dry run and confirm)', async () => {
  for (const argv of [live(), live('--confirm')]) {
    const { cap, fake, secrets, go } = setup({ env: { ...LIVE_ENV, CI: 'true' } })
    assert.equal(await go(argv), 1)
    assert.match(cap.stderr.join('\n'), /CI env var is set/)
    assert.equal(secrets.calls.length, 0)
    assert.equal(fake.factoryCalls.length, 0)
  }
})

test('live: fetches DATABASE_URL from Secrets Manager with SSL, never prints it', async () => {
  const { cap, fake, secrets, go } = setup()
  assert.equal(await go(live()), 0)
  assert.deepEqual(secrets.calls, ['archouse-learn/env'])
  assert.deepEqual(fake.factoryCalls, [{ connectionString: LIVE_DB_URL, ssl: true }])
  assert.ok(!cap.all().includes(LIVE_SECRET_PASSWORD))
  assert.ok(!cap.all().includes('rds.amazonaws.com'))
})

// ─── Dry run ─────────────────────────────────────────────────────────────────

test('live: dry run (no --confirm) lists exactly what would be removed and writes nothing', async () => {
  const before = seedState()
  const { cap, fake, prompts, go } = setup({ state: before })
  assert.equal(await go(live()), 0)
  assert.equal(fake.writes.length, 0)
  assert.equal(fake.transactionCount(), 0)
  assert.equal(prompts.length, 0)
  assert.deepEqual(fake.state(), before)
  assert.ok(fake.isDisconnected())

  const out = cap.stdout.join('\n')
  assert.match(out, /User to delete: id=u_carol role=TEACHER/)
  assert.match(out, /Account rows \(cascade\):\s+2/)
  assert.match(out, /Session rows \(cascade\):\s+1/)
  assert.match(out, /Subscriptions as subscriber \(cascade\):\s+1/)
  assert.match(out, /Subscriptions as teacher \(cascade\):\s+2/)
  assert.match(out, /UserInterest rows \(cascade\):\s+3/)
  assert.match(out, /ContentReport rows authored \(reporter nulled, report kept\): 1/)
  assert.match(out, /PendingOAuthRegistration rows for email:\s+1/)
  assert.match(out, /DeletionRequest id=dr1 status=pending .* mark processed/)
  assert.match(out, /DRY RUN — no changes made/)
})

test('live: dry run with no pending DeletionRequest notes that --no-request will be needed', async () => {
  const { cap, fake, go } = setup({ state: seedState({}) })
  assert.equal(await go(live()), 0)
  assert.equal(fake.writes.length, 0)
  assert.match(cap.stdout.join('\n'), /DeletionRequest: none/)
  assert.match(cap.stdout.join('\n'), /require --no-request/)
})

// ─── Confirmation gates ──────────────────────────────────────────────────────

test('live: --confirm with a mismatched typed email aborts with no writes', async () => {
  for (const answer of ['carol@school.org ', 'Carol@school.org', '', 'dave@mail.com']) {
    const { cap, fake, prompts, go } = setup({ answer })
    assert.equal(await go(live('--confirm')), 1, JSON.stringify(answer))
    assert.equal(prompts.length, 1)
    assert.equal(fake.writes.length, 0)
    assert.equal(fake.transactionCount(), 0)
    assert.match(cap.stderr.join('\n'), /did not match/)
  }
})

test('live: typing the email without --confirm never prompts or deletes', async () => {
  const { fake, prompts, go } = setup()
  assert.equal(await go(live()), 0)
  assert.equal(prompts.length, 0)
  assert.equal(fake.writes.length, 0)
})

test('live: refuses to delete when stdin is not a TTY', async () => {
  const { cap, fake, prompts, go } = setup({ tty: false })
  assert.equal(await go(live('--confirm')), 1)
  assert.match(cap.stderr.join('\n'), /not a TTY/)
  assert.equal(prompts.length, 0)
  assert.equal(fake.writes.length, 0)
  assert.equal(fake.factoryCalls.length, 0)
})

// ─── Seed guard ──────────────────────────────────────────────────────────────

test('seed emails are protected in both live and dev', async () => {
  for (const email of ['teacher@example.com', 'alice@example.com', 'bob@example.com', ' Bob@Example.com ']) {
    for (const argv of [
      ['--env', 'live', '--email', email],
      ['--env', 'live', '--email', email, '--confirm'],
      ['--email', email],
    ]) {
      const { cap, fake, go } = setup({ env: { ...LIVE_ENV } })
      assert.equal(await go(argv), 1, argv.join(' '))
      assert.match(cap.stderr.join('\n'), /Refusing to remove seed user/)
      assert.equal(fake.factoryCalls.length, 0)
      assert.equal(fake.writes.length, 0)
    }
  }
})

// ─── Deletion ────────────────────────────────────────────────────────────────

test('live: confirmed delete marks the pending DeletionRequest processed and deletes the user in one transaction', async () => {
  const { cap, fake, prompts, go } = setup()
  assert.equal(await go(live('--confirm')), 0)
  assert.equal(prompts.length, 1)
  assert.equal(fake.transactionCount(), 1)

  // Every write ran inside the same $transaction callback.
  assert.ok(fake.writes.length > 0)
  assert.ok(fake.writes.every(w => w.inTransaction && w.transactionId === 1))
  const ops = fake.writes.map(w => w.op)
  assert.deepEqual(ops, ['deletionRequest.update', 'contentReport.updateMany', 'pendingOAuthRegistration.deleteMany', 'user.delete'])
  const update = fake.writes[0].args
  assert.deepEqual(update, { where: { id: 'dr1' }, data: { status: 'processed', processedAt: NOW } })

  const s = fake.state()
  assert.ok(!s.users.some(u => u.id === 'u_carol'))
  assert.equal(s.accounts.length, 1)
  assert.equal(s.sessions.length, 0)
  assert.equal(s.subscriptions.length, 0)
  assert.equal(s.interests.length, 0)
  assert.deepEqual(s.reports, [{ id: 'r1', reporterId: null }, { id: 'r2', reporterId: 'u_alice' }])
  assert.deepEqual(s.pendingOAuth, [{ email: 'someone@else.com' }])
  assert.equal(s.users.length, 4)
  assert.ok(!cap.stderr.some(l => /WARNING/.test(l)))
})

test('live: an earlier processed DeletionRequest is cleared first to avoid the unique (userId, status) clash', async () => {
  const { fake, go } = setup({ state: seedState({ pendingRequest: true, processedRequest: true }) })
  assert.equal(await go(live('--confirm')), 0)
  assert.deepEqual(fake.writes.slice(0, 2).map(w => w.op), ['deletionRequest.deleteMany', 'deletionRequest.update'])
})

test('live: audit line contains timestamp, user id, counts and operator but no email', async () => {
  const { cap, go } = setup()
  assert.equal(await go(live('--confirm')), 0)
  const audit = cap.stdout.filter(l => l.includes('AUDIT'))
  assert.equal(audit.length, 1)
  assert.equal(
    audit[0],
    '[2026-12-04T12:00:00.000Z] AUDIT deleted user=u_carol accounts=2 sessions=1 subscriptions=3 interests=3 reportsNulled=1 pendingOAuth=1 deletionRequestProcessed=1 operator=opsuser',
  )
  assert.ok(!audit[0].includes('@'))
  assert.ok(!audit[0].includes('school.org'))
})

test('live: without a pending DeletionRequest, --confirm requires --no-request', async () => {
  const { cap, fake, prompts, go } = setup({ state: seedState({}) })
  assert.equal(await go(live('--confirm')), 1)
  assert.match(cap.stderr.join('\n'), /Pass --no-request/)
  assert.equal(prompts.length, 0)
  assert.equal(fake.writes.length, 0)
})

test('live: --no-request deletes with a warning and deletionRequestProcessed=0', async () => {
  const { cap, fake, go } = setup({ state: seedState({}) })
  assert.equal(await go(live('--confirm', '--no-request')), 0)
  assert.match(cap.stderr.join('\n'), /WARNING: no pending DeletionRequest/)
  assert.ok(!fake.writes.some(w => w.op === 'deletionRequest.update'))
  assert.ok(fake.writes.every(w => w.inTransaction))
  assert.match(cap.stdout.find(l => l.includes('AUDIT'))!, /deletionRequestProcessed=0/)
})

test('live: a failure mid-transaction rolls everything back and prints no audit line', async () => {
  const before = seedState()
  const { cap, fake, go } = setup({ state: before, failOn: 'user.delete' })
  assert.equal(await go(live('--confirm')), 1)
  assert.deepEqual(fake.state(), before)
  assert.ok(!cap.stdout.some(l => l.includes('AUDIT')))
  assert.match(cap.stderr.join('\n'), /no changes committed/)
  assert.ok(!cap.all().includes(LIVE_SECRET_PASSWORD))
  assert.ok(fake.isDisconnected())
})

test('live: users referenced by non-cascading rows are reported as blocked and not deleted', async () => {
  const s = seedState()
  s.courses = [{ teacherId: 'u_carol' }]
  const { cap, fake, prompts, go } = setup({ state: s })
  assert.equal(await go(live('--confirm')), 1)
  assert.match(cap.stdout.join('\n'), /BLOCKED .* courses=1/)
  assert.equal(prompts.length, 0)
  assert.equal(fake.writes.length, 0)
})

test('live: unknown email with nothing to remove exits non-zero without writes', async () => {
  const { cap, fake, go } = setup()
  assert.equal(await go(['--env', 'live', '--email', 'nobody@nowhere.com', '--confirm']), 1)
  assert.match(cap.stdout.join('\n'), /Nothing to remove/)
  assert.equal(fake.writes.length, 0)
})

// ─── Dev behaviour unchanged ─────────────────────────────────────────────────

test('dev: --email removes the user and their pending OAuth rows immediately (no confirm, no Secrets Manager)', async () => {
  const { cap, fake, secrets, prompts, go } = setup({ env: { DATABASE_URL: DEV_DB_URL }, tty: false })
  assert.equal(await go(['--email', TARGET]), 0)
  assert.equal(secrets.calls.length, 0)
  assert.deepEqual(fake.factoryCalls, [{ connectionString: DEV_DB_URL, ssl: false }])
  assert.equal(prompts.length, 0)
  assert.ok(!fake.state().users.some(u => u.email === TARGET))
  assert.deepEqual(fake.state().pendingOAuth, [{ email: 'someone@else.com' }])
  assert.deepEqual(cap.stdout, [`Removed user ${TARGET}.`, `Removed 1 pending OAuth registration(s) for ${TARGET}.`])
})

test('dev: --all removes every non-seed user and clears all pending OAuth rows', async () => {
  const { cap, fake, go } = setup({ env: { DATABASE_URL: DEV_DB_URL } })
  assert.equal(await go(['--all']), 0)
  assert.deepEqual(
    fake.state().users.map(u => u.email).sort(),
    ['alice@example.com', 'bob@example.com', 'teacher@example.com'],
  )
  assert.deepEqual(fake.state().pendingOAuth, [])
  assert.equal(cap.stdout.at(-1), 'Removed 2 non-seed user(s) and 2 pending OAuth registration(s).')
})

test('dev: --all is not blocked by CI and does not need a TTY (dev behaviour unchanged)', async () => {
  const { fake, go } = setup({ env: { DATABASE_URL: DEV_DB_URL, CI: 'true' }, tty: false })
  assert.equal(await go(['--all']), 0)
  assert.equal(fake.state().users.length, 3)
})

test('argument errors: missing target, both targets, live-only flags in dev', async () => {
  for (const argv of [[], ['--all', '--email', TARGET], ['--email', TARGET, '--confirm'], ['--env', 'live'], ['--email']]) {
    const { fake, go } = setup({ env: { DATABASE_URL: DEV_DB_URL, LIVE_DB_SECRET_ID: 'x' } })
    assert.equal(await go(argv), 2, argv.join(' '))
    assert.equal(fake.factoryCalls.length, 0)
  }
})

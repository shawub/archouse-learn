import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { EnvVars } from '../../scripts/db-env'
import { run } from '../../scripts/db-users'
import { applyOverrides, parseSecret, resolveConnection } from '../../scripts/db-connection'
import { maskEmail } from '../../scripts/db-env'
import {
  DEV_DB_URL,
  LIVE_DB_URL,
  LIVE_SECRET_PASSWORD,
  createCapture,
  createFakeSecrets,
  createFakeUsersDb,
} from '../helpers/fake-script-db'

const NOW = new Date('2026-12-04T12:00:00Z')

const USERS = [
  {
    id: 'u_teacher',
    email: 'teacher@example.com',
    name: 'Ms Teacher',
    role: 'TEACHER',
    createdAt: new Date('2026-11-20T00:00:00Z'),
    accounts: [],
  },
  {
    id: 'u_carol',
    email: 'carol@school.org',
    name: 'Carol',
    role: 'STUDENT',
    createdAt: new Date('2026-11-21T00:00:00Z'),
    accounts: [{ provider: 'google' }, { provider: 'github' }, { provider: 'google' }],
  },
]
const PENDING = [
  {
    email: 'dan@mail.com',
    provider: 'google',
    expiresAt: new Date('2026-12-04T11:00:00Z'),
    createdAt: new Date('2026-12-04T10:50:00Z'),
  },
]

function setup({ tty = true, env = { DATABASE_URL: DEV_DB_URL } as EnvVars, secret }: { tty?: boolean; env?: EnvVars; secret?: string } = {}) {
  const cap = createCapture(tty)
  const fakeDb = createFakeUsersDb(USERS, PENDING)
  const secrets = createFakeSecrets(secret)
  const go = (argv: string[]) =>
    run({
      argv,
      io: cap.io,
      stdoutIsTTY: tty,
      prismaFactory: fakeDb.factory,
      secretsClient: secrets.client,
      processEnv: env,
      now: () => NOW,
    })
  return { cap, fakeDb, secrets, go }
}

test('dev mode output format is unchanged (unmasked on a TTY, DATABASE_URL from env)', async () => {
  const { cap, fakeDb, secrets, go } = setup()
  assert.equal(await go([]), 0)
  assert.equal(secrets.calls.length, 0)
  assert.deepEqual(fakeDb.factoryCalls, [{ connectionString: DEV_DB_URL, ssl: false }])
  assert.deepEqual(cap.stdout, [
    'Users (2):',
    '  teacher@example.com  TEACHER  id=u_teacher  providers=(none)  created=2026-11-20T00:00:00.000Z',
    '  carol@school.org  STUDENT  id=u_carol  providers=github,google  created=2026-11-21T00:00:00.000Z',
    '',
    'Pending OAuth registrations (1):',
    '  dan@mail.com  provider=google  expires=2026-12-04T11:00:00.000Z  [expired]',
  ])
  assert.ok(fakeDb.isDisconnected())
})

test('live mode fetches DATABASE_URL from Secrets Manager and never prints the secret or URL', async () => {
  // DATABASE_URL in env would be the dev one — it must not be used.
  const { cap, fakeDb, secrets, go } = setup({ env: { DATABASE_URL: DEV_DB_URL, LIVE_DB_SECRET_ID: 'archouse-learn/env' } })
  assert.equal(await go(['--env', 'live']), 0)
  assert.deepEqual(secrets.calls, ['archouse-learn/env'])
  assert.deepEqual(fakeDb.factoryCalls, [{ connectionString: LIVE_DB_URL, ssl: true }])
  assert.equal(cap.stdout[0], 'Environment: live (production, read-only)')
  const out = cap.all()
  assert.ok(!out.includes(LIVE_SECRET_PASSWORD))
  assert.ok(!out.includes(LIVE_DB_URL))
  assert.ok(!out.includes('rds.amazonaws.com'))
  assert.ok(!out.includes(DEV_DB_URL))
})

test('live mode is read-only: only findMany queries are issued', async () => {
  const { fakeDb, go } = setup({ env: { LIVE_DB_SECRET_ID: 'id' } })
  assert.equal(await go(['--env', 'live']), 0)
  assert.deepEqual(fakeDb.queries, ['user.findMany', 'pendingOAuthRegistration.findMany'])
})

test('--secret-id flag takes precedence over LIVE_DB_SECRET_ID', async () => {
  const { secrets, go } = setup({ env: { LIVE_DB_SECRET_ID: 'from-env' } })
  assert.equal(await go(['--env', 'live', '--secret-id', 'arn:aws:secretsmanager:eu-west-1:1:secret:x']), 0)
  assert.deepEqual(secrets.calls, ['arn:aws:secretsmanager:eu-west-1:1:secret:x'])
})

test('live mode without a secret id fails without connecting', async () => {
  const { cap, fakeDb, go } = setup({ env: {} })
  assert.equal(await go(['--env', 'live']), 1)
  assert.equal(fakeDb.factoryCalls.length, 0)
  assert.match(cap.stderr.join('\n'), /LIVE_DB_SECRET_ID/)
})

test('host/port overrides rewrite only host and port of the fetched URL', async () => {
  const { fakeDb, go } = setup({ env: { LIVE_DB_SECRET_ID: 'id' } })
  assert.equal(await go(['--env', 'live', '--host-override', 'localhost', '--port-override', '15432']), 0)
  assert.equal(
    fakeDb.factoryCalls[0].connectionString,
    `postgresql://app:${LIVE_SECRET_PASSWORD}@localhost:15432/archouse_learn?schema=public`,
  )
})

test('--mask-emails masks every email', async () => {
  const { cap, go } = setup()
  assert.equal(await go(['--mask-emails']), 0)
  const out = cap.all()
  for (const e of ['teacher@example.com', 'carol@school.org', 'dan@mail.com']) assert.ok(!out.includes(e), e)
  assert.ok(out.includes('c***@s***.org'))
  assert.ok(out.includes('d***@m***.com'))
})

test('emails are masked by default when stdout is not a TTY', async () => {
  const { cap, go } = setup({ tty: false, env: { LIVE_DB_SECRET_ID: 'id' } })
  assert.equal(await go(['--env', 'live']), 0)
  const out = cap.all()
  assert.ok(!out.includes('carol@school.org'))
  assert.ok(out.includes('c***@s***.org'))
})

test('live-only flags are rejected in dev, and unknown/remove flags are rejected', async () => {
  for (const argv of [['--secret-id', 'x'], ['--host-override', 'localhost'], ['--all'], ['--env', 'prod']]) {
    const { fakeDb, go } = setup()
    assert.equal(await go(argv), 2, argv.join(' '))
    assert.equal(fakeDb.factoryCalls.length, 0)
  }
})

test('malformed secrets produce errors that never contain the secret', async () => {
  const bad = `{"DATABASE_URL": "${LIVE_DB_URL}"` // truncated JSON
  const { cap, go } = setup({ env: { LIVE_DB_SECRET_ID: 'id' }, secret: bad })
  assert.equal(await go(['--env', 'live']), 1)
  assert.ok(!cap.all().includes(LIVE_SECRET_PASSWORD))
})

test('parseSecret accepts a JSON secret or a raw URL', () => {
  assert.equal(parseSecret(JSON.stringify({ DATABASE_URL: LIVE_DB_URL })), LIVE_DB_URL)
  assert.equal(parseSecret(`  ${LIVE_DB_URL}\n`), LIVE_DB_URL)
  assert.throws(() => parseSecret(JSON.stringify({ OTHER: 1 })), /no DATABASE_URL/)
  assert.throws(() => parseSecret(''), /no string value/)
})

test('applyOverrides validates input and leaves the URL alone without overrides', () => {
  assert.equal(applyOverrides(LIVE_DB_URL), LIVE_DB_URL)
  assert.match(applyOverrides(LIVE_DB_URL, undefined, '6543'), /rds\.amazonaws\.com:6543\//)
  assert.throws(() => applyOverrides(LIVE_DB_URL, undefined, '99999'), /port-override/)
  assert.throws(() => applyOverrides(LIVE_DB_URL, 'evil@host'), /host-override/)
  assert.throws(() => applyOverrides('mysql://x@y/z'), /not a postgres URL/)
})

test('resolveConnection: Secrets Manager failures are reported without secret material', async () => {
  await assert.rejects(
    resolveConnection({
      env: 'live',
      secretId: 'id',
      secretsClient: { getSecretString: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' }) } },
      processEnv: {},
    }),
    /AccessDeniedException: denied/,
  )
})

test('maskEmail', () => {
  assert.equal(maskEmail('alice@example.com'), 'a***@e***.com')
  assert.equal(maskEmail('x@localhost'), 'x***@l***')
  assert.equal(maskEmail('nope'), '***')
  assert.equal(maskEmail(null), '(no email)')
})

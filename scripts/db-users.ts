// db-users — list users, their OAuth providers, and pending OAuth registrations.
//
// Usage:
//   pnpm tsx --env-file=.env scripts/db-users.ts             # dev DB (DATABASE_URL from .env)
//   pnpm tsx scripts/db-users.ts --env live [--mask-emails]   # production RDS
//       [--secret-id <id>]          # Secrets Manager secret id/ARN (or LIVE_DB_SECRET_ID)
//       [--host-override <host>]    # e.g. localhost, for an SSM port-forward/bastion tunnel
//       [--port-override <port>]    # e.g. 15432
//
// Live mode:
// - DATABASE_URL is fetched at runtime from AWS Secrets Manager using your
//   ambient AWS credentials. `.env` is not read. The secret is held in memory
//   only and is never printed or logged.
// - Production RDS is in a private subnet: open a tunnel first (SSM
//   port-forward via the bastion/NAT instance, or a bastion host) and pass
//   --host-override/--port-override for the local end. Only host and port of
//   the fetched URL are rewritten.
// - Read-only: SELECT queries only. Output goes to stdout only; no files or
//   logs are written.
//
// Emails are masked with --mask-emails, and always masked when stdout is not a
// TTY (piped or redirected), even without the flag.
//
// Operator-only: never imported by the app, never run in CI.

import { pathToFileURL } from 'node:url'
import { consoleIO, maskEmail, parseArgs, type EnvVars, type ScriptEnv, type ScriptIO } from './db-env'
import { ConnectionError, createPrismaForScript, resolveConnection, safeErrorMessage, type SecretsClient } from './db-connection'

export type UserRow = {
  id: string
  email: string | null
  name: string | null
  role: string
  createdAt: Date
  accounts: { provider: string }[]
}

export type PendingRow = {
  email: string
  provider: string
  expiresAt: Date
  createdAt: Date
}

/** The read-only subset of Prisma this script uses. */
export interface UsersDb {
  user: { findMany(args: unknown): Promise<UserRow[]> }
  pendingOAuthRegistration: { findMany(args: unknown): Promise<PendingRow[]> }
  $disconnect(): Promise<void>
}

export type UsersPrismaFactory = (connectionString: string, opts: { ssl: boolean; env: ScriptEnv }) => UsersDb

export type RunUsersOptions = {
  argv: string[]
  io?: ScriptIO
  stdoutIsTTY?: boolean
  prismaFactory?: UsersPrismaFactory
  secretsClient?: SecretsClient
  processEnv?: EnvVars
  now?: () => Date
}

const ALLOWED_FLAGS = ['env', 'secret-id', 'host-override', 'port-override', 'mask-emails'] as const

const defaultFactory: UsersPrismaFactory = (url, { ssl }) => createPrismaForScript(url, { ssl }) as unknown as UsersDb

export async function run(opts: RunUsersOptions): Promise<number> {
  const io = opts.io ?? consoleIO
  const args = parseArgs(opts.argv, ALLOWED_FLAGS)
  if (args.errors.length) {
    for (const e of args.errors) io.stderr(e)
    return 2
  }

  const mask = args.maskEmails || !opts.stdoutIsTTY
  const show = (email: string | null) => (mask ? maskEmail(email) : (email ?? '(no email)'))
  const now = (opts.now ?? (() => new Date()))()

  let connectionString: string
  try {
    connectionString = await resolveConnection({
      env: args.env,
      secretId: args.secretId,
      hostOverride: args.hostOverride,
      portOverride: args.portOverride,
      secretsClient: opts.secretsClient,
      processEnv: opts.processEnv,
    })
  } catch (err) {
    io.stderr(err instanceof ConnectionError ? err.message : 'Could not resolve the database connection.')
    return 1
  }

  const factory = opts.prismaFactory ?? defaultFactory
  const db = factory(connectionString, { ssl: args.env === 'live', env: args.env })
  try {
    // SELECT-only reads.
    const users = await db.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
        accounts: { select: { provider: true } },
      },
      orderBy: { createdAt: 'asc' },
    })
    const pending = await db.pendingOAuthRegistration.findMany({
      select: { email: true, provider: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    })

    if (args.env === 'live') io.stdout('Environment: live (production, read-only)')
    if (mask) io.stdout('Emails masked.')

    io.stdout(`Users (${users.length}):`)
    for (const u of users) {
      const providers = [...new Set(u.accounts.map(a => a.provider))].sort()
      io.stdout(
        `  ${show(u.email)}  ${u.role}  id=${u.id}  providers=${providers.length ? providers.join(',') : '(none)'}  created=${u.createdAt.toISOString()}`,
      )
    }

    io.stdout('')
    io.stdout(`Pending OAuth registrations (${pending.length}):`)
    for (const p of pending) {
      const expired = p.expiresAt.getTime() <= now.getTime() ? '  [expired]' : ''
      io.stdout(`  ${show(p.email)}  provider=${p.provider}  expires=${p.expiresAt.toISOString()}${expired}`)
    }
    return 0
  } catch (err) {
    io.stderr(`Query failed: ${safeErrorMessage(err, connectionString)}`)
    return 1
  } finally {
    await db.$disconnect()
  }
}

async function main() {
  process.exitCode = await run({ argv: process.argv.slice(2), stdoutIsTTY: Boolean(process.stdout.isTTY) })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}

// db-remove-users — remove non-seed users and their PendingOAuthRegistration rows.
//
// Usage (dev — DATABASE_URL from .env, deletes immediately as before):
//   pnpm tsx --env-file=.env scripts/db-remove-users.ts --all
//   pnpm tsx --env-file=.env scripts/db-remove-users.ts --email <addr>
//
// Usage (live — production RDS):
//   pnpm tsx scripts/db-remove-users.ts --env live --email <addr>             # DRY RUN (default)
//   pnpm tsx scripts/db-remove-users.ts --env live --email <addr> --confirm   # delete, after typed confirmation
//       [--no-request]              # required when the user has no pending DeletionRequest
//       [--secret-id <id>]          # Secrets Manager secret id/ARN (or LIVE_DB_SECRET_ID)
//       [--host-override <host>]    # e.g. localhost, for an SSM port-forward/bastion tunnel
//       [--port-override <port>]    # e.g. 15432
//
// Live mode safeguards:
// - DATABASE_URL is fetched at runtime from AWS Secrets Manager using your
//   ambient AWS credentials; `.env` is not read. The secret is held in memory
//   only and is never printed or logged.
// - Production RDS is in a private subnet: open a tunnel first (SSM
//   port-forward or bastion) and pass --host-override/--port-override for the
//   local end. Only host and port of the fetched URL are rewritten.
// - Only --email is accepted; --all is refused.
// - Refuses to run when the CI env var is set.
// - DRY RUN by default: prints exactly what would be removed and changes nothing.
// - Deleting requires --confirm, an interactive terminal (stdin TTY), and typing
//   the target email exactly at the prompt.
// - If the user has a pending DeletionRequest it is marked processed in the
//   same transaction; if not, --no-request is required and a warning printed.
// - All mutations run in one transaction; any failure rolls everything back.
// - On success prints a single audit line (timestamp, user id, counts, OS
//   operator) — never the email or other personal data.
//
// Seed emails (teacher@, alice@, bob@example.com) are protected in both envs.
//
// Operator-only: never imported by the app, never run in CI.

import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import {
  consoleIO,
  getOperator,
  isCI,
  isSeedEmail,
  parseArgs,
  SEED_EMAILS,
  type EnvVars,
  type ScriptEnv,
  type ScriptIO,
} from './db-env'
import {
  ConnectionError,
  createPrismaForScript,
  resolveConnection,
  safeErrorMessage,
  type SecretsClient,
} from './db-connection'

type Delegate = {
  findUnique?(args: unknown): Promise<any>
  findMany?(args: unknown): Promise<any[]>
  count?(args: unknown): Promise<number>
  update?(args: unknown): Promise<any>
  updateMany?(args: unknown): Promise<{ count: number }>
  delete?(args: unknown): Promise<any>
  deleteMany?(args: unknown): Promise<{ count: number }>
}

/** The subset of a Prisma client / transaction client this script uses. */
export interface RemoveTx {
  user: Required<Pick<Delegate, 'findUnique' | 'findMany' | 'delete' | 'deleteMany'>>
  account: Required<Pick<Delegate, 'count'>>
  session: Required<Pick<Delegate, 'count'>>
  subscription: Required<Pick<Delegate, 'count'>>
  userInterest: Required<Pick<Delegate, 'count'>>
  passwordResetToken: Required<Pick<Delegate, 'count'>>
  course: Required<Pick<Delegate, 'count'>>
  assignment: Required<Pick<Delegate, 'count'>>
  enrollment: Required<Pick<Delegate, 'count'>>
  lessonProgress: Required<Pick<Delegate, 'count'>>
  contentReport: Required<Pick<Delegate, 'count' | 'updateMany'>>
  pendingOAuthRegistration: Required<Pick<Delegate, 'count' | 'deleteMany'>>
  deletionRequest: Required<Pick<Delegate, 'findMany' | 'update' | 'deleteMany'>>
}

export interface RemoveDb extends RemoveTx {
  $transaction<T>(fn: (tx: RemoveTx) => Promise<T>): Promise<T>
  $disconnect(): Promise<void>
}

export type RemovePrismaFactory = (connectionString: string, opts: { ssl: boolean; env: ScriptEnv }) => RemoveDb

export type RunRemoveOptions = {
  argv: string[]
  io?: ScriptIO
  /** Asks the operator a question and resolves with the typed answer. */
  prompt?: (question: string) => Promise<string>
  stdinIsTTY?: boolean
  prismaFactory?: RemovePrismaFactory
  secretsClient?: SecretsClient
  processEnv?: EnvVars
  now?: () => Date
  operator?: () => string
}

const ALLOWED_FLAGS = [
  'env',
  'secret-id',
  'host-override',
  'port-override',
  'email',
  'all',
  'confirm',
  'no-request',
] as const

const PENDING = 'pending'
const PROCESSED = 'processed'

const defaultFactory: RemovePrismaFactory = (url, { ssl }) => createPrismaForScript(url, { ssl }) as unknown as RemoveDb

export type RemovalPlan = {
  email: string
  user: { id: string; role: string; createdAt: Date } | null
  accounts: number
  sessions: number
  subscriptionsAsSubscriber: number
  subscriptionsAsTeacher: number
  interests: number
  passwordResetTokens: number
  reportsAuthored: number
  pendingOAuth: number
  deletionRequests: { id: string; status: string; requestedAt: Date }[]
  pendingDeletionRequest: { id: string; status: string; requestedAt: Date } | null
  /** Rows that reference the user without a cascade; the delete would fail. */
  blockers: { courses: number; assignments: number; enrollments: number; lessonProgress: number }
}

/** Read-only: gathers everything that removing `email` would touch. */
export async function gatherPlan(db: RemoveTx, email: string): Promise<RemovalPlan> {
  const user = await db.user.findUnique({
    where: { email },
    select: { id: true, role: true, createdAt: true },
  })
  const pendingOAuth = await db.pendingOAuthRegistration.count({ where: { email } })
  const empty = { courses: 0, assignments: 0, enrollments: 0, lessonProgress: 0 }
  if (!user) {
    return {
      email,
      user: null,
      accounts: 0,
      sessions: 0,
      subscriptionsAsSubscriber: 0,
      subscriptionsAsTeacher: 0,
      interests: 0,
      passwordResetTokens: 0,
      reportsAuthored: 0,
      pendingOAuth,
      deletionRequests: [],
      pendingDeletionRequest: null,
      blockers: empty,
    }
  }
  const userId = user.id
  const [
    accounts,
    sessions,
    subscriptionsAsSubscriber,
    subscriptionsAsTeacher,
    interests,
    passwordResetTokens,
    reportsAuthored,
    deletionRequests,
    courses,
    assignments,
    enrollments,
    lessonProgress,
  ] = await Promise.all([
    db.account.count({ where: { userId } }),
    db.session.count({ where: { userId } }),
    db.subscription.count({ where: { subscriberId: userId } }),
    db.subscription.count({ where: { teacherId: userId } }),
    db.userInterest.count({ where: { userId } }),
    db.passwordResetToken.count({ where: { userId } }),
    db.contentReport.count({ where: { reporterId: userId } }),
    db.deletionRequest.findMany({
      where: { userId },
      select: { id: true, status: true, requestedAt: true },
      orderBy: { requestedAt: 'asc' },
    }),
    db.course.count({ where: { teacherId: userId } }),
    db.assignment.count({ where: { teacherId: userId } }),
    db.enrollment.count({ where: { studentId: userId } }),
    db.lessonProgress.count({ where: { studentId: userId } }),
  ])
  return {
    email,
    user,
    accounts,
    sessions,
    subscriptionsAsSubscriber,
    subscriptionsAsTeacher,
    interests,
    passwordResetTokens,
    reportsAuthored,
    pendingOAuth,
    deletionRequests,
    pendingDeletionRequest: deletionRequests.find(r => r.status === PENDING) ?? null,
    blockers: { courses, assignments, enrollments, lessonProgress },
  }
}

function hasBlockers(plan: RemovalPlan) {
  const b = plan.blockers
  return b.courses + b.assignments + b.enrollments + b.lessonProgress > 0
}

function printPlan(io: ScriptIO, plan: RemovalPlan) {
  if (!plan.user) {
    io.stdout('No User row with that email.')
    io.stdout(`  PendingOAuthRegistration rows to delete: ${plan.pendingOAuth}`)
    return
  }
  const u = plan.user
  io.stdout(`User to delete: id=${u.id} role=${u.role} created=${u.createdAt.toISOString()}`)
  io.stdout(`  Account rows (cascade):                    ${plan.accounts}`)
  io.stdout(`  Session rows (cascade):                    ${plan.sessions}`)
  io.stdout(`  Subscriptions as subscriber (cascade):     ${plan.subscriptionsAsSubscriber}`)
  io.stdout(`  Subscriptions as teacher (cascade):        ${plan.subscriptionsAsTeacher}`)
  io.stdout(`  UserInterest rows (cascade):               ${plan.interests}`)
  io.stdout(`  PasswordResetToken rows (cascade):         ${plan.passwordResetTokens}`)
  io.stdout(`  ContentReport rows authored (reporter nulled, report kept): ${plan.reportsAuthored}`)
  io.stdout(`  PendingOAuthRegistration rows for email:   ${plan.pendingOAuth}`)
  if (plan.deletionRequests.length === 0) {
    io.stdout('  DeletionRequest: none')
  } else {
    for (const r of plan.deletionRequests) {
      const action = r.status === PENDING ? 'mark processed, then removed with the user' : 'removed with the user (cascade)'
      io.stdout(`  DeletionRequest id=${r.id} status=${r.status} requested=${r.requestedAt.toISOString()} → ${action}`)
    }
  }
  if (hasBlockers(plan)) {
    const b = plan.blockers
    io.stdout(
      `  BLOCKED — rows without a cascade reference this user: courses=${b.courses} assignments=${b.assignments} enrollments=${b.enrollments} lessonProgress=${b.lessonProgress}. Resolve these first; this script will not delete them.`,
    )
  }
}

type DeletionCounts = { reportsNulled: number; pendingOAuth: number; deletionRequestProcessed: 0 | 1 }

/** Performs every mutation for one email inside a single transaction. */
async function deleteInTransaction(db: RemoveDb, plan: RemovalPlan, now: Date): Promise<DeletionCounts> {
  return db.$transaction(async tx => {
    let deletionRequestProcessed: 0 | 1 = 0
    let reportsNulled = 0
    if (plan.user) {
      const userId = plan.user.id
      const pendingReq = plan.pendingDeletionRequest
      if (pendingReq) {
        // @@unique([userId, status]): clear any earlier processed row first so
        // the update can't collide. It would be cascade-deleted with the user anyway.
        if (plan.deletionRequests.some(r => r.status === PROCESSED)) {
          await tx.deletionRequest.deleteMany({ where: { userId, status: PROCESSED } })
        }
        await tx.deletionRequest.update({
          where: { id: pendingReq.id },
          data: { status: PROCESSED, processedAt: now },
        })
        deletionRequestProcessed = 1
      }
      // ContentReport is onDelete: SetNull; null it explicitly so the count is exact.
      reportsNulled = (await tx.contentReport.updateMany({ where: { reporterId: userId }, data: { reporterId: null } }))
        .count
    }
    const pendingOAuth = (await tx.pendingOAuthRegistration.deleteMany({ where: { email: plan.email } })).count
    if (plan.user) {
      // Cascades Account, Session, Subscription (both sides), UserInterest,
      // PasswordResetToken and DeletionRequest rows.
      await tx.user.delete({ where: { id: plan.user.id } })
    }
    return { reportsNulled, pendingOAuth, deletionRequestProcessed }
  })
}

export function formatAuditLine(plan: RemovalPlan, counts: DeletionCounts, now: Date, operator: string): string {
  return (
    `[${now.toISOString()}] AUDIT deleted user=${plan.user?.id ?? 'none'}` +
    ` accounts=${plan.accounts}` +
    ` sessions=${plan.sessions}` +
    ` subscriptions=${plan.subscriptionsAsSubscriber + plan.subscriptionsAsTeacher}` +
    ` interests=${plan.interests}` +
    ` reportsNulled=${counts.reportsNulled}` +
    ` pendingOAuth=${counts.pendingOAuth}` +
    ` deletionRequestProcessed=${counts.deletionRequestProcessed}` +
    ` operator=${operator}`
  )
}

export async function run(opts: RunRemoveOptions): Promise<number> {
  const io = opts.io ?? consoleIO
  const processEnv = opts.processEnv ?? process.env
  const args = parseArgs(opts.argv, ALLOWED_FLAGS)
  if (args.errors.length) {
    for (const e of args.errors) io.stderr(e)
    return 2
  }
  const live = args.env === 'live'

  // ── Up-front guards (before any connection is made) ────────────────────────
  if (live && isCI(processEnv)) {
    io.stderr('Refusing to run against production: the CI env var is set.')
    return 1
  }
  if (live && args.all) {
    io.stderr('--all is not allowed with --env live. Remove one user at a time with --email <addr>.')
    return 1
  }
  if (args.all && args.email) {
    io.stderr('Pass either --all or --email <addr>, not both.')
    return 2
  }
  if (!args.all && !args.email) {
    io.stderr(live ? 'Usage: --env live --email <addr> [--confirm] [--no-request]' : 'Usage: --all | --email <addr>')
    return 2
  }
  if (!live && (args.confirm || args.noRequest)) {
    io.stderr('--confirm and --no-request are only valid with --env live.')
    return 2
  }
  if (args.email && isSeedEmail(args.email)) {
    io.stderr(`Refusing to remove seed user ${args.email} (protected: ${SEED_EMAILS.join(', ')}).`)
    return 1
  }
  if (live && args.confirm && !opts.stdinIsTTY) {
    io.stderr('Refusing to delete: no interactive terminal (stdin is not a TTY).')
    return 1
  }

  let connectionString: string
  try {
    connectionString = await resolveConnection({
      env: args.env,
      secretId: args.secretId,
      hostOverride: args.hostOverride,
      portOverride: args.portOverride,
      secretsClient: opts.secretsClient,
      processEnv,
    })
  } catch (err) {
    io.stderr(err instanceof ConnectionError ? err.message : 'Could not resolve the database connection.')
    return 1
  }

  const db = (opts.prismaFactory ?? defaultFactory)(connectionString, { ssl: live, env: args.env })
  try {
    return live
      ? await runLive(db, args.email!, args, opts, io)
      : await runDev(db, args, io)
  } catch (err) {
    io.stderr(`Failed — no changes committed: ${safeErrorMessage(err, connectionString)}`)
    return 1
  } finally {
    await db.$disconnect()
  }
}

async function runLive(
  db: RemoveDb,
  email: string,
  args: { confirm: boolean; noRequest: boolean },
  opts: RunRemoveOptions,
  io: ScriptIO,
): Promise<number> {
  io.stdout('Environment: live (production)')
  const plan = await gatherPlan(db, email)

  if (!plan.user && plan.pendingOAuth === 0) {
    io.stdout('Nothing to remove: no User or PendingOAuthRegistration rows for that email.')
    return 1
  }

  printPlan(io, plan)

  if (hasBlockers(plan)) return 1

  const needsNoRequest = plan.user !== null && plan.pendingDeletionRequest === null
  if (!args.confirm) {
    if (needsNoRequest && !args.noRequest) {
      io.stdout('NOTE: this user has no pending DeletionRequest — an actual delete will also require --no-request.')
    }
    io.stdout('DRY RUN — no changes made. Re-run with --confirm to delete.')
    return 0
  }

  if (needsNoRequest) {
    if (!args.noRequest) {
      io.stderr('Aborted: this user has no pending DeletionRequest. Pass --no-request to delete anyway.')
      return 1
    }
    io.stderr('WARNING: no pending DeletionRequest for this user; proceeding because --no-request was passed.')
  }

  if (!opts.stdinIsTTY || !opts.prompt) {
    io.stderr('Refusing to delete: no interactive terminal (stdin is not a TTY).')
    return 1
  }
  const typed = await opts.prompt('Type the email address exactly to confirm deletion: ')
  if (typed !== email) {
    io.stderr('Aborted: confirmation did not match. No changes made.')
    return 1
  }

  const now = (opts.now ?? (() => new Date()))()
  const counts = await deleteInTransaction(db, plan, now)
  io.stdout(formatAuditLine(plan, counts, now, (opts.operator ?? getOperator)()))
  return 0
}

/** Dev behaviour: deletes immediately, seed users always kept. */
async function runDev(db: RemoveDb, args: { all: boolean; email?: string }, io: ScriptIO): Promise<number> {
  if (args.email) {
    const email = args.email
    const result = await db.$transaction(async tx => {
      const user = await tx.user.findUnique({ where: { email }, select: { id: true } })
      if (user) await tx.user.delete({ where: { id: user.id } })
      const pending = await tx.pendingOAuthRegistration.deleteMany({ where: { email } })
      return { deletedUser: Boolean(user), pending: pending.count }
    })
    io.stdout(result.deletedUser ? `Removed user ${email}.` : `No user found with email ${email}.`)
    io.stdout(`Removed ${result.pending} pending OAuth registration(s) for ${email}.`)
    return 0
  }

  const result = await db.$transaction(async tx => {
    const users: { id: string; email: string | null }[] = await tx.user.findMany({
      where: { OR: [{ email: null }, { email: { notIn: [...SEED_EMAILS] } }] },
      select: { id: true, email: true },
    })
    const removable = users.filter(u => !isSeedEmail(u.email))
    const deleted = removable.length
      ? (await tx.user.deleteMany({ where: { id: { in: removable.map(u => u.id) } } })).count
      : 0
    const pending = await tx.pendingOAuthRegistration.deleteMany({})
    return { removable, deleted, pending: pending.count }
  })
  for (const u of result.removable) io.stdout(`  removed ${u.email ?? `(no email) id=${u.id}`}`)
  io.stdout(`Removed ${result.deleted} non-seed user(s) and ${result.pending} pending OAuth registration(s).`)
  return 0
}

async function main() {
  const prompt = async (question: string) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      return await rl.question(question)
    } finally {
      rl.close()
    }
  }
  process.exitCode = await run({
    argv: process.argv.slice(2),
    prompt,
    stdinIsTTY: Boolean(process.stdin.isTTY),
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}

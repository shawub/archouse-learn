// In-memory fakes for the operator DB scripts (scripts/db-*.ts). No real DB, no real AWS.
import type { SecretsClient } from '../../scripts/db-connection'
import type { RemoveDb, RemoveTx } from '../../scripts/db-remove-users'
import type { PendingRow, UserRow, UsersDb } from '../../scripts/db-users'

export const LIVE_SECRET_PASSWORD = 's3cr3t-Pa55word'
export const LIVE_DB_URL = `postgresql://app:${LIVE_SECRET_PASSWORD}@prod-db.abc123.eu-west-1.rds.amazonaws.com:5432/archouse_learn?schema=public`
export const DEV_DB_URL = 'postgresql://dev:devpass@localhost:5432/archouse_learn'

export function createFakeSecrets(secret: string = JSON.stringify({ DATABASE_URL: LIVE_DB_URL, AUTH_SECRET: 'x' })) {
  const calls: string[] = []
  const client: SecretsClient = {
    async getSecretString(secretId) {
      calls.push(secretId)
      return secret
    },
  }
  return { client, calls }
}

export function createCapture(stdoutIsTTY = true) {
  const stdout: string[] = []
  const stderr: string[] = []
  return {
    stdout,
    stderr,
    io: { stdout: (l: string) => void stdout.push(l), stderr: (l: string) => void stderr.push(l) },
    all: () => [...stdout, ...stderr].join('\n'),
    stdoutIsTTY,
  }
}

// ─── db-users ────────────────────────────────────────────────────────────────

export function createFakeUsersDb(users: UserRow[], pending: PendingRow[]) {
  const factoryCalls: { connectionString: string; ssl: boolean }[] = []
  const queries: string[] = []
  let disconnected = false
  const db: UsersDb = {
    user: {
      async findMany() {
        queries.push('user.findMany')
        return users
      },
    },
    pendingOAuthRegistration: {
      async findMany() {
        queries.push('pendingOAuthRegistration.findMany')
        return pending
      },
    },
    async $disconnect() {
      disconnected = true
    },
  }
  return {
    factory: (connectionString: string, opts: { ssl: boolean }) => {
      factoryCalls.push({ connectionString, ssl: opts.ssl })
      return db
    },
    factoryCalls,
    queries,
    isDisconnected: () => disconnected,
  }
}

// ─── db-remove-users ─────────────────────────────────────────────────────────

export type FakeUser = { id: string; email: string | null; role: string; createdAt: Date }
export type FakeState = {
  users: FakeUser[]
  accounts: { userId: string }[]
  sessions: { userId: string }[]
  subscriptions: { subscriberId: string; teacherId: string }[]
  interests: { userId: string }[]
  resetTokens: { userId: string }[]
  reports: { id: string; reporterId: string | null }[]
  pendingOAuth: { email: string }[]
  deletionRequests: { id: string; userId: string; status: string; requestedAt: Date; processedAt: Date | null }[]
  courses: { teacherId: string }[]
}

export type WriteOp = { op: string; args: any; inTransaction: boolean; transactionId: number | null }

export function emptyState(): FakeState {
  return {
    users: [],
    accounts: [],
    sessions: [],
    subscriptions: [],
    interests: [],
    resetTokens: [],
    reports: [],
    pendingOAuth: [],
    deletionRequests: [],
    courses: [],
  }
}

const notIn = (email: string | null, list: string[]) => email === null || !list.includes(email)

/**
 * A Prisma-shaped in-memory store. Records every write with whether it ran
 * inside a `$transaction` callback, and rolls back state if the callback throws.
 */
export function createFakeRemoveDb(initial: FakeState, opts: { failOn?: string } = {}) {
  let state = structuredClone(initial)
  const writes: WriteOp[] = []
  let transactions = 0
  let currentTx: number | null = null
  const factoryCalls: { connectionString: string; ssl: boolean }[] = []

  const write = (op: string, args: any) => {
    writes.push({ op, args, inTransaction: currentTx !== null, transactionId: currentTx })
    if (opts.failOn === op) throw new Error(`simulated failure in ${op}`)
  }
  const countWhere = (rows: any[], where: Record<string, unknown>) =>
    rows.filter(r => Object.entries(where).every(([k, v]) => r[k] === v)).length

  const cascadeUser = (id: string) => {
    state.users = state.users.filter(u => u.id !== id)
    state.accounts = state.accounts.filter(r => r.userId !== id)
    state.sessions = state.sessions.filter(r => r.userId !== id)
    state.subscriptions = state.subscriptions.filter(r => r.subscriberId !== id && r.teacherId !== id)
    state.interests = state.interests.filter(r => r.userId !== id)
    state.resetTokens = state.resetTokens.filter(r => r.userId !== id)
    state.deletionRequests = state.deletionRequests.filter(r => r.userId !== id)
    state.reports = state.reports.map(r => (r.reporterId === id ? { ...r, reporterId: null } : r))
  }

  const tx: RemoveTx = {
    user: {
      async findUnique({ where }: any) {
        return state.users.find(u => u.email === where.email) ?? null
      },
      async findMany({ where }: any) {
        const list: string[] = where?.OR?.[1]?.email?.notIn ?? []
        return state.users.filter(u => notIn(u.email, list))
      },
      async delete(args: any) {
        write('user.delete', args)
        const u = state.users.find(x => x.id === args.where.id)
        if (!u) throw new Error('Record to delete does not exist.')
        cascadeUser(u.id)
        return u
      },
      async deleteMany(args: any) {
        write('user.deleteMany', args)
        const ids: string[] = args.where.id.in
        for (const id of ids) cascadeUser(id)
        return { count: ids.length }
      },
    },
    account: { count: async ({ where }: any) => countWhere(state.accounts, where) },
    session: { count: async ({ where }: any) => countWhere(state.sessions, where) },
    subscription: { count: async ({ where }: any) => countWhere(state.subscriptions, where) },
    userInterest: { count: async ({ where }: any) => countWhere(state.interests, where) },
    passwordResetToken: { count: async ({ where }: any) => countWhere(state.resetTokens, where) },
    course: { count: async ({ where }: any) => countWhere(state.courses, where) },
    assignment: { count: async () => 0 },
    enrollment: { count: async () => 0 },
    lessonProgress: { count: async () => 0 },
    contentReport: {
      count: async ({ where }: any) => countWhere(state.reports, where),
      async updateMany(args: any) {
        write('contentReport.updateMany', args)
        let count = 0
        state.reports = state.reports.map(r => {
          if (r.reporterId !== args.where.reporterId) return r
          count++
          return { ...r, reporterId: null }
        })
        return { count }
      },
    },
    pendingOAuthRegistration: {
      count: async ({ where }: any) => countWhere(state.pendingOAuth, where),
      async deleteMany(args: any) {
        write('pendingOAuthRegistration.deleteMany', args)
        const before = state.pendingOAuth.length
        state.pendingOAuth = args.where?.email ? state.pendingOAuth.filter(r => r.email !== args.where.email) : []
        return { count: before - state.pendingOAuth.length }
      },
    },
    deletionRequest: {
      async findMany({ where }: any) {
        return state.deletionRequests
          .filter(r => r.userId === where.userId)
          .map(({ id, status, requestedAt }) => ({ id, status, requestedAt }))
      },
      async update(args: any) {
        write('deletionRequest.update', args)
        const r = state.deletionRequests.find(x => x.id === args.where.id)!
        Object.assign(r, args.data)
        return r
      },
      async deleteMany(args: any) {
        write('deletionRequest.deleteMany', args)
        const before = state.deletionRequests.length
        state.deletionRequests = state.deletionRequests.filter(
          r => !(r.userId === args.where.userId && r.status === args.where.status),
        )
        return { count: before - state.deletionRequests.length }
      },
    },
  }

  let disconnected = false
  const db: RemoveDb = {
    ...tx,
    async $transaction(fn) {
      const id = ++transactions
      const snapshot = structuredClone(state)
      currentTx = id
      try {
        return await fn(tx)
      } catch (err) {
        state = snapshot
        throw err
      } finally {
        currentTx = null
      }
    },
    async $disconnect() {
      disconnected = true
    },
  }

  return {
    db,
    factory: (connectionString: string, o: { ssl: boolean }) => {
      factoryCalls.push({ connectionString, ssl: o.ssl })
      return db
    },
    factoryCalls,
    writes,
    state: () => state,
    transactionCount: () => transactions,
    isDisconnected: () => disconnected,
  }
}

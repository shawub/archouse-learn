import {
  PendingConflictError,
  type CreatedUser,
  type PendingOAuthStore,
  type PendingRegistrationRecord,
} from '@/lib/pending-oauth-registration'

export type FakeUser = { id: string; email: string | null; name: string | null; role: string; passwordHash?: string | null }
export type FakeAccount = { userId: string; type: string; provider: string; providerAccountId: string }

/**
 * In-memory PendingOAuthStore mirroring the Prisma implementation's semantics:
 * conditional single-use delete, case-insensitive email lookup, unique email and
 * provider account (raising PendingConflictError), and transactions that roll
 * back on throw.
 */
export function createFakePendingStore(users: FakeUser[] = [], accounts: FakeAccount[] = []) {
  let pending: PendingRegistrationRecord[] = []
  let nextId = 1

  const store: PendingOAuthStore = {
    async findByTokenHash(tokenHash) {
      const row = pending.find(p => p.tokenHash === tokenHash)
      return row ? { ...row } : null
    },
    async create(data) {
      pending.push({ id: `p${nextId++}`, ...data })
    },
    async deleteByTokenHash(tokenHash, now) {
      const before = pending.length
      pending = pending.filter(p => !(p.tokenHash === tokenHash && p.expiresAt > now))
      return before - pending.length === 1
    },
    async deleteExpired(now) {
      pending = pending.filter(p => p.expiresAt > now)
    },
    async findUserByEmail(email) {
      const u = users.find(u => u.email?.toLowerCase() === email.toLowerCase())
      return u ? { id: u.id } : null
    },
    async createUserWithAccount({ name, email, role, provider, providerAccountId }) {
      if (users.some(u => u.email?.toLowerCase() === email.toLowerCase())) throw new PendingConflictError()
      if (accounts.some(a => a.provider === provider && a.providerAccountId === providerAccountId)) {
        throw new PendingConflictError()
      }
      const user: CreatedUser = { id: `u${nextId++}`, email, name, role }
      users.push({ ...user, passwordHash: null })
      accounts.push({ userId: user.id, type: 'oauth', provider, providerAccountId })
      return user
    },
    async transaction(fn) {
      const snapshot = { pending: [...pending], users: [...users], accounts: [...accounts] }
      try {
        return await fn(store)
      } catch (err) {
        pending = snapshot.pending
        users.splice(0, users.length, ...snapshot.users)
        accounts.splice(0, accounts.length, ...snapshot.accounts)
        throw err
      }
    },
  }

  return { store, users, accounts, pending: () => pending }
}

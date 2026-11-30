import { Prisma, type PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { PendingConflictError, type PendingOAuthStore } from '@/lib/pending-oauth-registration'

type Db = PrismaClient | Prisma.TransactionClient

const pendingSelect = {
  id: true,
  tokenHash: true,
  provider: true,
  providerAccountId: true,
  name: true,
  email: true,
  expiresAt: true,
} as const

export function createPrismaPendingStore(db: Db): PendingOAuthStore {
  const store: PendingOAuthStore = {
    findByTokenHash: tokenHash =>
      db.pendingOAuthRegistration.findUnique({ where: { tokenHash }, select: pendingSelect }),
    async create(data) {
      await db.pendingOAuthRegistration.create({ data })
    },
    async deleteByTokenHash(tokenHash, now) {
      // Conditional delete: atomic single-use claim.
      const { count } = await db.pendingOAuthRegistration.deleteMany({
        where: { tokenHash, expiresAt: { gt: now } },
      })
      return count === 1
    },
    async deleteExpired(now) {
      await db.pendingOAuthRegistration.deleteMany({ where: { expiresAt: { lte: now } } })
    },
    findUserByEmail: email =>
      db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } }),
    async createUserWithAccount({ name, email, role, provider, providerAccountId }) {
      try {
        const user = await db.user.create({
          data: {
            name,
            email,
            role,
            // The provider verified this email before the pending row was created.
            emailVerified: new Date(),
            accounts: { create: { type: 'oauth', provider, providerAccountId } },
          },
          select: { id: true, email: true, name: true, role: true },
        })
        return { id: user.id, email: user.email ?? email, name: user.name, role: user.role === 'TEACHER' ? 'TEACHER' : 'STUDENT' }
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new PendingConflictError()
        }
        throw err
      }
    },
    transaction: fn =>
      '$transaction' in db ? db.$transaction(tx => fn(createPrismaPendingStore(tx))) : fn(store),
  }
  return store
}

export const pendingOAuthStore = createPrismaPendingStore(prisma)

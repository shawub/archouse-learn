import NextAuth, { CredentialsSignin } from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import { PrismaAdapter } from '@auth/prisma-adapter'
import type { AdapterUser } from 'next-auth/adapters'
import { cookies } from 'next/headers'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { buildProviders } from '@/lib/auth-providers'
import { OAUTH_INTENT_COOKIE, parseIntent } from '@/lib/oauth-intent'
import { withOAuthUserHandling } from '@/lib/oauth-adapter'
import { normalizeEmail } from '@/lib/oauth-policy'
import { resolveOAuthSignIn, runOAuthCompletion } from '@/lib/pending-oauth-registration'
import { pendingOAuthStore } from '@/lib/pending-oauth-registration-store'
import { clearPendingCookie, readPendingCookie, setPendingCookie } from '@/lib/pending-oauth-cookie'
import { checkRateLimit } from '@/lib/rate-limit'
import { authConfig } from './auth.config'

const credentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

async function readOAuthIntent() {
  const store = await cookies()
  return parseIntent(store.get(OAUTH_INTENT_COOKIE)?.value)
}

async function findUserByEmailInsensitive(email: string) {
  return prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    include: { accounts: { select: { provider: true, providerAccountId: true } } },
  })
}

/** Carries the rejection reason (never the token) back to the completion server action. */
export class OAuthCompletionError extends CredentialsSignin {
  constructor(reason: string) {
    super(reason)
    this.code = reason
  }
}

function clientIpFrom(request: Request) {
  const h = request.headers
  return h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip')?.trim() || 'unknown'
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  adapter: withOAuthUserHandling(PrismaAdapter(prisma), {
    findUserByEmail: async email => {
      const user = await findUserByEmailInsensitive(email)
      if (!user) return null
      const { accounts: _accounts, ...rest } = user
      return rest as AdapterUser
    },
    readIntent: readOAuthIntent,
  }),
  providers: [
    Credentials({
      async authorize(credentials) {
        const parsed = credentialsSchema.safeParse(credentials)
        if (!parsed.success) return null

        const user = await prisma.user.findUnique({
          where: { email: parsed.data.email },
        })
        if (!user?.passwordHash) return null

        const valid = await bcrypt.compare(parsed.data.password, user.passwordHash)
        if (!valid) return null

        return { id: user.id, email: user.email, name: user.name, role: user.role }
      },
    }),
    // Internal-only provider that finishes an OAuth sign-up started on
    // /complete-registration. Why a Credentials provider: calling
    // signIn('google') from a server action would start another OAuth round
    // trip, so instead this provider issues the session for the user it has
    // just created. authorize() accepts only { role } from the request and
    // reads the pending token from the httpOnly binding cookie alone; the
    // token must be a valid, unexpired, unused pending registration, and is
    // consumed in the same transaction that creates the User + Account. The
    // cookie is cleared after use and on expiry or failure. It never accepts
    // an email, password or token in the body and can never sign in an
    // existing user. It is not shown as a login option.
    Credentials({
      id: 'oauth-completion',
      name: 'OAuth completion',
      credentials: { role: {} },
      async authorize(credentials, request) {
        const result = await runOAuthCompletion(
          { credentials, ip: clientIpFrom(request) },
          { store: pendingOAuthStore, checkRateLimit, readCookie: readPendingCookie, clearCookie: clearPendingCookie },
        )
        // Always throw an AuthError so Auth.js never debug-logs the request.
        if (!result.ok) throw new OAuthCompletionError(result.reason)
        return result.user
      },
    }),
    // Google / Microsoft — only present when their env vars are set.
    ...buildProviders(),
  ],
  callbacks: {
    ...authConfig.callbacks,
    async signIn({ account, profile }) {
      // Credentials (and anything non-OAuth) is unaffected.
      if (!account || (account.type !== 'oauth' && account.type !== 'oidc')) return true

      const [userByAccount, intent] = await Promise.all([
        prisma.account.findUnique({
          where: {
            provider_providerAccountId: {
              provider: account.provider,
              providerAccountId: account.providerAccountId,
            },
          },
          select: { userId: true },
        }),
        readOAuthIntent(),
      ])

      const email = normalizeEmail(profile?.email)
      const userByEmail = !userByAccount && email ? await findUserByEmailInsensitive(email) : null

      // New verified users get a pending registration + binding cookie and
      // are sent to /complete-registration; see pending-oauth-registration.ts.
      return resolveOAuthSignIn(
        {
          provider: account.provider,
          providerAccountId: account.providerAccountId,
          profile: profile as Record<string, unknown> | undefined,
          intent,
          userByAccount: userByAccount ? { id: userByAccount.userId } : null,
          userByEmail,
        },
        { store: pendingOAuthStore, setBindingCookie: setPendingCookie },
      )
    },
  },
  events: {
    async signIn({ account }) {
      if (account?.type !== 'oauth' && account?.type !== 'oidc') return
      // Intent is single-use; clear it so a later sign-in can't reuse a stale role.
      try {
        ;(await cookies()).delete(OAUTH_INTENT_COOKIE)
      } catch {
        // Cookie expires on its own shortly.
      }
    },
  },
})

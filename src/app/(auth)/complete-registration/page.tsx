import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { CompleteRegistrationForm } from '@/components/forms/complete-registration-form'
import { loginErrorUrl } from '@/lib/oauth-policy'
import { readPendingCookie } from '@/lib/pending-oauth-cookie'
import { findPendingRegistration } from '@/lib/pending-oauth-registration'
import { pendingOAuthStore } from '@/lib/pending-oauth-registration-store'

export const dynamic = 'force-dynamic'

// The URL carries the pending token; never leak it to other sites via Referer.
export const metadata: Metadata = { title: 'Finish signing up', referrer: 'no-referrer' }

export default async function CompleteRegistrationPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const { token } = await searchParams
  const raw = typeof token === 'string' ? token : ''

  // Read-only: shows the welcome name, never consumes the token.
  const pending = await findPendingRegistration(pendingOAuthStore, { token: raw, cookieToken: await readPendingCookie() })
  if (!pending) redirect(loginErrorUrl('OAuthExpired'))

  return <CompleteRegistrationForm token={raw} name={pending.name} email={pending.email} />
}

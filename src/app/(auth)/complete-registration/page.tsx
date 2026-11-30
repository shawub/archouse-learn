import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { CompleteRegistrationForm } from '@/components/forms/complete-registration-form'
import { readPendingCookie } from '@/lib/pending-oauth-cookie'
import { loadCompletionPage } from '@/lib/pending-oauth-registration'
import { pendingOAuthStore } from '@/lib/pending-oauth-registration-store'

export const dynamic = 'force-dynamic'

// The URL carries no secret (the pending token lives only in the httpOnly
// cookie); no-referrer is kept as defence in depth.
export const metadata: Metadata = { title: 'Finish signing up', referrer: 'no-referrer' }

// Search params are deliberately not read: a `token` query parameter from an
// old link is never treated as a credential.
export default async function CompleteRegistrationPage() {
  // Read-only: shows the welcome name, never consumes the token.
  const page = await loadCompletionPage(pendingOAuthStore, { cookieToken: await readPendingCookie() })
  if (!page.ok) redirect(page.redirectTo)

  return <CompleteRegistrationForm name={page.pending.name} email={page.pending.email} />
}

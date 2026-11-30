import { cookies } from 'next/headers'
import { PENDING_TTL_MS } from '@/lib/pending-oauth-registration'

// Browser binding for pending OAuth registrations. The cookie holds the raw
// pending token; the completion URL carries the same token, and both must match.
// A leaked URL (referrer, logs, history) is useless without this cookie.

export const PENDING_OAUTH_COOKIE = 'oauth_completion'
export const PENDING_OAUTH_COOKIE_MAX_AGE = PENDING_TTL_MS / 1000 // seconds

export function pendingCookieOptions(expires?: Date) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: PENDING_OAUTH_COOKIE_MAX_AGE,
    ...(expires ? { expires } : {}),
  }
}

/** Only callable from a Route Handler or Server Function (e.g. the Auth.js callback). */
export async function setPendingCookie(token: string, expires?: Date) {
  ;(await cookies()).set(PENDING_OAUTH_COOKIE, token, pendingCookieOptions(expires))
}

export async function readPendingCookie(): Promise<string | undefined> {
  return (await cookies()).get(PENDING_OAUTH_COOKIE)?.value
}

export async function clearPendingCookie() {
  try {
    ;(await cookies()).delete(PENDING_OAUTH_COOKIE)
  } catch {
    // Not writable in this context; it expires on its own within 10 minutes.
  }
}

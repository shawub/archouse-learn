'use server'

import { CredentialsSignin } from 'next-auth'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { signIn } from '@/auth'
import { completionFailureUrl, dashboardFor, ROLES } from '@/lib/pending-oauth-registration'

export type CompleteRegistrationResult = { error: string } | null

const roleSchema = z.enum(ROLES, { errorMap: () => ({ message: 'Choose teacher or student' }) })

/**
 * Finishes an OAuth sign-up. The session is issued by the internal
 * 'oauth-completion' Credentials provider (see src/auth.ts), whose authorize()
 * rate-limits by IP, reads the pending token from the httpOnly binding cookie
 * (the form submits only the role) and consumes it atomically while creating
 * the account. The raw token is never logged.
 */
export async function completeRegistrationAction(
  _: CompleteRegistrationResult,
  formData: FormData,
): Promise<CompleteRegistrationResult> {
  const role = roleSchema.safeParse(formData.get('role'))
  if (!role.success) return { error: role.error.issues[0]?.message ?? 'Choose teacher or student' }

  try {
    await signIn('oauth-completion', { role: role.data, redirect: false })
  } catch (err) {
    if (!(err instanceof CredentialsSignin)) throw err
    switch (err.code) {
      case 'rate-limited':
        return { error: 'Too many attempts. Please wait a few minutes and try again.' }
      case 'invalid-role':
        return { error: 'Choose teacher or student' }
      case 'conflict':
        redirect(completionFailureUrl('conflict'))
      default:
        redirect(completionFailureUrl('invalid'))
    }
  }

  redirect(dashboardFor(role.data))
}

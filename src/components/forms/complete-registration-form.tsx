'use client'

import { useActionState } from 'react'
import { completeRegistrationAction } from '@/lib/actions/complete-registration'

export function CompleteRegistrationForm({
  token,
  name,
  email,
}: {
  token: string
  name: string | null
  email: string
}) {
  const [state, action, pending] = useActionState(completeRegistrationAction, null)

  return (
    <form action={action} className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">{name ? `Welcome, ${name}.` : 'Welcome.'}</h1>
        <p className="text-sm text-gray-500 mt-1">One last thing — are you a teacher or a student?</p>
        <p className="text-xs text-gray-400 mt-1">Signing up as {email}</p>
      </div>

      {state?.error && (
        <div id="complete-registration-error" role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3 rounded-lg">
          {state.error}
        </div>
      )}

      <input type="hidden" name="token" value={token} />

      <fieldset className="space-y-2" aria-describedby={state?.error ? 'complete-registration-error' : undefined}>
        <legend className="block text-sm font-medium text-gray-700">I am a…</legend>
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ['TEACHER', 'Teacher'],
              ['STUDENT', 'Student'],
            ] as const
          ).map(([value, label]) => (
            <label
              key={value}
              className="flex items-center gap-2 px-3 py-2 border border-gray-300 rounded-lg text-sm cursor-pointer has-[:checked]:border-brand-500 has-[:checked]:ring-2 has-[:checked]:ring-brand-500"
            >
              <input type="radio" name="role" value={value} required />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <button
        type="submit" disabled={pending}
        className="w-full py-2.5 bg-brand-600 text-white text-sm font-medium rounded-lg hover:bg-brand-700 disabled:opacity-60 transition-colors"
      >
        {pending ? 'Creating your account…' : 'Continue'}
      </button>
    </form>
  )
}

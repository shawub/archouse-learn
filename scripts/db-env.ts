// Shared constants and helpers for the operator DB scripts in `scripts/`.
//
// Operator-only: never import this from the app (`src/`) and never run it in CI.

import os from 'node:os'

export type ScriptEnv = 'dev' | 'live'

/** Environment variables (looser than NodeJS.ProcessEnv so tests can pass plain objects). */
export type EnvVars = Record<string, string | undefined>

export const SEED_EMAILS = ['teacher@example.com', 'alice@example.com', 'bob@example.com'] as const

export function isSeedEmail(email: string | null | undefined): boolean {
  if (!email) return false
  const normalised = email.trim().toLowerCase()
  return (SEED_EMAILS as readonly string[]).includes(normalised)
}

/** 'alice@example.com' → 'a***@e***.com'. Never returns any more of the address than that. */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return '(no email)'
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) return '***'
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  const dot = domain.lastIndexOf('.')
  const tld = dot > 0 && dot < domain.length - 1 ? domain.slice(dot) : ''
  return `${local[0]}***@${domain[0]}***${tld}`
}

/** OS username of the operator running the script (for the audit line). */
export function getOperator(processEnv: EnvVars = process.env): string {
  try {
    const name = os.userInfo().username
    if (name) return name
  } catch {
    /* userInfo can throw when the uid has no passwd entry */
  }
  return processEnv.USER || processEnv.USERNAME || 'unknown'
}

/** True when the CI env var is set to anything non-empty. */
export function isCI(processEnv: EnvVars = process.env): boolean {
  return processEnv.CI !== undefined && processEnv.CI !== ''
}

export type ParsedArgs = {
  env: ScriptEnv
  secretId?: string
  hostOverride?: string
  portOverride?: string
  maskEmails: boolean
  email?: string
  all: boolean
  confirm: boolean
  noRequest: boolean
  /** Every flag that was actually passed, by name (e.g. 'env', 'all'). */
  seen: Set<string>
  errors: string[]
}

const VALUE_FLAGS = ['env', 'secret-id', 'host-override', 'port-override', 'email'] as const
const BOOLEAN_FLAGS = ['mask-emails', 'all', 'confirm', 'no-request'] as const

/**
 * Parses the flags shared by the DB scripts. `allowed` restricts which flags
 * the calling script accepts; anything else is reported in `errors`.
 * Supports `--flag value` and `--flag=value`.
 */
export function parseArgs(argv: string[], allowed: readonly string[]): ParsedArgs {
  const out: ParsedArgs = {
    env: 'dev',
    maskEmails: false,
    all: false,
    confirm: false,
    noRequest: false,
    seen: new Set(),
    errors: [],
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      out.errors.push(`Unexpected argument: ${arg}`)
      continue
    }
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
    const inline: string | undefined = eq === -1 ? undefined : arg.slice(eq + 1)

    if (!allowed.includes(name)) {
      out.errors.push(`Unknown flag: --${name}`)
      continue
    }
    out.seen.add(name)

    if ((VALUE_FLAGS as readonly string[]).includes(name)) {
      let value = inline
      if (value === undefined) {
        const next = argv[i + 1]
        if (next === undefined || next.startsWith('--')) {
          out.errors.push(`--${name} requires a value`)
          continue
        }
        value = next
        i++
      }
      switch (name) {
        case 'env':
          if (value === 'dev' || value === 'live') out.env = value
          else out.errors.push(`--env must be 'dev' or 'live' (got '${value}')`)
          break
        case 'secret-id':
          out.secretId = value
          break
        case 'host-override':
          out.hostOverride = value
          break
        case 'port-override':
          out.portOverride = value
          break
        case 'email':
          out.email = value.trim()
          break
      }
    } else if ((BOOLEAN_FLAGS as readonly string[]).includes(name)) {
      if (inline !== undefined) {
        out.errors.push(`--${name} does not take a value`)
        continue
      }
      if (name === 'mask-emails') out.maskEmails = true
      if (name === 'all') out.all = true
      if (name === 'confirm') out.confirm = true
      if (name === 'no-request') out.noRequest = true
    }
  }

  if (out.env === 'dev') {
    for (const liveOnly of ['secret-id', 'host-override', 'port-override']) {
      if (out.seen.has(liveOnly)) out.errors.push(`--${liveOnly} is only valid with --env live`)
    }
  }

  return out
}

/** Minimal output sink so tests can capture what a script prints. */
export type ScriptIO = {
  stdout: (line: string) => void
  stderr: (line: string) => void
}

export const consoleIO: ScriptIO = {
  stdout: line => console.log(line),
  stderr: line => console.error(line),
}

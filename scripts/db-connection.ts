// Resolves the DATABASE_URL for the operator DB scripts and builds a Prisma
// client for it.
//
// - dev  (default): DATABASE_URL from the environment (`tsx --env-file=.env`).
// - live: DATABASE_URL fetched at runtime from AWS Secrets Manager. The secret
//   id comes from --secret-id or LIVE_DB_SECRET_ID — never hard-coded. The
//   secret and the URL are held in memory only: never printed, logged or
//   written to disk, and never included in error messages.
//
// Production RDS sits in a private subnet. Open a tunnel first (SSM
// port-forward or bastion) and pass --host-override/--port-override to point
// the fetched URL at the local tunnel endpoint; only host and port are
// rewritten, credentials/path/query are left intact.
//
// Operator-only: never import this from the app (`src/`) and never run it in CI.

import { Pool } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@prisma/client'
import type { EnvVars, ScriptEnv } from './db-env'

/** The subset of Secrets Manager the scripts need. Injected in tests. */
export interface SecretsClient {
  getSecretString(secretId: string): Promise<string | undefined>
}

/** Default client: the real AWS SDK, using the operator's ambient AWS credentials. */
export function createAwsSecretsClient(): SecretsClient {
  return {
    async getSecretString(secretId) {
      // Loaded lazily so dev mode never needs the AWS SDK.
      const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager')
      const client = new SecretsManagerClient({})
      try {
        const res = await client.send(new GetSecretValueCommand({ SecretId: secretId }))
        return res.SecretString
      } finally {
        client.destroy()
      }
    },
  }
}

export type ResolveConnectionOptions = {
  env: ScriptEnv
  secretId?: string
  hostOverride?: string
  portOverride?: string
  secretsClient?: SecretsClient
  processEnv?: EnvVars
}

export class ConnectionError extends Error {}

/**
 * Extracts DATABASE_URL from a secret: either a JSON object with a
 * DATABASE_URL key (the `archouse-learn/env` shape) or a raw URL string.
 * Error messages never include any part of the secret.
 */
export function parseSecret(secret: string | undefined): string {
  const raw = (secret ?? '').trim()
  if (!raw) throw new ConnectionError('Secret has no string value.')
  if (raw.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new ConnectionError('Secret looks like JSON but could not be parsed.')
    }
    const url = (parsed as Record<string, unknown> | null)?.DATABASE_URL
    if (typeof url !== 'string' || !url.trim()) throw new ConnectionError('Secret JSON has no DATABASE_URL key.')
    return url.trim()
  }
  return raw
}

/** Rewrites only host and/or port of a postgres URL. */
export function applyOverrides(url: string, hostOverride?: string, portOverride?: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ConnectionError('DATABASE_URL is not a valid URL.')
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new ConnectionError('DATABASE_URL is not a postgres URL.')
  }
  if (hostOverride === undefined && portOverride === undefined) return url

  if (hostOverride !== undefined) {
    const host = hostOverride.trim()
    if (!host || /[\s/@:?#]/.test(host)) throw new ConnectionError('--host-override must be a bare hostname or IP.')
    parsed.hostname = host
  }
  if (portOverride !== undefined) {
    const port = Number(portOverride)
    if (!/^\d+$/.test(portOverride) || port < 1 || port > 65535) {
      throw new ConnectionError('--port-override must be an integer between 1 and 65535.')
    }
    parsed.port = String(port)
  }
  return parsed.toString()
}

export async function resolveConnection(opts: ResolveConnectionOptions): Promise<string> {
  const processEnv = opts.processEnv ?? process.env

  if (opts.env === 'dev') {
    const url = processEnv.DATABASE_URL
    if (!url) throw new ConnectionError('DATABASE_URL is not set (dev reads it from .env).')
    return url
  }

  const secretId = opts.secretId ?? processEnv.LIVE_DB_SECRET_ID
  if (!secretId) {
    throw new ConnectionError('--env live needs a secret id: pass --secret-id <id> or set LIVE_DB_SECRET_ID.')
  }
  const client = opts.secretsClient ?? createAwsSecretsClient()
  let secret: string | undefined
  try {
    secret = await client.getSecretString(secretId)
  } catch (err) {
    // The SDK error carries no secret material; surface its name/message only.
    const e = err as { name?: string; message?: string }
    throw new ConnectionError(`Could not fetch secret from Secrets Manager: ${e?.name ?? 'Error'}: ${e?.message ?? ''}`)
  }
  return applyOverrides(parseSecret(secret), opts.hostOverride, opts.portOverride)
}

/**
 * Builds a Prisma client the same way as `src/lib/db.ts`, but from an explicit
 * connection string. `ssl` is forced on for live (RDS enforces rds.force_ssl=1).
 */
export function createPrismaForScript(connectionString: string, { ssl }: { ssl: boolean }): PrismaClient {
  const pool = new Pool({
    connectionString,
    // rejectUnauthorized: false matches the app, and allows connecting via a
    // localhost tunnel whose hostname won't match the RDS certificate.
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
  })
  const adapter = new PrismaPg(pool)
  return new PrismaClient({ adapter })
}

/**
 * Formats an error for display with the connection string and its password
 * removed, so a driver error can never echo credentials.
 */
export function safeErrorMessage(err: unknown, connectionString: string): string {
  const e = err as { name?: string; message?: string } | null
  let message = `${e?.name ?? 'Error'}: ${e?.message ?? String(err)}`
  const secrets = [connectionString]
  try {
    const u = new URL(connectionString)
    if (u.password) secrets.push(u.password, decodeURIComponent(u.password))
  } catch {
    /* not a URL — the whole string is already in the list */
  }
  for (const s of secrets) if (s) message = message.split(s).join('[redacted]')
  return message
}

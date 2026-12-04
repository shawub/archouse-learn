# Spec: scripts: add live-DB equivalents of db-users and db-remove-users

## Summary
Add production (live) support to scripts/db-users.ts and scripts/db-remove-users.ts: fetch DATABASE_URL from AWS Secrets Manager at runtime, read-only masked user listing, and a dry-run-by-default, single-transaction, confirm-gated user removal with seed/CI/TTY guards and an audit line — with injected-fake tests and dev behaviour unchanged.

## Acceptance Criteria
- `scripts/db-users.ts` (dev default, via `.env`) is unchanged in behaviour.
- `scripts/db-remove-users.ts` (dev default, via `.env`) keeps its existing behaviour including `--all`, `--email`, seed-email protection, and PendingOAuthRegistration clearing.
- Passing `--env live` makes both scripts fetch `DATABASE_URL` from AWS Secrets Manager at runtime; `.env` DATABASE_URL is not required or read for the connection.
- The Secrets Manager secret name/ARN is taken from a flag or env var (e.g. `--secret-id` / `LIVE_DB_SECRET_ID`), never hard-coded.
- The fetched DATABASE_URL and the secret value are never printed or logged, and are held only in memory (no file writes, no echoing).
- An optional `--host-override` and `--port-override` rewrite only the host and port of the fetched URL (for an SSM port-forward / bastion tunnel), leaving credentials/path/query intact.
- `db-users.ts --env live` is read-only (SELECT only), prints results to stdout only, writes no files or logs.
- `db-users.ts` supports `--mask-emails`; masking is also the default when stdout is not a TTY (even without the flag).
- `db-remove-users.ts --env live` accepts only `--email <addr>`; `--all` is refused with a non-zero exit.
- `db-remove-users.ts --env live` is DRY RUN by default: it prints exactly what would be removed (the user; linked Account rows; Sessions; Subscriptions as subscriber and as teacher; UserInterest rows; ContentReport rows authored being nulled; PendingOAuthRegistration rows for that email; and any DeletionRequest) and changes nothing.
- Actual deletion requires `--confirm` AND typing the target email exactly at an interactive prompt; a mismatch or absence of either aborts with no changes.
- If no TTY is present (stdin not interactive), an actual delete is refused.
- The script refuses to run (any mode that could mutate) when the `CI` env var is set.
- Seed emails (`teacher@example.com`, `alice@example.com`, `bob@example.com`) remain protected from deletion in both dev and live.
- All mutations for a single user run inside one database transaction; a failure rolls everything back.
- If the user has a pending DeletionRequest, it is marked processed (status `processed`, `processedAt` = now) in the same transaction before/as-part-of the user removal; if there is none, the command requires an extra `--no-request` flag and prints a warning.
- On successful deletion, exactly one audit line is printed to stdout containing a timestamp, the user id, the counts removed, and the operator from the OS username — and no email or other personal data.
- These scripts are never imported from the app runtime and never executed in CI; their new dependencies (`@aws-sdk/client-secrets-manager`) are dev-only.
- README/docs and each script header document the live connection approach, private-network access via SSM port-forward/bastion, and the override flags; no new infrastructure is added.
- The PR body includes the text `Fixes #30`.
- Tests pass using injected fakes (no real DB, no real AWS) covering every behaviour in the test plan.

## Implementation Plan
### 1. `scripts/db-connection.ts`
New shared helper module for the scripts. Exports `resolveConnection({ env, secretId, hostOverride, portOverride, secretsClient? })` that: for `env === 'dev'` returns `process.env.DATABASE_URL` (unchanged .env path); for `env === 'live'` fetches the secret via an injected Secrets Manager client (default: real `@aws-sdk/client-secrets-manager` SecretsManagerClient + GetSecretValueCommand), parses the secret (JSON with DATABASE_URL key, or raw URL string), applies host/port overrides by parsing with `new URL()` and rewriting only host+port, and returns the connection string. Also exports a `createPrismaForScript(connectionString, { ssl })` that builds a Pool + PrismaPg adapter + PrismaClient exactly like src/lib/db.ts but with SSL forced on for live. The connection string is returned/used only in memory and never logged. Accept the secretsClient as an injectable dependency for testing.
*Lines: new file*

### 2. `scripts/db-env.ts`
New small module exporting shared constants/utilities: SEED_EMAILS = ['teacher@example.com','alice@example.com','bob@example.com']; isSeedEmail(email); maskEmail(email) → e.g. 'a***@e***.com'; getOperator() reading OS username via os.userInfo().username with fallback to USER/USERNAME env; isCI() checking process.env.CI; parseArgs helper for --env/--secret-id/--host-override/--port-override/--mask-emails/--email/--all/--confirm/--no-request. Keep these injectable/overridable where tests need them.
*Lines: new file*

### 3. `scripts/db-users.ts`
Refactor into an exported `run({ argv, io, prismaFactory?, secretsClient? })` plus a thin `main()` guarded by `if (import.meta.url === ...)` so it is importable by tests but only executes as a script. Parse `--env` (default dev). For live: resolve connection via scripts/db-connection (no .env), connect with SSL. Query users + accounts (OAuth providers) + pending OAuth registrations using SELECT-only Prisma reads. Determine masking: enabled if `--mask-emails` OR stdout is not a TTY (process.stdout.isTTY falsy); apply maskEmail to any email fields before printing. Print to stdout only; never write files or logs. Preserve existing dev output format (just add masking + env branch). Add a documented script header comment describing live usage, secret id, overrides, SSM/bastion note, and read-only guarantee.
*Lines: whole file*

### 4. `scripts/db-remove-users.ts`
Refactor into exported `run({ argv, io, prompt, prismaFactory?, secretsClient?, env: processEnv })` plus guarded `main()`. Parse flags: --env (default dev), --email, --all, --confirm, --no-request, --secret-id, --host-override, --port-override. Behaviour: (1) If env===live: refuse if CI is set; refuse `--all` (only --email allowed); resolve live connection from Secrets Manager (no .env) with SSL. (2) Seed guard: if target email is a seed email, refuse in both envs. (3) Gather what would be removed in a single query pass: the User, Account rows (count), Session rows (count), Subscription rows as subscriber and as teacher (counts), UserInterest rows (count), ContentReport rows authored (count, to be nulled via SetNull), PendingOAuthRegistration rows matching the email (count), and any DeletionRequest (and whether a pending one exists). (4) DeletionRequest policy: if a pending DeletionRequest exists, plan to mark it processed; if none exists, require --no-request or abort with a message, and when --no-request is used print a warning. (5) Dry run (default, no --confirm): print exactly the planned removals/nulls and exit WITHOUT any writes. (6) Actual delete requires --confirm AND an interactive TTY (process.stdin.isTTY) AND the operator typing the email exactly at a prompt (via injected `prompt`); refuse if no TTY or mismatch. (7) Perform all mutations inside one `prisma.$transaction`: mark pending DeletionRequest processed (status 'processed', processedAt new Date()) if present, null ContentReport.reporterId for authored reports (or rely on SetNull via user delete — do it explicitly before delete to be safe), delete PendingOAuthRegistration rows by email, delete the User (cascades Account/Session/Subscription/UserInterest/non-pending DeletionRequest per schema). (8) After commit, print one audit line to stdout: `[<ISO timestamp>] AUDIT deleted user=<userId> accounts=<n> sessions=<n> subscriptions=<n> interests=<n> reportsNulled=<n> pendingOAuth=<n> deletionRequestProcessed=<0|1> operator=<osUser>` — no email or other PII. Preserve existing dev --all / --email behaviour where it does not conflict (dev --all still allowed, still seed-protected). Add documented script header comment.
*Lines: whole file*

### 5. `package.json`
Add `@aws-sdk/client-secrets-manager` to devDependencies (not dependencies). Optionally add convenience npm scripts (e.g. `db:users:live`, `db:remove-users:live`) that run the scripts via tsx; ensure none of these are wired into build/test/CI.
*Lines: devDependencies + scripts*

### 6. `README.md`
Add an 'Operator scripts (production DB)' section documenting: `--env live` fetches DATABASE_URL from Secrets Manager (secret id via --secret-id or LIVE_DB_SECRET_ID), never stored locally; production RDS is in a private subnet so the operator must tunnel (SSM port-forward or bastion) and pass --host-override/--port-override pointing at the local tunnel endpoint; db-users is read-only with --mask-emails; db-remove-users is dry-run by default and requires --confirm + typed email + TTY, refuses --all and refuses when CI is set, protects seed emails, and marks any pending DeletionRequest processed. State explicitly that no new infrastructure is added by this change.
*Lines: new section*

### 7. `tests/scripts/db-users.test.ts`
New test file using tsx --test with injected fakes: a fake Secrets Manager client returning a canned secret, a fake prismaFactory returning an in-memory stub, and a capturable io (stdout buffer, isTTY toggle). Cover: live mode fetches the secret and the secret/URL never appear in captured stdout; masking applied when --mask-emails and when stdout is not a TTY; dev mode output unchanged (snapshot of format).
*Lines: new file*

### 8. `tests/scripts/db-remove-users.test.ts`
New test file with injected fakes covering: --all refused for live; dry run (no --confirm) performs zero writes on the fake prisma; delete requires both --confirm and the exactly-typed email via injected prompt (mismatch aborts, no writes); refuses when no TTY (isTTY false); refuses when CI env set; seed-email guard holds in both envs; a pending DeletionRequest is marked processed within the same transaction call (assert the $transaction callback invoked both the deletionRequest update and the user delete); the audit line contains the user id and counts but no email; dev mode (--all / --email) behaviour unchanged.
*Lines: new file*

### 9. `.github/workflows/deploy.yml`
No change required, but confirm/document that these scripts are not invoked in any CI job. (No edit unless a CI guard needs asserting — the scripts themselves refuse when CI is set.)
*Lines: n/a (verification only)*

## Test Plan

## Edge Cases
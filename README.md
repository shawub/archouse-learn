# archouse-learn

A learning management system for UK schools. Teachers create courses and assign them; students work through lessons and track progress. Built with Next.js 16, Tailwind CSS, NextAuth v5, and Prisma 7.

## Environments

| | Dev (Mac Mini) | Live (AWS) |
|---|---|---|
| URL | Cloudflare Tunnel (varies) | https://learn.shoggs.co.uk |
| Runtime | Docker Compose | ECS Fargate (512 CPU / 1024 MB) |
| Database | Local PostgreSQL in Docker | RDS PostgreSQL 16 (eu-west-1) |
| Config | `.env` file | Secrets Manager (`archouse-learn/env`) |
| Deploy | `git pull` + container restart via webhook | GitHub Actions → ECR → CDK deploy |
| Infrastructure | n/a | CDK stack `ArcLearnStack` |

---

## Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router) |
| Auth | NextAuth v5 (Auth.js) — credentials + Google OAuth |
| Database | PostgreSQL 16 + Prisma 7 |
| Styling | Tailwind CSS |
| Runtime | Node.js 22, pnpm |

## Routes

| Path | Role | Description |
|---|---|---|
| `/` | public | Landing page |
| `/login` | public | Sign in |
| `/register` | public | Create account |
| `/forgot-password` | public | Request a password reset link |
| `/reset-password?token=…` | public | Set a new password from a reset link |
| `/teacher/dashboard` | TEACHER | Overview |
| `/teacher/courses` | TEACHER | Manage courses and lessons |
| `/teacher/students` | TEACHER | View enrolled students |
| `/student/dashboard` | STUDENT | Overview |
| `/student/courses` | STUDENT | Browse and continue courses |

---

## Dev environment (Mac Mini)

The Mac Mini runs the app in Docker Compose with a local PostgreSQL container. A Cloudflare Tunnel exposes it publicly for testing.

### Prerequisites

- Docker Desktop
- `cloudflared` CLI
- Node.js 22 + pnpm (for running scripts outside Docker)

### First run

```bash
git clone https://github.com/shawub/archouse-learn
cd archouse-learn
cp .env.example .env
# Edit .env — see Environment variables below
docker compose up -d
docker logs -f archouse-learn   # ready when you see ▶ Local: http://localhost:3000
```

### Environment variables (`.env`)

```env
DATABASE_URL="postgresql://postgres:postgres@db:5432/archouse_learn"

# Generate once: openssl rand -base64 32
AUTH_SECRET="..."

# Update to match your tunnel URL when sharing externally
NEXTAUTH_URL="http://localhost:3000"
ALLOWED_ORIGINS="localhost:3000"

# Leave blank until Google OAuth is needed
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""

# Leave blank — reset links are written to the server log in dev
RESEND_API_KEY=""
```

> Password reset links are logged to stdout (`[mailer] Password reset link for …`) when `RESEND_API_KEY` is not set. Links expire after 60 minutes and work once.

### Seed credentials

```bash
pnpm db:seed
```

| Role | Email | Password |
|---|---|---|
| Teacher | teacher@example.com | teacher123 |
| Student | alice@example.com | student123 |
| Student | bob@example.com | student123 |

### Docker commands

```bash
docker compose up -d                   # start (or rebuild after Dockerfile changes)
docker compose restart archouse-learn  # restart without rebuilding
docker compose down                    # stop and remove containers
docker logs -f archouse-learn          # tail logs
docker exec -it archouse-learn sh      # shell inside the app container
```

### Auto-deploy on merge

The factory's `/webhook/github` handler watches for push events on `main`. When a PR merges, it runs `git pull --rebase` on the local clone and restarts the container automatically.

**One-time setup:** in GitHub → archouse-learn → Settings → Webhooks, add `push` to the subscribed events on the existing factory webhook.

### Cloudflare Tunnel (sharing externally)

```bash
cloudflared tunnel run archouse-learn
```

Update `.env` to match the tunnel hostname, then restart:

```bash
docker compose restart archouse-learn
```

> `NEXTAUTH_URL` and `ALLOWED_ORIGINS` must always match the hostname you access the app on. Mismatches cause auth redirects and CSRF errors.

---

## Live environment (AWS)

Production runs on AWS ECS Fargate behind an ALB, with RDS PostgreSQL and ACM-managed TLS.

### Architecture

```
GitHub Actions
  └─► ECR (archouse-learn image)
        └─► ECS Fargate (ArcLearnStack-ClusterEB0386A7)
              ├─► ALB → learn.shoggs.co.uk (Route 53 / ACM)
              ├─► RDS PostgreSQL 16 (private subnet)
              └─► Secrets Manager (archouse-learn/env)
```

### Deploy

Every push to `main` triggers the GitHub Actions workflow:

1. Authenticates to AWS via OIDC (role `github-actions-deploy`, no long-lived keys)
2. Builds and pushes a Docker image tagged with `$GITHUB_SHA`
3. Runs `cdk deploy --context imageTag=$GITHUB_SHA`
4. ECS performs a rolling deploy with circuit breaker and rollback on failure

### Infrastructure (CDK)

```bash
cd infra
npm install
npx cdk diff        # preview changes
npx cdk deploy      # apply — normally done by CI, not by hand
```

Stack is in `infra/lib/stack.ts`. CDK context in `infra/cdk.json`.

### Configuration

Secrets live in AWS Secrets Manager under `archouse-learn/env`. To update a value:

```bash
# Fetch current secret, edit, re-put
aws secretsmanager get-secret-value --secret-id archouse-learn/env \
  --query SecretString --output text | jq '.'

aws secretsmanager put-secret-value \
  --secret-id archouse-learn/env \
  --secret-string '{"DATABASE_URL":"...","AUTH_SECRET":"...","RESEND_API_KEY":"...","GOOGLE_CLIENT_ID":"...","GOOGLE_CLIENT_SECRET":"...","ALLOWED_ORIGINS":"https://learn.shoggs.co.uk"}'
```

Then force a new ECS task to pick up the changes:

```bash
aws ecs update-service \
  --cluster ArcLearnStack-ClusterEB0386A7-7rHNjpf3E5or \
  --service ArcLearnStack-Service9571FDD8-wROavAfv0lFz \
  --force-new-deployment
```

### Monitoring

CloudWatch alarms (SNS topic `archouse-learn-alarms`):

- ALB 5xx errors > 10 in 5 min
- Healthy host count < 1 for 2 consecutive minutes

Subscribe an email address to the SNS topic to receive alerts.

---

## Database scripts

```bash
pnpm db:push       # sync schema without migrations (dev only)
pnpm db:migrate    # create a migration file and apply it
pnpm db:seed       # seed demo users and courses
pnpm db:studio     # open Prisma Studio
pnpm db:generate   # regenerate Prisma client after schema changes
```

Production migrations run automatically on container startup (`prisma migrate deploy`).

## Other scripts

```bash
pnpm dev           # start dev server (http://localhost:3000)
pnpm build         # production build
pnpm start         # serve production build
pnpm typecheck     # run tsc --noEmit
```

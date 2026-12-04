# Infrastructure Bootstrap

One-time setup steps to provision the AWS and DNS infrastructure from scratch. After this is done, day-to-day deploys run automatically via GitHub Actions.

## Progress

- [x] 1. Bootstrap CDK
- [x] 2. GitHub Actions IAM role
- [x] 3. ECR repository
- [x] 4. DNS
- [x] 5. First deploy
- [x] 6. Populate secrets
- [x] 7. Google OAuth redirect URI
- [ ] 8. Monitoring alerts

---

## Prerequisites

- AWS CLI configured with admin credentials for account `877353262122`
- AWS CDK CLI: `npm install -g aws-cdk`
- GitHub CLI: `brew install gh` and `gh auth login`
- Node.js 22 + pnpm

---

## 1. Bootstrap CDK

CDK needs a staging bucket and roles in the account before it can deploy stacks.

```bash
cd infra
npm install
npx cdk bootstrap aws://877353262122/eu-west-1
```

---

## 2. GitHub Actions IAM role

GitHub Actions authenticates via OIDC — no long-lived access keys.

### 2a. Create the OIDC provider (once per account)

```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1
```

### 2b. Create the IAM role

GitHub's OIDC token includes numeric user and repo IDs in the `sub` claim to prevent sub-claim collisions if a username is ever transferred. The format is `repo:USERNAME@USER_ID/REPO@REPO_ID:ref:...`. Use the numeric IDs for a more secure pin.

```bash
aws iam create-role \
  --role-name github-actions-deploy \
  --assume-role-policy-document '{
    "Version": "2012-10-17",
    "Statement": [{
      "Effect": "Allow",
      "Principal": { "Federated": "arn:aws:iam::877353262122:oidc-provider/token.actions.githubusercontent.com" },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringLike": { "token.actions.githubusercontent.com:sub": "repo:shawub@9460933/archouse-learn@1437216158:*" },
        "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" }
      }
    }]
  }'
```

> To find the IDs for a different repo: user ID from `gh api user --jq .id`, repo ID from `gh api repos/OWNER/REPO --jq .id`.

### 2c. Attach permissions

```bash
aws iam attach-role-policy \
  --role-name github-actions-deploy \
  --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
```

> AdministratorAccess is used for simplicity at this stage. Scope this down once the stack stabilises.

---

## 3. ECR repository

CDK imports the repo rather than creating it, so it must exist before the first deploy.

```bash
aws ecr create-repository \
  --repository-name archouse-learn \
  --region eu-west-1
```

---

## 4. DNS

The app runs on `learn.shoggs.co.uk`. DNS is split across Squarespace (registrar for `shoggs.co.uk`) and Route 53 (authoritative for both zones).

### 4a. Create the hosted zones

```bash
# Parent zone
aws route53 create-hosted-zone \
  --name shoggs.co.uk \
  --caller-reference shoggs-$(date +%s)

# Subdomain zone
aws route53 create-hosted-zone \
  --name learn.shoggs.co.uk \
  --caller-reference learn-shoggs-$(date +%s)
```

Note the NS records for both zones from the output (or `aws route53 list-hosted-zones`).

### 4b. Update Squarespace nameservers

In Squarespace → Domains → `shoggs.co.uk` → DNS → Nameservers, switch to **Custom** and enter the four NS values from the `shoggs.co.uk` hosted zone.

DNS propagation can take up to 48 hours but is usually under an hour.

### 4c. Add NS delegation in the parent zone

The parent zone must delegate `learn.shoggs.co.uk` to the subdomain zone's nameservers.

```bash
# Get the subdomain zone ID and its NS records
ZONE_ID=$(aws route53 list-hosted-zones \
  --query "HostedZones[?Name=='learn.shoggs.co.uk.'].Id" \
  --output text | cut -d/ -f3)

NS_RECORDS=$(aws route53 get-hosted-zone --id $ZONE_ID \
  --query 'DelegationSet.NameServers' --output json)

# Get the parent zone ID
PARENT_ID=$(aws route53 list-hosted-zones \
  --query "HostedZones[?Name=='shoggs.co.uk.'].Id" \
  --output text | cut -d/ -f3)

# Add NS delegation — replace the Values array with the actual NS records
aws route53 change-resource-record-sets \
  --hosted-zone-id $PARENT_ID \
  --change-batch '{
    "Changes": [{
      "Action": "CREATE",
      "ResourceRecordSet": {
        "Name": "learn.shoggs.co.uk",
        "Type": "NS",
        "TTL": 300,
        "ResourceRecords": [
          {"Value": "ns-XXX.awsdns-XX.com."},
          {"Value": "ns-XXX.awsdns-XX.net."},
          {"Value": "ns-XXX.awsdns-XX.org."},
          {"Value": "ns-XXX.awsdns-XX.co.uk."}
        ]
      }
    }]
  }'
```

---

## 5. First deploy

GitHub Actions can't run until the ECR repo and DNS zones exist. The first image must be pushed manually to unblock CDK (which needs a valid image tag to deploy the ECS service).

```bash
# Authenticate Docker to ECR
aws ecr get-login-password --region eu-west-1 \
  | docker login --username AWS --password-stdin \
    877353262122.dkr.ecr.eu-west-1.amazonaws.com

# Build and push from the repo root
docker build -t archouse-learn .
docker tag archouse-learn:latest \
  877353262122.dkr.ecr.eu-west-1.amazonaws.com/archouse-learn:latest
docker push \
  877353262122.dkr.ecr.eu-west-1.amazonaws.com/archouse-learn:latest
```

Then deploy the CDK stack:

```bash
cd infra
npx cdk deploy
```

CDK will create the VPC, RDS instance, ECS cluster, ALB, ACM certificate, and Route 53 alias record. The ACM certificate validates via DNS automatically against the `learn.shoggs.co.uk` zone.

---

## 6. Populate secrets

After the first CDK deploy, the `archouse-learn/env` secret exists in Secrets Manager but contains placeholder values. Populate it before the ECS task can start successfully.

```bash
# Get the RDS endpoint from CDK outputs
aws cloudformation describe-stacks --stack-name ArcLearnStack \
  --query 'Stacks[0].Outputs' --output table

# Get the RDS master password ARN
DB_SECRET_ARN=$(aws cloudformation describe-stacks --stack-name ArcLearnStack \
  --query "Stacks[0].Outputs[?OutputKey=='DbSecretArn'].OutputValue" \
  --output text)

# Read the generated password
aws secretsmanager get-secret-value --secret-id $DB_SECRET_ARN \
  --query SecretString --output text | jq '.password'
```

Then put the real values:

```bash
aws secretsmanager put-secret-value \
  --secret-id archouse-learn/env \
  --secret-string '{
    "DATABASE_URL": "postgresql://<user>:<password>@<db-endpoint>:5432/archouse_learn",
    "AUTH_SECRET": "<openssl rand -base64 32>",
    "RESEND_API_KEY": "<from resend.com>",
    "GOOGLE_CLIENT_ID": "<from Google Cloud Console>",
    "GOOGLE_CLIENT_SECRET": "<from Google Cloud Console>",
    "ALLOWED_ORIGINS": "https://learn.shoggs.co.uk"
  }'
```

Force a new ECS task to pick up the secrets:

```bash
aws ecs update-service \
  --cluster ArcLearnStack-ClusterEB0386A7-7rHNjpf3E5or \
  --service ArcLearnStack-Service9571FDD8-wROavAfv0lFz \
  --force-new-deployment
```

---

## 7. Google OAuth

In [Google Cloud Console](https://console.cloud.google.com) → APIs & Services → Credentials → your OAuth client:

- Add `https://learn.shoggs.co.uk/api/auth/callback/google` as an **Authorised redirect URI**

---

## 8. Monitoring alerts

Subscribe an email address to the CloudWatch alarm SNS topic:

```bash
TOPIC_ARN=$(aws cloudformation describe-stacks --stack-name ArcLearnStack \
  --query "Stacks[0].Outputs[?OutputKey=='AlarmTopicArn'].OutputValue" \
  --output text)

aws sns subscribe \
  --topic-arn $TOPIC_ARN \
  --protocol email \
  --notification-endpoint dashaw@archouse.ltd
```

Confirm the subscription from the email AWS sends.

---

## Verification

```bash
# Stack healthy
aws cloudformation describe-stacks --stack-name ArcLearnStack \
  --query 'Stacks[0].StackStatus'

# ECS task running
aws ecs describe-services \
  --cluster ArcLearnStack-ClusterEB0386A7-7rHNjpf3E5or \
  --services ArcLearnStack-Service9571FDD8-wROavAfv0lFz \
  --query 'services[0].{Running:runningCount,Desired:desiredCount}'

# App responding
curl -s -o /dev/null -w "%{http_code}" https://learn.shoggs.co.uk/api/health
```

All three should return `CREATE_COMPLETE`, `{"Running":1,"Desired":1}`, and `200` respectively.

---

## Rebuild after teardown

`ArcLearnStack` was destroyed on 2026-12-04 to save cost. This section covers bringing it back. It differs from a from-scratch build in the ways below.

### Still in place (skip these steps)

- 1 — CDK bootstrap (`CDKToolkit` stack)
- 2 — `github-actions-deploy` IAM role and the GitHub OIDC provider
- 3 — ECR repo `archouse-learn` (images kept)
- 4 — Route 53 zones and the Squarespace nameserver delegation
- 7 — Google OAuth redirect URI (the domain is unchanged)

### Gone

- Everything in the stack, including the `archouse-learn/env` secret. It was deleted outright with no recovery window, so you'll need all its values again: `AUTH_SECRET`, `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- The database. A final snapshot survives: `arclearnstack-snapshot-db5d02a0a9-jwjgi4iblg19`.

### Steps

1. **Re-enable deploys.**
   ```bash
   gh workflow enable deploy.yml -R shawub/archouse-learn
   ```
   Merging to `main` deploys again from now on. Factory promotions with risk up to the `main` `autoMergeMaxRisk` setting merge automatically, so check that setting before you re-enable.

2. **Choose the image.** A plain `npx cdk deploy` uses the `latest` tag, which is from 2026-11-28 and older than `main`. Deploy a specific image instead:
   ```bash
   cd infra
   npx cdk deploy --context imageTag=<git sha of an image in ECR>
   ```
   Or let GitHub Actions do it: a push to `main` builds, pushes and deploys `$GITHUB_SHA`.

3. **Secrets vs. the deployment circuit breaker.** The ECS task can't start until `archouse-learn/env` holds real values. The stack creates that secret with `REPLACE_ME` placeholders, and the service has `circuitBreaker: { rollback: true }`. So the first deploy can fail and roll the whole stack back before you've populated the secret.
   - Fill in the secret (step 6 above) as soon as it appears in Secrets Manager while the deploy runs. If the stack rolls back anyway:
   - Temporarily set `desiredCount: 0` in `lib/stack.ts`, deploy, populate the secret, set `desiredCount` back to `1`, and deploy again.

4. **Database: start empty or restore.**
   - **Empty:** nothing to do. The container runs `npx prisma migrate deploy` on start, so the schema is created automatically.
   - **Restore data:** swap `rds.DatabaseInstance` for `rds.DatabaseInstanceFromSnapshot` in `lib/stack.ts` for the deploy that creates the database:
     ```ts
     const db = new rds.DatabaseInstanceFromSnapshot(this, 'Db', {
       snapshotIdentifier: 'arclearnstack-snapshot-db5d02a0a9-jwjgi4iblg19',
       credentials: rds.SnapshotCredentials.fromGeneratedSecret('postgres'),
       // keep engine, instanceType, vpc, vpcSubnets, multiAz, backupRetention,
       // deletionProtection and removalPolicy as in the current DatabaseInstance
     })
     ```
     The snapshot keeps its own database name and encryption, so drop `databaseName` and `storageEncrypted`. `fromGeneratedSecret` resets the master password, so build `DATABASE_URL` from the new `DbSecretArn`. Check the master username against the snapshot first (`aws rds describe-db-snapshots`); CDK's default is `postgres`. Once the instance exists, leave the code as `DatabaseInstanceFromSnapshot`. Switching back to `DatabaseInstance` replaces the database.

5. **Resource names changed.** The cluster and service names written into step 6 and **Verification** belong to the old stack. Read the new ones from the stack outputs:
   ```bash
   aws cloudformation describe-stacks --stack-name ArcLearnStack \
     --query "Stacks[0].Outputs[?OutputKey=='ClusterName' || OutputKey=='ServiceName']" --output table
   ```

6. **Alarms:** the SNS topic is new, so redo step 8 to subscribe your email again.

7. **Verify** with the checks in **Verification**, using the new names.

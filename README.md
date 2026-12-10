# Serverless GraphQL Blog API (Apollo Server on Lambda & DynamoDB)

> **Course:** Cloud Computing — Đợt 2, HK1 2026–2027 (HCMUTE)  
> **Instructor:** Huỳnh Xuân Phụng  
> **Team:** 2 students (`22110220`, `24110338`)  
> **AWS Region:** `us-east-1` (AWS Academy Learner Lab)

## Overview

A Serverless GraphQL API (Query, Mutation, Cursor-based Pagination) for a **Blog** domain (`User`, `Post`, `Comment`, `Tag`) built with **Apollo Server v4** on **AWS Lambda**, **Amazon API Gateway (HTTP API)**, **Amazon DynamoDB (Single-Table)**, **SSM Parameter Store**, and **Amazon CloudWatch**, accompanied by a read-only **REST API baseline** sharing the same data layer to benchmark request count, latency (p50/p95), and payload size.

- **No AWS AppSync** (per project requirements)
- **No custom IAM roles created** — all Lambda functions attach the pre-provisioned Learner Lab `LabRole`
- **No VPC in Phase 1** — all services are AWS-managed over HTTPS + IAM, avoiding hourly NAT Gateway cost

![AWS Architecture Phase 1](docs/architecture-v1.png)

## Repository Structure

```
Cloudcomputing_GRAPHQl/
├── infra/
│   └── foundation.yaml        # CloudFormation stack: encrypted, versioned S3 SAM artifact bucket
├── scripts/
│   └── bootstrap-ssm.sh       # Verifies LabRole & creates tagged /blog/jwt-secret SecureString
├── src/
│   └── hello/
│       └── handler.ts         # Week 1 smoke-test Lambda verifying DynamoDB, SSM, CloudWatch, LabRole
├── docs/
│   ├── architecture-v1.drawio # Editable draw.io source (AWS4 icons)
│   ├── architecture-v1.png    # Exported architecture diagram v1
│   ├── design.md              # Architecture & service justification document
│   ├── ai-usage.md            # AI Usage Declaration (Rubric Appendix B)
│   └── worklog/
│       └── week1.md           # Weekly Worklog (Rubric Appendix A)
├── evidence/
│   └── w1/                    # Untouched AWS Console screenshots (Account ID, Region, timestamp)
├── template.yaml              # AWS SAM application template
├── Makefile                   # One-command deploy, smoke test, and cleanup automation
└── README.md
```

## Prerequisites

- **Node.js 20+** and `npm`
- **AWS CLI v2** and **AWS SAM CLI**
- Active **AWS Academy Learner Lab** session (`us-east-1`)

### Configure Learner Lab Credentials

1. Open AWS Academy → **Learner Lab** → click **Start Lab** (wait for the green dot next to `AWS`).
2. Click **AWS Details** → **AWS CLI: Show** → copy the `[default]` credentials block into `~/.aws/credentials`.
3. Set default region in `~/.aws/config`:
   ```ini
   [default]
   region = us-east-1
   output = json
   ```
4. Verify connection:
   ```bash
   make check-aws
   ```

> **Security:** Never commit `~/.aws/credentials`, `.env`, or `.pem`/`.ppk` files to Git.

## Deploy Instructions (Week 1 Foundation + Smoke App)

Replace `OWNER_TAG` with your Student ID (`22110220` or `24110338`) so each team member can deploy cleanly in their own Learner Lab account:

```bash
# 1. Install dependencies
npm install

# 2. Deploy Foundation Stack (S3 Artifact Bucket with SSE, Versioning, Public Access Block, Tags)
make foundation OWNER_TAG=22110220

# 3. Bootstrap SSM SecureString parameter (/blog/jwt-secret) & verify LabRole
make ssm OWNER_TAG=22110220

# 4. Build & Deploy App Stack (HTTP API, Hello Lambda with LabRole, DynamoDB BlogTable, LogGroup)
make deploy OWNER_TAG=22110220

# 5. Run Smoke Test against the deployed /health endpoint
make smoke OWNER_TAG=22110220
```

## Cleanup Instructions (Run After Every Lab Session!)

To protect the Learner Lab budget and follow course rules:

```bash
# Delete the application stack (keeps the $0 empty S3 artifact bucket for next session)
make destroy-app OWNER_TAG=22110220

# Or delete EVERYTHING (app stack + empty/delete S3 bucket + foundation stack + SSM secret)
make destroy-all OWNER_TAG=22110220
```

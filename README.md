# Serverless GraphQL Blog API (Apollo Server on Lambda & DynamoDB)

> **Course:** Cloud Computing — Đợt 2, HK1 2026–2027 (HCMUTE)  
> **Instructor:** Huỳnh Xuân Phụng  
> **Team:** Nguyễn Hoàng Việt Sang (`22110220`, Lead) · Nguyễn Ngọc Thịnh (`24110338`)  
> **AWS Region:** `us-east-1` (AWS Academy Learner Lab)

## Overview

A Serverless GraphQL API (Query, Mutation, Relay Cursor-based Pagination) for a **Blog** domain (`User`, `Post`, `Comment`, `Tag`) built with **Apollo Server v4** on **AWS Lambda (Node.js 22, ARM64)**, **Amazon API Gateway (HTTP API)**, **Amazon DynamoDB (Single-Table)**, **SSM Parameter Store**, and **Amazon CloudWatch**, accompanied by a read-only **REST API baseline** sharing the same data layer (`src/db/repo.ts`) to benchmark request count, payload size, DynamoDB calls, and latency (p50/p95, cold vs warm start).

- **No AWS AppSync** (per project requirements)
- **No custom IAM roles created** — all Lambda functions attach Learner Lab `LabRole`
- **No VPC in Phase 1** — all services are AWS-managed over HTTPS + IAM, avoiding NAT Gateway charges
- **Security:** Public `Query` operations; JWT HS256 (`Authorization: Bearer <token>`) required for all `Mutation` operations with ownership check on `updatePost`/`deletePost`; `depthLimit(5)` validation rule
- **Observability & CI:** CloudWatch Embedded Metric Format (EMF) logs (`BlogGraphQL/API`), Dashboard + 4 Alarms (`Errors > 5`, `Duration p95 > 3000ms`), DynamoDB Local integration tests, and GitHub Actions CI (`.github/workflows/ci.yml`)

![AWS Architecture Phase 1](docs/architecture-v1.png)

## Repository Structure

```text
Cloudcomputing_GRAPHQl/
├── .github/workflows/ci.yml   # GitHub Actions CI (typecheck, unit, DynamoDB Local integration, sam validate --lint)
├── infra/foundation.yaml      # CloudFormation stack: encrypted, versioned S3 SAM artifact bucket
├── scripts/
│   ├── bootstrap-ssm.sh       # Verifies LabRole & creates tagged /blog/jwt-secret SecureString
│   ├── seed.ts                # Deterministic seed (50 users, 500 posts, 5,000 comments = 5,550 items)
│   ├── benchmark.ts           # Pure-HTTP GraphQL vs REST benchmark (S1/S2/S3, fair payload, Non-2xx tracking)
│   ├── run-live-benchmark.sh  # Orchestrates true cold starts, warm 1/5/10 VUs, DL ON/OFF, 256/512 MB sweep & EMF pull
│   └── plot_benchmark.py      # Generates PNG charts (matplotlib) into evidence/w4/charts/
├── src/
│   ├── db/                    # DynamoDB client + Single-Table repository (PK/SK + GSI1, BatchGetItem <= 100)
│   ├── graphql/               # Apollo Server handler, inline schema, DataLoader, resolvers
│   ├── rest/                  # Read-only REST baseline handler (GET /rest/posts, /users, /comments)
│   ├── lib/                   # JWT auth, pagination cursors, CloudWatch EMF helper, benchmark stats
│   └── hello/                 # Week 1 smoke-test Lambda (/health)
├── tests/
│   ├── unit/                  # Jest unit tests (pagination, repo, rest, dataloader, auth, emf, benchmark)
│   └── integration/           # End-to-end DynamoDB Local integration tests
├── docs/
│   ├── design.md              # Architecture & service justification document (Phase 1)
│   ├── benchmark-report.md    # Research question, live AWS results, cost sweep & alternatives comparison
│   ├── ai-usage.md            # AI usage declaration & reflection (Rubric Appendix B)
│   ├── plans/                 # Week 3 & Week 4 plans
│   └── worklog/               # Weekly worklogs (week1, week3, week4)
├── evidence/w1..w4/           # AWS Console screenshots, CLI outputs, raw benchmark data, EMF logs & charts
├── template.yaml              # AWS SAM template (HTTP API, 3 Lambdas, DynamoDB, Dashboard & 4 Alarms)
└── Makefile                   # One-command deploy, smoke test, and cleanup automation
```

## Prerequisites

- **Node.js 22+** and `npm`
- **Python 3 + `matplotlib`** (only for regenerating benchmark charts)
- **Docker** (only for running local DynamoDB Local integration tests)
- **AWS CLI v2**, **AWS SAM CLI**, and an active **AWS Academy Learner Lab** session (`us-east-1`)

## Local Development & Tests

```bash
npm ci
npm run typecheck
npm test                  # 7 unit test suites (43 tests)
npm run test:integration  # Requires DynamoDB Local on http://localhost:8000
```

## Deploy, Seed & Benchmark on AWS Learner Lab

```bash
# 1. Verify AWS credentials and LabRole
make check-aws

# 2. Deploy Foundation Stack (S3 bucket) & SSM JWT secret (first time only)
make foundation OWNER_TAG=22110220
make ssm OWNER_TAG=22110220

# 3. Build & Deploy App Stack (HTTP API, GraphQL, REST, DynamoDB, Dashboard & Alarms)
make deploy OWNER_TAG=22110220
make smoke OWNER_TAG=22110220

# 4. Seed 5,550 deterministic items
TABLE_NAME=blog-table-dev-22110220 AWS_REGION=us-east-1 npm run seed

# 5. Run Week 4 live AWS benchmark suite + EMF logs + charts
OWNER_TAG=22110220 bash scripts/run-live-benchmark.sh
```

> **Security:** Never commit `~/.aws/credentials`, `.env`, or `.pem`/`.ppk` files to Git.

## Cleanup Instructions

```bash
# Delete the application stack (keeps the empty S3 artifact bucket)
make destroy-app OWNER_TAG=22110220

# Or delete EVERYTHING (app stack + S3 bucket + foundation stack + SSM secret)
make destroy-all OWNER_TAG=22110220
```

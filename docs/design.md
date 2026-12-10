# Architecture & Design Document — Week 1

## 1. Problem Statement & Scope
Build a **Serverless GraphQL Blog API** supporting Queries, Mutations, and Relay Cursor-based Pagination on **AWS Lambda** behind **Amazon API Gateway (HTTP API)**, backed by **Amazon DynamoDB (Single-Table)**, authenticated via self-configured **JWT (HS256)**, monitored via **Amazon CloudWatch**, and benchmarked against a read-only **REST baseline** sharing the same data repository layer.

## 2. Architecture Diagram (v1)
See [architecture-v1.png](architecture-v1.png) (editable source: [architecture-v1.drawio](architecture-v1.drawio)).

## 3. AWS Services & Justification

| Service | Role | Justification |
|---|---|---|
| **Amazon API Gateway (HTTP API)** | Public HTTPS entry point (`/graphql`, `/rest/*`), CORS, stage throttling (20 rps / burst 50) | ~70% lower cost and lower gateway latency overhead than REST API, keeping GraphQL vs REST benchmarks unbiased. |
| **AWS Lambda (Node.js 20, ARM64)** | Compute for `GraphQL Core` and `REST Baseline` | Pay-per-use serverless compute; ARM64 (Graviton2) improves price-performance by ~20%; bundled with `esbuild` for fast cold starts. |
| **Amazon DynamoDB (On-Demand)** | Single-Table (`BlogTable`) with `PK`/`SK` + `GSI1`, SSE enabled | Millisecond latency, `PAY_PER_REQUEST` costs `$0` when idle, ideal for Learner Lab budget. |
| **AWS Systems Manager (Parameter Store)** | Stores `/blog/jwt-secret` as `SecureString` | Avoids hard-coding secrets in source code or plaintext environment variables; cached in Lambda memory across warm invocations. |
| **Amazon CloudWatch** | Structured JSON logs (7-day retention), EMF custom metrics (`DynamoCalls`, `Latency`), Dashboard & Error Alarms | Proves DataLoader effectiveness quantitatively (reducing N+1 DynamoDB calls) and monitors Lambda health. |
| **Amazon S3 + AWS SAM / CloudFormation** | Encrypted, versioned artifact bucket + 2 reproducible IaC stacks (`foundation` + `app`) | Guarantees 1-command rebuild (`make deploy`) and clean teardown (`make destroy-app` / `make destroy-all`). |
| **IAM (`LabRole`)** | Execution role attached to Lambda functions | Strictly obeys AWS Learner Lab policy (no IAM user/group/role creation). |

## 4. Learner Lab Compliance & VPC Decision
- **Region:** Fixed to `us-east-1`.
- **IAM:** Every Lambda sets `Role: !Sub arn:aws:iam::${AWS::AccountId}:role/LabRole`; no SAM `Policies:` that auto-create roles.
- **Lambda Concurrency (≤ 10):** Load tests capped at 1 / 5 / 10 VUs; throttling behavior documented.
- **No VPC in Phase 1:** All selected services are AWS-managed and communicate over HTTPS authenticated with IAM (`LabRole`). Placing Lambda inside a VPC would require a NAT Gateway (hourly charge risking Learner Lab budget) or paid Interface Endpoints and increase cold-start overhead. VPC will be introduced in Phase 3 when integrating ElastiCache Redis.

## 5. DynamoDB Single-Table Design (`BlogTable`)

| Entity | PK | SK | GSI1PK | GSI1SK |
|---|---|---|---|---|
| **User** | `USER#<id>` | `PROFILE` | `EMAIL#<email>` | `USER` |
| **Post** | `POST#<id>` | `META` | `POSTS` | `<createdAt>` |
| **Comment** | `POST#<postId>` | `COMMENT#<createdAt>#<id>` | `AUTHOR#<userId>` | `<createdAt>` |

## 6. Tagging Plan
All resources created via CloudFormation/SAM and CLI scripts carry:
- `Project`: `serverless-graphql-blog`
- `Owner`: `<StudentID>` (`22110220` or `24110338`)
- `Environment`: `dev`

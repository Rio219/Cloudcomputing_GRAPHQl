# Architecture & Design Document — Phase 1 (Final)

## 1. Problem Statement & Scope
Build a **Serverless GraphQL Blog API** supporting Queries, Mutations, and Relay Cursor-based Pagination on **AWS Lambda** behind **Amazon API Gateway (HTTP API)**, backed by **Amazon DynamoDB (Single-Table)**, authenticated via self-configured **JWT (HS256)**, monitored via **Amazon CloudWatch**, and benchmarked against a read-only **REST baseline** sharing the same data repository layer.

## 2. Architecture Diagram (v1)
See [architecture-v1.png](architecture-v1.png) (editable source: [architecture-v1.drawio](architecture-v1.drawio); final updated diagram planned as `architecture-final`).

## 3. AWS Services & Justification

| Service | Role | Justification |
|---|---|---|
| **Amazon API Gateway (HTTP API)** | Public HTTPS entry point (`/graphql`, `/rest/*`), CORS, stage throttling (20 rps / burst 50) | ~70% lower cost and lower gateway latency overhead than REST API, keeping GraphQL vs REST benchmarks unbiased. |
| **AWS Lambda (Node.js 22, ARM64)** | Compute for `GraphQL Core` and `REST Baseline` (`ReservedConcurrentExecutions: 5` each) | Pay-per-use serverless compute; ARM64 (Graviton2) improves price-performance by ~20%; bundled with `esbuild` for fast cold starts. |
| **Amazon DynamoDB (On-Demand)** | Single-Table (`BlogTable`) with `PK`/`SK` + `GSI1`, default AWS-owned encryption at rest | Millisecond latency, `PAY_PER_REQUEST` costs `$0` when idle, ideal for Learner Lab budget. Custom KMS SSE is omitted because Learner Lab throws `KMS NotFoundException`. |
| **AWS Systems Manager (Parameter Store)** | Stores `/blog/jwt-secret` as `SecureString` | Avoids hard-coding secrets in source code or plaintext environment variables; cached in Lambda memory across warm invocations. |
| **Amazon CloudWatch** | Structured JSON logs (7-day retention), EMF custom metrics (`BlogGraphQL/API`: `LatencyMs`, `DynamoDBCalls`), Dashboard & 4 Alarms | Proves DataLoader effectiveness quantitatively (2 vs 11 DynamoDB calls on S2) and monitors Lambda Errors > 5 / Duration p95 > 3000ms. |
| **Amazon S3 + AWS SAM / CloudFormation + GitHub Actions** | Encrypted, versioned artifact bucket + 2 reproducible IaC stacks (`foundation` + `app`) + CI (`typecheck`, unit tests, DynamoDB Local integration tests, `sam validate --lint`) | Guarantees 1-command rebuild (`make deploy`), automated PR verification, and clean teardown (`make destroy-app` / `make destroy-all`). |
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

## 6. Security & Query Protection
- **Authentication:** `Query` operations (`post`, `posts`, `user`) are public; all `Mutation` operations (`createPost`, `updatePost`, `deletePost`, `addComment`) require `Authorization: Bearer <JWT>` signed with HS256 using `/blog/jwt-secret`. `authorId` is derived from JWT `sub`, and `updatePost`/`deletePost` verify ownership (`FORBIDDEN` otherwise).
- **Query Depth Limiting:** `ApolloServer` enforces `validationRules: [depthLimit(5)]` (blocks deeply nested queries such as `posts -> comments -> author` at depth 6 with HTTP 400 / `GRAPHQL_VALIDATION_FAILED`, `DynamoDBCalls: 0`).
- **Introspection:** Disabled automatically when `STAGE=prod`.

## 7. Tagging Plan
All resources created via CloudFormation/SAM and CLI scripts carry:
- `Project`: `serverless-graphql-blog`
- `Owner`: `<StudentID>` (`22110220` or `24110338`)
- `Environment`: `dev`

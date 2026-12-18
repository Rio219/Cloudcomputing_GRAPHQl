# Kế hoạch Tuần 3 (19/12 – 25/12/2026)

**Goal Tuần 3:** Hoàn thiện bảo mật (JWT + depth limit), giám sát (CloudWatch EMF, Dashboard, Alarm), kiểm thử tích hợp (DynamoDB Local) và tự động hóa CI/CD (GitHub Actions), đồng thời bổ sung đầy đủ bằng chứng còn thiếu từ Tuần 2.

---

## 1. Xử lý tồn đọng Tuần 2 (Sang – `22110220`)
- [x] Merge `feat/week2-part2-graphql` vào `main` (local, chờ push).
- [ ] Bổ sung response mẫu GraphQL (1 `query` + 1 `mutation`) vào `evidence/w2/cli-outputs.txt`.

## 2. Phần việc của Sang (`22110220` — Security & Depth Limiting)
- **JWT Authentication (`src/lib/auth.ts`, `src/graphql/handler.ts`, `src/graphql/resolvers/index.ts`):**
  - Đọc secret từ `process.env.JWT_SECRET` hoặc SSM Parameter `/blog/jwt-secret` (cache ở module scope).
  - `Query` (`post`, `posts`, `user`) công khai.
  - Tất cả `Mutation` (`createPost`, `updatePost`, `deletePost`, `addComment`) bắt buộc `Authorization: Bearer <token>`, lấy `userId` từ `sub` trong JWT.
  - Kiểm tra quyền sở hữu (`authorId === context.userId`) cho `updatePost` và `deletePost`.
- **Query Depth Limiting (`src/graphql/handler.ts`):**
  - Cấu hình `validationRules: [depthLimit(5)]` trong `ApolloServer` để chặn query lồng sâu quá 5 tầng.
- **Unit Tests (`tests/unit/auth.test.ts`):**
  - Verify token hợp lệ/hết hạn/thiếu token, kiểm tra `depthLimit(5)` chặn query sâu > 5.

## 3. Phần việc của Thịnh (`24110338` — Monitoring, Integration Test & CI)
*(Spec Input/Output để Thịnh triển khai)*

### 3.1. CloudWatch EMF Metrics & Logs
- **Input:**
  - Mỗi request tại `src/graphql/handler.ts` và `src/rest/handler.ts`.
  - Biến môi trường `DATALOADER_ENABLED` (`true` / `false`).
  - Số lần gọi DynamoDB trong `src/db/repo.ts` (đếm số request thực tế trong mỗi invocation).
- **Output:**
  - Log JSON chuẩn CloudWatch Embedded Metric Format (EMF) ra `stdout` với Namespace `BlogGraphQL/API`.
  - Các metric: `LatencyMs` (Milliseconds), `DynamoDBCalls` (Count), kèm dimensions `OperationName`, `ApiType` (`GraphQL` | `REST`), `DataLoaderEnabled` (`true` | `false`).
  - Ảnh chụp CloudWatch Logs / Metrics thể hiện số lần gọi DynamoDB giảm khi `DATALOADER_ENABLED=true` so với `DATALOADER_ENABLED=false`.

### 3.2. CloudWatch Dashboard & Alarms (`template.yaml`)
- **Input:** Tên `GraphqlFunction`, `RestFunction`, `BlogTable`, `HttpApi`.
- **Output:**
  - `AWS::CloudWatch::Dashboard` hiển thị Invocations, Duration (p50/p95), Errors, và `DynamoDBCalls`.
  - `AWS::CloudWatch::Alarm` cảnh báo khi Lambda Errors > 5 trong 5 phút hoặc Duration p95 > 3000ms.

### 3.3. Integration Tests với DynamoDB Local (`tests/integration/`)
- **Input:** DynamoDB Local container (`amazon/dynamodb-local:latest` tại `http://localhost:8000`), `DYNAMODB_ENDPOINT=http://localhost:8000`.
- **Output:**
  - Script `npm run test:integration` tự tạo bảng `BlogTable` (PK/SK + GSI1), seed dữ liệu mẫu, chạy end-to-end test cho `Query`, `Mutation` (kèm JWT), và `REST`.

### 3.4. GitHub Actions CI (`.github/workflows/ci.yml`)
- **Input:** Push / Pull Request lên `main` hoặc `feat/*`.
- **Output:** Workflow chạy `npm ci`, `npm run typecheck`, `npm test`, `npm run test:integration` (với service `dynamodb-local`), và `sam validate --lint`.

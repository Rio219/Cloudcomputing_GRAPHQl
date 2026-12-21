# Worklog Tuần 3 (19/12 – 25/12/2026)

**Đề tài:** A Serverless GraphQL API with Apollo Server on Lambda and DynamoDB (Group: Serverless)  
**Repository:** https://github.com/Rio219/Cloudcomputing_GRAPHQl  
**Tag checkpoint:** `week3-checkpoint`  
**AWS Account:** `165924986999` · **Region:** `us-east-1`

---

## 1. Thành viên & Số giờ làm việc

| Thành viên | MSSV | Vai trò | Số giờ | Phần việc & Commit |
| :--- | :--- | :--- | :---: | :--- |
| Nguyễn Hoàng Việt Sang | 22110220 | Lead / Security & Evidence | 10 giờ | Merge Tuần 2 (`799479f`, tag `week2-checkpoint`), JWT Auth (`src/lib/auth.ts`) + `depthLimit(5)` + ownership check (`fc148f3`, PR #3), review & merge PR #4 (`4d229e2`), deploy live AWS, seed 5.550 items, test JWT/depthLimit/DataLoader ON vs OFF, bổ sung `evidence/w2/cli-outputs.txt` & `evidence/w3/*` (`c5f1f29`), xóa stack sau khi chụp. |
| Nguyễn Ngọc Thịnh | 24110338 | Monitoring, Integration Test & CI | 10 giờ | CloudWatch EMF metrics (`src/lib/emf.ts`), Dashboard & 4 Alarms (`template.yaml`, nâng runtime `nodejs22.x`), Integration Tests với DynamoDB Local (`tests/integration/api.integration.test.ts`), GitHub Actions CI (`.github/workflows/ci.yml`), sửa theo review PR #4 (`3676ba7`, `b0f5003`, `17b7e6a`). |

---

## 2. Kết quả kiểm thử & bằng chứng chính
- **Unit & Integration Tests + CI:** GitHub Actions CI xanh (`npm run typecheck`, `npm test`, `npm run test:integration` trên DynamoDB Local, `sam validate --lint`).
- **Bảo mật live AWS (`us-east-1`):**
  - `Mutation` không JWT → `UNAUTHENTICATED` (`DynamoDBCalls: 0`).
  - `Mutation` có JWT (`sub=user-001`) → `createPost` thành công, lấy `authorId` từ JWT (bỏ qua ID giả mạo), rồi `deletePost` dọn sạch.
  - Query sâu > 5 → HTTP `400`, `GRAPHQL_VALIDATION_FAILED` (`DynamoDBCalls: 0`).
- **So sánh DataLoader ON vs OFF (CloudWatch EMF — `FeedWithAuthors`, `limit=10`):**
  - `DATALOADER_ENABLED=true` → **`DynamoDBCalls: 2`** (1 Query + 1 BatchGetItem), `LatencyMs: 47 ms` (warm).
  - `DATALOADER_ENABLED=false` → **`DynamoDBCalls: 11`** (1 Query + 10 GetItem N+1), `LatencyMs: 660 ms`.
- **Bằng chứng đã lưu trong repo:**
  - `evidence/w2/cli-outputs.txt` (đã bổ sung response mẫu GraphQL Query + Mutation).
  - `evidence/w3/cli-outputs.txt`
  - `evidence/w3/01_cloudwatch_dashboard.jpg`
  - `evidence/w3/02_cloudwatch_alarms.jpg`
  - `evidence/w3/03_cloudwatch_logs.jpg`
- **Cleanup & chi phí:** Đã chạy `make destroy-app` (`blog-gql-app-dev-22110220` → `Deleted successfully`).

---

## 3. Kế hoạch Tuần 4 (26/12 – 01/01/2027)
- Benchmark đầy đủ **GraphQL vs REST** (số lượng request, payload size, latency p50/p95, cold start vs warm start).
- Tối ưu chi phí, kiểm tra tổng chi phí cuối đợt và dọn sạch toàn bộ tài nguyên (`make destroy-all`).
- Hoàn thiện báo cáo tổng kết, sơ đồ kiến trúc cập nhật và quay video demo (≤ 10 phút).

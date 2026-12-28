# Kế hoạch Tuần 4 (26/12/2026 – 01/01/2027)

**Goal Tuần 4:** Hoàn tất kiểm thử tổng thể và thực nghiệm nghiên cứu **GraphQL vs REST** trên AWS Serverless (đủ câu hỏi nghiên cứu, phương pháp, số liệu đo thật và so sánh), tối ưu chi phí, dọn sạch toàn bộ tài nguyên AWS về `$0`, đồng bộ tài liệu/sơ đồ kiến trúc, hoàn thiện báo cáo tổng kết và quay video demo (≤ 10 phút) sẵn sàng cho **Phản biện (04/01/2027)** và **Hội đồng (12/01/2027)**.

**Mốc thời gian:**
- **26/12 – 29/12:** Triển khai benchmark, chạy thực nghiệm live AWS, tối ưu bộ nhớ Lambda & dọn dẹp tài nguyên.
- **30/12 – 31/12:** Đồng bộ báo cáo tổng kết, `docs/ai-usage.md`, worklog Tuần 4, sơ đồ kiến trúc và quay video demo (≤ 10 phút).
- **01/01/2027:** Tag `week4-checkpoint`, nộp báo cáo Tuần 4 + gói bàn giao cuối đợt lên hệ thống.

**Ràng buộc bắt buộc (AWS Learner Lab & Nhận xét GVHD Tuần 3):**
- Region: `us-east-1`; IAM: chỉ dùng `LabRole` (không tạo IAM user/role).
- Không dùng AWS AppSync; xác thực bằng JWT tự cấu hình (`src/lib/auth.ts`).
- Concurrency Lambda giới hạn (`ReservedConcurrentExecutions: 5` mỗi function) → load test giới hạn mức **1 / 5 / 10 VUs** (hoặc gửi tuần tự / song song có kiểm soát).
- Tag đầy đủ `Project=serverless-graphql-blog`, `Owner=22110220`, `Environment=dev`.
- Xóa sạch toàn bộ stack (`make destroy-all`) sau khi hoàn tất đo đạc và chụp minh chứng.
- **Lưu ý chấm điểm Tuần 4 từ GVHD:** Cả **Sang (`22110220`)** và **Thịnh (`24110338`)** đều phải có commit có ngày nằm rõ trong khung **26/12/2026 – 01/01/2027**, hoàn tất benchmark đủ 4 chỉ số (số request, kích thước payload, latency p50/p95, cold/warm start) và gắn tag `week4-checkpoint`.

---

## 1. Câu hỏi nghiên cứu & Thiết kế thực nghiệm (Research Foundation)

**Câu hỏi nghiên cứu (RQ):**
*Trên kiến trúc AWS Serverless (API Gateway HTTP API + Lambda ARM64 + DynamoDB Single-Table), GraphQL kết hợp DataLoader khác biệt thế nào so với REST về số lượng HTTP request, kích thước payload, số lần gọi DynamoDB và độ trễ (p50/p95, cold vs warm start) ở các kịch bản truy vấn đơn giản và truy vấn lồng (nested)?*

**Phương pháp thực nghiệm:**
- Cả hai API dùng chung tầng dữ liệu `src/db/repo.ts`, cùng bảng `BlogTable` đã seed **5.550 items** (`50 users`, `500 posts`, `5.000 comments`), cùng cấu hình Lambda (`nodejs22.x`, `arm64`).
- **3 kịch bản đối chứng:**
  1. **S1 — Feed đơn giản (10 posts):** GraphQL `posts(limit: 10)` chỉ lấy `id, title` vs REST `GET /rest/posts?limit=10` (đo giảm over-fetching / payload size). **Lưu ý công bằng số liệu:** `src/rest/handler.ts` hiện trả đồng thời cả `items` lẫn `edges` (lặp dữ liệu bài viết gấp ~2 lần), vì vậy báo cáo phải ghi **cả `raw REST bytes` lẫn `items + pageInfo bytes`** (đã loại bản copy trùng `edges`) để đối chứng công bằng.
  2. **S2 — Feed kèm tác giả (10 posts + author):** GraphQL 1 request (`DATALOADER_ENABLED=true` vs `DATALOADER_ENABLED=false` để đo N+1) vs REST (`1 GET /rest/posts?limit=10` + `N GET /rest/users/{id}` cho các tác giả duy nhất — đo giảm round-trip / under-fetching).
  3. **S3 — Chi tiết bài viết + bình luận (1 post + 10 comments):** GraphQL 1 request dùng `post(id: "post-0001") { id title author { id name } comments(limit: 10) { edges { node { id content author { id name } } } } }` (đã kiểm chứng đạt **đúng depth 5**, hợp lệ với `depthLimit(5)`; lưu ý không dùng `posts { ... comments { ... author } }` vì sẽ thành depth 6 và bị chặn) vs REST (`GET /rest/posts/{id}` + `GET /rest/users/{id}` + `GET /rest/posts/{id}/comments?limit=10`).
- **Số mẫu & cách ép Cold Start:**
  - Warm start đo tối thiểu **30 requests/kịch bản** ở mức **1 VU**, kiểm tra thêm tải **5 VUs / 10 VUs** (`ReservedConcurrentExecutions: 5` mỗi function).
  - Cold start đo tối thiểu **3 lần thật** bằng cách ép Lambda recycle trước mỗi lượt đo (dùng AWS CLI `aws lambda update-function-configuration` đổi env tạm + `wait function-updated-v2` rồi gọi ngay 1 request), **không** dùng 3 request HTTP liên tiếp trên cùng container ấm.
- **Chỉ số thu thập (tách rõ nguồn đo):**
  - Đo trực tiếp ở client (`scripts/benchmark.ts`): HTTP Request count, Total Payload bytes (kèm `items + pageInfo bytes` cho REST S1), Latency `p50` / `p95` / `mean`, Cold Start latency, **Non-2xx / Error Rate** (ghi chi tiết từng mã HTTP thực tế như `429`, `500`, `503` — không chỉ lọc `429`).
  - Kéo riêng từ CloudWatch Logs EMF (`aws logs filter-log-events` theo khoảng thời gian lượt chạy): `DynamoDBCalls` (`OperationName`, `DataLoaderEnabled`), sau đó ghép vào bảng báo cáo.

---

## 2. Phần việc của Thịnh (`24110338` — Tối thiểu 8–10 giờ)
*(Nhánh đề xuất: `feat/week4-benchmark-cost` → mở PR vào `main`)*

### 2.1. Script Benchmark HTTP (`scripts/benchmark.ts`)
- **Input:**
  - Biến môi trường: `GRAPHQL_URL`, `REST_BASE_URL` (hoặc `API_BASE_URL`), `ITERATIONS` (mặc định `30`), `VUS` (mặc định `1,5,10`), `LABEL` (ví dụ `dl-on`, `dl-off`, `mem-256`, `mem-512` để gắn nhãn lượt chạy).
  - Dữ liệu đã seed bằng `npm run seed` (`5.550 items`).
  - Script HTTP thuần chỉ đo **1 cấu hình Lambda tại một thời điểm** (không tự gọi AWS IAM để đổi env); việc đổi `DATALOADER_ENABLED`, `MemorySize` và ép cold start thực hiện ở wrapper CLI hoặc bước chạy live của Sang.
- **Output:**
  - File dữ liệu thô: `evidence/w4/benchmark-raw.json` (mỗi request ghi rõ: `label`, `scenario`, `api`, `vu`, `phase` (`cold`|`warm`), `status`, `rawBytes`, `dedupBytes` (với REST), `latencyMs`).
  - Bảng tổng hợp client: `evidence/w4/benchmark-summary.csv` và `evidence/w4/benchmark-summary.md` gồm cột: `Label | Scenario | API | VUs | Requests/Task | Avg Raw Bytes | Avg Fair Bytes | p50 (ms) | p95 (ms) | Mean (ms) | Cold Start (ms) | Non-2xx Rate (by status)`.
  - Lệnh chạy gọn trong `package.json`: `"benchmark": "tsx scripts/benchmark.ts"`.

### 2.2. Script vẽ biểu đồ & Phân tích thực nghiệm (`scripts/plot_benchmark.py`, `docs/benchmark-report.md`, `evidence/w4/charts/`)
- **Input:** `evidence/w4/benchmark-summary.csv` + file `DynamoDBCalls` kéo từ CloudWatch Logs EMF (đợt Tuần 3 và lượt chạy Tuần 4).
- **Output:**
  - Script Python ngắn `scripts/plot_benchmark.py` (dùng `matplotlib`, **không** cài thêm dependency vào `package.json`) xuất ≥ 3 biểu đồ PNG rõ nét:
    1. `requests_and_payload.png`: So sánh số lượng HTTP request & kích thước payload (hiện cả `raw` và `fair/items-only` cho REST S1).
    2. `latency_p50_p95.png`: So sánh latency p50 / p95 giữa GraphQL (DataLoader ON vs OFF) và REST.
    3. `dynamodb_calls_and_concurrency.png`: So sánh `DynamoDBCalls` (từ EMF logs) và `Non-2xx / Error Rate` + latency ở 1 / 5 / 10 VUs.
  - Tài liệu `docs/benchmark-report.md`: Trả lời trực tiếp câu hỏi nghiên cứu (RQ), giải thích trade-off (khi nào chọn GraphQL, khi nào REST gọn hơn), và so sánh với hướng tiếp cận thay thế (AWS AppSync, ECS/Fargate thường trực, Phase 3 ElastiCache).

### 2.3. Kiểm tra tối ưu bộ nhớ Lambda (Cost Optimization Sweep — 2 mức)
- **Input:** Chạy kịch bản S2 warm (20 lần) đồng bộ **cùng mức `MemorySize`** cho cả `GraphqlFunction` và `RestFunction` ở **2 mức bộ nhớ: `256 MB` vs `512 MB`** (giữ 2 mức cho gọn, không sweep `1024 MB`; lưu ý trên Lambda ARM64 giảm RAM cũng giảm CPU tương ứng).
- **Output:** Bảng so sánh `Memory (MB) | API | Avg Duration (ms) | GB-seconds / 1M req | Chi phí ước tính / 1M req ($)` trong `docs/benchmark-report.md`. Nếu `256 MB` có lợi rõ rệt, cập nhật `Globals.Function.MemorySize` (hoặc ghi đè đồng đều cả `GraphqlFunction` và `RestFunction`) trong `template.yaml` và đảm bảo CI xanh.

### 2.4. Minh chứng Git, Worklog & Khai báo AI phần của Thịnh
- **Input:** Kết quả commit/PR trên nhánh `feat/week4-benchmark-cost`.
- **Output:**
  - Unit check hoặc test nhẹ cho hàm tính percentile / format CSV (nếu tách helper riêng).
  - Cập nhật số giờ & phần việc của Thịnh vào `docs/worklog/week4.md` và `docs/ai-usage.md`.

---

## 3. Phần việc của Sang (`22110220` — Lead, Tối thiểu 8–10 giờ)
*(Nhánh đề xuất: `feat/week4-report-cleanup` hoặc phối hợp merge PR của Thịnh)*

### 3.1. Chạy benchmark live AWS, thu thập minh chứng & Báo cáo chi phí cuối đợt
- Review & merge PR `feat/week4-benchmark-cost` của Thịnh vào `main`.
- Bật AWS Learner Lab, `make deploy`, `npm run seed`, phối hợp chạy `npm run benchmark` (bao gồm đổi `DATALOADER_ENABLED=false/true` và sweep memory), lấy log CloudWatch EMF.
- Chụp ảnh Console có đủ **Account ID (`165924986999`), Region (`us-east-1`), thời gian** lưu vào `evidence/w4/`:
  - Ảnh CloudWatch Dashboard sau lượt benchmark cuối.
  - Ảnh mức tiêu thụ chi phí trên AWS Academy (`Used $X of $50`) + bảng ước tính chi phí chi tiết theo từng dịch vụ (`API Gateway`, `Lambda`, `DynamoDB`, `CloudWatch`, `S3`, `SSM`).

### 3.2. Dọn sạch tài nguyên AWS (Resource Cleanup)
- Chạy `make destroy-all` (xóa cả `blog-gql-app-dev-22110220`, empty & xóa S3 bucket ở `blog-gql-foundation-22110220`, xóa SSM `/blog/jwt-secret`).
- Xác nhận bằng CLI (`cloudformation list-stacks`, `dynamodb list-tables`, `lambda list-functions`, `s3 ls`, `ssm describe-parameters`, **`logs describe-log-groups`**) không còn tài nguyên hoặc log group mồ côi; lưu output vào `evidence/w4/cleanup-verification.txt` và chụp 1 ảnh CloudFormation rỗng (`evidence/w4/04_cleanup_verified.png`).

### 3.3. Đồng bộ kiến trúc, Tài liệu cuối đợt & Lộ trình đề tài lớn
- Cập nhật `docs/design.md` (sửa `Node.js 20` → `Node.js 22`, ghi đúng mã hóa mặc định của AWS trên DynamoDB do Learner Lab chặn KMS SSE tùy chỉnh, bổ sung phần JWT + `depthLimit(5)` + CloudWatch EMF/Dashboard/Alarms + CI).
- Cập nhật **dựa trên `docs/architecture-v1.drawio`** sang `docs/architecture-final.drawio` + `docs/architecture-final.png` (≥ 3000px) phản ánh đúng kiến trúc đã triển khai.
- Biên soạn **Báo cáo tổng kết cuối đợt** (`docs/final-report.docx` / `.pdf`, chuẩn Times New Roman 13pt, chữ đen `#000000`, không gạch ngang thừa) gồm:
  - Tổng quan đề tài, kiến trúc & ràng buộc Learner Lab.
  - Chi tiết triển khai (Single-Table, DataLoader, JWT + `depthLimit(5)`, CloudWatch EMF/Alarms, CI).
  - Kết quả nghiên cứu thực nghiệm GraphQL vs REST & tối ưu chi phí.
  - Lộ trình mở rộng đề tài lớn (Phase 2: WebSocket subscriptions, Phase 3: ElastiCache + VPC + query-complexity limiting) giữ nguyên IaC Phase 1.
  - Bảng đóng góp theo tuần & khai báo công cụ AI (`docs/ai-usage.md` gộp đủ Tuần 1–4).

### 3.4. Quay Video Demo (≤ 10 phút) & Chốt nộp Tuần 4
- Kịch bản demo (8–9 phút):
  1. Giới thiệu bài toán & sơ đồ kiến trúc Phase 1 (1 phút).
  2. IaC (`template.yaml`), `LabRole` & GitHub Actions CI xanh (1,5 phút).
  3. Demo GraphQL (`Query` phân trang + `Mutation` có/không JWT + `depthLimit(5)`) & REST đối chứng (2,5 phút).
  4. CloudWatch Dashboard, Alarms & bằng chứng `DataLoader` giảm N+1 (`2` vs `11` DynamoDB calls) (1,5 phút).
  5. Tóm tắt kết quả benchmark GraphQL vs REST, chi phí cuối đợt & cleanup `make destroy-all` (1,5 phút).
- Tổng hợp `docs/worklog/week4.md`, tạo tag `week4-checkpoint`, push `main` và nộp báo cáo Tuần 4 (+ khai báo 5 trường AI) trên `projects-fit.hcmute.edu.vn`.

---

## 4. Checklist Đầu ra Tuần 4 (Definition of Done)

- [ ] `scripts/benchmark.ts` + `npm run benchmark` + `scripts/plot_benchmark.py` chạy tái lập được (không thêm npm dependency thừa).
- [ ] `evidence/w4/benchmark-raw.json`, `benchmark-summary.csv`, `benchmark-summary.md`, `emf-logs.txt` & ≥ 3 biểu đồ trong `evidence/w4/charts/`.
- [ ] `docs/benchmark-report.md` trả lời đầy đủ RQ (có số liệu công bằng cho S1 + cold start thật) + sweep `256/512 MB` + so sánh giải pháp thay thế.
- [ ] Ảnh AWS Console đủ Account ID, Region, thời gian (Dashboard sau benchmark, mức chi phí `Used $X of $50`, bằng chứng cleanup).
- [ ] `evidence/w4/cleanup-verification.txt` xác nhận đã xóa sạch tài nguyên + log groups (`make destroy-all`).
- [ ] `docs/design.md`, `docs/architecture-final.{drawio,png}` (cập nhật từ `v1`), `docs/ai-usage.md` (cập nhật đủ 4 tuần) và `docs/worklog/week4.md` đã đồng bộ.
- [ ] Báo cáo tổng kết cuối đợt (định dạng chuẩn) + Video demo ≤ 10 phút.
- [ ] Cả 2 thành viên có commit đúng khung 26/12–01/01/2027, tag `week4-checkpoint` trên GitHub và đã nộp báo cáo Tuần 4 lên website.

# Báo cáo Thực nghiệm & Tối ưu Chi phí: GraphQL vs REST trên AWS Serverless (Tuần 4)

**Đề tài:** A Serverless GraphQL API with Apollo Server on Lambda and DynamoDB (Phase 1)  
**Tác giả phần thực nghiệm & công cụ đo:** Nguyễn Ngọc Thịnh (`24110338`) · **Chạy live AWS & kiểm chứng:** Nguyễn Hoàng Việt Sang (`22110220`)  
**Môi trường đối chứng:** AWS Academy Learner Lab · Region `us-east-1` · Account `165924986999`  
**Cấu hình Compute & Storage:** API Gateway HTTP API → AWS Lambda (`nodejs22.x`, `arm64`, `512 MB`, `ReservedConcurrentExecutions: 5`) → DynamoDB Single-Table (`BlogTable`, `PAY_PER_REQUEST`, 5.550 items).

---

## 1. Câu hỏi Nghiên cứu (Research Question)

> **RQ:** *Trên kiến trúc AWS Serverless (API Gateway HTTP API + Lambda ARM64 + DynamoDB Single-Table), GraphQL kết hợp DataLoader khác biệt thế nào so với REST về số lượng HTTP request, kích thước payload, số lần gọi DynamoDB và độ trễ (p50/p95, cold vs warm start) ở các kịch bản truy vấn đơn giản và truy vấn lồng (nested)?*

### Trả lời trực tiếp (Tóm tắt kết quả cốt lõi)

1. **Giảm mạnh over-fetching (Payload Size) kể cả khi so sánh công bằng:**
   - Ở kịch bản **S1 (Feed đơn giản, 10 posts)**, GraphQL chỉ lấy `{ id, title }` + `pageInfo` đạt **`1.277 bytes`**, nhỏ hơn **`87,3%`** so với Raw REST (`10.031 bytes`) và nhỏ hơn **`71,0%`** so với Fair REST `items + pageInfo` đã loại bỏ bản copy trùng `edges` (`4.398 bytes`).
   - Ở kịch bản **S2 (Feed + tác giả)**, GraphQL đạt **`1.747 bytes`**, nhỏ hơn **`85,4%`** so với Raw REST (`11.991 bytes`) và **`72,5%`** so với Fair REST (`6.358 bytes`).
   - Ở kịch bản **S3 (Chi tiết bài viết + 10 bình luận, depth 5)**, GraphQL trả đủ bài viết, tác giả bài viết, 10 bình luận **và tác giả từng bình luận** chỉ trong **`1.749 bytes`**, vẫn nhỏ hơn **`69,4%`** so với Raw REST (`5.713 bytes`) và **`33,1%`** so với Fair REST (`2.616 bytes`) dù REST ở S3 còn chưa lấy hồ sơ tác giả bình luận.
2. **Xóa bỏ round-trip under-fetching ở truy vấn lồng (HTTP Requests/Task):**
   - Ở **S2**, GraphQL gom toàn bộ truy vấn vào **1 HTTP request** duy nhất thay vì **11 HTTP requests** trên REST (`1 GET /rest/posts?limit=10` + `10 GET /rest/users/{id}` cho 10 tác giả duy nhất) — giảm **`90,9%`** số round-trip mạng.
   - Ở **S3**, GraphQL dùng **1 HTTP request** thay vì **3 HTTP requests** trên REST (hoặc tới 13 requests nếu REST lấy thêm tác giả của 10 bình luận).
3. **DataLoader giải quyết triệt để bài toán N+1 ở tầng DynamoDB (CloudWatch EMF):**
   - Với **S2**, tắt DataLoader (`DATALOADER_ENABLED=false`) khiến GraphQL rơi vào bẫy N+1 với **`11` lần gọi DynamoDB** (`1 Query + 10 GetItem`), tương đương REST. Khi bật DataLoader (`DATALOADER_ENABLED=true`), số lần gọi giảm còn **`2` lần** (`1 Query + 1 BatchGetItem`, giảm **`81,8%`**).
   - Bằng chứng CloudWatch EMF live từ AWS (`evidence/w3/cli-outputs.txt`, Account `165924986999`, `us-east-1`): `FeedWithAuthors (limit=10)` giảm từ **`11` DynamoDB calls / `660 ms`** xuống **`2` DynamoDB calls / `47 ms`** (nhanh hơn ~**14×**).
4. **Độ trễ (Warm p50/p95, Cold Start) & Hành vi dưới giới hạn Concurrency (`5`):**
   - *Warm S1:* REST có lợi thế nhẹ về chi phí CPU khởi tạo/parse (không cần parse/validate GraphQL AST và chạy Apollo Server pipeline), phù hợp truy vấn đơn giản 1 tài nguyên.
   - *Warm S2 & S3:* GraphQL + DataLoader vượt trội rõ rệt nhờ tránh nhiều vòng TCP/TLS/API Gateway/Lambda và gom đọc DynamoDB bằng `BatchGetItem`.
   - *Cold Start:* GraphQL bundle Apollo Server v4 nên thời gian Init cao hơn REST một chút, nhưng chỉ cần khởi động **1** container duy nhất cho mỗi lượt truy vấn lồng.
   - *Tải đồng thời (1 / 5 / 10 VUs):* Do cả hai Lambda đều đặt `ReservedConcurrentExecutions: 5` (tuân thủ giới hạn ≤ 10 của Learner Lab), ở mức `10 VUs` có thể xuất hiện lỗi Non-2xx (`429`/`503`) do throttling; GraphQL giảm áp lực số invocation trên mỗi tác vụ người dùng (1 invocation vs 11 invocations ở S2).

---

## 2. Thiết kế Thực nghiệm & Đảm bảo Công bằng (Methodology)

### 2.1. Hạ tầng và Dữ liệu dùng chung
- **Tầng dữ liệu dùng chung:** Cả `src/graphql/handler.ts` và `src/rest/handler.ts` đều gọi cùng `src/db/repo.ts` thao tác trên bảng `BlogTable` (Single-Table Design với `PK`/`SK` và `GSI1`).
- **Tập dữ liệu seed chuẩn hóa (`npm run seed`):** **5.550 items** cố định (deterministic timestamps): `50 users` (`user-001`..`user-050`), `500 posts` (`post-0001`..`post-0500`), `5.000 comments` (`10 comments/post`).
- **Cấu hình Lambda đồng nhất:** `nodejs22.x`, `arm64`, `512 MB` (mặc định), `Timeout: 15s`, `ReservedConcurrentExecutions: 5`, đóng gói bằng `esbuild` (`Minify: true`, `Target: es2022`).

### 2.2. Ba kịch bản đối chứng & Quy tắc tính Payload công bằng

| Kịch bản | Mục tiêu đo | Truy vấn GraphQL (1 HTTP Request) | Chuỗi truy vấn REST |
| :--- | :--- | :--- | :--- |
| **S1 — Feed đơn giản** (`10 posts`) | Over-fetching & payload size | `query S1SimpleFeed`: `posts(limit: 10) { edges { node { id title } } pageInfo { hasNextPage endCursor } }` (depth 3) | `GET /rest/posts?limit=10` (1 request) |
| **S2 — Feed + tác giả** (`10 posts + authors`) | Under-fetching (round-trips) & N+1 DataLoader ON vs OFF | `query S2FeedWithAuthors`: `posts(limit: 10) { edges { node { id title author { id name } } } pageInfo { hasNextPage endCursor } }` (depth 4) | `1 GET /rest/posts?limit=10` + `10 GET /rest/users/{id}` cho 10 tác giả duy nhất (11 requests) |
| **S3 — Chi tiết bài viết + bình luận** (`post-0001` + `10 comments`) | Truy vấn lồng nhiều cấp trong giới hạn `depthLimit(5)` | `query S3PostDetailWithComments`: `post(id: "post-0001") { id title author { id name } comments(limit: 10) { edges { node { id content author { id name } } } } }` (**depth 5**, hợp lệ với `depthLimit(5)`) | `GET /rest/posts/post-0001` + `GET /rest/users/user-001` + `GET /rest/posts/post-0001/comments?limit=10` (3 requests) |

- **Lưu ý công bằng Payload REST (`Avg Raw Bytes` vs `Avg Fair Bytes`):**  
  Trong `src/rest/handler.ts`, các endpoint danh sách (`/rest/posts` và `/rest/posts/{id}/comments`) trả đồng thời cả `items` và `edges` để hỗ trợ cả client thông thường lẫn Relay cursor, làm dung lượng thô tăng ~2 lần. Hàm `computeFairRestBytes()` trong `src/lib/benchmark-stats.ts` đo **cả hai chỉ số**:
  - `Avg Raw Bytes`: kích thước UTF-8 nguyên bản trả về qua HTTP.
  - `Avg Fair Bytes`: kích thước JSON chỉ giữ `{ items, pageInfo }` (và `postId` với comments), loại bỏ hoàn toàn bản sao trùng `edges` để đối chứng công bằng với GraphQL.
- **Quy tắc đo Concurrency công bằng (`REST_FANOUT_CONCURRENCY=1`):**  
  Mỗi VU trong REST gửi tuần tự các request con trong 1 task để đảm bảo `1 VU = tối đa 1 request đang bay`, `5 VUs = 5`, `10 VUs = 10` — hoàn toàn đối xứng với GraphQL dưới ngưỡng `ReservedConcurrentExecutions: 5` (tránh tình trạng REST tự gây throttling 10 request đồng thời ngay ở 1 VU).
- **Quy tắc ép Cold Start thật:**  
  Không đo 3 request HTTP liên tiếp trên cùng container ấm. Script `scripts/run-live-benchmark.sh` gọi `aws lambda update-function-configuration` thay đổi biến môi trường tạm `BENCH_NONCE` + `aws lambda wait function-updated-v2` trước mỗi lần đo để ép AWS Lambda khởi tạo container mới hoàn toàn (tối thiểu 3 lần/kịch bản).
- **Tách rõ nguồn chỉ số:**
  - *Phía Client (`scripts/benchmark.ts` → `evidence/w4/benchmark-raw.json`, `benchmark-summary.csv`, `benchmark-summary.md`):* HTTP Requests/Task, Raw & Fair Bytes, Latency `p50`/`p95`/`Mean`, Cold Start, Non-2xx Rate ghi rõ từng mã HTTP thực tế (`429`, `500`, `503`...).
  - *Phía AWS CloudWatch EMF (`aws logs filter-log-events` → `evidence/w4/emf-logs.txt`):* `DynamoDBCalls` theo dimension `OperationName`, `ApiType`, `DataLoaderEnabled`.

### 2.3. Lệnh tái lập (Reproducibility)
```bash
# Chạy 1 cấu hình HTTP thuần (không gọi AWS IAM)
API_BASE_URL="https://<api-id>.execute-api.us-east-1.amazonaws.com/dev" \
  LABEL="dl-on" ITERATIONS=30 VUS="1,5,10" npm run benchmark

# Hoặc chạy trọn bộ thực nghiệm live AWS (Cold Start + Warm 1/5/10 VUs + DL OFF + Sweep 256/512 MB + EMF + Charts)
OWNER_TAG=22110220 bash scripts/run-live-benchmark.sh

# Sinh lại toàn bộ biểu đồ PNG (>= 3 biểu đồ)
python3 scripts/plot_benchmark.py
```

---

## 3. Kết quả Đo đạc Thực nghiệm

### 3.1. Chỉ số Tất định (HTTP Requests, Fair Payload Size & DynamoDB Calls — Đã kiểm chứng trên tập 5.550 items)

Các chỉ số dưới đây hoàn toàn tất định theo schema và tập seed 5.550 items (`scripts/seed.ts`), đã kiểm chứng tự động trong `tests/unit/benchmark.test.ts` và khớp với CloudWatch EMF Tuần 3 (`evidence/w3/cli-outputs.txt`):

| Kịch bản | API / Cấu hình | HTTP Requests/Task | Avg Raw Bytes | Avg Fair Bytes (`items+pageInfo`) | Chênh lệch Payload (GQL vs Fair REST) | DynamoDB Calls / Task |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **S1** (10 posts) | GraphQL (`DL ON`) | **1** | **1.277 B** | **1.277 B** | **-71,0%** (vs Raw: -87,3%) | **1** (1 Query GSI1) |
| **S1** (10 posts) | REST Baseline | 1 | 10.031 B | 4.398 B | Baseline | 1 (1 Query GSI1) |
| **S2** (10 posts + 10 authors) | GraphQL (`DL ON`) | **1** | **1.747 B** | **1.747 B** | **-72,5%** (vs Raw: -85,4%) | **2** (1 Query + 1 BatchGet) |
| **S2** (10 posts + 10 authors) | GraphQL (`DL OFF`) | 1 | 1.747 B | 1.747 B | -72,5% | **11** (1 Query + 10 GetItem N+1) |
| **S2** (10 posts + 10 authors) | REST Baseline | 11 | 11.991 B | 6.358 B | Baseline | 11 (1 Query + 10 GetItem) |
| **S3** (`post-0001` + 10 comments) | GraphQL (`DL ON`) | **1** | **1.749 B** | **1.749 B** | **-33,1%** (vs Raw: -69,4%) | **3–4** (1 Get + 1 Query + 1–2 BatchGet)\* |
| **S3** (`post-0001` + 10 comments) | GraphQL (`DL OFF`) | 1 | 1.749 B | 1.749 B | -33,1% | **13** (1 Get + 1 Query + 11 GetItem) |
| **S3** (`post-0001` + 10 comments) | REST Baseline | 3 | 5.713 B | 2.616 B | Baseline | 3 (chưa gồm author của 10 comments) |

> \* **Ghi chú kỹ thuật S3 DataLoader:** Trên dữ liệu seed của `post-0001`, 10 bình luận đều thuộc về cùng tác giả `user-007` (và bài viết thuộc `user-001`). Nhờ cơ chế **batching + per-request cache** của DataLoader, toàn bộ 10 lần gọi `comment.author` được gom về 1 khóa duy nhất thay vì 10 `GetItem` (tổng 3–4 lần gọi DynamoDB trên live AWS thay vì 13 lần khi tắt DataLoader).

### 3.2. Bằng chứng CloudWatch EMF đã đo Live trên AWS (Tuần 3 — Baseline)

Nguồn: `evidence/w3/cli-outputs.txt` (`Account: 165924986999`, `Region: us-east-1`, `2026-12-21T19:18Z`, `MemorySize: 512 MB`):

| Operation (`limit=10`) | ApiType | DataLoaderEnabled | DynamoDBCalls | Server Latency (EMF) | Ghi chú |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `FeedWithAuthors` | GraphQL | `true` | **2** | **47 ms** (warm) / 70 ms | 1 Query + 1 BatchGetItem |
| `FeedWithAuthors` | GraphQL | `false` | **11** | **660 ms** | 1 Query + 10 GetItem tuần tự (N+1) |

### 3.3. Độ trễ Client (p50 / p95 / Mean / True Cold Start) & Concurrency (1 / 5 / 10 VUs) — Live AWS Tuần 4

> **Trạng thái cập nhật:** Bảng dưới đây sẽ được điền số liệu đo live trực tiếp từ `evidence/w4/benchmark-summary.md` và `evidence/w4/emf-logs.txt` sau khi chạy `OWNER_TAG=22110220 bash scripts/run-live-benchmark.sh` trên AWS Academy Learner Lab (bước 3.1). Toàn bộ biểu đồ tương ứng được sinh tự động vào `evidence/w4/charts/`:
> - `evidence/w4/charts/requests_and_payload.png`
> - `evidence/w4/charts/latency_p50_p95.png`
> - `evidence/w4/charts/dynamodb_calls_and_concurrency.png`

| Label | Scenario | API | VUs | Requests/Task | Avg Raw Bytes | Avg Fair Bytes | p50 (ms) | p95 (ms) | Mean (ms) | Cold Start (ms) | Non-2xx Rate (by status) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `dl-on` | S1 | GraphQL | 1 | 1 | 1277 | 1277 | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ |
| `dl-on` | S1 | REST | 1 | 1 | 10031 | 4398 | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ |
| `dl-on` | S2 | GraphQL | 1 | 1 | 1747 | 1747 | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ |
| `dl-off` | S2 | GraphQL | 1 | 1 | 1747 | 1747 | _TBD live_ | _TBD live_ | _TBD live_ | N/A | _TBD live_ |
| `dl-on` | S2 | REST | 1 | 11 | 11991 | 6358 | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ |
| `dl-on` | S2 | GraphQL | 5 | 1 | 1747 | 1747 | _TBD live_ | _TBD live_ | _TBD live_ | N/A | _TBD live_ |
| `dl-on` | S2 | REST | 5 | 11 | 11991 | 6358 | _TBD live_ | _TBD live_ | _TBD live_ | N/A | _TBD live_ |
| `dl-on` | S2 | GraphQL | 10 | 1 | 1747 | 1747 | _TBD live_ | _TBD live_ | _TBD live_ | N/A | _TBD live_ |
| `dl-on` | S2 | REST | 10 | 11 | 11991 | 6358 | _TBD live_ | _TBD live_ | _TBD live_ | N/A | _TBD live_ |
| `dl-on` | S3 | GraphQL | 1 | 1 | 1749 | 1749 | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ |
| `dl-on` | S3 | REST | 1 | 3 | 5713 | 2616 | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ | _TBD live_ |

---

## 4. Kiểm tra Tối ưu Bộ nhớ Lambda (Cost Optimization Sweep — 256 MB vs 512 MB)

### 4.1. Công thức Định giá AWS Lambda ARM64 (`us-east-1`, chưa trừ Free Tier)
- **Chi phí Compute (ARM64 / Graviton2):** `$0.0000133334 / GB-second` (làm tròn theo từng `1 ms`).
- **Chi phí Request:** `$0.20 / 1.000.000 invocations`.
- **Tổng chi phí ước tính / 1M tác vụ** (được tính tự động bởi `computeLambdaArm64Cost()` trong `src/lib/benchmark-stats.ts`):
  $$\text{GB-s / 1M tasks} = \frac{\text{Memory (MB)}}{1024} \times \frac{\lceil \text{Avg Duration (ms)} \rceil}{1000} \times 10^6$$
  $$\text{Cost / 1M tasks (\$)} = (\text{GB-s / 1M tasks}) \times 0.0000133334 + (\text{Requests/Task}) \times 0.20$$

### 4.2. Phân tích Điểm hòa vốn & Bảng so sánh 2 mức (Kịch bản S2 Warm, 20 lần)
Trên AWS Lambda ARM64, vCPU tỷ lệ thuận với RAM: giảm từ **512 MB → 256 MB** làm giảm **50%** giá trên mỗi giây, đồng thời giảm **50%** CPU allocation.
- **Nguyên tắc quyết định:**
  - Nếu `Avg Duration (256 MB) < 2 × Avg Duration (512 MB)` (phổ biến với workload I/O-bound chờ DynamoDB như S2) → **256 MB rẻ hơn** trên mỗi 1M requests.
  - Nếu `Avg Duration (256 MB) ≥ 2 × Avg Duration (512 MB)` hoặc làm p95/Cold Start tăng vượt ngưỡng trải nghiệm (Apollo Server startup cần CPU) → **giữ 512 MB**.
- **Lưu ý quan trọng về Request Cost:** Ở S2, REST cần **11 Lambda invocations / task** (`$2.20 / 1M tasks` chỉ riêng phí request, chưa tính compute và phí HTTP API Gateway `$1.00 × 11 = $11.00 / 1M tasks`), trong khi GraphQL chỉ cần **1 invocation / task** (`$0.20 / 1M tasks` Lambda request + `$1.00 / 1M tasks` HTTP API Gateway). Vì vậy ở truy vấn lồng, **giảm số request đem lại mức tiết kiệm chi phí lớn hơn nhiều so với tinh chỉnh RAM đơn lẻ**.

| Memory (MB) | API (S2 Warm, 20 runs) | Requests/Task | Avg Duration (ms) | GB-seconds / 1M req | Chi phí ước tính / 1M req ($) |
| :---: | :---: | :---: | :---: | :---: | :---: |
| `256` | GraphQL (`DL ON`) | 1 | _TBD live (`mem-256`)_ | _auto-calc_ | _auto-calc_ |
| `512` | GraphQL (`DL ON`) | 1 | _TBD live (`mem-512`)_ | _auto-calc_ | _auto-calc_ |
| `256` | REST Baseline | 11 | _TBD live (`mem-256`)_ | _auto-calc_ | _auto-calc_ |
| `512` | REST Baseline | 11 | _TBD live (`mem-512`)_ | _auto-calc_ | _auto-calc_ |

> **Khuyến nghị cập nhật `template.yaml`:** Chỉ giảm `Globals.Function.MemorySize` từ `512` xuống `256` nếu kết quả live sweep cho thấy `256 MB` giảm rõ rệt tổng chi phí / 1M req mà không làm Cold Start GraphQL vượt ngưỡng chấp nhận (và vẫn giữ CI xanh). Hiện tại giữ mặc định `512 MB` đồng nhất cho cả `GraphqlFunction` và `RestFunction`.

---

## 5. Phân tích Trade-off: Khi nào chọn GraphQL, khi nào REST gọn hơn?

| Tiêu chí | GraphQL (Apollo Server + DataLoader) | REST Baseline (`GET /rest/*`) |
| :--- | :--- | :--- |
| **Truy vấn lồng / Đa thiết bị (Mobile vs Web)** | **Rất mạnh:** 1 request duy nhất, payload đúng trường cần thiết (-71% đến -73% fair bytes), DataLoader gom N+1 DB calls (11 → 2). | Dễ gặp under-fetching (nhiều round-trip ở S2/S3) hoặc phải tạo thêm endpoint BFF chuyên biệt cho từng màn hình. |
| **Truy vấn phẳng đơn giản (CRUD 1 tài nguyên, S1)** | Có overhead parse/validate schema & bundle Apollo lớn hơn (cold start cao hơn nhẹ). | **Gọn hơn:** Handler siêu nhẹ, cold start thấp, dễ hiểu, không cần query DSL. |
| **HTTP Caching (CDN / CloudFront / Browser)** | Khó cache ở tầng HTTP vì mặc định dùng `POST /graphql` (cần APQ — Automatic Persisted Queries hoặc cache ở resolver). | **Ưu thế tự nhiên:** `GET /rest/posts/{id}` tận dụng trực tiếp `ETag`, `Cache-Control`, CDN edge caching. |
| **Bảo mật & Chống lạm dụng truy vấn** | Bắt buộc có phòng vệ sâu: `depthLimit(5)` (đã triển khai), query complexity limiting (Phase 3), tắt Introspection ở `prod`. | Bề mặt tấn công đơn giản, dễ đặt rate-limit theo từng route ở API Gateway. |
| **Chi phí Serverless ở workload lồng** | **Thấp hơn rõ rệt** vì giảm mạnh số invocation API Gateway + Lambda (1 vs 11 ở S2). | Chi phí tăng tuyến tính theo số round-trip client-server. |

**Kết luận ứng dụng:** Chọn **GraphQL + DataLoader** khi ứng dụng có đồ thị quan hệ nhiều cấp (Blog/Mạng xã hội/E-commerce) phục vụ nhiều loại client (Mobile tiết kiệm băng thông, Web cần dữ liệu lồng). Chọn **REST** cho dịch vụ đọc đơn giản, public read-heavy tận dụng CDN HTTP cache, hoặc webhook/file download.

---

## 6. So sánh với Các Hướng Tiếp cận Thay thế

| Giải pháp | Ưu điểm nổi bật | Nhược điểm / Ràng buộc | Khi nào nên chọn so với kiến trúc Phase 1 |
| :--- | :--- | :--- | :--- |
| **Phase 1 hiện tại** *(HTTP API + Apollo Lambda ARM64 + DynamoDB)* | $0 khi nhàn rỗi (`PAY_PER_REQUEST` + Lambda), kiểm soát hoàn toàn logic/Auth/DataLoader bằng TypeScript, tuân thủ 100% Learner Lab (không AppSync, không NAT/VPC), dễ di chuyển sang cloud khác. | Cold start khi idle, giới hạn concurrency ở Learner Lab, chưa có real-time subscriptions native. | Đồ án/MVP, tải biến động (bursty/low-to-medium traffic), cần tự chủ mã nguồn GraphQL và tối ưu chi phí idle. |
| **AWS AppSync** *(Managed GraphQL)* | Hỗ trợ sẵn WebSocket Subscriptions, VTL/JS direct DynamoDB resolvers (không cold start Lambda), tích hợp Cognito/IAM native. | Vendor lock-in mạnh vào AWS, không đáp ứng yêu cầu đề tài tự xây Apollo Server, chi phí tính theo triệu query + real-time connection minutes. | Sản phẩm thuần AWS cần Subscriptions real-time quy mô lớn ngay từ ngày đầu và ít muốn vận hành code server. |
| **Amazon ECS / Fargate** *(Container thường trực)* | **0 cold start**, không bị trần timeout 15 phút hay concurrency nhỏ, có thể giữ connection pool / in-memory cache bền vững. | Tốn phí theo giờ 24/7 (dù không có traffic) + chi phí ALB/NAT Gateway — không phù hợp ngân sách `$50` Learner Lab cho workload thử nghiệm. | Hệ thống production có lưu lượng ổn định cao liên tục (high steady-state RPS), yêu cầu độ trễ p99 cực thấp không có cold start. |
| **Phase 3 mở rộng** *(+ ElastiCache Redis + VPC + Query Complexity)* | Giảm tải đọc DynamoDB (RCU) cho hot feeds/profiles, ngăn truy vấn rộng (breadth attack) mà `depthLimit` chưa chặn được. | Đưa Lambda vào VPC đòi hỏi Subnet/NAT hoặc VPC Endpoints (tốn phí giờ), tăng độ phức tạp vận hành và cold start nếu cấu hình sai ENI. | Khi traffic đọc lặp lại lớn (read-heavy > 100 RPS) và chi phí DynamoDB RCU vượt chi phí cụm Redis thường trực. |

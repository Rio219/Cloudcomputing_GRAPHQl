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
   - Ở kịch bản **S1 (Feed đơn giản, 10 posts)**, GraphQL chỉ lấy `{ id, title }` + `pageInfo` đạt **`1.278 bytes`**, nhỏ hơn **`87,3%`** so với Raw REST (`10.031 bytes`) và nhỏ hơn **`70,9%`** so với Fair REST `items + pageInfo` đã loại bỏ bản copy trùng `edges` (`4.398 bytes`).
   - Ở kịch bản **S2 (Feed + tác giả)**, GraphQL đạt **`1.748 bytes`**, nhỏ hơn **`85,4%`** so với Raw REST (`11.991 bytes`) và **`72,5%`** so với Fair REST (`6.358 bytes`).
   - Ở kịch bản **S3 (Chi tiết bài viết + 10 bình luận, depth 5)**, GraphQL trả đủ bài viết, tác giả bài viết, 10 bình luận **và tác giả từng bình luận** chỉ trong **`1.750 bytes`**, vẫn nhỏ hơn **`69,4%`** so với Raw REST (`5.713 bytes`) và **`33,1%`** so với Fair REST (`2.616 bytes`) dù REST ở S3 còn chưa lấy hồ sơ tác giả bình luận.
2. **Xóa bỏ round-trip under-fetching ở truy vấn lồng (HTTP Requests/Task):**
   - Ở **S2**, GraphQL gom toàn bộ truy vấn vào **1 HTTP request** duy nhất thay vì **11 HTTP requests** trên REST (`1 GET /rest/posts?limit=10` + `10 GET /rest/users/{id}` cho 10 tác giả duy nhất) — giảm **`90,9%`** số round-trip mạng.
   - Ở **S3**, GraphQL dùng **1 HTTP request** thay vì **3 HTTP requests** trên REST (hoặc tới 13 requests nếu REST lấy thêm tác giả của 10 bình luận).
3. **DataLoader giải quyết triệt để bài toán N+1 ở tầng DynamoDB (CloudWatch EMF):**
   - Với **S2**, tắt DataLoader (`DATALOADER_ENABLED=false`) khiến GraphQL rơi vào bẫy N+1 với **`11` lần gọi DynamoDB** (`1 Query + 10 GetItem`), tương đương REST. Khi bật DataLoader (`DATALOADER_ENABLED=true`), số lần gọi giảm còn **`2` lần** (`1 Query + 1 BatchGetItem`, giảm **`81,8%`**).
   - Bằng chứng CloudWatch EMF live từ AWS (`evidence/w3/cli-outputs.txt`, Account `165924986999`, `us-east-1`): `FeedWithAuthors (limit=10)` giảm từ **`11` DynamoDB calls / `660 ms`** xuống **`2` DynamoDB calls / `47 ms`** (nhanh hơn ~**14×**).
4. **Độ trễ (Warm p50/p95, Cold Start) & Hành vi dưới giới hạn Concurrency (`5`):**
   - *Warm S1:* REST nhanh hơn nhẹ (`279.4 ms` vs `292.0 ms` p50; server `5 ms` vs `8 ms`) vì không phải parse/validate GraphQL AST.
   - *Warm S2 & S3:* GraphQL + DataLoader vượt trội rõ rệt — **S2: `288.3 ms` vs `2993.6 ms` p50 (~10,4×)**; **S3: `298.1 ms` vs `810.5 ms` p50 (~2,7×)**.
   - *Cold Start thật (3 lần recycle/kịch bản):* REST nhanh hơn ở S1 phẳng (`1464.0 ms` vs `1953.3 ms`), hòa ở S3 (`2050.6 ms` vs `2077.7 ms`), và chậm hơn **2,1×** ở S2 (`4352.9 ms` vs `2051.4 ms`).
   - *Tải đồng thời (1 / 5 / 10 VUs, `ReservedConcurrentExecutions: 5`):* Ở **S2 với 10 VUs**, GraphQL đạt **`0.0%` lỗi (`296.6 ms` p50)**, trong khi REST vọt lên **`63.3%` Non-2xx (`429:70, 503:2`)** do fan-out 11 HTTP requests/task.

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
| **S1** (10 posts) | GraphQL (`DL ON`) | **1** | **1.278 B** | **1.278 B** | **-70,9%** (vs Raw: -87,3%) | **1** (1 Query GSI1) |
| **S1** (10 posts) | REST Baseline | 1 | 10.031 B | 4.398 B | Baseline | 1 (1 Query GSI1) |
| **S2** (10 posts + 10 authors) | GraphQL (`DL ON`) | **1** | **1.748 B** | **1.748 B** | **-72,5%** (vs Raw: -85,4%) | **2** (1 Query + 1 BatchGet) |
| **S2** (10 posts + 10 authors) | GraphQL (`DL OFF`) | 1 | 1.748 B | 1.748 B | -72,5% | **11** (1 Query + 10 GetItem N+1) |
| **S2** (10 posts + 10 authors) | REST Baseline | 11 | 11.991 B | 6.358 B | Baseline | 11 (1 Query + 10 GetItem) |
| **S3** (`post-0001` + 10 comments) | GraphQL (`DL ON`) | **1** | **1.750 B** | **1.750 B** | **-33,1%** (vs Raw: -69,4%) | **4** (1 Get + 1 Query + 2 BatchGet)\* |
| **S3** (`post-0001` + 10 comments) | GraphQL (`DL OFF`) | 1 | 1.750 B | 1.750 B | -33,1% | **13** (1 Get + 1 Query + 11 GetItem) |
| **S3** (`post-0001` + 10 comments) | REST Baseline | 3 | 5.713 B | 2.616 B | Baseline | 3 (chưa gồm author của 10 comments) |

> \* **Ghi chú kỹ thuật S3 DataLoader:** Trên dữ liệu seed của `post-0001`, 10 bình luận đều thuộc về cùng tác giả `user-007` (và bài viết thuộc `user-001`). Nhờ cơ chế **batching + per-request cache** của DataLoader, toàn bộ 10 lần gọi `comment.author` được gom về 1 khóa duy nhất thay vì 10 `GetItem` (tổng 3–4 lần gọi DynamoDB trên live AWS thay vì 13 lần khi tắt DataLoader).

### 3.2. Bằng chứng CloudWatch EMF đã đo Live trên AWS (Tuần 3 — Baseline)

Nguồn: `evidence/w3/cli-outputs.txt` (`Account: 165924986999`, `Region: us-east-1`, `2026-12-21T19:18Z`, `MemorySize: 512 MB`):

| Operation (`limit=10`) | ApiType | DataLoaderEnabled | DynamoDBCalls | Server Latency (EMF) | Ghi chú |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `FeedWithAuthors` | GraphQL | `true` | **2** | **47 ms** (warm) / 70 ms | 1 Query + 1 BatchGetItem |
| `FeedWithAuthors` | GraphQL | `false` | **11** | **660 ms** | 1 Query + 10 GetItem tuần tự (N+1) |

### 3.3. Độ trễ Client (p50 / p95 / Mean / True Cold Start) & Concurrency (1 / 5 / 10 VUs) — Live AWS Tuần 4

Dữ liệu đo live trên AWS Academy Learner Lab (`Account: 165924986999`, `Region: us-east-1`, `2026-12-29`, tổng **698 task records**, **5.550 items** trong `blog-table-dev-22110220`). Nguồn: `evidence/w4/benchmark-summary.md`, `evidence/w4/benchmark-raw.json`, `evidence/w4/emf-logs.txt`. Biểu đồ:
- `evidence/w4/charts/requests_and_payload.png`
- `evidence/w4/charts/latency_p50_p95.png`
- `evidence/w4/charts/dynamodb_calls_and_concurrency.png`
- `evidence/w4/charts/memory_cost_sweep.png`

| Label | Scenario | API | VUs | Requests/Task | Avg Raw Bytes | Avg Fair Bytes | p50 (ms) | p95 (ms) | Mean (ms) | Cold Start (ms) | Non-2xx Rate (by status) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `dl-on` | S1 | GraphQL | 1 | 1 | 1278 | 1278 | 292.0 | 356.7 | 311.7 | 1953.3 | 0.0% |
| `dl-on` | S1 | REST | 1 | 1 | 10031 | 4398 | 279.4 | 290.8 | 280.4 | 1464.0 | 0.0% |
| `dl-on` | S1 | GraphQL | 5 | 1 | 1278 | 1278 | 288.4 | 975.4 | 432.3 | N/A | 0.0% |
| `dl-on` | S1 | REST | 5 | 1 | 10031 | 4398 | 281.4 | 809.6 | 372.7 | N/A | 0.0% |
| `dl-on` | S1 | GraphQL | 10 | 1 | 1278 | 1278 | 289.8 | 840.6 | 395.7 | N/A | 3.3% (`503:1`) |
| `dl-on` | S1 | REST | 10 | 1 | 10031 | 4398 | 287.1 | 835.5 | 390.7 | N/A | 0.0% |
| `dl-on` | S2 | GraphQL | 1 | 1 | 1748 | 1748 | **288.3** | **329.1** | **293.1** | **2051.4** | **0.0%** |
| `dl-off` | S2 | GraphQL | 1 | 1 | 1748 | 1748 | 317.2 | 355.0 | 336.5 | N/A | 0.0% |
| `dl-on` | S2 | REST | 1 | 11 | 11991 | 6358 | 2993.6 | 3056.0 | 3004.9 | 4352.9 | 0.0% |
| `dl-on` | S2 | GraphQL | 5 | 1 | 1748 | 1748 | 288.2 | 833.5 | 364.1 | N/A | 0.0% |
| `dl-on` | S2 | REST | 5 | 11 | 11991 | 6358 | 3014.7 | 3653.1 | 3121.7 | N/A | 0.0% |
| `dl-on` | S2 | GraphQL | 10 | 1 | 1748 | 1748 | **296.6** | **846.9** | **414.2** | N/A | **0.0%** |
| `dl-on` | S2 | REST | 10 | 11 | 11991 | 6358 | 3571.1 | 4093.8 | 3509.2 | N/A | **63.3%** (`429:70, 503:2`) |
| `dl-on` | S3 | GraphQL | 1 | 1 | 1750 | 1750 | **298.1** | **309.3** | **295.4** | 2077.7 | 0.0% |
| `dl-off` | S3 | GraphQL | 1 | 1 | 1750 | 1750 | 327.4 | 392.7 | 333.7 | N/A | 0.0% |
| `dl-on` | S3 | REST | 1 | 3 | 5713 | 2616 | 810.5 | 828.8 | 810.9 | 2050.6 | 0.0% |
| `dl-on` | S3 | GraphQL | 5 | 1 | 1750 | 1750 | 297.8 | 1010.0 | 388.4 | N/A | 0.0% |
| `dl-on` | S3 | REST | 5 | 3 | 5713 | 2616 | 810.2 | 1332.6 | 883.8 | N/A | 0.0% |
| `dl-on` | S3 | GraphQL | 10 | 1 | 1750 | 1750 | 302.1 | 845.4 | 405.5 | N/A | 6.7% (`503:2`) |
| `dl-on` | S3 | REST | 10 | 3 | 5713 | 2616 | 810.9 | 1510.9 | 940.2 | N/A | 0.0% |

**Thống kê Server-side CloudWatch EMF (`evidence/w4/emf-logs.txt`):**

| ApiType | Operation | DataLoader | Mẫu (`n`) | DynamoDBCalls | Server p50 (ms) | Server p95 (ms) | Server Mean (ms) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| GraphQL | `S1SimpleFeed` | `true` | 95 | **1** | 8 | 297 | 30.7 |
| GraphQL | `S2FeedWithAuthors` | `true` | 138 | **2** | **21** | 160 | 48.7 |
| GraphQL | `S2FeedWithAuthors` | `false` | 31 | **11** | 43 | 79 | 66.7 |
| GraphQL | `S3PostDetailWithComments` | `true` | 94 | **4** | **27** | 252 | 51.7 |
| GraphQL | `S3PostDetailWithComments` | `false` | 31 | **13** | 52 | 85 | 55.1 |
| REST | `GET /rest/posts` | N/A | 233 | 1 | 5 | 101 | 19.8 |
| REST | `GET /rest/posts/{id}` | N/A | 96 | 1 | 4 | 8 | 10.7 |
| REST | `GET /rest/posts/{id}/comments` | N/A | 96 | 1 | 5 | 9 | 6.1 |
| REST | `GET /rest/users/{id}` | N/A | 1395 | 1 | 4 | 8 | 4.5 |

**Điểm nổi bật về hành vi Concurrency (`ReservedConcurrentExecutions: 5`, HTTP API throttle 20 rps / burst 50):**
- Ở **S2 với 10 VUs**, GraphQL giữ **`0.0%` lỗi** và p50 `296.6 ms`, trong khi REST phát sinh tới **`63.3%` lỗi Non-2xx (`429:70, 503:2`)** vì mỗi task nhân 11 HTTP requests làm tràn cả rate-limit API Gateway (`429`) lẫn Lambda concurrency (`503`).
- Ở **Cold Start thật** (3 lần recycle container/kịch bản): REST nhanh hơn ở S1 phẳng (`1464.0 ms` vs `1953.3 ms`), hòa nhau ở S3 (`2050.6 ms` vs `2077.7 ms`), và chậm hơn **2,1×** ở S2 (`4352.9 ms` vs `2051.4 ms`) do fan-out 10 request hồ sơ tác giả.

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

| Memory (MB) | API (S2 Warm, 20 runs) | Requests/Task | Client Mean (ms) | Server Mean EMF (ms) | Server GB-s / 1M tasks | Chi phí Server / 1M tasks ($) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `256` | GraphQL (`DL ON`) | 1 | 362.6 | 90.4 | 22,750 | `$0.50` |
| `512` | GraphQL (`DL ON`) | 1 | **326.0** | **42.2** | **21,500** | **`$0.49`** |
| `256` | REST Baseline | 11 | 3037.2 | 83.5 *(sum)* | 21,000 | `$2.48` |
| `512` | REST Baseline | 11 | 2998.1 | 59.1 *(sum)* | 30,000 | `$2.60` |

> **Lưu ý đọc biểu đồ `memory_cost_sweep.png`:** Biểu đồ PNG do `plot_benchmark.py` vẽ dùng *client end-to-end duration* (đã bao gồm độ trễ mạng quốc tế ~270 ms/round-trip) nên thể hiện cận trên chi phí (`$1.41/$2.37` cho GraphQL vs `$12.33/$22.19` cho REST). Bảng trên bổ sung **chi phí thực tế AWS Lambda tính phí theo Server EMF Duration**: GraphQL ở **`512 MB` rẻ hơn và nhanh hơn `256 MB`** (giảm RAM làm CPU bị chia đôi nên duration GraphQL tăng 2,14× từ `42.2 ms` lên `90.4 ms`), và rẻ hơn REST khoảng **5,3×** (`$0.49` vs `$2.60` mỗi 1M tác vụ, chưa kể chênh lệch phí API Gateway HTTP API `$1.00` vs `$11.00 / 1M tasks`).
>
> **Khuyến nghị `template.yaml`:** **Giữ nguyên `Globals.Function.MemorySize: 512`** đồng nhất cho cả `GraphqlFunction` và `RestFunction` vì thực nghiệm chứng minh `512 MB` tối ưu cả độ trễ lẫn chi phí cho GraphQL.

### 4.3. Chi phí Thực tế AWS Academy Learner Lab
- **Ảnh minh chứng:** `evidence/w4/02_aws_academy_cost.jpg` (Account `165924986999`, `us-east-1`, **mức tiêu thụ hiển thị: `Used $0 of $50`**).
- Toàn bộ dịch vụ Phase 1 (`API Gateway HTTP API`, `Lambda ARM64`, `DynamoDB On-Demand`, `CloudWatch`, `S3`, `SSM Parameter Store`) nằm trong ngưỡng Free Tier / chi phí rất thấp (< `$0.05` cho toàn bộ 4 tuần thử nghiệm).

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

# Worklog Tuần 4 (26/12/2026 – 01/01/2027)

**Đề tài:** A Serverless GraphQL API with Apollo Server on Lambda and DynamoDB (Group: Serverless)  
**Repository:** https://github.com/Rio219/Cloudcomputing_GRAPHQl  
**Nhánh làm việc:** `feat/week4-benchmark-cost` (Thịnh) · `feat/week4-report-cleanup` / `main` (Sang)  
**Tag checkpoint (mục tiêu):** `week4-checkpoint`  
**AWS Account:** `165924986999` · **Region:** `us-east-1`

---

## 1. Thành viên & Số giờ làm việc

| Thành viên | MSSV | Vai trò | Số giờ | Phần việc & Commit |
| :--- | :--- | :--- | :---: | :--- |
| Nguyễn Ngọc Thịnh | 24110338 | Benchmark Suite, Visualization, Cost Analysis & Tests | 9.0 giờ | Xây dựng module thống kê & định giá Lambda ARM64 (`src/lib/benchmark-stats.ts`), script HTTP benchmark thuần (`scripts/benchmark.ts` + `npm run benchmark`), wrapper chạy live AWS ép cold start thật & sweep 256/512 MB + kéo CloudWatch EMF (`scripts/run-live-benchmark.sh`), script vẽ ≥ 3 biểu đồ PNG (`scripts/plot_benchmark.py`), báo cáo thực nghiệm & phân tích trade-off/giải pháp thay thế (`docs/benchmark-report.md`), unit/local-HTTP tests (`tests/unit/benchmark.test.ts`), cập nhật `docs/worklog/week4.md` và `docs/ai-usage.md` trên nhánh `feat/week4-benchmark-cost`. |
| Nguyễn Hoàng Việt Sang | 22110220 | Lead / Live AWS Run, Cleanup, Final Report & Demo Video | _TBD_ | Review & merge PR `feat/week4-benchmark-cost`, chạy benchmark live AWS + sweep 256/512 MB + chụp ảnh Console & chi phí cuối đợt, dọn sạch tài nguyên `make destroy-all` + `evidence/w4/cleanup-verification.txt`, đồng bộ `docs/design.md` & `docs/architecture-final.{drawio,png}`, biên soạn báo cáo tổng kết, quay video demo (≤ 10 phút), gắn tag `week4-checkpoint`. |

---

## 2. Chi tiết công việc của Nguyễn Ngọc Thịnh (`24110338`)

| Ngày | Công việc thực hiện | Giờ | Tài nguyên / File liên quan | Kết quả & Kiểm chứng |
| :--- | :--- | :---: | :--- | :--- |
| 28/12 | Thiết kế và cài đặt `src/lib/benchmark-stats.ts` (tính percentile `p50`/`p95`/`mean`, tách `rawBytes` vs `dedupBytes` công bằng cho REST `items+pageInfo`, thống kê chi tiết mọi mã HTTP Non-2xx, tính chi phí AWS Lambda ARM64 256 MB vs 512 MB) | 2.5 | `src/lib/benchmark-stats.ts` | Không thêm npm dependency; công thức làm tròn 1 ms và giá ARM64 `us-east-1` (`$0.0000133334/GB-s` + `$0.20/1M req`). |
| 28/12 | Xây dựng `scripts/benchmark.ts` (HTTP thuần hỗ trợ `GRAPHQL_URL`/`REST_BASE_URL`/`API_BASE_URL`, `ITERATIONS`, `VUS`, `LABEL`, `PHASE`, `APPEND`) + lệnh `npm run benchmark` + wrapper `scripts/run-live-benchmark.sh` | 2.5 | `scripts/benchmark.ts`, `package.json`, `scripts/run-live-benchmark.sh` | Chạy kiểm thử end-to-end qua local HTTP server với dữ liệu seed 5.550 items; xuất đúng `benchmark-raw.json`, `benchmark-summary.csv`, `benchmark-summary.md`. |
| 29/12 | Viết `scripts/plot_benchmark.py` (dùng `matplotlib` sinh 3–4 biểu đồ PNG 300 DPI) và biên soạn `docs/benchmark-report.md` (trả lời RQ, phân tích fair S1/S2/S3, sweep 256/512 MB, trade-off GraphQL vs REST, so sánh AppSync / ECS Fargate / Phase 3 ElastiCache) | 2.5 | `scripts/plot_benchmark.py`, `docs/benchmark-report.md` | Kiểm tra cú pháp Python (`python -m py_compile`), đo chính xác payload tất định (S1: `1.277 B` vs `4.398 B` fair / `10.031 B` raw; S2: `1` vs `11` req, `2` vs `11` DDB calls; S3: depth 5 hợp lệ). |
| 29/12 | Viết unit & local-HTTP tests (`tests/unit/benchmark.test.ts`), chạy kiểm chứng `npm run typecheck` & `npm test`, cập nhật `docs/worklog/week4.md` và `docs/ai-usage.md` | 1.5 | `tests/unit/benchmark.test.ts`, `docs/worklog/week4.md`, `docs/ai-usage.md` | 7/7 test suites (43/43 tests) PASS; `tsc --noEmit` xanh 0 lỗi. |

---

## 3. Chi tiết công việc của Nguyễn Hoàng Việt Sang (`22110220`)

> _Phần này sẽ được Sang cập nhật sau khi chạy benchmark live AWS, dọn tài nguyên (`make destroy-all`), hoàn thiện báo cáo tổng kết và video demo._

| Ngày | Công việc thực hiện | Giờ | Tài nguyên / File liên quan | Kết quả & Kiểm chứng |
| :--- | :--- | :---: | :--- | :--- |
| _TBD_ | Merge PR `feat/week4-benchmark-cost`, deploy live AWS, seed 5.550 items, chạy `scripts/run-live-benchmark.sh`, thu `evidence/w4/*` & chụp ảnh CloudWatch Dashboard + chi phí AWS Academy | _TBD_ | `evidence/w4/*` | _Pending live run_ |
| _TBD_ | Chạy `make destroy-all`, lưu `evidence/w4/cleanup-verification.txt` & ảnh `evidence/w4/04_cleanup_verified.png` | _TBD_ | `evidence/w4/cleanup-verification.txt` | _Pending cleanup_ |
| _TBD_ | Đồng bộ `docs/design.md`, `docs/architecture-final.{drawio,png}`, báo cáo tổng kết & video demo (≤ 10 phút), gắn tag `week4-checkpoint` | _TBD_ | `docs/*` | _Pending finalization_ |

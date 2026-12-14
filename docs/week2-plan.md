# Kế hoạch Tuần 2 (12/12 – 18/12/2026): Core Features & Component Testing

## 1. Goal của Tuần 2
Triển khai hoàn chỉnh các **tính năng lõi** của Serverless GraphQL Blog API (Apollo Server v4, Resolvers, Relay Cursor Pagination, DataLoader chống N+1) và REST Baseline dùng chung tầng dữ liệu trên **AWS Learner Lab (`us-east-1`)**, đồng thời **kiểm thử từng thành phần** (Unit Test bằng Jest + test live trên Apollo Sandbox & `curl`) và thu thập đủ bằng chứng cho Checkpoint **18/12/2026**.

---

## 2. Danh sách công việc (theo đúng thứ tự thực hiện)

### Phần 1 — Nguyễn Ngọc Thịnh (`24110338`) *(làm trước)*
| # | Công việc | File / Thành phần | Chi tiết kỹ thuật |
|---|---|---|---|
| 1.1 | Kết nối DynamoDB | `src/db/client.ts` | Cấu hình `DynamoDBDocumentClient` (hỗ trợ cả AWS thật và DynamoDB Local). |
| 1.2 | Tầng dữ liệu dùng chung | `src/db/repo.ts` | Single-Table (`BlogTable`): `getUserById`, `batchGetUsers` (chia chunk ≤ 100 keys cho `BatchGetItem`), `createUser`, `getPostById`, `listPosts` (GSI1 + `ExclusiveStartKey`), `createPost`, `updatePost`, `deletePost`, `listCommentsByPost`, `addComment`. |
| 1.3 | Tiện ích phân trang | `src/lib/pagination.ts` | Encode/decode `LastEvaluatedKey` ↔ `cursor` (Base64) theo chuẩn Relay (`edges`, `node`, `cursor`, `pageInfo`). |
| 1.4 | REST Baseline (chỉ đọc) | `src/rest/handler.ts` | 4 endpoint đối chứng dùng chung `repo.ts`: `GET /rest/posts`, `GET /rest/posts/{id}`, `GET /rest/users/{id}`, `GET /rest/posts/{id}/comments`. |
| 1.5 | Script seed dữ liệu | `scripts/seed.ts` | Tạo dữ liệu mẫu (50 users, 500 posts, 5000 comments) vào `BlogTable`. |
| 1.6 | Unit Test | `tests/unit/*.test.ts` | Jest test cho `repo.ts`, `pagination.ts` (cursor, limit, batching). |

### Phần 2 — Nguyễn Hoàng Việt Sang (`22110220` – Lead) *(làm sau, dựa trên `repo.ts` của Thịnh)*
| # | Công việc | File / Thành phần | Chi tiết kỹ thuật |
|---|---|---|---|
| 2.1 | GraphQL Schema | `src/graphql/schema.graphql` | Định nghĩa `User`, `Post`, `Comment`, `PostConnection`, `PageInfo`, `Query` (`post`, `posts`, `user`), `Mutation` (`createPost`, `updatePost`, `deletePost`, `addComment`). |
| 2.2 | Resolvers | `src/graphql/resolvers/` | Nối Query, Mutation và Field Resolvers (`Post.author`, `Post.comments`, `Comment.author`, `User.posts`) vào `repo.ts`. |
| 2.3 | DataLoader chống N+1 | `src/graphql/loaders.ts` | Tạo `userLoader` (gom `Post.author` & `Comment.author` thành 1 lần `BatchGetItem`, khởi tạo mới mỗi request); thêm cờ `DATALOADER_ENABLED` để bật/tắt đo đối chứng. |
| 2.4 | Apollo Server v4 trên Lambda | `src/graphql/handler.ts` | Tích hợp `@as-integrations/aws-lambda`, bật **Apollo Sandbox (Playground)** ở stage `dev`. |
| 2.5 | Cập nhật IaC & Deploy AWS | `template.yaml`, `Makefile` | Thêm `GraphqlFunction` (`POST/GET /graphql`) và `RestFunction` (`GET /rest/*`), dùng `LabRole`, `arm64`, Reserved Concurrency `5/5`. Chạy `make deploy` + seed data lên `us-east-1`. |
| 2.6 | Kiểm thử & Cleanup | `evidence/w2/` | Test Query/Mutation/Pagination trên Apollo Sandbox, test REST bằng `curl`, xác nhận DataLoader giảm số lần gọi DynamoDB, chụp evidence (Account ID, Region, giờ) và chạy `sam delete` cuối buổi. |

---

## 3. Yêu cầu đầu ra (Checklist nộp Checkpoint Tuần 2 — 18/12/2026)
- [ ] **Code lõi chạy được trên AWS (`us-east-1`):**
  - `POST /graphql` & `GET /graphql` (Apollo Sandbox) hoạt động với Query, Mutation, Cursor Pagination và DataLoader.
  - `GET /rest/*` trả dữ liệu khớp với `BlogTable`.
- [ ] **Test suite cơ bản pass:** `npm test` (Jest unit tests cho `repo.ts`, `pagination.ts`, `loaders.ts`) chạy pass 100%.
- [ ] **Dữ liệu mẫu:** đã seed thành công vào DynamoDB trên AWS khi test.
- [ ] **Bằng chứng (`evidence/w2/`):** screenshot gốc không cắt/chỉnh sửa (thấy rõ Account ID `1659-2498-6999`, Region `us-east-1`, thời gian) gồm: Apollo Sandbox query thành công, REST response, DynamoDB items, CloudWatch Logs (thấy giảm số lần gọi DB nhờ DataLoader), và bằng chứng `sam delete` cuối buổi.
- [ ] **GitHub Public:** commits thật trong tuần (12/12 – 18/12) từ **cả 2 thành viên** (`22110220` và `24110338`).
- [ ] **Nộp trên website `projects-fit.hcmute.edu.vn`:**
  - Nội dung Markdown tóm tắt kết quả Tuần 2, link GitHub + danh sách commits, số giờ từng thành viên (≥ 8h/SV), kế hoạch Tuần 3, và mục khai báo AI.
  - Chọn **`Có`** và điền đủ 5 trường ở phần **Khai báo công cụ AI**.

# Weekly Worklog — Week 1 (Appendix A)

**Week:** 1 (from 04/12/2026 to 11/12/2026)  
**Project:** Serverless GraphQL API with Apollo Server on Lambda and DynamoDB  
**Team Members:** `<SV1_NAME>` (`22110220` — Team Lead), `<SV2_NAME>` (`24110338`)

## Student 1 (`<SV1_NAME>` — `22110220`)

| Date | Task performed | Hours | AWS services / resources | Evidence (link / file) | Problems & how solved |
|---|---|---:|---|---|---|
| 05/12 | Studied AWS Lambda, API Gateway (HTTP vs REST API), DynamoDB Single-Table, CloudWatch EMF, and Learner Lab constraints; finalized architecture decisions | 2.5 | API Gateway, Lambda, DynamoDB, CloudWatch, IAM | `docs/design.md` | Clarified that HTTP API lacks API keys but has lower latency overhead for GraphQL vs REST benchmark → chose self-configured JWT HS256 in Lambda context |
| 09/12 | Designed and exported official AWS4 Architecture Diagram v1 (`draw.io`) covering Runtime + Foundation/IaC bands and No-VPC justification | 2.5 | Architecture Design (draw.io) | `docs/architecture-v1.drawio`, `docs/architecture-v1.png` | Initial edge labels overlapped between Lambda REST and DynamoDB → widened gutter and re-routed orthogonal connectors |
| 10/12 | Installed AWS CLI v2 & SAM CLI; authored `infra/foundation.yaml`, `template.yaml` (using `LabRole`), `src/hello/handler.ts`, `scripts/bootstrap-ssm.sh`, `Makefile` | 2.0 | SAM, CloudFormation, S3, SSM, Lambda, DynamoDB | Git commits; `template.yaml`, `infra/foundation.yaml` | (1) Avoided SAM `Policies` block because Learner Lab forbids IAM role creation → explicitly set `Role: arn:aws:iam::${AWS::AccountId}:role/LabRole`. (2) Local `esbuild` not found in global `PATH` during `sam build` → fixed in `Makefile` with `PATH="$(CURDIR)/node_modules/.bin:$(PATH)" sam build` |
| 10/12 | Deployed foundation + smoke app stack to `us-east-1`, verified `/health` endpoint (345 ms cold / 120 ms warm), captured 8 untouched Console screenshots + sanitized CLI outputs, built Week 1 Vietnamese guide & 1080p walkthrough video, and executed `make destroy-app` cleanup | 1.5 | S3, SSM, CloudFormation, API Gateway, Lambda, DynamoDB, CloudWatch | `evidence/w1/01_iam_labrole.png` .. `08_cleanup_verified.png`, `evidence/w1/cli-outputs.txt`, `docs/guides/week1-foundation-guide.docx`, `docs/guides/week1-foundation-walkthrough.mp4` | First deploy failed on `BlogTable` with Learner Lab KMS `NotFoundException` (`alias/aws/dynamodb`) when `SSESpecification: SSEEnabled: true` was set → removed `SSESpecification` in `template.yaml` to use DynamoDB's default AWS-owned encryption at rest; redeploy reached `CREATE_COMPLETE` and `/health` returned HTTP 200 (`dynamoStatus: ACTIVE`, `ssmSecretConfigured: true`) |
| **Total** | | **8.5** | | | |

## Student 2 (`<SV2_NAME>` — `24110338`)

| Date | Task performed | Hours | AWS services / resources | Evidence (link / file) | Problems & how solved |
|---|---|---:|---|---|---|
| 06/12 | Studied GraphQL SDL, Relay cursor pagination, DataLoader batching (N+1 problem), and DynamoDB `BatchGetItem` limits | 3.0 | DynamoDB, Lambda | `docs/design.md` | Verified DynamoDB `BatchGetItem` 100-item limit and designed chunking strategy for Week 2 |
| 08/12 | Reviewed rubric & tagging governance plan; drafted Blog GraphQL schema & REST comparison scenarios | 2.5 | API Gateway, CloudWatch | `docs/design.md` | Aligned REST baseline endpoints to share `repo.ts` for fair latency comparison |
| 10/12 | Pulled repo, verified local `sam build` & prepared to deploy stack in own Learner Lab account (`OWNER_TAG=24110338`) following Week 1 guide, capture evidence & clean up | 2.5 | SAM, S3, SSM, Lambda, DynamoDB | Git commits; `docs/guides/week1-foundation-guide.docx`, `evidence/w1/` | Followed `Makefile` `esbuild` PATH fix and DynamoDB AWS-owned encryption fix in `template.yaml` using `OWNER_TAG=24110338` |
| **Total** | | **8.0** | | | |

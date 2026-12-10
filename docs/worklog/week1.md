# Weekly Worklog — Week 1 (Appendix A)

**Week:** 1 (from 04/12/2026 to 11/12/2026)  
**Project:** Serverless GraphQL API with Apollo Server on Lambda and DynamoDB  
**Team Members:** `<SV1_NAME>` (`22110220` — Team Lead), `<SV2_NAME>` (`24110338`)

## Student 1 (`<SV1_NAME>` — `22110220`)

| Date | Task performed | Hours | AWS services / resources | Evidence (link / file) | Problems & how solved |
|---|---|---:|---|---|---|
| 05/12 | Studied AWS Lambda, API Gateway (HTTP vs REST API), DynamoDB Single-Table, CloudWatch EMF, and Learner Lab constraints; finalized architecture decisions | 2.5 | API Gateway, Lambda, DynamoDB, CloudWatch, IAM | `docs/design.md` | Clarified that HTTP API lacks API keys but has lower latency overhead for GraphQL vs REST benchmark → chose self-configured JWT HS256 in Lambda context |
| 09/12 | Designed and exported official AWS4 Architecture Diagram v1 (`draw.io`) covering Runtime + Foundation/IaC bands and No-VPC justification | 2.5 | Architecture Design (draw.io) | `docs/architecture-v1.drawio`, `docs/architecture-v1.png` | Initial edge labels overlapped between Lambda REST and DynamoDB → widened gutter and re-routed orthogonal connectors |
| 10/12 | Installed AWS CLI v2 & SAM CLI; authored `infra/foundation.yaml`, `template.yaml` (using `LabRole`), `src/hello/handler.ts`, `scripts/bootstrap-ssm.sh`, `Makefile` | 2.0 | SAM, CloudFormation, S3, SSM, Lambda, DynamoDB | Git commits; `template.yaml`, `infra/foundation.yaml` | Avoided SAM `Policies` block because Learner Lab forbids IAM role creation → explicitly referenced `arn:aws:iam::${AWS::AccountId}:role/LabRole` |
| 10/12 | Deployed foundation + smoke app stack to `us-east-1`, verified `/health` endpoint, captured Console screenshots, and executed `sam delete` cleanup | 1.5 | S3, SSM, CloudFormation, API Gateway, Lambda, DynamoDB, CloudWatch | `evidence/w1/*.png` | *(Update with real errors encountered during deploy, if any)* |
| **Total** | | **8.5** | | | |

## Student 2 (`<SV2_NAME>` — `24110338`)

| Date | Task performed | Hours | AWS services / resources | Evidence (link / file) | Problems & how solved |
|---|---|---:|---|---|---|
| 06/12 | Studied GraphQL SDL, Relay cursor pagination, DataLoader batching (N+1 problem), and DynamoDB `BatchGetItem` limits | 3.0 | DynamoDB, Lambda | `docs/design.md` | Verified DynamoDB `BatchGetItem` 100-item limit and designed chunking strategy for Week 2 |
| 08/12 | Reviewed rubric & tagging governance plan; drafted Blog GraphQL schema & REST comparison scenarios | 2.5 | API Gateway, CloudWatch | `docs/design.md` | Aligned REST baseline endpoints to share `repo.ts` for fair latency comparison |
| 10/12 | Pulled repo, verified local `sam build` & deployed stack in own Learner Lab account (`OWNER_TAG=24110338`), captured evidence & cleaned up | 2.5 | SAM, S3, SSM, Lambda, DynamoDB | Git commits; `evidence/w1/` | *(Update with real errors encountered during deploy, if any)* |
| **Total** | | **8.0** | | | |

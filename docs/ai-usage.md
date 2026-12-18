# AI Usage Declaration (Appendix B)

| Part of the work | AI tool | What you asked / used it for | How you checked and adapted the result |
|---|---|---|---|
| Architecture design & trade-off analysis (`docs/design.md`, `docs/architecture-v1.drawio`) | Antigravity AI Assistant | Discussed HTTP API vs REST API, JWT verification placement, No-VPC justification under Learner Lab limits, and generated initial draw.io XML using AWS4 icons | Verified all service constraints against AWS Academy Learner Lab guide & course rubric; visually inspected exported PNG and adjusted connector spacing; can explain every component and trade-off |
| Week 1 IaC templates (`infra/foundation.yaml`, `template.yaml`, `scripts/bootstrap-ssm.sh`, `Makefile`) | Antigravity AI Assistant | Generated initial CloudFormation/SAM templates with `LabRole`, S3 SSE/Versioning, DynamoDB Single-Table, and smoke-test TypeScript Lambda | Validated with `tsc --noEmit`, `sam validate`, `sam build`; deployed live to `us-east-1` Learner Lab, verified every resource and tag in AWS Console, tested `/health`, and verified clean teardown with `sam delete`; can explain every line |

## Team Contribution Summary (Updated Weekly)

| Student | Main responsibilities | Total hours (to date) |
|---|---|---:|
| `Nguyễn Hoàng Việt Sang` (`22110220`) | Architecture, GraphQL core / DataLoader / Auth, SAM templates | 8.5 |
| `Nguyễn Ngọc Thịnh` (`24110338`) | Infra verification, REST baseline, Testing, CloudWatch & k6 benchmark | 8.0 |

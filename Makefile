REGION ?= us-east-1
PROJECT_TAG ?= serverless-graphql-blog
OWNER_TAG ?= 22110220
ENV_TAG ?= dev
FOUNDATION_STACK ?= blog-gql-foundation-$(OWNER_TAG)
APP_STACK ?= blog-gql-app-$(ENV_TAG)-$(OWNER_TAG)
JWT_SECRET_PARAM ?= /blog/jwt-secret

.PHONY: check-aws foundation ssm build deploy smoke destroy-app destroy-all validate

check-aws:
	aws sts get-caller-identity --region $(REGION)
	aws iam get-role --role-name LabRole --region $(REGION) --query 'Role.{RoleName:RoleName,Arn:Arn}' --output table

foundation:
	aws cloudformation deploy \
		--region $(REGION) \
		--template-file infra/foundation.yaml \
		--stack-name $(FOUNDATION_STACK) \
		--parameter-overrides ProjectTag=$(PROJECT_TAG) OwnerTag=$(OWNER_TAG) Environment=$(ENV_TAG) \
		--tags Project=$(PROJECT_TAG) Owner=$(OWNER_TAG) Environment=$(ENV_TAG) \
		--no-fail-on-empty-changeset

ssm:
	AWS_REGION=$(REGION) PROJECT_TAG=$(PROJECT_TAG) OWNER_TAG=$(OWNER_TAG) ENV_TAG=$(ENV_TAG) JWT_SECRET_PARAM=$(JWT_SECRET_PARAM) \
		bash scripts/bootstrap-ssm.sh

validate:
	npm run typecheck
	aws cloudformation validate-template --template-body file://infra/foundation.yaml --region $(REGION) >/dev/null || true
	sam validate --template-file template.yaml --region $(REGION)

build:
	PATH="$(CURDIR)/node_modules/.bin:$(PATH)" sam build --template-file template.yaml

deploy: build
	@BUCKET=$$(aws cloudformation describe-stacks --region $(REGION) --stack-name $(FOUNDATION_STACK) \
		--query "Stacks[0].Outputs[?OutputKey=='ArtifactBucketName'].OutputValue" --output text); \
	echo "Deploying $(APP_STACK) using S3 bucket: $$BUCKET"; \
	sam deploy \
		--region $(REGION) \
		--stack-name $(APP_STACK) \
		--s3-bucket "$$BUCKET" \
		--no-confirm-changeset \
		--no-fail-on-empty-changeset \
		--parameter-overrides ProjectTag=$(PROJECT_TAG) OwnerTag=$(OWNER_TAG) Environment=$(ENV_TAG) JwtSecretParamName=$(JWT_SECRET_PARAM) \
		--tags Project=$(PROJECT_TAG) Owner=$(OWNER_TAG) Environment=$(ENV_TAG)

smoke:
	@URL=$$(aws cloudformation describe-stacks --region $(REGION) --stack-name $(APP_STACK) \
		--query "Stacks[0].Outputs[?OutputKey=='HealthCheckUrl'].OutputValue" --output text); \
	echo "Calling: $$URL"; \
	curl -fsS "$$URL" | python3 -m json.tool

destroy-app:
	sam delete --region $(REGION) --stack-name $(APP_STACK) --no-prompts

destroy-all: destroy-app
	@BUCKET=$$(aws cloudformation describe-stacks --region $(REGION) --stack-name $(FOUNDATION_STACK) \
		--query "Stacks[0].Outputs[?OutputKey=='ArtifactBucketName'].OutputValue" --output text 2>/dev/null || true); \
	if [ -n "$$BUCKET" ] && [ "$$BUCKET" != "None" ]; then \
		echo "Emptying versioned bucket $$BUCKET..."; \
		aws s3api list-object-versions --region $(REGION) --bucket "$$BUCKET" \
			--query '{Objects: Versions[].{Key:Key,VersionId:VersionId}}' --output json > /tmp/s3_del.json; \
		grep -q '"Key"' /tmp/s3_del.json && aws s3api delete-objects --region $(REGION) --bucket "$$BUCKET" --delete file:///tmp/s3_del.json >/dev/null || true; \
		aws s3api list-object-versions --region $(REGION) --bucket "$$BUCKET" \
			--query '{Objects: DeleteMarkers[].{Key:Key,VersionId:VersionId}}' --output json > /tmp/s3_del.json; \
		grep -q '"Key"' /tmp/s3_del.json && aws s3api delete-objects --region $(REGION) --bucket "$$BUCKET" --delete file:///tmp/s3_del.json >/dev/null || true; \
		rm -f /tmp/s3_del.json; \
	fi
	aws cloudformation delete-stack --region $(REGION) --stack-name $(FOUNDATION_STACK)
	aws cloudformation wait stack-delete-complete --region $(REGION) --stack-name $(FOUNDATION_STACK)
	aws ssm delete-parameter --region $(REGION) --name $(JWT_SECRET_PARAM) 2>/dev/null || true
	@echo "All foundation and app resources cleaned up."

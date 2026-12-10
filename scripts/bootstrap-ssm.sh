#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
PROJECT_TAG="${PROJECT_TAG:-serverless-graphql-blog}"
OWNER_TAG="${OWNER_TAG:-22110220}"
ENV_TAG="${ENV_TAG:-dev}"
PARAM_NAME="${JWT_SECRET_PARAM:-/blog/jwt-secret}"

echo "=== 1. Checking AWS Identity & Region (${REGION}) ==="
aws sts get-caller-identity --region "${REGION}"

echo ""
echo "=== 2. Verifying Learner Lab IAM Role (LabRole) ==="
aws iam get-role --role-name LabRole --region "${REGION}" \
  --query 'Role.{RoleName:RoleName,Arn:Arn,CreateDate:CreateDate}' --output table

echo ""
echo "=== 3. Creating/Verifying SSM SecureString Parameter (${PARAM_NAME}) ==="
if aws ssm get-parameter --name "${PARAM_NAME}" --region "${REGION}" >/dev/null 2>&1; then
  echo "Parameter ${PARAM_NAME} already exists. Ensuring tags are applied..."
else
  SECRET_VALUE="$(openssl rand -hex 32)"
  aws ssm put-parameter \
    --region "${REGION}" \
    --name "${PARAM_NAME}" \
    --description "JWT HS256 signing secret for Serverless GraphQL Blog API" \
    --type SecureString \
    --value "${SECRET_VALUE}" \
    --overwrite >/dev/null
  echo "Created SecureString parameter ${PARAM_NAME} (value hidden for security)."
fi

aws ssm add-tags-to-resource \
  --region "${REGION}" \
  --resource-type Parameter \
  --resource-id "${PARAM_NAME}" \
  --tags "Key=Project,Value=${PROJECT_TAG}" "Key=Owner,Value=${OWNER_TAG}" "Key=Environment,Value=${ENV_TAG}"

aws ssm describe-parameters \
  --region "${REGION}" \
  --parameter-filters "Key=Name,Values=${PARAM_NAME}" \
  --query 'Parameters[0].{Name:Name,Type:Type,LastModifiedDate:LastModifiedDate}' --output table

echo ""
echo "Done! SSM bootstrap completed cleanly."

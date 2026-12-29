#!/usr/bin/env bash
# Orchestrates the full Week 4 live AWS benchmark suite on AWS Learner Lab (us-east-1):
#   1. True Cold Start measurements (3 recycles per API via env update + wait function-updated-v2)
#   2. Warm benchmark (DATALOADER_ENABLED=true, 512 MB): S1, S2, S3 across VUS=1,5,10 (30 iterations)
#   3. DataLoader OFF comparison (DATALOADER_ENABLED=false, 512 MB): S2 GraphQL (30 iterations, 1 VU)
#   4. Lambda Memory Optimization Sweep (512 MB vs 256 MB synced on both Lambdas, S2 warm, 20 iterations)
#   5. CloudWatch EMF log extraction (aws logs filter-log-events) -> evidence/w4/emf-logs.txt
#   6. Chart generation (python3 scripts/plot_benchmark.py) -> evidence/w4/charts/*.png
#
# Usage:
#   OWNER_TAG=22110220 bash scripts/run-live-benchmark.sh
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
OWNER_TAG="${OWNER_TAG:-22110220}"
ENV_TAG="${ENV_TAG:-dev}"
APP_STACK="${APP_STACK:-blog-gql-app-${ENV_TAG}-${OWNER_TAG}}"
GQL_FN="blog-gql-graphql-${ENV_TAG}-${OWNER_TAG}"
REST_FN="blog-gql-rest-${ENV_TAG}-${OWNER_TAG}"
OUT_DIR="${OUT_DIR:-evidence/w4}"
COLD_RUNS="${COLD_RUNS:-3}"
WARM_ITERS="${WARM_ITERS:-30}"
MEM_ITERS="${MEM_ITERS:-20}"

mkdir -p "${OUT_DIR}"

API_BASE_URL="$(aws cloudformation describe-stacks \
  --region "${REGION}" \
  --stack-name "${APP_STACK}" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiBaseUrl'].OutputValue" \
  --output text)"

TABLE_NAME="$(aws cloudformation describe-stacks \
  --region "${REGION}" \
  --stack-name "${APP_STACK}" \
  --query "Stacks[0].Outputs[?OutputKey=='BlogTableName'].OutputValue" \
  --output text)"

if [[ -z "${API_BASE_URL}" || "${API_BASE_URL}" == "None" ]]; then
  echo "ERROR: Could not resolve ApiBaseUrl from stack ${APP_STACK}." >&2
  exit 1
fi

echo "=== Week 4 Live AWS Benchmark ==="
echo "Stack:        ${APP_STACK}"
echo "Region:       ${REGION}"
echo "API_BASE_URL: ${API_BASE_URL}"
echo "BlogTable:    ${TABLE_NAME}"
echo "Output dir:   ${OUT_DIR}"

START_EPOCH_MS="$(( $(date +%s) * 1000 ))"

update_lambda_env() {
  local fn_name="$1"
  local dl_enabled="$2"
  local nonce="$3"
  if [[ "${fn_name}" == "${GQL_FN}" ]]; then
    aws lambda update-function-configuration \
      --region "${REGION}" \
      --function-name "${fn_name}" \
      --environment "Variables={TABLE_NAME=${TABLE_NAME},JWT_SECRET_PARAM=/blog/jwt-secret,STAGE=${ENV_TAG},DATALOADER_ENABLED=${dl_enabled},BENCH_NONCE=${nonce}}" \
      >/dev/null
  else
    aws lambda update-function-configuration \
      --region "${REGION}" \
      --function-name "${fn_name}" \
      --environment "Variables={TABLE_NAME=${TABLE_NAME},JWT_SECRET_PARAM=/blog/jwt-secret,STAGE=${ENV_TAG},BENCH_NONCE=${nonce}}" \
      >/dev/null
  fi
  aws lambda wait function-updated-v2 --region "${REGION}" --function-name "${fn_name}"
}

set_lambda_memory_both() {
  local mem_mb="$1"
  echo "[memory] Setting ${GQL_FN} and ${REST_FN} to ${mem_mb} MB..."
  aws lambda update-function-configuration \
    --region "${REGION}" \
    --function-name "${GQL_FN}" \
    --memory-size "${mem_mb}" >/dev/null
  aws lambda update-function-configuration \
    --region "${REGION}" \
    --function-name "${REST_FN}" \
    --memory-size "${mem_mb}" >/dev/null
  aws lambda wait function-updated-v2 --region "${REGION}" --function-name "${GQL_FN}"
  aws lambda wait function-updated-v2 --region "${REGION}" --function-name "${REST_FN}"
}

# Start fresh for this live run
rm -f "${OUT_DIR}/benchmark-raw.json" "${OUT_DIR}/benchmark-summary.csv" "${OUT_DIR}/benchmark-summary.md"

# 1. True Cold Starts (force container recycle before every single measurement)
echo ""
echo "=== Phase 1: True Cold Starts (${COLD_RUNS} recycled runs per scenario) ==="
set_lambda_memory_both 512
for sc in S1 S2 S3; do
  for run in $(seq 1 "${COLD_RUNS}"); do
    nonce="cold-${sc}-${run}-$(date +%s)"
    echo "[cold] Recycling ${GQL_FN} & ${REST_FN} (scenario=${sc}, run=${run}/${COLD_RUNS})..."
    update_lambda_env "${GQL_FN}" "true" "${nonce}"
    update_lambda_env "${REST_FN}" "true" "${nonce}"
    API_BASE_URL="${API_BASE_URL}" \
      LABEL="dl-on" \
      PHASE="cold" \
      SCENARIOS="${sc}" \
      APIS="GraphQL,REST" \
      VUS="1" \
      ITERATIONS="1" \
      WARMUP_REQUESTS="0" \
      APPEND="true" \
      OUT_DIR="${OUT_DIR}" \
      npm run benchmark
  done
done

# 2. Warm Benchmark — DataLoader ON (512 MB, 1 / 5 / 10 VUs)
echo ""
echo "=== Phase 2: Warm Benchmark (DATALOADER_ENABLED=true, 512 MB, VUS=1,5,10) ==="
API_BASE_URL="${API_BASE_URL}" \
  LABEL="dl-on" \
  PHASE="warm" \
  SCENARIOS="S1,S2,S3" \
  APIS="GraphQL,REST" \
  VUS="1,5,10" \
  ITERATIONS="${WARM_ITERS}" \
  APPEND="true" \
  OUT_DIR="${OUT_DIR}" \
  npm run benchmark

# 3. Warm Benchmark — DataLoader OFF (512 MB, S2 & S3 GraphQL, 1 VU)
echo ""
echo "=== Phase 3: DataLoader OFF Comparison (DATALOADER_ENABLED=false, 512 MB) ==="
update_lambda_env "${GQL_FN}" "false" "dl-off-$(date +%s)"
API_BASE_URL="${API_BASE_URL}" \
  LABEL="dl-off" \
  PHASE="warm" \
  SCENARIOS="S2,S3" \
  APIS="GraphQL" \
  VUS="1" \
  ITERATIONS="${WARM_ITERS}" \
  APPEND="true" \
  OUT_DIR="${OUT_DIR}" \
  npm run benchmark

# Restore DataLoader ON
update_lambda_env "${GQL_FN}" "true" "dl-on-restored-$(date +%s)"

# 4. Lambda Memory Optimization Sweep (512 MB vs 256 MB, S2 warm, 20 iterations)
echo ""
echo "=== Phase 4: Memory Cost Sweep (512 MB vs 256 MB, S2 warm, ${MEM_ITERS} iterations) ==="
set_lambda_memory_both 512
API_BASE_URL="${API_BASE_URL}" \
  LABEL="mem-512" \
  PHASE="warm" \
  SCENARIOS="S2" \
  APIS="GraphQL,REST" \
  VUS="1" \
  ITERATIONS="${MEM_ITERS}" \
  APPEND="true" \
  OUT_DIR="${OUT_DIR}" \
  npm run benchmark

set_lambda_memory_both 256
API_BASE_URL="${API_BASE_URL}" \
  LABEL="mem-256" \
  PHASE="warm" \
  SCENARIOS="S2" \
  APIS="GraphQL,REST" \
  VUS="1" \
  ITERATIONS="${MEM_ITERS}" \
  APPEND="true" \
  OUT_DIR="${OUT_DIR}" \
  npm run benchmark

# Restore default 512 MB after sweep
set_lambda_memory_both 512

# 5. Pull CloudWatch EMF Logs over the benchmark window
echo ""
echo "=== Phase 5: Extracting CloudWatch EMF Logs -> ${OUT_DIR}/emf-logs.txt ==="
sleep 10
END_EPOCH_MS="$(( $(date +%s) * 1000 ))"
{
  echo "=== CloudWatch EMF Logs (Region: ${REGION}, Window: ${START_EPOCH_MS}..${END_EPOCH_MS}) ==="
  echo "--- GraphQL (${GQL_FN}) ---"
  aws logs filter-log-events \
    --region "${REGION}" \
    --log-group-name "/aws/lambda/${GQL_FN}" \
    --start-time "${START_EPOCH_MS}" \
    --end-time "${END_EPOCH_MS}" \
    --filter-pattern '"BlogGraphQL/API"' \
    --query 'events[].[timestamp,message]' \
    --output text
  echo ""
  echo "--- REST (${REST_FN}) ---"
  aws logs filter-log-events \
    --region "${REGION}" \
    --log-group-name "/aws/lambda/${REST_FN}" \
    --start-time "${START_EPOCH_MS}" \
    --end-time "${END_EPOCH_MS}" \
    --filter-pattern '"BlogGraphQL/API"' \
    --query 'events[].[timestamp,message]' \
    --output text
} > "${OUT_DIR}/emf-logs.txt"

# 6. Generate Charts (if python3 + matplotlib installed)
echo ""
echo "=== Phase 6: Generating Benchmark Charts ==="
if command -v python3 >/dev/null 2>&1 && python3 -c "import matplotlib" >/dev/null 2>&1; then
  python3 scripts/plot_benchmark.py \
    --csv "${OUT_DIR}/benchmark-summary.csv" \
    --emf "${OUT_DIR}/emf-logs.txt" evidence/w3/cli-outputs.txt \
    --out "${OUT_DIR}/charts"
else
  echo "WARNING: python3 with matplotlib not found; run 'python3 scripts/plot_benchmark.py' in an environment with matplotlib."
fi

echo ""
echo "Done! Outputs written to ${OUT_DIR}/."

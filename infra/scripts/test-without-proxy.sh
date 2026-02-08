#!/usr/bin/env bash
set -euo pipefail

# Test: Direct Bedrock call WITHOUT guardrail headers → expect AccessDeniedException
#
# This proves the enterprise IAM pattern works:
#   - BroadAllowInvoke would permit the call...
#   - ...but DenyMissingGuardrail fires because bedrock:GuardrailIdentifier is absent
#   - Result: explicit deny → AccessDeniedException

STACK_NAME="${STACK_NAME:-bedrock-test-infra}"
REGION="${AWS_REGION:-us-east-1}"
MODEL_ID="${MODEL_ID:-us.anthropic.claude-3-5-haiku-20241022-v1:0}"

echo "=== Test: Invoke Bedrock WITHOUT guardrail headers ==="
echo "Stack: ${STACK_NAME}"
echo "Region: ${REGION}"
echo "Model: ${MODEL_ID}"
echo ""

# Fetch stack outputs
echo "Fetching stack outputs..."
STACK_OUTPUTS=$(aws cloudformation describe-stacks \
  --stack-name "${STACK_NAME}" \
  --region "${REGION}" \
  --query 'Stacks[0].Outputs' \
  --output json)

get_output() {
  echo "${STACK_OUTPUTS}" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == '${1}':
        print(o['OutputValue'])
        break
"
}

TEST_ROLE_ARN=$(get_output TestRoleArn)
echo "Test role: ${TEST_ROLE_ARN}"

# Assume the restricted test role
echo "Assuming test role..."
CREDS=$(aws sts assume-role \
  --role-arn "${TEST_ROLE_ARN}" \
  --role-session-name "test-without-proxy" \
  --duration-seconds 900 \
  --output json)

export AWS_ACCESS_KEY_ID=$(echo "${CREDS}" | python3 -c "import json,sys; print(json.load(sys.stdin)['Credentials']['AccessKeyId'])")
export AWS_SECRET_ACCESS_KEY=$(echo "${CREDS}" | python3 -c "import json,sys; print(json.load(sys.stdin)['Credentials']['SecretAccessKey'])")
export AWS_SESSION_TOKEN=$(echo "${CREDS}" | python3 -c "import json,sys; print(json.load(sys.stdin)['Credentials']['SessionToken'])")

echo "Assumed role successfully."
echo ""

# Write request body to temp file for --body flag
BODY_FILE=$(mktemp)
cat > "${BODY_FILE}" <<'ENDJSON'
{"anthropic_version":"bedrock-2023-05-31","max_tokens":50,"messages":[{"role":"user","content":"Say hello"}]}
ENDJSON

OUTPUT_FILE=$(mktemp)
trap 'rm -f "${BODY_FILE}" "${OUTPUT_FILE}"' EXIT

# Call Bedrock WITHOUT guardrail headers — should be denied by DenyMissingGuardrail
echo "Invoking model WITHOUT guardrail headers (expecting AccessDeniedException)..."

RESULT=$(aws bedrock-runtime invoke-model \
  --model-id "${MODEL_ID}" \
  --region "${REGION}" \
  --content-type "application/json" \
  --body "fileb://${BODY_FILE}" \
  "${OUTPUT_FILE}" 2>&1 || true)

# Check if we got AccessDeniedException
if echo "${RESULT}" | grep -q "AccessDeniedException"; then
  echo ""
  echo "SUCCESS: Got expected AccessDeniedException"
  echo "The DenyMissingGuardrail policy correctly blocked the request."
  echo "Error detail: $(echo "${RESULT}" | head -5)"
  exit 0
else
  echo ""
  echo "FAILURE: Did NOT get AccessDeniedException"
  echo "CLI output: ${RESULT}"
  if [ -s "${OUTPUT_FILE}" ]; then
    echo "Response body:"
    cat "${OUTPUT_FILE}"
  fi
  exit 1
fi

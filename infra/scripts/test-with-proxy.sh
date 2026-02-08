#!/usr/bin/env bash
set -euo pipefail

# Test: Bedrock call THROUGH the proxy WITH guardrail headers → expect 200 success
#
# This proves the proxy resolves the enterprise IAM edge case:
#   - Proxy injects X-Amzn-Bedrock-GuardrailIdentifier header with the correct ARN
#   - Proxy SigV4-signs the request (including the guardrail header)
#   - DenyMissingGuardrail does NOT fire (key is present)
#   - DenyWrongGuardrail does NOT fire (value matches)
#   - BroadAllowInvoke matches → 200

STACK_NAME="${STACK_NAME:-bedrock-test-infra}"
REGION="${AWS_REGION:-us-east-1}"
MODEL_ID="${MODEL_ID:-us.anthropic.claude-3-5-haiku-20241022-v1:0}"
TEST_PROXY_PORT="${TEST_PROXY_PORT:-8787}"

echo "=== Test: Invoke Bedrock THROUGH proxy WITH guardrail headers ==="
echo "Stack: ${STACK_NAME}"
echo "Region: ${REGION}"
echo "Model: ${MODEL_ID}"
echo "Proxy port: ${TEST_PROXY_PORT}"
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
GUARDRAIL_ARN_WITH_VERSION=$(get_output GuardrailArnWithVersion)
GUARDRAIL_VERSION=$(get_output GuardrailVersion)

echo "Test role: ${TEST_ROLE_ARN}"
echo "Guardrail ARN (with version): ${GUARDRAIL_ARN_WITH_VERSION}"
echo "Guardrail version: ${GUARDRAIL_VERSION}"

# Assume the restricted test role
echo "Assuming test role..."
CREDS=$(aws sts assume-role \
  --role-arn "${TEST_ROLE_ARN}" \
  --role-session-name "test-with-proxy" \
  --duration-seconds 900 \
  --output json)

export AWS_ACCESS_KEY_ID=$(echo "${CREDS}" | python3 -c "import json,sys; print(json.load(sys.stdin)['Credentials']['AccessKeyId'])")
export AWS_SECRET_ACCESS_KEY=$(echo "${CREDS}" | python3 -c "import json,sys; print(json.load(sys.stdin)['Credentials']['SecretAccessKey'])")
export AWS_SESSION_TOKEN=$(echo "${CREDS}" | python3 -c "import json,sys; print(json.load(sys.stdin)['Credentials']['SessionToken'])")

echo "Assumed role successfully."
echo ""

# Cleanup function
PROXY_PID=""
cleanup() {
  if [ -n "${PROXY_PID}" ] && kill -0 "${PROXY_PID}" 2>/dev/null; then
    echo "Stopping proxy (PID ${PROXY_PID})..."
    kill "${PROXY_PID}" 2>/dev/null || true
    wait "${PROXY_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# Start the proxy in standalone mode (no Claude spawn)
# Use the full guardrail ARN (with version) as the identifier — this is what
# the IAM condition compares against.
echo "Starting proxy in standalone mode..."
export BEDROCK_GUARDRAIL_IDENTIFIER="${GUARDRAIL_ARN_WITH_VERSION}"
export BEDROCK_GUARDRAIL_VERSION="${GUARDRAIL_VERSION}"
export AWS_REGION="${REGION}"
export PROXY_PORT="${TEST_PROXY_PORT}"

node dist/proxy-server.js &
PROXY_PID=$!

# Wait for proxy to be healthy
echo "Waiting for proxy health check..."
for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${TEST_PROXY_PORT}/health" > /dev/null 2>&1; then
    echo "Proxy is healthy."
    break
  fi
  if [ "${i}" -eq 30 ]; then
    echo "FAILURE: Proxy did not become healthy within 30 seconds."
    exit 1
  fi
  sleep 1
done
echo ""

# Call Bedrock THROUGH the proxy — should succeed
echo "Invoking model through proxy (expecting 200 OK)..."

BODY='{"anthropic_version":"bedrock-2023-05-31","max_tokens":50,"messages":[{"role":"user","content":"Say hello in exactly 3 words."}]}'

HTTP_STATUS=$(curl -s -o /tmp/proxy-test-response.json -w "%{http_code}" \
  -X POST \
  "http://127.0.0.1:${TEST_PROXY_PORT}/model/${MODEL_ID}/invoke" \
  -H "Content-Type: application/json" \
  -d "${BODY}")

RESPONSE=$(cat /tmp/proxy-test-response.json 2>/dev/null || echo "")
rm -f /tmp/proxy-test-response.json

echo "HTTP status: ${HTTP_STATUS}"

if [ "${HTTP_STATUS}" = "200" ]; then
  # Validate it's a real Bedrock response
  if echo "${RESPONSE}" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d.get('content') or d.get('type')" 2>/dev/null; then
    echo ""
    echo "SUCCESS: Got 200 with valid Bedrock response"
    echo "Response preview: $(echo "${RESPONSE}" | python3 -c "import json,sys; d=json.load(sys.stdin); print(json.dumps(d, indent=2)[:300])")"
    echo ""
    echo "The proxy correctly injected guardrail headers and the IAM policy allowed the request."
    exit 0
  else
    echo ""
    echo "WARNING: Got 200 but response doesn't look like a valid Bedrock response"
    echo "Response: ${RESPONSE}"
    exit 1
  fi
else
  echo ""
  echo "FAILURE: Expected 200, got ${HTTP_STATUS}"
  echo "Response: ${RESPONSE}"
  exit 1
fi

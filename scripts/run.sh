#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# gremlins-claude-proxy — One-Click Launcher (macOS / Linux)
#
# Edit the configuration below, then run:
#   bash scripts/run.sh
#
# This script checks prerequisites, builds if needed, and launches the proxy
# with Claude Code.
# =============================================================================

# ---------------------------------------------------------------------------
# CONFIGURATION — Edit these values for your environment
# ---------------------------------------------------------------------------

# Required: Your Bedrock guardrail ARN (with version suffix)
export BEDROCK_GUARDRAIL_IDENTIFIER="${BEDROCK_GUARDRAIL_IDENTIFIER:-}"

# Required: Guardrail version number
export BEDROCK_GUARDRAIL_VERSION="${BEDROCK_GUARDRAIL_VERSION:-}"

# Required: AWS region where your guardrail is deployed
export AWS_REGION="${AWS_REGION:-us-east-1}"

# Optional: Corporate HTTPS proxy (uncomment if needed)
# export HTTPS_PROXY="http://proxy.corp.example.com:8080"

# Optional: Corporate CA cert for TLS-inspecting proxies (uncomment if needed)
# export NODE_EXTRA_CA_CERTS="/path/to/corporate-ca-bundle.pem"

# Optional: Enable guardrail trace output for debugging
# export BEDROCK_TRACE="ENABLED"

# ---------------------------------------------------------------------------
# PREFLIGHT CHECKS — Do not edit below this line
# ---------------------------------------------------------------------------

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m' # No Color

error() { echo -e "${RED}ERROR: $1${NC}" >&2; exit 1; }
warn()  { echo -e "${YELLOW}WARN:  $1${NC}" >&2; }
ok()    { echo -e "${GREEN}OK:    $1${NC}"; }

# Find the project root (relative to this script)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "gremlins-claude-proxy launcher"
echo "=============================="
echo ""

# Check Node.js
if ! command -v node &> /dev/null; then
  error "Node.js is not installed. Install it with: brew install node@20"
fi

NODE_VERSION=$(node --version | sed 's/v//' | cut -d. -f1)
if [ "${NODE_VERSION}" -lt 18 ]; then
  error "Node.js >= 18 required (found v${NODE_VERSION}). Upgrade with: brew install node@20"
fi
ok "Node.js $(node --version)"

# Check npm
if ! command -v npm &> /dev/null; then
  error "npm is not installed."
fi
ok "npm $(npm --version)"

# Check claude
if ! command -v claude &> /dev/null; then
  error "'claude' command not found on PATH. Install Claude Code first."
fi
ok "claude found at $(which claude)"

# Check AWS credentials
if ! command -v aws &> /dev/null; then
  warn "AWS CLI not installed — credentials must be set via environment variables."
else
  if aws sts get-caller-identity &> /dev/null; then
    ACCOUNT=$(aws sts get-caller-identity --query 'Account' --output text 2>/dev/null || echo "unknown")
    ok "AWS credentials valid (account: ${ACCOUNT})"
  else
    warn "AWS credentials not configured or expired. Run: aws sso login"
  fi
fi

# Check required config
if [ -z "${BEDROCK_GUARDRAIL_IDENTIFIER}" ]; then
  error "BEDROCK_GUARDRAIL_IDENTIFIER is not set. Edit this script or set the environment variable."
fi
if [ -z "${BEDROCK_GUARDRAIL_VERSION}" ]; then
  error "BEDROCK_GUARDRAIL_VERSION is not set. Edit this script or set the environment variable."
fi
ok "Guardrail: ${BEDROCK_GUARDRAIL_IDENTIFIER} (v${BEDROCK_GUARDRAIL_VERSION})"

echo ""

# ---------------------------------------------------------------------------
# BUILD (if needed)
# ---------------------------------------------------------------------------

cd "${PROJECT_DIR}"

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
  echo ""
fi

if [ ! -f "dist/cli.js" ]; then
  echo "Building proxy..."
  npm run build
  echo ""
fi

# ---------------------------------------------------------------------------
# LAUNCH
# ---------------------------------------------------------------------------

echo "Starting proxy + Claude Code..."
echo ""
exec node dist/cli.js "$@"

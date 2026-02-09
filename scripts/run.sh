#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# gremlins-claude-proxy — One-Click Launcher (macOS / Linux)
#
# For end users: just run this script. If your platform team has placed a
# .env file in the project root, it will be loaded automatically — you don't
# need to configure anything except AWS credentials.
#
#   bash scripts/run.sh
#
# For platform engineers: copy .env.example to .env, fill in your org's
# guardrail details, and distribute the repo. Users run this script as-is.
# =============================================================================

# ---------------------------------------------------------------------------
# Find project root and load config
# ---------------------------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Auto-load .env if present (platform engineer pre-configures this)
if [ -f "${PROJECT_DIR}/.env" ]; then
  set -a
  # shellcheck source=/dev/null
  source "${PROJECT_DIR}/.env"
  set +a
fi

# ---------------------------------------------------------------------------
# FALLBACK CONFIGURATION — Only used if .env is not present.
# Platform engineers: prefer using .env over editing this section.
# ---------------------------------------------------------------------------

export BEDROCK_GUARDRAIL_IDENTIFIER="${BEDROCK_GUARDRAIL_IDENTIFIER:-}"
export BEDROCK_GUARDRAIL_VERSION="${BEDROCK_GUARDRAIL_VERSION:-}"
export AWS_REGION="${AWS_REGION:-us-east-1}"
# export HTTPS_PROXY="http://proxy.corp.example.com:8080"
# export NODE_EXTRA_CA_CERTS="/path/to/corporate-ca-bundle.pem"
# export BEDROCK_TRACE="ENABLED"

# ---------------------------------------------------------------------------
# PREFLIGHT CHECKS
# ---------------------------------------------------------------------------

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

error() { echo -e "${RED}ERROR: $1${NC}" >&2; exit 1; }
warn()  { echo -e "${YELLOW}WARN:  $1${NC}" >&2; }
ok()    { echo -e "${GREEN}OK:    $1${NC}"; }

echo "gremlins-claude-proxy launcher"
echo "=============================="
echo ""

# Node.js
if ! command -v node &> /dev/null; then
  error "Node.js is not installed. Install it with: brew install node@20"
fi
NODE_VERSION=$(node --version | sed 's/v//' | cut -d. -f1)
if [ "${NODE_VERSION}" -lt 18 ]; then
  error "Node.js >= 18 required (found v${NODE_VERSION}). Upgrade with: brew install node@20"
fi
ok "Node.js $(node --version)"

# npm
if ! command -v npm &> /dev/null; then
  error "npm is not installed."
fi
ok "npm $(npm --version)"

# claude
if ! command -v claude &> /dev/null; then
  error "'claude' command not found on PATH. Install Claude Code first."
fi
ok "claude found at $(which claude)"

# AWS credentials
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

# Config loaded?
if [ -f "${PROJECT_DIR}/.env" ]; then
  ok "Config loaded from .env"
else
  warn "No .env file found — using environment variables or script defaults."
fi

# Required config
if [ -z "${BEDROCK_GUARDRAIL_IDENTIFIER}" ]; then
  error "BEDROCK_GUARDRAIL_IDENTIFIER is not set.\n       Ask your platform team for the .env file, or set the env var."
fi
if [ -z "${BEDROCK_GUARDRAIL_VERSION}" ]; then
  error "BEDROCK_GUARDRAIL_VERSION is not set.\n       Ask your platform team for the .env file, or set the env var."
fi
ok "Guardrail: ${BEDROCK_GUARDRAIL_IDENTIFIER} (v${BEDROCK_GUARDRAIL_VERSION})"
ok "Region:    ${AWS_REGION}"

echo ""

# ---------------------------------------------------------------------------
# BUILD (if needed)
# ---------------------------------------------------------------------------

cd "${PROJECT_DIR}"

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies (first run)..."
  npm install
  echo ""
fi

if [ ! -f "dist/cli.js" ]; then
  echo "Building proxy (first run)..."
  npm run build
  echo ""
fi

# ---------------------------------------------------------------------------
# LAUNCH
# ---------------------------------------------------------------------------

echo "Starting proxy + Claude Code..."
echo ""
exec node dist/cli.js "$@"

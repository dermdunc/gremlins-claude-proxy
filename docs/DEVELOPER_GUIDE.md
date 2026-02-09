# Developer Guide

## Prerequisites

- **Node.js >= 18** (uses `node:` imports, native crypto)
- **AWS credentials** configured via one of:
  - `aws sso login` (recommended for interactive use)
  - Environment variables (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`)
  - Instance profile (EC2/ECS)
- **Claude Code** installed and on your PATH (`claude` command available)
- **A Bedrock guardrail** — you need the guardrail ARN and version number from your AWS account

---

## Platform Setup

### macOS

```bash
# Install Node.js (if not already installed)
brew install node@20

# Verify
node --version   # >= 18.0.0
npm --version

# Install AWS CLI (if not already installed)
brew install awscli

# Clone and build
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm install
npm run build
```

If your organization uses a corporate proxy with TLS inspection:

```bash
# Trust the corporate CA certificate
export NODE_EXTRA_CA_CERTS="/path/to/corporate-ca-bundle.pem"

# If npm itself needs to go through the proxy
npm config set proxy http://proxy.corp.example.com:8080
npm config set https-proxy http://proxy.corp.example.com:8080
npm config set cafile /path/to/corporate-ca-bundle.pem
```

### Windows

```powershell
# Install Node.js — download from https://nodejs.org/ or use winget:
winget install OpenJS.NodeJS.LTS

# Verify (open a NEW terminal after install)
node --version   # >= 18.0.0
npm --version

# Install AWS CLI
winget install Amazon.AWSCLI

# Clone and build
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm install
npm run build
```

If your organization uses a corporate proxy with TLS inspection:

```powershell
# Trust the corporate CA certificate
$env:NODE_EXTRA_CA_CERTS = "C:\certs\corporate-ca-bundle.pem"

# If npm itself needs to go through the proxy
npm config set proxy http://proxy.corp.example.com:8080
npm config set https-proxy http://proxy.corp.example.com:8080
npm config set cafile C:\certs\corporate-ca-bundle.pem
```

**Windows notes:**
- Use PowerShell or Windows Terminal (not cmd.exe) for best results
- Environment variables use `$env:VAR = "value"` in PowerShell, `set VAR=value` in cmd.exe
- The wrapper scripts in `scripts/` provide a simpler alternative to manual setup

---

## Configuration Reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BEDROCK_GUARDRAIL_IDENTIFIER` | Yes | — | Guardrail ARN or ID (e.g. `arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1`) |
| `BEDROCK_GUARDRAIL_VERSION` | Yes | — | Guardrail version number (e.g. `1`) |
| `AWS_REGION` | Yes | — | AWS region (e.g. `us-east-1`). Falls back to `AWS_DEFAULT_REGION`. |
| `PROXY_PORT` | No | `0` (OS-assigned) | Port to bind the proxy. `0` lets the OS pick an available port. |
| `BEDROCK_TRACE` | No | — | `ENABLED`, `DISABLED`, or `ENABLED_FULL`. Adds trace output to responses for debugging guardrail evaluations. |
| `HTTPS_PROXY` | No | — | Corporate proxy URL for outbound HTTPS connections to Bedrock. Also reads `https_proxy`. |
| `NODE_EXTRA_CA_CERTS` | No | — | Path to CA certificate bundle for TLS-inspecting corporate proxies. |

---

## Running the Proxy

### Wrapper Mode (recommended)

Starts the proxy and launches Claude Code through it:

**macOS / Linux:**
```bash
export BEDROCK_GUARDRAIL_IDENTIFIER="arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
export BEDROCK_GUARDRAIL_VERSION="1"
export AWS_REGION="us-east-1"

npm start
```

**Windows (PowerShell):**
```powershell
$env:BEDROCK_GUARDRAIL_IDENTIFIER = "arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
$env:BEDROCK_GUARDRAIL_VERSION = "1"
$env:AWS_REGION = "us-east-1"

npm start
```

This:
1. Starts the proxy on an ephemeral port
2. Sets `ANTHROPIC_BEDROCK_BASE_URL` to point Claude Code at the proxy
3. Spawns `claude` with the correct environment
4. Couples lifecycle — when Claude exits, the proxy shuts down

You can pass arguments through to Claude Code:

```bash
npm start -- --help
npm start -- -p "explain this code"
```

### Standalone Mode

Starts only the proxy (no Claude Code). Useful for testing or CI:

```bash
npm run proxy
```

Or with a fixed port:

```bash
PROXY_PORT=8787 npm run proxy
```

### Wrapper Scripts (for Non-Dev Users)

The `scripts/` directory contains one-click wrapper scripts that don't require knowledge of npm:

**macOS / Linux:**
```bash
# Edit scripts/run.sh to set your guardrail details, then:
bash scripts/run.sh
```

**Windows:**
```powershell
# Edit scripts/run.ps1 to set your guardrail details, then:
.\scripts\run.ps1
```

These scripts check prerequisites, set environment variables, build if needed, and launch the proxy + Claude Code.

---

## Corporate Proxy (HTTPS_PROXY)

If your organization routes outbound traffic through a corporate proxy, set `HTTPS_PROXY`:

```bash
export HTTPS_PROXY="http://proxy.corp.example.com:8080"
```

The proxy chains outbound HTTPS connections through your corporate proxy using `https-proxy-agent`. The CLI wrapper ensures Claude Code's traffic to the *local* proxy bypasses the corporate proxy by setting `NO_PROXY=localhost,127.0.0.1` (both uppercase and lowercase variants).

**Enterprise proxies on localhost (Zscaler, Netskope, etc.):** If your enterprise proxy agent runs on `127.0.0.1`, this works correctly. The `NO_PROXY` setting only affects Claude Code's request routing — it tells Claude Code not to send requests *to* `127.0.0.1` through `HTTPS_PROXY`. The guardrail proxy's outbound leg uses `https-proxy-agent` explicitly, which connects directly to the enterprise proxy regardless of `NO_PROXY`. See [ARCHITECTURE.md — Corporate Proxy Coexistence](ARCHITECTURE.md#corporate-proxy-coexistence) for the full traffic flow diagram.

---

## Enterprise Artifactory Setup

This section is for **platform engineers** who need to publish and distribute this proxy through JFrog Artifactory (or a similar private npm registry) for their organization.

### Architecture

```
Public npmjs.org
       │
       ▼
Artifactory npm-remote repo          (caches public packages)
       │
       ▼
Artifactory npm-local repo           (hosts your internal packages)
       │
       ▼
Artifactory npm-virtual repo          (merges remote + local, single URL for devs)
       │
       ▼
Developer machines (npm install)
```

### 1. Configure Artifactory Repositories

If your Artifactory doesn't already have npm repositories, create them:

| Repository | Type | Purpose |
|------------|------|---------|
| `npm-remote` | Remote | Proxies/caches packages from `https://registry.npmjs.org` |
| `npm-local` | Local | Hosts internally published packages |
| `npm-virtual` | Virtual | Merges `npm-remote` + `npm-local` into a single registry URL |

The virtual repo URL is what developers configure in their `.npmrc`.

### 2. Publish the Proxy to Artifactory

From a machine with Artifactory write access:

```bash
# Authenticate to Artifactory
npm login --registry=https://artifactory.corp.example.com/api/npm/npm-local/

# Clone and publish
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm publish --registry=https://artifactory.corp.example.com/api/npm/npm-local/
```

This publishes the package to your `npm-local` repo. Developers can now install it through the virtual repo.

### 3. Developer `.npmrc` Configuration

Distribute this `.npmrc` configuration to developers (project-level or `~/.npmrc`):

```ini
# Point npm at the Artifactory virtual repo
registry=https://artifactory.corp.example.com/api/npm/npm-virtual/

# Auth token (set via npm login or CI pipeline)
//artifactory.corp.example.com/api/npm/npm-virtual/:_authToken=${ARTIFACTORY_TOKEN}
```

If your Artifactory only mirrors specific scopes:

```ini
# Default registry (public packages via Artifactory remote cache)
registry=https://artifactory.corp.example.com/api/npm/npm-virtual/

# AWS SDK scopes (explicit, for clarity)
@aws-sdk:registry=https://artifactory.corp.example.com/api/npm/npm-virtual/
@smithy:registry=https://artifactory.corp.example.com/api/npm/npm-virtual/
@aws-crypto:registry=https://artifactory.corp.example.com/api/npm/npm-virtual/
```

### 4. Developer Install via Artifactory

Once published, developers install globally:

```bash
npm install -g gremlins-claude-proxy --registry=https://artifactory.corp.example.com/api/npm/npm-virtual/
```

Then run directly (no git clone, no build step):

```bash
export BEDROCK_GUARDRAIL_IDENTIFIER="arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
export BEDROCK_GUARDRAIL_VERSION="1"
export AWS_REGION="us-east-1"

gremlins-claude-proxy
```

### 5. Offline / Air-Gapped Install

If the target machine has no network access:

```bash
# On a connected machine
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm ci
npm run build
npm pack    # creates gremlins-claude-proxy-1.0.0.tgz

# Transfer the .tgz to the air-gapped machine, then:
npm install -g gremlins-claude-proxy-1.0.0.tgz

# Run
gremlins-claude-proxy
```

### 6. CI/CD Pipeline Publishing

For automated publishing in a CI pipeline:

```yaml
# Example GitHub Actions step
- name: Publish to Artifactory
  run: |
    echo "//artifactory.corp.example.com/api/npm/npm-local/:_authToken=${ARTIFACTORY_TOKEN}" > ~/.npmrc
    npm publish --registry=https://artifactory.corp.example.com/api/npm/npm-local/
  env:
    ARTIFACTORY_TOKEN: ${{ secrets.ARTIFACTORY_TOKEN }}
```

---

## Packaging & Distribution for Non-Dev Users

For users who aren't developers and shouldn't need to think about npm, git, or build tools.

### Option 1: Global npm Install (Recommended)

**Best for:** Organizations where Node.js is already on developer machines.

The platform engineer publishes to Artifactory (see above), then distributes a one-liner:

```bash
npm install -g gremlins-claude-proxy
```

Users get a `gremlins-claude-proxy` command they can run directly. No git clone, no build.

### Option 2: Pre-Built Tarball

**Best for:** Air-gapped environments or users without Artifactory access.

The platform engineer builds and packs on a connected machine:

```bash
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm ci && npm run build && npm pack
# Produces: gremlins-claude-proxy-1.0.0.tgz
```

Distribute the `.tgz` file. Users install it:

```bash
npm install -g gremlins-claude-proxy-1.0.0.tgz
gremlins-claude-proxy
```

### Option 3: Wrapper Scripts

**Best for:** Users who have Node.js but want a double-click / single-command experience.

The `scripts/` directory includes:
- `scripts/run.sh` — macOS / Linux
- `scripts/run.ps1` — Windows (PowerShell)

These handle prerequisite checks, environment setup, build-if-needed, and launch. Users edit the guardrail config at the top of the script and run it.

### Option 4: Docker

**Best for:** Environments where Docker is standard and AWS credential passing is already solved.

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --production
COPY dist/ ./dist/
ENTRYPOINT ["node", "dist/cli.js"]
```

```bash
docker build -t gremlins-claude-proxy .
docker run -it --rm --network host \
  -e BEDROCK_GUARDRAIL_IDENTIFIER="..." \
  -e BEDROCK_GUARDRAIL_VERSION="1" \
  -e AWS_REGION="us-east-1" \
  -v "$HOME/.aws:/root/.aws:ro" \
  gremlins-claude-proxy
```

**Caveat:** Docker adds complexity for credential management (mount `~/.aws`, pass env vars, or use EC2 instance profile). Only recommended if your team already uses Docker for dev tooling.

### Comparison

| Option | Prerequisites | Build Required | Updatable | Best For |
|--------|---------------|----------------|-----------|----------|
| Global npm install | Node.js, Artifactory access | No | `npm update -g` | Most teams |
| Pre-built tarball | Node.js | No | Re-distribute `.tgz` | Air-gapped |
| Wrapper scripts | Node.js, git clone | Auto on first run | `git pull` | Quick start |
| Docker | Docker | `docker build` | Rebuild image | Docker-native teams |

---

## Testing

### Local Tests

```bash
npm test
```

Tests use a mock signer and a local capture server — no AWS credentials required. See [ARCHITECTURE.md — Test Architecture](ARCHITECTURE.md#test-architecture) for how the test infrastructure works.

### AWS Integration Tests

The `infra/` directory contains CloudFormation templates and scripts that reproduce the enterprise guardrail enforcement pattern end-to-end against real AWS infrastructure.

#### What the Test Infrastructure Creates

1. **Bedrock Guardrail** — minimal guardrail (no content filters, exists for IAM enforcement)
2. **Published Version** — immutable version 1, matching enterprise practice
3. **Restricted IAM Role** — mirrors the enterprise deny policy:
   - `BroadAllowInvoke` — unconditional allow on Bedrock
   - `DenyMissingGuardrail` — explicit deny when guardrail header is absent (`Null` condition)
   - `DenyWrongGuardrail` — explicit deny when wrong guardrail is specified (`StringNotEquals`)
4. **GitHub Actions OIDC** — keyless CI/CD authentication (no long-lived AWS credentials)

#### Deploy the OIDC Stack (one-time)

```bash
aws cloudformation deploy \
  --template-file infra/cfn-oidc.yaml \
  --stack-name github-oidc \
  --capabilities CAPABILITY_NAMED_IAM \
  --region us-east-1

DEPLOY_ROLE_ARN=$(aws cloudformation describe-stacks \
  --stack-name github-oidc \
  --region us-east-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`DeployRoleArn`].OutputValue' \
  --output text)

gh secret set DEPLOY_ROLE_ARN --body "${DEPLOY_ROLE_ARN}"
```

The only GitHub secret is `DEPLOY_ROLE_ARN` — an IAM role ARN (not a credential). The OIDC trust policy ensures only this repo can assume it.

#### Deploy the Test Infrastructure

Via CI (push to main):
```bash
git push origin main
# deploy.yaml triggers automatically when infra/** changes
```

Via CLI:
```bash
aws cloudformation deploy \
  --template-file infra/cfn-bedrock-test.yaml \
  --stack-name bedrock-test-infra \
  --capabilities CAPABILITY_NAMED_IAM \
  --region us-east-1
```

#### Run Integration Tests

Via CI:
```bash
gh workflow run test.yaml
gh run watch
```

Locally (requires AWS credentials with permission to assume the test role):
```bash
npm run build
bash infra/scripts/test-without-proxy.sh   # Should: AccessDeniedException
bash infra/scripts/test-with-proxy.sh      # Should: 200 OK
```

| Test | What Happens | Expected Result |
|------|-------------|-----------------|
| `test-without-proxy.sh` | Direct Bedrock call, no guardrail headers | `AccessDeniedException` — `DenyMissingGuardrail` fires |
| `test-with-proxy.sh` | Call through proxy, guardrail headers injected | `200 OK` — headers match, deny policies don't fire |

#### Teardown

Via CI:
```bash
gh workflow run teardown.yaml
```

Via CLI:
```bash
aws cloudformation delete-stack --stack-name bedrock-test-infra --region us-east-1
aws cloudformation wait stack-delete-complete --stack-name bedrock-test-infra --region us-east-1
```

To also remove the OIDC stack (only if no other repos use it):
```bash
aws cloudformation delete-stack --stack-name github-oidc --region us-east-1
```

---

## Troubleshooting

### `EADDRINUSE` — Port Already in Use

A previous proxy instance may still be running.

**macOS / Linux:**
```bash
lsof -ti:8787 | xargs kill
```

**Windows (PowerShell):**
```powershell
Get-NetTCPConnection -LocalPort 8787 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

Or use a different port:
```bash
PROXY_PORT=8788 npm start
```

Or let the OS pick a port (default behavior when `PROXY_PORT` is not set).

### Credential Expiry

If Claude Code suddenly starts getting `403 SignatureDoesNotMatch` or `ExpiredToken` errors mid-session, your AWS credentials have expired. Re-authenticate:

```bash
# SSO
aws sso login --profile your-profile

# Then restart the proxy
npm start
```

The proxy creates a fresh signer per request, so re-authenticated credentials should be picked up automatically. If not, restart the proxy.

### Corporate Proxy Issues

**Symptom:** `ECONNREFUSED` or `ETIMEDOUT` when the proxy tries to reach Bedrock.

**macOS / Linux:**
```bash
# Ensure HTTPS_PROXY is set
export HTTPS_PROXY="http://proxy.corp.example.com:8080"

# Verify connectivity through the corporate proxy
curl -x "${HTTPS_PROXY}" https://bedrock-runtime.us-east-1.amazonaws.com
```

**Windows (PowerShell):**
```powershell
$env:HTTPS_PROXY = "http://proxy.corp.example.com:8080"

# Verify connectivity
Invoke-WebRequest -Uri "https://bedrock-runtime.us-east-1.amazonaws.com" -Proxy $env:HTTPS_PROXY
```

### TLS Errors

**Symptom:** `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `SELF_SIGNED_CERT_IN_CHAIN`.

If your corporate proxy performs TLS inspection, you need to trust its CA certificate:

**macOS / Linux:**
```bash
export NODE_EXTRA_CA_CERTS="/path/to/corporate-ca-bundle.pem"
npm start
```

**Windows (PowerShell):**
```powershell
$env:NODE_EXTRA_CA_CERTS = "C:\certs\corporate-ca-bundle.pem"
npm start
```

**Finding your corporate CA certificate:**
- Ask your IT/security team for the CA bundle file
- On macOS: `security find-certificate -a -p /Library/Keychains/System.keychain > corp-ca.pem`
- On Windows: export from Certificate Manager (`certmgr.msc`) → Trusted Root Certification Authorities

### `claude` Command Not Found

The proxy wrapper needs `claude` on your PATH.

**macOS / Linux:**
```bash
which claude    # Should print the path
```

**Windows:**
```powershell
Get-Command claude   # Should print the path
```

If not found, install Claude Code following [the official instructions](https://docs.anthropic.com/en/docs/claude-code/overview) and ensure it's on your PATH.

# Developer Guide

## Prerequisites

- **Node.js >= 18** (uses native `fetch`, `node:` imports)
- **AWS credentials** configured via one of:
  - `aws sso login` (recommended for interactive use)
  - Environment variables (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`)
  - Instance profile (EC2/ECS)
- **A Bedrock guardrail** — you need the guardrail ID (or full ARN) and version number from your AWS account

## Installation

```bash
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm install
npm run build
```

## Enterprise Artifactory Setup

If your organization uses JFrog Artifactory (or similar) as a private npm registry, configure npm to resolve packages through it.

### Basic `.npmrc` Configuration

Create or edit `.npmrc` in the project root (or `~/.npmrc` for global config):

```ini
registry=https://artifactory.corp.example.com/api/npm/npm-remote/
```

### Scoped Registries

If your Artifactory only mirrors specific scopes, configure the AWS SDK packages individually:

```ini
@aws-sdk:registry=https://artifactory.corp.example.com/api/npm/npm-remote/
@smithy:registry=https://artifactory.corp.example.com/api/npm/npm-remote/
@aws-crypto:registry=https://artifactory.corp.example.com/api/npm/npm-remote/
```

### Auth Token Setup

```bash
# Interactive login — generates a token in ~/.npmrc
npm login --registry=https://artifactory.corp.example.com/api/npm/npm-remote/

# Or set the token directly
npm config set //artifactory.corp.example.com/api/npm/npm-remote/:_authToken "${ARTIFACTORY_TOKEN}"
```

### Offline / Air-Gapped Install

If the build machine has no network access:

```bash
# On a connected machine: pack all dependencies
npm pack              # creates gremlins-claude-proxy-*.tgz
npm ci                # install deps
tar czf node_modules.tar.gz node_modules/

# Transfer both files to the air-gapped machine, then:
tar xzf node_modules.tar.gz
npm run build
```

## Configuration Reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BEDROCK_GUARDRAIL_IDENTIFIER` | Yes | — | Guardrail ARN or ID (e.g. `arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1`) |
| `BEDROCK_GUARDRAIL_VERSION` | Yes | — | Guardrail version number (e.g. `1`) |
| `AWS_REGION` | Yes | — | AWS region (e.g. `us-east-1`). Falls back to `AWS_DEFAULT_REGION`. |
| `PROXY_PORT` | No | `0` (OS-assigned) | Port to bind the proxy. `0` lets the OS pick an available port. |
| `BEDROCK_TRACE` | No | — | `ENABLED`, `DISABLED`, or `ENABLED_FULL`. Adds trace output to responses for debugging guardrail evaluations. |
| `HTTPS_PROXY` | No | — | Corporate proxy URL for outbound HTTPS connections to Bedrock. Also reads `https_proxy`. |

## Running the Proxy

### Wrapper Mode (recommended)

Starts the proxy and launches Claude Code through it:

```bash
export BEDROCK_GUARDRAIL_IDENTIFIER="arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
export BEDROCK_GUARDRAIL_VERSION="1"
export AWS_REGION="us-east-1"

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

## Corporate Proxy (HTTPS_PROXY)

If your organization routes outbound traffic through a corporate proxy, set `HTTPS_PROXY`:

```bash
export HTTPS_PROXY="http://proxy.corp.example.com:8080"
```

The proxy chains outbound HTTPS connections through your corporate proxy using `https-proxy-agent`. The CLI wrapper ensures Claude Code's traffic to the *local* proxy bypasses the corporate proxy by setting `NO_PROXY=localhost,127.0.0.1` (both uppercase and lowercase variants).

## Testing

### Local Tests

```bash
npm test
```

Tests use a mock signer and a local capture server — no AWS credentials required. See [ARCHITECTURE.md](ARCHITECTURE.md#test-architecture) for how the test infrastructure works.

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

## Troubleshooting

### `EADDRINUSE` — Port Already in Use

A previous proxy instance may still be running. Kill it:

```bash
lsof -ti:8787 | xargs kill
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

```bash
# Ensure HTTPS_PROXY is set
export HTTPS_PROXY="http://proxy.corp.example.com:8080"

# Verify connectivity through the corporate proxy
curl -x "${HTTPS_PROXY}" https://bedrock-runtime.us-east-1.amazonaws.com
```

### TLS Errors

**Symptom:** `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `SELF_SIGNED_CERT_IN_CHAIN`.

If your corporate proxy performs TLS inspection, you may need to trust its CA:

```bash
export NODE_EXTRA_CA_CERTS="/path/to/corporate-ca.pem"
npm start
```

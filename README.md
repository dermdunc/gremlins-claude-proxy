# gremlins-claude-proxy

A local HTTP proxy that injects Bedrock guardrail headers into every request from Claude Code, then SigV4-signs the complete request. This solves the enterprise IAM edge case where organizations enforce guardrails via IAM deny policies — Claude Code doesn't natively send guardrail headers, so IAM denies the request.

## The Problem

Enterprise AWS accounts often enforce Bedrock guardrails with IAM policies like:

```json
{
  "Effect": "Deny",
  "Action": ["bedrock:InvokeModel"],
  "Condition": {
    "Null": { "bedrock:GuardrailIdentifier": "true" }
  }
}
```

Claude Code calls Bedrock without guardrail headers → IAM denies the request → `AccessDeniedException`.

## The Fix

This proxy sits between Claude Code and Bedrock:

```
Claude Code → proxy (injects guardrail headers + SigV4 signs) → Bedrock
```

---

## Quick Start

### Prerequisites

- Node.js >= 18
- AWS credentials configured (`aws sso login`, env vars, or instance profile)
- A Bedrock guardrail ID and version from your AWS account

### Install and Run

```bash
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm install
npm run build

# Configure (use your guardrail details)
export BEDROCK_GUARDRAIL_IDENTIFIER="arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123def:1"
export BEDROCK_GUARDRAIL_VERSION="1"
export AWS_REGION="us-east-1"

# Run — this starts the proxy and launches Claude Code through it
npm start
```

The proxy starts on an ephemeral port, sets `ANTHROPIC_BEDROCK_BASE_URL` to point Claude Code at the proxy, and launches `claude` with the correct environment.

### Configuration

| Variable | Required | Description |
|----------|----------|-------------|
| `BEDROCK_GUARDRAIL_IDENTIFIER` | Yes | Guardrail ARN with version (e.g. `arn:...:guardrail/id:1`) |
| `BEDROCK_GUARDRAIL_VERSION` | Yes | Guardrail version number (e.g. `1`) |
| `AWS_REGION` | Yes | AWS region (e.g. `us-east-1`) |
| `PROXY_PORT` | No | Port to bind (default: `0` = OS-assigned) |
| `BEDROCK_TRACE` | No | `ENABLED`, `DISABLED`, or `ENABLED_FULL` |
| `HTTPS_PROXY` | No | Corporate proxy URL for outbound HTTPS |

---

## Testing Against Real AWS Infrastructure

The `infra/` directory contains CloudFormation templates and test scripts that reproduce the enterprise guardrail enforcement pattern end-to-end.

### What the Test Infrastructure Creates

1. **Bedrock Guardrail** — minimal guardrail (no content filters, just needs to exist for IAM)
2. **Published Version** — immutable version 1, matching enterprise practice
3. **Restricted IAM Role** — mirrors the enterprise deny policy pattern:
   - `BroadAllowInvoke` — unconditional allow on Bedrock (simulates org-level grant)
   - `DenyMissingGuardrail` — explicit deny when guardrail header is absent (`Null` condition)
   - `DenyWrongGuardrail` — explicit deny when wrong guardrail is specified (`StringNotEquals`)
4. **GitHub Actions OIDC** — keyless CI/CD authentication (no long-lived AWS credentials)

### Step-by-Step Setup

Everything below uses the CLI. No AWS console needed.

#### 1. Install prerequisites

```bash
# AWS CLI v2
brew install awscli        # macOS
# or: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html

# GitHub CLI
brew install gh            # macOS
# or: https://cli.github.com/

# Verify
aws --version
gh --version
```

#### 2. Authenticate to AWS

```bash
# If using SSO:
aws sso login --profile your-profile
export AWS_PROFILE=your-profile

# Verify you have the right account:
aws sts get-caller-identity
```

You need permissions to create IAM roles, OIDC providers, and Bedrock guardrails.

#### 3. Deploy the OIDC stack (one-time)

This creates the GitHub OIDC provider and a deploy role that GitHub Actions will assume. It's a one-time operation — run it once, and all future CI/CD uses OIDC (no access keys).

```bash
aws cloudformation deploy \
  --template-file infra/cfn-oidc.yaml \
  --stack-name github-oidc \
  --capabilities CAPABILITY_NAMED_IAM \
  --region us-east-1
```

Grab the deploy role ARN:

```bash
DEPLOY_ROLE_ARN=$(aws cloudformation describe-stacks \
  --stack-name github-oidc \
  --region us-east-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`DeployRoleArn`].OutputValue' \
  --output text)

echo "Deploy role: ${DEPLOY_ROLE_ARN}"
```

#### 4. Set the GitHub Actions secret

```bash
gh secret set DEPLOY_ROLE_ARN --body "${DEPLOY_ROLE_ARN}"
```

This is the **only secret**. It's an IAM role ARN (not a credential) — it tells GitHub Actions which role to assume via OIDC. The OIDC trust policy ensures only this repo can assume it.

#### 5. Deploy the test infrastructure

Option A — via CI (push to main):
```bash
git add infra/ .github/
git commit -m "Add test infrastructure and CI/CD"
git push origin main
# deploy.yaml triggers automatically on push when infra/** changes
```

Option B — via CLI (manual):
```bash
aws cloudformation deploy \
  --template-file infra/cfn-bedrock-test.yaml \
  --stack-name bedrock-test-infra \
  --capabilities CAPABILITY_NAMED_IAM \
  --region us-east-1
```

Verify the stack:

```bash
aws cloudformation describe-stacks \
  --stack-name bedrock-test-infra \
  --region us-east-1 \
  --query 'Stacks[0].Outputs' \
  --output table
```

#### 6. Run the tests

Option A — via CI:
```bash
gh workflow run test.yaml
gh run watch    # watch it execute
```

Option B — locally (requires AWS credentials with permission to assume the test role):
```bash
npm run build
bash infra/scripts/test-without-proxy.sh   # Should print: SUCCESS: Got expected AccessDeniedException
bash infra/scripts/test-with-proxy.sh      # Should print: SUCCESS: Got 200 with valid Bedrock response
```

#### 7. Teardown (when done)

Option A — via CI:
```bash
gh workflow run teardown.yaml
```

Option B — via CLI:
```bash
aws cloudformation delete-stack --stack-name bedrock-test-infra --region us-east-1
aws cloudformation wait stack-delete-complete --stack-name bedrock-test-infra --region us-east-1
```

To also remove the OIDC stack (only if no other repos use it):
```bash
aws cloudformation delete-stack --stack-name github-oidc --region us-east-1
```

### What the Tests Prove

| Test | What happens | Expected result |
|------|-------------|-----------------|
| `test-without-proxy.sh` | Direct Bedrock call, no guardrail headers | `AccessDeniedException` — `DenyMissingGuardrail` fires |
| `test-with-proxy.sh` | Call through proxy, guardrail headers injected | `200 OK` — headers match, deny policies don't fire |

This validates the proxy solves the exact enterprise IAM pattern: broad Bedrock access gated by mandatory guardrails.

---

## Security Notes

- **No long-lived credentials** — OIDC federated auth only; no AWS access keys in GitHub secrets
- **The only GitHub secret is `DEPLOY_ROLE_ARN`** — an IAM role ARN, not a credential
- **Test role is scoped** — can only be assumed by the deploy role, has only Bedrock invoke permissions
- **Deploy role is scoped** — can only manage `bedrock-test-*` stacks and resources
- **OIDC trust is repo-scoped** — only `dermdunc/gremlins-claude-proxy` can assume the role
- **Guardrail is minimal** — no content filters, no data at rest; exists purely for IAM enforcement testing
- **Temp credentials only** — test scripts use `sts:AssumeRole` with 15-minute expiry

---

## Project Structure

```
├── src/
│   ├── cli.ts              # Main entry: starts proxy + launches Claude Code
│   ├── proxy-server.ts     # Standalone proxy (no Claude spawn, for tests/CI)
│   ├── proxy.ts            # HTTP proxy: header injection + SigV4 signing
│   ├── config.ts           # Environment variable config loader
│   └── signer.ts           # SigV4 request signing
├── infra/
│   ├── cfn-oidc.yaml       # One-time: GitHub OIDC provider + deploy role
│   ├── cfn-bedrock-test.yaml  # Guardrail + restricted test role (enterprise pattern)
│   └── scripts/
│       ├── test-without-proxy.sh  # Proves denial without proxy
│       └── test-with-proxy.sh     # Proves success with proxy
├── .github/workflows/
│   ├── deploy.yaml         # Deploy test infrastructure
│   ├── teardown.yaml       # Destroy test infrastructure
│   └── test.yaml           # Run integration tests
├── .env.example            # Example configuration
└── package.json
```

## License

MIT

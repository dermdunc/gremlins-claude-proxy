# gremlins-claude-proxy

A local HTTP proxy that injects Bedrock guardrail headers into every request from Claude Code, then SigV4-signs the complete request. This solves the enterprise IAM edge case where organizations enforce guardrails via IAM deny policies — Claude Code doesn't natively send guardrail headers, so IAM denies the request with `AccessDeniedException`.

**This is a temporary bridge** until [anthropic-sdk-typescript PR #899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) merges and Claude Code ships native guardrail support.

```
Claude Code → proxy (injects guardrail headers + SigV4 signs) → Bedrock
```

## Quick Start

```bash
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm install
npm run build

# Configure (use your guardrail details)
export BEDROCK_GUARDRAIL_IDENTIFIER="arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
export BEDROCK_GUARDRAIL_VERSION="1"
export AWS_REGION="us-east-1"

# Run — starts the proxy and launches Claude Code through it
npm start
```

## Configuration

| Variable | Required | Description |
|----------|----------|-------------|
| `BEDROCK_GUARDRAIL_IDENTIFIER` | Yes | Guardrail ARN with version (e.g. `arn:...:guardrail/id:1`) |
| `BEDROCK_GUARDRAIL_VERSION` | Yes | Guardrail version number (e.g. `1`) |
| `AWS_REGION` | Yes | AWS region (e.g. `us-east-1`) |
| `PROXY_PORT` | No | Port to bind (default: `0` = OS-assigned) |
| `BEDROCK_TRACE` | No | `ENABLED`, `DISABLED`, or `ENABLED_FULL` |
| `HTTPS_PROXY` | No | Corporate proxy URL for outbound HTTPS |

## Documentation

- **[Developer Guide](docs/DEVELOPER_GUIDE.md)** — Platform setup (macOS/Windows), Artifactory, corporate proxy, packaging for non-dev users, troubleshooting
- **[Architecture](docs/ARCHITECTURE.md)** — System design, request flow, security architecture, corporate proxy coexistence, design decisions
- **[Problem Statement](docs/PROBLEM_STATEMENT.md)** — The IAM enforcement problem, root cause analysis, upstream fix status
- **[Contributing](CONTRIBUTING.md)** — How to contribute (keep it simple, keep it deletable)

## Project Structure

```
├── src/
│   ├── cli.ts              # Main entry: starts proxy + launches Claude Code
│   ├── proxy-server.ts     # Standalone proxy (no Claude spawn, for tests/CI)
│   ├── proxy.ts            # HTTP proxy: header injection + SigV4 signing
│   ├── config.ts           # Environment variable config loader
│   └── signer.ts           # SigV4 request signing
├── tests/
│   ├── proxy.test.ts       # Proxy behavior tests (CaptureServer + MockSigner)
│   └── helpers/
│       ├── capture-server.ts  # Mock HTTPS server standing in for Bedrock
│       └── mock-signer.ts     # Mock SigV4 signer for deterministic testing
├── docs/
│   ├── ARCHITECTURE.md     # System design + security review
│   ├── DEVELOPER_GUIDE.md  # Usage, operations, troubleshooting
│   └── PROBLEM_STATEMENT.md # The IAM problem + upstream fix links
├── infra/
│   ├── cfn-oidc.yaml       # One-time: GitHub OIDC provider + deploy role
│   ├── cfn-bedrock-test.yaml  # Guardrail + restricted test role
│   └── scripts/
│       ├── test-without-proxy.sh  # Proves denial without proxy
│       └── test-with-proxy.sh     # Proves success with proxy
├── scripts/
│   ├── run.sh              # One-click launcher (macOS / Linux)
│   └── run.ps1             # One-click launcher (Windows PowerShell)
├── .github/workflows/
│   ├── ci.yaml             # Build + unit tests on PRs and pushes
│   ├── deploy.yaml         # Deploy test infrastructure
│   ├── teardown.yaml       # Destroy test infrastructure
│   └── test.yaml           # Run integration tests
├── CLAUDE.md               # Agent context for Claude Code
├── CONTRIBUTING.md
├── .env.example
└── package.json
```

## License

MIT

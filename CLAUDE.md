# CLAUDE.md — Agent Context

## What This Project Is

A **temporary** local HTTP proxy that injects Bedrock guardrail headers into Claude Code requests and re-signs them with SigV4. It exists because Claude Code doesn't yet support native guardrail parameters, and enterprise IAM policies deny requests without them.

**This proxy will be deleted** once [anthropic-sdk-typescript PR #899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) merges and Claude Code ships with native guardrail support. Every decision should optimize for "easy to delete."

## Build / Test / Run

```bash
npm install          # install dependencies
npm run build        # compile TypeScript → dist/
npm test             # run all tests (17 tests, no AWS creds needed)
npm start            # start proxy + launch Claude Code (needs config env vars)
npm run proxy        # start proxy only (standalone mode, for testing/CI)
```

All tests must pass before committing. Tests use mock AWS services — no real credentials required.

## Architecture (30-second version)

```
Claude Code → HTTP → gremlins-proxy (127.0.0.1) → HTTPS + SigV4 → Bedrock
```

The proxy: buffers request body → strips old auth headers → injects guardrail headers → re-signs with SigV4 → forwards to Bedrock → streams response back.

Five source files, each with one job:

| File | Responsibility |
|------|---------------|
| `src/cli.ts` | Entry point: starts proxy, spawns `claude`, couples lifecycle |
| `src/proxy.ts` | HTTP server: header injection, body buffering, forwarding |
| `src/signer.ts` | SigV4 signing: fresh signer per request for credential refresh |
| `src/config.ts` | Env var loading and validation |
| `src/proxy-server.ts` | Standalone mode (proxy without spawning Claude) |

## Key Files

| Path | What It Is |
|------|-----------|
| `src/` | All proxy source code (TypeScript) |
| `tests/proxy.test.ts` | All unit tests |
| `tests/helpers/capture-server.ts` | Mock HTTPS server standing in for Bedrock |
| `tests/helpers/mock-signer.ts` | Mock SigV4 signer (records calls for assertion) |
| `docs/ARCHITECTURE.md` | Full system design, security review, ADR table |
| `docs/DEVELOPER_GUIDE.md` | Setup, Artifactory, corporate proxy, packaging |
| `docs/PROBLEM_STATEMENT.md` | The IAM problem and upstream fix status |
| `context/` | Internal research docs (gitignored, not committed) |
| `infra/` | CloudFormation + scripts for AWS integration tests |
| `scripts/run.sh` | One-click launcher for macOS/Linux |
| `scripts/run.ps1` | One-click launcher for Windows |

## Boundaries — What NOT to Do

- **Don't add runtime dependencies** without strong justification. Current set (`@aws-sdk/*`, `@smithy/*`, `https-proxy-agent`) is the minimum.
- **Don't add a linter, formatter, or complex build pipeline.** The codebase is 5 files. Match existing patterns.
- **Don't over-engineer.** No abstractions, no plugin systems, no configuration frameworks. This proxy gets deleted when the SDK fix ships.
- **Don't add features that only make sense long-term.** If a feature makes the proxy harder to delete, it probably shouldn't exist.
- **Don't bind to `0.0.0.0`.** Always `127.0.0.1`. This is a credential-signing proxy.
- **Don't expose config details in HTTP responses.** The `/health` endpoint returns `{"status": "ok"}` only.
- **Don't return detailed error messages to clients.** Log full errors server-side, return generic messages to the client (prevents leaking AWS account IDs, ARNs, internal URLs).
- **Don't commit credentials, `.env` files, or `.pem` files.** Check `.gitignore`.

## Testing Approach

Tests use **CaptureServer + MockSigner** — no AWS credentials, no network access.

- `CaptureServer`: Local HTTPS server with self-signed cert that records every request
- `MockSigner`: Replaces `signer.ts` via `vi.mock()`, records inputs, returns deterministic auth headers

The mock signer faithfully replicates real signer behavior: it passes through all input headers and overwrites only auth headers. This means if the proxy fails to strip an old header, it survives in the output and the test catches it.

**Test structure:**
- "Without Proxy" — proves the problem (no guardrail headers in direct requests)
- "With Proxy" — proves the fix (headers injected, auth re-signed)
- "Edge Cases" — health check, 413, 502, response streaming

## Configuration

The proxy reads these environment variables (validated in `config.ts`):

| Variable | Required | Notes |
|----------|----------|-------|
| `BEDROCK_GUARDRAIL_IDENTIFIER` | Yes | Guardrail ARN |
| `BEDROCK_GUARDRAIL_VERSION` | Yes | Version number |
| `AWS_REGION` | Yes | Also reads `AWS_DEFAULT_REGION` |
| `PROXY_PORT` | No | Default: `0` (OS-assigned) |
| `BEDROCK_TRACE` | No | `ENABLED` / `DISABLED` / `ENABLED_FULL` |
| `HTTPS_PROXY` | No | Corporate proxy URL. Also reads `https_proxy`. |

## Enterprise Context

This runs on enterprise laptops behind corporate proxies (Zscaler, Netskope). Key design points:
- `NO_PROXY` is set to prevent Claude Code from routing proxy traffic through the corporate proxy
- `https-proxy-agent` chains outbound Bedrock traffic through `HTTPS_PROXY`
- `NODE_EXTRA_CA_CERTS` handles TLS-inspecting proxies
- Enterprise proxy agents on `127.0.0.1` coexist correctly (see `docs/ARCHITECTURE.md`)

## Commit Style

```
fix: resolve credential refresh for SSO sessions
feat: add request timeout for outbound Bedrock calls
docs: update architecture with threat model
test: add edge case for chunked transfer-encoding
chore: bump @aws-sdk dependencies
```

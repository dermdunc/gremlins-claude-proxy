# Architecture

## Overview

gremlins-claude-proxy is a local HTTP proxy that sits between Claude Code and AWS Bedrock. It intercepts every outbound request, injects Bedrock guardrail headers, and re-signs the complete request with SigV4. This solves an enterprise IAM edge case where organizations enforce guardrails via IAM deny policies that reject requests missing guardrail parameters.

The proxy is a **temporary bridge** — it will be deprecated once [anthropic-sdk-typescript PR #899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) merges and Claude Code ships with native guardrail support.

## Request Flow

```
Claude Code (HTTP client)
  │
  │  HTTP POST /model/{modelId}/invoke
  │  (original SigV4 signature, no guardrail headers)
  │
  ▼
gremlins-claude-proxy (127.0.0.1, ephemeral port)
  │
  ├─ Buffer request body (required for SigV4 body hash)
  ├─ Strip original auth headers (Authorization, x-amz-date, x-amz-security-token, x-amz-content-sha256)
  ├─ Strip transfer-encoding (proxy sets explicit content-length)
  ├─ Inject X-Amzn-Bedrock-GuardrailIdentifier
  ├─ Inject X-Amzn-Bedrock-GuardrailVersion
  ├─ Inject X-Amzn-Bedrock-Trace (if configured)
  ├─ Re-sign entire request with SigV4 (fresh credentials from provider chain)
  │
  │  HTTPS POST /model/{modelId}/invoke
  │  (new SigV4 signature covering guardrail headers)
  │
  ▼
AWS Bedrock (bedrock-runtime.{region}.amazonaws.com)
  │
  ├─ API frontend populates bedrock:GuardrailIdentifier in IAM request context
  ├─ IAM evaluates — StringNotEquals condition finds matching value → Deny does NOT fire
  ├─ Bedrock processes request with guardrail applied
  │
  ▼
Response streams back through proxy → Claude Code
```

## Component Design

### `cli.ts` — Wrapper Entry Point

The main entry point when running `npm start`. Responsibilities:
- Loads configuration from environment variables via `config.ts`
- Starts the proxy server on an ephemeral port (port 0)
- Waits for the proxy health check to pass
- Spawns `claude` as a child process with `ANTHROPIC_BEDROCK_BASE_URL` pointing at the proxy
- Sets both `NO_PROXY` and `no_proxy` to include `localhost,127.0.0.1` (prevents Claude Code from routing proxy traffic through a corporate proxy)
- Couples process lifecycle: when Claude exits, the proxy shuts down; signals are forwarded

### `proxy.ts` — HTTP Proxy Core

The proxy server implementation. Responsibilities:
- Creates an `http.Server` listening on `127.0.0.1`
- `/health` endpoint returns `{"status": "ok"}` (no config details — minimizes recon surface)
- For all other requests: buffers body, strips auth headers, injects guardrail headers, delegates to signer, forwards via HTTPS
- Enforces a 20MB request body limit (matches Bedrock InvokeModel limit)
- Sets a 5-minute outbound request timeout (accommodates long model responses, prevents hung connections)
- Streams responses back via `pipe()` (SSE responses can be large/long-lived)
- Returns generic error messages to the client; logs full details server-side

### `signer.ts` — SigV4 Request Signing

Handles AWS request signing. Responsibilities:
- Creates a fresh `SignatureV4` instance per request (ensures credential refresh works for SSO/STS/assumed-role sessions)
- Uses `fromNodeProviderChain()` for credential resolution (supports env vars, SSO, instance profiles, etc.)
- Constructs an `HttpRequest` with the target URL, headers, and body
- Returns the signed headers including `Authorization`, `x-amz-date`, and `x-amz-content-sha256`

### `config.ts` — Configuration Loader

Reads and validates environment variables. Responsibilities:
- Requires `BEDROCK_GUARDRAIL_IDENTIFIER`, `BEDROCK_GUARDRAIL_VERSION`, and `AWS_REGION`
- Validates port range, trace enum values
- Constructs the Bedrock endpoint URL from the region
- Reports all validation errors at once (not one-at-a-time)

### `proxy-server.ts` — Standalone Entry Point

Alternative entry point for running the proxy without spawning Claude Code. Used by test scripts and CI where Claude isn't available. Same proxy, different lifecycle management.

## Header Injection

The proxy injects three headers on every proxied request:

| Header | Source | Purpose |
|--------|--------|---------|
| `X-Amzn-Bedrock-GuardrailIdentifier` | `BEDROCK_GUARDRAIL_IDENTIFIER` env var | Identifies which guardrail to apply; populates `bedrock:GuardrailIdentifier` IAM condition key |
| `X-Amzn-Bedrock-GuardrailVersion` | `BEDROCK_GUARDRAIL_VERSION` env var | Required companion to the identifier; specifies the immutable version |
| `X-Amzn-Bedrock-Trace` | `BEDROCK_TRACE` env var (optional) | Enables guardrail evaluation trace in response for debugging |

Headers use canonical casing per AWS documentation (`X-Amzn-Bedrock-GuardrailIdentifier`, not lowercase). While HTTP headers are case-insensitive and SigV4 lowercases during canonicalization, canonical casing provides defense-in-depth against potential AWS service quirks.

## SigV4 Re-Signing

The original request from Claude Code arrives with a valid SigV4 signature — but that signature doesn't cover the guardrail headers (they weren't present when Claude Code signed). The proxy must re-sign:

1. **Strip old auth headers** — `Authorization`, `x-amz-date`, `x-amz-security-token`, `x-amz-content-sha256`, `transfer-encoding`
2. **Add guardrail headers** — These become part of the new canonical request
3. **Hash the body** — SigV4 requires `x-amz-content-sha256` (this is why the body must be buffered)
4. **Sign** — Fresh `SignatureV4` with credentials from the provider chain
5. **Forward** — The new signature covers all headers including guardrail params

This is functionally identical to what the Anthropic SDK will do once [PR #899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) merges — inject headers before signing.

## Corporate Proxy Coexistence

Enterprise endpoints commonly run a local proxy agent on `127.0.0.1` (Zscaler, Netskope, Broadcom/Symantec Web Security). This means both the guardrail proxy and the enterprise proxy share the loopback address. This works correctly because the two proxies serve different roles on different ports, and the `NO_PROXY` isolation ensures no routing conflicts.

### Traffic Flow with Local Enterprise Proxy

```
Claude Code process
  │
  │  ANTHROPIC_BEDROCK_BASE_URL = http://127.0.0.1:{ephemeral}
  │  HTTPS_PROXY                = http://127.0.0.1:9000      (enterprise agent)
  │  NO_PROXY                   = localhost,127.0.0.1
  │
  ├─ Bedrock API requests
  │    → destination is 127.0.0.1 → matches NO_PROXY → direct connect
  │    → arrives at guardrail proxy (127.0.0.1:{ephemeral})             ✓
  │
  └─ Other HTTPS traffic (telemetry, update checks)
       → destination is external hostname → does NOT match NO_PROXY
       → routed through HTTPS_PROXY (127.0.0.1:9000)                   ✓

Guardrail proxy process
  │
  │  Uses https-proxy-agent explicitly — does NOT consult NO_PROXY
  │
  └─ Outbound to Bedrock
       → https-proxy-agent connects directly to HTTPS_PROXY URL
       → CONNECT tunnel through enterprise proxy → bedrock-runtime.{region}.amazonaws.com  ✓
```

### Why This Doesn't Conflict

| Concern | Resolution |
|---------|------------|
| Same loopback address | Different ports. Guardrail proxy uses ephemeral port (OS-assigned). Enterprise proxy uses its own fixed port (e.g. 9000, 9400, 8080). |
| `NO_PROXY` blocks enterprise proxy | `NO_PROXY` only affects Claude Code's HTTP client routing — it tells Claude Code "don't send requests **to** `127.0.0.1` through HTTPS_PROXY." It does not prevent connections **to** the enterprise proxy. Claude Code's non-Bedrock traffic (external hosts) still routes through HTTPS_PROXY. |
| `https-proxy-agent` and NO_PROXY | The guardrail proxy uses `https-proxy-agent` explicitly. This agent connects directly to the specified proxy URL regardless of `NO_PROXY` environment variables. The outbound leg always reaches the enterprise proxy. |
| Transparent interception | Some enterprise agents intercept all traffic transparently (not via HTTPS_PROXY). In this case, the guardrail proxy's outbound HTTPS connections are intercepted automatically. Set `NODE_EXTRA_CA_CERTS` to trust the enterprise CA if TLS inspection is enabled. |

### `NO_PROXY` Implementation Detail

The CLI wrapper (`cli.ts`) sets both `NO_PROXY` and `no_proxy` (some HTTP clients only check lowercase) in the child process environment. It appends to any existing value rather than replacing it:

```
Existing: NO_PROXY=internal.corp.com
Result:   NO_PROXY=internal.corp.com,localhost,127.0.0.1
```

This preserves any enterprise-specific NO_PROXY entries while ensuring the guardrail proxy is always reachable without routing through the corporate proxy.

## Security Architecture

### Threat Model

| Threat | Severity | Mitigation |
|--------|----------|------------|
| Local process sends requests through proxy | Medium | Requires local code execution (machine already compromised). Proxy binds to `127.0.0.1` only — not accessible from network. |
| Prompt/response content unencrypted on loopback | Low | `127.0.0.1` binding prevents remote observation. Standard for local dev proxies. |
| No authentication on the proxy | Low | Complexity vs. risk tradeoff for a temporary solution. Would require shared secret coordination with Claude Code. |
| Credential exposure | Low | Functionally equivalent to the SDK's own behavior — no additional exposure beyond what Claude Code already has. |
| Error messages leak AWS internals | Mitigated | Generic error messages returned to client; full details logged server-side only. |

### Security Decisions

- **`127.0.0.1` only** — Non-negotiable for a credential-signing proxy. Never `0.0.0.0`.
- **Minimal `/health` endpoint** — Returns `{"status": "ok"}` only. No config details, guardrail ARNs, or region info.
- **Generic error responses** — Error messages to the client say "Check proxy logs." Full `err.message` (which may contain account IDs, ARNs, internal URLs) is logged server-side only.
- **Auth header stripping** — All original auth headers are removed before re-signing. Prevents signature mismatches and ensures the proxy's credentials are used.
- **No proxy auth** — Accepted risk. Adding authentication would require coordinating a shared secret with Claude Code, adding config complexity disproportionate to risk for a temporary tool.

## Design Decisions (ADR Summary)

| ID | Decision | Rationale |
|----|----------|-----------|
| ADR-001 | Local proxy approach | Only viable option. `ANTHROPIC_CUSTOM_HEADERS` fails (raw headers don't trigger AWS API frontend parameter resolution pipeline). Hooks and MCP are the wrong architectural layer. |
| ADR-002 | Bind `127.0.0.1` | Loopback-only eliminates remote access. Non-negotiable for credential-signing proxy. |
| ADR-003 | Default to port 0 (OS-assigned) | Eliminates multi-instance collision on shared hosts. `PROXY_PORT` kept as optional override. |
| ADR-004 | Fresh signer per request | Ensures credential refresh works for SSO/STS/assumed-role sessions that can last hours. |
| ADR-005 | Buffer request body | Required for SigV4 body hash. No alternative. Request bodies (prompts) are small. |
| ADR-006 | Stream responses via `pipe()` | SSE responses can be large/long-lived. Buffering would break streaming and add latency. |
| ADR-007 | Generic error responses | Prevents leaking AWS account IDs, ARNs, and internal URLs through proxy error messages. |
| ADR-008 | 5-minute outbound timeout | Prevents hung connections. Accommodates long model responses. Returns 504 on timeout. |
| ADR-009 | 20MB request body limit | Matches Bedrock InvokeModel limit. Prevents memory exhaustion from malformed requests. |
| ADR-010 | Bridge, not permanent solution | SDK PR #899 is the proper fix. Proxy optimized for "easy to delete." |

Full ARB review with panel discussion is available in `context/arb-review.md` (internal, not committed).

## Known Limitations

- **Temporary solution** — This proxy exists only because Claude Code doesn't yet support native guardrail parameters. Once [SDK PR #899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) merges and Claude Code ships with the update, this proxy should be deleted.
- **Credential refresh** — The proxy creates a fresh signer per request using `fromNodeProviderChain()`. This should handle SSO/STS refresh, but long-running sessions may still encounter edge cases with expired credentials.
- **No proxy auth** — Any local process can use the proxy to make authenticated Bedrock calls. Accepted risk for a temporary dev tool.
- **Body buffering** — All request bodies are fully buffered before forwarding (required for SigV4). Not an issue for prompt-sized payloads, but the 20MB limit prevents abuse.
- **Single-region** — The proxy targets one Bedrock endpoint per invocation. Multi-region would require multiple proxy instances.

## Test Architecture

Tests use a **CaptureServer + MockSigner** approach that validates the proxy's behavior without requiring AWS credentials or network access.

### CaptureServer (`tests/helpers/capture-server.ts`)

A local HTTPS server with a self-signed certificate that stands in for Bedrock. It:
- Accepts any request and records the method, path, headers, and body
- Returns a mock Bedrock response
- Allows tests to inspect exactly what the proxy sent

### MockSigner (`tests/helpers/mock-signer.ts`)

A mock replacement for `signer.ts` that:
- Records every call (method, URL, headers, body) for assertion
- Returns deterministic mock auth headers (`MOCK` prefix)
- Allows tests to verify that the proxy stripped old auth headers before signing

### What the Tests Prove

| Test Group | What It Proves |
|------------|----------------|
| **Without Proxy** | Direct requests have no guardrail headers and retain original auth — demonstrating the problem |
| **With Proxy** | Guardrail headers are injected, old auth is stripped, requests are re-signed, body is preserved |
| **Edge Cases** | Health check works, oversized bodies are rejected (413), responses stream correctly, unreachable upstream returns 502 |

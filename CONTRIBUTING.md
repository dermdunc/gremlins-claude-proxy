# Contributing

## This is a temporary bridge

This proxy will be deprecated once [anthropic-sdk-typescript PR #899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) merges and Claude Code ships with native guardrail support. All contributions should keep the codebase **easy to delete** — no complex abstractions, no deep dependency trees, no features that outlive the proxy.

## Getting Started

```bash
git clone https://github.com/dermdunc/gremlins-claude-proxy.git
cd gremlins-claude-proxy
npm install
npm run build
npm test
```

## Development Workflow

1. Branch from `main`
2. Make your changes
3. Write or update tests
4. Run `npm test` — all tests must pass
5. Open a pull request

## Code Style

- TypeScript strict mode
- No linter configured (keep it simple — match existing patterns)
- Use canonical header casing for AWS headers (`X-Amzn-Bedrock-GuardrailIdentifier`)
- Prefer explicit types over inference for function signatures

## Commit Messages

Conventional-ish format:

```
fix: resolve credential refresh for SSO sessions
feat: add request timeout for outbound Bedrock calls
docs: update architecture with threat model
test: add edge case for chunked transfer-encoding
chore: bump @aws-sdk dependencies
```

Short subject line. Body for context when needed.

## Pull Requests

- Describe the problem your PR solves
- Link related issues
- Include test coverage for new behavior
- Keep changes focused — one concern per PR

## Testing Requirements

- All PRs must pass `npm test`
- Add tests for new behavior
- Mock external services — no AWS credentials required in tests
- Use the existing CaptureServer + MockSigner pattern (see [test architecture](docs/ARCHITECTURE.md#test-architecture))

## Security

- No credentials in code or commits
- No `0.0.0.0` binding — always `127.0.0.1`
- Sanitize error messages — log details server-side, return generic messages to clients
- Strip all auth headers before re-signing
- Don't expose configuration details in HTTP responses

## What NOT to Do

- **Don't over-engineer.** This proxy is temporary. A simple solution that works is better than an elegant one that's harder to delete.
- **Don't add features that outlive the proxy.** If a feature only makes sense in a world where this proxy exists long-term, it probably shouldn't be added.
- **Don't add runtime dependencies without justification.** Every dependency is a dependency someone has to audit and a thing that can break. The current set (`@aws-sdk/*`, `@smithy/*`, `https-proxy-agent`) is the minimum needed.
- **Don't add a linter, formatter, or complex build pipeline.** The codebase is small. Match existing patterns.

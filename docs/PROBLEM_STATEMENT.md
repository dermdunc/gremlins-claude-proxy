# Problem Statement

## Summary

Enterprise AWS accounts enforce Bedrock guardrail usage via IAM deny policies. Claude Code doesn't natively send guardrail parameters, so IAM denies every request with `AccessDeniedException` — **before the request ever reaches the Bedrock service**. The `ANTHROPIC_CUSTOM_HEADERS` workaround doesn't solve this because raw HTTP headers don't trigger the AWS API frontend's parameter resolution pipeline. This proxy is a temporary bridge until the Anthropic SDK ships native guardrail support.

## The IAM Enforcement Pattern

AWS provides a [standard pattern](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions-id.html) for enforcing guardrail usage on Bedrock model invocations:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowWithGuardrail",
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      "Resource": ["arn:aws:bedrock:us-east-1::foundation-model/*"],
      "Condition": {
        "StringEquals": {
          "bedrock:GuardrailIdentifier": "arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
        }
      }
    },
    {
      "Sid": "DenyWithoutGuardrail",
      "Effect": "Deny",
      "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      "Resource": ["arn:aws:bedrock:us-east-1::foundation-model/*"],
      "Condition": {
        "StringNotEquals": {
          "bedrock:GuardrailIdentifier": "arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1"
        }
      }
    }
  ]
}
```

The `DenyWithoutGuardrail` statement uses `StringNotEquals`. Per [IAM condition operator docs](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_condition_operators.html):

| Condition Operator | Key Present, Matches | Key Present, Wrong Value | **Key Absent** |
|---|---|---|---|
| `StringEquals` | TRUE | FALSE | FALSE |
| `StringNotEquals` | FALSE | TRUE | **TRUE** |

When the `bedrock:GuardrailIdentifier` key is **absent** from the request context, `StringNotEquals` evaluates to **TRUE**, firing the Deny. Any request without the correct guardrail identifier is denied.

## Root Cause

The `bedrock:GuardrailIdentifier` condition key (type ARN in the [Service Authorization Reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonbedrock.html)) is populated by the **AWS API frontend's parameter resolution pipeline** — not by reading raw HTTP headers directly.

When boto3 calls `invoke_model(guardrailIdentifier='...', guardrailVersion='...')`, the request passes through botocore's service model serialization. The API frontend recognizes this and runs its parameter resolution pipeline, which:

1. Parses the `guardrailIdentifier` parameter from the request
2. Resolves plain guardrail IDs to full ARNs (e.g. `abc123` → `arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1`)
3. Populates `bedrock:GuardrailIdentifier` in the IAM request context

When Claude Code sends requests without guardrail parameters, this pipeline has nothing to resolve — the condition key is absent from the IAM request context, and the deny fires.

```
Claude Code → HTTP Request (no guardrail params)
       → AWS API Frontend (nothing to resolve)
              → IAM Evaluation (key absent → StringNotEquals = TRUE → DENY)
                     → AccessDeniedException (never reaches Bedrock)
```

## Why `ANTHROPIC_CUSTOM_HEADERS` Doesn't Work

Claude Code supports a `ANTHROPIC_CUSTOM_HEADERS` environment variable for injecting arbitrary headers. This was the first attempted workaround:

```json
{
  "env": {
    "ANTHROPIC_CUSTOM_HEADERS": "X-Amzn-Bedrock-GuardrailIdentifier: your-guardrail-id\nX-Amzn-Bedrock-GuardrailVersion: 1"
  }
}
```

This fails for multiple reasons:

1. **Headers don't trigger the parameter resolution pipeline.** The `ANTHROPIC_CUSTOM_HEADERS` mechanism sets headers as `defaultHeaders` on the SDK client. These raw HTTP headers may not trigger the API frontend's parameter resolution pipeline in the same way that botocore-serialized parameters do. The condition key remains absent from the IAM request context.

2. **ARN values break the header parsing format.** The format is `"Header-Name: value"`, split by colon. ARN values contain multiple colons (`arn:aws:bedrock:us-east-1:123456789012:guardrail/abc123:1`), risking truncation. IAM does exact string matching — a mangled ARN triggers denial.

3. **No validation of required pairs.** `guardrailVersion` is required when `guardrailIdentifier` is set. Raw header injection has no such validation, leading to opaque Bedrock errors.

4. **No trace support.** The `X-Amzn-Bedrock-Trace` header needed for debugging guardrail evaluations isn't exposed through this mechanism.

## Upstream Fix

The proper fix is first-class guardrail support in the Anthropic SDK, with corresponding Claude Code integration:

- **Issue:** [anthropics/claude-code#23322](https://github.com/anthropics/claude-code/issues/23322) — Claude Code + IAM guardrail enforcement = AccessDeniedException
- **SDK PR:** [anthropics/anthropic-sdk-typescript#899](https://github.com/anthropics/anthropic-sdk-typescript/pull/899) — Adds `guardrailIdentifier`, `guardrailVersion`, and `trace` as first-class options on the `AnthropicBedrock` client with env var fallback
- **Settings PR:** [anthropics/claude-code#23364](https://github.com/anthropics/claude-code/pull/23364) — Example settings for the new env vars

The SDK PR adds guardrail parameters at the right point in the SDK lifecycle — after path rewriting but before SigV4 signing — identical to how boto3/botocore structures them. This ensures the API frontend's parameter resolution pipeline recognizes and processes them.

## This Proxy as a Bridge

Until the SDK PR merges and Claude Code ships a binary update with native guardrail support, this proxy is the only viable workaround. It:

- Intercepts requests from Claude Code
- Injects guardrail headers before SigV4 signing
- Re-signs the complete request so the guardrail parameters are covered by the signature
- Produces wire-format requests identical to what the SDK will generate natively

The proxy is designed to be **easy to delete**. When the upstream fix ships:

1. Stop using the proxy wrapper (`npm start` → just run `claude` directly)
2. Set the new env vars: `BEDROCK_GUARDRAIL_IDENTIFIER`, `BEDROCK_GUARDRAIL_VERSION`
3. Delete this repo

No code changes, no migration — just stop running the proxy and configure Claude Code directly.

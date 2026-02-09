import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import * as http from "node:http";
import * as https from "node:https";
import { createCaptureServer, type CaptureServer } from "./helpers/capture-server";
import type { Config } from "../src/config";

// Disable TLS verification for self-signed certs in tests
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

// Mock the signer module before importing proxy
vi.mock("../src/signer", () => import("./helpers/mock-signer"));

// Import proxy and mock signer after mock is set up
const { createProxy } = await import("../src/proxy");
const mockSigner = await import("./helpers/mock-signer");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TEST_BODY = JSON.stringify({
  anthropic_version: "bedrock-2023-05-31",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello" }],
});

const TEST_PATH = "/model/anthropic.claude-v2/invoke";

function makeConfig(
  captureUrl: string,
  overrides: Partial<Config> = {}
): Config {
  return {
    guardrailIdentifier: "gr-test-123",
    guardrailVersion: "1",
    awsRegion: "us-east-1",
    proxyPort: 0,
    bedrockEndpoint: captureUrl,
    ...overrides,
  };
}

/** Send a request through the proxy and wait for the response. */
function requestThroughProxy(
  proxyPort: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: proxyPort,
        path,
        method: options.method || "POST",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf-8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

/** Send a request directly to the capture server (bypassing proxy). */
function requestDirect(
  captureUrl: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, captureUrl);
    const req = https.request(
      url,
      {
        method: options.method || "POST",
        headers: options.headers,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString("utf-8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

/** Start a proxy on an ephemeral port, return port + cleanup function. */
async function startTestProxy(
  config: Config
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createProxy(config);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    port,
    close: () => new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res()))),
  };
}

// ---------------------------------------------------------------------------
// Test Suite
// ---------------------------------------------------------------------------

let capture: CaptureServer;

beforeAll(async () => {
  capture = await createCaptureServer();
});

afterAll(async () => {
  await capture.close();
});

// ---------------------------------------------------------------------------
// Group 1: Without Proxy — The Problem
// ---------------------------------------------------------------------------

describe("Without Proxy — The Problem", () => {
  beforeEach(() => {
    capture.requests.length = 0;
  });

  it("Direct request has no guardrail headers", async () => {
    await requestDirect(capture.url, TEST_PATH, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "AWS4-HMAC-SHA256 Credential=ORIGINAL/...",
      },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    const captured = capture.requests[0];
    expect(captured.headers["x-amzn-bedrock-guardrailidentifier"]).toBeUndefined();
    expect(captured.headers["x-amzn-bedrock-guardrailversion"]).toBeUndefined();
  });

  it("Direct request retains original Authorization header unchanged", async () => {
    const originalAuth = "AWS4-HMAC-SHA256 Credential=ORIGINAL/20240101/us-east-1/bedrock/aws4_request";
    await requestDirect(capture.url, TEST_PATH, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: originalAuth,
      },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].headers["authorization"]).toBe(originalAuth);
  });
});

// ---------------------------------------------------------------------------
// Group 2: With Proxy — The Fix
// ---------------------------------------------------------------------------

describe("With Proxy — The Fix", () => {
  let proxy: { port: number; close: () => Promise<void> };

  beforeAll(async () => {
    const config = makeConfig(capture.url, { bedrockTrace: "ENABLED" });
    proxy = await startTestProxy(config);
  });

  afterAll(async () => {
    await proxy.close();
  });

  beforeEach(() => {
    capture.requests.length = 0;
    mockSigner.calls.length = 0;
  });

  it("Proxy injects X-Amzn-Bedrock-GuardrailIdentifier header", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(
      capture.requests[0].headers["x-amzn-bedrock-guardrailidentifier"]
    ).toBe("gr-test-123");
  });

  it("Proxy injects X-Amzn-Bedrock-GuardrailVersion header", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(
      capture.requests[0].headers["x-amzn-bedrock-guardrailversion"]
    ).toBe("1");
  });

  it("Proxy injects X-Amzn-Bedrock-Trace header when configured", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].headers["x-amzn-bedrock-trace"]).toBe("ENABLED");
  });

  it("Proxy re-signs request with SigV4 (Authorization header is new)", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: {
        "content-type": "application/json",
        authorization: "AWS4-HMAC-SHA256 Credential=ORIGINAL/...",
      },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    const auth = capture.requests[0].headers["authorization"] as string;
    // Must come from mock signer, not the original
    expect(auth).toContain("MOCK");
    expect(auth).not.toContain("ORIGINAL");
  });

  it("Proxy strips old auth headers before passing to signer", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: {
        "content-type": "application/json",
        authorization: "AWS4-HMAC-SHA256 Credential=ORIGINAL/...",
        "x-amz-date": "20230101T000000Z",
        "x-amz-security-token": "old-token",
        "x-amz-content-sha256": "oldhash",
      },
      body: TEST_BODY,
    });

    // Assert on what the signer RECEIVED (its input), not just the output.
    // This is the real proof that the proxy stripped headers before signing.
    expect(mockSigner.calls).toHaveLength(1);
    const signerInput = mockSigner.calls[0].headers;
    expect(signerInput["authorization"]).toBeUndefined();
    expect(signerInput["x-amz-date"]).toBeUndefined();
    expect(signerInput["x-amz-security-token"]).toBeUndefined();
    expect(signerInput["x-amz-content-sha256"]).toBeUndefined();

    // Also verify the output at the capture server has only mock-signer values
    const h = capture.requests[0].headers;
    expect(h["authorization"]).toContain("MOCK");
    expect(h["x-amz-date"]).toBe("20240101T000000Z");
    expect(h["x-amz-content-sha256"]).toBe("mockhash");
    expect(h["x-amz-security-token"]).toBeUndefined();
  });

  it("Proxy preserves request body", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(JSON.parse(capture.requests[0].body)).toEqual(JSON.parse(TEST_BODY));
  });

  it("Proxy passes correct body to signer", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(mockSigner.calls).toHaveLength(1);
    expect(mockSigner.calls[0].body.toString("utf-8")).toBe(TEST_BODY);
  });

  it("Proxy preserves non-auth headers", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: {
        "content-type": "application/json",
        "x-custom-header": "custom-value",
      },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].headers["content-type"]).toBe("application/json");
    expect(capture.requests[0].headers["x-custom-header"]).toBe("custom-value");
  });

  it("Proxy forwards correct method and path", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].method).toBe("POST");
    expect(capture.requests[0].path).toBe(TEST_PATH);
  });

  it("Proxy passes correct method and URL to signer", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(mockSigner.calls).toHaveLength(1);
    expect(mockSigner.calls[0].method).toBe("POST");
    expect(mockSigner.calls[0].url.pathname).toBe(TEST_PATH);
  });
});

// ---------------------------------------------------------------------------
// Proxy without trace — separate config
// ---------------------------------------------------------------------------

describe("Proxy without trace config", () => {
  let proxy: { port: number; close: () => Promise<void> };

  beforeAll(async () => {
    const config = makeConfig(capture.url); // no bedrockTrace
    proxy = await startTestProxy(config);
  });

  afterAll(async () => {
    await proxy.close();
  });

  beforeEach(() => {
    capture.requests.length = 0;
  });

  it("Proxy omits X-Amzn-Bedrock-Trace header when not configured", async () => {
    await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].headers["x-amzn-bedrock-trace"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Group 3: Edge Cases
// ---------------------------------------------------------------------------

describe("Edge Cases", () => {
  let proxy: { port: number; close: () => Promise<void> };

  beforeAll(async () => {
    const config = makeConfig(capture.url);
    proxy = await startTestProxy(config);
  });

  afterAll(async () => {
    await proxy.close();
  });

  beforeEach(() => {
    capture.requests.length = 0;
  });

  it("Health check returns 200", async () => {
    const res = await requestThroughProxy(proxy.port, "/health", {
      method: "GET",
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
    // Health check should NOT forward to upstream
    expect(capture.requests).toHaveLength(0);
  });

  it("Oversized body returns 413", async () => {
    // Create a body slightly over 20MB
    const oversizedBody = "x".repeat(20 * 1024 * 1024 + 1);

    const res = await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: oversizedBody,
    });

    expect(res.status).toBe(413);
    expect(JSON.parse(res.body)).toEqual({ error: "Request body too large" });
  });

  it("Proxy streams response back to client", async () => {
    const res = await requestThroughProxy(proxy.port, TEST_PATH, {
      headers: { "content-type": "application/json" },
      body: TEST_BODY,
    });

    expect(res.status).toBe(200);
    const parsed = JSON.parse(res.body);
    expect(parsed.output.message.content[0].text).toBe("Hello from mock Bedrock");
    expect(parsed.stopReason).toBe("end_turn");
  });

  it("Proxy returns 502 when upstream is unreachable", async () => {
    // Point proxy at a port that is not listening
    const badConfig = makeConfig("https://127.0.0.1:1");
    const badProxy = await startTestProxy(badConfig);

    try {
      const res = await requestThroughProxy(badProxy.port, TEST_PATH, {
        headers: { "content-type": "application/json" },
        body: TEST_BODY,
      });

      expect(res.status).toBe(502);
      const parsed = JSON.parse(res.body);
      expect(parsed.error).toBeDefined();
    } finally {
      await badProxy.close();
    }
  });
});

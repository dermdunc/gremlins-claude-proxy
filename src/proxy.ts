import * as http from "node:http";
import * as https from "node:https";
import { HttpsProxyAgent } from "https-proxy-agent";
import type { Config } from "./config";
import { signRequest } from "./signer";

const STRIP_HEADERS = new Set([
  "host",
  "authorization",
  "x-amz-date",
  "x-amz-security-token",
  "x-amz-content-sha256",
  "transfer-encoding",
]);

const MAX_REQUEST_BODY_BYTES = 20 * 1024 * 1024; // 20MB — matches Bedrock InvokeModel limit
const OUTBOUND_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

export function createProxy(config: Config): http.Server {
  const agent = config.httpsProxy
    ? new HttpsProxyAgent(config.httpsProxy)
    : undefined;

  const server = http.createServer(async (req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    const startTime = Date.now();
    const method = req.method || "GET";
    const path = req.url || "/";

    try {
      // Buffer the request body with size limit
      const bodyChunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        totalBytes += buf.length;
        if (totalBytes > MAX_REQUEST_BODY_BYTES) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Request body too large" }));
          return;
        }
        bodyChunks.push(buf);
      }
      const body = Buffer.concat(bodyChunks);

      // Build target URL
      const targetUrl = new URL(path, config.bedrockEndpoint);

      // Copy headers, stripping auth-related ones
      const forwardHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (value && !STRIP_HEADERS.has(key.toLowerCase())) {
          forwardHeaders[key] = Array.isArray(value) ? value.join(", ") : value;
        }
      }

      // Inject guardrail headers (canonical casing per AWS docs)
      forwardHeaders["X-Amzn-Bedrock-GuardrailIdentifier"] =
        config.guardrailIdentifier;
      forwardHeaders["X-Amzn-Bedrock-GuardrailVersion"] =
        config.guardrailVersion;
      if (config.bedrockTrace) {
        forwardHeaders["X-Amzn-Bedrock-Trace"] = config.bedrockTrace;
      }

      // Set content-length for the body
      forwardHeaders["content-length"] = body.length.toString();

      // Sign the request for real Bedrock
      const signedHeaders = await signRequest(
        config,
        method,
        targetUrl,
        forwardHeaders,
        body
      );

      // Forward the request
      const proxyReq = https.request(
        targetUrl,
        {
          method,
          headers: signedHeaders,
          agent,
        },
        (proxyRes) => {
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
          console.log(
            `→ ${method} ${path} [guardrail] → ${proxyRes.statusCode} (${elapsed}s)`
          );

          // Stream the response back
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        }
      );

      // Outbound request timeout
      proxyReq.setTimeout(OUTBOUND_TIMEOUT_MS, () => {
        console.error(`✗ ${method} ${path} → TIMEOUT after ${OUTBOUND_TIMEOUT_MS / 1000}s`);
        proxyReq.destroy(new Error("Outbound request timed out"));
        if (!res.headersSent) {
          res.writeHead(504, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Gateway timeout" }));
        }
      });

      proxyReq.on("error", (err) => {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.error(`✗ ${method} ${path} → ERROR (${elapsed}s):`, err.message);
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json" });
        }
        res.end(JSON.stringify({ error: "Proxy encountered an error. Check proxy logs." }));
      });

      proxyReq.write(body);
      proxyReq.end();
    } catch (err: any) {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      console.error(`✗ ${method} ${path} → ERROR (${elapsed}s):`, err.message);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ error: "Internal proxy error. Check proxy logs." }));
    }
  });

  return server;
}

export interface ProxyResult {
  server: http.Server;
  port: number;
}

export function startProxy(config: Config): Promise<ProxyResult> {
  return new Promise((resolve, reject) => {
    const server = createProxy(config);

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        reject(new Error(
          `Port ${config.proxyPort} is already in use. ` +
          `A previous proxy instance may still be running. ` +
          `Kill it with: lsof -ti:${config.proxyPort} | xargs kill\n` +
          `Or use a different port: PROXY_PORT=8788 gremlins-claude-proxy`
        ));
      } else {
        reject(err);
      }
    });

    server.listen(config.proxyPort, "127.0.0.1", () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : config.proxyPort;
      console.log(`Guardrail proxy listening on http://127.0.0.1:${actualPort}`);
      console.log(`  Guardrail: ${config.guardrailIdentifier} (v${config.guardrailVersion})`);
      console.log(`  Region:    ${config.awsRegion}`);
      console.log(`  Target:    ${config.bedrockEndpoint}`);
      if (config.httpsProxy) {
        console.log(`  Corporate proxy: ${config.httpsProxy}`);
      }
      if (config.bedrockTrace) {
        console.log(`  Trace:     ${config.bedrockTrace}`);
      }
      resolve({ server, port: actualPort });
    });
  });
}

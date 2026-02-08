#!/usr/bin/env node

/**
 * Standalone proxy server — starts ONLY the proxy without spawning Claude.
 * Used by test scripts and CI where Claude isn't available.
 *
 * Usage:
 *   BEDROCK_GUARDRAIL_IDENTIFIER=... BEDROCK_GUARDRAIL_VERSION=... \
 *   AWS_REGION=us-east-1 PROXY_PORT=8787 node dist/proxy-server.js
 */

import { loadConfig } from "./config";
import { startProxy } from "./proxy";

async function main() {
  const config = loadConfig();
  const { port } = await startProxy(config);
  console.log(`Proxy running in standalone mode (pid ${process.pid}, port ${port})`);

  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(sig, () => {
      console.log(`\nReceived ${sig}, shutting down proxy...`);
      process.exit(0);
    });
  }
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});

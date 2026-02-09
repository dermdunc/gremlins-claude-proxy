#!/usr/bin/env node

import * as http from "node:http";
import { spawn } from "node:child_process";
import { loadConfig } from "./config";
import { startProxy } from "./proxy";

async function waitForHealth(port: number, maxAttempts = 30): Promise<void> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
          if (res.statusCode === 200) {
            res.resume();
            resolve();
          } else {
            reject(new Error(`Health check returned ${res.statusCode}`));
          }
        });
        req.on("error", reject);
        req.setTimeout(1000, () => {
          req.destroy();
          reject(new Error("timeout"));
        });
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("Proxy failed to start — health check timed out");
}

async function main() {
  const config = loadConfig();

  // Start the proxy server (port may be 0 = OS-assigned)
  const { server, port } = await startProxy(config);

  // Wait for health check on the actual assigned port
  await waitForHealth(port);
  console.log("Proxy is healthy, launching Claude Code...\n");

  // Build NO_PROXY entries — set both cases for compatibility
  const existingNoProxy = process.env.NO_PROXY || process.env.no_proxy || "";
  const noProxyEntries = existingNoProxy
    ? existingNoProxy.split(",").map((s) => s.trim())
    : [];
  if (!noProxyEntries.includes("localhost")) {
    noProxyEntries.push("localhost");
  }
  if (!noProxyEntries.includes("127.0.0.1")) {
    noProxyEntries.push("127.0.0.1");
  }
  const noProxyValue = noProxyEntries.join(",");

  const claudeEnv = {
    ...process.env,
    ANTHROPIC_BEDROCK_BASE_URL: `http://127.0.0.1:${port}`,
    NO_PROXY: noProxyValue,
    no_proxy: noProxyValue,
  };

  // Pass through CLI args to claude
  const claudeArgs = process.argv.slice(2);

  // Spawn claude with inherited stdio for full interactive terminal support
  const claude = spawn("claude", claudeArgs, {
    env: claudeEnv,
    stdio: "inherit",
  });

  // Cleanup function
  let cleaning = false;
  function cleanup(code: number) {
    if (cleaning) return;
    cleaning = true;
    server.close();
    process.exit(code);
  }

  // Forward signals to claude
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(sig, () => {
      claude.kill(sig);
    });
  }

  // On claude exit, stop proxy and exit with same code
  claude.on("exit", (code, signal) => {
    if (signal) {
      console.log(`\nClaude Code terminated by ${signal}`);
      cleanup(1);
    } else {
      cleanup(code ?? 0);
    }
  });

  claude.on("error", (err) => {
    console.error("Failed to start Claude Code:", err.message);
    console.error('Make sure "claude" is installed and on your PATH');
    cleanup(1);
  });
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});

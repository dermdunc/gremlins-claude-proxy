import { SignatureV4 } from "@smithy/signature-v4";
import { HttpRequest } from "@smithy/protocol-http";
import { Sha256 } from "@aws-crypto/sha256-js";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import type { Config } from "./config";

export async function signRequest(
  config: Config,
  method: string,
  url: URL,
  headers: Record<string, string>,
  body: Buffer
): Promise<Record<string, string>> {
  // Create a fresh signer per request to ensure credential refresh
  // works correctly for SSO, STS, and assumed-role sessions
  const signer = new SignatureV4({
    service: "bedrock",
    region: config.awsRegion,
    credentials: fromNodeProviderChain(),
    sha256: Sha256,
  });

  const request = new HttpRequest({
    method,
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port ? parseInt(url.port, 10) : undefined,
    path: url.pathname + url.search,
    headers: {
      ...headers,
      host: url.hostname,
    },
    body,
  });

  const signed = await signer.sign(request);
  return signed.headers as Record<string, string>;
}

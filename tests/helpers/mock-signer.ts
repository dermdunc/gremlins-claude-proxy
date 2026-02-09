import type { Config } from "../../src/config";

export interface SignerCall {
  config: Config;
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: Buffer;
}

/** Recorded calls — tests inspect this to verify what the proxy passed to the signer. */
export const calls: SignerCall[] = [];

/**
 * Mock signRequest that:
 * 1. Records its inputs (so tests can assert what the proxy passed in)
 * 2. Returns ONLY the auth headers it produces (does NOT spread input headers)
 *    This means if the proxy fails to strip an old header, it won't appear
 *    in the output — unless the proxy is also forwarding input headers alongside
 *    signed headers (which it does, since it uses signedHeaders as the full set).
 *
 * The real signer builds an HttpRequest from the input headers + host, signs it,
 * and returns signed.headers. The SDK's sign() replaces authorization, x-amz-date,
 * x-amz-content-sha256, and adds x-amz-security-token if using session creds.
 * It passes through all other input headers unchanged.
 *
 * To faithfully replicate this: pass through input headers, then overwrite only
 * the auth-related ones. This way, if the proxy fails to strip an old header,
 * it will survive in the output and reach the capture server.
 */
export async function signRequest(
  config: Config,
  method: string,
  url: URL,
  headers: Record<string, string>,
  body: Buffer
): Promise<Record<string, string>> {
  // Record the call for test assertions
  calls.push({ config, method, url, headers: { ...headers }, body });

  // Replicate real signer behavior: pass through all input headers,
  // then overwrite auth-related ones. This means un-stripped old headers
  // like x-amz-security-token will survive and be visible at the capture server.
  return {
    ...headers,
    authorization: "AWS4-HMAC-SHA256 Credential=MOCK/20240101/us-east-1/bedrock/aws4_request, SignedHeaders=host;x-amz-date, Signature=mocksignature",
    "x-amz-date": "20240101T000000Z",
    "x-amz-content-sha256": "mockhash",
    host: url.hostname,
  };
}

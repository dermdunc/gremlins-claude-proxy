export interface Config {
  guardrailIdentifier: string;
  guardrailVersion: string;
  bedrockTrace?: "ENABLED" | "DISABLED" | "ENABLED_FULL";
  awsRegion: string;
  proxyPort: number;
  httpsProxy?: string;
  bedrockEndpoint: string;
}

export function loadConfig(): Config {
  const guardrailIdentifier = process.env.BEDROCK_GUARDRAIL_IDENTIFIER;
  const guardrailVersion = process.env.BEDROCK_GUARDRAIL_VERSION;
  const awsRegion = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
  const proxyPort = parseInt(process.env.PROXY_PORT || "0", 10);
  const httpsProxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const bedrockTrace = process.env.BEDROCK_TRACE as Config["bedrockTrace"];

  const errors: string[] = [];

  if (!guardrailIdentifier) {
    errors.push("BEDROCK_GUARDRAIL_IDENTIFIER is required");
  }
  if (!guardrailVersion) {
    errors.push("BEDROCK_GUARDRAIL_VERSION is required");
  }
  if (!awsRegion) {
    errors.push("AWS_REGION (or AWS_DEFAULT_REGION) is required");
  }
  if (isNaN(proxyPort) || proxyPort < 0 || proxyPort > 65535) {
    errors.push("PROXY_PORT must be a valid port number (0-65535, 0 = OS-assigned)");
  }
  if (bedrockTrace && !["ENABLED", "DISABLED", "ENABLED_FULL"].includes(bedrockTrace)) {
    errors.push("BEDROCK_TRACE must be ENABLED, DISABLED, or ENABLED_FULL");
  }

  if (errors.length > 0) {
    console.error("Configuration errors:");
    errors.forEach((e) => console.error(`  - ${e}`));
    process.exit(1);
  }

  const bedrockEndpoint = `https://bedrock-runtime.${awsRegion}.amazonaws.com`;

  return {
    guardrailIdentifier: guardrailIdentifier!,
    guardrailVersion: guardrailVersion!,
    bedrockTrace: bedrockTrace || undefined,
    awsRegion: awsRegion!,
    proxyPort,
    httpsProxy,
    bedrockEndpoint,
  };
}

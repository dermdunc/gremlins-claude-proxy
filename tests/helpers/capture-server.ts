import * as https from "node:https";
import * as crypto from "node:crypto";

export interface CapturedRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface CaptureServer {
  url: string;
  port: number;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

/**
 * Creates a self-signed HTTPS server that captures all incoming requests.
 * Responds with a canned Bedrock-like JSON response.
 */
export async function createCaptureServer(): Promise<CaptureServer> {
  const requests: CapturedRequest[] = [];

  // Generate self-signed cert using Node's crypto
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

  // Create a self-signed certificate
  const certPem = generateSelfSignedCertPem(privateKey);

  const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    const bodyChunks: Buffer[] = [];
    req.on("data", (chunk) => bodyChunks.push(chunk));
    req.on("end", () => {
      requests.push({
        method: req.method || "GET",
        path: req.url || "/",
        headers: req.headers,
        body: Buffer.concat(bodyChunks).toString("utf-8"),
      });

      // Respond with a canned Bedrock-like response
      const responseBody = JSON.stringify({
        output: { message: { content: [{ text: "Hello from mock Bedrock" }] } },
        stopReason: "end_turn",
      });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(responseBody).toString(),
      });
      res.end(responseBody);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `https://127.0.0.1:${port}`,
        port,
        requests,
        close: () =>
          new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

/**
 * Generate a self-signed X.509 certificate PEM using Node's crypto module.
 * This creates a minimal DER-encoded certificate and wraps it in PEM.
 */
function generateSelfSignedCertPem(privateKey: crypto.KeyObject): string {
  // For Node 18+ we can use the crypto.X509Certificate class to parse,
  // but not to create. We need to build the ASN.1 manually or use a shortcut.
  //
  // Shortcut: use `crypto.createSign` to self-sign a minimal cert structure.

  const publicKey = crypto.createPublicKey(privateKey);
  const pubDer = publicKey.export({ type: "spki", format: "der" });

  // Build a minimal self-signed X.509 v3 certificate in DER format
  const serialNumber = crypto.randomBytes(8);
  // Validity: now - 1 day to now + 1 year
  const notBefore = new Date(Date.now() - 86400_000);
  const notAfter = new Date(Date.now() + 365 * 86400_000);

  const issuer = derSequence([
    derSet([
      derSequence([
        derOID("2.5.4.3"), // CN
        derUTF8String("localhost"),
      ]),
    ]),
  ]);

  const validity = derSequence([derUTCTime(notBefore), derUTCTime(notAfter)]);

  const tbsCertificate = derSequence([
    derContextConstructed(0, derInteger(2)), // version v3
    derInteger(serialNumber),
    derSequence([derOID("1.2.840.113549.1.1.11"), derNull()]), // sha256WithRSAEncryption
    issuer,
    validity,
    issuer, // subject = issuer (self-signed)
    Buffer.from(pubDer), // subjectPublicKeyInfo
    // v3 extensions: Subject Alternative Name = localhost, 127.0.0.1
    derContextConstructed(
      3,
      derSequence([
        derSequence([
          derOID("2.5.29.17"), // subjectAltName
          derOctetString(
            derSequence([
              derContextPrimitive(2, Buffer.from("localhost")), // dNSName
              derContextPrimitive(7, Buffer.from([127, 0, 0, 1])), // iPAddress
            ])
          ),
        ]),
      ])
    ),
  ]);

  // Sign the TBS certificate
  const signer = crypto.createSign("SHA256");
  signer.update(tbsCertificate);
  const signature = signer.sign(privateKey);

  const certificate = derSequence([
    tbsCertificate,
    derSequence([derOID("1.2.840.113549.1.1.11"), derNull()]),
    derBitString(signature),
  ]);

  const b64 = certificate.toString("base64");
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

// ASN.1 DER encoding helpers
function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  if (length < 0x100) return Buffer.from([0x81, length]);
  return Buffer.from([0x82, (length >> 8) & 0xff, length & 0xff]);
}

function derWrap(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(items: Buffer[]): Buffer {
  return derWrap(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derWrap(0x31, Buffer.concat(items));
}

function derInteger(value: number | Buffer): Buffer {
  let buf: Buffer;
  if (typeof value === "number") {
    buf = Buffer.alloc(1);
    buf.writeUInt8(value);
  } else {
    // Ensure positive integer (prepend 0x00 if high bit set)
    buf = value[0] & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value;
  }
  return derWrap(0x02, buf);
}

function derBitString(content: Buffer): Buffer {
  // Prepend unused-bits byte (0)
  return derWrap(0x03, Buffer.concat([Buffer.from([0]), content]));
}

function derOctetString(content: Buffer): Buffer {
  return derWrap(0x04, content);
}

function derNull(): Buffer {
  return Buffer.from([0x05, 0x00]);
}

function derOID(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const bytes: number[] = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val < 128) {
      bytes.push(val);
    } else {
      const encoded: number[] = [];
      encoded.push(val & 0x7f);
      val >>= 7;
      while (val > 0) {
        encoded.push((val & 0x7f) | 0x80);
        val >>= 7;
      }
      encoded.reverse();
      bytes.push(...encoded);
    }
  }
  return derWrap(0x06, Buffer.from(bytes));
}

function derUTF8String(str: string): Buffer {
  return derWrap(0x0c, Buffer.from(str, "utf-8"));
}

function derUTCTime(date: Date): Buffer {
  const s =
    String(date.getUTCFullYear()).slice(-2) +
    String(date.getUTCMonth() + 1).padStart(2, "0") +
    String(date.getUTCDate()).padStart(2, "0") +
    String(date.getUTCHours()).padStart(2, "0") +
    String(date.getUTCMinutes()).padStart(2, "0") +
    String(date.getUTCSeconds()).padStart(2, "0") +
    "Z";
  return derWrap(0x17, Buffer.from(s, "ascii"));
}

function derContextConstructed(tag: number, content: Buffer): Buffer {
  return derWrap(0xa0 | tag, content);
}

function derContextPrimitive(tag: number, content: Buffer): Buffer {
  return derWrap(0x80 | tag, content);
}

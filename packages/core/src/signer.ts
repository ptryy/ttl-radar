// Loads the signing key. The secret stays inside this closure: it is never
// returned, printed, logged or written. Callers get a public key, a sign
// function and a redact function for error text.
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { Keypair, type FeeBumpTransaction, type Transaction } from "@stellar/stellar-sdk";

export const SECRET_ENV_VAR = "TTL_RADAR_SECRET";

export interface LoadSignerInput {
  env?: Record<string, string | undefined>;
  secretFile?: string;
  /** Platform name, for the file permission check. Defaults to process.platform. */
  platform?: string;
}

export interface Signer {
  publicKey: string;
  source: "env" | "file";
  sign(tx: Transaction | FeeBumpTransaction): void;
  /** Replaces the secret with [redacted] in any text before it is shown. */
  redact(text: string): string;
}

export class SignerError extends Error {
  override name = "SignerError";
}

// A key file may hold the bare secret or one NAME=value line.
function secretFromFileText(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  if (lines.length !== 1) {
    throw new SignerError("the secret file must hold exactly one secret key");
  }
  const line = lines[0] as string;
  const eq = line.indexOf("=");
  return (eq >= 0 ? line.slice(eq + 1) : line).trim().replace(/^["']|["']$/g, "");
}

function readSecretFile(path: string, platform: string): string {
  // One open file handle for both the permission check and the read, so the
  // file cannot be swapped between the two.
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    throw new SignerError(`cannot read the secret file at ${path}`);
  }
  try {
    const mode = fstatSync(fd).mode;
    // Other users on the machine must not be able to read the key.
    if (platform !== "win32" && (mode & 0o077) !== 0) {
      throw new SignerError(
        `the secret file ${path} can be read by other users. Run: chmod 600 ${path}`,
      );
    }
    return secretFromFileText(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

export function loadSigner(input: LoadSignerInput = {}): Signer {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  let secret: string;
  let source: Signer["source"];
  if (input.secretFile) {
    secret = readSecretFile(input.secretFile, platform);
    source = "file";
  } else if (env[SECRET_ENV_VAR]) {
    secret = (env[SECRET_ENV_VAR] as string).trim();
    source = "env";
    // Child processes must not inherit the key.
    if (env === process.env) delete process.env[SECRET_ENV_VAR];
  } else {
    throw new SignerError(`no signing key: set ${SECRET_ENV_VAR} or pass --secret-file`);
  }

  let keypair: Keypair;
  try {
    keypair = Keypair.fromSecret(secret);
  } catch {
    // The SDK error could echo the input, so it is not passed on.
    throw new SignerError("the signing key is not a valid Stellar secret key");
  }

  return {
    publicKey: keypair.publicKey(),
    source,
    sign(tx) {
      tx.sign(keypair);
    },
    redact(text) {
      return secret ? text.split(secret).join("[redacted]") : text;
    },
  };
}

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { afterAll, describe, expect, it } from "vitest";
import { SECRET_ENV_VAR, SignerError, loadSigner } from "../src/signer.js";

const kp = Keypair.random();
const secret = kp.secret();

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempFile(content: string, mode: number): string {
  const dir = mkdtempSync(join(tmpdir(), "ttl-radar-signer-"));
  dirs.push(dir);
  const path = join(dir, "key.env");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

function sampleTx() {
  return new TransactionBuilder(new Account(kp.publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(30)
    .build();
}

describe("signer", () => {
  it("SG-01 signs with the key from TTL_RADAR_SECRET", () => {
    const signer = loadSigner({ env: { [SECRET_ENV_VAR]: secret } });
    expect(signer.publicKey).toBe(kp.publicKey());
    expect(signer.source).toBe("env");
    const tx = sampleTx();
    signer.sign(tx);
    expect(tx.signatures).toHaveLength(1);
    expect(kp.verify(tx.hash(), tx.signatures[0]!.signature())).toBe(true);
  });

  it("SG-01 reads a bare secret or a NAME=value line from --secret-file", () => {
    for (const content of [`${secret}\n`, `# testnet key\n${SECRET_ENV_VAR}=${secret}\n`]) {
      const signer = loadSigner({ env: {}, secretFile: tempFile(content, 0o600) });
      expect(signer.publicKey).toBe(kp.publicKey());
      expect(signer.source).toBe("file");
    }
  });

  it("SG-01 prefers --secret-file over the environment", () => {
    const other = Keypair.random();
    const signer = loadSigner({
      env: { [SECRET_ENV_VAR]: other.secret() },
      secretFile: tempFile(secret, 0o600),
    });
    expect(signer.publicKey).toBe(kp.publicKey());
  });

  it("SG-02 (signer part) never exposes the secret through the signer object or its errors", () => {
    const signer = loadSigner({ env: { [SECRET_ENV_VAR]: secret } });
    expect(JSON.stringify(signer)).not.toContain(secret);
    expect(Object.values(signer).join(" ")).not.toContain(secret);
    expect(signer.redact(`boom ${secret} boom`)).toBe("boom [redacted] boom");

    // Change the last character to a different one, so the key is always invalid.
    const bad = `${secret.slice(0, -1)}${secret.endsWith("A") ? "B" : "A"}`;
    let message = "";
    try {
      loadSigner({ env: { [SECRET_ENV_VAR]: bad } });
    } catch (e) {
      message = String((e as Error).message) + String((e as Error).stack);
    }
    expect(message).toContain("not a valid Stellar secret key");
    expect(message).not.toContain(bad);
  });

  it("SG-02 a missing key gives a hint, not a value", () => {
    expect(() => loadSigner({ env: {} })).toThrow(/TTL_RADAR_SECRET or pass --secret-file/);
  });

  it("SG-03 refuses a secret file other users can read", () => {
    const path = tempFile(secret, 0o644);
    expect(() => loadSigner({ env: {}, secretFile: path, platform: "linux" })).toThrow(SignerError);
    expect(() => loadSigner({ env: {}, secretFile: path, platform: "linux" })).toThrow(/chmod 600/);
  });

  it("SG-03 refuses group readable files and skips the check on Windows", () => {
    const path = tempFile(secret, 0o640);
    expect(() => loadSigner({ env: {}, secretFile: path, platform: "darwin" })).toThrow(/chmod 600/);
    expect(loadSigner({ env: {}, secretFile: path, platform: "win32" }).publicKey).toBe(kp.publicKey());
  });

  it("SG-03 removes the key from the process environment after loading it", () => {
    process.env.TTL_RADAR_SECRET = secret;
    loadSigner();
    expect(process.env.TTL_RADAR_SECRET).toBeUndefined();
  });

  it("SG-03 refuses a file with more than one key", () => {
    const path = tempFile(`${secret}\n${Keypair.random().secret()}\n`, 0o600);
    expect(() => loadSigner({ env: {}, secretFile: path })).toThrow(/exactly one/);
  });
});

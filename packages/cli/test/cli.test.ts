import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, Transaction, Networks } from "@stellar/stellar-sdk";
import { keyToBase64, validatePlan, type RpcLike } from "@ttl-radar/core";
import { beforeEach, describe, expect, it } from "vitest";
import { createChain, type Chain } from "../../core/test/helpers/chain-rpc.js";
import { runCli } from "../src/program.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ttl-radar-cli-"));
});

interface Run {
  code: number;
  out: string;
  err: string;
}

async function cli(args: string[], chain: Chain, env: Record<string, string | undefined> = {}, rpcOverride?: RpcLike): Promise<Run> {
  let out = "";
  let err = "";
  const code = await runCli(args, {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
    env,
    createRpc: () => rpcOverride ?? chain.rpc,
    now: () => new Date("2026-11-04T00:00:00.000Z"),
  });
  return { code, out, err };
}

function keyFile(chain: Chain): string {
  const path = join(dir, "keys.json");
  writeFileSync(path, JSON.stringify({ persistent: chain.dataKeys.map((k) => ({ ledgerKey: keyToBase64(k) })) }));
  return path;
}

function secretFile(secret: string, mode: number): string {
  const path = join(dir, "secret.txt");
  writeFileSync(path, `${secret}\n`);
  chmodSync(path, mode);
  return path;
}

describe("plan command", () => {
  it("CL-01 prints the transaction count, the entries and fee of each transaction, and the total", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const r = await cli(["plan", chain.contractId, "--network", "testnet", "--keys", keyFile(chain)], chain);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Transactions: 3 (the fewest possible)");
    const rows = r.out.split("\n").filter((l) => /^\d+\s+\d+\s+\d+\.\d{7}\s+\d+\.\d{7}$/.test(l.trim()));
    expect(rows).toHaveLength(3);
    expect(rows.map((l) => l.trim().split(/\s+/)[1])).toEqual(["200", "200", "51"]);
    expect(r.out).toMatch(/Total fee: \d+\.\d{7} XLM\. Nothing was signed or sent\./);
    expect(chain.sent).toHaveLength(0);
  });

  it("CL-01 lists the keys of each transaction with --show-keys, and says so when nothing is archived", async () => {
    const chain = createChain({ archivedKeys: 3 });
    const shown = await cli(["plan", chain.contractId, "--network", "testnet", "--keys", keyFile(chain), "--show-keys"], chain);
    expect(shown.out).toContain("Keys of transaction 1:");
    expect(shown.out).toContain(keyToBase64(chain.dataKeys[0]!));

    const empty = createChain({ archivedKeys: 0 });
    for (const e of empty.fake.entries.values()) if (e.liveUntil === 0) e.liveUntil = 9_999_999;
    const r = await cli(["plan", empty.contractId, "--network", "testnet"], empty);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nothing is archived. No restore transaction is needed.");
  });

  it("CL-02 --json writes a plan that restore accepts", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const planPath = join(dir, "plan.json");
    const planned = await cli(["plan", chain.contractId, "--network", "testnet", "--keys", keyFile(chain), "--json", planPath], chain);
    expect(planned.code).toBe(0);
    const plan = validatePlan(JSON.parse(readFileSync(planPath, "utf8")));
    expect(plan.summary.transactions).toBe(3);

    const secret = Keypair.random().secret();
    const restored = await cli(["restore", planPath], chain, { TTL_RADAR_SECRET: secret });
    expect(restored.code).toBe(0);
    expect(restored.out).toContain("Done: 3 transactions sent");
    expect(chain.sent).toHaveLength(3);
    for (const s of chain.sent) expect(restored.out).toContain(s.hash);
  });

  it("EX-03 tells the user to pass a key file when StellarExpert is down", async () => {
    const chain = createChain({ archivedKeys: 1 });
    let err = "";
    const code = await runCli(["plan", chain.contractId, "--network", "testnet", "--from-explorer"], {
      stdout: () => {},
      stderr: (t) => {
        err += t;
      },
      env: {},
      createRpc: () => chain.rpc,
      fetchImpl: (async () => {
        throw new Error("connection refused");
      }) as unknown as typeof fetch,
    });
    expect(code).toBe(1);
    expect(err).toContain("--keys keys.json");
    expect(chain.calls).toEqual([]);
  });

  it("refuses two key sources, an unknown network and a plain http RPC URL to a remote host", async () => {
    const chain = createChain({ archivedKeys: 1 });
    const both = await cli(["plan", chain.contractId, "--network", "testnet", "--keys", keyFile(chain), "--from-explorer"], chain);
    expect(both).toMatchObject({ code: 1 });
    expect(both.err).toContain("choose one key source");
    const net = await cli(["plan", chain.contractId, "--network", "devnet"], chain);
    expect(net.code).toBe(1);
    const http = await cli(["plan", chain.contractId, "--network", "testnet", "--rpc-url", "http://rpc.example.org"], chain);
    expect(http.code).toBe(1);
    expect(http.err).toContain("https");
    const missing = await cli(["plan", chain.contractId], chain);
    expect(missing.code).not.toBe(0);
  });
});

describe("restore command", () => {
  async function planFile(chain: Chain): Promise<string> {
    const path = join(dir, "plan.json");
    await cli(["plan", chain.contractId, "--network", "testnet", "--keys", keyFile(chain), "--json", path], chain);
    return path;
  }

  it("RS-03 stops at the fee ceiling with exit code 2 and the next run continues", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const path = await planFile(chain);
    const plan = validatePlan(JSON.parse(readFileSync(path, "utf8")));
    const env = { TTL_RADAR_SECRET: Keypair.random().secret() };
    // 0.0007 XLM is 7,000 stroops: room for the first transaction, not for the second.
    const [one, two] = [BigInt(plan.transactions[0]!.totalFee), BigInt(plan.transactions[1]!.totalFee)];
    expect(one).toBeLessThan(7000n);
    expect(one + two).toBeGreaterThan(7000n);
    const first = await cli(["restore", path, "--max-total-fee", "0.0007"], chain, env);
    expect(first.code).toBe(2);
    expect(first.out).toContain("Stopped before transaction 2");
    expect(first.out).toContain("Run the same command with a higher --max-total-fee to continue.");
    expect(chain.sent).toHaveLength(1);

    const second = await cli(["restore", path], chain, { TTL_RADAR_SECRET: Keypair.random().secret() });
    expect(second.code).toBe(0);
    expect(second.out).toContain("Tx 1: every entry is already live, skipped");
    expect(chain.sent).toHaveLength(3);
  });

  it("RS-05 a run on a restored plan sends nothing and exits 0", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const env = () => ({ TTL_RADAR_SECRET: Keypair.random().secret() });
    await cli(["restore", path], chain, env());
    const again = await cli(["restore", path], chain, env());
    expect(again.code).toBe(0);
    expect(again.out).toContain("Done: 0 transactions sent");
    expect(chain.sent).toHaveLength(1);
  });

  it("RS-06 exits 1 and says to run the same command again when a transaction fails", async () => {
    const chain = createChain({ archivedKeys: 450, failTransaction: 1 });
    const path = await planFile(chain);
    const r = await cli(["restore", path], chain, { TTL_RADAR_SECRET: Keypair.random().secret() });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Transaction 1 failed");
    expect(r.out).toContain("Run the same command again to continue.");
  });

  it("RS-07 --unsigned writes unsigned XDR with order and sequence, with no key", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const path = await planFile(chain);
    const source = Keypair.random().publicKey();
    const outPath = join(dir, "unsigned.json");
    const r = await cli(["restore", path, "--unsigned", "--source", source, "--out", outPath], chain, {});
    expect(r.code).toBe(0);
    expect(chain.sent).toHaveLength(0);
    const file = JSON.parse(readFileSync(outPath, "utf8")) as { source: string; transactions: Array<{ index: number; sequence: string; xdr: string }> };
    expect(file.source).toBe(source);
    expect(file.transactions.map((t) => [t.index, t.sequence])).toEqual([[1, "101"], [2, "102"], [3, "103"]]);
    for (const t of file.transactions) expect(new Transaction(t.xdr, Networks.TESTNET).signatures).toHaveLength(0);
  });

  it("RS-07 --unsigned without a source, or together with a key file, is refused", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const noSource = await cli(["restore", path, "--unsigned"], chain);
    expect(noSource.code).toBe(1);
    expect(noSource.err).toContain("--source");
    const both = await cli(["restore", path, "--unsigned", "--source", Keypair.random().publicKey(), "--secret-file", "x"], chain);
    expect(both.code).toBe(1);
  });

  it("RS-08 refuses an edited plan file and a file that is not a plan", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const edited = JSON.parse(readFileSync(path, "utf8")) as { network: string };
    edited.network = "devnet";
    writeFileSync(path, JSON.stringify(edited));
    const env = { TTL_RADAR_SECRET: Keypair.random().secret() };
    const bad = await cli(["restore", path], chain, env);
    expect(bad.code).toBe(1);
    writeFileSync(path, "not json");
    const notJson = await cli(["restore", path], chain, env);
    expect(notJson.code).toBe(1);
    expect(notJson.err).toContain("not valid JSON");
    expect(chain.sent).toHaveLength(0);
  });

  it("SG-01 signs with the key from --secret-file", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const kp = Keypair.random();
    const r = await cli(["restore", path, "--secret-file", secretFile(kp.secret(), 0o600)], chain, {});
    expect(r.code).toBe(0);
    expect(chain.sent[0]?.source).toBe(kp.publicKey());
    expect(chain.sent[0]?.signedBy?.[0]).toBe(kp.signatureHint().toString("hex"));
  });

  it("SG-03 refuses a secret file that other users can read and sends nothing", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const secret = Keypair.random().secret();
    const r = await cli(["restore", path, "--secret-file", secretFile(secret, 0o644)], chain, {});
    expect(r.code).toBe(1);
    expect(r.err).toContain("chmod 600");
    expect(r.err + r.out).not.toContain(secret);
    expect(chain.sent).toHaveLength(0);
  });

  it("SG-02 no output, error or file holds the secret, even when the RPC error repeats it", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const path = await planFile(chain);
    const secret = Keypair.random().secret();
    const leaky = {
      ...chain.rpc,
      sendTransaction: async () => {
        throw new Error(`upstream said: bad request for ${secret}`);
      },
    } as RpcLike;
    const r = await cli(["restore", path], chain, { TTL_RADAR_SECRET: secret }, leaky);
    expect(r.code).toBe(1);
    expect(r.err).toContain("[redacted]");
    const unsignedOut = join(dir, "u.json");
    const ok = await cli(["restore", path, "--unsigned", "--source", Keypair.random().publicKey(), "--out", unsignedOut], chain, { TTL_RADAR_SECRET: secret });
    for (const text of [r.out, r.err, ok.out, ok.err, readFileSync(unsignedOut, "utf8"), readFileSync(path, "utf8")]) {
      expect(text).not.toContain(secret);
    }
  });

  it("SG-02 a wrong secret key is reported without echoing what was given", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const r = await cli(["restore", path], chain, { TTL_RADAR_SECRET: "SNOTAKEYNOTAKEY" });
    expect(r.code).toBe(1);
    expect(r.err).toContain("not a valid Stellar secret key");
    expect(r.err).not.toContain("SNOTAKEYNOTAKEY");
  });

  it("refuses a bad --max-total-fee without echoing the value", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const path = await planFile(chain);
    const r = await cli(["restore", path, "--max-total-fee", "1e3"], chain, { TTL_RADAR_SECRET: Keypair.random().secret() });
    expect(r.code).toBe(1);
    expect(r.err).not.toContain("1e3");
    expect(chain.sent).toHaveLength(0);
  });
});

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { keyToBase64, type RpcLike } from "@ttl-radar/core";
import { beforeEach, describe, expect, it } from "vitest";
import { createChain, type Chain } from "../../core/test/helpers/chain-rpc.js";
import { runCli } from "../src/program.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ttl-radar-cli-hard-"));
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

async function planFile(chain: Chain, network = "testnet"): Promise<string> {
  const path = join(dir, `plan-${network}.json`);
  const r = await cli(["plan", chain.contractId, "--network", network, "--keys", keyFile(chain), "--json", path], chain);
  expect(r.code).toBe(0);
  return path;
}

describe("a secret key typed into the wrong place is never printed", () => {
  it("SG-02 none of the argument slots echoes a key", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const plan = await planFile(chain);
    const env = { TTL_RADAR_SECRET: Keypair.random().secret() };
    const key = Keypair.random().secret();
    const keyPath = join(dir, key, "x.json");
    const cases: string[][] = [
      ["restore", plan, "--secret-file", key],
      ["restore", plan, `--secret-file=${key}`],
      ["restore", key],
      ["restore", plan, `--secret=${key}`],
      ["restore", plan, `--key=${key}`],
      ["restore", plan, "--network", key],
      ["restore", plan, "--rpc-url", key],
      ["restore", plan, "--inclusion-fee", key],
      ["restore", plan, "--tx-timeout", key],
      ["restore", plan, "--max-total-fee", key],
      ["restore", plan, "--unsigned", "--source", key],
      ["restore", plan, "--unsigned", "--source", Keypair.random().publicKey(), "--out", keyPath],
      ["plan", key, "--network", "testnet"],
      ["plan", chain.contractId, "--network", key],
      ["plan", chain.contractId, "--network", "testnet", "--rpc-url", key],
      ["plan", chain.contractId, "--network", "testnet", "--inclusion-fee", key],
      ["plan", chain.contractId, "--network", "testnet", "--keys", key],
      ["plan", chain.contractId, "--network", "testnet", "--keys", keyFile(chain), "--json", keyPath],
    ];
    for (const args of cases) {
      const r = await cli(args, chain, env);
      expect(r.err + r.out, args.join(" ").replace(key, "<key>")).not.toContain(key);
    }
  });

  it("SG-02 a key inside the text of an RPC error is masked even when it is not the signing key", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFile(chain);
    const other = Keypair.random().secret();
    const leaky = {
      ...chain.rpc,
      sendTransaction: async () => {
        throw new Error(`upstream echoed ${other}`);
      },
    } as RpcLike;
    const r = await cli(["restore", plan], chain, { TTL_RADAR_SECRET: Keypair.random().secret() }, leaky);
    expect(r.code).toBe(1);
    expect(r.err + r.out).not.toContain(other);
    expect(r.err + r.out).toContain("[redacted]");
  });

  it("SG-02 control characters from the RPC cannot rewrite the terminal", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFile(chain);
    const hostile = {
      ...chain.rpc,
      sendTransaction: async () => {
        throw new Error("\u001b]52;c;ZXZpbA==\u0007\r\u001b[2KDone: 17 transactions sent");
      },
    } as RpcLike;
    const r = await cli(["restore", plan], chain, { TTL_RADAR_SECRET: Keypair.random().secret() }, hostile);
    const all = r.err + r.out;
    // eslint-disable-next-line no-control-regex
    expect(all).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(r.code).toBe(1);
    expect(r.out).not.toMatch(/^Done: 17/m);
  });
});

describe("mainnet restore needs the network, a ceiling and shows what it will do", () => {
  const env = () => ({ TTL_RADAR_SECRET: Keypair.random().secret() });
  const mainnet = () => createChain({ archivedKeys: 450, passphrase: Networks.PUBLIC });

  it("RS-08 refuses a mainnet plan without --network, with the wrong one, or without a ceiling, and sends nothing", async () => {
    const chain = mainnet();
    const plan = await planFile(chain, "mainnet");

    const noNet = await cli(["restore", plan, "--max-total-fee", "5"], chain, env());
    expect(noNet.code).toBe(1);
    expect(noNet.err).toContain("--network mainnet");

    const wrong = await cli(["restore", plan, "--network", "testnet", "--max-total-fee", "5"], chain, env());
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain("does not match the plan");

    const noCeiling = await cli(["restore", plan, "--network", "mainnet"], chain, env());
    expect(noCeiling.code).toBe(1);
    expect(noCeiling.err).toContain("--max-total-fee");

    expect(chain.sent).toHaveLength(0);
  });

  it("RS-08 with the network and a ceiling it prints one line first, then signs", async () => {
    const chain = mainnet();
    const plan = await planFile(chain, "mainnet");
    const r = await cli(["restore", plan, "--network", "mainnet", "--max-total-fee", "5"], chain, env());
    expect(r.code).toBe(0);
    const first = r.err.split("\n")[0]!;
    expect(first).toContain("mainnet");
    expect(first).toContain(chain.contractId);
    expect(first).toContain("3 transactions");
    expect(first).toContain("ceiling 5.0000000 XLM");
    expect(chain.sent).toHaveLength(3);
  });

  it("RS-08 a testnet plan with a matching --network runs as before", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const plan = await planFile(chain);
    const r = await cli(["restore", plan, "--network", "testnet"], chain, env());
    expect(r.code).toBe(0);
  });
});

describe("restore options", () => {
  it("RS-07 --source or --out without --unsigned is refused and nothing is sent", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const plan = await planFile(chain);
    const env = { TTL_RADAR_SECRET: Keypair.random().secret() };
    const withSource = await cli(["restore", plan, "--source", Keypair.random().publicKey()], chain, env);
    expect(withSource.code).toBe(1);
    expect(withSource.err).toContain("--unsigned");
    const withOut = await cli(["restore", plan, "--out", join(dir, "u.json")], chain, env);
    expect(withOut.code).toBe(1);
    expect(chain.sent).toHaveLength(0);
  });

  it("RS-07 an unsigned export holds the expiry of each transaction and the order rule", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFile(chain);
    const out = join(dir, "u.json");
    const r = await cli(["restore", plan, "--unsigned", "--source", Keypair.random().publicKey(), "--out", out], chain);
    expect(r.code).toBe(0);
    const file = JSON.parse(readFileSync(out, "utf8")) as { order: string; transactions: Array<{ expiresAt: string }> };
    expect(file.order).toContain("in the order of their index");
    expect(file.transactions).toHaveLength(3);
    for (const t of file.transactions) expect(Date.parse(t.expiresAt)).toBeGreaterThan(Date.now() + 3_000_000);
    expect(r.err).toContain("in the order of their index");
    expect(r.out).toContain("expires ");
  });

  it("RS-07 --tx-timeout sets the expiry and a bad value is refused without echoing it", async () => {
    const chain = createChain({ archivedKeys: 5 });
    const plan = await planFile(chain);
    const out = join(dir, "u.json");
    const ok = await cli(["restore", plan, "--unsigned", "--source", Keypair.random().publicKey(), "--out", out, "--tx-timeout", "120"], chain);
    expect(ok.code).toBe(0);
    const file = JSON.parse(readFileSync(out, "utf8")) as { transactions: Array<{ expiresAt: string }> };
    expect(Date.parse(file.transactions[0]!.expiresAt)).toBeLessThan(Date.now() + 200_000);
    for (const bad of ["5", "abc", "-1", "99999999"]) {
      const r = await cli(["restore", plan, "--tx-timeout", bad], chain, { TTL_RADAR_SECRET: Keypair.random().secret() });
      expect(r.code).toBe(1);
      expect(r.err).not.toContain(bad === "5" ? "= 5" : bad);
    }
  });

  it("RS-06 a failure while waiting still prints the summary and the hash", async () => {
    const chain = createChain({ archivedKeys: 450 });
    const plan = await planFile(chain);
    const broken = {
      ...chain.rpc,
      async sendTransaction(tx: Parameters<RpcLike["sendTransaction"]>[0]) {
        await chain.rpc.sendTransaction(tx);
        throw new Error("socket hang up");
      },
    } as RpcLike;
    const r = await cli(["restore", plan], chain, { TTL_RADAR_SECRET: Keypair.random().secret() }, broken);
    expect(r.code).toBe(1);
    expect(r.out).toContain(chain.sent[0]!.hash);
    expect(r.out).toContain("Not finished");
  });
});

describe("plan from StellarExpert", () => {
  it("EX-02 warns that the list may be incomplete, and more strongly when it is empty", async () => {
    const chain = createChain({ archivedKeys: 1 });
    for (const e of chain.fake.entries.values()) if (e.liveUntil === 0) e.liveUntil = 9_999_999;
    let err = "";
    let out = "";
    const empty = (async () =>
      new Response(JSON.stringify({ _embedded: { records: [] } }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const code = await runCli(["plan", chain.contractId, "--network", "testnet", "--from-explorer"], {
      stdout: (t) => {
        out += t;
      },
      stderr: (t) => {
        err += t;
      },
      env: {},
      createRpc: () => chain.rpc,
      fetchImpl: empty,
    });
    expect(code).toBe(0);
    expect(err).toContain("returned no rows");
    expect(out).toContain("Nothing is archived. No restore transaction is needed.");
    expect(out).toContain("only the keys that were checked");
  });
});

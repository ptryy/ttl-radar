import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { keyToBase64 } from "@ttl-radar/core";
import { beforeEach, describe, expect, it } from "vitest";
import { LATEST } from "../../core/test/helpers/chain-rpc.js";
import { createExtendChain, type ExtendChain, type ExtendChainOptions } from "../../core/test/helpers/extend-chain.js";
import { runCli } from "../src/program.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ttl-radar-extend-"));
});

interface Run {
  code: number;
  out: string;
  err: string;
}

async function cli(args: string[], c: ExtendChain, env: Record<string, string | undefined> = {}): Promise<Run> {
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
    createRpc: () => c.rpc,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
  });
  return { code, out, err };
}

function keyFile(c: ExtendChain): string {
  const path = join(dir, "keys.json");
  writeFileSync(path, JSON.stringify({ persistent: c.keys.map((k) => ({ ledgerKey: keyToBase64(k) })) }));
  return path;
}

const chainOf = (over: Partial<ExtendChainOptions> = {}) => createExtendChain({ keys: 600, ...over });
const base = (c: ExtendChain, network = "testnet"): string[] => ["extend", c.contractId, "--network", network, "--keys", keyFile(c)];
const secret = Keypair.random().secret();

describe("extend command, dry run", () => {
  it("XC-01 prints the transactions with fee, new live until ledger and date, and signs nothing", async () => {
    const c = chainOf();
    const r = await cli([...base(c), "--target-days", "30", "--dry-run"], c);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Transactions: 2 (the fewest possible). Limit that binds: footprintEntries.");
    expect(r.out).toContain("New live until, at least (ledger)");
    expect(r.out).toContain("Skipped: none.");
    const rows = r.out.split("\n").filter((l) => /^\d\s+\d+\s+\d+\.\d{7}\s+\d+\.\d{7}\s+523400\s+2026-12-31 00:00$/.test(l.trim()));
    expect(rows).toHaveLength(2);
    expect(r.out).toMatch(/Total fee: \d+\.\d{7} XLM\./);
    expect(r.out).toContain("Dry run: nothing was signed or sent.");
    expect(c.sentExtends).toHaveLength(0);
  });

  it("XC-02 --json writes a versioned plan, and a dry run does not read a secret that is set", async () => {
    const c = chainOf({ keys: 5 });
    const path = join(dir, "extend-plan.json");
    const r = await cli([...base(c), "--target-ledgers", "20000", "--dry-run", "--json", path], c, { TTL_RADAR_SECRET: "not a key" });
    expect(r.code).toBe(0);
    const plan = JSON.parse(readFileSync(path, "utf8"));
    expect(plan).toMatchObject({ schema: "ttl-radar/extend-plan", version: 1, network: "testnet", target: { ledgers: 20000 } });
    expect(plan.transactions[0].keys.length).toBe(7);
    expect(JSON.stringify(plan)).not.toContain("writeBytes");
  });

  it("XC-03 each target flag works, and exactly one is required", async () => {
    const c = chainOf({ keys: 2 });
    const target = async (...flags: string[]) => cli([...base(c), ...flags, "--dry-run"], c);
    expect((await target("--target-date", "2026-12-31")).out).toContain("(518400 ledgers from now)");
    expect((await target("--target-ledgers", "5000")).out).toContain("(5000 ledgers from now)");
    expect((await target("--target-days", "1")).out).toContain("(17280 ledgers from now)");
    for (const flags of [[], ["--target-days", "1", "--target-ledgers", "9"]]) {
      const r = await target(...flags);
      expect(r.code).toBe(1);
      expect(r.err).toContain("give exactly one target");
    }
  });

  it("XC-04 refuses a target past the ceiling with the ceiling in ledgers and days, and a target of 0", async () => {
    const c = chainOf({ keys: 2 });
    const past = await cli([...base(c), "--target-days", "181", "--dry-run"], c);
    expect(past.code).toBe(1);
    expect(past.err).toContain("at most 3110399 ledgers (about 180 days)");
    for (const flags of [["--target-days", "0"], ["--target-ledgers", "0"], ["--target-date", "2026-12-01"]]) {
      expect((await cli([...base(c), ...flags, "--dry-run"], c)).code).toBe(1);
    }
    expect(c.chain.calls).not.toContain("simulateTransaction");
  });

  it("XC-05 --source is used for the simulation, must be a public key, and only works with --dry-run", async () => {
    const c = chainOf({ keys: 2 });
    const pub = Keypair.random().publicKey();
    const path = join(dir, "p.json");
    expect((await cli([...base(c), "--target-days", "1", "--dry-run", "--source", pub, "--json", path], c)).code).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8")).source).toBe(pub);
    const bad = await cli([...base(c), "--target-days", "1", "--dry-run", "--source", secret], c);
    expect(bad.code).toBe(1);
    expect(bad.out + bad.err).not.toContain(secret);
    const send = await cli([...base(c), "--target-days", "1", "--source", pub], c, { TTL_RADAR_SECRET: secret });
    expect(send.code).toBe(1);
    expect(send.err).toContain("--source only works with --dry-run");
  });
});

describe("extend command, send", () => {
  it("XC-06 sends every transaction, prints the hashes, and never prints the secret", async () => {
    const c = chainOf();
    const r = await cli([...base(c), "--target-days", "30"], c, { TTL_RADAR_SECRET: secret });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Done: 2 of 2 transactions sent");
    for (const s of c.sentExtends) expect(r.out).toContain(s.hash);
    expect(r.err).toContain(`from account ${Keypair.fromSecret(secret).publicKey()}`);
    expect(r.out + r.err).not.toContain(secret);
    const again = await cli([...base(c), "--target-days", "30"], c, { TTL_RADAR_SECRET: secret });
    expect(again.code).toBe(0);
    expect(again.out).toContain("Nothing to extend");
    expect(c.sentExtends).toHaveLength(2);
  });

  it("XC-06b a second run at a later ledger sends nothing for entries the first run extended", async () => {
    const c = chainOf({ keys: 10 });
    const args = [...base(c), "--target-days", "30"];
    const first = await cli(args, c, { TTL_RADAR_SECRET: secret });
    expect(first.code).toBe(0);
    expect(c.sentExtends).toHaveLength(1);
    // The chain stores ledger of the transaction plus extendTo. Ten thousand ledgers later the new target is further out,
    // but still inside the one day window, so nothing is paid twice.
    c.setLedger(LATEST + 10_000);
    const second = await cli(args, c, { TTL_RADAR_SECRET: secret });
    expect(second.code).toBe(0);
    expect(second.out).toContain("12 already near the target");
    expect(second.out).toContain("Nothing to extend");
    expect(c.sentExtends).toHaveLength(1);
    // Past the window the entries are extended again, and with a window of 0 they would have been extended at once.
    c.setLedger(LATEST + 40_000);
    const third = await cli(args, c, { TTL_RADAR_SECRET: secret });
    expect(third.out).toContain("Done: 1 of 1 transactions sent");
    c.setLedger(LATEST + 40_001);
    const exact = await cli([...args, "--skip-within", "0"], c, { TTL_RADAR_SECRET: secret });
    expect(exact.out).toContain("Done: 1 of 1 transactions sent");
  });

  it("XC-07 exits 2 at the fee ceiling and says how to continue", async () => {
    const c = chainOf({ feeCharged: 40_000 });
    const r = await cli([...base(c), "--target-days", "30", "--max-total-fee", "0.005"], c, { TTL_RADAR_SECRET: secret });
    expect(r.code).toBe(2);
    expect(r.out).toContain("Stopped before transaction 2");
    expect(r.out).toContain("higher --max-total-fee");
    expect(c.sentExtends).toHaveLength(1);
  });

  it("XC-08 mainnet needs --max-total-fee before any signature, and the RPC must be on mainnet", async () => {
    const c = chainOf({ passphrase: Networks.PUBLIC });
    const noCeiling = await cli([...base(c, "mainnet"), "--target-days", "30"], c, { TTL_RADAR_SECRET: secret });
    expect(noCeiling.code).toBe(1);
    expect(noCeiling.err).toContain("--max-total-fee");
    expect(c.sentExtends).toHaveLength(0);
    // A dry run on mainnet needs neither the ceiling nor the secret.
    expect((await cli([...base(c, "mainnet"), "--target-days", "30", "--dry-run"], c)).code).toBe(0);
    const wrong = await cli([...base(chainOf(), "mainnet"), "--target-days", "30", "--dry-run"], chainOf());
    expect(wrong.code).toBe(1);
    const sent = await cli([...base(c, "mainnet"), "--target-days", "30", "--max-total-fee", "5"], c, { TTL_RADAR_SECRET: secret });
    expect(sent.err).toContain("on mainnet from account");
    expect(sent.err).toContain(c.contractId);
    expect(sent.err).toContain("2 transactions, planned fee");
  });

  it("XC-09 a missing secret, a secret in the wrong flag and an unsafe secret file never echo a key", async () => {
    const c = chainOf({ keys: 2 });
    const none = await cli([...base(c), "--target-days", "1"], c);
    expect(none.code).toBe(1);
    expect(none.err).toContain("TTL_RADAR_SECRET");
    for (const flags of [["--secret-file", secret], ["--target-days", secret], ["--max-total-fee", secret], ["--tx-timeout", secret], ["--inclusion-fee", secret]]) {
      const args = flags[0] === "--target-days" ? [...base(c), ...flags] : [...base(c), "--target-days", "1", ...flags];
      const r = await cli(args, c, { TTL_RADAR_SECRET: secret });
      expect(r.code).toBe(1);
      expect(r.out + r.err).not.toContain(secret);
    }
    expect(c.sentExtends).toHaveLength(0);
  });
});

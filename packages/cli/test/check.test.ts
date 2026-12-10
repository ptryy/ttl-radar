import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyToBase64 } from "@ttl-radar/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALIVE_AFTER_RESTORE, LATEST, createChain, type Chain } from "../../core/test/helpers/chain-rpc.js";
import { runCli } from "../src/program.js";

const TOKEN = "123456789:AAFakeTokenForTests_0123456789abcdefg";
const CHAT = "-100200300";
const LEDGERS_PER_DAY = 17_280;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ttl-radar-check-"));
});
afterEach(() => {
  vi.useRealTimers();
});

interface Run {
  code: number;
  out: string;
  err: string;
}

interface Post {
  url: string;
  body: Record<string, unknown>;
}

/** A fake fetch that records every POST and answers with the given status. */
function recorder(status = 200, answer = "ok"): { posts: Post[]; fetchImpl: typeof fetch } {
  const posts: Post[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(answer, { status });
  }) as typeof fetch;
  return { posts, fetchImpl };
}

async function cli(args: string[], chain: Chain, fetchImpl?: typeof fetch, env: Record<string, string | undefined> = {}): Promise<Run> {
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
    createRpc: () => chain.rpc,
    fetchImpl,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
  });
  return { code, out, err };
}

/** Gives the instance and the code entry a long life, so only the data entries decide the level. */
function calmInstanceAndCode(chain: Chain): void {
  const dataKeys = new Set([...chain.dataKeys, ...chain.liveDataKeys].map(keyToBase64));
  for (const [key, entry] of chain.fake.entries) {
    if (!dataKeys.has(key) && entry.liveUntil <= ALIVE_AFTER_RESTORE) entry.liveUntil = LATEST + 1000 * LEDGERS_PER_DAY;
  }
}

/** A contract with one live data entry per number of days given. */
function chainWith(days: number[]): { chain: Chain; keys: string; setDays: (i: number, d: number) => void } {
  const chain = createChain({ archivedKeys: 0, liveKeys: days.length });
  calmInstanceAndCode(chain);
  const set = (i: number, d: number): void => {
    chain.fake.entries.get(keyToBase64(chain.liveDataKeys[i]!))!.liveUntil = LATEST + Math.round(d * LEDGERS_PER_DAY);
  };
  days.forEach((d, i) => set(i, d));
  const path = join(dir, "keys.json");
  writeFileSync(path, JSON.stringify({ persistent: chain.liveDataKeys.map((k) => ({ ledgerKey: keyToBase64(k) })) }));
  return { chain, keys: path, setDays: set };
}

const args = (chain: Chain, keys: string, ...more: string[]): string[] => ["check", chain.contractId, "--network", "testnet", "--keys", keys, ...more];
/** Adds a user name and password to a URL without writing the user:pass@host form in the source. */
function withCredentials(raw: string): string {
  const url = new URL(raw);
  url.username = "user";
  url.password = "secretpw";
  return url.toString();
}
const WEBHOOK = ["--webhook-url", "http://127.0.0.1:9/hook"];

describe("check levels and exit codes", () => {
  it("CHKC-01 exits 0 when nothing crossed and says so", async () => {
    const { chain, keys } = chainWith([100, 200]);
    const r = await cli(args(chain, keys), chain);
    expect(r.code).toBe(0);
    expect(r.out).toContain("No entry crossed a threshold.");
    expect(chain.sent).toHaveLength(0);
  });

  it("CHKC-02 exits 2 for a warn and 3 for a critical, and equal to a threshold counts", async () => {
    const warn = chainWith([100, 30]);
    const w = await cli(args(warn.chain, warn.keys), warn.chain);
    expect(w.code).toBe(2);
    expect(w.out).toMatch(/\nwarn\s+live\s+data\s/);
    const critical = chainWith([100, 7]);
    expect((await cli(args(critical.chain, critical.keys), critical.chain)).code).toBe(3);
    const custom = chainWith([100, 10]);
    expect((await cli(args(custom.chain, custom.keys, "--warn-days", "10", "--critical-days", "3"), custom.chain)).code).toBe(2);
  });

  it("CHKC-03 an archived entry is critical", async () => {
    const chain = createChain({ archivedKeys: 1 });
    calmInstanceAndCode(chain);
    const keys = join(dir, "keys.json");
    writeFileSync(keys, JSON.stringify({ persistent: chain.dataKeys.map((k) => ({ ledgerKey: keyToBase64(k) })) }));
    const r = await cli(args(chain, keys), chain);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/critical\s+archived/);
  });

  it("CHKC-04 --fail-on critical turns a warn into exit 0 and keeps critical at 3", async () => {
    const warn = chainWith([100, 20]);
    expect((await cli(args(warn.chain, warn.keys, "--fail-on", "critical"), warn.chain)).code).toBe(0);
    const critical = chainWith([100, 2]);
    expect((await cli(args(critical.chain, critical.keys, "--fail-on", "critical"), critical.chain)).code).toBe(3);
  });

  it("CHKC-05 bad thresholds and a bad --fail-on exit 1 before the network is read", async () => {
    const { chain, keys } = chainWith([100]);
    for (const extra of [["--warn-days", "5", "--critical-days", "5"], ["--warn-days", "-1"], ["--critical-days", "abc"], ["--fail-on", "never"]]) {
      const r = await cli(args(chain, keys, ...extra), chain);
      expect(r.code).toBe(1);
    }
    expect(chain.calls).toHaveLength(0);
  });

  it("CHKC-06 --json - writes only the check JSON to standard output", async () => {
    const { chain, keys } = chainWith([100, 20]);
    const r = await cli(args(chain, keys, "--json", "-"), chain);
    const json = JSON.parse(r.out) as { schema: string; level: string; crossed: unknown[]; thresholds: unknown; summary: { ok: number } };
    expect(json).toMatchObject({ schema: "ttl-radar/check", level: "warn", thresholds: { warnDays: 30, criticalDays: 7 } });
    expect(json.crossed).toHaveLength(1);
    expect(r.err).toContain("Level: warn.");
  });
});

describe("webhook and the repeat-alert hold", () => {
  it("CHKC-07 posts the alert payload to the webhook", async () => {
    const { chain, keys } = chainWith([100, 5, 20]);
    const rec = recorder();
    const r = await cli(args(chain, keys, ...WEBHOOK), chain, rec.fetchImpl);
    expect(r.code).toBe(3);
    expect(rec.posts).toHaveLength(1);
    expect(rec.posts[0]!.url).toBe("http://127.0.0.1:9/hook");
    expect(rec.posts[0]!.body).toMatchObject({
      schema: "ttl-radar/alert",
      version: 1,
      network: "testnet",
      contractId: chain.contractId,
      level: "critical",
      previousLevel: "ok",
      cleared: false,
      latestLedger: LATEST,
      thresholds: { warnDays: 30, criticalDays: 7 },
    });
    const entries = rec.posts[0]!.body.entries as Array<{ level: string; ttlDays: number }>;
    expect(entries.map((e) => [e.level, e.ttlDays])).toEqual([["critical", 5], ["warn", 20]]);
  });

  it("CHKC-08 with a state file the same picture sends once, a change sends, a clear sends once", async () => {
    const { chain, keys, setDays } = chainWith([100, 5]);
    const state = join(dir, "state.json");
    const rec = recorder();
    const run = (): Promise<Run> => cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, rec.fetchImpl);

    expect((await run()).code).toBe(3);
    expect(rec.posts).toHaveLength(1);
    const second = await run();
    expect(second.code).toBe(3);
    expect(second.err).toContain("Alert held");
    expect(rec.posts).toHaveLength(1);

    setDays(0, 20);
    await run();
    expect(rec.posts).toHaveLength(2);
    expect(rec.posts[1]!.body.entries).toHaveLength(2);

    // Fewer days left on a key that stays at the same level is not a change.
    setDays(1, 3);
    await run();
    expect(rec.posts).toHaveLength(2);

    setDays(0, 2);
    await run();
    expect(rec.posts).toHaveLength(3);
    expect(rec.posts[2]!.body).toMatchObject({ level: "critical", previousLevel: "critical" });

    setDays(0, 100);
    setDays(1, 100);
    const cleared = await run();
    expect(cleared.code).toBe(0);
    expect(rec.posts).toHaveLength(4);
    expect(rec.posts[3]!.body).toMatchObject({ cleared: true, level: "ok", previousLevel: "critical", entries: [] });
    await run();
    expect(rec.posts).toHaveLength(4);
    expect(JSON.parse(readFileSync(state, "utf8"))).toMatchObject({ level: "ok", crossed: [], contractId: chain.contractId, network: "testnet" });
  });

  it("CHKC-09 without a state file every crossing run alerts, and a clean run does not", async () => {
    const warn = chainWith([100, 20]);
    const rec = recorder();
    await cli(args(warn.chain, warn.keys, ...WEBHOOK), warn.chain, rec.fetchImpl);
    await cli(args(warn.chain, warn.keys, ...WEBHOOK), warn.chain, rec.fetchImpl);
    expect(rec.posts).toHaveLength(2);
    const clean = chainWith([100]);
    await cli(args(clean.chain, clean.keys, ...WEBHOOK), clean.chain, rec.fetchImpl);
    expect(rec.posts).toHaveLength(2);
  });

  it("CHKC-10 a corrupt or foreign state file is ignored with a warning and the alert goes out", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const state = join(dir, "state.json");
    writeFileSync(state, "{not json");
    const rec = recorder();
    const corrupt = await cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, rec.fetchImpl);
    expect(corrupt.err).toContain("warning: the state file is ignored");
    expect(rec.posts).toHaveLength(1);
    // The run rewrote the file for this contract. Pointing it at another network makes it foreign.
    const foreign = JSON.parse(readFileSync(state, "utf8")) as Record<string, unknown>;
    writeFileSync(state, JSON.stringify({ ...foreign, network: "mainnet" }));
    const r = await cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, rec.fetchImpl);
    expect(r.err).toContain("another contract or network");
    expect(rec.posts).toHaveLength(2);
  });

  it("CHKC-11 a failed delivery leaves the state file unwritten and the next run tries again", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const state = join(dir, "state.json");
    const failing = recorder(500, "boom");
    const r = await cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, failing.fetchImpl);
    expect(r.code).toBe(3);
    expect(r.err).toContain("webhook answered HTTP 500: boom");
    expect(existsSync(state)).toBe(false);
    const ok = recorder();
    await cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, ok.fetchImpl);
    expect(ok.posts).toHaveLength(1);
    expect(existsSync(state)).toBe(true);
  });

  it("CHKC-12 a failed alert exits 1 when nothing crossed or when --fail-on hides the crossing", async () => {
    const { chain, keys, setDays } = chainWith([100, 5]);
    const state = join(dir, "state.json");
    await cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, recorder().fetchImpl);
    setDays(1, 100);
    const clear = await cli(args(chain, keys, ...WEBHOOK, "--state-file", state), chain, recorder(502).fetchImpl);
    expect(clear.code).toBe(1);
    const warn = chainWith([100, 20]);
    const hidden = await cli(args(warn.chain, warn.keys, ...WEBHOOK, "--fail-on", "critical"), warn.chain, recorder(500).fetchImpl);
    expect(hidden.code).toBe(1);
  });

  it("CHKC-13 a webhook answer is cut to 256 characters", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const r = await cli(args(chain, keys, ...WEBHOOK), chain, recorder(503, "x".repeat(600)).fetchImpl);
    expect(r.err).toContain(`HTTP 503: ${"x".repeat(256)}\n`);
  });

  it("CHKC-14 a webhook that does not answer in 10 seconds is reported as a timeout", async () => {
    const { chain, keys } = chainWith([100, 5]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        queueMicrotask(() => vi.advanceTimersByTime(10_000));
      })) as unknown as typeof fetch;
    const r = await cli(args(chain, keys, ...WEBHOOK), chain, hanging);
    expect(r.code).toBe(3);
    expect(r.err).toContain("webhook request timed out");
  });

  it("CHKC-15 refuses http for a host that is not local, and a redirect is not followed", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const never = recorder();
    for (const url of ["http://hooks.example/x", "http://127.0.0.1.example/x", "ftp://127.0.0.1/x", withCredentials("https://hooks.example/x"), "not a url"]) {
      const r = await cli(args(chain, keys, "--webhook-url", url), chain, never.fetchImpl);
      expect(r.code).toBe(1);
      expect(r.err).not.toContain("secretpw");
    }
    expect(never.posts).toHaveLength(0);
    let init: RequestInit | undefined;
    const seen = (async (_url: string, i: RequestInit) => {
      init = i;
      return new Response("ok");
    }) as unknown as typeof fetch;
    await cli(args(chain, keys, "--webhook-url", "https://hooks.example/x"), chain, seen);
    expect(init?.redirect).toBe("error");
    expect(init?.method).toBe("POST");
  });

  it("CHKC-23 http is accepted for the IPv6 loopback address", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const rec = recorder();
    const r = await cli(args(chain, keys, "--webhook-url", "http://[::1]:8080/hook"), chain, rec.fetchImpl);
    expect(r.code).toBe(3);
    expect(rec.posts.map((p) => p.url)).toEqual(["http://[::1]:8080/hook"]);
  });

  it("CHKC-16 --state-file without a channel warns", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const r = await cli(args(chain, keys, "--state-file", join(dir, "s.json")), chain);
    expect(r.err).toContain("--state-file has no effect");
    expect(existsSync(join(dir, "s.json"))).toBe(false);
  });
});

describe("telegram", () => {
  const env = { TTL_RADAR_TELEGRAM_BOT_TOKEN: TOKEN, TTL_RADAR_TELEGRAM_CHAT_ID: CHAT };

  it("CHKC-17 posts the text to the bot API with the chat id", async () => {
    const { chain, keys } = chainWith([100, 5, 20]);
    const rec = recorder();
    const r = await cli(args(chain, keys, "--telegram"), chain, rec.fetchImpl, env);
    expect(r.code).toBe(3);
    expect(rec.posts).toHaveLength(1);
    expect(rec.posts[0]!.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(rec.posts[0]!.body.chat_id).toBe(CHAT);
    const lines = String(rec.posts[0]!.body.text).split("\n");
    expect(lines[0]).toMatch(/^CRITICAL: testnet C[A-Z0-9]{3}\.\.\.[A-Z0-9]{4}$/);
    expect(lines[1]).toMatch(/^data \S+: 5\.0 days left \(until ledger \d+\)$/);
    expect(lines).toHaveLength(3);
  });

  it("CHKC-18 a missing or malformed variable exits 1 without echoing the value", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const noChat = await cli(args(chain, keys, "--telegram"), chain, recorder().fetchImpl, { TTL_RADAR_TELEGRAM_BOT_TOKEN: TOKEN });
    expect(noChat.code).toBe(1);
    expect(noChat.err).toContain("TTL_RADAR_TELEGRAM_CHAT_ID");
    const noToken = await cli(args(chain, keys, "--telegram"), chain, recorder().fetchImpl, { TTL_RADAR_TELEGRAM_CHAT_ID: CHAT });
    expect(noToken.code).toBe(1);
    const bad = "not-a-token-secret-value";
    const shape = await cli(args(chain, keys, "--telegram"), chain, recorder().fetchImpl, { ...env, TTL_RADAR_TELEGRAM_BOT_TOKEN: bad });
    expect(shape.code).toBe(1);
    expect(shape.err).not.toContain(bad);
    expect(chain.calls).toHaveLength(0);
  });

  it("CHKC-19 the token never appears when fetch throws an error that holds the full URL", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const throwing = (async (url: string) => {
      throw new Error(`request to ${url} failed, token ${TOKEN}`);
    }) as unknown as typeof fetch;
    const r = await cli(args(chain, keys, "--telegram"), chain, throwing, env);
    expect(r.code).toBe(3);
    expect(r.err).toContain("Telegram request failed");
    for (const text of [r.out, r.err]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("AAFakeToken");
    }
  });

  it("CHKC-20 the token is removed from an API answer and from an unrelated error text", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const echo = recorder(401, `bad token ${TOKEN}`);
    const r = await cli(args(chain, keys, "--telegram"), chain, echo.fetchImpl, env);
    expect(r.err).toContain("Telegram answered HTTP 401: bad token [redacted]");
    expect(r.err).not.toContain(TOKEN);
    const path = join(dir, `${TOKEN}.json`);
    const missing = await cli(["check", chain.contractId, "--network", "testnet", "--keys", path, "--telegram"], chain, echo.fetchImpl, env);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("cannot read the key file");
    expect(missing.err).not.toContain(TOKEN);
  });

  it("CHKC-22 a token that straddles the cut of the API answer is removed before the cut", async () => {
    const { chain, keys } = chainWith([100, 5]);
    for (const offset of [0, 10, 40, 250, 255, 256 - TOKEN.length + 5]) {
      const answer = `${"y".repeat(offset)}${TOKEN}${"z".repeat(300)}`;
      const r = await cli(args(chain, keys, "--telegram"), chain, recorder(400, answer).fetchImpl, env);
      expect(r.err).toContain("Telegram answered HTTP 400");
      expect(r.err).not.toContain("AAFake");
      expect(r.err).not.toContain(TOKEN.slice(0, 12));
    }
  });

  it("CHKC-21 webhook and Telegram both get the alert, and one failing channel fails the delivery", async () => {
    const { chain, keys } = chainWith([100, 5]);
    const state = join(dir, "state.json");
    const calls: string[] = [];
    const mixed = (async (url: string) => {
      calls.push(url);
      return new Response("x", { status: url.includes("telegram") ? 500 : 200 });
    }) as unknown as typeof fetch;
    const r = await cli(args(chain, keys, ...WEBHOOK, "--telegram", "--state-file", state), chain, mixed, env);
    expect(calls).toHaveLength(2);
    expect(r.err).toContain("Telegram answered HTTP 500");
    expect(existsSync(state)).toBe(false);
  });
});

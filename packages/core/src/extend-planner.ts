// Builds an extend plan: read the network settings, resolve the target, read every entry with the
// scan code, split the live ones, and price each batch by simulation. Read only: nothing here
// signs or sends a transaction.
import { Account, xdr } from "@stellar/stellar-sdk";
import { PROBE_SOURCE } from "./archive-probe.js";
import { sumStroops } from "./fees.js";
import { buildExtendTx, simulateExtend } from "./extend-tx.js";
import { resolveSkipWithin, resolveTarget, type TargetFlag } from "./extend-target.js";
import {
  EXTEND_SCHEMA_ID,
  EXTEND_SCHEMA_VERSION,
  type ExtendPlan,
  type ExtendSkipped,
  type ExtendTransaction,
} from "./extend-types.js";
import type { ScanKeyFile } from "./key-file.js";
import { packExtend } from "./limit-engine.js";
import { readNetworkLimits } from "./network-limits.js";
import { NETWORKS } from "./network-presets.js";
import { checkPassphrase } from "./restore-guards.js";
import { scanContract, NOTE_ISSUE_990 } from "./scanner.js";
import { LEDGER_SECONDS, type KeySource, type ScanEntry } from "./scan-types.js";
import { readStateArchival } from "./state-archival.js";
import type { NetworkName, PackItem, RpcLike } from "./types.js";

export interface CreateExtendPlanInput {
  rpc: RpcLike;
  network: NetworkName;
  contractId: string;
  keys: ScanKeyFile;
  keySources: KeySource[];
  target: TargetFlag;
  /** Days an entry may fall short of the target and still count as done, as written by the user. Default 0 for a date target, else the smaller of 1 day and 10% of the target. */
  skipWithinDays?: string;
  /** Account used as the simulation source. Default is a fixed all-zero account that never signs. */
  simulationSource?: string;
  /** Inclusion fee in stroops for each transaction. Default "100". */
  inclusionFee?: string;
  now?: () => Date;
}

export class ExtendSimulationError extends Error {
  override name = "ExtendSimulationError";
}

const DEFAULT_INCLUSION_FEE = "100";
// Entry bytes do not bind an extension. The limit engine only needs a positive number.
const NO_ENTRY_BYTES = 1;

/** Sorts scan rows into the keys to extend and the reasons for leaving the rest out. */
export function classifyEntries(entries: readonly ScanEntry[], nearTargetLedger: number): { extend: string[]; skipped: ExtendSkipped } {
  const skipped: ExtendSkipped = {
    alreadyNearTarget: [],
    archived: [],
    expired: [],
    missing: [],
    balances: [],
    unconfirmed: [],
    droppedBySimulation: [],
  };
  const extend: string[] = [];
  for (const e of entries) {
    if (e.kind === "balance") skipped.balances.push(e.key);
    else if (e.state === "archived") skipped.archived.push(e.key);
    else if (e.state === "expired") skipped.expired.push(e.key);
    else if (e.state === "missing") skipped.missing.push(e.key);
    // TTL 0 on a live entry is stellar-rpc issue 990. Only a restore simulation that kept the entry out proves it is live.
    else if (e.state === "ttl-unknown" && e.note !== NOTE_ISSUE_990) skipped.unconfirmed.push(e.key);
    else if (e.state === "live" && (e.liveUntilLedgerSeq ?? 0) >= nearTargetLedger) skipped.alreadyNearTarget.push(e.key);
    else extend.push(e.key);
  }
  return { extend, skipped };
}

export async function createExtendPlan(input: CreateExtendPlanInput): Promise<ExtendPlan> {
  const { rpc: server, network, contractId } = input;
  const passphrase = NETWORKS[network].passphrase;
  await checkPassphrase(server, passphrase);
  const now = (input.now ?? (() => new Date()))();
  const archival = await readStateArchival(server);
  // The target is checked before any entry is read, so a wrong flag costs nothing.
  const target = resolveTarget(input.target, archival.maxEntryTtl, now);
  const skipWithinLedgers = resolveSkipWithin(input.skipWithinDays, target.ledgers, input.target.kind);
  const limits = await readNetworkLimits(server);

  const scan = await scanContract({
    rpc: server,
    network,
    contractId,
    keys: input.keys,
    keySources: input.keySources,
    now: () => now,
  });
  const instance = scan.entries.find((e) => e.kind === "instance");
  if (!instance || instance.state === "missing") throw new Error(`contract ${contractId} was not found on ${network}`);

  const liveUntilLedger = scan.latestLedger + target.ledgers;
  const nearTargetLedger = liveUntilLedger - skipWithinLedgers;
  const { extend, skipped } = classifyEntries(scan.entries, nearTargetLedger);
  const items: PackItem[] = extend.map((key) => ({
    key,
    entryBytes: NO_ENTRY_BYTES,
    keyBytes: Buffer.from(key, "base64").length,
  }));
  const packed = packExtend(items, limits);

  const ctx: PriceContext = {
    server,
    source: input.simulationSource ?? PROBE_SOURCE,
    passphrase,
    inclusionFee: input.inclusionFee ?? DEFAULT_INCLUSION_FEE,
    extendTo: target.ledgers,
  };
  const transactions: ExtendTransaction[] = [];
  for (const batch of packed.batches) {
    const priced = await priceBatch(batch.items.map((i) => i.key), ctx);
    for (const p of priced.transactions) transactions.push({ ...p, index: transactions.length + 1 });
    skipped.droppedBySimulation.push(...priced.dropped);
  }

  return {
    schema: EXTEND_SCHEMA_ID,
    version: EXTEND_SCHEMA_VERSION,
    network,
    networkPassphrase: passphrase,
    contractId,
    createdAt: now.toISOString(),
    latestLedger: scan.latestLedger,
    ledgerSeconds: LEDGER_SECONDS,
    keySources: input.keySources,
    source: ctx.source,
    target: {
      requested: target.requested,
      ledgers: target.ledgers,
      liveUntilLedger,
      skipWithinLedgers,
      nearTargetLedger,
      approxDate: new Date(now.getTime() + target.ledgers * LEDGER_SECONDS * 1000).toISOString(),
      maxEntryTtl: archival.maxEntryTtl,
      minPersistentTtl: archival.minPersistentTtl,
    },
    limits,
    summary: {
      keysChecked: scan.entries.length,
      toExtend: transactions.reduce((a, t) => a + t.entries, 0),
      transactions: transactions.length,
      lowerBound: packed.lowerBound,
      provenMinimal: transactions.length === packed.lowerBound,
      bindingLimit: packed.bindingLimit,
      totalFee: sumStroops(transactions.map((t) => t.totalFee)).toString(),
    },
    skipped,
    transactions,
  };
}

interface PriceContext {
  server: RpcLike;
  source: string;
  passphrase: string;
  inclusionFee: string;
  extendTo: number;
}

interface PricedBatch {
  transactions: Array<Omit<ExtendTransaction, "index">>;
  dropped: string[];
}

/** Simulates one batch. A batch the simulation rejects is split in two and tried again. */
async function priceBatch(keys: string[], ctx: PriceContext): Promise<PricedBatch> {
  const ledgerKeys = keys.map((k) => xdr.LedgerKey.fromXDR(k, "base64"));
  const tx = buildExtendTx({
    source: new Account(ctx.source, "0"),
    keys: ledgerKeys,
    extendTo: ctx.extendTo,
    networkPassphrase: ctx.passphrase,
    inclusionFee: ctx.inclusionFee,
  });
  const sim = await simulateExtend(ctx.server, tx, ledgerKeys);
  if (!sim.ok) {
    // Only a resource error can be cured by a smaller batch. Any other error stops the plan with its message.
    if (!sim.resourceLimit || keys.length < 2) {
      throw new ExtendSimulationError(`simulation rejected a batch of ${keys.length} entries: ${sim.error}`);
    }
    const mid = Math.ceil(keys.length / 2);
    const first = await priceBatch(keys.slice(0, mid), ctx);
    const second = await priceBatch(keys.slice(mid), ctx);
    return { transactions: [...first.transactions, ...second.transactions], dropped: [...first.dropped, ...second.dropped] };
  }
  const kept = new Set(sim.footprintKeys);
  const left = keys.filter((k) => kept.has(k));
  const dropped = keys.filter((k) => !kept.has(k));
  if (left.length === 0) return { transactions: [], dropped };
  return {
    dropped,
    transactions: [
      {
        keys: left,
        entries: left.length,
        resourceFee: sim.resourceFee,
        inclusionFee: ctx.inclusionFee,
        totalFee: (BigInt(sim.resourceFee) + BigInt(ctx.inclusionFee)).toString(),
      },
    ],
  };
}

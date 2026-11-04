// Builds a restore plan: read the limits, collect the keys, read their state,
// split the archived ones, and price each batch by simulation. Read only:
// nothing here signs or sends a transaction.
import { Account, Keypair, xdr } from "@stellar/stellar-sdk";
import { readEntryStates, readInstance } from "./entry-state.js";
import { sumStroops } from "./fees.js";
import { codeKeyFromInstance, dedupeKeys, instanceKey } from "./ledger-keys.js";
import { packRestore } from "./limit-engine.js";
import { readNetworkLimits } from "./network-limits.js";
import { NETWORKS } from "./network-presets.js";
import { checkPassphrase } from "./restore-guards.js";
import { buildRestoreTx, simulateRestore } from "./restore-tx.js";
import type { Logger, NetworkName, PackItem, Plan, PlanTransaction, RpcLike } from "./types.js";

export interface CreatePlanInput {
  rpc: RpcLike;
  network: NetworkName;
  contractId: string;
  /** Data keys from a key file or StellarExpert. May be empty. */
  keys: xdr.LedgerKey[];
  keySource: Plan["keySource"];
  /** Account used as the simulation source. A random one works for a plan. */
  simulationSource?: string;
  /** Inclusion fee in stroops for each transaction. Default "100". */
  inclusionFee?: string;
  now?: () => Date;
  logger?: Logger;
}

export class PlanSimulationError extends Error {
  override name = "PlanSimulationError";
}

const DEFAULT_INCLUSION_FEE = "100";

export async function createPlan(input: CreatePlanInput): Promise<Plan> {
  const { rpc: server, network, contractId } = input;
  const passphrase = NETWORKS[network].passphrase;
  await checkPassphrase(server, passphrase);
  const limits = await readNetworkLimits(server);

  const instance = await readInstance(server, contractId);
  if (instance.state.status === "missing") {
    throw new Error(`contract ${contractId} was not found on ${network}`);
  }
  const code = instance.data ? codeKeyFromInstance(instance.data) : undefined;
  const all = dedupeKeys([instanceKey(contractId), ...(code ? [code] : []), ...input.keys]);
  const { latestLedger, states } = await readEntryStates(server, all);

  const items: PackItem[] = [];
  const live: string[] = [];
  const missing: string[] = [];
  for (const s of states) {
    if (s.status === "live") live.push(s.key);
    else if (s.status === "missing") missing.push(s.key);
    else items.push({ key: s.key, entryBytes: s.entryBytes ?? 0, keyBytes: s.keyBytes });
  }
  const packed = packRestore(items, limits);

  const source = input.simulationSource ?? Keypair.random().publicKey();
  const inclusionFee = input.inclusionFee ?? DEFAULT_INCLUSION_FEE;
  const transactions: PlanTransaction[] = [];
  for (const batch of packed.batches) {
    const priced = await priceBatch(server, batch.items, { source, passphrase, inclusionFee });
    for (const p of priced.transactions) transactions.push({ ...p, index: transactions.length + 1 });
    // Entries the simulation left out turned live after the state read, so they are counted as live.
    live.push(...priced.dropped);
  }

  const totalFee = sumStroops(transactions.map((t) => t.totalFee)).toString();
  return {
    version: 1,
    tool: "ttl-radar",
    network,
    networkPassphrase: passphrase,
    contractId,
    createdAt: (input.now ?? (() => new Date()))().toISOString(),
    latestLedger,
    keySource: input.keySource,
    limits,
    summary: {
      keysChecked: states.length,
      archived: transactions.reduce((a, t) => a + t.entries, 0),
      live: live.length,
      missing: missing.length,
      transactions: transactions.length,
      lowerBound: packed.lowerBound,
      provenMinimal: transactions.length === packed.lowerBound,
      bindingLimit: packed.bindingLimit,
      totalFee,
    },
    skipped: { live, missing },
    transactions,
  };
}

interface PriceContext {
  source: string;
  passphrase: string;
  inclusionFee: string;
}

/** Simulates one batch. A batch the simulation rejects is split in two and tried again. */
interface PricedBatch {
  transactions: Array<Omit<PlanTransaction, "index">>;
  /** Keys the simulation dropped because they are no longer archived. */
  dropped: string[];
}

async function priceBatch(server: RpcLike, items: PackItem[], ctx: PriceContext): Promise<PricedBatch> {
  const keys = items.map((i) => xdr.LedgerKey.fromXDR(i.key, "base64"));
  const tx = buildRestoreTx({
    source: new Account(ctx.source, "0"),
    keys,
    networkPassphrase: ctx.passphrase,
    inclusionFee: ctx.inclusionFee,
  });
  const sim = await simulateRestore(server, tx, keys);
  if (!sim.ok) {
    if (items.length < 2) {
      throw new PlanSimulationError(`simulation rejected the entry ${items[0]?.key}: ${sim.error}`);
    }
    const mid = Math.ceil(items.length / 2);
    const first = await priceBatch(server, items.slice(0, mid), ctx);
    const second = await priceBatch(server, items.slice(mid), ctx);
    return { transactions: [...first.transactions, ...second.transactions], dropped: [...first.dropped, ...second.dropped] };
  }
  // The RPC drops keys that turned live since the state check.
  const kept = new Set(sim.footprintKeys);
  const left = items.filter((i) => kept.has(i.key));
  const dropped = items.filter((i) => !kept.has(i.key)).map((i) => i.key);
  if (left.length === 0) return { transactions: [], dropped };
  return {
    dropped,
    transactions: [
      {
        keys: left.map((i) => i.key),
        entries: left.length,
        writeBytes: sim.writeBytes,
        readBytes: sim.diskReadBytes,
        resourceFee: sim.resourceFee,
        inclusionFee: ctx.inclusionFee,
        totalFee: (BigInt(sim.resourceFee) + BigInt(ctx.inclusionFee)).toString(),
      },
    ],
  };
}

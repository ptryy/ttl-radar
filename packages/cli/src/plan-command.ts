import {
  createPlan,
  fetchExplorerKeys,
  formatPlanTable,
  parseKeyFile,
  planToJson,
  resolveNetwork,
  type NetworkName,
  type Plan,
} from "@ttl-radar/core";
import type { xdr } from "@stellar/stellar-sdk";
import type { CliDeps } from "./deps.js";
import { readJsonFile, writeTextFile } from "./files.js";

export interface PlanOptions {
  network: string;
  rpcUrl?: string;
  keys?: string;
  fromExplorer?: boolean;
  json?: string;
  showKeys?: boolean;
  inclusionFee?: string;
}

/** Builds and prints a plan. Reads the network, signs and sends nothing. */
export async function runPlanCommand(contractId: string, options: PlanOptions, deps: CliDeps): Promise<number> {
  if (options.keys && options.fromExplorer) {
    throw new Error("choose one key source: --keys <file> or --from-explorer, not both");
  }
  const net = resolveNetwork(options.network, options.rpcUrl);
  const network: NetworkName = net.name;

  let keys: xdr.LedgerKey[] = [];
  let keySource: Plan["keySource"] = "contract-only";
  if (options.keys) {
    const file = readJsonFile(options.keys, "key file");
    keys = parseKeyFile(file, contractId);
    const extra = file as { temporary?: unknown[]; balances?: unknown[] };
    if ((extra.temporary?.length ?? 0) > 0 || (extra.balances?.length ?? 0) > 0) {
      deps.stderr("The key file has temporary or balances lists. plan restores persistent entries only and ignores them. Use scan to check them.\n");
    }
    keySource = "key-file";
  } else if (options.fromExplorer) {
    const found = await fetchExplorerKeys(contractId, network, { fetchImpl: deps.fetchImpl });
    keys = found.keys;
    keySource = "stellar-expert";
    const d = found.dropped;
    deps.stderr(
      `StellarExpert: ${found.rowsRead} rows read, ${keys.length} persistent keys kept` +
        ` (dropped ${d.notPersistent} not persistent, ${d.otherContract} of another contract, ${d.invalid} invalid)\n`,
    );
    deps.stderr(
      found.rowsRead === 0
        ? "warning: StellarExpert returned no rows for this contract. The list may be empty or incomplete, so the plan covers only the instance and the code. Check the key list or use --keys.\n"
        : "warning: the StellarExpert list may be incomplete. The plan covers only the keys it returned.\n",
    );
  } else {
    deps.stderr("No key source given: only the instance and the contract code are checked. Add --keys or --from-explorer for data entries.\n");
  }

  const plan = await createPlan({
    rpc: deps.createRpc(net.rpcUrl),
    network,
    contractId,
    keys,
    keySource,
    inclusionFee: options.inclusionFee,
    now: deps.now,
    logger: { info: (m) => deps.stderr(`${m}\n`), warn: (m) => deps.stderr(`warning: ${m}\n`) },
  });

  deps.stdout(`${formatPlanTable(plan, { showKeys: options.showKeys })}\n`);
  if (options.json) {
    writeTextFile(options.json, planToJson(plan), "plan file");
    deps.stderr(`Plan written to ${options.json}\n`);
  }
  return 0;
}

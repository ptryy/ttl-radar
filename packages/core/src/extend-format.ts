// Plain text view of an extend plan, for the terminal. The JSON file is the full record.
import { stroopsToXlm } from "./fees.js";
import type { ExtendPlan } from "./extend-types.js";
import { ledgersToDays } from "./extend-target.js";
import { plainTable } from "./plan-format.js";

const SKIP_LABELS: Array<[keyof ExtendPlan["skipped"], string]> = [
  ["alreadyNearTarget", "already near the target"],
  ["archived", "archived (run restore first)"],
  ["expired", "expired temporary"],
  ["missing", "missing"],
  ["balances", "token balances (kept by another contract)"],
  ["unconfirmed", "TTL 0, live or archived not confirmed"],
  ["droppedBySimulation", "dropped by the simulation"],
];

export function formatExtendPlan(plan: ExtendPlan): string {
  const s = plan.summary;
  const t = plan.target;
  const out: string[] = [
    `Contract ${plan.contractId} on ${plan.network}, ledger ${plan.latestLedger}`,
    `Target: live until ledger ${t.liveUntilLedger}, about ${t.approxDate.slice(0, 10)} UTC (${t.ledgers} ledgers from now). Entries checked: ${s.keysChecked}. To extend: ${s.toExtend}.`,
    `Entries live until ledger ${t.nearTargetLedger} or later count as done (within ${ledgersToDays(t.skipWithinLedgers)} days of the target).`,
  ];
  const skips = SKIP_LABELS.filter(([name]) => plan.skipped[name].length > 0).map(
    ([name, label]) => `${plan.skipped[name].length} ${label}`,
  );
  out.push(skips.length > 0 ? `Skipped: ${skips.join(", ")}.` : "Skipped: none.");
  if (plan.skipped.archived.length > 0) {
    out.push("Archived entries need `restore` first, then run `extend` again.");
  }
  if (plan.transactions.length === 0) {
    out.push("", "Nothing to extend. No transaction is needed.");
    return out.join("\n");
  }
  const fewest = s.provenMinimal
    ? "the fewest possible"
    : `more than the lower bound of ${s.lowerBound}, because the simulation split a batch`;
  out.push(`Transactions: ${s.transactions} (${fewest}). Limit that binds: ${s.bindingLimit}.`, "");
  out.push(
    ...plainTable(
      ["Tx", "Entries", "Resource fee (XLM)", "Total fee (XLM)", "New live until, at least (ledger)", "About (UTC)"],
      plan.transactions.map((tx) => [
        String(tx.index),
        String(tx.entries),
        stroopsToXlm(tx.resourceFee),
        stroopsToXlm(tx.totalFee),
        String(t.liveUntilLedger),
        t.approxDate.slice(0, 16).replace("T", " "),
      ]),
    ),
  );
  out.push("", `Total fee: ${stroopsToXlm(s.totalFee)} XLM.`);
  return out.join("\n");
}

export function extendPlanToJson(plan: ExtendPlan): string {
  return `${JSON.stringify(plan, null, 2)}\n`;
}

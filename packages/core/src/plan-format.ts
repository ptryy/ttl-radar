// Plain text view of a plan, for the terminal. The JSON file is the full record.
import { stroopsToXlm } from "./fees.js";
import type { Plan } from "./types.js";

export interface FormatPlanOptions {
  /** List the ledger keys (XDR base64) under each transaction. */
  showKeys?: boolean;
}

function pad(text: string, width: number, right = false): string {
  return right ? text.padStart(width) : text.padEnd(width);
}

/** Left aligned first column, right aligned numbers, a rule under the header. */
export function plainTable(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => cells.map((c, i) => pad(c, widths[i] ?? 0, i > 0)).join("  ").trimEnd();
  return [line(header), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)];
}

export function formatPlanTable(plan: Plan, options: FormatPlanOptions = {}): string {
  const s = plan.summary;
  const out: string[] = [
    `Contract ${plan.contractId} on ${plan.network}, ledger ${plan.latestLedger}`,
    `Entries checked: ${s.keysChecked}. Archived: ${s.archived}. Live (skipped): ${s.live}. Missing: ${s.missing}.`,
  ];
  if (plan.transactions.length === 0) {
    out.push("", "Nothing is archived. No restore transaction is needed.");
    if (plan.keySource !== "key-file") {
      out.push(`This covers only the keys that were checked (${s.keysChecked}). Data entries that were not listed were not looked at.`);
    }
    return out.join("\n");
  }
  const fewest = s.provenMinimal
    ? "the fewest possible"
    : `more than the lower bound of ${s.lowerBound}, because the simulation split a batch`;
  out.push(`Transactions: ${s.transactions} (${fewest}). Limit that binds: ${s.bindingLimit}.`, "");
  out.push(
    ...plainTable(
      ["Tx", "Entries", "Resource fee (XLM)", "Total fee (XLM)"],
      plan.transactions.map((t) => [
        String(t.index),
        String(t.entries),
        stroopsToXlm(t.resourceFee),
        stroopsToXlm(t.totalFee),
      ]),
    ),
  );
  out.push("", `Total fee: ${stroopsToXlm(s.totalFee)} XLM. Nothing was signed or sent.`);
  if (options.showKeys) {
    for (const t of plan.transactions) {
      out.push("", `Keys of transaction ${t.index}:`, ...t.keys.map((k) => `  ${k}`));
    }
  }
  return out.join("\n");
}

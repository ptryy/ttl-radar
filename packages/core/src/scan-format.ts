// Plain text view of a scan, for the terminal. The JSON file is the full record.
import { xdr } from "@stellar/stellar-sdk";
import { keyFromBase64 } from "./ledger-keys.js";
import type { ScanEntry, ScanResult } from "./scan-types.js";

function ellipsis(text: string): string {
  return text.length <= 21 ? text : `${text.slice(0, 6)}...${text.slice(-12)}`;
}

/**
 * Short form of a ledger key for the table. A contract data key ends with its durability, and its
 * first bytes are the contract, so the ends of the full key look the same for every entry. The data
 * key itself (the ScVal) is what tells entries apart, so that part is shortened. The JSON has the full key.
 */
export function shortKey(key: string): string {
  try {
    const ledgerKey = keyFromBase64(key);
    if (ledgerKey.switch().value === xdr.LedgerEntryType.contractData().value) {
      return ellipsis(ledgerKey.contractData().key().toXDR("base64"));
    }
  } catch {
    // A key that does not decode is shown as it is, shortened.
  }
  return ellipsis(key);
}

export function shortContract(id: string): string {
  return `${id.slice(0, 4)}...${id.slice(-4)}`;
}

export function renderTable(header: string[], rows: string[][], rightFrom: number, rightTo: number): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => (i >= rightFrom && i <= rightTo ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0)))
      .join("  ")
      .trimEnd();
  return [line(header), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)];
}

function row(e: ScanEntry, noteNumber: number | undefined): string[] {
  return [
    e.state + (noteNumber === undefined ? "" : ` [${noteNumber}]`),
    e.kind,
    e.durability,
    e.ttlLedgers === null ? "-" : String(e.ttlLedgers),
    e.ttlDays === null ? "-" : e.ttlDays.toFixed(1),
    shortKey(e.key),
    shortContract(e.contract),
  ];
}

export function formatScanTable(scan: ScanResult): string {
  const s = scan.summary;
  const notes: string[] = [];
  const rows = scan.entries.map((e) => {
    if (e.note === undefined) return row(e, undefined);
    let n = notes.indexOf(e.note) + 1;
    if (n === 0) n = notes.push(e.note);
    return row(e, n);
  });
  const out = [
    `Contract ${scan.contractId} on ${scan.network}, ledger ${scan.latestLedger}. Key source: ${scan.keySources.join(", ")}.`,
    `Entries: ${s.entries}. Live: ${s.live}. Archived: ${s.archived}. Expired: ${s.expired}. Missing: ${s.missing}. TTL unknown: ${s.ttlUnknown}.`,
    "",
    ...renderTable(["State", "Kind", "Durability", "TTL (ledgers)", "TTL (days)", "Key", "Contract"], rows, 3, 4),
  ];
  if (notes.length > 0) out.push("", ...notes.map((n, i) => `[${i + 1}] ${n}`));
  out.push("", `Days are estimated at ${scan.ledgerSeconds} seconds per ledger. Nothing was signed or sent.`);
  return out.join("\n");
}

export function scanToJson(scan: ScanResult): string {
  return `${JSON.stringify(scan, null, 2)}\n`;
}

// Turns the target flag of `extend` into a number of ledgers and checks it against the network ceiling.
// Pure: the clock and the ceiling are arguments.
import { LEDGER_SECONDS } from "./scan-types.js";

export type TargetFlag =
  | { kind: "days"; text: string }
  | { kind: "ledgers"; text: string }
  | { kind: "date"; text: string };

export interface ExtendTarget {
  /** Ledgers from now that every entry should live, the `extendTo` of each transaction. */
  ledgers: number;
  /** The flag as the user wrote it, for the report. */
  requested: string;
}

const SECONDS_PER_DAY = 86_400;
const DAYS_TEXT = /^[0-9]{1,5}(\.[0-9]{1,3})?$/;
const LEDGERS_TEXT = /^[0-9]{1,12}$/;
const DATE_TEXT = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** Days for a number of ledgers, one decimal, for messages. */
export function ledgersToDays(ledgers: number): number {
  return Math.round(((ledgers * LEDGER_SECONDS) / SECONDS_PER_DAY) * 10) / 10;
}

/** Days written as text to ledgers, rounded up. */
function daysToLedgers(text: string, flagName: string): number {
  if (!DAYS_TEXT.test(text)) throw new Error(`${flagName} must be a number of days, for example 30`);
  // Whole thousandths of a day keep the arithmetic exact: 1.1 days is not 1.1 in binary.
  const milliDays = Math.round(Number(text) * 1000);
  return Math.ceil((milliDays * SECONDS_PER_DAY) / (LEDGER_SECONDS * 1000));
}

function dateToLedgers(text: string, now: Date): number {
  const m = DATE_TEXT.exec(text);
  const [y, mo, d] = [Number(m?.[1]), Number(m?.[2]), Number(m?.[3])];
  const midnight = Date.UTC(y, mo - 1, d);
  const valid = m !== null && new Date(midnight).toISOString().startsWith(text);
  if (!valid) throw new Error("--target-date must be a real date written YYYY-MM-DD");
  return Math.ceil((midnight - now.getTime()) / 1000 / LEDGER_SECONDS);
}

/** Default window for a days or ledgers target, in days. */
const DEFAULT_SKIP_WITHIN_DAYS = "1";

/** Share of the target a default window may take, so a short target keeps most of its length. */
const DEFAULT_WINDOW_SHARE = 0.1;

/**
 * Ledgers an entry may fall short of the target and still count as done. A second run starts at a later
 * ledger, so its target is a little further out than the first one, and without a window it would pay
 * again for entries the first run just extended. A date fixes the target ledger, so its default is 0:
 * a window would let an entry expire up to a day before the date. For days and ledgers the default is one
 * day, or a tenth of the target when that is shorter. Given: it must be 0 or more and less than the target.
 */
export function resolveSkipWithin(text: string | undefined, targetLedgers: number, kind: TargetFlag["kind"]): number {
  if (text === undefined) {
    if (kind === "date") return 0;
    return Math.min(daysToLedgers(DEFAULT_SKIP_WITHIN_DAYS, "--skip-within"), Math.floor(targetLedgers * DEFAULT_WINDOW_SHARE));
  }
  const ledgers = daysToLedgers(text, "--skip-within");
  if (ledgers >= targetLedgers) {
    throw new Error(`--skip-within (${ledgers} ledgers) must be shorter than the target (${targetLedgers} ledgers)`);
  }
  return ledgers;
}

/**
 * Resolves the target to ledgers. A day is 86,400 seconds, a ledger is LEDGER_SECONDS, and a date means
 * midnight UTC at the start of that date. Partial ledgers round up, so the entry never lives shorter.
 * Refuses a target that is not in the future, or longer than `maxEntryTtl - 1`, the most one
 * extension can reach.
 */
export function resolveTarget(flag: TargetFlag, maxEntryTtl: number, now: Date): ExtendTarget {
  let ledgers: number;
  if (flag.kind === "days") {
    ledgers = daysToLedgers(flag.text, "--target-days");
  } else if (flag.kind === "ledgers") {
    if (!LEDGERS_TEXT.test(flag.text)) throw new Error("--target-ledgers must be a positive whole number of ledgers");
    ledgers = Number(flag.text);
  } else {
    ledgers = dateToLedgers(flag.text, now);
  }
  if (!Number.isSafeInteger(ledgers) || ledgers <= 0) {
    throw new Error(
      flag.kind === "date" ? "--target-date is not in the future" : "the target must be more than 0 ledgers",
    );
  }
  const ceiling = maxEntryTtl - 1;
  if (ledgers > ceiling) {
    throw new Error(
      `the target is ${ledgers} ledgers (about ${ledgersToDays(ledgers)} days). The network allows at most ` +
        `${ceiling} ledgers (about ${ledgersToDays(ceiling)} days) from now`,
    );
  }
  return { ledgers, requested: `${flag.kind} ${flag.text}` };
}

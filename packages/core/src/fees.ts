// Fee amounts are kept as whole stroops (bigint) so no rounding can push a
// run over the fee ceiling. 1 XLM is 10^7 stroops.
const DECIMALS = 7;
const SCALE = 10n ** BigInt(DECIMALS);
const XLM_TEXT = /^(0|[1-9][0-9]{0,10})(\.[0-9]{1,7})?$/;
const STROOPS_TEXT = /^(0|[1-9][0-9]{0,18})$/;

/** Parses an XLM amount such as "5", "0.5" or "1.0000001" into stroops. */
export function xlmToStroops(text: string): bigint {
  const t = text.trim();
  if (!XLM_TEXT.test(t)) {
    // The value is not echoed: a mistyped flag could put a secret here.
    throw new Error(`the amount is not an XLM amount with at most ${DECIMALS} decimals`);
  }
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole as string) * SCALE + BigInt(frac.padEnd(DECIMALS, "0"));
}

/** Formats stroops as XLM with 7 decimals, for example "0.0123456". */
export function stroopsToXlm(stroops: bigint | string): string {
  const v = typeof stroops === "bigint" ? stroops : parseStroops(stroops);
  const sign = v < 0n ? "-" : "";
  const abs = v < 0n ? -v : v;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(DECIMALS, "0");
  return `${sign}${whole}.${frac}`;
}

/** Parses a non-negative whole number of stroops written as a decimal string. */
export function parseStroops(text: string): bigint {
  if (!STROOPS_TEXT.test(text)) {
    throw new Error("the value is not a whole number of stroops");
  }
  return BigInt(text);
}

export function sumStroops(values: Array<bigint | string>): bigint {
  return values.reduce<bigint>((acc, v) => {
    const n = typeof v === "bigint" ? v : parseStroops(v);
    if (n < 0n) throw new Error("a fee amount cannot be negative");
    return acc + n;
  }, 0n);
}

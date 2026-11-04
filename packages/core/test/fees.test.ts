import { describe, expect, it } from "vitest";
import { parseStroops, stroopsToXlm, sumStroops, xlmToStroops } from "../src/fees.js";

describe("fee amounts", () => {
  it("RS-03 (building block) parses --max-total-fee in XLM into exact stroops", () => {
    expect(xlmToStroops("5")).toBe(50_000_000n);
    expect(xlmToStroops("0.5")).toBe(5_000_000n);
    expect(xlmToStroops("1.0000001")).toBe(10_000_001n);
    expect(xlmToStroops("0")).toBe(0n);
    expect(xlmToStroops(" 2.25 ")).toBe(22_500_000n);
  });

  it("RS-03 (building block) rejects amounts that cannot be exact", () => {
    for (const bad of ["", "-1", "1.00000001", "1e3", "abc", "01", ".5", "5.", "1,5", "123456789012"]) {
      expect(() => xlmToStroops(bad)).toThrow(/XLM amount/);
    }
  });

  it("formats stroops as XLM with 7 decimals", () => {
    expect(stroopsToXlm(123456n)).toBe("0.0123456");
    expect(stroopsToXlm("50000000")).toBe("5.0000000");
    expect(stroopsToXlm(0n)).toBe("0.0000000");
  });

  it("parses and sums stroop strings", () => {
    expect(parseStroops("5844")).toBe(5844n);
    expect(() => parseStroops("1.5")).toThrow();
    expect(() => parseStroops("-3")).toThrow();
    expect(sumStroops(["1", 2n, "3"])).toBe(6n);
    expect(() => sumStroops(["10", -100n])).toThrow(/negative/);
  });

  it("SG-02 (fee part) error messages do not repeat the input", () => {
    const secretLike = "sbad-value-shaped-like-a-secret";
    expect(() => xlmToStroops(secretLike)).toThrow();
    try {
      xlmToStroops(secretLike);
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(secretLike);
    }
  });
});

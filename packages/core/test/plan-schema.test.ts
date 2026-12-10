/* eslint-disable @typescript-eslint/no-explicit-any -- tests edit raw plan JSON */
import { Address, Networks, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PlanValidationError, planToJson, validatePlan } from "../src/plan-schema.js";
import type { Plan } from "../src/types.js";

const contract = "CACMNZBRXBK4ZSP5ARZAIRFANQ3NRMQUJQQNNLFGEJ3FKQ2U5NFU2NL6";
const other = "CAKZQREPH5K56462DU63NORTOKQE5EXEUXGT3LR5RSWN3RASSKJ66S25";

function dataKey(i: number, id = contract, durability = xdr.ContractDataDurability.persistent()): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvU32(i), durability }),
  ).toXDR("base64");
}

const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 7) })).toXDR("base64");

function samplePlan(): Plan {
  return {
    version: 1,
    tool: "ttl-radar",
    network: "testnet",
    networkPassphrase: Networks.TESTNET,
    contractId: contract,
    createdAt: "2026-10-29T15:00:00.000Z",
    latestLedger: 5452400,
    keySource: "key-file",
    limits: {
      txMaxDiskReadEntries: 200,
      txMaxDiskReadBytes: 200000,
      txMaxWriteLedgerEntries: 200,
      txMaxWriteBytes: 132096,
      txMaxFootprintEntries: 400,
      txMaxSizeBytes: 132096,
      contractDataEntrySizeBytes: 65536,
      ledgerSeq: 5452400,
    },
    summary: {
      keysChecked: 4,
      archived: 3,
      live: 1,
      missing: 0,
      transactions: 2,
      lowerBound: 1,
      provenMinimal: false,
      bindingLimit: "entries",
      totalFee: "12000",
    },
    skipped: { live: [dataKey(9)], missing: [] },
    transactions: [
      { index: 1, keys: [codeKey, dataKey(1)], entries: 2, writeBytes: 900, readBytes: 900, resourceFee: "5900", inclusionFee: "100", totalFee: "6000" },
      { index: 2, keys: [dataKey(2)], entries: 1, writeBytes: 300, readBytes: 300, resourceFee: "5900", inclusionFee: "100", totalFee: "6000" },
    ],
  };
}

function edited(change: (p: Record<string, any>) => void): unknown {
  const p = JSON.parse(planToJson(samplePlan()));
  change(p);
  return p;
}

describe("plan file validation", () => {
  it("CL-02 (building block) a plan written by planToJson validates and round trips", () => {
    const plan = samplePlan();
    const back = validatePlan(JSON.parse(planToJson(plan)));
    expect(back).toEqual(plan);
  });

  it("RS-08 accepts the footprint entry limit as the binding limit name", () => {
    const plan = validatePlan(edited((p) => { p.summary.bindingLimit = "footprintEntries"; }));
    expect(plan.summary.bindingLimit).toBe("footprintEntries");
  });

  it("RS-08 drops unknown fields", () => {
    const back = validatePlan(edited((p) => { p.extra = "x"; p.transactions[0].note = "y"; }));
    expect(back).not.toHaveProperty("extra");
    expect(back.transactions[0]).not.toHaveProperty("note");
  });

  const rejects: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ["wrong network passphrase", (p) => { p.networkPassphrase = Networks.PUBLIC; }, /networkPassphrase/],
    ["unknown network", (p) => { p.network = "futurenet"; }, /network/],
    ["bad contract id", (p) => { p.contractId = "GABC"; }, /contractId/],
    ["key of another contract", (p) => { p.transactions[1].keys = [dataKey(2, other)]; }, /belongs to/],
    ["temporary key", (p) => { p.transactions[1].keys = [dataKey(2, contract, xdr.ContractDataDurability.temporary())]; }, /not persistent/],
    ["key that is not XDR", (p) => { p.transactions[1].keys = ["not-xdr"]; }, /ledger key/],
    ["account key", (p) => { p.transactions[1].keys = [xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: xdr.PublicKey.publicKeyTypeEd25519(Buffer.alloc(32)) })).toXDR("base64")]; }, /only contract data and code/],
    ["duplicate key across transactions", (p) => { p.transactions[1].keys = [p.transactions[0].keys[1]]; }, /more than once/],
    ["empty batch", (p) => { p.transactions[1].keys = []; p.transactions[1].entries = 0; }, /entries|empty/],
    ["entries count edited", (p) => { p.transactions[0].entries = 5; }, /entries/],
    ["negative fee", (p) => { p.transactions[0].resourceFee = "-1"; }, /stroops/],
    ["fee as a number", (p) => { p.transactions[0].inclusionFee = 100; }, /string/],
    ["fee total edited", (p) => { p.transactions[0].totalFee = "1"; }, /resource fee plus/],
    ["summary total edited", (p) => { p.summary.totalFee = "1"; }, /sum of the transaction fees/],
    ["summary transaction count edited", (p) => { p.summary.transactions = 1; }, /transaction list/],
    ["index out of order", (p) => { p.transactions[1].index = 5; }, /index/],
    ["limit missing", (p) => { delete p.limits.txMaxWriteBytes; }, /limits.txMaxWriteBytes/],
    ["version 2", (p) => { p.version = 2; }, /version/],
    ["createdAt that is not strict ISO", (p) => { p.createdAt = "1"; }, /createdAt/],
    ["createdAt with terminal escapes", (p) => { p.createdAt = "2026-10-29 (\u001b]0;x\u0007\u001b[2J)"; }, /createdAt/],
    ["second contract code key", (p) => { p.transactions[1].keys = [xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 8) })).toXDR("base64")]; }, /more than one contract code key/],
    ["fee over the 32-bit fee field", (p) => { p.transactions[0].resourceFee = "4294967296"; p.transactions[0].totalFee = "4294967396"; }, /larger than one transaction fee/],
    ["zero inclusion fee", (p) => { p.transactions[0].inclusionFee = "0"; p.transactions[0].totalFee = "5900"; }, /at least 1 stroop/],
    ["key in both a skipped list and a transaction", (p) => { p.skipped.live = [p.transactions[1].keys[0]]; }, /more than once/],
    ["summary.live edited", (p) => { p.summary.live = 7; }, /summary.live/],
    ["summary.keysChecked edited", (p) => { p.summary.keysChecked = 99; }, /keysChecked/],
    ["summary.archived edited", (p) => { p.summary.archived = 2; }, /summary.archived/],
    ["limits lower than a batch", (p) => { p.limits.txMaxWriteLedgerEntries = 1; }, /more entries than the limits/],
    ["unknown key source", (p) => { p.keySource = "guess"; }, /keySource/],
    ["non-canonical base64 key", (p) => { p.transactions[1].keys = [p.transactions[1].keys[0].replace(/=*$/, "")]; }, /canonical|ledger key/],
    ["key that is too long", (p) => { p.transactions[1].keys = ["A".repeat(4096)]; }, /too long/],
  ];
  for (const [name, change, pattern] of rejects) {
    it(`RS-08 rejects a plan with ${name}`, () => {
      expect(() => validatePlan(edited(change))).toThrow(PlanValidationError);
      expect(() => validatePlan(edited(change))).toThrow(pattern);
    });
  }

  it("RS-08 caps the key count across every list of the plan", () => {
    const many = Array.from({ length: 60_000 }, (_, i) => dataKey(1000 + i));
    const plan = edited((p) => { p.skipped.live = many.slice(0, 30_000); p.skipped.missing = many.slice(30_000); p.transactions[1].keys = many.slice(0, 50_000); });
    expect(() => validatePlan(plan)).toThrow(/over 100000 keys/);
  });

  it("RS-08 rejects values that are not a plan", () => {
    for (const v of [null, [], "plan", 3]) expect(() => validatePlan(v)).toThrow(PlanValidationError);
  });
});

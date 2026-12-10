#!/usr/bin/env node
/* global console, URL */
// Writes the key files of the two sprint 2 testnet contracts and prints their live state.
// Keys are Item(n), a Vec of the symbol Item and a u32, as the test contract stores them.
// Needs the core package compiled (pnpm compile). Read only: nothing is signed or sent.
// Usage: node scripts/sprint2-keys-and-state.mjs
import { createRequire } from "node:module";
import { writeFile, mkdir } from "node:fs/promises";

const require = createRequire(new URL("../packages/core/package.json", import.meta.url));
const { xdr, rpc } = require("@stellar/stellar-sdk");
const core = await import(new URL("../packages/core/lib/index.js", import.meta.url));

const RPC_URL = "https://soroban-testnet.stellar.org";
const CONTRACTS = [
  { name: "extend-big", id: "CCUKXV2E63U3LVREZWELPLT5QKBCYFCYOT4OAREFIA4RTJ66UUU7FOPF", count: 600 },
  { name: "check-soon", id: "CBTY5LMGV77MIZXFWPYVJCTXESPHCGP2TG5AB6GHAF3MYHCUKXCX6PLA", count: 40 },
];

function itemKey(n) {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Item"), xdr.ScVal.scvU32(n)]);
}

const server = new rpc.Server(RPC_URL);
await mkdir(new URL("../evidence/sprint2/keys/", import.meta.url), { recursive: true });
for (const { name, id, count } of CONTRACTS) {
  const persistent = Array.from({ length: count }, (_, n) => ({ xdr: itemKey(n).toXDR("base64") }));
  await writeFile(
    new URL(`../evidence/sprint2/keys/${name}.keys.json`, import.meta.url),
    JSON.stringify({ persistent }, null, 2) + "\n",
  );
  const keys = core.parseKeyFile({ persistent }, id);
  const { latestLedger, states } = await core.readEntryStates(server, keys);
  const live = states.filter((s) => s.status === "live");
  const untilValues = states.map((s) => s.liveUntilLedgerSeq).filter((v) => v !== undefined);
  const instance = await core.readInstance(server, id);
  console.log(
    JSON.stringify({
      name,
      latestLedger,
      keys: keys.length,
      live: live.length,
      other: states.length - live.length,
      entryBytes: states.reduce((sum, s) => sum + (s.entryBytes ?? 0), 0),
      keyBytes: states.reduce((sum, s) => sum + s.keyBytes, 0),
      minLiveUntil: Math.min(...untilValues),
      maxLiveUntil: Math.max(...untilValues),
      instanceLiveUntil: instance.state.liveUntilLedgerSeq,
    }),
  );
}

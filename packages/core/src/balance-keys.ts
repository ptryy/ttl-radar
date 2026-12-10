// Balance keys of a token contract, in the layout the Stellar Asset Contract uses.
import { Address, xdr } from "@stellar/stellar-sdk";
import { assertContractId, contractDataKey } from "./ledger-keys.js";

/**
 * The persistent contract data key in `tokenContractId` that holds the balance of `holderContractId`:
 * the key is Vec[Symbol("Balance"), Address(holder)]. Other token contracts may store balances
 * differently. List their keys as persistent keys in a scan of that token instead.
 */
export function balanceKey(tokenContractId: string, holderContractId: string): xdr.LedgerKey {
  assertContractId(holderContractId);
  const scVal = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), new Address(holderContractId).toScVal()]);
  return contractDataKey(tokenContractId, scVal);
}

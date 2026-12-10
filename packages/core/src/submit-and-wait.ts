// Sends a signed transaction and waits for its result. Shared by every command that sends.
import { rpc, type Transaction } from "@stellar/stellar-sdk";
import type { RpcLike } from "./types.js";

export interface WaitOptions {
  waitTimeoutMs?: number;
  pollIntervalMs?: number;
}

export function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "unknown error";
}

export interface SubmitOutcome {
  status: "SUCCESS" | "FAILED" | "UNKNOWN" | "REJECTED";
  hash: string;
  reason: string;
  feeCharged?: bigint;
  ledger?: number;
}

export async function submitAndWait(
  server: RpcLike,
  tx: Transaction,
  input: WaitOptions,
  sleep: (ms: number) => Promise<void>,
  onHash: (hash: string) => void,
): Promise<SubmitOutcome> {
  const hash = tx.hash().toString("hex");
  // The hash is known before the send, so it is reported even if the send call throws.
  onHash(hash);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    const code = sent.errorResult?.result().switch().name ?? sent.status;
    return { status: "REJECTED", hash, reason: `the network did not accept the transaction (${code})` };
  }
  const deadline = Date.now() + (input.waitTimeoutMs ?? 90_000);
  while (Date.now() < deadline) {
    let got: rpc.Api.GetTransactionResponse;
    try {
      got = await server.getTransaction(hash);
    } catch {
      // A rate limit or a dropped connection must not lose the hash. Ask again until the deadline.
      await sleep(input.pollIntervalMs ?? 2_000);
      continue;
    }
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { status: "SUCCESS", hash, reason: "", feeCharged: feeOf(got), ledger: got.ledger };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      const code = got.resultXdr.result().switch().name;
      return { status: "FAILED", hash, reason: `the transaction failed on the network (${code})`, feeCharged: feeOf(got), ledger: got.ledger };
    }
    await sleep(input.pollIntervalMs ?? 2_000);
  }
  return {
    status: "UNKNOWN",
    hash,
    reason: "no result before the timeout. Run the same command again: it reads the entry state first and does not pay twice",
  };
}

function feeOf(got: rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse): bigint {
  return BigInt(got.resultXdr.feeCharged().toString());
}

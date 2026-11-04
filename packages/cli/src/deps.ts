// Everything the commands take from the outside world, so tests can replace it.
import { rpc } from "@stellar/stellar-sdk";
import type { RpcLike } from "@ttl-radar/core";

export interface CliDeps {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Record<string, string | undefined>;
  createRpc: (url: string) => RpcLike;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export function defaultDeps(): CliDeps {
  return {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    env: process.env,
    createRpc: (url) => new rpc.Server(url, { allowHttp: url.startsWith("http://") }),
  };
}

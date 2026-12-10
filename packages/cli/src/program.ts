import { Command, CommanderError } from "commander";
import type { Signer } from "@ttl-radar/core";
import { defaultDeps, type CliDeps } from "./deps.js";
import { sanitizeOutput } from "./sanitize-output.js";
import { runPlanCommand } from "./plan-command.js";
import { runCheckCommand } from "./check-command.js";
import { runScanCommand } from "./scan-command.js";
import { runExtendCommand } from "./extend-command.js";
import { EXIT_FAILED, runRestoreCommand } from "./restore-command.js";

/** Parses the arguments, runs one command and returns the exit code. Never throws. */
export async function runCli(argv: string[], overrides: Partial<CliDeps> = {}): Promise<number> {
  const raw: CliDeps = { ...defaultDeps(), ...overrides };
  let redact = (text: string): string => text;
  let exitCode = 0;
  // Every byte printed goes through the signer's redaction and then the key pattern and control character filter.
  const clean = (text: string): string => sanitizeOutput(redact(text));
  const deps: CliDeps = { ...raw, stdout: (t) => raw.stdout(clean(t)), stderr: (t) => raw.stderr(clean(t)) };

  const program = new Command();
  program
    .name("ttl-radar")
    .description("Scan Soroban contract entries for archival, and plan and run restores that are too large for one transaction")
    .exitOverride()
    .configureOutput({
      writeOut: (text) => deps.stdout(text),
      writeErr: (text) => deps.stderr(text),
    });

  program
    .command("plan")
    .description("Show which entries are archived, the transactions a restore needs and the fee of each. Signs nothing.")
    .argument("<contract-id>", "contract ID (C...)")
    .requiredOption("--network <name>", "mainnet or testnet")
    .option("--rpc-url <url>", "Soroban RPC endpoint, default from the network")
    .option("--keys <file>", "key file with the contract's persistent data keys")
    .option("--from-explorer", "read the data keys from the StellarExpert API instead of a key file")
    .option("--json <file>", "write the plan as JSON, the input of restore")
    .option("--show-keys", "list the ledger keys of every transaction in the table")
    .option("--inclusion-fee <stroops>", "inclusion fee of each transaction in stroops")
    .action(async (contractId: string, options) => {
      exitCode = await runPlanCommand(contractId, options, deps);
    });

  program
    .command("scan")
    .description("List a contract's entries by urgency with their TTL. Reads the network, signs nothing.")
    .argument("<contract-id>", "contract ID (C...)")
    .requiredOption("--network <name>", "mainnet or testnet")
    .option("--rpc-url <url>", "Soroban RPC endpoint, default from the network")
    .option("--keys <file>", 'key file with "persistent", "temporary" and "balances" lists')
    .option("--keys-url <url>", "an indexer that serves the same key file as JSON (https only)")
    .option("--from-explorer", "also read persistent data keys from the StellarExpert API")
    .option("--json <file>", "write the scan as JSON, or - for standard output")
    .action(async (contractId: string, options) => {
      exitCode = await runScanCommand(contractId, options, deps);
    });

  program
    .command("check")
    .description("Check a contract's TTLs against thresholds and alert by webhook or Telegram. Exit 2 for warn, 3 for critical. Signs nothing.")
    .argument("<contract-id>", "contract ID (C...)")
    .requiredOption("--network <name>", "mainnet or testnet")
    .option("--rpc-url <url>", "Soroban RPC endpoint, default from the network")
    .option("--keys <file>", 'key file with "persistent", "temporary" and "balances" lists')
    .option("--keys-url <url>", "an indexer that serves the same key file as JSON (https only)")
    .option("--from-explorer", "also read persistent data keys from the StellarExpert API")
    .option("--warn-days <days>", "warn when an entry has this many days left or fewer", "30")
    .option("--critical-days <days>", "critical when an entry has this many days left or fewer", "7")
    .option("--webhook-url <url>", "POST the alert as JSON to this address (https only)")
    .option("--telegram", "send the alert to Telegram, from TTL_RADAR_TELEGRAM_BOT_TOKEN and TTL_RADAR_TELEGRAM_CHAT_ID")
    .option("--state-file <file>", "remember the last alert here, so the same alert is not sent twice")
    .option("--fail-on <level>", "lowest level that gives a non-zero exit code: warn or critical", "warn")
    .option("--json <file>", "write the check as JSON, or - for standard output")
    .action(async (contractId: string, options) => {
      exitCode = await runCheckCommand(contractId, options, deps, (fn) => {
        redact = fn;
      });
    });

  program
    .command("restore")
    .description("Run a plan: simulate, sign and send each transaction, or export them unsigned.")
    .argument("<plan-file>", "plan JSON written by `plan --json`")
    .option("--network <name>", "mainnet or testnet, must match the plan. Required for a mainnet plan")
    .option("--rpc-url <url>", "Soroban RPC endpoint, default from the plan's network")
    .option("--max-total-fee <xlm>", "stop before the total fee would pass this amount, in XLM")
    .option("--secret-file <file>", "file with the signing key, otherwise TTL_RADAR_SECRET is used")
    .option("--unsigned", "export each transaction as unsigned XDR instead of sending it")
    .option("--source <public-key>", "source account of the exported transactions (with --unsigned)")
    .option("--out <file>", "write the unsigned transactions to this file (with --unsigned)")
    .option("--inclusion-fee <stroops>", "inclusion fee of each transaction in stroops, replaces the plan value")
    .option("--tx-timeout <seconds>", "seconds each transaction stays valid, default 300 (3600 with --unsigned)")
    .action(async (planFile: string, options) => {
      exitCode = await runRestoreCommand(planFile, options, deps, (signer: Signer) => {
        redact = (text) => signer.redact(text);
      });
    });

  program
    .command("extend")
    .description("Raise the TTL of live entries to a target, in the fewest transactions. Use --dry-run to only plan.")
    .argument("<contract-id>", "contract ID (C...)")
    .requiredOption("--network <name>", "mainnet or testnet")
    .option("--target-days <days>", "live for this many days from now")
    .option("--target-ledgers <ledgers>", "live for this many ledgers from now")
    .option("--target-date <YYYY-MM-DD>", "live until midnight UTC at the start of this date")
    .option("--skip-within <days>", "an entry live until within this many days of the target counts as done. Default 0 for --target-date, else the smaller of 1 day and 10% of the target")
    .option("--rpc-url <url>", "Soroban RPC endpoint, default from the network")
    .option("--keys <file>", 'key file with "persistent", "temporary" and "balances" lists')
    .option("--keys-url <url>", "an indexer that serves the same key file as JSON (https only)")
    .option("--from-explorer", "also read persistent data keys from the StellarExpert API")
    .option("--dry-run", "plan and price the transactions, sign and send nothing, no secret needed")
    .option("--source <public-key>", "source account of the simulations (with --dry-run)")
    .option("--max-total-fee <xlm>", "stop before the total fee would pass this amount, in XLM. Required to send on mainnet")
    .option("--secret-file <file>", "file with the signing key, otherwise TTL_RADAR_SECRET is used")
    .option("--inclusion-fee <stroops>", "inclusion fee of each transaction in stroops")
    .option("--tx-timeout <seconds>", "seconds each transaction stays valid, default 300")
    .option("--json <file>", "write the plan as JSON")
    .action(async (contractId: string, options) => {
      exitCode = await runExtendCommand(contractId, options, deps, (signer: Signer) => {
        redact = (text) => signer.redact(text);
      });
    });

  try {
    await program.parseAsync(argv, { from: "user" });
    return exitCode;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode;
    const message = err instanceof Error ? err.message : "unknown error";
    deps.stderr(`error: ${redact(message)}\n`);
    return EXIT_FAILED;
  }
}

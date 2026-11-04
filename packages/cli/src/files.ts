// Reads and writes the files the commands use. Input files are untrusted, so size is capped before parsing.
import { readFileSync, statSync, writeFileSync } from "node:fs";

/** A plan with 100,000 keys is about 20 MB, so this is far above any real file. */
export const MAX_INPUT_FILE_BYTES = 64 * 1024 * 1024;

export function readJsonFile(path: string, what: string): unknown {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new Error(`cannot read the ${what} at ${path}`);
  }
  if (size > MAX_INPUT_FILE_BYTES) {
    throw new Error(`the ${what} at ${path} is larger than ${MAX_INPUT_FILE_BYTES} bytes`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new Error(`the ${what} at ${path} is not valid JSON`);
  }
}

export function writeTextFile(path: string, text: string, what: string): void {
  try {
    writeFileSync(path, text, { encoding: "utf8" });
  } catch {
    throw new Error(`cannot write the ${what} to ${path}`);
  }
}

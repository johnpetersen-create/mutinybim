// SPDX-License-Identifier: Apache-2.0

/** Local replay of a model saved by npm run example -- thermal-design-day-receipt. */
import { readFile } from "node:fs/promises";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { HttpThermalSolver } from "@permitzip/bim-pack-thermal";

async function main(): Promise<void> {
  const file = process.argv[2];
  const portArg = process.argv[3] ?? "8090";
  const port = Number(portArg);
  if (!file || !/^\d+$/.test(portArg) || !Number.isInteger(port) || port < 1 || port > 65_535 || process.argv.length > 4) {
    throw new Error("Usage: node --import tsx services/thermal-worker/examples/design-day-receipt.mts <saved-model.json> [local-worker-port]");
  }
  const model = JSON.parse(await readFile(file, "utf8")) as ModelState;
  installFirstPartyAddOns();
  const result = await new HttpThermalSolver({ endpoint: "http://127.0.0.1:" + port }).solve({ model });
  if (!result.nativeDesignDayReceipt) throw new Error(result.error ?? "The local worker did not report native design-day evidence.");
  process.stdout.write(JSON.stringify(result.nativeDesignDayReceipt, null, 2) + "\n");
  if (result.nativeDesignDayReceipt.state !== "read_back") process.exitCode = 1;
}

main().catch((err: unknown) => {
  process.stderr.write((err instanceof Error ? err.message : String(err)) + "\n");
  process.exitCode = 1;
});

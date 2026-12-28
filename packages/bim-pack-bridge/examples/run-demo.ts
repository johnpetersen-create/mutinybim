/**
 * Runs the curved viaduct demo and prints its report.
 * Optional `--out <dir>` writes `bridge-viaduct-demo.model.json` and `bridge-viaduct-demo.ifc`.
 *
 * Run from the repo root:
 *   node node_modules/tsx/dist/cli.mjs packages/bim-pack-bridge/examples/run-demo.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeDemoText, runBridgeDemo } from "./viaduct-demo";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outDir = outIdx >= 0 ? args[outIdx + 1] : undefined;

const report = runBridgeDemo();
console.log(bridgeDemoText(report));

if (outDir) {
  mkdirSync(outDir, { recursive: true });
  const modelPath = join(outDir, "bridge-viaduct-demo.model.json");
  const ifcPath = join(outDir, "bridge-viaduct-demo.ifc");
  writeFileSync(modelPath, `${JSON.stringify(report.baselineModel, null, 2)}\n`, "utf8");
  writeFileSync(ifcPath, report.ifcText, "utf8");
  console.log(`\nSaved model: ${modelPath}`);
  console.log(`Saved IFC 4.3: ${ifcPath}`);
}

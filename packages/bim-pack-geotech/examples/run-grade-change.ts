/**
 * Prints the example's contacts and cover. `--out <dir>` also writes the two sections as SVG.
 *
 * Run from the repo root:
 *   node node_modules/tsx/dist/cli.mjs packages/bim-pack-geotech/examples/run-grade-change.ts --out mutinybim-examples
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logText } from "../src";
import { runGradeChange } from "./grade-change";

const at = process.argv.indexOf("--out");
const dir = at < 0 ? undefined : process.argv[at + 1];
for (const [when, { readout, svg }] of Object.entries(runGradeChange())) {
  const grade = readout.grade.status === "read" ? logText(readout.grade.elevationMm, "m") : readout.grade.reason;
  console.log(`${when}: proposed grade ${grade}`);
  for (const c of readout.contacts) {
    console.log(`  ${c.above} / ${c.below}: contact ${c.elevationMm === null ? "not placed" : logText(c.elevationMm, "m")}, cover ${c.coverMm === null ? "not known" : logText(c.coverMm, "m")}`);
  }
  if (!dir) continue;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `boring-section-${when}.svg`);
  writeFileSync(file, svg, "utf8");
  console.log(`  ${file}`);
}

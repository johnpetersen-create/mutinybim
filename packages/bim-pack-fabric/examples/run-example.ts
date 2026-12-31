/**
 * Runs the four-corner cable-net sail example via `fabric.force_density`.
 *
 * Run from the repo root:
 *   node node_modules/tsx/dist/cli.mjs packages/bim-pack-fabric/examples/run-example.ts
 */
import { formatFourCornerSailReport, runFourCornerSailExample } from "./four-corner-sail";

const report = runFourCornerSailExample();
console.log(formatFourCornerSailReport(report));

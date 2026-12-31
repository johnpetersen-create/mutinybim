/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** What a script edit does to a wall's recess is in both answers an assistant reads: `bim_run_script` and `bim_apply_output`. */
import { resolve } from "node:path";
import type { ModelState, Wall } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { runScriptThroughCoreTools } from "../src/examples";
import { withSuiteRunner } from "../testing/local-runner";

const repoRoot = resolve(__dirname, "../../..");
const runner = withSuiteRunner(repoRoot);

function model(): ModelState {
  const m = twoLevels("wall-recess-answers");
  m.ok({ type: "create_element", kind: "wall", elementId: "w", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  return { ...m.head, elements: { ...m.head.elements, w: { ...(m.head.elements.w as Wall), cuts: [{ id: "r", kind: "recess", face: "left", fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100 }] } } };
}
const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall", "opening"] }, parameters: {}, run(ctx) {
  ctx.edit({ type: "set_element_thickness", elementIds: ["w"], thicknessMm: 90 });
  ctx.label("Thin the wall");
} });`;

it("says a recess is no longer cut in the preview and in the saved answer", async () => {
  const run = await runScriptThroughCoreTools(model(), source, { repoRoot, runner, apply: true, acceptReports: true });
  if (!run.ok) throw new Error(JSON.stringify([run.checked, run.preview, run.applied]));
  const words = "Recess r in Wall w is no longer cut, because it would leave almost no wall behind it";
  expect(run.preview).toMatchObject({ status: "previewed", report: [{ label: "Warning: wall recesses this script changed", value: expect.stringContaining(words) }] });
  expect(run.applied).toMatchObject({ status: "saved", summary: expect.arrayContaining([expect.stringContaining(words)]), message: expect.stringContaining(words) });
  expect((run.model.elements.w as Wall).cuts).toHaveLength(1);
}, 120_000);

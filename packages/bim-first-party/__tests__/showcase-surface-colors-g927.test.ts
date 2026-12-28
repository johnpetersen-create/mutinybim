/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase G-927: one rack prints in its materials' colors, in gray, and as lines. */
import { buildSheetSceneFor, buildViewScene, sheetProof, validateModel, type Primitive } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";
import { SURFACE_COLORS_SHEET } from "../src/seed/showcase-surface-colors";

const model = createShowcaseDemoModel("showcase-g927");
type Fill = Extract<Primitive, { kind: "fill" }>;
const fills = (viewId: string) => buildViewScene(model, viewId).scene.primitives.filter((p): p is Fill => p.kind === "fill");

it("fills the same surfaces in color and in gray, and leaves the line view bare", () => {
  const [color, gray] = [fills("view-g927-material"), fills("view-g927-gray")];
  expect(color.length).toBeGreaterThan(10);
  expect(gray.map((p) => p.points)).toEqual(color.map((p) => p.points));
  expect(color.every((p) => p.color !== undefined)).toBe(true);
  expect(gray.every((p) => p.color === undefined)).toBe(true);
  // Both agree on how light each surface is, and on which are glass.
  expect(gray.map((p) => [p.grey, p.opacity])).toEqual(color.map((p) => [p.grey, p.opacity]));
  expect(color.some((p) => p.opacity !== undefined && p.opacity < 1)).toBe(true);
  expect(fills("view-g927-lines").filter((p) => p.grey < 1)).toEqual([]);
});

it("has nothing to fix on the sheet or in its part, and gives no other sample a building to stand in", () => {
  expect(JSON.stringify(buildSheetSceneFor(model, SURFACE_COLORS_SHEET, { projectName: "Showcase" }))).toContain("G-927");
  expect(sheetProof(model, SURFACE_COLORS_SHEET).findings).toEqual([]);
  const engine = new LintEngine();
  engine.build(model, []);
  const mine = (ids: readonly string[]) => ids.some((id) => id.startsWith("g927-") || id === SURFACE_COLORS_SHEET);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, projectName: "Showcase" }).filter((f) => mine(f.elementIds));
  expect(findings.map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  expect(validateModel(model).filter((i) => mine(i.elementIds ?? []))).toEqual([]);
  // A floor within 200 ft of a part is read as its building.
  expect(Object.values(model.elements).filter((el) => el.id.startsWith("g927-")).map((el) => el.kind)).not.toContain("slab");
}, 60_000);

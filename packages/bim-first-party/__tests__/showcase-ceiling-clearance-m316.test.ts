// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase M-316: ducts under sloped and stepped ceilings. The clearance check
 * reports the level duct at the low end it goes out through and the one 1 in.
 * under a step, and leaves the one that falls with its ceiling and the one
 * that goes through an opening alone.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { CEILING_CLEARANCE_FINDINGS, CEILING_CLEARANCE_GROUP, CEILING_CLEARANCE_IDS, CEILING_CLEARANCE_SHEET } from "../src/seed/showcase-ceiling-clearance";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-m316");
const strip = new Set<string>([...CEILING_CLEARANCE_IDS.ceilings, ...CEILING_CLEARANCE_IDS.ducts]);

describe("Showcase M-316: ducts under sloped and stepped ceilings", () => {
  const found = withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["duct-ceiling-clearance", "clash-hard", "clash-soft"] }).filter((f) => f.elementIds.some((id) => strip.has(id)));
  });

  it("reports the duct out through the low end and the one under the step, and nothing else", () => {
    expect(found.map((f) => [f.rule, ...f.elementIds].sort())).toEqual(CEILING_CLEARANCE_FINDINGS.map((ids) => ["duct-ceiling-clearance", ...ids].sort()));
    const about = (duct: string) => found.find((f) => f.elementIds.some((id) => id === duct))?.message ?? "";
    // The one that falls with its ceiling really slopes.
    const falls = model.elements["m316-duct-2-s2"];
    expect(falls?.kind === "run_segment" && Math.round(falls.start.z - falls.end.z)).toBeGreaterThan(900);
    expect(about("m316-duct-1-s1")).toMatch(/^At the worst place the ceiling is at 9'-1 1\/2", 0'-10 1\/2" below the run's top: drop the run to 8'-11 1\/2" or lower here/);
    expect(about("m316-duct-4-s1")).toMatch(/^The run's top is 0'-1" under the ceiling at 10'-1"/);
  });

  it("prints both ends of a sloped ceiling's height, in a tag at its low end and in the plan's own words", () => {
    const words = buildSheetSceneFor(model, CEILING_CLEARANCE_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text.replace(/\u00a0/g, " ")] : []));
    expect(words.filter((w) => /" TO |± TO /.test(w))).toEqual(["7'-4 3/16\"± TO 11'-8 3/8\"", "9'-0\" TO 11'-0\""]);
    for (const rise of ["UP 1.5 IN 12", "UP 5 IN 12"]) expect(words).toContain(rise);
  });

  it("stays out of the building's schedules", () => {
    expect(isShowcaseStudyGroup(CEILING_CLEARANCE_GROUP)).toBe(true);
  });

  it("keeps the four clearance notes in the model units after switching to metric", () => {
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    expect(sheetProof(metric.model, CEILING_CLEARANCE_SHEET, { projectName: "Showcase" }).counts)
      .toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });

  it("prints with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, CEILING_CLEARANCE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const mark of ["SA-1", "SA-2", "SA-3", "SA-4", "DUCTS UNDER SLOPED AND STEPPED CEILINGS"]) expect(svg).toContain(mark);
    expect(sheetProof(model, CEILING_CLEARANCE_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});

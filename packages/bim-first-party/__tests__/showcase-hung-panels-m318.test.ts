// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase M-318: ceiling panels that model their own hanger wires. The 6 in.
 * above each starts at its housing, so the purlins at the wire tops are clear
 * and the duct 2 in. above one housing is reported.
 */
import { buildSheetSceneFor, isKind, partClearances, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { HUNG_PANELS_GROUP, HUNG_PANELS_IDS, HUNG_PANELS_SHEET } from "../src/seed/showcase-hung-panels";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-m318");
const strip = new Set<string>([...HUNG_PANELS_IDS.panels, ...HUNG_PANELS_IDS.purlins, HUNG_PANELS_IDS.duct]);

describe("Showcase M-318: panels hung on wires", () => {
  it("reports the duct over the housing, and not the purlins at the wire tops", () => {
    const found = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clearance-intrusion", "clash-hard"] }).filter((f) => f.elementIds.some((id) => strip.has(id)));
    });
    expect(found.map((f) => [f.rule, ...f.elementIds].sort())).toEqual([["clearance-intrusion", HUNG_PANELS_IDS.duct, HUNG_PANELS_IDS.panels[1]].sort()]);
  });

  it("starts the zone at the housing", () => {
    const panel = model.elements[HUNG_PANELS_IDS.panels[0]!];
    if (!panel || !isKind(panel, "part")) throw new Error("no panel");
    expect(partClearances(model, panel).map((z) => [Math.round(z.bottomMm / 25.4), Math.round(z.topMm / 25.4)])).toEqual([[111, 117]]);
  });

  it("stays out of the building's schedules", () => {
    expect(isShowcaseStudyGroup(HUNG_PANELS_GROUP)).toBe(true);
  });

  it("prints with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, HUNG_PANELS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const mark of ["CP-1", "CP-2", "PANELS HUNG ON WIRES"]) expect(svg).toContain(mark);
    expect(sheetProof(model, HUNG_PANELS_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});

// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase M-223: screened rooftop equipment with and without clearances for
 * its air. The sheet's words are held to what the coordination check reports.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof, validateModel } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { EQUIPMENT_AIR_GROUP, EQUIPMENT_AIR_IDS, EQUIPMENT_AIR_SHEET } from "../src/seed/showcase-equipment-air";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const RULE = "equipment-air-clearance-missing";
const model = createShowcaseDemoModel("showcase-m223");
const study = new Set<string>(Object.values(EQUIPMENT_AIR_IDS).flat());

describe("Showcase M-223: room for equipment air", () => {
  const found = withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [RULE, "clearance-intrusion", "clash-hard", "outside-building", "floating-equipment"] });
  });

  it("reports the two units with no zones for their air, and nothing else on the sheet", () => {
    expect(found.filter((f) => f.elementIds.some((id) => study.has(id))).map((f) => [f.rule, ...f.elementIds]).sort()).toEqual([...EQUIPMENT_AIR_IDS.found].sort().map((id) => [RULE, id]));
  });

  it("reports only the data hall's air-cooled chillers elsewhere: their type declares no zone", () => {
    expect(found.filter((f) => f.rule === RULE && !study.has(f.elementIds[0] ?? "")).flatMap((f) => f.elementIds).sort()).toEqual(["dc-ch-1", "dc-ch-2"]);
  });

  it("prints with no overlaps and stays out of the building's schedules", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, EQUIPMENT_AIR_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const mark of ["M223-1", "M223-2", "M223-3", "M223-4", "ROOM FOR EQUIPMENT AIR"]) expect(svg).toContain(mark);
    expect(sheetProof(model, EQUIPMENT_AIR_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
    expect(isShowcaseStudyGroup(EQUIPMENT_AIR_GROUP)).toBe(true);
    expect(validateModel(model).filter((i) => i.elementIds?.some((id) => study.has(id)))).toEqual([]);
  });
});

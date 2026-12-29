/**
 * @jest-environment node
 *
 * Showcase M-321: room to service equipment. The air handler between trusses
 * and the one over a closed ceiling are reported; the same unit hung under the
 * trusses and the one over an access opening are not.
 */
import { drawingCaps, buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { SERVICE_SPACE_FINDINGS, SERVICE_SPACE_IDS, SERVICE_SPACE_SHEET } from "../src/seed/showcase-service-space";

const model = createShowcaseDemoModel("showcase-m321");
const strip = new Set<string>(Object.values(SERVICE_SPACE_IDS).flat());

describe("Showcase M-321: room to service equipment", () => {
  it("reports bays 1 and 3 and nothing else on the strip", () => {
    const found = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["equipment-service-space", "clearance-intrusion", "clash-hard"] });
    }).filter((f) => f.elementIds.some((id) => strip.has(id)));
    expect(found.map((f) => `${f.rule} ${f.elementIds.join(" ")}`).sort()).toEqual(SERVICE_SPACE_FINDINGS.map((ids) => `equipment-service-space ${ids.join(" ")}`));
    const messages = found.map((f) => f.message).join("\n");
    expect(messages).toContain(`AHU-1 has no clear 2'-6" x 2'-6" service space beside or below it`);
    expect(messages).toContain("cuts through AHU-3's filter access, and it doesn't lift out");
  });

  it("prints the four bays with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, SERVICE_SPACE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("ROOM TO SERVICE EQUIPMENT");
    expect(svg).toContain("BAY 4");
    const metric = showcaseInUnits(model, "metric");
    const page = sceneToSvg(buildSheetSceneFor(metric, SERVICE_SPACE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(page).toContain(drawingCaps("762 mm X 762 mm"));
    expect(page).toContain("IMC 306.1");
    expect(sheetProof(metric, SERVICE_SPACE_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, note_overhang: 0 });
    expect(sheetProof(model, SERVICE_SPACE_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});

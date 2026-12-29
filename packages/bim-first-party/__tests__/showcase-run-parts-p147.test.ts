// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { RUN_PARTS_BOOSTER, RUN_PARTS_NOTE, RUN_PARTS_PLAN, RUN_PARTS_SHEET as SHEET } from "../src/seed/showcase-run-parts";

describe("Showcase P-147 parts on a run", () => {
  const model = createShowcaseDemoModel();

  it("prints CW, HW and HWR, each part's mark, and the plan's own note", () => {
    const scene = buildSheetSceneFor(model, SHEET, { projectName: "Showcase" });
    const words = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(words).toEqual(expect.arrayContaining(["CW", "HW", "HWR", "BFP-9", "PB-9", "OS-1", "DN-1", "BP-9"]));
    expect(sceneToSvg(scene)).toContain(`data-note-id="${RUN_PARTS_NOTE}"`);
    const booster = scene.primitives.find((p) => p.kind === "text" && p.text === "BP-9");
    expect(booster && "tone" in booster ? booster.tone : undefined).toBeUndefined();
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    // Conduit's trade size is a name, 2" EMT, in both.
    const findings = sheetProof(showcaseInUnits(model, units), SHEET).findings.filter((f) => !(f.kind === "unit_leak" && f.source === "nominal"));
    expect(findings).toEqual([]);
  });

  it("joins what it shows, and keeps the view's settings", () => {
    const links = (id: string) => {
      const part = model.elements[id];
      return part?.kind === "part" ? Object.keys(part.links ?? {}).sort() : null;
    };
    expect(links("p147-bfp-part")).toEqual(expect.arrayContaining(["in", "out"]));
    expect(links("p147-pb-part")).toEqual(["a", "b"]);
    expect(links("p147-nozzle")).toEqual(["in"]);
    expect(model.elements[RUN_PARTS_BOOSTER]?.partition?.discipline).toBe("plumbing");
    const plan = model.elements[RUN_PARTS_PLAN];
    expect(plan?.kind === "view" && plan.props?.runLabelMoves).toEqual({ "p147-cw-s1": { code: { "0": 6 } } });
  });
});

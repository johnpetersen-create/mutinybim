// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { reviewHotWaterLoop, type HotWaterLoopReview } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { HOT_WATER_LOOP_SHOWCASE_HEATER as HEATER, HOT_WATER_LOOP_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-hot-water-loop";

describe("Showcase P-134 hot water loop", () => {
  const model = createShowcaseDemoModel();
  const review = (m = model) => reviewHotWaterLoop(m, { heater: HEATER }) as HotWaterLoopReview;

  it("follows the building's own return through RP-1 to WH-1", () => {
    const r = review();
    expect(r).toMatchObject({ mark: "WH-1", loop: "complete", returnBranches: 1, pumps: ["rp-1"] });
    expect(r.outlets.map((o) => o.id)).toEqual(expect.arrayContaining(["lav-102", "lav-201", "lav-202"]));
    expect(r.outlets.every((o) => o.from === "loop")).toBe(true);
    expect(r.problems.map((p) => p.problem)).toEqual(["no_check_valve"]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WH-1");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("redraws when the return moves or loses its way back", () => {
    const last = Object.values(model.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("dhwr-return") && e.links.end?.elementId === "rp-1");
    expect(last?.kind).toBe("run_segment");
    const cut = { ...(last as BimElement & { links: object; version: number }), version: (last as BimElement).version + 1, links: {} } as BimElement;
    const pump = model.elements["rp-1"] as BimElement & { links: object };
    const open = { ...model, elements: { ...model.elements, [cut.id]: cut, "rp-1": { ...pump, version: pump.version + 1, links: {} } as BimElement } };
    expect(review(open).loop).toBe("open");
    expect(findImpactedSheets(model, open, undefined, { sheetId: SHEET }).map((s) => s.sheetId)).toEqual([SHEET]);
  });
});

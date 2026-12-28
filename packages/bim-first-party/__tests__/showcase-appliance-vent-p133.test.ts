// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, findImpactedSheets, sceneToSvg, sheetProof, type BimElement } from "@permitzip/bim-kernel";
import { reviewApplianceVent, type ApplianceVentReview } from "@permitzip/bim-pack-plumbing";
import { measure, measureIn } from "@permitzip/bim-units";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { APPLIANCE_VENT_SHOWCASE_HEATER as HEATER, APPLIANCE_VENT_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-appliance-vent";

const ft = (v: number) => measure("length", v, "ft");
const RULE = { source: "The example rule", maxLength: ft(40), diameter: measure("length", 3, "in"), elbows: [{ angleDeg: 90, counts: ft(5) }], minRise: { rise: measure("length", 0.25, "in"), per: ft(1) } };

describe("Showcase P-133 appliance vent", () => {
  const model = createShowcaseDemoModel();
  const review = (m = model) => reviewApplianceVent(m, { appliance: HEATER, rule: RULE }) as ApplianceVentReview;

  it("follows the building's own flue and air intake from WH-2 out the west wall", () => {
    const r = review();
    expect(r.runs.map((x) => [x.kind, x.connector, x.status])).toEqual([["exhaust", "flue", "within_limit"], ["air", "intake", "within_limit"]]);
    for (const run of r.runs) expect(measureIn(run.endsAt!.x, "ft")).toBeCloseTo(-0.6, 1);
    // The flue ends at y = 16.8 ft and the intake 1 ft south of it and 110 mm lower.
    expect(measureIn(r.separation!, "mm")).toBeCloseTo(Math.hypot(304.8, 110), -1);
    expect(r.problems.map((p) => p.problem)).toEqual(["rise_not_drawn"]);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (units) => {
    const switched = showcaseInUnits(model, units);
    expect(sceneToSvg(buildSheetSceneFor(switched, SHEET, { projectName: "Showcase" }))).toContain("WH-2");
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("redraws when the flue changes size", () => {
    const leg = Object.values(model.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("wh2-flue-out")) as BimElement & { size: object };
    const smaller = { ...model, elements: { ...model.elements, [leg.id]: { ...leg, version: leg.version + 1, size: { shape: "round", diameter: 50.8 } } as BimElement } };
    expect(review(smaller).problems.map((p) => p.problem)).toContain("wrong_size");
    expect(findImpactedSheets(model, smaller, undefined, { sheetId: SHEET }).map((s) => s.sheetId)).toEqual([SHEET]);
  });
});

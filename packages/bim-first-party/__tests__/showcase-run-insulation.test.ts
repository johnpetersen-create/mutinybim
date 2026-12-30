/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** M-410 (#230) prints the insulation takeoff of its own ducts. */
import { runInsulationTakeoff } from "@permitzip/bim-calc";
import { buildSheetSceneFor, fittingInsulationShell, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { RUN_INSULATION_SHEET, RUN_INSULATION_SYSTEM } from "../src/seed/showcase-run-insulation";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();
const FT = 0.3048, IN = 0.0254;

it("M-410 prints what the takeoff gives", () => {
  const model = showcase();
  const t = runInsulationTakeoff(model.elements, { systemIds: [RUN_INSULATION_SYSTEM] });
  const liner = t.lines.find((l) => l.kind === "liner"), wrap = t.lines.find((l) => l.kind === "wrap");
  expect(t.lines).toHaveLength(2);
  // 24 x 12 in is 72 in round, and a 1 in liner leaves 22 x 10, 64 in.
  expect(liner?.lengthM).toBeCloseTo(30 * FT, 3);
  expect(liner?.onMetalM2).toBeCloseTo(30 * FT * 72 * IN, 3);
  expect(liner?.exposedM2).toBeCloseTo(30 * FT * 64 * IN, 3);
  // The 90° elbow trims 1.5 diameters off each leg. Its shell is drawn but counted separately.
  const bend = model.elements["m410-round-f1"];
  if (bend?.kind !== "run_fitting") throw new Error("Missing M-410 round elbow");
  expect(bend.insulation).toMatchObject({ kind: "wrap", thicknessMm: 2 * IN * 1000, material: "Duct wrap" });
  const shell = fittingInsulationShell(model.elements, bend);
  expect(shell?.shape).toBe("radius_elbow");
  expect(shell?.mesh?.indices.length).toBeGreaterThan(0);
  expect(wrap?.centrelineM).toBeCloseTo(26 * FT, 3);
  expect(wrap?.lengthM).toBeLessThan(25 * FT);
  const straight = 26 * FT - 2 * 1.5 * 10 * IN;
  expect(wrap?.lengthM).toBeCloseTo(straight, 3);
  expect(wrap?.exposedM2).toBeCloseTo(straight * Math.PI * 14 * IN, 3);
  expect(wrap?.onMetalM2).toBeCloseTo((wrap?.lengthM ?? 0) * Math.PI * 10 * IN, 2);
  expect(t.bare).toMatchObject([{ domain: "duct" }]);
  expect(t.fittingsNotMeasured).toMatchObject([{ fittingType: "elbow", count: 1 }]);
  const svg = sceneToSvg(buildSheetSceneFor(model, RUN_INSULATION_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase();
  expect(text).toContain("1 insulated elbow");
  expect(text).toContain("180 sq ft against the duct");
  expect(sheetProof(model, RUN_INSULATION_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});

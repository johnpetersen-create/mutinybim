/**
 * @jest-environment node
 *
 * Showcase A-201: a spot elevation on the east parapet, picked in the
 * east-west section and tied to no element. It printed the site ground's
 * height, EL. -1'-1 5/8". The spot coordinate on RTU-1 printed the unit's
 * height as its northing. On A-104, the label on a ceiling at exactly 9'-0"
 * printed the ground's height too.
 */
import { asElementId, buildSheetSceneFor, dimensionLabels, type DrawingItem, type ViewElement } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";

it("prints the parapet's own height in the section", () => {
  const model = createShowcaseDemoModel("showcase-a201-parapet");
  const wall = model.elements["w-l2-para-e" as keyof typeof model.elements];
  const level = model.elements["L2" as keyof typeof model.elements];
  if (wall?.kind !== "wall" || level?.kind !== "level") throw new Error("no east parapet");
  expect(level.elevationMm + wall.height).toBeCloseTo(15 * 304.8, 0);
  const spots = buildSheetSceneFor(model, "sheet-a201", { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text.replace(/\u00a0/g, " ")] : [])).filter((t) => /^EL\. [+-]/.test(t));
  expect(spots).toContain(`EL. +15'-0"`);
});

it("prints where RTU-1 stands in the section, as a plan would", () => {
  const model = createShowcaseDemoModel("showcase-a201-rtu");
  const words = buildSheetSceneFor(model, "sheet-a201", { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
  expect(words).toEqual(expect.arrayContaining(["N 13.5", "E 46.6"]));
  const spot = model.elements[asElementId("spot-a201-rtu")] as DrawingItem;
  expect(dimensionLabels(model, model.elements[asElementId("view-plan-l1")] as ViewElement, spot)).toEqual(["N 13.5", "E 46.6"]);
});

it("prints a 9'-0\" ceiling's own height on the reflected ceiling plan", () => {
  const model = createShowcaseDemoModel("showcase-a104-restroom");
  const words = buildSheetSceneFor(model, "sheet-a104", { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text.replace(/\u00a0/g, " ")] : []));
  expect(words.filter((t) => t.startsWith("EL. "))).toEqual([`EL. +9'-0"`]);
});

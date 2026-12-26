/**
 * @jest-environment node
 *
 * Showcase A-201: the finish in Print 105 hangs at 2700 mm, 8'-10 5/16". Its
 * section says so beside the level heads, and so do the ceiling plans, which
 * printed 8'-10". A level head prints its own level the same way.
 */
import { buildSheetSceneFor, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";

const model = createShowcaseDemoModel("showcase-a201-elevations");
const printed = (m: ModelState, sheetId: string) =>
  buildSheetSceneFor(m, sheetId, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text.replace(/\u00a0/g, " ")] : []));

it("prints the finish's height exactly in its section and on the ceiling plans", () => {
  expect(printed(model, "sheet-a201")).toContain(`EL. +8'-10 5/16"`);
  for (const sheetId of ["sheet-a104", "sheet-e102", "sheet-e203"]) expect(printed(model, sheetId)).toContain(`CLOUD 8'-10 5/16"`);
});

it("keeps every level head's text, and follows a level that isn't on a half inch", () => {
  const heads = (m: ModelState) => [...new Set(printed(m, "sheet-a201").filter((t) => /^EL\. \d/.test(t)))].sort();
  expect(heads(model)).toEqual([`EL. 0'-0"`, `EL. 12'-0"`, `EL. 22'-0"`, `EL. 9'-0"`]);
  const ceiling = model.elements["L1_CLG" as keyof typeof model.elements];
  if (ceiling?.kind !== "level") throw new Error("no ceiling level");
  const moved: ModelState = { ...model, elements: { ...model.elements, L1_CLG: { ...ceiling, elevationMm: 8 * 304.8 + 5.75 * 25.4 } as BimElement } };
  expect(heads(moved)).toEqual([`EL. 0'-0"`, `EL. 12'-0"`, `EL. 22'-0"`, `EL. 8'-5 3/4"`]);
});

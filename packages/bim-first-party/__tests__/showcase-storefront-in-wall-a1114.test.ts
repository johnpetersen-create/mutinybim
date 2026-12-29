// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Sheet A-1114: a storefront in an opening of a brick wall is that wall's glass, and an empty opening is not.
 */
import { drawingCaps, buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { STOREFRONT_IN_WALL } from "../src/seed/showcase-storefront-in-wall";

const model = createShowcaseDemoModel();

it("shows what the energy tools read, worked from the walls on the sheet", () => {
  const table = JSON.stringify(model.elements[STOREFRONT_IN_WALL.tableId]);
  // A 4000 x 2700 mm hole holds a 1000 x 2100 mm door and the storefront's glass; the south wall is 9000 x 3600 mm.
  for (const row of [
    "Opening SF-WO-1 | The hole | 10.80 m²",
    "Storefront | Glass, U 1.8 W/(m²·K), SHGC 0.27 | 8.70 m²",
    "Door SF-3 | Door, U 2.2 W/(m²·K), default | 2.10 m²",
    "Opening SF-WO-2 | Wall, named as empty | 1.44 m²",
    "Brick around them | Wall | 20.16 m²",
  ]) expect(table).toContain(row);
  expect(table).toMatch(/Sun through glass at the room's peak \| Cooling load \| [1-9]\d* W/);
});

it("saves the walls and not the room, and leaves the sheet clean", () => {
  expect(model.elements[STOREFRONT_IN_WALL.wallId]).toMatchObject({ kind: "wall" });
  expect(model.elements[STOREFRONT_IN_WALL.spaceId]).toBeUndefined();
  expect(sheetProof(model, STOREFRONT_IN_WALL.sheetId, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
});

it("retains the measured areas without imperial length or area labels after a metric switch", () => {
  const print = (m: typeof model) => sceneToSvg(buildSheetSceneFor(m, STOREFRONT_IN_WALL.sheetId, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
  expect(print(model)).toContain("93.6 ft²");
  const switched = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
  if (!switched.ok) throw new Error(switched.error.message);
  const metric = print(switched.model);
  expect(metric).toContain(drawingCaps("8.70 m²"));
  expect(metric).not.toContain("FT²");
  expect(sheetProof(switched.model, STOREFRONT_IN_WALL.sheetId, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
});

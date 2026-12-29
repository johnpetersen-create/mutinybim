// SPDX-License-Identifier: Apache-2.0
/**
 * Leave a blank mark blank.
 *
 * A part with no mark of its own prints its type's mark on a plan. Where a
 * blank mark is meant to be blank, set `typeMarkFallback: false` on the view:
 *
 * - a part's own mark still prints;
 * - a tag somebody placed still prints what it says;
 * - other views keep printing the type mark.
 *
 * `typeMarkFallback: true` puts it back. A view template that locks
 * `annotations` can carry it.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- leave-blank-marks`.
 */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

const { ft } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(1800 + x), y: ft(1600 + y) });
const crop = { from: at(-6, -4), to: at(20, 16) };
const TYPE = "example.unit-heater";
const BODY: [number, number][] = [[-300, -250], [300, -250], [300, 250], [-300, 250]];

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Print no mark on the heater whose own mark is blank." },
  reads: { levels: true, kinds: ["part_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    ctx.edit({
      type: "save_part_types",
      label: "A unit heater whose type mark is UH",
      types: [{
        typeId: TYPE,
        definition: {
          familyName: "Unit heater", typeName: "Example, 600 x 500", category: "mechanical_equipment", typeMark: "UH",
          typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
          geometry: [{ kind: "extrusion", profile: BODY, z: 0, height: 500 }],
          symbol: [{ kind: "polyline", points: BODY, closed: true }],
          tagFields: ["mark"],
          source: { kind: "script", key: "leave-blank-marks" },
        },
      }],
    });
    equipment.place(ctx, { level, type: TYPE, at: at(3, 5), height: ft(8), mark: "UH-1" });
    equipment.place(ctx, { level, type: TYPE, at: at(11, 5), height: ft(8), mark: "" });

    const own = documents.planView(ctx, { level, name: "Level 1 - Own marks only", scale: 48, typeMarkFallback: false, crop });
    const usual = documents.planView(ctx, { level, name: "Level 1 - Type marks", scale: 48, crop });

    const sheet = documents.sheet(ctx, { number: "M-901", name: "Blank marks" });
    documents.place(ctx, sheet, own, { x: units.mm(200), y: units.mm(200) });
    documents.place(ctx, sheet, usual, { x: units.mm(500), y: units.mm(200) });

    ctx.label("One plan leaves the unmarked heater blank; the other prints its type mark, UH");
  },
});

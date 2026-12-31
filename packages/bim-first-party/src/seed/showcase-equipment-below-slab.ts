// SPDX-License-Identifier: Apache-2.0
import { type PartTypeDefinition, type Command } from "@permitzip/bim-kernel";

const FT = 304.8;
const X0 = 960_000;
const Y0 = 740_000;
const pt = (xFt: number, yFt = 0) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SHEET = "sheet-p162";
const GROUP = "group-p162-equipment-below-slab";
const TYPE = "p162:sump@1";

/** A plain box whose origin is its top. Not any maker's sump. */
const sump: PartTypeDefinition = {
  familyName: "Synthetic sump", typeName: "3 ft square", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, -2 * FT], size: [3 * FT, 3 * FT, 4 * FT] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 3 * FT] }, { kind: "line", from: [-1.5 * FT, -1.5 * FT], to: [1.5 * FT, 1.5 * FT] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
};

/** P-162 (#407): one sump on the floor and one 1 ft under it, on the same plan twice: stopped at the floor, and with the level's equipment below it. */
export function showcaseEquipmentBelowSlab(): readonly Command[] {
  const place = (id: string, mark: string, x: number, topFt: number): Command => ({ type: "place_part", partId: id, typeId: TYPE, partType: sump, levelId: "L1", position: pt(x), offsetMm: topFt * FT, rotationDeg: 0, mark });
  const plan = (id: string, name: string, below: boolean): Command => ({
    type: "create_view", viewId: id, name, viewType: "floor_plan", crop: { min: pt(-4, -4), max: pt(14, 5) },
    props: { discipline: "plumbing", level: "L1", scale: 48, cutHeightMm: 4 * FT, viewTopMm: 8 * FT, viewTopRef: "associated_level", viewBottomMm: 0, groupDisplay: { [GROUP]: "show" }, ...(below ? { equipmentBelowBottom: true } : {}) },
  });
  return [
    place("p162-on-floor", "SP-162A", 0, 4), place("p162-below", "SP-162B", 9, -1),
    { type: "create_group", groupId: GROUP, name: "P-162 Equipment Below the Slab", description: "Synthetic equipment; shown only on P-162.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: ["p162-on-floor", "p162-below"], groupId: GROUP },
    plan("view-p162-stops", "Plan that stops at the floor", false),
    plan("view-p162-below", "Same plan, with its level's equipment below", true),
    { type: "create_sheet", sheetId: SHEET, number: "P-162", name: "EQUIPMENT BELOW THE SLAB", discipline: "plumbing", group: "Plumbing", sortOrder: 662 },
    { type: "place_viewport", viewportId: "vp-p162-stops", sheetId: SHEET, viewId: "view-p162-stops", center: { x: 170, y: 300 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p162-below", sheetId: SHEET, viewId: "view-p162-below", center: { x: 420, y: 300 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-p162-equipment-below", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: EQUIPMENT BELOW THE SLAB ON ITS OWN LEVEL'S PLAN", bold: true }] },
        { runs: [{ text: "Both plans stop at the floor. SP-162A stands on it. SP-162B is 1 ft under it, so the plan on the left leaves it off." }] },
        { runs: [{ text: "The plan on the right also shows its level's equipment below the bottom. Nothing from the floors below comes with it. Synthetic equipment, not a design." }] },
      ],
    },
  ];
}

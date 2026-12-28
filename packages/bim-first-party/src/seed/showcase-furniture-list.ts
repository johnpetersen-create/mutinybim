// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { FURNITURE_LIST_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { FURNITURE_PLANS_GROUP } from "./showcase-furniture-plans";

export const FURNITURE_LIST_SHOWCASE_SHEET = "sheet-a1158";
const PLAN = "view-a1158-plan";
const at = (x: number, y: number) => ({ x: 430_000 + x, y: 560_000 + y });
const TYPES = [["a1158-type-table", "Meeting table", "Sample Co.", "T200"], ["a1158-type-chair", "Meeting chair", "Sample Co.", "C100"], ["a1158-type-cabinet", "Storage cabinet", "Example Works", "S45"]] as const;
const PIECES = [
  { id: "a1158-t1", mark: "T-1", type: 0, x: 3000, y: 2000, w: 2400, d: 1100, h: 740 },
  { id: "a1158-c1", mark: "C-1", type: 1, x: 2400, y: 1100, w: 500, d: 500, h: 820 },
  { id: "a1158-c2", mark: "C-1", type: 1, x: 3600, y: 1100, w: 500, d: 500, h: 820 },
  { id: "a1158-c3", mark: "C-1", type: 1, x: 2400, y: 2900, w: 500, d: 500, h: 820 },
  { id: "a1158-s1", mark: "S-1", type: 2, x: 700, y: 3700, w: 900, d: 450, h: 1100 },
  { id: "a1158-s2", mark: null, type: 2, x: 1700, y: 3700, w: 900, d: 450, h: 1100 },
] as const;
/** The list is made up. It asks for four chairs and two marked cabinets. */
export const FURNITURE_LIST_OPTIONS = {
  ids: PIECES.map((p) => p.id).join(", "),
  expected: "T-1 = 1 = Sample Co. T200; C-1 = 4 = Sample Co. C100; S-1 = 2 = Example Works S45",
};

/** A-1158: a made-up set of furniture, in the group that keeps such samples off every other sheet. */
export function showcaseFurnitureList(): readonly Command[] {
  return [
    ...TYPES.map(([typeId, name, manufacturer, model]) => ({ type: "create_element_type", typeId, name, forKinds: ["component"], values: { manufacturer, model } })),
    ...PIECES.map((p) => ({
      type: "create_element", elementId: p.id, levelId: "L1", kind: "component", category: "furniture", label: TYPES[p.type][1], typeId: TYPES[p.type][0],
      placement: { kind: "point", position: at(p.x, p.y) }, size: { widthMm: p.w, depthMm: p.d, heightMm: p.h }, ...(p.mark ? { values: { mark: p.mark } } : {}),
    })),
    { type: "assign_elements_to_group", ids: PIECES.map((p) => p.id), groupId: FURNITURE_PLANS_GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Meeting furniture sample", viewType: "floor_plan", crop: { min: at(-300, 300), max: at(5000, 4300) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", groupDisplay: { [FURNITURE_PLANS_GROUP]: "show" }, showReferenceDisciplines: [], hiddenCategories: ["grids"] },
    },
    { type: "create_sheet", sheetId: FURNITURE_LIST_SHOWCASE_SHEET, number: "A-1158", name: "FURNITURE LIST CHECK", discipline: "architecture", group: "Architectural", sortOrder: 1158, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1158-plan", sheetId: FURNITURE_LIST_SHOWCASE_SHEET, viewId: PLAN, center: { x: 90, y: 75 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-a1158", ownerId: FURNITURE_LIST_SHOWCASE_SHEET, at: { x: 25, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "DOES THE LIST MATCH THE MODEL?", bold: true }] },
        { runs: [{ text: "The block counts the placed pieces and compares them with a supplier's list each time this sheet draws. The list asks for four chairs and two marked cabinets. The model has three chairs, and one cabinet has no mark." }] },
        { runs: [{ text: "Place a fourth C-1 chair and add its ID to the block's ids option. Mark the second cabinet S-1. These sample pieces stand in no room, so that warning remains." }] },
        { runs: [{ text: "Run the example furniture-list, or call building.furnitureList(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1158", sheetId: FURNITURE_LIST_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Furniture and casework list", title: "MEETING FURNITURE (LIVE)", calc: { template: FURNITURE_LIST_SHEET_ID, options: FURNITURE_LIST_OPTIONS } },
    },
  ] as readonly Command[];
}

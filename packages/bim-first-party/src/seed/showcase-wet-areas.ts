// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { WET_AREA_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { showcaseTable } from "./showcase-table";

/**
 * A-1183 (#216): two showers read by `building.wetAreas`. The first has a membrane on its walls and floor. The second
 * has the same tile, no membrane on one wall and a window in the other. Synthetic, in their own group.
 */
export const WET_AREAS = { sheetId: "sheet-a1183", groupId: "group-a1183", viewId: "view-a1183-plan", blockId: "calc-a1183-wet", tableId: "note-a1183-about", zones: ["a1183-shower-1", "a1183-shower-2"], heightMm: 2000, source: "Showcase brief" } as const;
const { sheetId, groupId, viewId, blockId, tableId, zones, heightMm, source } = WET_AREAS;
/** West of A-1097, clear of the pavilion and its surrounding space. */
const at = (x: number, y: number) => ({ x: 450_000 + x, y: 560_000 + y });
const T = 125;

const layers = (id: string, name: string, list: readonly (readonly [string, number, string])[]): Command => ({
  type: "save_catalog_entry",
  entry: { type: "material_layer_set", id: `project.${id}`, name, layers: list.map(([materialId, thicknessMm, fn]) => ({ materialId: `project.${materialId}`, thicknessMm, function: fn })) },
});
const material = (id: string, name: string, color: string): Command => ({ type: "save_catalog_entry", entry: { type: "material", id: `project.${id}`, name, category: "sample", color } });
const wall = (elementId: string, start: { x: number; y: number }, end: { x: number; y: number }, set: string): readonly Command[] => [
  { type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { heightMm: 2700, thicknessMm: T } },
  { type: "set_element_values", elementIds: [elementId], values: { "material.layer_set": `project.${set}`, "material.exterior_side": "left" } },
];
const outline = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

/** One shower, its walls on the west and north, open on the south and east. */
function shower(n: 1 | 2, x: number, north: string): readonly Command[] {
  const id = `a1183-${n}`, zoneId = zones[n - 1] ?? zones[0];
  return [
    ...wall(`${id}-north`, at(x - T, 1000 + T / 2), at(x + 2200, 1000 + T / 2), north),
    ...wall(`${id}-west`, at(x - T / 2, -1000), at(x - T / 2, 1000), "a1183_wet"),
    { type: "create_element", kind: "slab", elementId: `${id}-floor`, levelId: "L1", size: { thicknessMm: 101 }, placement: { kind: "area", outline: outline(x, -1000, x + 2200, 1000) } },
    { type: "set_element_values", elementIds: [`${id}-floor`], values: { "material.layer_set": "project.a1183_floor" } },
    { type: "create_zone", zoneId, name: `Shower ${n}`, purpose: "code_clearance", outline: { levelId: "L1", outline: outline(x, 0, x + 1500, 1000), topMm: heightMm } },
  ];
}

export function showcaseWetAreas(): readonly Command[] {
  const board = ["a1183_board", 12, "substrate"] as const, studs = ["a1183_studs", 90, "structure"] as const, sheet = ["a1183_sheet", 1, "membrane"] as const;
  const built: readonly Command[] = [
    material("a1183_board", "A-1183 board", "#dddddd"), material("a1183_studs", "A-1183 studs", "#ead9a8"), material("a1183_sheet", "A-1183 membrane", "#4f8fc0"),
    material("a1183_tile", "A-1183 tile", "#c8d4d8"), material("a1183_deck", "A-1183 deck", "#bbbbbb"),
    layers("a1183_wet", "A-1183 wall with a membrane", [board, studs, board, sheet, ["a1183_tile", 10, "finish"]]),
    layers("a1183_dry", "A-1183 tiled wall, no membrane", [board, studs, board, ["a1183_tile", 11, "finish"]]),
    layers("a1183_floor", "A-1183 floor with a membrane", [["a1183_tile", 10, "finish"], sheet, ["a1183_deck", 90, "structure"]]),
    ...shower(1, 0, "a1183_wet"), ...shower(2, 3600, "a1183_dry"),
    { type: "create_hosted", elementId: "a1183-window", kind: "opening", openingType: "opening", hostId: "a1183-2-west", s: 1500, side: 1, mark: "WA-1", size: { widthMm: 500, heightMm: 600 }, values: { "opening.sill_mm": 1200 } },
  ];
  const ids = built.flatMap((c) => ("elementId" in c && typeof c.elementId === "string" ? [c.elementId] : "zoneId" in c && typeof c.zoneId === "string" ? [c.zoneId] : []));
  return [
    ...built,
    { type: "create_group", groupId, name: "A-1183 Wet areas", description: "Synthetic showers shown only on A-1183.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view", viewId, name: "Two showers", viewType: "floor_plan", crop: { min: at(-500, -1300), max: at(6200, 1500) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", detailLevel: "fine", groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId, number: "A-1183", name: "WET AREAS", discipline: "architecture", group: "Architectural", sortOrder: 1183, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1183-plan", sheetId, viewId, center: { x: 98, y: 70 }, scale: 48 },
    {
      type: "add_field_block", itemId: blockId, sheetId, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Wet areas", title: "WET AREAS (LIVE)", calc: { template: WET_AREA_SHEET_ID, options: { areas: zones.join(", "), heightMm, source } } },
    },
    showcaseTable(sheetId, tableId, 2.2, 28, 130, 145, "HOW TO READ IT", [
      "Status | Meaning",
      "Covered | A membrane layer is modeled there",
      "Uncovered | Measured: no membrane, or an opening cuts it",
      "Not known | The model doesn't say",
    ]),
  ];
}

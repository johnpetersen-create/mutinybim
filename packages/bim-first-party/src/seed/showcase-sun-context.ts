// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { SUN_HOURS_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { readGradingSurfaces } from "@permitzip/bim-pack-civil";

/** A-1181 (#265): sun on the campus edges, counted with the building alone and then with the ground, trees and neighbours in this model. */
export const SUN_CONTEXT_SHEET = "sheet-a1181";
const PLAN = "view-a1181-plan", FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });
export const SUN_CONTEXT_PLACES = [
  { mark: "A", name: "A, north of an oak", at: at(-24, 74) },
  { mark: "B", name: "B, by the west neighbour", at: at(-62, 20) },
  { mark: "C", name: "C, west lawn", at: at(-62, 70) },
] as const;

export function sunContextOptions(model: ModelState) {
  const ground = readGradingSurfaces(model.elements).surfaces.find((s) => s.role === "proposed");
  if (!ground) throw new Error("Showcase A-1181: the proposed ground is missing");
  const alone = { date: "2027-12-21", points: SUN_CONTEXT_PLACES.map((p) => `${p.name} = ${p.at.x}, ${p.at.y}, 1200`).join("; "), levelId: "L1" };
  return { alone, round: { ...alone, ground: ground.id, trees: true, neighbors: true } };
}

export function showcaseSunContext(model: ModelState): readonly Command[] {
  const { alone, round } = sunContextOptions(model);
  const block = (id: string, x: number, y: number, title: string, options: object) => ({
    type: "add_field_block", itemId: id, sheetId: SUN_CONTEXT_SHEET, at: { x, y }, textSize: 1.8,
    block: { template: "Hours of direct sun", title, calc: { template: SUN_HOURS_SHEET_ID, options } },
  });
  return [
    {
      type: "create_view", viewId: PLAN, name: "Sun points at the campus edge", viewType: "floor_plan", crop: { min: at(-84, -22), max: at(-6, 84) },
      props: { level: "Level 1", scale: 240, discipline: "civil", orientation: "true_north", hiddenCategories: ["grids", "part_marks", "run_labels", "explicit_tags", "spot_elevations", "pipe_labels", "electrical_devices", "electrical_equipment", "lighting_fixtures"] },
    },
    ...SUN_CONTEXT_PLACES.map((p) => ({ type: "create_text_note", itemId: `note-a1181-${p.mark.toLowerCase()}`, ownerId: PLAN, at: p.at, width: 8, textSize: 3, paragraphs: [{ runs: [{ text: p.mark, bold: true }] }] })),
    { type: "create_sheet", sheetId: SUN_CONTEXT_SHEET, number: "A-1181", name: "SUN AND ITS SURROUNDINGS", discipline: "architecture", group: "Architectural", sortOrder: 1181, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1181-plan", sheetId: SUN_CONTEXT_SHEET, viewId: PLAN, center: { x: 88, y: 90 }, scale: 240 },
    {
      type: "create_text_note", itemId: "note-a1181", ownerId: SUN_CONTEXT_SHEET, at: { x: 22, y: 185 }, width: 140, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WHAT DO THE SURROUNDINGS TAKE?", bold: true }] },
        { runs: [{ text: "Both blocks count the same three points on 21 December. The first counts shade from the building alone. The second adds the ground, the trees by their stored size, and the neighbouring blocks kept with the site." }] },
        { runs: [{ text: "It is a clear day's geometry with trees taken as solid, and no test against a rule. Example: sun-hours-context." }] },
      ],
    },
    block("calc-a1181-alone", 172, 18, "THE BUILDING ALONE (LIVE)", alone),
    block("calc-a1181-round", 172, 125, "WITH ITS SURROUNDINGS (LIVE)", round),
  ] as readonly Command[];
}

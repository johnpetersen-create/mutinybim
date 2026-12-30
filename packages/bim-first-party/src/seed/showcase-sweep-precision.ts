// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { SWEEP_KIND, SWEEP_SECTION_KEY, asSweep, encodeSweepPoints, sweepSectionSize } from "@permitzip/bim-pack-architecture";
import { showcaseTable } from "./showcase-table";

/**
 * A-1187 (#363): two small trims, one on each side of its path, drawn at the size they were given. Before, a section
 * was rounded to a tenth of a millimetre and the two sides came out different. Synthetic, shown only on A-1187.
 */
export const SWEEP_PRECISION = { sheetId: "sheet-a1187", viewId: "view-a1187-plan", groupId: "group-a1187", left: "a1187-left", right: "a1187-right", sizeMm: 6.35 } as const;
const { sheetId, viewId, groupId, left, right, sizeMm } = SWEEP_PRECISION;
const at = (x: number, y: number) => ({ x: 580_000 + x, y: 600_000 + y });

const trim = (elementId: string, y: number, out: number): Command => ({
  type: "create_element", elementId, levelId: "L1", kind: SWEEP_KIND, placement: { kind: "line", start: at(0, y), end: at(150, y) },
  values: { [SWEEP_SECTION_KEY]: encodeSweepPoints([{ x: 0, y: 1000 }, { x: out, y: 1000 }, { x: out, y: 1000 + sizeMm }, { x: 0, y: 1000 + sizeMm }]) },
});

export const showcaseSweepPrecision = (): readonly Command[] => [trim(left, 60, sizeMm), trim(right, 30, -sizeMm)];

export function showcaseSweepPrecisionSheet(model: ModelState): readonly Command[] {
  // Thousandths of a millimetre between the size given and the size the model holds.
  const off = (id: string) => {
    const el = model.elements[id], sweep = el ? asSweep(el) : null;
    if (!sweep) throw new Error(`Showcase A-1187: ${id} isn't a sweep`);
    const { widthMm, heightMm } = sweepSectionSize(sweep);
    return Math.round(1000 * Math.max(Math.abs(widthMm - sizeMm), Math.abs(heightMm - sizeMm)));
  };
  return [
    { type: "create_group", groupId, name: "A-1187 Small trims", description: "Synthetic trims shown only on A-1187.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [left, right], groupId },
    {
      type: "create_view", viewId, name: "Two trims from above", viewType: "floor_plan", crop: { min: at(-20, 0), max: at(170, 90) },
      props: { level: "Level 1", scale: 1, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId, number: "A-1187", name: "SMALL TRIMS", discipline: "architecture", group: "Architectural", sortOrder: 1187, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1187-plan", sheetId, viewId, center: { x: 115, y: 110 }, scale: 1 },
    showcaseTable(sheetId, "note-a1187-size", 2.4, 224, 40, 120, "DIFFERENCE FROM THE SIZE GIVEN", [
      "Trim | Thousandths of a millimetre",
      `Left of its path | ${off(left)}`,
      `Right of its path | ${off(right)}`,
    ]),
  ];
}

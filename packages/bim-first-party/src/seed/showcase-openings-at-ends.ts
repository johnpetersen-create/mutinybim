// SPDX-License-Identifier: Apache-2.0
import { hostVoidsOf, measureElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * A-1195 (#485): openings whose jambs lie on their wall's ends. The first wall stands square, meets another at a corner,
 * and has an opening right at that corner and one moved to its free end. The second is turned 30 degrees, with one at
 * each end. The table reads both walls' cuts back. Synthetic, shown only on A-1195.
 */
export const OPENINGS_AT_ENDS = { sheetId: "sheet-a1195", groupId: "group-a1195", square: "a1195-square", corner: "a1195-corner", turned: "a1195-turned", longMm: 6_000, wideMm: 900 } as const;
const { sheetId, groupId, square, corner, turned, longMm, wideMm } = OPENINGS_AT_ENDS;
const at = (x: number, y: number) => ({ x: 580_000 + x, y: 640_000 + y });
const along = (mm: number, off = 0) => at(mm * Math.cos(Math.PI / 6) - off * Math.sin(Math.PI / 6), 6_000 + mm * Math.sin(Math.PI / 6) + off * Math.cos(Math.PI / 6));
const ends = (wall: string) => [`${wall}-start`, `${wall}-end`] as const;
const wall = (elementId: string, start: ReturnType<typeof at>, end: ReturnType<typeof at>): Command => ({
  type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 2_800 },
});
const hole = (elementId: string, hostId: string, s: number): Command => ({
  type: "create_hosted", elementId, kind: "opening", openingType: "opening", hostId, s, side: 1, size: { widthMm: wideMm, heightMm: 1_000 }, values: { "opening.sill_mm": 900 },
});

export const showcaseOpeningsAtEnds = (): readonly Command[] => [
  wall(square, at(0, 0), at(longMm, 0)),
  wall(corner, at(0, 0), at(0, 3_000)),
  wall(turned, along(0), along(longMm)),
  hole(ends(square)[0], square, wideMm / 2),
  // Placed 1 m short of the free end, then moved there.
  hole(ends(square)[1], square, longMm - wideMm / 2 - 1_000),
  { type: "move_elements", ids: [ends(square)[1]], delta: { x: 1_000, y: 0 } },
  hole(ends(turned)[0], turned, wideMm / 2),
  hole(ends(turned)[1], turned, longMm - wideMm / 2),
];

/** What each wall holds, read from its cuts and quantities: how much wall is left beside each end's opening. */
export function showcaseOpeningsAtEndsRows(model: ModelState): { readonly start: number; readonly end: number; readonly area: number }[] {
  return [square, turned].map((id) => {
    const host = model.elements[id];
    const cuts = hostVoidsOf(model.elements, id).map((v) => v.profile.map((p) => p.x));
    const area = host && measureElement(model.elements, host)?.values["qto.area_net"];
    if (host?.kind !== "wall" || cuts.length !== 2 || area === undefined) throw new Error(`Showcase A-1195: ${id} hasn't two openings`);
    const long = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
    const mm = (v: number) => Math.round(v * 10) / 10 + 0;
    return { start: mm(Math.min(...cuts.flat())), end: mm(long - Math.max(...cuts.flat())), area: Math.round(area * 100) / 100 };
  });
}

export function showcaseOpeningsAtEndsSheet(model: ModelState): readonly Command[] {
  const [a, b] = showcaseOpeningsAtEndsRows(model);
  if (!a || !b) throw new Error("Showcase A-1195 needs both walls");
  const shown = { level: "Level 1", scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" as const } };
  const elevation = (id: string, name: string, start: ReturnType<typeof at>, end: ReturnType<typeof at>): Command => ({
    type: "create_view", viewId: `view-${id}`, name, viewType: "elevation", crop: { min: { x: 0, y: -300 }, max: { x: 7_000, y: 3_100 } },
    props: { ...shown, section: { start, end, depthMm: 1_200, direction: 1, showInDisciplines: [] } },
  });
  return [
    { type: "create_group", groupId, name: "A-1195 Openings at wall ends", description: "Synthetic walls shown only on A-1195.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [square, corner, turned, ...ends(square), ...ends(turned)], groupId },
    { type: "create_sheet", sheetId, number: "A-1195", name: "WALL-END OPENINGS", discipline: "architecture", group: "Architectural", sortOrder: 1195, titleBlock: "ansi_b_mutinybim" },
    elevation(square, "Square wall, corner at left", at(-500, -800), at(6_500, -800)),
    elevation(turned, "Wall turned 30 degrees", along(-500, -800), along(6_500, -800)),
    { type: "create_view", viewId: "view-a1195-plan", name: "Plan of both walls", viewType: "floor_plan", crop: { min: at(-600, -700), max: at(6_800, 9_700) }, props: { ...shown, cutHeightMm: 1_200, scale: 96 } },
    { type: "place_viewport", viewportId: "vp-a1195-square", sheetId, viewId: `view-${square}`, center: { x: 105, y: 75 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1195-turned", sheetId, viewId: `view-${turned}`, center: { x: 105, y: 180 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1195-plan", sheetId, viewId: "view-a1195-plan", center: { x: 245, y: 185 }, scale: 96 },
    showcaseTable(sheetId, "note-a1195-read", 2.4, 200, 40, 140, "READ BACK FROM EACH WALL'S CUTS", [
      "Reading | Square wall | Turned wall",
      `Wall left before the first opening, mm | ${a.start} | ${b.start}`,
      `Wall left after the last opening, mm | ${a.end} | ${b.end}`,
      `Wall's net area, sq m | ${a.area} | ${b.area}`,
    ]),
  ];
}

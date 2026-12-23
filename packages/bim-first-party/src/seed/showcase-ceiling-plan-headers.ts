// SPDX-License-Identifier: Apache-2.0
import { OPENING_SILL_KEY, type Command } from "@permitzip/bim-kernel";

export const CEILING_PLAN_HEADERS_GROUP = "group-a1105-headers";

/**
 * A-1105: one wall with three openings, in elevation, floor plan and ceiling plan. A ceiling plan looks up, so it shows
 * the wall over the first two heads as thin lines; the third opening reaches the wall's top and has none.
 */
export function showcaseCeilingPlanHeaders(): readonly Command[] {
  const wallId = "showcase-header-wall";
  const sheetId = "sheet-a1105-ceiling-plan-headers";
  const groupId = CEILING_PLAN_HEADERS_GROUP;
  // Away from the campus plans and schedules, between the sill witness (A-1076) and the door holes (A-1098).
  const placed = (x: number, y: number) => ({ x: 250_000 + x, y: 268_000 + y });
  // Plain openings, unmarked: a door's or window's own symbol, or a mark, would sit on the lines this sheet is about.
  const opening = (elementId: string, s: number, heightMm: number, sillMm: number): Command => ({
    type: "create_hosted", elementId, kind: "opening", openingType: "opening", hostId: wallId,
    s, side: 1, size: { widthMm: 1200, heightMm }, values: { [OPENING_SILL_KEY]: sillMm },
  });
  const openings = ["showcase-header-low", "showcase-header-window", "showcase-header-full"] as const;
  const props = { scale: 50, discipline: "architecture", groupDisplay: { [groupId]: "show" as const } };
  const plan = (viewId: string, name: string, viewType: "floor_plan" | "ceiling_plan"): Command => ({
    type: "create_view", viewId, name, viewType, crop: { min: placed(-200, -500), max: placed(7700, 500) }, props: { level: "Level 1", ...props },
  });
  return [
    { type: "create_group", groupId, name: "A-1105 Wall Over Openings", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: wallId, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: placed(0, 0), end: placed(7500, 0) },
      size: { heightMm: 2700, thicknessMm: 200 },
    },
    opening(openings[0], 1500, 2100, 0),
    opening(openings[1], 3750, 1200, 900),
    opening(openings[2], 6000, 2700, 0),
    { type: "assign_elements_to_group", groupId, ids: [wallId, ...openings] },
    {
      type: "create_view", viewId: "view-a1105-elevation", name: "Wall over openings: elevation", viewType: "elevation",
      crop: { min: { x: 300, y: -200 }, max: { x: 9400, y: 2900 } },
      props: { ...props, section: { start: placed(-500, -1000), end: placed(8000, -1000), depthMm: 2000, direction: 1 } },
    },
    plan("view-a1105-ceiling-plan", "Wall over openings: ceiling plan", "ceiling_plan"),
    plan("view-a1105-floor-plan", "Wall over openings: floor plan", "floor_plan"),
    {
      type: "create_sheet", sheetId, number: "A-1105", name: "WALL OVER OPENINGS", discipline: "architecture",
      group: "Architectural", sortOrder: 1105, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1105-headers", ownerId: sheetId, at: { x: 22, y: 20 },
      width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "THE WALL OVER AN OPENING, SEEN FROM BELOW", bold: true }] },
        { runs: [{ text: "A ceiling plan looks up, so it shows the wall over the first two openings as thin lines on both faces. The third opening reaches the wall's top, so nothing is over it." }] },
        { runs: [{ text: "The floor plan looks down and shows none. The line along the middle of each opening is the opening's own symbol, in both plans." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1105-elevation", sheetId, viewId: "view-a1105-elevation", center: { x: 187, y: 108 }, scale: 50 },
    { type: "place_viewport", viewportId: "vp-a1105-ceiling-plan", sheetId, viewId: "view-a1105-ceiling-plan", center: { x: 175, y: 172 }, scale: 50 },
    { type: "place_viewport", viewportId: "vp-a1105-floor-plan", sheetId, viewId: "view-a1105-floor-plan", center: { x: 175, y: 218 }, scale: 50 },
  ];
}

// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { roomWallFinishes, type Command, type ModelState, type RoomWallFinishes } from "@permitzip/bim-kernel";

/**
 * A-1106: the finish each wall shows a room, and how much of it, for office 219 and the two halves its separation line
 * makes. The rooms, walls and finishes are the campus's own, so nothing is added that its load, energy or room
 * schedules would count. Every figure is measured with `roomWallFinishes`.
 */
const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const WALL_FINISHES_SHEET = "sheet-a1106";
export const WALL_FINISHES_NOTE = "note-a1106-areas";
export const WALL_FINISHES_ROOMS = ["sp-219", "sp-219a", "sp-219b"] as const;
const VIEWS = { plan: "view-a1106-plan", inside: "view-a1106-inside" } as const;

/** A plan and a 3D view cut at the ceiling, and no elevations: their marks would print on the campus's other plans. */
export function showcaseWallFinishViews(): readonly Command[] {
  const props = { discipline: "architecture", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete" };
  return [
    {
      type: "create_view", viewId: VIEWS.plan, name: "Office 219", viewType: "floor_plan", crop: { min: at(208, -7), max: at(236, 27) },
      props: { ...props, level: "Level 1", scale: 48, hiddenCategories: ["grids", "lighting_fixtures", "part_marks"] },
    },
    {
      type: "create_3d_view", viewId: VIEWS.inside, name: "Office 219, cut at its ceiling", projection: "orthographic", lookFrom: "south_east", showCropBox: false,
      cropBox: { center: { ...at(222, 10), z: Math.round(5 * FT) }, halfSize: { x: Math.round(12 * FT), y: Math.round(16 * FT), z: Math.round(5 * FT) }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: VIEWS.inside, props },
    { type: "create_sheet", sheetId: WALL_FINISHES_SHEET, number: "A-1106", name: "ROOM WALL FINISHES", discipline: "architecture", group: "Architectural", sortOrder: 1106 },
    { type: "place_viewport", viewportId: "vp-a1106-plan", sheetId: WALL_FINISHES_SHEET, viewId: VIEWS.plan, center: { x: 190, y: 330 } },
    { type: "place_viewport", viewportId: "vp-a1106-inside", sheetId: WALL_FINISHES_SHEET, viewId: VIEWS.inside, center: { x: 500, y: 330 }, scale: 48 },
  ];
}

/** The sheet's note, measured from the finished model. */
export function showcaseWallFinishNote(model: ModelState): readonly Command[] {
  // The note is a snapshot. Show both systems so it still reads correctly after a unit switch.
  const area = (m2: number | null): string => {
    if (m2 === null) throw new Error("A-1106 needs every wall face of office 219 measured");
    return `${m2.toFixed(2)} (${convert(m2, "m2", "ft2").toFixed(2)})`;
  };
  const { rooms } = roomWallFinishes(model, { spaceIds: WALL_FINISHES_ROOMS });
  if (rooms.length !== WALL_FINISHES_ROOMS.length || rooms.some((r) => r.notMeasured.length > 0)) throw new Error("A-1106 needs office 219 and both of its halves");
  const line = (room: RoomWallFinishes): string =>
    `${room.number}: ${room.byMaterial.map((t) => `${(t.name ?? "finish not told").toUpperCase()} GROSS ${area(t.grossM2)}, OPENINGS ${area(t.netM2 === null ? null : t.grossM2 - t.netM2)}, NET ${area(t.netM2)}`).join("; ")}.${
      room.virtualMm > 0 ? ` SEPARATION LINE ${convert(room.virtualMm, "mm", "m").toFixed(2)} (${convert(room.virtualMm, "mm", "ft").toFixed(2)}), NO FINISH.` : ""}`;
  const capped = rooms.flatMap((r) => r.faces).every((f) => f.heightSource === "room_ceiling_height");
  return [{
    type: "create_text_note", itemId: WALL_FINISHES_NOTE, ownerId: WALL_FINISHES_SHEET, at: { x: 75, y: 130 }, width: 640, textSize: 2.7,
    paragraphs: [
      { runs: [{ text: "ROOM WALL FINISHES  /  OFFICE 219, MEASURED FROM THE MODEL AT SETUP. AREAS IN M² (SQ FT), SEPARATION LENGTH IN METRES (FEET). FIGURES ROUNDED INDIVIDUALLY.", bold: true }] },
      ...rooms.map((room, i) => ({ runs: [{ text: `${i + 1}. ${line(room)}` }] })),
      { runs: [{ text: `4. EACH WALL COUNTS ON THE SIDE FACING THE ROOM${capped ? ", UP TO THE CEILING HEIGHT SET ON THE ROOM" : ""}. 219A AND 219B ARE PARTS OF 219: DON'T ADD ALL THREE. THE WALL DOWN THE MIDDLE OF THE PLAN IS A STEM WALL BELOW THE FLOOR, SO IT HAS NO FACE HERE. OPENING RETURNS, TRIM AND WASTE ARE NOT INCLUDED.` }] },
      { runs: [{ text: "5. RUN ROOM-WALL-FINISHES WITH SHOWCASE = TRUE FOR THE CURRENT MODEL. WITH IT FALSE, THE SCRIPT DRAWS A WALL TILED ON ONE SIDE AND PAINTED ON THE OTHER." }] },
    ],
  }];
}

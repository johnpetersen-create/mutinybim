// SPDX-License-Identifier: Apache-2.0
import { polygonBounds, spaceOutlines, turningSpace, type Command, type ModelState, type TurningSpace } from "@permitzip/bim-kernel";

/**
 * A-1099, second plan: the largest clear circle in two Level 2 rooms, against a sample diameter. The circles and the
 * figures in the note are what `turningSpace` finds in the model; a script gets the same from `building.turningSpace`.
 */
export const TURNING_SPACE_ROOMS = ["sp-201", "sp-202"] as const;
export const TURNING_SPACE_PLAN = "view-a1099-turning-space";
export const TURNING_SPACE_NOTE = "note-a1099-turning-space";
const SHEET = "sheet-a1099-path-of-travel";
const SAMPLE = { diameterMm: 1525, band: { bottomMm: 50, topMm: 2000 } } as const;

export function showcaseTurningSpaces(model: ModelState): TurningSpace[] {
  return TURNING_SPACE_ROOMS.filter((id) => model.elements[id]?.kind === "space").map((spaceId) => turningSpace(model, { spaceId, ...SAMPLE }));
}

function lineOf(model: ModelState, r: TurningSpace): string {
  const space = model.elements[r.spaceId];
  const room = space?.kind === "space" ? `${space.number} ${space.name}` : r.spaceId;
  const said = { fits: "FITS", too_small: "TOO SMALL", uncertain: "UNCERTAIN", no_outline: "NO OUTLINE" }[r.result];
  const by = r.limitedBy.map((l) => l.elementId ?? `side ${l.side}`).join(", ");
  return `${room}: ${said}. Largest circle ${Math.floor(r.diameterMm.found)} mm, between ${by}.`;
}

export function showcaseTurningSpace(model: ModelState): Command[] {
  const found = showcaseTurningSpaces(model);
  const outlines = TURNING_SPACE_ROOMS.flatMap((id) => {
    const space = model.elements[id];
    return space?.kind === "space" ? spaceOutlines(model.elements, space).flat() : [];
  });
  const bounds = polygonBounds(outlines);
  if (found.length === 0 || !bounds) return [];
  return [
    {
      type: "create_view", viewId: TURNING_SPACE_PLAN, name: "Turning space", viewType: "floor_plan",
      crop: { min: { x: bounds.min.x - 600, y: bounds.min.y - 600 }, max: { x: bounds.max.x + 600, y: bounds.max.y + 600 } },
      props: { level: "Level 2", discipline: "architecture", scale: 128, showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "opening_tags"], showClearanceLabels: false },
    },
    ...found.flatMap((r): Command[] => r.centre ? [{
      type: "add_drawing_item", itemId: `a1099-turning-${r.spaceId}`, ownerId: TURNING_SPACE_PLAN, shape: "circle",
      points: [r.centre, { x: r.centre.x + r.diameterMm.found / 2, y: r.centre.y }], lineStyle: { weight: "wide" },
    }] : []),
    { type: "place_viewport", viewportId: "vp-a1099-turning-space", sheetId: SHEET, viewId: TURNING_SPACE_PLAN, center: { x: 270, y: 200 } },
    {
      type: "create_text_note", itemId: TURNING_SPACE_NOTE, ownerId: SHEET, at: { x: 240, y: 125 }, width: 108, textSize: 2.05,
      paragraphs: [
        { runs: [{ text: "TURNING SPACE: LEVEL 2", bold: true }] },
        { runs: [{ text: `Sample input: ${SAMPLE.diameterMm} mm circle, clear from ${SAMPLE.band.bottomMm} mm to 2 m above the floor. Layout check only.` }] },
        ...found.map((r) => ({ runs: [{ text: lineOf(model, r) }] })),
      ],
    },
  ];
}

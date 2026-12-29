// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import type { ComponentFootprints } from "@permitzip/bim-pack-architecture";

/**
 * A-1104: furniture and casework footprints in floor plans. One synthetic break room on three plans:
 *
 * - Left: a new architectural plan. Every piece draws, the upper cabinets dashed because they are above the cut plane.
 * - Middle: a plumbing plan that asks for casework only, so its furniture switch stays unset. It prints halftone, like the walls.
 * - Right: the same architectural plan with both switched off, as a plan made before the setting prints.
 *
 * Synthetic, in its own group, shown only on A-1104.
 */
const FT = 304.8;
const IN = 25.4;
const at = (xFt: number, yFt: number) => ({ x: Math.round(420_000 + xFt * FT), y: Math.round(560_000 + yFt * FT) });

export const FURNITURE_PLANS_GROUP = "group-a1104-furniture-plans";
export const FURNITURE_PLANS_SHEET = "sheet-a1104";
export const FURNITURE_PLANS_VIEWS = { architecture: "view-a1104-architecture", plumbing: "view-a1104-plumbing", off: "view-a1104-off" } as const;
export const FURNITURE_PLANS_IDS = {
  walls: ["a1104-wall-s", "a1104-wall-e", "a1104-wall-n", "a1104-wall-w"],
  furniture: ["a1104-table", "a1104-chair-a", "a1104-chair-b"],
  casework: ["a1104-base", "a1104-upper"],
} as const;

const CORNERS = [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] as const;

const piece = (elementId: string, category: "furniture" | "casework", label: string, x: number, y: number, size: { w: number; d: number; h: number }, more: { rotationDeg?: number; baseIn?: number } = {}): Command => ({
  type: "create_element", elementId, levelId: "L1", kind: "component", category, label,
  placement: { kind: "point", position: at(x, y), rotationDeg: more.rotationDeg ?? 0 },
  ...(more.baseIn ? { baseOffsetMm: Math.round(more.baseIn * IN) } : {}),
  size: { widthMm: Math.round(size.w * IN), depthMm: Math.round(size.d * IN), heightMm: Math.round(size.h * IN) },
});

const view = (viewId: string, name: string, discipline: string, componentFootprints?: ComponentFootprints): Command => ({
  type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: at(-1.5, -1.5), max: at(17.5, 13.5) },
  props: { level: "Level 1", scale: 32, discipline, groupDisplay: { [FURNITURE_PLANS_GROUP]: "show" }, ...(componentFootprints ? { componentFootprints } : {}) },
});

export function showcaseFurniturePlans(): readonly Command[] {
  const place = (viewportId: string, viewId: string, x: number): Command => ({ type: "place_viewport", viewportId, sheetId: FURNITURE_PLANS_SHEET, viewId, center: { x, y: 250 } });
  return [
    ...FURNITURE_PLANS_IDS.walls.map((elementId, i): Command => ({
      type: "create_element", elementId, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: CORNERS[i] ?? CORNERS[0], end: CORNERS[(i + 1) % 4] ?? CORNERS[0] }, size: { heightMm: Math.round(9 * FT), thicknessMm: Math.round(5 * IN) },
    })),
    piece("a1104-table", "furniture", "Table", 5, 5, { w: 60, d: 30, h: 29 }, { rotationDeg: 30 }),
    piece("a1104-chair-a", "furniture", "Chair", 4, 6.75, { w: 18, d: 18, h: 32 }, { rotationDeg: 30 }),
    piece("a1104-chair-b", "furniture", "Chair", 6, 3.25, { w: 18, d: 18, h: 32 }, { rotationDeg: 30 }),
    piece("a1104-base", "casework", "Base cabinets", 12, 10.75, { w: 72, d: 24, h: 36 }),
    piece("a1104-upper", "casework", "Upper cabinets", 12, 11.25, { w: 72, d: 12, h: 30 }, { baseIn: 54 }),
    { type: "create_group", groupId: FURNITURE_PLANS_GROUP, name: "A-1104 Furniture in plans", description: "Synthetic break room shown only on A-1104.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: Object.values(FURNITURE_PLANS_IDS).flat(), groupId: FURNITURE_PLANS_GROUP },
    view(FURNITURE_PLANS_VIEWS.architecture, "Furniture plan", "architecture"),
    view(FURNITURE_PLANS_VIEWS.plumbing, "Plumbing plan, casework shown", "plumbing", { casework: true }),
    view(FURNITURE_PLANS_VIEWS.off, "Furniture and casework off", "architecture", { furniture: false, casework: false }),
    { type: "create_sheet", sheetId: FURNITURE_PLANS_SHEET, number: "A-1104", name: "FURNITURE AND CASEWORK IN PLANS", discipline: "architecture", group: "Architectural", sortOrder: 1104 },
    place("vp-a1104-architecture", FURNITURE_PLANS_VIEWS.architecture, 170),
    place("vp-a1104-plumbing", FURNITURE_PLANS_VIEWS.plumbing, 410),
    place("vp-a1104-off", FURNITURE_PLANS_VIEWS.off, 650),
    {
      type: "create_text_note", itemId: "note-a1104-basis", ownerId: FURNITURE_PLANS_SHEET, at: { x: 100, y: 400 }, width: 650, textSize: 2.7,
      paragraphs: [
        { runs: [{ text: "FURNITURE AND CASEWORK IN PLANS", bold: true }] },
        { runs: [{ text: "1. LEFT: A NEW ARCHITECTURAL PLAN DRAWS EVERY PIECE. THE UPPER CABINETS ARE DASHED BECAUSE THEY ARE ABOVE THE CUT PLANE." }] },
        { runs: [{ text: "2. MIDDLE: A PLUMBING PLAN DRAWS NONE UNTIL ASKED. THIS ONE ASKS FOR CASEWORK ONLY AND PRINTS IT HALFTONE. ITS FURNITURE SWITCH STAYS UNSET." }] },
        { runs: [{ text: "3. RIGHT: BOTH SWITCHED OFF. A PLAN MADE BEFORE THIS SETTING PRINTS THE SAME WAY. SYNTHETIC DEMONSTRATION ROOM." }] },
      ],
    },
  ];
}

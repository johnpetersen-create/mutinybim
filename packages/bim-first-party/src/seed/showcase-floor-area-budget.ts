// SPDX-License-Identifier: Apache-2.0
import { floorRoomCoverage, type Command, type FloorRoomCoverage, type Level, type ModelState } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";

/**
 * G-472 (#2322): the Level 2 terrace slab against a stated area budget.
 * building.floorRoomCoverage with a budget sets the slab's net plan area
 * against a 78 ft² target for the balcony terrace (204) and a 4 ft²
 * reserve. The note's figures come from that read on the seeded model, not
 * typed in. (The issue named G-442, which the walk avatars now hold.)
 */
export const FLOOR_BUDGET_SHEET = "sheet-g472-floor-area-budget";
export const FLOOR_BUDGET_PLAN = "view-g472-terrace-plan";
export const FLOOR_BUDGET_NOTE = "note-g472-floor-area-budget";
export const FLOOR_BUDGET_SLAB = "slab-l2-terrace";
export const FLOOR_BUDGET_ROOM = "sp-204";
export const FLOOR_BUDGET_TARGET_FT2 = 78;
export const FLOOR_BUDGET_RESERVE_FT2 = 4;

const FT = 304.8;
const M2_PER_FT2 = 0.09290304;

/** The read the sheet prints. */
export function showcaseFloorBudgetRead(model: ModelState): FloorRoomCoverage {
  const levels = Object.values(model.elements).filter((el): el is Level => el.kind === "level");
  return floorRoomCoverage(model.elements, FLOOR_BUDGET_SLAB, [FLOOR_BUDGET_ROOM], levels, "plan", undefined, {
    targets: [{ roomId: FLOOR_BUDGET_ROOM, area: measure("area", FLOOR_BUDGET_TARGET_FT2, "ft2") }],
    reserve: measure("area", FLOOR_BUDGET_RESERVE_FT2, "ft2"),
  });
}

/** "84.17 sq ft (7.82 m²)": the budget is stated in square feet, so they come first. */
export const budgetArea = (m2: number) => `${(m2 / M2_PER_FT2).toFixed(2)} sq ft (${m2.toFixed(2)} m²)`;

const STATUS_TEXT = { within: "Within budget", over_allocated: "Over allocated", underdetermined: "Underdetermined" } as const;

/** The note's figure lines: one per budget total and one per room. */
export function budgetLines(read: FloorRoomCoverage): string[] {
  if (read.status !== "checked") return [`Not checked: ${read.reason}`];
  const b = read.budget;
  if (!b) return ["No budget in the read."];
  return [
    `Net floor: ${budgetArea(b.floorArea.value)}. Targets: ${budgetArea(b.targetArea.value)}. Reserve: ${budgetArea(b.reserve.value)}.`,
    `Unprogrammed: ${budgetArea(b.unprogrammedArea.value)}. ${STATUS_TEXT[b.status]}.`,
    ...b.rooms.map((r) => {
      const diff = r.difference?.value;
      const over = diff === undefined ? "" : `, ${budgetArea(Math.abs(diff))} ${diff >= 0 ? "over" : "under"} its target`;
      return `${r.roomId}: modeled ${r.modelled ? budgetArea(r.modelled.value) : "not on this slab"}${over}.`;
    }),
    `Floor no room claims: ${budgetArea(read.unclaimed.area.value)} in ${read.unclaimed.regionCount} regions.`,
    ...b.reasons,
  ];
}

/** G-472's plan, sheet and note, from the model as seeded so far. */
export function showcaseFloorBudgetSheet(model: ModelState): readonly Command[] {
  const slab = model.elements[FLOOR_BUDGET_SLAB];
  if (slab?.kind !== "slab") throw new Error("G-472 needs the Level 2 terrace slab.");
  const outline = slab.placement?.kind === "area" ? slab.placement.outline : slab.outline;
  const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
  const read = showcaseFloorBudgetRead(model);
  return [
    {
      type: "create_view", viewId: FLOOR_BUDGET_PLAN, name: "Level 2 terrace slab and the balcony terrace", viewType: "floor_plan",
      crop: { min: { x: Math.min(...xs) - 2 * FT, y: Math.min(...ys) - 3 * FT }, max: { x: Math.max(...xs) + 2 * FT, y: Math.max(...ys) + 3 * FT } },
      props: { level: "Level 2", scale: 48, viewTemplateId: "vt-arch-plan" },
    },
    { type: "create_sheet", sheetId: FLOOR_BUDGET_SHEET, number: "G-472", name: "TERRACE FLOOR AREA BUDGET", discipline: "general", group: "Coordination", sortOrder: 8472, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g472-plan", sheetId: FLOOR_BUDGET_SHEET, viewId: FLOOR_BUDGET_PLAN, center: { x: 110, y: 170 } },
    {
      type: "create_text_note", itemId: FLOOR_BUDGET_NOTE, ownerId: FLOOR_BUDGET_SHEET, at: { x: 22, y: 30 }, width: 200, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A FLOOR AREA BUDGET ON THE TERRACE SLAB", bold: true }] },
        { runs: [{ text: "building.floorRoomCoverage with a budget sets a slab's net plan area against a target for each room and a reserve held back on purpose. It says whether the targets fit (within), need more than the slab has (over allocated), or leave a room without a target (underdetermined)." }] },
        { runs: [{ text: `Read of ${FLOOR_BUDGET_SLAB} with ${FLOOR_BUDGET_ROOM}, a ${FLOOR_BUDGET_TARGET_FT2} sq ft target and a ${FLOOR_BUDGET_RESERVE_FT2} sq ft reserve:`, bold: true }] },
        ...budgetLines(read).map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "Only the named rooms count. Run it: the floor-area-budget example with showcase on reads this slab without editing." }] },
      ],
    },
  ];
}

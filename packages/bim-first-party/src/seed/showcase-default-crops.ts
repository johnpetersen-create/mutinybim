// SPDX-License-Identifier: Apache-2.0
import { organizationOf, type Command, type ModelState, type ViewElement } from "@permitzip/bim-kernel";

/**
 * A-1117: views created with no crop frame what they draw. Four round
 * decks about a square shaft, the top one 34'-6" above Level 1, on four radial
 * grid lines drawn on Level 1:
 *
 * - Section: no crop given. The band every section starts with ends 30 ft
 *   above Level 1, through the top storey; the crop grows past the top deck.
 * - Plan of L1 Ceiling: a level with no work of this group. It draws the
 *   grid lines that pass through, and takes its crop from them; it used to
 *   take a 60 x 60 ft box at the project's origin and print none of them.
 *
 * The sheet states both crops as the commands saved them. Synthetic, in its
 * own group, shown only on A-1117.
 */
const FT = 304.8;
const IN = 25.4;
export const DEFAULT_CROP_GROUP = "group-a1117-frame";
export const DEFAULT_CROP_SECTION = "view-a1117-section";
export const DEFAULT_CROP_PLAN = "view-a1117-plan";
export const DEFAULT_CROP_SHEET = "sheet-a1117-default-crops";
export const DEFAULT_CROP_GRIDS = ["a1117-grid-1", "a1117-grid-2", "a1117-grid-3", "a1117-grid-4"] as const;
/** The decks' centre: clear of the campus and of every other witness. */
export const DEFAULT_CROP_CENTRE = { x: 420_000, y: 500_000 } as const;

const DECK_RADIUS_FT = 25;
const SHAFT_HALF_FT = 6;
export const DEFAULT_CROP_GRID_RADIUS_FT = 34;
const STOREY_FT = 11.5;
const STOREYS = 3;
/** Top of the top deck above Level 1. */
export const DEFAULT_CROP_TOP_FT = STOREYS * STOREY_FT;

const at = (radiusFt: number, turn: number) => ({
  x: Math.round(DEFAULT_CROP_CENTRE.x + radiusFt * FT * Math.cos(turn * 2 * Math.PI)),
  y: Math.round(DEFAULT_CROP_CENTRE.y + radiusFt * FT * Math.sin(turn * 2 * Math.PI)),
});

/** The decks, shaft and grid lines, in their group. */
export function showcaseDefaultCropFrame(): readonly Command[] {
  const cmds: Extract<Command, { type: "create_element" }>[] = [];
  const outline = Array.from({ length: 24 }, (_, i) => at(DECK_RADIUS_FT, i / 24));
  for (let deck = 0; deck <= STOREYS; deck++) {
    const baseOffsetMm = Math.round(deck * STOREY_FT * FT);
    cmds.push({
      type: "create_element", elementId: `a1117-deck-${deck + 1}`, kind: "slab", levelId: "L1",
      placement: { kind: "area", outline }, baseOffsetMm, size: { thicknessMm: Math.round(6 * IN) },
      values: { mark: `DECK ${deck + 1}`, "material.id": "architecture.concrete_slab" },
    });
  }
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x = 0, y = 0]) => ({ x: Math.round(DEFAULT_CROP_CENTRE.x + x * SHAFT_HALF_FT * FT), y: Math.round(DEFAULT_CROP_CENTRE.y + y * SHAFT_HALF_FT * FT) }));
  corners.forEach((start, i) => {
    const end = corners[(i + 1) % corners.length];
    if (!end) return;
    cmds.push({
      type: "create_element", elementId: `a1117-shaft-${i + 1}`, kind: "wall", levelId: "L1",
      placement: { kind: "line", start, end }, size: { heightMm: Math.round(DEFAULT_CROP_TOP_FT * FT - 6 * IN), thicknessMm: Math.round(8 * IN) },
      values: { "material.id": "architecture.concrete_slab" },
    });
  });
  DEFAULT_CROP_GRIDS.forEach((elementId, i) => {
    cmds.push({
      type: "create_element", elementId, kind: "grid", levelId: "L1", label: `DQ${i + 1}`,
      placement: { kind: "line", start: at(DEFAULT_CROP_GRID_RADIUS_FT, i / 8 + 0.5), end: at(DEFAULT_CROP_GRID_RADIUS_FT, i / 8) },
    });
  });
  return [
    ...cmds,
    { type: "create_group", groupId: DEFAULT_CROP_GROUP, name: "A-1117 Round Decks", description: "Four round decks about a shaft on radial grid lines, shown only on A-1117.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: DEFAULT_CROP_GROUP, ids: cmds.map((c) => c.elementId) },
  ];
}

/** The section and the plan, both created with no crop. Run after `showcaseDefaultCropFrame`. */
export function showcaseDefaultCropViews(model: ModelState): readonly Command[] {
  // The campus's own work and grid stay off both views.
  const groupDisplay: Record<string, "show" | "hide"> = { [DEFAULT_CROP_GROUP]: "show" };
  for (const { id, entry } of organizationOf(model).groups) {
    if (id !== DEFAULT_CROP_GROUP && entry.defaultVisibility !== "hide") groupDisplay[id] = "hide";
  }
  // West to east 8 ft south of the centre, where the grid lines stand apart, looking north.
  const cutY = Math.round(DEFAULT_CROP_CENTRE.y - 8 * FT);
  const start = { x: at(38, 0.5).x, y: cutY };
  const end = { x: at(38, 0).x, y: cutY };
  return [
    {
      type: "create_view", viewId: DEFAULT_CROP_SECTION, name: "Section through the round decks", viewType: "section",
      props: {
        scale: 192, discipline: "architecture", groupDisplay,
        section: { start, end, depthMm: Math.round(30 * FT), direction: 1, showInDisciplines: ["architecture"] },
      },
    },
    { type: "create_view", viewId: DEFAULT_CROP_PLAN, name: "Round decks at L1 Ceiling", viewType: "floor_plan", props: { level: "L1 Ceiling", scale: 192, discipline: "architecture", groupDisplay } },
  ];
}

const feet = (mm: number): string => {
  const inches = Math.round(mm / IN);
  return `${Math.floor(inches / 12)}'-${inches % 12}"`;
};

function savedView(model: ModelState, id: string): ViewElement {
  const el = model.elements[id];
  if (el?.kind !== "view") throw new Error(`${id} was not created`);
  return el;
}

/** Sheet A-1117, stating the crops the two views were saved with. Run after `showcaseDefaultCropViews`. */
export function showcaseDefaultCropSheet(model: ModelState): readonly Command[] {
  const section = savedView(model, DEFAULT_CROP_SECTION);
  const plan = savedView(model, DEFAULT_CROP_PLAN);
  return [
    { type: "create_sheet", sheetId: DEFAULT_CROP_SHEET, number: "A-1117", name: "DEFAULT VIEW CROPS", discipline: "architecture", group: "Architectural", sortOrder: 1117, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1117-crops", ownerId: DEFAULT_CROP_SHEET, at: { x: 19, y: 21 }, width: 310, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "HOW NEW VIEWS FIT THE MODEL", bold: true }] },
        { runs: [{ text: `The top deck is ${feet(DEFAULT_CROP_TOP_FT * FT)} above Level 1. The new section extends beyond the usual 30 ft. It runs from ${feet(-section.cropMin.y)} below Level 1 to ${feet(section.cropMax.y)} above it.` }] },
        { runs: [{ text: `Only the grids pass through L1 Ceiling in this plan. They set the crop at ${feet(plan.cropMax.x - plan.cropMin.x)} x ${feet(plan.cropMax.y - plan.cropMin.y)} around the decks.` }] },
        { runs: [{ text: "After adding more work, use documents.setCrop(ctx, view, { fit: true }) to measure the view again." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1117-section", sheetId: DEFAULT_CROP_SHEET, viewId: DEFAULT_CROP_SECTION, center: { x: 80, y: 155 } },
    { type: "place_viewport", viewportId: "vp-a1117-plan", sheetId: DEFAULT_CROP_SHEET, viewId: DEFAULT_CROP_PLAN, center: { x: 268, y: 155 } },
  ];
}

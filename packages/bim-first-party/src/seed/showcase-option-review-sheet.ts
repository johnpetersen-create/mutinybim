// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * G-979: one design option on a draft review sheet (#2353, second slice).
 * The option-review-sheet example draws this sheet on an option branch: a
 * Level 1 plan, the south elevation, a 3D view and an areas schedule of the
 * reviewed rooms (101 to 104), with a draft note that ties the sheet to the
 * option's saved version only when the branch is still at that save. The
 * Showcase is Main, so the sheet here is drawn from the model as it stands
 * and its note says it is not tied. G-978 lists what each option changed.
 */

export const OPTION_REVIEW_SHEET = "sheet-g979-option-review";
export const OPTION_REVIEW_NOTE = "note-g979-option-review";
export const OPTION_REVIEW_PLAN = "view-g979-option-plan";
export const OPTION_REVIEW_SOUTH = "view-g979-option-south";
export const OPTION_REVIEW_3D = "view-g979-option-3d";
export const OPTION_REVIEW_AREAS = "view-g979-option-areas";
/** The rooms the option reviews, and their numbers on the areas schedule. */
export const OPTION_REVIEW_ROOMS = ["sp-101", "sp-102", "sp-103", "sp-104"] as const;
export const OPTION_REVIEW_NUMBERS = ["101", "102", "103", "104"] as const;

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: Math.round(x * FT * 10) / 10, y: Math.round(y * FT * 10) / 10 });

/** The four views, the sheet, its viewports and the draft note: the same calls the example makes. */
export function showcaseOptionReviewSheet(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: OPTION_REVIEW_PLAN, name: "Option review: Level 1", viewType: "floor_plan",
      crop: { min: pt(-6, -5), max: pt(62, 34) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", hideDeviceMarks: true, showClearanceLabels: false, hideDrafting: ["callouts", "part_marks", "run_labels", "explicit_tags"] },
    },
    {
      type: "create_view", viewId: OPTION_REVIEW_SOUTH, name: "Option review: South", viewType: "elevation",
      crop: { min: pt(0, -1), max: pt(68, 31) },
      props: {
        // This elevation reviews model geometry, not the coincident section DWG and its fixed annotations.
        scale: 96, discipline: "architecture", hiddenElementIds: ["cad-arch-sec-ew"],
        section: { start: pt(-6, -8), end: pt(62, -8), depthMm: Math.round(45 * FT), direction: 1, referencingViewId: OPTION_REVIEW_PLAN, markOnSourceOnly: true },
      },
    },
    {
      type: "create_3d_view", viewId: OPTION_REVIEW_3D, name: "Option review: 3D",
      lookFrom: "south_east", projection: "orthographic", fit: { elementIds: [...OPTION_REVIEW_ROOMS] }, showCropBox: false,
    },
    { type: "set_view_properties", viewId: OPTION_REVIEW_3D, props: { visualStyle: "hidden_line", discipline: "architecture" } },
    {
      type: "create_view", viewId: OPTION_REVIEW_AREAS, name: "Option review: Areas", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "Option review: Areas",
          source: { kind: "classes", classes: ["gen.space"], includeSubclasses: true, scope: { levels: ["Level 1"] } },
          columns: [
            { id: "number", kind: "field", path: "number" },
            { id: "name", kind: "field", path: "name" },
            { id: "level", kind: "field", path: "level" },
            { id: "area", kind: "field", path: "area", total: true },
          ],
          filters: [{ path: "number", op: "in", value: [...OPTION_REVIEW_NUMBERS] }],
          sort: [{ path: "number", direction: "asc" }],
          groups: [], grandTotals: true, itemize: true,
          presentation: { kind: "list" }, display: { textSizeMm: 2.38, emptyText: "NONE" },
        },
      },
    },
    { type: "create_sheet", sheetId: OPTION_REVIEW_SHEET, number: "G-979", name: "DESIGN OPTION REVIEW (DRAFT)", discipline: "general", group: "General", sortOrder: 979 },
    { type: "place_viewport", viewportId: "vp-g979-option-plan", sheetId: OPTION_REVIEW_SHEET, viewId: OPTION_REVIEW_PLAN, center: { x: 240, y: 160 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-g979-option-south", sheetId: OPTION_REVIEW_SHEET, viewId: OPTION_REVIEW_SOUTH, center: { x: 240, y: 455 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-g979-option-3d", sheetId: OPTION_REVIEW_SHEET, viewId: OPTION_REVIEW_3D, center: { x: 640, y: 150 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-g979-option-areas", sheetId: OPTION_REVIEW_SHEET, viewId: OPTION_REVIEW_AREAS, center: { x: 640, y: 300 } },
    {
      type: "create_text_note", itemId: OPTION_REVIEW_NOTE, ownerId: OPTION_REVIEW_SHEET, at: { x: 470, y: 390 }, width: 300, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "DRAFT, NOT TIED TO A SAVED OPTION. Not issued or approved.", bold: true }] },
        { runs: [{ text: "The Showcase is Main, so this sheet shows the model as it stands, not a saved option." }] },
        { runs: [{ text: "HOW IT WORKS", bold: true }] },
        { runs: [{ text: "Save an option on its own branch, then run the option-review-sheet example there. It draws this plan, elevation, 3D view and areas schedule from the branch." }] },
        { runs: [{ text: "LIVE VIEWS change with the branch. The note records the saved version at creation only if the branch still matches it. branches.savedVersionGuard refuses the sheet when another actor edited the branch between saves. After the next save, update reads.stageAt.at and reads.savedVersionGuard.version and redraw with a new sheet number." }] },
        { runs: [{ text: "It issues, approves and merges nothing. G-978 lists what each option changed." }] },
      ],
    },
  ];
}

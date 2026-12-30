// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const FT = 304.8;
const SHEET = "sheet-g968-show-only";
export const SHOW_ONLY_VIEWS = { everything: "view-g968-everything", plumbing: "view-g968-plumbing", mechanical: "view-g968-mechanical", model: "view-g968-plumbing-3d", unclear: "view-g968-unclear", unclearHidden: "view-g968-unclear-hidden" } as const;

/**
 * G-968: one part of Level 1 in three plans that differ only in what they show, and a 3D view of its plumbing. The
 * architect's drawing placed under Level 1 is hidden by hand: it is no object, so Show only leaves it in. The objects
 * are the campus's own; a linked file's follow the same setting (`show-only-one-trade`). Two small plans of the imported
 * planters, boulder and roof plate (G-921) show what becomes of objects no discipline is known for.
 */
export function showcaseShowOnlySheet(): Command[] {
  const plans = [
    { viewId: SHOW_ONLY_VIEWS.everything, name: "Level 1: everything", center: { x: 175, y: 175 } },
    { viewId: SHOW_ONLY_VIEWS.plumbing, name: "Level 1: plumbing only", only: "plumbing", center: { x: 465, y: 175 } },
    { viewId: SHOW_ONLY_VIEWS.mechanical, name: "Level 1: mechanical only", only: "mechanical", center: { x: 175, y: 385 } },
  ];
  const unclear = [
    { viewId: SHOW_ONLY_VIEWS.unclear, name: "Architecture, unclear shown", showOnlyUnidentified: true, center: { x: 695, y: 270 } },
    { viewId: SHOW_ONLY_VIEWS.unclearHidden, name: "Architecture, unclear hidden", showOnlyUnidentified: false, center: { x: 695, y: 350 } },
  ];
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  return [
    { type: "create_sheet", sheetId: SHEET, number: "G-968", name: "SHOW ONLY ONE DISCIPLINE", discipline: "general", group: "General", sortOrder: 968 },
    ...plans.flatMap(({ viewId, name, only, center }): Command[] => [
      {
        type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: { x: -500, y: -500 }, max: { x: 13_500, y: 8_500 } },
        props: { level: "Level 1", scale: 64, hideDrafting: ["tags"], hiddenElementIds: ["cad-arch-plan-l1"], ...(only ? { showOnlyDisciplines: [only] } : {}) },
      },
      { type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId: SHEET, viewId, center },
    ]),
    ...unclear.flatMap(({ viewId, name, showOnlyUnidentified, center }): Command[] => [
      {
        type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: { x: -201_500, y: 288_000 }, max: { x: -190_500, y: 292_000 } },
        props: { level: "Level 1", scale: 96, hideDrafting: ["tags"], showOnlyDisciplines: ["architecture"], showOnlyUnidentified },
      },
      { type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId: SHEET, viewId, center },
    ]),
    {
      type: "create_3d_view", viewId: SHOW_ONLY_VIEWS.model, name: "Plumbing only, from the south-west", lookFrom: "south_west", projection: "orthographic", showCropBox: false,
      cropBox: { center: { x: 8_000, y: 4_000, z: 5 * FT }, halfSize: { x: 8_500, y: 4_500, z: 8 * FT }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: SHOW_ONLY_VIEWS.model, props: { scale: 96, showOnlyDisciplines: ["plumbing"] } },
    { type: "place_viewport", viewportId: "vp-g968-plumbing-3d", sheetId: SHEET, viewId: SHOW_ONLY_VIEWS.model, center: { x: 465, y: 385 } },
    {
      type: "create_text_note", itemId: "note-g968-show-only", ownerId: SHEET, at: { x: 645, y: 60 }, width: 145, textSize: 3,
      paragraphs: [
        line("SHOW ONLY ONE DISCIPLINE", true),
        line("The three plans have the same crop, scale and level. Only Show only differs: Everything, Plumbing, Mechanical. The 3D view shows only Plumbing too."),
        line("Set it in View properties under Discipline, in a view template, or in a script with documents.setView(ctx, view, { showOnly: [\"plumbing\"] })."),
        line("What is left out is gone from the live view and the print. Levels, grids, notes, dimensions and drawings placed under the plan stay."),
        line("The model's own objects and those of linked IFC files follow it."),
        line("An object with no clear discipline shows with any choice, so none goes missing unnoticed. The two small plans show Architecture: the planters and the boulder have no clear discipline, the roof plate has. Clear the box under Show only, or set showUnidentified: false, to hide them."),
      ],
    },
  ];
}

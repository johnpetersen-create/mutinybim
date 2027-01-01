// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";

/**
 * S-545: the steel an experimental shear plate fabrication package starts from.
 *
 * One beam and two columns, live from the model, and the section, grade and length the export reads from them. The
 * plates, bolts and welds are not in the model, so none is drawn: a script states them, and the export writes them to
 * files marked NOT FOR FABRICATION (`structural.exportShearPlateFabrication`).
 *
 * Synthetic, far outside the campus, in its own group shown only on S-545.
 */
const FT = 304.8;
const X0 = 600_000;
const Y0 = 700_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });

export const SHEAR_PLATE_GROUP = "group-s545-shear-plate";
export const SHEAR_PLATE_SHEET = "sheet-s545";
export const SHEAR_PLATE_IDS = { beam: "s545-beam", start: "s545-col-1", end: "s545-col-2" } as const;

export const SHEAR_PLATE_SCHEDULE: ScheduleDefinitionV2 = {
  name: "STEEL READ FROM THE MODEL",
  source: { kind: "classes", classes: ["struct.column_steel", "struct.beam_steel"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "section", kind: "field", path: "section", heading: "SECTION" },
    { id: "struct.grade", kind: "field", path: "struct.grade", heading: "GRADE" },
    { id: "qto.length", kind: "field", path: "qto.length", heading: "MODEL LENGTH" },
  ],
  filters: [{ path: "group_id", op: "equals", value: SHEAR_PLATE_GROUP }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 3.5, emptyText: "NONE" },
};

/** A W18X35 between the flanges of two W10X33 columns, 20 ft apart. */
export function showcaseShearPlateMembers(): readonly Command[] {
  const column = (elementId: string, x: number, mark: string): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "column", classId: "struct.column_steel", material: "steel", placement: { kind: "point", position: at(x, 0), rotationDeg: 90 },
    size: { heightMm: 14 * FT }, values: { "struct.section": "W10X33", "struct.grade": "A992", mark },
  });
  return [
    column(SHEAR_PLATE_IDS.start, 0, "SP-C1"), column(SHEAR_PLATE_IDS.end, 20, "SP-C2"),
    { type: "create_element", elementId: SHEAR_PLATE_IDS.beam, levelId: "L1", kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: at(0, 0), end: at(20, 0) }, baseOffsetMm: 12 * FT, values: { "struct.section": "W18X35", "struct.grade": "A992", mark: "SP-B1" } },
  ];
}

/** The live plan, elevation, section, schedule and note. Run after `showcaseShearPlateMembers`. */
export function showcaseShearPlateSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(SHEAR_PLATE_IDS).filter((id) => model.elements[id] !== undefined), show = { [SHEAR_PLATE_GROUP]: "show" as const };
  const plan = "view-s545-plan";
  const tag = (elementId: string, x: number, y: number): Command => ({ type: "add_drawing_item", itemId: `tag-${elementId}`, ownerId: plan, shape: "tag", points: [at(x, y)], tag: { elementId, template: "mark", leader: false, mask: true } });
  const cut = (viewId: string, name: string, scale: number, start: { x: number; y: number }, end: { x: number; y: number }, depthFt: number, crop: readonly [number, number, number, number]): Command => ({
    type: "create_view", viewId, name, viewType: "section", crop: { min: { x: crop[0] * FT, y: crop[1] * FT }, max: { x: crop[2] * FT, y: crop[3] * FT } },
    props: { scale, discipline: "structure", detailLevel: "fine", groupDisplay: show, section: { start, end, depthMm: depthFt * FT, direction: 1, referencingViewId: plan, showInDisciplines: ["structure"] } },
  });
  return [
    { type: "create_group", groupId: SHEAR_PLATE_GROUP, name: "S-545 Shear plate steel", description: "A beam and two columns for the shear plate fabrication export, shown only on S-545.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: SHEAR_PLATE_GROUP },
    { type: "create_view", viewId: plan, name: "Shear plate steel plan", viewType: "floor_plan", crop: { min: at(-3, -4), max: at(23, 4) }, props: { level: "Level 1", scale: 24, discipline: "structure", detailLevel: "fine", groupDisplay: show } },
    tag(SHEAR_PLATE_IDS.start, 0, 1.5), tag(SHEAR_PLATE_IDS.end, 20, 1.5), tag(SHEAR_PLATE_IDS.beam, 10, 1.5),
    cut("view-s545-elevation", "SP-B1 between its columns", 24, at(-3, -2), at(23, -2), 4, [0, -1, 26, 16]),
    cut("view-s545-section", "SP-B1 section", 8, at(10, -1), at(10, 1), 1, [0, 10, 2, 12.5]),
    { type: "create_view", viewId: "view-s545-schedule", name: "Shear Plate Steel", viewType: "schedule", props: { discipline: "structure", scheduleV2: SHEAR_PLATE_SCHEDULE } },
    { type: "create_sheet", sheetId: SHEAR_PLATE_SHEET, number: "S-545", name: "SHEAR PLATE EXPORT STEEL", discipline: "structure", group: "Structural", sortOrder: 368.9 },
    { type: "place_viewport", viewportId: "vp-s545-plan", sheetId: SHEAR_PLATE_SHEET, viewId: plan, center: { x: 245, y: 440 } },
    { type: "place_viewport", viewportId: "vp-s545-elevation", sheetId: SHEAR_PLATE_SHEET, viewId: "view-s545-elevation", center: { x: 245, y: 230 } },
    { type: "place_viewport", viewportId: "vp-s545-section", sheetId: SHEAR_PLATE_SHEET, viewId: "view-s545-section", center: { x: 615, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s545-schedule", sheetId: SHEAR_PLATE_SHEET, viewId: "view-s545-schedule", center: { x: 615, y: 260 } },
    {
      type: "create_text_note", itemId: "note-s545-basis", ownerId: SHEAR_PLATE_SHEET, at: { x: 495, y: 500 }, width: 250, textSize: 3,
      paragraphs: [
        { runs: [{ text: "SHEAR PLATE FABRICATION EXPORT (EXPERIMENTAL)", bold: true }] },
        { runs: [{ text: "1. STRUCTURAL.EXPORTSHEARPLATEFABRICATION READS THE SECTION, GRADE, ENDS AND TOP OF THIS BEAM AND ITS COLUMNS FROM THE MODEL. CHANGE THE STEEL AND THE NEXT EXPORT FOLLOWS." }] },
        { runs: [{ text: "2. THE SCRIPT STATES THE PLATES, BOLTS AND WELDS. THEY ARE NOT IN THE MODEL, SO THIS SHEET DRAWS NONE." }] },
        { runs: [{ text: "3. THE EXPORT IS A SEPARATE ZIP: A BEAM AND A PLATE DRAWING, NC1 FILES, LISTS AND A CHECK REPORT, EACH MARKED NOT FOR FABRICATION WITH PROVISIONAL TEMP MARKS. NO CONNECTION STRENGTH IS CHECKED." }] },
        { runs: [{ text: "4. SYNTHETIC DEMONSTRATION MEMBERS, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}

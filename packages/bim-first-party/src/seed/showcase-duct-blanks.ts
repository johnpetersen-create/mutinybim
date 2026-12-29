// SPDX-License-Identifier: Apache-2.0
import { catalogElementId, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DUCT_CUT_LIST_DIAGRAM, DUCT_CUT_LIST_TYPE, type DuctCutListSpec } from "@permitzip/bim-pack-mechanical";

const FT = 304.8;
const IN = 25.4;
// Far outside the campus, clear of the other standalone duct sheets.
const at = (x: number, y = 0) => ({ x: 680_000 + x * FT, y: 250_000 + y * FT });

export const DUCT_BLANKS_SYSTEM = "sys-m407-duct-blanks";
export const DUCT_BLANKS_GROUP = "group-m407-duct-blanks";
export const DUCT_BLANKS_SHEET = "sheet-m407";
export const ROUND_BLANKS_SHEET = "sheet-m407r";
export const DUCT_BLANKS_LIST = "Supply SA-7";

const system = { id: DUCT_BLANKS_SYSTEM, kind: "supply_air" as const, name: "Supply Air (M-407 demo)" };
const rect = (width: number, height: number) => ({ shape: "rect" as const, width: width * IN, height: height * IN });
const duct = { type: "route_run" as const, levelId: "L1", domain: "duct" as const, system, insulation: null };

/** M-407: a 24x12 supply duct that drops to 16x12, with a tap. Synthetic, on its own system. */
export const showcaseDuctBlankRuns = (): readonly Command[] => [
  { ...duct, idPrefix: "m407-round", size: { shape: "round", diameter: 300 }, elevationMm: 10 * FT,
    points: [at(0, -10), at(3400 / FT, -10)] },
  { ...duct, idPrefix: "m407-a", size: rect(24, 12), elevationMm: 10 * FT, points: [at(0), at(20)] },
  { ...duct, idPrefix: "m407-b", size: rect(16, 12), elevationMm: 10 * FT, from: { kind: "run_end", elementId: "m407-a-s1", port: "end" }, points: [at(20), at(32)] },
  { ...duct, idPrefix: "m407-t", size: rect(10, 6), from: { kind: "run_branch", segmentId: "m407-a-s1" }, points: [at(7), at(7, 6)] },
];

/** The saved list with made-up shop sizes, and its live sheet. Run after `showcaseDuctBlankRuns`. */
export function showcaseDuctBlankSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === DUCT_BLANKS_SYSTEM).map((el) => el.id);
  // Worked out here: the record type is known only once the Mechanical add-on is loaded.
  const record = catalogElementId(DUCT_CUT_LIST_TYPE, DUCT_BLANKS_LIST);
  const list: DuctCutListSpec = {
    marks: "SA7",
    elements: ids.filter(id => id !== "m407-round-s1"),
    sheet: { gauge: "24 ga G90", thicknessMm: 0.0276 * IN, densityKgM3: 7850 },
    jointLengthMm: 56 * IN,
    seam: { name: "Pittsburgh", pocketMm: IN, flangeMm: 0.25 * IN },
    connector: { name: "shop-formed flange", allowanceMm: 1.375 * IN, cornerNotchMm: 0.5 * IN },
  };
  // Saving a list updates it by name. Keep the round-duct-flat-patterns example independent of M-407R.
  const rolled = "M-407R Rolled supply";
  const roundList: DuctCutListSpec = {
    marks: "RS", elements: ["m407-round-s1"], sheet: { gauge: "0.7 mm steel", thicknessMm: 0.7, densityKgM3: 7850 },
    jointLengthMm: 1500, seam: { name: "Longitudinal lock", pocketMm: 20, flangeMm: 6 },
    connector: { name: "Separate sleeve", allowanceMm: 0, cornerNotchMm: 0 },
    round: { seam: "longitudinal", diameter: "inside", ends: "plain", minimumJointLengthMm: 100, maxBlankWidthMm: 1200 },
  };
  return [
    { type: "create_group", groupId: DUCT_BLANKS_GROUP, name: "M-407 Duct Laid Flat", description: "A supply duct laid flat on M-407; not part of the building's air systems.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: DUCT_BLANKS_GROUP },
    { type: "save_catalog_entry", entry: { type: DUCT_CUT_LIST_TYPE, name: DUCT_BLANKS_LIST, ...list } },
    { type: "create_view", viewId: "view-m407", name: "SA-7 Duct Cut List", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: DUCT_CUT_LIST_DIAGRAM, hints: { roots: [record] } } } },
    { type: "create_sheet", sheetId: DUCT_BLANKS_SHEET, number: "M-407", name: "DUCT CUT LIST AND FLAT PATTERNS", discipline: "mechanical", group: "Mechanical", sortOrder: 418 },
    { type: "place_viewport", viewportId: "vp-m407", viewId: "view-m407", sheetId: DUCT_BLANKS_SHEET, center: { x: 407, y: 305 }, title: "none" },
    { type: "save_catalog_entry", entry: { type: DUCT_CUT_LIST_TYPE, name: rolled, ...roundList } },
    { type: "create_view", viewId: "view-m407r", name: "Rolled Round Duct Cut List", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: DUCT_CUT_LIST_DIAGRAM, hints: { roots: [catalogElementId(DUCT_CUT_LIST_TYPE, rolled)] } } } },
    { type: "create_sheet", sheetId: ROUND_BLANKS_SHEET, number: "M-407R", name: "ROUND DUCT WITH LONGITUDINAL SEAM", discipline: "mechanical", group: "Mechanical", sortOrder: 418 },
    { type: "place_viewport", viewportId: "vp-m407r", viewId: "view-m407r", sheetId: ROUND_BLANKS_SHEET, center: { x: 407, y: 305 }, title: "none" },
  ];
}

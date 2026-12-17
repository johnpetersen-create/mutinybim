// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Command, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, east of the M-401 airflow and M-203 riser demos and clear of the G-439 proof crop.
const X0 = 350_000;
const Y0 = 250_000;
const at = (dx: number, dy: number) => pt(Math.round(X0 + dx * FT), Math.round(Y0 + dy * FT));

export const TYPICAL_FLOOR_GROUP = "group-m205-typical-floors";
export const TYPICAL_FLOOR_SYSTEM = "sys-m205-typical-supply";
export const TYPICAL_FLOOR_DIFFUSERS = ["m205-sd-1b-1", "m205-sd-1b-2"] as const;
/** The diffusers' marks on Level 1 (unit 1B) and on their Level 2 copies (unit 2B, renumbered by the copy). */
export const TYPICAL_FLOOR_MARKS = ["1B-SD-1", "1B-SD-2", "2B-SD-1", "2B-SD-2"] as const;
const FROM_TOKEN = "1b";
const TARGET = { levelId: "L2", token: "2b" };
export const TYPICAL_FLOOR_MAIN = "m205-sa-main";
export const TYPICAL_FLOOR_SHEET = "sheet-m205";
export const TYPICAL_FLOOR_VIEWS = { L1: "view-m205-level-1", L2: "view-m205-level-2" } as const;
export const TYPICAL_FLOOR_VIEWPORTS = { L1: "vp-m205-level-1", L2: "vp-m205-level-2" } as const;
/** Unit 1B on Level 1, by id prefix: what `copy_to_levels` copies to Level 2 as unit 2B. */
export const TYPICAL_FLOOR_PREFIXES = ["m205-sa-1b-", "m205-sd-1b-", "m205-soffit-1b-"] as const;
const DIFFUSER = "builtin:supply-diffuser-24@1";

/**
 * M-205 (#1275): unit 1B's supply trunk off a shared main, a tapped branch,
 * two diffusers and the bulkhead soffit the trunk runs in, on Level 1. Then
 * one `copy_to_levels` repeats the unit on Level 2 as unit 2B (Paste Aligned
 * to Selected Levels): ids and marks follow the level token, heights stay
 * above Level 2's floor, the tap rides the trunk's copy and the trunk's start
 * on the shared main (which stays on Level 1) is left open. Synthetic, on its
 * own system, far outside the campus and hidden in every other view.
 */
export function showcaseTypicalFloorUnit(model: ModelState): readonly Command[] {
  const system = { id: TYPICAL_FLOOR_SYSTEM, kind: "supply_air" as const, name: "Typical Floor Supply (M-205 demo)" };
  const type = builtinPartType(DIFFUSER);
  if (!type) throw new Error(`showcase: missing built-in part type ${DIFFUSER}`);
  const typeIn = model.elements[DIFFUSER] ? {} : { partType: type.definition };
  const trunk = { shape: "rect" as const, width: 14 * IN, height: 10 * IN };
  // Bare sheet metal: the copy is about links and heights, and a wrap on fittings has no IFC body yet (export-score ratchet).
  return [
    { type: "route_run", idPrefix: TYPICAL_FLOOR_MAIN, levelId: "L1", domain: "duct", size: trunk, elevationMm: Math.round(10 * FT), system, insulation: null, points: [at(-10, 0), at(0, 0)] },
    { type: "place_part", partId: TYPICAL_FLOOR_DIFFUSERS[0], typeId: DIFFUSER, ...typeIn, levelId: "L1", position: at(20, 0), offsetMm: Math.round(8 * FT), mark: TYPICAL_FLOOR_MARKS[0] },
    { type: "place_part", partId: TYPICAL_FLOOR_DIFFUSERS[1], typeId: DIFFUSER, levelId: "L1", position: at(10, 4), offsetMm: Math.round(8 * FT), mark: TYPICAL_FLOOR_MARKS[1] },
    {
      type: "route_run", idPrefix: "m205-sa-1b-trunk", levelId: "L1", domain: "duct", size: trunk, elevationMm: Math.round(10 * FT), system, insulation: null, points: [],
      from: { kind: "run_end", elementId: `${TYPICAL_FLOOR_MAIN}-s1`, port: "end" }, to: { kind: "part", partId: TYPICAL_FLOOR_DIFFUSERS[0], connectorId: "neck" },
    },
    {
      type: "route_run", idPrefix: "m205-sa-1b-br", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 8 * IN }, elevationMm: Math.round(10 * FT), system, insulation: null,
      points: [at(8, 0), at(8, 4)], from: { kind: "run_branch", segmentId: "m205-sa-1b-trunk-s1" }, to: { kind: "part", partId: TYPICAL_FLOOR_DIFFUSERS[1], connectorId: "neck" },
    },
    { type: "create_ceiling", ceilings: [{ ceilingId: "m205-soffit-1b-1", levelId: "L1", form: "soffit", heightMm: Math.round(9 * FT), outline: [at(0, -2), at(22, -2), at(22, 2), at(0, 2)] }] },
  ];
}

/** The copy itself: unit 1B on Level 1 to Level 2, marks renumbered. Run after `showcaseTypicalFloorUnit`. */
export function showcaseTypicalFloorCopy(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "ceiling") && TYPICAL_FLOOR_PREFIXES.some((p) => el.id.startsWith(p)))
    .map((el) => el.id);
  return [{ type: "copy_to_levels", ids, targets: [TARGET], fromToken: FROM_TOKEN, marks: "renumber" }];
}

/** The group, a plan per level side by side, the sheet and its note. Run after `showcaseTypicalFloorCopy`. */
export function showcaseTypicalFloorSheet(model: ModelState): readonly Command[] {
  const groupId = TYPICAL_FLOOR_GROUP;
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "ceiling") && /^m205-/.test(el.id))
    .map((el) => el.id);
  const crop = { min: at(-12, -6), max: at(24, 8) };
  const view = (viewId: string, name: string, level: string): Command => ({
    type: "create_view",
    viewId,
    name,
    viewType: "floor_plan",
    crop,
    props: { level, discipline: "mechanical", scale: 48, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
  });
  return [
    { type: "create_group", groupId, name: "M-205 Typical Floors", description: "Unit 1B on Level 1 and its copy, unit 2B, on Level 2; shown only on M-205.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    view(TYPICAL_FLOOR_VIEWS.L1, "Unit 1B — Level 1 (source)", "Level 1"),
    view(TYPICAL_FLOOR_VIEWS.L2, "Unit 2B — Level 2 (copied)", "Level 2"),
    { type: "create_sheet", sheetId: TYPICAL_FLOOR_SHEET, number: "M-205", name: "TYPICAL FLOORS: COPY TO LEVELS", discipline: "mechanical", group: "Mechanical", sortOrder: 407 },
    { type: "place_viewport", viewportId: TYPICAL_FLOOR_VIEWPORTS.L1, sheetId: TYPICAL_FLOOR_SHEET, viewId: TYPICAL_FLOOR_VIEWS.L1, center: { x: 250, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: TYPICAL_FLOOR_VIEWPORTS.L2, sheetId: TYPICAL_FLOOR_SHEET, viewId: TYPICAL_FLOOR_VIEWS.L2, center: { x: 600, y: 330 }, scale: 48 },
    {
      type: "create_text_note",
      itemId: "note-m205-typical-floors",
      ownerId: TYPICAL_FLOOR_SHEET,
      at: { x: 45, y: 55 },
      width: 620,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: COPY A UNIT TO TYPICAL FLOORS (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Left, Level 1: unit 1B's 14\"x10\" supply trunk off the shared main, a tapped 8\" branch, diffusers 1B-SD-1 and 1B-SD-2, and the bulkhead soffit at 9'-0\". Right, Level 2: the same unit, copied in one edit as unit 2B." }] },
        { runs: [{ text: "Ids and marks follow the level token (m205-sa-1b-* to m205-sa-2b-*, 1B-SD-1 to 2B-SD-1). Heights stay above each floor: the trunk at 10'-0\", the diffusers at 8'-0\". Links inside the unit, the tap on the trunk included, point at the copies. The trunk's start met the shared main, which stays on Level 1, so on Level 2 it is an open end, reported by the copy." }] },
        { runs: [{ text: "A riser through the floors, an id that already exists and copying onto the source level are refused in words." }] },
        { runs: [{ text: "Script: building.copyToLevels, as the copy-to-typical-floors example does." }] },
      ],
    },
  ];
}

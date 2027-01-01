// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  issueOf, WOOD_FABRICATION_CATEGORY, WOOD_FABRICATION_CLASS, WOOD_FABRICATION_SHEET_ID, WOOD_PANELS_SHEET_ID, WOOD_SCHEDULES_SHEET_ID, woodFabricationIssueValues, woodFabricationOf, woodFabricationValues,
} from "@permitzip/bim-pack-structural";
import { COMPLEX_FRAMING_IDS } from "./showcase-complex-framing";
import { RESIDENTIAL_DESIGN_GROUP, RESIDENTIAL_DESIGN_IDS } from "./showcase-residential-design";
import { WOOD_PANELS_GROUP, WOOD_PANELS_IDS } from "./showcase-wood-panels";

/**
 * S-652 and S-653: the pieces to cut. S-652 lists and draws S-651's hip roof,
 * issued as revision A, each angle from where the piece stands
 * (structural.woodPieces). S-653 is one register of S-613's house, with where each service's hole is: members,
 * connections, anchors, walls, sheathing, fire blocking and services
 * (structural.woodSchedulesOf), each read from the set that owns it. Beside it,
 * where each pipe goes through the studs of S-615's north wall.
 */
const FT = 304.8;
/** S-613's house. */
const houseAt = (xFt: number, yFt: number) => ({ x: 920_000 + xFt * FT, y: 820_000 + yFt * FT });
const at = (xFt: number, yFt: number) => ({ x: 1_300_000 + xFt * FT, y: 960_000 + yFt * FT });
export const WOOD_PIECES_SHEET_S652 = "sheet-s652-wood-pieces";
export const WOOD_SCHEDULES_SHEET_S653 = "sheet-s653-wood-schedules";
export const PANEL_NAILING_SHEET_S655 = "sheet-s655-panel-nailing";
export const WOOD_PIECES_GROUP = "group-s652-pieces";
export const WOOD_PIECES_IDS = { roof: "s652-pieces", house: "s653-pieces", wall: "s653-wall-pieces", drawing: "view-s652-pieces", floorNails: "view-s655-floor", wallNails: "view-s655-south" } as const;
const ids = WOOD_PIECES_IDS;
const house = RESIDENTIAL_DESIGN_IDS;
const ok = <T>(r: { readonly values: T } | { readonly refused: string }): T => { if ("refused" in r) throw new Error(`S-652: ${r.refused}`); return r.values; };
const present = (v: Readonly<Record<string, string | null>>): Record<string, string> => Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (x === null ? [] : [[k, x]])));

export function showcaseWoodPieces(): readonly Command[] {
  const record = (elementId: string, xFt: number, framing: string[], roles: string[]): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "component", category: WOOD_FABRICATION_CATEGORY, classId: WOOD_FABRICATION_CLASS, placement: { kind: "point", position: at(xFt, 0), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
    values: present(ok(woodFabricationValues({ framing, draw: { roles, widthIn: 15 } }))),
  } as Command);
  return [
    record(ids.roof, 0, [COMPLEX_FRAMING_IDS.hip], ["rafter", "jack_rafter", "hip_rafter"]),
    record(ids.house, 60, [...house.wallFraming, house.floorFraming], ["header"]),
    // S-615's north wall, for the pipes through its studs.
    record(ids.wall, 120, ["s615-wf1-north"], ["stud"]),
    { type: "create_group", groupId: WOOD_PIECES_GROUP, name: "S-652 Wood pieces", description: "Piece drawings of synthetic framing; shown only on S-652.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WOOD_PIECES_GROUP, ids: [ids.roof, ids.house, ids.wall] },
  ];
}

/** Run after showcaseWoodPieces: the issue records the pieces as they are then. */
export function showcaseWoodPiecesSheets(model: ModelState): readonly Command[] {
  const el = model.elements[ids.roof];
  const read = el && woodFabricationOf(model.elements, el);
  if (!read) throw new Error("S-652: the hip roof's pieces can't be read.");
  const block = (itemId: string, sheetId: string, x: number, subjectId: string, title: string, template: string, options: Record<string, unknown>, y = 24): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: sheetId === WOOD_PIECES_SHEET_S652 ? 2.1 : 1.8, block: { template: title, subjectId, title, calc: { template, options } } } as Command);
  const note = (itemId: string, sheetId: string, x: number, y: number, width: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId: sheetId, at: { x, y }, width, textSize: 2.1, paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  } as Command);
  const nailing = { groupDisplay: { [RESIDENTIAL_DESIGN_GROUP]: "show" as const, [WOOD_PANELS_GROUP]: "show" as const }, hiddenElementIds: [house.connectors, house.fireBlocking, house.lateral, house.transfer], discipline: "structure" as const, scale: 24, detailLevel: "fine" as const };
  return [
    { type: "set_element_values", elementIds: [ids.roof], values: ok(woodFabricationIssueValues(issueOf(read, { revision: "A", date: "2026-12-26", note: "SYNTHETIC issue" }))) } as Command,
    {
      type: "create_view", viewId: ids.drawing, name: "Hip Roof Pieces", viewType: "floor_plan", crop: { min: at(-0.5, -37), max: at(31, 1) },
      props: { groupDisplay: { [WOOD_PIECES_GROUP]: "show" }, hiddenElementIds: [ids.house, ids.wall], level: "Level 1", discipline: "structure", scale: 24, detailLevel: "medium" },
    } as Command,
    { type: "create_sheet", sheetId: WOOD_PIECES_SHEET_S652, number: "S-652", name: "WOOD PIECE DRAWINGS", discipline: "structure", group: "Structural", sortOrder: 367.99999945 },
    { type: "place_viewport", viewportId: "vp-s652-pieces", sheetId: WOOD_PIECES_SHEET_S652, viewId: ids.drawing, center: { x: 224, y: 266 } },
    block("calc-s652-pieces", WOOD_PIECES_SHEET_S652, 424, ids.roof, "S-651'S HIP ROOF: PIECES TO CUT (SYNTHETIC)", WOOD_FABRICATION_SHEET_ID, { show: "list" }),
    block("calc-s652-cuts", WOOD_PIECES_SHEET_S652, 604, ids.roof, "S-651'S HIP ROOF: THE CUTS (SYNTHETIC)", WOOD_FABRICATION_SHEET_ID, { show: "cuts" }),
    { type: "create_sheet", sheetId: WOOD_SCHEDULES_SHEET_S653, number: "S-653", name: "WOOD SCHEDULES", discipline: "structure", group: "Structural", sortOrder: 367.99999950 },
    block("calc-s653-schedules", WOOD_SCHEDULES_SHEET_S653, 24, ids.house, "S-613'S HOUSE: MEMBERS (SYNTHETIC)", WOOD_SCHEDULES_SHEET_ID, { kinds: ["member", "truss"] }),
    block("calc-s653-connections", WOOD_SCHEDULES_SHEET_S653, 212, ids.house, "S-613'S HOUSE: CONNECTIONS, WALLS AND SHEATHING (SYNTHETIC)", WOOD_SCHEDULES_SHEET_ID, { kinds: ["connection", "anchor", "shear_wall", "braced_line", "diaphragm", "panel"] }),
    block("calc-s653-fire", WOOD_SCHEDULES_SHEET_S653, 400, ids.house, "S-613'S HOUSE: FIRE BLOCKING AND SERVICES (SYNTHETIC)", WOOD_SCHEDULES_SHEET_ID, { kinds: ["fire_block", "penetration"] }),
    note("note-s653-basis", WOOD_SCHEDULES_SHEET_S653, 590, 24, 170, "HOW TO READ THIS REGISTER", [
      "1. EVERY ROW IS READ FROM THE SET THAT OWNS IT, SO IT MATCHES THAT SET'S OWN SHEET.",
      "2. DESIGN IS WHAT ITS SAVED CHECK SAYS NOW. NO DESIGN MEANS NOBODY HAS CHECKED IT.",
      "3. CHANGED MEANS THE MODEL MOVED ON SINCE IT WAS RECORDED.",
      "SYNTHETIC. NOT FOR CONSTRUCTION.",
    ]),
    block("calc-s653-holes", WOOD_SCHEDULES_SHEET_S653, 590, ids.wall, "S-615'S NORTH WALL: HOLES FOR ITS SERVICES (SYNTHETIC)", WOOD_FABRICATION_SHEET_ID, { show: "holes" }, 110),
    { type: "create_view", viewId: ids.floorNails, name: "Floor Panel Nailing", viewType: "floor_plan", crop: { min: houseAt(-2, -2), max: houseAt(26, 18) }, props: { ...nailing, level: "Level 2" } } as Command,
    {
      type: "create_view", viewId: ids.wallNails, name: "South Wall Panel Nailing", viewType: "elevation", crop: { min: { x: 0, y: -1 * FT }, max: { x: 30 * FT, y: 11 * FT } },
      props: { ...nailing, section: { start: houseAt(-2, -6), end: houseAt(28, -6), depthMm: 9 * FT, direction: 1 } },
    } as Command,
    { type: "create_sheet", sheetId: PANEL_NAILING_SHEET_S655, number: "S-655", name: "PANEL NAILING", discipline: "structure", group: "Structural", sortOrder: 367.99999960 },
    { type: "place_viewport", viewportId: "vp-s655-floor", sheetId: PANEL_NAILING_SHEET_S655, viewId: ids.floorNails, center: { x: 215, y: 150 } },
    { type: "place_viewport", viewportId: "vp-s655-south", sheetId: PANEL_NAILING_SHEET_S655, viewId: ids.wallNails, center: { x: 215, y: 385 } },
    block("calc-s655-nailing", PANEL_NAILING_SHEET_S655, 424, WOOD_PANELS_IDS.panels, "S-613'S HOUSE: PANEL NAILING (SYNTHETIC)", WOOD_PANELS_SHEET_ID, { show: "fasteners" }),
    note("note-s655-basis", PANEL_NAILING_SHEET_S655, 604, 24, 170, "HOW TO READ THIS SHEET", [
      "1. A CROSS IS A NAIL AT A PANEL'S EDGE. A DOT IS ONE OVER THE FRAMING BETWEEN.",
      "2. EACH IS DRAWN WHERE IT IS COUNTED. AN EDGE WITH NOTHING BEHIND IT HAS NONE.",
      "3. MOVE A STUD OR AN OPENING AND THE PATTERN FOLLOWS.",
      "MADE-UP NAILING. NOT FOR CONSTRUCTION.",
    ]),
  ];
}

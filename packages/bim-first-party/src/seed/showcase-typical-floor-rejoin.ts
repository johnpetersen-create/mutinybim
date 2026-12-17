// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// North of the M-205 typical floor unit, clear of every other demo.
const X0 = 350_000;
const Y0 = 300_000;
const at = (dx: number, dy: number) => pt(Math.round(X0 + dx * FT), Math.round(Y0 + dy * FT));

export const REJOIN_GROUP = "group-m207-typical-floor-rejoin";
export const REJOIN_SYSTEM = "sys-m207-typical-supply";
export const REJOIN_AIR_HANDLER_TYPE = "showcase.m207.air-handler";
/** Unit 1A's air handler on Level 1, and Level 2's own, already standing at the same spot. */
export const REJOIN_AIR_HANDLERS = { L1: "m207-ah-1a", L2: "m207-ah-2a" } as const;
export const REJOIN_DIFFUSER = "m207-sd-1a-1";
/** Unit 1A on Level 1, by id prefix: what `copy_to_levels` copies to Level 2 as unit 2A. The air handler stays. */
export const REJOIN_PREFIXES = ["m207-sa-1a-", "m207-sd-1a-"] as const;
export const REJOIN_SHEET = "sheet-m207";
export const REJOIN_VIEWS = { L1: "view-m207-level-1", L2: "view-m207-level-2" } as const;
export const REJOIN_VIEWPORTS = { L1: "vp-m207-level-1", L2: "vp-m207-level-2" } as const;
const DIFFUSER = "builtin:supply-diffuser-24@1";
const HEIGHT = Math.round(9 * FT);

/** A horizontal air handler: one 14"x10" supply out of its front face, at the height it is placed at. */
const AIR_HANDLER: PartTypeDefinition = {
  familyName: "Air handler",
  typeName: "Horizontal, 800 cfm (M-207 demo)",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [{ id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", position: [381, 0, 0], direction: [1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN }],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [762, 508, 508] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [762, 508] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/**
 * M-207 (#1372): unit 1A's supply trunk runs from its own air handler, 1A-AH,
 * to diffuser 1A-SD-1 on Level 1. Level 2's air handler, 2A-AH, already stands
 * at the same spot. Synthetic, on its own system, far outside the campus and
 * hidden in every other view.
 */
export function showcaseTypicalFloorRejoinUnit(model: ModelState): readonly Command[] {
  const system = { id: REJOIN_SYSTEM, kind: "supply_air" as const, name: "Unit Supply (M-207 demo)" };
  const type = builtinPartType(DIFFUSER);
  if (!type) throw new Error(`showcase: missing built-in part type ${DIFFUSER}`);
  const typeIn = model.elements[DIFFUSER] ? {} : { partType: type.definition };
  const handler = (partId: string, levelId: string, mark: string): Command => ({ type: "place_part", partId, typeId: REJOIN_AIR_HANDLER_TYPE, levelId, position: at(0, 0), offsetMm: HEIGHT, mark });
  return [
    { type: "save_part_types", label: "Air handler (M-207 demo)", types: [{ typeId: REJOIN_AIR_HANDLER_TYPE, definition: AIR_HANDLER }] },
    handler(REJOIN_AIR_HANDLERS.L1, "L1", "1A-AH"),
    handler(REJOIN_AIR_HANDLERS.L2, "L2", "2A-AH"),
    { type: "place_part", partId: REJOIN_DIFFUSER, typeId: DIFFUSER, ...typeIn, levelId: "L1", position: at(16, 0), offsetMm: Math.round(7 * FT), mark: "1A-SD-1" },
    {
      type: "route_run", idPrefix: "m207-sa-1a-trunk", levelId: "L1", domain: "duct", size: { shape: "rect", width: 14 * IN, height: 10 * IN }, elevationMm: HEIGHT, system, insulation: null, points: [],
      from: { kind: "part", partId: REJOIN_AIR_HANDLERS.L1, connectorId: "supply" }, to: { kind: "part", partId: REJOIN_DIFFUSER, connectorId: "neck" },
    },
  ];
}

/**
 * The copy: unit 1A to Level 2 as unit 2A, with `rejoin: "coincident"`. The
 * trunk's start met 1A-AH's supply; on Level 2 it lands on 2A-AH's, which is
 * at the same place, faces the same way and fits, so it is joined there and
 * the copy has no open end.
 */
export function showcaseTypicalFloorRejoinCopy(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting") && REJOIN_PREFIXES.some((p) => el.id.startsWith(p)))
    .map((el) => el.id);
  return [{ type: "copy_to_levels", ids, targets: [{ levelId: "L2", token: "2a" }], fromToken: "1a", marks: "renumber", rejoin: "coincident" }];
}

/** The group, a plan per level side by side, the sheet and its note. Run after `showcaseTypicalFloorRejoinCopy`. */
export function showcaseTypicalFloorRejoinSheet(model: ModelState): readonly Command[] {
  const groupId = REJOIN_GROUP;
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting") && /^m207-/.test(el.id))
    .map((el) => el.id);
  const crop = { min: at(-6, -6), max: at(20, 6) };
  const view = (viewId: string, name: string, level: string): Command => ({
    type: "create_view",
    viewId,
    name,
    viewType: "floor_plan",
    crop,
    props: { level, discipline: "mechanical", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
  });
  return [
    { type: "create_group", groupId, name: "M-207 Typical Floor Rejoin", description: "Unit 1A on Level 1 and its copy, unit 2A, joined to Level 2's own air handler; shown only on M-207.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    view(REJOIN_VIEWS.L1, "Unit 1A — Level 1 (source)", "Level 1"),
    view(REJOIN_VIEWS.L2, "Unit 2A — Level 2 (copied, rejoined)", "Level 2"),
    { type: "create_sheet", sheetId: REJOIN_SHEET, number: "M-207", name: "COPY TO LEVELS: REJOIN", discipline: "mechanical", group: "Mechanical", sortOrder: 409 },
    { type: "place_viewport", viewportId: REJOIN_VIEWPORTS.L1, sheetId: REJOIN_SHEET, viewId: REJOIN_VIEWS.L1, center: { x: 250, y: 330 }, scale: 24 },
    { type: "place_viewport", viewportId: REJOIN_VIEWPORTS.L2, sheetId: REJOIN_SHEET, viewId: REJOIN_VIEWS.L2, center: { x: 600, y: 330 }, scale: 24 },
    {
      type: "create_text_note",
      itemId: "note-m207-typical-floor-rejoin",
      ownerId: REJOIN_SHEET,
      at: { x: 45, y: 55 },
      width: 620,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: COPY A UNIT AND REJOIN EACH FLOOR'S AIR HANDLER (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Left, Level 1: unit 1A's 14\"x10\" supply trunk from air handler 1A-AH to diffuser 1A-SD-1. Right, Level 2: air handler 2A-AH already stood at the same spot; the copy, unit 2A, starts on its supply." }] },
        { runs: [{ text: "The air handler isn't copied. With rejoin: \"coincident\", the copied trunk's start joins the one compatible connector at the same place on Level 2, so the copy has no open end. A target's linkTo names that element instead (1A-AH to 2A-AH)." }] },
        { runs: [{ text: "A connector that isn't at the same place, faces another way or doesn't fit (domain, system, size) is refused in words." }] },
        { runs: [{ text: "Script: building.copyToLevels with linkTo or rejoin, as the copy-to-typical-floors example does." }] },
      ],
    },
  ];
}

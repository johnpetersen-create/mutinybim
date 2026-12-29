// SPDX-License-Identifier: Apache-2.0
import { collectHeightChange, levelElevationOf, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, east of the M-207 rejoin demo.
const X0 = 400_000;
const Y0 = 300_000;
const at = (dx: number, dy: number) => pt(Math.round(X0 + dx * FT), Math.round(Y0 + dy * FT));

export const CHANGE_HEIGHT_GROUP = "group-m208-change-height";
export const CHANGE_HEIGHT_SYSTEM = "sys-m208-unit-supply";
export const CHANGE_HEIGHT_SHEET = "sheet-m208";
export const CHANGE_HEIGHT_ELEVATION = "view-m208-change-height-elev";
export const CHANGE_HEIGHT_PLAN = "view-m208-change-height";
/** Tree A stays as drawn; tree B is lowered by `CHANGE_HEIGHT_DROP_MM`. Ids start `m208-<tree>-`. */
export const CHANGE_HEIGHT_TREES = { asDrawn: "a", lowered: "b" } as const;
export const CHANGE_HEIGHT_DROP_MM = 250;
/** The trunks' centreline as drawn, above Level 1. */
export const CHANGE_HEIGHT_TRUNK_MM = Math.round(10 * FT);
/** Tree B's runs, by id prefix: what the lowering names. Its tee and registers go along because they join only these. */
export const changeHeightRunPrefix = (tree: string) => `m208-${tree}-sa-`;
/** The sidewall registers of both trees (standalone, outside the campus). */
export const CHANGE_HEIGHT_REGISTERS: readonly string[] = ["a", "b"].flatMap((t) => ["sr-n", "sr-s", "sr-ne", "sr-se"].map((r) => `m208-${t}-${r}`));
/** Tree B 30 ft east of tree A. */
const TREE_DX: Readonly<Record<string, number>> = { a: 0, b: 30 };

const TYPES = { ahu: "showcase.m208.air-handler", tee: "showcase.m208.bullhead-tee", reg: "showcase.m208.sidewall-register" } as const;
const duct = (id: string, label: string, position: [number, number, number], direction: [number, number, number], w: number, h: number) =>
  ({ id, label, domain: "duct" as const, systemKind: "supply_air", position, direction, shape: "rect" as const, width: w * IN, height: h * IN });
const definition = (familyName: string, typeName: string, category: PartTypeDefinition["category"], connectors: PartTypeDefinition["connectors"], size: [number, number, number], z = 0): PartTypeDefinition => ({
  familyName,
  typeName,
  category,
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors,
  geometry: [{ kind: "box", center: [0, 0, z], size }],
  symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "showcase" },
});

/**
 * M-208 (#1377): two identical unit supply trees on Level 1. Each rises from
 * the top of its air handler to 10'-0" into a bullhead tee part, splits north
 * and south into 10"x8" trunks that end in sidewall registers, and has a side
 * tap off each trunk to another register. Synthetic, on its own system, far
 * outside the campus and hidden in every other view.
 */
export function showcaseChangeHeightRuns(): readonly Command[] {
  const system = { id: CHANGE_HEIGHT_SYSTEM, kind: "supply_air" as const, name: "Unit Supply (M-208 demo)" };
  const trunk = { shape: "rect" as const, width: 10 * IN, height: 8 * IN };
  const tap = { shape: "rect" as const, width: 6 * IN, height: 6 * IN };
  const out: Command[] = [{
    type: "save_part_types",
    label: "Unit supply parts (M-208 demo)",
    types: [
      { typeId: "showcase.m208.bearer", definition: definition("Trunk support", "Bearer", "generic", [], [420, 40, 40], -4 * IN - 20) },
      { typeId: TYPES.ahu, definition: definition("Air handler", "Vertical, 600 cfm (M-208 demo)", "mechanical_equipment", [duct("supply", "Supply", [0, 0, 508], [0, 0, 1], 10, 8)], [610, 508, 508], 254) },
      { typeId: TYPES.tee, definition: definition("Bullhead tee", "10\"x8\" (M-208 demo)", "duct_accessory", [duct("in", "In", [-203, 0, 0], [-1, 0, 0], 10, 8), duct("north", "North", [0, 203, 0], [0, 1, 0], 10, 8), duct("south", "South", [0, -203, 0], [0, -1, 0], 10, 8)], [406, 406, 254]) },
      { typeId: TYPES.reg, definition: definition("Sidewall register", "6\"x6\" (M-208 demo)", "air_terminal", [duct("neck", "Neck", [-38, 0, 0], [-1, 0, 0], 6, 6)], [76, 305, 203]) },
    ],
  }];
  for (const tree of Object.values(CHANGE_HEIGHT_TREES)) {
    const dx = TREE_DX[tree] ?? 0;
    const p = (x: number, y: number) => at(dx + x, y);
    const id = (s: string) => `m208-${tree}-${s}`;
    const mark = (s: string) => `${tree.toUpperCase()}-${s}`;
    const runs = changeHeightRunPrefix(tree);
    const register = (s: string, x: number, y: number, rotationDeg: number): Command =>
      ({ type: "place_part", partId: id(s), typeId: TYPES.reg, levelId: "L1", position: p(x, y), offsetMm: CHANGE_HEIGHT_TRUNK_MM, rotationDeg, mark: mark(s.toUpperCase()) });
    out.push(
      { type: "place_part", partId: id("ah"), typeId: TYPES.ahu, levelId: "L1", position: p(0, 0), offsetMm: 0, mark: mark("AH") },
      { type: "place_part", partId: id("bt"), typeId: TYPES.tee, levelId: "L1", position: p(12, 0), offsetMm: CHANGE_HEIGHT_TRUNK_MM, mark: mark("BT") },
      { type: "route_run", idPrefix: `${runs}riser`, levelId: "L1", domain: "duct", size: trunk, system, elevationMm: CHANGE_HEIGHT_TRUNK_MM, insulation: null, points: [], from: { kind: "part", partId: id("ah"), connectorId: "supply" }, to: { kind: "part", partId: id("bt"), connectorId: "in" } },
      register("sr-n", 12, 16, 90),
      register("sr-s", 12, -16, -90),
      register("sr-ne", 18, 8, 0),
      register("sr-se", 18, -8, 0),
      { type: "route_run", idPrefix: `${runs}north`, levelId: "L1", domain: "duct", size: trunk, system, insulation: null, points: [], from: { kind: "part", partId: id("bt"), connectorId: "north" }, to: { kind: "part", partId: id("sr-n"), connectorId: "neck" } },
      { type: "route_run", idPrefix: `${runs}south`, levelId: "L1", domain: "duct", size: trunk, system, insulation: null, points: [], from: { kind: "part", partId: id("bt"), connectorId: "south" }, to: { kind: "part", partId: id("sr-s"), connectorId: "neck" } },
      { type: "place_part", partId: id("bearer"), typeId: "showcase.m208.bearer", levelId: "L1", position: p(12, 5), offsetMm: CHANGE_HEIGHT_TRUNK_MM, mark: mark("S") },
      { type: "set_run_support", partId: id("bearer"), segmentId: `${runs}north-s1` },
      { type: "route_run", idPrefix: `${runs}north-tap`, levelId: "L1", domain: "duct", size: tap, system, elevationMm: CHANGE_HEIGHT_TRUNK_MM, insulation: null, points: [p(12, 8), p(17, 8)], from: { kind: "run_branch", segmentId: `${runs}north-s1` }, to: { kind: "part", partId: id("sr-ne"), connectorId: "neck" } },
      { type: "route_run", idPrefix: `${runs}south-tap`, levelId: "L1", domain: "duct", size: tap, system, elevationMm: CHANGE_HEIGHT_TRUNK_MM, insulation: null, points: [p(12, -8), p(17, -8)], from: { kind: "run_branch", segmentId: `${runs}south-s1` }, to: { kind: "part", partId: id("sr-se"), connectorId: "neck" } },
    );
  }
  return out;
}

/**
 * Tree B lowered 250 mm, the way `routes.changeHeight` lowers it: its runs
 * named by prefix, the set collected by the kernel's `collectHeightChange`
 * (the elbow, the taps, the tee and the four registers go along; the riser,
 * joined to the air handler that stays, is left to shrink) and one
 * `move_elements` with `dzMm`.
 */
export function showcaseChangeHeight(model: ModelState): readonly Command[] {
  const prefix = changeHeightRunPrefix(CHANGE_HEIGHT_TREES.lowered);
  const runs = Object.values(model.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.id.startsWith(prefix)).map((el) => el.id);
  const set = collectHeightChange(model.elements, runs, { carrySupports: true });
  return [{ type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: -CHANGE_HEIGHT_DROP_MM }];
}

/** The group, an elevation and a plan of both trees, the sheet and its note. Run after `showcaseChangeHeight`. */
export function showcaseChangeHeightSheet(model: ModelState): readonly Command[] {
  const groupId = CHANGE_HEIGHT_GROUP;
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting") && /^m208-/.test(el.id))
    .map((el) => el.id);
  const l1 = levelElevationOf(model.elements, "L1");
  return [
    { type: "create_group", groupId, name: "M-208 Change Height", description: "Two unit supply trees, one as drawn and one lowered 250 mm with its riser shrinking; shown only on M-208.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    // Looking north at both trees: the lowered one's trunk, tee and registers 250 mm down, its riser 250 mm shorter.
    // Both trees stop below Level 2, so this view alone hides that level's line and head.
    {
      type: "create_view",
      viewId: CHANGE_HEIGHT_ELEVATION,
      name: "Unit supply trees, looking north (A as drawn, B lowered 250 mm)",
      viewType: "elevation",
      crop: { min: pt(0, l1 - FT), max: pt(58 * FT, l1 + 12 * FT) },
      props: {
        scale: 48,
        discipline: "mechanical",
        groupDisplay: { [groupId]: "show" },
        hiddenElementIds: ["L2"],
        section: { start: at(-4, -20), end: at(54, -20), depthMm: Math.round(40 * FT), direction: 1 },
      },
    },
    {
      type: "create_view",
      viewId: CHANGE_HEIGHT_PLAN,
      name: "Unit supply trees A and B",
      viewType: "floor_plan",
      crop: { min: at(-4, -19), max: at(52, 19) },
      props: { level: "Level 1", discipline: "mechanical", scale: 96, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId: CHANGE_HEIGHT_SHEET, number: "M-208", name: "CHANGE HEIGHT OF A DUCT NETWORK", discipline: "mechanical", group: "Mechanical", sortOrder: 410 },
    { type: "place_viewport", viewportId: "vp-m208-change-height-elev", sheetId: CHANGE_HEIGHT_SHEET, viewId: CHANGE_HEIGHT_ELEVATION, center: { x: 400, y: 260 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-m208-change-height", sheetId: CHANGE_HEIGHT_SHEET, viewId: CHANGE_HEIGHT_PLAN, center: { x: 400, y: 470 }, scale: 96 },
    {
      type: "create_text_note",
      itemId: "note-m208-change-height",
      ownerId: CHANGE_HEIGHT_SHEET,
      at: { x: 45, y: 55 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: LOWER A DUCT NETWORK WITH ITS TERMINALS (ELEVATION AND PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Two identical unit supply trees on Level 1. Each rises from the top of its air handler to 10'-0\" into a bullhead tee, splits north and south into 10\"x8\" trunks ending in sidewall registers, and has a side tap off each trunk to another register." }] },
        { runs: [{ text: "Left (A): as drawn. Right (B): lowered 250 mm in one edit and one undo step. The trunks, bearer, elbow, taps, tee and four registers moved together; the riser, joined to the air handler that stays, is 250 mm shorter. A drop that would shrink the riser below its shortest straight piece is refused, naming it." }] },
        { runs: [{ text: "Script: routes.changeHeight(ctx, { prefixes: [\"m208-b-sa-\"], by: units.mm(-250), carrySupports: true }). building.copyToLevels takes a dzMm per target level, so a copied floor can sit lower and its riser stretches. The change-height example demonstrates both." }] },
        { runs: [{ text: "This elevation hides Level 2, because both trees stop below it. Other sections and elevations still draw it. Script: documents.setView with hideElements, as in the hide-levels example." }] },
      ],
    },
  ];
}

// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  CONNECTOR_CATEGORY, CONNECTOR_CLASS, CONNECTOR_SHEET_ID, connectorOptions, connectorPoints, connectorSettingValues, readConnectorSettings, FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, FIRE_BLOCKING_SHEET_ID, fireBlockingValues,
  FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, floorSettingValues, FRAMING_KEYS, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, LATERAL_SHEET_ID, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS,
  lateralSettingValues, transferSettingValues, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, type ConnectorConnection, type ConnectorProduct,
} from "@permitzip/bim-pack-structural";

/**
 * S-613 and S-614: a small wood house designed under the Showcase's own Codes of Record.
 *
 * S-613: shear walls and the floor diaphragm by SDPWS 2021 from stated assemblies and nominal unit shears
 * (structural.lateralSystem with sdpws), and the connectors on its hung headers, joist tails and hold-downs
 * (structural.connectors), each product engineer-defined with made-up values, checked against the gravity path's
 * reactions and the chords' uplift, and chosen explicitly.
 *
 * S-614: fire blocking by IRC 2021 R302.11 (structural.fireBlocking). The stair hall wall is framed in one height past
 * the second floor, so its stud spaces run from one storey into the next: blocks at the ceiling and floor levels. The
 * other walls stop under the joists and their plates close them.
 *
 * 24 ft x 16 ft, far from the campus, beside S-612. Every load, capacity and product is synthetic.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 920_000;
const Y0 = 820_000;
const W = 288;
const D = 192;
const T = 2.75;
const SYN = "Synthetic, stated for this sheet";

export const RESIDENTIAL_DESIGN_SHEETS = { design: "sheet-s613-residential-design", fire: "sheet-s614-fire-blocking" } as const;
export const RESIDENTIAL_DESIGN_GROUP = "group-s613-residential-design";
export const RESIDENTIAL_DESIGN_IDS = {
  floor: "s613-floor",
  walls: ["s613-w-south", "s613-w-north", "s613-w-west", "s613-w-east", "s613-w-hall"],
  door: "s613-door",
  footings: ["s613-f1", "s613-f2", "s613-f3", "s613-f4"],
  wallFraming: ["s613-wf-south", "s613-wf-north", "s613-wf-west", "s613-wf-east", "s613-wf-hall"],
  floorFraming: "s613-floor-framing",
  transfer: "s613-transfer",
  lateral: "s613-lateral",
  connectors: "s613-connectors",
  fireBlocking: "s613-fire-blocking",
  planL1: "view-s613-plan-l1",
  planL2: "view-s613-plan-l2",
  planFire: "view-s614-plan-l2",
  section: "view-s614-section",
} as const;
const ids = RESIDENTIAL_DESIGN_IDS;
const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });
type Values = Readonly<Record<string, string | number | null>>;
const ok = (r: { readonly values: Values } | { readonly refused: string }): Record<string, string | number> => {
  if ("refused" in r) throw new Error(`S-613: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
const record = (elementId: string, levelId: string, category: string, classId: string, xIn: number, yIn: number, values: Values, size = { widthMm: 300, depthMm: 300 }, rotationDeg = 0): Command =>
  ({ type: "create_element", elementId, levelId, kind: "component", category, classId, placement: { kind: "point", position: at(xIn, yIn), rotationDeg }, size, values } as Command);

/** The house, its framing, its loads, its lateral system by SDPWS and its fire blocking. */
export function showcaseResidentialDesign(): readonly Command[] {
  const [south, north, west, east, hall] = ids.walls;
  const sides: readonly (readonly [string, readonly [number, number], readonly [number, number]])[] = [
    [south, [T, T], [W - T, T]], [north, [T, D - T], [W - T, D - T]], [west, [T, T], [T, D - T]], [east, [W - T, T], [W - T, D - T]],
  ];
  const hallEnds = [[192 + T, 30], [192 + T, 84]] as const;
  const framing = (elementId: string, wall: string, a: readonly [number, number], b: readonly [number, number], bearing: string): Command => record(
    elementId, "L1", WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2,
    { [FRAMING_KEYS.wall]: wall, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: bearing, [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1 },
    { widthMm: Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * IN), depthMm: Math.round(5.5 * IN) }, (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
  );
  const footing = (elementId: string, cx: number, cy: number, wIn: number, dIn: number, mark: string, thicknessIn: number): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
    placement: { kind: "point", position: at(cx, cy) }, size: { widthMm: Math.round(wIn * IN), depthMm: Math.round(dIn * IN) }, values: { "struct.footing_thickness_mm": Math.round(thicknessIn * IN), mark },
  } as Command);
  const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: "Synthetic: two 2x6 end studs" };
  const g = { value: 0.42, source: "Synthetic: SPF framing, G as stated" };
  const force = (lb: number) => ({ lb, source: "Synthetic story force" });
  const line = (id: string, direction: "x" | "y", wall: string) => ({ id, direction, supports: ids.floor, walls: [{ wall, type: "SW1" }] });
  const lateral = lateralSettingValues({
    basis: { basis: "asd", source: "Synthetic: ASD level forces as stated" },
    diaphragms: [{
      id: ids.floor, distribution: "flexible", forces: { x: { wind: force(4200), seismic: force(2600) }, y: { wind: force(5200), seismic: force(2600) } }, chordCapacity: { lb: 3000, source: SYN },
      sdpws: {
        panel: "WSP sheathing", thicknessIn: 23 / 32, nail: { size: "10d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 16, g,
        nominal: { x: { plf: 600, ga: 9, source: "Synthetic vn and Ga, in place of Table 4.2C's" }, y: { plf: 600, ga: 9, source: "Synthetic vn and Ga, in place of Table 4.2C's" } }, chord, splices: [],
      },
    }],
    lines: [line("A", "x", south), line("B", "x", north), line("1", "y", west), line("2", "y", east)],
    wallTypes: { SW1: {
      sdpws: {
        panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g,
        nominal: { plf: 700, source: "Synthetic vn, in place of Table 4.3A's" }, ga: { kipsPerIn: 12, source: "Synthetic Ga, in place of Table 4.3A's" }, chord, anchorSlip: { in: 0.1, source: SYN },
      },
      holdDown: { lb: 4000, source: "Synthetic: HD5 of this sheet's connectors", product: "HD5" }, sillAnchorage: { plf: 500, source: "Synthetic anchorage allowable" }, wallDead: { psf: 12, source: "Synthetic wall dead load" },
    } },
    options: { deadFactor: { factor: 0.6, source: "Synthetic: 0.6D resisting" }, holdDownOffsetIn: { in: 3, source: "Synthetic hold-down offset" }, seismicDesignCategory: { sdc: "B", source: SYN }, drift: { wind: { maxRatio: 0.0025, source: "Synthetic: H/400" } } },
  });
  const [f1, f2, f3, f4] = ids.footings;
  return [
    {
      type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab",
      placement: { kind: "area", outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)], holes: [[at(192, 30), at(240, 30), at(240, 84), at(192, 84)]] }, size: { thicknessMm: 0.75 * IN }, values: { mark: "S613 DECK" },
    } as Command,
    ...sides.map(([elementId, a, b]): Command => ({
      type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...a), end: at(...b) }, topSurface: { to: "structure", elementId: ids.floor, offsetMm: -9.25 * IN }, size: { thicknessMm: 5.5 * IN },
    })),
    // In the stair hole, on its west edge, framed in one height up to the storey above.
    { type: "create_element", elementId: hall, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...hallEnds[0]), end: at(...hallEnds[1]) }, size: { thicknessMm: 5.5 * IN, heightMm: 20 * FT } },
    { type: "create_hosted", elementId: ids.door, kind: "opening", openingType: "door", hostId: south, s: Math.round(10 * FT), side: 1, mark: "S613-D1", size: { widthMm: Math.round(72 * IN), heightMm: Math.round(80 * IN) } } as Command,
    footing(f1, W / 2, T, W + 24, 24, "S613-F1", 10), footing(f2, W / 2, D - T, W + 24, 24, "S613-F2", 10), footing(f3, T, D / 2, 24, D - 24, "S613-F3", 10), footing(f4, W - T, D / 2, 24, D - 24, "S613-F4", 10),
    ...sides.map(([wall, a, b], i) => framing(ids.wallFraming[i] ?? "", wall, a, b, "bearing")),
    framing(ids.wallFraming[4], hall, hallEnds[0], hallEnds[1], "non_bearing"),
    record(ids.floorFraming, "L2", FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, W / 2, D / 2, ok(floorSettingValues({
      floorId: ids.floor, joistSize: "2x10", spacingMm: 16 * IN, directionDeg: 90, supports: [south, north], headerPlies: 2, trimmerPlies: 2,
    })), { widthMm: Math.round(W * IN), depthMm: Math.round(D * IN) }),
    record(ids.transfer, "L1", GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, -30, -30, ok(transferSettingValues({
      framing: [ids.floorFraming], floorLoads: { dead: { psf: 10, source: "Synthetic dead load takeoff" }, floor_live: { psf: 40, source: "Synthetic: ASCE 7-22 Table 4.3-1" } },
    }))),
    record(ids.lateral, "L1", LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, -30, -50, ok(lateral)),
    record(ids.connectors, "L2", CONNECTOR_CATEGORY, CONNECTOR_CLASS, -30, -90, connectorValues([])),
    record(ids.fireBlocking, "L2", FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, -30, -70, ok(fireBlockingValues({ scope: {
      framing: [...ids.wallFraming, ids.floorFraming], dwelling: { kind: "one_family", source: SYN }, material: { kind: "lumber_2x", source: "Synthetic specification: R302.11.1 item 1" }, amendments: { text: "none", source: "Synthetic: no local amendment" },
    } }))),
  ];
}

const engineers = { origin: "engineer", basis: "asd", source: "Synthetic values, from no product" } as const;
/** Three made-up connectors. */
export const RESIDENTIAL_DESIGN_LIBRARY: Readonly<Record<string, ConnectorProduct>> = {
  "HU210-2": { ...engineers, model: "Synthetic 2-ply hanger", use: ["joist_hanger"], capacities: [{ direction: "down", lb: 1200, duration: 1 }], fasteners: [{ into: "header", type: "16d common", count: 14 }, { into: "joist", type: "16d common", count: 6 }], fits: { width: [3, 3.13], depth: [9.25, 11.25] }, drawn: [2.5, 3.13, 8.5] },
  HU210: { ...engineers, model: "Synthetic 1-ply hanger", use: ["joist_hanger"], capacities: [{ direction: "down", lb: 700, duration: 1 }], fasteners: [{ into: "header", type: "10d common", count: 8 }, { into: "joist", type: "10d x 1-1/2", count: 4 }], fits: { width: [1.5, 1.6], depth: [7.25, 9.25] }, drawn: [2, 1.6, 7] },
  HD5: { ...engineers, model: "Synthetic hold-down", use: ["hold_down"], capacities: [{ direction: "up", lb: 4000, duration: 1.6 }], fasteners: [{ into: "post", type: "1/4 x 2-1/2 screw", count: 14 }], drawn: [3, 2.5, 14] },
};

const connectorValues = (connections: readonly ConnectorConnection[]) => ok(connectorSettingValues({
  library: RESIDENTIAL_DESIGN_LIBRARY, connections,
  scope: { gravityTransfer: ids.transfer, lateralSystem: ids.lateral, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } },
}));
const setConnectors = (connections: readonly ConnectorConnection[]): Command => ({ type: "set_element_values", elementIds: [ids.connectors], values: connectorValues(connections) } as Command);
const connectorSet = (m: ModelState) => { const el = m.elements[ids.connectors]; if (!el) throw new Error("S-613: no connector set"); return el; };

/** The connections: the hung headers and tail joists, and the shear wall chords that lift, as the house now has them. */
export function showcaseResidentialConnectors(m: ModelState): readonly Command[] {
  const points = connectorPoints(m.elements, connectorSet(m));
  const hung = points.filter((p) => p.hung).map((p) => { const [, key = "", end = ""] = p.id.split("/"); return { key, end, plies: Math.round((p.widthIn ?? 0) / 1.5) }; });
  const headers = [...new Set(hung.filter((p) => p.plies === 2).map((p) => p.key))];
  const tails = (end: "a" | "b") => hung.filter((p) => p.plies === 1 && p.end === end).map((p) => p.key);
  return [setConnectors([
    { id: "H1", at: { framing: ids.floorFraming, members: headers, end: "both" } },
    ...(["a", "b"] as const).flatMap((end): ConnectorConnection[] => (tails(end).length ? [{ id: `H2${end}`, at: { framing: ids.floorFraming, members: tails(end), end } }] : [])),
    { id: "HD1", at: { lateral: ids.lateral, chords: points.filter((p) => p.kind === "chord" && p.demands.length).map((p) => p.label) }, anchorage: { basis: "asd", up: 4500, source: "Synthetic anchorage capacity, not checked here" } },
  ])];
}
/** A product chosen for each connection, with what it was chosen for, as structural.chooseConnector records it. */
export function showcaseResidentialChoices(m: ModelState): readonly Command[] {
  const el = connectorSet(m);
  return [setConnectors(readConnectorSettings(el).settings.connections.map((c) => {
    const first = connectorOptions(m.elements, el, c.id)?.find((o) => o.fits);
    if (!first) throw new Error(`S-613: no connector passes at ${c.id}`);
    return { ...c, product: first.productId, chosenFor: first.signature };
  }))];
}

/** The views and the two sheets. */
export function showcaseResidentialDesignSheets(): readonly Command[] {
  const show = { groupDisplay: { [RESIDENTIAL_DESIGN_GROUP]: "show" as const } };
  const { design, fire } = RESIDENTIAL_DESIGN_SHEETS;
  const plan = (viewId: string, name: string, level: string, scale: number, hidden: readonly string[] = []): Command => ({ type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: at(-36, -36), max: at(W + 36, D + 36) }, props: { ...show, discipline: "structure", level, scale, detailLevel: "medium", ...(hidden.length ? { hiddenElementIds: hidden } : {}) } } as Command);
  const block = (itemId: string, sheetId: string, x: number, y: number, template: string, subjectId: string, title: string, calc: string, options?: Readonly<Record<string, string>>): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: 1.4, block: { template, graphics: { cellPaddingMm: 1.1 }, subjectId, title, calc: { template: calc, ...(options ? { options } : {}) } } } as Command);
  const note = (itemId: string, ownerId: string, x: number, y: number, width: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId, at: { x, y }, width, textSize: 2.1, paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  } as Command);
  return [
    { type: "create_group", groupId: RESIDENTIAL_DESIGN_GROUP, name: "S-613 Residential Wood Design", description: "A synthetic wood house with its shear walls, connectors and fire blocking; shown only on S-613 and S-614.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: RESIDENTIAL_DESIGN_GROUP, ids: [ids.floor, ...ids.walls, ids.door, ...ids.footings, ...ids.wallFraming, ids.floorFraming, ids.transfer, ids.lateral, ids.connectors, ids.fireBlocking] },
    plan(ids.planL1, "Shear Walls and Hold-Downs, Level 1", "Level 1", 32, [ids.transfer, ids.footings[2], ids.footings[3]]),
    plan(ids.planL2, "Floor Framing and Connectors, Level 2", "Level 2", 32),
    { type: "create_sheet", sheetId: design, number: "S-613", name: "SDPWS SHEAR WALLS AND CONNECTORS", discipline: "structure", group: "Structural", sortOrder: 367.96875 },
    { type: "place_viewport", viewportId: "vp-s613-l1", sheetId: design, viewId: ids.planL1, center: { x: 168, y: 140 } },
    { type: "place_viewport", viewportId: "vp-s613-l2", sheetId: design, viewId: ids.planL2, center: { x: 168, y: 390 } },
    block("calc-s613-walls", design, 326, 24, "Lateral system schedule", ids.lateral, "SHEAR WALLS AND DIAPHRAGM BY SDPWS 2021 (SYNTHETIC)", LATERAL_SHEET_ID, { show: "walls" }),
    block("calc-s613-reactions", design, 484, 24, "Lateral system schedule", ids.lateral, "FOOTING REACTIONS (SYNTHETIC)", LATERAL_SHEET_ID, { show: "forces" }),
    block("calc-s613-checks", design, 642, 24, "Lateral system schedule", ids.lateral, "CAPACITY CHECKS BY SDPWS 2021 (SYNTHETIC)", LATERAL_SHEET_ID, { show: "capacity" }),
    block("calc-s613-details", design, 484, 270, "Lateral system schedule", ids.lateral, "ASSEMBLIES, DESIGN FACTORS AND DRIFT (SYNTHETIC)", LATERAL_SHEET_ID, { show: "check_details" }),
    block("calc-s613-connectors", design, 326, 350, "Wood connector schedule and checks", ids.connectors, "WOOD CONNECTORS (SYNTHETIC PRODUCTS)", CONNECTOR_SHEET_ID),
    note("note-s613-basis", design, 642, 540, 145, "SHEAR WALLS AND CONNECTORS WORKED OUT FROM THE MODEL", [
      "1. THE ENGINEER STATES EACH ASSEMBLY AND ITS NOMINAL UNIT SHEAR, WITH THE TABLE IT IS READ FROM. SDPWS 2021 GIVES THE ASD FACTOR, THE SPECIFIC GRAVITY AND ASPECT RATIO ADJUSTMENTS, DEFLECTION AND LIMITS. ANOTHER EDITION, OR NONE RECORDED, IS REFUSED.",
      "2. A CONNECTOR IS CHECKED AGAINST THE REACTIONS WHERE IT IS: DIRECTION, LOAD DURATION, MEMBER SIZE, FASTENERS. ONE IS CHOSEN ONLY BY THE ENGINEER, AND THE CHOICE GOES STALE WHEN ITS LOADS OR PRODUCT CHANGE.",
      "3. THE ANCHOR INTO THE FOOTING IS NOT CHECKED: ONLY ITS STATED CAPACITY IS COMPARED.",
      "SYNTHETIC LOADS, CAPACITIES AND PRODUCTS. NOT FOR CONSTRUCTION.",
    ]),
    plan(ids.planFire, "Fire Blocking at Level 2", "Level 2", 32),
    {
      type: "create_view", viewId: ids.section, name: "Stair Hall Wall, Fire Blocks at Level 2", viewType: "section", crop: { min: { x: -2 * FT, y: -FT }, max: { x: 8 * FT, y: 21 * FT } },
      props: { ...show, discipline: "structure", scale: 32, section: { start: at(228, 20), end: at(228, 94), depthMm: 4 * FT, direction: 1, referencingViewId: ids.planFire } },
    } as Command,
    { type: "create_sheet", sheetId: fire, number: "S-614", name: "RESIDENTIAL FIRE BLOCKING", discipline: "structure", group: "Structural", sortOrder: 367.984375 },
    { type: "place_viewport", viewportId: "vp-s614-l2", sheetId: fire, viewId: ids.planFire, center: { x: 170, y: 160 } },
    { type: "place_viewport", viewportId: "vp-s614-section", sheetId: fire, viewId: ids.section, center: { x: 170, y: 430 } },
    block("calc-s614-fire", fire, 340, 24, "Fire blocking: places, blocks and what is left to decide", ids.fireBlocking, "FIRE BLOCKING BY IRC 2021 R302.11 (SYNTHETIC)", FIRE_BLOCKING_SHEET_ID),
    note("note-s614-basis", fire, 574, 24, 200, "FIRE BLOCKING WORKED OUT FROM THE FRAMING", [
      "1. A WALL FRAMED IN ONE HEIGHT PAST A FLOOR HAS STUD SPACES THAT RUN FROM ONE STOREY INTO THE NEXT: A 2x BLOCK IN EACH, AT THE CEILING AND FLOOR LEVELS. A WALL THAT STOPS UNDER THE FLOOR IS CLOSED BY ITS PLATES.",
      "2. DROPPED CEILINGS, PARALLEL STUDS, STAIRS, TWO-FAMILY CORNICES AND DRAFTSTOPPING THE MODEL CAN'T SETTLE ARE LISTED FOR THE ENGINEER TO DECIDE, NEVER GUESSED.",
      "3. FIRE BLOCKING IS NOT STRUCTURAL BLOCKING, NOT DRAFTSTOPPING AND NOT A LISTED PENETRATION FIRESTOP. NO FIRE-RESISTANCE RATING IS STATED.",
      "SYNTHETIC. NOT FOR CONSTRUCTION.",
    ]),
  ];
}

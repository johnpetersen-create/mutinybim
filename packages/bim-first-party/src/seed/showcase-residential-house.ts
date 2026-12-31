// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  CONNECTOR_CATEGORY, CONNECTOR_CLASS, CONNECTOR_SHEET_ID, connectorOptions, connectorPoints, connectorSettingValues, FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, FIRE_BLOCKING_SHEET_ID, fireBlockingValues,
  FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, FLOOR_FRAMING_SHEET_ID, floorFramingOf, floorMemberGeometryOf, floorSettingValues, FRAMING_CUTS_SHEET_ID, GRAVITY_TRANSFER_SHEET_ID, isRefused, LATERAL_SHEET_ID, ndsBasisOf, ndsCodeOfRecord,
  ROOF_FRAMING_SHEET_ID, SAMPLE_SAWN_VALUES, saveWoodDesignCommand, WALL_BRACING_SHEET_ID, WOOD_DESIGN_SHEET_ID, WOOD_ORDER_SHEET_ID,
  FRAMING_KEYS, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, lateralSettingValues, readConnectorSettings, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, roofSettingValues,
  transferSettingValues, WALL_BRACING_CATEGORY, WALL_BRACING_CLASS, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, wallBracingValues, type ConnectorConnection, type ConnectorProduct,
} from "@permitzip/bim-pack-structural";

/**
 * S-615 to S-618: one two-story wood house, taken from its framing to its drawings.
 *
 * 32 ft x 24 ft on 2x6 walls and strip footings. The second floor is 2x10 joists on the long walls and a girder on
 * posts, with a stair hole; the 6/12 gable roof is 2x8 rafters on the long walls and a ridge beam on posts over the
 * girder's. Its gravity path, lateral system by SDPWS 2021 (one wall perforated, one with force transfer round its
 * window), connectors, fire blocking by IRC 2021 R302.11, and the prescriptive R602.10 bracing of the same walls as an
 * alternative, are each worked out from the model. Four services run through the framing: a water pipe and a sprinkler
 * pipe that fit, a drain that is too big for its studs and a duct that is too big for its joists.
 *
 * Far from the campus, beside S-613. Every load, capacity, design value and product is synthetic.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 950_000;
const Y0 = 820_000;
const W = 384;
const D = 288;
const T = 2.75;
/** Level 2 is 12 ft up; its 3/4 in. deck sits on 2x10s. */
const LEVEL2 = 12 * FT;
const L2_WALL_IN = 96;
/** 2x8 at 6/12: the rafters' bottom is 2 in. below the upper walls' top at their outer face, 12 in. in from the eave. */
const ROOF_BASE_IN = L2_WALL_IN + 7.25 * Math.sqrt(1.25) - 2 - 6;
const SYN = "Synthetic, stated for this house";

export const HOUSE_SHEETS = { framing: "sheet-s615-house-framing", loads: "sheet-s616-house-loads", coordination: "sheet-s617-house-coordination", lists: "sheet-s618-house-lists" } as const;
export const HOUSE_VIEWS = { planL1: "view-s615-plan-l1", planL2: "view-s615-plan-l2", section: "view-s615-section", elevation: "view-s615-elevation", threeD: "view-s615-3d", loads: "view-s616-plan-l1", services: "view-s617-plan-l2", detail: "view-s617-detail", duct: "view-s617-duct" } as const;
export const HOUSE_GROUP = "group-s615-house";
export const HOUSE_IDS = {
  floor: "s615-floor", roof: "s615-roof",
  lower: ["s615-w1-south", "s615-w1-north", "s615-w1-west", "s615-w1-east"],
  upper: ["s615-w2-south", "s615-w2-north", "s615-w2-west", "s615-w2-east"],
  hall: "s615-w1-hall",
  openings: { frontDoor: "s615-d1", frontWindow: "s615-win1", patio: "s615-d2", bedWindow1: "s615-win2", bedWindow2: "s615-win3", bathWindow: "s615-win4" },
  footings: ["s615-f1", "s615-f2", "s615-f3", "s615-f4", "s615-p1", "s615-p2", "s615-p3"],
  wallFraming: ["s615-wf1-south", "s615-wf1-north", "s615-wf1-west", "s615-wf1-east", "s615-wf2-south", "s615-wf2-north", "s615-wf2-west", "s615-wf2-east", "s615-wf1-hall"],
  floorFraming: "s615-floor-framing", roofFraming: "s615-roof-framing", transfer: "s615-transfer", lateral: "s615-lateral", connectors: "s615-connectors", fireBlocking: "s615-fire-blocking", bracing: "s615-bracing",
  runs: { water: "s615-dcw", drain: "s615-san", duct: "s615-sa", sprinkler: "s615-fp" },
  /** Kept off the main building's plumbing diagrams and air schematics. */
  plumbing: { water: "sys-s615-dcw", drain: "sys-s615-san" }, air: "sys-s615-sa",
} as const;
const ids = HOUSE_IDS;

export const houseAt = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });
const at = houseAt;
type Values = Readonly<Record<string, string | number | null>>;
const ok = (r: { readonly values: Values } | { readonly refused: string }): Record<string, string | number> => {
  if ("refused" in r) throw new Error(`S-615: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
const record = (elementId: string, levelId: string, category: string, classId: string, xIn: number, yIn: number, values: Values, size = { widthMm: 300, depthMm: 300 }, rotationDeg = 0): Command =>
  ({ type: "create_element", elementId, levelId, kind: "component", category, classId, placement: { kind: "point", position: at(xIn, yIn), rotationDeg }, size, values } as Command);

/** The loads the engineer states; `live` psf on the floor. */
export const houseTransfer = (live = 40): Record<string, string | number> => ok(transferSettingValues({
  framing: [ids.floorFraming, ids.roofFraming],
  floorLoads: { dead: { psf: 10, source: "Synthetic dead load takeoff" }, floor_live: { psf: live, source: "Synthetic: ASCE 7-22 Table 4.3-1" } },
  roofLoads: { dead: { psf: 15, source: "Synthetic dead load takeoff" }, roof_live: { psf: 20, source: "Synthetic: ASCE 7-22 Table 4.3-1" }, snow: { psf: 25, source: "Synthetic snow load" } },
}));
export const houseFloorFraming = (joistSize = "2x10"): Record<string, string | number> => ok(floorSettingValues({
  floorId: ids.floor, joistSize, spacingMm: 16 * IN, directionDeg: 90, supports: [ids.lower[0], ids.lower[1]],
  girders: [{ id: "G1", ...at(W / 2, D / 2), size: "3-2x10", postsMm: [0, 8 * FT, 16 * FT, 24 * FT, 32 * FT], postSize: "4x4", postBaseMm: -(LEVEL2 - 0.75 * IN) }],
  headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true,
}));

function lateral(): Record<string, string | number> {
  const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: "Synthetic: two 2x6 end studs" };
  const g = { value: 0.42, source: "Synthetic: SPF, G as stated" };
  const vn = { plf: 600, ga: 9, source: "Synthetic vn and Ga, in place of Table 4.2C's" };
  const deck = (thicknessIn: number, size: "8d common" | "10d common", framingSpacingIn: number) => ({ panel: "WSP sheathing" as const, thicknessIn, nail: { size, edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn, g, nominal: { x: vn, y: vn }, chord, splices: [] });
  const line = (id: string, direction: "x" | "y", supports: string, wall: string, method?: "perforated" | "ftao") => ({ id, direction, supports, walls: [{ wall, type: "SW1", ...(method ? { method } : {}) }] });
  return ok(lateralSettingValues({
    basis: { basis: "asd", source: "Synthetic: ASD level forces as stated" },
    diaphragms: [
      { id: ids.roof, distribution: "flexible", forces: {}, chordCapacity: { lb: 3000, source: SYN }, collectorCapacity: { lb: 3000, source: SYN }, sdpws: deck(15 / 32, "8d common", 16) },
      { id: ids.floor, distribution: "flexible", forces: {}, chordCapacity: { lb: 3000, source: SYN }, collectorCapacity: { lb: 3000, source: SYN }, openingTie: { lb: 1200, source: SYN }, sdpws: deck(23 / 32, "10d common", 16) },
    ],
    lines: [
      line("RA", "x", ids.roof, ids.upper[0]), line("RB", "x", ids.roof, ids.upper[1], "ftao"), line("R1", "y", ids.roof, ids.upper[2]), line("R2", "y", ids.roof, ids.upper[3]),
      line("FA", "x", ids.floor, ids.lower[0]), line("FB", "x", ids.floor, ids.lower[1], "perforated"), line("F1", "y", ids.floor, ids.lower[2]), line("F2", "y", ids.floor, ids.lower[3]),
    ],
    wallTypes: { SW1: {
      sdpws: {
        panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g,
        nominal: { plf: 700, source: "Synthetic vn, in place of Table 4.3A's" }, ga: { kipsPerIn: 12, source: "Synthetic Ga, in place of Table 4.3A's" }, chord, anchorSlip: { in: 0.1, source: SYN },
      },
      holdDown: { lb: 4500, source: "Synthetic: HD5 of this house's connectors", product: "HD5" }, sillAnchorage: { plf: 500, source: SYN }, plateUplift: { plf: 500, source: SYN }, openingStrap: { lb: 2500, source: SYN }, wallDead: { psf: 12, source: SYN },
    } },
    // Story forces worked out from the house on every read, not typed.
    options: { loads: {
      wind: { x: { wallPsf: 10, roofPsf: 6 }, y: { wallPsf: 10, roofPsf: 6 }, source: "Synthetic net pressures, ASD level" },
      seismic: { cs: 0.05, k: 1, floorPsf: 15, roofPsf: 18, wallPsf: 10, source: "Synthetic coefficient and weights, ASD level" },
    }, deadFactor: { factor: 0.6, source: "Synthetic: 0.6D resisting" }, holdDownOffsetIn: { in: 3, source: SYN }, seismicDesignCategory: { sdc: "B", source: SYN }, drift: { wind: { maxRatio: 0.0025, source: "Synthetic: H/400" } } },
  }));
}

/** The same walls by the prescriptive code, as the engineer would state it: table lengths typed, not held here. */
function bracing(): Record<string, string | number> {
  // R602.10.8 and R602.10.9, for one wall: what its panels stand on and are fastened to.
  const joined = {
    bottom: { to: "foundation" as const, anchoredByCode: true }, top: { to: "floor" as const, joists: "perpendicular" as const, member: "rim_or_band" as const, platesByTable: true }, support: { on: "foundation" as const }, source: SYN,
  };
  const line = (id: string, direction: "x" | "y", wall: string, ft: number, spacingFt: number) => ({ id, direction, walls: [{ wall, method: "WSP" as const, ...(id === "1A" ? { connection: joined } : {}) }], wind: { ft, spacingFt, source: "Synthetic, in place of Table R602.10.3(1)'s" }, gypsumInside: true, blocked: true });
  return ok(wallBracingValues({
    basis: {
      dwelling: { kind: "detached", source: SYN }, wind: { mph: 115, exposure: "B", source: SYN }, seismic: { sdc: "B", source: SYN }, veneer: { kind: "none", source: SYN }, alsoDesigned: { lateral: ids.lateral, source: "Both checks are run in full for comparison" }, upliftPath: { text: "roof ties at each rafter, straps between stories", source: SYN },
    },
    stories: [
      { level: "L1", supports: "roof_1_floor", heightFt: 11.2, eaveToRidgeFt: 6, source: SYN },
      { level: "L2", supports: "roof", heightFt: 8, eaveToRidgeFt: 6, source: SYN },
    ],
    lines: [
      line("1A", "x", ids.lower[0], 8, 24), line("1B", "x", ids.lower[1], 8, 24), line("1C", "y", ids.lower[2], 10, 32), line("1D", "y", ids.lower[3], 10, 32),
      line("2A", "x", ids.upper[0], 4.5, 24), line("2B", "x", ids.upper[1], 4.5, 24), line("2C", "y", ids.upper[2], 5.5, 32), line("2D", "y", ids.upper[3], 5.5, 32),
    ],
  }));
}

/** The house, its framing, loads, lateral system, bracing, fire blocking and services. */
export function showcaseHouse(): readonly Command[] {
  // Wall axes are drawn to millimetres. Align the outside rafters to the built
  // wall faces, including the fractional width of the 5 1/2 in. framing.
  const roofCorner = (end: "west" | "east", y: number) => ({
    x: end === "west" ? at(T, T).x - T * IN : at(W - T, T).x + T * IN, y: at(0, y).y,
  });
  const [s1, n1, w1, e1] = ids.lower;
  const [s2, n2, w2, e2] = ids.upper;
  type End = readonly [number, number];
  const sides: readonly (readonly [string, string, End, End])[] = [[s1, s2, [T, T], [W - T, T]], [n1, n2, [T, D - T], [W - T, D - T]], [w1, w2, [T, T], [T, D - T]], [e1, e2, [W - T, T], [W - T, D - T]]];
  const hall: readonly [End, End] = [[192 + T, 36], [192 + T, 120]];
  const wall = (elementId: string, levelId: string, a: End, b: End, size: Record<string, unknown>, extra: Record<string, unknown> = {}): Command =>
    ({ type: "create_element", elementId, levelId, kind: "wall", placement: { kind: "line", start: at(...a), end: at(...b) }, size: { thicknessMm: 5.5 * IN, ...size }, ...extra } as Command);
  const framing = (elementId: string, levelId: string, wallId: string, a: End, b: End, bearing: string): Command => record(
    elementId, levelId, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2,
    { [FRAMING_KEYS.wall]: wallId, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: bearing, [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1 },
    { widthMm: Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * IN), depthMm: Math.round(5.5 * IN) }, (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
  );
  const opening = (elementId: string, openingType: "door" | "window", hostId: string, sFt: number, mark: string, wIn: number, hIn: number, sillIn?: number): Command => ({
    type: "create_hosted", elementId, kind: "opening", openingType, hostId, s: Math.round(sFt * FT), side: 1, mark, size: { widthMm: Math.round(wIn * IN), heightMm: Math.round(hIn * IN) }, ...(sillIn ? { values: { "opening.sill_mm": Math.round(sillIn * IN) } } : {}),
  } as Command);
  const footing = (elementId: string, cx: number, cy: number, wIn: number, dIn: number, thicknessIn: number): Command => record(
    elementId, "L1", "footing", "struct.footing_pad", cx, cy, { "struct.footing_thickness_mm": Math.round(thicknessIn * IN), mark: elementId.toUpperCase() }, { widthMm: Math.round(wIn * IN), depthMm: Math.round(dIn * IN) },
  );
  const o = ids.openings;
  const [f1, f2, f3, f4, p1, p2, p3] = ids.footings;
  const run = (idPrefix: string, domain: "pipe" | "duct", size: Record<string, unknown>, system: Record<string, unknown>, upIn: number, points: readonly End[]): Command =>
    ({ type: "route_run", idPrefix, levelId: "L1", domain, size, elevationMm: Math.round(upIn * IN * 10) / 10, system, points: points.map((p) => at(...p)) } as Command);
  return [
    { type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)], holes: [[at(192, 36), at(240, 36), at(240, 120), at(192, 120)]] }, size: { thicknessMm: 0.75 * IN }, values: { mark: "S615 DECK" } } as Command,
    ...sides.map(([lower, , a, b]) => wall(lower, "L1", a, b, {}, { topSurface: { to: "structure", elementId: ids.floor, offsetMm: -9.25 * IN } })),
    ...sides.map(([, upper, a, b]) => wall(upper, "L2", a, b, { heightMm: L2_WALL_IN * IN })),
    // In the stair hole, on its west edge, framed in one height into the storey above.
    wall(ids.hall, "L1", hall[0], hall[1], { heightMm: 20 * FT }),
    opening(o.frontDoor, "door", s1, 14, "S615-D1", 36, 80), opening(o.frontWindow, "window", s1, 23, "S615-W1", 48, 48, 36), opening(o.patio, "door", n1, 16, "S615-D2", 72, 80),
    opening(o.bedWindow1, "window", s2, 8, "S615-W2", 48, 48, 30), opening(o.bedWindow2, "window", s2, 23, "S615-W3", 48, 48, 30), opening(o.bathWindow, "window", n2, 8, "S615-W4", 48, 48, 30),
    footing(f1, W / 2, T, W + 24, 24, 10), footing(f2, W / 2, D - T, W + 24, 24, 10), footing(f3, T, D / 2, 24, D - 24, 10), footing(f4, W - T, D / 2, 24, D - 24, 10),
    footing(p1, 96, D / 2, 30, 30, 12), footing(p2, 192, D / 2, 30, 30, 12), footing(p3, 288, D / 2, 30, 30, 12),
    { type: "create_element", elementId: ids.roof, kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: [roofCorner("west", -12), roofCorner("east", -12), roofCorner("east", D + 12), roofCorner("west", D + 12)] }, size: { thicknessMm: Math.round(IN) },
      values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5, "architecture.base_offset_mm": Math.round(ROOF_BASE_IN * IN * 10) / 10, mark: "S615 ROOF" } } as Command,
    ...sides.map(([lower, , a, b], i) => framing(ids.wallFraming[i] ?? "", "L1", lower, a, b, "bearing")),
    ...sides.map(([, upper, a, b], i) => framing(ids.wallFraming[i + 4] ?? "", "L2", upper, a, b, "bearing")),
    framing(ids.wallFraming[8], "L1", ids.hall, hall[0], hall[1], "non_bearing"),
    record(ids.floorFraming, "L2", FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, W / 2, D / 2, houseFloorFraming(), { widthMm: Math.round(W * IN), depthMm: Math.round(D * IN) }),
    record(ids.roofFraming, "L2", ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, W / 2, D / 2, ok(roofSettingValues({
      roofId: ids.roof, rafterSize: "2x8", spacingMm: 16 * IN, supports: [s2, n2], ridge: "beam", ridgeSize: "3-2x12", ridgePosts: { postsMm: [T * IN, 8 * FT, 16 * FT, 24 * FT, (W - T) * IN], postSize: "6x6", postBaseZMm: LEVEL2 },
    })), { widthMm: Math.round(W * IN), depthMm: Math.round((D + 24) * IN) }),
    record(ids.transfer, "L1", GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, -30, -30, houseTransfer()),
    record(ids.lateral, "L1", LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, -30, -50, lateral()),
    record(ids.bracing, "L2", WALL_BRACING_CATEGORY, WALL_BRACING_CLASS, -30, -110, bracing()),
    record(ids.connectors, "L2", CONNECTOR_CATEGORY, CONNECTOR_CLASS, -30, -90, connectorValues([])),
    record(ids.fireBlocking, "L2", FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, -30, -70, ok(fireBlockingValues({ scope: {
      framing: [...ids.wallFraming, ids.floorFraming, ids.roofFraming], dwelling: { kind: "one_family", source: SYN }, material: { kind: "lumber_2x", source: "Synthetic specification: R302.11.1 item 1" }, amendments: { text: "none", source: "Synthetic: no local amendment" },
    } }))),
    // Services through the framing. Joists run from 133.99 to 143.24 in. above Level 1; their middle is 138.6 in. up.
    run(ids.runs.water, "pipe", { shape: "pipe", nominalMm: IN, material: "copper" }, { id: ids.plumbing.water, kind: "domestic_cold_water", name: "S615 DCW" }, 40, [[50, D - T], [130, D - T]]),
    run(ids.runs.drain, "pipe", { shape: "pipe", nominalMm: 4 * IN, material: "pvc" }, { id: ids.plumbing.drain, kind: "sanitary", name: "S615 SAN" }, 20, [[260, D - T], [340, D - T]]),
    run(ids.runs.sprinkler, "pipe", { shape: "pipe", nominalMm: 1.25 * IN, material: "cpvc" }, { id: "sys-s615-fp", kind: "fire_protection_wet", name: "S615 FP" }, 138.6, [[20, 200], [180, 200]]),
    run(ids.runs.duct, "duct", { shape: "round", diameter: 8 * IN }, { id: ids.air, kind: "supply_air", name: "S615 SA" }, 138.6, [[204, 230], [330, 230]]),
  ];
}

const engineers = { origin: "engineer", basis: "asd", source: "Synthetic values, from no product" } as const;
/** Three made-up connectors. */
export const HOUSE_LIBRARY: Readonly<Record<string, ConnectorProduct>> = {
  "HU210-2": { ...engineers, model: "Synthetic 2-ply hanger", use: ["joist_hanger"], capacities: [{ direction: "down", lb: 1800, duration: 1 }], fasteners: [{ into: "header", type: "16d common", count: 14 }, { into: "joist", type: "16d common", count: 6 }], fits: { width: [3, 3.13], depth: [9.25, 11.25] }, drawn: [2.5, 3.13, 8.5] },
  HU210: { ...engineers, model: "Synthetic 1-ply hanger", use: ["joist_hanger"], capacities: [{ direction: "down", lb: 900, duration: 1 }], fasteners: [{ into: "header", type: "10d common", count: 8 }, { into: "joist", type: "10d x 1-1/2", count: 4 }], fits: { width: [1.5, 1.6], depth: [7.25, 9.25] }, drawn: [2, 1.6, 7], limits: { slopeDeg: 30 } },
  HD5: { ...engineers, model: "Synthetic hold-down", use: ["hold_down"], capacities: [{ direction: "up", lb: 4500, duration: 1.6 }], fasteners: [{ into: "post", type: "1/4 x 2-1/2 screw", count: 14 }], drawn: [3, 2.5, 14] },
};
function connectorValues(connections: readonly ConnectorConnection[]): Record<string, string | number> {
  return ok(connectorSettingValues({ library: HOUSE_LIBRARY, connections, scope: { gravityTransfer: ids.transfer, lateralSystem: ids.lateral, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } } }));
}
const setConnectors = (connections: readonly ConnectorConnection[]): Command => ({ type: "set_element_values", elementIds: [ids.connectors], values: connectorValues(connections) } as Command);
const connectorSet = (m: ModelState) => { const el = m.elements[ids.connectors]; if (!el) throw new Error("S-615: no connector set"); return el; };
/** The connections the framing and the chords need now. */
export function showcaseHouseConnectors(m: ModelState): readonly Command[] {
  const points = connectorPoints(m.elements, connectorSet(m));
  const groups = new Map<string, { framing: string; end: "a" | "b"; plies: number; members: string[] }>();
  for (const p of points.filter((x) => x.hung)) {
    const [framing = "", key = "", end = "a"] = p.id.split("/");
    const k = `${framing}|${p.widthIn}|${p.depthIn}|${end}`;
    const g = groups.get(k) ?? { framing, end: end as "a" | "b", plies: Math.round((p.widthIn ?? 0) / 1.5), members: [] };
    g.members.push(key); groups.set(k, g);
  }
  return [setConnectors([
    ...[...groups.values()].map((g, i): ConnectorConnection => ({ id: `H${i + 1}`, at: { framing: g.framing, members: g.members, end: g.end } })),
    { id: "HD1", at: { lateral: ids.lateral, chords: points.filter((p) => p.kind === "chord" && p.demands.length).map((p) => p.label) }, anchorage: { basis: "asd", up: 5000, source: "Synthetic anchorage capacity, not checked here" } },
  ])];
}
/** A product chosen for each connection that has one that passes, as structural.chooseConnector records it. */
export function showcaseHouseChoices(m: ModelState): readonly Command[] {
  const el = connectorSet(m);
  return [setConnectors(readConnectorSettings(el).settings.connections.map((c) => {
    const first = connectorOptions(m.elements, el, c.id)?.find((o) => o.fits);
    return first ? { ...c, product: first.productId, chosenFor: first.signature } : c;
  }))];
}

/** The house's first joist checked by the NDS, its views and its four sheets. Run after the connectors are chosen. */
export function showcaseHouseSheets(m: ModelState): readonly Command[] {
  const show = { groupDisplay: { [HOUSE_GROUP]: "show" as const } };
  const v = HOUSE_VIEWS;
  const { framing, loads, coordination, lists } = HOUSE_SHEETS;
  const floor = m.elements[ids.floorFraming];
  const joist = floor ? floorFramingOf(m.elements, floor)?.members.find((x) => x.role === "joist")?.key : undefined;
  const code = ndsCodeOfRecord(m.elements);
  if (!floor || !joist || !code.ok) throw new Error("S-615: no floor framing or NDS record");
  const input = {
    material: "sawn_lumber", dead_plf: 13.33, live_plf: 53.33, load_source: "Synthetic: 10 psf (0.479 kPa) dead, 40 psf (1.915 kPa) live, 16 in (406.4 mm) tributary width",
    fb_psi: SAMPLE_SAWN_VALUES.fb_psi, fv_psi: SAMPLE_SAWN_VALUES.fv_psi, fc_perp_psi: SAMPLE_SAWN_VALUES.fc_perp_psi, e_psi: SAMPLE_SAWN_VALUES.e_psi, emin_psi: SAMPLE_SAWN_VALUES.emin_psi,
    design_value_source: "SAMPLE numbers, not a real species or grade", size_factor: 1.1, repetitive_member: true, compression_edge: "continuously_braced", live_deflection_limit: 360, total_deflection_limit: 240,
  };
  const geometry = floorMemberGeometryOf(m.elements, floor, joist, undefined);
  if (isRefused(geometry) || geometry.bearingNeeded) throw new Error(`S-615: ${isRefused(geometry) ? geometry.refused : geometry.bearingNeeded}`);
  const plan = (viewId: string, name: string, level: string, hidden: readonly string[] = [], services = false): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: viewId === v.loads ? { min: at(-24, -30), max: at(W + 24, D + 24) } : { min: at(-36, -36), max: at(W + 36, D + 36) },
    props: { ...show, ...(services ? {} : { discipline: "structure" }), level, scale: viewId === v.loads ? 32 : 48, detailLevel: "medium", ...(services ? {} : { hiddenCategories: ["opening_tags"] }), ...(hidden.length ? { hiddenElementIds: hidden } : {}) },
  } as Command);
  const section = (viewId: string, name: string, a: readonly [number, number], b: readonly [number, number], depthFt: number, scale: number, max: { x: number; y: number }, min = { x: -2 * FT, y: -2 * FT }): Command => ({
    type: "create_view", viewId, name, viewType: "section", crop: { min, max }, props: { ...show, discipline: "structure", scale, section: { start: at(...a), end: at(...b), depthMm: depthFt * FT, direction: 1, referencingViewId: v.planL2 } },
  } as Command);
  const port = (sheetId: string, viewId: string, x: number, y: number): Command => ({ type: "place_viewport", viewportId: `vp-${viewId.slice(5)}`, sheetId, viewId, center: { x, y } } as Command);
  const block = (key: string, sheetId: string, x: number, y: number, template: string, subjectId: string, title: string, calc: string, options?: Readonly<Record<string, unknown>>): Command =>
    ({ type: "add_field_block", itemId: `calc-s615-${key}`, sheetId, at: { x, y }, textSize: sheetId === lists && key !== "checks" && key !== "details" ? 1.9 : 1.4, block: { template, subjectId, title, calc: { template: calc, ...(options ? { options } : {}) } } } as Command);
  const note = (key: string, ownerId: string, x: number, y: number, width: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId: `note-s615-${key}`, ownerId, at: { x, y }, width, textSize: 2.1, paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  } as Command);
  const sheet = (sheetId: string, number: string, name: string, sortOrder: number): Command => ({ type: "create_sheet", sheetId, number, name, discipline: "structure", group: "Structural", sortOrder } as Command);
  const records = [ids.transfer, ids.lateral, ids.bracing, ids.connectors, ids.fireBlocking];
  const houseIds = [ids.floor, ids.roof, ...ids.lower, ...ids.upper, ids.hall, ...Object.values(ids.openings), ...ids.footings, ...ids.wallFraming, ids.floorFraming, ids.roofFraming, ...records];
  const runs = Object.values(m.elements).filter((e) => e.kind === "run_segment" && Object.values(ids.runs).some((r) => e.id.startsWith(r))).map((e) => e.id);
  return [
    commandSchema.parse(saveWoodDesignCommand({ framingId: ids.floorFraming, openingId: null, memberKey: joist, input: { ...input, ...geometry.geometry, nds: ndsBasisOf(code.record) }, savedAt: "2026-12-26", revision: "A" })),
    { type: "create_group", groupId: HOUSE_GROUP, name: "S-615 Two-Story Wood House", description: "A synthetic two-story wood house taken from its framing to its lumber list; shown only on S-615 to S-618.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: HOUSE_GROUP, ids: [...houseIds, ...runs] },
    plan(v.planL1, "House, Level 1 Framing", "Level 1", [ids.transfer, ids.lateral]),
    plan(v.planL2, "House, Floor Framing, Level 2", "Level 2", [ids.bracing, ids.connectors, ids.fireBlocking, ids.roofFraming]),
    section(v.section, "House, Section across the Ridge", [150, -24], [150, D + 24], 5, 64, { x: 30 * FT, y: 28 * FT }),
    section(v.elevation, "House, South Wall Framing", [-24, -20], [W + 24, -20], 4, 64, { x: 38 * FT, y: 22 * FT }),
    { type: "create_view", viewId: v.threeD, name: "House, 3D", viewType: "three_d", crop: { min: at(-24, -36), max: at(W + 24, D + 36) }, props: { ...show, discipline: "structure", scale: 96 } },
    { type: "set_3d_crop_box", viewId: v.threeD, box: { center: { ...at(W / 2, D / 2), z: 13 * FT }, halfSize: { x: 18 * FT, y: 15 * FT, z: 14 * FT }, rotationDeg: 0 } },
    sheet(framing, "S-615", "TWO-STORY WOOD HOUSE: FRAMING", 367.99),
    port(framing, v.planL1, 145, 140), port(framing, v.planL2, 145, 380), port(framing, v.section, 400, 130), port(framing, v.elevation, 400, 300), port(framing, v.threeD, 400, 470),
    block("floor", framing, 560, 24, "Floor framing schedule", ids.floorFraming, "FLOOR FRAMING SCHEDULE AND CUT LIST", FLOOR_FRAMING_SHEET_ID, {}),
    block("joist", framing, 705, 24, "Floor joist check (NDS 2018 ASD)", ids.floorFraming, "J1 JOIST CHECK (SAMPLE VALUES)", WOOD_DESIGN_SHEET_ID, { member: joist }),
    block("roof", framing, 560, 250, "Roof framing schedule", ids.roofFraming, "ROOF FRAMING SCHEDULE AND CUT LIST", ROOF_FRAMING_SHEET_ID, {}),

    plan(v.loads, "House, Shear Walls, Level 1", "Level 1", [ids.transfer, ...ids.footings.slice(0, 4)]),
    sheet(loads, "S-616", "TWO-STORY WOOD HOUSE: LOADS", 367.992),
    port(loads, v.loads, 200, 155),
    block("gravity", loads, 390, 24, "Gravity load path schedule", ids.transfer, "GRAVITY LOAD PATH (SYNTHETIC LOADS)", GRAVITY_TRANSFER_SHEET_ID, { memberRows: 0 }),
    block("walls", loads, 560, 24, "Lateral system schedule", ids.lateral, "SHEAR WALLS AND DIAPHRAGMS BY SDPWS 2021 (SYNTHETIC)", LATERAL_SHEET_ID, { show: "walls" }),
    note("loads", loads, 30, 330, 230, "WHAT IS AND ISN'T WORKED OUT", [
      "1. EVERY REACTION AND SHEAR FOLLOWS THE MODEL: MOVE AN OPENING OR CHANGE A LOAD AND THESE TABLES CHANGE.",
      "2. LINE FB IS ONE PERFORATED WALL AND LINE RB ONE WALL WITH FORCE TRANSFER ROUND ITS WINDOW. SDPWS GIVES NO DEFLECTION FOR THE SECOND, NOR FOR A DIAPHRAGM WITH A HOLE, SO THOSE DRIFTS ARE REFUSED, NOT GUESSED.",
      "3. LOADS, CAPACITIES AND NOMINAL UNIT SHEARS ARE SYNTHETIC. NOT FOR CONSTRUCTION.",
    ]),

    plan(v.services, "House, Services over Level 1", "Level 1", [ids.transfer, ids.lateral, ...ids.footings], true),
    section(v.duct, "Duct and Sprinkler Pipe through the Joists", [-6, 220], [W + 6, 220], 2, 32, { x: 33 * FT, y: 13 * FT }, { x: -FT, y: 9.5 * FT }),
    section(v.detail, "Stair Hall Wall, Fire Blocks and Hangers at Level 2", [228, 24], [228, 132], 4, 32, { x: 10 * FT, y: 21 * FT }, { x: -FT, y: -FT }),
    sheet(coordination, "S-617", "TWO-STORY WOOD HOUSE: CLASHES", 367.994),
    port(coordination, v.services, 145, 140), port(coordination, v.detail, 145, 400), port(coordination, v.duct, 590, 480),
    block("cuts", coordination, 290, 24, "Services through wood framing", ids.fireBlocking, "SERVICES THROUGH THE FRAMING BY IRC 2021", FRAMING_CUTS_SHEET_ID),
    block("connectors", coordination, 290, 270, "Wood connector schedule and checks", ids.connectors, "WOOD CONNECTORS (SYNTHETIC PRODUCTS)", CONNECTOR_SHEET_ID),
    block("fire", coordination, 480, 24, "Fire blocking: places, blocks and what is left to decide", ids.fireBlocking, "FIRE BLOCKING BY IRC 2021 R302.11", FIRE_BLOCKING_SHEET_ID),
    note("coordination", coordination, 480, 260, 230, "WHAT THIS HOUSE LEAVES TO SETTLE", [
      "1. PLUMBING: THE 4 IN (102 MM) DRAIN TAKES TOO MUCH OF THE NORTH WALL'S STUDS. MECHANICAL: THE 8 IN (203 MM) DUCT TAKES TOO MUCH OF NINE JOISTS. EACH TABLE ROW SAYS WHAT EITHER SIDE CAN DO; NOTHING IS CUT OR MOVED FOR THEM.",
      "2. STRUCTURAL: THE GIRDER'S ENDS AND THE RIDGE'S END POSTS STAND IN THE END WALLS. OPEN THE STUDS AND PLATES FOR THEM, WITH A POST OR STUD PACK UNDER AND A TIE ACROSS THE PLATES.",
      "3. RAFTERS SEATED ON PLATES, HANGERS ON HEADERS AND PIPES IN HOLES WITHIN THE LIMITS ARE MEANT TO TOUCH AND ARE NOT LISTED.",
    ]),

    sheet(lists, "S-618", "TWO-STORY WOOD HOUSE: SCHEDULES", 367.996),
    block("bracing", lists, 30, 24, "Braced wall lines (IRC 2021 R602.10)", ids.bracing, "PRESCRIPTIVE WALL BRACING, AS AN ALTERNATIVE (SYNTHETIC LENGTHS)", WALL_BRACING_SHEET_ID),
    block("lumber", lists, 205, 24, "Wood cut list", ids.fireBlocking, "LUMBER FOR THE WHOLE HOUSE", WOOD_ORDER_SHEET_ID),
    block("checks", lists, 380, 24, "Lateral system schedule", ids.lateral, "CAPACITY CHECKS BY SDPWS 2021 (SYNTHETIC)", LATERAL_SHEET_ID, { show: "governing_capacity" }),
    block("details", lists, 555, 24, "Lateral system schedule", ids.lateral, "ASSEMBLIES, DESIGN FACTORS AND DRIFT (SYNTHETIC)", LATERAL_SHEET_ID, { show: "check_details" }),
    note("lists", lists, 30, 490, 300, "TWO WAYS TO BRACE, ONE LUMBER LIST", [
      "1. THE PRESCRIPTIVE BRACING IS AN ALTERNATIVE TO THE DESIGNED SHEAR WALLS OF S-616, NOT AN ADDITION. THE LENGTHS IN PLACE OF TABLE R602.10.3 ARE SYNTHETIC.",
      "2. THE LUMBER LIST TAKES EVERY MEMBER OF THE HOUSE'S WALL, FLOOR AND ROOF FRAMING AND ITS FIRE BLOCKS. SHEATHING, CONNECTORS AND FASTENERS ARE NOT IN IT, AND NO WASTE IS ADDED.",
      "SYNTHETIC. NOT FOR CONSTRUCTION.",
    ]),
  ];
}

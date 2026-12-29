// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  CONNECTOR_CATEGORY, CONNECTOR_CLASS, CONNECTOR_SHEET_ID, connectorOptions, connectorSettingValues, ROOF_UPLIFT_CATEGORY, ROOF_UPLIFT_CHECKS_SHEET_ID, ROOF_UPLIFT_CLASS, lateralSettingValues, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, ROOF_UPLIFT_SHEET_ID, roofUpliftOf, roofUpliftValues, upliftChecksOf,
  type ConnectorConnection, type ConnectorProduct,
} from "@permitzip/bim-pack-structural";
import { GRAVITY_TRANSFER_GROUP, GRAVITY_TRANSFER_IDS } from "./showcase-gravity-transfer";

/**
 * S-620: wind uplift on S-611's two-story house, carried from the rafters
 * down the gravity path to the footings, and the connectors checked for it
 * (structural.roofUplift, structural.connectors). One case's pressure is
 * worked out from a site and a coefficient. The house's shear walls blow in
 * the same wind, so each hold-down gets overturning and uplift together, the
 * members bent up are checked, and so are the panels that carry the uplift
 * with the shear, the bottom plates and the footings. The long footings fail
 * their own bending on purpose.
 *
 * Every pressure, coefficient, dead load, design value and product is made
 * up. It adds a lateral system, an uplift set and a connector set to S-611's
 * house, seen only here.
 */
const FT = 304.8;
const X0 = 880_000;
const Y0 = 820_000;
const at = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SYN = "Synthetic Showcase value";

export const ROOF_UPLIFT_SHEET_S620 = "sheet-s620-roof-uplift";
export const ROOF_UPLIFT_GROUP = "group-s620-roof-uplift";
export const ROOF_UPLIFT_IDS = { uplift: "s620-roof-uplift", lateral: "s620-lateral-system", set: "s620-connectors", plan: "view-s620-plan-l2" } as const;
const ids = ROOF_UPLIFT_IDS;
const house = GRAVITY_TRANSFER_IDS;

const ok = (r: { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string }): Record<string, string> => {
  if ("refused" in r) throw new Error(`S-620: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
const [south = "", north = ""] = house.upperWalls;
const [southBelow = "", northBelow = "", westBelow = "", eastBelow = ""] = house.lowerWalls;
const [, , west = "", east = ""] = house.upperWalls;
const force = (lb: number) => ({ lb, source: SYN });
const forces = (wind: number, seismic: number) => ({ x: { wind: force(wind), seismic: force(seismic) }, y: { wind: force(wind), seismic: force(seismic) } });
const allowable = { wind: { plf: 420, source: SYN }, seismic: { plf: 300, source: SYN } };
const line = (id: string, direction: "x" | "y", supports: string, wall: string) => ({ id, direction, supports, walls: [{ wall, type: "SW1" }] });
const lateral = () => ok(lateralSettingValues({
  basis: { basis: "asd", source: `${SYN}: ASD level forces as stated` },
  diaphragms: [{ id: house.roof, distribution: "flexible", forces: forces(2400, 1500), allowable }, { id: house.floor, distribution: "flexible", forces: forces(2600, 1700), allowable }],
  lines: [
    line("RA", "x", house.roof, south), line("RB", "x", house.roof, north), line("R1", "y", house.roof, west), line("R2", "y", house.roof, east),
    line("FA", "x", house.floor, southBelow), line("FB", "x", house.floor, northBelow), line("F1", "y", house.floor, westBelow), line("F2", "y", house.floor, eastBelow),
  ],
  wallTypes: { SW1: { unitShear: { wind: { plf: 490, source: SYN }, seismic: { plf: 350, source: SYN } }, maxAspect: { ratio: 3.5, source: SYN }, holdDown: { lb: 4500, source: `${SYN}: hold-down`, product: "SYN-HD" }, sillAnchorage: { plf: 600, source: SYN }, wallDead: { psf: 8, source: SYN } } },
  options: { deadFactor: { factor: 0.6, source: `${SYN}: 0.6D` }, holdDownOffsetIn: { in: 3, source: SYN } },
}));
const wood = { fb: 900, fv: 180, ft: 575, e: 1_600_000, emin: 580_000, cd: 1.6, source: SYN };
const panels = { panel: "osb" as const, thicknessIn: 0.4375, g: { value: 0.5, source: SYN }, nominal: { plf: 430, source: `${SYN}: not Table 4.4.1's value` }, rows: 1 as const, rowSpacingIn: 3, edgeIn: 0.75, joints: "none" as const, top: { upperPlate: true, sameSide: true }, source: `${SYN}: wall panels` };
const uplift = () => ok(roofUpliftValues({
  gravityTransfer: house.transfer, basis: "asd",
  cases: [
    { name: "W1 X", method: "directional", direction: "x", roofs: [{ framing: house.roofFraming, psf: 24, source: `${SYN}: whole roof` }] },
    { name: "W2 EDGE", method: "components", roofs: [{ framing: house.roofFraming, psf: 18, source: `${SYN}: whole roof` }, { framing: house.roofFraming, psf: 48, source: `${SYN}: west edge zone`, members: ["R1-f0", "R2-f0", "R3-f0"] }] },
    { name: "W1 Y SITE", method: "directional", direction: "y", roofs: [{ framing: house.roofFraming, coefficient: { value: -0.7, zone: "G x Cp" }, source: `${SYN}: coefficient` }] },
  ],
  resistingDead: [{ framing: house.roofFraming, psf: 8, source: `${SYN}: least roof dead load` }],
  wallWeight: [...house.upperWalls, ...house.lowerWalls].map((wall) => ({ wall, plf: 64, source: `${SYN}: 8 psf wall` })),
  site: { speedMph: 115, riskCategory: "II", exposure: "C", meanRoofHeightFt: 25, leastWidthFt: 24, enclosure: "enclosed", kzt: 1, source: `${SYN}: site` },
  // Each case says which way it blows, so the pairs with the lateral system's wind follow.
  lateral: { system: ids.lateral, upliftBy: "hold_downs", source: SYN },
  members: [
    { id: "RAFTERS", on: { framing: house.roofFraming, members: "all", role: "rafter" }, ...wood, cf: 1.2, cr: 1.15, bottomBraceFt: 0, deflection: 180 },
    { id: "RIDGE", on: { framing: house.roofFraming, members: ["RB1"] }, ...wood, cf: 1, bottomBraceFt: 12, deflection: 240, pliesLb: 900 },
    { id: "RIDGE POSTS", on: { framing: house.roofFraming, posts: "all" }, section: { thicknessIn: 5.5, depthIn: 5.5 }, ...wood },
    { id: "HEADERS", on: { walls: [south, north, southBelow, northBelow], part: "headers" }, section: { thicknessIn: 1.5, depthIn: 9.25, plies: 2 }, ...wood, cf: 1.1, bottomBraceFt: 6, deflection: 240, pliesLb: 900 },
    { id: "STUDS", on: { walls: [south, north, southBelow, northBelow], part: "studs" }, section: { thicknessIn: 1.5, depthIn: 5.5 }, ...wood, cft: 1.3, cf: 1.3, cr: 1.15, studSpacingIn: 16, facePsf: 26 },
    { id: "JAMBS", on: { walls: [south, north, southBelow, northBelow], part: "jambs" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cft: 1.3, cf: 1.3, studSpacingIn: 45, facePsf: 26 },
    { id: "TOP PLATES", on: { walls: [south, north, southBelow, northBelow], part: "top_plate" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cfu: 1.15, studSpacingIn: 16 },
    { id: "CHORD POSTS", on: { walls: [...house.upperWalls, ...house.lowerWalls], part: "chords" }, section: { thicknessIn: 1.5, depthIn: 5.5, plies: 2 }, ...wood, cft: 1.3, holeIn: 0.6875 },
  ],
  footings: { concretePcf: 145, soilPcf: 100, soilDepthFt: 2, allowablePsf: 1500, friction: 0.35, slidingFactor: 1, source: `${SYN}: soil report` },
  // The long walls' panels take the rafters' uplift down while they carry shear (SDPWS 4.4): the upper ones to the rim, the lower ones to the sill's bolts.
  sheathing: [
    { ...panels, walls: [south, north], base: { to: "common_member", rows: 1, spacingIn: 3 } },
    { ...panels, walls: [southBelow, northBelow], base: { to: "foundation", maxSpacingIn: 32, endMinIn: 6, endMaxIn: 9, source: `${SYN}: bolt spacing limit` } },
  ],
  solePlates: [
    { walls: [southBelow, northBelow], load: "through_plate", washer: { thicknessIn: 0.25, widthIn: 3, lengthIn: 3, edgeIn: 0.5 }, bolt: { diaIn: 0.625, spacingIn: 24, upLb: 1400, basis: "asd", source: `${SYN}: anchor bolt` }, fcPerp: { psi: 425, source: SYN }, source: `${SYN}: sill detail` },
    { walls: [westBelow, eastBelow, west, east], load: "past_plate", source: `${SYN}: straps from post to post` },
  ],
  bearing: [{ id: "RIDGE STRAPS", on: { framing: house.roofFraming, posts: "top" }, kind: "strap", lengthIn: 1.25, widthIn: 4.5, endIn: 0, fcPerp: 425, source: SYN }],
  footingStrength: [{ footings: [...house.footings], hogLbFt: 1500, sagLbFt: 1500, shearLb: 1500, basis: "asd", source: `${SYN}: footing section` }],
}));
const product = (model: string, use: "roof_to_wall" | "strap" | "tie" | "hold_down", lb: number, count: number): ConnectorProduct => ({
  origin: "engineer", model, source: SYN, use: [use], basis: "asd", capacities: [{ direction: "up", lb, duration: 1.6 }], fasteners: [{ into: "each member", type: "8d x 1-1/2 in", count }], limits: { slopeDeg: 45 },
});
const library = { "RAFTER TIE": product("SYN-T400", "roof_to_wall", 400, 10), STRAP: product("SYN-S900", "strap", 900, 12), "SOLE TIE": product("SYN-P600", "tie", 600, 8), "HOLD-DOWN": product("SYN-HD45", "hold_down", 4500, 20) };
const values = (connections: readonly ConnectorConnection[]) => ok(connectorSettingValues({
  scope: { gravityTransfer: house.transfer, lateralSystem: ids.lateral, roofUplift: ids.uplift, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } }, library, connections,
}));
const component = (elementId: string, category: string, classId: string, y: number, v: Record<string, string>): Command =>
  ({ type: "create_element", elementId, levelId: "L2", kind: "component", category, classId, placement: { kind: "point", position: at(-4, y), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: v } as Command);

export function showcaseRoofUplift(): readonly Command[] {
  // The lateral system stands with the lower walls, as the kit places one.
  return [{ ...component(ids.lateral, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, 6, lateral()), levelId: "L1" } as Command, component(ids.uplift, ROOF_UPLIFT_CATEGORY, ROOF_UPLIFT_CLASS, 4, uplift()), component(ids.set, CONNECTOR_CATEGORY, CONNECTOR_CLASS, 2, values([]))];
}

/** The connections the uplift needs on the house as it now is, each chosen as the kit does it. */
export function showcaseRoofUpliftConnectors(m: ModelState): readonly Command[] {
  const el = m.elements[ids.set];
  const up = m.elements[ids.uplift];
  const read = up ? roofUpliftOf(m.elements, up) : null;
  if (!el || !read) throw new Error("S-620: no uplift set");
  const eaves = read.joints.filter((j) => j.kind === "member_end" && (j.to.id === south || j.to.id === north));
  const end = eaves[0]?.id.endsWith("/a") ? "a" as const : "b" as const;
  const chords = (up ? upliftChecksOf(m.elements, up)?.chords : null) ?? [], lower = new Set<string>(house.lowerWalls);
  const connections: ConnectorConnection[] = [
    { id: "UP1", at: { framing: house.roofFraming, members: [...new Set(eaves.map((j) => j.id.split("/")[1] ?? ""))], end }, product: "RAFTER TIE" },
    { id: "UP2", at: { uplift: ids.uplift, walls: [south, north], end: "top" }, product: "STRAP" },
    // The strap from the upper studs over the floor's rim to the lower ones.
    { id: "UP3", at: { uplift: ids.uplift, walls: [south, north], end: "base" }, product: "STRAP" },
    { id: "UP4", at: { uplift: ids.uplift, walls: [southBelow, northBelow], end: "base" }, product: "SOLE TIE", anchorage: { basis: "asd", up: 700, source: SYN } },
    // The ends of the first story's shear walls: overturning with the roof's uplift.
    { id: "HD1", at: { lateral: ids.lateral, chords: [...new Set(chords.filter((c) => lower.has(c.wallId) && c.worst.net > 0).map((c) => c.chord))] }, product: "HOLD-DOWN", anchorage: { basis: "asd", up: 4500, source: SYN } },
  ];
  const copied: ModelState = { ...m, elements: { ...m.elements, [ids.set]: { ...el, values: values(connections) } as typeof el } };
  return [{ type: "set_element_values", elementIds: [ids.set], values: values(connections.map((c) => {
    const signature = connectorOptions(copied.elements, copied.elements[ids.set] ?? el, c.id)?.find((o) => o.productId === c.product)?.signature;
    return { ...c, ...(signature ? { chosenFor: signature } : {}) };
  })) } as Command];
}

export function showcaseRoofUpliftSheet(): readonly Command[] {
  const sheetId = ROOF_UPLIFT_SHEET_S620;
  const show = { groupDisplay: { [GRAVITY_TRANSFER_GROUP]: "show" as const, [ROOF_UPLIFT_GROUP]: "show" as const } };
  const block = (itemId: string, x: number, y: number, template: string, subjectId: string, title: string, calc: string, textSize: number): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize, block: { template, subjectId, title, calc: { template: calc } } } as Command);
  return [
    { type: "create_group", groupId: ROOF_UPLIFT_GROUP, name: "S-620 Roof Uplift", description: "Synthetic wind uplift on S-611's house and the connectors checked for it; shown only on S-620.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: ROOF_UPLIFT_GROUP, ids: [ids.uplift, ids.lateral, ids.set] },
    {
      type: "create_view", viewId: ids.plan, name: "Uplift Down the Second Story Walls", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(27, 27) },
      props: { ...show, hiddenElementIds: [house.transfer, house.roofFraming, house.roof, ids.set, ids.lateral], discipline: "structure", level: "Level 2", scale: 24, detailLevel: "medium" },
    } as Command,
    { type: "create_sheet", sheetId, titleBlock: "iso_a0_mutinybim", number: "S-620", name: "ROOF UPLIFT LOAD PATH", discipline: "structure", group: "Structural", sortOrder: 367.999755859375 },
    { type: "place_viewport", viewportId: "vp-s620-plan", sheetId, viewId: ids.plan, center: { x: 228, y: 228 } },
    block("calc-s620-uplift", 454, 30, "Roof uplift load path", ids.uplift, "ROOF UPLIFT, RAFTERS TO FOOTINGS (SYNTHETIC)", ROOF_UPLIFT_SHEET_ID, 1.9),
    block("calc-s620-connectors", 454, 410, "Wood connector schedule and checks", ids.set, "CONNECTORS CHECKED FOR THE UPLIFT (SYNTHETIC)", CONNECTOR_SHEET_ID, 1.9),
    block("calc-s620-checks", 702, 30, "Roof uplift, checked to the ground", ids.uplift, "SHEAR WALLS, MEMBERS, FOOTINGS AND THE LOAD PATH (SYNTHETIC)", ROOF_UPLIFT_CHECKS_SHEET_ID, 1.7),
    {
      type: "create_text_note", itemId: "note-s620-basis", ownerId: sheetId, at: { x: 30, y: 448 }, width: 374, textSize: 2.5,
      paragraphs: [{ runs: [{ text: "HOW THE UPLIFT GETS DOWN", bold: true }] }, ...[
        "1. THE ENGINEER STATES THE UPLIFT ON THE ROOF, OR THE SITE AND A COEFFICIENT IT IS WORKED OUT FROM, AND THE DEAD LOAD THEY ALLOW AGAINST IT.",
        "2. IT GOES DOWN THE SAME MEMBERS, WALLS AND POSTS THE GRAVITY LOADS USE. A HEADER TAKES IT TO ITS JAMBS.",
        "3. A CROSS MARKS EACH STUD LINE THAT IS PULLED UP. LARGE CROSSES ARE JAMBS AND POSTS.",
        "4. THE SHEAR WALLS' OVERTURNING IN THE SAME WIND IS ADDED AT EACH HOLD-DOWN. EARTHQUAKE AND COMPONENT WIND ARE NEVER ADDED TO IT.", "5. THE LOAD PATH LISTS EVERY LINK, ROOF TO FOOTING, AND WHAT IS NOT RESOLVED.", "6. ON THE LONG WALLS THE PANELS CARRY THE UPLIFT WHILE THEY CARRY SHEAR (SDPWS 4.4). A BOTTOM PLATE HAS NO STRENGTH ACROSS ITS GRAIN: ITS PLATE WASHERS ARE CHECKED AS A DETAIL.",
        "7. THE LONG FOOTINGS' OWN BENDING IS OVER WHAT IS STATED FOR IT ON PURPOSE, TO SHOW A CHECK THAT FAILS.",
        "MADE-UP LOADS AND PRODUCTS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}

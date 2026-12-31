// SPDX-License-Identifier: Apache-2.0
import type { Command, Vec2 } from "@permitzip/bim-kernel";
import {
  CFS_DECK_SHEET_ID, CFS_FLOOR_CATEGORY, CFS_FLOOR_CLASS, CFS_ROOF_CATEGORY, CFS_ROOF_CLASS, CFS_SECTION_ID, CFS_TRUSS_CLASS, cfsDeckValues, parseCfsDesignation, planWoodTrussRun, STEEL_TRUSS_SCHEDULE, woodTrussLayout, woodTrussPartType,
  type CfsFloorSettingsInput, type CfsRoofSettingsInput, type WoodTrussData,
  CFS_OPTIONS_SHEET_ID, cfsSearchValues, type CfsKeptSearch,
} from "@permitzip/bim-pack-structural";

/**
 * S-634 to S-638, S-640 and S-656: floors and roofs framed in cold-formed steel, each member worked out from a native floor or roof.
 *
 * S-635 a 28 ft x 16 ft floor with a stair hole, over a girder on posts. S-636 an L-shaped floor turned 30 degrees, its
 * joists hung on a flush W10x33. S-637 a 6 in 12 gable on a ridge beam. S-638 a 6 in 12 hip, and a 3 in 12 shed with a
 * skylight. S-656 a floor with an angled edge and joists run past a wall, and two gables that cross on valley members. S-640 a
 * gable on rafter ties. S-634 the same gable on trusses a supplier designed. Checked to AISI S100-16 under the records S-631 makes. Every load, strength and product is invented. Far from
 * the campus, north of S-631.
 */

const IN = 25.4;
const FT = 304.8;
const LBF = 4.4482216152605;
const PSF = 47.88025898;
const X0 = 940_000;
const Y0 = 860_000;
const SYN = "Synthetic: stated by the engineer for this sheet";
type Place = (xIn: number, yIn: number) => Vec2;
const from = (dx: number, dy: number, turnDeg = 0): Place => {
  const [c, s] = [Math.cos((turnDeg * Math.PI) / 180), Math.sin((turnDeg * Math.PI) / 180)];
  return (x, y) => ({ x: Math.round((X0 + (dx + x * c - y * s) * IN) * 1000) / 1000, y: Math.round((Y0 + (dy + x * s + y * c) * IN) * 1000) / 1000 });
};
const RECT = from(0, 0);
const ELL = from(620, 0, 30);
const GABLE = from(0, 640);
const HIP = from(480, 640);
const SHED = from(960, 640);
const LEAN = from(1300, 0);
const CROSS = from(1300, 760);
const TIED = from(1900, 640);
const TRUSS = from(1900, 0);

export const STEEL_DECKS_GROUP = "group-s635-steel-decks";
export const STEEL_DECK_SHEETS = { rect: "sheet-s635-steel-floor", ell: "sheet-s636-steel-floor-l", gable: "sheet-s637-steel-gable", hip: "sheet-s638-steel-hip", cross: "sheet-s656-steel-valleys", tied: "sheet-s640-steel-ties", truss: "sheet-s634-steel-trusses" } as const;
export const STEEL_DECKS = {
  rect: { host: "s635-floor", set: "s635-steel-floor", supports: ["s635-w-west", "s635-w-east"] },
  ell: { host: "s636-floor", set: "s636-steel-floor", supports: ["s636-w-west", "s636-w-east", "s636-b1"] },
  gable: { host: "s637-roof", set: "s637-steel-roof", supports: ["s637-w-south", "s637-w-north"] },
  hip: { host: "s638-hip", set: "s638-steel-hip", supports: ["s638-w-south", "s638-w-north", "s638-w-west", "s638-w-east"] },
  shed: { host: "s638-shed", set: "s638-steel-shed", supports: ["s638-w-low", "s638-w-high"] },
  lean: { host: "s656-floor", set: "s656-steel-floor", supports: ["s656-w-west", "s656-w-east"] },
  cross: { host: "s656-roof", set: "s656-steel-roof", supports: ["s656-w-north", "s656-w-southwest", "s656-w-southeast", "s656-w-wing-west", "s656-w-wing-east"] },
  tied: { host: "s640-roof", set: "s640-steel-roof", supports: ["s640-w-south", "s640-w-north"] },
  truss: { host: "s634-roof", set: "s634-steel-roof", supports: ["s634-w-south", "s634-w-north"] },
} as const;
/** The placed trusses of S-634, 24 in apart, the first 1 in in from the gable's edge. */
export const STEEL_TRUSS_TYPE = "s634-t1";
export const STEEL_TRUSSES: readonly string[] = Array.from({ length: 11 }, (_, i) => `s634-truss-${String(i + 1).padStart(2, "0")}`);
/** The wing's roof, framed with the main one. */
export const STEEL_WING = "s656-wing-roof";
export const STEEL_DECK_VIEWS = {
  rect: ["view-s635-plan", "view-s635-section", "view-s635-3d"], ell: ["view-s636-plan", "view-s636-section", "view-s636-3d"],
  gable: ["view-s637-plan", "view-s637-section", "view-s637-3d"], hip: ["view-s638-plan-hip", "view-s638-plan-shed", "view-s638-section", "view-s638-3d"],
  cross: ["view-s656-plan-floor", "view-s656-plan-roof", "view-s656-3d"],
  tied: ["view-s640-plan", "view-s640-section", "view-s640-3d"],
  truss: ["view-s634-plan", "view-s634-section", "view-s634-3d", "view-s634-schedule"],
} as const;

/** The underside of a 10 in joist under a 3/4 in deck at Level 2, 12 ft up. */
const UNDER = 144 - 10.75;
const WALL = 96;
/** An 8 in rafter at 6 in 12 and a 10 in one at 3 in 12, measured plumb. */
const PLUMB_8 = 8 * Math.sqrt(1.25);
const PLUMB_10 = 10 * Math.sqrt(1 + 0.25 ** 2);
/** The shed roof's underside at its low edge, 12 in outside the wall. */
const SHED_BASE = WALL + PLUMB_10 - 3;
/** Half a 5.5 in wall, along the joists, where it follows an edge that leans 4 in 12. */
const LEAN_HALF = 2.75 * Math.hypot(1, 4 / 12);

type Design = NonNullable<CfsFloorSettingsInput["design"]>;
const strength = (availableLb: number, upliftLb: number) => ({ availableLb, upliftLb, source: SYN });
/** The tail joists at the stair hang on a product instead, within what its document covers: 54 mil steel, its screws and their edges. */
const HANGER: NonNullable<Design["connections"]>["tail_header"] = {
  product: {
    kind: "hanger", name: "Synthetic face-mount hanger H-10", document: "Synthetic load table 1, row H-10", evidence: "published", method: "ASD", strengths: { downLb: 1500, upLb: 500 },
    limits: { substrate: "steel", memberMils: 54, memberFuKsi: 65, supportMils: 54, supportFuKsi: 65, memberScrews: { size: "No. 10", count: 8 }, supportScrews: { size: "No. 10", count: 8 }, edgeIn: 0.5, gapIn: 0.125, installation: "Every hole filled" },
  },
  installed: { substrate: "steel", supportMils: 54, supportFuKsi: 65, memberScrews: { size: "No. 10", count: 8 }, supportScrews: { size: "No. 10", count: 8 }, edgeIn: 0.75, gapIn: 0.0625, source: SYN },
};
const SCREW = { size: "No. 10-16 x 3/4", source: SYN } as const;
const screws = (n: number) => ({ ...SCREW, perPlace: n });
const elsewhere = (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, SYN]));
const FLOOR: Design = {
  method: "ASD", combination: "D + L", loadSource: SYN, fyKsi: 50, fuKsi: 65, materialSource: "Synthetic: Grade 50 steel as stated", steadyPsf: 12, patternPsf: 40,
  service: { steadyPsf: 0, patternPsf: 40, spanOver: 360, source: SYN }, bracing: { topIn: "held", bottomIn: 84, source: SYN }, carrierBracing: { topIn: 16, bottomIn: 16, source: SYN },
  connections: { joist_beam: strength(1800, 600), tail_header: strength(1500, 500), header_trimmer: strength(2500, 800), girder_seat: strength(9000, 3000), post_ends: strength(12_000, 3000) },
  separately: elsewhere(["edges", "supports", "diaphragm", "built_up", "other_loads", "vibration"]),
  pairTies: { spacingIn: 6, gaugeIn: 6, tensionLb: 450, source: SYN },
};
const ROOF: Design = {
  method: "ASD", combination: "D + S", loadSource: SYN, fyKsi: 50, fuKsi: 65, materialSource: "Synthetic: Grade 50 steel as stated", steadyPsf: 12, patternPsf: 20,
  service: { steadyPsf: 0, patternPsf: 20, spanOver: 240, source: SYN }, uplift: { netPsf: 12, combination: "0.6D + 0.6W", source: SYN },
  bracing: { topIn: "held", bottomIn: 56, freeEndHeld: true, source: SYN }, carrierBracing: { topIn: 24, bottomIn: 24, freeEndHeld: true, source: SYN },
  connections: {
    rafter_wall: strength(1500, 700), rafter_ridge: strength(1200, 600), rafter_hip: strength(900, 450), hip_wall: strength(2500, 1000), hip_ridge: strength(2500, 1000), girder_seat: strength(9000, 3000), post_ends: strength(12_000, 3000),
    tail_header: strength(1200, 600), header_trimmer: strength(1800, 800),
  },
  separately: elsewhere(["edges", "supports", "diaphragm", "built_up", "uplift", "other_loads"]),
};
/** Snow on one side of the gable, and a drift in that case that falls to nothing 8 ft from the west end. */
const SNOW: Partial<Design> = {
  cases: [{ id: "UNB", label: "unbalanced snow", planes: { f0: { steadyPsf: 12, patternPsf: 30, service: { patternPsf: 30 } }, f1: { steadyPsf: 12, patternPsf: 6, service: { patternPsf: 6 } } }, source: SYN }],
  placed: [{ id: "DRIFT", area: [GABLE(0, -12), GABLE(96, -12), GABLE(96, 300), GABLE(0, 300)], pattern: 15, service: { pattern: 15 }, taper: { from: GABLE(0, 0), to: GABLE(96, 0) }, cases: ["UNB"], source: SYN }],
};
/** The strap rows' force at each joist, and where a row of ten joists leaves the floor. */
const HOLDS: NonNullable<NonNullable<Design["bracing"]>["holds"]> = { strengthLb: 900, connectionLb: 500, membersPerAnchor: 10, anchorLb: 1500, source: SYN };
/** A piece of stud fastened to each girder web where it bears and under each joist, thick enough for S100 F5.1. */
const STIFFENER: NonNullable<Design["stiffeners"]>[string] = { designation: "350S162-97", fyKsi: 50, lengthIn: 9.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, fitted: true, source: SYN };
const STRAP = { widthIn: 1.5, mils: 43 } as const;
const posts = (atIn: readonly number[]) => atIn.map((v) => v * IN);

/** An invented joist whose invented table is right for its size, so the schedule says the two were compared. Checked by nobody. */
const JOIST: NonNullable<CfsFloorSettingsInput["products"]>[number] = {
  designation: "1000S162-54", maker: "Sample Steel Co. (synthetic)", productId: "J10-54", fyKsi: 50, fuKsi: 65, source: "Synthetic table 1", status: "unverified", selected: true,
  published: { areaIn2: 0.783, ixIn4: 9.95, sxIn3: 1.99, iyIn4: 0.204, jIn4: 0.000836, cwIn6: 4.2, edition: "S100-16", source: "Synthetic table 1" },
};
/** A Z girt nothing on the sheet uses: its shape's properties only. */
const GIRT: Readonly<Record<string, string | number>> = { kind: "z", webIn: 8, flangeIn: 2.5, lipIn: 0.9, lipAngleDeg: 50, thicknessIn: 0.0713, radiusIn: 0.107, source: "Synthetic sizes" };

export const STEEL_DECK_SETTINGS: { readonly [K in keyof typeof STEEL_DECKS]: CfsFloorSettingsInput | CfsRoofSettingsInput } = {
  rect: { kind: "floor", hostId: STEEL_DECKS.rect.host,
    fasteners: { joints: { joist_beam: screws(8), tail_header: screws(8), header_trimmer: screws(12), girder_seat: screws(12), post_ends: screws(8) }, pairs: SCREW, bridging: screws(2), wastePercent: 5 },
    design: { ...FLOOR, bracing: { topIn: "held", bottomIn: 84, source: SYN, holds: HOLDS }, stiffeners: { "G1-1": STIFFENER, "G1-2": STIFFENER, "G1-3": STIFFENER }, connections: { ...FLOOR.connections, tail_header: HANGER }, vibration: { deflection: { pointLb: 225, mostIn: 0.1 }, source: SYN } }, layout: {
    joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: [...STEEL_DECKS.rect.supports], headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true, bridging: { ...STRAP, rowsMm: [84 * IN, 252 * IN] }, coating: "G60",
    punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10, bearingClearIn: 24 },
    girders: [{ id: "G1", ...RECT(168, 96), size: "1000S250-97", plies: 2, postsMm: posts([2, 64, 128, 190]), post: "600S200-68", postPlies: 2, postBaseMm: 0 }],
  } },
  ell: { kind: "floor", hostId: STEEL_DECKS.ell.host, design: { ...FLOOR, directStrength: {} }, products: [JOIST], layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 30, supports: [...STEEL_DECKS.ell.supports], bridging: { ...STRAP, rowsMm: [73 * IN, 218 * IN] }, coating: "G60" } },
  gable: { kind: "roof", hostId: STEEL_DECKS.gable.host, design: { ...ROOF, ...SNOW }, layout: {
    rafter: "800S162-54", spacingMm: 24 * IN, supports: [...STEEL_DECKS.gable.supports], blockingAtSupports: true, bridging: { ...STRAP, rowsMm: [61 * IN, 108 * IN] }, coating: "G60",
    ridge: { size: "1200S250-97", plies: 2, postsMm: posts([2.75, 120, 240, 357.25]), post: "600S250-97", postPlies: 2, postBaseMm: 0 },
  } },
  hip: { kind: "roof", hostId: STEEL_DECKS.hip.host, design: ROOF, layout: {
    rafter: "800S162-54", spacingMm: 24 * IN, supports: [...STEEL_DECKS.hip.supports], bridging: { ...STRAP, rowsMm: [61 * IN, 108 * IN] }, hip: { size: "800S250-97", plies: 2 }, coating: "G60",
    ridge: { size: "1200S250-97", plies: 2, postsMm: posts([2, 70]), post: "600S250-97", postPlies: 2, postBaseMm: 0 },
  } },
  shed: { kind: "roof", hostId: STEEL_DECKS.shed.host, design: ROOF, layout: { rafter: "1000S162-54", spacingMm: 16 * IN, supports: [...STEEL_DECKS.shed.supports], headerPlies: 2, trimmerPlies: 2, bridging: { ...STRAP, rowsMm: [58 * IN, 105 * IN] }, coating: "G60" } },
  lean: { kind: "floor", hostId: STEEL_DECKS.lean.host, design: { ...FLOOR, bracing: { topIn: "held", bottomIn: 84, freeEndHeld: true, source: SYN } }, layout: {
    joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: [...STEEL_DECKS.lean.supports], cantilevers: { [STEEL_DECKS.lean.supports[0]]: 48 * IN }, bridging: { ...STRAP, rowsMm: [96 * IN] }, coating: "G60",
  } },
  tied: { kind: "roof", hostId: STEEL_DECKS.tied.host, design: { ...ROOF, connections: { ...ROOF.connections, tie_rafter: strength(1500, 700) }, separately: { ...ROOF.separately, ties: SYN } }, layout: {
    rafter: "800S162-54", spacingMm: 24 * IN, supports: [...STEEL_DECKS.tied.supports], bridging: { ...STRAP, rowsMm: [54 * IN, 96 * IN] }, ties: { size: "800S162-54", netAreaIn2: 0.5 }, ridge: { size: "1000S162-54", plies: 1 }, coating: "G60",
  } },
  truss: { kind: "roof", hostId: STEEL_DECKS.truss.host, trusses: {
    parts: STEEL_TRUSSES, supports: [...STEEL_DECKS.truss.supports], loads: { topSnowPsf: 25, topDeadPsf: 10, bottomDeadPsf: 5, source: SYN }, seat: { downLb: 1500, upliftLb: 700, source: SYN },
    separately: elsewhere(["truss_bracing", "supports", "diaphragm", "other_loads"]),
  } },
  cross: { kind: "roof", hostId: STEEL_DECKS.cross.host, design: { ...ROOF, connections: { ...ROOF.connections, rafter_valley: strength(900, 450), valley_wall: strength(4000, 1500), valley_ridge: strength(4000, 1500), ridge_ridge: strength(6000, 2000), post_ends: strength(12_000, 4000) } }, layout: {
    rafter: "800S162-54", spacingMm: 16 * IN, supports: [...STEEL_DECKS.cross.supports], joined: [STEEL_WING], valley: { kind: "rafters", size: "800S250-97", plies: 2 }, coating: "G60",
    ridge: { size: "1200S250-118", plies: 2, postsMm: posts([2.75, 132, 264, 370, 477.25]), postsBy: { RB2: posts([2.75]) }, post: "600S250-97", postPlies: 2, postBaseMm: 0 },
  } },
};

/** What a person says holds for the other framing compared as well as for this one, by name: what braces it and what is settled elsewhere for every choice, and its connections for the steel they were stated for. Nobody has confirmed that the 43 mil sections can be had in 50 ksi steel. */
const holdsFor = (d: { readonly separately?: object; readonly connections?: object }, sections: Readonly<Record<string, { readonly leastMils: number }>>, more: readonly string[] = []) => ({
  evidence: [
    { of: ["bracing", "carrier_bracing", "pair_ties", ...more, ...Object.keys(d.separately ?? {}).map((k) => `separately.${k}`)], for: "listed" as const, why: "Synthetic: worked out for every size and spacing listed" },
    { of: Object.keys(d.connections ?? {}), for: sections, why: "Synthetic: the same screws, in steel no thinner" },
  ],
});
/**
 * The choices compared for two of the sets, and what each had first. Both have had a lighter one put on them with
 * structural.applySteelFraming; the schedules compare the choices again from the model each time.
 */
export const STEEL_DECK_CHOICES: { readonly [K in keyof typeof STEEL_DECKS]?: CfsKeptSearch } = {
  rect: { search: { joists: ["1000S162-43", "1000S162-54", "1000S162-68"], spacingsMm: [12 * IN, 16 * IN, 24 * IN], carries: holdsFor(FLOOR, { joist: { leastMils: 54 }, rim: { leastMils: 54 } }, ["stiffeners"]) }, first: { joist: "1000S162-68", rim: "1000T200-68", spacingMm: 16 * IN } },
  gable: { search: { rafters: ["800S162-43", "800S162-54", "800S162-68"], spacingsMm: [16 * IN, 24 * IN], ridge: { sizes: ["1200S250-97", "1200S250-68"] }, carries: holdsFor(ROOF, { rafter: { leastMils: 54 }, ridge: { leastMils: 68 } }) }, first: { rafter: "800S162-68", spacingMm: 24 * IN, ridge: "1200S250-97" } },
};

/** A fink truss of C-sections, as its shop drawing gives it. Its loads and reactions are the invented supplier's. */
function steelTruss(): WoodTrussData {
  const [CHORD, WEB] = ["350S162-54", "350S137-43"];
  const layout = woodTrussLayout({ configuration: "fink", spanMm: 240 * IN, slope: 0.5, heelMm: PLUMB_8 * IN, overhangLeftMm: 12 * IN, overhangRightMm: 12 * IN, bottomChordDepthMm: 3.5 * IN });
  if ("problem" in layout) throw new Error(`S-634: ${layout.problem}`);
  const stock = (size: string) => {
    const read = parseCfsDesignation(size);
    if (!read.ok) throw new Error(`S-634: ${read.reason}`);
    const s = read.shape;
    return { size: s.designation, depthMm: s.webIn * IN, thicknessMm: s.flangeIn * IN, steel: { flangeMm: s.flangeIn * IN, thicknessMm: s.thicknessIn * IN, lipMm: s.lipIn * IN } };
  };
  return {
    schema: 1, mark: "ST1", material: "steel", configuration: "fink", spanMm: 240 * IN, pitch: "6/12", slope: 0.5, heelMm: PLUMB_8 * IN, points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, ...stock(CHORD) })), webs: layout.webs.map((w) => ({ ...w, ...stock(WEB) })),
    plies: 1, plyThicknessMm: stock(CHORD).thicknessMm, plates: [],
    bearings: [0, 234.5].map((x, i) => ({ id: `BRG${i + 1}`, fromMm: x * IN, widthMm: 5.5 * IN, elevationMm: 0, downN: 960 * LBF, upliftN: 340 * LBF })),
    designLoads: { topSnowPa: 25 * PSF, topDeadPa: 12 * PSF, bottomDeadPa: 5 * PSF }, supplier: { name: "Sample Steel Truss Co.", job: "S-634", drawing: "ST1 rev A" }, source: SYN, spacingMm: 24 * IN,
  };
}

/** The floors, roofs, supports and framing sets. Run after S-631, whose AISI records the checks read. */
export function showcaseSteelDecks(): readonly Command[] {
  const wall = (elementId: string, p: Place, [x0, y0, x1, y1]: readonly [number, number, number, number], heightIn: number): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: p(x0, y0), end: p(x1, y1) }, size: { thicknessMm: 5.5 * IN, heightMm: heightIn * IN },
  });
  const floor = (elementId: string, outline: Vec2[], mark: string, holes: Vec2[][] = []): Command => ({
    type: "create_element", elementId, levelId: "L2", kind: "slab", placement: { kind: "area", outline, ...(holes.length ? { holes } : {}) }, size: { thicknessMm: 0.75 * IN }, values: { mark },
  } as Command);
  const roof = (elementId: string, outline: Vec2[], form: "gable" | "hip" | "shed", rise: number, baseIn: number, mark: string, holes: Vec2[][] = [], directionDeg = 90): Command => ({
    type: "create_element", elementId, kind: "architecture.roof", levelId: "L1", placement: { kind: "area", outline, ...(holes.length ? { holes } : {}) }, size: { thicknessMm: IN },
    values: { "architecture.roof_form": form, "architecture.slope_rise": rise, ...(form === "hip" ? {} : { "architecture.slope_direction_deg": directionDeg }), "architecture.base_offset_mm": Math.round(baseIn * IN * 1000) / 1000, mark },
  } as Command);
  const set = (key: keyof typeof STEEL_DECKS, position: Vec2): Command => {
    const input = STEEL_DECK_SETTINGS[key];
    const out = cfsDeckValues(input);
    if ("refused" in out) throw new Error(`${STEEL_DECKS[key].set}: ${out.refused}`);
    const kept = cfsSearchValues(STEEL_DECK_CHOICES[key] ?? null);
    if ("refused" in kept) throw new Error(`${STEEL_DECKS[key].set}: ${kept.refused}`);
    const isFloor = input.kind === "floor";
    return {
      type: "create_element", elementId: STEEL_DECKS[key].set, levelId: isFloor ? "L2" : "L1", kind: "component", category: isFloor ? CFS_FLOOR_CATEGORY : CFS_ROOF_CATEGORY, classId: isFloor ? CFS_FLOOR_CLASS : CFS_ROOF_CLASS,
      placement: { kind: "point", position, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries({ ...out.values, ...kept.values }).filter(([, v]) => v !== null)),
    } as Command;
  };
  const four = (p: Place, x0: number, y0: number, x1: number, y1: number) => [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)];
  const [rw, re] = STEEL_DECKS.rect.supports;
  const [lw, le, b1] = STEEL_DECKS.ell.supports;
  const [gs, gn] = STEEL_DECKS.gable.supports;
  const [hs, hn, hw, he] = STEEL_DECKS.hip.supports;
  const [sl, sh] = STEEL_DECKS.shed.supports;
  const [fw, fe] = STEEL_DECKS.lean.supports;
  const [ts, tn] = STEEL_DECKS.tied.supports;
  const [us, un] = STEEL_DECKS.truss.supports;
  const made = woodTrussPartType(steelTruss());
  if (!made.ok) throw new Error(`S-634: ${made.problems.join(" ")}`);
  const [cn, csw, cse, cww, cwe] = STEEL_DECKS.cross.supports;
  return [
    wall(rw, RECT, [2.75, 0, 2.75, 192], UNDER), wall(re, RECT, [333.25, 0, 333.25, 192], UNDER),
    floor(STEEL_DECKS.rect.host, four(RECT, 0, 0, 336, 192), "S635 DECK", [four(RECT, 200, 64, 284, 104)]),
    set("rect", RECT(168, 96)),
    wall(lw, ELL, [2.75, 0, 2.75, 216], UNDER), wall(le, ELL, [285.25, 0, 285.25, 120], UNDER),
    { type: "create_element", elementId: b1, levelId: "L2", kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: ELL(146, 0), end: ELL(146, 216) }, baseOffsetMm: -0.75 * IN, values: { "struct.section": "W10X33", mark: "S636-B1" } } as Command,
    floor(STEEL_DECKS.ell.host, [ELL(0, 0), ELL(288, 0), ELL(288, 120), ELL(150, 120), ELL(150, 216), ELL(0, 216)], "S636 DECK"),
    set("ell", ELL(80, 60)),
    wall(gs, GABLE, [0, 2.75, 360, 2.75], WALL), wall(gn, GABLE, [0, 285.25, 360, 285.25], WALL),
    roof(STEEL_DECKS.gable.host, four(GABLE, 0, -12, 360, 300), "gable", 0.5, WALL + PLUMB_8 - 6, "S637 ROOF"),
    set("gable", GABLE(180, 144)),
    wall(hs, HIP, [0, 2.75, 360, 2.75], WALL), wall(hn, HIP, [0, 285.25, 360, 285.25], WALL), wall(hw, HIP, [2.75, 0, 2.75, 288], WALL), wall(he, HIP, [357.25, 0, 357.25, 288], WALL),
    roof(STEEL_DECKS.hip.host, four(HIP, -12, -12, 372, 300), "hip", 0.5, WALL + PLUMB_8 - 6, "S638 HIP ROOF"),
    set("hip", HIP(180, 144)),
    wall(sl, SHED, [0, 2.75, 192, 2.75], WALL), wall(sh, SHED, [0, 141.25, 192, 141.25], SHED_BASE + 0.25 * 150.5 - PLUMB_10),
    roof(STEEL_DECKS.shed.host, four(SHED, 0, -12, 192, 144), "shed", 0.25, SHED_BASE, "S638 SHED ROOF", [four(SHED, 64, 48, 96, 96)]),
    set("shed", SHED(96, 66)),
    wall(fw, LEAN, [26.75, 0, 26.75, 144], UNDER), wall(fe, LEAN, [204 - LEAN_HALF, 0, 156 - LEAN_HALF, 144], UNDER),
    floor(STEEL_DECKS.lean.host, [LEAN(0, 0), LEAN(204, 0), LEAN(156, 144), LEAN(0, 144)], "S656 DECK"),
    set("lean", LEAN(90, 72)),
    wall(cn, CROSS, [0, 285.25, 480, 285.25], WALL), wall(csw, CROSS, [0, 2.75, 125.5, 2.75], WALL), wall(cse, CROSS, [402.5, 2.75, 480, 2.75], WALL),
    wall(cww, CROSS, [122.75, -120, 122.75, 0], WALL), wall(cwe, CROSS, [405.25, -120, 405.25, 0], WALL),
    roof(STEEL_DECKS.cross.host, four(CROSS, 0, -12, 480, 300), "gable", 0.5, WALL + PLUMB_8 - 6, "S656 MAIN ROOF"),
    roof(STEEL_WING, four(CROSS, 108, -120, 420, 144), "gable", 0.5, WALL + PLUMB_8 - 6, "S656 WING ROOF", [], 0),
    set("cross", CROSS(240, 144)),
    wall(ts, TIED, [0, 2.75, 240, 2.75], WALL), wall(tn, TIED, [0, 237.25, 240, 237.25], WALL),
    roof(STEEL_DECKS.tied.host, four(TIED, 0, -12, 240, 252), "gable", 0.5, WALL + PLUMB_8 - 6, "S640 ROOF"),
    set("tied", TIED(120, 120)),
    wall(us, TRUSS, [0, 2.75, 242, 2.75], WALL), wall(un, TRUSS, [0, 237.25, 242, 237.25], WALL),
    roof(STEEL_DECKS.truss.host, four(TRUSS, 0, -12, 242, 252), "gable", 0.5, WALL + PLUMB_8 - 6, "S634 ROOF"),
    { type: "save_part_types", label: "S-634 steel truss", types: [{ typeId: STEEL_TRUSS_TYPE, definition: made.definition }] },
    ...planWoodTrussRun({ typeId: STEEL_TRUSS_TYPE, ids: STEEL_TRUSSES, levelId: "L1", at: TRUSS(1, 0), spanDeg: 90, spacingMm: 24 * IN, toward: "right", heightMm: WALL * IN, classId: CFS_TRUSS_CLASS }),
    set("truss", TRUSS(120, 120)),
  ];
}

/** Plans, sections, 3D views, schedules and notes. */
export function showcaseSteelDeckSheets(): readonly Command[] {
  const show = { groupDisplay: { [STEEL_DECKS_GROUP]: "show" as const } };
  const every: string[] = [STEEL_WING, ...STEEL_TRUSSES, ...Object.values(STEEL_DECKS).flatMap((d) => [d.host, d.set, ...d.supports])];
  const crop = (points: readonly Vec2[]) => ({ min: { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)) }, max: { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)) } });
  const plan = (viewId: string, name: string, level: string, points: readonly Vec2[], scale: number): Command => ({ type: "create_view", viewId, name, viewType: "floor_plan", crop: crop(points), props: { ...show, discipline: "structure", level, scale, detailLevel: "fine" } } as Command);
  // Each section starts at the top of its plan, so its mark is clear of the view title below.
  // The deck itself is hidden in the sections and 3D views, so the steel under it shows.
  const section = (viewId: string, name: string, planId: string, [start, end]: readonly [Vec2, Vec2], topFt: number, depthFt: number, scale: number, hidden: readonly string[]): Command => ({
    type: "create_view", viewId, name, viewType: "section", crop: { min: { x: 0, y: -FT }, max: { x: Math.hypot(end.x - start.x, end.y - start.y), y: topFt * FT } },
    props: { ...show, discipline: "structure", scale, detailLevel: "fine", hiddenElementIds: [...hidden], section: { start, end, depthMm: depthFt * FT, direction: -1, referencingViewId: planId } },
  } as Command);
  const threeD = (viewId: string, name: string, points: readonly Vec2[], center: Vec2, half: readonly [number, number, number], z: number, scale: number, hidden: readonly string[], rotationDeg = 0): readonly Command[] => [
    { type: "create_view", viewId, name, viewType: "three_d", crop: crop(points), props: { ...show, discipline: "structure", scale, hiddenElementIds: [...hidden] } } as Command,
    { type: "set_3d_crop_box", viewId, box: { center: { ...center, z: z * FT }, halfSize: { x: half[0] * FT, y: half[1] * FT, z: half[2] * FT }, rotationDeg } } as Command,
  ];
  const sheet = (sheetId: string, number: string, name: string, sortOrder: number): Command => ({ type: "create_sheet", sheetId, number, name, discipline: "structure", group: "Structural", sortOrder } as Command);
  const put = (sheetId: string, viewId: string, x: number, y: number): Command => ({ type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId, viewId, center: { x, y } });
  const schedule = (sheetId: string, subjectId: string, title: string, x: number, y: number): Command => ({ type: "add_field_block", itemId: `calc-${subjectId}`, sheetId, at: { x, y }, textSize: 1.4, block: { template: "Steel floor or roof framing schedule and checks", subjectId, title, calc: { template: CFS_DECK_SHEET_ID } } } as Command);
  const choices = (sheetId: string, subjectId: string, title: string, x: number, y: number): Command => ({ type: "add_field_block", itemId: `calc-choices-${subjectId}`, sheetId, at: { x, y }, textSize: 1.4, block: { template: "Steel framing choices compared", subjectId, title, calc: { template: CFS_OPTIONS_SHEET_ID } } } as Command);
  const note = (sheetId: string, itemId: string, at: Vec2, width: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId: sheetId, at, width, textSize: 2.1, paragraphs: [{ runs: [{ text: title, bold: true }] }, ...[...lines, "SYNTHETIC LOADS AND STRENGTHS. NOT FOR CONSTRUCTION."].map((text) => ({ runs: [{ text }] }))],
  } as Command);
  const four = (p: Place, x0: number, y0: number, x1: number, y1: number) => [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)];
  const [r0, r1, r2] = STEEL_DECK_VIEWS.rect;
  const [l0, l1, l2] = STEEL_DECK_VIEWS.ell;
  const [g0, g1, g2] = STEEL_DECK_VIEWS.gable;
  const [h0, h1, h2, h3] = STEEL_DECK_VIEWS.hip;
  const [x0, x1, x2] = STEEL_DECK_VIEWS.cross;
  const [t0, t1, t2] = STEEL_DECK_VIEWS.tied;
  const [u0, u1, u2, u3] = STEEL_DECK_VIEWS.truss;
  // Pounds, as truss drawings print them.
  const trussColumns = STEEL_TRUSS_SCHEDULE.columns.map((c) => (c.kind === "field" && /truss_(reaction|uplift)/.test(c.path) ? { ...c, unit: "lbf" as const, precision: { kind: "decimals" as const, digits: 0 } } : c));
  const S = STEEL_DECK_SHEETS;
  const ellBox = [ELL(-24, -24), ELL(312, -24), ELL(312, 144), ELL(174, 240), ELL(-24, 240)];
  return [
    { type: "create_group", groupId: STEEL_DECKS_GROUP, name: "S-634 to S-638, S-640, S-656 Steel Floors and Roofs", description: "Synthetic floors and roofs framed in cold-formed steel, their walls and a beam; shown only on S-634 to S-640.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: STEEL_DECKS_GROUP, ids: every },

    plan(r0, "Steel Floor Framing Plan", "Level 2", four(RECT, -24, -24, 360, 216), 48),
    section(r1, "Steel Floor, Section across the Joists", r0, [RECT(232, 210), RECT(232, -18)], 14, 6, 32, [STEEL_DECKS.rect.host]),
    ...threeD(r2, "Steel Floor Framing, 3D", four(RECT, -24, -24, 360, 216), RECT(168, 96), [15.5, 9.5, 7.2], 6.5, 48, [STEEL_DECKS.rect.host]),
    sheet(S.rect, "S-635", "STEEL FLOOR FRAMING", 367.999997), put(S.rect, r0, 150, 110), put(S.rect, r1, 150, 320), put(S.rect, r2, 610, 300),
    schedule(S.rect, STEEL_DECKS.rect.set, "STEEL FLOOR FRAMING SCHEDULE AND CHECKS (SYNTHETIC)", 312, 24),
    choices(S.rect, STEEL_DECKS.rect.set, "LIGHTER JOISTS, COMPARED (SYNTHETIC)", 560, 420),
    note(S.rect, "note-s635-basis", { x: 560, y: 24 }, 200, "STEEL FLOOR FRAMING WORKED OUT FROM THE FLOOR", [
      "1. THE ENGINEER STATES THE JOIST, RIM TRACK, SPACING, DIRECTION, SUPPORTS, GIRDER AND BRACING ROWS. JOISTS, TRACK, HEADERS, TRIMMERS, TAILS, GIRDER AND POSTS FOLLOW THE FLOOR, ITS HOLE AND ITS WALLS, AND CHANGE WITH THEM.",
      "2. EACH MEMBER IS DRAWN AS ITS OWN WEB, FLANGES AND LIPS. PAIRS STAND BACK TO BACK.",
      "3. JOISTS, TAILS, HEADERS, TRIMMERS, GIRDER AND POSTS ARE CHECKED BY AISI S100-16 FOR THE WORST ARRANGEMENT OF THE LIVE LOAD ON THE SPANS. LOADS PASS FROM TAILS TO HEADERS TO TRIMMERS, AND FROM JOISTS TO GIRDER TO POSTS.",
      "4. A CONNECTION PASSES ONLY AGAINST A STRENGTH STATED FOR IT WITH ITS SOURCE. NONE IS ASSUMED. THE TAIL JOISTS HANG ON A PRODUCT, WHOSE STRENGTH COUNTS ONLY ON THE STEEL, SCREWS AND EDGES ITS DOCUMENT COVERS.",
      "5. THE SCREWS BETWEEN THE HALVES OF A PAIR ARE CHECKED FROM THEIR STATED STRENGTH, AND EACH JOIST FOR ITS MOVEMENT UNDER 225 LB AGAINST A STATED LIMIT.",
      "6. EACH ROW OF STRAPS BRACES THE JOISTS ONLY BECAUSE ITS STRENGTH, ITS SCREWS AND WHERE THE ROW IS ANCHORED ARE STATED. EACH IS CHECKED AGAINST THE FORCE THE LOADS PUT IN IT.",
      "7. THE GIRDER'S WEBS ARE CHECKED WHERE THEY BEAR AND UNDER EACH JOIST, WITH A PIECE OF STUD FASTENED TO THE WEB AT EACH. THE STIFFENERS ARE LISTED AND NOT DRAWN.",
      "8. TRACK BENDING, THE DECK AND DIAPHRAGM, TWIST OF SINGLE MEMBERS AND WHAT STANDS UNDER THE WALLS ARE NOT WORKED OUT HERE. THE SCHEDULE SAYS WHERE EACH IS SETTLED.",
    ]),

    plan(l0, "Steel Floor Framing Plan, L-Shaped", "Level 2", ellBox, 64),
    section(l1, "Steel Floor, Section at the Flush Beam", l0, [ELL(306, 60), ELL(-18, 60)], 14, 3, 48, [STEEL_DECKS.ell.host]),
    ...threeD(l2, "Steel Floor Framing on a Flush Beam, 3D", ellBox, ELL(144, 108), [14, 10.5, 7.2], 6.5, 48, [STEEL_DECKS.ell.host], 30),
    sheet(S.ell, "S-636", "STEEL FLOOR FRAMING ON A FLUSH BEAM", 367.9999975), put(S.ell, l0, 150, 130), put(S.ell, l1, 150, 340), put(S.ell, l2, 610, 300),
    schedule(S.ell, STEEL_DECKS.ell.set, "L-SHAPED STEEL FLOOR SCHEDULE AND CHECKS (SYNTHETIC)", 290, 24),
    { type: "add_field_block", itemId: "calc-s636-girt", sheetId: S.ell, at: { x: 290, y: 320 }, textSize: 1.4, block: { template: "Properties of a bent steel section", title: "PROPERTIES OF A Z GIRT (SYNTHETIC, NOT IN THIS FLOOR)", calc: { template: CFS_SECTION_ID, options: { ...GIRT } } } } as Command,
    note(S.ell, "note-s636-basis", { x: 560, y: 24 }, 200, "JOISTS HUNG ON A FLUSH BEAM", [
      "1. THE FLOOR IS L-SHAPED AND TURNED 30 DEGREES. EVERY EDGE IS SQUARE OR PARALLEL TO THE JOISTS. S-656 SHOWS AN EDGE AT ANOTHER ANGLE.",
      "2. BEAM S636-B1'S TOP IS AT THE JOISTS' TOPS, SO THEY STOP AT ITS FLANGE AND HANG IN A CONNECTION. A BEAM WHOSE TOP IS AT THEIR UNDERSIDES CARRIES THEM ON A SEAT. AT ANY OTHER HEIGHT IT CARRIES NOTHING, AND THE JOISTS OVER IT ARE REPORTED.",
      "3. THE JOIST TO BEAM CONNECTION IS CHECKED ONLY AGAINST THE STRENGTH STATED FOR IT. THE CLIP, ITS WELD OR SCREWS AND THE COPED FLANGE ARE THE ENGINEER'S.",
      "4. THE SCHEDULE GIVES THE LOAD BROUGHT TO THE BEAM. THE BEAM IS NOT DESIGNED HERE, AND ITS COLUMNS ARE NOT SHOWN.",
      "5. THE JOISTS ARE CHECKED BY THE DIRECT STRENGTH METHOD OF AISI S100-16 (F3.2, L2). S-635 USES THE EFFECTIVE WIDTH METHOD. LOCAL BUCKLING STRESSES COME FROM A TABLE WORKED OUT BEFOREHAND FOR THIS SECTION.",
      "6. THE JOIST IS AN INVENTED PRODUCT. ITS PRINTED PROPERTIES ARE COMPARED WITH WHAT ITS SIZES GIVE, AND NONE OF THEM ENTERS A CHECK. AGREEING DOES NOT VERIFY IT, SO THE SCHEDULE LEAVES IT OPEN.",
      "7. THE Z GIRT'S PROPERTIES COME FROM ITS SIZES, WITH ROUND BENDS. NOTHING HERE CHECKS ITS STRENGTH.",
    ]),

    plan(g0, "Steel Roof Framing Plan, Gable", "Level 1", four(GABLE, -24, -36, 384, 324), 64),
    section(g1, "Steel Gable Roof, Section at the Ridge", g0, [GABLE(184, 318), GABLE(184, -30)], 16, 6, 48, [STEEL_DECKS.gable.host]),
    ...threeD(g2, "Steel Gable Roof Framing, 3D", four(GABLE, -24, -36, 384, 324), GABLE(180, 144), [16.5, 14.5, 8.5], 7.8, 64, [STEEL_DECKS.gable.host]),
    sheet(S.gable, "S-637", "STEEL ROOF FRAMING, GABLE", 367.999998), put(S.gable, g0, 150, 120), put(S.gable, g1, 150, 330), put(S.gable, g2, 610, 300),
    schedule(S.gable, STEEL_DECKS.gable.set, "GABLE ROOF STEEL FRAMING SCHEDULE AND CHECKS (SYNTHETIC)", 290, 24),
    choices(S.gable, STEEL_DECKS.gable.set, "LIGHTER RAFTERS AND RIDGE, COMPARED (SYNTHETIC)", 560, 420),
    note(S.gable, "note-s637-basis", { x: 560, y: 24 }, 200, "STEEL RAFTERS WORKED OUT FROM THE ROOF'S PLANES", [
      "1. EACH RAFTER FOLLOWS ITS ROOF PLANE, SQUARE TO THE SLOPE, WITH PLUMB CUTS AT THE EAVE AND RIDGE. THE CUT LIST GIVES THEIR SLOPE, IN DEGREES IN A METRIC MODEL.",
      "2. A STEEL RAFTER IS NEVER NOTCHED OVER THE WALL. IT STAYS WHOLE AND A CONNECTION CARRIES IT, DOWN AND UP, AT THE STRENGTH THE ENGINEER STATES.",
      "3. THE RIDGE CARRIES THE RAFTERS TO ITS POSTS, SO THEY DO NOT PUSH THE WALLS OUT. S-640 SHOWS A GABLE ON RAFTER TIES INSTEAD.",
      "4. LOADS ARE ON PLAN. EACH RAFTER IS CHECKED BY AISI S100-16 FOR WHAT BENDS IT, FOR WHAT RUNS ALONG IT, AND FOR THE STATED NET UPLIFT WITH ITS OTHER FLANGE IN COMPRESSION.",
      "5. EACH CHECK KEEPS THE WORSE OF EVEN SNOW AND SNOW ON ONE SIDE WITH A DRIFT AT THE WEST END. THE ENGINEER STATES HOW MUCH. THE DECK AS A DIAPHRAGM IS NOT WORKED OUT HERE.",
    ]),

    plan(h0, "Steel Roof Framing Plan, Hip", "Level 1", four(HIP, -36, -36, 396, 324), 64),
    plan(h1, "Steel Roof Framing Plan, Shed", "Level 1", four(SHED, -24, -36, 216, 168), 48),
    section(h2, "Steel Shed Roof, Section", h1, [SHED(82, 162), SHED(82, -30)], 14, 5, 48, [STEEL_DECKS.shed.host]),
    ...threeD(h3, "Steel Hip Roof Framing, 3D", four(HIP, -36, -36, 396, 324), HIP(180, 144), [17, 14.5, 8.5], 7.8, 96, [STEEL_DECKS.hip.host]),
    sheet(S.hip, "S-638", "STEEL ROOF FRAMING, HIP AND SHED", 367.9999985), put(S.hip, h0, 150, 120), put(S.hip, h1, 590, 345), put(S.hip, h2, 590, 480), put(S.hip, h3, 150, 330),
    schedule(S.hip, STEEL_DECKS.hip.set, "HIP ROOF STEEL FRAMING SCHEDULE AND CHECKS (SYNTHETIC)", 290, 24),
    schedule(S.hip, STEEL_DECKS.shed.set, "SHED ROOF STEEL FRAMING SCHEDULE AND CHECKS (SYNTHETIC)", 510, 24),
    note(S.hip, "note-s638-basis", { x: 30, y: 450 }, 240, "HIPS, JACKS AND A SKYLIGHT", [
      "1. JACKS HANG ON HIPS OF TWO SECTIONS, AND THE HIPS ON THE RIDGE AND THE CORNER OF THE WALLS. THE ROOF'S SHARE ON EACH JACK TAPERS, AND IS TAKEN AT ITS WIDER END.",
      "2. AN OUTLINE ITS PLANES DO NOT FILL IS REPORTED AS NOT FRAMED AND CAN'T BE SAVED AS PARTS. S-656 SHOWS ROOFS THAT MEET IN VALLEYS.",
    ]),

    plan(x0, "Steel Floor Framing Plan, Angled Edge", "Level 2", four(LEAN, -24, -24, 240, 168), 48),
    plan(x1, "Steel Roof Framing Plan, Cross Gable", "Level 1", four(CROSS, -24, -144, 504, 324), 64),
    ...threeD(x2, "Steel Cross Gable Framing, 3D", four(CROSS, -24, -144, 504, 324), CROSS(240, 90), [22, 19, 8.5], 7.8, 96, [STEEL_DECKS.cross.host, STEEL_WING]),
    sheet(S.cross, "S-656", "STEEL FRAMING, ANGLED EDGES AND VALLEYS", 367.999999), put(S.cross, x0, 130, 100), put(S.cross, x1, 150, 300), put(S.cross, x2, 610, 400),
    schedule(S.cross, STEEL_DECKS.cross.set, "CROSS GABLE STEEL FRAMING SCHEDULE AND CHECKS (SYNTHETIC)", 290, 24),
    schedule(S.cross, STEEL_DECKS.lean.set, "ANGLED STEEL FLOOR SCHEDULE AND CHECKS (SYNTHETIC)", 510, 24),
    note(S.cross, "note-s656-basis", { x: 30, y: 450 }, 240, "AN ANGLED EDGE, A CANTILEVER, AND TWO ROOFS FRAMED AS ONE", [
      "1. JOISTS ARE CUT TO THE ANGLED EDGE, AND THE TRACK ALONG IT IS MITRED. THE CUT LIST GIVES EACH PIECE BY ITS LONGER SIDE AND THE ANGLE OF ITS CUT. JOISTS RUN 24 IN PAST THE WEST WALL TO A FREE END.",
      "2. THE WING'S ROOF IS ITS OWN ROOF. A VALLEY OF TWO SECTIONS CARRIES THE JACKS OF BOTH ROOFS, FROM THE CORNER OF THE WALLS TO THE MAIN RIDGE. THE WING'S RIDGE HANGS ON THE MAIN ONE.",
      "3. LOADS PASS FROM JACKS TO VALLEYS TO RIDGE TO POSTS. EACH CONNECTION ON THE WAY IS CHECKED ONLY AGAINST THE STRENGTH STATED FOR IT.",
      "4. SNOW THAT COLLECTS IN A VALLEY IS NOT WORKED OUT. THE ENGINEER PLACES IT AS A LOAD.",
    ]),

    plan(t0, "Steel Roof Framing Plan, Tied Gable", "Level 1", four(TIED, -24, -36, 264, 276), 48),
    section(t1, "Steel Gable Roof on Ties, Section", t0, [TIED(108, 270), TIED(108, -30)], 15, 4, 48, [STEEL_DECKS.tied.host]),
    ...threeD(t2, "Steel Gable Roof on Ties, 3D", four(TIED, -24, -36, 264, 276), TIED(120, 120), [11.5, 12.5, 8], 7.4, 64, [STEEL_DECKS.tied.host]),
    sheet(S.tied, "S-640", "STEEL ROOF FRAMING, RAFTER TIES", 367.9999993), put(S.tied, t0, 150, 120), put(S.tied, t1, 150, 330), put(S.tied, t2, 610, 300),
    schedule(S.tied, STEEL_DECKS.tied.set, "TIED GABLE STEEL FRAMING SCHEDULE AND CHECKS (SYNTHETIC)", 290, 24),
    note(S.tied, "note-s640-basis", { x: 560, y: 24 }, 200, "RAFTERS THAT LEAN ON EACH OTHER", [
      "1. NOTHING STANDS UNDER THIS RIDGE. EACH PAIR OF RAFTERS LEANS TOGETHER, AND A TIE ON THE WALLS HOLDS THEIR FEET. THE RIDGE ONLY CLOSES THEIR ENDS.",
      "2. THE TIE'S PULL COMES FROM THE LOADS ON BOTH RAFTERS, WITH SNOW ON BOTH OR ON EITHER. UNDER NET UPLIFT IT IS PUSHED INSTEAD, AND IS CHECKED AS A STRUT OVER ITS WHOLE LENGTH.",
      "3. EACH RAFTER IS CHECKED FOR THE PUSH ALONG IT TOGETHER WITH ITS LARGEST MOMENT, AND FOR THE TIE STANDING OFF ITS MIDDLE.",
      "4. EVERY RAFTER NEEDS ONE ACROSS FROM IT. HIPS, VALLEYS AND ROOFS WITH OPENINGS ARE NOT FRAMED THIS WAY.",
      "5. WIND ALONG THE SLOPES, AND THE RIDGE'S SAG AS THE TIES STRETCH, ARE NOT WORKED OUT HERE.",
    ]),

    plan(u0, "Steel Truss Placement Plan", "Level 1", four(TRUSS, -24, -36, 264, 276), 48),
    section(u1, "Steel Roof Trusses, Section", u0, [TRUSS(108, 270), TRUSS(108, -30)], 15, 4, 48, [STEEL_DECKS.truss.host]),
    ...threeD(u2, "Steel Roof Trusses, 3D", four(TRUSS, -24, -36, 264, 276), TRUSS(120, 120), [11.5, 12.5, 8], 7.4, 64, [STEEL_DECKS.truss.host]),
    { type: "create_view", viewId: u3, name: "Steel Truss Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...STEEL_TRUSS_SCHEDULE, columns: trussColumns } } } as Command,
    sheet(S.truss, "S-634", "STEEL ROOF TRUSSES", 367.9999965), put(S.truss, u0, 150, 120), put(S.truss, u1, 150, 330), put(S.truss, u2, 610, 300),
    schedule(S.truss, STEEL_DECKS.truss.set, "STEEL TRUSS FIT AND STATED STRENGTHS (SYNTHETIC)", 290, 24), put(S.truss, u3, 430, 520),
    note(S.truss, "note-s634-basis", { x: 560, y: 24 }, 200, "TRUSSES A SUPPLIER DESIGNED", [
      "1. EACH TRUSS IS A PART MADE FROM ITS SHOP DRAWING, AND IS NEVER SWAPPED FOR RAFTERS. THE ROOF IS CHECKED ON THE TRUSSES AS THEY STAND: THEIR HEIGHT UNDER THE DECK, SPACING, BEARINGS, OVERLAPS, OPENINGS AND THE EDGES.",
      "2. THE LOADS THE PROJECT NEEDS ARE COMPARED WITH THE LOADS THE DRAWING STATES, AND THE SEAT'S STRENGTH WITH THE REACTIONS IT GIVES. WHAT THE DRAWING LEAVES OUT IS REPORTED AS NOT CHECKED.",
      "3. THE TRUSS'S OWN STRENGTH, ITS JOINTS AND ITS FABRICATION ARE THE SUPPLIER'S. NOTHING HERE WORKS THEM OUT.",
      "4. MEMBERS ARE DRAWN AS C-SECTIONS WITHOUT THEIR LIPS OR SCREWS.",
    ]),
  ];
}

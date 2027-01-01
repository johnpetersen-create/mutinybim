// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  dressedLumber, framingCutsOf, LATERAL_SHEET_ID, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, lateralSettingValues, trussBearingCases, trussResultOf, withFeed, WOOD_ENGINEERING_CATEGORY, WOOD_ENGINEERING_CLASS,
  WOOD_ENGINEERING_SHEET_ID, WOOD_FASTENER_GROUP_EXAMPLE, WOOD_MEMBER_SPLICE_EXAMPLE, WOOD_TRUSS_ANALYSIS_EXAMPLE, WOOD_TRUSS_FABRICATION_EXAMPLE, woodEngineeringOf, woodEngineeringValues, woodTrussLayout, woodTrussPartType, type EngineeringRecord, type WoodTrussData,
} from "@permitzip/bim-pack-structural";
import { SERVICE_COORDINATION_GROUP, SERVICE_COORDINATION_IDS } from "./showcase-service-coordination";

/**
 * S-643 to S-645: wood engineering checks that stay with the model.
 *
 * S-643: one of S-627's joists at the pipes through it, and a bolt group loaded
 * beside its centre (structural.woodEngineering). S-644: a truss analysis and
 * the truss its reactions were handed to, by choice (structural.trussReactions).
 * S-645: a floor with a stair opening, taken as semi-rigid, on three wood panel
 * walls and one of gypsum board alone (structural.lateralSystem). Every load,
 * design value and force is invented. S-657 shows the king-post cuts
 * without an external design record.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_400_000;
const Y0 = 820_000;
const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });
const SYN = "Synthetic Showcase value";
/** S-644's truss: on two walls, 24 ft apart over their outside faces. */
const SPAN = 288;
const SEAT = 109;
/** S-645's floor, 40 ft along x from the truss. */
const BOX = 480;
const W = 360;
const D = 288;
const T = 2.75;

export const WOOD_ENGINEERING_SHEETS = { member: "sheet-s643-member-checks", truss: "sheet-s644-truss-analysis", lateral: "sheet-s645-floor-opening", fabrication: "sheet-s657-truss-fabrication" } as const;
export const WOOD_ENGINEERING_GROUP = "group-s643-wood-engineering";
export const WOOD_ENGINEERING_IDS = {
  joist: "s643-joist-check", bolts: "s643-bolt-group", splice: "s643-joist-lap", analysis: "s644-analysis", fabrication: "s657-fabrication", trussType: "s644-t3", truss: "s644-truss", trussWalls: ["s644-w1", "s644-w2"],
  floor: "s645-floor", walls: ["s645-south", "s645-north", "s645-west", "s645-east"], lateral: "s645-lateral", footings: ["s645-f1", "s645-f2", "s645-f3", "s645-f4"],
  joistView: "view-s643-joist", trussView: "view-s644-truss", plan: "view-s645-plan",
} as const;
const ids = WOOD_ENGINEERING_IDS;

function truss(cases?: Readonly<Record<string, WoodTrussData["bearings"][number]["cases"]>>) {
  const layout = woodTrussLayout({ configuration: "king_post", spanMm: SPAN * IN, slope: 0.5, heelMm: 6.5 * IN, overhangLeftMm: 0, overhangRightMm: 0, bottomChordDepthMm: 5.5 * IN });
  if ("problem" in layout) throw new Error(`S-644: ${layout.problem}`);
  const size = (s: string) => ({ size: s, depthMm: dressedLumber(s)?.widthMm ?? 0, grade: "SAMPLE" });
  const made = woodTrussPartType({
    schema: 1, mark: "T3", configuration: "king_post", plies: 1, plyThicknessMm: 1.5 * IN, spanMm: SPAN * IN, pitch: "6/12", slope: 0.5, heelMm: 6.5 * IN, points: layout.points, spacingMm: 24 * IN,
    chords: layout.chords.map((c) => ({ ...c, ...size("2x6") })), webs: layout.webs.map((w) => ({ ...w, ...size("2x4") })), plates: [],
    bearings: [["L", 0], ["R", SPAN - 5.5]].map(([id, from]) => ({ id: String(id), fromMm: Number(from) * IN, widthMm: 5.5 * IN, elevationMm: 0, ...(cases?.[String(id)] ? { cases: cases[String(id)] } : {}) })),
    source: cases ? `struct.wood_truss_analysis: ${ids.analysis}, revision A, ${LOAD_SET}` : "Synthetic geometry",
  });
  if (!made.ok) throw new Error(`S-644: ${made.problems.join(" ")}`);
  return made.definition;
}
const LOAD_SET = "Balanced snow";

/** The truss, its walls and S-645's floor. */
export function showcaseWoodEngineering(): readonly Command[] {
  const wall = (elementId: string, x0: number, y0: number, x1: number, y1: number, top: object): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(x0, y0), end: at(x1, y1) }, ...("heightMm" in top ? { size: { thicknessMm: 5.5 * IN, ...top } } : { size: { thicknessMm: 5.5 * IN }, ...top }) } as Command);
  const under = { topSurface: { to: "structure", elementId: ids.floor, offsetMm: 0 } };
  const [south, north, west, east] = ids.walls;
  const b = (x: number, y: number) => at(BOX + x, y);
  // A 24 in. strip under each wall, 10 in. thick.
  const footing = (elementId: string, cx: number, cy: number, w: number, d: number): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: b(cx, cy) }, size: { widthMm: Math.round(w * IN), depthMm: Math.round(d * IN) }, values: { "struct.footing_thickness_mm": Math.round(10 * IN), mark: elementId.toUpperCase() } } as Command);
  const [f1, f2, f3, f4] = ids.footings;
  return [
    wall(ids.trussWalls[0], T, -48, T, 48, { heightMm: SEAT * IN }), wall(ids.trussWalls[1], SPAN - T, -48, SPAN - T, 48, { heightMm: SEAT * IN }),
    { type: "save_part_types", label: "S-644 truss", types: [{ typeId: ids.trussType, definition: truss() }] } as Command,
    { type: "place_part", partId: ids.truss, typeId: ids.trussType, levelId: "L1", position: at(0, 0), rotationDeg: 0, offsetMm: SEAT * IN } as Command,
    { type: "set_element_class", elementIds: [ids.truss], classId: "struct.wood_truss" } as Command,
    // An 8 ft x 4 ft stair opening, off the middle.
    { type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [b(0, 0), b(W, 0), b(W, D), b(0, D)], holes: [[b(96, 120), b(192, 120), b(192, 168), b(96, 168)]] }, size: { thicknessMm: Math.round(IN) }, values: { mark: "S645 FLOOR" } } as Command,
    wall(south, BOX, T, BOX + W, T, under), wall(north, BOX, D - T, BOX + W, D - T, under), wall(west, BOX + T, 2 * T, BOX + T, D - 2 * T, under), wall(east, BOX + W - T, 2 * T, BOX + W - T, D - 2 * T, under),
    footing(f1, W / 2, T, W + 24, 24), footing(f2, W / 2, D - T, W + 24, 24), footing(f3, T, D / 2, 24, D - 24), footing(f4, W - T, D / 2, 24, D - 24),
    { type: "create_element", elementId: ids.lateral, levelId: "L1", kind: "component", category: LATERAL_SYSTEM_CATEGORY, classId: LATERAL_SYSTEM_CLASS, placement: { kind: "point", position: b(W / 2, D / 2), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: lateral() } as Command,
    { type: "create_group", groupId: WOOD_ENGINEERING_GROUP, name: "S-643 Wood engineering checks", description: "Synthetic checks, a truss and a floor with a stair opening; shown only on S-643 to S-645 and S-657.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WOOD_ENGINEERING_GROUP, ids: [...ids.trussWalls, ids.truss, ids.floor, ...ids.walls, ...ids.footings, ids.lateral] },
  ];
}

function lateral(): Record<string, string> {
  const force = (lb: number) => ({ lb, source: "Synthetic story force" });
  const chord = { areaIn2: 16.5, ePsi: 1_400_000, source: SYN };
  const g = { value: 0.5, source: SYN };
  const vn = { plf: 640, ga: 9, source: "Synthetic vn and Ga" };
  const share = { x: { wind: force(4200), seismic: force(2600) }, y: { wind: force(4800), seismic: force(2600) } };
  const common = { holdDown: { lb: 4500, source: "Synthetic hold-down", product: "Synthetic HD" }, sillAnchorage: { plf: 500, source: SYN }, wallDead: { psf: 12, source: SYN } };
  const [south, north, west, east] = ids.walls;
  const line = (id: string, direction: "x" | "y", wall: string, type: string) => ({ id, direction, supports: ids.floor, walls: [{ wall, type }] });
  const r = lateralSettingValues({
    basis: { basis: "asd", source: "Synthetic: ASD level forces as stated" },
    diaphragms: [{
      id: ids.floor, distribution: "semi_rigid", forces: share, eccentricity: { ratio: 0.05, source: "Synthetic accidental eccentricity" }, openingTie: { lb: 1200, source: "Synthetic strap" }, chordCapacity: { lb: 3000, source: SYN }, collectorCapacity: { lb: 3000, source: SYN },
      sdpws: { panel: "WSP sheathing", thicknessIn: 23 / 32, nail: { size: "10d common", edgeIn: 6, fieldIn: 12 }, blocked: false, framingSpacingIn: 16, g, nominal: { x: vn, y: vn }, chord, splices: [] },
    }],
    lines: [line("FA", "x", south, "SW1"), line("FB", "x", north, "GWB"), line("F1", "y", west, "SW1"), line("F2", "y", east, "SW1")],
    wallTypes: {
      SW1: { ...common, sdpws: { panel: "WSP sheathing", thicknessIn: 15 / 32, nail: { size: "8d common", edgeIn: 6, fieldIn: 12 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g, nominal: { plf: 700, source: "Synthetic vn" }, ga: { kipsPerIn: 12, source: "Synthetic Ga" }, chord, anchorSlip: { in: 0.1, source: SYN } } },
      GWB: { ...common, sdpws: { panel: "GYPSUM BOARD", thicknessIn: 0.5, nail: { size: "5d cooler", edgeIn: 7, fieldIn: 7 }, blocked: true, studSpacingIn: 16, edgeFramingIn: 2, g, nominal: { plf: 250, source: "Synthetic vn, not Table 4.3C's" }, ga: { kipsPerIn: 6, source: "Synthetic Ga" }, chord, anchorSlip: { in: 0.1, source: SYN }, gypsum: { endJointsStaggered: true, edgeDistanceIn: 0.375 } } },
    },
    options: { deadFactor: { factor: 0.6, source: "Synthetic: 0.6D resisting" }, holdDownOffsetIn: { in: 3, source: SYN }, seismicDesignCategory: { sdc: "C", source: SYN } },
  });
  if ("refused" in r) throw new Error(`S-645: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
}

const without = (o: object, ...keys: readonly string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
/** Run after showcaseWoodEngineering and S-627: the checks read the joist's pipes from the model. */
export function showcaseWoodEngineeringChecks(model: ModelState): readonly Command[] {
  const framing = SERVICE_COORDINATION_IDS.floors[0];
  const set = model.elements[framing];
  const cut = set && framingCutsOf(model.elements, set)?.groups.find((g) => g.runId.startsWith(SERVICE_COORDINATION_IDS.runs.hole))?.cuts[3];
  if (!cut) throw new Error("S-643: S-627's pipe is through no joist");
  const check = (elementId: string, x: number, spec: Omit<EngineeringRecord, "digest"> & { readonly input: Record<string, unknown> }): Command => {
    const v = woodEngineeringValues(model.elements, spec);
    if ("refused" in v) throw new Error(`${elementId}: ${v.refused}`);
    return { type: "create_element", elementId, levelId: "L1", kind: "component", category: WOOD_ENGINEERING_CATEGORY, classId: WOOD_ENGINEERING_CLASS, placement: { kind: "point", position: at(x, -120), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(v.values).filter(([, s]) => s !== null)) } as Command;
  };
  const chord = WOOD_TRUSS_ANALYSIS_EXAMPLE.lumber.chord;
  if (!chord) throw new Error("S-643: no sample values");
  const sample = WOOD_TRUSS_ANALYSIS_EXAMPLE;
  const meets: Record<string, readonly string[]> = { A: ["TC1", "BC"], B: ["BC", "W2"], C: ["TC2", "BC"], E: ["TC1", "TC2", "W2"] };
  const king = {
    ...without(sample, "nds", "mark"),
    joints: sample.joints.filter((j) => !["D", "F"].includes(j.id)), members: sample.members.filter((m) => !["W1", "W3"].includes(m.id)).map((m) => ({ ...m, joints: m.joints.filter((j) => !["D", "F"].includes(j)) })),
    plates: Object.entries(meets).flatMap(([joint, on]) => on.map((member) => ({ joint, member, capacity_lb: 2400, source: "Synthetic plate value, no maker's" }))),
  };
  return [
    check(ids.joist, 0, {
      kind: "cut_section", name: "S-627 joist at its pipes", member: { framing, key: cut.member }, revision: "A",
      input: {
        method: "ASD", asce7: sample.asce7, values: chord.values, supports_in: [1.25, 139.75], loads: [{ kind: "uniform", case: "D", plf: 20 }, { kind: "uniform", case: "L", plf: 53.3 }], load_source: "Synthetic: 15 psf dead and 40 psf live at 16 in.",
        compression_edge: "continuously_braced", repetitive_member: true,
      },
    }),
    check(ids.bolts, 24, { kind: "fastener_group", name: "Seat plate bolts", revision: "A", input: without(WOOD_FASTENER_GROUP_EXAMPLE, "nds", "mark") }),
    check(ids.splice, 36, { kind: "member_splice", name: "Ceiling joist lap", revision: "A", input: without(WOOD_MEMBER_SPLICE_EXAMPLE, "nds", "mark") }),
    check(ids.analysis, 48, { kind: "truss_analysis", name: "Truss T3", revision: "A", input: king }),
    check(ids.fabrication, 72, { kind: "truss_fabrication", name: "T3 fabrication layout", revision: "A", input: {
      analysis: king,
      // Only the two diagonal webs and their mid-chord joints are absent from this 6:12 sample.
      pieces: WOOD_TRUSS_FABRICATION_EXAMPLE.pieces.filter((p) => king.members.some((m) => m.id === p.member)),
      plates: WOOD_TRUSS_FABRICATION_EXAMPLE.plates.filter((p) => king.joints.some((j) => j.id === p.joint)),
    } }),
    { type: "assign_elements_to_group", groupId: WOOD_ENGINEERING_GROUP, ids: [ids.joist, ids.bolts, ids.splice, ids.analysis, ids.fabrication] },
  ];
}

/** Run after the checks: hands T3 the reactions of its analysis, and sets the sheets. */
export function showcaseWoodEngineeringSheets(model: ModelState): readonly Command[] {
  const el = model.elements[ids.analysis];
  const result = el && woodEngineeringOf(model.elements, el);
  const reactions = result && trussResultOf(result);
  const by = reactions ? trussBearingCases(reactions, LOAD_SET) : { refused: "the analysis has no reactions" };
  if (!el || ("refused" in by && typeof by.refused === "string")) throw new Error(`S-644: ${String((by as { refused?: string }).refused)}`);
  const cases = by as Record<string, WoodTrussData["bearings"][number]["cases"]>;
  const linked = withFeed(el, { truss: ids.trussType, set: LOAD_SET, bearings: { A: "L", C: "R" } });
  if ("refused" in linked) throw new Error(`S-644: ${linked.refused}`);
  const show = { discipline: "structure", groupDisplay: { [WOOD_ENGINEERING_GROUP]: "show" as const, [SERVICE_COORDINATION_GROUP]: "show" as const }, detailLevel: "medium" as const };
  const sheet = (sheetId: string, number: string, name: string, sortOrder: number): Command => ({ type: "create_sheet", sheetId, number, name, discipline: "structure", group: "Structural", sortOrder } as Command);
  const block = (itemId: string, sheetId: string, x: number, y: number, subjectId: string, title: string, template: string = WOOD_ENGINEERING_SHEET_ID, options?: object): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: 1.55, block: { template: title, subjectId, title, calc: { template, ...(options ? { options } : {}) } } } as Command);
  const note = (itemId: string, ownerId: string, y: number, lines: readonly string[]): Command =>
    ({ type: "create_text_note", itemId, ownerId, at: { x: 24, y }, width: 330, textSize: 2.1, paragraphs: [{ runs: [{ text: "HOW TO READ THIS SHEET", bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))] } as Command);
  const s = WOOD_ENGINEERING_SHEETS;
  // S-627's joists: one bay of 16 ft, 12 ft deep, cut along the checked joist's length.
  const joistAt = { x: 1_120_000 + 72 * IN, y: 820_000 };
  return [
    { type: "save_part_types", label: "S-644 truss with its reactions", types: [{ typeId: ids.trussType, definition: truss({ L: cases.A, R: cases.C }) }] } as Command,
    { type: "set_element_values", elementIds: [ids.analysis], values: linked.values } as Command,
    { type: "create_view", viewId: ids.joistView, name: "Joist at Its Pipes", viewType: "section", crop: { min: { x: -FT, y: 10 * FT }, max: { x: 13 * FT, y: 12.5 * FT } }, props: { ...show, scale: 24, section: { start: { x: joistAt.x, y: joistAt.y - 6 * IN }, end: { x: joistAt.x, y: joistAt.y + 150 * IN }, depthMm: 2 * FT, direction: 1 } } } as Command,
    { type: "create_view", viewId: ids.trussView, name: "Truss T3", viewType: "section", crop: { min: { x: -FT, y: 0 }, max: { x: 26 * FT, y: 17 * FT } }, props: { ...show, scale: 32, section: { start: at(-12, -12), end: at(SPAN + 12, -12), depthMm: 3 * FT, direction: 1 } } } as Command,
    { type: "create_view", viewId: ids.plan, name: "Floor with a Stair Opening", viewType: "floor_plan", crop: { min: at(BOX - 24, -24), max: at(BOX + W + 24, D + 24) }, props: { ...show, level: "Level 2", scale: 48 } } as Command,
    sheet(s.member, "S-643", "WOOD MEMBER AND FASTENER CHECKS", 367.9999989), sheet(s.truss, "S-644", "WOOD TRUSS ANALYSIS", 367.9999990), sheet(s.lateral, "S-645", "FLOOR WITH A STAIR OPENING, SEMI-RIGID", 367.9999991),
    sheet(s.fabrication, "S-657", "TRUSS FABRICATION HANDOFF", 367.9999992),
    block("calc-s657-fabrication", s.fabrication, 24, 24, ids.fabrication, "T3 CUT AND PLATE LAYOUT (SYNTHETIC)"),
    note("note-s657-basis", s.fabrication, 435, [
      "1. CUTS AND PLATES ARE SAMPLE LAYOUT INPUTS. THE EXTERNAL DESIGN RECORD IS MISSING.",
      "2. EXPORT IS REFUSED UNTIL THE RECORD MATCHES THIS LAYOUT AND ALL CHECKS ARE WITHIN LIMITS.",
      "3. METAL PLATES, BRACING AND ERECTION ARE DESIGNED OUTSIDE THIS HANDOFF. NOT FOR CONSTRUCTION.",
    ]),
    { type: "place_viewport", viewportId: "vp-s643-joist", sheetId: s.member, viewId: ids.joistView, center: { x: 180, y: 90 } },
    block("calc-s643-joist", s.member, 400, 24, ids.joist, "JOIST AT ITS PIPES (SYNTHETIC)"), block("calc-s643-bolts", s.member, 24, 250, ids.bolts, "BOLTS LOADED BESIDE THEIR CENTRE (SYNTHETIC)"), block("calc-s643-splice", s.member, 24, 420, ids.splice, "CEILING JOIST LAP IN TENSION (SYNTHETIC)"),
    note("note-s643-basis", s.member, 160, [
      "1. THE JOIST'S SIZE, LENGTH AND PIPES COME FROM S-627'S MODEL. ITS LOADS, SUPPORTS AND DESIGN VALUES ARE STATED.",
      "2. MOVE A PIPE AND THE CHECK IS RUN AGAIN AND SAYS IT CHANGED SINCE IT WAS SAVED.",
      "3. THE NDS HAS NO RULE FOR A HOLE. THE NET SECTION IS PLAIN STATICS, AND THE IRC'S LIMITS ARE CHECKED APART.",
      "MADE-UP LOADS AND VALUES. NOT FOR CONSTRUCTION.",
    ]),
    { type: "place_viewport", viewportId: "vp-s644-truss", sheetId: s.truss, viewId: ids.trussView, center: { x: 180, y: 120 } },
    block("calc-s644-truss", s.truss, 400, 24, ids.analysis, "TRUSS T3 (SYNTHETIC)"),
    note("note-s644-basis", s.truss, 250, [
      "1. EACH PLATE IS COMPARED ONLY WITH THE VALUE STATED FOR IT. WITH NONE STATED THE TRUSS IS INCOMPLETE, NEVER A PASS.",
      "2. T3 IN THE MODEL TAKES THESE REACTIONS BECAUSE THE SCRIPT ASKED FOR IT. IF THE TWO DIFFER, THE CHECK SAYS SO.",
      "3. THIS IS NOT THE TRUSS DESIGNER'S DESIGN DRAWING.",
      "4. THE TOP CHORDS ARE OVER THEIR LIMIT UNDER THESE LOADS. A FAILED CHECK STAYS ON THE SHEET UNTIL THE TRUSS CHANGES.",
      "MADE-UP LOADS AND VALUES. NOT FOR CONSTRUCTION.",
    ]),
    { type: "place_viewport", viewportId: "vp-s645-plan", sheetId: s.lateral, viewId: ids.plan, center: { x: 180, y: 130 } },
    block("calc-s645-checks", s.lateral, 400, 24, ids.lateral, "FLOOR WITH A STAIR OPENING: CHECKS (SYNTHETIC)", LATERAL_SHEET_ID, { show: "checks" }),
    note("note-s645-basis", s.lateral, 290, [
      "1. SEMI-RIGID: SOLVED AS FLEXIBLE AND AS RIGID, WITH THE LARGER FORCE TAKEN ON EACH LINE.",
      "2. THE SHEAR BESIDE THE OPENING, AND THE TIE ALONG ITS EDGES, ARE BY STATICS.",
      "3. THE NORTH WALL IS GYPSUM BOARD ALONE, ON A STATED NOMINAL VALUE.",
      "MADE-UP FORCES AND VALUES. NOT FOR CONSTRUCTION.",
    ]),
  ];
}

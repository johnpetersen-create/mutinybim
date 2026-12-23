// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Building pieces that pass out through the building's own shell. Before
 * these checks a ceiling through or above a roof, a truss through a roof and
 * a truss through an exterior wall gave no finding at all: ceilings were read
 * only as hosts, and a part classed as structure started no clash.
 *
 * As important is what stays quiet: a ceiling that ends at the slope, a
 * cathedral ceiling, a truss under its roof, framing seated on a wall, posts
 * and plates in their wall, partitions, openings and phases that never meet.
 */
import { ANALYTICAL_STAND_IN_KEY, HOST_VOID_POINT, OPENING_SILL_KEY, type BimElement, type ModelState, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit, type Finding } from "../src";
import { config } from "./fixtures";

const IN = 25.4;
const FT = 304.8;
const CEILING_RULE = "ceiling-through-roof";
const STRUCTURE = "struct.framing_part";
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x! * FT, y: y! * FT }));

/** Level 2 (the eave) is 10 ft over Level 1. The building is 40 x 24 ft, its floor slab flush with the walls' outside. */
const EAVE = 10;
function site(): Log {
  const m = twoLevels("shell-crossings");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: EAVE * FT });
  m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L1", placement: { kind: "area", outline: box(0, 0, 40, 24) }, size: { thicknessMm: 6 * IN } });
  return m;
}

/** A shed roof 8 in. thick, rising 6 in 12 north from its low edge at y = `lowY` ft, or flat. Its underside starts at Level 2. */
function roof(m: Log, over: { rise?: number; outline?: Vec2[]; id?: string; thicknessIn?: number; values?: Record<string, unknown> } = {}): void {
  const rise = over.rise ?? 0.5;
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: over.id ?? "roof", levelId: "L2",
    placement: { kind: "area", outline: over.outline ?? box(0, 0, 40, 24) }, size: { thicknessMm: (over.thicknessIn ?? 8) * IN },
    values: { mark: over.id ?? "R-1", ...(rise ? { "architecture.roof_form": "shed", "architecture.slope_rise": rise, "architecture.slope_direction_deg": 90 } : { "architecture.roof_form": "flat" }), ...over.values },
  });
}

function ceiling(m: Log, heightFt: number, outline: Vec2[], more: Record<string, unknown> = {}): void {
  m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", heightMm: heightFt * FT, form: "flat", outline, ...more }] });
}

const boxPart = (name: string, center: readonly [number, number, number], size: readonly [number, number, number]): PartTypeDefinition => ({
  familyName: name, typeName: "Test", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [center[0], center[1], center[2]], size: [size[0], size[1], size[2]] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
  source: { kind: "builtin", libraryVersion: "test" },
});

/** A framing part: a box with its base at `zFt` over Level 1, its long side along y unless sized otherwise. */
function framing(m: Log, id: string, atFt: readonly [number, number], zFt: number, sizeFt: readonly [number, number, number], classId: string | null = STRUCTURE): void {
  const size = sizeFt.map((v) => v * FT) as [number, number, number];
  m.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: boxPart(id, [0, 0, size[2] / 2], size), levelId: "L1", position: { x: atFt[0] * FT, y: atFt[1] * FT }, offsetMm: zFt * FT, mark: id });
  if (classId) m.ok({ type: "set_element_class", elementIds: [id], classId });
}

function wall(m: Log, id: string, yFt: number, over: Record<string, unknown> = {}, thicknessIn = 4): void {
  m.ok({
    type: "create_element", kind: "wall", elementId: id, levelId: "L1", values: { mark: id },
    placement: { kind: "line", start: { x: 0, y: yFt * FT }, end: { x: 40 * FT, y: yFt * FT } }, size: { thicknessMm: thicknessIn * IN, heightMm: EAVE * FT }, ...over,
  });
}

function check(model: ModelState): Finding[] {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
}
const ceilings = (m: Log) => check(m.head).filter((f) => f.rule === CEILING_RULE);
const hard = (m: Pick<Log, "head">) => check(m.head).filter((f) => f.rule === "clash-hard");

describe("a ceiling and the roof over it", () => {
  it("reports a flat ceiling that crosses a sloped roof and comes out of its top", () => {
    const m = site();
    roof(m);
    // At 13 ft the ceiling is 3 ft over the eave: under the slope from y = 6 ft on, outside it before that.
    ceiling(m, 13, box(1, 0, 39, 24));
    const [hit, ...rest] = ceilings(m);
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ severity: "error", elementIds: ["clg", "roof"] });
    expect(hit!.message).toMatch(/^Ceiling clg comes out through roof R-1: it reaches 2'-\d+.* above the roof's top$/);
    expect(hit!.fix?.hint).toContain("lower the ceiling by at least 3'-0\"");
    // Pinned where it is out, at the eave side.
    expect(hit!.at.y_ft).toBeLessThan(2);
    expect(hit!.at.z_ft).toBeCloseTo(13, 1);
  });

  it("reports a ceiling set wholly above its roof", () => {
    const m = site();
    roof(m, { rise: 0 });
    ceiling(m, 12, box(1, 1, 39, 23));
    const [hit, ...rest] = ceilings(m);
    expect(rest).toEqual([]);
    // 12 ft less the roof's top at 10 ft 8 in.
    expect(hit!.message).toBe("Ceiling clg is above roof R-1, 1'-4\" over its top, with no roof or floor over it");
  });

  it("reports a ceiling buried in the roof's thickness, and one whose own thickness reaches into it", () => {
    const m = site();
    roof(m, { rise: 0 });
    ceiling(m, 10 + 4 / 12, box(1, 1, 39, 23));
    expect(ceilings(m).map((f) => f.message)).toEqual(["Ceiling clg runs 0'-4\" into the underside of roof R-1"]);
    const thick = site();
    roof(thick, { rise: 0 });
    ceiling(thick, 9.9, box(1, 1, 39, 23), { thicknessMm: 4 * IN });
    expect(ceilings(thick)).toHaveLength(1);
  });

  it("reads the ridge and both slopes of a gable, not its corners or its box", () => {
    const gable = { "architecture.roof_form": "gable", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 90 };
    const low = site();
    roof(low, { values: gable });
    // The ridge is 6 ft over the eaves. A ceiling at 13 ft fits between the slopes only 6 ft in from each eave.
    ceiling(low, 13, box(1, 6, 39, 18));
    expect(ceilings(low)).toEqual([]);
    const wide = site();
    roof(wide, { values: gable });
    ceiling(wide, 13, box(1, 2, 39, 18));
    expect(ceilings(wide)).toHaveLength(1);
  });

  it("stays quiet where a ceiling meets the slope, laps a wall's width into it, or follows it", () => {
    // Ends exactly at the slope (13 ft at y = 6 ft).
    const meets = site();
    roof(meets);
    ceiling(meets, 13, box(1, 6, 39, 24));
    expect(ceilings(meets)).toEqual([]);
    // Drawn 5 in. on, into the wall under the slope: 2 1/2 in. of rise, still inside the 8 in. roof.
    const laps = site();
    roof(laps);
    ceiling(laps, 13, box(1, 6 - 5 / 12, 39, 24));
    expect(ceilings(laps)).toEqual([]);
    // A foot on is no longer the edge.
    const crosses = site();
    roof(crosses);
    ceiling(crosses, 13, box(1, 5, 39, 24));
    expect(ceilings(crosses)).toHaveLength(1);
    // A cathedral ceiling on the roof's underside.
    const follows = site();
    roof(follows);
    ceiling(follows, 10, box(1, 0, 39, 24), { form: "sloped", reference: { x: 0, y: 0 }, slope: { directionDeg: 90, pitch: 0.5 } });
    expect(ceilings(follows)).toEqual([]);
  });

  it("stays quiet under the roof, on a roof terrace, and in a room with its own roof over a lower one", () => {
    const under = site();
    roof(under, { rise: 0 });
    ceiling(under, 9, box(1, 1, 39, 23));
    expect(ceilings(under)).toEqual([]);
    // A canopy ceiling on the storey that stands on the roof.
    const terrace = site();
    roof(terrace, { rise: 0 });
    ceiling(terrace, 9, box(1, 1, 20, 23), { levelId: "L2" });
    expect(ceilings(terrace)).toEqual([]);
    // A porch roof lapping into a tall room that has its own roof.
    const porch = site();
    roof(porch, { rise: 0, outline: box(-8, 0, 2, 24) });
    m2(porch);
    ceiling(porch, 13, box(0, 0, 40, 24));
    expect(ceilings(porch)).toEqual([]);
  });

  /** A second, higher roof over the whole building. */
  function m2(m: Log): void {
    m.ok({ type: "create_level", levelId: "L3", name: "High roof", elevationMm: 14 * FT });
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "high", levelId: "L3", placement: { kind: "area", outline: box(0, 0, 40, 24) }, size: { thicknessMm: 8 * IN }, values: { "architecture.roof_form": "flat" } });
  }

  it("does not count an analytical roof as cover above a ceiling", () => {
    const m = site();
    roof(m, { rise: 0 });
    ceiling(m, 13, box(1, 1, 39, 23));
    m2(m);
    expect(ceilings(m)).toEqual([]);
    m.ok({ type: "set_element_values", elementIds: ["high"], values: { [ANALYTICAL_STAND_IN_KEY]: true } });
    expect(ceilings(m).map((f) => f.elementIds)).toEqual([["clg", "roof"]]);
  });

  it("requires cover while the ceiling and lower roof stand together, including a change of roofs", () => {
    const m = site();
    roof(m, { rise: 0 });
    ceiling(m, 13, box(1, 1, 39, 23));
    m.ok({ type: "set_element_phases", ids: ["roof", "clg"], phaseCreated: "phase-existing" });
    m2(m);
    m.ok({ type: "set_element_phases", ids: ["high"], phaseCreated: "phase-new" });
    // The new upper roof cannot hide the existing exposed ceiling.
    expect(ceilings(m)).toMatchObject([{ elementIds: ["clg", "roof"], message: expect.stringContaining("in phase Existing") }]);
    // An old slab covers it until the new roof takes over.
    m.ok({ type: "create_element", kind: "slab", elementId: "old", levelId: "L3", placement: { kind: "area", outline: box(0, 0, 40, 24) }, size: { thicknessMm: 6 * IN } });
    m.ok({ type: "set_element_phases", ids: ["old"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(ceilings(m)).toEqual([]);
  });

  it("skips an open-to-structure area and a roof demolished before the ceiling is built", () => {
    const open = site();
    roof(open, { rise: 0 });
    ceiling(open, 12, box(1, 1, 39, 23), { form: "open_to_structure" });
    expect(ceilings(open)).toEqual([]);

    const phased = site();
    roof(phased, { rise: 0 });
    ceiling(phased, 12, box(1, 1, 39, 23));
    expect(ceilings(phased)).toHaveLength(1);
    phased.ok({ type: "set_element_phases", ids: ["roof"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    phased.ok({ type: "set_element_phases", ids: ["clg"], phaseCreated: "phase-new" });
    expect(ceilings(phased)).toEqual([]);
  });

  it("tells the edit that lowers the roof, or raises the ceiling, straight away", () => {
    const m = site();
    roof(m, { rise: 0 });
    ceiling(m, 9.5, box(1, 1, 39, 23));
    const engine = new LintEngine();
    engine.build(m.head);
    const edit = (apply: () => void, ids: string[]) => {
      const before = m.head;
      apply();
      const block = lintEdit(engine, { before, after: m.head, changedIds: ids, options: { config: config({ ruleset: "coordination" }) }, budgetMs: Number.POSITIVE_INFINITY });
      expect(block.status).toBe("ok");
      return { new: block.new.filter((f) => f.rule === CEILING_RULE).map((f) => f.ids), resolved: block.resolved.filter((r) => r.startsWith(CEILING_RULE)) };
    };
    // The roof's level drops 2 ft; the ceiling itself is untouched.
    expect(edit(() => m.ok({ type: "update_level", levelId: "L2", elevationMm: 8 * FT }), ["L2"])).toEqual({ new: [["clg", "roof"]], resolved: [] });
    expect(edit(() => m.ok({ type: "update_level", levelId: "L2", elevationMm: 10 * FT }), ["L2"])).toEqual({ new: [], resolved: [`${CEILING_RULE}:clg|roof`] });
  });
});

describe("framing drawn as parts and the roof", () => {
  it("reports a truss whose chord comes out of the roof, and one pushed into its underside", () => {
    const m = site();
    roof(m, { rise: 0 });
    framing(m, "T-1", [10, 12], 9, [0.125, 20, 2]);
    framing(m, "T-2", [20, 12], 8 + 3 / 12, [0.125, 20, 2]);
    const found = hard(m);
    expect(found.map((f) => f.elementIds)).toEqual([["T-1", "roof"], ["T-2", "roof"]]);
    expect(found[0]!.message).toBe("T-1 comes out through roof R-1, 0'-4\" past its top");
    expect(found[1]!.message).toBe("T-2 runs 0'-3\" into the underside of roof R-1");
    expect(found[1]!.fix?.hint).toMatch(/^lower T-2 by at least 0'-3"/);
  });

  it("measures the whole truss when only its web is inside the roof and the chord lies clear above", () => {
    const m = site();
    roof(m, { rise: 0 });
    const type = boxPart("truss", [0, 0, 6 * IN], [1.5 * IN, 20 * FT, 12 * IN]);
    // A 12 in. web, and a chord from 13 to 16 in. over its foot. The foot is 1 in. under the roof, so the chord starts 4 in. over its top.
    const geometry: PartTypeDefinition["geometry"] = [...type.geometry, { kind: "box", center: [0, 0, 14.5 * IN], size: [1.5 * IN, 20 * FT, 3 * IN] }];
    m.ok({ type: "place_part", partId: "T-1", typeId: "truss", partType: { ...type, geometry }, levelId: "L1", position: { x: 10 * FT, y: 12 * FT }, offsetMm: (EAVE - 1 / 12) * FT, mark: "T-1" });
    m.ok({ type: "set_element_class", elementIds: ["T-1"], classId: STRUCTURE });
    expect(hard(m).map((f) => f.message)).toEqual(["T-1 comes out through roof R-1, 0'-7\" past its top"]);
  });

  it("reports framing through a roof thinner than the clash tolerance", () => {
    const m = site();
    roof(m, { rise: 0, thicknessIn: 0.4 });
    framing(m, "T-1", [10, 12], 9, [0.125, 20, 2]);
    expect(hard(m)).toHaveLength(1);
  });

  it("reads the slope: the same flat joist is clear under the high side and out through the low side", () => {
    const m = site();
    roof(m);
    // Its top is at 13 ft: under the slope from y = 6 ft on.
    framing(m, "HIGH", [10, 15], 12, [0.125, 17.5, 1]);
    framing(m, "LOW", [20, 11], 12, [0.125, 20, 1]);
    expect(hard(m).map((f) => f.elementIds)).toEqual([["LOW", "roof"]]);
  });

  it("stays quiet on framing under its roof, in its thickness or standing on it, and through a hatch", () => {
    const m = site();
    roof(m, { rise: 0 });
    // Bearing: its top on the roof's underside. Within the 1/2 in. tolerance: 0.4 in. into it.
    framing(m, "BEARS", [4, 12], 8, [0.125, 20, 2]);
    framing(m, "FITS", [6, 12], 8 + 0.4 / 12, [0.125, 20, 2]);
    // A joist inside the roof's 8 in., and a screen post on it from the roof's own level.
    framing(m, "JOIST", [8, 12], 10 + 1 / 12, [0.125, 20, 0.5]);
    framing(m, "POST", [12, 12], 10, [0.5, 0.5, 6]);
    expect(hard(m)).toEqual([]);

    // A post up through the roof is a clash until the roof is cut for it.
    framing(m, "THRU", [30, 12], 0, [0.5, 0.5, 14]);
    expect(hard(m).map((f) => f.elementIds)).toEqual([["THRU", "roof"]]);
    const hatch = definePack({ id: "zz", name: "Roof hatch", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "zz.hatch", label: "Hatch", hostKinds: ["architecture.roof"], voidOf: (el, host) => ({ elementId: el.id, hostId: host.id, role: "open", profile: box(29, 11, 31, 13) }) }]),
    ]);
    withPackSet(PackSet.create([hatch]), () => {
      const cut = { id: "hatch", kind: "zz.hatch", hostId: "roof", version: 0, authoredRev: {}, partition: { level: "Level 2", zone: "*", discipline: "architecture" } } as unknown as BimElement;
      expect(hard({ head: { ...m.head, elements: { ...m.head.elements, hatch: cut } } })).toEqual([]);
    });
  });

  it("leaves an unclassed part and a roof of another phase alone", () => {
    const m = site();
    roof(m, { rise: 0 });
    framing(m, "T-1", [10, 12], 9, [0.125, 20, 2]);
    expect(hard(m)).toHaveLength(1);
    m.ok({ type: "set_element_phases", ids: ["roof"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    m.ok({ type: "set_element_phases", ids: ["T-1"], phaseCreated: "phase-new" });
    expect(hard(m)).toEqual([]);
  });
});

describe("a beam and the roof", () => {
  /** A 4 x 12 in. beam from one plan point to another, its top at `topFt` over Level 1. */
  function beam(m: Log, id: string, from: readonly [number, number], to: readonly [number, number], topFt: number): void {
    const at = ([x, y]: readonly [number, number]) => ({ x: x * FT, y: y * FT });
    const line = { kind: "line", start: at(from), end: at(to) } as const;
    m.ok({ type: "create_element", kind: "beam", elementId: id.toLowerCase(), levelId: "L1", values: { mark: id }, placement: line, size: { widthMm: 4 * IN, depthMm: 12 * IN } });
    m.ok({ type: "set_element_placement", elementId: id.toLowerCase(), placement: { ...line, levelId: "L1", lateral: "center", vertical: "top", startOffsetMm: topFt * FT, endOffsetMm: topFt * FT } });
  }

  it("reports a level beam whose square top edge cuts an inch into the slope, and not one that touches it", () => {
    const m = site();
    roof(m);
    // The slope is lowest over the beam's south edge, 2 in. off its line: there the underside is at 10 ft + y / 2.
    const touch = (y: number) => EAVE + (y - 2 / 12) / 2;
    beam(m, "TOUCHES", [2, 8], [38, 8], touch(8));
    beam(m, "CUTS", [2, 14], [38, 14], touch(14) + 1 / 12);
    const [hit, ...rest] = hard(m);
    expect(rest).toEqual([]);
    expect(hit!.elementIds).toEqual(["cuts", "roof"]);
    // Straight up, not square to the slope (which is a tenth less): lowering it by this clears it.
    expect(hit!.message).toBe("CUTS runs 0'-1\" into the underside of roof R-1");
    expect(hit!.fix?.hint).toContain("lower CUTS by at least 0'-1");
  });

  it("reports a beam beside the roof that runs an inch into its edge, and not one flush with it", () => {
    const m = site();
    roof(m);
    // Along the rake at x = 0: the beam's east face is an inch inside the deck, or on its edge.
    beam(m, "FLUSH", [40 + 2 / 12, 8], [40 + 2 / 12, 16], EAVE + 5);
    beam(m, "EDGE", [-1 / 12, 8], [-1 / 12, 16], EAVE + 5);
    const [hit, ...rest] = hard(m);
    expect(rest).toEqual([]);
    expect(hit!.elementIds).toEqual(["edge", "roof"]);
    expect(hit!.message).toBe("EDGE runs 0'-1\" into the edge of roof R-1");
  });

  it("tells the edit that raises the beam into the roof, or lowers the roof on it", () => {
    const m = site();
    roof(m, { rise: 0 });
    beam(m, "B-1", [2, 12], [38, 12], 9.9);
    const engine = new LintEngine();
    engine.build(m.head);
    const before = m.head;
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 9.5 * FT });
    const block = lintEdit(engine, { before, after: m.head, changedIds: ["L2"], options: { config: config({ ruleset: "coordination" }) }, budgetMs: Number.POSITIVE_INFINITY });
    expect(block.new.filter((f) => f.rule === "clash-hard").map((f) => f.ids)).toEqual([["b-1", "roof"]]);
    const raised = m.head;
    m.ok({ type: "move_elements", ids: ["b-1"], delta: { x: 0, y: 30 * FT } });
    const moved = lintEdit(engine, { before: raised, after: m.head, changedIds: ["b-1"], options: { config: config({ ruleset: "coordination" }) }, budgetMs: Number.POSITIVE_INFINITY });
    expect(moved.resolved.filter((r) => r.startsWith("clash-hard"))).toEqual(["clash-hard:b-1|roof"]);
  });
});

describe("framing drawn as parts and an exterior wall", () => {
  /** A 4 in. brick wall outside the south edge of the floor, its centre 2 in. off it. */
  const brick = (m: Log, over: Record<string, unknown> = {}) => wall(m, "BRICK", -2 / 12, over);

  it("reports a truss that runs out through the cladding", () => {
    const m = site();
    brick(m);
    // Bottom at 8 ft, 1 ft deep: 2 ft below the wall's top. Its tail stands 1 ft 8 in. past the brick.
    framing(m, "T-1", [10, 10], 8, [0.125, 24, 1]);
    const [hit, ...rest] = hard(m);
    expect(rest).toEqual([]);
    expect(hit!.elementIds).toEqual(["BRICK", "T-1"]);
    expect(hit!.message).toBe("T-1 runs through exterior wall BRICK, 1'-8\" past its outside face");
    expect(hit!.at.y_ft).toBeCloseTo(-0.2, 1);
    expect(hit!.at.z_ft).toBeCloseTo(8.5, 1);
  });

  it("reports a tail that clears the outside face by an inch, and not an end pocketed in the wall", () => {
    const at = (southFt: number) => {
      const m = site();
      brick(m);
      framing(m, "T-1", [10, (southFt + 20) / 2], 8, [0.125, 20 - southFt, 1]);
      return hard(m).length;
    };
    expect(at(-5 / 12)).toBe(1);
    expect(at(-3 / 12)).toBe(0);
    expect(at(0)).toBe(0);
  });

  it("stays quiet on framing that bears on the wall or is let into its top", () => {
    const m = site();
    brick(m);
    framing(m, "BEARS", [10, 10], 10, [0.125, 24, 1]);
    framing(m, "SEATED", [14, 10], 10 - 3.5 / 12, [0.125, 24, 1]);
    expect(hard(m)).toEqual([]);
    // Deeper than a seat is through it.
    framing(m, "DEEP", [18, 10], 10 - 6 / 12, [0.125, 24, 1]);
    expect(hard(m).map((f) => f.elementIds)).toEqual([["BRICK", "DEEP"]]);
  });

  it("stays quiet on posts, plates and studs in the wall, even ones thicker than it", () => {
    const m = site();
    brick(m);
    framing(m, "STUD", [4, -2 / 12], 0, [0.125, 0.25, 10]);
    framing(m, "POST", [8, -2 / 12], 0, [0.67, 0.67, 10]);
    framing(m, "PLATE", [12, -2 / 12], 0, [1.2, 1.2, 0.06]);
    framing(m, "GIRT", [25, -2 / 12], 5, [20, 0.6, 0.6]);
    expect(hard(m)).toEqual([]);
  });

  it("stays quiet on a partition with rooms' floor on both sides, and past a lower storey's roof still sees outdoors", () => {
    const m = site();
    wall(m, "PARTITION", 12);
    framing(m, "T-1", [10, 12], 8, [0.125, 20, 1]);
    expect(hard(m)).toEqual([]);
    // Upper storey set back over the same slab: its wall looks out over the lower roof.
    const up = site();
    roof(up, { rise: 0, outline: box(0, 0, 40, 12) });
    up.ok({ type: "create_element", kind: "slab", elementId: "slab-2", levelId: "L2", placement: { kind: "area", outline: box(0, 12, 40, 24) }, size: { thicknessMm: 6 * IN } });
    wall(up, "UPPER", 12, { levelId: "L2" });
    framing(up, "T-2", [10, 16], 18, [0.125, 12, 1]);
    expect(hard(up).map((f) => f.elementIds)).toEqual([["T-2", "UPPER"]]);
  });

  it("stays quiet through an opening cut for it, and says so when the opening misses", () => {
    const cut = (sillFt: number) => {
      const m = site();
      brick(m);
      framing(m, "T-1", [10, 10], 8, [0.125, 24, 1]);
      m.ok({ type: "create_hosted", elementId: "pocket", kind: "opening", openingType: "opening", mark: "PKT-1", hostId: "BRICK", s: 10 * FT, side: 1, size: { widthMm: 0.5 * FT, heightMm: 1.5 * FT }, values: { [OPENING_SILL_KEY]: sillFt * FT } });
      return hard(m);
    };
    expect(cut(7.75)).toEqual([]);
    const [missed] = cut(6.75);
    expect(missed!.fix?.hint).toContain("PKT-1");
  });

  it("uses the wall's own sloped top, not the height of its clash box", () => {
    const m = site();
    // Rises from 8 ft at the west end to 12 ft at the east: 9 ft at x = 10, 11 ft at x = 30.
    brick(m);
    const el = m.head.elements["BRICK"] as Extract<BimElement, { kind: "wall" }>;
    const sloped = { ...el, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 8 * FT }, { atMm: 40 * FT, baseMm: 0, topMm: 12 * FT }] };
    m.head = { ...m.head, elements: { ...m.head.elements, BRICK: sloped } };
    framing(m, "OVER", [10, 10], 9.1, [0.125, 24, 0.5]);
    framing(m, "THRU", [30, 10], 9.1, [0.125, 24, 0.5]);
    expect(hard(m).map((f) => f.elementIds)).toEqual([["BRICK", "THRU"]]);
  });

  it("wakes the truss when the wall is raised into it", () => {
    const m = site();
    brick(m, { size: { thicknessMm: 4 * IN, heightMm: 7 * FT } });
    framing(m, "T-1", [10, 10], 8, [0.125, 24, 1]);
    const engine = new LintEngine();
    engine.build(m.head);
    const before = m.head;
    const wallEl = m.head.elements["BRICK"] as Extract<BimElement, { kind: "wall" }>;
    m.head = { ...m.head, revision: (m.head.revision + 1) as ModelState["revision"], elements: { ...m.head.elements, BRICK: { ...wallEl, height: 10 * FT } } };
    const block = lintEdit(engine, { before, after: m.head, changedIds: ["BRICK"], options: { config: config({ ruleset: "coordination" }) }, budgetMs: Number.POSITIVE_INFINITY });
    expect(block.new.filter((f) => f.rule === "clash-hard").map((f) => f.ids)).toEqual([["BRICK", "T-1"]]);
  });
});

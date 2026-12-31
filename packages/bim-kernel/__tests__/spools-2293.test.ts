/**
 * @jest-environment node
 *
 * Prefab pipe spools (#2293): proposing spools from connected pipe (split at
 * branches and before a maximum length, with exact boundaries), storing the
 * spool number on segments without overwriting another spool, and each
 * spool's cut list, fittings and joints read live from the model. Cut lengths
 * are checked against a hand-worked case; a fitting with no take-out is
 * reported, not read as zero.
 */
import {
  DEFAULT_SETTINGS, SPOOL_VALUE_KEY, spoolReads, SPOOL_BLOCK_READS, decodeSpoolTakeoutTableFromValues, encodeSpoolTakeoutTableValues, executeCommand, fittingBody, planSegmentSplits, proposeSpools, resolveField, spoolAssignmentRefusal, spoolNumberSequence,
  spoolNumbers, spoolOfFitting, spoolSheetFieldPath, spoolSplitCommands, spoolTakeoff, withUpgradePolicy,
  type BimElement, type Command, type ModelState, type RunFitting, type RunSegment, type RunSize, type SpoolTakeoutTable,
} from "../src";
import { hostedHalfLength } from "../src/routing/pipe/geometry";
import { resolveFitting } from "../src/routing/fittings/library";

const FT = 304.8;
const IN = 25.4;
const STEEL = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "steel", spec: "sch40" });
const SYS = { id: "chws", kind: "chilled_water_supply" as const, name: "Chilled Water Supply" };

function commit(m: ModelState, c: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return r.model;
}

/**
 * A 4 in. steel header, 20 ft east then 10 ft north at 2.5 m (h-s1, elbow
 * h-f1, h-s2), with a 2 in. branch off a tee 10 ft along h-s1, 5 ft south (b-s1).
 */
function header(): ModelState {
  let m: ModelState = { modelId: "spools", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "h", levelId: "lvl-1", domain: "pipe", size: STEEL(4), elevationMm: 2500, system: SYS, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 10 * FT }] });
  m = commit(m, { type: "route_run", idPrefix: "b", levelId: "lvl-1", domain: "pipe", size: STEEL(2), system: SYS, from: { kind: "run_branch", segmentId: "h-s1" }, points: [{ x: 10 * FT, y: 0 }, { x: 10 * FT, y: -5 * FT }] });
  return m;
}

const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return el;
};
const teeOf = (m: ModelState): RunFitting => {
  const tee = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "h-s1");
  if (!tee) throw new Error("no tee on h-s1");
  return tee;
};
const assign = (m: ModelState, spools: readonly { number: string; segmentIds: readonly string[] }[]) =>
  spools.reduce((acc, s) => commit(acc, { type: "set_element_values", elementIds: [...s.segmentIds], values: { [SPOOL_VALUE_KEY]: s.number } }), m);

let base: ModelState;
beforeAll(() => {
  base = header();
});

describe("the hand-worked header", () => {
  it("routes the runs this test reasons about", () => {
    expect(seg(base, "h-s1").links.end?.elementId).toBe("h-f1");
    expect(seg(base, "h-s2").links.start?.elementId).toBe("h-f1");
    expect(seg(base, "b-s1").links.start?.elementId).toBe(teeOf(base).id);
    expect(base.elements["h-f1"]).toMatchObject({ kind: "run_fitting", fittingType: "elbow" });
  });
});

describe("proposeSpools", () => {
  const ids = ["h-s1", "h-s2", "b-s1"];

  it("splits at the branch: the tee stays with the header, the branch is its own spool", () => {
    const p = proposeSpools(base.elements, { segmentIds: ids });
    expect(p.problems).toEqual([]);
    expect(p.spools.map((s) => [s.number, s.segmentIds, s.fittingIds])).toEqual([
      ["SP-101", ["b-s1"], []],
      ["SP-102", ["h-s1", "h-s2"], ["h-f1", teeOf(base).id].sort()],
    ]);
    expect(p.spools[1]?.centrelineMm).toBeCloseTo(30 * FT, 6);
  });

  it("keeps a spool that reaches the maximum exactly, and starts a new one just past it", () => {
    // 5 ft + 20 ft = exactly 25 ft: one spool. The 10 ft leg after the elbow passes it.
    const exact = proposeSpools(base.elements, { segmentIds: ids, maxLengthMm: 25 * FT, splitAtBranches: false, startNumber: "CHW-01" });
    expect(exact.spools.map((s) => [s.number, s.segmentIds])).toEqual([["CHW-01", ["b-s1", "h-s1"]], ["CHW-02", ["h-s2"]]]);
    // The elbow goes with the spool on its first port (h-s1); the other side of it is a field joint.
    expect(exact.spools[0]?.fittingIds).toContain("h-f1");
    expect(exact.spools[1]?.fittingIds).toEqual([]);
    const under = proposeSpools(base.elements, { segmentIds: ids, maxLengthMm: 25 * FT - 1, splitAtBranches: false });
    expect(under.spools.map((s) => s.segmentIds)).toEqual([["b-s1"], ["h-s1"], ["h-s2"]]);
    expect(under.problems).toEqual([]);
  });

  it("reports a segment longer than the maximum and never cuts it", () => {
    const p = proposeSpools(base.elements, { segmentIds: ids, maxLengthMm: 15 * FT });
    expect(p.problems).toEqual([expect.objectContaining({ code: "longer_than_max", elementIds: ["h-s1"] })]);
    expect(p.spools.flatMap((s) => s.segmentIds).sort()).toEqual(ids.slice().sort());
  });

  it("names ids it can't spool, and an empty list proposes nothing", () => {
    const p = proposeSpools(base.elements, { segmentIds: ["h-s1", "gone-1", "lvl-1"] });
    expect(p.problems.map((x) => [x.code, x.elementIds])).toEqual([["not_found", ["gone-1"]], ["not_pipe", ["lvl-1"]]]);
    expect(proposeSpools(base.elements, { segmentIds: [] })).toEqual({ spools: [], skippedNumbers: [], problems: [] });
  });

  it("passes over a number another segment already carries", () => {
    const m = assign(base, [{ number: "SP-101", segmentIds: ["h-s2"] }]);
    const p = proposeSpools(m.elements, { segmentIds: ["b-s1"] });
    expect(p.spools.map((s) => s.number)).toEqual(["SP-102"]);
    expect(p.skippedNumbers).toEqual(["SP-101"]);
  });

  it("refuses a bad first number or maximum", () => {
    expect(() => proposeSpools(base.elements, { segmentIds: ids, startNumber: "SP" })).toThrow(/end in digits/);
    expect(() => proposeSpools(base.elements, { segmentIds: ids, startNumber: "SP 1" })).toThrow(/can't be a spool number/);
    expect(() => proposeSpools(base.elements, { segmentIds: ids, maxLengthMm: 0 })).toThrow(/more than 0/);
    expect(spoolNumberSequence("SP-009")(2)).toBe("SP-011");
  });
});

describe("storing spools", () => {
  it("refuses to move a segment out of another spool, a number already in use, and bad input", () => {
    const m = assign(base, [{ number: "SP-101", segmentIds: ["h-s1", "h-s2"] }]);
    expect(spoolAssignmentRefusal(m.elements, [{ number: "SP-102", segmentIds: ["h-s2"] }])?.message).toMatch(/h-s2 is already in spool SP-101/);
    expect(spoolAssignmentRefusal(m.elements, [{ number: "SP-101", segmentIds: ["b-s1"] }])?.message).toMatch(/SP-101 is already on h-s1, h-s2/);
    // The same spool again, with all its segments, is fine (nothing changes).
    expect(spoolAssignmentRefusal(m.elements, [{ number: "SP-101", segmentIds: ["h-s1", "h-s2"] }])).toBeNull();
    expect(spoolAssignmentRefusal(m.elements, [{ number: "SP-103", segmentIds: [] }])?.message).toMatch(/no segments/);
    expect(spoolAssignmentRefusal(m.elements, [{ number: "SP-103", segmentIds: ["nope"] }])?.message).toMatch(/nope isn't a pipe or duct segment/);
    expect(spoolAssignmentRefusal(m.elements, [{ number: "SP-103", segmentIds: ["b-s1"] }, { number: "SP-104", segmentIds: ["b-s1"] }])?.message).toMatch(/listed in spool SP-103 and spool SP-104/);
  });
});

describe("spoolTakeoff", () => {
  let m: ModelState;
  beforeAll(() => {
    m = assign(base, [{ number: "SP-101", segmentIds: ["h-s1", "h-s2"] }, { number: "SP-102", segmentIds: ["b-s1"] }]);
  });

  it("cuts centre to centre less each take-out: the hand-worked lengths", () => {
    const elbow = m.elements["h-f1"] as RunFitting;
    // A short-radius steel elbow: R = 1.0 x OD (4 in. schedule 40 is 114.3 mm OD), take-out R tan 45° = 114.3 mm.
    expect(elbow.family).toBe("pipe.water.elbow_90");
    const elbowTakeout = 114.3;
    expect(fittingBody(m.elements, elbow).takeoffs.a).toBeCloseTo(elbowTakeout, 6);
    const tee = teeOf(m);
    const rf = resolveFitting(m.elements[SYS.id] as never, tee);
    if (!rf) throw new Error("tee has no family");
    const half = hostedHalfLength(m.elements, tee, rf);
    expect(half).toBeGreaterThan(0);

    const t = spoolTakeoff(m.elements, "SP-101");
    expect(t.problems).toEqual([]);
    expect(t.pieces.map((p) => [p.segmentId, p.piece])).toEqual([["h-s1", 1], ["h-s1", 2], ["h-s2", 1]]);
    const [p1, p2, p3] = t.pieces;
    // h-s1: the tee at 10 ft takes its run length out of the middle; the elbow takes 114.3 mm off the far end.
    expect(p1?.cutLengthMm).toBeCloseTo(10 * FT - half, 6);
    expect(p2?.cutLengthMm).toBeCloseTo(10 * FT - half - elbowTakeout, 6);
    // h-s2: 10 ft less the elbow's 114.3 mm.
    expect(p3?.cutLengthMm).toBeCloseTo(10 * FT - elbowTakeout, 6);
    expect(t.totalCutLengthMm).toBeCloseTo(30 * FT - 2 * half - 2 * elbowTakeout, 6);
    expect(t.fittingIds).toEqual(["h-f1", tee.id].sort());
    expect(t.systems).toEqual([{ id: SYS.id, name: SYS.name }]);
  });

  it("counts each joint once: shop inside the spool, field where it meets another, open at free ends", () => {
    const a = spoolTakeoff(m.elements, "SP-101");
    // Elbow to both legs (2), the tee's run ends (2); the tee's branch outlet meets SP-102; two free ends.
    expect([a.joints.shop, a.joints.field, a.joints.open]).toEqual([4, 1, 2]);
    const tee = teeOf(m);
    expect(a.joints.list.filter((j) => j.kind === "field")).toEqual([{ kind: "field", at: `${tee.id} ${tee.ports[0]?.id}`, to: "b-s1", toSpool: "SP-102" }]);
    const b = spoolTakeoff(m.elements, "SP-102");
    expect([b.joints.shop, b.joints.field, b.joints.open]).toEqual([0, 1, 1]);
    expect(b.fittingIds).toEqual([]);
    expect(b.pieces[0]?.cutLengthMm).toBeCloseTo(5 * FT - (fittingBody(m.elements, tee).takeoffs[tee.ports[0]?.id ?? ""] ?? NaN), 6);
  });

  it("cuts centre to centre with no take-out when asked", () => {
    const t = spoolTakeoff(m.elements, "SP-101", { cutRule: "centre" });
    for (const p of t.pieces) expect(p.cutLengthMm).toBeCloseTo(10 * FT, 6);
    expect(t.cutRule).toBe("centre");
  });

  it("reports a fitting with no take-out to read, and still cuts the rest", () => {
    // The elbow's family and system are both gone: no fitting type resolves for it.
    const elbow = m.elements["h-f1"] as RunFitting;
    const broken: Record<string, BimElement> = { ...m.elements, "h-f1": { ...elbow, family: "nobody.elbow", systemId: "gone-system" as never } };
    const t = spoolTakeoff(broken, "SP-101");
    expect(t.problems.map((p) => [p.code, p.elementIds])).toEqual([["unknown_family", ["h-f1"]], ["missing_takeout", ["h-f1"]]]);
    expect(t.pieces.find((p) => p.segmentId === "h-s2")?.cutLengthMm).toBeCloseTo(10 * FT, 6);
  });

  it("refuses mixed pipe+duct in the same spool, unsupported conduit, and a number no segment carries", () => {
    const duct = commit(m, { type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 300 }, elevationMm: 3000, system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: 0, y: 5000 }, { x: 3000, y: 5000 }] });
    const mixed = commit(duct, { type: "set_element_values", elementIds: ["d-s1"], values: { [SPOOL_VALUE_KEY]: "SP-102" } });
    const tm = spoolTakeoff(mixed.elements, "SP-102");
    expect(tm.problems.map((p) => p.code)).toEqual(["mixed_domain"]);
    expect(tm.pieces).toEqual([]);
    expect(tm.totalCutLengthMm).toBe(0);
    expect(spoolAssignmentRefusal(duct.elements, [{ number: "MIX-1", segmentIds: ["b-s1", "d-s1"] }])?.code).toBe("mixed_domain");

    const withConduit = commit(m, {
      type: "route_run", idPrefix: "c", levelId: "lvl-1", domain: "conduit", size: { shape: "conduit", tradeSizeMm: 25.4, conduitType: "emt" },
      elevationMm: 2800, system: { id: "elec", kind: "power", name: "Power" }, points: [{ x: 0, y: 6000 }, { x: 3000, y: 6000 }],
    });
    const markedConduit = commit(withConduit, { type: "set_element_values", elementIds: ["c-s1"], values: { [SPOOL_VALUE_KEY]: "SP-102" } });
    const tc = spoolTakeoff(markedConduit.elements, "SP-102");
    expect(tc.problems.map((p) => [p.code, p.elementIds])).toEqual([["not_pipe", ["c-s1"]]]);
    expect(tc.pieces.map((p) => p.segmentId)).toEqual(["b-s1"]);

    expect(spoolTakeoff(m.elements, "SP-999").problems.map((p) => p.code)).toEqual(["not_found"]);
    expect(spoolNumbers(m.elements)).toEqual(["SP-101", "SP-102"]);
    expect(spoolNumbers(mixed.elements, { systemId: "sa" })).toEqual(["SP-102"]);
  });

  it("follows the model: a fitting goes with its host or its first port, and a moved end changes the cut", () => {
    expect(spoolOfFitting(m.elements, teeOf(m))).toBe("SP-101");
    expect(spoolOfFitting(m.elements, m.elements["h-f1"] as RunFitting)).toBe("SP-101");
    const path = spoolSheetFieldPath("SP-101");
    expect(path).toBe("spool_sheet.SP_101");
    const before = resolveField(m.elements, SYS.id, path).text;
    expect(before).toContain("SPOOL SP-101 · Chilled Water Supply · 3 pieces");
    expect(before).toContain("JOINTS: 4 shop, 1 field, 2 open ends");
    // Stretch the north leg by a foot: its cut grows by exactly that.
    const stretched = commit(m, { type: "drag_run", elementId: "h-s2", delta: { x: 0, y: FT, z: 0 }, grip: "end" });
    const longer = spoolTakeoff(stretched.elements, "SP-101").pieces.find((p) => p.segmentId === "h-s2");
    expect(longer?.cutLengthMm).toBeCloseTo(11 * FT - 114.3, 6);
    expect(resolveField(stretched.elements, SYS.id, path).text).not.toBe(before);
    // The schedule lists both spools on the system; anything else reads nothing.
    expect(resolveField(m.elements, SYS.id, "spool_schedule").text.split("\n")).toEqual([
      expect.stringMatching(/^SP-101 · 3 pieces, .* · 2 fittings · joints 4 shop, 1 field, 2 open · OK$/),
      expect.stringMatching(/^SP-102 · 1 piece, .* · 0 fittings · joints 0 shop, 1 field, 1 open · OK$/),
      expect.stringMatching(/^2 spools, .* of pipe\.$/),
    ]);
    expect(resolveField(m.elements, "h-s1", path).text).toBe("");
  });
});

it("keeps a continuous tube out of straight cut lists and tangent joints", () => {
  const model = commit(base, {
    type: "route_run", idPrefix: "pex", levelId: "lvl-1", domain: "pipe", elevationMm: 1000,
    size: { shape: "pipe", nominalMm: IN / 2, material: "pex" },
    fittings: { pipe_elbow_90: { family: "pipe.water.pex_bend_90", params: { r_over_d: 8 } } },
    system: { id: "cold", kind: "domestic_cold_water", name: "Cold water" },
    points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }],
  });
  const segmentIds = ["pex-s1", "pex-s2"];
  const assignments = [{ number: "P1", segmentIds }];
  expect(proposeSpools(model.elements, { segmentIds }).spools).toEqual([]);
  expect(spoolAssignmentRefusal(model.elements, assignments)?.code).toBe("continuous_bend");
  const existing = assign(model, assignments);
  for (const cutRule of ["takeout", "centre"] as const) {
    const result = spoolTakeoff(existing.elements, "P1", { cutRule });
    expect(result.problems.map((p) => p.code)).toEqual(["continuous_bend", "continuous_bend"]);
    expect(result).toMatchObject({ pieces: [], fittings: [], joints: { shop: 0, field: 0 } });
  }
});

it("reads the systems and fittings of all members of a mixed spool", () => {
  const second = commit(base, {
    type: "route_run", idPrefix: "ret", levelId: "lvl-1", domain: "pipe", elevationMm: 1000,
    size: STEEL(4), system: { id: "ret", kind: "chilled_water_return", name: "Return" },
    points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }],
  });
  const { elements } = assign(second, [{ number: "AB", segmentIds: ["h-s1", "ret-s1", "ret-s2"] }]);
  const subject = elements[SYS.id]!;
  expect(spoolReads(elements, subject.id)).toEqual(expect.arrayContaining(["ret", "ret-f1"]));
  expect(SPOOL_BLOCK_READS.couldRead?.(elements, subject.id, elements["ret-f1"]!)).toBe(true);
});

it("preserves all significant digits and refuses a number past the limit", () => {
  const next = spoolNumberSequence("SP-9007199254740992");
  expect(next(1)).toBe("SP-9007199254740993");
  expect(() => spoolNumberSequence("9".repeat(32))(1)).toThrow(RangeError);
});

describe("splitting an over-long segment when proposing spools", () => {
  const ids = ["h-s1", "h-s2", "b-s1"];

  it("plans legal field-joint splits clear of hosted branches and applies cleanly via split_run", () => {
    // h-s1 is 20 ft with a hosted tee right at 10 ft; maxLength is 15 ft.
    const p = proposeSpools(base.elements, { segmentIds: ids, maxLengthMm: 15 * FT, splitLongSegments: true });
    expect(p.problems).toEqual([]);
    expect(p.splits).toHaveLength(1);
    const split = p.splits![0]!;
    expect(split.segmentId).toBe("h-s1");
    expect(split.atMm).toHaveLength(1);
    // Split station must stay clear of the tee at 10 ft (3048 mm) while keeping both halves <= 15 ft.
    expect(Math.abs(split.atMm[0]! - 10 * FT)).toBeGreaterThanOrEqual(100);
    for (const len of split.pieceLengthsMm) expect(len).toBeLessThanOrEqual(15 * FT + 1e-3);
    expect(split.pieceLengthsMm[0]! + split.pieceLengthsMm[1]!).toBeCloseTo(20 * FT, 2);
    expect(split.points[0]).toEqual({ x: Math.round(split.atMm[0]! * 1000) / 1000, y: 0, z: 2500 });
    expect(split.resultingSegmentIds).toEqual(["h-s1", `${split.idPrefixes[0]}-s1`]);
    // Every proposed spool stays at or under 15 ft.
    for (const s of p.spools) expect(s.centrelineMm).toBeLessThanOrEqual(15 * FT + 1e-3);

    // Applying spoolSplitCommands then tagging spools commits cleanly with zero errors.
    let m = base;
    for (const cmd of spoolSplitCommands(p.splits!)) m = commit(m, cmd);
    expect(spoolAssignmentRefusal(m.elements, p.spools)).toBeNull();
    m = assign(m, p.spools);
    const allSegs = p.spools.flatMap((s) => s.segmentIds);
    expect(allSegs).toContain("h-s1");
    expect(allSegs).toContain(split.resultingSegmentIds[1]);
    // Hosted tee stayed alive on whichever half contains station 10 ft.
    const tee = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "tee");
    expect(tee?.host?.segmentId).toBeDefined();
    expect(split.resultingSegmentIds).toContain(tee!.host!.segmentId);
    // Each resulting spool computes clean take-offs with no problems.
    for (const s of p.spools) {
      expect(spoolTakeoff(m.elements, s.number).problems).toEqual([]);
    }
  });

  it("plans multiple splits on a 45 ft straight run when maxLength is 15 ft", () => {
    let m = commit(base, {
      type: "route_run", idPrefix: "long", levelId: "lvl-1", domain: "pipe", size: STEEL(4), elevationMm: 2500, system: SYS,
      points: [{ x: 0, y: 8000 }, { x: 45 * FT, y: 8000 }],
    });
    const p = proposeSpools(m.elements, { segmentIds: ["long-s1"], maxLengthMm: 15 * FT, splitLongSegments: true });
    expect(p.problems).toEqual([]);
    expect(p.splits).toHaveLength(1);
    expect(p.splits![0]!.atMm).toHaveLength(2);
    expect(p.splits![0]!.pieceLengthsMm).toEqual([15 * FT, 15 * FT, 15 * FT]);
    expect(p.spools).toHaveLength(3);
    for (const cmd of spoolSplitCommands(p.splits!)) m = commit(m, cmd);
    m = assign(m, p.spools);
    for (const s of p.spools) {
      const t = spoolTakeoff(m.elements, s.number);
      expect(t.problems).toEqual([]);
      expect(t.totalCutLengthMm).toBeCloseTo(15 * FT, 2);
    }
  });

  it("reports longer_than_max cleanly when no legal split clears end clearances", () => {
    const seg1 = seg(base, "h-s1");
    const plan = planSegmentSplits(base.elements, seg1, 50, DEFAULT_SETTINGS);
    expect(plan.split).toBeNull();
    expect(plan.problem?.code).toBe("longer_than_max");
  });
});

describe("fabricator cut rule and take-out override table", () => {
  let m: ModelState;
  beforeAll(() => {
    m = assign(base, [{ number: "SP-101", segmentIds: ["h-s1", "h-s2"] }, { number: "SP-102", segmentIds: ["b-s1"] }]);
  });

  it("computes exact hand-worked cut lengths from an explicit fabricator table with weld gap", () => {
    const table: SpoolTakeoutTable = {
      name: "Shop Standard A",
      weldGapMm: 3,
      entries: [
        { fittingType: "elbow", nominalMm: 4 * IN, takeoutMm: 152.4 }, // 6 in. long-radius elbow
        { fittingType: "tee", nominalMm: 4 * IN, branchNominalMm: 2 * IN, takeoutMm: 90, runHalfMm: 105 },
      ],
    };
    const a = spoolTakeoff(m.elements, "SP-101", { cutRule: "fabricator", takeoutTable: table });
    expect(a.problems).toEqual([]);
    expect(a.cutRule).toBe("fabricator");
    expect(a.takeoutTableName).toBe("Shop Standard A");
    expect(a.pieces.map((p) => p.pieceMark)).toEqual(["P1", "P2", "P3"]);
    expect(a.fittings.map((f) => f.mark)).toEqual(["F1", "F2"]);
    // h-s1 piece 1: 10 ft - (105 + 3)
    expect(a.pieces[0]?.cutLengthMm).toBeCloseTo(10 * FT - 108, 6);
    // h-s1 piece 2: 10 ft - (105 + 3) - (152.4 + 3)
    expect(a.pieces[1]?.cutLengthMm).toBeCloseTo(10 * FT - 108 - 155.4, 6);
    // h-s2 piece 1: 10 ft - (152.4 + 3)
    expect(a.pieces[2]?.cutLengthMm).toBeCloseTo(10 * FT - 155.4, 6);
    // Branch SP-102: 5 ft - (90 + 3)
    const b = spoolTakeoff(m.elements, "SP-102", { cutRule: "fabricator", takeoutTable: table });
    expect(b.problems).toEqual([]);
    expect(b.pieces[0]?.cutLengthMm).toBeCloseTo(5 * FT - 93, 6);
  });

  it("reports missing_takeout in fabricator mode instead of inventing numbers or silently falling back", () => {
    const partialTable: SpoolTakeoutTable = {
      entries: [{ fittingType: "elbow", nominalMm: 4 * IN, takeoutMm: 152.4 }],
    };
    const t = spoolTakeoff(m.elements, "SP-101", { cutRule: "fabricator", takeoutTable: partialTable });
    // Tee is omitted from the fabricator table: reported as missing_takeout, cut to centre at tee.
    expect(t.problems.map((p) => [p.code, p.elementIds])).toEqual([["missing_takeout", [teeOf(m).id]]]);
    expect(t.pieces[0]?.cutLengthMm).toBeCloseTo(10 * FT, 6);
    expect(t.pieces[2]?.cutLengthMm).toBeCloseTo(10 * FT - 152.4, 6);

    // No table at all in fabricator mode reports every fitting cleanly.
    const empty = spoolTakeoff(m.elements, "SP-101", { cutRule: "fabricator" });
    expect(empty.problems.map((p) => p.code)).toEqual(["missing_takeout", "missing_takeout"]);
  });

  it("allows partial overrides under default takeout rule while keeping model take-outs for other fittings", () => {
    const overrideElbowOnly: SpoolTakeoutTable = {
      entries: [{ family: "pipe.water.elbow_90", nominalMm: 4 * IN, takeoutMm: 160 }],
    };
    const t = spoolTakeoff(m.elements, "SP-101", { cutRule: "takeout", takeoutTable: overrideElbowOnly });
    expect(t.problems).toEqual([]);
    const tee = teeOf(m);
    const rf = resolveFitting(m.elements[SYS.id] as never, tee)!;
    const modelTeeHalf = hostedHalfLength(m.elements, tee, rf);
    expect(t.pieces[0]?.cutLengthMm).toBeCloseTo(10 * FT - modelTeeHalf, 6);
    expect(t.pieces[2]?.cutLengthMm).toBeCloseTo(10 * FT - 160, 6);
  });

  it("stores fabricator tables on the system (chunked if > 400 chars) and resolves {spool_sheet.*.fabricator} live", () => {
    const table: SpoolTakeoutTable = {
      name: "Shop B",
      entries: [
        { fittingType: "elbow", nominalMm: 4 * IN, takeoutMm: 152.4 },
        { fittingType: "tee", nominalMm: 4 * IN, takeoutMm: 100, runHalfMm: 110 },
      ],
    };
    const stored = commit(m, { type: "set_element_values", elementIds: [SYS.id], values: encodeSpoolTakeoutTableValues(table) });
    const path = spoolSheetFieldPath("SP-101", "fabricator");
    expect(path).toBe("spool_sheet.SP_101.fabricator");
    const text = resolveField(stored.elements, SYS.id, path).text;
    expect(text).toContain("fabricator take-out table (Shop B)");
    expect(text).toContain("P1.");
    expect(text).toContain("F1.");
    expect(text).toContain("CHECK: nothing to report.");

    // Large table chunks cleanly across multiple keys and round-trips identically.
    const large: SpoolTakeoutTable = {
      name: "Full Shop Book",
      entries: Array.from({ length: 12 }, (_, i) => ({ family: `pipe.custom.elbow_type_${i}`, nominalMm: Math.round((i + 1) * IN * 1000) / 1000, takeoutMm: (i + 1) * 35 })),
    };
    const encoded = encodeSpoolTakeoutTableValues(large);
    expect(Object.keys(encoded).length).toBeGreaterThan(1);
    const decoded = decodeSpoolTakeoutTableFromValues(encoded as Record<string, string>);
    expect(decoded).toEqual(large);

    // Invalid tables are refused.
    expect(() => spoolTakeoff(m.elements, "SP-101", { cutRule: "fabricator", takeoutTable: { entries: [{ takeoutMm: 10 }] } })).toThrow(/family or a fittingType/);
    expect(() => spoolTakeoff(m.elements, "SP-101", { cutRule: "fabricator", takeoutTable: { entries: [{ fittingType: "elbow", takeoutMm: -5 }] } })).toThrow(/non-negative/);
  });
});

describe("duct spools (rectangular, round, transitions, taps, over-long splitting & fabricator tables)", () => {
  const DUCT_SYS = { id: "sa-1", kind: "supply_air" as const, name: "Supply Air 1" };
  const RECT = (wMm: number, hMm: number): RunSize => ({ shape: "rect", width: wMm, height: hMm });
  const ROUND = (dMm: number): RunSize => ({ shape: "round", diameter: dMm });

  /**
   * Rectangular 600x300 mm supply main: 4500 mm east -> 90° smooth radius elbow -> 2400 mm north,
   * with a 300Ø round branch off a conical tap at 2000 mm along the trunk (2000 mm south).
   */
  function ductNetwork(): ModelState {
    let m: ModelState = { modelId: "duct-spools", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "route_run", idPrefix: "dm", levelId: "lvl-1", domain: "duct", size: RECT(600, 300), elevationMm: 3000,
      system: DUCT_SYS, points: [{ x: 0, y: 0 }, { x: 4500, y: 0 }, { x: 4500, y: 2400 }],
    });
    m = commit(m, {
      type: "route_run", idPrefix: "db", levelId: "lvl-1", domain: "duct", size: ROUND(300),
      system: DUCT_SYS, from: { kind: "run_branch", segmentId: "dm-s1" }, points: [{ x: 2000, y: 0 }, { x: 2000, y: -2000 }],
    });
    return m;
  }

  it("proposes, tags and computes hand-worked take-offs for rectangular and round duct spools", () => {
    const m0 = ductNetwork();
    const tap = Object.values(m0.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "dm-s1")!;
    expect(tap).toBeDefined();
    const elbow = m0.elements["dm-f1"] as RunFitting;
    // 600x300 smooth radius elbow (r/W = 1.0): takeoff = 600 * tan(45°) = 600 mm on each port.
    const elbowTakeout = fittingBody(m0.elements, elbow).takeoffs.a!;
    expect(elbowTakeout).toBeCloseTo(600, 6);
    const tapTakeout = fittingBody(m0.elements, tap).takeoffs[tap.ports[0]!.id]!;
    expect(tapTakeout).toBeCloseTo(101.6, 6);

    const p = proposeSpools(m0.elements, { segmentIds: ["dm-s1", "dm-s2", "db-s1"], startNumber: "DS-101", units: "metric" });
    expect(p.problems).toEqual([]);
    expect(p.spools.map((s) => [s.number, s.domain, s.segmentIds, s.fittingIds])).toEqual([
      ["DS-101", "duct", ["db-s1"], []],
      ["DS-102", "duct", ["dm-s1", "dm-s2"], ["dm-f1", tap.id].sort()],
    ]);
    expect(spoolAssignmentRefusal(m0.elements, p.spools)).toBeNull();
    const m = assign(m0, p.spools);

    // Rectangular trunk spool DS-102: continuous trunk (not split by tap!) + north leg, minus 600 mm elbow take-out on each leg.
    const trunk = spoolTakeoff(m.elements, "DS-102", { units: "metric" });
    expect(trunk.problems).toEqual([]);
    expect(trunk.domain).toBe("duct");
    expect(trunk.pieces).toHaveLength(2);
    expect(trunk.pieces[0]).toMatchObject({
      pieceMark: "P1", segmentId: "dm-s1", shape: "rect", size: "600x300", nominalMm: 0, widthMm: 600, heightMm: 300,
    });
    expect(trunk.pieces[0]?.cutLengthMm).toBeCloseTo(4500 - 600, 6);
    expect(trunk.pieces[1]).toMatchObject({
      pieceMark: "P2", segmentId: "dm-s2", shape: "rect", size: "600x300", nominalMm: 0, widthMm: 600, heightMm: 300,
    });
    expect(trunk.pieces[1]?.cutLengthMm).toBeCloseTo(2400 - 600, 6);
    // Shop joints: dm-s1 end -> dm-f1 (1), dm-s2 start -> dm-f1 (1), hosted tap on dm-s1 (1) = 3 shop.
    // Field joints: tap outlet -> db-s1 (DS-101) = 1 field. Open ends: dm-s1 start, dm-s2 end = 2 open.
    expect([trunk.joints.shop, trunk.joints.field, trunk.joints.open]).toEqual([3, 1, 2]);
    expect(trunk.joints.list.filter((j) => j.kind === "field")).toEqual([
      { kind: "field", at: `${tap.id} ${tap.ports[0]!.id}`, to: "db-s1", toSpool: "DS-101" },
    ]);

    // Round branch spool DS-101: starts at the 600 mm trunk's outer side face (y = -300, length 1700 mm) less conical tap's 101.6 mm collar depth.
    const branch = spoolTakeoff(m.elements, "DS-101", { units: "metric" });
    expect(branch.problems).toEqual([]);
    expect(branch.domain).toBe("duct");
    expect(branch.pieces).toHaveLength(1);
    expect(branch.pieces[0]).toMatchObject({
      pieceMark: "P1", segmentId: "db-s1", shape: "round", size: "300Ø", nominalMm: 0, diameterMm: 300,
    });
    expect(branch.pieces[0]?.cutLengthMm).toBeCloseTo(1700 - 101.6, 6);
    expect([branch.joints.shop, branch.joints.field, branch.joints.open]).toEqual([0, 1, 1]);

    // Live sheet, schedule, and segment fab.spool field resolve cleanly with "of duct".
    const sheetText = resolveField(m.elements, DUCT_SYS.id, spoolSheetFieldPath("DS-102"), { unitSystem: "metric" }).text;
    expect(sheetText).toContain("SPOOL DS-102 · Supply Air 1 · 2 pieces");
    expect(sheetText).toContain("of duct");
    expect(sheetText).toContain("P1. 600x300 · cut");
    expect(sheetText).toContain("JOINTS: 3 shop, 1 field, 2 open ends");
    expect(sheetText).toContain("CHECK: nothing to report.");
    const schedText = resolveField(m.elements, DUCT_SYS.id, "spool_schedule", { unitSystem: "metric" }).text;
    expect(schedText).toMatch(/2 spools, .* of duct\.$/);
    expect(resolveField(m.elements, "dm-s1", SPOOL_VALUE_KEY).text).toBe("DS-102");
    expect(resolveField(m.elements, "db-s1", SPOOL_VALUE_KEY).text).toBe("DS-101");
  });

  it("splits over-long straight duct runs to 1.5 m sheet-metal joint limits clear of hosted taps", () => {
    let m = ductNetwork();
    // Add a clean 4.5 m round straight duct to split into three exact 1.5 m joints.
    m = commit(m, {
      type: "route_run", idPrefix: "rd", levelId: "lvl-1", domain: "duct", size: ROUND(250), elevationMm: 3000,
      system: DUCT_SYS, points: [{ x: 0, y: 4000 }, { x: 4500, y: 4000 }],
    });
    const p = proposeSpools(m.elements, {
      segmentIds: ["dm-s1", "rd-s1"], maxLengthMm: 1500, splitLongSegments: true, startNumber: "DS-201", units: "metric",
    });
    expect(p.problems).toEqual([]);
    expect(p.splits).toHaveLength(2);
    const rdSplit = p.splits!.find((s) => s.segmentId === "rd-s1")!;
    expect(rdSplit.atMm).toEqual([1500, 3000]);
    expect(rdSplit.pieceLengthsMm).toEqual([1500, 1500, 1500]);
    // dm-s1 (4500 mm) has a hosted tap at 2000 mm and an elbow (600 mm takeoff) at 4500 mm; every split clears both.
    const dmSplit = p.splits!.find((s) => s.segmentId === "dm-s1")!;
    for (const s of dmSplit.atMm) expect(Math.abs(s - 2000)).toBeGreaterThanOrEqual(DEFAULT_SETTINGS.tapEndClearanceMm);
    for (const sp of p.spools) expect(sp.centrelineMm).toBeLessThanOrEqual(1500 + 1e-3);

    // Committing planned splits + assigning spools produces zero validation or take-off errors.
    for (const cmd of spoolSplitCommands(p.splits!)) m = commit(m, cmd);
    expect(spoolAssignmentRefusal(m.elements, p.spools)).toBeNull();
    m = assign(m, p.spools);
    for (const sp of p.spools) {
      const t = spoolTakeoff(m.elements, sp.number, { units: "metric" });
      expect(t.problems).toEqual([]);
      expect(t.domain).toBe("duct");
    }
  });

  it("handles duct transitions, fabricator take-out matching by width/height/diameter, and refuses missing fabricator rows", () => {
    let m = ductNetwork();
    // Resize the far half of dm-s2 from 600x300 down to 400x250 via resize_stretch to insert a real concentric transition.
    m = commit(m, {
      type: "resize_stretch", idPrefix: "tr", segmentIds: ["dm-s2"], fromMm: 1400, toMm: 2400, size: RECT(400, 250),
    });
    const transition = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition")!;
    expect(transition).toBeDefined();
    const trSegments = Object.values(m.elements)
      .filter((e): e is RunSegment => e.kind === "run_segment" && e.systemId === DUCT_SYS.id && e.id !== "db-s1")
      .map((s) => s.id);
    const p = proposeSpools(m.elements, { segmentIds: trSegments, startNumber: "DT-101", units: "metric" });
    expect(p.problems).toEqual([]);
    expect(p.spools).toHaveLength(1);
    expect(p.spools[0]!.fittingIds).toContain(transition.id);
    m = assign(m, p.spools);

    // Default model take-out: transition takes its body length off the smaller downstream leg and 0 off the near leg.
    const modelT = spoolTakeoff(m.elements, "DT-101", { units: "metric" });
    expect(modelT.problems).toEqual([]);
    expect(modelT.fittings.some((f) => f.id === transition.id && f.fittingType === "transition")).toBe(true);
    // Largest cross-section (600x300) pieces come before the smaller (400x250) piece.
    expect(modelT.pieces[0]?.size).toBe("600x300");
    expect(modelT.pieces[modelT.pieces.length - 1]?.size).toBe("400x250");

    // Fabricator table matched by rectangular widthMm x heightMm and fittingType.
    const fabTable: SpoolTakeoutTable = {
      name: "SMACNA Shop 1",
      entries: [
        { fittingType: "elbow", widthMm: 600, heightMm: 300, takeoutMm: 450 },
        { fittingType: "transition", widthMm: 600, heightMm: 300, takeoutMm: 0, portTakeoutsMm: { a: 0, b: 300 } },
      ],
    };
    const fabT = spoolTakeoff(m.elements, "DT-101", { cutRule: "fabricator", takeoutTable: fabTable, units: "metric" });
    expect(fabT.problems).toEqual([]);
    expect(fabT.takeoutTableName).toBe("SMACNA Shop 1");
    expect(fabT.pieces.find((x) => x.segmentId === "dm-s1")?.cutLengthMm).toBeCloseTo(4500 - 450, 6);

    // Omitting the transition from the fabricator table reports missing_takeout explicitly.
    const incomplete: SpoolTakeoutTable = { entries: [{ fittingType: "elbow", widthMm: 600, heightMm: 300, takeoutMm: 450 }] };
    const missing = spoolTakeoff(m.elements, "DT-101", { cutRule: "fabricator", takeoutTable: incomplete, units: "metric" });
    expect(missing.problems.map((x) => [x.code, x.elementIds])).toEqual([["missing_takeout", [transition.id]]]);
  });

  it("refuses flexible duct segments cleanly", () => {
    let m: ModelState = { modelId: "flex-spool", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "route_run", idPrefix: "fx", levelId: "lvl-1", domain: "duct", size: ROUND(200), elevationMm: 2700,
      system: DUCT_SYS, points: [{ x: 0, y: 0 }, { x: 1800, y: 0 }],
    });
    const fxSeg = seg(m, "fx-s1");
    const flexElements: Record<string, BimElement> = {
      ...m.elements,
      "fx-s1": { ...fxSeg, flex: { path: [{ x: 0, y: 0, z: 2700 }, { x: 900, y: 200, z: 2700 }, { x: 1800, y: 0, z: 2700 }] } },
    };
    const p = proposeSpools(flexElements, { segmentIds: ["fx-s1"] });
    expect(p.spools).toEqual([]);
    expect(p.problems.map((x) => x.code)).toEqual(["flexible"]);
    expect(spoolAssignmentRefusal(flexElements, [{ number: "DS-1", segmentIds: ["fx-s1"] }])?.code).toBe("flexible");
  });
});

/**
 * @jest-environment node
 *
 * One sail down to the ground: corner pulls into pinned masts and stays, and
 * the force each footing or ground anchor gets. The first cases are worked by
 * hand from a 3-4-5 triangle.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import {
  FABRIC_CALC,
  FABRIC_SHOWCASE_SAIL,
  addOnPack,
  carryMast,
  footingReaction,
  fourCornerNet,
  sailToGround,
  type SailToGround,
  type SailToGroundInput,
  type Vec3,
} from "../src";

const sum = (list: readonly Vec3[]): Vec3 => list.reduce<Vec3>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);
const near = (a: Vec3, b: Vec3, digits = 9) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? Number.NaN, digits));
const solved = (input: SailToGroundInput): SailToGround => {
  const r = sailToGround(input);
  if (!r.ok) throw new Error(r.reason);
  return r.ground;
};
const refusal = (input: unknown): string => {
  const r = sailToGround(input as SailToGroundInput);
  if (r.ok) throw new Error("expected a refusal");
  return r.reason;
};

describe("one mast and its stays, by hand", () => {
  const top: Vec3 = [0, 0, 4];
  const base: Vec3 = [0, 0, 0];

  it("3 kN sideways on a 4 m mast with a stay 3 m out: 5 kN in the stay, 4 kN down the mast", () => {
    const r = carryMast("M1", [3, 0, 0], top, base, [[-3, 0, 0]]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.mast.stays[0]?.tension_kN).toBeCloseTo(5, 12);
    expect(r.mast.compression_kN).toBeCloseTo(4, 12);
    near(r.mast.force_on_foot_kN, [0, 0, -4]);
    near(r.mast.stays[0]?.force_on_ground_kN ?? [0, 0, 0], [3, 0, 4]);
  });

  it("two stays share a pull that splits them evenly", () => {
    const r = carryMast("M1", [3, 0, 0], top, base, [[-3, 3, 0], [-3, -3, 0]]);
    if (!r.ok) throw new Error(r.reason);
    // Each stay takes 1.5 kN of the 3 kN: 1.5 * sqrt(34) / 3.
    for (const s of r.mast.stays) expect(s.tension_kN).toBeCloseTo((1.5 * Math.sqrt(34)) / 3, 12);
    expect(r.mast.compression_kN).toBeCloseTo(4, 12);
  });

  it("a leaning mast sends a sideways push to its foot, still with no moment", () => {
    const r = carryMast("M1", [3, 0, 0], top, [1, 0, 0], [[-3, 0, 0]]);
    if (!r.ok) throw new Error(r.reason);
    const stay = r.mast.stays[0];
    near(sum([r.mast.force_on_foot_kN, stay?.force_on_ground_kN ?? [0, 0, 0]]), [3, 0, 0]);
    expect(r.mast.force_on_foot_kN[0]).toBeGreaterThan(0);
  });

  it.each([
    ["no height", [3, 0, 0], [0, 0, 4], [[-3, 0, 0]], /height/i],
    ["a foot above the top", [3, 0, 0], [1, 0, 5], [[-3, 0, 0]], /height/i],
    ["a stay on the wrong side, which would have to push", [3, 0, 0], [0, 0, 0], [[3, 0, 0]], /push/i],
    ["one stay out of line with the pull", [3, 1, 0], [0, 0, 0], [[-3, 0, 0]], /1\.000 kN .*second stay/i],
    ["a stay along the mast", [3, 0, 0], [0, 0, 0], [[0, 0, 1]], /line/i],
    ["two stays in one plane with the mast", [3, 1, 0], [0, 0, 0], [[-3, 0, 0], [-6, 0, 0]], /plane/i],
    ["a stay with no length", [3, 0, 0], [0, 0, 0], [[0, 0, 4]], /length/i],
  ] as const)("refuses %s", (_name, pull, foot, stays, words) => {
    const r = carryMast("M1", pull as Vec3, top, foot as Vec3, stays as unknown as readonly Vec3[]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(words);
  });
});

describe("a whole sail", () => {
  it("puts the pull of every corner into the ground, balanced in force and moment", () => {
    const g = solved(FABRIC_SHOWCASE_SAIL);
    expect(g.masts).toHaveLength(2);
    expect(g.balanced).toBe(true);
    expect(g.maxForceError_kN).toBeLessThan(1e-9);
    expect(g.maxMomentError_kNm).toBeLessThan(1e-9);
    for (const m of g.masts) {
      expect(m.compression_kN).toBeGreaterThan(0);
      for (const s of m.stays) expect(s.tension_kN).toBeGreaterThan(0);
      // Each mast top, on its own: what comes down equals the corner's pull.
      near(sum([m.force_on_foot_kN, ...m.stays.map((s) => s.force_on_ground_kN)]), g.net.pull_on_anchor_kN[m.corner] ?? [0, 0, 0]);
    }
    // Two feet, four stay anchors, two corners someone else holds.
    expect(g.ground.map((p) => p.kind).sort()).toEqual(["held", "held", "mast_foot", "mast_foot", "stay", "stay", "stay", "stay"]);
    expect(new Set(g.ground.map((p) => p.id)).size).toBe(g.ground.length);
  });

  it("gives two places that read the same their own ids and labels, through the calc and a save", () => {
    const rename = (id: string) => (id === "A2" ? "M1 foot" : id);
    const net = FABRIC_SHOWCASE_SAIL.net;
    const input: SailToGroundInput = {
      ...FABRIC_SHOWCASE_SAIL,
      net: { ...net, anchors_m: Object.fromEntries(Object.entries(net.anchors_m).map(([id, p]) => [rename(id), p])), branches: net.branches.map((b) => ({ ...b, from: rename(b.from), to: rename(b.to) })) },
      masts: FABRIC_SHOWCASE_SAIL.masts.map((m, i) => (i === 0 ? { ...m, id: "Corner M1" } : m)),
      held_corners: ["M1 foot", "A4"],
    };
    const res = runPackCalc(PackSet.create([...installedFirstPartyPacks(), addOnPack]), { calc: FABRIC_CALC.sailToGround, inputs: JSON.parse(JSON.stringify(input)) as SailToGroundInput });
    if (!res.ok) throw new Error(res.reason);
    const { ground } = JSON.parse(JSON.stringify(res.run.detail)) as SailToGround;
    expect(ground).toHaveLength(8);
    expect(new Set(ground.map((p) => p.id)).size).toBe(8);
    expect(new Set(ground.map((p) => p.label)).size).toBe(8);
    expect(ground.find((p) => p.id === "foot/Corner M1")).toMatchObject({ kind: "mast_foot", label: "Corner M1 foot (mast foot)" });
    expect(ground.find((p) => p.id === "held/M1 foot")).toMatchObject({ kind: "held", label: "Corner M1 foot (held corner)" });
  });

  it("keeps ids apart when a name holds the id's own separator", () => {
    const [first, second] = FABRIC_SHOWCASE_SAIL.masts;
    if (!first || !second) throw new Error("no masts");
    const ids = solved({ ...FABRIC_SHOWCASE_SAIL, masts: [{ ...first, id: "M/1" }, { ...second, id: "M%2F1" }] }).ground.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(["stay/M%2F1/1", "stay/M%252F1/1"]));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("marks a case by its inputs: the same however it is written, different when anything in it changes", () => {
    const mark = (input: SailToGroundInput) => solved(input).case_mark;
    const start = mark(FABRIC_SHOWCASE_SAIL);
    expect(start).toMatch(/^[0-9A-F]{8}$/);
    expect(mark(Object.fromEntries(Object.entries(FABRIC_SHOWCASE_SAIL).reverse()) as unknown as SailToGroundInput)).toBe(start);
    const net = FABRIC_SHOWCASE_SAIL.net;
    const others: SailToGroundInput[] = [
      { ...FABRIC_SHOWCASE_SAIL, load_case: "Another name" },
      { ...FABRIC_SHOWCASE_SAIL, net: { ...net, loads_kN: { N_3_3: [0, 0, -5] } } },
      { ...FABRIC_SHOWCASE_SAIL, net: { ...net, branches: net.branches.map((b, i) => (i === 0 ? { ...b, q_kN_per_m: b.q_kN_per_m * 1.01 } : b)) } },
      { ...FABRIC_SHOWCASE_SAIL, masts: FABRIC_SHOWCASE_SAIL.masts.map((m, i) => (i === 0 ? { ...m, stays_m: [...m.stays_m].reverse() } : m)) },
    ];
    expect(new Set([start, ...others.map(mark)]).size).toBe(5);
    for (const p of solved(FABRIC_SHOWCASE_SAIL).ground) expect([p.load_case, p.case_mark]).toEqual([FABRIC_SHOWCASE_SAIL.load_case, start]);
  });

  it("carries a load on the net down too: the ground gets exactly that load", () => {
    const load: Vec3 = [0.3, -0.2, -1.5];
    const middle = "N_3_3";
    const g = solved({ ...FABRIC_SHOWCASE_SAIL, load_case: "Bucket hung in the middle", net: { ...FABRIC_SHOWCASE_SAIL.net, loads_kN: { [middle]: load } } });
    near(sum(g.ground.map((p) => p.force_kN)), load);
    expect(g.balanced).toBe(true);
    expect(g.load_case).toBe("Bucket hung in the middle");
  });

  it("gives the same forces far from zero", () => {
    const by: Vec3 = [500_000, 5_526_000, 230];
    const move = (p: Vec3): Vec3 => [p[0] + by[0], p[1] + by[1], p[2] + by[2]];
    const far = solved({
      ...FABRIC_SHOWCASE_SAIL,
      net: { ...FABRIC_SHOWCASE_SAIL.net, anchors_m: Object.fromEntries(Object.entries(FABRIC_SHOWCASE_SAIL.net.anchors_m).map(([id, p]) => [id, move(p)])) },
      masts: FABRIC_SHOWCASE_SAIL.masts.map((m) => ({ ...m, base_m: move(m.base_m), stays_m: m.stays_m.map(move) })),
    });
    const here = solved(FABRIC_SHOWCASE_SAIL);
    far.ground.forEach((p, i) => near(p.force_kN, here.ground[i]?.force_kN ?? [0, 0, 0], 6));
    expect(far.balanced).toBe(true);
  });

  it("refuses to hand anything on when the sail isn't fully held", () => {
    const [first, second] = FABRIC_SHOWCASE_SAIL.masts;
    if (!first || !second) throw new Error("the Showcase sail has two masts");
    expect(refusal({ ...FABRIC_SHOWCASE_SAIL, masts: [first] })).toMatch(new RegExp(`${second.corner}.*mast|${second.corner}.*held`, "i"));
    const { base_m: _gone, ...noFoot } = first;
    expect(refusal({ ...FABRIC_SHOWCASE_SAIL, masts: [noFoot, second] })).toMatch(/height/i);
    expect(refusal({ ...FABRIC_SHOWCASE_SAIL, masts: [first, second, { ...first }] })).toMatch(/twice/i);
    expect(refusal({ ...FABRIC_SHOWCASE_SAIL, masts: [{ ...first, corner: "nope" }, second] })).toMatch(/nope/);
    expect(refusal({ ...FABRIC_SHOWCASE_SAIL, load_case: " " })).toMatch(/load case/i);
  });
});

describe("handing over to a footing", () => {
  const set = PackSet.create([...installedFirstPartyPacks(), addOnPack]);

  it("turns each ground force into one reaction set, with no moment", () => {
    const of = { load_case: "Pre-tension only", case_mark: "0A1B2C3D" };
    expect(footingReaction({ ...of, id: "foot/M1", label: "M1 foot", kind: "mast_foot", at_m: [0, 0, 0], force_kN: [1, -2, -4] }, "service")).toEqual({ id: "foot/M1@0A1B2C3D", label: "M1 foot, Pre-tension only", level: "service", compression: 4, uplift: 0, vx: 1, vy: -2 });
    expect(footingReaction({ ...of, id: "stay/M1/1", label: "M1 stay 1", kind: "stay", at_m: [0, 0, 0], force_kN: [3, 0, 4] }, "strength")).toEqual({ id: "stay/M1/1@0A1B2C3D", label: "M1 stay 1, Pre-tension only", level: "strength", compression: 0, uplift: 4, vx: 3, vy: 0 });
  });

  it("runs as a registered calc, and Main's pad footing calc reads the mast foot as given", () => {
    const res = runPackCalc(set, { calc: FABRIC_CALC.sailToGround, inputs: FABRIC_SHOWCASE_SAIL });
    if (!res.ok) throw new Error(res.reason);
    const g = res.run.detail as SailToGround;
    const foot = g.ground.find((p) => p.kind === "mast_foot");
    if (!foot) throw new Error("no mast foot");
    const reaction = footingReaction(foot, "service");
    const pad = runPackCalc(set, {
      calc: "struct.pad_footing_assembly",
      inputs: {
        units: "si",
        reactions: [reaction],
        soil: { allowable_bearing: 100, bearing_basis: "gross", friction_coefficient: 0.35, unit_weight: 18, embedment_depth: 1, groundwater: "none" },
        materials: { fc: 28, fy: 420, plate_grade: "A36", rod_grade: "F1554-36" },
        column: { section: "HSS6X6X1/4" },
      },
    });
    if (!pad.ok) throw new Error(pad.reason);
    const status = pad.run.values.find((v) => v.key === "status")?.value;
    // One unfactored set is not a design: the footing calc says what it still needs.
    expect(status).toBe("INCOMPLETE INPUTS");
    expect(JSON.stringify(pad.run)).toMatch(/strength-level set/);
    expect(JSON.stringify(pad.run)).not.toMatch(/service-level set/);
  });

  it("the calc refuses a mast with no foot, in words", () => {
    const { base_m: _gone, ...noFoot } = FABRIC_SHOWCASE_SAIL.masts[0] ?? { base_m: [0, 0, 0] };
    const res = runPackCalc(set, { calc: FABRIC_CALC.sailToGround, inputs: { ...FABRIC_SHOWCASE_SAIL, masts: [noFoot, FABRIC_SHOWCASE_SAIL.masts[1]] } });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/height/i);
  });
});

describe("the net it starts from", () => {
  it("has the four corners and one node at each crossing", () => {
    const net = fourCornerNet({ corners_m: { A1: [3, 3, 4], A2: [-3, 3, 2], A3: [-3, -3, 4], A4: [3, -3, 2] }, divisions: 4, q_inside_kN_per_m: 1, q_edge_kN_per_m: 6 });
    expect(Object.keys(net.anchors_m)).toEqual(["A1", "A2", "A3", "A4"]);
    expect(net.branches).toHaveLength(2 * 4 * 5);
    expect(new Set(net.branches.flatMap((b) => [b.from, b.to])).size).toBe(25);
    expect(() => fourCornerNet({ corners_m: { A1: [3, 3, 4], A2: [-3, 3, 2], A3: [-3, -3, 4], A4: [3, -3, 2] }, divisions: 1, q_inside_kN_per_m: 1, q_edge_kN_per_m: 6 })).toThrow(/divisions/);
  });
});

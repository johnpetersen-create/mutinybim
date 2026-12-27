// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { masonryNotApplicable } from "../src/masonry/masonry-applicability";
import { layMasonryWall, type MasonryLayout, type MasonryWallInputs } from "../src/masonry/masonry-wall-layout";
import { masonryWallValues } from "../src/masonry/masonry-wall-settings";
import { clashes, dice, faults, IN, opening, plainWall } from "./masonry-sweep";

const base: MasonryWallInputs = { ...plainWall(dice(1)), lengthMm: 479.625 * IN, heightMm: 120 * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" } };
const layout: MasonryLayout = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" }, jointIn: 0.375, grout: "partial", vertical: { size: 5, spacingIn: 48, coverIn: 2 }, jambCells: 1,
  bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], lintel: { courses: 1, bearingIn: 7.625, bars: { size: 4, count: 1 } }, openings: {},
};
const spec = { widthIn: 0.375, source: "SAMPLE", beamBars: "cut" as const };
type Joints = Omit<NonNullable<MasonryLayout["movementJoints"]>, "widthIn" | "source" | "beamBars"> & Partial<NonNullable<MasonryLayout["movementJoints"]>>;
const lay = (joints: Joints, more: Partial<typeof base> = {}, l: Partial<MasonryLayout> = {}) => layMasonryWall({ ...base, ...more, layout: { ...layout, ...l, movementJoints: { ...spec, ...joints } } });
const codes = (r: { findings: readonly { code: string }[] }) => r.findings.map((f) => f.code);
/** Middles from the first face, inches. */
const middles = (r: ReturnType<typeof lay>) => r.joints.map((j) => Math.round(((j.u0 + j.u1) / 2 - r.startMm) / IN * 1e4) / 1e4);

describe("movement joints by position", () => {
  const r = lay({ at: [240] });
  it("lays one on the head joint, 240 in less half a mortar joint, with whole and half units both sides", () => {
    expect(middles(r)).toEqual([239.8125]);
    expect(r.units.some((u) => u.kind === "cut")).toBe(false);
    // Fifteen 16 in units are 240 in: a course is 30 units, and one half more each side of the joint and at each end on the next.
    expect([1, 2].map((k) => r.units.filter((u) => u.course === k).length)).toEqual([30, 32]);
    for (const k of [1, 2, 15]) expect(Math.max(...r.units.filter((u) => u.course === k && u.u0 < 200 * IN + 40 * IN - 1).map((u) => u.u1)) / IN).toBeCloseTo(239.625, 6);
  });
  it("cuts the bond beam's bars and grout there and leaves the verticals clear", () => {
    const beam = r.bars.filter((b) => b.role === "bond_beam");
    // 239.625 less 1.5 in each end, twice two bars.
    expect(beam.map((b) => Math.round(b.lengthIn * 1000) / 1000)).toEqual([236.625, 236.625, 236.625, 236.625]);
    expect(r.bondBeams[0]).toMatchObject({ continuous: false, broken: false });
    expect(codes(r)).not.toContain("beam-broken");
    for (const x of [...r.units, ...r.grout, ...r.bars]) expect(x.u0 < r.joints[0]!.u1 - 0.01 && x.u1 > r.joints[0]!.u0 + 0.01).toBe(false);
  });
  it("runs the bars through with sleeves when that is stated, and still ends the bonded length at the joint", () => {
    const t = lay({ at: [240], beamBars: "through", sleeveIn: 18 });
    expect(t.bars.filter((b) => b.role === "bond_beam").map((b) => Math.round(b.lengthIn * 1000) / 1000)).toEqual([476.625, 476.625]);
    expect(t.parts.filter((p) => p.kind === "sleeve").map((p) => p.lengthIn)).toEqual([18, 18]);
    expect(t.bondBeams[0]!.runs).toHaveLength(2);
  });
  it("stands bars beside it when cells are stated", () => {
    const c = lay({ at: [216], cells: 1 });
    expect(c.bars.filter((b) => b.role === "jamb").map((b) => Math.round((b.u0 + b.u1) / 2 / IN))).toEqual([212, 220]);
    expect(codes(lay({ at: [216] }))).toContain("joint-bars");
  });
  it("says when it is off the cell lines, cuts to it, and leaves out a bar whose cell it cuts", () => {
    const off = lay({ at: [244] });
    expect(codes(off)).toEqual(expect.arrayContaining(["joint-off-module", "joint-cell"]));
    expect(off.units.some((u) => u.kind === "cut")).toBe(true);
    expect(clashes(off.units)).toEqual([]);
  });
  it("refuses one in an opening, a lintel's bearing, a junction, or at the wall's end", () => {
    const window = opening("w1", 199.625, 40.375, 40, 48);
    const blocked = (at: number, more = {}) => { const x = lay({ at: [at] }, { openings: [window], ...more }); expect(x.joints).toEqual([]); expect(x.complete).toBe(false); return x.findings.find((f) => f.severity === "error"); };
    expect(blocked(216)?.message).toMatch(/opening W1/);
    expect(blocked(196)?.message).toMatch(/lintel over W1/);
    expect(blocked(96, { tees: [{ otherId: "t1", atMm: 98 * IN, masonry: true, thicknessMm: 7.625 * IN }] })?.message).toMatch(/wall t1/);
    expect(blocked(8)?.code).toBe("joint-place");
  });
});

describe("movement joints by a stated rule", () => {
  it("divides the wall in the fewest panels the rule allows", () => {
    // 1.5 times 120 in is 180: 480 in takes three panels of 160.
    expect(middles(lay({ rule: { heightRatio: 1.5, mostIn: 300 } }))).toEqual([159.8125, 319.8125]);
    expect(middles(lay({ rule: { mostIn: 480 } }))).toEqual([]);
    expect(middles(lay({ rule: { mostIn: 240 } }))).toEqual([239.8125]);
  });
  it("moves one clear of an opening and its lintel, still inside the limit", () => {
    const r = lay({ rule: { mostIn: 180 } }, { openings: [opening("w1", 151.625, 24.375, 40, 48)] });
    // The lintel runs 144 to 183.6 in, so the first joint goes on the line before it.
    expect(middles(r)[0]).toBe(143.8125);
    const at = [0, ...middles(r), 479.625];
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeLessThanOrEqual(180);
  });
  it("says when no clear place is left", () => {
    expect(codes(lay({ rule: { mostIn: 60 } }, { openings: [opening("w1", 23.625, 72.375, 40, 48)] }))).toContain("joint-no-room");
  });
  it("needs one of position and rule, and a sleeve only with bars that run through", () => {
    const ask = (movementJoints: unknown) => "refused" in masonryWallValues({ wallId: "w", layout: { ...layout, bearing: "bearing", movementJoints } as never });
    expect(ask({ ...spec, at: [96] })).toBe(false);
    expect([ask(spec), ask({ ...spec, at: [96], rule: { mostIn: 100 } }), ask({ ...spec, rule: {} }), ask({ ...spec, at: [96], beamBars: "through" }), ask({ ...spec, at: [96], sleeveIn: 12 })]).toEqual([true, true, true, true, true]);
  });
});

describe("strength across a movement joint", () => {
  const r = lay({ at: [240] });
  it("is refused for a segment, strip or lintel that crosses one, and only there", () => {
    const over = (a: number, b: number, kind: "segment" | "strip" | "lintel" = "segment") => masonryNotApplicable(r, layout, { kind, over: [a, b] });
    expect(over(200, 300)).toMatch(/movement joint crosses/);
    expect(over(200, 300, "strip")).toMatch(/240 in/);
    expect(over(200, 239.625)).toBeNull();
    expect(over(240, 300)).toBeNull();
    expect(masonryNotApplicable(r, layout, { kind: "wall" })).toBeNull();
  });
});

describe("any wall with movement joints", () => {
  it("keeps units, grout, bars and openings apart, in 150 random walls", () => {
    const d = dice(131);
    let laid = 0;
    for (let i = 0; i < 150; i++) {
      const w = plainWall(d);
      const through = d.chance(0.4);
      const input = { ...w, layout: { ...w.layout, movementJoints: { ...spec, widthIn: d.pick([0.375, 0.5, 1]), ...(d.chance(0.5) ? { at: [d.int(40, 200), d.int(210, 300)] } : { rule: { mostIn: d.int(8, 25) * 12 } }), cells: d.int(0, 1), ...(through ? { beamBars: "through" as const, sleeveIn: 12 } : {}) } } };
      const r = layMasonryWall(input);
      laid += r.joints.length;
      expect(faults(input, r)).toEqual([]);
      for (const j of r.joints) {
        const hole = { ...j, v0: -500, v1: 500 };
        expect([...r.units, ...r.grout, ...r.bars.filter((b) => b.role !== "bond_beam")].filter((x) => x.u0 < hole.u1 - 0.01 && x.u1 > hole.u0 + 0.01).map((x) => x.key)).toEqual([]);
        // The units of each course stand right up to the joint on both sides, unless an opening is there.
        const course1 = r.units.filter((u) => u.course === r.courses);
        expect(course1.some((u) => Math.abs(u.u1 - j.u0) < 0.01) && course1.some((u) => Math.abs(u.u0 - j.u1) < 0.01)).toBe(true);
      }
      const beam = r.bars.filter((b) => b.role === "bond_beam");
      if (!through) for (const b of beam) expect(r.joints.some((j) => b.u0 < j.u1 && b.u1 > j.u0)).toBe(false);
    }
    expect(laid).toBeGreaterThan(100);
  });
});

describe("walls laid before any of this", () => {
  it("come out as they did, piece for piece", () => {
    const d = dice(20261226);
    const lines: string[] = [];
    for (let i = 0; i < 400; i++) {
      const r = layMasonryWall(plainWall(d));
      lines.push(JSON.stringify([r.units, r.bars, r.grout, r.lintels, r.bondBeams.map((b) => [b.key, b.course, b.bars, b.runs, b.continuous]), r.mortarFt3, r.courses, r.findings.map((x) => x.code), r.startMm, r.endMm], (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)));
    }
    // Taken from the layout before movement joints, over the same 400 walls.
    expect(createHash("sha384").update(lines.join("\n")).digest("hex").slice(0, 32)).toBe("78e78378790825badd1beca380985541");
  });
});

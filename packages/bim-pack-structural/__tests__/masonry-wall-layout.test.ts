// SPDX-License-Identifier: Apache-2.0
import { barLaps, layMasonryWall, type MasonryBox, type MasonryLayout, type MasonryWallInputs } from "../src/masonry/masonry-wall-layout";
import type { MasonryUnit } from "../src/masonry/masonry-units";

const IN = 25.4;
const unit: MasonryUnit = { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" };
const layout: MasonryLayout = {
  unit, jointIn: 0.375, grout: "partial", vertical: { size: 5, spacingIn: 48, coverIn: 2 }, jambCells: 1, bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }],
  lintel: { courses: 1, bearingIn: 7.625, bars: { size: 4, count: 1 } }, openings: {},
};
const opening = (id: string, leftIn: number, widthIn: number, sillIn: number, heightIn: number, type = "window") => ({ id, type, mark: id.toUpperCase(), centerMm: (leftIn + widthIn / 2) * IN, widthMm: widthIn * IN, heightMm: heightIn * IN, sillMm: sillIn * IN, sillDefaulted: false });
/** 20 ft nominal, 10 ft high: 239 5/8 in over its faces. */
const base: MasonryWallInputs = { lengthMm: 239.625 * IN, heightMm: 120 * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], layout };
const lay = (more: Partial<MasonryWallInputs> = {}, l: Partial<MasonryLayout> = {}) => layMasonryWall({ ...base, ...more, layout: { ...layout, ...l } });
const overlap = (a: MasonryBox, b: MasonryBox) => Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0) > 0.05 && Math.min(a.v1, b.v1) - Math.max(a.v0, b.v0) > 0.05 && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 0.05;
const clashes = (list: readonly (MasonryBox & { key: string })[]) => list.flatMap((a, i) => list.slice(i + 1).filter((b) => overlap(a, b)).map((b) => `${a.key} ${b.key}`));
const codes = (r: { findings: readonly { code: string }[] }) => r.findings.map((f) => f.code);

describe("running bond", () => {
  it("lays 15 courses of 15, with a half at each end of every other course", () => {
    const r = lay();
    expect(r.courses).toBe(15);
    expect(r.units.filter((u) => u.course === 1)).toHaveLength(15);
    const second = r.units.filter((u) => u.course === 2);
    expect(second).toHaveLength(16);
    expect([second[0]?.kind, second[15]?.kind]).toEqual(["half", "half"]);
    expect(r.units.some((u) => u.kind === "cut")).toBe(false);
    expect(r.complete).toBe(true);
  });

  it("breaks every head joint half a unit from the one below, and leaves the stated joint", () => {
    const r = lay();
    for (let k = 1; k < 15; k++) {
      const [a, b] = [k, k + 1].map((c) => r.units.filter((u) => u.course === c).map((u) => Math.round(u.u0 / IN)));
      for (const x of b!.slice(1)) expect(Math.min(...a!.slice(1).map((y) => Math.abs(x - y)))).toBe(8);
    }
    const first = r.units.filter((u) => u.course === 1);
    expect((first[1]!.u0 - first[0]!.u1) / IN).toBeCloseTo(0.375, 6);
    expect(first[0]!.z0 / IN).toBeCloseTo(0.375, 6);
    expect(first[0]!.z1 / IN).toBeCloseTo(8, 6);
  });

  it("cuts units on a wall off the module and never leaves a piece under 2 in", () => {
    for (let extra = 0.25; extra < 16; extra += 0.75) {
      const r = lay({ lengthMm: (239.625 + extra) * IN });
      expect(Math.min(...r.units.map((u) => u.lengthIn))).toBeGreaterThanOrEqual(2 - 1e-6);
      expect(Math.max(...r.units.map((u) => u.lengthIn))).toBeLessThanOrEqual(15.625 + 1e-6);
      expect(clashes(r.units.filter((u) => u.course < 3))).toEqual([]);
      const laid = r.units.filter((u) => u.course === 2).reduce((n, u) => n + u.lengthIn + 0.375, -0.375);
      expect(laid).toBeCloseTo(239.625 + extra, 5);
    }
    expect(codes(lay({ lengthMm: 243 * IN }))).toContain("off-module");
  });

  it("says what a height off the coursing leaves open, and refuses what it can't lay", () => {
    const r = lay({ heightMm: 123 * IN });
    expect(r.complete).toBe(false);
    expect(codes(r)).toContain("off-course");
    expect(codes(lay({ lengthMm: 12 * IN }))).toEqual(["too-short"]);
    expect(codes(lay({ thicknessMm: 150 }))).toEqual(["too-thin"]);
    expect(codes(lay({}, { vertical: { size: 5, spacingIn: 20, coverIn: 2 } }))).toContain("bar-spacing");
  });
});

describe("openings", () => {
  // On the module: 47 5/8 in to 88 in.
  const window = opening("w1", 47.625, 40.375, 40, 48);
  const r = lay({ openings: [window] });

  it("stops units at the jambs with no unit in the opening", () => {
    const inside = r.units.filter((u) => u.u0 < 88 * IN - 0.1 && u.u1 > 47.625 * IN + 0.1 && u.z0 < 88 * IN - 0.1 && u.z1 > 40 * IN + 0.1);
    expect(inside).toEqual([]);
    expect(r.units.some((u) => u.kind === "cut")).toBe(false);
  });

  it("bears the lintel as stated and lays it on the course over the head", () => {
    expect(r.lintels).toHaveLength(1);
    expect(r.lintels[0]).toMatchObject({ depthIn: 7.625 });
    expect(r.lintels[0]!.clearIn).toBeCloseTo(40.375, 6);
    expect(r.lintels[0]!.bearingIn.map((b) => Math.round(b * 1000) / 1000)).toEqual([7.625, 7.625]);
    const laid = r.units.filter((u) => u.kind === "lintel");
    expect(laid).toHaveLength(7);
    expect(new Set(laid.map((u) => u.course))).toEqual(new Set([12]));
  });

  it("puts a bar beside each jamb over the full height, and shorter ones under and over the opening", () => {
    const jamb = r.bars.filter((b) => b.role === "jamb").map((b) => Math.round((b.u0 + b.u1) / 2 / IN));
    expect(jamb).toEqual([44, 92]);
    const short = r.bars.filter((b) => b.role === "vertical" && Math.round((b.u0 + b.u1) / 2 / IN) === 52);
    expect(short.map((b) => [b.z0 / IN, b.z1 / IN])).toEqual([[0, 38], [90, 118]]);
  });

  it("cuts to a jamb off the module without moving the bond", () => {
    const odd = lay({ openings: [opening("w1", 50, 37, 40, 48)] });
    expect(odd.units.filter((u) => u.kind === "cut").length).toBeGreaterThan(0);
    expect(Math.min(...odd.units.map((u) => u.lengthIn))).toBeGreaterThanOrEqual(2 - 1e-6);
    expect(clashes(odd.units)).toEqual([]);
    const keys = new Set(r.units.filter((u) => u.course < 5).map((u) => u.key));
    expect(odd.units.filter((u) => u.course < 5).every((u) => keys.has(u.key))).toBe(true);
  });

  it("invents no lintel, and reports short bearing, a head off the coursing and no room above", () => {
    expect(codes(lay({ openings: [window] }, { lintel: undefined }))).toContain("no-lintel");
    expect(lay({ openings: [window] }, { lintel: undefined }).complete).toBe(false);
    expect(codes(lay({ openings: [opening("w1", 4, 40, 40, 48)] }))).toContain("lintel-bearing");
    expect(codes(lay({ openings: [opening("w1", 47.625, 40.375, 40, 45)] }))).toContain("head-off-course");
    expect(codes(lay({ openings: [opening("w1", 47.625, 40.375, 40, 72)] }, { lintel: { courses: 2, bearingIn: 7.625, bars: { size: 4, count: 1 } } }))).toContain("lintel-high");
    expect(codes(lay({ openings: [opening("d", 47.625, 40.375, 0, 120, "door")] }))).toContain("opening-to-top");
  });

  it("merges a lintel into a bond beam's course without laying or grouting it twice", () => {
    const high = lay({ openings: [opening("w1", 47.625, 40.375, 40, 72)] });
    expect(high.lintels[0]?.inBondBeam).toBe(true);
    expect(clashes(high.units)).toEqual([]);
    expect(clashes(high.grout)).toEqual([]);
    expect(high.bondBeams[0]?.continuous).toBe(true);
  });

  it("reports a bond beam an opening breaks", () => {
    const low = lay({ openings: [window] }, { bondBeams: [{ at: 64, bars: { size: 5, count: 1 } }] });
    expect(low.bondBeams[0]).toMatchObject({ course: 8, continuous: false });
    expect(codes(low)).toContain("beam-broken");
  });
});

describe("corners", () => {
  // Two walls meeting at a corner, centre lines 7 5/8 in walls: outer faces 0 to 160.
  const corner = (leads: boolean) => ({ kind: "corner" as const, otherId: "other", otherThicknessIn: 7.625, leads });
  const a = lay({ start: corner(true), lengthMm: 200 * IN });
  const b = lay({ start: corner(false), lengthMm: 200 * IN });
  /** Into plan: wall a along x, wall b along y, both from the corner point. */
  const plan = (r: typeof a, turn: boolean) => r.units.map((u) => (turn ? { ...u, key: `b${u.key}`, u0: u.v0, u1: u.v1, v0: u.u0, v1: u.u1 } : { ...u, key: `a${u.key}` }));

  it("interlocks: each course one wall runs through, turn about, and nothing overlaps", () => {
    const start = (r: typeof a, k: number) => Math.min(...r.units.filter((u) => u.course === k).map((u) => u.u0)) / IN;
    expect([start(a, 1), start(b, 1), start(a, 2), start(b, 2)].map((x) => Math.round(x * 1e4) / 1e4)).toEqual([-3.8125, 4.1875, 4.1875, -3.8125]);
    expect(clashes([...plan(a, false), ...plan(b, true)])).toEqual([]);
    expect(b.units.filter((u) => u.course <= 2).some((u) => u.kind === "half")).toBe(false);
  });

  it("runs the higher wall to the corner on every course over a lower one", () => {
    const high = lay({ start: { ...corner(true), otherCourses: 6 }, lengthMm: 200 * IN });
    const start = (k: number) => Math.round((Math.min(...high.units.filter((u) => u.course === k).map((u) => u.u0)) / IN) * 1e4) / 1e4;
    expect([2, 6, 7, 8, 9].map(start)).toEqual([4.1875, 4.1875, -3.8125, -3.8125, -3.8125]);
    expect(high.units.find((u) => u.course === 8)?.kind).toBe("half");
  });

  it("puts one bar and one lot of grout in the shared cell", () => {
    expect(a.bars.filter((x) => x.role === "corner")).toHaveLength(1);
    expect(b.bars.filter((x) => x.role === "corner")).toHaveLength(0);
    expect(b.grout.filter((x) => x.kind === "cell").every((x) => x.u0 > 3.8 * IN)).toBe(true);
  });
});

describe("bars, grout and quantities", () => {
  it("keeps every bar inside grout and no bar in another", () => {
    const r = lay({ openings: [opening("w1", 47.625, 40.375, 40, 48)] }, { dowels: { size: 5, embedIn: 12, projectIn: 24 }, anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 6 } });
    expect(clashes(r.bars.filter((x) => x.role !== "bond_beam" && x.role !== "lintel"))).toEqual([]);
    for (const bar of r.bars.filter((x) => x.role === "vertical" || x.role === "jamb" || x.role === "end")) {
      expect(r.grout.some((g) => bar.u0 >= g.u0 && bar.u1 <= g.u1 && bar.v0 >= g.v0 && bar.v1 <= g.v1 && g.z1 > bar.z0)).toBe(true);
    }
    expect(clashes(r.grout)).toEqual([]);
    expect(r.bars.filter((x) => x.role === "dowel").every((x) => x.lengthIn === 36)).toBe(true);
  });

  it("grouts every cell of a solid wall: about 1.2 cubic yards in 100 square feet, as the trade reckons", () => {
    const r = lay({ lengthMm: 399.625 * IN, heightMm: 120 * IN }, { grout: "solid" });
    const per100 = (r.grout.reduce((n, g) => n + g.ft3, 0) / 27) * (100 / (400 * 120 / 144));
    expect(per100).toBeGreaterThan(1.1);
    expect(per100).toBeLessThan(1.35);
  });

  it("works mortar by hand on one course", () => {
    const r = lay({ heightMm: 8 * IN }, { bondBeams: [], vertical: undefined });
    expect(r.mortarFt3).toBeCloseTo((2 * 1.25 * 0.375 * 240 + 14 * 2 * 1.25 * 0.375 * 7.625) / 1728, 6);
  });

  it("counts the laps a stock length needs", () => {
    expect([barLaps(238, 240, 24), barLaps(300, 240, 24), barLaps(456, 240, 24), barLaps(457, 240, 24)]).toEqual([0, 1, 1, 2]);
  });

  it("asks a grouted top course for anchor bolts", () => {
    expect(codes(lay({}, { bondBeams: [], anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 6 } }))).toContain("anchor-no-beam");
  });
});

describe("what a masonry wall meets", () => {
  const bent = { kind: "corner" as const, otherId: "other", otherThicknessIn: 7.625, leads: true, side: 1 as const, otherBeams: [14], bent: true };
  it("lays bent bars round a corner once, from the wall that owns it, for the beams both walls have", () => {
    const own = lay({ start: bent }, { cornerBars: { legIn: 30 }, bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }, { at: 48, bars: { size: 5, count: 2 } }] });
    const bars = own.bars.filter((b) => b.role === "corner_bar");
    expect(bars.map((b) => [b.key, b.lengthIn])).toEqual([["cbstart15.0", 60], ["cbstart15.1", 60]]);
    expect(bars[0]!.legs![0]!.v1 / IN).toBeCloseTo(30, 9);
    expect(lay({ start: { ...bent, side: -1 } }, { cornerBars: { legIn: 30 } }).bars.find((b) => b.role === "corner_bar")!.legs![0]!.v0 / IN).toBeCloseTo(-30, 9);
    expect(lay({ start: { ...bent, leads: false } }, { cornerBars: { legIn: 30 } }).bars.some((b) => b.role === "corner_bar")).toBe(false);
  });

  it("reports a tee nobody has decided, and keeps what the engineer states", () => {
    const tees = [{ otherId: "t1", atMm: 2000, masonry: true }];
    expect(lay({ tees }).findings.find((f) => f.code === "tee")).toMatchObject({ severity: "warning" });
    const stated = lay({ tees, junctions: { t1: { how: "tied", detail: "Detail 4 on S-501" } } });
    expect(codes(stated)).not.toContain("tee");
    expect(stated.findings.find((f) => f.code === "junction")?.message).toMatch(/Detail 4/);
    expect(codes(lay({ end: { kind: "over", otherId: "w", extendIn: 3 } }))).toContain("tee");
  });
});

describe("precast lintels", () => {
  const made = { type: "precast" as const, courses: 2, bearingIn: 7.625, product: "SAMPLE lintel", source: "SAMPLE sheet" };
  const window = opening("w1", 47.625, 48.375, 40, 48);
  it("lays one piece, with no unit, grout or bar through it, and says which bars it stops", () => {
    const r = lay({ openings: [window] }, { lintel: made });
    const piece = r.units.filter((u) => u.kind === "precast_lintel");
    expect(piece).toHaveLength(1);
    expect(piece[0]!.lengthIn).toBeCloseTo(48.375 + 2 * 7.625, 9);
    expect(clashes(r.units)).toEqual([]);
    for (const x of [...r.grout, ...r.bars]) expect(overlap(piece[0]!, x)).toBe(false);
    expect(r.lintels[0]!.bars).toBeNull();
    expect(codes(r)).toContain("precast-over-bars");
  });
});

describe("lintel bearing", () => {
  it("counts only grouted cells under it", () => {
    const window = opening("w1", 47.625, 48.375, 40, 48);
    expect(lay({ openings: [window] }).lintels[0]!.groutedIn.map((x) => Math.round(x * 1000) / 1000)).toEqual([7.625, 7.625]);
    expect(lay({ openings: [window] }, { vertical: undefined }).lintels[0]!.groutedIn).toEqual([0, 0]);
    expect(lay({ openings: [window] }, { vertical: undefined, grout: "solid" }).lintels[0]!.groutedIn[0]).toBeCloseTo(7.625, 9);
  });

  it("refuses two lintels on one bearing", () => {
    const pair = [opening("w1", 47.625, 48.375, 40, 48), opening("w2", 103.625, 48.375, 40, 48)];
    expect(lay({ openings: pair }).findings.find((f) => f.code === "lintels-overlap")).toMatchObject({ severity: "error", openingId: "w2" });
    expect(codes(lay({ openings: [pair[0]!, opening("w2", 111.625, 48.375, 40, 48)] }))).not.toContain("lintels-overlap");
  });
});

describe("dowels and bolts only where something is there", () => {
  const dowels = { size: 5, embedIn: 8, projectIn: 24 };
  it("lays no dowel past what carries the wall", () => {
    const all = lay({}, { dowels }).bars.filter((b) => b.role === "dowel").length;
    const half = lay({ baseRuns: [[0, 100 * IN]] }, { dowels });
    const laid = half.bars.filter((b) => b.role === "dowel");
    expect(laid.length).toBeLessThan(all);
    expect(Math.max(...laid.map((b) => b.u1)) / IN).toBeLessThan(101);
    expect(codes(half)).toContain("dowel-unsupported");
  });

  it("says when a knee wall is too low for the lap, and adds a hook to the length", () => {
    expect(codes(lay({ heightMm: 24 * IN }, { dowels }))).toContain("dowel-high");
    const d = lay({}, { dowels: { ...dowels, hooked: true } }).bars.find((b) => b.role === "dowel")!;
    // 90 degrees at 7 db to the bar's centre line across, and 12 db straight.
    expect(d.lengthIn).toBeCloseTo(32 + (Math.PI * 7 * 0.625) / 4 + 7.5, 9);
  });

  it("keeps bolts under the plate and out of its doorway", () => {
    const anchors = { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 6 };
    const r = lay({ plateRuns: [[0, 96 * IN], [136 * IN, 239 * IN]] }, { anchors });
    const at = r.bars.filter((b) => b.role === "anchor").map((b) => (b.u0 + b.u1) / 2 / IN);
    expect(at.length).toBeGreaterThan(5);
    expect(at.filter((u) => u > 90.01 && u < 141.99)).toEqual([]);
    expect(lay({ plateRuns: [] }, { anchors }).bars.some((b) => b.role === "anchor")).toBe(false);
    expect(codes(lay({}, { anchors: { ...anchors, embedIn: 12 } }))).toContain("anchor-deep");
  });
});

describe("any unit thickness and opening", () => {
  // Openings on and off the module, precast and masonry lintels, both groutings, both ends of a corner.
  const cases = ([6, 8, 10, 12] as const).flatMap((t) => [0, 1, 2, 3].map((n) => [t, n] as const));
  it.each(cases)("%i in units, case %i: nothing overlaps and the units fill the wall", (t, n) => {
    const holes = [opening("a", 40 + 3.1 * n, 36 + 5 * n, 40, 40), opening("b", 150 - 2.3 * n, 32.375, 0, 88, "door")];
    const thick = t - 0.375;
    const lintel = n % 2 ? { type: "precast" as const, courses: 1, bearingIn: 7.625, product: "SAMPLE", source: "SAMPLE" } : layout.lintel;
    const r = lay({ thicknessMm: thick * IN, openings: holes, ...(n > 1 ? { start: { kind: "corner" as const, otherId: "o", otherThicknessIn: 7.625, leads: n === 2 }, lengthMm: 235.8125 * IN } : {}) }, { unit: { ...unit, nominalThicknessIn: t, faceShellIn: 1 }, lintel, grout: n === 1 ? "solid" : "partial" });
    expect(clashes(r.units)).toEqual([]);
    expect(clashes(r.grout)).toEqual([]);
    expect(new Set([...r.units, ...r.bars, ...r.grout].map((x) => x.key)).size).toBe(r.units.length + r.bars.length + r.grout.length);
    for (const h of holes) {
      const hole = { u0: h.centerMm - h.widthMm / 2, u1: h.centerMm + h.widthMm / 2, v0: -500, v1: 500, z0: h.sillMm + 10, z1: h.sillMm + h.heightMm - 10 };
      expect([...r.units, ...r.bars, ...r.grout].filter((x) => overlap(hole, x)).map((x) => x.key)).toEqual([]);
    }
    expect(Math.min(...r.units.filter((u) => u.kind !== "precast_lintel").map((u) => u.lengthIn))).toBeGreaterThan(1.5);
  });
});

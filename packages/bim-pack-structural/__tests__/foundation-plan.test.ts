/**
 * @jest-environment node
 *
 * The foundation layout alone, against volumes and lengths worked by hand in
 * cubic inches: corners, tees, crossings, steps, pads and pedestals counted
 * once, and every junction it can't lay refused.
 */
import { checkFoundation, foundationDesignSchema, planFoundation, runSpreadFooting, runWallFooting, spreadFootingInputSchema, wallFootingInputSchema, type FoundationPlanInputs } from "@permitzip/bim-pack-structural";

const IN = 25.4;
const IN3 = IN ** 3;
type W = FoundationPlanInputs["walls"][number];
type C = FoundationPlanInputs["columns"][number];
const p = (x: number, y: number) => ({ x: x * IN, y: y * IN });
/** A 5.5 in wall, 24 in above a 16 x 8 in strip, on an 8 in stem. */
const wall = (id: string, a: [number, number], b: [number, number], o: { top?: number; width?: number; thick?: number; base?: number; stem?: boolean; end?: number } = {}): W => ({
  wall: { id, label: id, start: p(...a), end: p(...b), thicknessMm: 5.5 * IN, baseMm: (o.base ?? 0) * IN },
  strip: { widthMm: (o.width ?? 16) * IN, thicknessMm: (o.thick ?? 8) * IN, topMm: (o.top ?? -24) * IN, ...(o.end === undefined ? {} : { endMm: o.end * IN }) },
  ...(o.stem === false ? {} : { stem: { thicknessMm: 8 * IN } }),
});
const column = (id: string, x: number, y: number, pad: number | null, o: { top?: number; base?: number; ped?: number; round?: boolean; turn?: number } = {}): C => ({
  column: { id, label: id, at: p(x, y), rotationDeg: o.turn ?? 0, baseMm: (o.base ?? 0) * IN },
  pad: pad === null ? null : { widthMm: pad * IN, depthMm: pad * IN, thicknessMm: 12 * IN, topMm: (o.top ?? -24) * IN },
  ...(o.ped ? { pedestal: { widthMm: o.ped * IN, depthMm: o.ped * IN, ...(o.round ? { round: true } : {}) } } : {}),
});
const plan = (walls: W[], columns: C[] = []) => planFoundation({ walls, columns });
const RING = [wall("S", [0, 0], [240, 0]), wall("E", [240, 0], [240, 144]), wall("N", [240, 144], [0, 144]), wall("W", [0, 144], [0, 0])];
const codes = (r: ReturnType<typeof plan>, severity = "error") => r.findings.filter((f) => f.severity === severity).map((f) => f.code);
const strip = (r: ReturnType<typeof plan>, id: string) => r.strips.find((s) => s.hostId === id)!;

describe("strips", () => {
  it("carries a ring past its corners once: the long pair runs through", () => {
    const r = plan(RING);
    expect(r.findings).toEqual([]);
    expect(strip(r, "S").lengthMm).toBeCloseTo(256 * IN, 6);
    expect(strip(r, "E").buttsTo).toEqual(["N", "S"]);
    expect(strip(r, "S").buttsTo).toEqual([]);
    expect(r.joints.map((j) => j.kind)).toEqual(["corner", "corner", "corner", "corner"]);
    // Two 256 in and two 128 in lengths of 16 x 8 in; stems on the center lines, 24 in high.
    expect(r.concreteMm3.strips / IN3).toBeCloseTo((2 * 256 + 2 * 128) * 16 * 8, 3);
    expect(r.concreteMm3.stems / IN3).toBeCloseTo(2 * (240 + 144) * 8 * 24, 3);
    expect(r.concreteMm3.total).toBeCloseTo(r.concreteMm3.strips + r.concreteMm3.stems, 3);
  });

  it("tees an inside wall into both long strips, and counts its stem to their faces", () => {
    const r = plan([...RING, wall("M", [120, 0], [120, 144])]);
    expect(r.findings).toEqual([]);
    expect(strip(r, "M").buttsTo).toEqual(["N", "S"]);
    expect(strip(r, "M").volumeMm3 / IN3).toBeCloseTo(128 * 16 * 8, 3);
    expect(r.concreteMm3.stems / IN3).toBeCloseTo((2 * (240 + 144) + 144 - 8) * 8 * 24, 3);
  });

  it("closes a tee whose wall stops at the other wall's face", () => {
    const r = plan([RING[0]!, wall("M", [120, 2.75], [120, 100])]);
    expect(r.joints).toEqual([{ kind: "tee", between: ["S", "M"], through: "S", stepMm: 0 }]);
    // To S's center line, and 5.25 in past the free end; 8 in of it is S's.
    expect(strip(r, "M").lengthMm).toBeCloseTo(105.25 * IN, 6);
    expect(strip(r, "M").volumeMm3 / IN3).toBeCloseTo(97.25 * 16 * 8, 3);
  });

  it("crosses two strips once, and leaves a free end as stated", () => {
    const r = plan([wall("A", [-100, 0], [100, 0], { end: 0 }), wall("B", [0, -50], [0, 50], { end: 0 })]);
    expect(r.joints[0]).toMatchObject({ kind: "cross", through: "A" });
    expect(r.concreteMm3.strips / IN3).toBeCloseTo((200 + 100 - 16) * 16 * 8, 3);
    expect(r.concreteMm3.stems / IN3).toBeCloseTo((200 + 100 - 8) * 8 * 24, 3);
  });

  it("counts a lower stem through a higher strip and stem just once, in either order", () => {
    const a = wall("A", [-100, 0], [100, 0], { end: 0 });
    const b = wall("B", [0, -50], [0, 50], { end: 0, top: -12 });
    for (const r of [plan([a, b]), plan([b, a])]) {
      expect(r.complete).toBe(true);
      expect(r.joints[0]?.kind).toBe("over");
      expect(codes(r, "warning")).toContain("passes-over");
      expect(r.concreteMm3.strips / IN3).toBeCloseTo(300 * 16 * 8, 3);
      const shared = 8 * 16 * 8 + 8 * 8 * 12;
      expect(r.concreteMm3.stems / IN3).toBeCloseTo((200 * 24 + 100 * 12) * 8 - shared, 3);
      expect(r.concreteMm3.total / IN3).toBeCloseTo(84608, 3);
    }
  });

  it("clips a crossing to the actual stem height even without an upper stem", () => {
    const a = wall("A", [-100, 0], [100, 0], { end: 0, base: -18 });
    const b = wall("B", [0, -50], [0, 50], { end: 0, top: -12, base: -12, stem: false });
    const r = plan([a, b]);
    expect(r.complete).toBe(true);
    expect(r.concreteMm3.stems / IN3).toBeCloseTo(200 * 8 * 6 - 8 * 16 * 2, 3);
  });

  it("keeps the deeper strip's concrete below the one it butts to", () => {
    const r = plan([wall("A", [-100, 0], [100, 0]), wall("B", [0, 0], [0, 50], { thick: 12, end: 0 })]);
    // 50 in long, 8 in of it under A: only the 4 in below A's bottom is B's there.
    expect(strip(r, "B").volumeMm3 / IN3).toBeCloseTo(42 * 16 * 12 + 8 * 16 * 4, 3);
  });

  it("meets in a straight run without a gap or an overlap, whichever way each wall is drawn", () => {
    for (const second of [wall("B", [100, 0], [200, 0]), wall("B", [200, 0], [100, 0])]) {
      const r = plan([wall("A", [0, 0], [100, 0]), second]);
      expect(r.findings).toEqual([]);
      expect(r.joints).toEqual([{ kind: "in_line", between: ["A", "B"], through: null, stepMm: 0 }]);
      expect(r.strips.reduce((n, s) => n + s.lengthMm, 0)).toBeCloseTo(210.5 * IN, 6);
    }
  });

  it("says a straight run steps, and by how much", () => {
    const r = plan([wall("A", [0, 0], [100, 0]), wall("B", [100, 0], [200, 0], { top: -32 })]);
    expect(r.complete).toBe(true);
    expect(codes(r, "warning")).toEqual(["step"]);
    expect(r.joints[0]!.stepMm).toBeCloseTo(-8 * IN, 6);
    expect(r.stems.map((s) => s.heightMm / IN)).toEqual([expect.closeTo(24, 6), expect.closeTo(32, 6)]);
  });
});

describe("what it won't lay", () => {
  it.each([
    ["a very sharp angle", [wall("A", [0, 0], [100, 0]), wall("B", [100, 0], [0, 40])], "too-sharp"],
    ["different tops at a corner", [wall("A", [0, 0], [100, 0]), wall("B", [100, 0], [100, 80], { top: -28 })], "top-differs"],
    ["walls side by side", [wall("A", [0, 0], [100, 0]), wall("B", [0, 10], [100, 10])], "side-by-side"],
    ["one wall over another", [wall("A", [0, 0], [100, 0]), wall("B", [50, 0], [150, 0])], "same-line"],
    ["a wall over nothing", [wall("A", [0, 0], [100, 0], { stem: false })], "gap"],
    ["a wall below its footing", [wall("A", [0, 0], [100, 0], { base: -30 })], "base-low"],
    ["a strip narrower than the wall", [wall("A", [0, 0], [100, 0], { width: 4 })], "strip-narrow"],
    ["a stem wider than its strip", [wall("A", [0, 0], [100, 0], { width: 6 })], "stem-wide"],
    ["the same wall twice", [wall("A", [0, 0], [100, 0]), wall("A", [0, 0], [100, 0])], "named-twice"],
  ] as [string, W[], string][])("refuses %s", (_name, walls, code) => {
    const r = plan(walls);
    expect(r.complete).toBe(false);
    expect(codes(r)).toContain(code);
  });

  it("refuses a crossing where no strip can run through", () => {
    // Both strips are held by pads, and neither ends at the crossing.
    const r = plan([wall("A", [-100, 0], [100, 0]), wall("B", [0, -100], [0, 100])], [column("P", 50, 0, 36, { ped: 12 }), column("Q", 0, 50, 36, { ped: 12 })]);
    expect(codes(r)).toContain("no-through");
  });
});

describe("columns", () => {
  it("butts a strip to a pad on it, and passes the corner role to the other pair", () => {
    const r = plan(RING, [column("P", 120, 0, 36, { ped: 12 })]);
    expect(r.complete).toBe(true);
    expect(strip(r, "S").buttsTo).toEqual(["E", "P", "W"]);
    expect(strip(r, "E").buttsTo).toEqual([]);
    expect(strip(r, "S").volumeMm3 / IN3).toBeCloseTo((224 - 36) * 16 * 8, 3);
    expect(r.pedestals[0]!.heightMm).toBeCloseTo(24 * IN, 6);
    expect(codes(r, "warning")).toEqual(["pedestal-stem"]);
  });

  it("takes a corner that lies inside a pad", () => {
    const r = plan([wall("A", [0, 0], [100, 0]), wall("B", [0, 0], [0, 80])], [column("P", 0, 0, 48, { ped: 12 })]);
    expect(r.complete).toBe(true);
    expect(r.strips.map((s) => s.buttsTo)).toEqual([["P"], ["P"]]);
    expect(r.joints.find((j) => j.kind === "corner")!.through).toBe("P");
    // 24 in of each strip's center line is under the pad.
    expect(r.concreteMm3.strips / IN3).toBeCloseTo((100 + 5.25 - 24 + 80 + 5.25 - 24) * 16 * 8, 3);
  });

  it("stands a column on a strip only where one is, and says its load isn't checked", () => {
    expect(codes(plan([RING[0]!], [column("P", 100, 0, null, { ped: 12 })]), "warning")).toContain("on-strip");
    expect(codes(plan([RING[0]!], [column("P", 100, 60, null, { ped: 12 })]))).toEqual(["no-strip"]);
  });

  it("wants a pedestal where there is a gap, and none where there isn't", () => {
    expect(codes(plan([], [column("P", 0, 0, 36)]))).toEqual(["gap"]);
    expect(codes(plan([], [column("P", 0, 0, 36, { top: 0, ped: 12 })]))).toEqual(["no-room"]);
    expect(codes(plan([], [column("P", 0, 0, 36, { top: 0 })]))).toEqual([]);
    expect(codes(plan([], [column("P", 0, 0, 36, { ped: 40 })]))).toEqual(["pedestal-wide"]);
    expect(codes(plan([], [column("P", 0, 0, 36, { ped: 12 }), column("Q", 30, 0, 36, { ped: 12 })]))).toEqual(["pads-overlap"]);
  });

  it("measures a round pedestal and a turned pad", () => {
    const r = plan([], [column("P", 0, 0, 36, { ped: 12, round: true, turn: 45 })]);
    expect(r.pedestals[0]!.volumeMm3 / IN3).toBeCloseTo(Math.PI * 36 * 24, 3);
    expect(r.pads[0]!.volumeMm3 / IN3).toBeCloseTo(36 * 36 * 12, 3);
    expect(Math.max(...r.pads[0]!.outline.map((q) => q.x)) / IN).toBeCloseTo(18 * Math.SQRT2, 6);
  });
});

describe("strength, through the existing footing calculations", () => {
  const r = plan([RING[0]!], [column("P", 120, 100, 48, { ped: 12 })]);
  const design = (more: object = {}) => foundationDesignSchema.parse({
    allowableBearingPsf: 2000, soilSource: "Synthetic soil report", loadSource: "Synthetic loads", strip: { transverse: { size: "#4", spacingIn: 12 }, longitudinal: { size: "#4", count: 2 } }, pad: { size: "#4", count: 5 },
    loads: { S: { dead: 800, live: 400 }, P: { dead: 9000, live: 6000 } }, ...more,
  });
  const by = (d: ReturnType<typeof design> | null, kind: "concrete" | "masonry" | null = null) => Object.fromEntries(checkFoundation(r, d, () => kind).map((c) => [c.hostId, c]));

  it("checks nothing until soil, bars and loads are stated, and says which is missing", () => {
    expect(by(null).S).toMatchObject({ status: "not_checked", concreteRatio: null, bearingPsf: null });
    expect(by(design({ loads: { S: { dead: 800 } } })).P!.why).toContain("load");
    // Soil pressure needs no bars.
    expect(by(design({ pad: undefined })).P).toMatchObject({ status: "not_checked", concrete: "not_checked", bearingPsf: 1088, why: expect.stringContaining("no bars") });
    expect(foundationDesignSchema.safeParse({ allowableBearingPsf: 2000, loads: {} }).success).toBe(false);
  });

  it("gives the soil pressure by hand: load over width plus the footing's own weight", () => {
    const c = by(design());
    // 1,200 lb/ft on 16 in, plus 8 in of concrete at 150 pcf.
    expect(c.S!.bearingPsf).toBe(Math.round(1200 / (16 / 12) + 100));
    expect(c.P!.bearingPsf).toBe(Math.round(15_000 / 16 + 150));
    expect(by(design({ allowableBearingPsf: 900 })).S).toMatchObject({ status: "over", why: expect.stringContaining("Soil pressure is 1,000 psf against 900 psf") });
    expect(by(design({ allowableBearingPsf: 900, strip: undefined })).S).toMatchObject({ status: "over", concrete: "not_checked" });
    // 1 ft of soil at 120 pcf on the 8 in of strip the 8 in stem leaves uncovered.
    expect(by(design({ soilDepthFt: 1 })).S!.bearingPsf).toBe(1060);
  });

  it("agrees with the calculations it calls, and keeps a soil failure apart from a concrete one", () => {
    const run = (d: ReturnType<typeof design>) => by(d);
    const strip = runWallFooting(wallFootingInputSchema.parse({ width_ft: 16 / 12, thickness_in: 8, wall_thickness_in: 8, dead_klf: 0.8, live_klf: 0.4, allowable_bearing_psf: 2000, soil_depth_ft: 1.5, transverse_bars: { size: "#4", spacing_in: 12 } }));
    const pad = runSpreadFooting(spreadFootingInputSchema.parse({ width_x_ft: 4, width_y_ft: 4, thickness_in: 12, column_x_in: 12, column_y_in: 12, dead_kip: 9, live_kip: 6, allowable_bearing_psf: 2000, soil_depth_ft: 1.5, bars_x: { size: "#4", count: 5 } }));
    const at = (o: typeof strip | typeof pad) => o.values.find((v) => v.key === "bearing_pressure")!.value;
    const c = run(design({ soilDepthFt: 1.5 }));
    expect([c.S!.bearingPsf, c.P!.bearingPsf]).toEqual([at(strip), at(pad)]);
    // A 4 in cantilever can't develop a straight No. 4: the calculation says so, and so does this.
    expect(c.S).toMatchObject({ status: "over", concrete: "over", why: expect.stringContaining("development") });
    expect(run(design({ allowableBearingPsf: 900 })).P!.why).not.toMatch(/bearing \(service\)/i);
  });

  it("checks a strip under a framed wall from the wall's center line, and says so", () => {
    const bare = plan([wall("S", [0, 0], [240, 0], { top: 0, stem: false })]);
    const framed = checkFoundation(bare, design(), () => null)[0]!, masonry = checkFoundation(bare, design(), () => "masonry")[0]!;
    expect(framed.bearingPsf).toBe(1000);
    expect(framed.concrete).not.toBe("not_checked");
    expect(framed.open.join()).toContain("center line");
    const bending = (c: typeof framed) => c.items.find((i) => i.key === "c:flexure")!.ratio!;
    expect(bending(framed)).toBeGreaterThan(bending(masonry));
  });
});

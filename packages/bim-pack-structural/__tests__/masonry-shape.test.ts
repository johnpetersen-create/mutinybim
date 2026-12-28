/**
 * @jest-environment node
 *
 * Walls on stepped footings and walls whose top steps or slopes.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { masonrySolids } from "@permitzip/bim-pack-structural";
import { building, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import type { ModelState, Wall } from "@permitzip/bim-kernel";
import { masonryNotApplicable } from "../src/masonry/masonry-applicability";
import { heightsOver, meanTop, shapeOf, stepsIn, topAt, topOver, type MasonryShape } from "../src/masonry/masonry-profile";
import { layMasonryWall, type MasonryLayout, type MasonryWallInputs, type MasonryWallResult } from "../src/masonry/masonry-wall-layout";
import { at, codes, empty, LAYOUT, read, run, shared } from "./masonry-model-kit";
import { dice, faults, IN, opening, plainWall } from "./masonry-sweep";

installFirstPartyAddOns();
const { in: inch } = units;
const layout: MasonryLayout = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" }, jointIn: 0.375, grout: "partial", vertical: { size: 5, spacingIn: 48, coverIn: 2 }, jambCells: 1,
  bondBeams: [], lintel: { courses: 1, bearingIn: 7.625, bars: { size: 4, count: 1 } }, openings: {}, dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true },
};
const level = (...b: readonly (readonly [number, number])[]): MasonryShape["base"] => b.map(([from, zIn], i) => ({ from: i ? from : -Infinity, to: b[i + 1]?.[0] ?? Infinity, zIn }));
const L = 239.625;
const lay = (shape: MasonryShape, l: Partial<MasonryLayout> = {}, more: Partial<MasonryWallInputs> = {}) => layMasonryWall({ lengthMm: L * IN, heightMm: Math.max(...shape.top.map(([, z]) => z)) * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], layout: { ...layout, ...l }, shape, ...more });
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const flat = (z: number): MasonryShape["top"] => [[0, z], [L, z]];
const volume = (list: readonly { ft3: number }[]) => list.reduce((n, g) => n + g.ft3, 0);

/** What has to hold for a wall of any shape. */
function shapeFaults(input: MasonryWallInputs, r: MasonryWallResult): string[] {
  const out = faults(input, r), s = input.shape!;
  for (const p of [...r.units, ...r.grout, ...r.bars.filter((b) => b.role !== "dowel")]) {
    const [a, b] = [p.u0 / IN + 0.01, p.u1 / IN - 0.01];
    for (const g of s.base) if (g.from < b && g.to > a && p.z0 / IN < g.zIn - 0.01) out.push(`${p.key} is under the base`);
    const rake = "rake" in p ? p.rake : undefined;
    for (let i = 0; i <= 8; i++) {
      const u = a + ((b - a) * i) / 8;
      const z = rake ? rake.slice(1).reduce((most, [e, ze], j) => { const [q, zq] = rake[j]!; const x = u * IN; return x >= q && x <= e ? zq + ((ze - zq) * (x - q)) / (e - q) : most; }, 0) : p.z1;
      if (z / IN > topAt(s.top, u) + 0.06) { out.push(`${p.key} is over the top`); break; }
    }
  }
  return out;
}

describe("a wall's shape", () => {
  it("reads steps from stations close together and refuses a sloped base", () => {
    const body = [{ atMm: 0, baseMm: 100, topMm: 3000 }, { atMm: 2000, baseMm: 100, topMm: 3000 }, { atMm: 2001, baseMm: 506.4, topMm: 3000 }, { atMm: 5000, baseMm: 506.4, topMm: 3000 }];
    const r = shapeOf({ body, steps: [] });
    expect(r).toMatchObject({ lowMm: 100, highMm: 3000, shape: { base: [{ zIn: 0 }, { zIn: 16 }] } });
    expect(shapeOf({ body: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 5000, baseMm: 300, topMm: 3000 }], steps: [] })).toEqual({ refused: expect.stringMatching(/slopes/) });
    expect(shapeOf({ body, steps: [{ atIn: 78.76, riseIn: 8 }] })).toEqual({ refused: expect.stringMatching(/not the steps/) });
  });
  it("cuts a sloped line at a course and gives its middle height, by hand", () => {
    // 0 to 16 in along, rising 4 to 12, clipped at 8: 4 to 8 over 8 in, then level.
    const line = topOver([[0, 4], [16, 12]], [0, 16], 8);
    expect(line.map((p) => p.map(r3))).toEqual([[0, 4], [8, 8], [16, 8]]);
    expect(meanTop(line)).toBeCloseTo(7, 9);
  });
});

describe("a stepped base", () => {
  it("starts each length on its own footing and lands its dowels there", () => {
    const r = lay({ base: level([0, 0], [120, 16]), top: flat(120) });
    expect(r.complete).toBe(true);
    const lowest = (from: number, to: number) => Math.min(...r.units.filter((u) => u.u0 / IN >= from - 0.1 && u.u1 / IN <= to).map((u) => r3(u.z0 / IN)));
    expect([lowest(0, 120), lowest(120, 240)]).toEqual([0.375, 16.375]);
    // Seven whole and a half fill 119 5/8 in, a joint short of the step.
    expect(r.units.filter((u) => u.course === 1).map((u) => u.lengthIn).reduce((a, b) => a + b + 0.375, 0)).toBeCloseTo(120, 6);
    const dowels = r.bars.filter((b) => b.role === "dowel").map((b) => [Math.round(((b.u0 + b.u1) / 2 / IN) * 10) / 10, b.z0 / IN]);
    expect(dowels.filter(([u]) => u! < 120).every(([, z]) => z === -9)).toBe(true);
    expect(dowels.filter(([u]) => u! > 120).every(([, z]) => z === 7)).toBe(true);
    // Its own length of base only: 15 courses by 120 in and 13 by 120, less cells never counted twice.
    const whole = lay({ base: level([0, 0]), top: flat(120) }, { grout: "solid" }), stepped = lay({ base: level([0, 0], [120, 16]), top: flat(120) }, { grout: "solid" });
    expect(volume(whole.grout) - volume(stepped.grout)).toBeCloseTo((15 * 16 * 6.3125 * 5.125) / 1728, 6);
  });
  it("turns a hook back at a drop, and refuses a step off the coursing or through a cell with a bar", () => {
    const r = lay({ base: level([0, 16], [120, 0]), top: flat(120) }, { vertical: { size: 5, spacingIn: 8, coverIn: 2 } });
    const near = r.bars.filter((b) => b.role === "dowel" && b.u1 / IN < 120).at(-1)!;
    expect(near.legs![0]!.u1).toBeLessThan(120 * IN);
    expect(lay({ base: level([0, 0], [120, 12]), top: flat(120) }).findings.at(-1)).toMatchObject({ code: "step-course", severity: "error" });
    const mid = lay({ base: level([0, 0], [124, 16]), top: flat(120) }, { vertical: { size: 5, spacingIn: 8, coverIn: 2 } });
    expect(codes(mid)).toEqual(expect.arrayContaining(["step-off-module", "dowel-step"]));
  });
  it("refuses an opening and a lintel that run into the step", () => {
    const base = level([0, 0], [120, 48]);
    expect(codes(lay({ base, top: flat(120) }, {}, { openings: [opening("a", 127.625, 40.375, 24, 48)] }))).toContain("opening-ground");
    expect(codes(lay({ base: level([0, 0], [96, 88]), top: flat(160) }, {}, { openings: [opening("d", 47.625, 44.375, 0, 80, "door")] }))).toContain("lintel-step");
  });
  it("is checked by the height of each length, and refused across its step", () => {
    const r = lay({ base: level([0, 0], [120, 16]), top: flat(120) });
    expect(masonryNotApplicable(r, layout, { kind: "wall" })).toBeNull();
    expect(masonryNotApplicable(r, layout, { kind: "strip", over: [0, 60] })).toBeNull();
    for (const kind of ["strip", "segment"] as const) expect(masonryNotApplicable(r, layout, { kind, over: [100, 140] })).toMatch(/steps inside/);
    expect(masonryNotApplicable(r, { ...layout, bond: "stack" }, { kind: "wall" })).toMatch(/stack bond/);
    expect(masonryNotApplicable(r, layout, { kind: "junction" })).toMatch(/share/);
    expect(heightsOver(r.shape!, [0, 119])).toEqual([120]);
    expect(heightsOver(r.shape!, [121, L]).map(r3)).toEqual([104]);
    expect(stepsIn(r.shape!, [0, L])).toEqual([120]);
  });
});

describe("a top that isn't level", () => {
  it("cuts units to the slope, marks them by size, and gives alike ones one mark", () => {
    // 8 in up for each 48 in along: every 48 in the same cuts come round again.
    const r = lay({ base: level([0, 0]), top: [[0, 80], [L, 80 + L / 6]] }, { dowels: undefined });
    const raked = r.units.filter((u) => u.rake);
    expect(raked.length).toBeGreaterThan(9);
    const marks = new Map<string, number>();
    for (const u of raked) marks.set(u.cutMark!, (marks.get(u.cutMark!) ?? 0) + 1);
    expect(Math.max(...marks.values())).toBeGreaterThan(1);
    expect(codes(r)).toContain("top-wedge");
    for (const b of r.bars.filter((x) => x.role !== "bond_beam")) expect(b.z1 / IN).toBeLessThan(topAt([[0, 80], [L, 80 + L / 6]], b.u0 / IN) - 1.4);
  });
  it("runs a bond beam only where its whole course stands", () => {
    const top: MasonryShape["top"] = [[0, 80], [120, 80], [120, 120], [L, 120]];
    const r = lay({ base: level([0, 0]), top }, { bondBeams: [{ at: 80, bars: { size: 5, count: 1 } }, { at: 120, bars: { size: 5, count: 1 } }] });
    expect(r.complete).toBe(true);
    expect(r.bondBeams.map((b) => b.runs.map(([s]) => r3(s / IN)))).toEqual([[1.5], [121.5]]);
  });
  const beam = { bondBeams: [{ at: "top" as const, bars: { size: 5, count: 1 } }] };
  const anchors = { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10 };
  const ends = (r: MasonryWallResult) => r.bars.filter((b) => b.role === "bond_beam").map((b) => [r3(b.u0 / IN), r3(b.u1 / IN), Math.round((b.z0 + b.z1) / 2 / IN)]);
  it("steps a beam along the top, laps its lower bars under the higher ones, and says where nothing ties them", () => {
    const one: MasonryShape["top"] = [[0, 112], [120, 112], [120, 120], [L, 120]];
    const tied = lay({ base: level([0, 0]), top: one }, { ...beam, lapIn: 40 });
    // 14 courses to 112 in and 15 to 120. The lower bar runs on by six cells: 40 in and the joint, up to a whole cell.
    expect(ends(tied)).toEqual([[1.5, 166.125, 108], [121.5, 238.125, 116]]);
    expect(codes(tied)).toContain("beam-steps");
    expect(tied.complete).toBe(true);
    const loose = lay({ base: level([0, 0]), top: one }, beam);
    expect(ends(loose)).toEqual([[1.5, 118.125, 108], [121.5, 238.125, 116]]);
    expect([codes(loose).includes("beam-untied"), loose.complete]).toEqual([true, false]);
    const far = lay({ base: level([0, 0]), top: [[0, 80], [120, 80], [120, 120], [L, 120]] }, { ...beam, lapIn: 40 });
    expect(codes(far)).toContain("beam-untied");
  });
  it("follows a slope course by course, and grouts nothing twice", () => {
    const r = lay({ base: level([0, 0]), top: [[0, 88], [L, 88 + L / 8]] }, { ...beam, lapIn: 40 });
    const lines = ends(r);
    expect(lines.length).toBeGreaterThan(3);
    for (const [a, b, z] of lines) for (const u of [a!, b!]) expect(z! + 4).toBeLessThanOrEqual(topAt([[0, 88], [L, 88 + L / 8]], u) + 0.01);
    // Every cell of the wall has a beam over it.
    for (let u = 4; u < L; u += 8) expect(lines.some(([a, b]) => a! - 1.6 <= u && b! + 1.6 >= u)).toBe(true);
    expect(shapeFaults({ lengthMm: L * IN, heightMm: (88 + L / 8) * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], layout: { ...layout, ...beam, lapIn: 40 }, shape: { base: level([0, 0]), top: [[0, 88], [L, 88 + L / 8]] } }, r)).toEqual([]);
  });
  it("puts bolts in each level length of the top, in its own beam, and none in a slope", () => {
    const top: MasonryShape["top"] = [[0, 80], [120, 80], [120, 120], [L, 120]];
    const r = lay({ base: level([0, 0]), top }, { ...beam, anchors });
    const bolts = r.bars.filter((b) => b.role === "anchor");
    expect(bolts.map((b) => [b.u0 / IN < 120, b.z0 / IN]).filter(([low, z]) => z !== (low ? 73 : 113))).toEqual([]);
    expect([bolts.filter((b) => b.u1 / IN < 120).length, bolts.filter((b) => b.u0 / IN > 120).length]).toEqual([4, 4]);
    const slope = lay({ base: level([0, 0]), top: [[0, 80], [120, 80], [L, 120]] }, { ...beam, anchors, lapIn: 40 });
    expect(codes(slope)).toContain("anchor-slope");
    expect(Math.max(...slope.bars.filter((b) => b.role === "anchor").map((b) => b.u1 / IN))).toBeLessThan(120);
  });
  it("refuses a lintel the slope comes down into", () => {
    expect(codes(lay({ base: level([0, 0]), top: [[0, 120], [L, 60]] }, {}, { openings: [opening("d", 127.625, 40.375, 0, 72, "door")] }))).toContain("lintel-high");
  });
});

describe("any shape", () => {
  it("puts no unit, grout or bar twice, under the base or over the top, in 300 random walls", () => {
    const d = dice(6);
    let raked = 0, laid = 0;
    for (let i = 0; i < 300; i++) {
      const w = plainWall(d);
      const len = w.lengthMm / IN, high = w.heightMm / IN;
      const steps = d.int(0, 2), from: [number, number][] = [[0, d.int(0, 3) * 8]];
      for (let k = 0; k < steps; k++) from.push([((k + 1) * len) / (steps + 1) + d.next() * 8, d.int(0, 3) * 8]);
      if (d.chance(0.6)) for (const x of from) x[0] = Math.round(x[0] / 8) * 8;
      const low = Math.min(...from.map(([, z]) => z));
      const top = d.pick<MasonryShape["top"]>([[[0, high], [len, high]], [[0, high], [len, high - d.next() * 60]], [[0, high - 40], [len / 2, high], [len, high - 30 * d.next()]], [[0, high], [len / 2, high], [len / 2, high - 24], [len, high - 24]], [[0, high - 20], [len / 3, high - 20], [len / 3, high], [len, high]]]);
      const input: MasonryWallInputs = { ...w, start: w.start.kind === "corner" ? { kind: "free" } : w.start, end: w.end.kind === "corner" ? { kind: "free" } : w.end, layout: { ...w.layout, bondBeams: [{ at: 48, bars: { size: 5, count: d.int(1, 2) } }, ...(d.chance(0.5) ? [{ at: "top" as const, bars: { size: 5, count: 1 } }] : [{ at: 80, bars: { size: 5, count: 1 } }])], anchors: undefined, ...(d.chance(0.5) ? { lapIn: 40 } : {}), bond: d.pick(["running", "stack"] as const) }, shape: { base: level(...from.map(([u, z]): [number, number] => [u, z - low])), top } };
      const r = layMasonryWall(input);
      if (!r.units.length || codes(r).includes("opening-ground")) continue;
      laid++;
      raked += r.units.filter((u) => u.rake).length;
      expect(shapeFaults(input, r).filter((x) => !(codes(r).includes("dowel-high") && /^opening . d/.test(x)))).toEqual([]);
      // A mark says one size: the same mark is the same unit.
      const sizes = new Map<string, string>();
      for (const u of r.units.filter((x) => x.rake)) { const size = u.rake!.map(([a, z]) => [Math.round((a - u.u0) / 1.5), Math.round((z - u.z0) / 1.5)]).join(); const was = sizes.get(u.cutMark!) ?? size; const near = was.split(",").every((n, j) => Math.abs(Number(n) - Number(size.split(",")[j])) <= 2); expect(near).toBe(true); sizes.set(u.cutMark!, was); }
    }
    expect(laid).toBeGreaterThan(200);
    expect(raked).toBeGreaterThan(500);
  });
});

describe("in the model", () => {
  type Layout = Partial<MasonryWallSpec["layout"]>;
  async function stepped(l: (low: string, high: string) => Layout, second = 16) {
    const out = { model: empty() as ModelState, set: "", wall: "", low: "", high: "" };
    const { model } = await run(empty(), (ctx) => {
      const lv = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      const footing = (x: number, len: number, top: number) => building.footing(ctx, { level: lv, at: at(x + len / 2, 0), width: inch(len), depth: inch(24), thickness: inch(16), baseOffset: inch(top) });
      out.low = footing(-12, 132, 0);
      out.high = footing(120, 132, second);
      out.wall = building.wall(ctx, { level: lv, from: at(0, 0), to: at(L, 0), thickness: inch(7.625), height: inch(120) });
      out.set = structural.masonryWall(ctx, { wallId: out.wall, layout: { ...LAYOUT, dowels: { size: 5, embedIn: 9, projectIn: 24 }, ...l(out.low, out.high) } });
    });
    return { ...out, model };
  }
  it("stands each length of a stepped base on its own footing, and says which it misses", async () => {
    const ok = await stepped((low, high) => ({ supportId: low, steps: [{ atIn: 120, riseIn: 16, supportId: high }] }));
    const r = read(ok.model, ok.set);
    expect(r.support).toMatchObject({ state: "supported" });
    expect(r.complete).toBe(true);
    expect(r.bars.filter((b) => b.role === "dowel").length).toBeGreaterThan(5);
    const wrong = await stepped((low, high) => ({ supportId: low, steps: [{ atIn: 120, riseIn: 16, supportId: high }] }), 8);
    expect(read(wrong.model, wrong.set).support).toMatchObject({ state: "not_supported" });
    const none = await stepped((low) => ({ supportId: low, steps: [{ atIn: 120, riseIn: 16 }] }));
    expect(read(none.model, none.set).support.state).toBe("unknown");
    // The footing's own steps move the acceptance.
    expect(read(wrong.model, wrong.set).digest).not.toBe(r.digest);
  });
  it("follows a sloped top drawn in the model, and draws the cut units with that slope", async () => {
    const t = await stepped((low) => ({ supportId: low, bondBeams: [{ at: 80, bars: { size: 5, count: 1 } }] }));
    const wall = t.model.elements[t.wall] as Wall;
    const len = L * 25.4;
    const body = (bodyProfile: NonNullable<Wall["bodyProfile"]>): ModelState => ({ ...t.model, elements: { ...t.model.elements, [t.wall]: { ...wall, bodyProfile } } });
    const r = read(body([{ atMm: 0, baseMm: 0, topMm: 2438.4 }, { atMm: len, baseMm: 0, topMm: 3048 }]), t.set);
    const tilted = masonrySolids(r).filter((s) => s.tilt1);
    expect(tilted.length).toBeGreaterThan(20);
    for (const s of tilted) expect(s.tilt1!.rise.x).toBeCloseTo(609.6 / len, 9);
    expect(r.quantities.units.some((u) => u.kind.startsWith("raked"))).toBe(true);
    expect(r.quantities.units.reduce((n, u) => n + u.pieces, 0)).toBe(r.units.length);
    const slopedBase = read(body([{ atMm: 0, baseMm: 0, topMm: 3048 }, { atMm: len, baseMm: 300, topMm: 3048 }]), t.set);
    expect(slopedBase.findings.find((f) => f.code === "unsupported-profile")?.message).toMatch(/base slopes/);
    const drawn = read(body([{ atMm: 0, baseMm: 0, topMm: 3048 }, { atMm: 3047, baseMm: 0, topMm: 3048 }, { atMm: 3049, baseMm: 406.4, topMm: 3048 }, { atMm: len, baseMm: 406.4, topMm: 3048 }]), t.set);
    expect(Math.min(...drawn.units.filter((u) => u.u0 > 3050).map((u) => u.z0))).toBeCloseTo(406.4 + 9.525, 3);
  });
  it("turns a corner where both walls are level at it, and refuses one that steps there", async () => {
    const corner = async (atIn: number) => {
      const ids: string[] = [];
      const { model } = await run(empty(), (ctx) => {
        const lv = building.level(ctx, { name: "L1", elevation: units.ft(0) });
        for (const [x, y, steps] of [[192, 0, [{ atIn, riseIn: 16 }]], [0, 192, undefined]] as const) ids.push(structural.masonryWall(ctx, { wallId: building.wall(ctx, { level: lv, from: at(0, 0), to: at(x, y), thickness: inch(7.625), height: inch(80) }), layout: { ...LAYOUT, ...(steps ? { steps: [...steps] } : {}) } }));
      });
      return ids.map((id) => read(model, id));
    };
    const [a, b] = await corner(96);
    expect([a!.complete, b!.complete]).toEqual([true, true]);
    expect(shared(a!, b!)).toEqual([]);
    const near = await corner(24);
    expect(near.map((r) => r.complete)).toEqual([false, false]);
  });
});

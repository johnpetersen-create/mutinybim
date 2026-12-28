/**
 * @jest-environment node
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, structural, units } from "@permitzip/bim-script";
import { masonryNotApplicable } from "../src/masonry/masonry-applicability";
import { horizontalSteelOf } from "../src/masonry/masonry-stack-bond";
import { layMasonryWall, type MasonryLayout, type MasonryWallInputs } from "../src/masonry/masonry-wall-layout";
import { at, empty, LAYOUT, read, run, shared } from "./masonry-model-kit";
import { dice, faults, IN, plainWall } from "./masonry-sweep";

installFirstPartyAddOns();
const { in: inch } = units;
const layout: MasonryLayout = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "test", status: "unverified" }, jointIn: 0.375, grout: "partial", vertical: { size: 5, spacingIn: 48, coverIn: 2 }, jambCells: 1,
  bondBeams: [{ at: 40, bars: { size: 5, count: 1 } }, { at: "top", bars: { size: 5, count: 2 } }], lintel: { courses: 1, bearingIn: 7.625, bars: { size: 4, count: 1 } }, openings: {}, bond: "stack",
};
const base: MasonryWallInputs = { lengthMm: 239.625 * IN, heightMm: 120 * IN, thicknessMm: 7.625 * IN, openings: [], start: { kind: "free" }, end: { kind: "free" }, tees: [], layout };

describe("stack bond", () => {
  it("starts every course alike, with no unit over a head joint", () => {
    const r = layMasonryWall(base);
    const starts = (k: number) => r.units.filter((u) => u.course === k).map((u) => Math.round(u.u0 * 10) / 10);
    for (let k = 2; k <= 15; k++) expect(starts(k)).toEqual(starts(1));
    // 15 courses of 14 whole units and a half.
    expect(r.units).toHaveLength(15 * 16 - 15);
  });
  it("gives what a stack bond rule reads, by hand", () => {
    // Beams at middles 36 and 116 in: gaps 36, 80 and 4. Three No. 5 bars over 10 ft.
    expect(horizontalSteelOf(layMasonryWall(base), layout)).toEqual({ mostApartIn: 80, areaIn2PerFt: expect.closeTo((3 * 0.31) / 10, 9) });
    expect(horizontalSteelOf(layMasonryWall({ ...base, layout: { ...layout, bondBeams: [] } }), { ...layout, bondBeams: [] })).toEqual({ mostApartIn: null, areaIn2PerFt: 0 });
  });
  it("is checked with bond beams 48 in apart or less, or with no bars to count, and never for a built-up lintel or a junction", () => {
    const why = (bondBeams: MasonryLayout["bondBeams"], part: Parameters<typeof masonryNotApplicable>[2], more: Partial<MasonryLayout> = {}) => { const l = { ...layout, bondBeams, ...more }; return masonryNotApplicable(layMasonryWall({ ...base, layout: l }), l, part); };
    const close = [40, 80, "top" as const].map((at) => ({ at, bars: { size: 5, count: 1 } }));
    expect(why(close, { kind: "wall" })).toBeNull();
    expect(why(close, { kind: "segment", over: [0, 60] })).toBeNull();
    expect(why([], { kind: "wall" }, { vertical: undefined })).toBeNull();
    expect(why(close, { kind: "lintel", over: [0, 60] })).toMatch(/stack bond/);
    expect(why([], { kind: "lintel", over: [0, 60], onePiece: true })).toBeNull();
    expect(why(close, { kind: "junction" })).toMatch(/stack bond/);
  });
  it("is not checked in any part with its bond beams farther apart", () => {
    const r = layMasonryWall(base);
    for (const part of [{ kind: "wall" }, { kind: "segment", over: [0, 60] }, { kind: "strip", over: [0, 60] }, { kind: "lintel", over: [0, 60] }] as const) expect(masonryNotApplicable(r, layout, part)).toMatch(/stack bond/);
  });
  it("meets another stack bond wall at a head joint, and refuses a corner of two bonds", async () => {
    const stack = { ...LAYOUT, bond: "stack" as const, bondSource: "Note 3 on S-001", cornerBars: { legIn: 30 } };
    const corner = async (second: typeof LAYOUT) => {
      const ids: string[] = [];
      const { model } = await run(empty(), (ctx) => {
        const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
        for (const [x, y, l] of [[192, 0, stack], [0, 192, second]] as const) ids.push(structural.masonryWall(ctx, { wallId: building.wall(ctx, { level, from: at(0, 0), to: at(x, y), thickness: inch(7.625), height: inch(80) }), layout: l }));
      });
      return ids.map((id) => read(model, id));
    };
    const [a, b] = await corner(stack);
    expect([a!.junctions[0]!.how, b!.junctions[0]!.how]).toEqual(["butted", "butted"]);
    expect(shared(a!, b!)).toEqual([]);
    expect([...a!.bars, ...b!.bars].filter((x) => x.role === "corner_bar")).toHaveLength(2);
    // One head joint between them, counted once.
    expect(a!.junctions[0]!.mortarFt3 + b!.junctions[0]!.mortarFt3).toBeCloseTo((2 * 1.25 * 0.375 * 80) / 1728, 9);
    const mixed = await corner(LAYOUT);
    expect(mixed.map((r) => r.complete)).toEqual([false, false]);
    await expect(corner({ ...LAYOUT, bond: "stack" })).rejects.toThrow(/bondSource/);
    await expect(corner({ ...LAYOUT, bondSource: "Note 3" })).rejects.toThrow(/bond/);
  });
  it("keeps every part apart in 150 random walls", () => {
    const d = dice(1311);
    for (let i = 0; i < 150; i++) {
      const w = plainWall(d);
      const end = (e: MasonryWallInputs["start"]) => (e.kind === "corner" ? { ...e, butt: true as const } : e);
      const input = { ...w, start: end(w.start), end: end(w.end), layout: { ...w.layout, bond: "stack" as const } };
      expect(faults(input, layMasonryWall(input))).toEqual([]);
    }
  });
});

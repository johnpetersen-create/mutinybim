/**
 * @jest-environment node
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { masonryGuestValues } from "../src/masonry/masonry-wall-settings";
import { building, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import { layVeneer, type VeneerSpec } from "../src/masonry/masonry-veneer";
import type { FramingFinding } from "../src/wood-framing/wall-framing-members";
import { at, codes, empty, LAYOUT, read, run } from "./masonry-model-kit";
import { clashes, dice, IN } from "./masonry-sweep";

installFirstPartyAddOns();
const { in: inch } = units;
/** Modular brick: three courses to 8 in, and two lengths to 16 in. */
const spec: VeneerSpec = {
  side: "left", unit: { thicknessIn: 3.625, highIn: 8 / 3 - 0.375, lengthIn: 7.625, weightPsf: 40, source: "test" }, jointIn: 0.375, cavityIn: 2,
  ties: { product: "SAMPLE TIE", acrossIn: 24, upIn: 16, attachment: "bed_joint", source: "test" }, support: "Footing ledge", overOpenings: "Steel angle", flashing: { detail: "Detail 7", weepIn: 24 },
};
const beds = Array.from({ length: 16 }, (_, k) => k * 8);
const lay = (more: Partial<VeneerSpec> = {}, over: Partial<Parameters<typeof layVeneer>[0]> = {}) => {
  const findings: FramingFinding[] = [];
  const r = layVeneer({ spec: { ...spec, ...more }, face: [0, 239.625], thicknessIn: 7.625, heightIn: 120, openings: [], beds, backingJointIn: 0.375, backingJoints: [], corner: { start: false, end: false }, wasteUnitsPct: 0, say: (n) => `${Math.round(n * 1000) / 1000} in`, findings, ...over })!;
  return { r, codes: findings.map((f) => f.code), findings };
};
const door = { id: "d", mark: "D1", span: [79.625, 120.375] as const, z: [0, 80] as const };

describe("veneer", () => {
  it("counts a plain wall by hand", () => {
    const { r, findings } = lay();
    // 45 courses of 30 bricks, every other one with a half at each end.
    expect(r.courses).toBe(45);
    expect(r.quantities).toMatchObject({ whole: 23 * 30 + 22 * 29, half: 44, cut: 0, toOrder: 45 * 30 });
    expect(r.quantities.areaFt2).toBeCloseTo((240 * 120) / 144, 6);
    expect(r.quantities.weightLb).toBeCloseTo(8000, 4);
    // Rows at 16, 32 ... 112 in, ten in each 239 5/8 in.
    expect(r.quantities.ties).toBe(70);
    expect(r.quantities).toMatchObject({ flashingFt: expect.closeTo(239.625 / 12, 9), weeps: 10 });
    expect(findings).toEqual([]);
    expect([Math.min(...r.units.map((u) => u.v0)), Math.max(...r.units.map((u) => u.v1))].map((x) => Math.round((x / IN) * 1e6) / 1e6)).toEqual([5.8125, 9.4375]);
    expect(Math.max(...lay({ side: "right" }).r.units.map((u) => u.v1)) / IN).toBeCloseTo(-5.8125, 6);
  });
  it("keeps the ties within their spacing, and refuses beds that don't meet", () => {
    const { r } = lay();
    const row = r.ties.filter((t) => Math.abs(t.z0 / IN - 16) < 0.4).map((t) => (t.u0 + t.u1) / 2 / IN);
    expect(Math.max(...row.slice(1).map((u, i) => u - row[i]!))).toBeLessThanOrEqual(24);
    // A 3 in course meets 8 in beds only every 24 in.
    const tall = { unit: { ...spec.unit, highIn: 2.625 } };
    expect(lay(tall).codes).toContain("veneer-ties");
    expect(lay({ ...tall, ties: { ...spec.ties, adjustIn: 1 } }).codes).not.toContain("veneer-ties");
    // Fastened, every fifth course: 15, 30 ... 105 in.
    expect(lay({ ...tall, ties: { ...spec.ties, attachment: "fastened" } }).r.ties).toHaveLength(70);
  });
  it("says what nobody stated", () => {
    expect(lay({ overOpenings: undefined }, { openings: [door] }).codes).toContain("veneer-lintel");
    expect(lay({}, { corner: { start: true, end: false } }).codes).toContain("veneer-corner");
    expect(lay({ pastStartIn: 5.625 }, { corner: { start: true, end: false } }).codes).not.toContain("veneer-corner");
    expect(lay({}, { backingJoints: [[119.8, 120.2]] }).codes).toContain("veneer-joint-off");
    expect(lay({ flashing: undefined }).codes).toContain("veneer-flashing");
    expect(lay({}, { heightIn: 122 }).codes).toContain("veneer-top");
  });
  it("lays nothing twice and nothing in an opening or a joint, in 150 random walls", () => {
    const d = dice(8);
    for (let i = 0; i < 150; i++) {
      const long = 100 + d.next() * 200, x = 20 + d.next() * (long - 70);
      const { r } = lay({ unit: { ...spec.unit, highIn: d.pick([8 / 3 - 0.375, 3.625, 7.625]), lengthIn: d.pick([7.625, 11.625, 15.625]) }, jointsAt: d.chance(0.4) ? [long * 0.9] : [], ties: { ...spec.ties, attachment: d.pick(["bed_joint", "fastened"] as const), adjustIn: 1.5 } }, { face: [0, long], openings: [{ ...door, span: [x, x + 32], z: [d.pick([0, 24.3]), 72 + d.next() * 8] }] });
      expect(clashes(r.units)).toEqual([]);
      const [a, b] = [x * IN, (x + 32) * IN];
      expect([...r.units, ...r.ties].filter((u) => Math.min(u.u1, b) - Math.max(u.u0, a) > 0.1 && u.z0 < 71 * IN && u.z1 > 26 * IN)).toEqual([]);
      for (const j of r.joints) expect([...r.units, ...r.ties].filter((u) => Math.min(u.u1, j.u1) - Math.max(u.u0, j.u0) > 0.01)).toEqual([]);
      expect(r.quantities.whole + r.quantities.half + r.quantities.cut).toBe(r.units.length);
      const pitch = r.units[0]!.z1;
      expect(r.quantities.areaFt2).toBeCloseTo(r.units.reduce((n, u) => n + ((u.u1 - u.u0 + 9.525) * pitch) / 92903.04, 0), 6);
    }
  });
  it("is drawn beside its wall and changes nothing structural: not its units, weight or checks", async () => {
    const build = async (veneer?: MasonryWallSpec["layout"]["veneer"]) => {
      let set = "";
      const { model } = await run(empty(), (ctx) => {
        const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
        const wall = building.wall(ctx, { level, from: at(0, 0), to: at(239.625, 0), thickness: inch(7.625), height: inch(120) });
        set = structural.masonryWall(ctx, { wallId: wall, layout: { ...LAYOUT, ...(veneer ? { veneer } : {}) } });
      });
      return { r: read(model, set), model, set };
    };
    const [bare, faced] = [await build(), await build(spec as MasonryWallSpec["layout"]["veneer"])];
    expect(faced.r.veneer?.quantities.ties).toBe(70);
    expect(bare.r.veneer).toBeNull();
    expect(faced.r.units).toEqual(bare.r.units);
    expect(faced.r.quantities).toEqual(bare.r.quantities);
    expect(faced.r.design).toEqual(bare.r.design);
    expect(codes(faced.r)).not.toContain("bad-setting");
    // A guest sees its shape and none of its words or weight.
    const guest = JSON.stringify(masonryGuestValues(faced.model.elements[faced.set]!, faced.model.elements));
    expect(guest).toMatch(/cavityIn/);
    expect(guest).not.toMatch(/SAMPLE|Footing ledge|Steel angle|Detail 7|weightPsf/);
  });
});

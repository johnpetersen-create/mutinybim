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
    // Head joints every 8 in, so weeps at 24, 48 ... 216 in, each 24 in from the last.
    expect(r.quantities).toMatchObject({ flashingFt: expect.closeTo(239.625 / 12, 9), weeps: 9, edgeTies: 0 });
    expect(findings.map((f) => f.code)).toEqual(["veneer-end-dams"]);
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
  const edges = { withinIn: 12, apartIn: 36, openingsOverIn: 16, source: "test" };
  const mid = (t: { u0: number; u1: number }) => (t.u0 + t.u1) / 2 / IN;
  it("adds ties beside openings, ends and joints, no farther from them or apart than stated", () => {
    const window = { id: "w", mark: "W1", span: [79.625, 128.375] as const, z: [32, 80] as const };
    const bare = lay({}, { openings: [window] }), { r, codes: said } = lay({ ties: { ...spec.ties, edges }, jointsAt: [180] }, { openings: [window], backingJoints: [[179.8, 180.2]] });
    expect(bare.codes).toContain("veneer-tie-edges");
    expect(said.filter((c) => c.startsWith("veneer-tie") || c === "veneer-edge-ties")).toEqual([]);
    expect(r.quantities.edgeTies).toBe(r.ties.filter((t) => t.edge).length);
    expect(r.quantities.edgeTies).toBeGreaterThan(0);
    const rowsNear = (lo: number, hi: number, z0: number, z1: number) => [...new Set(r.ties.filter((t) => mid(t) >= lo - 0.01 && mid(t) <= hi + 0.01 && t.z0 / IN > z0 && t.z1 / IN < z1).map((t) => Math.round(t.z0 / IN)))].sort((a, b) => a - b);
    const gaps = (z: number[], z0: number, z1: number) => Math.max(...[...z, z1].map((x, i) => x - (i ? z[i - 1]! : z0)));
    for (const [lo, hi, z0, z1] of [[0, 12, 0, 120], [227.625, 239.625, 0, 120], [67.625, 79.625, 32, 80], [128.375, 140.375, 32, 80], [167.8, 179.8, 0, 120], [180.2, 192.2, 0, 120]] as const) expect(gaps(rowsNear(lo, hi, z0, z1), z0, z1)).toBeLessThanOrEqual(36);
    // Over the head and under the sill: within 12 in, and no more than 36 in apart across 48 3/4 in.
    for (const [z0, z1] of [[80, 92], [20, 32]] as const) {
      const row = r.ties.filter((t) => t.z0 / IN > z0 && t.z1 / IN < z1 + 0.4 && mid(t) > 79.6 && mid(t) < 128.4).map(mid).sort((a, b) => a - b);
      expect(row.length).toBeGreaterThanOrEqual(2);
      expect(Math.max(...row.slice(1).map((u, i) => u - row[i]!))).toBeLessThanOrEqual(36);
    }
    // A small opening asks for none.
    const small = { ...window, span: [79.625, 95.375] as const, z: [32, 48] as const };
    const without = lay({ ties: { ...spec.ties, edges } }), with_ = lay({ ties: { ...spec.ties, edges } }, { openings: [small] });
    expect(with_.r.quantities.edgeTies).toBe(without.r.quantities.edgeTies);
  });
  it("says where no bed can take an edge's ties", () => {
    // Courses of 8 in: over a head at 100 in the next bed that isn't the head's own is 12 in up, and 3 in is asked.
    const x = { id: "w", mark: "W1", span: [79.625, 128.375] as const, z: [32, 80] as const };
    const { findings } = lay({ unit: { ...spec.unit, highIn: 7.625, lengthIn: 15.625 }, ties: { ...spec.ties, edges: { ...edges, withinIn: 4 } } }, { openings: [x] });
    expect(findings.filter((f) => f.code === "veneer-edge-ties").map((f) => f.subject)).toEqual(["opening W1, over its head", "opening W1, under its sill"]);
  });
  it("puts no tie in a bed joint inside a precast lintel", () => {
    const over = { span: [71.625, 128.375] as const, z: [80, 95.6] as const };
    const inIt = (r: ReturnType<typeof lay>["r"]) => r.ties.filter((t) => mid(t) > 71.7 && mid(t) < 128.3 && t.z0 / IN > 81 && t.z1 / IN < 95).length;
    const eights = { ...spec.ties, upIn: 8 };
    expect(inIt(lay({ ties: eights }, { openings: [door] }).r)).toBeGreaterThan(0);
    expect(inIt(lay({ ties: eights }, { openings: [door], precast: [over] }).r)).toBe(0);
    expect(inIt(lay({ ties: { ...eights, attachment: "fastened" } }, { openings: [door], precast: [over] }).r)).toBeGreaterThan(0);
  });
  it("breaks its flashing at a door and turns up its ends, with a weep in a head joint every so far", () => {
    const window = { id: "w", mark: "W1", span: [159.625, 200.375] as const, z: [32, 80] as const };
    const all = { ...spec.flashing!, at: ["base", "heads", "sills", "top"] as const, pastIn: 4, damIn: 1, upIn: 8 };
    const { r, codes: said } = lay({ flashing: all }, { openings: [door, window] });
    const sheets = r.flashing.filter((p) => p.part === "sheet").map((p) => [p.place, Math.round((p.u0 / IN) * 1000) / 1000, Math.round((p.u1 / IN) * 1000) / 1000, Math.round(p.z0 / IN)]);
    expect(sheets).toEqual([["base", 0, 79.625, 0], ["base", 120.375, 239.625, 0], ["heads", 75.625, 124.375, 80], ["heads", 155.625, 204.375, 80], ["sills", 155.625, 204.375, 32], ["top", 0, 239.625, 120]]);
    expect(r.quantities.endDams).toBe(12);
    expect(r.quantities.flashingFt).toBeCloseTo((79.625 + 119.25 + 3 * 48.75 + 239.625) / 12, 6);
    expect(said).not.toContain("veneer-end-dams");
    const heads = r.flashing.filter((p) => p.part === "weep" && p.place !== "sills");
    // Each weep is the gap between two bricks of the course on the flashing.
    for (const w of heads) expect(r.units.filter((u) => Math.min(u.u1, w.u1) - Math.max(u.u0, w.u0) > 0.01 && Math.min(u.z1, w.z1) - Math.max(u.z0, w.z0) > 0.01)).toEqual([]);
    for (const [, a, b, z] of sheets.filter((x) => x[0] === "base" || x[0] === "heads") as [string, number, number, number][]) {
      const at = [a, ...heads.map(mid).filter((u, i) => u > a && u < b && Math.abs(heads[i]!.z0 / IN - z) < 1), b];
      expect(Math.max(...at.slice(1).map((u, i) => u - at[i]!))).toBeLessThanOrEqual(24.05);
    }
    // Round a corner it carries on, so that end has no dam.
    expect(lay({ flashing: all, pastStartIn: 5.625 }, { corner: { start: true, end: false } }).r.quantities.endDams).toBe(2);
    expect(lay({}, { openings: [window] }).codes).toEqual(expect.arrayContaining(["veneer-sill-flashing", "veneer-end-dams"]));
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
    const [bare, faced] = [await build(), await build({ ...spec, ties: { ...spec.ties, edges: { ...edges, source: "EDGE RULE" } }, flashing: { ...spec.flashing!, damIn: 1, upIn: 8 } } as MasonryWallSpec["layout"]["veneer"])];
    expect(faced.r.veneer?.quantities.ties).toBe(70 + faced.r.veneer!.quantities.edgeTies);
    expect(bare.r.veneer).toBeNull();
    expect(faced.r.units).toEqual(bare.r.units);
    expect(faced.r.quantities).toEqual(bare.r.quantities);
    expect(faced.r.design).toEqual(bare.r.design);
    expect(codes(faced.r)).not.toContain("bad-setting");
    // A guest sees its shape and none of its words or weight.
    const guest = JSON.stringify(masonryGuestValues(faced.model.elements[faced.set]!, faced.model.elements));
    expect(guest).toMatch(/cavityIn/);
    expect(guest).not.toMatch(/SAMPLE|EDGE RULE|Footing ledge|Steel angle|Detail 7|weightPsf/);
  });
});

/**
 * @jest-environment node
 *
 * Steel floors that are not plain rectangles: an angled edge on an angled wall, a hole that is not square to the
 * joists, and joists run past a wall to a free end. Loads, sizes and strengths are synthetic.
 */
import type { Vec2 } from "@permitzip/bim-kernel";
import { building } from "@permitzip/bim-script";
import { cfsDeckStrips } from "../src/cfs/cfs-deck-design";
import { cfsPieceConvex } from "../src/cfs/cfs-deck-lint";
import { cfsDeckCutList } from "../src/cfs/cfs-deck-members";
import { cfsDeckPartPlan } from "../src/cfs/cfs-deck-save";
import { shaftCommand, withShafts } from "./fixtures/floor-shaft-pack";
import { apply, errorsOf, floor, ft, FT, IN, inch, read, row, wall } from "./fixtures/steel-deck";

const area = (ring: readonly Vec2[]) => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]!; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;
/** 16 ft along the south edge and 12 ft along the north one: the east edge leans 4 ft over 12 ft. */
const LEAN = [[0, 0], [16, 0], [12, 12], [0, 12]] as const;
const half = 2.75 / Math.cos(Math.atan(4 / 12));
const leaning = (o: Parameters<typeof floor>[0] = {}) => floor({
  outline: LEAN, holes: [], ...o,
  walls: (ctx) => { wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [192 - half, 0], [144 - half, 144]); },
});

describe("an angled edge", () => {
  it("cuts the joists and mitres the track to it, and leaves nothing outside the floor", async () => {
    const r = read(await leaning(), "SF");
    expect(errorsOf(r)).toEqual([]);
    expect(r.complete).toBe(true);
    const joists = r.members.filter((m) => m.role === "joist");
    expect(joists.length).toBeGreaterThan(6);
    // Square on the west, 4 in 12 on the east.
    for (const m of joists) { expect(m.skew![0]).toBeCloseTo(0, 6); expect(m.skew![1]).toBeCloseTo(-4 / 12, 6); }
    // The end at each side of a joist is one web thickness of track in from the edge, measured square to it.
    const t = 0.0566 * IN;
    const edge = (p: Vec2) => (192 * IN - p.x - (p.y * 4) / 12) * Math.cos(Math.atan(4 / 12));
    for (const m of joists) for (const p of [m.outline[1]!, m.outline[2]!]) expect(edge(p)).toBeCloseTo(t, 0);
    const rims = r.members.filter((m) => m.role === "rim_track" || m.role === "band_track");
    expect(rims).toHaveLength(4);
    for (const m of r.members) for (const p of m.pieces.flatMap((x) => x.outline)) { expect(edge(p)).toBeGreaterThan(-0.01); expect(p.y).toBeGreaterThan(-0.01); expect(p.y).toBeLessThan(144 * IN + 0.01); }
    // The web of the angled track is on the edge itself.
    const angled = rims.find((m) => Math.abs(m.a.x - m.b.x) > 1 && Math.abs(m.a.y - m.b.y) > 1)!;
    expect(Math.min(...angled.pieces[0]!.outline.map(edge))).toBeCloseTo(0, 6);
    expect(Math.max(...angled.pieces[0]!.outline.map(edge))).toBeLessThan(2);
    // Two tracks that meet share a mitre and do not overlap: their plan areas add to the ring they make.
    const ring = area([[0, 0], [16, 0], [12, 12], [0, 12]].map(([x, y]) => ({ x: x! * FT, y: y! * FT })));
    expect(rims.reduce((s, m) => s + area(m.outline), 0)).toBeLessThan(ring * 0.1);
  });

  it("orders each piece by its longer side and says the angle of its cut", async () => {
    const r = read(await leaning(), "SF");
    const m = r.members.find((x) => x.key.startsWith("J1:"))!;
    const plan = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
    expect(m.lengthMm - plan).toBeCloseTo((1.625 * IN) / 2 / 3, 0);
    expect(cfsDeckCutList([m])[0]!.skewDeg).toEqual([0, 18.4]);
    expect(r.findings.find((f) => f.code === "skewed-ends")?.message).toMatch(/18 degrees/);
  });

  it("carries the whole deck, and no more of it than the thirds a taper is read in", async () => {
    const r = read(await leaning(), "SF");
    const outline = LEAN.map(([x, y]) => ({ x: x * FT, y: y * FT }));
    const strips = cfsDeckStrips(r.members, { regions: [{ id: "floor", outline, openings: [] }] });
    const held = [...strips.values()].reduce((s, x) => s + [...x.strips, ...x.ends.flatMap((e) => (e ? [e] : []))].reduce((q, y) => q + y.widthMm * (y.to - y.from), 0), 0);
    // The bands carry the first half space at each side.
    const deck = area(outline);
    expect(held / deck).toBeGreaterThan(0.99);
    expect(held / deck).toBeLessThan(1.05);
    // Against simple statics: the joist 16 in up has a span that ends on the wall's middle there.
    const j1 = r.members.find((x) => x.key.startsWith("J1:"))!;
    const wallAt = 192 - half - 16 / 3;
    expect((j1.supports[1]!.atMm + j1.a.x) / IN).toBeCloseTo(wallAt, 0);
    expect(j1.supports[1]!.bearingMm).toBeLessThanOrEqual(5.5 * IN + 0.01);
    expect(row(r, "Joists").status).not.toBe("over");
  });

  it("saves the cut ends, and gives a clash check the real faces", async () => {
    const r = read(await leaning(), "SF");
    for (const m of r.members.filter((x) => x.skew)) {
      const plan = cfsDeckPartPlan(m, 0);
      expect(plan.mount).toBeUndefined();
      const geometry = plan.geometry as readonly { profile: [number, number][] }[];
      const turn = (plan.rotationDeg * Math.PI) / 180;
      const world = geometry.flatMap((g) => g.profile.map(([x, y]) => ({ x: plan.position.x + x * Math.cos(turn) - y * Math.sin(turn), y: plan.position.y + x * Math.sin(turn) + y * Math.cos(turn) })));
      m.pieces.flatMap((p) => p.outline).forEach((p, i) => { expect(world[i]!.x).toBeCloseTo(p.x, 1); expect(world[i]!.y).toBeCloseTo(p.y, 1); });
      const solid = cfsPieceConvex(m.pieces[0]!);
      // Every face direction has all of the piece on one side of the face it stands for.
      expect(solid.normals.length).toBeGreaterThanOrEqual(3);
      for (const n of solid.normals) expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 9);
    }
  });

  it("refuses an edge too close to the joists' direction, and a chamfer shorter than a joist space", async () => {
    const sliver = read(await floor({ holes: [], outline: [[0, 0], [16, 0], [2, 1], [0, 12]] }), "SF");
    expect(sliver.complete).toBe(false);
    const chamfer = read(await floor({ holes: [], outline: [[0, 0], [15.5, 0], [16, 0.5], [16, 12], [0, 12]] }), "SF");
    expect([chamfer.complete, errorsOf(chamfer).join(" ")]).toEqual([false, expect.stringMatching(/shorter than a joist space/)]);
  });
});

describe("a flush beam at an angle", () => {
  it("cuts the joists to the beam's face", async () => {
    const m = await floor({ outline: LEAN, holes: [], walls: (ctx) => {
      wall(ctx, "wW", [2.75, 0], [2.75, 144]); wall(ctx, "wE", [192 - half, 0], [144 - half, 144]);
      building.beam(ctx, { id: "B1", level: "L2", from: { x: inch(120), y: inch(0) }, to: { x: inch(72), y: inch(144) }, section: "W10X33", baseOffset: inch(-0.75) });
    }, layout: { supports: ["wW-1", "wE-1", "B1"] } });
    const r = read(m, "SF");
    expect(errorsOf(r)).toEqual([]);
    const c = Math.cos(Math.atan(4 / 12));
    const off = (p: Vec2) => (p.x + p.y / 3 - 120 * IN) * c;
    const cut = r.members.filter((x) => x.role === "joist");
    for (const x of cut) { const d = x.outline.map(off); expect(Math.min(...d.map(Math.abs))).toBeCloseTo((7.96 / 2) * IN, 0); }
    expect(cut.every((x) => x.supports.some((s) => s.id === "B1" && s.end === "hung"))).toBe(true);
  });
});

describe("a hole that is not a rectangle", () => {
  it("frames the smallest rectangle, loads all of it, and leaves the rest on the open list", async () => {
    const ring = [[10, 4], [13, 4], [14, 7], [10, 7]].map(([x, y]) => ({ x: ft(x!), y: ft(y!) }));
    const square = read(await floor(), "SF");
    const r = read(await floor({ holes: [ring] }), "SF");
    expect(errorsOf(r)).toEqual([]);
    expect(r.members.map((m) => m.key).sort()).toEqual(square.members.map((m) => m.key).sort());
    expect(r.findings.find((f) => f.code === "opening-squared")?.message).toMatch(/smallest one around it/);
    expect(r.unresolved.join(" ")).toMatch(/hole1.*by hand/);
    expect(r.engineering).not.toBe("complete");
    const most = (x: typeof r) => Math.max(...row(x, "Trimmers at hole1").reactions.map((y) => y.mostLb));
    expect(most(r)).toBeGreaterThan(most(square));
  });
});

describe("joists past a wall to a free end", () => {
  const over = (o: Record<string, unknown> = {}) => floor({
    holes: [], outline: [[-2, 0], [16, 0], [16, 12], [-2, 12]],
    layout: { cantilevers: { "wW-1": 48 * IN }, ...o },
  });
  it("runs them on, with an overhang the checks see", async () => {
    const r = read(await over(), "SF");
    // The free end lifts more than its limit when the span behind it is loaded: a finding of the checks, not of the layout.
    expect(errorsOf(r).filter((e) => !e.startsWith("design-over"))).toEqual([]);
    const j = r.members.find((x) => x.role === "joist")!;
    expect(j.supports.map((s) => s.id)).toEqual(["wW-1", "wE-1"]);
    expect(j.supports[0]!.atMm / IN).toBeCloseTo(24 + 2.75, 0);
    const checks = row(r, "Joists");
    // 26.75 in of overhang and 186.5 in between: 55 psf on the 24 in of deck the joist nearest the far band holds.
    const w = (55 * 24) / 12;
    const [a, L] = [26.75 / 12, 186.5 / 12];
    const down = (w * (L + a) ** 2) / (2 * L);
    expect(checks.reactions[0]!.mostLb).toBeGreaterThan(down * 0.97);
    expect(checks.reactions[0]!.mostLb).toBeLessThan(down * 1.06);
  });
  it("refuses it unstated, and when it can't run back as far as stated", async () => {
    expect(read(await over({ cantilevers: undefined }), "SF").complete).toBe(false);
    expect(read(await over({ cantilevers: { "wW-1": 400 * IN } }), "SF").complete).toBe(false);
  });
});

it("frames round a shaft an add-on hosts in the floor as it does a drawn hole, and follows it", async () => {
  const drawn = read(await floor(), "SF");
  const plain = await floor({ holes: [] });
  withShafts(() => {
    const at = (dy: number) => apply(plain, [shaftCommand("SH1", "FL2", "L2", { x: 12 * FT, y: (5.5 + dy) * FT }, 4 * FT, 3 * FT)]);
    const r = read(at(0), "SF");
    expect(r.members.map((m) => [m.key, Math.round(m.lengthMm)])).toEqual(drawn.members.map((m) => [m.key, Math.round(m.lengthMm)]));
    expect(r.dependsOn).toContain("SH1");
    expect(read(at(1), "SF").signature).not.toBe(r.signature);
  });
});

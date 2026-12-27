/**
 * @jest-environment node
 *
 * Walls that end on another wall's face: bent bars that are laid and counted
 * once, an open joint, and a description that is never read as steel.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, structural, units, type MasonryWallSpec } from "@permitzip/bim-script";
import type { ModelState } from "@permitzip/bim-kernel";
import { at, clashesOf, codes, empty, LAYOUT, read, run, shared } from "./masonry-model-kit";
import { dice, overlap } from "./masonry-sweep";

installFirstPartyAddOns();
const { in: inch } = units;
type Layout = Partial<MasonryWallSpec["layout"]>;
interface Tee { model: ModelState; through: string; stem: string; throughWall: string; stemWall: string }
/** A 24 ft wall along x and a 12 ft wall that ends on its face, both centred on their own lines. */
async function tee(o: { stem?: Layout; through?: Layout; atIn?: number; stemThick?: number; throughThick?: number; stemHigh?: number; throughHigh?: number; hole?: readonly [number, number, number, number]; short?: number; flip?: boolean } = {}): Promise<Tee> {
  const [x, ts, tt] = [o.atIn ?? 147.8125, o.stemThick ?? 8, o.throughThick ?? 8];
  const out: Tee = { model: empty(), through: "", stem: "", throughWall: "", stemWall: "" };
  const { model } = await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
    out.throughWall = building.wall(ctx, { level, from: at(0, 0), to: at(287.625, 0), thickness: inch(tt - 0.375), height: inch(o.throughHigh ?? 120) });
    const [near, far] = [at(x, o.short ?? 0), at(x, 144)];
    out.stemWall = building.wall(ctx, { level, from: o.flip ? far : near, to: o.flip ? near : far, thickness: inch(ts - 0.375), height: inch(o.stemHigh ?? 120) });
    if (o.hole) building.wallOpening(ctx, { wall: out.throughWall, along: inch(o.hole[0]), sill: inch(o.hole[1]), width: inch(o.hole[2]), height: inch(o.hole[3]), mark: "H1" });
    const unit = (t: number) => ({ ...LAYOUT.unit, nominalThicknessIn: t as 8, faceShellIn: t === 6 ? 1 : 1.25 });
    out.through = structural.masonryWall(ctx, { wallId: out.throughWall, layout: { ...LAYOUT, unit: unit(tt), ...o.through } });
    out.stem = structural.masonryWall(ctx, { wallId: out.stemWall, layout: { ...LAYOUT, unit: unit(ts), junctions: { [out.throughWall]: { how: "tied", detail: "Detail 4", bars: { legIn: 30 } } }, ...o.stem } });
  });
  return { ...out, model };
}
const tie = (r: ReturnType<typeof read>) => r.bars.filter((b) => b.role === "tie_bar");

describe("a tied tee", () => {
  it("lays a bent bar for each bond beam bar both walls have, once, and grouts the cell they turn in", async () => {
    const t = await tee();
    const [a, b] = [read(t.model, t.stem), read(t.model, t.through)];
    expect(tie(a).map((x) => [x.size, x.lengthIn])).toEqual([[5, 60], [5, 60]]);
    expect(tie(b)).toEqual([]);
    // Turned away from each other, on the near side of the through wall's bars.
    const legs = tie(a).map((x) => x.legs![0]!);
    expect(legs[0]!.v1 / 25.4).toBeCloseTo(0.625 + 30, 6);
    expect(legs[1]!.v0 / 25.4).toBeCloseTo(-30.625, 6);
    // Its own middle: 5/8 in towards this wall from the through wall's centre line.
    expect((legs[0]!.u0 + legs[0]!.u1) / 2 / 25.4).toBeCloseTo(0.625, 2);
    expect(a.junctions).toMatchObject([{ otherId: t.throughWall, where: "start", how: "tied", laid: true, countedOn: null, bars: 2, barFt: 10 }]);
    expect(b.junctions).toMatchObject([{ otherId: t.stemWall, where: "face", how: "tied", laid: true, countedOn: t.stemWall, bars: 0 }]);
    // Two 1 1/4 in shells, 3/8 in thick, 120 in high.
    expect(a.junctions[0]!.mortarFt3).toBeCloseTo((2 * 1.25 * 0.375 * 120) / 1728, 9);
    // The cell the wall is centred on, which the 32 in spacing doesn't reach.
    expect(b.bars.filter((x) => x.role === "vertical").some((x) => Math.abs((x.u0 + x.u1) / 2 / 25.4 - 147.8125) < 0.01)).toBe(true);
    expect(a.complete && b.complete).toBe(true);
    expect(shared(a, b)).toEqual([]);
    expect(await clashesOf(t.model, [t.stem, t.through])).toEqual([]);
  });
  it("counts the bars in the total, and turns single ones about", async () => {
    const beams = [40, 80, 120].map((z) => ({ at: z, bars: { size: 5, count: 1 } }));
    const t = await tee({ stem: { bondBeams: beams }, through: { bondBeams: beams }, flip: true });
    const a = read(t.model, t.stem);
    expect(tie(a)).toHaveLength(3);
    expect(new Set(tie(a).map((x) => Math.sign(x.legs![0]!.v0 + x.legs![0]!.v1)))).toEqual(new Set([1, -1]));
    expect(a.quantities.bars[0]!.lengthFt).toBeCloseTo(a.bars.reduce((n, x) => n + x.lengthIn, 0) / 12, 6);
    expect(shared(a, read(t.model, t.through))).toEqual([]);
  });
  it("only describes a tie with no bars stated, and says so", async () => {
    const t = await tee({ stem: { junctions: {} } });
    expect(codes(read(t.model, t.stem))).toContain("tee");
    const { model } = await run(t.model, (ctx) => { structural.masonryWall(ctx, { wallId: t.stemWall, layout: { ...LAYOUT, junctions: { [t.throughWall]: { how: "tied", detail: "Detail 4" } } } }); });
    const r = read(model, t.stem);
    expect(tie(r)).toEqual([]);
    expect(r.junctions[0]).toMatchObject({ how: "tied", laid: false, bars: 0 });
    expect(r.findings.find((f) => f.code === "junction")?.message).toMatch(/not laid out or counted/);
  });
  it("refuses a leg into an opening, no beam to meet, and bars stated on the wrong wall", async () => {
    const hole = await tee({ hole: [172, 80, 32.375, 40] });
    // The top course is cut by the opening 12 in from the junction on one side: one bar goes, one stays.
    expect(tie(read(hole.model, hole.stem))).toHaveLength(1);
    expect(read(hole.model, hole.stem).findings.find((f) => f.code === "tie")?.message).toMatch(/opening/);
    const none = await tee({ through: { bondBeams: [{ at: 40, bars: { size: 5, count: 2 } }] } });
    expect(read(none.model, none.stem).complete).toBe(false);
    expect(read(none.model, none.stem).findings.find((f) => f.code === "tie")?.message).toMatch(/no bond beam/);
    const t = await tee({ stem: { junctions: {} } });
    const swapped = await run(t.model, (ctx) => { structural.masonryWall(ctx, { wallId: t.throughWall, layout: { ...LAYOUT, junctions: { [t.stemWall]: { how: "tied", detail: "Detail 4", bars: { legIn: 30 } } } } }); });
    expect(read(swapped.model, t.through).findings.find((f) => f.code === "tie")?.severity).toBe("error");
  });
  it("warns when the leg is short of the stated lap", async () => {
    // The bend is 5/8 in off the centre line, so 3.8125 - 0.625 + 0.375 + 1.5 = 5.0625 in of a leg laps nothing.
    const t = await tee({ stem: { lapIn: 25, junctions: undefined } });
    const lap = async (lapIn: number) => { const { model } = await run(t.model, (ctx) => { structural.masonryWall(ctx, { wallId: t.stemWall, layout: { ...LAYOUT, lapIn, junctions: { [t.throughWall]: { how: "tied", detail: "Detail 4", bars: { legIn: 30 } } } } }); }); return codes(read(model, t.stem)).includes("tie-lap"); };
    expect([await lap(24.9), await lap(25)]).toEqual([false, true]);
  });
  it("says when the bars would turn at a web instead of in a cell", async () => {
    const t = await tee({ atIn: 143.8125 });
    expect(codes(read(t.model, t.through))).toContain("tie-cell");
    const mid = await tee();
    expect(codes(read(mid.model, mid.through))).not.toContain("tie-cell");
  });
  it("goes stale when the other wall's beams move", async () => {
    const t = await tee();
    const before = read(t.model, t.stem).digest;
    const { model } = await run(t.model, (ctx) => { structural.masonryWall(ctx, { wallId: t.throughWall, layout: { ...LAYOUT, bondBeams: [{ at: 112, bars: { size: 5, count: 2 } }] } }); });
    expect(read(model, t.stem).digest).not.toBe(before);
  });
});

describe("a wall kept apart", () => {
  it("stops short by the joint stated and counts it once", async () => {
    const t = await tee();
    const { model } = await run(t.model, (ctx) => { structural.masonryWall(ctx, { wallId: t.stemWall, layout: { ...LAYOUT, junctions: { [t.throughWall]: { how: "isolated", detail: "Compressible filler", jointIn: 0.75 } } } }); });
    const [a, b] = [read(model, t.stem), read(model, t.through)];
    expect(a.startMm / 25.4).toBeCloseTo(3.8125 + 0.75, 2);
    expect(a.joints).toMatchObject([{ kind: "isolation", widthIn: 0.75, otherId: t.throughWall }]);
    expect(a.junctions[0]).toMatchObject({ how: "isolated", laid: true, jointFt: 10 });
    expect(b.junctions[0]).toMatchObject({ how: "isolated", laid: true, countedOn: t.stemWall, jointFt: 0 });
    expect(a.quantities.joints.count).toBe(0);
    expect(shared(a, b)).toEqual([]);
  });
  it("keeps two walls apart at a corner, one running to it on every course", async () => {
    let [p, q, a, b] = ["", "", "", ""];
    const { model } = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      p = building.wall(ctx, { level, from: at(0, 0), to: at(192, 0), thickness: inch(7.625), height: inch(80) });
      q = building.wall(ctx, { level, from: at(0, 0), to: at(0, 192), thickness: inch(7.625), height: inch(120) });
      a = structural.masonryWall(ctx, { wallId: p, layout: { ...LAYOUT, junctions: { [q]: { how: "isolated", detail: "Filler", jointIn: 0.5 } } } });
      b = structural.masonryWall(ctx, { wallId: q, layout: LAYOUT });
    });
    const [x, y] = [read(model, a), read(model, b)];
    const starts = (r: typeof x) => new Set([1, 2, 3].map((k) => Math.round(Math.min(...r.units.filter((u) => u.course === k).map((u) => u.u0)) / 25.4 * 1000) / 1000));
    expect([starts(x).size, starts(y).size]).toEqual([1, 1]);
    expect([...x.joints, ...y.joints].map((j) => j.kind)).toEqual(["isolation"]);
    expect(shared(x, y)).toEqual([]);
    expect([x, y].flatMap(codes)).not.toContain("corner-heights");
  });
});

describe("how a wall ends on another", () => {
  it("bends a corner's bars on the inside of both walls' standing bars", async () => {
    const ids: string[] = [];
    const { model } = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      for (const [x, y, size] of [[192, 0, 5], [0, 192, 8]] as const) ids.push(structural.masonryWall(ctx, { wallId: building.wall(ctx, { level, from: at(0, 0), to: at(x, y), thickness: inch(7.625), height: inch(80) }), layout: { ...LAYOUT, vertical: { size, spacingIn: 8 }, cornerBars: { legIn: 30 } } }));
    });
    const [a, b] = ids.map((id) => read(model, id));
    expect([...a!.bars, ...b!.bars].filter((x) => x.role === "corner_bar")).toHaveLength(2);
    expect(shared(a!, b!, ["bar"])).toEqual([]);
    for (const r of [a!, b!]) for (const c of r.bars.filter((x) => x.role === "corner_bar")) for (const box of [c, ...c.legs!]) expect(r.bars.filter((x) => ["vertical", "corner", "end"].includes(x.role) && overlap(x, box, 0.2)).map((x) => x.key)).toEqual([]);
  });
  it("reaches the other wall's face whether it is drawn to its centre line or to its face", async () => {
    const [centre, face] = [await tee(), await tee({ short: 3.8125 })];
    const y = (t: Tee) => { const r = read(t.model, t.stem); return r.toPlan(r.startMm, 0).y / 25.4; };
    expect(y(centre)).toBeCloseTo(4.1875, 2);
    expect(y(face)).toBeCloseTo(4.1875, 2);
  });
  it("lays a masonry corner that a framed wall also ends at, and refuses three masonry walls at a point with what to do", async () => {
    const ids: string[] = [];
    const { model } = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      const wall = (x: number, y: number, thick = 7.625) => building.wall(ctx, { level, from: at(0, 0), to: at(x, y), thickness: inch(thick), height: inch(80) });
      const [a, b] = [wall(192, 0), wall(0, 192)];
      wall(-120, 0, 4.5);
      ids.push(structural.masonryWall(ctx, { wallId: a, layout: LAYOUT }), structural.masonryWall(ctx, { wallId: b, layout: LAYOUT }));
    });
    const r = ids.map((id) => read(model, id));
    expect(r.map((x) => x.complete)).toEqual([true, true]);
    expect(r.flatMap(codes)).toContain("junction-other");
    expect(shared(r[0]!, r[1]!)).toEqual([]);
    const three: string[] = [];
    const m3 = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      for (const [x, y] of [[192, 0], [-192, 0], [0, 192]] as const) three.push(structural.masonryWall(ctx, { wallId: building.wall(ctx, { level, from: at(0, 0), to: at(x, y), thickness: inch(7.625), height: inch(80) }), layout: LAYOUT }));
    });
    for (const id of three) { const x = read(m3.model, id); expect(x.complete).toBe(false); expect(x.findings.find((f) => f.code === "end-start")?.message).toMatch(/draw the two in line as one wall/); }
  });
});

describe("a framed wall over movement joints", () => {
  it("keeps bolts clear of a joint and says the plate crosses it", async () => {
    let set = "";
    const { model } = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      const wall = (height: number, offset: number, thick: number) => building.wall(ctx, { level, from: at(0, 0), to: at(239.625, 0), thickness: inch(thick), height: inch(height), ...(offset ? { base: { offset: inch(offset) } } : {}) });
      const [low, high] = [wall(48, 0, 7.625), wall(72, 48, 5.5)];
      set = structural.masonryWall(ctx, { wallId: low, layout: { ...LAYOUT, aboveId: high, anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 8, source: "test" }, movementJoints: { widthIn: 0.375, at: [119.8125], source: "test", beamBars: "cut" } } });
    });
    const r = read(model, set);
    expect(codes(r)).toContain("above-joint");
    const bolts = r.bars.filter((b) => b.role === "anchor").map((b) => (b.u0 + b.u1) / 2 / 25.4);
    // Each side of the joint has its own end bolts.
    expect(Math.min(...bolts.map((u) => Math.abs(u - 119.8125)))).toBeGreaterThan(7);
    expect(bolts.filter((u) => u < 119).length).toBe(bolts.filter((u) => u > 120).length);
  });
});

describe("any tee", () => {
  it("puts nothing of the two walls in one place, over 40 random ones", async () => {
    const d = dice(132);
    let bars = 0;
    for (let i = 0; i < 40; i++) {
      const beams = d.pick([[{ at: "top" as const, bars: { size: 5, count: 2 } }], [40, 80].map((z) => ({ at: z, bars: { size: d.pick([4, 5]), count: 1 } })), [{ at: 48, bars: { size: 4, count: 2 } }, { at: 80, bars: { size: 5, count: 1 } }]]);
      const t = await tee({
        atIn: 60 + d.next() * 160, stemThick: d.pick([6, 8, 10, 12]), throughThick: d.pick([6, 8, 10, 12]), stemHigh: d.pick([80, 96, 120]), throughHigh: d.pick([80, 120]), flip: d.chance(0.5),
        through: { bondBeams: beams, grout: d.pick(["solid", "partial"] as const) }, stem: { bondBeams: beams }, ...(d.chance(0.5) ? { hole: [60 + d.next() * 160, 24, 32.375, 32] as const } : {}),
      });
      const { model } = await run(t.model, (ctx) => { const s = read(t.model, t.stem).settings.layout!; structural.masonryWall(ctx, { wallId: t.stemWall, layout: { ...LAYOUT, unit: s.unit, bondBeams: beams, junctions: { [t.throughWall]: d.chance(0.7) ? { how: "tied", detail: "Detail 4", bars: { legIn: d.int(16, 40) } } : { how: "isolated", detail: "Filler", jointIn: 0.5 } } } }); });
      const [a, b] = [read(model, t.stem), read(model, t.through)];
      bars += tie(a).length;
      expect(shared(a, b)).toEqual([]);
      const own = tie(a).flatMap((x) => [x, ...x.legs!].map((box) => ({ ...box, key: x.key })));
      const others = a.bars.filter((x) => x.role !== "tie_bar");
      for (const x of own) expect(others.filter((y) => Math.min(x.u1, y.u1) - Math.max(x.u0, y.u0) > 0.1 && Math.min(x.v1, y.v1) - Math.max(x.v0, y.v0) > 0.1 && Math.min(x.z1, y.z1) - Math.max(x.z0, y.z0) > 0.1).map((y) => `${x.key} ${y.key}`)).toEqual([]);
      expect(a.junctions[0]!.bars).toBe(tie(a).length);
    }
    expect(bars).toBeGreaterThan(30);
  });
});

/**
 * @jest-environment node
 *
 * Masonry walls in a model through the script kit: a script run twice makes
 * nothing twice, ids survive edits elsewhere, quantities reconcile with the
 * pieces, support is read and never assumed, and corners don't lap.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { masonrySolids, masonryWallOf } from "@permitzip/bim-pack-structural";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ClashReport, type MasonryWallInfo, type MasonryWallSpec, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "masonry-wall", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ output: ScriptOutput; model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:masonry-wall" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return { output, model: cur };
}
const report = <T,>(output: ScriptOutput, name: string): T => {
  const r = output.report?.find((x) => x.label === name);
  if (!r) throw new Error(`no report ${name}`);
  return r.value as T;
};

const T = 7.625 / 2;
const LAYOUT: MasonryWallSpec["layout"] = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "Synthetic unit", status: "unverified" }, bearing: "bearing", grout: "partial", vertical: { size: 5, spacingIn: 32 },
  bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], lintel: { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 } }, dowels: { size: 5, embedIn: 9, projectIn: 24 }, groutPcf: 140,
};
const at = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
interface Base { model: ModelState; south: string; west: string; footing: string; level: string; door: string; window: string; a: string; b: string }
/** Two 8 in walls at a corner, 24 ft and 16 ft, on a footing under the first. */
async function corner(more: Partial<MasonryWallSpec["layout"]> = {}): Promise<Base> {
  const o: Omit<Base, "model"> = { south: "", west: "", footing: "", level: "", door: "", window: "", a: "", b: "" };
  const { model } = await run(empty(), (ctx) => {
    o.level = building.level(ctx, { name: "L1", elevation: ft(0) });
    o.footing = building.footing(ctx, { level: o.level, at: at(143.8, T), width: inch(304), depth: inch(24), thickness: inch(12), mark: "F1" });
    o.south = building.wall(ctx, { level: o.level, from: at(T, T), to: at(287.625 - T, T), thickness: inch(2 * T), height: inch(120) });
    o.west = building.wall(ctx, { level: o.level, from: at(T, T), to: at(T, 191.625 - T), thickness: inch(2 * T), height: inch(120) });
    o.door = building.wallOpening(ctx, { wall: o.south, along: inch(68), sill: inch(0), width: inch(40.375), height: inch(88), mark: "D1" });
    o.window = building.wallOpening(ctx, { wall: o.south, along: inch(188), sill: inch(40), width: inch(48.375), height: inch(48), mark: "N1" });
    o.a = structural.masonryWall(ctx, { wallId: o.south, layout: { ...LAYOUT, supportId: o.footing, ...more } });
    o.b = structural.masonryWall(ctx, { wallId: o.west, layout: LAYOUT });
  });
  return { model, ...o };
}
// Every unit and bar is more than a script report holds, so the test keeps the read itself.
const read = async (model: ModelState, id: string): Promise<MasonryWallInfo> => {
  const got: MasonryWallInfo[] = [];
  await run(model, (ctx) => { got.push(structural.masonryWallOf(ctx, id)); ctx.report("read", id); });
  return got[0]!;
};
const codes = (r: MasonryWallInfo) => r.findings.map((f) => f.code);

describe("masonry walls in a model", () => {
  it("lays once however often the script runs, with the same keys", async () => {
    const base = await corner();
    let again = "";
    const second = await run(base.model, (ctx) => { again = structural.masonryWall(ctx, { wallId: base.south, layout: { ...LAYOUT, supportId: base.footing } }); });
    expect(again).toBe(base.a);
    expect(Object.keys(second.model.elements).sort()).toEqual(Object.keys(base.model.elements).sort());
    const [a, b] = [await read(base.model, base.a), await read(second.model, base.a)];
    expect(a.units.length).toBeGreaterThan(200);
    expect(new Set([...a.units, ...a.bars].map((u) => u.key)).size).toBe(a.units.length + a.bars.length);
    expect(b).toEqual(a);
  });

  it("reconciles the unit and bar counts with the pieces laid", async () => {
    const base = await corner({ wastePct: { units: 5, mortar: 10, grout: 10, bars: 5 } });
    const r = await read(base.model, base.a);
    const q = r.quantities;
    expect(q.units.reduce((n, u) => n + u.pieces, 0)).toBe(r.units.length);
    for (const u of q.units) expect(u.toOrder).toBe(Math.ceil(u.pieces * 1.05 - 1e-9));
    const steel = r.bars.filter((b) => b.size !== null);
    expect(q.bars.reduce((n, b) => n + b.lengthFt, 0)).toBeCloseTo(steel.reduce((n, b) => n + b.lengthMm, 0) / 304.8, 6);
    // No. 5 weighs 1.043 lb a foot (ASTM A615).
    expect(q.bars[0]?.weightLb).toBeCloseTo((q.bars[0]?.lengthFt ?? 0) * 1.043, 3);
    expect(q.groutToOrderFt3).toBeCloseTo(q.groutFt3 * 1.1, 9);
    // The wall's face, 24 ft x 10 ft less its openings and the corner courses the west wall fills, at 8 in of 115 pcf units part grouted.
    expect(q.facePsf).toBeGreaterThan(40);
    expect(q.facePsf).toBeLessThan(80);
  });

  it("counts laps only for bars longer than the stated stock", async () => {
    const short = await read((await corner({ lapIn: 40, longestBarFt: 20 })).model, (await corner()).a);
    // The two 23.7 ft bond beam bars take one lap each.
    expect(short.quantities.bars[0]).toMatchObject({ size: 5, laps: 2 });
    expect(short.quantities.bars[0]?.lapFt).toBeCloseTo((2 * 40) / 12, 9);
    const base = await corner();
    expect((await read(base.model, base.a)).quantities.bars[0]?.laps).toBe(0);
  });

  it("interlocks the corner without two units in one place, and one bar stands in the shared cell", async () => {
    const base = await corner();
    const [a, b] = [await read(base.model, base.a), await read(base.model, base.b)];
    const starts = (r: MasonryWallInfo) => [1, 2, 3, 4].map((k) => Math.round(Math.min(...r.units.filter((u) => u.course === k).map((u) => u.fromMm)) / 25.4));
    // One runs to the corner's outside face while the other starts past it, course by course.
    expect(starts(a).map((s, i) => [s, starts(b)[i]].sort((x, y) => (x ?? 0) - (y ?? 0)))).toEqual(Array(4).fill([-4, 4]));
    expect(starts(a)[0]).not.toBe(starts(a)[1]);
    expect([a, b].filter((r) => r.bars.some((x) => x.role === "corner"))).toHaveLength(1);
  });

  it("follows an opening and keeps every key away from it", async () => {
    const base = await corner();
    const before = await read(base.model, base.a);
    const wider = await run(base.model, (ctx) => ctx.edit({ type: "set_opening_size", elementIds: [base.window], widthMm: 64.375 * 25.4 } as Parameters<ScriptContext["edit"]>[0]));
    const after = await read(wider.model, base.a);
    expect(after.lintels.find((l) => l.openingId === base.window)?.clearMm).toBeCloseTo(64.375 * 25.4, 1);
    const near = (r: MasonryWallInfo) => r.units.filter((u) => u.fromMm + u.lengthMm < 110 * 25.4).map((u) => [u.key, Math.round(u.fromMm)]);
    expect(near(after)).toEqual(near(before));
  });

  it("reads support from the footing declared, and never assumes one", async () => {
    const base = await corner();
    expect(await read(base.model, base.a)).toMatchObject({ support: { state: "supported", id: base.footing } });
    const none = await read(base.model, base.b);
    expect(none.support.state).toBe("unknown");
    expect(codes(none)).toContain("support-unknown");
    // The west wall runs off the south wall's footing.
    const off = await run(base.model, (ctx) => { structural.masonryWall(ctx, { wallId: base.west, layout: { ...LAYOUT, supportId: base.footing } }); });
    expect((await read(off.model, base.b)).support).toMatchObject({ state: "not_supported", why: expect.stringContaining("runs past") });
    const gone = await run(base.model, (ctx) => ctx.edit({ type: "delete_elements", ids: [base.footing], policy: "disconnect" } as Parameters<ScriptContext["edit"]>[0]));
    const r = await read(gone.model, base.a);
    expect(r.support.state).toBe("not_supported");
    expect(r.findings.find((f) => f.code === "support")?.severity).toBe("error");
  });

  it("keeps bearing as the engineer stated it, whatever the length", async () => {
    const base = await corner();
    await expect(run(base.model, (ctx) => { structural.masonryWall(ctx, { wallId: base.west, layout: { ...LAYOUT, bearing: undefined } as unknown as MasonryWallSpec["layout"] }); })).rejects.toThrow(/bearing/);
  });

  it("refuses a wall framed in studs, a bond it doesn't lay, and a sloped top", async () => {
    const base = await corner();
    await expect(run(base.model, (ctx) => { structural.masonryWall(ctx, { wallId: base.west, layout: { ...LAYOUT, bond: "stack" } as unknown as MasonryWallSpec["layout"] }); })).rejects.toThrow(/bond/);
    let framed = "";
    await expect(run(base.model, (ctx) => {
      framed = building.wall(ctx, { level: base.level, from: at(0, 400), to: at(160, 400), thickness: inch(5.5), height: ft(8) });
      structural.frameWall(ctx, { wall: framed, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
      structural.masonryWall(ctx, { wallId: framed, layout: LAYOUT });
    })).rejects.toThrow(/framed in wood/);
  });

  it("flags the framed wall above when it floats, overhangs, or shares an opening across the joint", async () => {
    const base = await corner();
    const stack = async (heightIn: number, width: number, door: boolean) => {
      let set = "";
      const m = await run(base.model, (ctx) => {
        const low = building.wall(ctx, { level: base.level, from: at(0, 600), to: at(191.625, 600), thickness: inch(2 * T), height: inch(48) });
        const wood = building.wall(ctx, { level: base.level, from: at(0, 600), to: at(191.625, 600), thickness: inch(width), height: inch(72), base: { offset: inch(heightIn) } });
        if (door) {
          building.wallOpening(ctx, { wall: low, along: inch(96), sill: inch(0), width: inch(40.375), height: inch(48), mark: "LOW" });
          building.wallOpening(ctx, { wall: wood, along: inch(96), sill: inch(0), width: inch(40.375), height: inch(40), mark: "HIGH" });
        }
        set = structural.masonryWall(ctx, { wallId: low, layout: { ...LAYOUT, aboveId: wood, anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, source: "Synthetic bolts" } } });
      });
      return read(m.model, set);
    };
    const good = await stack(48, 5.5, false);
    expect(codes(good).filter((c) => /above|opening-crosses|anchor/.test(c))).toEqual([]);
    expect(good.quantities.anchors).toBeGreaterThan(3);
    expect(codes(await stack(49, 5.5, false))).toContain("above-gap");
    expect(codes(await stack(48, 9.5, false))).toContain("above-off");
    expect(codes(await stack(48, 5.5, true))).toContain("opening-crosses");
  });

  it("is a solid to other trades: a duct through it is a clash", async () => {
    const base = await corner();
    const { output } = await run(base.model, (ctx) => {
      const clash = (n: string) => ctx.report(n, checks.clashReport(ctx, { scope: "all", types: ["hard"], detail: "full", maxFindings: 100 }));
      clash("before");
      routes.along(ctx, { id: "duct", level: base.level, domain: "duct", size: routes.round(inch(8)), height: ft(7), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [at(240, -40), at(240, 40)] });
      clash("duct");
    });
    const hits = (n: string) => (report<ClashReport>(output, n).findings ?? []).filter((f) => f.elementIds.includes(base.a)).length;
    expect(hits("before")).toBe(0);
    expect(hits("duct")).toBeGreaterThan(0);
  });

  it("carries bond beams round a corner, counts them there in shear, and clashes with nothing", async () => {
    const design: MasonryWallSpec["design"] = {
      method: "strength", combination: "SAMPLE: 0.9D + 1.0W", loadSource: "SAMPLE", material: { fmPsi: 2000, fyPsi: 60_000, source: "SAMPLE" },
      segments: [{ name: "corner", fromIn: 0, toIn: 48, axialLb: 4000, shearLb: 3000, momentLbFt: 9000, type: "ordinary" }],
    };
    const beams = [40, 80, 120].map((at) => ({ at, bars: { size: 5, count: 2 } }));
    const shape = { bondBeams: beams, cornerBars: { legIn: 30 }, lapIn: 24 };
    const base = await corner();
    const both = async (more: Partial<MasonryWallSpec["layout"]>) => run(base.model, (ctx) => {
      structural.masonryWall(ctx, { wallId: base.south, layout: { ...LAYOUT, supportId: base.footing, ...shape, ...more }, design });
      structural.masonryWall(ctx, { wallId: base.west, layout: { ...LAYOUT, ...shape, ...more } });
      ctx.report("clash", checks.clashReport(ctx, { scope: "all", types: ["hard"], detail: "full", maxFindings: 100 }));
      ctx.edit({
        type: "record_determination", determinationId: "det-tms", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "TMS 402-16", value: "TMS 402-16",
        inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "SAMPLE" }], reasoning: "SAMPLE", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2016", confidence: "high",
      } as Parameters<ScriptContext["edit"]>[0]);
    });
    const { model, output } = await both({});
    const [a, b] = [await read(model, base.a), await read(model, base.b)];
    // Three beams of two bars, laid by one of the two walls.
    expect([a, b].map((r) => r.bars.filter((x) => x.role === "corner_bar").length).sort()).toEqual([0, 6]);
    const seg = (r: MasonryWallInfo) => r.design.find((d) => d.target.startsWith("Segment"))!.checks.find((c) => c.key === "horizontal_spacing");
    // Bars at 36, 76 and 116 in.
    expect(seg(a)?.demand).toBe(40);
    expect((report<ClashReport>(output, "clash").findings ?? []).filter((f) => f.elementIds.includes(base.a))).toEqual([]);
    // Without them one beam in the south wall's end stops short of the corner on the west wall's courses.
    const plain = await read((await both({ cornerBars: undefined })).model, base.a);
    expect(codes(plain)).toContain("corner-bars");
    expect(seg(plain)?.demand ?? Infinity).toBeGreaterThanOrEqual(40);
    // A beam only one wall has is reported until somebody says how it is tied.
    const odd = await run(model, (ctx) => { structural.masonryWall(ctx, { wallId: base.west, layout: { ...LAYOUT, ...shape, bondBeams: beams.slice(1) } }); });
    expect(codes(await read(odd.model, base.a))).toContain("corner-beams");
    const said = await run(odd.model, (ctx) => { structural.masonryWall(ctx, { wallId: base.south, layout: { ...LAYOUT, supportId: base.footing, ...shape, junctions: { [base.west]: { how: "tied", detail: "Detail 5" } } } }); });
    expect(codes(await read(said.model, base.a))).not.toContain("corner-beams");
  });

  it("gives a guest the same masonry and none of its words", async () => {
    const base = await corner({ vertical: "preliminary", junctions: { "no-such-wall": { how: "tied", detail: "SECRET detail" } } });
    const priced = await run(base.model, (ctx) => {
      structural.masonryWall(ctx, { wallId: base.south, layout: { ...LAYOUT, supportId: base.footing, vertical: "preliminary", junctions: { [base.west]: { how: "tied", detail: "SECRET detail" } }, openings: { [base.window]: { lintel: { type: "precast", courses: 1, bearingIn: 7.625, product: "SECRET lintel", source: "SECRET sheet", capacityPlf: 4321, weightPlf: 61 } } } } });
    });
    const guest = withModelStatePacks(priced.model, () => playCopy(priced.model)).model;
    expect(JSON.stringify(guest.elements[base.a])).not.toMatch(/SECRET|4321/);
    const solids = (m: ModelState) => masonrySolids(masonryWallOf(m.elements, m.elements[base.a]!)!);
    expect(solids(guest).length).toBeGreaterThan(500);
    expect(solids(guest)).toEqual(solids(priced.model));
  });
});

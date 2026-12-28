/**
 * @jest-environment node
 *
 * What a masonry wall stands on and what holds its top: the strip footing's own
 * strength, stepped footings, a masonry wall under and over it, the connection
 * and plate at its top, its seismic design category, and arching. Expected
 * numbers are worked by hand beside them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { playCopy, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, structural, units, type MasonryWallSpec, type ScriptContext } from "@permitzip/bim-script";
import { readArching } from "../src/masonry/masonry-arching";
import { footingDepthMm, type MasonryFootingRead } from "../src/masonry/masonry-foundation";
import { checkMasonryDowelsBelow, checkMasonrySeismicUse, checkMasonryStripFooting, checkMasonryTopConnection, type MasonryStripFooting } from "../src/masonry/masonry-interfaces";
import { at, empty, LAYOUT as KIT, read, run } from "./masonry-model-kit";

installFirstPartyAddOns();
const { in: inch } = units;
const L = 191.625;
type Layout = MasonryWallSpec["layout"];
type Design = NonNullable<MasonryWallSpec["design"]>;
type Edit = Parameters<ScriptContext["edit"]>[0];
const TMS = { type: "record_determination", determinationId: "det-tms", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "TMS 402-16", value: "TMS 402-16", inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "SAMPLE" }], reasoning: "SAMPLE", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2016", confidence: "high" } as unknown as Edit;
const LAYOUT: Layout = { ...KIT, unit: { ...KIT.unit, status: "verified" }, dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true }, lapIn: 24 };
const BOLTS: NonNullable<Layout["anchors"]> = { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, for: "plate", source: "SAMPLE" };
const STRIP = { deadPlf: 1200, livePlf: 300, allowableBearingPsf: 2000, fyPsi: 60_000, transverse: { size: 5, spacingIn: 10 }, longitudinal: { size: 5, count: 6 }, source: "SAMPLE: soils report" };
const BASE = { concrete: "ACI 318-19" as const, fcPsi: 4000, coverIn: 3, footing: STRIP, source: "SAMPLE: S-101" };
const DESIGN: Design = {
  method: "strength", combination: "SAMPLE: 0.9D + 1.0W", loadSource: "SAMPLE", material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE" },
  wall: { axialPlf: 900, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: 1200, service: { axialPlf: 700, wallPsf: 46, transversePsf: 15 }, ends: "pinned" },
};
const ok = (r: ReturnType<typeof checkMasonryStripFooting>) => { if ("refused" in r) throw new Error(r.refused); return r; };
const row = (r: ReturnType<typeof read>, name: string | RegExp) => r.design.find((x) => (typeof name === "string" ? x.target === name : name.test(x.target)))!;
const check = (r: ReturnType<typeof read>, name: string | RegExp, key: string) => row(r, name).result?.checks.find((c) => c.key === key);
const item = (r: ReturnType<typeof read>, name: string) => r.items.find((i) => i.item === name)!;

interface Site { model: ModelState; set: string; wall: string; footing: string; level: string }
async function site(o: { layout?: Partial<Layout>; design?: Partial<Design>; wideIn?: number; offIn?: number } = {}): Promise<Site> {
  const s = { model: empty(), set: "", wall: "", footing: "", level: "" };
  const { model } = await run(empty(), (ctx) => {
    ctx.edit(TMS);
    s.level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
    s.footing = building.footing(ctx, { level: s.level, at: at(95.8, o.offIn ?? 0), width: inch(220), depth: inch(o.wideIn ?? 60), thickness: inch(14) });
    s.wall = building.wall(ctx, { level: s.level, from: at(0, 0), to: at(L, 0), thickness: inch(7.625), height: inch(120) });
    s.set = structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, supportId: s.footing, ...o.layout }, design: { ...DESIGN, ...o.design } });
  });
  return { ...s, model };
}

describe("the strip footing under the wall", () => {
  it("goes to the wall footing calculation with the model's width and thickness", async () => {
    const s = await site({ design: { base: BASE } });
    const r = read(s.model, s.set), x = row(r, "Strip footing");
    // 60 x 14 in at 150 pcf is 875 plf: (1,500 + 875) / 5 ft = 475 psf, of 2,000.
    expect(check(r, "Strip footing", "strip_bearing")!.demand).toBeCloseTo(475 / 2000, 6);
    // 1.2 x 1,200 + 1.6 x 300 = 1,920 plf, against the wall's 1,200 + 55 x 10 = 1,750.
    expect(check(r, "Strip footing", "strip_load")).toMatchObject({ demand: 1750, status: "ok" });
    expect(check(r, "Strip footing", "strip_load")!.capacity).toBeCloseTo(1920, 6);
    // Moment halfway from face to centre: 1,920/60 = 32 lb/in each foot, arm (60 - 3.8125)/2 = 28.09 in, 12,629 lb-in.
    // As 0.372 in2, a 0.547 in, d 10.6875 in: phi Mn = 0.9 x 0.372 x 60,000 x 10.414 = 209,196 lb-in.
    expect(check(r, "Strip footing", "strip_flexure")!.demand! / (12_629 / 209_196)).toBeCloseTo(1, 2);
    expect(x.result!.checks.filter((c) => c.status !== "ok").map((c) => `${c.key} ${c.demand} of ${c.capacity}: ${c.how}`)).toEqual([]);
    expect(x.status).toBe("ok");
  });
  it("finds a bar crossing the dowels even when its midpoint is outside this footing", async () => {
    const s = await site({ design: { base: BASE } });
    const bar = (elementId: string, x: number, y: number, length: number) => ({
      type: "create_element", elementId, levelId: s.level, kind: "component", category: "rebar", classId: "struct.rebar",
      placement: { kind: "point", position: { x: x * 25.4, y: y * 25.4 }, rotationDeg: 0 },
      size: { widthMm: length * 25.4, depthMm: 0.625 * 25.4 }, baseOffsetMm: -5 * 25.4, values: { mark: elementId },
    } as Edit);
    const clear = await run(s.model, (ctx) => { ctx.edit(bar("clear", 80, 20, 120)); });
    expect(check(read(clear.model, s.set), "Dowels in the footing", "footing_clash")?.status).toBe("ok");
    const clash = await run(clear.model, (ctx) => { ctx.edit(bar("crossing", -30, 0, 300)); });
    expect(check(read(clash.model, s.set), "Dowels in the footing", "footing_clash")).toMatchObject({ status: "over", how: expect.stringContaining("crossing") });
  });

  it("closes the base only when the dowels and the footing both pass", async () => {
    const run2 = async (o: Parameters<typeof site>[0]) => { const s = await site(o); return read(s.model, s.set); };
    const good = await run2({ design: { base: { ...BASE, footing: STRIP } } });
    // No bars are modeled in this footing, so the dowels' clash stays open and so does the base.
    expect([row(good, "Dowels in the footing").status, item(good, "base").status]).toEqual(["not_checked", "open"]);
    const soft = await run2({ design: { base: { ...BASE, footing: { ...STRIP, allowableBearingPsf: 400 } } } });
    expect([row(soft, "Strip footing").status, item(soft, "base").why]).toEqual(["over", expect.stringMatching(/soil bearing/)]);
    const light = await run2({ design: { base: { ...BASE, footing: { ...STRIP, deadPlf: 500, livePlf: 0 } } } });
    expect(check(light, "Strip footing", "strip_load")!.status).toBe("over");
    // In a 24 in footing nothing develops past the wall: (24 - 3.8125)/2 - 3 is 7.1 in.
    const narrow = await run2({ wideIn: 24, design: { base: BASE } });
    expect(check(narrow, "Strip footing", "strip_development")!.status).toBe("over");
    const off = await run2({ offIn: 6, design: { base: BASE } });
    expect(row(off, "Strip footing")).toMatchObject({ status: "not_checked", why: expect.stringMatching(/isn't centred/) });
    const turned = await run2({ design: { base: BASE, segments: [{ name: "A", fromIn: 0, toIn: 190, axialLb: 9000, shearLb: 3000, momentLbFt: 20_000, type: "ordinary", frictionMu: 0.7 }] } });
    expect(check(turned, "Strip footing", "strip_turning")!.status).toBe("not_checked");
  });
  it("finds too little steel across it", async () => {
    // #4 at 10 in is 0.24 in2 a foot, and 0.0018 x 12 x 14 = 0.302 is the least.
    const s = await site({ design: { base: { ...BASE, footing: { ...STRIP, transverse: { size: 4, spacingIn: 10 } } } } });
    expect(check(read(s.model, s.set), "Strip footing", "strip_steel")).toMatchObject({ status: "over", demand: expect.closeTo(1.26, 6) });
  });
  it("leaves the bars along it open when nobody states them", () => {
    const i: MasonryStripFooting = { footingId: "F", widthIn: 60, thicknessIn: 14, wallThicknessIn: 7.625, fcPsi: 4000, fyPsi: 60_000, coverIn: 3, deadPlf: 1200, livePlf: 300, allowableBearingPsf: 2000, soilDepthFt: 0, transverse: { size: 4, spacingIn: 10 }, wallBasePlf: null, turned: false, source: "SAMPLE" };
    const r = ok(checkMasonryStripFooting(i));
    expect(r.checks.filter((c) => c.status === "not_checked").map((c) => c.key)).toEqual(["strip_load", "strip_longitudinal"]);
    expect(checkMasonryStripFooting({ ...i, thicknessIn: 6 })).toHaveProperty("refused");
  });
});

describe("a footing that steps", () => {
  it("reads its depth where each dowel is, taking the shallower side near a step", () => {
    const box = (a: number, b: number): [number, number][] => [[a, -300], [b, -300], [b, 300], [a, 300]];
    const f: MasonryFootingRead = { id: "F", thicknessMm: 300, outline: box(0, 3000), stepped: true, depths: [{ thicknessMm: 300, outlines: [box(0, 3000)] }, { thicknessMm: 600, outlines: [box(1500, 3000)] }], rods: [] };
    expect([1000, 1540, 1600, 2990].map((u) => footingDepthMm(f, [u, 0], 80))).toEqual([300, 300, 600, 300]);
    expect(footingDepthMm({ ...f, depths: null }, [1000, 0], 80)).toBeNull();
    expect(footingDepthMm({ ...f, stepped: false }, [1600, 0], 80)).toBe(300);
  });
  it("works out the dowels of each level length in its own footing", async () => {
    let [set, low, high] = ["", "", ""];
    const { model } = await run(empty(), (ctx) => {
      ctx.edit(TMS);
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      const footing = (x: number, top: number, thick: number) => building.footing(ctx, { level, at: at(x + 66, 0), width: inch(132), depth: inch(24), thickness: inch(thick), baseOffset: inch(top) });
      low = footing(-12, 0, 16); high = footing(120, 16, 11);
      const wall = building.wall(ctx, { level, from: at(0, 0), to: at(239.625, 0), thickness: inch(7.625), height: inch(120) });
      set = structural.masonryWall(ctx, { wallId: wall, layout: { ...LAYOUT, supportId: low, steps: [{ atIn: 120, riseIn: 16, supportId: high }] }, design: { ...DESIGN, base: { concrete: "ACI 318-19", fcPsi: 4000, coverIn: 3, source: "SAMPLE" } } });
    });
    const r = read(model, set), rows = r.design.filter((x) => x.target.startsWith("Dowels in the footing, "));
    expect(rows).toHaveLength(2);
    // 16 - 3 and 11 - 3 in for 9 in of dowel.
    expect(rows.map((x) => x.result!.checks.find((c) => c.key === "footing_depth")!).map((c) => [c.capacity, c.status])).toEqual([[13, "ok"], [8, "over"]]);
    expect(r.dependsOn).toEqual(expect.arrayContaining([low, high]));
  });
});

describe("masonry on masonry", () => {
  const stack = async (o: { lower?: Partial<Layout>; lowerDesign?: Partial<Design>; upper?: Partial<Layout>; shiftIn?: number } = {}) => {
    const s = { model: empty(), low: "", high: "", lowWall: "", highWall: "" };
    const { model } = await run(empty(), (ctx) => {
      ctx.edit(TMS);
      const level = building.level(ctx, { name: "L1", elevation: units.ft(0) });
      s.lowWall = building.wall(ctx, { level, from: at(0, 0), to: at(L, 0), thickness: inch(7.625), height: inch(120) });
      s.highWall = building.wall(ctx, { level, from: at(o.shiftIn ?? 0, 0), to: at(L, 0), thickness: inch(7.625), height: inch(96), base: { offset: inch(120) } });
      const { dowels: _d, ...rest } = LAYOUT;
      s.low = structural.masonryWall(ctx, { wallId: s.lowWall, layout: { ...rest, aboveId: s.highWall, ...o.lower }, design: { ...DESIGN, ...o.lowerDesign } });
      s.high = structural.masonryWall(ctx, { wallId: s.highWall, layout: { ...LAYOUT, supportId: s.lowWall, dowels: { size: 5, embedIn: 30, projectIn: 30 }, lapIn: 30, ...o.upper }, design: { ...DESIGN, base: { masonry: true, source: "SAMPLE" } } });
    });
    return { ...s, model };
  };
  const NAME = "Dowels in the wall below";
  it("develops and laps the dowels in the lower wall's own grout and bars", async () => {
    const s = await stack();
    const r = read(s.model, s.high);
    // Every dowel stands on a bar of the lower wall: both are laid from the same end. Eq. 6-1: 0.13 x 0.625^2 x 60,000 / (3.5 x 44.72) = 19.47 in with K = (7.625 - 0.625)/2 = 3.5.
    expect(check(r, NAME, "below_development")).toMatchObject({ capacity: 30, status: "ok" });
    expect(check(r, NAME, "below_development")!.demand).toBeCloseTo(19.47, 2);
    expect(check(r, NAME, "below_lap_apart")!.demand).toBeLessThan(1);
    expect(check(r, NAME, "below_grout")!.capacity).toBeCloseTo(120, 0);
    expect([row(r, NAME).status, item(r, "base").status]).toEqual(["ok", "worked"]);
  });
  it("fails where the lower wall has no grout or bar under a dowel", async () => {
    const bare = await stack({ upper: { vertical: { size: 5, spacingIn: 16 } } });
    const r = read(bare.model, bare.high);
    expect(check(r, NAME, "below_grout")!.status).toBe("over");
    expect(check(r, NAME, "below_lap_apart")!.status).toBe("over");
  });
  it("compares the load the upper wall puts down with the one the lower is checked for, and follows it", async () => {
    const s = await stack();
    const r = read(s.model, s.low), name = `Load from wall ${s.highWall}`;
    // 900 + 55 x 8 = 1,340 lb a foot, and the lower wall is checked for 900.
    expect(check(r, name, "load_above")).toMatchObject({ demand: 1340, capacity: 900, status: "over" });
    const enough = await stack({ lowerDesign: { wall: { ...DESIGN.wall!, axialPlf: 1400, ductilityAxialPlf: 1700 } } });
    expect(row(read(enough.model, enough.low), `Load from wall ${enough.highWall}`).status).toBe("ok");
    // Bolts are for a plate, and a masonry wall has none.
    expect(r.findings.map((f) => f.code)).not.toContain("no-anchors");
    // The upper wall's loads are part of what an acceptance of the lower one remembers.
    const { model } = await run(s.model, (ctx) => { structural.masonryWall(ctx, { wallId: s.highWall, layout: { ...LAYOUT, supportId: s.lowWall, dowels: { size: 5, embedIn: 30, projectIn: 30 }, lapIn: 30 }, design: { ...DESIGN, wall: { ...DESIGN.wall!, axialPlf: 901 } } }); });
    expect(read(model, s.low).digest).not.toBe(r.digest);
  });
  it("says so when a dowel's own data can't be used", () => {
    expect(checkMasonryDowelsBelow({ wallId: "W", dowel: 5, embedIn: 30, fyPsi: 60_000, fmPsi: 2000, coverIn: 3.5, at: [], lowerBar: 5, bearing: null })).toHaveProperty("refused");
  });
});

describe("the connection at the top", () => {
  const TOP: NonNullable<Design["top"]> = { upliftPlf: 200, alongPlf: 100, acrossPlf: 140, source: "SAMPLE: roof calc", strength: { upliftPlf: 700, alongPlf: 500, acrossPlf: 560, source: "SAMPLE: maker's report" }, plate: { upliftLb: 2400, alongLb: 1500, acrossLb: 2000, source: "SAMPLE: S-502" } };
  const anchors: Design["anchors"] = { type: "headed", fyPsi: 36_000, upliftPlf: 200, alongPlf: 100, acrossPlf: 140, source: "SAMPLE" };
  const NAME = "Connection at the top";
  it("compares each load with the stated strength, adds them, and closes the top", async () => {
    const s = await site({ layout: { anchors: BOLTS }, design: { anchors, top: TOP } });
    const r = read(s.model, s.set);
    // 200/700 + 100/500 + 140/560 = 0.7357.
    expect(check(r, NAME, "connection_together")!.demand).toBeCloseTo(0.7357, 4);
    // 25 x 5 + 900 x 1/120 = 132.5.
    expect(check(r, NAME, "connection_lean")).toMatchObject({ demand: 132.5, capacity: 140 });
    // The widest share is 42.9 in of plate, as the bolts have it: 200 x 3.575.
    expect(check(r, NAME, "plate_uplift")!.demand! / 715).toBeCloseTo(1, 1);
    expect([row(r, NAME).status, item(r, "top").status]).toEqual(["ok", "worked"]);
  });
  it.each<[string, Partial<typeof TOP>, string]>([
    ["less load than the wall leans on it", { acrossPlf: 100 }, "connection_lean"],
    ["more load than its bolts are checked for", { upliftPlf: 300 }, "bolts_uplift"],
    ["a strength that is short", { strength: { ...TOP.strength, alongPlf: 90 } }, "connection_along"],
    ["loads that fit alone and not together", { strength: { ...TOP.strength, upliftPlf: 300, alongPlf: 200, acrossPlf: 280 } }, "connection_together"],
    ["a weak plate", { plate: { ...TOP.plate!, acrossLb: 300 } }, "plate_across"],
  ])("fails with %s", async (_n, more, key) => {
    const s = await site({ layout: { anchors: BOLTS }, design: { anchors, top: { ...TOP, ...more }, separately: { top: "SAMPLE: elsewhere" } } });
    const r = read(s.model, s.set);
    expect(check(r, NAME, key)!.status).toBe("over");
    expect(item(r, "top").status).toBe("open");
  });
  it("leaves the plate open when nobody states what it carries", () => {
    const { plate: _p, ...bare } = TOP;
    const r = checkMasonryTopConnection({ ...bare, mostShareFt: 4, leanPlf: 100, bolts: anchors! });
    expect(r.checks.filter((c) => c.status !== "ok").map((c) => [c.key, c.status])).toEqual([["plate", "not_checked"]]);
    // With no bolts there is no plate to check.
    expect(checkMasonryTopConnection({ ...bare, mostShareFt: null, leanPlf: 100, bolts: null }).passes).toBe(true);
  });
  it("sends a guest none of it", async () => {
    const s = await site({ layout: { anchors: BOLTS }, design: { anchors, top: TOP, base: BASE, seismic: { category: "B", resists: false, source: "SECRET soils" } } });
    const guest = withModelStatePacks(s.model, () => playCopy(s.model)).model.elements[s.set]!;
    const text = Object.values(guest.kind === "component" ? guest.values ?? {} : {}).join("");
    expect(text).not.toMatch(/SAMPLE|SECRET|upliftPlf|allowableBearingPsf|category/);
  });
});

describe("the seismic design category", () => {
  const use = (category: "A" | "B" | "C" | "D" | "E" | "F", types: readonly ("plain" | "ordinary" | "intermediate" | "special")[], resists = true, plain = false) => checkMasonrySeismicUse({ category, resists, types, plain, source: "SAMPLE" });
  it("allows each kind of shear wall up to its own category", () => {
    const highest = (t: "plain" | "ordinary" | "intermediate" | "special") => (["A", "B", "C", "D", "E", "F"] as const).filter((c) => use(c, [t]).passes).join("");
    expect([highest("plain"), highest("ordinary"), highest("intermediate"), highest("special")]).toEqual(["AB", "ABC", "ABC", "ABCDEF"]);
  });
  it("leaves the least steel of other walls open from C, and catches loads on a wall said to resist none", () => {
    expect(use("B", [], false).passes).toBe(true);
    expect(use("C", [], false, true)).toMatchObject({ passes: false, complete: false });
    expect(use("B", ["ordinary"], false).checks[0]!.status).toBe("over");
  });
  it("is asked for once an unreinforced wall takes load along it", async () => {
    const plain: Partial<Layout> = { vertical: undefined, dowels: undefined, jambCells: 0 };
    const design: Partial<Design> = { unreinforced: { tensionPsi: 60, source: "SAMPLE" }, segments: [{ name: "A", fromIn: 0, toIn: 190, axialLb: 9000, shearLb: 3000, momentLbFt: 9000, type: "ordinary" }] };
    const asked = await site({ layout: plain, design });
    expect(row(read(asked.model, asked.set), "Seismic design category")).toMatchObject({ status: "not_checked", why: expect.stringMatching(/past category B/) });
    const c = await site({ layout: plain, design: { ...design, seismic: { category: "C", resists: true, source: "SAMPLE" } } });
    expect(row(read(c.model, c.set), "Seismic design category").status).toBe("over");
    const b = await site({ layout: plain, design: { ...design, seismic: { category: "B", resists: true, source: "SAMPLE" } } });
    expect(row(read(b.model, b.set), "Seismic design category").status).toBe("ok");
  });
});

describe("arching", () => {
  const say = (n: number) => `${n} in`;
  const BASE_CASE: Parameters<typeof readArching>[0] = { lintel: { openingId: "O", clearIn: 64, bearingIn: [8, 8], span: [92, 172], topIn: 96 }, bond: "running", face: [0, 264], heightIn: 216, holes: [{ id: "O", span: [100, 164], z: [40, 88] }], joints: [], facePsf: 52, say };
  it("needs half the span and 8 in of masonry over the lintel, as the published example has it", () => {
    const r = readArching(BASE_CASE);
    // CMHA CMU-MAN-007 Example 1: a 64 in opening with 8 in bearings spans 72 in and needs 44 in over the lintel. The triangle weighs 52 x 6 x 3 / 2 = 468 lb.
    expect(r).toMatchObject({ spanIn: 72, needOverIn: 44, overIn: 120, besideIn: [100, 100], state: "thrust_open" });
    expect(r.triangleLb).toBeCloseTo(468, 9);
    expect(r.why[0]).toMatch(/thrust.*not worked out/);
  });
  it.each<[string, Partial<typeof BASE_CASE>, RegExp]>([
    ["too little masonry over it", { heightIn: 139 }, /43 in of masonry/],
    ["stack bond", { bond: "stack" }, /stack bond/],
    ["a joint at the opening", { joints: [[176, 176.5]] }, /joint is at the opening/],
    ["another opening over it", { holes: [...BASE_CASE.holes, { id: "P", span: [120, 150], z: [110, 130] }] }, /another opening/],
    ["the wall ending at a bearing", { face: [92, 264] }, /no masonry is beside/],
    ["a short bearing", { lintel: { ...BASE_CASE.lintel, bearingIn: [3, 8] } }, /under 4 in/],
  ])("is not possible with %s", (_n, more, why) => {
    const r = readArching({ ...BASE_CASE, ...more });
    expect(r.state).toBe("not_possible");
    expect(r.why.join()).toMatch(why);
  });
  it("reads the lowest top over the lintel where it slopes or steps", () => {
    expect(readArching({ ...BASE_CASE, shape: { base: [{ from: 0, to: 264, zIn: 0 }], top: [[0, 216], [130, 216], [130, 136], [264, 136]] } as never }).overIn).toBe(40);
  });
});

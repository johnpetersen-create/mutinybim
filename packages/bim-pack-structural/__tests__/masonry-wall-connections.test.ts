/**
 * @jest-environment node
 *
 * What holds a masonry wall at its top, its base and where walls meet, read
 * from a model: each closes its open item by passing, stays open by failing,
 * and makes an acceptance stale when anything it was worked out from changes.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, defineScript, runScript, sliceModel, structural, units, type MasonryWallInfo, type MasonryWallSpec, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch } = units;
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:masonry-connections" }));
  let cur = model;
  if (output.kind === "edits") withUpgradePolicy(() => true, () => {
    for (const cmd of output.batches) {
      const r = executeCommand(cur, cmd);
      if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
type Edit = Parameters<ScriptContext["edit"]>[0];
const edit = (m: ModelState, cmd: unknown) => run(m, (ctx) => ctx.edit(cmd as Edit));
const read = async (m: ModelState, id: string): Promise<MasonryWallInfo> => { const got: MasonryWallInfo[] = []; await run(m, (ctx) => { got.push(structural.masonryWallOf(ctx, id)); }); return got[0]!; };
const at = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
const record = (edition: string) => ({
  type: "record_determination", determinationId: "det-tms", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: `TMS 402-${edition.slice(2)}`, value: `TMS 402-${edition.slice(2)}`,
  inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE" }], reasoning: "SAMPLE", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
}) as unknown as Edit;

/** The recorded edition changed for another. */
const supersede = (edition: string) => { const { determinationId, type: _t, subject: _s, key: _k, ...rest } = record(edition) as unknown as Record<string, unknown>; return { ...rest, type: "supersede_determination", determinationId, newDeterminationId: `det-tms-${edition}` }; };

type Layout = MasonryWallSpec["layout"];
type Design = NonNullable<MasonryWallSpec["design"]>;
const LAYOUT: Layout = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, source: "Synthetic unit", status: "verified" }, bearing: "bearing", grout: "partial", vertical: { size: 5, spacingIn: 32 },
  bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], lintel: { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5 }, dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true }, lapIn: 24,
  anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, for: "plate", source: "SAMPLE" },
};
const PLATE: NonNullable<Design["anchors"]> = { type: "headed", fyPsi: 36_000, upliftPlf: 200, alongPlf: 100, acrossPlf: 140, source: "SAMPLE: roof calc" };
const BASE: NonNullable<Design["base"]> = { concrete: "ACI 318-19", fcPsi: 4000, coverIn: 3, source: "SAMPLE: S-101" };
const DESIGN: Design = {
  method: "strength", combination: "SAMPLE: 0.9D + 1.0W", loadSource: "SAMPLE", material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE" },
  wall: { axialPlf: 900, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: 1200, service: { axialPlf: 700, wallPsf: 46, transversePsf: 15 }, ends: "pinned" },
  anchors: PLATE, base: BASE,
  separately: { top: "SAMPLE: roof diaphragm calc", movement_joints: "SAMPLE: S-501 note 4", lateral: "SAMPLE: not in the lateral system" },
};
interface Site { model: ModelState; wall: string; footing: string; level: string; set: string; bars: string[] }
interface Options { layout?: Partial<Layout>; design?: Partial<Design>; edition?: string; mat?: boolean; before?: (ctx: ScriptContext, wall: string, level: string) => void }
/** A wall 16 ft by 10 ft on a footing 14 in thick with a mat 3 in off its bottom. */
async function site(o: Options = {}): Promise<Site> {
  const s: Site = { model: undefined as never, wall: "", footing: "", level: "", set: "", bars: [] };
  s.model = await run({ modelId: "masonry-connect", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    ctx.edit(record(o.edition ?? "2016"));
    s.level = building.level(ctx, { name: "L1", elevation: ft(0) });
    s.footing = building.footing(ctx, { level: s.level, at: at(95.8, 0), width: inch(220), depth: inch(24), thickness: inch(14), mark: "F1" });
    if (o.mat !== false) s.bars = building.rebarMat(ctx, { level: s.level, at: at(95.8, 0), xLength: inch(212), yLength: inch(20), xCount: 3, yCount: 1, spacing: inch(9), diameter: inch(0.625), bottomCenter: inch(-10.6875), clearGap: inch(0), lower: "y", mark: "M" } as Parameters<typeof building.rebarMat>[1]);
    s.wall = building.wall(ctx, { level: s.level, from: at(0, 0), to: at(191.625, 0), thickness: inch(7.625), height: inch(120) });
    o.before?.(ctx, s.wall, s.level);
    s.set = structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, supportId: s.footing, ...o.layout }, design: { ...DESIGN, ...o.design } });
  });
  return s;
}
const row = (r: MasonryWallInfo, target: string) => r.design.find((d) => d.target === target)!;
const check = (r: MasonryWallInfo, target: string, key: string) => row(r, target).checks.find((c) => c.key === key);
const item = (r: MasonryWallInfo, name: string) => r.separate.find((i) => i.item === name)!;
const BOLTS = "Anchor bolts", FOOT = "Dowels in the footing";

describe("worked-out connections", () => {
  it("closes its bolts and its base by itself, and leaves the plate to be stated", async () => {
    const s = await site();
    const r = await read(s.model, s.set);
    expect(r.design.filter((d) => d.status !== "ok").map((d) => `${d.target}: ${d.why}`)).toEqual([]);
    expect([item(r, "anchors").status, item(r, "base").status, item(r, "top").status]).toEqual(["worked", "worked", "stated"]);
    expect(r).toMatchObject({ engineering: "complete", unresolved: [] });
    const bare = await site({ design: { separately: { movement_joints: "SAMPLE: S-501", lateral: "SAMPLE: none" } } });
    const open = await read(bare.model, bare.set);
    expect(item(open, "top")).toMatchObject({ status: "open", why: expect.stringContaining("The plate") });
    expect(open.engineering).toBe("open");
  });

  it("turns the plate's load a foot into the worst bolt's", async () => {
    const s = await site();
    const r = await read(s.model, s.set);
    // Bolts near 10, 52.9, 95.8, 138.7 and 181.6 in: an inner one takes 42.9 in of plate, 3.58 ft.
    const c = check(r, BOLTS, "tension_steel")!;
    expect(c.demand! / 200).toBeGreaterThan(3.5);
    expect(c.demand! / 200).toBeLessThan(3.75);
    // The wall leans 25 x 5 + 900/120 = 132.5 lb a foot on its top.
    expect(check(r, BOLTS, "top_reaction")).toMatchObject({ demand: 132.5, capacity: 140, status: "ok" });
  });

  it.each<[string, Options, string, string, string]>([
    ["too much uplift", { design: { anchors: { ...PLATE, upliftPlf: 2000 } } }, BOLTS, "tension_steel", "anchors"],
    ["a load across the plate under the wall's own", { design: { anchors: { ...PLATE, acrossPlf: 100 } } }, BOLTS, "top_reaction", "anchors"],
    ["dowels past the cover", { layout: { dowels: { size: 5, embedIn: 11.5, projectIn: 24, hooked: true } } }, FOOT, "footing_depth", "base"],
    ["straight dowels too short", { layout: { dowels: { size: 5, embedIn: 9, projectIn: 24 } } }, FOOT, "footing_tension", "base"],
    // The mat's upper bar runs under the wall 10.06 in down; a hook 10.4 in down lies in it.
    ["a hook through the footing's bar", { layout: { dowels: { size: 5, embedIn: 10.4, projectIn: 24, hooked: true } } }, FOOT, "footing_clash", "base"],
  ])("keeps the item open and over with %s, whatever is said to be elsewhere", async (_n, o, target, key, name) => {
    const s = await site({ ...o, design: { ...o.design, separately: { ...DESIGN.separately, anchors: "SAMPLE: elsewhere", base: "SAMPLE: elsewhere" } } });
    const r = await read(s.model, s.set);
    expect(check(r, target, key)?.status).toBe("over");
    expect(row(r, target).status).toBe("over");
    expect(item(r, name)).toMatchObject({ status: "open", why: expect.stringContaining("does not meet a check") });
    expect(r.engineering).toBe("over");
    expect(r.findings.some((f) => f.severity === "error" && f.code === "design-over")).toBe(true);
  });

  it("never passes a footing with no bars modeled, a bolt in an open cell, or a base on a wall", async () => {
    const s = await site({ mat: false });
    const r = await read(s.model, s.set);
    expect(check(r, FOOT, "footing_clash")?.status).toBe("not_checked");
    expect(item(r, "base").status).toBe("open");
    const deep = await site({ layout: { anchors: { ...LAYOUT.anchors!, embedIn: 10 } } });
    const d = await read(deep.model, deep.set);
    expect(row(d, BOLTS)).toMatchObject({ status: "not_checked", why: expect.stringContaining("open cell") });
    expect(item(d, "anchors").status).toBe("open");
    const lone = await site({ layout: { supportId: undefined } });
    expect(row(await read(lone.model, lone.set), FOOT).status).toBe("not_checked");
  });

  it("goes stale with the footing, its bars, the dowels, the bolts and the loads on them", async () => {
    const s = await site();
    const accepted = await run(s.model, (ctx) => structural.acceptMasonryWall(ctx, s.set));
    const choice = async (m: ModelState) => (await read(m, s.set)).choice;
    expect(await choice(accepted)).toBe("current");
    expect(await choice(await edit(accepted, { type: "move_elements", ids: [s.bars[0]], delta: { x: 0, y: 25.4 } }))).toBe("stale");
    expect(await choice(await edit(accepted, { type: "delete_elements", ids: [s.bars[1]], policy: "disconnect" }))).toBe("stale");
    expect(await choice(await edit(accepted, { type: "set_element_values", elementIds: [s.footing], values: { "struct.footing_thickness_mm": 406.4 } }))).toBe("stale");
    const again = (layout: Partial<Layout>, design: Partial<Design> = {}) => run(accepted, (ctx) => { structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, supportId: s.footing, ...layout }, design: { ...DESIGN, ...design } }); });
    expect(await choice(await again({}))).toBe("current");
    expect(await choice(await again({ dowels: { ...LAYOUT.dowels!, embedIn: 9.5 } }))).toBe("stale");
    expect(await choice(await again({ anchors: { ...LAYOUT.anchors!, spacingIn: 32 } }))).toBe("stale");
    expect(await choice(await again({}, { anchors: { ...PLATE, upliftPlf: 210 } }))).toBe("stale");
    expect(await choice(await again({}, { base: { ...BASE, fcPsi: 3000 } }))).toBe("stale");
    expect(await choice(await edit(accepted, supersede("2022")))).toBe("stale");
    expect((await read(accepted, s.set)).findings.map((f) => f.code)).not.toContain("choice-stale");
  });
});

describe("lintel stirrups", () => {
  const door = (ctx: ScriptContext, wall: string) => { building.wallOpening(ctx, { wall, along: inch(96), sill: inch(0), width: inch(80.375), height: inch(80), mark: "D1" }); };
  const lintel = { courses: 3, bearingIn: 15.625, bars: { size: 6 as const, count: 1 }, barDepthIn: 20.5, stirrups: { size: 4 as const, spacingIn: 8, topBars: { size: 4 as const, count: 1 } } };
  const loads = { lintels: { "*": { uniformPlf: 4600, service: { uniformPlf: 3000, spanOver: 360 } } }, strips: { widthIn: 48, source: "SAMPLE" } };
  it("lays them, counts them and uses them", async () => {
    const s = await site({ before: door, layout: { lintel, bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }] }, design: loads });
    const r = await read(s.model, s.set);
    const laid = r.bars.filter((b) => b.role === "stirrup");
    // 80.375 in clear at 8 in: the ends 4 in, 72.375 in between them in ten spaces.
    expect(laid.length).toBe(11);
    expect(r.quantities.bars.find((b) => b.size === 4)!.pieces).toBeGreaterThanOrEqual(12);
    expect(new Set(laid.map((b) => b.key)).size).toBe(11);
    // Outside height 20.5 + 0.375 + 0.5 - (2.5 - 0.25 - 0.5) = 19.625 in: 15.625 in straight and two hooks of 8.78 in (half round 3.5 in, and 2.5 in on).
    expect(laid[0]!.lengthMm / 25.4).toBeGreaterThan(19.625 + 2 * 3);
    const c = check(r, "Lintel over D1", "shear")!;
    expect(c.how).toMatch(/stirrups/);
    expect(check(r, "Lintel over D1", "stirrup_spacing")!.demand!).toBeCloseTo(7.2375, 3);
    const without = await site({ before: door, layout: { lintel: { ...lintel, stirrups: undefined } }, design: loads });
    expect(check(await read(without.model, without.set), "Lintel over D1", "shear")!.capacity!).toBeLessThan(c.capacity!);
    const accepted = await run(s.model, (ctx) => structural.acceptMasonryWall(ctx, s.set, { despite: "SAMPLE: open items settled by hand" }));
    const next = await run(accepted, (ctx) => { structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, supportId: s.footing, lintel: { ...lintel, stirrups: { ...lintel.stirrups, spacingIn: 10 } } }, design: { ...DESIGN, ...loads } }); });
    expect((await read(next, s.set)).choice).toBe("stale");
  });
  it("are not offered to a precast lintel, and don't fit a lintel one course deep", async () => {
    await expect(site({ before: door, layout: { lintel: { type: "precast", courses: 1, bearingIn: 7.625, product: "SAMPLE", source: "SAMPLE", stirrups: lintel.stirrups } as never } })).rejects.toThrow(/Masonry layout/);
    const s = await site({ before: door, layout: { lintel: { ...lintel, courses: 1, barDepthIn: 4.5 } } });
    expect((await read(s.model, s.set)).findings.map((f) => f.code)).toContain("stirrup-fit");
  });
});

describe("methods and editions on a wall", () => {
  const { service: _s, ductilityAxialPlf: _d, ...down } = DESIGN.wall!;
  const asd: Partial<Design> = { method: "allowable", loads: "service", wall: { ...down, transversePsf: 15 }, anchors: { ...PLATE, acrossPlf: 90 }, base: { ...BASE, factoredAxialPlf: 1700, factoredShearPlf: 125 } };
  it("checks by allowable stress when the design says so", async () => {
    const s = await site({ design: asd });
    const r = await read(s.model, s.set);
    expect(check(r, "Wall, each foot out of plane", "steel_stress")?.clause).toBe("TMS 402-16 8.3.3.1");
    expect(check(r, BOLTS, "tension_breakout")?.clause).toBe("TMS 402-16 8.1.3.3.1");
    expect(r.engineering).toBe("complete");
  });
  it("won't take loads of the wrong level", async () => {
    await expect(site({ design: { ...asd, loads: undefined } })).rejects.toThrow(/service loads/);
    await expect(site({ design: { ...asd, wall: DESIGN.wall } })).rejects.toThrow(/belong to strength design/);
    await expect(site({ design: { loads: "service" } })).rejects.toThrow(/factored loads/);
    await expect(site({ design: { base: { ...BASE, factoredAxialPlf: 10 } } })).rejects.toThrow(/Leave factoredAxialPlf/);
    const s = await site({ design: { ...asd, base: BASE } });
    expect(check(await read(s.model, s.set), FOOT, "footing_bearing")?.status).toBe("not_checked");
  });
  it.each(["2013", "2022"])("runs under the %s edition and cites it", async (edition) => {
    const s = await site({ edition, ...(edition === "2022" ? { design: { anchors: { ...PLATE, fuPsi: 58_000 } } } : {}) });
    const r = await read(s.model, s.set);
    expect(r.code).toBe(`TMS 402-${edition}`);
    const clauses = r.design.flatMap((d) => d.checks.map((c) => c.clause)).filter((c) => c.startsWith("TMS"));
    expect(clauses.length).toBeGreaterThan(20);
    expect(clauses.every((c) => c.startsWith(`TMS 402-${edition.slice(2)} `))).toBe(true);
    expect(r.findings.some((f) => f.code === "edition-basis")).toBe(edition === "2022");
  });
  it("refuses an edition with no rules here", async () => {
    const s = await site({ edition: "2011" });
    const r = await read(s.model, s.set);
    expect(r.design.every((d) => d.status === "not_checked")).toBe(true);
  });
  it("checks a wall with no bars only once its tension is stated", async () => {
    const plain: Partial<Layout> = { vertical: undefined, dowels: undefined, grout: "solid" };
    const bare = await site({ layout: plain, design: { base: undefined } });
    expect(row(await read(bare.model, bare.set), "Wall, each foot out of plane")).toMatchObject({ status: "not_checked", why: expect.stringContaining("unreinforced") });
    const s = await site({ layout: plain, design: { base: undefined, unreinforced: { tensionPsi: 80, source: "SAMPLE table row" } } });
    expect(check(await read(s.model, s.set), "Wall, each foot out of plane", "tension")).toMatchObject({ clause: "TMS 402-16 9.2.4.1" });
    const both = await site({ design: { unreinforced: { tensionPsi: 80, source: "SAMPLE table row" } } });
    expect(row(await read(both.model, both.set), "Wall, each foot out of plane").why).toMatch(/Leave one out/);
  });
});

describe("a wall that works with this one", () => {
  const beams = [40, 80, "top" as const].map((h) => ({ at: h, bars: { size: 5 as const, count: 2 } }));
  const tee = async (theirs: typeof beams) => {
    let other = "";
    const s = await site({ layout: { bondBeams: beams }, before: (ctx, _w, level) => {
      other = building.wall(ctx, { level, from: at(96, 0), to: at(96, 96), thickness: inch(7.625), height: inch(120) });
      const { anchors: _a, dowels: _d, ...rest } = LAYOUT;
      structural.masonryWall(ctx, { wallId: other, layout: { ...rest, bondBeams: theirs } });
    } });
    const joined = await run(s.model, (ctx) => { structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, bondBeams: beams, supportId: s.footing, junctions: { [other]: { how: "tied", detail: "SAMPLE: bars through" } } }, design: { ...DESIGN, junctions: { [other]: { bars: { size: 5, count: 2 }, legIn: 30, factoredShearLb: 9000, source: "SAMPLE" } } } }); });
    return { s, joined, other };
  };
  it("checks the bond beams both walls have there, and goes stale with the other wall's", async () => {
    const { s, joined, other } = await tee(beams);
    const r = await read(joined, s.set);
    // Bars at 36, 76 and 116 in in both.
    expect(check(r, `Junction with ${other}`, "junction_spacing")).toMatchObject({ demand: 40, status: "ok" });
    expect(row(r, `Junction with ${other}`).status).toBe("ok");
    const accepted = await run(joined, (ctx) => structural.acceptMasonryWall(ctx, s.set, { despite: "SAMPLE: open items settled by hand" }));
    const changed = await run(accepted, (ctx) => { const { anchors: _a, dowels: _d, ...rest } = LAYOUT; structural.masonryWall(ctx, { wallId: other, layout: { ...rest, bondBeams: beams.slice(2) } }); });
    const after = await read(changed, s.set);
    expect(after.choice).toBe("stale");
    expect(check(after, `Junction with ${other}`, "junction_spacing")?.status).toBe("over");
  });
});

it("gives a guest the stirrups and none of the strengths or loads", async () => {
  const lintel = { ...LAYOUT.lintel!, courses: 3, barDepthIn: 20.5, stirrups: { size: 4 as const, spacingIn: 8, topBars: { size: 4 as const, count: 1 } } } as NonNullable<Layout["lintel"]>;
  const s = await site({ layout: { lintel }, design: { anchors: { ...PLATE, source: "SECRET roof calc" }, base: { ...BASE, source: "SECRET sheet" } } });
  const guest = withModelStatePacks(s.model, () => playCopy(s.model)).model;
  // Long settings are stored in parts: read them as one text.
  const el = guest.elements[s.set]!;
  const words = Object.values(el.kind === "component" ? el.values ?? {} : {}).join("");
  expect(words).not.toMatch(/SECRET|upliftPlf|fyPsi|fcPsi/);
  expect(words).toContain("stirrups");
});

describe("how the wall is laid, with the checks", () => {
  const beams = (...ats: (number | "top")[]) => ats.map((at) => ({ at, bars: { size: 5, count: 1 } }));
  const rows = async (layout: Partial<Layout>, design: Partial<Design> = {}) => { const s = await site({ layout, design }); return (await read(s.model, s.set)).design; };
  const row = (all: MasonryWallInfo["design"], name: string) => all.find((x) => x.target === name)!;
  it("checks a stack bond wall once its bond beams are close, with their steel", async () => {
    const stack = { bond: "stack", bondSource: "SAMPLE" } as const;
    const close = await rows({ ...stack, bondBeams: beams(40, 80, "top") });
    expect(row(close, "Stack bond, horizontal steel").status).toBe("ok");
    expect(row(close, "Wall, each foot out of plane").why).not.toMatch(/stack bond/);
    const wide = await rows({ ...stack, bondBeams: beams("top") });
    expect(row(wide, "Stack bond, horizontal steel").status).toBe("over");
    expect(row(wide, "Wall, each foot out of plane")).toMatchObject({ status: "not_checked", why: expect.stringMatching(/48 in apart/) });
  });
  it("checks the bolts each side of an open joint as their own plate", async () => {
    for (const beamBars of ["cut", "through"] as const) {
      const got = (await rows({ movementJoints: { widthIn: 0.5, at: [56], beamBars, source: "SAMPLE", ...(beamBars === "through" ? { sleeveIn: 24 } : {}) } })).find((x) => x.target === BOLTS)!;
      expect(got.status).toBe("ok");
      // Two on the 56 in side and three or four on the other, never one line of five through the joint.
      expect(got.checks[0]!.how).toMatch(/^Bolt \d of [234],/);
    }
  });
});

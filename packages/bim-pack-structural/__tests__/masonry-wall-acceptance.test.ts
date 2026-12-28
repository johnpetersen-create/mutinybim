/**
 * @jest-environment node
 *
 * What a masonry wall's acceptance stands on: horizontal bars counted only
 * where they really run and to the top of the wall, nothing open accepted
 * without a reason, and an acceptance that goes stale with whatever it was
 * worked out from, under the wall and over it.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { masonryWallOf } from "../src";
import { building, defineScript, runScript, sliceModel, structural, units, type MasonryWallInfo, type MasonryWallSpec, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, PARTS_PACK_VALUES_FEATURE, "graph:determinations"];
const { ft, in: inch } = units;
const empty = (): ModelState => ({ modelId: "masonry-accept", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:masonry-accept" }));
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
const edit = (m: ModelState, cmd: unknown) => run(m, (ctx) => ctx.edit(cmd as Parameters<ScriptContext["edit"]>[0]));
const read = async (m: ModelState, id: string): Promise<MasonryWallInfo> => {
  const got: MasonryWallInfo[] = [];
  await run(m, (ctx) => { got.push(structural.masonryWallOf(ctx, id)); });
  return got[0]!;
};

const T = 7.625 / 2;
const at = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
const RECORD = {
  type: "record_determination", determinationId: "det-tms", subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "TMS 402-16", value: "TMS 402-16",
  inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "SAMPLE" }], reasoning: "SAMPLE", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2016", confidence: "high",
} as unknown as Command;

const LAYOUT: MasonryWallSpec["layout"] = {
  unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "Synthetic unit", status: "unverified" }, bearing: "bearing", grout: "partial", vertical: { size: 5, spacingIn: 32 },
  bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], lintel: { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5 }, dowels: { size: 5, embedIn: 8, projectIn: 24 }, lapIn: 24, groutPcf: 140,
};
const DESIGN: NonNullable<MasonryWallSpec["design"]> = {
  method: "strength", combination: "SAMPLE: 0.9D + 1.0W", loadSource: "SAMPLE", material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "SAMPLE" },
  wall: { axialPlf: 900, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: 1200, service: { axialPlf: 700, wallPsf: 46, transversePsf: 15 }, ends: "pinned" },
};
const SEGMENT = { name: "A", fromIn: 0, toIn: 191.625, axialLb: 9000, shearLb: 6000, momentLbFt: 40_000, ductilityAxialLb: 9000, type: "ordinary" as const, frictionMu: 0.7 };

interface Site { model: ModelState; wall: string; footing: string; level: string; set: string; upper: string }
/** One wall, 16 ft by 10 ft, on a footing. `heightIn` and an upper wall make it a knee wall. */
async function site(o: { layout?: Partial<MasonryWallSpec["layout"]>; design?: MasonryWallSpec["design"] | null; heightIn?: number; upper?: boolean; before?: (ctx: ScriptContext, wall: string) => void } = {}): Promise<Site> {
  const s = { wall: "", footing: "", level: "", set: "", upper: "" };
  const height = o.heightIn ?? 120;
  const model = await run(empty(), (ctx) => {
    ctx.edit(RECORD as Parameters<ScriptContext["edit"]>[0]);
    s.level = building.level(ctx, { name: "L1", elevation: ft(0) });
    s.footing = building.footing(ctx, { level: s.level, at: at(95.8, 0), width: inch(208), depth: inch(24), thickness: inch(12), mark: "F1" });
    s.wall = building.wall(ctx, { level: s.level, from: at(0, 0), to: at(191.625, 0), thickness: inch(2 * T), height: inch(height) });
    if (o.upper) s.upper = building.wall(ctx, { level: s.level, from: at(0, 0), to: at(191.625, 0), thickness: inch(5.5), height: inch(72), base: { offset: inch(height) } });
    o.before?.(ctx, s.wall);
    s.set = structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, supportId: s.footing, ...(o.upper ? { aboveId: s.upper } : {}), ...o.layout }, ...(o.design === null ? {} : { design: o.design ?? DESIGN }) });
  });
  return { model, ...s };
}
const check = (r: MasonryWallInfo, target: RegExp, key: string) => r.design.find((d) => target.test(d.target))?.checks.find((c) => c.key === key);
const DESPITE = { despite: "SAMPLE: the open items are settled by hand" };

const beam = (at: "top" | number, size: 4 | 5 | 6 = 5, count = 2) => ({ at, bars: { size, count } });
const segments = (more: Partial<typeof SEGMENT> = {}) => ({ ...DESIGN, segments: [{ ...SEGMENT, ...more }] });
describe("horizontal bars in shear", () => {
  const spacing = async (bondBeams: ReturnType<typeof beam>[], o: Parameters<typeof site>[0] = {}) => {
    const s = await site({ ...o, layout: { bondBeams, ...o.layout }, design: o.design ?? segments() });
    const r = await read(s.model, s.set);
    return { widest: check(r, /Segment/, "horizontal_spacing")?.demand, top: check(r, /Segment/, "top_bar")?.demand, r };
  };
  it("counts the height over the highest bond beam: one beam 8 in up a 10 ft wall is not 8 in spacing", async () => {
    // The bars are in the first course, 4 in up, so 116 in of the wall has none.
    expect(await spacing([beam(8)])).toMatchObject({ widest: 116, top: 116 });
  });

  it("reads one top beam, regular beams and uneven ones by the widest height without a bar", async () => {
    expect(await spacing([beam("top")])).toMatchObject({ widest: 116, top: 4 });
    // Bars at 36, 76 and 116 in, and at 20, 28 and 116 in.
    expect(await spacing([beam(40), beam(80), beam("top")])).toMatchObject({ widest: 40, top: 4 });
    expect(await spacing([beam(24), beam(32), beam("top")])).toMatchObject({ widest: 88, top: 4 });
  });

  it("counts nothing where there is no beam", async () => {
    const { r } = await spacing([]);
    const seg = r.design.find((d) => /Segment/.test(d.target))!;
    expect(seg.checks.some((c) => c.key === "horizontal_spacing" && c.status === "ok")).toBe(false);
    expect(seg.checks.find((c) => c.key === "shear")!.how).toMatch(/horizontal bars 0 lb/);
  });

  it("uses the least bars of the beams that cross", async () => {
    // 0.5 x 0.40 in2 x 60 ksi x 191.625 in over 80 in, with one No. 4 pair among No. 6 pairs.
    const { r } = await spacing([beam(40, 6), beam("top", 4)]);
    expect(check(r, /Segment/, "shear")!.how).toContain(`horizontal bars ${Math.round((0.5 * 0.4 * 60_000 * 191.625) / 80).toLocaleString("en-US")} lb`);
  });

  it("drops a beam an opening breaks inside the segment, and keeps it for one it crosses whole", async () => {
    // A window from 70 to 110 in along, 40 to 88 in up, breaks the beam at 64 in.
    const o = { before: (ctx: ScriptContext, wall: string) => { building.wallOpening(ctx, { wall, along: inch(90), sill: inch(40), width: inch(40.375), height: inch(48), mark: "W1" }); }, layout: { jambCells: 1 } };
    const whole = await spacing([beam(64), beam("top")], { ...o, design: segments({ toIn: 60 }) });
    expect(whole.widest).toBe(60);
    const across = await spacing([beam(64), beam("top")], { ...o, design: segments() });
    expect(across.r.design.find((d) => /Segment/.test(d.target))!.why).toMatch(/Opening W1 is inside it/);
    // The segment reaches 4 in into the opening's jamb: refused, not rounded.
    expect((await spacing([beam(64)], { ...o, design: segments({ toIn: 76 }) })).r.design.find((d) => /Segment/.test(d.target))!.status).toBe("not_checked");
  });

  it("asks whether the bars are hooked only when they are needed", async () => {
    const all = [beam(40), beam(80), beam("top")];
    expect(check((await spacing(all)).r, /Segment/, "shear_hooks")).toBeUndefined();
    const heavy = segments({ shearLb: 100_000, momentLbFt: 60_000 });
    expect(check((await spacing(all, { design: heavy })).r, /Segment/, "shear_hooks")?.status).toBe("not_checked");
    expect(check((await spacing(all, { design: heavy, layout: { beamHooks: true } })).r, /Segment/, "shear_hooks")).toBeUndefined();
  });
});

const SEPARATELY = { base: "SAMPLE: footing calc F1", top: "SAMPLE: roof diaphragm calc", anchors: "SAMPLE: bolt calc", movement_joints: "SAMPLE: S-501 note 4", lateral: "SAMPLE: not in the lateral system" };
const { movement_joints: _joints, ...WITHOUT_JOINTS } = SEPARATELY;
const VERIFIED = { ...LAYOUT.unit, status: "verified" as const };
describe("acceptance", () => {
  const settled = { layout: { unit: VERIFIED }, design: { ...DESIGN, separately: SEPARATELY } };
  const refuses = async (s: Site, why: RegExp) => { await expect(run(s.model, (ctx) => structural.acceptMasonryWall(ctx, s.set))).rejects.toThrow(why); };
  const accept = (s: Site, despite?: string) => run(s.model, (ctx) => structural.acceptMasonryWall(ctx, s.set, despite ? { despite } : undefined));

  it("takes a wall with everything checked or stated, and nothing less", async () => {
    const s = await site(settled);
    const r = await read(s.model, s.set);
    expect(r.unresolved).toEqual([]);
    expect(r.engineering).toBe("complete");
    expect((await read(await accept(s), s.set)).choice).toBe("current");
  });

  it("is refused with no support, one that is gone, and one the wall runs past", async () => {
    await refuses(await site({ ...settled, layout: { ...settled.layout, supportId: undefined } }), /What carries the masonry/);
    const s = await site(settled);
    const gone = { ...s, model: await edit(s.model, { type: "delete_elements", ids: [s.footing], policy: "disconnect" }) };
    await refuses(gone, /not on its support/);
    // No dowel is laid where nothing carries the wall.
    expect((await read(gone.model, s.set)).bars.some((b) => b.role === "dowel")).toBe(false);
  });

  it.each<[string, Parameters<typeof site>[0], RegExp]>([
    ["no loads down or across the wall", { ...settled, design: { ...settled.design, wall: undefined } }, /State the load down and across/],
    ["bars nobody chose", { ...settled, layout: { ...settled.layout, vertical: "preliminary" } }, /PRELIMINARY BARS/],
    ["an unverified unit", { ...settled, layout: {} }, /not verified/],
    ["an item with no reference", { ...settled, design: { ...settled.design, separately: WITHOUT_JOINTS } }, /Movement joints/],
    ["a wall too tall for its bars", { ...settled, design: { ...settled.design, wall: { ...DESIGN.wall!, transversePsf: 200 } } }, /out-of-plane bending/i],
    ["no dowels", { ...settled, layout: { ...settled.layout, dowels: undefined } }, /no bar crosses the base/],
  ])("is refused with %s", async (_name, o, why) => { await refuses(await site(o), why); });

  it("asks for the strips beside an opening, and checks them once their width is stated", async () => {
    const before = (ctx: ScriptContext, wall: string) => { building.wallOpening(ctx, { wall, along: inch(96), sill: inch(40), width: inch(48.375), height: inch(48), mark: "W1" }); };
    const loads = { ...settled.design, lintels: { "*": { uniformPlf: 900, service: { uniformPlf: 620, spanOver: 600 } } } };
    await refuses(await site({ ...settled, design: loads, before }), /State the width of strip/);
    const s = await site({ ...settled, design: { ...loads, strips: { widthIn: 48, source: "SAMPLE: six times the thickness" } }, before });
    const r = await read(s.model, s.set);
    expect(r.design.filter((d) => /Strip/.test(d.target)).map((d) => d.target)).toEqual(["Strip before W1", "Strip after W1"]);
    // 48 in takes half of the 48.375 in opening too: 25 psf becomes 37.6 across 10 ft, 188 lb at each end of a foot of it.
    const strip = check(r, /Strip before/, "shear")!;
    expect(strip.demand).toBeCloseTo((25 * (48 + 48.375 / 2)) / 48 * 5 + (900 * (48 + 48.375 / 2)) / 48 / 120, 6);
  });

  it.each(["strength", "allowable"] as const)("credits one actual bar over a 144 in strip in %s design", async (method) => {
    const s = await site({
      layout: { vertical: { size: 5, spacingIn: 120 }, jambCells: 0 },
      design: {
        ...DESIGN, method, strips: { widthIn: 144, source: "Synthetic tributary strip" },
        ...(method === "allowable" ? {
          loads: "service", combination: "Synthetic service load",
          wall: { axialPlf: 700, eccentricityIn: 1, wallPsf: 46, transversePsf: 15, ends: "pinned" },
        } : {}),
      },
      before: (ctx, wall) => { building.wallOpening(ctx, { wall, along: inch(24), sill: inch(40), width: inch(16.375), height: inch(48), mark: "W1" }); },
    });
    const r = masonryWallOf(s.model.elements, s.model.elements[s.set]!)!;
    const strip = r.design.find((d) => d.target === "Strip after W1")!;
    // Only the bar at 123.8 in stands between 32.2 and 176.2 in.
    // Spreading it over just 120 in would add 20% fictitious steel.
    expect(strip.result?.values["asIn2PerFt"]).toBeCloseTo(0.31 * 12 / 144, 8);
  });

  it("keeps the reason with the wall, and what was open", async () => {
    const s = await site({});
    await expect(accept(s, "ok")).rejects.toThrow(/open/);
    const r = await read(await accept(s, DESPITE.despite), s.set);
    expect(r).toMatchObject({ choice: "current", despite: DESPITE.despite });
    expect(r.unresolved.length).toBeGreaterThan(0);
    expect(r.engineering).not.toBe("complete");
    expect(r.findings.find((f) => f.code === "accepted-open")?.message).toContain(DESPITE.despite);
  });

  it("goes stale when what is under or over the wall moves, grows or goes", async () => {
    const s = await site({ heightIn: 48, upper: true, layout: { anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, source: "SAMPLE" } } });
    const accepted = await run(s.model, (ctx) => structural.acceptMasonryWall(ctx, s.set, DESPITE));
    expect((await read(accepted, s.set)).choice).toBe("current");
    const after = async (cmd: unknown) => (await read(await edit(accepted, cmd), s.set)).choice;
    // The footing moved 4 in across, still under the wall.
    expect(await after({ type: "move_elements", ids: [s.footing], delta: { x: 0, y: 4 * 25.4 } })).toBe("stale");
    expect(await after({ type: "set_element_values", elementIds: [s.footing], values: { "struct.footing_thickness_mm": 406.4 } })).toBe("stale");
    expect(await after({ type: "delete_elements", ids: [s.footing], policy: "disconnect" })).toBe("stale");
    expect(await after({ type: "move_elements", ids: [s.upper], delta: { x: 25.4, y: 0 } })).toBe("stale");
    expect(await after({ type: "delete_elements", ids: [s.upper], policy: "disconnect" })).toBe("stale");
    const door = await run(accepted, (ctx) => { building.wallOpening(ctx, { wall: s.upper, along: inch(96), sill: inch(0), width: inch(40), height: inch(60), mark: "UP" }); });
    expect((await read(door, s.set)).choice).toBe("stale");
    // Something nowhere near it changes nothing.
    const far = await run(accepted, (ctx) => { building.wall(ctx, { level: s.level, from: at(0, 900), to: at(100, 900), thickness: inch(6), height: inch(96) }); });
    expect((await read(far, s.set)).choice).toBe("current");
  });

  it.each<[string, Partial<MasonryWallSpec["layout"]>, Partial<NonNullable<MasonryWallSpec["design"]>>]>([
    ["bond beams", { bondBeams: [beam("top"), beam(64)] }, {}], ["bars", { vertical: { size: 6, spacingIn: 32 } }, {}], ["dowels", { dowels: { size: 5, embedIn: 8, projectIn: 30 } }, {}],
    ["material", {}, { material: { ...DESIGN.material, fmPsi: 2500 } }], ["loads", {}, { wall: { ...DESIGN.wall!, transversePsf: 20 } }],
  ])("goes stale when the %s change", async (_name, layout, design) => {
    const s = await site({});
    const accepted = await run(s.model, (ctx) => structural.acceptMasonryWall(ctx, s.set, DESPITE));
    const next = await run(accepted, (ctx) => { structural.masonryWall(ctx, { wallId: s.wall, layout: { ...LAYOUT, supportId: s.footing, ...layout }, design: { ...DESIGN, ...design } }); });
    expect((await read(next, s.set)).choice).toBe("stale");
  });
});

describe("a framed wall over masonry", () => {
  const bolts = { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, source: "SAMPLE" };
  it("puts bolts along its plate and not in its doorway", async () => {
    const s = await site({ heightIn: 48, upper: true, layout: { anchors: bolts } });
    const door = await run(s.model, (ctx) => { building.wallOpening(ctx, { wall: s.upper, along: inch(96), sill: inch(0), width: inch(40), height: inch(60), mark: "UP" }); });
    const r = await read(door, s.set);
    expect(r.quantities.anchors).toBeGreaterThan(3);
    // The doorway is 76 to 116 in along, and each end bolt is 10 in from its plate's end.
    const { masonryWallOf } = jest.requireActual<typeof import("@permitzip/bim-pack-structural")>("@permitzip/bim-pack-structural");
    const at = masonryWallOf(door.elements, door.elements[s.set]!)!.bars.filter((b) => b.role === "anchor").map((b) => (b.u0 + b.u1) / 2 / 25.4);
    expect(at.filter((u) => u > 66.1 && u < 125.9)).toEqual([]);
  });

  it("lays none with nothing above, unless a plate alone is stated", async () => {
    const none = await site({ layout: { anchors: bolts } });
    const r = await read(none.model, none.set);
    expect(r.quantities.anchors).toBe(0);
    expect(r.findings.map((f) => f.code)).toContain("anchor-nothing-above");
    const plate = await site({ layout: { anchors: { ...bolts, for: "plate" } } });
    expect((await read(plate.model, plate.set)).quantities.anchors).toBeGreaterThan(3);
  });
});

describe("on another wall", () => {
  it("is not carried over an opening that runs to that wall's top", async () => {
    let set = "";
    const m = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "L1", elevation: ft(0) });
      const low = building.wall(ctx, { level, from: at(0, 0), to: at(191.625, 0), thickness: inch(2 * T), height: inch(48) });
      building.wallOpening(ctx, { wall: low, along: inch(96), sill: inch(0), width: inch(40), height: inch(48), mark: "LOW" });
      const high = building.wall(ctx, { level, from: at(0, 0), to: at(191.625, 0), thickness: inch(2 * T), height: inch(72), base: { offset: inch(48) } });
      set = structural.masonryWall(ctx, { wallId: high, layout: { ...LAYOUT, supportId: low } });
    });
    expect((await read(m, set)).support).toMatchObject({ state: "not_supported", why: expect.stringContaining("runs to its top") });
  });
});

describe("structural.masonryModule", () => {
  it("gives the sizes that need no cut unit", async () => {
    await run(empty(), (ctx) => {
      expect(structural.masonryModule("height", inch(100))).toMatchObject({ under: inch(96), over: inch(104), onModule: false });
      expect(structural.masonryModule("length", inch(191.625))).toMatchObject({ modules: 24, onModule: true });
      expect(structural.masonryModule("opening", inch(40.375)).onModule).toBe(true);
      ctx.report("ok", true);
    });
  });
});

describe("one material a wall", () => {
  it("refuses wood or steel on a masonry wall, and masonry on a framed one", async () => {
    const s = await site();
    const frame = { studSize: "2x8" as const, studSpacing: inch(16), topPlates: 2 as const, bearing: "bearing" as const };
    await expect(run(s.model, (ctx) => { structural.frameWall(ctx, { wall: s.wall, ...frame } as Parameters<typeof structural.frameWall>[1]); })).rejects.toThrow(/built in masonry/);
    await expect(run(s.model, (ctx) => { structural.steelWall(ctx, { wallId: s.wall, layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing" } }); })).rejects.toThrow(/built in masonry/);
  });
});

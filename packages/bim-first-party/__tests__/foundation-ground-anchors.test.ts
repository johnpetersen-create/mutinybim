/**
 * @jest-environment node
 *
 * Slopes, stepped bottoms, frost exceptions, footings left out, and sill bolts
 * in slabs, block and stem walls, read from a model through the script kit.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import * as kernel from "@permitzip/bim-kernel";
import { DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, slabTopRange, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY, footingPlanOutline, outlineText, stepsText, toLocal } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type FoundationDepthInfo, type FoundationDepthSpec, type ScriptContext } from "@permitzip/bim-script";

import masonryExample from "../../bim-script/examples/reinforced-masonry-walls";

installFirstPartyAddOns();
/** An up-to-date server: every feature the kernel names. The masonry example uses several. */
const FEATURES: string[] = [...new Set([...gatedRecordFeatures(), ...Object.entries(kernel).flatMap(([name, value]) => (name.endsWith("_FEATURE") && typeof value === "string" ? [value] : []))])];
const { ft, in: inch } = units;
const empty: ModelState = { modelId: "foundation-depth", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const apply = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, c) => {
  const r = executeCommand(m, c);
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => { body(ctx); ctx.report("ran", true); } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:foundation-depth" }));
  return output.kind === "edits" ? withModelStatePacks(model, () => apply(model, output.batches)) : model;
}
const lint = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.foundation_depth")); });
const inches = (m: { value: number } | null) => (m ? Math.round((m.value / 0.0254) * 100) / 100 : null);

const IRC = (edition: string): Command => ({
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: `IRC ${edition}`,
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: edition }, { key: "source_reference", value: "test" }], reasoning: "test", decidedBy: "test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "high",
} as Command);

let base: ModelState;
let wall = "";
let strip = "";
let level = "";
beforeAll(async () => {
  // A 20 ft wall along x on a level at 10 ft: strip 16 x 8 in with its top at 8 ft, 8 in stem wall. Bottom at 7'-4".
  base = await run(empty, (ctx) => {
    level = building.level(ctx, { name: "L1", elevation: ft(10) });
    wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(5.5), height: ft(9) });
    strip = structural.layFoundation(ctx, { level, walls: [{ wall, strip: { width: inch(16), thickness: inch(8), top: ft(8), mark: "F1" }, stem: { thickness: inch(8) } }] }).made.strips[wall]!;
    structural.frameWall(ctx, { wall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
  });
});
/** Level ground at 118 in, then a bank past `edge` ft south, falling (or rising) `by` in over 10 ft. */
const bank = (id: string, edge: number, by: number, reach = 60): Command => ({
  type: "civil.build_grading_surface", id, name: id, levelId: level, featureLineIds: [],
  spotPoints: [-50, 70].flatMap((x) => ([[-reach - edge, 118 + by], [-edge - 10, 118 + by], [-edge, 118], [60, 118]] as const).map(([y, z]) => ({ xMm: x * 304.8, yMm: y * 304.8, elevationMm: z * 25.4 }))),
} as unknown as Command);
const on = (m: ModelState, ...ground: Command[]) => withModelStatePacks(m, () => apply(m, ground));
async function review(model: ModelState, spec: () => Partial<FoundationDepthSpec>): Promise<{ info: FoundationDepthInfo; model: ModelState }> {
  let info: FoundationDepthInfo | undefined;
  const after = await run(model, (ctx) => {
    const id = structural.foundationDepth(ctx, { footings: [{ id: strip, place: "exterior" }], ...spec() });
    info = structural.foundationDepthOf(ctx, id);
  });
  return { info: info!, model: after };
}
const confirmed = (depthIn: number) => ({ depthIn, status: "confirmed" as const, source: "building official" });
const codes = (i: FoundationDepthInfo) => i.findings.map((f) => f.code).sort();
const grade = { surfaces: ["g"] };

describe("slopes and frost from the side", () => {
  // The strip is 8 in thick, 16 in wide, its bottom 88 in up and its south face 8 in south of the wall.
  it("holds a footing back from a bank by a third of its height", async () => {
    // 72 in down over 10 ft from 5 ft south: bottom 30 in down, so 5 + 30 / 7.2 - 8 / 12 = 8.5 ft away. 24 in is asked for.
    const far = (await review(on(base, bank("g", 5, -72)), () => ({ grade, frost: confirmed(24) }))).info.footings[0]!.slope;
    expect(far).toMatchObject({ status: "met", kind: "descending" });
    expect(inches(far.required)).toBe(24);
    expect(inches(far.distance)).toBeCloseTo(102, 0);
    // From 1 ft south, 240 in down over 10 ft is steeper than 1 to 1: toe 124 in out, 45 degrees up 210 in. None of it is left, and 80 in is asked for.
    const near = await review(on(base, bank("g", 1, -240)), () => ({ grade, frost: confirmed(24) }));
    expect(near.info.footings[0]!.slope).toMatchObject({ status: "short" });
    expect(near.info.findings.find((f) => f.code === "slope-setback")?.severity).toBe("error");
    expect(lint(near.model).some((f) => f.rule === "struct.foundation_depth_short")).toBe(true);
    // The official accepted something else. It is kept as an exception, not a pass.
    const other = await review(on(base, bank("g", 1, -240)), () => ({ grade, frost: confirmed(24), footings: [{ id: strip, place: "exterior", slopeAlternate: "official's letter of 3 May" }] }));
    expect(other.info.footings[0]!.slope).toMatchObject({ status: "excepted" });
    expect(other.info.footings[0]!.slope.why).toContain("letter of 3 May");
    // The ground there also comes in under the frost depth from the side.
    expect(codes(near.info)).toContain("side-frost");
    expect(inches(near.info.footings[0]!.nearestGround)).toBeLessThan(24);
  });
  it("holds a footing back from a rise by half its height", async () => {
    const { info } = await review(on(base, bank("g", 5, 72)), () => ({ grade, frost: confirmed(24) }));
    expect(info.footings[0]!.slope).toMatchObject({ status: "met", kind: "ascending" });
    expect(inches(info.footings[0]!.slope.required)).toBe(36);
    expect(inches(info.footings[0]!.slope.distance)).toBe(52);
  });
  it("doesn't call ground clear that it can't see", async () => {
    const { info } = await review(base, () => ({ grade: { elevationIn: 118, source: "survey" }, frost: confirmed(24) }));
    expect(info.footings[0]!.slope.status).toBe("not_checked");
  });
});

describe("frost exceptions with limits", () => {
  const at = { grade: { elevationIn: 118, source: "survey" }, frost: confirmed(48) };
  const with_ = (exception: object) => review(base, () => ({ ...at, footings: [{ id: strip, place: "exterior", exception: { source: "the engineer", ...exception } as never }] }));
  it("still holds an insulated shallow footing to the depth its design gives", async () => {
    expect((await with_({ kind: "insulated_shallow" })).info.footings[0]!.frost.status).toBe("not_checked");
    expect((await with_({ kind: "insulated_shallow", depthIn: 16 })).info.footings[0]!.frost).toMatchObject({ status: "not_checked", why: expect.stringContaining("Deep enough") });
    expect((await with_({ kind: "insulated_shallow", depthIn: 31 })).info.footings[0]!.frost.status).toBe("short");
  });
  it("lets a small accessory building off, and no other", async () => {
    expect((await with_({ kind: "accessory_light_frame", areaFt2: 600, eaveFt: 10 })).info.footings[0]!.frost.status).toBe("excepted");
    for (const x of [{ areaFt2: 601, eaveFt: 10 }, { areaFt2: 600, eaveFt: 10.5 }, { areaFt2: 200 }, {}]) {
      const { info } = await with_({ kind: "accessory_light_frame", ...x });
      expect(info.footings[0]!.frost.status).toBe("short");
      expect(codes(info)).toContain("accessory-limits");
    }
    expect((await with_({ kind: "accessory_other", areaFt2: 401, eaveFt: 9 })).info.footings[0]!.frost.status).toBe("short");
  });
});

describe("which footings", () => {
  const grade = { elevationIn: 118, source: "survey" };
  it("names one nearby that nobody reviewed, until it is listed or left out", async () => {
    let extra = "", far = "";
    const more = await run(base, (ctx) => {
      extra = building.footing(ctx, { level, at: { x: ft(10), y: ft(12) }, width: inch(30), depth: inch(30), thickness: inch(12), mark: "PX" });
      far = building.footing(ctx, { level, at: { x: ft(10), y: ft(90) }, width: inch(30), depth: inch(30), thickness: inch(12), mark: "PY" });
    });
    const one = await review(more, () => ({ grade, frost: confirmed(24), minimum: { depthIn: 12, source: "engineer" } }));
    expect(one.info.unreviewed).toEqual([extra]);
    expect(one.info.unreviewed).not.toContain(far);
    expect(one.info.complete).toBe(false);
    expect(lint(one.model).some((f) => f.message.includes("PX"))).toBe(true);
    const out = await review(more, () => ({ grade, frost: confirmed(24), minimum: { depthIn: 12, source: "engineer" }, leftOut: [{ id: extra, reason: "a deck by others" }] }));
    expect(out.info.unreviewed).toEqual([]);
    expect(out.info.complete).toBe(true);
  });
  it("measures a stepped bottom where the ground is low, not at its shallowest", async () => {
    // Bottom 8 in deep, and 20 in deep past x = 10 ft. The ground is 10 in lower there.
    const stepped = withModelStatePacks(base, () => {
      const f = base.elements[strip]!;
      if (f.kind !== "component") throw new Error("not a footing");
      const o = footingPlanOutline(f)!, turn = f.placement?.kind === "point" ? f.placement.rotationDeg ?? 0 : 0, local = o.map((p) => toLocal(p, f.position, turn)), x = local.map((p) => p.x), y = local.map((p) => p.y);
      const box = (a: number) => [{ x: a, y: Math.min(...y) }, { x: Math.max(...x), y: Math.min(...y) }, { x: Math.max(...x), y: Math.max(...y) }, { x: a, y: Math.max(...y) }];
      return apply(base, [{ type: "set_element_values", elementIds: [strip], values: { [FOOTING_OUTLINE_KEY]: outlineText(local), [FOOTING_STEPS_KEY]: stepsText([{ thicknessMm: 8 * 25.4, outlines: [local] }, { thicknessMm: 20 * 25.4, outlines: [box(0)] }]) } } as Command]);
    });
    const ground: Command = { type: "civil.build_grading_surface", id: "g", name: "g", levelId: level, featureLineIds: [], spotPoints: [-20, 20].flatMap((y) => ([[-20, 110], [10, 110], [10.1, 100], [40, 100]] as const).map(([x, z]) => ({ xMm: x * 304.8, yMm: y * 304.8, elevationMm: z * 25.4 }))) } as unknown as Command;
    const { info } = await review(on(stepped, ground), () => ({ grade: { surfaces: ["g"] }, frost: confirmed(22) }));
    // West: 110 - 88 = 22. East: 100 - 76 = 24. The shallowest bottom with the lowest ground would have read 12.
    expect(inches(info.footings[0]!.depth)).toBe(22);
    expect(info.footings[0]!.frost.status).toBe("met");
  });
});

describe("sill bolts", () => {
  const anchors = (over: object = {}) => ({ rule: "irc" as const, diameterIn: 0.5, embedIn: 7, walls: [wall], ...over }) as never;
  const seismic = (category: string, stories = 1, townhouse = false) => ({ category, stories, townhouse, source: "engineer" });
  const washer = { widthIn: 3, lengthIn: 3, thicknessIn: 0.229, holeIn: 0.6875 };
  const look = (over: object, model = base) => review(apply(model, [IRC("2021")]), () => ({ anchors: anchors(over) }));
  it("asks for the earthquake rules where they apply", async () => {
    expect(codes((await look({})).info)).toContain("no-seismic-category");
    expect(codes((await look({ seismic: seismic("B") })).info)).not.toContain("plate-washer");
    expect(codes((await look({ seismic: seismic("C") })).info)).not.toContain("plate-washer");
    expect(codes((await look({ seismic: seismic("C", 1, true) })).info)).toContain("plate-washer");
    expect(codes((await look({ seismic: seismic("D1"), washer })).info)).not.toContain("plate-washer");
    for (const w of [{ ...washer, thicknessIn: 0.2 }, { ...washer, widthIn: 2.5 }, { ...washer, holeIn: 0.75 }, { ...washer, slotIn: 2, cutWasher: true }, { ...washer, slotIn: 1.75 }]) expect(codes((await look({ seismic: seismic("D1"), washer: w })).info)).toContain("plate-washer");
    expect(codes((await look({ seismic: seismic("E") })).info)).toContain("seismic-e");
    // Over two stories: 4 ft apart, not 6.
    expect(inches((await look({ seismic: seismic("D0", 3), washer })).info.plates[0]!.widestGap)!).toBeLessThanOrEqual(48);
    expect(inches((await look({ seismic: seismic("D0", 2), washer })).info.plates[0]!.widestGap)!).toBeGreaterThan(48);
  });
  it("gives each piece of a cut plate its own end bolts", async () => {
    const { info } = await look({ seismic: seismic("B"), stockFt: 12 });
    expect(info.plates).toHaveLength(2);
    expect(info.plateJoints).toHaveLength(1);
    expect(inches(info.plateJoints[0]!.x)).toBe(120);
    const x = info.bolts.map((b) => inches(b.x)!);
    // Within 12 in of the joint on both sides, and no nearer than 3-1/2.
    expect(x.filter((v) => v < 120 && v >= 108 && v <= 116.5)).toHaveLength(1);
    expect(x.filter((v) => v > 120 && v <= 132 && v >= 123.5)).toHaveLength(1);
  });
  const design = { fcPsi: 3000, kind: "headed", fyPsi: 36_000, fuPsi: 58_000, ductile: true, headAreaIn2: 0.291, plate: { specificGravity: 0.5, fcPerpPsi: 625, source: "synthetic", cd: 1.6 } };
  const words = { combination: "synthetic", source: "synthetic" };
  const loads = (alongPlf: number) => [{ walls: [wall], strength: { alongPlf, ...words }, service: { alongPlf: alongPlf * 0.6, ...words } }];
  it("checks each bolt where it stands, and never takes missing loads as none", async () => {
    const none = await look({ seismic: seismic("B"), washer, design });
    expect(codes(none.info)).toContain("no-anchor-loads");
    expect(none.info.bolts.every((b) => b.checks.length === 0)).toBe(true);
    const ok = await look({ seismic: seismic("B"), washer, design, loads: loads(200) });
    expect(ok.info.bolts.every((b) => b.checks.length > 0 && b.checks.every((c) => c.status === "met"))).toBe(true);
    // The bolts hold the whole 20 ft plate between them, with nothing counted twice.
    const held = ok.info.bolts.reduce((sum, b) => sum + (b.checks.find((c) => c.key === "shear_breakout_along")?.demand ?? 0), 0);
    expect(held).toBeCloseTo(200 * 20, 0);
    const over = await look({ seismic: seismic("B"), washer, design, loads: loads(900) });
    expect(over.info.findings.find((f) => f.code === "bolt-over")?.severity).toBe("error");
    expect(lint(over.model).some((f) => f.rule === "struct.foundation_depth_short")).toBe(true);
    // An earthquake category with a design that doesn't say so.
    expect(codes((await look({ seismic: seismic("D1"), washer, design, loads: loads(200) })).info)).toContain("design-no-seismic");
  });
  it("goes into a slab, on through where the pour is one, and into a turned-down edge", async () => {
    // A 4 in slab with a 12 in strip right under its south edge, and a plate along that edge.
    let on2 = "", slab = "", l2 = "";
    const slabbed = await run(empty, (ctx) => {
      l2 = building.level(ctx, { name: "S1", elevation: ft(0) });
      slab = building.floor(ctx, { level: l2, points: ([[0, 0], [20, 0], [20, 12], [0, 12]] as const).map(([x, y]) => ({ x: ft(x), y: ft(y) })), thickness: inch(4), material: "architecture.concrete_slab" });
      on2 = building.wall(ctx, { level: l2, from: { x: ft(0), y: inch(2.75) }, to: { x: ft(20), y: inch(2.75) }, thickness: inch(5.5), height: ft(9) });
      structural.frameWall(ctx, { wall: on2, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    });
    const top = withModelStatePacks(slabbed, () => slabTopRange(slabbed.elements[slab] as never).highMm);
    const kept = { strip, level };
    try {
      const strong = { seismic: seismic("B"), washer, design, loads: [{ ...loads(100)[0]!, walls: [on2] }], walls: [on2] };
      const set = apply(slabbed, [{ type: "set_element_placement", elementId: slab, placement: { ...(slabbed.elements[slab] as unknown as { placement: object }).placement }, baseOffsetMm: -top } as unknown as Command]);
      const under = await run(set, (ctx) => { strip = building.footing(ctx, { level: l2, at: { x: ft(10), y: inch(6) }, width: ft(20), depth: inch(12), thickness: inch(20), mark: "TD", baseOffset: inch(-4) } as never); });
      const thin = await look(strong, under);
      expect(thin.info.findings.find((f) => f.code === "thin-concrete")?.severity).toBe("error");
      expect(thin.info.bolts.every((b) => b.checks.length === 0)).toBe(true);
      const through = await look({ ...strong, monolithic: "poured in one" }, under);
      expect(codes(through.info)).not.toContain("thin-concrete");
      expect(through.info.bolts.length).toBeGreaterThan(3);
      expect(through.info.bolts.every((b) => b.into === slab)).toBe(true);
      // The bolt is 2-3/4 in from the slab's edge, less half its size: 2.5 in of cover.
      expect(through.info.bolts[1]!.checks.find((c) => c.key === "edge")?.capacity).toBeCloseTo(2.5, 1);
      // The same slab with its own edge turned down 16 in needs no such statement.
      const turned = apply(under, [{ type: "set_slab_edge_thickening", slabId: slab, thickeningId: "south", thickening: { edge: 0, widthMm: 12 * 25.4, depthMm: 16 * 25.4 } } as unknown as Command]);
      expect(codes((await look(strong, turned)).info)).not.toContain("thin-concrete");
    } finally { ({ strip, level } = kept); }
  });
  it("leaves bolts in block to that wall's masonry design", async () => {
    const kept = strip;
    const record = apply(empty, [{ ...IRC("2021"), determinationId: "det-tms", key: "code_of_record.structural.tms402", title: "TMS 402", value: "TMS 402-16", edition: "2016", inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "source_reference", value: "test" }] } as Command]);
    const garage = await withUpgradePolicy(() => true, async () => {
      const out = await runScript(masonryExample, { slice: sliceModel(record, masonryExample.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:garage" });
      if (out.kind !== "edits") throw new Error("the example made no edits");
      return withModelStatePacks(record, () => apply(record, out.batches));
    });
    const wood = Object.values(garage.elements).find((e) => e.kind === "wall" && Math.abs(e.height - 72 * 25.4) < 1 && Math.abs(e.thickness - 5.5 * 25.4) < 1)!;
    strip = Object.values(garage.elements).find((e) => e.kind === "component" && e.values?.mark === "MF4")!.id;
    const { info } = await look({ walls: [wood.id], seismic: seismic("B") }, garage);
    strip = kept;
    const p = info.plates[0]!;
    expect(p.byMasonry).not.toBeNull();
    expect(p.bolts).toBeGreaterThan(1);
    expect(info.bolts).toEqual([]);
    expect(p.byMasonry!.why.length).toBeGreaterThan(5);
  });
});

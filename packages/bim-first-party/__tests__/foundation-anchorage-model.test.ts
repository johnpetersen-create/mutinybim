/**
 * @jest-environment node
 *
 * What stands between a bolt that is placed and one that is shown to hold:
 * strength left unchecked, hold-downs link by link, plates, stepped walls,
 * frost from the side, insulation, drainage and slopes at an angle, read from
 * a model through the script kit.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import * as kernel from "@permitzip/bim-kernel";
import { DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { FOUNDATION_DEPTH_PLAN_GRAPHICS, foundationDepthOf, foundationDepthSets, foundationDepthSheet, lateralSystemOf, lateralSystems, LB_N } from "@permitzip/bim-pack-structural";
import { building, defineScript, runScript, sliceModel, structural, units, type FoundationDepthInfo, type FoundationDepthSpec, type ScriptContext } from "@permitzip/bim-script";

import lateralExample from "../../bim-script/examples/residential-lateral-system";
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
const words = { combination: "synthetic", source: "synthetic" };
const seismic = (category: string) => ({ category, stories: 1, townhouse: false, source: "engineer" });
const washer = { widthIn: 4.5, lengthIn: 3, thicknessIn: 0.229, holeIn: 0.6875 };
const steel = { fcPsi: 3000, kind: "headed" as const, fyPsi: 36_000, fuPsi: 58_000, ductile: true, headAreaIn2: 0.291 };
const plate = { specificGravity: 0.5, fcPerpPsi: 625, source: "synthetic", cd: 1.6 };
const anchors = (over: object = {}) => ({ rule: "irc", diameterIn: 0.5, embedIn: 7, walls: [wall], seismic: seismic("B"), washer, ...over }) as never;
const loads = (alongPlf: number, upliftPlf = 0) => [{ walls: [wall], strength: { alongPlf, upliftPlf, ...words }, service: { alongPlf: alongPlf * 0.6, upliftPlf: upliftPlf * 0.6, ...words } }];
const irc = () => apply(base, [IRC("2021")]);
const ground = { grade: { elevationIn: 118, source: "survey" }, frost: confirmed(24), minimum: { depthIn: 12, source: "engineer" } };
const read = (m: ModelState) => withModelStatePacks(m, () => foundationDepthOf(m.elements, foundationDepthSets(m.elements)[0]!)!);
const sheet = (m: ModelState) => withModelStatePacks(m, () => foundationDepthSheet(m, { subjectId: foundationDepthSets(m.elements)[0]!.id } as never)) as { title: string };
/** The diamonds the plan puts round what isn't shown to hold. */
const diamonds = (m: ModelState) => withModelStatePacks(m, () => {
  const el = foundationDepthSets(m.elements)[0]!;
  return FOUNDATION_DEPTH_PLAN_GRAPHICS.planGraphics(el, { elements: m.elements, detail: "medium" } as never)!.filter((g) => g.form === "polyline" && g.closed && g.points.length === 4 && Math.abs(g.points[0]!.x - g.points[2]!.x - 240) < 1e-6);
});

describe("a bolt at the right spacing with nothing said of its strength", () => {
  it("reads as not checked in the result, the plan, the sheet, the checks and the script", async () => {
    const { info, model } = await review(irc(), () => ({ ...ground, anchors: anchors() }));
    expect(info.plates[0]!.why).toBeNull();
    expect(info.bolts.length).toBeGreaterThan(3);
    expect(info.bolts.every((b) => b.strength === "not_checked")).toBe(true);
    expect(info.complete).toBe(false);
    expect(codes(info)).toContain("strength-unchecked");
    expect(diamonds(model)).toHaveLength(info.bolts.length);
    expect(sheet(model).title).toBe("Foundation depth: SILL BOLTS PLACED, STRENGTH NOT CHECKED");
    expect(JSON.stringify(sheet(model))).toContain("STRENGTH NOT CHECKED");
    expect(lint(model).some((f) => f.rule === "struct.foundation_depth_review" && f.message.includes("strength is not checked"))).toBe(true);
  });
  it("loses the marks once each one is checked and holds", async () => {
    const { info, model } = await review(irc(), () => ({ ...ground, anchors: anchors({ design: { ...steel, plate }, loads: loads(200) }) }));
    expect(info.bolts.every((b) => b.strength === "met")).toBe(true);
    expect(info.complete).toBe(true);
    expect(diamonds(model)).toEqual([]);
    expect(sheet(model).title).toContain("every listed depth met");
  });
  it("tells a guest nothing of it", async () => {
    const { model } = await review(irc(), () => ({ ...ground, holdDowns: [hold()], drainage: { to: "street_gutter", at: { xIn: 0, yIn: -600 }, elevationIn: 60, source: "PRIVATE survey" }, anchors: anchors() }));
    const guest = withModelStatePacks(model, () => playCopy(model)).model, el = foundationDepthSets(guest.elements)[0]!;
    expect(el.kind === "component" && Object.keys(el.values ?? {})).toEqual(["struct.foundation_bolts_drawn"]);
    expect(JSON.stringify(guest)).not.toContain("PRIVATE");
    expect(diamonds(guest)).toEqual([]);
  });
});

describe("a plate lifted through its sheathing", () => {
  const plan = (route?: object) => review(irc(), () => ({ ...ground, anchors: anchors({ design: { ...steel, plate }, loads: loads(100, 60), ...(route ? { plateDetail: [{ walls: [wall], route }] } : {}) }) }));
  it("is not resolved until its detail is stated and met", async () => {
    const bare = await plan();
    expect(bare.info.bolts.every((b) => b.strength === "not_checked")).toBe(true);
    expect(bare.info.complete).toBe(false);
    // A 4-1/2 in washer on a 5-1/2 in plate stops 1/2 in short of its edge.
    const met = await plan({ by: "shear_wall", nominalPlf: [730], source: "synthetic", upliftFrom: "shear" });
    const roof = await plan({ by: "shear_wall", nominalPlf: [730], source: "synthetic", upliftFrom: "roof_wind" });
    expect(roof.info.complete).toBe(false);
    expect(met.info.bolts.flatMap((b) => b.checks.filter((c) => c.status !== "met")).map((c) => `${c.key} ${c.status}`)).toEqual([]);
    expect(met.info.complete).toBe(true);
    const spaced = await plan({ by: "sheathing_uplift", boltSpacingIn: 16, panelIn: 0.4375, windOnly: true, source: "synthetic" });
    expect(spaced.info.bolts.some((b) => b.strength === "over")).toBe(true);
  });
});

const hold = (over: object = {}) => ({
  id: "HD1", wall, end: "start", offsetIn: 5, strength: { tensionLb: 2000, alongLb: 0, acrossLb: 0, ...words }, service: { tensionLb: 1200, compressionLb: 3000, ...words },
  device: { product: "synthetic strap", capacityLb: 1500, level: "service", source: "synthetic report" },
  post: { size: "(2) 2x6", capacityLb: 1400, level: "service", source: "synthetic", alongIn: 3, acrossIn: 5.5, fcPerpPsi: 625, plateSource: "synthetic" },
  anchor: { diameterIn: 0.625, embedIn: 10, design: { ...steel, headAreaIn2: 0.671 } }, footing: { capacityLb: 1300, level: "service", source: "synthetic" }, ...over,
}) as never;
describe("a hold-down followed to its footing", () => {
  const look = async (over: object = {}, more: object = {}) => (await review(irc(), () => ({ ...ground, holdDowns: [hold(over)], ...more }))).info;
  it("holds only with every link named and met", async () => {
    const info = await look(), h = info.holdDowns[0]!;
    expect(h.links.map((l) => `${l.key} ${l.status}`)).toEqual(["device met", "post met", "post_bearing met", "anchor met", "footing met"]);
    expect(h.status).toBe("met");
    expect(info.complete).toBe(true);
    // 5 in from the plate's start, and in the stem wall over the strip.
    expect(inches(h.x)).toBe(5);
    expect(h.toFooting).toEqual({ footing: strip, strengthLb: 2000, serviceLb: 1200 });
    // 3 x 5.5 x 625 = 10,312 lb under the post, with no gain at the plate's end.
    expect(h.links.find((l) => l.key === "post_bearing")!.capacityLb).toBeCloseTo(10_312.5, 6);
    for (const k of ["device", "post", "anchor", "footing", "strength", "service"]) {
      const less = await look({ [k]: undefined });
      expect(less.holdDowns[0]!.status).toBe("not_checked");
      expect(less.complete).toBe(false);
      expect(codes(less)).toContain("hold-down-open");
    }
  });
  it("fails at whichever link is too weak", async () => {
    const at = async (over: object) => (await look(over)).holdDowns[0]!.links.filter((l) => l.status === "over").map((l) => l.key);
    expect(await at({ device: { product: "synthetic strap", capacityLb: 1199, level: "service", source: "synthetic" } })).toEqual(["device"]);
    expect(await at({ device: { product: "synthetic strap", capacityLb: 1999, level: "strength", source: "synthetic" } })).toEqual(["device"]);
    expect(await at({ footing: { capacityLb: 1100, level: "service", source: "synthetic" } })).toEqual(["footing"]);
    expect(await at({ strength: { tensionLb: 9000, alongLb: 0, acrossLb: 0, ...words } })).toEqual(["anchor"]);
    // Shear on the same anchor: toward the wall's end, 5 in and the stem's 1-1/4 in past the plate or less.
    expect(await at({ strength: { tensionLb: 2000, alongLb: 6000, acrossLb: 0, ...words } })).toEqual(["anchor"]);
    expect(await at({ service: { tensionLb: 1200, compressionLb: 10_313, ...words } })).toEqual(["post_bearing"]);
    const { model } = await review(irc(), () => ({ ...ground, holdDowns: [hold({ footing: { capacityLb: 1100, level: "service", source: "synthetic" } })] }));
    expect(lint(model).some((f) => f.rule === "struct.foundation_depth_short" && f.message.includes("HD1"))).toBe(true);
    expect(diamonds(model)).toHaveLength(1);
    expect(sheet(model).title).toContain("A HOLD-DOWN DOES NOT PASS");
  });
  it("shares the concrete with the sill bolts beside it, both ways", async () => {
    const together = await look({}, { anchors: anchors({ design: { ...steel, plate }, loads: loads(100) }) });
    const h = together.holdDowns[0]!, first = together.bolts.map((b) => inches(b.x)!).sort((a, b) => a - b)[0]!;
    // The bolt keeps 2-1/2 in clear of the anchor, and each counts the other as a neighbor.
    expect(Math.abs(first - 5)).toBeGreaterThanOrEqual(2.5);
    expect(h.checks.find((c) => c.key === "spacing")!.capacity).toBeCloseTo(Math.abs(first - 5), 1);
    const alone = (await look()).holdDowns[0]!, cap = (x: typeof h) => x.checks.find((c) => c.key === "tension_breakout")!.capacity!;
    expect(cap(h)).toBeLessThan(cap(alone));
    const bolt = together.bolts.find((b) => inches(b.x) === first)!;
    expect(bolt.checks.find((c) => c.key === "spacing")!.capacity).toBeCloseTo(Math.abs(first - 5), 1);
  });
  it("shares the concrete with another hold-down, and with a bolt round a corner", async () => {
    const cap = (h: { checks: readonly { key: string; capacity: number | null }[] }) => h.checks.find((c) => c.key === "tension_breakout")!.capacity!;
    const two = await look({ offsetIn: 60 }, { holdDowns: [hold({ offsetIn: 60 }), hold({ id: "HD2", offsetIn: 72 })] }), one = await look({ offsetIn: 60 });
    expect(two.holdDowns.map((h) => h.checks.find((c) => c.key === "spacing")!.capacity)).toEqual([expect.closeTo(12, 6), expect.closeTo(12, 6)]);
    expect(cap(two.holdDowns[0]!)).toBeLessThan(cap(one.holdDowns[0]!) * 0.9);
    // A second wall runs off north from the middle of the first, its first bolt 6 to 12 in up its plate.
    let tee = "";
    const cross = await run(irc(), (ctx) => {
      tee = building.wall(ctx, { level, from: { x: ft(5), y: inch(2.75) }, to: { x: ft(5), y: ft(12) }, thickness: inch(5.5), height: ft(9) });
      structural.frameWall(ctx, { wall: tee, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    });
    const info = (await review(cross, () => ({ ...ground, holdDowns: [hold({ offsetIn: 60 })], anchors: anchors({ walls: [tee] }) }))).info, h = info.holdDowns[0]!;
    const away = Math.min(...info.bolts.map((b) => Math.hypot(inches(b.x)! - inches(h.x)!, inches(b.y)! - inches(h.y)!)));
    expect(away).toBeLessThan(20);
    expect(h.checks.find((c) => c.key === "spacing")!.capacity).toBeCloseTo(away, 1);
    expect(cap(h)).toBeLessThan(cap(one.holdDowns[0]!));
  });
  it("has nothing under it, or too little", async () => {
    expect((await look({ anchor: { diameterIn: 0.625, embedIn: 40, design: steel } })).holdDowns[0]!.links.find((l) => l.key === "anchor")).toMatchObject({ status: "not_checked" });
    expect((await look({ wall: "nowhere" })).holdDowns[0]!).toMatchObject({ status: "not_checked", x: null });
    expect((await look({ offsetIn: 239 })).holdDowns[0]!.x).not.toBeNull();
  });
  it("takes its tension from the lateral system, at that system's level, and not when that system has errors", async () => {
    const house = await withUpgradePolicy(() => true, async () => {
      const out = await runScript(lateralExample, { slice: sliceModel(empty, lateralExample.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:lateral" });
      if (out.kind !== "edits") throw new Error("the example made no edits");
      return withModelStatePacks(empty, () => apply(apply(empty, [IRC("2021")]), out.batches));
    });
    const [sys, lat] = withModelStatePacks(house, () => { const e = lateralSystems(house.elements)[0]!; return [e, lateralSystemOf(house.elements, e)!] as const; });
    const at = (id: string) => { const w = house.elements[lat.segments.find((s) => id.startsWith(`${s.id}:`))?.wallId ?? ""]; return w?.kind === "wall" ? w.start : { x: Infinity, y: 0 }; };
    const chord = lat.chords.filter((c) => c.to.kind === "foundation" && Math.hypot(c.at.x - at(c.from).x, c.at.y - at(c.from).y) < 6 * 25.4).sort((a, b) => b.tension - a.tension)[0]!;
    const seg = lat.segments.find((s) => chord.from.startsWith(`${s.id}:`))!, footing = chord.to.kind === "foundation" ? chord.to.id : "";
    const framed = await run(house, (ctx) => { structural.frameWall(ctx, { wall: seg.wallId, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 }); });
    const others = Object.values(framed.elements).filter((e) => e.kind === "component" && e.classId?.includes("footing") && e.id !== footing).map((e) => ({ id: e.id, reason: "not in this test" }));
    const spec = (service: object, system: string = sys.id) => () => ({ footings: [{ id: footing, place: "exterior" as const }], leftOut: others, holdDowns: [hold({ wall: seg.wallId, offsetIn: 3, lateral: { system, segment: seg.id }, service })] });
    const got = (await review(framed, spec(words))).info.holdDowns[0]!;
    const most = Math.max(...lat.chords.filter((c) => c.from === chord.from && c.to.kind === "foundation").map((c) => c.tension)) / LB_N;
    expect(most).toBeGreaterThan(100);
    // The system is stated at ASD, so it answers the service level and leaves the factored one to be typed.
    expect(got.tension.serviceLb).toBeCloseTo(most, 6);
    expect(got.tension.strengthLb).toBe(2000);
    expect(got.links.find((l) => l.key === "post_bearing")!.demandLb).toBeGreaterThan(0);
    // A typed tension can only add to it.
    expect((await review(framed, spec({ tensionLb: 1, ...words }))).info.holdDowns[0]!.tension.serviceLb).toBeCloseTo(most, 6);
    expect((await review(framed, spec({ tensionLb: most + 500, ...words }))).info.holdDowns[0]!.tension.serviceLb).toBeCloseTo(most + 500, 6);
    const lost = (await review(framed, spec(words, "nowhere"))).info.holdDowns[0]!;
    expect(lost.tension).toMatchObject({ strengthLb: null, serviceLb: null });
    expect(lost.status).toBe("not_checked");
    // Its record of the loading code gone, its forces aren't relied on.
    const broken = { ...framed, elements: Object.fromEntries(Object.entries(framed.elements).filter(([id]) => !id.includes("asce7"))) } as ModelState;
    expect((await review(broken, spec(words))).info.holdDowns[0]!.tension.serviceLb).toBeNull();
  });
  it("goes into block by the masonry bolt check", async () => {
    const kept = strip;
    try {
      const garage = await withUpgradePolicy(() => true, async () => {
        const start = apply(empty, [IRC("2021")]);
        const out = await runScript(masonryExample, { slice: sliceModel(start, masonryExample.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:garage" });
        if (out.kind !== "edits") throw new Error("the example made no edits");
        return withModelStatePacks(start, () => apply(start, out.batches));
      });
      const wood = Object.values(garage.elements).find((e) => e.kind === "wall" && Math.abs(e.height - 72 * 25.4) < 1 && Math.abs(e.thickness - 5.5 * 25.4) < 1)!;
      strip = Object.values(garage.elements).find((e) => e.kind === "component" && e.values?.mark === "MF4")!.id;
      const masonry = { method: "strength", fmPsi: 2000, type: "headed", fyPsi: 36_000, fuPsi: 58_000, thicknessIn: 7.625, groutedDepthIn: 40, endLeftIn: 9, endRightIn: 200 };
      const at = async (tensionLb: number, m: object | undefined) => (await review(garage, () => ({ holdDowns: [hold({ wall: wood.id, strength: { tensionLb, alongLb: 0, acrossLb: 0, ...words }, anchor: { diameterIn: 0.625, embedIn: 8, ...(m ? { masonry: m } : { design: steel }) } })] }))).info.holdDowns[0]!.links.find((l) => l.key === "anchor")!;
      expect((await at(2000, masonry)).status).toBe("met");
      expect((await at(20_000, masonry)).status).toBe("over");
      // A concrete design is no answer for block.
      expect(await at(2000, undefined)).toMatchObject({ status: "not_checked" });
      expect((await at(2000, { ...masonry, groutedDepthIn: 0 })).status).toBe("not_checked");
      expect((await at(2000, { ...masonry, method: "allowable" })).status).toBe("not_checked");
    } finally { strip = kept; }
  });
});

describe("plates inside the house, IRC 2021 R403.1.6 and .1", () => {
  it("lets approved fasteners hold an inside bearing wall, and not in an earthquake category", async () => {
    const uses = [{ walls: [wall], use: "interior_bearing" as const, fasteners: "approved pins, report 0000", source: "synthetic" }];
    const low = (await review(irc(), () => ({ anchors: anchors({ uses }) }))).info;
    expect(low.bolts).toEqual([]);
    expect(low.plates[0]!.why).toContain("approved pins");
    const high = (await review(irc(), () => ({ anchors: anchors({ uses, seismic: seismic("D1") }) }))).info;
    expect(codes(high)).toContain("interior-fasteners");
    expect(high.bolts.length).toBeGreaterThan(3);
    // Within 12 in of each end.
    const xs = high.bolts.map((b) => inches(b.x)!).sort((a, b) => a - b);
    expect(Math.max(xs[0]!, 240 - xs[xs.length - 1]!)).toBeLessThanOrEqual(12);
    const unknown = (await review(irc(), () => ({ anchors: anchors({ uses, seismic: undefined }) }))).info;
    expect(unknown.bolts.length).toBeGreaterThan(3);
  });
  it("asks for plate washers on braced lines alone", async () => {
    const at = async (use: string) => codes((await review(irc(), () => ({ anchors: anchors({ washer: undefined, seismic: seismic("D1"), uses: [{ walls: [wall], use, source: "synthetic" }] }) }))).info);
    expect(await at("interior_braced")).toContain("plate-washer");
    expect(await at("unbraced_line")).not.toContain("plate-washer");
  });
});

describe("a braced wall line on a foundation that steps, IRC 2021 R602.11.2", () => {
  // The base wall's sill is at 10 ft. A cripple wall goes on past its east end on a foundation 5 ft lower.
  let two: ModelState, low = "";
  beforeAll(async () => {
    two = await run(irc(), (ctx) => {
      low = building.wall(ctx, { level, from: { x: ft(20), y: ft(0) }, to: { x: ft(30), y: ft(0) }, thickness: inch(5.5), height: ft(6), base: { offset: ft(-5) } });
      structural.frameWall(ctx, { wall: low, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    });
  });
  const line = (over: object = {}) => [{ line: "A", floorIn: 132, sill: wall, cripple: low, lapFt: 4, crippleBracing: "synthetic: WSP full height", source: "synthetic", ...over }];
  const look = async (over: object = {}, category = "D1", a: object = {}) => (await review(two, () => ({ stepped: line(over), anchors: anchors({ seismic: seismic(category), ...a }) }))).info;
  it("asks for the sill's length, a bolt by the step, the lap and the cripple wall's bracing", async () => {
    const s = (await look()).stepped[0]!;
    // Bottoms at 120 and 60 in: they vary by 60 in, over 48.
    expect(inches(s.varies)).toBe(60);
    expect(Object.fromEntries(s.items.map((i) => [i.key, i.status]))).toMatchObject({ sill: "met", lap: "met", cripple: "met" });
    // The IRC's end bolt stands within 12 in of the plate's end, so the one 1 ft to 3 ft from the step needs to be asked for.
    const near = (await look()).bolts.map((b) => 240 - inches(b.x)!).filter((d) => d >= 12 && d <= 36);
    expect(s.items.find((i) => i.key === "bolt")!.status).toBe(near.length ? "met" : "short");
    const own = { rule: { spacingIn: 48, endMinIn: 13, endMaxIn: 20, perPiece: 2, source: "S1.0" } };
    expect((await look({}, "D1", own)).stepped[0]).toMatchObject({ status: "met" });
    expect((await look({ lapFt: 3.9 }, "D1", own)).stepped[0]!.status).toBe("short");
    expect((await look({ lapFt: undefined }, "D1", own)).stepped[0]!.status).toBe("not_checked");
    expect((await look({ crippleBracing: undefined }, "D1", own)).stepped[0]!.status).toBe("not_checked");
    expect((await look({}, "D1", { rule: { ...own.rule, endMinIn: 4, endMaxIn: 6 } })).stepped[0]!.status).toBe("short");
  });
  it("applies only in the categories the rule names, and over 4 ft", async () => {
    expect((await look({}, "C")).stepped[0]!.status).toBe("not_applicable");
    expect((await review(two, () => ({ stepped: line() }))).info.stepped[0]!.status).toBe("not_checked");
    expect((await look({ sill: "nowhere" })).stepped[0]!.status).toBe("not_checked");
  });
});

describe("frost from a space beside a footing", () => {
  const f = (beside: object[] | undefined, exception?: object) => async () => (await review(base, () => ({ ...ground, footings: [{ id: strip, place: "interior", ...(beside ? { beside } : {}), ...(exception ? { exception } : {}) } as never] }))).info;
  const crawl = { space: "crawl space", condition: "unheated", source: "synthetic" };
  it("counts down from the ground in an unheated space, and never supposes heat", async () => {
    // Outside 118 - 88 = 30 in. In the crawl space 110 - 88 = 22 in, under 24.
    const met = await f(undefined)(), low = await f([{ ...crawl, groundIn: 110 }])();
    expect(met.footings[0]!.frost.status).toBe("met");
    expect(low.footings[0]!.frost.status).toBe("short");
    expect(low.findings.find((x) => x.code === "side-space")?.severity).toBe("error");
    expect((await f([{ ...crawl, groundIn: 112 }])()).footings[0]!.frost.status).toBe("met");
    const unsaid = await f([crawl])();
    expect(unsaid.footings[0]!.frost.status).toBe("not_checked");
    expect(unsaid.complete).toBe(false);
    expect((await f([{ ...crawl, condition: "heated" }])()).footings[0]!.frost.status).toBe("met");
  });
  it("doesn't let a heated space excuse a footing with a cold one beside it", async () => {
    const heated = { kind: "heated_space", source: "stays heated" };
    expect((await f(undefined, heated)()).footings[0]!.frost.status).toBe("excepted");
    const cold = await f([{ ...crawl, space: "garage", groundIn: 110 }], heated)();
    expect(cold.footings[0]!.frost.status).toBe("short");
    expect(codes(cold)).toContain("heated-beside-cold");
  });
});

const INSULATION = {
  design: "irc" as const, airFreezingIndex: { value: 1500, source: "synthetic" }, heated: { monthlyMeanF: 68, source: "synthetic" }, unheatedSpaces: { any: false, source: "synthetic: none" },
  required: { verticalR: 5, wallR: 0, cornerR: 0, aIn: 0, bIn: 0, cIn: 0, depthIn: 14, source: "synthetic reading of the table" }, provided: { verticalR: 6, wallR: 0, cornerR: 0, aIn: 0, bIn: 0, cIn: 0, material: "XPS" as const, standard: "ASTM C578 Type IV", longTermR: true, source: "synthetic" },
  drainage: { gradeFallsAway: true, groupISoil: true, source: "synthetic" }, termites: { veryHeavy: false, source: "synthetic" },
};
describe("a frost-protected shallow footing in a review", () => {
  const look = async (insulation: object | undefined, extra: object = {}) => (await review(base, () => ({ ...ground, frost: confirmed(48), footings: [{ id: strip, place: "exterior", exception: { kind: "insulated_shallow", source: "synthetic" }, ...extra } as never], ...(insulation ? { insulation: insulation as never } : {}) }))).info;
  it("is met only with the depth and the insulation both shown", async () => {
    const ok = await look(INSULATION);
    expect(ok.insulation?.status).toBe("met");
    expect(ok.footings[0]!.frost.status).toBe("met");
    expect(inches(ok.footings[0]!.frost.required)).toBe(14);
    expect(ok.complete).toBe(true);
    const thin = await look({ ...INSULATION, provided: { ...INSULATION.provided, verticalR: 4.9 } });
    expect(thin.footings[0]!.frost.status).toBe("not_checked");
    expect(thin.findings.find((x) => x.code === "insulation-short")?.severity).toBe("error");
    expect((await look({ ...INSULATION, heated: undefined })).footings[0]!.frost.status).toBe("not_checked");
    expect((await look({ design: "asce32" }, { exception: { kind: "insulated_shallow", source: "synthetic", depthIn: 16 } })).footings[0]!.frost.status).toBe("not_checked");
    expect((await look({ ...INSULATION, required: { ...INSULATION.required, depthIn: 31 } })).footings[0]!.frost.status).toBe("short");
    // A cold garage against it.
    expect((await look(INSULATION, { beside: [{ space: "garage", condition: "unheated", groundIn: 118, source: "synthetic" }] })).footings[0]!.frost.status).toBe("not_checked");
  });
});

describe("the foundation over the street gutter, IRC 2021 R403.1.7.3", () => {
  // The stem wall tops out at 120 in and runs from x = 0 to 240 in.
  const look = async (d: object) => (await review(base, () => ({ ...ground, drainage: { to: "street_gutter", at: { xIn: 0, yIn: -600 }, source: "survey", ...d } as never }))).info;
  it("is 12 in and 2 percent of the way to its far end higher", async () => {
    // sqrt(240^2 + 600^2) = 646.22 in, 2 percent 12.92 in: 24.92 in over the gutter. 120 - 24.92 = 95.08.
    const ok = await look({ elevationIn: 95 });
    expect(ok.drainage?.status).toBe("met");
    expect(inches(ok.drainage!.footings[0]!.needed)).toBeCloseTo(119.92, 1);
    const low = await look({ elevationIn: 95.2 });
    expect(low.drainage?.status).toBe("short");
    // Checked, and it fails: complete says only the first.
    expect(low.complete).toBe(true);
    expect(low.findings.find((x) => x.code === "foundation-low")?.severity).toBe("error");
    expect((await look({ elevationIn: 95.2, alternate: "official's letter" })).drainage?.status).toBe("excepted");
    const lost = await look({ surface: "nowhere" });
    expect(lost.drainage?.status).toBe("not_checked");
    expect(lost.complete).toBe(false);
    expect(codes((await review(base, () => ground)).info)).toContain("no-drainage-point");
  });
});

/** Level ground at 118 in up to a line `edge` ft from the wall's start, then falling at `rate` for `run` ft square to that line. The line's own fall is `skew` degrees off south, toward the east. */
const slanted = (id: string, edge: number, rate: number, run: number, skew: number): Command => {
  const a = (skew * Math.PI) / 180, n = { x: Math.sin(a), y: -Math.cos(a) }, t = { x: -n.y, y: n.x };
  return {
    type: "civil.build_grading_surface", id, name: id, levelId: level, featureLineIds: [],
    spotPoints: [-400, 400].flatMap((u) => ([[-120, 118], [edge, 118], [edge + run, 118 - rate * run * 12], [400, 118 - rate * run * 12]] as const).map(([s, z]) => ({ xMm: (n.x * s + t.x * u) * 304.8, yMm: (n.y * s + t.y * u) * 304.8, elevationMm: z * 25.4 }))),
  } as unknown as Command;
};
describe("slopes at an angle to a footing", () => {
  const at = async (g: Command, place: "exterior" | "interior" = "exterior") => (await review(on(base, g), () => ({ grade: { surfaces: ["g"] }, frost: confirmed(24), footings: [{ id: strip, place }] }))).info.footings[0]!.slope;
  it("measures along the slope's own fall, whatever way it lies", async () => {
    for (const skew of [0, 11.25, 17, 33, 45]) {
      // 1 in 2 from 30 ft out, 40 ft long: 20 ft high, 6.667 ft asked for. The bottom is 30 in down, level with it 5 ft past the crest.
      const s = await at(slanted("g", 30, 0.5, 40, skew)), a = (skew * Math.PI) / 180;
      // The strip's corner furthest that way: 20 ft and 5.25 in along the wall, 8 in out.
      const corner = (20 + 5.25 / 12) * Math.sin(a) + (8 / 12) * Math.cos(a);
      expect(inches(s.distance)! / 12).toBeCloseTo(35 - corner, 1);
      expect(inches(s.required)! / 12).toBeCloseTo(20 / 3, 1);
      expect(inches(s.height)! / 12).toBeCloseTo(20, 1);
    }
  });
  it("sees one just over 1 in 3 that a cut 11 degrees off reads as flatter", async () => {
    // 0.336 along its fall, 0.336 x cos 11.25 = 0.3295 along the nearest cut. 60 ft of it falls 20.16 ft: 6.72 ft asked for.
    // Level with the bottom at 2.5 / 0.336 = 7.44 ft, less the corner's 4.64: 2.80 ft.
    const s = await at(slanted("g", 0, 0.336, 60, 11.25));
    expect(s.status).toBe("short");
    expect(inches(s.distance)! / 12).toBeCloseTo(2.8, 1);
    expect(inches(s.required)! / 12).toBeCloseTo(6.72, 1);
  });
  it("doesn't let a slope it can see whole hide one that runs off the ground", async () => {
    const pts = (rows: readonly (readonly [number, number])[]): Command => ({ type: "civil.build_grading_surface", id: "g", name: "g", levelId: level, featureLineIds: [], spotPoints: [-400, 400].flatMap((x) => rows.map(([y, z]) => ({ xMm: x * 304.8, yMm: y * 304.8, elevationMm: z * 25.4 }))) } as unknown as Command);
    // South: 1 in 2 from 7 ft out, 16 ft high, 5.33 ft asked for and 11.3 ft there. North: 1 in 2 from 15 ft out, 4 ft of it before the ground stops.
    const both = await at(pts([[-120, -74], [-39.67, -74], [-7.67, 118], [15.67, 118], [23.67, 70]]));
    expect(both.kind).toBe("descending");
    expect(both.status).toBe("not_checked");
    expect((await at(pts([[-120, -74], [-39.67, -74], [-7.67, 118], [15.67, 118], [23.67, 70], [120, 70]]))).status).toBe("met");
  });
  it("holds an inside footing back from ground that falls away, and leaves rising ground to the outside ones", async () => {
    expect((await at(slanted("g", 0, 0.5, 40, 17), "interior")).status).toBe("short");
    expect((await at(slanted("g", 1, -0.5, 40, 0), "exterior")).status).toBe("short");
    expect((await at(slanted("g", 1, -0.5, 40, 0), "interior")).kind).toBeNull();
  });
  it("holds a footing to the setback a report gives, and only shows what it says of stability", async () => {
    const look = async (setbackIn: number) => (await review(on(base, slanted("g", 2, 0.5, 60, 0)), () => ({ grade: { surfaces: ["g"] }, frost: confirmed(24), slopeStability: { conclusion: "stable as graded", source: "synthetic report" }, footings: [{ id: strip, place: "exterior", slopeAlternate: { setbackIn, report: "synthetic report", approval: "official's letter" } }] }))).info;
    // 2 + 5 - 0.667 = 6.33 ft, 76 in, where 30 / 3 = 10 ft is asked for.
    const ok = await look(72), no = await look(80);
    expect(ok.footings[0]!.slope.status).toBe("excepted");
    expect(no.footings[0]!.slope.status).toBe("short");
    expect(ok.findings.find((x) => x.code === "slope-stability")).toMatchObject({ severity: "info" });
    expect(ok.findings.find((x) => x.code === "slope-stability")!.message).toContain("isn't checked here");
  });
});

describe("stored reviews", () => {
  it("keeps the later parts apart, and says when they can't be read", async () => {
    const { model } = await review(irc(), () => ({ ...ground, holdDowns: [hold()] }));
    const el = foundationDepthSets(model.elements)[0]!, KEY = "struct.foundation_depth_more";
    if (el.kind !== "component") throw new Error("not a component");
    expect(String(el.values?.["struct.foundation_depth"])).not.toContain("HD1");
    const { [KEY]: _gone, ...old } = el.values!;
    const with_ = (values: object) => read({ ...model, elements: { ...model.elements, [el.id]: { ...el, values } as never } });
    expect(with_({ ...old, [`${KEY}_2`]: null, [`${KEY}_3`]: null, [`${KEY}_4`]: null }).holdDowns).toEqual([]);
    const damaged = with_({ ...el.values, [KEY]: "{" });
    expect(damaged.complete).toBe(false);
    expect(damaged.findings.some((f) => f.severity === "error" && f.code === "settings")).toBe(true);
  });
});

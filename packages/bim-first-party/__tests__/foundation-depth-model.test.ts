/**
 * @jest-environment node
 *
 * Footing depth read from real ground surfaces through the script kit: the
 * lowest ground beside the footing counts, missing input is reported and never
 * passes, and sill bolts follow the framed wall and the concrete under it.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { building, defineScript, runScript, sliceModel, structural, units, type FoundationDepthInfo, type FoundationDepthSpec, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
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
/** A plane of ground, inches above the project zero at each corner of a rectangle round the house. */
const plane = (id: string, sw: number, se: number, ne: number, nw: number, x1 = 30): Command => ({
  type: "civil.build_grading_surface", id, name: id, levelId: level,
  spotPoints: ([[-10, -10, sw], [x1, -10, se], [x1, 10, ne], [-10, 10, nw]] as const).map(([x, y, z]) => ({ xMm: x * 304.8, yMm: y * 304.8, elevationMm: z * 25.4 })),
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

describe("a footing's depth", () => {
  it("is from the lowest ground beside it, worked by hand on a slope", async () => {
    // Ground falls 40 in over 40 ft along x: 1 in a foot, 120 in at x = 0. The strip runs 5.25 in
    // past the wall's end at x = 20 ft (half of 16 less 5.5), so its lowest ground is 100 - 5.25 / 12 = 99.5625 in. Bottom 88 in.
    const { info } = await review(on(base, plane("g", 130, 90, 90, 130)), () => ({ grade: { surfaces: ["g"] }, frost: confirmed(11.56), minimum: { depthIn: 11.57, source: "the engineer" } }));
    expect(inches(info.footings[0]!.bottom)).toBe(88);
    expect(inches(info.footings[0]!.lowestGrade)).toBe(99.56);
    expect(inches(info.footings[0]!.depth)).toBe(11.56);
    expect(info.footings[0]!.frost.status).toBe("met");
    expect(info.footings[0]!.minimum.status).toBe("short");
  });
  it("counts the lower of two surfaces, and reads a stated elevation the same way", async () => {
    const two = await review(on(base, plane("a", 118, 118, 118, 118), plane("b", 112, 112, 112, 112)), () => ({ grade: { surfaces: ["a", "b"] }, frost: confirmed(24) }));
    expect(inches(two.info.footings[0]!.depth)).toBe(24);
    const stated = await review(base, () => ({ grade: { elevationIn: 111, source: "survey" }, frost: confirmed(24) }));
    expect(inches(stated.info.footings[0]!.depth)).toBe(23);
    expect(stated.info.footings[0]!.frost.status).toBe("short");
    expect(lint(stated.model).map((f) => `${f.rule} ${f.severity}`)).toContain("struct.foundation_depth_short error");
  });
  it("doesn't check against ground that is missing or stops short", async () => {
    const none = await review(base, () => ({ frost: confirmed(24) }));
    expect(none.info.footings[0]!.frost.status).toBe("not_checked");
    expect(none.info.complete).toBe(false);
    const part = await review(on(base, plane("g", 118, 118, 118, 118, 10)), () => ({ grade: { surfaces: ["g"] }, frost: confirmed(24) }));
    expect(part.info.footings[0]!.depth).toBeNull();
    expect(part.info.findings.find((f) => f.code === "no-ground")?.message).toContain("doesn't reach all round");
    const gone = await review(base, () => ({ grade: { surfaces: ["nowhere"] }, frost: confirmed(24) }));
    expect(gone.info.footings[0]!.frost.status).toBe("not_checked");
  });
  it("says when a footing is out of the ground", async () => {
    const { info } = await review(base, () => ({ grade: { elevationIn: 80, source: "survey" }, frost: confirmed(0) }));
    expect(info.findings.find((f) => f.code === "above-ground")?.message).toContain("above the lowest ground");
  });
});

describe("what it is held to", () => {
  const grade = { elevationIn: 118, source: "survey" };
  it("never checks against an informational frost depth, however deep the footing", async () => {
    const { info, model } = await review(base, () => ({ grade, frost: { depthIn: 6, status: "informational", source: "state climate table" } }));
    expect(info.footings[0]!.frost).toMatchObject({ status: "not_checked", required: null });
    expect(info.complete).toBe(false);
    expect(codes(info)).toEqual(expect.arrayContaining(["frost-informational", "no-jurisdiction", "no-geotechnical", "no-minimum"]));
    expect(lint(model).map((f) => f.rule)).toContain("struct.foundation_depth_review");
  });
  it("uses the IRC's 12 in only under a confirmed IRC 2021 record", async () => {
    const without = await review(base, () => ({ grade }));
    expect(without.info.footings[0]!.minimum.status).toBe("not_checked");
    const old = await review(apply(base, [IRC("2018")]), () => ({ grade }));
    expect(old.info.footings[0]!.minimum.status).toBe("not_checked");
    const now = await review(apply(base, [IRC("2021")]), () => ({ grade }));
    expect(now.info.footings[0]!.minimum).toMatchObject({ status: "met", why: "IRC 2021 R403.1.4" });
    expect(inches(now.info.footings[0]!.minimum.required)).toBe(12);
  });
  it("takes an exception only for the footing it is stated for, and shows its source", async () => {
    const { info } = await review(base, () => ({ grade, frost: confirmed(48), minimum: { depthIn: 12, source: "x x x" }, footings: [{ id: strip, place: "interior", exception: { kind: "heated_space", source: "stays heated" } }] }));
    expect(info.footings[0]!.frost).toMatchObject({ status: "excepted", why: "heated space: stays heated" });
    expect(info.footings[0]!.minimum.status).toBe("not_applicable");
    // Interior alone is not an exception.
    const plain = await review(base, () => ({ grade, frost: confirmed(48), footings: [{ id: strip, place: "interior" }] }));
    expect(plain.info.footings[0]!.frost.status).toBe("short");
  });
  it("reports a footing that isn't there", async () => {
    const { info } = await review(base, () => ({ grade, footings: [{ id: strip, place: "exterior" }, { id: "gone", place: "exterior" }] }));
    expect(info.findings.find((f) => f.code === "no-footing")?.severity).toBe("error");
    expect(info.complete).toBe(false);
  });
  it("follows the ground and the footing when they change", async () => {
    const first = await review(on(base, plane("g", 118, 118, 118, 118)), () => ({ grade: { surfaces: ["g"] }, frost: confirmed(24) }));
    let after: FoundationDepthInfo | undefined;
    const lowered = on(first.model, plane("g", 108, 108, 108, 108));
    await run(lowered, (ctx) => { after = structural.foundationDepthReviews(ctx)[0]; });
    expect(inches(first.info.footings[0]!.depth)).toBe(30);
    expect(inches(after!.footings[0]!.depth)).toBe(20);
    expect(lint(lowered).some((f) => f.rule === "struct.foundation_depth_short")).toBe(true);
  });
});

describe("sill bolts", () => {
  const anchors = (over: object = {}) => ({ rule: "irc" as const, diameterIn: 0.5, embedIn: 7, walls: [wall], ...over });
  it("lays them out by the IRC only where it is the confirmed code, off the studs and into the stem wall", async () => {
    const without = await review(base, () => ({ anchors: anchors() }));
    expect(without.info.bolts).toEqual([]);
    expect(codes(without.info)).toContain("anchor-code");
    const { info } = await review(apply(base, [IRC("2021")]), () => ({ anchors: anchors() }));
    // 20 ft plate: 240 - 2 x 12 = 216 between end bolts, three gaps of 72. The studs may push the ends in and add one.
    expect(info.plates).toHaveLength(1);
    expect(info.plates[0]!.bolts).toBeGreaterThanOrEqual(4);
    expect(inches(info.plates[0]!.widestGap)!).toBeLessThanOrEqual(72);
    expect(info.bolts.every((b) => b.into !== null)).toBe(true);
    const xs = info.bolts.map((b) => inches(b.x)!).sort((a, b) => a - b);
    expect(xs[0]!).toBeGreaterThanOrEqual(3.5);
    expect(xs[0]!).toBeLessThanOrEqual(12);
    expect(240 - xs[xs.length - 1]!).toBeLessThanOrEqual(12);
    // Studs at 16 in centers, 3/4 in each side, and 1 1/2 in for the washer.
    for (const x of xs) for (let s = 16; s < 239; s += 16) expect(Math.abs(x - s)).toBeGreaterThanOrEqual(2.2);
  });
  it("refuses a bolt under the code's size, and uses the engineer's own rule without a code", async () => {
    const thin = await review(apply(base, [IRC("2021")]), () => ({ anchors: anchors({ embedIn: 6 }) }));
    expect(thin.info.findings.find((f) => f.code === "anchor-size")?.severity).toBe("error");
    expect(thin.info.bolts).toEqual([]);
    const own = await review(base, () => ({ anchors: anchors({ rule: { spacingIn: 48, endMinIn: 4, endMaxIn: 12, perPiece: 2, source: "S1.0" } }) }));
    expect(own.info.boltRule).toBe("S1.0");
    expect(inches(own.info.plates[0]!.widestGap)!).toBeLessThanOrEqual(48);
  });
  it("reports bolts too deep for the concrete, and a wall that isn't framed", async () => {
    const own = { spacingIn: 72, endMinIn: 4, endMaxIn: 12, perPiece: 2, source: "S1.0" };
    const deep = await review(base, () => ({ anchors: anchors({ rule: own, embedIn: 30 }) }));
    expect(deep.info.findings.find((f) => f.code === "thin-concrete")?.severity).toBe("error");
    const bare = await review(await run(base, (ctx) => { building.wall(ctx, { id: "bare", level, from: { x: ft(0), y: ft(30) }, to: { x: ft(9), y: ft(30) }, thickness: inch(5.5), height: ft(9) }); }), () => ({ anchors: anchors({ rule: own, walls: ["bare"] }) }));
    expect(bare.info.findings.find((f) => f.code === "no-framing")?.severity).toBe("error");
  });
});

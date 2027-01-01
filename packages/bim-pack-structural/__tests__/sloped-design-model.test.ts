/**
 * @jest-environment node
 *
 * Saved designs of a hip, a jack and a tied rafter pair: geometry from the framing, loads and capacities stated, stale
 * when the roof, the ties or a Code of Record changes. The pair is worked by hand below.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type FrameRoofSpec, type ScriptContext, type SlopedMemberDesignInfo } from "@permitzip/bim-script";
import { rafterTieGeometryOf, roofFramingOf, slopedMemberGeometryOf, woodDesignRecords, woodDesignSheetSpec, woodDesignState } from "../src";

installFirstPartyAddOns();
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "pack:tools", "calcs:run", "graph:determinations", "graph:revise"];
const { ft, in: inch } = units;
const EMPTY: ModelState = { modelId: "sloped-design", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:sloped-design" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  let cur = model;
  withUpgradePolicy(() => true, () => { for (const cmd of output.batches as readonly Command[]) { const r = executeCommand(cur, cmd); if (!r.ok) throw new Error(r.error.message); cur = { ...r.model, revision: (cur.revision + 1) as Revision }; } });
  return cur;
}
const code = (ctx: ScriptContext, key: "nds" | "asce7", name: string, edition: string, id = `det-${key}`) => ctx.edit({
  type: "record_determination", determinationId: id, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: name, value: name,
  inputs: [{ key: "instrument", value: name }, { key: "edition", value: edition }, { key: "source_reference", value: "SAMPLE record" }],
  reasoning: "SAMPLE.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition, confidence: "low",
});
const VALUES = {
  id: "SAMPLE", family: "sawn_lumber", species: "SAMPLE species", grade: "SAMPLE grade", fb_psi: 1000, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000,
  size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 } }, source: { document: "SAMPLE numbers, not a real grade", edition: "none", table: "none" },
};
const HELD = { values: VALUES, ft_psi: 600, ft_source: "SAMPLE", weak_axis: "braced_by_sheathing", ke: 1, top_edge: "continuously_braced", bottom_edge: { unbraced_length_in: 24 } };
const at = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

/** A 30 ft x 24 ft roof at 6 in 12 with 1 ft overhangs, 2x8 rafters at 16 in. */
const roofModel = (form: "gable" | "hip", over: Partial<FrameRoofSpec> = {}) => run(EMPTY, (ctx) => {
  code(ctx, "nds", "NDS", "2018");
  code(ctx, "asce7", "ASCE 7", "2022");
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const wall = (id: string, a: [number, number], b: [number, number]) => building.wall(ctx, { id, level: "L1", from: at(...a), to: at(...b), thickness: inch(5.5), height: inch(96) });
  wall("wS", [0, 2.75], [360, 2.75]); wall("wN", [0, 285.25], [360, 285.25]); wall("wW", [2.75, 0], [2.75, 288]); wall("wE", [357.25, 0], [357.25, 288]);
  const base = inch(96 + 7.25 * Math.sqrt(1.25) - 2 - (form === "gable" ? 6 : 0));
  const o = form === "gable" ? 12 : 0;
  building.roof(ctx, { id: "RF", level: "L1", points: [at(0, -o), at(360, -o), at(360, 288 + o), at(0, 288 + o)], form, slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(0.5), baseOffset: base });
  structural.frameRoof(ctx, { id: "RFF", roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: form === "gable" ? ["wS-1", "wN-1"] : ["wS-1", "wN-1", "wW-1", "wE-1"], ridge: { kind: "board", size: "2x10" }, ...(form === "hip" ? { hipSize: "2x10" } : { rafterTies: { size: "2x6", abovePlate: inch(0), every: 1 } }), ...over });
});
const members = (m: ModelState) => roofFramingOf(m.elements, m.elements.RFF!, "imperial")!.members;
const tieOf = (m: ModelState) => members(m).filter((x) => x.role === "rafter_tie")[4]!.key;
const recordsOf = (m: ModelState) => woodDesignRecords(m.elements, "RFF").map((r) => ({ ...r, state: woodDesignState(m.elements, r, "imperial") }));
const pairSpec = (member: string) => ({
  framing: "RFF", member, method: "ASD" as const, rafter: { ...HELD, repetitive_member: true }, tie: { ...HELD, weak_axis: { unbraced_length_in: 48, ke: 1 }, connection: { capacity_lb: 900, source: "SAMPLE nailing" } },
  loads: [{ on: "plan", case: "D", psf: 15 }, { on: "plan", case: "S", psf: 25 }], load_source: "SAMPLE: 15 psf dead, 25 psf snow, both on plan",
});
async function design(m: ModelState, f: (ctx: ScriptContext) => SlopedMemberDesignInfo, save = true) {
  let info: SlopedMemberDesignInfo | undefined;
  const model = await run(m, (ctx) => { info = f(ctx); building.level(ctx, { name: "Unused", elevation: ft(30) }); if (save) structural.saveWoodDesign(ctx, info, { revision: "A" }); });
  return { info: info!, model };
}

describe("a tied rafter pair", () => {
  it("takes the pair from the framing, and the tie's force is the hand value", async () => {
    const m = await roofModel("gable");
    const g = slopedMemberGeometryOf(m.elements, m.elements.RFF!, tieOf(m));
    if ("refused" in g) throw new Error(g.refused);
    // The seat runs from the wall's outer face 4 in. up the slope (a 2 in. heel at 6 in 12): its middle is 2 in. in, so 142 in. to the ridge and 14 in. of tail.
    expect(g.runs_ft[0]! * 12).toBeCloseTo(142, 0);
    expect(g.rise_in).toBeCloseTo(71, 0);
    expect(g.overhangs_ft[0]! * 12).toBeCloseTo(14, 0);
    expect(g).toMatchObject({ spacing_in: 16, rafter: { nominal: "2x8", plies: 1 }, peak_kind: "ridge_board", tie: { nominal: "2x6", every: 1 }, collar: null });
    const { info } = await design(m, (ctx) => structural.designSlopedMember(ctx, pairSpec(tieOf(m))), false);
    // D + 0.7S to ASCE 7-22: 15 + 17.5 = 32.5 psf at 16 in. is 43.33 plf on plan. Moments about the ridge, the tail's relief not counted:
    // T = w L² / (2 h) = 43.33 x 11.833² / (2 x 5.91) = 513 lb, h the ridge above the tie's centre.
    const h = (g.rise_in - g.tie!.above_plate_in) / 12;
    const hand = (43.333 * (g.runs_ft[0]! ** 2)) / 2 / h;
    const said = Number(/([\d,.]+) lb vs 900 lb/.exec(info.checks.find((c) => c.key === "tie_connection")!.words)![1]!.replace(",", ""));
    expect(Math.abs(said - hand) / hand).toBeLessThan(0.005);
    expect(info.checks.find((c) => c.key === "tie_connection")!.utilisation).toBeCloseTo(said / 900, 2);
  });
  it("saves, prints, and goes stale when the ties, the roof or the ASCE 7 record changes", async () => {
    const m = await roofModel("gable");
    const { info, model } = await design(m, (ctx) => structural.designSlopedMember(ctx, pairSpec(tieOf(m))));
    expect(info.problems.filter((p) => /not checked/.test(p))).toEqual([]);
    const [r] = recordsOf(model);
    expect(r).toMatchObject({ member: "sloped_member", memberKey: tieOf(m), status: info.status, calcId: "struct.wood_sloped_member", state: { stale: false } });
    const sheet = woodDesignSheetSpec(model, { subjectId: "RFF", options: { member: tieOf(m) } } as never);
    expect("refused" in sheet ? sheet.refused : sheet.title).toMatch(/^Rafter pair at tie/);
    const raised = await run(model, (ctx) => { structural.frameRoof(ctx, { id: "RFF", roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1", "wN-1"], ridge: { kind: "board", size: "2x10" }, rafterTies: { size: "2x6", abovePlate: inch(18), every: 1 } }); });
    expect(recordsOf(raised)[0]!.state).toMatchObject({ stale: true });
    const recoded = await run(model, (ctx) => code(ctx, "asce7", "ASCE 7", "2016", "det-asce7-16"));
    expect(recordsOf(recoded)[0]!.state).toMatchObject({ stale: true });
  });
  it("uses collars on matching pairs of the same ridge only", async () => {
    const m = await roofModel("gable", { collarTies: { size: "2x4", belowRidge: inch(18), every: 3 } });
    const read = roofFramingOf(m.elements, m.elements.RFF!)!;
    const collar = read.members.find((x) => x.role === "collar_tie" && x.pair)!;
    const pair = collar.pair!;
    const others = read.members.filter((x) => x.role !== "collar_tie");
    const tie = others.find((x) => x.role === "rafter_tie" && x.pair?.rafters.every((k) => !pair.rafters.includes(k)))!;
    const height = (...pairs: (typeof pair)[]) => {
      const g = rafterTieGeometryOf({ ...read, members: [...others, ...pairs.map((p) => ({ ...collar, pair: p }))] }, tie.key);
      if ("refused" in g) throw new Error(g.refused);
      return g.collar_above_plate_in;
    };
    expect(height(pair)).toBeGreaterThan(40);
    expect(height({ ...pair, ridgeKey: "other ridge" })).toBeUndefined();
    expect(height({ ...pair, runsMm: [pair.runsMm[0] + 200, pair.runsMm[1]] })).toBeUndefined();
    expect(height(pair, { ...pair, tieAbovePlateMm: pair.tieAbovePlateMm + 25 })).toBeUndefined();
  });
  it("carries the collar tie over the pair, and refuses what the framing gives", async () => {
    const m = await roofModel("gable", { collarTies: { size: "2x4", belowRidge: inch(18), every: 3 } });
    const g = slopedMemberGeometryOf(m.elements, m.elements.RFF!, tieOf(m));
    if ("refused" in g) throw new Error(g.refused);
    expect(g.collar).toMatchObject({ every: 3 });
    expect(g.collar!.above_plate_in).toBeGreaterThan(40);
    const spec = pairSpec(tieOf(m));
    await expect(design(m, (ctx) => structural.designSlopedMember(ctx, { ...spec, tie: { ...spec.tie, above_plate_in: 0 } }), false)).rejects.toThrow(/leave out tie\.above_plate_in/);
    // Lifted roof, no collar connection stated: not a pass.
    const { info } = await design(m, (ctx) => structural.designSlopedMember(ctx, { ...spec, loads: [...spec.loads, { on: "square", case: "W", psf: -40 }] }), false);
    expect(info.status).not.toBe("passes");
    const common = members(m).find((x) => x.role === "rafter")!.key;
    await expect(design(m, (ctx) => structural.designSlopedMember(ctx, { ...spec, member: common, tie: undefined }), false)).rejects.toThrow(/leans on a ridge board/);
  });
});

describe("hips and jacks", () => {
  const spec = (member: string) => ({ framing: "RFF", member, method: "ASD" as const, rafter: HELD, load_source: "SAMPLE" });
  it("a hip that leans on the ridge board needs its push stated, and takes its load along it", async () => {
    const m = await roofModel("hip");
    const hip = members(m).find((x) => x.role === "hip_rafter")!;
    const g = slopedMemberGeometryOf(m.elements, m.elements.RFF!, hip.key);
    if ("refused" in g) throw new Error(g.refused);
    expect(g).toMatchObject({ peak_kind: "stated_push", spacing_in: null, rafter: { nominal: "2x10" }, tie: null });
    // 45 degrees on plan: the hip climbs at 6 in 16.97.
    expect(g.rise_in / (g.runs_ft[0]! * 12)).toBeCloseTo(0.5 / Math.SQRT2, 3);
    const loads = [{ on: "line", case: "D", wall_plf: 0, peak_plf: 150 }];
    const { info: open } = await design(m, (ctx) => structural.designSlopedMember(ctx, { ...spec(hip.key), loads }), false);
    expect(open.status).toBe("incomplete");
    expect(open.maxUtilisation).toBeNull();
    await expect(design(m, (ctx) => structural.designSlopedMember(ctx, { ...spec(hip.key), loads }))).rejects.toThrow(/incomplete, so it is not saved/);
    const { info, model } = await design(m, (ctx) => structural.designSlopedMember(ctx, { ...spec(hip.key), loads, push: [{ case: "D", lb: 400 }], push_source: "SAMPLE" }));
    expect(info.checks.length).toBeGreaterThan(0);
    expect(recordsOf(model)[0]).toMatchObject({ memberKey: hip.key, state: { stale: false } });
    const bigger = await run(model, (ctx) => { structural.frameRoof(ctx, { id: "RFF", roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1", "wN-1", "wW-1", "wE-1"], ridge: { kind: "board", size: "2x10" }, hipSize: "2x12" }); });
    expect(recordsOf(bigger)[0]!.state.reasons.join(" ")).toMatch(/2x12|rafter/);
  });
});

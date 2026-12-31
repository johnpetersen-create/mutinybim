/**
 * @jest-environment node
 *
 * Wood roof framing read against a model, built with the script kit. The main
 * case is a 30 ft x 24 ft gable at 6/12 with 12 in. eaves, 2x8 rafters at
 * 16 in. on two 2x6 eave walls 8 ft tall, and a 3-2x12 ridge beam on three
 * 6x6 posts. The walls' tops are set so each rafter has a 2 in. heel and a
 * 4 in. seat. Also: a hip roof, a shed roof with a skylight, trusses checked
 * for fit, refusals, saving (and saving again), stale saved framing, clashes,
 * and the NDS-gated member design worked by hand.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import { STRUCTURAL_MATERIAL, ROOF_FRAMING_BODY, ROOF_FRAMING_CLASH_RULE_ID, roofFramingOf, roofFramingSheetSpec, roofMemberId, readRoofSettings, roofCutList, ROOF_KEYS, savedRoofPartIds, WOOD_DESIGN_REVIEW_RULE_ID } from "../src";
import { roofSupportOf } from "../src/wood-roof/roof-framing-from-model";
import { roofCutRows } from "../src/wood-roof/roof-framing-sheet";

import { skylightCommand, withSkylights } from "./fixtures/roof-skylight-pack";

installFirstPartyAddOns();

// The roof is an add-on kind with a shape, and a truss type has unit codes: the peers must store both.
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const { ft, in: inch, mm } = units;
const IN = 25.4;
const empty = (): ModelState => ({ modelId: "roof-framing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:roof-framing" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}
const failure = async (model: ModelState, body: (ctx: ScriptContext) => void): Promise<string> => {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  try {
    const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:roof-framing" }));
    return output.kind === "edits" ? "" : output.kind;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

/** 2x8 at 6/12: plumb depth 7.25 x sqrt(1.25) = 8.106 in. The underside at the walls' outer face (0.5 ft in from the eave edge) is base + 6 in. */
const DV = 7.25 * Math.sqrt(1.25);
const WALL_H = 96;
const BASE = WALL_H + DV - 2 - 6; // the roof's underside at the eave edge: a 2 in. heel at the walls' outer face
const RIDGE_Z = BASE + 0.5 * (12 + 144); // 156 in. from the eave edge to the ridge, rising 0.5 per in.

const gableRoof = (ctx: ScriptContext, rise = 0.5) => building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(30), y: ft(-1) }, { x: ft(30), y: ft(25) }, { x: ft(0), y: ft(25) }], form: "gable", slopeDirectionDeg: 90, slopeRise: rise, thickness: inch(1), baseOffset: inch(BASE) });

async function gable(over: Record<string, unknown> = {}, extra: (ctx: ScriptContext) => void = () => undefined): Promise<ModelState> {
  return (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.wall(ctx, { id: "wS", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(30), y: inch(2.75) }, thickness: inch(5.5), height: inch(WALL_H) });
    building.wall(ctx, { id: "wN", level: "L1", from: { x: ft(0), y: inch(288 - 2.75) }, to: { x: ft(30), y: inch(288 - 2.75) }, thickness: inch(5.5), height: inch(WALL_H) });
    gableRoof(ctx);
    extra(ctx);
    structural.frameRoof(ctx, {
      roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1", "wN-1"], id: "RFF",
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(15), inch(360 - 2.75)], postSize: "6x6", postBase: ft(0) },
      ...over,
    });
  })).model;
}
const read = (m: ModelState) => roofFramingOf(m.elements, m.elements.RFF!)!;
const member = (m: ModelState, key: string) => read(m).members.find((x) => x.key === key);
const errors = (m: ModelState) => read(m).findings.filter((f) => f.severity === "error" || f.incomplete).map((f) => f.message);

describe("walls that meet at the corners", () => {
  const T = 2.75;
  const house = async (gables: boolean) => (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const wall = (id: string, a: readonly [number, number], b: readonly [number, number]) => building.wall(ctx, { id, level: "L1", from: { x: inch(a[0]), y: inch(a[1]) }, to: { x: inch(b[0]), y: inch(b[1]) }, thickness: inch(5.5), height: inch(WALL_H) });
    wall("wS", [T, T], [360 - T, T]);
    wall("wN", [T, 288 - T], [360 - T, 288 - T]);
    if (gables) { wall("wW", [T, T], [T, 288 - T]); wall("wE", [360 - T, T], [360 - T, 288 - T]); }
    gableRoof(ctx);
    structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1", "wN-1"], id: "RFF", ridge: { kind: "beam", size: "3-2x12", posts: [inch(T), ft(15), inch(360 - T)], postSize: "6x6", postBase: ft(0) } });
  })).model;
  it("the end rafters bear on the corner, past where the wall centrelines meet, and the framing follows the gable walls too", async () => {
    const m = await house(true);
    const r = roofFramingOf(m.elements, m.elements.RFF!)!;
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.dependsOn).toEqual(expect.arrayContaining(["wW-1", "wE-1"]));
  });
  it("with no wall at the corner the wall ends at its end, and the end rafters are refused", async () => {
    const m = await house(false);
    const r = roofFramingOf(m.elements, m.elements.RFF!)!;
    expect(r.findings.some((f) => f.code === "missing-support")).toBe(true);
  });
});

describe("roof framing from the model", () => {
  it("frames a gable from the roof's two planes: rafters paired at a ridge beam on posts, seated on the walls", async () => {
    const m = await gable();
    expect(errors(m)).toEqual([]);
    const r = read(m);
    expect(r.complete).toBe(true);
    expect(r.facets.map((f) => f.slope)).toEqual([0.5, 0.5]);
    const byRole: Record<string, number> = {};
    for (const x of r.members) byRole[x.role] = (byRole[x.role] ?? 0) + 1;
    // 360 in. counted from 0.75 in. at 16 in.: 23 rafters, and one more at the far end (359.25 in.), each side.
    expect(byRole).toEqual({ rafter: 48, ridge_beam: 6, post: 3 });
    const r1 = member(m, "R1-f0");
    expect(r1?.id).toBe(roofMemberId("RFF", "R1-f0"));
    // A 2 in. heel at 6/12 is a 4 in. seat, from the walls' outer face.
    expect(r1?.heelMm).toBeCloseTo(2 * IN, 1);
    expect(r1?.bearingMm?.[0]).toBeCloseTo(4 * IN, 1);
    expect(r1?.overhangMm).toBeCloseTo(12 * IN, 1);
    // Hung on the ridge beam: from the seat's centre (2 in. in) to the ridge's centreline (144 in.).
    expect(r1?.bearsOn).toEqual(["wS-1", "RB1"]);
    expect(r1?.spanMm).toBeCloseTo(142 * IN, 0);
    // Cut length: from the eave edge (-12 in.) to the beam's face (144 - 2.25 in.), on the slope.
    expect(r1?.lengthMm).toBeCloseTo((12 + 144 - 2.25) * Math.sqrt(1.25) * IN, 0);
    // The beam's top is the rafters' top at the ridge; its posts stand on Level 1, cut into two simple spans at the middle post.
    const rb = r.members.filter((x) => x.role === "ridge_beam");
    expect(rb.map((x) => x.key).sort()).toEqual(["RB1-1p1", "RB1-1p2", "RB1-1p3", "RB1-2p1", "RB1-2p2", "RB1-2p3"]);
    expect(rb[0]?.top.z).toBeCloseTo(RIDGE_Z * IN, 1);
    expect(member(m, "RB1-1p2")?.spanMm).toBeCloseTo((180 - 2.75) * IN, 0);
    expect(member(m, "RB1-post-2")?.zTop).toBeCloseTo((RIDGE_Z - 11.25) * IN, 1);
  });

  it("states a ridge board's thrust, and refuses what it cannot frame", async () => {
    const board = await gable({ ridge: { kind: "board", size: "2x10" } });
    expect(read(board).complete).toBe(true);
    expect(read(board).findings.map((f) => f.code)).toEqual(expect.arrayContaining(["ridge-board-thrust"]));
    expect(member(board, "R1-f0")?.bearsOn).toEqual(["wS-1", "RG1"]);
    // A wall too low to reach the rafters carries nothing, and the rafters have no support.
    const low = await gable({}, (ctx) => building.wall(ctx, { id: "wX", level: "L1", from: { x: ft(0), y: ft(12) }, to: { x: ft(30), y: ft(12) }, thickness: inch(3.5), height: ft(6) }));
    expect(errors(low)).toEqual([]);
    const lowSupports = await gable({ supports: ["wS-1"] });
    expect(errors(lowSupports).join(" ")).toMatch(/No listed wall under R1-f1/);
    // A ridge beam with only one post has an end on nothing.
    const onePost = await gable({ ridge: { kind: "beam", size: "3-2x12", posts: [ft(15)], postSize: "6x6", postBase: ft(0) } });
    expect(errors(onePost).join(" ")).toMatch(/needs a listed wall or a post under each end/);
    // Nothing is assumed.
    const missing = await gable({ ridge: undefined });
    expect(errors(missing).join(" ")).toMatch(/the ridge: a board or a beam/);
    expect(await failure(empty(), (ctx) => { structural.frameRoof(ctx, { roof: "nope", supports: [] }); })).toMatch(/there is no roof nope/);
  });

  it("frames a hip roof: hips to the ridge, jacks to the hips, commons between", async () => {
    const m = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const w = (id: string, a: [number, number], b: [number, number]) => building.wall(ctx, { id, level: "L1", from: { x: inch(a[0]), y: inch(a[1]) }, to: { x: inch(b[0]), y: inch(b[1]) }, thickness: inch(5.5), height: inch(96) });
      w("wS", [0, 2.75], [360, 2.75]); w("wN", [0, 237.25], [360, 237.25]); w("wW", [2.75, 0], [2.75, 240]); w("wE", [357.25, 0], [357.25, 240]);
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }, { x: ft(30), y: ft(20) }, { x: ft(0), y: ft(20) }], form: "hip", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(96 + 5.5 * Math.sqrt(1.25) - 1.5) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x6", spacing: inch(24), supports: ["wS-1", "wN-1", "wW-1", "wE-1"], hipSize: "2x8", ridge: { kind: "board", size: "2x8" }, id: "RFF" });
    })).model;
    expect(errors(m)).toEqual([]);
    const r = read(m);
    expect(r.facets).toHaveLength(4);
    const hips = r.members.filter((x) => x.role === "hip_rafter");
    expect(hips).toHaveLength(4);
    // A hip in plan at 45 degrees: its slope is 0.5 / sqrt(2).
    expect(Math.abs(hips[0]?.slope ?? 0)).toBeCloseTo(0.5 / Math.SQRT2, 3);
    const jacks = r.members.filter((x) => x.role === "jack_rafter");
    expect(jacks.length).toBeGreaterThan(20);
    expect(jacks.every((j) => j.bearsOn?.[1]?.startsWith("H"))).toBe(true);
  });

  it("frames a shed roof's skylight: trimmers, headers and tail rafters", async () => {
    const m = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.wall(ctx, { id: "wLo", level: "L1", from: { x: ft(0), y: inch(1.75) }, to: { x: ft(16), y: inch(1.75) }, thickness: inch(3.5), height: inch(96) });
      // The high wall's top at the rafters' underside there, less a 1.5 in. heel.
      const dv = 9.25 * Math.sqrt(1 + 0.25 ** 2);
      const base = 96 + dv - 1.5 - 0.25 * 12;
      building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(144 - 1.75) }, to: { x: ft(16), y: inch(144 - 1.75) }, thickness: inch(3.5), height: inch(base + 0.25 * (144 - 3.5 + 12) - dv + 1.5) });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base),
        holes: [[{ x: inch(64), y: inch(48) }, { x: inch(96), y: inch(48) }, { x: inch(96), y: inch(96) }, { x: inch(64), y: inch(96) }]] });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x10", spacing: inch(16), supports: ["wLo-1", "wHi-1"], headerPlies: 2, trimmerPlies: 2, id: "RFF" });
    })).model;
    expect(errors(m)).toEqual([]);
    const r = read(m);
    expect(r.openings).toEqual([{ id: "hole1", headerPlies: 2, trimmerPlies: 2 }]);
    const roles = new Set(r.members.map((x) => x.role));
    expect([...roles].sort()).toEqual(["header", "rafter", "tail_rafter", "trimmer"]);
    expect(r.members.filter((x) => x.role === "trimmer")).toHaveLength(4);
    expect(r.members.filter((x) => x.role === "header")).toHaveLength(4);
    const tails = r.members.filter((x) => x.role === "tail_rafter");
    expect(tails.filter((t) => t.key.endsWith("-lo")).every((t) => t.bearsOn?.[1] === "hole1-header-lo")).toBe(true);
    expect(tails.filter((t) => t.key.endsWith("-hi")).every((t) => t.bearsOn?.[0] === "hole1-header-hi" && t.bearsOn?.[1] === "wHi-1")).toBe(true);
    // A shed rafter seats on both walls.
    expect(member(m, "R1-f0")?.bearsOn).toEqual(["wLo-1", "wHi-1"]);
  });

  /** A 16 ft x 13 ft shed on two walls, its rafters running straight up it at `rise`. */
  const shed = async (rise: number) => (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const dv = 9.25 * Math.sqrt(1 + rise ** 2);
    const base = 96 + dv - 1.5 - rise * 12;
    building.wall(ctx, { id: "wLo", level: "L1", from: { x: ft(0), y: inch(1.75) }, to: { x: ft(16), y: inch(1.75) }, thickness: inch(3.5), height: inch(96) });
    building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(144 - 1.75) }, to: { x: ft(16), y: inch(144 - 1.75) }, thickness: inch(3.5), height: inch(base + rise * (144 - 3.5 + 12) - dv + 1.5) });
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], form: "shed", slopeRise: rise, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base) });
    structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x10", spacing: inch(16), supports: ["wLo-1", "wHi-1"], id: "RFF" });
  })).model;
  const scheduleOf = (m: ModelState, unitSystem: "imperial" | "metric") => {
    const spec = roofFramingSheetSpec({ ...m, settings: { ...m.settings, unitSystem } }, { subjectId: "RFF" as never, options: {} });
    if ("refused" in spec) throw new Error(spec.refused);
    const rows = (title: string) => spec.sections?.find((s) => s.title.startsWith(title))?.rows ?? [];
    return { planes: rows("Roof planes").map((r) => r[1]), cuts: rows("Cut list") };
  };

  it.each([
    [0.25 / 12, "0.25/12", "2.08%"],
    [0.1666, "2/12", "16.66%"],
    [2 / 12, "2/12", "9.5°"],
  ])("gives a plane and the rafters that run up it one pitch, at a rise of %d", async (rise, imperial, metric) => {
    const m = await shed(rise);
    for (const [units, pitch] of [["imperial", imperial], ["metric", metric]] as const) {
      const { planes, cuts } = scheduleOf(m, units);
      expect(planes).toEqual([pitch]);
      expect(cuts.filter((r) => r[1] === "rafter").map((r) => r[3])).toEqual([pitch]);
    }
  });

  it("lists cuts either side of 2 in 12 apart in a metric model, and as one row where they print the same", async () => {
    const m = await shed(2 / 12);
    const set = read(m);
    const rafters = set.members.filter((x) => x.role === "rafter");
    const mixed = roofCutList(rafters.map((x, i) => (i === 0 ? { ...x, slope: 0.1666 } : x)));
    expect(mixed.map((r) => [r.slope, r.count])).toEqual([[0.1666, 1], [0.166667, rafters.length - 1]]);
    const cells = (unitSystem: "imperial" | "metric") => roofCutRows(mixed, unitSystem).map((r) => r.slice(3));
    expect(cells("metric")).toEqual([["16.66%", "1"], ["9.5°", String(rafters.length - 1)]]);
    expect(cells("imperial")).toEqual([["2/12", String(rafters.length)]]);
  });

  it("frames a gable with a skylight drawn in one slope from its two whole planes", async () => {
    // A roof's planes come with its own holes cut out, in pieces: framing still reads two planes and one ridge.
    const hole = [{ x: ft(10), y: ft(4) }, { x: ft(13), y: ft(4) }, { x: ft(13), y: ft(8) }, { x: ft(10), y: ft(8) }];
    const m = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.wall(ctx, { id: "wS", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(30), y: inch(2.75) }, thickness: inch(5.5), height: inch(WALL_H) });
      building.wall(ctx, { id: "wN", level: "L1", from: { x: ft(0), y: inch(288 - 2.75) }, to: { x: ft(30), y: inch(288 - 2.75) }, thickness: inch(5.5), height: inch(WALL_H) });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(30), y: ft(-1) }, { x: ft(30), y: ft(25) }, { x: ft(0), y: ft(25) }], holes: [hole], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(BASE) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1", "wN-1"], headerPlies: 2, trimmerPlies: 2, id: "RFF",
        ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(15), inch(360 - 2.75)], postSize: "6x6", postBase: ft(0) } });
    })).model;
    expect(errors(m)).toEqual([]);
    const r = read(m);
    expect(r.facets.map((f) => f.slope)).toEqual([0.5, 0.5]);
    expect(r.openings.map((o) => o.id)).toEqual(["hole1"]);
    expect(r.members.filter((x) => x.role === "ridge_beam")).toHaveLength(6);
    // Away from the opening, and on the whole other slope, the members are the plain gable's.
    const plain = await gable();
    for (const key of ["R1-f0", "R1-f1", "RB1-1p2"]) {
      expect(member(m, key)?.lengthMm).toBeCloseTo(member(plain, key)?.lengthMm ?? NaN, 6);
      expect(member(m, key)?.bearsOn).toEqual(member(plain, key)?.bearsOn);
    }
    const north = (x: ModelState) => read(x).members.filter((k) => k.key.endsWith("-f1")).map((k) => k.key).sort();
    expect(north(m)).toEqual(north(plain));
  });

  it("refuses a roof that falls to its drains in slope zones: their valleys are not framed", async () => {
    const zone = (x0: number, x1: number, slopeDirectionDeg: number) => ({ points: [{ x: mm(x0), y: mm(0) }, { x: mm(x1), y: mm(0) }, { x: mm(x1), y: mm(6000) }, { x: mm(x0), y: mm(6000) }], slopeRise: 0.02, slopeDirectionDeg });
    const m = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.wall(ctx, { id: "wS", level: "L1", from: { x: mm(0), y: mm(70) }, to: { x: mm(8000), y: mm(70) }, thickness: mm(140), height: mm(2700) });
      // Two zones falling to a valley down the middle.
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: mm(0), y: mm(0) }, { x: mm(8000), y: mm(0) }, { x: mm(8000), y: mm(6000) }, { x: mm(0), y: mm(6000) }], thickness: mm(25), baseOffset: mm(2900),
        zones: [zone(0, 4000, 180), zone(4000, 8000, 0)] });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1"], id: "RFF" });
    })).model;
    expect(errors(m).join(" ")).toMatch(/slope zones: they meet in valleys, which are not framed here/);
    expect(read(m).members).toHaveLength(0);
  });

  it("frames a hosted skylight as it frames a drawn hole, and refuses openings that overlap", async () => {
    // The shed roof above with no drawn hole, and a test add-on's 32 in. x 48 in. skylight in the same place.
    const plain = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.wall(ctx, { id: "wLo", level: "L1", from: { x: ft(0), y: inch(1.75) }, to: { x: ft(16), y: inch(1.75) }, thickness: inch(3.5), height: inch(96) });
      const dv = 9.25 * Math.sqrt(1 + 0.25 ** 2);
      const base = 96 + dv - 1.5 - 0.25 * 12;
      building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(144 - 1.75) }, to: { x: ft(16), y: inch(144 - 1.75) }, thickness: inch(3.5), height: inch(base + 0.25 * (144 - 3.5 + 12) - dv + 1.5) });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x10", spacing: inch(16), supports: ["wLo-1", "wHi-1"], headerPlies: 2, trimmerPlies: 2, id: "RFF" });
    })).model;
    withSkylights(() => {
      expect(read(plain).openings).toEqual([]);
      const m = apply(plain, [skylightCommand("SK1", "RF", "L1", { x: 80 * IN, y: 72 * IN }, 32 * IN, 48 * IN) as unknown as Command]);
      expect(errors(m)).toEqual([]);
      const r = read(m);
      expect(r.openings).toEqual([{ id: "hole1", headerPlies: 2, trimmerPlies: 2 }]);
      expect(r.dependsOn).toContain("SK1");
      const count = (role: string) => r.members.filter((x) => x.role === role).length;
      expect([count("trimmer"), count("header"), count("tail_rafter") > 0]).toEqual([4, 4, true]);
      // A second skylight over the first: framing round both would frame the overlap twice.
      const twice = apply(m, [skylightCommand("SK2", "RF", "L1", { x: 84 * IN, y: 72 * IN }, 32 * IN, 48 * IN) as unknown as Command]);
      expect(read(twice).complete).toBe(false);
      expect(read(twice).findings.find((f) => f.code === "openings-overlap")?.message).toMatch(/^Roof RF's openings can't be framed as drawn \(its holes and the voids of SK1, SK2\): holes 1 and 2 overlap/);
      expect(read(twice).members).toEqual([]);
    });
  });

  it("saves as parts, saves again to the same parts, goes stale when the roof moves, and unsaves", async () => {
    const m = await gable();
    // Before it is saved: the lumber its saved parts have. Without it, it is drawn nearly black.
    const live = ROOF_FRAMING_BODY.solids(m.elements.RFF!, { elements: m.elements } as never) ?? [];
    expect(live.length).toBeGreaterThan(0);
    expect(new Set(live.map((s) => s.materialId))).toEqual(new Set([STRUCTURAL_MATERIAL.framingLumber]));
    const saved = await run(m, (ctx) => { const s = structural.saveRoofFraming(ctx, "RFF"); ctx.report("saved", s); });
    const s1 = saved.model;
    const parts = savedRoofPartIds(s1.elements, "RFF");
    expect(parts).toHaveLength(57);
    expect(parts).toContain(roofMemberId("RFF", "R1-f0"));
    const rafter = s1.elements[roofMemberId("RFF", "R1-f0")];
    expect(rafter?.kind === "part" && rafter.mount).toBe("on_side");
    expect(read(s1).saved).toBe(true);
    expect(read(s1).stale).toBe(false);
    // Saved, the set draws nothing of its own: the parts are the framing.
    expect(ROOF_FRAMING_BODY.solids(s1.elements.RFF!, { elements: s1.elements } as never)).toEqual([]);
    const again = (await run(s1, (ctx) => { structural.saveRoofFraming(ctx, "RFF"); })).model;
    expect(savedRoofPartIds(again.elements, "RFF")).toEqual(parts);
    const strip = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === "version" || k === "authoredRev" || k === "createdRev" ? undefined : v)));
    expect(strip(parts.map((id) => again.elements[id]))).toEqual(strip(parts.map((id) => s1.elements[id])));
    // A steeper roof: the saved parts no longer match.
    const steeper = (await run(again, (ctx) => { ctx.edit({ type: "delete_elements", ids: ["RF"], policy: "disconnect" } as Command); gableRoof(ctx, 0.6); })).model;
    expect(read(steeper).stale).toBe(true);
    expect(read(steeper).findings.map((f) => f.code)).toContain("saved-stale");
    // Saving again brings the parts up to date, and they are no longer stale.
    const resaved = (await run(steeper, (ctx) => { structural.saveRoofFraming(ctx, "RFF"); })).model;
    expect(read(resaved).stale).toBe(false);
    expect(savedRoofPartIds(resaved.elements, "RFF")).toEqual(parts);
    const un = (await run(again, (ctx) => { ctx.report("unsaved", structural.unsaveRoofFraming(ctx, "RFF")); })).model;
    expect(savedRoofPartIds(un.elements, "RFF")).toEqual([]);
    expect(readRoofSettings(un.elements.RFF!).saved).toBeNull();
  });

  it("checks trusses for fit and designs none of them", async () => {
    const m = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.wall(ctx, { id: "wS", level: "L1", from: { x: ft(0), y: inch(1.75) }, to: { x: ft(8), y: inch(1.75) }, thickness: inch(3.5), height: ft(9) });
      building.wall(ctx, { id: "wN", level: "L1", from: { x: ft(0), y: inch(336 - 1.75) }, to: { x: ft(8), y: inch(336 - 1.75) }, thickness: inch(3.5), height: ft(9) });
      const t = building.woodTruss(ctx, {
        mark: "T1", configuration: "fink", span: ft(28), pitch: 6, heel: inch(9), overhang: inch(16), spacing: inch(24), quantity: 5,
        lumber: { topChord: { size: "2x6", grade: "SP No.2" }, bottomChord: { size: "2x4", grade: "SP No.2" }, webs: { size: "2x4", grade: "SP No.3" } },
        bearings: [{ from: inch(0), width: inch(3.5) }, { from: ft(28 - 3.5 / 12), width: inch(3.5) }],
        supplier: { name: "Example Truss Co.", job: "EX-1", drawing: "T1" },
      });
      const placed = building.placeWoodTrusses(ctx, { truss: t.type, level: "L1", at: { x: ft(1), y: ft(0) }, rotationDeg: 90, side: "right", height: ft(9), count: 3, spacing: inch(30) });
      // The roof follows the trusses' top chords: 9 in. heel at the bearing, 16 in. overhangs at 6/12, so 9 ft 1 in. at the eave edge.
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: inch(-16) }, { x: ft(8), y: inch(-16) }, { x: ft(8), y: inch(336 + 16) }, { x: ft(0), y: inch(336 + 16) }], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(109) });
      structural.frameRoof(ctx, { roof: "RF", system: "trusses", trusses: [...placed], supports: ["wS-1", "wN-1"], id: "RFF" });
    })).model;
    const r = read(m);
    expect(r.system).toBe("trusses");
    expect(errors(m)).toEqual([]);
    expect(r.members).toEqual([]);
    expect(r.trusses).toHaveLength(3);
    expect(r.trusses.every((t) => t.bearings.every((b) => b.on !== null))).toBe(true);
    expect(r.trusses[0]?.supplier).toBe("Example Truss Co., EX-1, T1");
    // 30 in. apart, designed for 24 in.
    expect(r.findings.filter((f) => f.code === "truss-spacing")).toHaveLength(2);
    expect(r.findings.map((f) => f.code)).toContain("trusses-by-supplier");
    expect(await failure(m, (ctx) => { structural.saveRoofFraming(ctx, "RFF"); })).toMatch(/already parts/);
    expect(await failure(m, (ctx) => { structural.designRoofMember(ctx, { framing: "RFF", member: "x" }); })).toMatch(/designed by their supplier/);
  });

  it("lets the duct clash rules see the derived rafters", async () => {
    const m = await gable({}, (ctx) => routes.along(ctx, { id: "duct", level: "L1", domain: "duct", size: routes.round(inch(8)), height: inch(128), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: ft(2), y: ft(6) }, { x: ft(28), y: ft(6) }] }));
    const res = await run(m, (ctx) => ctx.report("clashes", checks.clashes(ctx, {})));
    const found = res.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[]; message: string }[];
    expect(found.some((f) => f.elementIds.some((id) => id.startsWith("duct")) && f.elementIds.includes("RFF"))).toBe(true);
  });

  // The beam runs under rafter R8's line (0.75 in. + 7 x 16 in.), rising through it.
  it("reports a beam through the rafters as a clash, and not the walls they bear on", async () => {
    const m = await gable({}, (ctx) => building.beam(ctx, { id: "BX", level: "L1", from: { x: inch(0.75 + 16 * 7), y: ft(2) }, to: { x: inch(0.75 + 16 * 7), y: ft(10) }, width: inch(5.5), depth: inch(11.25), material: "architecture.wood", baseOffset: inch(140) } as never));
    const res = await run(m, (ctx) => ctx.report("clashes", checks.clashes(ctx, { onlyRules: [ROOF_FRAMING_CLASH_RULE_ID] })));
    const findings = res.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[]; message: string }[];
    expect(findings.some((f) => f.elementIds.includes("BX"))).toBe(true);
    expect(findings.some((f) => f.elementIds.includes("wS-1") || f.elementIds.includes("RF"))).toBe(false);
  });
});

const ndsDecision = (edition: string) => ({
  title: `Structural Code of Record — NDS ${edition}`, value: `NDS ${edition}`,
  inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: edition }, { key: "source_reference", value: "Test project NDS adoption record" }],
  reasoning: "Test record.", decidedBy: "Test Engineer", decidedAt: "2026-12-01T12:00:00Z", edition, confidence: "high" as const,
});
const recordNds = (m: ModelState, edition: string): ModelState => apply(m, [{ type: "record_determination", determinationId: "det-nds", subject: { kind: "model" }, key: "code_of_record.structural.nds", ...ndsDecision(edition) } as Command]);
const ROOF_LOADS = {
  load_basis: "horizontal", dead_plf: 16, live_plf: 26.67, load_source: "Test: 12 psf dead and 20 psf roof live on plan at 16 in.",
  material: "sawn_lumber", fb_psi: 900, fv_psi: 180, fc_perp_psi: 625, e_psi: 1_600_000, emin_psi: 580_000, design_value_source: "SAMPLE values for the test",
  size_factor: 1.2, repetitive_member: true, compression_edge: "continuously_braced", live_deflection_limit: 240, total_deflection_limit: 180,
};

describe("roof member design (struct.wood_roof_member) from the framing", () => {
  it("checks a rafter on the ridge beam as the equivalent beam along its slope", async () => {
    const m = recordNds(await gable(), "2018");
    const res = await run(m, (ctx) => {
      ctx.report("design", structural.designRoofMember(ctx, {
        framing: "RFF", member: "R5-f0", ...ROOF_LOADS, bearing_seat_in: 6,
      }));
    });
    const d = res.output.report?.find((x) => x.label === "design")?.value as { status: string; input: Record<string, unknown>; values: Record<string, unknown>; missing: string[] };
    expect(d.input.horizontal_span_ft).toBeCloseTo(142 / 12, 3);
    expect(d.input.slope).toBe(0.5);
    // The hanger's 6 in. does not lengthen the 4 in. plate seat.
    expect(d.input.bearing_seat_in).toBeCloseTo(4, 2);
    expect(d.input.stated_bearing_at).toBe("the end, hung from RB1");
    // The hand numbers are in roof-member-design.test.ts: the framing gives the same geometry as that worked example.
    expect(d.status).toBe("passes");
    expect(d.values.sloped_span_ft).toBeCloseTo(13.2297, 3);
    expect(d.values.max_moment).toBeCloseTo(746.8, 0);
    expect(d.values.fc_perp).toBeCloseTo(42.1, 0);
  });

  it("refuses with no Code of Record, runs under NDS 2024, and refuses for members it does not design", async () => {
    const m = await gable();
    const design = async (mm: ModelState, member: string) => (await run(mm, (ctx) => { ctx.report("d", structural.designRoofMember(ctx, { framing: "RFF", member, ...ROOF_LOADS, ...(member.startsWith("R5") ? { bearing_seat_in: 2 } : {}) })); })).output.report?.find((x) => x.label === "d")?.value as { status: string; missing: string[] };
    expect((await design(m, "R5-f0")).status).toBe("incomplete");
    const d24 = await design(recordNds(m, "2024"), "R5-f0");
    expect(["passes", "fails"]).toContain(d24.status);
    expect(d24.missing).toEqual([]);
    const board = recordNds(await gable({ ridge: { kind: "board", size: "2x10" } }), "2018");
    expect(await failure(board, (ctx) => { structural.designRoofMember(ctx, { framing: "RFF", member: "R5-f0", ...ROOF_LOADS }); })).toMatch(/ridge board/);
    expect(await failure(m, (ctx) => { structural.designRoofMember(ctx, { framing: "RFF", member: "RB1-post-1", ...ROOF_LOADS }); })).toMatch(/not designed|does not design|post/);
    expect(await failure(m, (ctx) => { structural.designRoofMember(ctx, { framing: "RFF", member: "R5-f0", ...ROOF_LOADS, horizontal_span_ft: 10 }); })).toMatch(/leave out horizontal_span_ft/);
  });

  it("does not pass a rafter whose hanger seat is not stated, and designs a ridge beam on its posts whole from any ply", async () => {
    const m = recordNds(await gable(), "2018");
    const design = async (member: string, extra = {}) => (await run(m, (ctx) => { ctx.report("d", structural.designRoofMember(ctx, { framing: "RFF", member, ...ROOF_LOADS, ...extra })); })).output.report?.find((x) => x.label === "d")?.value as { status: string; missing: string[]; input: Record<string, unknown>; maxUtilisation: number };
    const open = await design("R5-f0");
    expect([open.status, open.missing]).toEqual(["incomplete", ["bearing_seat_in: state the seat length at the end, hung from RB1. The framing gives none there."]]);
    expect((await design("R5-f0", { bearing_seat_in: 1.5 })).input.bearing_seat_in).toBe(1.5);
    const [p1, p3] = [await design("RB1-1p1"), await design("RB1-1p3")];
    expect(p1.status).not.toBe("incomplete");
    expect(p1.input).toMatchObject({ plies: 3 });
    expect(p1.input).not.toHaveProperty("stated_bearing_at");
    expect({ ...p3.input, member_key: "" }).toEqual({ ...p1.input, member_key: "" });
    expect(p3.maxUtilisation).toBe(p1.maxUtilisation);
    expect(await failure(m, (ctx) => { structural.designRoofMember(ctx, { framing: "RFF", member: "RB1-1p1", ...ROOF_LOADS, bearing_seat_in: 9 }); })).toMatch(/leave out bearing_seat_in/);
  });

  it("refuses a ridge beam on posts whose base reaches or exceeds the underside", async () => {
    const underside = member(await gable(), "RB1-post-2")!.zTop!;
    for (const postBase of [mm(underside), ft(25)]) {
      const m = recordNds(await gable({ ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(15), inch(360 - 2.75)], postSize: "6x6", postBase } }), "2018");
      const roof = read(m);
      expect(roof.complete).toBe(false);
      expect(roof.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["bad-ridge", "ridge-unsupported"]));
      expect(roof.members.some((x) => x.role === "post")).toBe(false);
      expect(member(m, "RB1-1p1")).toMatchObject({ bearsOn: ["nothing", "nothing"], bearingMm: [0, 0] });
      expect(member(m, "RB1-2p1")).toBeUndefined();
      for (const extra of [{}, { bearing_seat_in: 3.5 }]) {
        expect(await failure(m, (ctx) => { structural.designRoofMember(ctx, { framing: "RFF", member: "RB1-1p1", ...ROOF_LOADS, ...extra }); })).toMatch(/nothing/);
      }
    }
  });

  it("saves a design record that goes stale when the rafter changes", async () => {
    const m = recordNds(await gable(), "2018");
    const saved = (await run(m, (ctx) => {
      const d = structural.designRoofMember(ctx, { framing: "RFF", member: "R5-f0", ...ROOF_LOADS, bearing_seat_in: 2 });
      ctx.report("id", structural.saveWoodDesign(ctx, d, { revision: "A" }));
    })).model;
    const list = async (mm: ModelState) => (await run(mm, (ctx) => { ctx.report("l", structural.woodDesigns(ctx, "RFF")); })).output.report?.find((x) => x.label === "l")?.value as { member: string; memberKey?: string; stale: boolean; status: string }[];
    const before = await list(saved);
    expect(before).toEqual([expect.objectContaining({ member: "roof_member", memberKey: "R5-f0", stale: false })]);
    // The rafters go to 2x10: the saved design no longer matches its rafter.
    const changed = (await run(saved, (ctx) => { structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x10", spacing: inch(16), supports: ["wS-1", "wN-1"], ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(15), inch(360 - 2.75)], postSize: "6x6", postBase: ft(0) } }); })).model;
    expect((await list(changed))[0]?.stale).toBe(true);
    const review = await run(changed, (ctx) => ctx.report("c", checks.clashes(ctx, { onlyRules: [WOOD_DESIGN_REVIEW_RULE_ID] })));
    expect(JSON.stringify(review.output.report)).toMatch(/R5-f0/);
  });
});

describe("roof framing in a guest's copy", () => {
  const SECRET = "Private note";
  const K = ROOF_KEYS;
  const posts = (size: string) => JSON.stringify({ posts_mm: [69.9, 4572, 9074.1], post_size: size, post_base_z_mm: 0 });
  // Drawn: whether the model itself draws framing from these settings.
  const CASES: readonly (readonly [string, Record<string, string | number | null>, boolean])[] = [
    ["as stated", {}, true],
    ["overrides", { [K.rafters]: '{"3":{"double":true},"5":{"skip":true}}', [K.blockingAtSupports]: "yes", [K.layoutFrom]: "max" }, true],
    ["posts typed by hand", { [K.ridgePosts]: posts("4x4") }, true],
    ["a post size it can't read", { [K.ridgePosts]: posts(SECRET) }, true],
    ["a support that isn't there", { [K.supports]: JSON.stringify(["wS-1", SECRET]) }, false],
    ["a rafter it can't read", { [K.rafterSize]: SECRET }, false],
    ["a ridge it can't read", { [K.ridgeSize]: SECRET }, false],
    ["overrides it can't read", { [K.rafters]: SECRET }, false],
    ["trusses", { [K.system]: "trusses", [K.trusses]: JSON.stringify([SECRET]) }, false],
    ["saved as parts", { [K.saved]: SECRET }, false],
    ["a roof that isn't there", { [K.roof]: SECRET }, false],
  ];

  it.each(CASES)("draws the same members and sends no stored text: %s", async (_, over, draws) => {
    const m = await gable();
    const el = m.elements.RFF!;
    if (el.kind !== "component") throw new Error("no framing set");
    const values = Object.fromEntries(Object.entries({ ...el.values, ...over, "struct.roof_future": SECRET }).filter(([, v]) => v !== null));
    const own = { ...m, elements: { ...m.elements, RFF: { ...el, values } } } as ModelState;
    const guest = playCopy(own).model;
    const shapes = (of: ModelState) => { const r = read(of); return r.saved ? [] : r.members.map((x) => [x.outline, x.zMin, x.zMax, x.top]); };
    expect(shapes(own).length > 0).toBe(draws);
    expect(shapes(guest)).toEqual(shapes(own));
    expect(JSON.stringify(guest.elements.RFF)).not.toMatch(/Private/);
  });

  it("frames a roof once when two sets name it", async () => {
    const m = await gable();
    const own = { ...m, elements: { ...m.elements, RFG: { ...m.elements.RFF!, id: "RFG" } } } as unknown as ModelState;
    const guest = playCopy(own).model;
    expect(roofFramingOf(guest.elements, guest.elements.RFG!)?.duplicateOf).toBe("RFF");
    expect(read(guest).members.length).toBe(read(own).members.length);
  });
});

describe("roof framing bearing on beams", () => {
  type BeamExtra = Partial<Omit<Parameters<typeof building.beam>[1], "level" | "from" | "to" | "id">>;
  const SHED_RISE = 0.25;
  const SHED_DV = 7.25 * Math.sqrt(1 + SHED_RISE ** 2);
  const SHED_BASE = 96 + SHED_DV - 1.5 - SHED_RISE * 12;

  const shedPorch = async (beamOver: BeamExtra = {}, supports: readonly string[] = ["PB1", "wHi-1"]) => (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const height = beamOver.startOffset !== undefined ? {} : { baseOffset: inch(96) };
    building.beam(ctx, { id: "PB1", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(16), y: inch(2.75) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", ...height, ...beamOver });
    building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(117.25) }, to: { x: ft(16), y: inch(117.25) }, thickness: inch(5.5), height: inch(SHED_BASE + SHED_RISE * (114.5 + 12) - SHED_DV + 1.5) });
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(10) }, { x: ft(0), y: ft(10) }], form: "shed", slopeRise: SHED_RISE, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(SHED_BASE) });
    structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports, id: "RFF" });
  })).model;

  const trussPorch = async ({ top = 108, width = 5.5, north = "PB_N", wallFirst }: { top?: number; width?: number; north?: string; wallFirst?: boolean } = {}) => (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.beam(ctx, { id: "PB_S", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(8), y: inch(2.75) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", baseOffset: ft(9) });
    building.beam(ctx, { id: north, level: "L1", from: { x: ft(0), y: inch(288 - 2.75) }, to: { x: ft(8), y: inch(288 - 2.75) }, width: inch(width), depth: inch(9.25), material: "architecture.wood", baseOffset: inch(top) });
    const supports = ["PB_S", north];
    if (wallFirst !== undefined) {
      const below = building.wall(ctx, { id: "below", level: "L1", from: { x: ft(0), y: inch(288 - 2.75) }, to: { x: ft(8), y: inch(288 - 2.75) }, thickness: inch(5.5), height: inch(top - 9.25) });
      if (wallFirst) supports.unshift(below);
      else supports.push(below);
    }
    const t = building.woodTruss(ctx, {
      mark: "PT1", configuration: "fink", span: ft(24), pitch: 6, heel: inch(9), overhang: inch(12), spacing: inch(24),
      lumber: { topChord: "2x6", bottomChord: "2x4", webs: "2x4" },
      bearings: [{ from: inch(0), width: inch(5.5) }, { from: inch(288 - 5.5), width: inch(5.5) }],
      supplier: { name: "Synthetic Truss Co.", job: "EX-P", drawing: "PT1" },
    });
    const placed = building.placeWoodTrusses(ctx, { truss: t.type, level: "L1", at: { x: ft(1), y: ft(0) }, rotationDeg: 90, side: "right", height: ft(9), count: 3, spacing: inch(24) });
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: inch(-12) }, { x: ft(8), y: inch(-12) }, { x: ft(8), y: inch(288 + 12) }, { x: ft(0), y: inch(288 + 12) }], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(111) });
    structural.frameRoof(ctx, { roof: "RF", system: "trusses", trusses: [...placed], supports, id: "RFF" });
  })).model;

  it("frames shed porch rafters bearing on a house wall and a porch beam, without clashing the beam, and keeps the beam in a guest's copy", async () => {
    const m = await shedPorch();
    expect(errors(m)).toEqual([]);
    const r = read(m);
    expect(r.complete).toBe(true);
    expect(r.dependsOn).toEqual(expect.arrayContaining(["PB1", "wHi-1"]));
    const r1 = member(m, "R1-f0");
    expect(r1?.bearsOn).toEqual(["PB1", "wHi-1"]);
    expect(r1?.heelMm).toBeCloseTo(1.5 * IN, 1);
    expect(r1?.bearingMm?.[0]).toBeCloseTo(5.5 * IN, 1);
    expect(r1?.overhangMm).toBeCloseTo(12 * IN, 1);
    expect(r1?.spanMm).toBeCloseTo(114.5 * IN, 0);
    // Its listed beam support is not reported as a clash.
    const clashes = await run(m, (ctx) => ctx.report("clashes", checks.clashes(ctx, { onlyRules: [ROOF_FRAMING_CLASH_RULE_ID] })));
    const found = clashes.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[] }[];
    expect(found.some((f) => f.elementIds.includes("PB1"))).toBe(false);
    // A guest's copy keeps the porch beam id and produces the same members.
    const guest = playCopy(m).model;
    expect(read(guest).complete).toBe(true);
    expect(read(guest).members.map((x) => [x.key, x.outline, x.zMin, x.zMax])).toEqual(r.members.map((x) => [x.key, x.outline, x.zMin, x.zMax]));
  });

  it("checks gable porch trusses bearing on two porch beams and rejects a beam at the wrong elevation", async () => {
    const ok = await trussPorch();
    const r = read(ok);
    expect(errors(ok)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.trusses).toHaveLength(3);
    expect(r.trusses.every((t) => t.bearings.map((b) => b.on).join(",") === "PB_S,PB_N")).toBe(true);
    expect(r.dependsOn).toEqual(expect.arrayContaining(["PB_S", "PB_N"]));

    const low = await trussPorch({ top: 106 });
    expect(read(low).complete).toBe(false);
    expect(read(low).findings.filter((f) => f.code === "truss-bearing").map((f) => f.message).join(" ")).toMatch(/PB_N/);
  });

  it("requires support under the outer faces of a truss, even when its axis still meets the beam", async () => {
    const m = await trussPorch();
    const beam = m.elements.PB_N!;
    if (beam.kind !== "beam") throw new Error("Missing north beam");
    const cut = { ...beam, start: { ...beam.start, x: 12 * IN - 1 } };
    const r = roofFramingOf({ ...m.elements, PB_N: cut }, m.elements.RFF!, "imperial")!;
    expect(r.complete).toBe(false);
    expect(r.trusses.map((t) => t.bearings[1]?.on)).toEqual([null, "PB_N", "PB_N"]);
    const empty = { ...beam, start: beam.end };
    const invalid = roofFramingOf({ ...m.elements, PB_N: empty }, m.elements.RFF!, "imperial")!;
    expect(invalid.complete).toBe(false);
    expect(invalid.findings.some((f) => f.message.includes("no usable length"))).toBe(true);
  });

  it.each([1.5, 3.5])("rejects a %s in. beam under a 5.5 in. truss bearing", async (width) => {
    const m = await trussPorch({ width });
    const r = roofFramingOf(m.elements, m.elements.RFF!, "imperial")!;
    expect(r.complete).toBe(false);
    const short = r.findings.filter((f) => f.code === "truss-bearing");
    expect(short).toHaveLength(3);
    expect(r.trusses.map((t) => t.bearings[1]?.on)).toEqual([null, null, null]);
    expect(short[0]?.message).toContain(`sits on 0'-${Math.floor(width)} 1/2" of PB_N. Its drawing needs 0'-5 1/2"`);
  });

  it.each([true, false])("seats trusses on the beam above a wall (wall listed first: %s)", async (wallFirst) => {
    const m = await trussPorch({ wallFirst });
    expect(errors(m)).toEqual([]);
    expect(read(m).trusses.map((t) => t.bearings[1]?.on)).toEqual(["PB_N", "PB_N", "PB_N"]);
  });

  it.each([
    { group: "member names", ids: ["RG1", "H1", "V1", "VP1", "RB1", "PU1", "BK1", "R1", "J1", "T1"] },
    { group: "individual pieces", ids: ["R1-f0", "T3-f0-hi", "RT2-RG1", "CT1-RB1", "RB1-1p2", "Bf0-PB_S-1", "hole1-header-lo", "hole1-trimmer-a1"] },
  ])("refuses beam and wall ids that collide with $group", async ({ ids }) => {
    const m = await gable({ supports: [...ids, "RB1-post-1"] }, (ctx) => {
      const line = { level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(30), y: inch(2.75) } };
      for (const id of ids) building.beam(ctx, { ...line, id, width: inch(5.5), depth: inch(9.25), baseOffset: inch(WALL_H) });
      building.wall(ctx, { ...line, id: "RB1-post", thickness: inch(5.5), height: inch(WALL_H) });
    });
    const r = read(m);
    expect(r.complete).toBe(false);
    expect(r.members).toEqual([]);
    const bad = r.findings.filter((f) => f.code === "bad-support").map((f) => f.message);
    for (const id of ids) expect(bad).toContainEqual(expect.stringContaining(`Beam ${id} has the name of a member`));
    expect(bad).toContainEqual(expect.stringContaining("Wall RB1-post-1 has the name of a member"));
  });

  it("also refuses a colliding support on a truss roof", async () => {
    const r = read(await trussPorch({ north: "T1" }));
    expect(r.trusses).toEqual([]);
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "bad-support", message: expect.stringContaining("Beam T1") }));
    expect(errors(await trussPorch({ north: "W1" }))).toEqual([]);
  });

  it("interpolates topAt along a sloped beam", async () => {
    const m = await shedPorch({ startOffset: inch(90), endOffset: inch(102) });
    const sup = roofSupportOf(m.elements, "PB1");
    if ("error" in sup) throw new Error(sup.error);
    expect(sup.topAt({ x: 0, y: 2.75 * IN })).toBeCloseTo(90 * IN, 1);
    expect(sup.topAt({ x: 8 * 12 * IN, y: 2.75 * IN })).toBeCloseTo(96 * IN, 1);
    expect(sup.topAt({ x: 16 * 12 * IN, y: 2.75 * IN })).toBeCloseTo(102 * IN, 1);
    expect(sup.met).toEqual([]);
    // A slight slope across the full span (all stations within bearing tolerance) still frames cleanly.
    const slight = await shedPorch({ startOffset: inch(95.6), endOffset: inch(96.4) });
    expect(errors(slight)).toEqual([]);
    expect(read(slight).complete).toBe(true);
  });

  it("refuses beams with no section size, rolled beams, catalogue-only steel sections for wood, wrong heights, and unsupported kinds", async () => {
    const base = await shedPorch();
    const pb1 = base.elements.PB1!;
    if (pb1.kind !== "beam" || pb1.placement?.kind !== "line") throw new Error("PB1 is not a line beam");

    const noSize = { ...base, elements: { ...base.elements, PB1: { ...pb1, widthMm: undefined, depthMm: undefined } } } as ModelState;
    expect(read(noSize).complete).toBe(false);
    expect(errors(noSize).join(" ")).toMatch(/beam PB1 has no section size to bear on/);

    const rolled = { ...base, elements: { ...base.elements, PB1: { ...pb1, placement: { ...pb1.placement, rollDeg: 15 } } } } as ModelState;
    expect(read(rolled).complete).toBe(false);
    expect(errors(rolled).join(" ")).toMatch(/beam PB1 is rolled, so its top is not level across/);

    const low = await shedPorch({ baseOffset: inch(90) });
    expect(read(low).complete).toBe(false);
    expect(read(low).findings.some((f) => f.code === "support-not-bearing" && f.message.includes("PB1"))).toBe(true);
    expect(read(low).findings.some((f) => f.code === "missing-support")).toBe(true);

    const steelOnly = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.beam(ctx, { id: "SB1", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(16), y: inch(2.75) }, section: "W8X31", baseOffset: inch(96) });
      building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(117.25) }, to: { x: ft(16), y: inch(117.25) }, thickness: inch(5.5), height: inch(SHED_BASE + SHED_RISE * (114.5 + 12) - SHED_DV + 1.5) });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(10) }, { x: ft(0), y: ft(10) }], form: "shed", slopeRise: SHED_RISE, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(SHED_BASE) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["SB1", "wHi-1"], id: "RFF" });
    })).model;
    expect(read(steelOnly).complete).toBe(false);
    expect(errors(steelOnly).join(" ")).toMatch(/beam SB1 has no section size to bear on/);
    const steelOk = roofSupportOf(steelOnly.elements, "SB1", true);
    expect("error" in steelOk).toBe(false);

    const withCol = (await run(base, (ctx) => {
      building.column(ctx, { id: "C1", level: "L1", at: { x: ft(0), y: inch(2.75) }, width: inch(5.5), depth: inch(5.5), height: inch(96) });
    })).model;
    const onCol = roofSupportOf(withCol.elements, "C1");
    expect("error" in onCol && onCol.error).toBe("support C1 is a column: only walls and beams carry roof framing here");
    const onSlab = roofSupportOf(withCol.elements, "RF");
    expect("error" in onSlab && onSlab.error).toMatch(/only walls and beams carry roof framing here/);
  });
});

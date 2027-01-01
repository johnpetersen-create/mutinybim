/**
 * @jest-environment node
 *
 * Gravity load transfer read against a model: the two-story house of the
 * residential-gravity-transfer example (24 ft x 24 ft, a framed second floor
 * with a girder on posts and a stair hole, a gable roof on a ridge beam on
 * posts, a door below, a window above, strip and pad footings).
 *
 * Totals are checked against hand arithmetic: the floor is 24 x 24 = 576 ft²
 * less the 4 ft x 7 ft stair hole = 548 ft², the roof's plan 24 ft x 26 ft
 * (12 in. eaves) = 624 ft². Then a missing footing, a discontinuous wall, a
 * framing set carried twice, a changed load and moved geometry.
 */
import { beamSquareDepthMm } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { BEAMS_END_CUTS_FEATURE, buildSheetBaseScene, DEFAULT_SETTINGS, unitSystemOf, levelOf, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import house from "../../bim-script/examples/residential-gravity-transfer";
import { NO_FORCE, pathMemberGeometry, TRANSFER_CASES, forceSum, GRAVITY_TRANSFER_PLAN_GRAPHICS, GRAVITY_TRANSFER_SHEET_ID, gravityTransferOf, gravityTransferSets, gravityTransferSheetSpec, TRANSFER_KEYS, type GravityTransferRead } from "../src";

import { GRAVITY_TRANSFER_BLOCK_DEPENDENCY, gravityTransferReportSections } from "../src/gravity-transfer/transfer-sheet";
import { floorFrameAt, floorSupportOf } from "../src/wood-floor/floor-framing-from-model";
import { trussBeamSupport } from "../src/truss-fit";
import { skylightCommand, withSkylights } from "./fixtures/roof-skylight-pack";

installFirstPartyAddOns();

const FEATURES: string[] = [BEAMS_END_CUTS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const LB = 4.4482216152605;
const lb = (n: number) => n / LB;
const empty = (): ModelState => ({ modelId: "gravity-transfer", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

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
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:gravity-transfer" }));
  if (output.kind !== "edits") throw new Error(`script refused: ${JSON.stringify(output).slice(0, 400)}`);
  return { output, model: apply(model, output.batches) };
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const edit = (model: ModelState, cmd: Command) => apply(model, [cmd]);

let built: ModelState;
beforeAll(async () => {
  built = (await runOn(empty(), house)).model;
}, 60_000);

const transferOf = (m: ModelState): BimElement => gravityTransferSets(m.elements)[0]!;
const readOf = (m: ModelState): GravityTransferRead => gravityTransferOf(m.elements, transferOf(m), "imperial")!;
const elementBy = (m: ModelState, pred: (el: BimElement) => boolean) => Object.values(m.elements).find(pred)!;

const IN = 25.4;
const { ft, in: inch } = units;
/**
 * A shed roof 16 ft x 13 ft on plan (eave edge y = -12 in., high edge 144 in.), 2x10 rafters at 16 in. on a low wall
 * (centreline y = 1.75 in.) and a high wall (142.25 in.), as roof-framing-model.test.ts frames it; 10 psf dead.
 * `hole`: a drawn 32 in. x 48 in. skylight hole, x 64-96 in., y 48-96 in.
 */
async function shed(hole: boolean): Promise<ModelState> {
  return (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.wall(ctx, { id: "wLo", level: "L1", from: { x: ft(0), y: inch(1.75) }, to: { x: ft(16), y: inch(1.75) }, thickness: inch(3.5), height: inch(96) });
    const dv = 9.25 * Math.sqrt(1 + 0.25 ** 2);
    const base = 96 + dv - 1.5 - 0.25 * 12;
    building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(144 - 1.75) }, to: { x: ft(16), y: inch(144 - 1.75) }, thickness: inch(3.5), height: inch(base + 0.25 * (144 - 3.5 + 12) - dv + 1.5) });
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], form: "shed", slopeRise: 0.25, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base),
      ...(hole ? { holes: [[{ x: inch(64), y: inch(48) }, { x: inch(96), y: inch(48) }, { x: inch(96), y: inch(96) }, { x: inch(64), y: inch(96) }]] } : {}) });
    structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x10", spacing: inch(16), supports: ["wLo-1", "wHi-1"], headerPlies: 2, trimmerPlies: 2, id: "RFF" });
    structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"], roofLoads: { dead: { psf: 10, source: "test: stated dead load" } } });
  })).model;
}

/** The hip roof roof-framing-model.test.ts frames: 30 ft x 20 ft, 6 in 12, 2x6 rafters at 24 in. on four walls; 10 psf dead. */
async function hip(hole: boolean): Promise<ModelState> {
  return (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const w = (id: string, a: [number, number], b: [number, number]) => building.wall(ctx, { id, level: "L1", from: { x: inch(a[0]), y: inch(a[1]) }, to: { x: inch(b[0]), y: inch(b[1]) }, thickness: inch(5.5), height: inch(96) });
    w("wS", [0, 2.75], [360, 2.75]); w("wN", [0, 237.25], [360, 237.25]); w("wW", [2.75, 0], [2.75, 240]); w("wE", [357.25, 0], [357.25, 240]);
    building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }, { x: ft(30), y: ft(20) }, { x: ft(0), y: ft(20) }], form: "hip", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(96 + 5.5 * Math.sqrt(1.25) - 1.5),
      ...(hole ? { holes: [[{ x: inch(160), y: inch(40) }, { x: inch(192), y: inch(40) }, { x: inch(192), y: inch(88) }, { x: inch(160), y: inch(88) }]] } : {}) });
    structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x6", spacing: inch(24), supports: ["wS-1", "wN-1", "wW-1", "wE-1"], hipSize: "2x8", ridge: { kind: "board", size: "2x8" }, headerPlies: 2, trimmerPlies: 2, id: "RFF" });
    structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"], roofLoads: { dead: { psf: 10, source: "test: stated dead load" } } });
  })).model;
}

describe("gravity load transfer from the model", () => {
  it("carries every stated load of the house to its footings: totals worked by hand", () => {
    const r = readOf(built);
    const eq = r.result.equilibrium;
    // The example ends on its revised floor dead load, 12 psf: floor 548 ft² x 12 psf + roof 624 ft² x 15 psf =
    // 6,576 + 9,360 = 15,936 lb dead; floor live 548 x 40 = 21,920 lb; roof live 624 x 20 = 12,480 lb; snow 624 x 25 = 15,600 lb.
    expect(lb(eq.applied.dead)).toBeCloseTo(15_936, -1);
    expect(lb(eq.applied.floor_live)).toBeCloseTo(21_920, -1);
    expect(lb(eq.applied.roof_live)).toBeCloseTo(12_480, -1);
    expect(lb(eq.applied.snow)).toBeCloseTo(15_600, -1);
    for (const c of ["dead", "floor_live", "roof_live", "snow"] as const) {
      expect(Math.abs(lb(eq.residual[c]))).toBeLessThan(0.01);
      expect(lb(eq.atFoundations[c])).toBeCloseTo(lb(eq.applied[c]), 2);
    }
    expect(r.result.missing).toEqual([]);
    expect(r.complete).toBe(true);
    // The footings' reactions add up to the applied load, case by case.
    const sum = r.result.foundations.reduce((s, f) => s + forceSum(f.load), 0);
    expect(lb(sum)).toBeCloseTo(15_936 + 21_920 + 12_480 + 15_600, -1);
  });

  it("does not send the local ridge beam's load to an unrelated model beam with the same id", async () => {
    const level = elementBy(built, (el) => el.kind === "level").id;
    const remote = (await run(built, (ctx) => {
      building.beam(ctx, { id: "RB1", level, from: { x: ft(-100), y: ft(0) }, to: { x: ft(-100), y: ft(12) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", baseOffset: ft(8) });
    })).model;
    const before = readOf(built);
    const after = readOf(remote);
    expect(after.result.handoffs).toEqual(before.result.handoffs);
    expect(after.result.posts.map((p) => p.load.roof_live)).toEqual(before.result.posts.map((p) => p.load.roof_live));
  });

  it("the roof's ridge beam: posts at the gables equal by symmetry, the middle post near twice an end, all by hand within the rafters' spacing", () => {
    const r = readOf(built);
    const post = (k: string) => r.result.posts.find((p) => p.label === k)!;
    const [p1, p2, p3] = ["RB1-post-1", "RB1-post-2", "RB1-post-3"].map((k) => lb(post(k).load.roof_live));
    // Each side's rafters carry plan from the eave edge (y = -12 in.) to the ridge (144 in.): 156 in., centroid at 66 in.,
    // bearing on the wall's centreline at 2.75 in.: the ridge takes (66 - 2.75) / (144 - 2.75) = 0.4478 of 13 ft per foot,
    // both sides 11.64 ft² per foot of ridge, 24 ft: 279.4 ft², x 20 psf = 5,589 lb.
    expect(p1! + p2! + p3!).toBeGreaterThan(5_589 * 0.97);
    expect(p1! + p2! + p3!).toBeLessThan(5_589 * 1.03);
    expect(p1!).toBeCloseTo(p3!, 0);
    // A 12 ft piece each side of the middle post, the posts at the ends 2.75 in. in: the middle post takes 2 x 0.4903 of a piece.
    expect(p2! / (p1! + p2! + p3!)).toBeGreaterThan(0.45);
    expect(p2! / (p1! + p2! + p3!)).toBeLessThan(0.52);
    // The middle ridge post stands on the girder over its own post: its load goes straight down to the pad footing.
    expect(r.edges.some((e) => e.from === post("RB1-post-2").id && e.via === "through_floor")).toBe(true);
    const pad = r.result.foundations.find((f) => f.from.includes(r.result.posts.find((p) => p.label === "G1-post-2")!.id))!;
    expect(lb(pad.load.roof_live)).toBeCloseTo(p2!, 0);
  });

  it("the door's header carries the joists over it to the jambs, and the window's header the rafters over it", () => {
    const r = readOf(built);
    const headers = r.result.walls.flatMap((w) => w.headers);
    expect(headers).toHaveLength(2);
    for (const h of headers) {
      const inside = h.pointLoads.reduce((s, p) => s + forceSum(p.load), 0);
      expect(forceSum(h.reactions[0]) + forceSum(h.reactions[1])).toBeCloseTo(inside, 3);
      // By the lever rule, from each load's distance from the first jamb.
      const atJamb2 = h.pointLoads.reduce((s, p) => s + (forceSum(p.load) * p.station) / h.spanMm, 0);
      expect(forceSum(h.reactions[1])).toBeCloseTo(atJamb2, 3);
    }
    // The door is 36 in.: over it, two or three joist reactions at 16 in. and two or three rafter reactions at 16 in.
    // coming down through the upper wall.
    const door = headers.find((h) => Math.abs(h.spanMm - 36 * 25.4) < 1)!;
    expect(door.pointLoads.filter((p) => p.via === "bearing" || p.via === "hung").length).toBeGreaterThanOrEqual(2);
    expect(door.pointLoads.filter((p) => p.via === "through_floor").length).toBeGreaterThanOrEqual(2);
    expect(door.pointLoads.length).toBeLessThanOrEqual(6);
  });

  it("the ridge posts at the gables put point loads on the lower gable walls: warnings with a post proposed, nothing added", () => {
    const r = readOf(built);
    const conc = r.findings.filter((f) => f.code === "concentrated-on-wall");
    expect(conc).toHaveLength(2);
    // Two under the ridge posts, and two under the upper window's jambs, whose loads the wall above brings down at a point.
    const posts = r.result.proposals.filter((p) => p.kind === "post");
    expect(posts).toHaveLength(4);
    expect(posts.filter((p) => p.reason.startsWith("a concentrated load carried down from wall"))).toHaveLength(2);
    // Nothing was added to the model for them: the only posts are the framing's own.
    expect(r.result.posts).toHaveLength(6);
  });

  it("bearing is geometric until reviewed, verified while the review is current, and stale once a load or the geometry changes", async () => {
    // The example records a SAMPLE review then changes the floor dead load: stale on loads.
    let r = readOf(built);
    expect(r.review.state).toBe("stale");
    expect(r.review.changed).toEqual(["loads"]);
    expect(r.edges.every((e) => e.basis === "geometric")).toBe(true);
    expect(r.findings.some((f) => f.code === "review-stale")).toBe(true);
    // Review again: the foundations verified.
    const id = transferOf(built).id;
    const reviewed = (await run(built, (ctx) => {
      const now = structural.gravityTransferOf(ctx, id);
      structural.reviewGravityTransfer(ctx, id, { by: "Test Engineer", date: "2026-12-23", source: "test package", verified: now.foundations.map((f) => f.id) });
    })).model;
    r = readOf(reviewed);
    expect(r.review.state).toBe("current");
    const verified = r.edges.filter((e) => e.basis === "verified");
    expect(verified.length).toBeGreaterThan(0);
    expect(verified.every((e) => e.toKind === "foundation")).toBe(true);
    // A change that leaves the path as it is leaves the review current.
    const lower = elementBy(reviewed, (l) => l.kind === "level" && l.name === "GT Level 1").id;
    const n1 = Object.values(reviewed.elements).find((el) => el.kind === "wall" && levelOf(reviewed.elements, el)?.id === lower && Math.abs(el.start.y - el.end.y) < 1 && r.result.walls.some((w) => w.id === el.id && forceSum(w.received) > 0))!;
    const t = transferOf(reviewed);
    const same = (t.kind === "component" ? t.values?.[TRANSFER_KEYS.framing] : undefined) as string;
    expect(readOf(edit(reviewed, { type: "set_element_values", elementIds: [transferOf(reviewed).id], values: { [TRANSFER_KEYS.framing]: same } } as Command)).review.state).toBe("current");
    // Move a lower bearing wall 6 in.: stale on geometry.
    const opened = (await run(reviewed, (ctx) => {
      ctx.edit({ type: "move_elements", ids: [n1.id], delta: { x: 0, y: -6 * 25.4 } } as Parameters<ScriptContext["edit"]>[0]);
    })).model;
    const after = readOf(opened);
    expect(after.review.state).toBe("stale");
    expect(after.review.changed).toContain("geometry");
  });

  it("a missing footing: the girder's middle post carries its load to nothing, reported as an error and counted", () => {
    const r0 = readOf(built);
    const g2 = r0.result.posts.find((p) => p.label === "G1-post-2")!;
    const pad = r0.result.foundations.find((f) => f.from.includes(g2.id))!;
    const m = edit(built, { type: "delete_elements", ids: [pad.id] } as Command);
    const r = readOf(m);
    expect(r.complete).toBe(false);
    expect(r.result.missing.map((x) => x.from)).toEqual([g2.id]);
    expect(r.findings.some((f) => f.code === "missing-support" && f.severity === "error")).toBe(true);
    expect(lb(forceSum(r.result.equilibrium.missing))).toBeCloseTo(lb(forceSum(pad.load)), 0);
    expect(Math.abs(lb(forceSum(r.result.equilibrium.residual)))).toBeLessThan(0.01);
    expect(r.result.proposals.some((p) => p.kind === "support" && p.in === g2.id)).toBe(true);
  });

  it("a sheet holding only the path's calculation redraws when the missing footing is added", async () => {
    const pad = readOf(built).result.foundations.find((f) => f.from.some((id) => id.includes("G1-post-2")))!;
    const block = { template: "Gravity load path schedule", subjectId: transferOf(built).id, calc: { template: GRAVITY_TRANSFER_SHEET_ID, options: {} } };
    const missing = apply(edit(built, { type: "delete_elements", ids: [pad.id] } as Command), [
      { type: "create_sheet", sheetId: "S1", number: "S-1", name: "LOADS", discipline: "structure" },
      { type: "add_field_block", itemId: "calc-1", sheetId: "S1", at: { x: 40, y: 24 }, textSize: 1.6, block } as unknown as Command,
    ]);
    const text = (m: ModelState) => JSON.stringify(buildSheetBaseScene(m, "S1", { projectName: "P" }).primitives);
    const drawn = text(missing);
    // The drawn sheet can't list a footing that wasn't there.
    const at = readOf(missing).result.missing[0]!.at;
    const { model } = await run(missing, (ctx) => {
      const l1 = ctx.model.levels().find((l) => l.name === "GT Level 1")!;
      building.footing(ctx, { level: l1.id, at: { x: units.mm(at.x), y: units.mm(at.y) }, width: inch(30), thickness: inch(12), mark: "P2" });
    });
    expect(readOf(model).complete).toBe(true);
    expect(text(model)).not.toBe(drawn);
  });

  // The girder's middle post stands at (8 ft, 6 ft), its base 1 in. below the top of a 119 in. column.
  const COLUMN_AT = { x: ft(8), y: ft(6) };
  /** A post over nothing on a printed sheet, then a native column put under it, moved off, and moved back. */
  const postOverNothing = async () => (await run(empty(), (ctx) => {
    building.level(ctx, { id: "L0", name: "Level 0", elevation: ft(-10) });
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
    building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - 2.75), y: ft(0) }, to: { x: inch(192 - 2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    building.floor(ctx, { id: "FL2", level: "L2", points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(0.75) });
    structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], id: "FF1",
      girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts: [ft(0), ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }] });
    structural.gravityTransfer(ctx, { id: "GT", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
  })).model;
  const withColumn = async (m: ModelState) => (await run(m, (ctx) => { building.column(ctx, { id: "C1", level: "L0", at: COLUMN_AT, width: inch(8), depth: inch(8), height: ft(10) } as never); })).model;
  const moved = (m: ModelState, dxMm: number) => edit(m, { type: "move_elements", ids: ["C1"], delta: { x: dxMm, y: 0 } } as Command);
  const handedTo = (m: ModelState) => readOf(m).result.handoffs.map((h) => h.id);

  const reviewedOn = async (model: ModelState, support: string) => (await run(model, (ctx) => {
    structural.reviewGravityTransfer(ctx, transferOf(model).id, { by: "Test fixture", date: "2026-12-23", source: "sample", verified: [support] });
  })).model;

  it("follows the girder post through a modeled beam or timber column before looking for a pad", async () => {
    const base = await postOverNothing();
    const beam = (await run(base, ctx => {
      building.level(ctx, { id: "base", name: "Beam seat", elevation: inch(-8) });
      building.beam(ctx, { id: "carry", level: "L1", from: { x: ft(4), y: ft(6) }, to: { x: ft(12), y: ft(6) }, width: inch(12), depth: inch(8) });
      // The strip overlaps only the outer two inches of the beam, beyond the axis tolerance.
      building.footing(ctx, { id: "strip", level: "base", at: { x: ft(8), y: inch(85) }, width: ft(10), depth: inch(18), thickness: inch(12) });
      building.footing(ctx, { id: "near", level: "base", at: COLUMN_AT, width: inch(24), thickness: inch(12) });
    })).model;
    const r = readOf(beam);
    expect(r.edges.some(e => e.from.includes("G1-post-2") && e.to === "carry")).toBe(true);
    expect(r.result.spans.find(s => s.id === "carry")?.supports).toEqual(Array(2).fill({ kind: "foundation", id: "strip" }));
    expect(r.result.equilibrium.residual).toEqual(NO_FORCE);

    // The lower wall carries the left end only. The strip still carries the right end.
    const oneWall = (await run(beam, ctx => {
      building.wall(ctx, { id: "under", level: "L0", from: { x: ft(4), y: ft(5) }, to: { x: ft(4), y: ft(7) }, thickness: inch(6), height: inch(112) });
    })).model;
    expect(readOf(oneWall).result.spans.find(s => s.id === "carry")?.supports).toEqual([
      { kind: "node", id: "under-1" }, { kind: "foundation", id: "strip" },
    ]);
    const midWall = (await run(beam, ctx => {
      building.wall(ctx, { id: "middle", level: "L0", from: { x: ft(8), y: ft(5) }, to: { x: ft(8), y: ft(7) }, thickness: inch(6), height: inch(112) });
    })).model;
    expect(readOf(midWall).edges.some(e => e.from.includes("G1-post-2") && e.to === "carry")).toBe(true);

    const column = (await run(base, ctx => {
      building.column(ctx, { id: "timber", level: "L0", at: COLUMN_AT, width: inch(8), depth: inch(8), height: ft(10), material: "wood" });
      building.footing(ctx, { id: "pad", level: "L0", at: COLUMN_AT, width: inch(24), thickness: inch(12) });
    })).model;
    expect(readOf(column).edges).toContainEqual(expect.objectContaining({ from: "timber", to: "pad" }));
  });

  it("a column can move under the same post and still invalidate its reviewed bearing", async () => {
    const reviewed = await reviewedOn(await withColumn(await postOverNothing()), "C1");
    expect(readOf(reviewed).edges.some((edge) => edge.to === "C1" && edge.basis === "verified")).toBe(true);
    const other = (await run(reviewed, (ctx) => {
      building.column(ctx, { id: "C2", level: "L0", at: { x: ft(40), y: ft(40) }, width: inch(8), depth: inch(8), height: ft(10) });
    })).model;
    expect(readOf(other).review.state).toBe("current");

    // The 8-inch column still carries the post, now 75 mm off centre.
    const shifted = moved(other, 75);
    expect(handedTo(shifted)).toEqual(["C1"]);
    const read = readOf(shifted);
    expect(read.review).toMatchObject({ state: "stale", changed: ["geometry"] });
    expect(read.edges.every((edge) => edge.basis === "geometric")).toBe(true);
    const sheet = gravityTransferSheetSpec(shifted, { subjectId: "GT" } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.sections?.find((s) => s.title === "Review")?.rows[0]?.[0]).toContain("STALE");
    expect(readOf(moved(shifted, -75)).review.state).toBe("current");
  });

  it("a shifted pad still receiving the same post needs a fresh review", async () => {
    const pad = readOf(built).result.foundations.find((f) => f.from.some((id) => id.includes("G1-post-2")))!;
    const reviewed = await reviewedOn(built, pad.id);
    expect(readOf(reviewed).review.state).toBe("current");
    const shifted = edit(reviewed, { type: "move_elements", ids: [pad.id], delta: { x: 75, y: 0 } } as Command);
    expect(readOf(shifted).review).toMatchObject({ state: "stale", changed: ["geometry"] });
  });

  it("a sheet holding only the path's calculation follows a native column put under a post, moved off it and moved back", async () => {
    const block = { template: "Gravity load path schedule", subjectId: "GT", calc: { template: GRAVITY_TRANSFER_SHEET_ID, options: {} } };
    const bare = apply(await postOverNothing(), [
      { type: "create_sheet", sheetId: "S1", number: "S-1", name: "LOADS", discipline: "structure" },
      { type: "add_field_block", itemId: "calc-1", sheetId: "S1", at: { x: 40, y: 24 }, textSize: 1.6, block } as unknown as Command,
    ]);
    const drawn = (m: ModelState) => JSON.stringify(buildSheetBaseScene(m, "S1", { projectName: "P" }).primitives);
    // A copy shares no element with the drawn models, so nothing kept from them can be used for it.
    const fresh = (m: ModelState) => drawn({ ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, e]) => [id, { ...e }])) } as ModelState);
    const missing = drawn(bare);
    expect(handedTo(bare)).toEqual([]);
    const under = await withColumn(bare);
    expect(handedTo(under)).toEqual(["C1"]);
    expect(drawn(under)).not.toBe(missing);
    expect(drawn(under)).toBe(fresh(under));
    // 3 ft away: past the bearing tolerance, so the post stands on nothing again.
    const off = moved(under, 914);
    expect(handedTo(off)).toEqual([]);
    expect(drawn(off)).toBe(fresh(off));
    // Back again: the path found nothing there, so it lists no column to watch.
    const back = moved(off, -914);
    expect(handedTo(back)).toEqual(["C1"]);
    expect(drawn(back)).toBe(fresh(back));
  });

  it("keeps girder seats and missing ends distinct from beams named post or none", async () => {
    const base = await postOverNothing();
    const model = async (id: string, listed: boolean) => (await run(base, (ctx) => {
      building.beam(ctx, { id, level: "L1", from: { x: ft(1), y: inch(1.75) }, to: { x: ft(15), y: inch(1.75) }, width: inch(3.5), depth: inch(11.25), startOffset: inch(110), endOffset: inch(110) });
      structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1", ...(listed ? [id] : [])], id: "FF1",
        girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts: [ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }] });
    })).model;
    for (const id of ["post", "none"]) {
      const unsupported = readOf(await model(id, false));
      expect(unsupported.result.handoffs).toEqual([]);
      expect(unsupported.edges.some((e) => /G1-p[0-9]+-1$/.test(e.from) && e.toKind === "missing")).toBe(true);
      const carried = readOf(await model(id, true));
      const reactions = carried.edges.filter((e) => /G1-p[0-9]+-1$/.test(e.from));
      expect(reactions).toEqual(expect.arrayContaining([
        expect.objectContaining({ to: id, via: "bearing" }),
        expect.objectContaining({ to: expect.stringContaining("G1-post-1"), via: "post" }),
      ]));
    }
  });

  it("a girder's end on a wall bears on it, though the framing gives no seat length", async () => {
    const m = (await run(await postOverNothing(), (ctx) => {
      building.wall(ctx, { id: "S", level: "L1", from: { x: ft(1), y: inch(2.75) }, to: { x: ft(15), y: inch(2.75) }, thickness: inch(5.5), height: inch(110) });
      structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1", "S-1"], id: "FF1",
        girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts: [ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }] });
    })).model;
    const onWall = readOf(m).edges.filter((e) => e.to === "S-1");
    expect(onWall.length).toBeGreaterThan(0);
    expect(onWall.map((e) => e.via)).toEqual(onWall.map(() => "bearing"));
  });

  it("a lower bearing wall with no footing under it is a discontinuous wall", () => {
    const r0 = readOf(built);
    // The north lower wall's strip: the foundation reached from the most walls' loads on the north side.
    const north = r0.result.foundations.filter((f) => f.from.some((id) => built.elements[id]?.kind === "wall")).sort((a, b) => forceSum(b.load) - forceSum(a.load));
    const strip = north[0]!;
    const m = edit(built, { type: "delete_elements", ids: [strip.id] } as Command);
    const r = readOf(m);
    expect(r.findings.some((f) => f.code === "discontinuous-wall" && f.severity === "error")).toBe(true);
    expect(lb(forceSum(r.result.equilibrium.missing))).toBeGreaterThan(1000);
    expect(Math.abs(lb(forceSum(r.result.equilibrium.residual)))).toBeLessThan(0.01);
  });

  it("a framing set carried by two transfers is a duplicate load: refused by the kit, reported by the reader", async () => {
    const r0 = readOf(built);
    const floorSet = r0.framing.find((f) => f.kind === "floor")!.id;
    await expect(run(built, (ctx) => { structural.gravityTransfer(ctx, { framing: [floorSet], floorLoads: { dead: { psf: 10, source: "test dead load" } } }); })).rejects.toThrow(/already carried by gravity transfer/);
    // Stored anyway (an older client, a merge): both transfers say so.
    const t = transferOf(built);
    const copy = edit(built, { type: "create_element", elementId: "gt-copy", levelId: t.kind === "component" && t.placement?.kind === "point" ? t.placement.levelId : "", kind: "component", category: "gravity_transfer", classId: "struct.gravity_transfer", placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: { [TRANSFER_KEYS.framing]: JSON.stringify([floorSet]), [TRANSFER_KEYS.floorLoads]: JSON.stringify({ dead: { psf: 10, source: "test dead load" } }) } } as Command);
    for (const el of gravityTransferSets(copy.elements)) {
      const r = gravityTransferOf(copy.elements, el, "imperial")!;
      expect(r.findings.some((f) => f.code === "duplicate-load" && f.severity === "error")).toBe(true);
      expect(r.complete).toBe(false);
    }
    // Listed twice in one set: counted once.
    const twice = edit(built, { type: "set_element_values", elementIds: [t.id], values: { [TRANSFER_KEYS.framing]: JSON.stringify([floorSet, floorSet, r0.framing.find((f) => f.kind === "roof")!.id]) } } as Command);
    const r2 = readOf(twice);
    expect(r2.findings.some((f) => f.code === "listed-twice")).toBe(true);
    expect(lb(r2.result.equilibrium.applied.floor_live)).toBeCloseTo(21_920, -1);
  });

  it("no load is invented: a load left out is carried as nothing and said so; none stated is an error", async () => {
    const t = transferOf(built);
    const m = edit(built, { type: "set_element_values", elementIds: [t.id], values: { [TRANSFER_KEYS.floorLoads]: JSON.stringify({ dead: { psf: 10, source: "test dead load" } }), [TRANSFER_KEYS.roofLoads]: null } } as Command);
    const r = readOf(m);
    expect(lb(r.result.equilibrium.applied.floor_live)).toBe(0);
    expect(lb(r.result.equilibrium.applied.snow)).toBe(0);
    expect(r.findings.find((f) => f.code === "load-unset")?.message).toMatch(/floor live/);
    expect(r.findings.some((f) => f.code === "no-loads" && /roof/.test(f.message))).toBe(true);
  });

  it("draws reactions and the path on each storey's plan, and schedules them in the model's units", () => {
    const t = transferOf(built);
    const levels = Object.values(built.elements).filter((el) => el.kind === "level");
    for (const unitSystem of ["imperial", "metric"] as const) {
      const texts = levels.flatMap((l) => GRAVITY_TRANSFER_PLAN_GRAPHICS.planGraphics(t, { elements: built.elements, unitSystem, scale: 48, levelId: l.id, detail: "medium" } as never)).flatMap((g) => (g?.form === "text" ? [g.text] : []));
      expect(texts.some((s) => s.startsWith("R "))).toBe(true);
      if (unitSystem === "metric") expect(texts.join(" ")).not.toMatch(/\blb\b|kip|plf|\bft\b|'|"/);
      else expect(texts.join(" ")).toMatch(/lb|kip/);
    }
    const metric = { ...built, settings: { ...built.settings, unitSystem: "metric" } } as ModelState;
    const sheet = gravityTransferSheetSpec(metric, { subjectId: t.id } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    const sections = sheet.sections ?? [];
    const text = sections.flatMap((s) => [s.title, ...s.headers, ...s.rows.flat()]).join(" | ");
    expect(text).not.toMatch(/\blb\b|kip|plf|psf| ft\b|\d"|\d'/);
    expect(text).toMatch(/kPa/);
    expect(text).toMatch(/kN|N\b/);
    // A blank heading is dropped when the table is drawn, which once put each total under the next load's name.
    expect(sections.filter((s) => s.headers.some((h) => !h.trim())).map((s) => s.title)).toEqual([]);
    expect(sections.map((s) => s.title)).toEqual(expect.arrayContaining(["Stated loads (horizontal projection)", "Foundation reactions", "Equilibrium (applied = foundations + other analyses + no support)"]));
  });

  it("preserves what a person drew: reading and reviewing the path changes no other element", async () => {
    const before = Object.keys(built.elements).sort();
    const id = transferOf(built).id;
    const out = await run(built, (ctx) => {
      structural.gravityTransferOf(ctx, id);
      structural.reviewGravityTransfer(ctx, id, { by: "Test Engineer", date: "2026-12-23", source: "test package", verified: [] });
    });
    const commands = out.output.kind === "edits" ? out.output.batches.flatMap((b) => ("commands" in b ? (b.commands as readonly Command[]) : [b as Command])) : [];
    const touched = commands.flatMap((c) => ("elementIds" in c ? (c as { elementIds: string[] }).elementIds : ["elementId" in c ? String((c as { elementId: string }).elementId) : c.type]));
    expect([...new Set(touched)]).toEqual([id]);
    expect(Object.keys(out.model.elements).sort()).toEqual(before);
  });

  it("an upper bearing wall offset from the wall below stands on the joists' overhang: reported, and still in equilibrium", async () => {
    const r0 = readOf(built);
    const lower = elementBy(built, (l) => l.kind === "level" && l.name === "GT Level 1").id;
    const south = r0.result.foundations.find((f) => f.label === "F1")!;
    const s1 = Object.values(built.elements).find((el) => el.kind === "wall" && levelOf(built.elements, el)?.id === lower && Math.abs(el.start.y - el.end.y) < 1 && r0.result.foundations.find((f) => f.id === south.id)!.from.includes(el.id))!;
    // The lower south wall and its footing 4 ft in: the upper south wall now stands 4 ft out on the joists.
    const m = edit(built, { type: "move_elements", ids: [s1.id, south.id], delta: { x: 0, y: 4 * 304.8 } } as Command);
    const r = readOf(m);
    expect(r.findings.some((f) => f.code === "wall-on-span")).toBe(true);
    for (const c of ["dead", "floor_live", "roof_live", "snow"] as const) expect(Math.abs(lb(r.result.equilibrium.residual[c]))).toBeLessThan(0.01);
    // Its load reaches the joists as point loads past their bearing: the joists lever it onto the lower wall.
    const joist = r.result.spans.find((x) => x.role === "joist" && x.pointLoads.some((p) => p.via === "through_floor" || p.via === "deck_spread"));
    expect(joist).toBeDefined();
  });

  it("the model checks: the path's errors, its warnings, and a duct through a post on the path", async () => {
    type Found = { readonly rule?: string; readonly severity: string; readonly message: string };
    const found = async (mm: ModelState, rule: string) => {
      const out = await run(mm, (ctx) => ctx.report("f", checks.clashes(ctx, { onlyRules: [rule] })));
      return (out.output.report?.find((x) => x.label === "f")?.value ?? []) as readonly Found[];
    };
    expect(await found(built, "struct.gravity_transfer_path")).toEqual([]);
    const warnings = await found(built, "struct.gravity_transfer_review");
    expect(warnings.filter((w) => /concentrated load on wall/.test(w.message))).toHaveLength(2);
    expect(warnings.some((w) => /review .*is stale/.test(w.message))).toBe(true);
    const r0 = readOf(built);
    const pad = r0.result.foundations.find((f) => f.label === "P1")!;
    const errors = await found(edit(built, { type: "delete_elements", ids: [pad.id] } as Command), "struct.gravity_transfer_path");
    expect(errors.some((e) => e.severity === "error" && /to no support/.test(e.message))).toBe(true);
    // A 6 in. duct along the house's middle at 4 ft, through the girder's middle post.
    const { ft, in: inch } = units;
    const lower = elementBy(built, (l) => l.kind === "level" && l.name === "GT Level 1").id;
    const X0 = 1100 * 12;
    const Y0 = -420 * 12;
    const ducted = (await run(built, (ctx) => {
      routes.along(ctx, { id: "duct", level: lower, domain: "duct", size: routes.round(inch(6)), height: ft(4), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: inch(X0 + 100), y: inch(Y0 + 144) }, { x: inch(X0 + 190), y: inch(Y0 + 144) }] });
    })).model;
    const clash = await found(ducted, "struct.gravity_transfer_coordination");
    expect(clash.some((c) => /passes through post G1-post-2 on the load path/.test(c.message))).toBe(true);
    expect(await found(built, "struct.gravity_transfer_coordination")).toEqual([]);
  });

  it("places the set on the lowest storey its framing bears on, whatever else the model holds", () => {
    expect(levelOf(built.elements, transferOf(built))?.name).toBe("GT Level 1");
  });

  it("takes a roof's skylight out of its tributary area, drawn or hosted: net area and wall reactions by hand", async () => {
    // Plan 16 ft x 13 ft = 208 ft², less the 32 x 48 in. = 10.667 ft² skylight: 197.333 ft² x 10 psf = 1,973.3 lb.
    // Without it, the uniform load's centroid (y = 66 in.) puts (66 - 1.75) / 140.5 = 0.45730 of 2,080 lb on the high wall:
    // 951.17 lb, and 1,128.83 lb on the low. The skylight's 106.67 lb centres at y = 72 in., half way between the walls'
    // centrelines, so each loses 53.33 lb: 897.84 lb high, 1,075.50 lb low. Statics hold whatever the headers, trimmers
    // and tail rafters do between them.
    const wallLoads = (r: GravityTransferRead) => Object.fromEntries(r.result.walls.map((w) => [w.id, Math.round(lb(w.received.dead) * 10) / 10]));
    const solid = readOf(await shed(false));
    expect(lb(solid.result.equilibrium.applied.dead)).toBeCloseTo(2_080, 1);
    expect(wallLoads(solid)).toEqual({ "wHi-1": expect.closeTo(951.2, 0), "wLo-1": expect.closeTo(1_128.8, 0) });
    const drawn = readOf(await shed(true));
    expect(lb(drawn.result.equilibrium.applied.dead)).toBeCloseTo(1_973.33, 1);
    expect(wallLoads(drawn)).toEqual({ "wHi-1": expect.closeTo(897.8, 0), "wLo-1": expect.closeTo(1_075.5, 0) });
    expect(Math.abs(lb(drawn.result.equilibrium.residual.dead))).toBeLessThan(0.01);
    // The skylight's headers carry the tail rafters to the trimmers: some load reaches the walls through them.
    expect(drawn.result.spans.some((sp) => sp.role === "header" && sp.pointLoads.length > 0)).toBe(true);
    // The same skylight from an add-on that hosts it in the roof: the same numbers, and the review goes stale on the geometry.
    const plain = await shed(false);
    const reviewed = (await run(plain, (ctx) => structural.reviewGravityTransfer(ctx, "GT", { by: "Test Engineer", date: "2026-12-23", source: "test package", verified: ["wLo-1", "wHi-1"] }))).model;
    withSkylights(() => {
      expect(readOf(reviewed).review.state).toBe("current");
      const hosted = apply(reviewed, [skylightCommand("SK1", "RF", "L1", { x: 80 * IN, y: 72 * IN }, 32 * IN, 48 * IN) as unknown as Command]);
      const r = readOf(hosted);
      expect(lb(r.result.equilibrium.applied.dead)).toBeCloseTo(1_973.33, 1);
      expect(wallLoads(r)).toEqual(wallLoads(drawn));
      expect(r.review.state).toBe("stale");
      expect(r.review.changed).toContain("geometry");
      // A second skylight over the first: no net area can be found, so the roof is refused, not guessed.
      const twice = readOf(apply(hosted, [skylightCommand("SK2", "RF", "L1", { x: 84 * IN, y: 72 * IN }, 32 * IN, 48 * IN) as unknown as Command]));
      expect(twice.findings.find((f) => f.code === "roof-openings")?.message).toMatch(/^Roof RF's openings can't give a net area \(holes 1 and 2 overlap.*so roof framing RFF carries no load here/);
      expect(twice.complete).toBe(false);
      expect(lb(twice.result.equilibrium.applied.dead)).toBe(0);
    });
  });

  it("gives each plane of a hip roof its own area and no more: total and walls by hand, with a skylight and without", async () => {
    // 30 ft x 20 ft on plan, 10 psf: 600 ft2, 6,000 lb. The long planes are trapezoids of (30 + 10) / 2 x 10 = 200 ft2 each,
    // the ends triangles of 20 x 10 / 2 = 100 ft2. Counted past the hips, the jacks once made far more of it.
    const all = readOf(await hip(false));
    expect(lb(all.result.equilibrium.applied.dead)).toBeCloseTo(6_000, 0);
    expect(Math.abs(lb(all.result.equilibrium.residual.dead))).toBeLessThan(0.01);
    const planes = new Map<string, number>();
    for (const n of all.nodes) if (n.kind === "span" && lb(n.ownLoad.dead) > 0) { const f = /-(f\d+)/.exec(n.label)?.[1] ?? n.label; planes.set(f, (planes.get(f) ?? 0) + lb(n.ownLoad.dead)); }
    expect([...planes.values()].sort((x, y) => x - y)).toEqual([1_000, 1_000, 2_000, 2_000].map((x) => expect.closeTo(x, 0)));
    // The end walls match. The long ones don't quite: the end jacks are laid out from the south, not from the middle.
    const wall = (r: GravityTransferRead, id: string) => lb(r.result.walls.find((w) => w.id === id)?.received.dead ?? 0);
    // All four hip feet sit equally on intersecting walls at the drawing's
    // precision. The two long walls are listed first at those corners.
    const hips = all.nodes.flatMap((n) => n.kind === "span" && /^H[1-4]$/.test(n.label) ? [n.supports[0]] : []);
    expect(hips.map((support) => support.kind === "node" ? support.id : null).sort()).toEqual(["wN-1", "wN-1", "wS-1", "wS-1"]);
    expect(wall(all, "wW-1")).toBeCloseTo(wall(all, "wE-1"), 0);
    expect(["wS-1", "wN-1", "wW-1", "wE-1"].reduce((sum, id) => sum + wall(all, id), 0)).toBeCloseTo(6_000, 0);
    // Less a 32 in. x 48 in. skylight in the south plane, 10.667 ft2: 5,893.3 lb.
    const cut = readOf(await hip(true));
    expect(lb(cut.result.equilibrium.applied.dead)).toBeCloseTo(5_893.33, 0);
    expect(Math.abs(lb(cut.result.equilibrium.residual.dead))).toBeLessThan(0.01);
  });

  it("shares a point load over deck between the members either side, and never across an opening: from a script and from the saved model", async () => {
    // A floor 16 ft x 12 ft, 2x10 joists at 16 in. and an opening from (60, 48) to (120, 96) in. with doubled trimmers and headers.
    const bay = await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(9) });
      const walls = [0, 12].map((y, i) => building.wall(ctx, { id: `w${i}`, level: "L1", from: { x: ft(0), y: ft(y) }, to: { x: ft(16), y: ft(y) }, thickness: inch(5.5), height: inch(98) }));
      building.floor(ctx, { id: "FL", level: "L2", thickness: inch(0.75), points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }],
        holes: [[{ x: inch(60), y: inch(48) }, { x: inch(120), y: inch(48) }, { x: inch(120), y: inch(96) }, { x: inch(60), y: inch(96) }]] });
      structural.frameFloor(ctx, { id: "FF", floor: "FL", joistSize: "2x10", spacing: inch(16), direction: 90, supports: walls, headerPlies: 2, trimmerPlies: 2 });
    });
    const load = async (x: number, y: number) => {
      let told: ReturnType<typeof structural.gravityTransferOf> | undefined;
      const { model } = await run(bay.model, (ctx) => {
        structural.gravityTransfer(ctx, { id: "GT", framing: ["FF"], floorLoads: { dead: { psf: 10, source: "test: stated dead load" } }, addedLoads: [{ id: "unit", on: "FF", case: "dead", lb: 480, point: { x: inch(x), y: inch(y) }, source: "test: stated unit" }] });
        told = structural.gravityTransferOf(ctx, "GT");
      });
      return { read: readOf(model), told: told! };
    };
    // The floor's own: 16 x 12 = 192 ft² less the opening's 5 x 4 = 20 ft², at 10 psf.
    const own = 1_720;
    const applied = (r: GravityTransferRead) => lb(r.result.equilibrium.applied.dead);
    const added = (r: GravityTransferRead) => r.findings.filter((f) => f.code === "added-load");
    // In the middle of the opening, 24 in. and more from what frames it: on nothing.
    const over = await load(90, 72);
    expect(applied(over.read)).toBeCloseTo(own, 0);
    expect(added(over.read)).toEqual([expect.objectContaining({ severity: "error", message: expect.stringMatching(/is on no member of .*, nor on deck between two: it is not carried/) })]);
    expect(over.read.complete).toBe(false);
    // The script is told the same before anything is saved.
    expect(over.told).toMatchObject({ complete: false, findings: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/not carried/) })]) });
    // On the doubled trimmer beside it, and on deck between two joists at the far end: carried, all of it.
    for (const [x, y] of [[59.25, 72], [24, 72], [168, 72]] as const) {
      const { read } = await load(x, y);
      expect(added(read)).toEqual([]);
      expect(applied(read)).toBeCloseTo(own + 480, 0);
    }
  });

  it("hands a post to a steel beam only on the beam's top: by its section's width, its height at the post, and its slope", async () => {
    // A 16 ft x 12 ft floor on two walls, girder G1 (3-2x10 at y = 6 ft) on three 4x4 posts whose bases are at Level 1
    // (z = 0). Under the middle post (8 ft, 6 ft), a W-shape stand-in: a 4 in. x 8 in. beam along x, its top at z = 0.
    const floorOn = async (beam: Record<string, unknown>) => (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
      building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
      building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - 2.75), y: ft(0) }, to: { x: inch(192 - 2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
      building.floor(ctx, { id: "FL2", level: "L2", points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(0.75) });
      building.beam(ctx, { id: "SB1", material: "struct.steel_a992", level: "L1", from: { x: ft(4), y: ft(6) }, to: { x: ft(12), y: ft(6) }, width: inch(4), depth: inch(8), startOffset: units.mm(0), endOffset: units.mm(0), ...beam });
      structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], id: "FF1",
        girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts: [ft(0), ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }] });
      structural.gravityTransfer(ctx, { id: "GT", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
    })).model;
    const middle = (m: ModelState) => {
      const r = readOf(m);
      const post = r.result.posts.find((p) => p.label === "G1-post-2")!;
      return { to: r.edges.filter((e) => e.from === post.id).map((e) => e.to), missing: r.result.missing.filter((x) => x.from === post.id).map((x) => x.why), handedOff: r.result.handoffs.map((h) => h.id) };
    };
    // Level, centred under the post: handed off to SB1.
    expect(middle(await floorOn({}))).toEqual({ to: ["SB1"], missing: [], handedOff: ["SB1"] });
    // A 45 degree cut removes the corner below the post. Reversing the cut
    // instead adds a bearing beyond the beam axis endpoint.
    const skew = (endCutDeg: number, x: number) => floorOn({
      from: { x: ft(4), y: inch(68) }, to: { x: inch(x), y: inch(68) }, width: inch(12), endCutDeg,
    });
    const clipped = await skew(45, 97);
    const floor = floorSupportOf(clipped.elements, "SB1", floorFrameAt(0), 0, 200, undefined);
    const truss = trussBeamSupport(clipped.elements, "SB1");
    if ("error" in floor || "error" in truss) throw new Error("Missing SB1");
    expect(floor.footprint).toEqual(truss.footprint);
    expect(truss.footprint[1]!.x / 25.4).toBeCloseTo(91, 2);
    expect(truss.footprint[2]!.x / 25.4).toBeCloseTo(103, 2);
    expect(middle(clipped).handedOff).toEqual([]);
    expect(middle(await skew(-45, 94)).handedOff).toEqual(["SB1"]);
    // 6 in. off the post's centre: past the 4 in. beam's top (2 in. each side, plus 1 in. slack), so on nothing.
    const off = middle(await floorOn({ from: { x: ft(4), y: inch(78) }, to: { x: ft(12), y: inch(78) } }));
    expect(off.handedOff).toEqual([]);
    expect(off.missing).toEqual(["nothing is under it"]);
    // Sloped, its top 0 at the post (start 400 mm below, end 400 mm above): it bears there.
    expect(middle(await floorOn({ startOffset: units.mm(-400), endOffset: units.mm(400) })).to).toEqual(["SB1"]);
    // Sloped the other way from a level start: its top is 200 mm above the post's base there, through the post, not under it.
    expect(middle(await floorOn({ startOffset: units.mm(0), endOffset: units.mm(400) })).handedOff).toEqual([]);
    const level = await floorOn({});
    const reviewed = await reviewedOn(level, "SB1");
    expect(readOf(reviewed).review.state).toBe("current");
    const cut = edit(reviewed, { type: "set_beam_end_cuts", elementIds: ["SB1"], endCutDeg: 45 });
    expect(readOf(cut).review).toMatchObject({ state: "stale", changed: ["geometry"] });
    const shifted = edit(reviewed, { type: "move_elements", ids: ["SB1"], delta: { x: 0, y: 25 } } as Command);
    expect(middle(shifted).handedOff).toEqual(["SB1"]);
    expect(readOf(shifted).review).toMatchObject({ state: "stale", changed: ["geometry"] });
    // Rolled: its top is not level across, so what bears on it is refused, with the reason.
    const sb1 = level.elements.SB1!;
    if (sb1.kind !== "beam" || sb1.placement?.kind !== "line") throw new Error("SB1 is not a line beam");
    const rolled = middle({ ...level, elements: { ...level.elements, SB1: { ...sb1, placement: { ...sb1.placement, rollDeg: 15 } } } });
    expect(rolled.handedOff).toEqual([]);
    expect(rolled.missing).toEqual(["beam SB1 is rolled 15°, so its top is not level across: what bears on it is not checked here"]);
  });

  // A plain rectangular beam under one side of a 16 x 10 ft floor. The joists
  // run north to the far wall. All of the supports below the beam are inferred.
  const floorBeam = async (support: (ctx: ScriptContext) => void) => (await run(empty(), ctx => {
    building.level(ctx, { id: "L1", name: "First", elevation: ft(0) });
    building.level(ctx, { id: "L2", name: "Second", elevation: inch(120) });
    building.floor(ctx, { id: "FL", level: "L2", thickness: inch(0.75), points: [
      { x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(10) }, { x: ft(0), y: ft(10) },
    ] });
    building.beam(ctx, { id: "B", level: "L1", from: { x: ft(0), y: inch(6) }, to: { x: ft(16), y: inch(6) }, width: inch(12), depth: inch(10), baseOffset: inch(110) });
    building.wall(ctx, { id: "N", level: "L1", from: { x: ft(0), y: inch(114) }, to: { x: ft(16), y: inch(114) }, thickness: inch(12), height: inch(110) });
    building.footing(ctx, { id: "FN", level: "L1", at: { x: ft(8), y: inch(114) }, width: ft(17), depth: ft(2), thickness: inch(10) });
    support(ctx);
    structural.frameFloor(ctx, { id: "FF", floor: "FL", joistSize: "2x10", spacing: inch(16), direction: 90, supports: ["B", "N-1"] });
    structural.gravityTransfer(ctx, { id: "GT", framing: ["FF"], floorLoads: { dead: { psf: 10, source: "Sample" }, live: { psf: 40, source: "Sample" } } });
  })).model;
  function post(ctx: ScriptContext, x: number, y = 6, height = 100, id = `C${x}`, material = "struct.glulam_timber", width = 4) {
    const at = { x: inch(x), y: inch(y) };
    building.column(ctx, { id, level: "L1", at, width: inch(width), depth: inch(width), height: inch(height), material });
    building.footing(ctx, { id: `F${id}`, level: "L1", at, width: inch(18), thickness: inch(12) });
  }
  const pointOnBeam = (m: ModelState, x: number) => readOf(m).path.solve(() => NO_FORCE, [{
    from: "point", to: { kind: "node", id: "B" }, at: { x: x * IN, y: 6 * IN }, z: 110 * IN,
    load: { dead: 1000, floor_live: 2000, roof_live: 400, snow: 800, wind_down: 600, wind_up: -300 },
  }]);

  it("carries all six cases over two equal spans and invalidates a reviewed interior seat", async () => {
    const m = await floorBeam(ctx => { post(ctx, 4); post(ctx, 96); post(ctx, 188); });
    const read = readOf(m);
    expect(read.findings.filter(f => f.severity === "error")).toEqual([]);
    expect(read.complete).toBe(true);
    expect(lb(read.result.equilibrium.atFoundations.floor_live)).toBeCloseTo(6400, 0);
    expect(read.dependsOn).toEqual(expect.arrayContaining(["B", "C96", "FC96", "C188", "FC188"]));
    const deps = new Set<BimElement["id"]>();
    expect(GRAVITY_TRANSFER_BLOCK_DEPENDENCY.collect(m.elements, m.elements.GT!.id, deps)).toBe(true);
    expect([...deps]).toEqual(expect.arrayContaining(["B", "C96", "FC96"]));
    const sections = gravityTransferReportSections(read, unitSystemOf(m));
    expect(sections.find(s => s.title === "Interior bearing reactions")?.rows[0]).toContain("C96");
    const r = pointOnBeam(m, 50);
    const b = r.spans.find(s => s.id === "B")!;
    expect(b.between).toHaveLength(1);
    expect(b.between[0]?.station).toBeCloseTo(92 * IN);
    // Three-moment equation for P at half of the left span gives M_mid = -3PL/32.
    // Reactions: (1/2 - 3/32), (1/2 + 6/32), -3/32 times P.
    for (const c of TRANSFER_CASES) {
      const p = r.equilibrium.applied[c];
      expect(b.reactionA[c]).toBeCloseTo(13 * p / 32, 6);
      expect(b.between[0]!.reaction[c]).toBeCloseTo(22 * p / 32, 6);
      expect(r.foundations.find(f => f.id === "FC188")!.load[c]).toBeCloseTo(-3 * p / 32, 6);
    }
    expect(r.equilibrium.residual).toEqual(NO_FORCE);
    const checked = await reviewedOn(m, "C96");
    expect(readOf(checked).review.state).toBe("current");
    for (const id of ["C96", "FC96"]) {
      const shifted = edit(checked, { type: "move_elements", ids: [id], delta: { x: 30, y: 0 } } as Command);
      expect(readOf(shifted).review).toMatchObject({ state: "stale", changed: ["geometry"] });
    }
    const lost = edit(checked, { type: "delete_elements", ids: ["FC96"], policy: "disconnect" } as Command);
    expect(readOf(lost).review.state).toBe("stale");
    expect(readOf(lost).result.missing.some(x => x.from === "C96")).toBe(true);
  });

  it("puts an overhang load on the cantilever and lifts its backspan", async () => {
    const m = await floorBeam(ctx => { post(ctx, 4); post(ctx, 148); });
    // The carrying beam below the floor joins the same pattern pass as
    // the framing. Dead load is fixed, live load beyond the right post
    // can be absent when sizing the left one.
    const gravity = readOf(m);
    const left = gravity.result.posts.find((p) => p.id === "C4")!.load;
    const upper = gravity.heaviest.posts.find((p) => p.id === "C4")!.load;
    expect(upper.floor_live).toBeGreaterThan(left.floor_live);
    expect(upper.dead).toBeCloseTo(left.dead, 6);
    expect(gravity.result.equilibrium.residual).toEqual(NO_FORCE);
    const r = pointOnBeam(m, 184);
    // 36 in. beyond a 144 in. backspan. Moment about the right post gives -P/4 on the left.
    const b = r.spans.find(s => s.id === "B")!;
    expect(b.reactionA.dead).toBeCloseTo(-250, 6);
    expect(b.reactionB.dead).toBeCloseTo(1250, 6);
    expect(r.findings.some(f => f.code === "end-lifts" && f.ids.includes("B"))).toBe(true);
    expect(r.equilibrium.residual).toEqual(NO_FORCE);
  });

  const framedEnd = (kind: "bare" | "pack" | "pocket" | "high" | "blocked") => floorBeam(ctx => {
    const pocket = kind === "pocket" || kind === "high" || kind === "blocked";
    post(ctx, 188);
    building.wall(ctx, { id: "W", level: "L1", from: { x: inch(4), y: inch(-54) }, to: { x: inch(4), y: inch(66) }, thickness: inch(5.5), height: inch(pocket ? 116 : 100) });
    building.footing(ctx, { id: "FW", level: "L1", at: { x: inch(4), y: inch(6) }, width: inch(18), thickness: inch(10) });
    structural.frameWall(ctx, { id: "WF", wall: "W-1", studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1,
      ...(pocket ? { beamPockets: [{ id: "seat", at: inch(60), beamWidth: inch(12), beamDepth: inch(10), bearing: inch(kind === "high" ? 102 : 100), plies: 4 }] } : {}) });
    if (kind === "pack" || kind === "blocked") structural.setStudPacks(ctx, "WF", [{ id: "P", at: inch(60), plies: 4 }]);
  });

  it("lands on the actual stud pack or pocket studs and refuses a pocket two inches high", async () => {
    for (const k of ["pack", "pocket"] as const) {
      const m = await framedEnd(k);
      const r = readOf(m);
      const id = k === "pack" ? "P" : "pocket-seat";
      expect(r.dependsOn).toEqual(expect.arrayContaining(["WF", "W-1", "FW"]));
      expect(r.result.walls.find(w => w.id === "W-1")?.packs).toMatchObject([{ packId: id, from: ["B"] }]);
      expect(pathMemberGeometry(m.elements, transferOf(m), `pack:W-1/${id}`)).toMatchObject({ kind: "column", geometry: { plies: 4 } });
      expect(r.findings.filter(f => f.severity === "error" || f.code === "concentrated-on-wall")).toEqual([]);
      const reviewed = await reviewedOn(m, "W-1");
      expect(readOf(edit(reviewed, { type: "move_elements", ids: ["W-1"], delta: { x: 5, y: 0 } } as Command)).review.state).toBe("stale");
    }
    const bare = readOf(await framedEnd("bare"));
    expect(bare.findings.some(f => f.code === "concentrated-on-wall")).toBe(true);
    expect(bare.result.proposals.some(p => p.kind === "post" && p.in === "W-1")).toBe(true);
    const blocked = readOf(await framedEnd("blocked"));
    expect(blocked.result.missing.some(x => x.from === "B" && x.why.includes("no supporting studs"))).toBe(true);
    const high = readOf(await framedEnd("high"));
    expect(high.findings).toContainEqual(expect.objectContaining({ code: "pocket-height", severity: "error" }));
    expect(high.result.missing.some(x => x.from === "B" && x.why.includes("seat"))).toBe(true);
  });

  it.each([true, false])("follows a secondary beam onto a primary and its two posts (flush %s)", async flush => {
    const m = await floorBeam(ctx => {
      post(ctx, 188);
      building.beam(ctx, { id: "G", level: "L1", from: { x: inch(4), y: inch(-54) }, to: { x: inch(4), y: inch(66) }, width: inch(6), depth: inch(10), baseOffset: inch(flush ? 110 : 100) });
      post(ctx, 4, -50, flush ? 100 : 90, "west");
      post(ctx, 4, 62, flush ? 100 : 90, "east");
    });
    const r = readOf(m);
    expect(r.edges).toContainEqual(expect.objectContaining({ from: "B", to: "G", via: flush ? "hung" : "bearing" }));
    expect(r.result.foundations.map(f => f.id)).toEqual(expect.arrayContaining(["Fwest", "Feast"]));
    expect(r.result.missing).toEqual([]);
    expect(r.result.equilibrium.residual).toEqual(NO_FORCE);
  });

  it("hands off a timber beam at a steel column and leaves distant wood framing out of the path", async () => {
    const m = await floorBeam(ctx => {
      post(ctx, 4);
      building.column(ctx, { id: "steel", classId: "struct.column_steel", level: "L1", at: { x: inch(188), y: inch(6) }, width: inch(6), depth: inch(6), height: inch(100) });
      building.beam(ctx, { id: "unused", level: "L1", from: { x: ft(22), y: ft(42) }, to: { x: ft(43), y: ft(42) }, width: inch(6), depth: inch(10) });
    });
    const r = readOf(m);
    expect(r.result.handoffs.map(h => h.id)).toEqual(["steel"]);
    expect(r.result.spans.some(s => s.id === "unused")).toBe(false);
    expect(r.result.equilibrium.residual).toEqual(NO_FORCE);
    const beam = m.elements.B;
    if (beam?.kind !== "beam") throw new Error("Missing floor beam");
    for (const classId of ["struct.beam_steel", "struct.beam_precast"]) {
      const handed = readOf({ ...m, elements: { ...m.elements, B: { ...beam, classId } } });
      expect(handed.result.handoffs.map(h => h.id)).toEqual(["B"]);
    }
  });

  it("does not add two phantom end supports from the pads under short posts", async () => {
    const m = await floorBeam(ctx => {
      building.level(ctx, { id: "plinth", name: "Plinth", elevation: inch(84) });
      for (const x of [5, 187]) {
        const at = { x: inch(x), y: inch(6) };
        building.column(ctx, { id: `P${x}`, level: "plinth", at, width: inch(4), depth: inch(4), height: inch(16), columnMaterial: "timber" });
        building.footing(ctx, { id: `F${x}`, level: "plinth", at, width: inch(20), thickness: inch(12) });
      }
    });
    const r = readOf(m);
    const b = r.result.spans.find(s => s.id === "B")!;
    expect(b.between).toEqual([]);
    expect(b.supports).toEqual([{ kind: "node", id: "P5" }, { kind: "node", id: "P187" }]);
    expect(r.result.foundations.find(f => f.id === "F5")?.from).toEqual(["P5"]);
  });

  it("stops a cycle when a lower beam also hangs from the beam bearing on it", async () => {
    const m = await floorBeam(ctx => {
      post(ctx, 4);
      post(ctx, 188);
      building.beam(ctx, { id: "G", level: "L1", from: { x: inch(96), y: inch(3) }, to: { x: inch(96), y: inch(66) }, width: inch(6), depth: inch(10), baseOffset: inch(100.2) });
      post(ctx, 96, 62, 90.2, "far");
    });
    const r = readOf(m);
    expect(r.findings).toContainEqual(expect.objectContaining({ code: "transfer-cycle", severity: "error" }));
    expect(r.result.missing.some(x => x.why.includes("loop"))).toBe(true);
    expect(r.result.equilibrium.residual).toEqual(NO_FORCE);
  });

  it("uses both ends of a long bearing plate only when the beam lacks discrete end bearings", async () => {
    const plate = await floorBeam(ctx => {
      building.wall(ctx, { id: "W", level: "L1", from: { x: ft(0), y: inch(6) }, to: { x: ft(16), y: inch(6) }, thickness: inch(5.5), height: inch(100) });
      building.footing(ctx, { id: "FW", level: "L1", at: { x: ft(8), y: inch(6) }, width: ft(17), depth: ft(2), thickness: inch(10) });
    });
    const b = (m: ModelState) => readOf(m).result.spans.find(s => s.id === "B")!;
    expect(b(plate).supports).toEqual(Array(2).fill({ kind: "node", id: "W-1" }));
    const carried = (await run(plate, ctx => { post(ctx, 4); post(ctx, 188); })).model;
    expect(b(carried).between).toEqual([]);
    expect(b(carried).supports).toEqual([{ kind: "node", id: "C4" }, { kind: "node", id: "C188" }]);
    const removed = edit(plate, { type: "set_element_phases", ids: ["W-1"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(b(removed).supports.map(s => s.kind)).toEqual(["missing", "missing"]);
  });

  it("refuses a lone pivot, separated and demolished posts and a cut-away corner", async () => {
    const pivot = readOf(await floorBeam(ctx => post(ctx, 96)));
    expect(pivot.result.spans.find(s => s.id === "B")?.supports.map(t => t.kind)).toEqual(["missing", "missing"]);
    const m = await floorBeam(ctx => { post(ctx, 4); post(ctx, 191, 11, 100, "corner", "architecture.wood", 1); });
    expect(readOf(m).result.posts.map(p => p.id)).toContain("corner");
    const cut = edit(m, { type: "set_beam_end_cuts", elementIds: ["B"], endCutDeg: 45 });
    const demolished = edit(m, { type: "set_element_phases", ids: ["corner"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    const grouped = apply(m, ["B", "corner"].map(id => ({ type: "set_element_values", elementIds: [id], values: { "struct.separation_group": id } } as Command)));
    for (const model of [cut, demolished, grouped]) {
      const read = readOf(model);
      expect(read.result.posts.some(p => p.id === "corner")).toBe(false);
      expect(read.result.missing.some(x => x.from === "B")).toBe(true);
    }
  });

  function posts(ctx: ScriptContext, beam: string, y: number, length: number, h: number) {
    for (const x of [3, length - 3]) {
      const at = { x: inch(x), y: inch(y) };
      building.column(ctx, { id: `${beam}-${x}`, level: "L1", at, width: inch(5.5), depth: inch(5.5), height: inch(h), material: "struct.framing_lumber" });
      building.footing(ctx, { id: `F-${beam}-${x}`, level: "L1", at, width: inch(24), thickness: inch(10) });
    }
  }

  it("splits a gable's load equally between its beams and refuses a beam named like the ridge board", async () => {
    const porch = async (north: string, steel = false) => (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      for (const [id, y] of [["PB_S", 2.75], [north, 288 - 2.75]] as const) {
        if (!steel) posts(ctx, id, y, 192, 86.75);
        building.beam(ctx, { id, level: "L1", from: { x: ft(0), y: inch(y) }, to: { x: ft(16), y: inch(y) }, width: inch(5.5), depth: inch(9.25), material: steel ? "struct.steel_a992" : "architecture.wood", baseOffset: inch(96) });
      }
      const base = 96 + 7.25 * Math.sqrt(1.25) - 2 - 6;
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(25) }, { x: ft(0), y: ft(25) }], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), ridge: { kind: "board", size: "2x10" }, supports: ["PB_S", north], id: "RFF" });
      structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"], roofLoads: { dead: { psf: 10, source: "test" } } });
    })).model;
    const ok = readOf(await porch("PB_N"));
    expect(ok.complete).toBe(true);
    // The ridge board carries nothing. Each beam takes 16 ft x 13 ft x 10 psf.
    expect(ok.result.handoffs).toEqual([]);
    expect(ok.result.equilibrium.residual).toEqual(NO_FORCE);
    for (const beam of ["PB_N", "PB_S"]) {
      expect(lb(ok.result.foundations.filter(f => f.id.includes(beam)).reduce((v, f) => v + f.load.dead, 0))).toBeCloseTo(2080, 0);
    }
    const steel = readOf(await porch("PB_N", true));
    expect(steel.result.handoffs.map((h) => [h.id, lb(h.load.dead)])).toEqual([["PB_N", expect.closeTo(2080, 0)], ["PB_S", expect.closeTo(2080, 0)]]);
    const collision = readOf(await porch("RG1"));
    expect(collision.result.handoffs).toEqual([]);
    expect(collision.findings.map((f) => f.code)).toContain("framing-incomplete");
  });

  it("traces shed rafters and gable trusses through porch beams and posts with zero residual", async () => {
    const rise = 0.25;
    const dv = 7.25 * Math.sqrt(1 + rise ** 2);
    const base = 96 + dv - 1.5 - rise * 12;
    const rafters = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      posts(ctx, "PB1", 2.75, 192, 86.75);
      building.beam(ctx, { id: "PB1", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(16), y: inch(2.75) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", baseOffset: inch(96) });
      building.wall(ctx, { id: "wHi", level: "L1", from: { x: ft(0), y: inch(117.25) }, to: { x: ft(16), y: inch(117.25) }, thickness: inch(5.5), height: inch(base + rise * (114.5 + 12) - dv + 1.5) });
      building.footing(ctx, { id: "F1", level: "L1", at: { x: ft(8), y: inch(117.25) }, width: ft(16), depth: inch(16), thickness: inch(12), mark: "SF1" });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: ft(-1) }, { x: ft(16), y: ft(-1) }, { x: ft(16), y: ft(10) }, { x: ft(0), y: ft(10) }], form: "shed", slopeRise: rise, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(base) });
      structural.frameRoof(ctx, { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["PB1", "wHi-1"], id: "RFF" });
      structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"], roofLoads: { dead: { psf: 10, source: "test: stated dead load" } } });
    })).model;
    const rr = readOf(rafters);
    expect(rr.complete).toBe(true);
    expect(rr.result.missing).toEqual([]);
    expect(rr.dependsOn).toContain("PB1");
    // 16 ft x 11 ft = 176 ft² x 10 psf = 1,760 lb dead.
    expect(lb(rr.result.equilibrium.applied.dead)).toBeCloseTo(1_760, -1);
    expect(lb(rr.result.equilibrium.atFoundations.dead) + lb(rr.result.equilibrium.handedOff.dead)).toBeCloseTo(1_760, -1);
    expect(Math.abs(lb(rr.result.equilibrium.residual.dead))).toBeLessThan(0.01);
    expect(rr.result.handoffs).toEqual([]);
    expect(rr.result.foundations.map((f) => f.id)).toEqual(["F-PB1-189", "F-PB1-3", "F1"]);

    const lbf = (n: number) => units.of("force", n, "lbf");
    const trusses = (await run(empty(), (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      posts(ctx, "PB_S", 2.75, 96, 98.75);
      posts(ctx, "PB_N", 285.25, 96, 98.75);
      building.beam(ctx, { id: "PB_S", level: "L1", from: { x: ft(0), y: inch(2.75) }, to: { x: ft(8), y: inch(2.75) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", baseOffset: ft(9) });
      building.beam(ctx, { id: "PB_N", level: "L1", from: { x: ft(0), y: inch(288 - 2.75) }, to: { x: ft(8), y: inch(288 - 2.75) }, width: inch(5.5), depth: inch(9.25), material: "architecture.wood", baseOffset: ft(9) });
      const t = building.woodTruss(ctx, {
        mark: "PT1", configuration: "fink", span: ft(24), pitch: 6, heel: inch(9), overhang: inch(12), spacing: inch(24),
        lumber: { topChord: "2x6", bottomChord: "2x4", webs: "2x4" },
        bearings: [
          { from: inch(0), width: inch(5.5), cases: [{ case: "dead", vertical: lbf(300) }, { case: "snow", vertical: lbf(500) }, { case: "floor_live", vertical: lbf(60) }, { case: "roof_live", vertical: lbf(120) }, { case: "wind_down", vertical: lbf(90) }, { case: "wind_up", vertical: lbf(-150) }] },
          { from: inch(288 - 5.5), width: inch(5.5), cases: [{ case: "dead", vertical: lbf(300) }, { case: "snow", vertical: lbf(500) }, { case: "floor_live", vertical: lbf(60) }, { case: "roof_live", vertical: lbf(120) }, { case: "wind_down", vertical: lbf(90) }, { case: "wind_up", vertical: lbf(-150) }] },
        ],
        supplier: { name: "Synthetic Truss Co.", job: "EX-P", drawing: "PT1", revision: "A" },
        source: "Synthetic drawing PT1 rev A",
      });
      const placed = building.placeWoodTrusses(ctx, { truss: t.type, level: "L1", at: { x: ft(1), y: ft(0) }, rotationDeg: 90, side: "right", height: ft(9), count: 3, spacing: inch(24) });
      building.roof(ctx, { id: "RF", level: "L1", points: [{ x: ft(0), y: inch(-12) }, { x: ft(8), y: inch(-12) }, { x: ft(8), y: inch(288 + 12) }, { x: ft(0), y: inch(288 + 12) }], form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(111) });
      structural.frameRoof(ctx, { roof: "RF", system: "trusses", trusses: [...placed], supports: ["PB_S", "PB_N"], id: "RFF" });
      structural.gravityTransfer(ctx, { id: "GT", framing: ["RFF"] });
    })).model;
    const tr = readOf(trusses);
    expect(tr.complete).toBe(true);
    expect(tr.result.missing).toEqual([]);
    expect(tr.dependsOn).toEqual(expect.arrayContaining(["PB_S", "PB_N"]));
    expect(tr.result.handoffs).toEqual([]);
    expect(tr.result.equilibrium.residual).toEqual(NO_FORCE);
    const pounds = { dead: 300, floor_live: 60, roof_live: 120, snow: 500, wind_down: 90, wind_up: -150 };
    for (const c of TRANSFER_CASES) {
      // Three equal reactions at 12, 36 and 60 in. between posts at 3 and 93 in.
      expect(lb(tr.result.equilibrium.atFoundations[c])).toBeCloseTo(6 * pounds[c], 1);
      expect(lb(tr.result.foundations.find(f => f.id === "F-PB_N-93")!.load[c])).toBeCloseTo(3 * pounds[c] * 33 / 90, 0);
    }
    expect(pathMemberGeometry(trusses.elements, transferOf(trusses), "beam:PB_N")).toMatchObject({ kind: "beam", geometry: { plies: 1, depth_in: 9.25 } });
    const beam = trusses.elements.PB_N;
    if (beam?.kind !== "beam" || beam.placement?.kind !== "line") throw Error("Missing carrying beam");
    const placement = { ...beam.placement, endOffsetMm: beam.placement.startOffsetMm + 48 * 25.4 };
    const read = transferOf(trusses);
    const geometry = (change: Partial<typeof beam>) =>
      pathMemberGeometry({ ...trusses.elements, PB_N: { ...beam, ...change } }, read, "beam:PB_N");
    // Lifting one end also unseats the beam. Measure the section independently,
    // then verify the load path refuses to size the unsupported condition.
    const square = (change: Partial<typeof beam>) =>
      beamSquareDepthMm({ ...beam, placement, ...change }, 9.25 * 25.4);
    expect(square({})).toBeCloseTo(9.25 * 25.4 / Math.hypot(1, 0.5), 6);
    expect(square({ depthMeasured: "vertical" })).toBeCloseTo(9.25 * 25.4 / Math.hypot(1, 0.5), 6);
    expect(square({ depthMeasured: "square" })).toBe(9.25 * 25.4);
    expect(geometry({ placement })).toHaveProperty("refused");
    const x = 5.5 * 12.7, y = 9.25 * 12.7;
    const rectangle = [{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }];
    expect(geometry({ sectionOutline: rectangle })).toMatchObject({ geometry: { depth_in: 9.25 } });
    expect(geometry({ sectionOutline: rectangle.slice(0, 3) })).toHaveProperty("refused");
    expect(geometry({ sectionOutline: rectangle, sectionHole: rectangle.map(p => ({ x: p.x / 2, y: p.y / 2 })) })).toHaveProperty("refused");
    expect(pathMemberGeometry(trusses.elements, transferOf(trusses), "post:PB_N-93")).toMatchObject({ kind: "column", geometry: { plies: 1, thickness_in: 5.5 } });
  });
});

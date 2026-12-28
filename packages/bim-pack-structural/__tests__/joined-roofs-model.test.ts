/**
 * @jest-environment node
 *
 * The residential-cross-gable-roof example read back from the model. The house: a 40 ft x 24 ft gable with a 24 ft
 * wing crossing it, both 6/12, 12 in. eaves. Its roof on plan: 480 x 312 in. = 1,040 sq ft, and the wing beyond the
 * main eave 312 x 108 in. = 234 sq ft: 1,274 sq ft, so 15 psf dead is 19,110 lb and 25 psf snow 31,850 lb.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import crossGable from "../../bim-script/examples/residential-cross-gable-roof";
import { gravityTransferOf, isGravityTransfer, isRoofFraming, pathMemberGeometry, readRoofSettings, ROOF_FRAMING_CLASH_RULE_ID, roofFramingOf, savedRoofPartIds } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const LB = 4.4482216152605;
const empty = (): ModelState => ({ modelId: "joined-roofs", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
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
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:joined-roofs" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));

let built: ModelState;
beforeAll(async () => { built = (await runOn(empty(), crossGable)).model; }, 60_000);
const sets = (m: ModelState) => Object.values(m.elements).filter(isRoofFraming);
const house = (m: ModelState): BimElement => sets(m).find((s) => readRoofSettings(s).settings.valley === "rafters")!;
const garage = (m: ModelState): BimElement => sets(m).find((s) => readRoofSettings(s).settings.valley === "overbuilt")!;
const read = (m: ModelState, el: BimElement) => roofFramingOf(m.elements, el, "imperial")!;
const path = (m: ModelState) => gravityTransferOf(m.elements, Object.values(m.elements).find(isGravityTransfer)!, "imperial")!;

it("frames the two roofs as one: every plane, both valleys, nothing left out", () => {
  const r = read(built, house(built));
  expect(r.findings).toEqual([]);
  expect(r.complete).toBe(true);
  expect(r.members.filter((m) => m.role === "valley_rafter").map((m) => m.key)).toEqual(["V1", "V2"]);
  const plan = r.areas!.flatMap((a) => a.loaded).reduce((s, ring) => s + Math.abs(ring.reduce((t, p, i) => { const q = ring[(i + 1) % ring.length]!; return t + p.x * q.y - q.x * p.y; }, 0)) / 2, 0);
  expect(plan / 304.8 ** 2).toBeCloseTo(1274, 1);
});

it("carries the whole roof once to the footings, through the valleys", () => {
  const g = path(built);
  expect(g.complete).toBe(true);
  expect(g.result.equilibrium.applied.dead / LB).toBeCloseTo(19_110, 0);
  expect(g.result.equilibrium.atFoundations.dead / LB).toBeCloseTo(19_110, 0);
  expect(g.result.equilibrium.atFoundations.snow / LB).toBeCloseTo(31_850, 0);
  // Below the main eave the first jacks stand on the walls they cross; each later pair hangs half its strip on the valley.
  // J10-f0 at x = 144 in.: from the valley at y = 24 in. to the ridge at 144 in., 120 x 16 in. x 25 psf / 2 = 167 lb.
  const v1 = g.result.spans.find((s) => s.label === "V1")!;
  const on = g.result.edges.filter((e) => e.to === v1.id);
  expect(on.find((e) => g.result.spans.find((s) => s.id === e.from)?.label === "J10-f0")!.load.snow / LB).toBeCloseTo(167, 0);
  // Its load is its jacks' and goes to the wall and the ridge beam: nothing is lost.
  const out = g.result.edges.filter((e) => e.from === v1.id).reduce((s, e) => s + e.load.snow, 0);
  expect(out).toBeCloseTo(on.reduce((s, e) => s + e.load.snow, 0), 3);
  expect(g.result.findings.some((f) => /lifts/.test(f.message))).toBe(false);
});

it("gives a valley rafter to the member design along its own slope", () => {
  const g = path(built);
  const v1 = g.result.spans.find((s) => s.label === "V1")!;
  const d = pathMemberGeometry(built.elements, Object.values(built.elements).find(isGravityTransfer)!, `beam:${v1.id}`, "imperial");
  if ("refused" in d || d.kind !== "beam") throw new Error(JSON.stringify(d));
  // It rises 0.5 / sqrt 2 per foot: 1 / cos = sqrt(1 + 0.125) = 1.06066.
  const k = Math.sqrt(1.125);
  expect(d.geometry.plies).toBe(2);
  expect(d.geometry.thickness_in).toBeCloseTo(1.5, 3);
  expect(d.geometry.length_ft).toBeCloseTo((v1.spanMm / 304.8) * k, 1);
  // Square to the member, a load is its plumb self times cos: the point loads add to the plumb total / k.
  const snow = d.geometry.loads.reduce((s, l) => s + (l.kind === "point" && l.case === "S" ? l.lb : 0), 0);
  const plumb = g.result.edges.filter((e) => e.to === v1.id).reduce((s, e) => s + e.load.snow, 0) / LB;
  expect(snow).toBeCloseTo(plumb / k, -1);
  expect(d.notes.join(" ")).toMatch(/along the slope is not checked/);
});

it("follows the roofs: a wing drawn again lower makes the saved parts stale, and valleys that miss the ridge are said", async () => {
  const saved = (await run(built, (ctx) => { structural.saveRoofFraming(ctx, house(built).id); })).model;
  expect(savedRoofPartIds(saved.elements, house(saved).id)).toHaveLength(read(saved, house(saved)).members.length);
  expect(read(saved, house(saved)).stale).toBe(false);
  const id = readRoofSettings(house(saved)).settings.joined[0]!;
  const level = Object.values(saved.elements).find((e) => e.kind === "level")!.id;
  const at = (x: number, y: number) => ({ x: units.in(1300 * 12 + x), y: units.in(-420 * 12 + y) });
  const cleared = apply(saved, [{ type: "delete_elements", ids: [id], policy: "disconnect" } as Command]);
  const lower = (await run(cleared, (ctx) => {
    building.roof(ctx, { id, level, form: "gable", slopeRise: 0.45, thickness: units.in(1), baseOffset: units.in(96 + 7.25 * Math.sqrt(1.25) - 8), points: [at(108, -120), at(420, -120), at(420, 144), at(108, 144)], slopeDirectionDeg: 0 });
  })).model;
  expect(read(lower, house(lower)).stale).toBe(true);
  // At 5.4/12 the wing's ridge is below the main one: its valleys stop on the main slope.
  expect(read(lower, house(lower)).findings.map((f) => f.code)).toContain("valley-top");
});

it("builds the small gable over the garage roof, which keeps its own rafters and its dead load", async () => {
  const r = read(built, garage(built));
  expect(r.complete).toBe(true);
  expect(r.members.filter((m) => m.role === "rafter" && m.facetId === "f0")).toHaveLength(19);
  expect(r.members.filter((m) => m.role === "valley_plate")).toHaveLength(2);
  const { model } = await run(built, (ctx) => {
    structural.gravityTransfer(ctx, { id: "GG", framing: [garage(built).id], roofLoads: { dead: { psf: 10, source: "test" }, snow: { psf: 20, source: "test" } } });
  });
  const g = gravityTransferOf(model.elements, model.elements.GG!, "imperial")!;
  // Snow once over 24 x 26 ft = 624 sq ft: 12,480 lb. Dead on both roofs: the small one covers a triangle 120 in. wide and 60 in. up the slope, 25 sq ft, so (624 + 25) x 10 = 6,490 lb.
  expect(g.result.equilibrium.applied.snow / LB).toBeCloseTo(12_480, -1);
  expect(g.result.equilibrium.applied.dead / LB).toBeCloseTo(6_490, -1);
  expect(g.complete).toBe(false); // the garage has no footings here
  expect(g.result.missing.every((m) => /wall/.test(m.from))).toBe(true);
  const onRafters = g.result.edges.filter((e) => g.result.spans.find((s) => s.id === e.from)?.label?.startsWith("VP"));
  expect(onRafters.length).toBeGreaterThan(4);
});

it("reports a beam through a valley rafter, and not the walls and roofs it belongs to", async () => {
  // V1 runs up at 45 degrees from the inside corner; its underside at x = 200 in. is about 96 + 0.5 x 80 - 6 = 130 in. up.
  const at = (x: number, y: number) => ({ x: units.in(1300 * 12 + x), y: units.in(-420 * 12 + y) });
  const level = Object.values(built.elements).find((e) => e.kind === "level")!.id;
  const res = await run(built, (ctx) => {
    building.beam(ctx, { id: "BX", level, from: at(190, 90), to: at(214, 66), width: units.in(3.5), depth: units.in(9.25), material: "architecture.wood", baseOffset: units.in(140) });
    ctx.report("clashes", checks.clashes(ctx, { onlyRules: [ROOF_FRAMING_CLASH_RULE_ID] }));
  });
  const hits = res.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[] }[];
  expect(hits.some((h) => h.elementIds.includes("BX"))).toBe(true);
  // The ridge posts really do stand in the gable walls, which aren't framed here; the listed walls and the two roofs are its own.
  const own = [...readRoofSettings(house(built)).settings.supports, ...readRoofSettings(house(built)).settings.joined, readRoofSettings(house(built)).roofId!];
  expect(hits.some((h) => h.elementIds.some((id) => own.includes(id)))).toBe(false);
});

it("refuses a second set on a joined roof, a joined truss roof and unknown options", async () => {
  const wing = readRoofSettings(house(built)).settings.joined[0]!;
  const refuse = async (body: (ctx: ScriptContext) => void) => { try { const o = await run(built, body); return o.output.kind; } catch (e) { return e instanceof Error ? e.message : String(e); } };
  const main = readRoofSettings(house(built)).roofId!;
  const walls = readRoofSettings(house(built)).settings.supports;
  const base = { rafterSize: "2x8", spacing: units.in(16), supports: walls };
  expect(await refuse((ctx) => { structural.frameRoof(ctx, { roof: wing, ...base }); })).toMatch(/framed as a joined roof by/);
  expect(await refuse((ctx) => { structural.frameRoof(ctx, { roof: readRoofSettings(garage(built)).roofId!, ...base, joined: { roofs: [main], valley: "rafters", valleySize: "2x10" } }); })).toMatch(/already framed by/);
  expect(await refuse((ctx) => { structural.frameRoof(ctx, { roof: main, ...base, joined: { roofs: [main], valley: "rafters", valleySize: "2x10" } }); })).toMatch(/not another roof in the model/);
  expect(await refuse((ctx) => { structural.designRafterTies(ctx, { framing: house(built).id, down_psf: [40, 40], load_source: "test" }); })).toMatch(/has a ridge beam/);
});

it("gives a guest the same framing", () => {
  const guest = playCopy(built).model;
  for (const el of [house(built), garage(built)]) {
    const shapes = (m: ModelState) => read(m, m.elements[el.id]!).members.map((x) => [x.key, x.outline, x.zMin, x.zMax]);
    expect(shapes(guest)).toEqual(shapes(built));
  }
});

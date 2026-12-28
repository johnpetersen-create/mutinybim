/**
 * @jest-environment node
 *
 * Framing proposed for a whole house. A two-storey box, 40 ft x 24 ft: 2x10 joists under a 3/4 in. deck, so the lower
 * walls stop at 120 - 0.75 - 9.25 = 110 in. A wall along the middle halves the 24 ft span. The roofs are the
 * residential-cross-gable-roof example's, with its framing taken out and proposed again.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ProposeHouseFramingSpec, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import crossGable from "../../bim-script/examples/residential-cross-gable-roof";
import { floorFramingOf, isFloorFraming, isRoofFraming, isWallFraming, readFramingSettings, roofFramingOf, wallFramingOf, type HouseFramingItem } from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text"];
const empty = (unitSystem: "imperial" | "metric" = "imperial"): ModelState => ({ modelId: "house", revision: 0 as Revision, elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } });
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
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:house" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
async function propose(model: ModelState, spec: ProposeHouseFramingSpec, applyIt = false): Promise<{ readonly items: readonly HouseFramingItem[]; readonly model: ModelState }> {
  let items: readonly HouseFramingItem[] = [];
  const r = await run(model, (ctx) => { items = structural.proposeHouseFraming(ctx, spec); if (applyIt) structural.applyHouseFraming(ctx, items); ctx.report("n", items.length); });
  return { items, model: r.model };
}
const of = (items: readonly HouseFramingItem[], key: string): HouseFramingItem => { const i = items.find((x) => x.key === key); if (!i) throw new Error(`${key} not in ${items.map((x) => x.key).join(", ")}`); return i; };

const FLOORS = { joistSize: "2x10", spacing: inch(16), maxSpan: ft(13), headerPlies: 2, trimmerPlies: 2 } as const;
const WALLS = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, headerSize: "2-2x10", jacksPerSide: 1, kingsPerSide: 1, others: "non_bearing" } as const;
const GIRDER = { size: "3-2x10", postSize: "4x4", maxPostSpacing: ft(8), postBaseBelowJoists: inch(119.25) } as const;

/** The box: walls named w<side><storey>, the long wall `mid`, a short one `closet`, and the second floor `FL`. */
const box = async (middle: boolean, unitSystem: "imperial" | "metric" = "imperial"): Promise<ModelState> => (await run(empty(unitSystem), (ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
  const w = (id: string, level: string, from: [number, number], to: [number, number], height: number) => building.wall(ctx, { id, level, from: { x: inch(from[0]), y: inch(from[1]) }, to: { x: inch(to[0]), y: inch(to[1]) }, thickness: inch(5.5), height: inch(height) });
  for (const [n, level, h] of [["1", "L1", 110], ["2", "L2", 96]] as const) {
    w(`wS${n}`, level, [2.75, 2.75], [477.25, 2.75], h); w(`wN${n}`, level, [2.75, 285.25], [477.25, 285.25], h);
    w(`wW${n}`, level, [2.75, 2.75], [2.75, 285.25], h); w(`wE${n}`, level, [477.25, 2.75], [477.25, 285.25], h);
  }
  if (middle) w("mid", "L1", [2.75, 144], [477.25, 144], 110);
  w("closet", "L1", [300, 220], [360, 220], 110);
  building.floor(ctx, { id: "FL", level: "L2", thickness: inch(0.75), points: [{ x: ft(0), y: ft(0) }, { x: ft(40), y: ft(0) }, { x: ft(40), y: ft(24) }, { x: ft(0), y: ft(24) }] });
})).model;

it("runs the joists the short way, on the middle wall and not on the closet's", async () => {
  const { items, model } = await propose(await box(true), { floors: FLOORS, walls: WALLS }, true);
  const floor = of(items, "floor:FL");
  expect(floor.action).toBe("frame");
  expect([...floor.supports].sort()).toEqual(["mid-1", "wN1-1", "wS1-1"]);
  expect(floor.because.join(" ")).toMatch(/Joists run at 90°/);
  expect(floor.because.join(" ")).toMatch(/mid-1 inside the floor is taken as bearing/);
  expect(floor.because.join(" ")).toMatch(/carries none here: closet-1/);
  const set = Object.values(model.elements).find(isFloorFraming)!;
  const read = floorFramingOf(model.elements, set, "imperial")!;
  expect(read.complete).toBe(true);
  // From the outer wall's centre to the middle wall's: 144 - 2.75 = 141.25 in.
  expect(Math.max(...read.members.filter((m) => m.role === "joist").map((m) => m.spanMm ?? 0)) / 25.4).toBeCloseTo(141.25, 0);
  // What carries joists is bearing; what doesn't is left to the engineer.
  const bearing = (id: string) => { const s = Object.values(model.elements).find((e) => isWallFraming(e) && readFramingSettings(e).wallId === id)!; expect(wallFramingOf(model.elements, s, "imperial")!.complete).toBe(true); return readFramingSettings(s).settings.bearing; };
  expect([bearing("mid-1"), bearing("wN1-1"), bearing("closet-1"), bearing("wE1-1")]).toEqual(["bearing", "bearing", "non_bearing", "non_bearing"]);
  // Left unsaid, a wall nothing stands on waits for the engineer.
  const unsaid = await propose(await box(true), { floors: FLOORS, walls: { ...WALLS, others: undefined } });
  expect(of(unsaid.items, "wall:closet-1")).toMatchObject({ action: "manual" });
  expect(of(unsaid.items, "wall:closet-1").because[0]).toMatch(/not framed until then/);
});

it("frames a metric model the same, and speaks in its units", async () => {
  const metric = { ...FLOORS, spacing: units.mm(400), maxSpan: units.m(3.7) };
  const { items, model } = await propose(await box(true, "metric"), { floors: metric, walls: { ...WALLS, studSpacing: units.mm(400) } }, true);
  expect(of(items, "floor:FL").action).toBe("frame");
  expect(of(items, "floor:FL").because.join(" ")).toMatch(/3[ ,]?700 mm|3\.7\d* m/);
  expect(items.flatMap((i) => i.because).join(" ")).not.toMatch(/\d'-\d/);
  expect(floorFramingOf(model.elements, Object.values(model.elements).find(isFloorFraming)!, "metric")!.complete).toBe(true);
  // 3.5 m is under the 3.588 m the middle wall leaves: no way to frame it.
  expect(of((await propose(await box(true, "metric"), { floors: { ...metric, maxSpan: units.m(3.5) } })).items, "floor:FL").action).toBe("manual");
});

it("keeps what is framed, changed by hand or not, and proposes it no more", async () => {
  const first = await propose(await box(true), { floors: FLOORS, walls: WALLS }, true);
  const changed = (await run(first.model, (ctx) => { structural.frameWall(ctx, { wall: "mid-1", studSpacing: inch(12) }); })).model;
  const again = await propose(changed, { floors: FLOORS, walls: { ...WALLS, studSize: "2x4" } }, true);
  expect(new Set(again.items.map((i) => i.action))).toEqual(new Set(["keep"]));
  expect(again.model.elements).toEqual(changed.elements);
  // A stale proposal adds nothing either: what is there wins.
  const late = await run(changed, (ctx) => { ctx.report("made", Object.keys(structural.applyHouseFraming(ctx, first.items)).length); });
  expect(late.model.elements).toEqual(changed.elements);
});

it("keeps a steel wall added after the wood preview in the same script", async () => {
  const wallId = "wS1-1";
  const spec = { walls: WALLS, only: [wallId] };
  const { model } = await run(await box(false), (ctx) => {
    const before = structural.proposeHouseFraming(ctx, spec);
    expect(before).toMatchObject([{ action: "frame" }]);
    const id = structural.steelWall(ctx, { wallId, id: "SW", layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing" } });
    expect(structural.applyHouseFraming(ctx, before)).toEqual({});
    expect(structural.steelWallOf(ctx, id).members.length).toBeGreaterThan(0);
    expect(structural.proposeHouseFraming(ctx, spec)).toMatchObject([{ action: "keep", framingId: id }]);
  });
  expect(Object.values(model.elements).filter(isWallFraming)).toEqual([]);
});

it("puts girders under a floor no wall divides, and says what they need", async () => {
  const none = await propose(await box(false), { floors: FLOORS });
  expect(of(none.items, "floor:FL")).toMatchObject({ action: "manual" });
  expect(of(none.items, "floor:FL").because.join(" ")).toMatch(/No girder is stated/);
  const { items, model } = await propose(await box(false), { floors: { ...FLOORS, girder: GIRDER } }, true);
  expect(of(items, "floor:FL").action).toBe("frame");
  expect(of(items, "floor:FL").because.join(" ")).toMatch(/1 girder.*check that a post can stand there/);
  const read = floorFramingOf(model.elements, Object.values(model.elements).find(isFloorFraming)!, "imperial")!;
  expect(read.complete).toBe(true);
  // 40 ft in bays of at most 8 ft: posts 8 ft apart, the ends in the end walls.
  const posts = read.members.filter((m) => m.role === "post").map((m) => (m.v0 + m.v1) / 2).sort((a, b) => a - b);
  expect(Math.max(...posts.slice(1).map((p, i) => p - posts[i]!)) / 304.8).toBeLessThanOrEqual(8.01);
});

describe("roofs", () => {
  const ROOFS = { rafterSize: "2x8", spacing: inch(16), ridge: { kind: "beam", size: "3-2x12", postSize: "6x6", maxPostSpacing: ft(22) }, valleySize: "2-2x10", valleyPlateSize: "2x8" } as const;
  let bare: ModelState;
  let framed: ModelState;
  beforeAll(async () => {
    framed = (await runOn(empty(), crossGable)).model;
    const sets = Object.values(framed.elements).filter((e) => e.kind === "component").map((e) => e.id);
    bare = apply(framed, [{ type: "delete_elements", ids: sets, policy: "disconnect" } as Command]);
  }, 60_000);

  it("groups the roofs that cross, picks how each pair meets, and matches the framing drawn by hand", async () => {
    const { items, model } = await propose(bare, { roofs: ROOFS }, true);
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.action)).toEqual(["frame", "frame"]);
    const words = items.map((i) => i.because.join(" "));
    expect(words.some((w) => /valley rafters carry the jacks of both/.test(w))).toBe(true);
    expect(words.some((w) => /Valley rafters were tried first/.test(w))).toBe(true);
    const mine = Object.values(model.elements).filter(isRoofFraming).map((e) => roofFramingOf(model.elements, e, "imperial")!);
    expect(mine.every((r) => r.complete)).toBe(true);
    const hand = Object.values(framed.elements).filter(isRoofFraming).map((e) => roofFramingOf(framed.elements, e, "imperial")!).find((r) => r.members.some((m) => m.role === "valley_rafter"))!;
    const same = mine.find((r) => r.members.some((m) => m.role === "valley_rafter"))!;
    const keys = (r: typeof hand) => r.members.map((m) => `${m.key} ${Math.round(m.lengthMm)}`).sort();
    expect(keys(same)).toEqual(keys(hand));
  });

  it("asks for a valley size, and leaves out what it is told to", async () => {
    const { valleySize: _a, valleyPlateSize: _b, ...no } = ROOFS;
    const { items } = await propose(bare, { roofs: no });
    expect(items.every((i) => i.action === "manual" && /need a valley size/.test(i.because.join(" ")))).toBe(true);
    const some = await propose(bare, { roofs: ROOFS, except: [items[0]!.elementIds[0]!, items[0]!.elementIds[1]!] });
    expect(some.items).toHaveLength(1);
  });
});

it("refuses a spec that states nothing, and options it does not know", async () => {
  const refuse = async (spec: object) => { try { await propose(await box(true), spec); return ""; } catch (e) { return String(e); } };
  expect(await refuse({})).toMatch(/Nothing is assumed/);
  expect(await refuse({ floors: { ...FLOORS, maxSpan: 13 } })).toMatch(/maxSpan is a length/);
  expect(await refuse({ floors: { ...FLOORS, joistSize: "TJI" } })).toMatch(/not a sawn or built-up size/);
  expect(await refuse({ roofs: { rafterSize: "2x8", spacing: inch(16), ridge: { kind: "beam", size: "3-2x12" } } })).toMatch(/a ridge beam stands on posts/);
  expect(await refuse({ walls: { ...WALLS, others: "maybe" } })).toMatch(/"bearing" or "non_bearing"/);
});

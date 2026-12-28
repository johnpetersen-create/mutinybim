/**
 * @jest-environment node
 *
 * What closes and lines the space under a stair, a fireplace's clearance, draftstops and listings, through the model,
 * the kit and the live checks (IRC 2021 R302.7, R1001.11, R302.12, R302.4).
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { fireBlockingOf } from "@permitzip/bim-pack-structural";
import { building, defineScript, routes, runScript, sliceModel, structural, units, type FireBlockingInfo, type FireBlockingSpec, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations", "elements:ceilings"];
const { ft, in: inch } = units;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:cs-checks" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
type Space = NonNullable<FireBlockingSpec["spaces"]>[number];
type Listing = NonNullable<FireBlockingSpec["assemblies"]>[number];
const source = "test";
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const ids: Record<string, string> = {};
const fire = (ctx: ScriptContext, over: Partial<FireBlockingSpec> = {}) => structural.fireBlocking(ctx, { framing: [ids.wall!, ids.floor!], dwelling: { kind: "one_family", source }, material: { kind: "lumber_2x", source }, amendments: { text: "none", source }, ...over, ...(ids.fb ? { id: ids.fb } : {}) });
const restate = (over: Partial<FireBlockingSpec>, m = house) => run(m, (ctx) => { fire(ctx, over); });
const read = (m: ModelState) => fireBlockingOf(m.elements, m.elements[ids.fb!]!)!;
const codes = (m: ModelState) => read(m).findings.filter((f) => f.severity !== "info").map((f) => f.code);
const place = (m: ModelState, kind: string) => read(m).places.filter((p) => p.kind === kind);
const services = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return e.check({ config: { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1 } }).filter((f) => f.rule === "struct.fire_blocking_services"); };
/** The set as a script reads it. The label is written back, so the script edits something. */
const kit = async (m: ModelState): Promise<FireBlockingInfo> => { let r: FireBlockingInfo | undefined; await run(m, (ctx) => { r = structural.fireBlockingOf(ctx, ids.fb!); building.level(ctx, { name: "Spare", elevation: ft(80) }); }); return r!; };
let house: ModelState;
/** A stair from x = 2 ft and a closet under its high end, from 8 ft to 15.78 ft: 15 treads of 280 mm. */
const stairWithCloset = (ctx: ScriptContext, y: number, name: string, over: { readonly side?: boolean; readonly door?: "door" | "cased_opening" | null } = {}) => {
  const end = 2 + (15 * 280) / 304.8;
  ids[`${name}Stair`] = building.stair(ctx, { level: ids.l1!, from: at(2, y), to: at(end, y), width: ft(3) });
  const T = 4.5 / 24;
  const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level: ids.l1!, from: at(...from), to: at(...to), thickness: inch(4.5), height: ft(9) });
  ids[`${name}Far`] = wall([8 - 2 * T, y - 1.5 - T], [end + 2 * T, y - 1.5 - T]);
  ids[`${name}End`] = wall([end + T, y - 1.5], [end + T, y + 1.5]);
  ids[`${name}Foot`] = wall([8 - T, y - 1.5], [8 - T, y + 1.5]);
  if (over.side === false) return;
  ids[`${name}Side`] = wall([8 - 2 * T, y + 1.5 + T], [end + 2 * T, y + 1.5 + T]);
  if (over.door !== null) ids[`${name}Door`] = building.door(ctx, { wall: ids[`${name}Side`]!, along: ft(6), width: ft(2.5), height: ft(5), mark: name });
};
beforeAll(async () => {
  house = await run({ modelId: "cs", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    ids.l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
    ids.l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(40, y), thickness: inch(5.5), height: inch(98) });
    const [south, north] = [wall(0), wall(18)];
    ids.deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: box(0, 0, 40, 18), holes: [box(24, 6, 28, 9)] });
    ids.wall = structural.frameWall(ctx, { wall: south, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    ids.floor = structural.frameFloor(ctx, { floor: ids.deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north], headerPlies: 2, trimmerPlies: 2 });
    stairWithCloset(ctx, 4, "a");
  });
  house = apply(house, [{
    type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
    inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-25T00:00:00Z", edition: "2021", confidence: "high",
  } as Command]);
  house = await run(house, (ctx) => { ids.fb = fire(ctx); });
}, 120_000);
const board = { covers: ["walls", "underside"] as ("walls" | "underside")[], material: "gypsum_board" as const, thicknessIn: 0.5, side: "enclosed" as const, source };
const under = (stair: string, over: object = {}): Space => ({ kind: "under_stair", stair, space: "accessed", linings: [board], source, ...over } as Space);

describe("a closet under a stair nobody stated", () => {
  it("is found from the model, with the walls that close it in and the door into it", async () => {
    expect(place(house, "under_stair")).toMatchObject([{ status: "input", text: expect.stringMatching(/way in|door/i) }]);
    const text = place(house, "under_stair")[0]!.text;
    for (const w of ["aFar", "aEnd", "aFoot", "aSide"]) expect(text).toContain(ids[w]!);
    expect(text).toMatch(/closes it in/);
  });
  it("is said to be closed in with no way in once its door goes, and asks nothing", () => {
    const shut = apply(house, [{ type: "delete_elements", ids: [ids.aDoor!], policy: "disconnect" } as Command]);
    expect(place(shut, "under_stair")).toEqual([]);
    expect(read(shut).findings.find((f) => f.code === "under-stair-sealed")).toMatchObject({ severity: "info", message: expect.stringMatching(/no door or access panel/) });
  });
  it("is said to be part open when a wall goes, naming the side and the area", () => {
    const m = apply(house, [{ type: "delete_elements", ids: [ids.aEnd!], policy: "disconnect" } as Command]);
    expect(place(m, "under_stair")[0]!.text).toMatch(/leaves it part open: no wall for .* on the east side, [\d.]+ sq ft/);
  });
});

describe("a stated closet", () => {
  it("passes when the model closes it in and every face is lined, and says what R302.7 leaves out", async () => {
    const m = await restate({ spaces: [under(ids.aStair!)] });
    expect(place(m, "under_stair_enclosure")).toMatchObject([{ status: "met", section: "R302.7", closure: "lining" }]);
    expect(place(m, "under_stair")).toMatchObject([{ status: "met" }]);
    const said = read(m).findings.filter((f) => f.severity === "info");
    expect(said.find((f) => f.code === "under-stair-door")?.message).toMatch(/asks nothing of the door or panel itself/);
    expect(said.find((f) => f.code === "lining-fastening")?.message).toMatch(/not stated.*R302\.7 doesn't ask; R702\.3\.5/);
    const u = (await kit(m)).underStairs[0]!;
    expect(u).toMatchObject({ enclosed: true, gaps: [], doors: [{ id: ids.aDoor }] });
    // 2 ft 6 in. by 5 ft.
    expect(u.doors[0]!.area.value).toBeCloseTo(2.5 * 5 * 0.3048 ** 2, 4);
  });
  it("is left open by a wall that goes, and only the engineer's note says otherwise", async () => {
    const open = apply(house, [{ type: "delete_elements", ids: [ids.aEnd!], policy: "disconnect" } as Command]);
    const m = await restate({ spaces: [under(ids.aStair!)] }, open);
    expect(place(m, "under_stair_enclosure")).toMatchObject([{ status: "input", text: expect.stringMatching(/1 gap over .*: no wall for .* on the east side/) }]);
    expect(read(m).complete).toBe(false);
    expect((await kit(m)).underStairs[0]).toMatchObject({ enclosed: false, gaps: [{ kind: "no_wall", side: "east" }] });
    const noted = await restate({ spaces: [under(ids.aStair!)], decisions: [{ at: `${ids.aStair}/enclosure`, do: "noted", note: "closed by the pantry's cabinet wall", source }] }, open);
    expect(place(noted, "under_stair_enclosure")).toMatchObject([{ status: "noted" }]);
  });
  it("reports a hole, a board that stops short and fastening past its specification, through the kit's own units", async () => {
    const said = async (over: object) => place(await restate({ spaces: [under(ids.aStair!, { linings: [{ ...board, ...over }] })] }), "under_stair")[0]!;
    expect(await said({ holes: [{ at: "walls", what: "return grille", width: inch(14), height: inch(20) }] })).toMatchObject({ status: "input", text: expect.stringMatching(/return grille, 1\.9 sq ft/) });
    expect(await said({ top: ft(4) })).toMatchObject({ status: "input", text: expect.stringMatching(/over the board's top/) });
    const attachment = { fastener: "screw", spacingIn: 16, framingIn: 16, source };
    const specification = { text: "Specification 09 29 00", fastener: "screw", maxSpacingIn: 12, source };
    expect(await said({ attachment, specification })).toMatchObject({ status: "input", text: expect.stringMatching(/16" .* apart, over the 12"/) });
    expect(await said({ attachment: { ...attachment, spacingIn: 12 }, specification })).toMatchObject({ status: "met" });
  });
  it("believes the model's wall layers: board on both faces agrees, siding on the enclosed one doesn't", async () => {
    const layered = (set: string, thicknessMm: number, side?: string) => apply(house, [{ type: "set_element_values", elementIds: [ids.aFar!], values: { "material.layer_set": set, ...(side ? { "material.exterior_side": side } : {}) } } as Command, { type: "set_element_thickness", elementIds: [ids.aFar!], thicknessMm } as unknown as Command]);
    const at2 = async (m: ModelState) => place(await restate({ spaces: [under(ids.aStair!)] }, m), "under_stair")[0]!;
    expect(await at2(layered("architecture.int_partition_gypsum", 124))).toMatchObject({ status: "met" });
    // Oak outside, plaster inside: whichever face looks in, it isn't board.
    expect(await at2(layered("architecture.int_partition_oak_feature", 128, "left"))).toMatchObject({ status: "input", text: expect.stringMatching(/the model's own layers put .* on the north face/) });
  });
  it("asks for lining on a ceiling the model hangs in the closet", async () => {
    const m = await run(house, (ctx) => { building.ceiling(ctx, { level: ids.l1!, outline: box(12, 2.5, 15.5, 5.5), height: ft(6) }); });
    const c = read(await restate({ spaces: [under(ids.aStair!)] }, m)).underStairs[0]!.covers.find((x) => x.surface === "soffits")!;
    // The underside is 6 ft up (1828.8 mm) at 280.027/171.45 x (1828.8 + 215 - 171.45) = 3058 mm up the run, or 12.03 ft: 3.47 ft x 3 ft.
    expect(c.areaMm2! / 304.8 ** 2).toBeCloseTo(10.4, 1);
    expect(c.problem).toBe("nothing is stated to cover it");
  });
});

describe("a second stair", () => {
  it("keeps its own answer: the first stays met, and the second is asked about on its own", async () => {
    const two = await run(await restate({ spaces: [under(ids.aStair!)] }), (ctx) => stairWithCloset(ctx, 14, "b"));
    const by = (m: ModelState, kind: string) => Object.fromEntries(place(m, kind).map((p) => [p.key.split("/")[0], p.status]));
    expect(by(two, "under_stair")).toEqual({ [ids.aStair!]: "met", [ids.bStair!]: "input" });
    const open = apply(two, [{ type: "delete_elements", ids: [ids.bEnd!], policy: "disconnect" } as Command]);
    const both = await restate({ spaces: [under(ids.aStair!), under(ids.bStair!)] }, open);
    expect(by(both, "under_stair_enclosure")).toEqual({ [ids.aStair!]: "met", [ids.bStair!]: "input" });
  });
});

describe("a stated fireplace", () => {
  // The floor's hole runs from x = 24 to 28 and y = 6 to 9; its trimmers and headers stand just outside.
  const fireplace = (gapIn: { back: number; other: number }, over: object = {}): Space => {
    const [b, o] = [gapIn.back / 12, gapIn.other / 12];
    return { kind: "fireplace", id: "F1", level: ids.l1!, build: "masonry", outline: box(24 + o, 6 + o, 28 - o, 9 - b), back: at(26, 9 - b), top: ft(12), source, ...over } as Space;
  };
  it("takes 4 in. at its back and 2 in. elsewhere, reports framing nearer than either, and moves nothing", async () => {
    const clear = await restate({ spaces: [fireplace({ back: 4, other: 2 })] });
    expect(place(clear, "fireplace")).toMatchObject([{ status: "met", section: "R1001.11" }]);
    const back = await restate({ spaces: [fireplace({ back: 3, other: 2 })] });
    expect(place(back, "fireplace")).toMatchObject([{ status: "input", text: expect.stringMatching(/at 0'-3" \(76 mm\) where 0'-4" \(102 mm\) is asked for \(R1001\.11\)/) }]);
    expect(place(await restate({ spaces: [fireplace({ back: 4, other: 1 })] }), "fireplace")).toMatchObject([{ status: "input", text: expect.stringMatching(/at 0'-1" .* where 0'-2"/) }]);
    const others = (m: ModelState) => Object.values(m.elements).filter((e) => e.id !== ids.fb).map((e) => JSON.stringify(e)).sort();
    expect(others(back)).toEqual(others(clear));
  });
  it("factory-built, checks nothing without its listing", async () => {
    expect(place(await restate({ spaces: [fireplace({ back: 4, other: 2 }, { build: "factory_built" })] }), "fireplace")).toMatchObject([{ status: "input", section: "R1004.1", text: expect.stringMatching(/no listing stated/) }]);
    expect(place(await restate({ spaces: [fireplace({ back: 1, other: 1 }, { build: "factory_built", listing: { text: "a listed fireplace", clearanceIn: 1, source } })] }), "fireplace")).toMatchObject([{ status: "met", section: "R1004.1" }]);
  });
  it("reports a pipe standing in its clearance", async () => {
    let id = "";
    const m = await run(await restate({ spaces: [fireplace({ back: 4, other: 2 })] }), (ctx) => {
      id = routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(0.5), "copper"), system: { id: "dcw-f", kind: "domestic_cold_water", name: "f" }, height: ft(1), points: [{ ...at(26, 8.83), height: ft(1) }, { ...at(26, 8.83), height: ft(6) }] }).segment(1);
    });
    expect(services(m).filter((f) => f.elementIds.includes(id)).map((f) => f.message)).toEqual([expect.stringMatching(/stands inside the clearance round fireplace F1 \(R1001\.11\)/)]);
  });
});

describe("draftstops (R302.12)", () => {
  /** Two floors at one level, 40 ft x 15 ft each, against each other or 5 ft apart; and one of 70 ft. */
  const floors = (ctx: ScriptContext, spans: readonly [number, number][]) => {
    const l3 = building.level(ctx, { name: "L3", elevation: ft(40) });
    const l4 = building.level(ctx, { name: "L4", elevation: ft(49) });
    return spans.map(([x0, x1]) => {
      const wall = (y: number) => building.wall(ctx, { level: l3, from: at(100 + x0, y), to: at(100 + x1, y), thickness: inch(5.5), height: inch(98) });
      return structural.frameFloor(ctx, { floor: building.floor(ctx, { level: l4, thickness: inch(0.75), points: box(100 + x0, 0, 100 + x1, 15) }), joistSize: "2x10", spacing: inch(16), direction: 90, supports: [wall(0), wall(15)] });
    });
  };
  const said = (framing: string, over: object = {}) => ({ framing, members: "open_web" as const, ceiling: "suspended" as const, source, ...over });
  it("takes 1/2 in. gypsum board and 3/8 in. panel, refuses thinner, and says when the material isn't stated", async () => {
    let big = "";
    const m = await run(house, (ctx) => { [big] = floors(ctx, [[0, 70]]) as [string]; });
    const laid = (draftstop?: object) => restate({ framing: [ids.wall!, ids.floor!, big], floors: [said(big, draftstop ? { draftstop: { source, ...draftstop } } : {})], decisions: [{ at: `${big}/draftstop`, do: "block", note: "usable space above and below", source }] }, m);
    const status = async (d?: object) => place(await laid(d), "draftstop").map((p) => p.status);
    expect(await status({ material: "gypsum_board", thicknessIn: 0.5 })).toEqual(["blocked"]);
    expect(await status({ material: "wood_structural_panel", thicknessIn: 0.375 })).toEqual(["blocked"]);
    expect(await status({ material: "gypsum_board", thicknessIn: 0.375 })).toEqual(["input"]);
    expect(await status({ material: "wood_structural_panel", thicknessIn: 0.3125 })).toEqual(["input"]);
    const quiet = await laid();
    expect(read(quiet).findings.map((f) => f.code)).toContain("draftstop-material");
    // A duct's worth of pipe along the joist space crosses the one draftstop near the middle.
    let id = "";
    const crossed = await run(quiet, (ctx) => { id = routes.along(ctx, { level: ids.l2!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "dcw-d", kind: "domestic_cold_water", name: "d" }, height: ft(39.5), points: [{ ...at(130, 7), height: ft(39.5) }, { ...at(140, 7), height: ft(39.5) }] }).segment(1); });
    expect(services(crossed).filter((f) => f.elementIds.includes(id)).map((f) => f.message)).toEqual([expect.stringMatching(/passes through a draftstop.*R302\.12\.1/)]);
  });
  it("adds up floors framed side by side at one level, and not ones that stand apart", async () => {
    const asked = async (spans: readonly [number, number][]) => { let set: string[] = []; const m = await run(house, (ctx) => { set = floors(ctx, spans); }); return place(await restate({ framing: [ids.wall!, ids.floor!, ...set] }, m), "draftstop"); };
    expect(await asked([[0, 40], [40, 80]])).toMatchObject([{ status: "input", text: expect.stringMatching(/side by side, 1200 sq ft together/) }]);
    expect(await asked([[0, 40], [45, 85]])).toEqual([]);
    // 30 + 30 ft: 900 sq ft, under the limit.
    expect(await asked([[0, 30], [30, 60]])).toEqual([]);
  });
});

describe("a listing in the model", () => {
  const key = () => `chase:V1/${ids.floor}`;
  const spaces = (): Space[] => [{ kind: "chase", id: "V1", level: ids.l1!, outline: box(24.5, 6.5, 27.5, 8.5), rating: { text: "1 hour", source }, source }];
  const listing = (over: Partial<Listing> = {}): Listing => ({ id: "A1", kind: "shaft", covers: [key()], design: "TEST 000", document: "test listing", standard: "UL 263", hours: 1, permits: { host: "wall_or_floor", constructions: ["2x4 studs"] }, built: { construction: "2x4 studs" }, limits: "test limits", matched: { text: "compared", source, on: "2026-06-01" }, source, ...over } as Listing);
  const chase = (m: ModelState) => place(m, "chase").map((p) => p.status);
  it("goes out of date when it is edited and not compared again, and comes back when it is", async () => {
    const good = await restate({ spaces: spaces(), assemblies: [listing()] });
    expect(chase(good)).toEqual(["noted"]);
    // Stated again just as it was: nothing changes.
    expect(chase(await restate({ spaces: spaces(), assemblies: [listing()] }, good))).toEqual(["noted"]);
    const edited = await restate({ spaces: spaces(), assemblies: [listing({ limits: "other limits" })] }, good);
    expect(chase(edited)).toEqual(["input"]);
    expect(read(edited).findings.find((f) => f.code === "input-chase")?.message).toMatch(/changed after it was compared/);
    expect((await kit(edited)).assemblies).toMatchObject([{ id: "A1", outOfDate: [expect.stringMatching(/changed after it was compared/)] }]);
    expect(chase(await restate({ spaces: spaces(), assemblies: [listing({ limits: "other limits", matched: { text: "compared again", source } })] }, edited))).toEqual(["noted"]);
  });
  it("runs out by the day the set is issued for", async () => {
    const until = (asOf: string) => restate({ asOf, spaces: spaces(), assemblies: [listing({ expires: "2026-12-31" })] });
    expect(chase(await until("2026-12-31"))).toEqual(["noted"]);
    expect(chase(await until("2027-01-01"))).toEqual(["input"]);
    // One that covers a pipe is said to be out of date before the pipe is met.
    const m = await restate({ asOf: "2027-01-01", assemblies: [listing({ covers: [ids.deck!], expires: "2026-12-31" })] });
    expect(codes(m)).toContain("assembly-stale");
  });
  it("leaves no listing, lining or fastening in a guest's copy", async () => {
    const m = await restate({ spaces: [...spaces(), under(ids.aStair!, { linings: [{ ...board, attachment: { fastener: "screw", spacingIn: 12, source: "SECRET-SPEC" } }] })], assemblies: [listing()] });
    expect(JSON.stringify(m)).toMatch(/SECRET-SPEC/);
    expect(JSON.stringify(playCopy(m).model)).not.toMatch(/SECRET-SPEC|TEST 000|2x4 studs/);
  });
});

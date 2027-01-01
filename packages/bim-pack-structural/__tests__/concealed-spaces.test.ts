/**
 * @jest-environment node
 *
 * Concealed spaces the engineer states (IRC 2021 R302.11 items 2, 3, 5 and 6, R1003.18, R1003.19, R1005.1), on a
 * small house built here, with the space under a stair (R302.7) and listed assemblies supplied for a rated chase
 * (R302.4). Counts, gaps and areas are worked by hand from its layout.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, executeCommand, visibleViewLevelElements, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type FireBlockingSpec, type ScriptContext } from "@permitzip/bim-script";
import { assemblyProblems, chimneyClearance, corniceCrossings, FIRE_BLOCKING_PLAN_GRAPHICS, fireBlockingOf, fireBlockingSheetSpec, headroomUnder, outlineGap, placeStringerBlocks, planFireBlockingSave, ratingHours, stairShapeOf, stampComparisons, undersideArea, woodOrderOf, type ListedAssembly, type StairShape } from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;
type Space = NonNullable<FireBlockingSpec["spaces"]>[number];
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations", "elements:ceilings"];
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

describe("the geometry", () => {
  it("measures the gap between two outlines, 0 where they touch, cross or one holds the other", () => {
    const a = rect(0, 0, 100, 100);
    expect(outlineGap(a, rect(150, 0, 200, 100))).toBe(50);
    expect(outlineGap(a, rect(130, 140, 200, 200))).toBeCloseTo(50, 6);
    expect([rect(100, 0, 200, 100), rect(-50, 40, 150, 60), rect(20, 20, 30, 30), rect(-50, -50, 200, 200)].map((b) => outlineGap(a, b))).toEqual([0, 0, 0, 0]);
  });
  // One run of 10 treads, 11 in. each, risers of 7 in.: its slope is sqrt(11² + 7²) / 11 = 1.18532.
  const flight = { start: { x: 0, y: 0 }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, widthMm: 36 * 25.4, runMm: 110 * 25.4, treadMm: 11 * 25.4, riserMm: 7 * 25.4, z0: 0, z1: 77 * 25.4, drawnDropMm: 215 };
  const shape: StairShape = { flights: [flight], landings: [], baseMm: 0 };
  it("places stringer blocks at each end of a run: 15.75 in. long in a 36 in. stair on 3 stringers, 6 in. high at the foot", () => {
    const laid = placeStringerBlocks(shape, 3, "2x12");
    if ("refused" in laid) throw new Error(laid.refused);
    expect(laid.blocks.map((b) => [b.key, Math.round((b.lengthMm / 25.4) * 100) / 100])).toEqual([["run1/bottom/1", 15.75], ["run1/bottom/2", 15.75], ["run1/top/1", 15.75], ["run1/top/2", 15.75]]);
    const [foot, , head] = laid.blocks;
    // The foot: a 7 in. riser less the 1 in. tread. The head: 11.25 in. x 1.18532 = 13.335 in. plumb, less the 7 in. riser.
    expect([foot!.z0, foot!.z1].map((z) => Math.round((z / 25.4) * 100) / 100)).toEqual([0, 6]);
    expect((head!.z1 - head!.z0) / 25.4).toBeCloseTo(6.335, 2);
    expect(head!.z1 / 25.4).toBeCloseTo(69, 6);
    // Between the outer stringers, on either side of the middle one.
    expect(laid.blocks.slice(0, 2).map((b) => [Math.max(...b.outline.map((p) => p.y)), Math.min(...b.outline.map((p) => p.y))].map((y) => Math.round((y / 25.4) * 100) / 100))).toEqual([[16.5, 0.75], [-0.75, -16.5]]);
  });
  it("refuses stringers with no room between them, or too shallow to block under the last tread", () => {
    expect(placeStringerBlocks({ ...shape, flights: [{ ...flight, widthMm: 50 }] }, 2, "2x12")).toEqual({ refused: expect.stringMatching(/no room for 2/) });
    // 7.25 in. x 1.18532 = 8.59 in. plumb, 1.59 in. past the riser; an 8 in. riser leaves less than a block.
    expect(placeStringerBlocks({ ...shape, flights: [{ ...flight, riserMm: 8 * 25.4 }] }, 3, "2x8")).toEqual({ refused: expect.stringMatching(/no depth to block under the top tread/) });
  });
  it("measures the space under a stair: its headroom, and the sloped surface over it", () => {
    // Under the end of the run: 7 + 70 - 1 - 13.335 = 62.665 in.; at the foot it is down on the floor; past the side, none.
    expect(headroomUnder(shape, { x: 110 * 25.4, y: 0 }, "2x12")! / 25.4).toBeCloseTo(62.665, 2);
    expect(headroomUnder(shape, { x: 10, y: 0 }, "2x12")).toBe(0);
    expect(headroomUnder(shape, { x: 100, y: 5000 }, "2x12")).toBeNull();
    // The underside leaves the floor 7.335 / 7 x 11 = 11.527 in. along: (110 - 11.527) x 1.18532 x 36 = 4202 sq in.
    expect(undersideArea(shape, "2x12") / 645.16).toBeCloseTo(4202, -1);
  });
  const [listed] = stampComparisons([{ id: "A1", kind: "shaft", covers: ["chase:V1"], design: "TEST 000", document: "test listing", standard: "ASTM E119", hours: 1, permits: { host: "wall_or_floor", constructions: ["wood frame"] }, limits: "test limits", built: { construction: "wood frame" }, matched: { text: "compared", source: "test" }, source: "test" }]) as [ListedAssembly];
  /** Compared again: the comparison takes the digest of the listing as it now is. */
  const again = (a: ListedAssembly): ListedAssembly => stampComparisons([{ ...a, matched: { text: "compared again", source: "test" } }])[0]!;
  it("reads hours only as they are written, and takes a listing only where it fits", () => {
    expect(["1 HR", "2-hour", "0.5 h", "rated"].map(ratingHours)).toEqual([1, 2, 0.5, null]);
    expect(["wall: 1-1/2 hour", "wall 2", "not 2 hr", "-1 hour", "1 h partition"].map(ratingHours)).toEqual([1.5, null, null, null, 1]);
    expect(["1h or 2h", "0 hours", "1-2 hours", "45 min rated floor"].map(ratingHours)).toEqual([null, null, null, 0.75]);
    expect(["1/2 HR", "1-1/2 hour", "45 min", "2", "90", "1 hour shaft", "NR"].map(ratingHours)).toEqual([0.5, 1.5, 0.75, 2, null, 1, null]);
    const shaft = { kind: "shaft", host: "floor", rating: "1 hour", sizeIn: null } as const;
    expect(assemblyProblems(listed, shaft)).toEqual([]);
    expect(assemblyProblems(listed, { ...shaft, rating: "2 hour" })).toEqual([expect.stringMatching(/listed for 1 h and 2 h is asked for/)]);
    expect(assemblyProblems(again({ ...listed, standard: "UL 1479" }), shaft)).toEqual([expect.stringMatching(/tests firestops/)]);
    const { matched: _, ...unread } = listed;
    expect(assemblyProblems(unread, shaft)).toEqual([expect.stringMatching(/nobody is stated to have compared/)]);
    const stop = again({ ...listed, kind: "penetration", standard: "ASTM E814", permits: { host: "wall", constructions: ["wood frame"], penetrant: { what: "copper pipe", maxIn: 2, materials: ["copper"] }, annularIn: { min: 0, max: 0.5 }, insulationIn: { min: 0, max: 0 }, sleeve: "not_permitted" }, builtAnnularIn: 0.25, built: { construction: "wood frame", material: "copper", insulationIn: 0, sleeve: false } });
    const pipe = { kind: "penetration", host: "wall", rating: "1 HR", sizeIn: 1.125 } as const;
    expect(assemblyProblems(stop, pipe)).toEqual([]);
    expect(assemblyProblems(stop, { ...pipe, sizeIn: 4.5 })).toEqual([expect.stringMatching(/allows 2" \(50.8 mm\) across and 4.5" \(114.3 mm\) is drawn/)]);
    expect(assemblyProblems({ ...stop, builtAnnularIn: 0.75 }, pipe)).toEqual([expect.stringMatching(/gap of 0" .* to 0.5" .* and 0.75"/)]);
    expect(assemblyProblems(stop, { ...pipe, host: "floor" })).toEqual([expect.stringMatching(/listed for a wall, not a floor/)]);
  });
  it("takes a chimney's clearance from R1003.18, or from its listing, and has none for a factory-built one without a listing", () => {
    const listing = { text: "a listed one", clearanceIn: 0.5, source: "test" };
    expect(chimneyClearance({ build: "masonry", stands: "interior" })).toEqual({ mm: 50.8, section: "R1003.18" });
    expect(chimneyClearance({ build: "masonry", stands: "outside" })).toEqual({ mm: 25.4, section: "R1003.18" });
    expect(chimneyClearance({ build: "masonry", stands: "interior", listing })).toEqual({ mm: 12.7, section: "R1003.18 exception 1" });
    expect(chimneyClearance({ build: "factory_built", stands: "interior", listing })).toEqual({ mm: 12.7, section: "R1005.1" });
    expect(chimneyClearance({ build: "factory_built", stands: "interior" })).toBeNull();
  });
  it("finds the cornice at each roof edge the units' line leaves by, and its overhang; an end inside the roof is none", () => {
    const roof = rect(0, 0, 1000, 800);
    const walls = [{ a: { x: 100, y: 100 }, b: { x: 900, y: 100 }, half: 50 }, { a: { x: 100, y: 650 }, b: { x: 900, y: 650 }, half: 50 }];
    expect(corniceCrossings(roof, { x: 500, y: -10 }, { x: 500, y: 900 }, walls)).toEqual([{ at: { x: 500, y: 0 }, overhangMm: 50 }, { at: { x: 500, y: 800 }, overhangMm: 100 }]);
    expect(corniceCrossings(roof, { x: 500, y: -10 }, { x: 500, y: 400 }, walls)).toHaveLength(1);
    expect(corniceCrossings(roof, { x: 500, y: -10 }, { x: 500, y: 900 }, [])[0]?.overhangMm).toBeNull();
    expect(corniceCrossings(roof, { x: 2000, y: 0 }, { x: 2000, y: 900 }, walls)).toEqual([]);
  });
});

// 24 ft x 16 ft, Level 2 at 9 ft. South and north walls carry 2x10 joists; a 28 in. square hole takes a 24 in. chimney.
const empty = (): ModelState => ({ modelId: "concealed", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:spaces" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
/** A square chimney of this many inches, in the middle of the hole. */
const square = (sideIn: number) => { const h = sideIn / 24; return box(16 - h, 8 - h, 16 + h, 8 + h); };
const ids: Record<string, string> = {};
const base = (over: Partial<FireBlockingSpec> = {}): FireBlockingSpec => ({
  framing: [ids.south!, ids.north!, ids.floor!, ids.roof!], dwelling: { kind: "one_family", source: "test program" }, material: { kind: "lumber_2x", source: "test specification" },
  amendments: { text: "none", source: "test ordinance" }, ...over,
});
let house: ModelState;

beforeAll(async () => {
  house = await run(apply(empty(), [{
    type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
    inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test adoption record" }], reasoning: "test", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
  } as Command]), (ctx) => {
    const l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(24, y), thickness: inch(5.5), height: inch(98) });
    const [south, north] = [wall(0), wall(16)];
    const h = 28 / 24;
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: box(0, 0, 24, 16), holes: [box(16 - h, 8 - h, 16 + h, 8 + h)] });
    ids.floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [north, south], headerPlies: 2, trimmerPlies: 2 });
    const settings = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;
    ids.south = structural.frameWall(ctx, { wall: south, ...settings });
    ids.north = structural.frameWall(ctx, { wall: north, ...settings });
    ids.stair = building.stair(ctx, { level: l1, from: at(2, 4), to: at(2 + (15 * 280) / 304.8, 4), width: ft(3) });
    const roof = building.roof(ctx, { level: l2, points: [at(0, -1), at(24, -1), at(24, 17), at(0, 17)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(108) });
    ids.roof = structural.frameRoof(ctx, { roof, rafterSize: "2x8", spacing: inch(16), supports: [south, north], ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), inch(285)], postSize: "6x6", postBase: ft(9) } });
    ids.l1 = l1; ids.l2 = l2;
  });
  house = await run(house, (ctx) => { ids.fb = structural.fireBlocking(ctx, base()); });
}, 60_000);
const read = (m: ModelState) => fireBlockingOf(m.elements, m.elements[ids.fb!]!)!;
const restate = (over: Partial<FireBlockingSpec>, m = house) => run(m, (ctx) => { structural.fireBlocking(ctx, { ...base(over), id: ids.fb! }); });
const codes = (m: ModelState) => read(m).findings.filter((f) => f.severity !== "info").map((f) => f.code);
const place = (m: ModelState, kind: string) => read(m).places.filter((p) => p.kind === kind);
const source = "test statement";

describe("a stated soffit", () => {
  // 2 ft of soffit off the south wall from 2 ft to 10 ft along it, 7 ft up.
  const soffit = (over: object = {}): Space => ({ kind: "soffit", id: "K1", level: ids.l1!, what: "soffit", outline: box(2, 0.23, 10, 2.23), underside: ft(7), source, ...over } as Space);
  it("asks about the stud spaces behind it, and cuts a block in each when told to", async () => {
    const asked = await restate({ spaces: [soffit()] });
    const [p] = place(asked, "soffit");
    expect(p).toMatchObject({ status: "input", section: "R302.11(2)", closure: "fireblocking", key: `${ids.south}/soffit:K1/underside` });
    expect(codes(asked)).toContain("input-soffit");
    const done = await restate({ spaces: [soffit()], decisions: [{ at: p!.key, do: "block", source }] });
    // Studs at 16 in.: the spaces from 16 in. to 128 in., the end two half behind it, number 7.
    expect(place(done, "soffit")).toMatchObject([{ status: "blocked", spaces: 7 }]);
    expect(read(done).blocks).toHaveLength(7);
    expect(read(done).blocks.every((b) => Math.abs(b.z0 - 84 * 25.4) < 0.1 && b.size === "2x6")).toBe(true);
  });
  it("asks at its top too where wall carries on over it, takes the engineer's word, and says when it meets no wall", async () => {
    const both = await restate({ spaces: [soffit({ top: ft(7.5) })], decisions: [{ at: `${ids.south}/soffit:K1/top`, do: "noted", note: "1/2 in gypsum board runs up behind it", source }] });
    expect(place(both, "soffit").map((p) => p.status)).toEqual(["input", "noted"]);
    expect(codes(await restate({ spaces: [soffit({ outline: box(2, 5, 10, 7) })] }))).toContain("space-meets-nothing");
  });
});

describe("stated stringers", () => {
  it("put blocks at the top and bottom of the run in the cut list and the lumber list, and none where the underside is open", async () => {
    const spaces = (underside: "closed" | "open"): Space[] => [{ kind: "stringers", stair: ids.stair!, count: 3, size: "2x12", underside, source }];
    const closed = await restate({ spaces: spaces("closed") });
    expect(place(closed, "stairs")).toMatchObject([{ status: "blocked", spaces: 4, section: "R302.11(3)" }]);
    expect(read(closed).blocks.map((b) => [b.size, b.stairId, Math.round(b.lengthMm / 25.4 * 100) / 100])).toEqual(Array(4).fill(["2x12", ids.stair, 15.75]));
    // The foot on Level 1, the head just under Level 2: each on one plan, neither on both.
    const marks = (levelId: string) => FIRE_BLOCKING_PLAN_GRAPHICS.planGraphics(closed.elements[ids.fb!]!, { elements: closed.elements, levelId, detail: "medium" } as never)!.filter((g) => g.form === "polyline" && g.closed).length;
    expect([marks(ids.l1!), marks(ids.l2!)]).toEqual([2, 2]);
    expect(woodOrderOf(closed.elements, [ids.fb!]).cuts).toMatchObject([{ size: "2x12", count: 4 }]);
    expect(place(await restate({ spaces: spaces("open") }), "stairs")).toMatchObject([{ status: "met" }]);
  });
  it("can't be answered by asking for blocks where none can be cut", async () => {
    const m = await restate({ decisions: [{ at: `${ids.stair}/stairs`, do: "block", source }] });
    expect(place(m, "stairs")).toMatchObject([{ status: "input" }]);
    expect(read(m).findings.find((f) => f.code === "input-stairs")?.message).toMatch(/No block is cut here/);
  });
});

describe("stairs of two runs, and more than one stair", () => {
  const strings = (stair: string): Space => ({ kind: "stringers", stair, count: 3, size: "2x12", underside: "closed", source });
  const build = (ctx: ScriptContext, form: "l_shape" | "u_shape", x: number) => {
    // Draw the first seven treads to the turn, with the landing and return
    // present from the start. A five-foot straight stair is not this fixture.
    return building.stair(ctx, { level: ids.l1!, from: at(x, 7), to: at(x + (7 * 280) / 304.8, 7), width: ft(3), form, risers: 16 });
  };
  it.each(["l_shape", "u_shape"] as const)("block both runs of an %s stair, the second from its landing", async (form) => {
    let id = "";
    const m = await restate({ spaces: [strings(ids.stair!)] }, await run(house, (ctx) => { id = build(ctx, form, 2); }));
    const both = await restate({ spaces: [strings(ids.stair!), strings(id)] }, m);
    const mine = read(both).blocks.filter((b) => b.stairId === id);
    expect(place(both, "stairs").map((p) => [p.status, p.spaces]).sort()).toEqual([["blocked", 4], ["blocked", 8]]);
    // 16 risers of 6.75 in.: the landing is 8 risers up, and the second run's lower blocks stand on it.
    expect([...new Set(mine.filter((b) => b.key.includes("/run2/bottom/")).map((b) => Math.round(b.z0 / 25.4)))]).toEqual([54]);
    expect(new Set(read(both).blocks.map((b) => b.id)).size).toBe(12);
    // Saved, each is a part of its own size, and the set draws none itself.
    const plan = planFireBlockingSave(both.elements, both.elements[ids.fb!]!);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.placed).toHaveLength(12);
    const saved = apply(both, plan.commands);
    expect(read(saved)).toMatchObject({ saved: true, stale: false });
    // The stair changes: the saved blocks are out of date, and say so.
    expect(read(apply(saved, [{ type: "set_element_values", elementIds: [id], values: { "architecture.risers": 18 } } as Command])).stale).toBe(true);
  });
});

describe("the space under a stair (R302.7)", () => {
  const board = (covers: readonly ("walls" | "underside" | "soffits")[], over: object = {}) => ({ covers: [...covers], material: "gypsum_board" as const, thicknessIn: 0.5, side: "enclosed" as const, source, ...over });
  const inside = () => box(8.861, 2.5, 14.861, 5.5);
  const under = (over: object = {}): Space => ({ kind: "under_stair", stair: ids.stair!, space: "accessed", outline: inside(), source, ...over } as Space);
  let closet: ModelState;
  beforeAll(async () => {
    // The stair is drawn 15 treads of 280 mm, 13.78 ft from its foot at 2 ft. Along its north side from
    // 8.861 ft to 14.861 ft, and across under it there, so a foot of open space is left past the wall; a 2 ft x 4 ft door near the high end.
    closet = await run(house, (ctx) => {
      ids.side = building.wall(ctx, { level: ids.l1!, from: at(8.861, 5.6875), to: at(14.861, 5.6875), thickness: inch(4.5), height: ft(8) });
      ids.head = building.wall(ctx, { level: ids.l1!, from: at(15.049, 2.5), to: at(15.049, 5.5), thickness: inch(4.5), height: ft(8) });
      ids.hatch = building.door(ctx, { wall: ids.side, along: ft(4.5), width: ft(2), height: ft(4), mark: "U1" });
    });
  }, 60_000);
  it("is asked about where the model has a door into it, and fireblocking alone doesn't answer", async () => {
    const m = await restate({ spaces: [{ kind: "stringers", stair: ids.stair!, count: 3, size: "2x12", underside: "closed", source }] }, closet);
    expect(place(m, "stairs")).toMatchObject([{ status: "blocked" }]);
    expect(place(m, "under_stair")).toMatchObject([{ status: "input", section: "R302.7", closure: "lining", ids: [ids.stair, ids.hatch] }]);
    expect(place(house, "under_stair")).toEqual([]);
  });
  it("asks for 1/2 in. gypsum board on the enclosed side of the walls, the underside and any soffits", async () => {
    const said = async (over: object) => place(await restate({ spaces: [under(over)] }, closet), "under_stair")[0]!;
    expect(await said({})).toMatchObject({ status: "input", text: expect.stringMatching(/walls, nothing is stated.*underside, nothing is stated/) });
    expect(await said({ linings: [board(["walls"])] })).toMatchObject({ status: "input", text: expect.stringMatching(/: underside, nothing/) });
    expect(await said({ linings: [board(["walls", "underside"], { side: "outer" })] })).toMatchObject({ status: "input", text: expect.stringMatching(/on the outer side/) });
    expect(await said({ linings: [board(["walls", "underside"], { thicknessIn: 0.375 })] })).toMatchObject({ status: "input", text: expect.stringMatching(/3\/8" \(9.5 mm\) thick, under the 1\/2"/) });
    expect(await said({ linings: [board(["walls", "underside"], { material: "other", text: "plywood" })] })).toMatchObject({ status: "input", text: expect.stringMatching(/lined with plywood/) });
    expect(await said({ linings: [board(["walls", "underside"])] })).toMatchObject({ status: "met" });
    expect(await said({ soffits: true, linings: [board(["walls", "underside"])] })).toMatchObject({ status: "input", text: expect.stringMatching(/soffits, nothing/) });
    expect(await said({ amended: { text: "5/8 in Type X", thicknessIn: 0.625, source }, linings: [board(["walls", "underside"])] })).toMatchObject({ status: "input", text: expect.stringMatching(/under the 5\/8"/) });
    // It is never called a rating.
    expect((await said({ linings: [board(["walls", "underside"])] })).text).not.toMatch(/hour|rated|rating/i);
  });
  it("measures the faces that look into the space, less the door", async () => {
    const m = await restate({ spaces: [under({ linings: [board(["walls", "underside"])] }), { kind: "stringers", stair: ids.stair!, count: 3, size: "2x12", underside: "closed", source }] }, closet);
    const u = read(m).underStairs[0]!;
    expect(u.faces.map((f) => [f.wall, f.faces, f.access]).sort()).toEqual([[ids.head, "west", []], [ids.side, "south", [ids.hatch]]].sort());
    const shape = stairShapeOf(m.elements, m.elements[ids.stair!]!)!;
    const h = (x: number) => headroomUnder(shape, { x: x * 304.8, y: 4 * 304.8 }, "2x12")!;
    // The side wall is a trapezoid 6 ft long, less a door 2 ft x 4 ft (cut by the slope where that is lower).
    const door = Array.from({ length: 200 }, (_, i) => Math.min(4 * 304.8, h(12.361 + (i + 0.5) / 100))).reduce((a, b) => a + b, 0) * 3.048;
    expect(u.faces.find((x) => x.wall === ids.side)!.areaMm2 / (((h(8.861) + h(14.861)) / 2) * 6 * 304.8 - door)).toBeCloseTo(1, 2);
    // The underside over the closet: 6 ft up the slope, 3 ft wide.
    const up = shape.flights[0]!;
    expect(u.covers.find((c) => c.surface === "underside")!.areaMm2! / (18 * 304.8 ** 2 * Math.hypot(up.treadMm, up.riserMm) / up.treadMm)).toBeCloseTo(1, 1);
    // Without its outline, the space past the head wall is taken in too, and that wall's far face with it.
    const all = read(await restate({ spaces: [{ kind: "under_stair", stair: ids.stair!, space: "accessed", source }] }, closet)).underStairs[0]!;
    expect(all.faces.filter((f) => f.wall === ids.head).map((f) => f.faces).sort()).toEqual(["east", "west"]);
  });
  it("follows the door: stated sealed with one in the model, or stated accessed with none, is said", async () => {
    expect(place(await restate({ spaces: [under({ space: "sealed" })] }, closet), "under_stair")).toMatchObject([{ status: "input", text: expect.stringMatching(/stated sealed.*and the model has/) }]);
    const shut = apply(closet, [{ type: "delete_elements", ids: [ids.hatch!], policy: "disconnect" } as Command]);
    expect(place(await restate({ spaces: [under({ space: "sealed" })] }, shut), "under_stair")).toMatchObject([{ status: "met" }]);
    expect(codes(await restate({ spaces: [under({ linings: [board(["walls", "underside"])] })] }, shut))).toContain("access-lost");
    // Moved to the low end, clear of the space: the same door is no way in.
    expect(place(await restate({ spaces: [under({ space: "open" })] }), "under_stair")).toMatchObject([{ status: "met" }]);
  });
  it("draws the lined faces on the stair's own plan, and lists them by wall and side", async () => {
    const m = await restate({ spaces: [under({ linings: [board(["walls", "underside"])] })] }, closet);
    const plan = (levelId: string) => FIRE_BLOCKING_PLAN_GRAPHICS.planGraphics(m.elements[ids.fb!]!, { elements: m.elements, levelId, detail: "medium" } as never)!;
    expect(plan(ids.l1!).filter((g) => g.form === "line" && g.pen === "wide")).toHaveLength(2);
    expect(plan(ids.l1!).flatMap((g) => (g.form === "text" ? [g.text] : []))).toEqual(["GAP 1", "GAP 2", "UNDER STAIR (R302.7)", "1/2\" GYPSUM BOARD INSIDE"]);
    expect(plan(ids.l2!).filter((g) => g.form === "text")).toEqual([]);
    const spec = fireBlockingSheetSpec(m, { subjectId: ids.fb! } as never);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.find((x) => x.title.startsWith("Lining under stairs"))?.rows.map((r) => r[0])).toEqual([`${ids.stair}: walls`, `${ids.stair}: underside`]);
  });
});

describe("a stated chimney", () => {
  const chimney = (sideIn: number, over: object = {}): Space => ({ kind: "chimney", id: "CH1", level: ids.l1!, build: "masonry", stands: "interior", outline: square(sideIn), top: ft(17), source, ...over } as Space);
  const closure = { material: "26 gauge sheet steel", noncombustible: true, fastened: true, support: "metal_strips", source } as const;
  it("clear of the framing by 2 in. and closed with noncombustible material: 1.44 sq ft round it, and no lumber", async () => {
    const m = await restate({ spaces: [chimney(24, { closure })] });
    // 28 in. square less 24 in. square: 208 sq in.
    expect(read(m).chimneyRings).toMatchObject([{ material: "26 gauge sheet steel", areaMm2: expect.closeTo(208 * 25.4 * 25.4, 0) }]);
    expect(place(m, "chimney")).toMatchObject([{ status: "blocked", closure: "noncombustible", section: "R302.11(5), R1003.19" }]);
    expect(codes(m).filter((c) => c.startsWith("chimney"))).toEqual([]);
    expect(read(m).blocks).toEqual([]);
  });
  it("an inch larger each way, reports the framing inside its clearance, and moves nothing", async () => {
    const before = await restate({ spaces: [chimney(24, { closure })] });
    const m = await restate({ spaces: [chimney(26, { closure })] });
    const f = read(m).findings.find((x) => x.code === "chimney-clearance");
    expect(f?.message).toMatch(/needs 0'-2" \(51 mm\) clear of framing \(R1003.18\).*at 0'-1" \(25 mm\)\. Nothing is moved/);
    const others = (x: ModelState) => Object.values(x.elements).filter((e) => e.id !== ids.fb).map((e) => JSON.stringify(e)).sort();
    expect(others(m)).toEqual(others(before));
    // A listed lining's own clearance is used instead (R1003.18 exception 1).
    expect(codes(await restate({ spaces: [chimney(26, { closure, listing: { text: "listed lining system", clearanceIn: 0.5, source } })] }))).not.toContain("chimney-clearance");
  });
  it("asks for its closure, and won't take lumber", async () => {
    const open = await restate({ spaces: [chimney(24)] });
    const [p] = place(open, "chimney");
    expect(p).toMatchObject({ status: "input", key: `chimney:CH1/${ids.floor}` });
    const lumber = await restate({ spaces: [chimney(24)], decisions: [{ at: p!.key, do: "block", source }] });
    expect(place(lumber, "chimney")).toMatchObject([{ status: "input" }]);
    expect(read(lumber).blocks).toEqual([]);
  });
  it("factory-built, checks nothing without its listing, and takes only the listing's own part", async () => {
    const listing = { text: "listed factory-built chimney", clearanceIn: 2, source };
    const none = await restate({ spaces: [chimney(24, { build: "factory_built", closure })] });
    expect(codes(none)).toEqual(expect.arrayContaining(["chimney-listing", "input-chimney"]));
    expect(place(await restate({ spaces: [chimney(24, { build: "factory_built", listing, closure })] }), "chimney")).toMatchObject([{ status: "input" }]);
    expect(place(await restate({ spaces: [chimney(24, { build: "factory_built", listing, closure: { ...closure, support: "listed_part" } })] }), "chimney")).toMatchObject([{ status: "blocked" }]);
  });
  it("closes the space at a ceiling it passes through too, and says that ceiling has no opening round it", async () => {
    const m = await run(house, (ctx) => { ids.ceiling = building.ceiling(ctx, { level: ids.l1!, outline: box(13, 5, 19, 11), height: ft(7) }); });
    const r = await restate({ spaces: [chimney(24, { closure })] }, m);
    expect(place(r, "chimney").map((p) => p.key).sort()).toEqual([`chimney:CH1/${ids.ceiling}`, `chimney:CH1/${ids.floor}`].sort());
    expect(read(r).findings.filter((f) => f.code === "chimney-no-opening").map((f) => f.message)).toEqual([expect.stringMatching(/ceiling .* has no opening round the whole chimney/)]);
  });
  it("says when the floor has no opening round it", async () => {
    expect(codes(await restate({ spaces: [chimney(24, { outline: box(4, 9, 6, 11), closure })] }))).toEqual(expect.arrayContaining(["chimney-no-opening", "chimney-clearance"]));
  });
});

describe("a stated chase, and the line between two units", () => {
  const chase = (over: object = {}): Space => ({ kind: "chase", id: "V1", level: ids.l1!, outline: square(20), source, ...over } as Space);
  it("counts the material over a chase, and hands a rated shaft back as a tested assembly", async () => {
    const key = `chase:V1/${ids.floor}`;
    expect(place(await restate({ spaces: [chase()] }), "chase")).toMatchObject([{ status: "input", key, closure: "fireblocking" }]);
    const m = await restate({ spaces: [chase()], decisions: [{ at: key, do: "block", source }] });
    expect(place(m, "chase")).toMatchObject([{ status: "blocked" }]);
    expect(read(m).materialFaceMm2).toBeCloseTo(400 * 25.4 * 25.4, 0);
    const rated = await restate({ spaces: [chase({ rating: { text: "1 hour", source } })], decisions: [{ at: key, do: "block", source }] });
    expect(place(rated, "chase")).toMatchObject([{ status: "input", closure: "rated" }]);
    expect(read(rated).findings.find((f) => f.code === "input-chase")?.message).toMatch(/tested assembly, not fireblocking, and is unverified: no listed assembly is stated/);
  });
  it("takes a rated shaft only on a listing that fits it, never on a note", async () => {
    const key = `chase:V1/${ids.floor}`;
    const rated = chase({ rating: { text: "1 hour", source } });
    const assembly = (over: object = {}): NonNullable<FireBlockingSpec["assemblies"]>[number] => ({ id: "A1", kind: "shaft", covers: [key], design: "TEST 000", document: "test listing", standard: "UL 263", hours: 1, permits: { host: "wall_or_floor", constructions: ["wood frame"] }, built: { construction: "wood frame" }, limits: "test limits", matched: { text: "compared with this shaft", source }, source, ...over });
    const noted = await restate({ spaces: [rated], decisions: [{ at: key, do: "noted", note: "one hour shaft", source }] });
    expect(place(noted, "chase")).toMatchObject([{ status: "input" }]);
    expect(place(await restate({ spaces: [rated], assemblies: [assembly()] }), "chase")).toMatchObject([{ status: "noted", closure: "rated", text: expect.stringMatching(/TEST 000, UL 263, listed 1 h \(test listing\)/) }]);
    const short = await restate({ spaces: [chase({ rating: { text: "2 hour", source } })], assemblies: [assembly()] });
    expect(read(short).findings.find((f) => f.code === "input-chase")?.message).toMatch(/listed for 1 h and 2 h is asked for/);
    expect(codes(await restate({ assemblies: [assembly()] }))).toContain("assembly-lost");
    await expect(restate({ spaces: [rated], assemblies: [assembly(), assembly({ id: "A2" })] })).rejects.toThrow(/both cover/);
  });
  it("is closed at each ceiling it goes up through too, and never twice at a ceiling on a floor's underside", async () => {
    const up = { top: ft(20) };
    const m = await run(house, (ctx) => {
      ids.low = building.ceiling(ctx, { level: ids.l1!, outline: box(13, 5, 19, 11), height: ft(7) });
      ids.attic = building.ceiling(ctx, { level: ids.l2!, outline: box(0, 0, 24, 16), height: ft(8) });
      // On the underside of the joists, and clear of the chase in plan: neither is a place of its own.
      building.ceiling(ctx, { level: ids.l1!, outline: box(13, 5, 19, 11), height: ft(8.15) });
      building.ceiling(ctx, { level: ids.l2!, outline: box(0, 0, 5, 5), height: ft(7) });
    });
    const keys = [ids.low, ids.floor, ids.attic].map((id) => `chase:V1/${id}`);
    const asked = await restate({ spaces: [chase(up)] }, m);
    expect(place(asked, "chase").map((p) => [p.key, p.status])).toEqual(keys.map((k) => [k, "input"]));
    expect(read(asked).dependsOn).toEqual(expect.arrayContaining([ids.low, ids.attic]));
    // 20 in. square closed at three levels.
    const closed = await restate({ spaces: [chase(up)], decisions: keys.map((k) => ({ at: k, do: "block" as const, source })) }, m);
    expect(place(closed, "chase").map((p) => p.status)).toEqual(["blocked", "blocked", "blocked"]);
    expect(read(closed).materialFaceMm2).toBeCloseTo(3 * 400 * 25.4 * 25.4, 0);
    // One that stops at 10 ft never reaches the upper ceiling, at 17 ft.
    expect(place(await restate({ spaces: [chase({ top: ft(10) })] }, m), "chase").map((p) => p.key)).toEqual(keys.slice(0, 2));
  });
  it("finds both cornices of a two-family dwelling with their 9.25 in. overhang, and ignores the line for one family", async () => {
    const line: Space = { kind: "unit_separation", from: at(12, -3), to: at(12, 19), source };
    const two = await restate({ spaces: [line], dwelling: { kind: "two_family", source } });
    expect(place(two, "cornice").map((p) => [p.status, Math.round(p.at.y / 304.8)])).toEqual([["input", -1], ["input", 17]]);
    expect(place(two, "cornice")[0]?.text).toMatch(/9 1\/4"/);
    expect(codes(await restate({ spaces: [line] }))).toContain("space-lost");
  });
});

describe("the set as a whole", () => {
  it("cuts one block where two places meet at one height in one stud space", async () => {
    const soffit = (id: string, x0: number, x1: number): Space => ({ kind: "soffit", id, level: ids.l1!, what: "soffit", outline: box(x0, 0.23, x1, 2.23), underside: ft(7), source });
    const all = await restate({ spaces: [soffit("K1", 2, 10), soffit("K2", 8, 14)], decisions: ["K1", "K2"].map((k) => ({ at: `${ids.south}/soffit:${k}/underside`, do: "block" as const, source })) });
    const spots = read(all).blocks.map((b) => b.outline.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join());
    // Spaces from 16 in. to 176 in. at 16 in.: ten of them, the two over the lap cut once.
    expect(spots).toHaveLength(new Set(spots).size);
    expect(place(all, "soffit").map((p) => p.spaces).reduce((a, b) => a + b, 0)).toBeGreaterThan(spots.length);
  });
  it("is drawn on every level its spaces reach, and on no other", async () => {
    const m = await run(await restate({ spaces: [{ kind: "chase", id: "V1", level: ids.l1!, outline: square(20), source }] }), (ctx) => { ids.l3 = building.level(ctx, { name: "L3", elevation: ft(40) }); });
    expect([...FIRE_BLOCKING_PLAN_GRAPHICS.onLevels!(m.elements[ids.fb!]!, m.elements)].sort()).toEqual([ids.l1, ids.l2].sort());
    const drawn = (level: string) => visibleViewLevelElements(m, { kind: "view", id: "v", name: "v", viewType: "floor_plan", props: { level } } as never).some((e) => e.id === ids.fb);
    expect(["L1", "L2", "L3"].map(drawn)).toEqual([true, true, false]);
  });
  it("refuses a space stated twice, and reports one whose level or stair is gone", async () => {
    const s: Space = { kind: "stringers", stair: ids.stair!, count: 3, size: "2x12", underside: "closed", source };
    await expect(restate({ spaces: [s, s] })).rejects.toThrow(/stated twice/);
    expect(codes(await restate({ spaces: [{ ...s, stair: "gone" }] }))).toContain("space-lost");
  });
  it("draws a chase on its own plan and on the floor it passes through, and prints what closes each place", async () => {
    const m = await restate({ spaces: [{ kind: "chase", id: "V1", level: ids.l1!, outline: square(20), source }] });
    const words = (levelId: string) => FIRE_BLOCKING_PLAN_GRAPHICS.planGraphics(m.elements[ids.fb!]!, { elements: m.elements, levelId, detail: "medium" } as never)!.flatMap((g) => (g.form === "text" ? [g.text] : []));
    expect([words(ids.l1!), words(ids.l2!)]).toEqual([["CHASE"], ["CHASE"]]);
    const spec = fireBlockingSheetSpec(m, { subjectId: ids.fb! } as never);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.find((x) => x.title === "Places")?.headers).toEqual(["Place", "Section", "Closed by", "Status", "Spaces"]);
  });
});

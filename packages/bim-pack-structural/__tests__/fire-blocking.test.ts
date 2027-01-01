/**
 * @jest-environment node
 *
 * Fire blocking by IRC 2021 R302.11 and R302.12, on a small house built here:
 * a two-storey wall framed in one height past a second floor (balloon
 * framing) beside platform-framed walls. Expected spaces and lengths are
 * counted by hand from the stud layout.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type FireBlockingSpec, type ScriptContext } from "@permitzip/bim-script";
import { FIRE_BLOCKING_BODY, FIRE_BLOCKING_PLAN_GRAPHICS, FIRE_BLOCKING_PLAY_VALUES, FIRE_BLOCKING_SHEET_ID, fireBlockingOf, fireBlockingSets, fireBlockingSheetSpec, openPlateLengths, savedBlockIds, studBays, wallFramingOf, draftstopLayout } from "../src";

import { woodOrderSheetSpec, WOOD_ORDER_SHEET_ID } from "../src/wood-order/wood-order-sheet";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations", "elements:ceilings"];
const empty = (): ModelState => ({ modelId: "fire-blocking", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:fire" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const irc = (edition: string): Command => ({
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: `IRC ${edition}`,
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: edition }, { key: "source_reference", value: "test adoption record" }], reasoning: "test", decidedBy: "t", decidedAt: "2026-12-25T00:00:00Z", edition, confidence: "high",
} as Command);

// 16 ft x 12 ft. The south wall is balloon framed: 18 ft, past the floor at 9 ft. North is 8 ft 2-3/4 in. to the joists' underside.
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const ids: Record<string, string> = {};
const base = (over: Partial<FireBlockingSpec> = {}): FireBlockingSpec => ({
  framing: [ids.south!, ids.north!, ids.floor!], dwelling: { kind: "one_family", source: "test program" }, material: { kind: "lumber_2x", source: "test specification" },
  amendments: { text: "none", source: "test ordinance" }, ...over,
});
let house: ModelState;
beforeAll(async () => {
  house = apply(await run(empty(), (ctx) => {
    const l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const wall = (y: number, h: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(h) });
    const south = wall(0, 216);
    const north = wall(12, 108 - 0.75 - 9.25);
    building.wallOpening(ctx, { wall: south, along: ft(8), sill: inch(90), width: ft(4), height: ft(4), mark: "W1" });
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
    ids.floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [north, south], blockingRows: [ft(6)] });
    const settings = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;
    ids.south = structural.frameWall(ctx, { wall: south, ...settings });
    ids.north = structural.frameWall(ctx, { wall: north, ...settings });
    ids.southWall = south; ids.northWall = north; ids.l1 = l1; ids.l2 = l2;
  }), [irc("2021")]);
  house = await run(house, (ctx) => { ids.fb = structural.fireBlocking(ctx, base()); });
}, 60_000);
const read = (m: ModelState) => fireBlockingOf(m.elements, m.elements[ids.fb!]!)!;
const restate = (m: ModelState, over: Partial<FireBlockingSpec>) => run(m, (ctx) => { structural.fireBlocking(ctx, { ...base(over), id: ids.fb! }); });
const codes = (m: ModelState) => read(m).findings.map((f) => f.code);

describe("stud spaces", () => {
  const stud = (key: string, u: number, z1 = 2400) => ({ key, u0: u, u1: u + 38.1, v0: -70, v1: 70, z0: 38, z1 });
  it("are the gaps at that height, less the ones an opening makes", () => {
    const studs = [stud("a", 0), stud("b", 406), stud("c", 813, 900), stud("d", 1219)];
    expect(studBays(studs, [], 500, 538).map((b) => b.key)).toEqual(["a>b", "b>c", "c>d"]);
    // Above the short stud c its two spaces are one.
    expect(studBays(studs, [], 1500, 1538).map((b) => [b.key, Math.round(b.u1 - b.u0)])).toEqual([["a>b", 368], ["b>d", 775]]);
    expect(studBays(studs, [{ u0: 460, u1: 1200, z0: 1000, z1: 2000 }], 1500, 1538).map((b) => b.key)).toEqual(["a>b"]);
  });
  it("have no plate over a length nothing covers", () => {
    const plate = (u0: number, u1: number) => ({ key: "p", role: "top_plate", u0, u1, v0: 0, v1: 1, z0: 0, z1: 38 });
    expect(openPlateLengths([plate(0, 5000)], "top_plate", 5000, [])).toBe(0);
    expect(openPlateLengths([plate(0, 2000), plate(2600, 5000)], "top_plate", 5000, [])).toBe(600);
  });
});

describe("a wall that runs past a floor", () => {
  it("gets a block in every open stud space at the ceiling and floor levels, and none in the window", () => {
    const r = read(house);
    const studs = wallFramingOf(house.elements, house.elements[ids.south!]!)!.members;
    const place = (word: string) => r.places.find((p) => p.key.endsWith(`/${word}`))!;
    // The joists' underside is 98 in. up: the window (90 to 138 in.) is open there, so its width has no space.
    for (const [word, z] of [["ceiling", 98], ["floor", 107.25 - 1.5]] as const) {
      const crossing = studs.filter((m) => m.z0 / 25.4 < z + 1.5 - 0.02 && m.z1 / 25.4 > z + 0.02).sort((a, b) => a.u0 - b.u0);
      let gaps = 0; let to = crossing[0]!.u1;
      for (const m of crossing.slice(1)) { if (m.u0 > to + 1) gaps += 1; to = Math.max(to, m.u1); }
      expect(place(word)).toMatchObject({ status: "blocked", section: "R302.11(1.1)", spaces: gaps - 1 });
      expect(gaps).toBeGreaterThan(8);
    }
    expect(r.blocks).toHaveLength(place("ceiling").spaces + place("floor").spaces);
    const usual = r.blocks.filter((b) => Math.abs(b.lengthMm - 14.5 * 25.4) < 1);
    // 2x6 blocks 14-1/2 in. between studs at 16 in.
    expect(usual.length).toBeGreaterThan(r.blocks.length / 2);
    expect(new Set(r.blocks.map((b) => b.size))).toEqual(new Set(["2x6"]));
    expect(new Set(r.blocks.map((b) => Math.round((b.z0 / 25.4) * 100) / 100))).toEqual(new Set([98, 105.75]));
    expect(new Set(r.blocks.map((b) => b.id)).size).toBe(r.blocks.length);
  });
  it("leaves a platform-framed wall to its plates, and tells structural blocking apart", () => {
    const r = read(house);
    expect(r.places.filter((p) => p.key.startsWith(ids.north!)).map((p) => p.status)).toEqual(["met", "met"]);
    expect(r.structuralBlocking).toBeGreaterThan(0);
    expect(r.blocks.every((b) => b.wallId === ids.southWall)).toBe(true);
  });
  it("counts another material by its area, and cuts no lumber for it", async () => {
    const m = await restate(house, { material: { kind: "batts", source: "test specification" } });
    expect(read(m).blocks).toHaveLength(0);
    expect(read(m).materialFaceMm2).toBeCloseTo(read(house).materialFaceMm2, 3);
    await expect(run(m, (ctx) => { structural.saveFireBlocking(ctx, ids.fb!); })).rejects.toThrow(/counted by area/);
  });
});

describe("what the model can't settle", () => {
  it("works nothing out under no record, or one it isn't written for", () => {
    const none = apply(house, [{ type: "delete_elements", ids: ["det-irc"], policy: "disconnect" } as Command]);
    expect([read(none).places.length, read(none).blocks.length, codes(none)]).toEqual([0, 0, ["no-code-record"]]);
    const other = apply(none, [irc("2018")]);
    expect(read(other)).toMatchObject({ record: { ok: false, state: "unsupported" }, blocks: [], complete: false });
  });
  it("asks about a dropped ceiling, takes the engineer's word, or cuts blocks when told to", async () => {
    const m = await run(house, (ctx) => { building.ceiling(ctx, { level: ids.l1!, outline: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], height: inch(84) }); });
    const ask = read(m).places.filter((p) => p.kind === "dropped_ceiling");
    expect(ask.map((p) => p.status)).toEqual(["input", "input"]);
    expect(read(m).findings.filter((f) => f.code === "input-dropped_ceiling")).toHaveLength(2);
    const said = await restate(m, { decisions: [{ at: ask[0]!.key, do: "noted", note: "gypsum board carried to the plate", source: "detail 5/A-501" }, { at: ask[1]!.key, do: "block", source: "detail 6/A-501" }] });
    expect(read(said).places.filter((p) => p.kind === "dropped_ceiling").map((p) => p.status).sort()).toEqual(["blocked", "noted"]);
    expect(read(said).blocks.length).toBeGreaterThan(read(house).blocks.length);
    expect(codes(said)).not.toContain("input-dropped_ceiling");
  });
  it("asks about two rows of studs side by side", async () => {
    let second = "";
    const m = await run(house, (ctx) => { const w = building.wall(ctx, { level: ids.l1!, from: at(0, 11.4), to: at(16, 11.4), thickness: inch(5.5), height: inch(98) }); second = structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing" }); });
    const r = read(await restate(m, { framing: [ids.south!, ids.north!, ids.floor!, second] }));
    expect(r.places.filter((p) => p.kind === "parallel_studs")).toMatchObject([{ status: "input", section: "R302.11(1.2)" }]);
  });
  it("asks about each stair, and about a cornice only for two dwellings under a listed roof", async () => {
    let roofSet = "";
    const m = await run(house, (ctx) => {
      building.stair(ctx, { level: ids.l1!, from: at(4, 2), to: at(4, 10), width: ft(3) });
      const roof = building.roof(ctx, { level: ids.l2!, points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(108) });
      roofSet = structural.frameRoof(ctx, { roof, rafterSize: "2x8", spacing: inch(16), supports: [ids.southWall!, ids.northWall!], ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), inch(189)], postSize: "6x6", postBase: ft(9) } });
    });
    const far = await run(house, (ctx) => { building.stair(ctx, { level: ids.l1!, from: at(60, 2), to: at(60, 10), width: ft(3) }); });
    expect(read(far).places.filter((p) => p.kind === "stairs")).toEqual([]);
    const kinds = (x: ModelState) => read(x).places.filter((p) => p.status === "input").map((p) => p.section);
    expect(kinds(m)).toEqual(["R302.11(3)"]);
    const framing = [ids.south!, ids.north!, ids.floor!, roofSet];
    expect(kinds(await restate(m, { framing }))).toEqual(["R302.11(3)"]);
    expect(kinds(await restate(m, { framing, dwelling: { kind: "two_family", source: "test" } }))).toEqual(["R302.11(3)", "R302.11(6)"]);
    expect(kinds(await restate(m, { dwelling: { kind: "two_family", source: "test" } }))).toEqual(["R302.11(3)"]);
  });
  it("says so when a decision's place is gone", async () => {
    const m = await restate(house, { decisions: [{ at: "nowhere/ceiling", do: "noted", note: "handled", source: "test" }] });
    expect(codes(m)).toEqual(["decision-lost"]);
    expect(read(m).complete).toBe(false);
  });
  it("says a listed framing set is gone", async () => {
    const m = await restate(house, { framing: [ids.south!, "not-there"] });
    expect(codes(m)).toContain("framing-lost");
  });
  it("turns draftstopping on 1,000 sq ft and the stated assembly", async () => {
    let big = "";
    const m = await run(house, (ctx) => {
      const l3 = building.level(ctx, { name: "L3", elevation: ft(40) });
      const p = (x: number, y: number) => at(100 + x, y);
      const wall = (y: number) => building.wall(ctx, { level: l3, from: p(0, y), to: p(70, y), thickness: inch(5.5), height: inch(98) });
      const [a, b] = [wall(0), wall(15)];
      const l4 = building.level(ctx, { name: "L4", elevation: ft(49) });
      big = structural.frameFloor(ctx, { floor: building.floor(ctx, { level: l4, thickness: inch(0.75), points: [p(0, 0), p(70, 0), p(70, 15), p(0, 15)] }), joistSize: "2x10", spacing: inch(16), direction: 90, supports: [a, b] });
    });
    const framing = [ids.south!, ids.north!, ids.floor!, big];
    const stop = async (floors?: FireBlockingSpec["floors"]) => read(await restate(m, { framing, ...(floors ? { floors } : {}) })).places.filter((p) => p.kind === "draftstop");
    // 70 x 15 = 1,050 sq ft; the house's own 192 sq ft floor needs none.
    expect(await stop()).toMatchObject([{ status: "input", text: expect.stringMatching(/1050 sq ft/) }]);
    expect(await stop([{ framing: big, members: "solid", ceiling: "direct", source: "test" }])).toMatchObject([{ status: "met" }]);
    expect(await stop([{ framing: big, members: "open_web", ceiling: "direct", source: "test" }])).toMatchObject([{ status: "input", text: expect.stringMatching(/at least 2 about equal areas/) }]);
    // Laid out at the engineer's word: one line beside a joist near the middle, about 525 sq ft each side.
    const laid = read(await restate(m, { framing, floors: [{ framing: big, members: "open_web", ceiling: "suspended", source: "test" }], decisions: [{ at: `${big}/draftstop`, do: "block", note: "usable space above and below", source: "test" }] }));
    expect(laid.places.filter((p) => p.kind === "draftstop")).toMatchObject([{ status: "blocked", text: expect.stringMatching(/1 draftstop beside its joists/) }]);
    expect(laid.draftstops).toHaveLength(1);
    expect(laid.draftstops[0]!.lengthMm / 304.8).toBeCloseTo(15, 1);
    expect(Math.abs(laid.draftstops[0]!.a.x / 304.8 - 135)).toBeLessThan(0.7);
  });
  it("adds up floors side by side even where one alone is over 1,000 sq ft, unless every one is solid with its ceiling fixed to it", async () => {
    const pair: string[] = [];
    const m = await run(house, (ctx) => {
      const l3 = building.level(ctx, { name: "L3", elevation: ft(40) });
      const l4 = building.level(ctx, { name: "L4", elevation: ft(49) });
      const p = (x: number, y: number) => at(100 + x, y);
      const wall = (y: number) => building.wall(ctx, { level: l3, from: p(0, y), to: p(100, y), thickness: inch(5.5), height: inch(98) });
      const [a, b] = [wall(0), wall(15)];
      for (const [x0, x1] of [[0, 70], [70, 100]] as const) pair.push(structural.frameFloor(ctx, { floor: building.floor(ctx, { level: l4, thickness: inch(0.75), points: [p(x0, 0), p(x1, 0), p(x1, 15), p(x0, 15)] }), joistSize: "2x10", spacing: inch(16), direction: 90, supports: [a, b] }));
    });
    const stop = async (floors: FireBlockingSpec["floors"]) => read(await restate(m, { framing: [ids.south!, ids.north!, ids.floor!, ...pair], ...(floors ? { floors } : {}) })).places.filter((p) => p.kind === "draftstop" && p.ids.length === 2);
    const said = (framing: string, ceiling: "direct" | "suspended") => ({ framing, members: "solid" as const, ceiling, source: "test" });
    // 1,050 + 450 sq ft.
    expect(await stop([said(pair[0]!, "suspended"), said(pair[1]!, "suspended")])).toMatchObject([{ status: "input", text: expect.stringMatching(/1500 sq ft together/) }]);
    expect(await stop([said(pair[0]!, "direct"), said(pair[1]!, "direct")])).toMatchObject([{ status: "met" }]);
    expect(await stop([said(pair[0]!, "direct")])).toMatchObject([{ status: "input" }]);
  });
  it("lays draftstops out by area, not by length, round a hole, and says when joists don't allow it", () => {
    const F = 304.8;
    const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0 * F, y: y0 * F }, { x: x1 * F, y: y0 * F }, { x: x1 * F, y: y1 * F }, { x: x0 * F, y: y1 * F }];
    const joists = (every: number) => Array.from({ length: Math.floor(100 / every) }, (_, i) => rect(i * every, 0, i * every + 0.125, 30));
    const limit = 1000 * F * F;
    const plain = draftstopLayout(rect(0, 0, 100, 30), [], joists(1), limit);
    if ("refused" in plain) throw new Error(plain.refused);
    // 3,000 sq ft in 3 needs lines at exactly 1/3 points; joists aren't there, so a fourth area is used.
    expect(plain.stops).toHaveLength(3);
    expect(Math.max(...plain.areasMm2)).toBeLessThanOrEqual(limit);
    expect(plain.areasMm2.reduce((a, b) => a + b, 0) / F / F).toBeCloseTo(3000, 3);
    const holed = draftstopLayout(rect(0, 0, 60, 30), [rect(5, 5, 25, 25)], joists(1), limit);
    if ("refused" in holed) throw new Error(holed.refused);
    // 1,400 sq ft with 400 out of the left: half is past the middle.
    expect(holed.stops).toHaveLength(1);
    expect(holed.stops[0]!.a.x / F).toBeGreaterThan(35);
    expect(draftstopLayout(rect(0, 0, 100, 30), [], joists(60), limit)).toEqual({ refused: expect.stringMatching(/no lines beside its joists/) });
  });
});

describe("saving, and what else reads it", () => {
  it("saves blocks as parts, replaces only its own, and reads stale after an edit", async () => {
    const m = await run(house, (ctx) => { structural.saveFireBlocking(ctx, ids.fb!); });
    const n = read(house).blocks.length;
    expect(savedBlockIds(m.elements, ids.fb!)).toEqual(read(house).blocks.map((b) => b.id).sort());
    expect(read(m)).toMatchObject({ saved: true, stale: false });
    expect(FIRE_BLOCKING_BODY.solids(m.elements[ids.fb!] as never, { elements: m.elements } as never)).toEqual([]);
    const again = await run(m, (ctx) => { structural.saveFireBlocking(ctx, ids.fb!); });
    expect(Object.keys(again.elements).sort()).toEqual(Object.keys(m.elements).sort());
    const moved = await run(m, (ctx) => { structural.frameWall(ctx, { wall: ids.southWall!, studSpacing: inch(24) }); });
    expect(codes(moved)).toContain("saved-stale");
    const lost = apply(m, [{ type: "delete_elements", ids: [read(m).blocks[0]!.id], policy: "disconnect" } as Command]);
    expect(codes(lost)).toContain("saved-missing");
    const back = await run(m, (ctx) => { structural.unsaveFireBlocking(ctx, ids.fb!); });
    expect([savedBlockIds(back.elements, ids.fb!).length, read(back).saved, read(back).blocks.length]).toEqual([0, false, n]);
  });
  it("reads the same after an edit as from a fresh copy", async () => {
    read(house);
    const m = await run(house, (ctx) => { structural.frameWall(ctx, { wall: ids.southWall!, studSpacing: inch(24) }); });
    const pick = (r: ReturnType<typeof read>) => JSON.stringify([r.places, r.blocks, r.findings, r.signature]);
    expect(pick(read(m))).toBe(pick(read(JSON.parse(JSON.stringify(m)) as ModelState)));
    expect(pick(read(m))).not.toBe(pick(read(house)));
  });
  it("prints the code threshold and stock in the model units without rounding away the saw kerf", () => {
    const metric: ModelState = { ...house, settings: { ...house.settings, unitSystem: "metric" } };
    const request = { template: WOOD_ORDER_SHEET_ID, subjectId: ids.fb! };
    const stock = JSON.stringify(woodOrderSheetSpec(metric, request as never));
    expect(stock).toContain("Stock length (mm)");
    expect(stock.replace(/\s/g, "")).toContain("2438.4");
    expect(stock).toContain("3.175 mm");
    expect(JSON.stringify(woodOrderSheetSpec(house, request as never))).toContain("Stock length (ft)");
    expect(JSON.stringify(fireBlockingSheetSpec(metric, { ...request, template: FIRE_BLOCKING_SHEET_ID } as never))).toContain("92.90 m");
  });
  it("draws on the floor's own plan, prints, and gives a guest only the boxes", () => {
    const el = fireBlockingSets(house.elements)[0]!;
    const on = (levelId: string) => (FIRE_BLOCKING_PLAN_GRAPHICS.planGraphics(el as never, { elements: house.elements, levelId, detail: "medium" } as never) ?? []).length;
    expect(on(ids.l1!)).toBe(0);
    expect(on(ids.l2!)).toBeGreaterThan(10);
    expect(JSON.stringify(fireBlockingSheetSpec(house, { template: FIRE_BLOCKING_SHEET_ID, subjectId: el.id } as never))).toMatch(/R302.11\(1.1\)/);
    const guest = FIRE_BLOCKING_PLAY_VALUES.forClass!.read(el as never, house.elements) as Record<string, string>;
    expect(Object.keys(guest)).toEqual(["struct.fire_blocks_drawn"]);
    expect(JSON.stringify(guest)).not.toMatch(/test|IRC|one_family/);
    const copy = { ...el, values: guest } as never;
    expect(FIRE_BLOCKING_BODY.solids(copy, { elements: { [el.id]: copy } } as never)).toEqual(FIRE_BLOCKING_BODY.solids(el as never, { elements: house.elements } as never));
  });
});

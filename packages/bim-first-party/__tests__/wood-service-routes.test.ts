/**
 * @jest-environment node
 *
 * structural.suggestServiceRoutes and useServiceRoute: ways past wood framing
 * for one run, checked on a copy, with nothing else moved.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type LinkedSurfaceSource, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { woodTrussLayout, woodTrussPartType } from "@permitzip/bim-pack-structural";
import { building, defineScript, routes, runScript, sliceModel, structural, units, type NetworkRouteSuggestions, type ScriptContext, type ServiceRouteSuggestions } from "@permitzip/bim-script";
import { measureIn } from "@permitzip/bim-units";
import { installFirstPartyAddOns } from "../src";
import { linkedPipe } from "./fixtures/linked-pipe";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const { ft, in: inch } = units;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void, linkedSources?: readonly LinkedSurfaceSource[]): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true, ...(linkedSources ? { linked: true } : {}) }, run: body });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES, {}, linkedSources ? { linkedSources } : {}), values: {}, scriptHash: "sha256:service-routes" }));
  if (output.kind !== "edits" && "reports" in output) return model;
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 900));
  return apply(model, output.batches);
}
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const irc: Command = {
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
} as Command;
const EMPTY: ModelState = { modelId: "service-routes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const ids: Record<string, string> = {};
let house: ModelState;
// 2x10 joists stand from 98 in to 107.25 in above the level.
beforeAll(async () => {
  house = apply(await run(EMPTY, (ctx) => {
    ids.l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
    ids.l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const walls = [0, 12].map((y) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) }));
    const deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
    ids.floor = structural.frameFloor(ctx, { floor: deck, spacing: inch(16), direction: 90, supports: walls, joistSize: "2x10" });
    const walls2 = [20, 32].map((y) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) }));
    const deck2 = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, 20), at(16, 20), at(16, 32), at(0, 32)] });
    structural.frameFloor(ctx, { floor: deck2, spacing: inch(16), direction: 90, supports: walls2, joistProduct: { kind: "i_joist", label: "SAMPLE I-JOIST", manufacturer: "Example Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) } });
  }), [irc]);
}, 90_000);

const lay = (ctx: ScriptContext, name: string, size: Parameters<typeof routes.along>[1]["size"], y: number, up: number, more: Partial<Parameters<typeof routes.along>[1]> = {}, [x0, x1] = [2, 9]) => routes.along(ctx, {
  level: ids.l1!, domain: "pipe", size, system: { id: `s-${name}`, kind: "domestic_cold_water", name }, height: inch(up), points: [{ ...at(x0!, y), height: inch(up) }, { ...at(x1!, y), height: inch(up) }], ...more,
}).segment(1);
const suggest = async (m: ModelState, id: string, more: Partial<Parameters<typeof structural.suggestServiceRoutes>[1]> = {}) => {
  let got: ServiceRouteSuggestions | undefined;
  const after = await run(m, (ctx) => { got = structural.suggestServiceRoutes(ctx, { run: id, clearance: inch(0.5), ...more }); ctx.report("Status", got.status); });
  expect(after).toBe(m);
  return got!;
};
const inches = (m: Parameters<typeof measureIn>[0]) => measureIn(m, "in");

it("a pipe cutting the joists' bottom edges gets a way through holes in their middles, or under them", async () => {
  const m = await run(house, (ctx) => { ids.low = lay(ctx, "Low", routes.pipe(inch(1), "copper"), 6, 98.5); });
  const got = await suggest(m, ids.low!);
  expect({ s: got.status, why: got.message, r: got.rejected.map((r) => r.reasons) }).toMatchObject({ s: "found" });
  for (const k of ["holes", "below"]) expect(got.suggestions.filter((s) => s.through === k).length).toBeLessThanOrEqual(2);
  expect(got.suggestions.map((s) => s.rank)).toEqual(got.suggestions.map((_, i) => i + 1));
  const kinds = new Set(got.suggestions.map((s) => s.through));
  expect(kinds).toEqual(new Set(["holes", "below"]));
  for (const s of got.suggestions) {
    expect(inches(s.points[0]!.height)).toBeCloseTo(98.5, 1);
    expect(inches(s.points.at(-1)!.height)).toBeCloseTo(98.5, 1);
    expect(s.contacts.every((c) => c.class === "permitted" || c.class === "intended")).toBe(true);
  }
  const lengths = got.suggestions.map((s) => inches(s.length));
  expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
}, 90_000);

it("refuses an ambiguous reroute if a tag was added since preview, but applies the same untagged route", async () => {
  const m = await run(house, (ctx) => { ids.tagged = lay(ctx, "Low", routes.pipe(inch(1), "copper"), 6, 98.5); });
  const low = ids.tagged!;
  const proposed = await suggest(m, low);
  const below = proposed.suggestions.find((s) => s.through === "below")!;
  expect(below).toBeDefined();
  const tagged = apply(m, [
    { type: "create_view", viewId: "low-plan", name: "Low plan", viewType: "floor_plan", props: { level: ids.l1!, scale: 48 } },
    { type: "add_drawing_item", itemId: "low-tag", ownerId: "low-plan", shape: "tag", points: [{ x: 2400, y: 1800 }], tag: { elementId: low, template: "auto", leader: true } },
  ] as Command[]);
  const before = JSON.stringify(tagged);
  const reroute = (ctx: ScriptContext) => { structural.useServiceRoute(ctx, proposed, below); };
  await expect(run(tagged, reroute)).rejects.toThrow(/drawing tag.*low-tag/);
  expect(JSON.stringify(tagged)).toBe(before);
  const after = await run(m, reroute);
  expect(after.elements[low]).toBeUndefined();
}, 90_000);

it("with no hole row stated, engineered wood only gives the way underneath", async () => {
  const got = await suggest(await run(house, (ctx) => { ids.i = lay(ctx, "I", routes.pipe(inch(1), "copper"), 26, 98.5); }), ids.i!);
  expect(new Set(got.suggestions.map((s) => s.through))).toEqual(new Set(["below"]));
}, 90_000);

it("using one puts it in place of the run, joined where the run was, and moves nothing else", async () => {
  // Three pieces: the middle one crosses the joists, joined to an elbow at each end.
  const m = await run(house, (ctx) => {
    const h = inch(98.5);
    ids.mid = routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-m", kind: "domestic_cold_water", name: "Mid" }, height: h, points: [{ ...at(2, 4), height: h }, { ...at(2, 6), height: h }, { ...at(9, 6), height: h }, { ...at(9, 8), height: h }] }).segment(2);
    ids.other = lay(ctx, "Other", routes.pipe(inch(1), "copper"), 10, 60);
  });
  const got = await suggest(m, ids.mid!);
  expect(got).toMatchObject({ status: "found" });
  let used: ReturnType<typeof structural.useServiceRoute> | undefined;
  const after = await run(m, (ctx) => { const s = structural.suggestServiceRoutes(ctx, { run: ids.mid!, clearance: inch(0.5) }); used = structural.useServiceRoute(ctx, s, s.suggestions[0]!); });
  expect(after.elements[ids.mid!]).toBeUndefined();
  expect(used!.pieces.length).toBeGreaterThan(3);
  const mine = new Set(Object.values(m.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === "s-m").map((e) => e.id as string));
  for (const [id, el] of Object.entries(m.elements)) if (!mine.has(id) && el.kind !== "mep_system") expect(after.elements[id]).toEqual(el);
  // One joined line again: only its two far ends are open.
  const open = Object.values(after.elements).flatMap((e) => (e.kind === "run_segment" && e.systemId === "s-m" ? (["start", "end"] as const).filter((p) => !e.links[p]) : []));
  expect(open).toHaveLength(2);
  // The run has changed since, so an old suggestion is refused.
  await expect(run(after, (ctx) => { structural.useServiceRoute(ctx, got, got.suggestions[0]!); })).rejects.toThrow(/has changed since/);
  const moved = await run(m, (ctx) => { routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(6), "copper"), system: { id: "s-x", kind: "domestic_cold_water", name: "X" }, height: inch(got.suggestions[0]!.through === "below" ? 95 : 102), points: [at(6, 3), at(6, 9)] }); });
  await expect(run(moved, (ctx) => { structural.useServiceRoute(ctx, got, got.suggestions[0]!); })).rejects.toThrow(/isn't clear/);
}, 90_000);

const drainSystem = { id: "s-dr", kind: "sanitary", name: "Drain" } as const;
const slope = (n: number) => ({ rise: inch(n), per: ft(1) });
it("a drain too big for the joists has no way, and says what stops it", async () => {
  const m = await run(house, (ctx) => { ids.dr = lay(ctx, "dr", routes.pipe(inch(4), "pvc"), 6, 103, { system: drainSystem, points: [at(2, 6), at(9, 6)], slope: slope(0.25) }); });
  const got = await suggest(m, ids.dr!);
  // 9.25 / 3 = 3.08 in is the largest hole.
  expect(got).toMatchObject({ status: "none_found", suggestions: [], message: expect.stringMatching(/Its ends fix its fall.*3\.08 in/) });
}, 90_000);

it.each(["with_points", "against_points"] as const)("a drain goes round another trade's riser and keeps falling (%s)", async (flow) => {
  const m = await run(house, (ctx) => {
    ids.dr = lay(ctx, "dr", routes.pipe(inch(1.5), "pvc"), 6, 88, { system: drainSystem, points: [{ x: inch(72), y: ft(1) }, { x: inch(72), y: ft(11) }], slope: slope(0.375), flow });
    ids.riser = lay(ctx, "riser", routes.pipe(inch(1), "copper"), 6, 40, { points: [{ x: inch(72), y: ft(6), height: inch(40) }, { x: inch(72), y: ft(6), height: inch(96) }] });
  });
  const got = await suggest(m, ids.dr!);
  expect({ s: got.status, why: got.message }).toMatchObject({ s: "found" });
  const best = got.suggestions[0]!;
  // The same 3.75 in of fall over a longer way: flatter than 3/8, still over the 1/4 its system needs.
  expect(best.slopeInPerFt!).toBeCloseTo((3.75 / inches(best.length)) * 12, 2);
  expect(best.slopeInPerFt!).toBeGreaterThan(0.25);
  const heights = best.points.map((p) => inches(p.height));
  expect(heights).toEqual([...heights].sort((a, b) => (flow === "with_points" ? b - a : a - b)));
  expect(await suggest(m, ids.dr!, { minSlope: slope(0.37) })).toMatchObject({ status: "none_found", message: expect.stringMatching(/0\.370 is the least/) });
  const old = m.elements[ids.dr!];
  const after = await run(m, (ctx) => { const s = structural.suggestServiceRoutes(ctx, { run: ids.dr!, clearance: inch(0.5) }); structural.useServiceRoute(ctx, s, s.suggestions[0]!); });
  const ends = Object.values(after.elements).flatMap((e) => (e.kind === "run_segment" && e.systemId === "s-dr" ? (["start", "end"] as const).filter((p) => !e.links[p]).map((p) => e[p]) : []));
  if (old?.kind !== "run_segment") throw new Error("no drain");
  for (const was of [old.start, old.end]) expect(Math.min(...ends.map((e) => Math.hypot(e.x - was.x, e.y - was.y, e.z - was.z)))).toBeLessThan(1);
  expect(after.elements[ids.riser!]).toEqual(m.elements[ids.riser!]);
}, 90_000);

it("through a truss: the open web, never a member of it", async () => {
  // A king post truss along x, seat at 9 ft: the bottom chord's 5.5 in up from there, the post at 8 ft.
  const IN = 25.4;
  const layout = woodTrussLayout({ configuration: "king_post", spanMm: 192 * IN, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 0, overhangRightMm: 0, bottomChordDepthMm: 5.5 * IN });
  if ("problem" in layout) throw new Error(layout.problem);
  const made = woodTrussPartType({
    schema: 1, mark: "T9", configuration: "king_post", plies: 1, plyThicknessMm: 1.5 * IN, spanMm: 192 * IN, pitch: "6/12", slope: 0.5, heelMm: 9 * IN, points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, size: "2x6", depthMm: 5.5 * IN })), webs: layout.webs.map((w) => ({ ...w, size: "2x4", depthMm: 3.5 * IN })), plates: [],
    bearings: [{ id: "B1", fromMm: 0, widthMm: 3.5 * IN, elevationMm: 0 }], supplier: { name: "Example Truss Co.", drawing: "T9", revision: "B" },
  });
  if (!made.ok) throw new Error(made.problems.join(" "));
  const yard = apply(house, [
    { type: "save_part_types", label: "t", types: [{ typeId: "t-t9", definition: made.definition }] } as Command,
    { type: "place_part", partId: "t9", typeId: "t-t9", levelId: ids.l1!, position: { x: 200 * 304.8, y: 0 }, rotationDeg: 0, offsetMm: 108 * IN } as Command,
    { type: "set_element_class", elementIds: ["t9"], classId: "struct.wood_truss" } as unknown as Command,
  ]);
  const m = await run(yard, (ctx) => { ids.t = lay(ctx, "T", routes.pipe(inch(1), "copper"), 0, 111, { points: [-3, 3].map((y) => ({ ...at(205, y), height: inch(111) })) }); });
  const got = await suggest(m, ids.t!, { clearance: inch(1) });
  expect({ s: got.status, why: got.message }).toMatchObject({ s: "found" });
  expect(got.suggestions.map((s) => s.through)).toContain("open_web");
  for (const s of got.suggestions) for (const c of s.contacts) expect(c).toMatchObject({ class: "permitted", supplier: expect.stringContaining("Example Truss Co.") });
  expect(got.rejected.flatMap((r) => r.reasons).join()).not.toMatch(/cut the truss/);
}, 90_000);

it("says plainly when there is nothing to solve, or nothing it can do", async () => {
  const m = await run(house, (ctx) => {
    ids.free = lay(ctx, "Free", routes.pipe(inch(1), "copper"), 6, 60);
    const trunk = lay(ctx, "Trunk", routes.pipe(inch(1), "copper"), 8, 98.5);
    ids.trunk = trunk;
    routes.branch(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: { id: "s-Trunk", kind: "domestic_cold_water", name: "Trunk" }, trunk, points: [at(4, 8), at(4, 11)] });
  });
  expect(await suggest(m, ids.free!)).toMatchObject({ status: "not_needed" });
  expect(await suggest(m, ids.trunk!)).toMatchObject({ status: "unsupported", message: expect.stringMatching(/branch/) });
  await expect(run(m, (ctx) => { structural.suggestServiceRoutes(ctx, { run: ids.free! } as never); })).rejects.toThrow(/state the clearance/);
  await expect(run(m, (ctx) => { structural.suggestServiceRoutes(ctx, { run: ids.floor!, clearance: inch(1) }); })).rejects.toThrow(/not a pipe, duct or conduit/);
}, 90_000);

it("keeps clear of a linked model's pipe, by its clash rules and by the clearance stated, and reads it again before using a route", async () => {
  const m = await run(house, (ctx) => { ids.linked = lay(ctx, "Low", routes.pipe(inch(1), "copper"), 6, 98.5); });
  const ask = async (links?: readonly LinkedSurfaceSource[]) => {
    let got: ServiceRouteSuggestions | undefined;
    await run(m, (ctx) => { got = structural.suggestServiceRoutes(ctx, { run: ids.linked!, clearance: inch(0.5) }); ctx.report("Status", got.status); }, links);
    return got!;
  };
  const shape = (s: ServiceRouteSuggestions["suggestions"][number]) => JSON.stringify(s.points);
  const free = await ask();
  const first = free.suggestions[0]!;
  const mm = (p: (typeof first.points)[number]) => [measureIn(p.x, "mm"), measureIn(p.y, "mm"), measureIn(p.height, "mm")] as const;
  // Across the middle of the first route's longest level leg.
  const legs = first.points.slice(1).map((p, i) => [mm(first.points[i]!), mm(p)] as const).sort((a, b) => Math.hypot(b[0][0] - b[1][0], b[0][1] - b[1][1]) - Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]));
  const [from, to] = legs[0]!;
  const mid = { x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2, z: (from[2] + to[2]) / 2 };
  // Clear of it by far: the same answer as with no link at all.
  expect((await ask([linkedPipe({ ...mid, z: 300 })])).suggestions.map(shape)).toEqual(free.suggestions.map(shape));
  // Through it, and beside it by less than the clearance stated but not touching (both are 1-1/8 in. outside).
  for (const [z, why] of [[mid.z, /./], [mid.z - 28.575 - 6, /closer|clear/i]] as const) {
    const links = [linkedPipe({ ...mid, z })];
    const blocked = await ask(links);
    expect(blocked.suggestions.map(shape)).not.toContain(shape(first));
    const same = blocked.rejected.find((r) => shape(r) === shape(first));
    if (same) expect(same.reasons.join(" ")).toMatch(why);
    // Suggested before the link moved there: refused, with nothing changed.
    await expect(run(m, (ctx) => { structural.useServiceRoute(ctx, free, first); }, links)).rejects.toThrow(/Water main/);
  }
  // Where nothing is in its way it still goes in.
  expect((await run(m, (ctx) => { structural.useServiceRoute(ctx, free, first); }, [linkedPipe({ ...mid, z: 300 })])).elements[ids.linked!]).toBeUndefined();
}, 90_000);

describe("a drain with room only for a flatter way round", () => {
  // 40 ft beside the house with a riser in its line. Its ends are fixed, so any way round is longer and flatter.
  const beside = async (size: number, fall: number, own?: number) => {
    const m = await run(house, (ctx) => {
      ids.dr = lay(ctx, "dr", routes.pipe(inch(size), "pvc"), 6, 80, { system: drainSystem, points: [at(-12, -4), at(28, -4)], slope: slope(fall) });
      routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-w", kind: "domestic_cold_water", name: "W" }, height: inch(2), points: [{ ...at(8, -4), height: inch(2) }, { ...at(8, -4), height: inch(160) }] });
    });
    return own === undefined ? m : apply(m, [{ type: "set_system_design", systemId: "s-dr", design: { pipe: { slopes: [{ maxNominalIn: 1000, inPerFt: own }] } } }]);
  };
  const look = (m: ModelState, more: { minSlope?: ReturnType<typeof slope> } = {}) => suggest(m, ids.dr!, { reach: ft(6), ...more });
  const network = async (m: ModelState, more: { minSlope?: ReturnType<typeof slope> } = {}) => {
    let got: NetworkRouteSuggestions | undefined;
    await run(m, (ctx) => { got = structural.suggestNetworkRoutes(ctx, { of: "Drain", clearance: inch(0.5), reach: ft(6), ...more }); ctx.report("Status", got.status); });
    return got!;
  };

  it("8 in. at 1/8 is never laid flatter unless the script asks", async () => {
    const m = await beside(8, 0.125);
    expect(await look(m)).toMatchObject({ status: "none_found", suggestions: [], message: expect.stringMatching(/0\.125 is the least/) });
    const asked = await look(m, { minSlope: slope(0.0625) });
    expect(asked.status).toBe("found");
    for (const s of asked.suggestions) expect(s.slopeInPerFt!).toBeCloseTo((5 / inches(s.length)) * 12, 2);
    expect(asked.suggestions[0]!.slopeInPerFt!).toBeLessThan(0.12);
  }, 90_000);

  it("the network search keeps to the same", async () => {
    const m = await beside(8, 0.125);
    expect((await network(m)).suggestions.filter((s) => s.leastSlopeInPerFt! < 0.123)).toEqual([]);
    const asked = await network(m, { minSlope: slope(0.0625) });
    expect(asked.status).toBe("found");
    expect(Math.min(...asked.suggestions.map((s) => s.leastSlopeInPerFt!))).toBeLessThan(0.12);
  }, 90_000);

  it("8 in. already at 0.1 stays there and goes no flatter", async () => {
    const m = await beside(8, 0.1);
    expect(await look(m)).toMatchObject({ status: "none_found", message: expect.stringMatching(/0\.100 is the least/) });
    expect((await network(m)).suggestions.filter((s) => s.leastSlopeInPerFt! < 0.098)).toEqual([]);
  }, 90_000);

  it("a system with its own 1/16 slopes, and a 3 in. drain, are routed down to their own least", async () => {
    const own = await beside(8, 0.125, 0.0625);
    expect((await look(own)).suggestions[0]!.slopeInPerFt!).toBeLessThan(0.12);
    expect(Math.min(...(await network(own)).suggestions.map((s) => s.leastSlopeInPerFt!))).toBeLessThan(0.12);
    const small = await look(await beside(3, 0.25));
    expect(small.status).toBe("found");
    expect(small.suggestions[0]!.slopeInPerFt!).toBeLessThan(0.25);
    expect(small.suggestions[0]!.slopeInPerFt!).toBeGreaterThanOrEqual(0.125);
    expect(await look(await beside(3, 0.125))).toMatchObject({ status: "none_found", message: expect.stringMatching(/flatter than the 1\/8" per ft/) });
  }, 90_000);
});

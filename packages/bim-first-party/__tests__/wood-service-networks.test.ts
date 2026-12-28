/**
 * @jest-environment node
 *
 * structural.suggestNetworkRoutes and useNetworkRoute: whole connected services
 * past wood framing, tried on copies, with every joint and fall kept.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type LinkedSurfaceSource, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, equipment, routes, runScript, sliceModel, structural, units, type NetworkRouteCandidate, type NetworkRoutesSpec, type NetworkRouteSuggestions, type ScriptContext } from "@permitzip/bim-script";
import { serviceContactsOf } from "@permitzip/bim-pack-structural";
import { installFirstPartyAddOns } from "../src";
import { linkedPipe } from "./fixtures/linked-pipe";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "routing:connect_into"];
const { ft, in: inch } = units;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function edits(model: ModelState, body: (ctx: ScriptContext) => void, linkedSources?: readonly LinkedSurfaceSource[]): Promise<readonly Command[]> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true, ...(linkedSources ? { linked: true } : {}) }, run: (ctx) => { body(ctx); ctx.report("Done", 1); } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES, {}, linkedSources ? { linkedSources } : {}), values: {}, scriptHash: "sha256:service-networks" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 900));
  return output.batches;
}
const run = async (model: ModelState, body: (ctx: ScriptContext) => void) => apply(model, await edits(model, body));
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const irc: Command = {
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
} as Command;
const EMPTY: ModelState = { modelId: "service-networks", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const ids: Record<string, string> = {};
let house: ModelState;
/** A floor of joists 16 ft long and 12 ft deep, from 98 in above the level. */
const bay = (ctx: ScriptContext, y0: number, joist: { joistSize: string } | { joistProduct: Parameters<typeof structural.frameFloor>[1]["joistProduct"] }, wide = 16) => {
  const supports = [y0, y0 + 12].map((y) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(wide, y), thickness: inch(5.5), height: inch(98) }));
  const deck = building.floor(ctx, { level: ids.l2!, thickness: inch(0.75), points: [at(0, y0), at(wide, y0), at(wide, y0 + 12), at(0, y0 + 12)] });
  return structural.frameFloor(ctx, { floor: deck, spacing: inch(16), direction: 90, supports, ...joist });
};
const levels = (ctx: ScriptContext) => { ids.l1 = building.level(ctx, { name: "L1", elevation: ft(0) }); ids.l2 = building.level(ctx, { name: "L2", elevation: ft(9) }); };
beforeAll(async () => {
  house = apply(await run(EMPTY, (ctx) => {
    levels(ctx);
    ids.floor = bay(ctx, 0, { joistSize: "2x10" });
    ids.engineered = bay(ctx, 20, { joistProduct: { kind: "i_joist", label: "SAMPLE I-JOIST", manufacturer: "Example Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) } });
  }), [irc]);
}, 90_000);

const water = (id: string, name: string) => ({ id, kind: "domestic_cold_water", name }) as const;
/** A main at the joists' bottom edge with a riser down at each end, and a branch off its middle. */
const branched = (ctx: ScriptContext, y: number, system: ReturnType<typeof water>, up = 98.5) => {
  const [low, high] = [inch(40), inch(up)];
  const main = routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system, height: low, points: [{ ...at(2, y), height: low }, { ...at(2, y), height: high }, { ...at(12, y), height: high }, { ...at(12, y), height: low }] }).segment(2);
  const branch = routes.branch(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system, trunk: main, points: [at(7, y), at(7, y + 3)] });
  return { main, branch: branch.segment(1) };
};
const clearance = inch(0.5);
const suggest = async (m: ModelState, of: NetworkRoutesSpec["of"], more: Partial<NetworkRoutesSpec> = {}) => {
  let got: NetworkRouteSuggestions | undefined;
  expect(await edits(m, (ctx) => { got = structural.suggestNetworkRoutes(ctx, { of, clearance, ...more }); })).toEqual([]);
  return got!;
};
const use = (m: ModelState, got: NetworkRouteSuggestions, way: NetworkRouteCandidate = got.suggestions[0]!) => edits(m, (ctx) => { structural.useNetworkRoute(ctx, got, way); });
type Run = Extract<ModelState["elements"][string], { kind: "run_segment" }>;
const runsOf = (m: ModelState, system: string) => Object.values(m.elements).filter((e): e is Run => e.kind === "run_segment" && e.systemId === system);
/** Every run and fitting reached from one run through its joints, taps included. */
function joined(m: ModelState, system: string): number {
  const near = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { for (const [x, y] of [[a, b], [b, a]] as const) near.set(x, (near.get(x) ?? new Set()).add(y)); };
  for (const s of runsOf(m, system)) for (const p of ["start", "end"] as const) { const l = s.links[p]; if (l) link(s.id, l.elementId); }
  for (const e of Object.values(m.elements)) if (e.kind === "run_fitting" && e.host) link(e.id, e.host.segmentId as string);
  const first = runsOf(m, system)[0]!.id as string, seen = new Set([first]), queue = [first];
  for (let id = queue.pop(); id; id = queue.pop()) for (const n of near.get(id) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  return runsOf(m, system).filter((s) => seen.has(s.id)).length;
}
const others = (m: ModelState, systems: readonly string[]) => Object.fromEntries(Object.entries(m.elements).filter(([, e]) => !((e.kind === "run_segment" || e.kind === "run_fitting") && systems.includes(e.systemId ?? "")) && e.kind !== "mep_system"));

it("moves a main with its risers and its branch, joined as they were, and one Undo puts it back", async () => {
  const m = await run(house, (ctx) => { Object.assign(ids, branched(ctx, 6, water("s-n", "N"))); });
  // Asked by its branch: the whole of what it is joined to comes along.
  const got = await suggest(m, ids.branch!);
  expect(got).toMatchObject({ status: "found", networks: [{ name: "N", runs: 4, risers: 2, gravity: false, equipment: [], openEnds: 3 }], message: expect.stringMatching(/Nothing was changed/) });
  expect(got.conflicts.length).toBeGreaterThan(5);
  expect(got.allowed.map((a) => a.allows).join()).toMatch(/a hole to a third of its depth/);
  expect(got.suggestions.map((s) => s.rank)).toEqual(got.suggestions.map((_, i) => i + 1));
  for (const s of got.suggestions) {
    expect([s.reasons, s.because, s.changes.length > 0]).toEqual([[], expect.stringMatching(/run, .* fittings, .* holes in the framing/), true]);
    expect(s.contacts.every((c) => c.class === "permitted" || c.class === "intended")).toBe(true);
  }
  for (const r of got.rejected) expect([r.rank, r.reasons.length > 0]).toEqual([null, true]);
  expect(got.limits.join(" ")).toMatch(/of at most 80 layouts.*may be shorter/);

  const log = new Log(m);
  const cmds = await use(m, got);
  expect(cmds).toHaveLength(1);
  const done = log.ok(cmds[0] as never);
  const after = log.head;
  expect([joined(after, "s-n"), runsOf(after, "s-n").length]).toEqual([4, 4]);
  expect(others(after, ["s-n"])).toEqual(others(m, ["s-n"]));
  // The risers' lower ends are where they were.
  for (const x of [2, 12]) expect(runsOf(after, "s-n").some((s) => [s.start, s.end].some((p) => Math.hypot(p.x - x * 304.8, p.y - 6 * 304.8) < 1 && Math.abs(p.z - 40 * 25.4) < 1))).toBe(true);
  // Clear now, so a second look has nothing to do, and the first answer is out of date.
  expect(await suggest(after, "N")).toMatchObject({ status: "not_needed", suggestions: [] });
  await expect(use(after, got)).rejects.toThrow(/changed since this was suggested/);
  log.ok({ type: "undo", revision: done.revision } as never);
  const lines = (x: ModelState) => runsOf(x, "s-n").map((s) => [s.id, s.start, s.end, s.links, s.branches]);
  expect(lines(log.head)).toEqual(lines(m));

  // Something new in its way: a second reroute from where it is.
  const crossed = await run(after, (ctx) => {
    const z = runsOf(after, "s-n").find((s) => s.id === ids.main)!;
    const h = inch(z.start.z / 25.4);
    routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(2), "copper"), system: water("s-x", "X"), height: h, points: [at(4, 3), at(4, 9)] });
  });
  const again = await suggest(crossed, "N");
  expect(again).toMatchObject({ status: "found" });
  expect(again.conflicts.map((c) => c.text).join()).toMatch(/clash|runs into|closer/i);
  const twice = apply(crossed, await use(crossed, again));
  expect(await suggest(twice, "N")).toMatchObject({ status: "not_needed" });
  expect(joined(twice, "s-n")).toBe(runsOf(twice, "s-n").length);
  expect(runsOf(twice, "s-x")).toEqual(runsOf(crossed, "s-x"));
}, 90_000);

it("is out of date once the framing moves or changes", async () => {
  const m = await run(house, (ctx) => { ids.replaced = branched(ctx, 6, water("s-n", "N")).branch; });
  const got = await suggest(m, "N");
  // Replaying a candidate from before a drawing was tagged cannot silently
  // discard the tag if its replacement would remove the original run.
  const branch = ids.replaced!;
  const tagged = apply(m, [
    { type: "create_view", viewId: "net-plan", name: "Service plan", viewType: "floor_plan", props: { level: ids.l1!, scale: 48 } },
    { type: "add_drawing_item", itemId: "net-tag", ownerId: "net-plan", shape: "tag", points: [{ x: 2300, y: 1800 }], tag: { elementId: branch, template: "auto", leader: true } },
  ] as Command[]);
  const candidate = got.suggestions[0]!;
  const replace = { type: "delete_elements", ids: [branch], policy: "disconnect" } as Command;
  await expect(use(tagged, got, { ...candidate, commands: [replace, ...candidate.commands] })).rejects.toThrow(/drawing tag.*net-tag/);
  expect(tagged.elements["net-tag"]).toBeDefined();
  const moved = apply(m, [{ type: "set_element_values", elementIds: [ids.floor!], values: { "struct.floor_joist_spacing_mm": 304.8 } } as never]);
  await expect(use(moved, got)).rejects.toThrow(/changed since this was suggested/);
  // A way that isn't clear can't be used at all.
  if (got.rejected[0]) await expect(use(m, got, got.rejected[0])).rejects.toThrow(/isn't clear/);
}, 90_000);

const sanitary = { id: "s-d", kind: "sanitary", name: "D" } as const;
it("keeps a drain falling the same way, with its branch joined, and never dips it", async () => {
  const m = await run(house, (ctx) => {
    const r = routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(3), "pvc"), system: sanitary, height: inch(99), slope: { rise: inch(0.25), per: ft(1) }, points: [at(2, 6), at(12, 6)] });
    ids.drain = r.segment(1);
    routes.branch(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(2), "pvc"), system: sanitary, trunk: ids.drain, points: [at(8, 6), at(8, 9)] });
  });
  const got = await suggest(m, "D");
  expect(got).toMatchObject({ status: "found", networks: [{ gravity: true, runs: 2 }] });
  for (const s of [...got.suggestions, ...got.rejected]) expect(s.changes.join()).not.toMatch(/dip/i);
  for (const s of got.suggestions) expect(s.leastSlopeInPerFt!).toBeGreaterThanOrEqual(0.25 - 1e-6);
  const after = apply(m, await use(m, got));
  expect(joined(after, "s-d")).toBe(runsOf(after, "s-d").length);
  const fall = (x: ModelState) => runsOf(x, "s-d").map((s) => Math.sign(s.end.z - s.start.z)).sort();
  expect(fall(after)).toEqual(fall(m));
  // More fall than it has can't be made between two fixed ends, and it says so.
  const steeper = await suggest(m, "D", { minSlope: { rise: inch(1), per: ft(1) } });
  expect(steeper.status).toBe("none_found");
  expect(steeper.message).toMatch(/doesn't show that none exists/);
}, 90_000);

it("moves two trades as one change, and never into each other", async () => {
  const m = await run(house, (ctx) => {
    branched(ctx, 6, water("s-n", "N"));
    routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(2), "pvc"), system: sanitary, height: inch(99.5), slope: { rise: inch(0.25), per: ft(1) }, points: [at(3, 3), at(13, 3)] });
  });
  const got = await suggest(m, ["N", "D"]);
  expect(got).toMatchObject({ status: "found" });
  expect(got.networks.map((n) => n.name).sort()).toEqual(["D", "N"]);
  const both = got.suggestions[0]!.changes.join("; ");
  expect(both).toMatch(/\bN\b/);
  expect(both).toMatch(/\bD\b/);
  const cmds = await use(m, got);
  expect(cmds).toHaveLength(1);
  const after = apply(m, cmds);
  expect(await suggest(after, ["N", "D"])).toMatchObject({ status: "not_needed" });
  expect(others(after, ["s-n", "s-d"])).toEqual(others(m, ["s-n", "s-d"]));
}, 90_000);

it("leaves equipment where it is, still joined", async () => {
  const m = await run(house, (ctx) => {
    const heater = equipment.place(ctx, { level: ids.l1!, type: "builtin:plumbing-water-heater-electric-tank@1", at: at(3, 9), mark: "WH-1" });
    ids.heater = heater.id;
    const { main } = branched(ctx, 6, water("s-n", "N"));
    routes.connectInto(ctx, { from: [{ elementId: heater.id, port: "cw" }], into: main });
  });
  const got = await suggest(m, "N");
  expect(got.networks[0]!.equipment.length).toBe(1);
  expect({ s: got.status, m: got.message }).toMatchObject({ s: "found" });
  const after = apply(m, await use(m, got));
  expect(after.elements[ids.heater!]).toEqual(m.elements[ids.heater!]);
  expect(after.connections.length).toBe(m.connections.length);
  expect((await suggest(after, "N")).networks[0]!.equipment).toEqual(got.networks[0]!.equipment);
}, 90_000);

it("takes engineered wood only by its maker's rows", async () => {
  const m = await run(house, (ctx) => { branched(ctx, 26, water("s-i", "I")); });
  const got = await suggest(m, "I");
  expect(got.allowed).toEqual([expect.objectContaining({ allows: expect.stringMatching(/maker's hole rows/) })]);
  for (const s of got.suggestions) expect([s.holes, s.contacts]).toEqual([0, []]);
  const rows = [{ members: ["SAMPLE I-JOIST"], shape: "round" as const, max: inch(4), fromSupport: inch(12), spacing: inch(8), flange: inch(1.5), source: "Synthetic hole chart", revision: "A" }];
  const ruled = await suggest(m, "I", { holeRules: rows, maxRoutes: 6 });
  expect(ruled.suggestions.some((s) => s.holes > 0)).toBe(true);
}, 90_000);

it("says what it can't do", async () => {
  const m = await run(house, (ctx) => { branched(ctx, 6, water("s-n", "N"), 60); });
  expect(await suggest(m, "N")).toMatchObject({ status: "not_needed" });
  await expect(edits(m, (ctx) => { structural.suggestNetworkRoutes(ctx, { of: "N" } as never); })).rejects.toThrow(/state the clearance/);
  await expect(suggest(m, ids.floor!)).rejects.toThrow(/not a run, a fitting or a system/);
  await expect(suggest(m, [])).rejects.toThrow(/at least one/);
  await expect(suggest(m, "N", { reech: 1 } as never)).rejects.toThrow(/reech/);
}, 90_000);

it("answers for a house's worth of framing and services, and only copies what is near", async () => {
  // Eight floors of 40 ft: about 250 joists, and 24 branched mains, one of them asked about.
  const big = apply(await run(EMPTY, (ctx) => {
    levels(ctx);
    for (let i = 0; i < 8; i++) { bay(ctx, i * 14, { joistSize: "2x10" }, 40); for (const y of [2, 5, 8]) branched(ctx, i * 14 + y, water(`s-${i}-${y}`, `W${i}-${y}`)); }
  }), [irc]);
  const small = await run(house, (ctx) => { branched(ctx, 5, water("s-n", "N")); });
  const timed = async (m: ModelState, of: string) => { const t = performance.now(); const got = await suggest(m, of); return { ms: performance.now() - t, got }; };
  await timed(small, "N");
  const one = await timed(small, "N"), many = await timed(big, "W4-5");
  expect(many.got.status).toBe("found");
  process.stdout.write(`service networks: one floor ${Math.round(one.ms)} ms, ${Object.keys(big.elements).length} elements ${Math.round(many.ms)} ms\n`);
  // 24 times the services: far from 24 times as long.
  expect(many.ms).toBeLessThan(10_000);
}, 120_000);

it("measures a service that stands clear of the framing once, not once a try, and still reads one that was moved", async () => {
  const m = await run(house, (ctx) => { branched(ctx, 5, water("s-n", "N")); });
  const main = runsOf(m, "s-n").find((r) => Math.abs(r.start.z - r.end.z) < 1 && Math.abs(r.start.x - r.end.x) > 1)!;
  const contacts = (elements: ModelState["elements"], knownClear?: ReadonlySet<ModelState["elements"][string]>) => serviceContactsOf(elements, [ids.floor!], "imperial", knownClear ? { knownClear } : {}).contacts.filter((c) => c.serviceId === main.id);
  expect(contacts(m.elements).length).toBeGreaterThan(0);
  // Marked as clear, the same run isn't measured again; a changed copy of it is another object, so it is.
  const marked = new Set([m.elements[main.id]!]);
  expect(contacts({ ...m.elements }, marked)).toEqual([]);
  expect(contacts({ ...m.elements, [main.id]: { ...main } }, marked)).toEqual(contacts(m.elements));
  // The search marks what stands well away, and answers as it does without it there.
  const far = await run(m, (ctx) => { for (let i = 0; i < 6; i++) branched(ctx, 60 + i * 4, water(`s-far-${i}`, `Far ${i}`)); });
  const [near, crowded] = [await suggest(m, "N"), await suggest(far, "N")];
  expect(near.status).toBe("found");
  expect(crowded.suggestions.map((s) => [s.rank, s.changes, s.holes, s.reasons])).toEqual(near.suggestions.map((s) => [s.rank, s.changes, s.holes, s.reasons]));
}, 90_000);

it("goes round a linked model's pipe, and is out of date once a link near it moves", async () => {
  const m = await run(house, (ctx) => { Object.assign(ids, branched(ctx, 6, water("s-n", "N"))); });
  const ask = async (links?: readonly LinkedSurfaceSource[]) => {
    let got: NetworkRouteSuggestions | undefined;
    expect(await edits(m, (ctx) => { got = structural.suggestNetworkRoutes(ctx, { of: "N", clearance }); }, links)).toEqual([]);
    return got!;
  };
  const replay = (got: NetworkRouteSuggestions, links?: readonly LinkedSurfaceSource[]) => edits(m, (ctx) => { structural.useNetworkRoute(ctx, got, got.suggestions[0]!); }, links);
  const free = await ask(), first = JSON.stringify(free.suggestions[0]!.commands);
  // The first way's main, where it would lie: a linked pipe across it.
  const main = runsOf(apply(m, free.suggestions[0]!.commands), "s-n").reduce((a, b) => (Math.hypot(b.start.x - b.end.x, b.start.y - b.end.y) > Math.hypot(a.start.x - a.end.x, a.start.y - a.end.y) ? b : a));
  const mid = { x: main.start.x + (main.end.x - main.start.x) / 4, y: (main.start.y + main.end.y) / 2, z: (main.start.z + main.end.z) / 2 };
  const across = [linkedPipe(mid)];
  const blocked = await ask(across);
  expect(blocked.suggestions.map((s) => JSON.stringify(s.commands))).not.toContain(first);
  await expect(replay(free, across)).rejects.toThrow(/changed since this was suggested/);

  // One beside it, clear of the first way: the way holds while the link stays, and not once it moves, even to another clear place.
  const beside = (y: number) => [linkedPipe({ ...mid, y: mid.y + y, z: mid.z - 250 })];
  const near = await ask(beside(0));
  expect(near.status).toBe("found");
  expect((await replay(near, beside(0))).length).toBe(1);
  await expect(replay(near, beside(40))).rejects.toThrow(/changed since this was suggested/);
  await expect(replay(near)).rejects.toThrow(/changed since this was suggested/);
  // One across the site is no part of it.
  const far = (x: number) => [...beside(0), { ...linkedPipe({ x, y: 90_000, z: 0 }), linkId: "far" }];
  expect((await replay(near, far(90_000))).length).toBe(1);
}, 90_000);

it("keeps a moved run on its side of a wall beyond the first reach", async () => {
  const m = await run(EMPTY, (ctx) => {
    levels(ctx);
    routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: water("s-free", "Free"), height: ft(4), points: [at(0, 0), at(0, 10)] });
  });
  const links: LinkedSurfaceSource[] = [100, 320].map((x, i) => ({
    linkId: "link-" + i, modelId: "services", label: "Services",
    elements: [{
      globalId: "7SvcPipe0000000000000L", name: "Water main", ifcClass: "IFCPIPESEGMENT", kind: "pipe",
      box: [x - 100, 500, 1119.2, x + 100, 700, 1319.2],
      straight: { from: [x, 500, 1219.2], to: [x, 700, 1219.2], shape: "round", widthMm: 200, heightMm: 200 },
    }],
  }));
  const { mm } = units;
  const walled = await run(m, (ctx) => {
    building.wall(ctx, { level: ids.l1!, from: { x: mm(365), y: mm(1200) }, to: { x: mm(365), y: mm(1800) }, thickness: mm(70), height: ft(8) });
  });
  const crosses = async (model: ModelState) => {
    let got: NetworkRouteSuggestions | undefined;
    expect(await edits(model, (ctx) => {
      got = structural.suggestNetworkRoutes(ctx, { of: "Free", clearance: mm(40), reach: mm(260), maxRoutes: 8 });
    }, links)).toEqual([]);
    return got!.suggestions.some((s) => s.commands.length === 2 && s.commands.every((c) => c.type === "move_elements") &&
      (runsOf(apply(model, s.commands), "s-free")[0]?.start.x ?? 0) > 460);
  };
  // The run can step to x = 255.3 and then 475.3. The wall at x = 330..400 separates those placements.
  expect(await crosses(m)).toBe(true);
  expect(await crosses(walled)).toBe(false);
}, 90_000);

it("refreshes clearance beyond the first move during search and when replaying a suggestion", async () => {
  const m = await run(EMPTY, (ctx) => {
    levels(ctx);
    routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: water("s-free", "Free"), height: ft(4), points: [at(0, 0), at(0, 10)] });
  });
  const links = (last: number) => [-35, 200, last].map((x, i) => ({ ...linkedPipe({ x, y: 1524, z: 1219.2 }), linkId: "link-" + i }));
  const ask = async (last: number) => {
    let got: NetworkRouteSuggestions | undefined;
    expect(await edits(m, (ctx) => { got = structural.suggestNetworkRoutes(ctx, { of: "Free", clearance: inch(10), reach: inch(10), maxRoutes: 8 }); }, links(last))).toEqual([]);
    return got!;
  };
  const twoMoves = (s: NetworkRouteCandidate) => s.commands.length === 2 && s.commands.every((c) => c.type === "move_elements") &&
    Math.abs((runsOf(apply(m, s.commands), "s-free")[0]?.start.x ?? 0) - 483.6) < 0.1;
  const free = await ask(1000), way = free.suggestions.find(twoMoves);
  expect(way).toBeDefined();
  const replay = (last: number) => edits(m, (ctx) => { structural.useNetworkRoute(ctx, free, way!); }, links(last));
  expect(runsOf(apply(m, await replay(1000)), "s-free")[0]?.start.x).toBeCloseTo(483.6, 1);
  // At x = 483.6 the third pipe leaves only 740 - 483.6 - 28.575 = 227.825 mm of the required 254 mm.
  expect((await ask(740)).suggestions.some(twoMoves)).toBe(false);
  await expect(replay(740)).rejects.toThrow(/isn't clear|changed since/);
  // Both locations are inside the second placement's measured area and clear of its pipe.
  // Only the third link's geometry changes. Reuse the same model revision and linkId.
  const near = await ask(785), selected = near.suggestions.find(twoMoves);
  expect(selected).toBeDefined();
  const replayNear = (x: number) => edits(m, (ctx) => { structural.useNetworkRoute(ctx, near, selected!); }, links(x));
  expect(runsOf(apply(m, await replayNear(785)), "s-free")[0]?.start.x).toBeCloseTo(483.6, 1);
  expect((await ask(790)).suggestions.some(twoMoves)).toBe(true);
  await expect(replayNear(790)).rejects.toThrow(/changed since this was suggested/);
}, 90_000);

it("keeps a fitted linked pipe in reach when its mesh falls short of the cylinder", async () => {
  const m = await run(EMPTY, (ctx) => {
    levels(ctx);
    routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: water("s-free", "Free"), height: ft(4), points: [at(0, 0), at(0, 10)] });
  });
  const links = (gap: number, half: number): LinkedSurfaceSource[] => {
    // 1 in. copper has a 28.575 mm outside diameter. The linked pipe has a 600 mm radius.
    const x = 28.575 / 2 + gap + 600, z = 1219.2;
    return [{ modelId: "services", label: "Services", elements: [{
      globalId: "main", name: "Water main", ifcClass: "IFCPIPESEGMENT", kind: "pipe",
      box: [x - half, 500, z - half, x + half, 2500, z + half],
      straight: { from: [x, 500, z], to: [x, 2500, z], shape: "round", widthMm: 1200, heightMm: 1200 },
    }] }];
  };
  const ask = async (gap: number, half: number) => {
    let got: NetworkRouteSuggestions | undefined;
    expect(await edits(m, (ctx) => {
      got = structural.suggestNetworkRoutes(ctx, { of: "Free", clearance: units.mm(40), reach: units.mm(10) });
    }, links(gap, half))).toEqual([]);
    return got!;
  };
  // Turning the octagon by half a facet pulls its bounds in by 45.67 mm on each side.
  const rotated = 600 * Math.cos(Math.PI / 8);
  const aligned = await ask(39, 600), turned = await ask(39, rotated);
  expect(aligned.conflicts).toHaveLength(1);
  expect(turned.conflicts).toEqual(aligned.conflicts);
  expect(turned.status).toBe("found");
  const moved = await edits(m, (ctx) => { structural.useNetworkRoute(ctx, turned, turned.suggestions[0]!); }, links(39, rotated));
  expect(runsOf(apply(m, moved), "s-free")[0]?.start.x).toBeLessThanOrEqual(-1);
  expect((await ask(41, rotated)).status).toBe("not_needed");
});

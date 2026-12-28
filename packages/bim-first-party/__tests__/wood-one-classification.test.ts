/**
 * @jest-environment node
 *
 * One word for each meeting of a service and wood framing: a wall's solid and
 * its own studs, saved framing and saved fire blocks never list a pair twice.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { serviceContactsOf } from "@permitzip/bim-pack-structural";
import { building, defineScript, routes, runScript, sliceModel, structural, units, type FireBlockingSpec, type ScriptContext } from "@permitzip/bim-script";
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
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:one-class" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 400));
  return apply(model, output.batches);
}
const HARD = "clash-hard", LIMITS = "struct.framing_cut_limits", REVIEW = "struct.framing_cut_review", BLOCKS = "struct.fire_blocking_services";
const WATCHED = [HARD, LIMITS, REVIEW, BLOCKS];
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const config = { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1 };
const found = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return e.check({ config }).filter((f) => WATCHED.includes(f.rule)); };
const about = (m: ModelState, id: string) => found(m).filter((f) => f.elementIds.includes(id as never));
const irc = {
  type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021",
  inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high",
} as Command;
const ids: Record<string, string> = {};
let house: ModelState;
beforeAll(async () => {
  house = apply(await run({ modelId: "one-class", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    ids.l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: ids.l1!, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) });
    [ids.south, ids.north] = [wall(0), wall(12)];
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
    ids.wall = structural.frameWall(ctx, { wall: ids.south, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing" });
    ids.floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [ids.south, ids.north] });
  }), [irc]);
}, 60_000);
/** A level pipe inside the south wall, 4 ft up, from 2 to 8 ft along it. */
const inWall = (ctx: ScriptContext, name: string, size: number, y = 0) => routes.along(ctx, {
  level: ids.l1!, domain: "pipe", size: routes.pipe(inch(size), "copper"), system: { id: `s-${name}`, kind: "domestic_cold_water", name }, height: ft(4), points: [at(2, y), at(8, y)],
}).segment(1);
const contactsIn = (m: ModelState, pipe: string) => serviceContactsOf(m.elements, [ids.wall!], "imperial", {}).contacts.filter((c) => c.serviceId === pipe).length;
const parts = (m: ModelState, was: ModelState) => Object.keys(m.elements).filter((id) => m.elements[id]?.kind === "part" && !was.elements[id]);

it("a wall drawn as one solid beside its own framing meets neither the framing nor its saved parts", async () => {
  expect(found(house)).toEqual([]);
  const saved = await run(house, (ctx) => { structural.saveWallFraming(ctx, ids.wall!); structural.saveFloorFraming(ctx, ids.floor!); });
  expect(parts(saved, house).length).toBeGreaterThan(20);
  expect(found(saved)).toEqual([]);
});

it("a pipe in a framed wall is judged by the studs it passes, once each, and not by the wall's solid too", async () => {
  let pipe = "";
  const good = await run(house, (ctx) => { pipe = inWall(ctx, "good", 1); });
  expect(about(good, pipe)).toEqual([]);
  // 4 in is over 60% of 5.5 in.
  const bad = await run(house, (ctx) => { pipe = inWall(ctx, "bad", 4); });
  const rows = about(bad, pipe);
  expect([...new Set(rows.map((f) => f.rule))]).toEqual([LIMITS]);
  expect(new Set(rows.map((f) => f.message)).size).toBe(rows.length);
  // Saved as parts, each stud is a thing of its own: one row for each it passes.
  const saved = await run(bad, (ctx) => { structural.saveWallFraming(ctx, ids.wall!); });
  const each = about(saved, pipe), studs = contactsIn(bad, pipe);
  expect(studs).toBeGreaterThan(3);
  expect(each.map((f) => f.rule)).toEqual(Array.from({ length: studs }, () => LIMITS));
  expect(new Set(each.map((f) => [...f.elementIds].sort().join())).size).toBe(studs);
  // An edit to the pipe alone says the same as a full check.
  const e = new LintEngine();
  e.build(house, []);
  const live = lintEdit(e, { before: house, after: bad, changedIds: Object.keys(bad.elements).filter((k) => !house.elements[k]), options: { config }, budgetMs: 60_000 });
  expect(new Set(JSON.stringify(live).match(/"rule":"(clash-hard|struct\.framing_cut_[a-z]+)"/g))).toEqual(new Set([`"rule":"${LIMITS}"`]));
});

it("a wall with no framing, a rated one, and a pipe half out of its framing keep the shared rule's finding", async () => {
  let pipe = "";
  const unframed = await run(house, (ctx) => { pipe = inWall(ctx, "north", 1, 12); });
  expect(about(unframed, pipe).map((f) => f.rule)).toEqual([HARD]);
  const rated = await run(house, (ctx) => { pipe = inWall(ctx, "rated", 1); ctx.edit({ type: "set_element_values", elementIds: [ids.south!], values: { "arch.fire_resistance": "1 HR" } }); });
  expect(about(rated, pipe).map((f) => f.rule)).toContain(HARD);
});

it("saved fire blocks are the framing's own, and a pipe through one is listed once", async () => {
  let pipe = "";
  const from = (source: string) => ({ source });
  const blocked = await run(house, (ctx) => {
    const spec: FireBlockingSpec = {
      framing: [ids.wall!, ids.floor!], dwelling: { kind: "one_family", ...from("test") }, material: { kind: "lumber_2x", ...from("test") }, amendments: { text: "none", ...from("test") },
      spaces: [{ kind: "soffit", id: "K1", level: ids.l1!, what: "soffit", outline: [at(1, 0.23), at(5, 0.23), at(5, 2), at(1, 2)], underside: ft(6), source: "test" }],
      decisions: [{ at: `${ids.wall}/soffit:K1/underside`, do: "block", source: "test" }],
    };
    ids.fb = structural.fireBlocking(ctx, spec);
  });
  const saved = await run(blocked, (ctx) => { structural.saveWallFraming(ctx, ids.wall!); structural.saveFireBlocking(ctx, ids.fb!); });
  const own = parts(saved, blocked);
  expect(own.length).toBeGreaterThan(10);
  expect(found(saved)).toEqual([]);
  for (const base of [blocked, saved]) {
    const piped = await run(base, (ctx) => { pipe = routes.along(ctx, { level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-r", kind: "domestic_cold_water", name: "r" }, height: ft(4), points: [{ ...at(2, 0), height: ft(4) }, { ...at(2, 0), height: ft(7.5) }] }).segment(1); });
    expect(about(piped, pipe).map((f) => f.rule)).toEqual([BLOCKS]);
  }
});

/**
 * @jest-environment node
 *
 * Services through fireblocked framing, connectors and fire blocking through
 * the live checks: the openings around pipes are reported once each, a stated
 * seal clears only its own, a rated wall is told apart, and a live check after
 * an edit says what a full one does.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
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
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:fb-live" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 400));
  return apply(model, output.batches);
}
const SERVICES = "struct.fire_blocking_services";
const OURS = [SERVICES, "struct.fire_blocking_inputs", "struct.fire_blocking_review", "struct.wood_connector_check", "struct.wood_connector_review"];
const config = { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1 };
const found = (m: ModelState, rules: readonly string[] = OURS) => { const e = new LintEngine(); e.build(m, []); return e.check({ config }).filter((f) => rules.includes(f.rule)); };
const texts = (m: ModelState) => found(m).map((f) => `${f.rule}: ${f.message}`).sort();
const from = (source: string) => ({ source });
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

const ids: Record<string, string> = {};
const fire = (ctx: ScriptContext, over: Partial<FireBlockingSpec> = {}, id?: string) => structural.fireBlocking(ctx, {
  framing: [ids.wall!, ids.floor!], dwelling: { kind: "one_family", ...from("test") }, material: { kind: "lumber_2x", ...from("test") }, amendments: { text: "none", ...from("test") }, ...over, ...(id ? { id } : {}),
});
const hanger = (lb: number) => ({ origin: "engineer" as const, basis: "asd" as const, source: "test capacity", model: "Test hanger", use: ["joist_hanger" as const], capacities: [{ direction: "down" as const, lb, duration: 1 }], fasteners: [{ into: "header", type: "10d", count: 8 }], drawn: [2, 1.6, 7] as [number, number, number] });
const link = (ctx: ScriptContext, lb: number, id?: string) => structural.connectors(ctx, {
  scope: { gravityTransfer: ids.gt!, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } }, library: { H: hanger(lb) },
  connections: [{ id: "C1", at: { framing: ids.floor!, members: ids.header!.split(","), end: "both" }, product: "H" }], ...(id ? { id } : {}),
});
let house: ModelState;
beforeAll(async () => {
  house = await run({ modelId: "fb", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    const l1 = building.level(ctx, { name: "L1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) });
    const [south, north] = [wall(0), wall(12)];
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], holes: [[at(6, 4), at(9, 4), at(9, 8), at(6, 8)]] });
    ids.south = south; ids.l1 = l1; ids.l2 = l2;
    ids.wall = structural.frameWall(ctx, { wall: south, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing" });
    ids.floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north], headerPlies: 2, trimmerPlies: 2 });
    ids.gt = structural.gravityTransfer(ctx, { framing: [ids.floor], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
    ids.fb = fire(ctx);
  });
  house = apply(house, [["asce7", "ASCE 7", "2022"], ["irc", "IRC", "2021"]].map(([key, instrument, edition]) => ({
    type: "record_determination", determinationId: `det-${key}`, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: instrument, value: `${instrument} ${edition}`,
    inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-25T00:00:00Z", edition, confidence: "high",
  } as Command)));
}, 60_000);
const pipe = (ctx: ScriptContext, name: string, x: number, y = 0) => routes.along(ctx, {
  level: ids.l1!, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: `dcw-${name}`, kind: "domestic_cold_water", name }, height: ft(4), points: [{ ...at(x, y), height: ft(4) }, { ...at(x, y), height: ft(12) }],
}).segment(1);

describe("services through fireblocked framing", () => {
  it("reports each pipe once for each thing it passes through, and a stated seal clears only its own", async () => {
    expect(found(house)).toEqual([]);
    const pipes: string[] = [];
    // Two alike pipes in different stud spaces, and one up through the stair hole, clear of the deck.
    const m = await run(house, (ctx) => { pipes.push(pipe(ctx, "a", 2.6), pipe(ctx, "b", 10.6), pipe(ctx, "c", 7.5, 6)); });
    const all = found(m);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((f) => f.rule === SERVICES && f.severity === "warning")).toBe(true);
    const of = (id: string, list = all) => list.filter((f) => f.elementIds.includes(id));
    expect(of(pipes[0]!)).toHaveLength(2);
    expect(of(pipes[0]!).map((f) => /top plate|framed floor/.exec(f.message)?.[0]).sort()).toEqual(["framed floor", "top plate"]);
    expect(of(pipes[1]!)).toHaveLength(2);
    expect(of(pipes[2]!)).toHaveLength(0);
    expect(new Set(all.map((f) => f.id)).size).toBe(all.length);
    const sealed = await run(m, (ctx) => { fire(ctx, { decisions: [{ at: `service:${pipes[0]!}`, do: "noted", note: "fire caulk at each plate", source: "detail 3/P-501" }] }, ids.fb); });
    expect([of(pipes[0]!, found(sealed)).length, of(pipes[1]!, found(sealed)).length]).toEqual([0, 2]);
    // Nothing of the other trade moved.
    for (const p of pipes) expect(sealed.elements[p]).toEqual(m.elements[p]);
  });
  it("calls for a listed firestop, not fireblocking, in a rated wall", async () => {
    let id = "";
    const m = await run(house, (ctx) => { id = pipe(ctx, "a", 2.6); ctx.edit({ type: "set_element_values", elementIds: [ids.south!], values: { "arch.fire_resistance": "1 HR" } }); });
    const wall = found(m).find((f) => f.elementIds.includes(id) && f.message.includes("plate"))!;
    expect(wall.message).toMatch(/top plate of a stud wall, rated 1 HR: it needs a listed penetration firestop, not fireblocking$/);
  });
});

describe("the live checks", () => {
  it("say after an edit what a full check does", async () => {
    let cn = ""; let cl = "";
    const linked = await run(house, (ctx) => {
      ids.header = "";
      const set = structural.connectors(ctx, { scope: { gravityTransfer: ids.gt!, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } }, library: { H: hanger(5000) }, connections: [] });
      ids.header = [...new Set(structural.connectorPoints(ctx, set, { hung: true }).filter((p) => p.widthIn === 3).map((p) => p.key))].join(",");
      cn = link(ctx, 5000, set);
    });
    // The hung tails have none chosen, and this house stands on no footing: both said, neither an error.
    expect(found(linked).map((f) => [f.rule, f.severity])).toEqual([["struct.wood_connector_review", "warning"], ["struct.wood_connector_review", "warning"]]);
    const weak = await run(linked, (ctx) => { link(ctx, 20, cn); });
    expect(found(weak).some((f) => f.rule === "struct.wood_connector_check" && f.severity === "error")).toBe(true);
    const heavy = await run(weak, (ctx) => { structural.gravityTransfer(ctx, { id: ids.gt!, framing: [ids.floor!], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 100, source: "test" } } }); });
    const none = apply(linked, [{ type: "delete_elements", ids: ["det-irc"], policy: "disconnect" } as Command]);
    expect(found(none).filter((f) => f.severity === "error").map((f) => f.rule)).toEqual(["struct.fire_blocking_inputs"]);
    const low = await run(linked, (ctx) => { cl = building.ceiling(ctx, { level: ids.l1!, outline: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], height: inch(84) }); });
    expect(found(low).map((f) => f.rule)).toContain("struct.fire_blocking_review");
    const nail = await run(linked, (ctx) => { structural.connectors(ctx, { id: cn, scope: { gravityTransfer: ids.gt!, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } }, library: { H: { ...hanger(5000), fasteners: [] } }, connections: [{ id: "C1", at: { framing: ids.floor!, members: ids.header!.split(","), end: "both" }, product: "H" }] }); });
    expect(texts(nail)).not.toEqual(texts(linked));
    for (const [before, after, changed] of [[linked, weak, cn], [weak, heavy, ids.gt!], [linked, none, "det-irc"], [none, linked, "det-irc"], [linked, low, cl], [low, linked, cl], [linked, nail, cn]] as const) {
      const engine = new LintEngine();
      engine.build(before, []);
      const block = lintEdit(engine, { before, after, changedIds: [changed], options: { config }, budgetMs: 60_000 });
      const [was, now] = [texts(before), texts(after)];
      expect(block.new.filter((f) => OURS.includes(f.rule)).map((f) => `${f.rule}: ${f.msg}`).sort()).toEqual(now.filter((x) => !was.includes(x)));
      expect(block.resolved.filter((id) => OURS.some((r) => id.includes(r)))).toHaveLength(was.filter((x) => !now.includes(x)).length);
    }
  });
});

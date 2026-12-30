/**
 * @jest-environment node
 *
 * `routes.changeLevel` (#278): what it sends, what it reports, and what it
 * refuses before any edit.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, routes, runScript, sliceModel, type ScriptContext } from "../src";

installFirstPartyAddOns();
const READS = { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] };
const IN = 25.4;

function model(): ModelState {
  const pipe = { shape: "pipe", nominalMm: 2 * IN, material: "pvc" } as const;
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "route_run", idPrefix: "v", levelId: "L1", domain: "pipe", size: pipe, system: { id: "vent", kind: "vent" }, slopeInPerFt: 0, elevationMm: 3500, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }] },
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, c) => {
    const r = executeCommand(m, c);
    if (!r.ok) throw new Error(r.error.message);
    return { ...r.model, revision: (m.revision + 1) as Revision };
  }, { modelId: "m278", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

async function run(body: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run: body });
  return runScript(script, { slice: { ...sliceModel(model(), script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "run-level" });
}

describe("routes.changeLevel (#278)", () => {
  it("sends one edit for a prefix and says which pieces go", async () => {
    let said: unknown;
    const r = await run((ctx) => { said = routes.changeLevel(ctx, { prefixes: ["v-"], level: "Level 2" }); });
    if (r.kind !== "edits") throw new Error(JSON.stringify(r));
    expect(JSON.stringify(r.batches)).toContain('"set_run_level"');
    expect(said).toMatchObject({ levelId: "L2", keep: "elevation", elementIds: expect.arrayContaining(["v-s1", "v-s2", "v-f1"]) });
  });

  it("reads back the new height, and carries the elbow between two named pieces", async () => {
    let z = NaN;
    let ids: readonly string[] = [];
    await run((ctx) => {
      ids = routes.changeLevel(ctx, { ids: ["v-s1", "v-s2"], level: "L2" }).elementIds;
      z = (Reflect.get(ctx.model.get("v-f1"), "position") as { z: number }).z;
    });
    expect(ids).toContain("v-f1");
    expect(z).toBe(-500);
  });

  it.each([
    ["nothing named", (ctx: ScriptContext) => routes.changeLevel(ctx, { level: "L2" }), /needs ids or prefixes/],
    ["a prefix that matches nothing", (ctx: ScriptContext) => routes.changeLevel(ctx, { prefixes: ["zz"], level: "L2" }), /found no runs starting with "zz"/],
    ["a keep it doesn't know", (ctx: ScriptContext) => routes.changeLevel(ctx, { ids: ["v-s1"], level: "L2", keep: "height" as never }), /keep is "elevation"/],
    ["one joined piece moved alone", (ctx: ScriptContext) => routes.changeLevel(ctx, { ids: ["v-s1"], level: "L2", keep: "offset" }), /come away from v-f1/],
  ])("refuses %s", async (_what, body, words) => {
    const said = await run(body).then((r) => JSON.stringify(r), (e: unknown) => String(e));
    expect(said.replace(/\\"/g, '"')).toMatch(words);
  });
});

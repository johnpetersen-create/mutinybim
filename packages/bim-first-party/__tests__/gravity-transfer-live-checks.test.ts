/**
 * @jest-environment node
 *
 * The gravity load path's checks through the live lint engine. A post stands on nothing; a native column is put under
 * it, moved off and moved back. After each edit the live check reports exactly what a full check of the new model adds
 * and clears.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;

const empty = (): ModelState => ({ modelId: "gravity-transfer-live", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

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

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:gravity-transfer-live" }));
  if (output.kind !== "edits") throw new Error(`script made no edits: ${JSON.stringify(output).slice(0, 300)}`);
  return apply(model, output.batches);
}

// The girder's middle post stands at (8 ft, 6 ft), its base 1 in. below the top of a 119 in. column.
const COLUMN_AT = { x: ft(8), y: ft(6) };
/** A post over nothing in the live checks, then a native column put under it, moved off, and moved back. */
const postOverNothing = async () => run(empty(), (ctx) => {
  building.level(ctx, { id: "L0", name: "Level 0", elevation: ft(-10) });
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
  building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
  building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - 2.75), y: ft(0) }, to: { x: inch(192 - 2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
  building.floor(ctx, { id: "FL2", level: "L2", points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(0.75) });
  structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], id: "FF1",
    girders: [{ id: "G1", through: { x: ft(8), y: ft(6) }, size: "3-2x10", posts: [ft(0), ft(6), ft(12)], postSize: "4x4", postBaseBelowJoists: inch(119.25) }] });
  structural.gravityTransfer(ctx, { id: "GT", framing: ["FF1"], floorLoads: { dead: { psf: 10, source: "test" }, live: { psf: 40, source: "test" } } });
});
const withColumn = async (m: ModelState) => run(m, (ctx) => { building.column(ctx, { id: "C1", level: "L0", at: COLUMN_AT, width: inch(8), depth: inch(8), height: ft(10) } as never); });
const moved = (m: ModelState, dxMm: number) => apply(m, [{ type: "move_elements", ids: ["C1"], delta: { x: dxMm, y: 0 } } as Command]);

it("the live path checks follow a native column the same way a full check does", async () => {
  const bare = await postOverNothing();
  const rules = ["struct.gravity_transfer_path", "struct.gravity_transfer_review"];
  const config = { ...DEFAULT_LINT_CONFIG, scope_radius_ft: 1 };
  const pathFindings = (fs: readonly { readonly rule: string; readonly text: string }[]) => fs.filter((f) => rules.includes(f.rule)).map((f) => `${f.rule}: ${f.text}`).sort();
  const full = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return pathFindings(e.check({ config }).map((f) => ({ rule: f.rule, text: f.message }))); };
  const under = await withColumn(bare);
  const off = moved(under, 914);
  for (const [before, after] of [[bare, under], [under, off], [off, moved(off, -914)]] as const) {
    const engine = new LintEngine();
    engine.build(before, []);
    const block = lintEdit(engine, { before, after, changedIds: ["C1"], options: { config }, budgetMs: 60_000 });
    const [was, now] = [full(before), full(after)];
    expect(now).not.toEqual(was);
    expect(pathFindings(block.new.map((f) => ({ rule: f.rule, text: f.msg })))).toEqual(now.filter((x) => !was.includes(x)));
    expect(block.resolved.filter((id) => rules.some((r) => id.includes(r)))).toHaveLength(was.filter((x) => !now.includes(x)).length);
  }
});

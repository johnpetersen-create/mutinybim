/**
 * @jest-environment node
 *
 * A `label` given to `building.wall`, `building.walls` or `building.curtainWall`
 * is stored as each wall's mark, where tags and schedules read it.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, elementMarkText, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

async function modelAfter(body: (ctx: ScriptContext) => void): Promise<ModelState> {
  let model: ModelState = { modelId: "wall-label", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall"] }, parameters: {}, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  const output = await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-label" }));
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  for (const batch of output.batches) {
    const done = withFeatures(() => executeCommand(model, batch));
    if (!done.ok) throw new Error(done.error.message);
    model = done.model;
  }
  return model;
}

const markOf = (model: ModelState, id: string): string => {
  const el = model.elements[id];
  if (!el) throw new Error(`${id} was not made`);
  return elementMarkText(el);
};

describe("a wall's label in a script", () => {
  it("reaches one wall, every wall of a run and a curtain wall", async () => {
    let one = "";
    let curtain = "";
    let structural = "";
    const model = await modelAfter((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.m(0) });
      one = building.wall(ctx, { level, from: at(0, 0), to: at(4, 0), label: "GW-1", values: { "architecture.is_external": true } });
      building.walls(ctx, { id: "run", level, points: [at(0, 5), at(4, 5), at(4, 8)], label: "GW-2" });
      curtain = building.curtainWall(ctx, { level, from: at(0, 10), to: at(4, 10), label: "CW-1" });
      structural = building.structuralWall(ctx, { level, from: at(0, 12), to: at(4, 12), label: "W-1", mark: "SW-1" });
    });
    expect([one, "run-1", "run-2", curtain].map((id) => markOf(model, id))).toEqual(["GW-1", "GW-2", "GW-2", "CW-1"]);
    expect(model.elements[structural]).toMatchObject({ values: { mark: "W-1", "struct.wall_mark": "SW-1" } });
    expect(model.elements[one]).toMatchObject({ values: { "architecture.is_external": true } });
  });
});

/**
 * @jest-environment node
 *
 * `documents.floorPlans`: the plans the import's "Make a floor plan for each floor" makes, from a script.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, VIEW_GRID_HEADS_FEATURE, executeCommand, withUpgradePolicy, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, documents, runScript, sliceModel, units, type FloorPlansResult, type ScriptContext } from "../src";

const empty = (): ModelState => ({ modelId: "script-floor-plans", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const features = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, VIEW_GRID_HEADS_FEATURE];

async function run(body: (ctx: ScriptContext) => void, start = empty(), reads: { all: true } | { levels: true } = { all: true }): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:floor-plans-test" });
  if (out.kind !== "edits") return start;
  let model = start;
  withUpgradePolicy(() => true, () => {
    for (const cmd of out.batches) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      model = { ...res.model, revision: (model.revision + 1) as Revision };
    }
  });
  return model;
}
const ft = units.ft;
/** Walls on Level 1 and Level 2, nothing on Level 3. */
const threeFloors = () => run((ctx) => {
  for (const n of [1, 2, 3]) {
    building.level(ctx, { id: `L${n}`, name: `Level ${n}`, elevation: ft(12 * (n - 1)) });
    if (n < 3) building.wall(ctx, { level: `L${n}`, from: { x: ft(0), y: ft(0) }, to: { x: ft(10 * n), y: ft(0) }, thickness: units.in(6), height: ft(10) });
  }
});
const plansOf = (m: ModelState) => Object.values(m.elements).filter((e): e is ViewElement => e.kind === "view" && !e.deleted);
const making = async (start: ModelState, spec?: Parameters<typeof documents.floorPlans>[1]) => {
  let result: FloorPlansResult | undefined;
  const model = await run((ctx) => { result = documents.floorPlans(ctx, spec); ctx.report("Made", result.made.length); }, start);
  if (!result) throw new Error("not run");
  return { model, result };
};

beforeAll(() => installFirstPartyAddOns());

it("makes one plan for each floor with work on it, in one shared box, and says why a floor got none", async () => {
  const { model, result } = await making(await threeFloors());
  expect(result.made.map((p) => [p.name, p.level])).toEqual([["Level 1 plan", "Level 1"], ["Level 2 plan", "Level 2"]]);
  expect(result.passedOver).toEqual([{ level: "Level 3", reason: "nothing stands on it" }]);
  const plans = plansOf(model);
  expect(plans.map((v) => v.id).sort()).toEqual(result.made.map((p) => p.id).sort());
  expect(plans[0]?.cropMax).toEqual(plans[1]?.cropMax);
  expect(plans.every((v) => v.props?.discipline === undefined)).toBe(true);
});

it("answers for the floors named, by id or name, and refuses one that isn't there", async () => {
  const start = await threeFloors();
  const { result } = await making(start, { levels: ["L2", "Level 3"] });
  expect(result.made.map((p) => p.level)).toEqual(["Level 2"]);
  expect(result.passedOver).toEqual([{ level: "Level 3", reason: "nothing stands on it" }]);
  await expect(making(start, { levels: ["Level 9"] })).rejects.toThrow(/there is no level "Level 9"/);
  await expect(making(start, { levels: "Level 1" } as never)).rejects.toThrow(/give levels as a list/);
});

it("doesn't make a plan again after someone deleted it", async () => {
  const { model } = await making(await threeFloors());
  const without = await run((ctx) => ctx.edit({ type: "delete_view", viewId: "floor-plan-L1" }), model);
  expect(plansOf(without).map((v) => v.name)).toEqual(["Level 2 plan"]);
  expect((await making(without)).result.made).toEqual([]);
});

it("asks for the whole model", async () => {
  await expect(run((ctx) => void documents.floorPlans(ctx), await threeFloors(), { levels: true })).rejects.toThrow(/reads: \{ all: true \}/);
});

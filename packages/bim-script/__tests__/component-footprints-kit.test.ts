/**
 * @jest-environment node
 *
 * Furniture a script places draws in the plan it makes with nothing more asked, and
 * `documents.componentFootprints` switches either kind on or off: what it writes, what it refuses.
 */
import { buildViewScene, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, VIEW_COMPONENT_FOOTPRINTS_FEATURE, VIEW_GRID_HEADS_FEATURE, withUpgradePolicy, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

const empty = (): ModelState => ({ modelId: "script-footprints", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const features = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, VIEW_GRID_HEADS_FEATURE, VIEW_COMPONENT_FOOTPRINTS_FEATURE];

async function run(body: (ctx: ScriptContext) => void, start = empty()): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:footprints-test" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  let model = start;
  withUpgradePolicy(() => true, () => {
    for (const cmd of out.batches) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code}: ${res.error.message}`);
      model = { ...res.model, revision: (model.revision + 1) as Revision };
    }
  });
  return model;
}
/** A table and a cabinet, and one plan of them. */
const room = (discipline?: "plumbing") =>
  run((ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
    building.furniture(ctx, { level: "L1", at: { x: units.ft(5), y: units.ft(5) }, width: units.ft(5), depth: units.ft(3) });
    building.furniture(ctx, { level: "L1", category: "casework", at: { x: units.ft(12), y: units.ft(5) }, width: units.ft(4), depth: units.ft(2) });
    documents.planView(ctx, { level: "L1", name: "Plan", ...(discipline ? { discipline } : {}) });
  });
const planOf = (m: ModelState): ViewElement => {
  const v = Object.values(m.elements).find((e): e is ViewElement => e.kind === "view");
  if (!v) throw new Error("no plan");
  return v;
};
const outlines = (m: ModelState) => buildViewScene(m, planOf(m).id).scene.primitives.filter((p) => p.kind === "line").length / 4;

beforeAll(() => installFirstPartyAddOns());

describe("furniture and casework footprints in the script kit", () => {
  it("draws what a script places on the plan it makes, without being asked", async () => {
    expect(outlines(await room())).toBe(2);
  });

  it("turns casework on for a plumbing plan, then furniture, leaving the switch nobody asked for unset", async () => {
    const start = await room("plumbing");
    expect(outlines(start)).toBe(0);
    const casework = await run((ctx) => documents.componentFootprints(ctx, planOf(start).id, { casework: true }), start);
    expect(planOf(casework).props?.componentFootprints).toStrictEqual({ casework: true });
    expect(outlines(casework)).toBe(1);
    const both = await run((ctx) => documents.componentFootprints(ctx, planOf(start).id, { furniture: true }), casework);
    expect(planOf(both).props?.componentFootprints).toEqual({ furniture: true, casework: true });
    expect(outlines(both)).toBe(2);
  });

  it("stores an off that is asked for, and keeps one the plan already has", async () => {
    const start = await room("plumbing");
    const off = await run((ctx) => documents.componentFootprints(ctx, planOf(start).id, { furniture: false }), start);
    expect(planOf(off).props?.componentFootprints).toStrictEqual({ furniture: false });
    const casework = await run((ctx) => documents.componentFootprints(ctx, planOf(start).id, { casework: true }), off);
    expect(planOf(casework).props?.componentFootprints).toStrictEqual({ furniture: false, casework: true });
  });

  it.each([
    [{ furniture: "yes", casework: false }, { casework: true }],
    [{ furniture: true, other: 1 }, { furniture: true, casework: true }],
    ["on", { casework: true }],
    [[true], { casework: true }],
    [null, { casework: true }],
  ])("cleans the damaged setting %j when a switch is set", async (stored, next) => {
    const start = await room("plumbing");
    const view = planOf(start);
    const damaged: ModelState = { ...start, elements: { ...start.elements, [view.id]: { ...view, props: { ...view.props, componentFootprints: stored } } as unknown as ViewElement } };
    const fixed = await run((ctx) => documents.componentFootprints(ctx, view.id, { casework: true }), damaged);
    expect(planOf(fixed).props?.componentFootprints).toStrictEqual(next);
  });

  it("keeps both switches of a new plan when one script sets them one at a time", async () => {
    const start = await room("plumbing");
    const both = await run((ctx) => {
      documents.componentFootprints(ctx, planOf(start).id, { casework: true });
      documents.componentFootprints(ctx, planOf(start).id, { furniture: true });
    }, start);
    expect(planOf(both).props?.componentFootprints).toStrictEqual({ furniture: true, casework: true });
  });

  it("reads a switch once and stores the choice it validated", async () => {
    const start = await room("plumbing");
    let reads = 0;
    const changed = await run((ctx) => documents.componentFootprints(ctx, planOf(start).id, {
      get casework() { return ++reads === 1; },
    }), start);
    expect(planOf(changed).props?.componentFootprints).toStrictEqual({ casework: true });
    expect(reads).toBe(1);
  });

  it("refuses a misspelled second switch rather than applying only part of the request", async () => {
    const start = await room("plumbing");
    const options = { furniture: true, casewrk: false };
    await expect(run((ctx) => documents.componentFootprints(ctx, planOf(start).id, options), start)).rejects.toThrow(/casewrk.*casework/);
  });

  it("refuses a view that isn't one, a ceiling plan and an empty request", async () => {
    const start = await run((ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      documents.planView(ctx, { level, name: "Plan" });
    });
    const id = planOf(start).id;
    await expect(run((ctx) => documents.componentFootprints(ctx, "nope", { casework: true }), start)).rejects.toThrow(/isn't a view/);
    await expect(run((ctx) => documents.componentFootprints(ctx, id, {}), start)).rejects.toThrow(/furniture, casework or both/);
    const ceiling: ModelState = { ...start, elements: { ...start.elements, [id]: { ...planOf(start), viewType: "ceiling_plan" } } };
    await expect(run((ctx) => documents.componentFootprints(ctx, id, { casework: true }), ceiling)).rejects.toThrow(/choose a floor plan/);
  });
});

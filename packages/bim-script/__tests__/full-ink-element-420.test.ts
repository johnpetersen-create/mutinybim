/**
 * @jest-environment node
 *
 * `documents.setView(..., { fullInkElements })`, `documents.elementInk` and `documents.viewSettings` (#420).
 */
import "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, commandSchema, exampleRooftopUnit, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src";

function base(): ModelState {
  let m: ModelState = { modelId: "m", revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const c of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "place_part", partId: "co", typeId: "t", partType: exampleRooftopUnit(), levelId: "L1", discipline: "electrical", position: { x: 0, y: 0 }, mark: "CO-1" },
    { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -4000, y: -4000 }, max: { x: 4000, y: 4000 } }, props: { level: "L1", discipline: "mechanical" } },
  ]) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(c)));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  }
  return m;
}
const seen: unknown[] = [];
async function run(go: (ctx: ScriptContext) => unknown) {
  seen.length = 0;
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { seen.push(go(ctx)); } });
  return runScript(script as never, { slice: sliceModel(base(), { all: true }, [], SERVER_FEATURES), values: {}, scriptHash: "t" } as never);
}

it("says why it is grey, inks it, reads it back and lets it go", async () => {
  await run((ctx) => {
    const steps = [documents.elementInk(ctx, "v", "co")];
    documents.setView(ctx, "v", { halftoneElements: ["co"] });
    steps.push(documents.elementInk(ctx, "v", "co"));
    documents.setView(ctx, "v", { fullInkElements: ["co"] });
    steps.push(documents.elementInk(ctx, "v", "co"));
    const settings = documents.viewSettings(ctx, "v");
    documents.setView(ctx, "v", { fullInkElements: [] });
    steps.push(documents.elementInk(ctx, "v", "co"));
    return { steps, inked: settings.fullInkElementIds, greyed: settings.halftoneElementIds };
  });
  expect(seen).toEqual([{
    steps: [{ tone: "halftone", rule: "discipline" }, { tone: "halftone", rule: "halftone_elements" }, { tone: "ink", rule: "full_ink" }, { tone: "halftone", rule: "discipline" }],
    inked: ["co"], greyed: [],
  }]);
});

it("refuses an id nothing has", async () => {
  await expect(run((ctx) => documents.elementInk(ctx, "v", "nope"))).rejects.toThrow(/No element has the id "nope"/);
});

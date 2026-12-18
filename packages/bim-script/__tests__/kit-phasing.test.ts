/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, type ScriptContext } from "../src";

function fixture(reorder = false) {
  let model: ModelState = { modelId: "phase-reads", revision: 0 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const edit = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  edit({ type: "create_level", levelId: "L", name: "Ground", elevationMm: 0 });
  for (const [id, y] of [["first", 0], ["second", 3000]] as const) {
    edit({ type: "create_element", kind: "wall", elementId: id, levelId: "L", placement: { kind: "line", start: { x: 0, y }, end: { x: 2000, y } }, size: { thicknessMm: 150, heightMm: 2700 } });
  }
  if (reorder) edit({ type: "update_phase", phaseId: "phase-new", after: null });
  return model;
}

function run(model: ModelState, reads: Parameters<typeof sliceModel>[1], body: (ctx: ScriptContext) => void) {
  const def = defineScript({ kind: "layout", parameters: {}, reads, run: body });
  return runScript(def, { slice: sliceModel(model, reads, [], Object.values(PROTOCOL_FEATURES)), scriptHash: "phase-reads", values: {} });
}

it("does not invent default phase order when the script omitted a reordered phase", async () => {
  const model = fixture(true);
  const status = (ctx: ScriptContext) => ctx.report("state", building.phaseStatus(ctx, ["first"], "Existing"));
  const narrow = await run(model, { ids: ["first"], kinds: ["organization"] }, status);
  expect(narrow.report?.[0]?.value).toEqual({ first: "existing" });
  await expect(run(model, { ids: ["first"] }, status)).rejects.toThrow(/organization/);
  await expect(run(model, { ids: ["first"] }, (ctx) => building.setPhases(ctx, ["first"], { created: "Existing" }))).rejects.toThrow(/organization/);
});

it("reports all later work and refuses to count only the wall that happened to be read", async () => {
  const model = fixture();
  const add = (ctx: ScriptContext) => { building.createPhase(ctx, { name: "Early works", after: "Existing" }); };
  const full = await run(model, { all: true }, add);
  expect(full.report?.[0]?.value).toContain("2 elements");
  await expect(run(model, { ids: ["first"], kinds: ["organization"] }, add)).rejects.toThrow(/all: true/);
});

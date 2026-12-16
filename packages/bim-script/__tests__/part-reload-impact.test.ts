/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, asRevision, resolveConnectors, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { InMemoryCommitStore, Sequencer, serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, equipment, parts, routes, runScript, sliceModel, units, type PartTypeReloadSpec, type ScriptDefinition } from "../src";

const FEATURES = serverProtocol().features;
const TYPE = "reload.demo-box";
const PLACE = "unit-a";
const P = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const ROOT: ModelState = { modelId: "reload-proof", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function execute(model: ModelState, script: ScriptDefinition) {
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sample" });
}

function make() {
  const box = parts.part("Reload demo box", { type: "Standard", category: "generic" });
  box.param("shop", { label: "Shop default", value: 10 });
  box.instanceParam("setting", { label: "Setting", kind: "number", default: 10 });
  box.instanceParam("old_toggle", { label: "Old toggle", kind: "boolean", default: false });
  box.box({ length: units.mm(800), width: units.mm(400), height: units.mm(400) });
  box.connector("front", { id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "round", diameter: units.mm(200) });
  box.connector("back", { id: "return", label: "Return", domain: "duct", systemKind: "return_air", shape: "round", diameter: units.mm(200) });
  return box.build();
}

function candidate(before: PartTypeDefinition, move = true): PartTypeDefinition {
  const resolved = resolveConnectors(before).find((p) => p.id === "supply");
  if (!resolved) throw new Error("Missing supply port.");
  return {
    ...before, typeValues: { ...before.typeValues, shop: 20 },
    instanceParams: before.instanceParams.filter((p) => p.name !== "old_toggle").map((p) => p.name === "setting" ? { ...p, default: 30 } : p),
    connectors: move ? before.connectors.map((p) => p.id === "supply" ? { ...p, position: [resolved.position[0], resolved.position[1], resolved.position[2] + 25] } : p) : before.connectors,
  };
}

async function fixture(): Promise<Sequencer> {
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Ground", elevation: units.mm(0) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: make() }] });
      const part = equipment.place(ctx, { id: PLACE, level, type: TYPE, at: P(0, 0), mark: "UNIT-A", values: { setting: 15, old_toggle: true } });
      routes.along(ctx, { id: "reach", level, domain: "duct", size: routes.round(units.mm(200)), system: { id: "sa", kind: "supply_air" },
        from: part.connector("supply"), height: units.mm(200), points: [P(2500, 0)] });
    },
  });
  const result = await execute(ROOT, setup);
  if (result.kind !== "edits" || !result.batches[0] || !checkScriptOutput(ROOT, result, { features: FEATURES, pictures: false }).ok) throw new Error("The route fixture didn't build.");
  const authority = await Sequencer.start(new InMemoryCommitStore(ROOT));
  authority.setUpgradePolicy((feature) => FEATURES.includes(feature));
  const saved = await authority.submit({ baseRevision: 0, idempotencyKey: "seed-reload-proof", actor: { id: "model-editor", name: "Model Editor", kind: "human" }, command: result.batches[0] });
  if (saved.status !== "committed") throw new Error(JSON.stringify(saved));
  return authority;
}

async function inspect(model: ModelState, spec: PartTypeReloadSpec, reads: ScriptReads = { kinds: ["part_type", "part", "run_segment", "run_fitting", "service_link"] }) {
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { ctx.report("reload impact", parts.previewTypeReload(ctx, spec)); },
  });
  const result = await execute(model, script);
  if (result.kind !== "edits") throw new Error("Expected an edit report.");
  expect(result.batches).toEqual([]);
  expect(result.report?.[0]?.value).toBeDefined();
  return result.report?.[0]?.value;
}

describe("selected instance part reload", () => {
  it("finds the exact native connected-run refusal and keeps authority state unchanged", async () => {
    const authority = await fixture();
    const model = await authority.head();
    const previous = model.elements[TYPE];
    if (previous?.kind !== "part_type") throw new Error("Missing type.");
    const definition = candidate(previous.definition);
    const result = await inspect(model, { typeId: TYPE, partId: PLACE, replacement: definition });
    expect(result).toMatchObject({
      status: "review", scope: "selected_instance", modelId: "reload-proof", typeId: TYPE, partId: PLACE, revision: model.revision,
      typeVersion: previous.version, connectedRun: { connectorId: "supply", reason: "UNIT-A has a run connected to Supply, which the new definition moves" },
      defaults: { total: 3, rows: [
        { id: "shop", before: "10", after: "20" },
        { id: "setting", before: "10", after: "30" },
        { id: "old_toggle", before: "No", after: "not declared" },
      ] },
      overrides: { total: 2, rows: [{ id: "setting", stored: "15", status: "retained" }, { id: "old_toggle", stored: "Yes", status: "no_parameter" }] },
      connectors: { total: 1, rows: [{ id: "supply", change: "moved", before: { z: units.mm(200) }, after: { z: units.mm(225) }, changedFields: ["position"] }] },
      references: { total: 1, rows: [{ id: "reach-s1", kind: "route", port: "supply", status: "read" }] },
    });
    const attempted = await authority.submit({
      baseRevision: model.revision, idempotencyKey: "try-reload-proof", actor: { id: "model-editor", name: "Model Editor", kind: "human" },
      command: { type: "save_part_types", types: [{ typeId: TYPE, definition }] },
    });
    expect(attempted).toMatchObject({ status: "rejected", error: { code: "has_dependents", message: expect.stringContaining("new definition moves") } });
    expect(await authority.head()).toEqual(model);
  });

  it("distinguishes known references from missing records and does not infer a different instance", async () => {
    const model = await (await fixture()).head();
    const previous = model.elements[TYPE];
    if (previous?.kind !== "part_type") throw new Error("Missing type.");
    const part = model.elements[PLACE];
    if (part?.kind !== "part") throw new Error("Missing part.");
    const withRefs = { ...model, elements: { ...model.elements, [PLACE]: {
      ...part, served: { secondary: asElementId("unread-feed") }, feeds: [asElementId("unread-member")],
    } } };
    expect(await inspect(withRefs, { typeId: TYPE, partId: PLACE, replacement: candidate(previous.definition) }, { ids: [TYPE, PLACE] })).toMatchObject({
      status: "review", references: { total: 3, rows: [
        { id: "reach-s1", kind: "route", port: "supply", status: "read" },
        { id: "unread-feed", kind: "served_by", port: "secondary", status: "not_read" },
        { id: "unread-member", kind: "feeds", status: "not_read" },
      ] },
    });
    expect(await inspect(model, { typeId: TYPE, partId: "elsewhere", replacement: candidate(previous.definition) })).toMatchObject({ status: "not_checked", partId: "elsewhere" });
    const run = model.elements["reach-s1"];
    if (run?.kind !== "run_segment") throw new Error("Missing connected run.");
    const unmatched = { ...withRefs, elements: { ...withRefs.elements, [run.id]: { ...run, links: {} } } };
    expect(await inspect(unmatched, { typeId: TYPE, partId: PLACE, replacement: candidate(previous.definition) })).toMatchObject({
      references: { rows: [expect.objectContaining({ id: run.id, status: "not_confirmed" }), expect.anything(), expect.anything()] },
    });
  });

  it("reports unusable proposed definitions without making up connector positions", async () => {
    const model = await (await fixture()).head();
    const previous = model.elements[TYPE];
    if (previous?.kind !== "part_type") throw new Error("Missing type.");
    const replacement: PartTypeDefinition = { ...previous.definition, connectors: previous.definition.connectors.map((p) => ({
      ...p, position: [{ param: "missing_width" }, p.position[1], p.position[2]],
    })) };
    expect(await inspect(model, { typeId: TYPE, partId: PLACE, replacement })).toMatchObject({
      status: "not_checked", reason: "Geometry uses missing_width, which is not a parameter",
    });
  });

  it("the ordinary save retains instance values when a compatible default is changed", async () => {
    const authority = await fixture();
    const model = await authority.head();
    const previous = model.elements[TYPE];
    if (previous?.kind !== "part_type") throw new Error("Missing type.");
    const changed = candidate(previous.definition, false);
    const definition = { ...changed, instanceParams: [...changed.instanceParams, ...previous.definition.instanceParams.filter((p) => p.name === "old_toggle")] };
    const result = await inspect(model, { typeId: TYPE, partId: PLACE, replacement: definition });
    expect(result).toMatchObject({ status: "review", connectors: { total: 0 }, overrides: { rows: [{ status: "retained" }, { status: "retained" }] } });
    expect(result).not.toHaveProperty("connectedRun");
    const saved = await authority.submit({
      baseRevision: model.revision, idempotencyKey: "apply-reload-proof", actor: { id: "model-editor", name: "Model Editor", kind: "human" },
      command: { type: "save_part_types", types: [{ typeId: TYPE, definition }] },
    });
    expect(saved).toMatchObject({ status: "committed" });
    const after = await authority.head();
    expect(after.elements[PLACE]).toEqual(model.elements[PLACE]);
    expect(after.elements[TYPE]).toMatchObject({ definition: { typeValues: { shop: 20 } } });
  });
});

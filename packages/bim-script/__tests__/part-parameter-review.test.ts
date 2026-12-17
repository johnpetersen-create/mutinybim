/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { contentHashOf, type PartTypeItem } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, equipment, parts, runScript, sliceModel, units, type PartParameterReview, type PartParameterReviewSpec, type ScriptDefinition } from "../src";

const TYPE = "demo.portable_box";
const EMPTY: ModelState = { modelId: "parameter-review", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const actorScope = { features: SERVER_FEATURES, pictures: false };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

function definition(current: boolean): PartTypeDefinition {
  const box = parts.part("Portable box", { type: "Standard", category: "generic" });
  box.param("declared_load", { label: "Declared load", value: 10, unit: current ? "kw" : "w" });
  box.param(current ? "target_note" : "new_note", { label: "Reference note", value: "Not copied" });
  if (current) box.instanceParam("scope_key", { label: "Scope key", kind: "text" });
  else box.param("scope_key", { label: "Scope key", value: "Copied only by an unrelated full part save" });
  box.instanceParam("crew_note", { label: "Crew note", kind: "text", default: "Pending" });
  box.box({ length: units.mm(800), width: units.mm(400), height: units.mm(400) });
  return { ...box.build(), tagFields: ["mark", "declared_load", "crew_note"] };
}

function item(overrides: Partial<PartTypeItem> = {}): PartTypeItem {
  return { id: "portable.box", revision: 2, key: TYPE, name: "Portable box", definition: definition(false), ...overrides };
}

async function setup(): Promise<ModelState> {
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "level", name: "Ground", elevation: units.mm(0) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: definition(true) }, { typeId: "other", definition: definition(true) }] });
      const at = { x: units.mm(0), y: units.mm(0) };
      equipment.place(ctx, { id: "selected", level, type: TYPE, at, values: { crew_note: "Installed", scope_key: "Instance" } });
      equipment.place(ctx, { id: "unselected", level, type: TYPE, at, values: { crew_note: "Not in the receipt" } });
      equipment.place(ctx, { id: "different", level, type: "other", at, values: { crew_note: "Other type" } });
    },
  });
  let model: ModelState | undefined;
  const checked = checkScriptOutput(EMPTY, await execute(EMPTY, script), { ...actorScope, onAfterEdits(after) { model = after; } });
  if (!checked.ok || !model) throw new Error("Cannot seed parameter review.");
  return model;
}

async function review(model: ModelState, source: PartTypeItem | string, extra: Partial<PartParameterReviewSpec> = {}) {
  const spec = { typeId: TYPE, sourceJson: typeof source === "string" ? source : JSON.stringify(source), ...extra };
  const script = defineScript({
    kind: "layout", reads: { ids: [TYPE, "selected", "different", "level"] }, parameters: {},
    run(ctx) { ctx.report("Review portable parameter definitions", parts.previewParameterDefinitions(ctx, spec)); },
  });
  const result = await execute(model, script);
  if (result.kind !== "edits") throw new Error("Expected an edit-capable script report.");
  expect(result.batches).toEqual([]);
  const receipt = result.report?.[0]?.value;
  if (!receipt) throw new Error("No parameter review.");
  return receipt as PartParameterReview;
}

let model: ModelState;
beforeAll(async () => { model = await setup(); });

it("reports exact identity, units and selected uses without staging any changes", async () => {
  const source = item();
  const contentHash = contentHashOf({ type: "part_type", body: source });
  const before = JSON.stringify(model);
  const result = await review(model, { ...source, contentHash }, { partIds: ["selected", "different", "not-read", "level", "selected"] });
  expect(result).toMatchObject({
    status: "review", mode: "preview_only", modelId: "parameter-review", typeId: TYPE, targetSnapshot: "input",
    source: { itemId: "portable.box", key: TYPE, revision: 2, contentHash, itemHash: "matches", packageVerification: "not_checked" },
    counts: { added: 1, unchanged: 1, conflicting: 2 }, targetOnlyCount: 1,
    usage: { scope: "supplied_parts_only", otherUses: "not_checked", parts: [
      { id: "different", status: "other_type" }, { id: "level", status: "not_a_part" },
      { id: "not-read", status: "not_read" }, { id: "selected", status: "matching_part", snapshot: "input" },
    ] },
    rows: [
      { name: "declared_load", fieldKey: "param.declared_load", status: "conflicting", changedFields: ["unit"],
        existing: [{ binding: "type", unitToken: "kw", quantity: { kind: "power_real", unit: "kW" } }],
        proposed: [{ binding: "type", unitToken: "w", quantity: { kind: "power_real", unit: "W" } }],
        usage: { storedTypeValue: true, typeTagField: true, selectedPartsWithStoredValue: [] } },
      { name: "scope_key", fieldKey: "param.scope_key", status: "conflicting", changedFields: ["binding"],
        existing: [{ binding: "instance" }], proposed: [{ binding: "type" }], usage: { selectedPartsWithStoredValue: ["selected"] } },
      { name: "new_note", fieldKey: "param.new_note", status: "added", existing: [], sameLabelOtherKeys: ["param.target_note"] },
      { name: "crew_note", fieldKey: "param.crew_note", status: "unchanged",
        usage: { storedTypeValue: false, typeTagField: true, selectedPartsWithStoredValue: ["selected"] } },
    ],
  });
  expect(JSON.stringify(model)).toBe(before);
  expect(JSON.stringify(result)).not.toContain("Not in the receipt");
  expect(JSON.stringify(result)).not.toContain("Copied only by an unrelated full part save");
});

it("refuses a second claim on one native key instead of picking by the label or incoming order", async () => {
  const def = definition(false);
  const result = await review(model, item({ definition: { ...def, instanceParams: [...def.instanceParams, { name: "declared_load", label: "Different label", kind: "number", unit: "va" }] } }));
  expect(result).toMatchObject({
    status: "review", sourceIssues: { total: 1 },
    rows: [expect.objectContaining({ name: "declared_load", fieldKey: "param.declared_load", status: "conflicting",
      reason: "duplicate_source_key", proposalCount: 2, proposed: [expect.objectContaining({ binding: "type" }), expect.objectContaining({ binding: "instance" })] }),
    expect.anything(), expect.anything(), expect.anything()],
  });
  const old = model.elements[TYPE];
  if (old?.kind !== "part_type") throw new Error("Missing destination type.");
  const bad = { ...old.definition, instanceParams: [...old.definition.instanceParams, { name: "declared_load", label: "Other", kind: "number" as const }] };
  const withDuplicate = { ...model, elements: { ...model.elements, [TYPE]: { ...old, definition: bad } } };
  expect(await review(withDuplicate, item())).toMatchObject({ status: "review", rows: [
    expect.objectContaining({ name: "declared_load", reason: "duplicate_target_key", existingCount: 2, proposalCount: 1 }), expect.anything(), expect.anything(), expect.anything(),
  ] });
});

it("counts the same declaration as unchanged when only its separate value differs", async () => {
  const prior = definition(true);
  const changedValue = { ...prior, typeValues: { ...prior.typeValues, declared_load: 42000 } };
  expect(await review(model, item({ definition: changedValue }))).toMatchObject({
    status: "review", counts: { added: 0, unchanged: 4, conflicting: 0 },
    rows: [expect.objectContaining({ name: "crew_note", status: "unchanged" }), expect.objectContaining({ name: "declared_load", status: "unchanged" }), expect.anything(), expect.anything()],
  });
});

it("does not use a matching name for a different type, malformed input or wrong hash", async () => {
  expect(await review(model, item({ key: "not_the_same_key" }))).toMatchObject({ status: "not_checked", reason: expect.stringContaining("does not match") });
  expect(await review(model, item({ contentHash: `sha256:${"f".repeat(64)}` }))).toMatchObject({ status: "not_checked", reason: expect.stringContaining("stated hash") });
  expect(await review(model, JSON.stringify({ format: "mutinybim-package", formatVersion: 1 }))).toMatchObject({ status: "not_checked", reason: expect.stringContaining("not a native part-type") });
  expect(await review(model, "{ broken")).toMatchObject({ status: "not_checked", reason: expect.stringContaining("not valid") });
  expect(await review(model, " ".repeat(262145))).toMatchObject({ status: "not_checked", reason: expect.stringContaining("262144") });
  expect(await review(model, item(), { typeId: "not-in-the-read" })).toMatchObject({ status: "not_checked", reason: expect.stringContaining("exact ID") });
});

it("keeps all counts but limits row samples and distinguishes locally staged target definitions", async () => {
  const def = definition(false);
  const source = item({ definition: { ...def, instanceParams: [...def.instanceParams, ...Array.from({ length: 32 }, (_, i) =>
    ({ name: `field_${i}`, label: `Field ${i}`, kind: "text" as const }))] } });
  const result = await review(model, source);
  expect(result).toMatchObject({ status: "review", counts: { added: 33, unchanged: 1, conflicting: 2 }, source: { itemHash: "not_declared" } });
  if (result.status !== "review") throw new Error(result.reason);
  expect(result.rows).toHaveLength(24);
  expect(result.rows.slice(0, 2).every((row) => row.status === "conflicting")).toBe(true);
  expect(await review(model, source, { partIds: Array(25).fill("selected") })).toMatchObject({ status: "not_checked", reason: expect.stringContaining("24") });

  const script = defineScript({
    kind: "layout", reads: { kinds: ["part_type"] }, parameters: {},
    run(ctx) {
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: definition(true) }] });
      ctx.report("Portable", parts.previewParameterDefinitions(ctx, { typeId: TYPE, sourceJson: JSON.stringify(item()) }));
    },
  });
  const local = await execute(EMPTY, script);
  if (local.kind !== "edits") throw new Error("Expected a script report.");
  expect(local.report?.[0]?.value).toMatchObject({ status: "review", targetSnapshot: "working" });
  expect(local.batches.flatMap((b) => b.commands).map((cmd) => cmd.type)).toEqual(["save_part_types"]);
});

it("limits UTF-8 detail bytes without dropping conflict totals", async () => {
  const prior = definition(false);
  const duplicate = Array.from({ length: 32 }, (_, i) => ({ name: `heavy_${i}`, label: "界".repeat(80), kind: "text" as const }));
  const source = item({ definition: { ...prior, typeParams: [...prior.typeParams, ...duplicate], instanceParams: [...prior.instanceParams, ...duplicate] } });
  const result = await review(model, source);
  expect(result).toMatchObject({ status: "review", counts: { conflicting: 34 }, sourceIssues: { total: 32 } });
  if (result.status !== "review") throw new Error(result.reason);
  expect(result.rows.length).toBeGreaterThan(2);
  expect(result.rows.length).toBeLessThan(24);
  expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThan(16 * 1024);
});

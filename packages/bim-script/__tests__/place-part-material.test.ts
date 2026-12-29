// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, PARTS_PACK_VALUES_FEATURE, asRevision, commandSchema, executeCommand, withUpgradePolicy,
  type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, equipment, parts, runScript, sliceModel, units } from "../src";

const material = "architecture.vitreous_china";
const place = {
  type: "place_part", typeId: "sample.fixture", partId: "fixture", levelId: "L1",
  position: { x: 0, y: 0 }, values: { dfu: 3, "material.id": material },
} as const;

function commit(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function seed(): ModelState {
  const fixture = parts.part("Water closet", { type: "Standard", category: "plumbing_fixture" });
  fixture.box({ length: units.in(28), width: units.in(16), height: units.in(15) });
  fixture.instanceParam("dfu", { label: "Drainage fixture units", kind: "number" });
  const empty: ModelState = { modelId: "materials", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const m = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return commit(m, { type: "save_part_types", types: [{ typeId: place.typeId, definition: fixture.build() }] });
}

beforeAll(() => installFirstPartyAddOns());

it("equipment.place reuses a placed fixture's declared values and primary material in one command", async () => {
  const first = commit(seed(), { ...place, values: { dfu: 3 } });
  const model = commit(first, { type: "set_element_values", elementIds: [place.partId], values: { "material.id": material } });
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["part", "part_type"] },
    run(ctx) {
      const source = ctx.model.get(place.partId);
      if (source.kind !== "part") throw new Error("Missing source fixture");
      equipment.place(ctx, { level: source.levelId, id: "copy", type: source.typeId, at: { x: units.ft(6), y: units.mm(0) }, values: source.values });
    },
  });
  const output = await runScript(script, { slice: { ...sliceModel(model, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "material-override" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  expect(output.batches).toHaveLength(1);
  const applied = output.batches.reduce(commit, model);
  expect(applied.elements.copy).toMatchObject({ typeId: place.typeId, values: place.values });
  expect(applied.elements.fixture).toEqual(model.elements.fixture);
});

it.each([false, 12, "x".repeat(161)])("refuses an invalid primary material (%p)", (value) => {
  const model = seed();
  const result = withUpgradePolicy(() => true, () => executeCommand(model, { ...place, values: { "material.id": value } }));
  expect(result.ok ? "" : result.error.message).toMatch(/material\.id must be/);
  expect(model.elements.fixture).toBeUndefined();
});

it("does not open placement to arbitrary dotted keys or undeclared instance parameters", () => {
  for (const key of ["material.typo", "other.foo", "material.id.extra"]) {
    expect(commandSchema.safeParse({ ...place, values: { [key]: material } }).success).toBe(false);
  }
  const result = withUpgradePolicy(() => true, () => executeCommand(seed(), { ...place, values: { ...place.values, typo: 3 } }));
  expect(result.ok ? "" : result.error.message).toContain("no parameter typo");
});

it("retains the peer gate for dotted part values", () => {
  const model = seed();
  const run = (command: Command) => withUpgradePolicy(feature => feature !== PARTS_PACK_VALUES_FEATURE, () => executeCommand(model, command));
  expect(run({ ...place, values: { dfu: 3 } }).ok).toBe(true);
  const result = run(place);
  expect(result.ok ? "" : result.error.message).toContain("older");
});

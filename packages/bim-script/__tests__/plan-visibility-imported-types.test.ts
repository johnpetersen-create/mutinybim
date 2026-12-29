/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * An imported object stored under "general" takes its disciplines from its type's IFC class. A script that reads the
 * object is handed its type with it; where a host leaves the type out, `documents.planVisibility` says so instead of
 * calling the object grey while the sheet prints it dark.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type PartInstance, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, parts, runScript, sliceModel, units, type ModelSlice } from "../src";

const railing = {
  ...parts.part("Railing", { type: "Handrail", category: "generic" }).box({ length: units.mm(2000), width: units.mm(50), height: units.mm(1000) }).build(),
  source: { kind: "ifc", entity: "IfcRailing", typeName: "Handrail" },
};
const commands = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "save_part_types", label: "Railing", types: [{ typeId: "railing-type", definition: railing }] },
  { type: "place_part", partId: "railing", typeId: "railing-type", levelId: "L1", position: { x: 1000, y: 1000 }, mark: "R-1" },
  { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 5000, y: 5000 } }, props: { level: "Level 1", scale: 100, discipline: "architecture" } },
];
const placed = withUpgradePolicy(() => true, () =>
  commands.reduce<ModelState>((m, command) => {
    const out = executeCommand(m, command as Parameters<typeof executeCommand>[1]);
    if (!out.ok) throw new Error(out.error.message);
    return { ...out.model, revision: (m.revision + 1) as Revision };
  }, { modelId: "imported-types", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }),
);
const part = placed.elements.railing as PartInstance;
const imported = { ...part, partition: { level: "Level 1", zone: "Z1", discipline: "general" }, provenance: { ifcGlobalId: "0000000000000000000001", source: "k" } } as unknown as PartInstance;
const model: ModelState = { ...placed, elements: { ...placed.elements, railing: imported } };

async function seen(reads: Parameters<typeof defineScript>[0]["reads"], change: (slice: ModelSlice) => ModelSlice = (s) => s) {
  const script = defineScript({ kind: "check", reads, parameters: {}, run: (ctx) => ctx.report("railing", documents.planVisibility(ctx, "plan").elements.find((e) => e.id === "railing")) });
  const out = await runScript(script, { slice: change(sliceModel(model, script.manifest.reads, [], [])), values: {}, scriptHash: "sha256:imported-types" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  return out.report?.find((r) => r.label === "railing")?.value;
}
const withoutType = (slice: ModelSlice): ModelSlice => {
  const { "railing-type": _, ...elements } = slice.elements;
  const { complete: _complete, ...rest } = slice;
  return { ...rest, elements };
};

it("reads an imported object's disciplines from its type, though the script asked only for parts", async () => {
  const row = { discipline: "general", drawnFor: ["general", "architecture"], tone: "ink" };
  expect(await seen({ all: true })).toMatchObject(row);
  expect(await seen({ kinds: ["part", "view", "level"] })).toMatchObject(row);
  expect(await seen({ ids: ["railing", "plan"], levels: true })).toMatchObject(row);
});

it("refuses, naming what to read, when the type was left out", async () => {
  await expect(seen({ kinds: ["part", "view", "level"] }, withoutType)).rejects.toThrow(/planVisibility: the type of "railing", which is stored under "general", .*Add "part_type" to reads\.kinds/);
});

it("reports the stored discipline when the script reads every type and the model has none for the object", async () => {
  expect(await seen({ kinds: ["part", "part_type", "view", "level"] }, withoutType)).toMatchObject({ drawnFor: ["general"], tone: "halftone" });
});

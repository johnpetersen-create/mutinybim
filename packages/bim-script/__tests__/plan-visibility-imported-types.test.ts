/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * An imported object stored under "general" takes its disciplines from its type's IFC class. A script that reads the
 * object is handed its type with it, whatever it asked for, so `documents.planVisibility` tells the tone the sheet
 * prints. A model that lacks the type itself reports the stored discipline, as the sheet does.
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
  { type: "create_view", viewId: "any", name: "Any", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 5000, y: 5000 } }, props: { level: "Level 1", scale: 100 } },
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

const withoutType: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "railing-type")) };

type Reads = Parameters<typeof defineScript>[0]["reads"];
async function seen(reads: Reads, from: ModelState = model, plan = "plan", change: Partial<ModelSlice> = {}) {
  const script = defineScript({ kind: "check", reads, parameters: {}, run: (ctx) => ctx.report("railing", documents.planVisibility(ctx, plan).elements.find((e) => e.id === "railing")) });
  const out = await runScript(script, { slice: { ...sliceModel(from, script.manifest.reads, [], []), ...change }, values: {}, scriptHash: "sha256:imported-types" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  return out.report?.find((r) => r.label === "railing")?.value;
}
const READS: Reads[] = [{ all: true }, { kinds: ["part", "view", "level"] }, { kinds: ["part", "part_type", "view", "level"] }, { ids: ["railing", "plan", "any"], levels: true }];

it.each(READS)("reads an imported object's disciplines from its type: %j", async (reads) => {
  expect(await seen(reads)).toMatchObject({ discipline: "general", drawnFor: ["general", "architecture"], tone: "ink" });
});

it.each(READS)("reports the stored discipline, and no error, when the model has no such type: %j", async (reads) => {
  expect(await seen(reads, withoutType)).toMatchObject({ drawnFor: ["general"], tone: "halftone" });
  expect(await seen(reads, withoutType, "plan", { areaOnly: true })).toMatchObject({ drawnFor: ["general"], tone: "halftone" });
  expect(await seen(reads, withoutType, "any")).toMatchObject({ drawnFor: ["general"], tone: "ink" });
});

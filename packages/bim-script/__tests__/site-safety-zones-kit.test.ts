// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS, MAX_ELEMENT_IDS_PER_EDIT, asElementId, asRevision, executeCommand, gatedRecordFeatures, withUpgradePolicy,
  type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, runScript, sliceModel } from "../src";

it("keeps earlier zone marks atomic when an issued slab refuses the last batch", async () => {
  const apply = (model: ModelState, command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  };
  const empty: ModelState = { modelId: "slab-zones", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = apply(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const seed = apply(level, {
    type: "create_element", elementId: "issued", kind: "slab", levelId: "L1", size: { thicknessMm: 200 },
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }] },
  });
  const slab = seed.elements.issued;
  if (slab?.kind !== "slab") throw new Error("Missing slab");
  const ids = Array.from({ length: MAX_ELEMENT_IDS_PER_EDIT }, (_, index) => "floor-" + index);
  const floors = Object.fromEntries(ids.map(id => [id, { ...slab, id: asElementId(id) }]));
  const model = apply({ ...seed, elements: { ...seed.elements, ...floors } }, {
    type: "lock_elements", elementIds: ["issued"], state: "issued", reason: "Issued level",
  });
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    expect(() => civil.markSafetyZone(ctx, { ids: [...ids, "issued"], kind: "level_boundary", from: "2027-02-01" })).toThrow(/Issued level/);
    expect(civil.safetyZones(ctx).items).toEqual([]);
    civil.markSafetyZone(ctx, { ids: ["floor-0"], kind: "level_boundary", from: "2027-02-02" });
    expect(civil.safetyZones(ctx).items.map(zone => zone.sourceIds)).toEqual([["floor-0"]]);
  } });
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const slice = sliceModel(model, { all: true }, [], features);
  const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:site-zone-rollback" });
  if (out.kind !== "edits") throw new Error("Expected the subsequent edit");
  expect(JSON.stringify(out.batches)).not.toContain("2027-02-01");
  expect(JSON.stringify(out.batches)).toContain("2027-02-02");
});

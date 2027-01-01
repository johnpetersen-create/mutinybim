/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  layerSetIn, materialIn, planReconciliation, planReconciliationSelection, projectLayerSets, projectMaterials,
  type MergeApprovalRecord, type ReconcileChoice,
} from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  applyMerge, InMemoryBranchHost, previewMerge, sequencerLander,
  type ApprovalSnapshot, type MergeApprovalSource, type MergeSides,
} from "../src";
import { localImportBranches, stageReconciliation } from "../src/branches/import-land";
import { attach, avery, settle } from "./support/b8-branch-host";

const finish = { type: "material", id: "project.finish", name: "Finish", color: "#cc9966", thermalConductivityWPerMK: 0.43 };
const assembly = { type: "material_layer_set", id: "project.core", name: "Partition",
  layers: [{ materialId: finish.id, thicknessMm: 200, function: "structure" }] };
const choices: ReconcileChoice[] = [
  { id: "L1", action: "keep" }, { id: "etype:material:PROJECT.FINISH", action: "adopt" },
  { id: "etype:layer_set:PROJECT.CORE", action: "adopt" }, { id: "w-1", action: "adopt" }, { id: "door", action: "adopt" },
];

beforeAll(() => { installFirstPartyAddOns(); });

test("a native material, layer set and hosted opening survive a reviewed branch merge alongside colliding local catalog keys", async () => {
  const source = twoLevels("survey");
  source.ok({ type: "save_catalog_entry", entry: finish });
  source.ok({ type: "save_catalog_entry", entry: assembly });
  source.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1",
    points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
  source.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "material.layer_set": assembly.id } });
  source.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door",
    hostId: "w-1", s: 2500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  const design = twoLevels("site-1");
  design.ok({ type: "save_catalog_entry", entry: { ...finish, color: "#000000" } });
  design.ok({ type: "save_catalog_entry", entry: assembly });
  const main = design.head;
  const plan = planReconciliation(main, source.head, choices);
  expect(planReconciliationSelection(main, source.head, { choices: [{ id: "door", action: "adopt" }], includeDependencies: true })).toEqual(plan);
  expect(plan.missing).toEqual([]);
  expect(plan.problems).toEqual([]);
  expect(plan.rows.find(row => row.id === "w-1")?.dependencies).toContain("etype:layer_set:PROJECT.CORE");
  expect(plan.rows.find(row => row.id === "etype:layer_set:PROJECT.CORE")?.dependencies).toContain("etype:material:PROJECT.FINISH");

  let read: (() => Promise<MergeSides>) | undefined;
  const host = await InMemoryBranchHost.start(main, {}, session => {
    read = session.sides;
    return async msg => ({ type: "merge_refused", requestId: msg.requestId, message: "unused" });
  });
  const branch = await stageReconciliation(localImportBranches(host, main.modelId), {
    main, plan, actor: avery, name: "Review finishes", sourceRevision: source.head.revision,
    recheck: async () => null, managerRequired: false,
  });
  const served = await host.open(branch.modelId);
  if (!served) throw Error("Branch failed to open");
  const page = attach(served.hub, avery, "review", { modelId: branch.modelId });
  await settle();
  expect(await page.admission).toBe("live");
  expect((await host.main.store.head()).revision).toBe(main.revision);
  if (!read) throw Error("Missing merge session");
  const sides = await read();
  const lead = { ref: avery.id, label: avery.name };
  const approvals: MergeApprovalRecord[] = [];
  const snapshot = (): ApprovalSnapshot => ({ responsibilities: [], approvals, leads: [lead], rules: {} });
  const review: MergeApprovalSource = {
    responsibilitiesFor: async () => snapshot(),
    proposalFor: async () => ({ ...snapshot(), proposal: { id: "p", baseModelId: main.modelId, branchId: branch.branchId, status: "open", proposedBy: avery.id } }),
  };
  const who = { userId: avery.id, token: "t", canEdit: true };
  const preview = await previewMerge(sides, review, who);
  if (!preview.ok) throw Error(preview.message);
  for (const part of preview.preview.parts) approvals.push({ responsibilityId: null, approverRef: lead.ref, approverLabel: lead.label,
    decision: "approved", seenBranchHead: preview.preview.branchHead, decidedAt: "2026-11-01T06:00:00Z", deltaDigest: part.deltaDigest });
  const landed = await applyMerge(sides, review, sequencerLander({ sequencer: host.main.sequencer, actor: avery, branchModelId: branch.modelId }), who, "p");
  expect(landed).toMatchObject({ ok: true, allLanded: true });
  const head = await host.main.store.head();
  const material = projectMaterials(head).find(m => m.id !== finish.id)!;
  const set = projectLayerSets(head).find(s => s.id !== assembly.id)!;
  expect(material.id).toMatch(/^project\.rc_[a-f0-9]+$/);
  expect(materialIn(head.elements, material.id)).toMatchObject({ color: finish.color, thermalConductivityWPerMK: 0.43 });
  expect(materialIn(head.elements, finish.id)?.color).toBe("#000000");
  expect(layerSetIn(head.elements, set.id)?.layers[0]?.materialId).toBe(material.id);
  expect(layerSetIn(head.elements, assembly.id)?.layers[0]?.materialId).toBe(finish.id);
  const wall = Object.values(head.elements).find(el => el.kind === "wall");
  expect(wall).toMatchObject({ values: { "material.layer_set": set.id } });
  expect(Object.values(head.elements).find(el => el.kind === "opening")).toMatchObject({ hostId: wall?.id });
  expect(planReconciliation(head, source.head, choices).writes).toEqual([]);

  source.ok({ type: "save_catalog_entry", entry: { ...finish, color: "#cccccc" } });
  const update = planReconciliation(head, source.head, choices);
  expect(update.writes).toHaveLength(1);
  expect(update.writes[0]?.record).toMatchObject({ entry: { id: material.id, color: "#cccccc" } });
}, 60_000);

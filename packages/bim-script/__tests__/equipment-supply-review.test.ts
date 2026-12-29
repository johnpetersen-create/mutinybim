/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, electrical, runScript, sliceModel } from "../src";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import example from "../examples/equipment-supply-review";

async function review(feedFan: boolean, partial = false) {
  const b = new Building();
  b.place("lp-1", "switchboard", { panel_name: "LP-1" });
  b.place("disc-ef-1", "panel480", { panel_name: "Local" });
  for (const id of ["ef-1", "rec-105"]) b.place(id, "mech3", { voltage: 460, load_va: 9000 });
  b.ok({ type: "create_service_link", linkId: "to-local", sourceId: "lp-1", positions: [1, 3, 5], members: [{ elementId: "disc-ef-1" }] });
  b.ok({ type: "create_service_link", linkId: "proxy", sourceId: "lp-1", positions: [2, 4, 6],
    description: "EF-1", members: [{ elementId: "rec-105" }] });
  if (feedFan) b.ok({ type: "create_service_link", linkId: "motor", sourceId: "disc-ef-1", positions: [1, 3, 5], members: [{ elementId: "ef-1" }] });
  const slice = sliceModel(b.head, example.manifest.reads, [], SERVER_FEATURES);
  return runScript(example, { slice: partial ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "sha256:equipment-supply" });
}

it("does not turn a labeled provision or a fed local panel into a feed at the fan", async () => {
  expect(await review(false)).toMatchObject({ kind: "edits", steps: 0, report: [{ value: {
    equipment: { status: "not_supplied", reason: "no_modeled_branch" },
    candidates: [{ relation: "candidate_only" }, { relation: "candidate_only" }],
    circuits: [{ linkId: "to-local" }, { linkId: "proxy", positions: [2, 4, 6], description: "EF-1" }],
  } }] });
});

it("separates the actual upstream part from the other circuit and reports each link once", async () => {
  expect(await review(true)).toMatchObject({ kind: "edits", steps: 0, report: [{ value: {
    equipment: { status: "connected", steps: [{ linkId: "to-local" }, { linkId: "motor" }] },
    candidates: [{ relation: "on_equipment_path" }, { relation: "separate_path" }],
    circuits: [{ linkId: "to-local" }, { linkId: "motor" }, { linkId: "proxy" }],
  } }] });
});

it("preserves incomplete coverage without guessing or exposing extra circuit details", async () => {
  expect(await review(true, true)).toMatchObject({ kind: "edits", steps: 0, report: [{ value: {
    scope: "incomplete", equipment: { status: "unassessed" },
    candidates: [{ relation: "unassessed" }, { relation: "unassessed" }], circuits: [],
  } }] });
});

it("on Showcase traces the LP-1 inline switch separately from the convenience outlet", async () => {
  const model = createShowcaseDemoModel();
  const slice = sliceModel(model, example.manifest.reads, [], SERVER_FEATURES);
  const result = await runScript(example, { slice, values: {}, scriptHash: "sha256:equipment-showcase" });
  expect(result).toMatchObject({ kind: "edits", steps: 0, report: [{ value: {
    modelId: model.modelId, revision: model.revision,
    equipment: { status: "connected", steps: [{ linkId: "ckt-lp-ef1" }, { linkId: "ckt-disc-ef1" }] },
    candidates: [{ relation: "on_equipment_path" }, { relation: "separate_path" }],
    circuits: [{ linkId: "ckt-lp-ef1", positions: [7] }, { linkId: "ckt-disc-ef1" }, { linkId: "ckt-lp-rec", positions: [3] }],
  } }] });
});

it("does not lend the working model's circuit positions to the script", async () => {
  const b = new Building();
  b.place("lp-1", "switchboard", { panel_name: "LP-1" });
  for (const id of ["ef-1", "rec-105"]) b.place(id, "mech3", { voltage: 460, load_va: 9000 });
  b.ok({ type: "create_service_link", linkId: "motor", sourceId: "lp-1", positions: [1, 3, 5], members: [{ elementId: "ef-1" }] });
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const args = { sourceId: "lp-1", equipmentId: "ef-1", candidateIds: ["rec-105"] };
      const result = electrical.reviewEquipmentSupply(ctx, args);
      Reflect.set(result.circuits[0]!.positions, "0", 99);
      ctx.report("fresh", electrical.reviewEquipmentSupply(ctx, args).circuits[0]!.positions);
    },
  });
  const slice = sliceModel(b.head, script.manifest.reads, [], SERVER_FEATURES);
  const answer = await runScript(script, { slice, values: {}, scriptHash: "sha256:equipment-snapshot" });
  expect(answer.report).toMatchObject([{ value: [1, 3, 5] }]);
});

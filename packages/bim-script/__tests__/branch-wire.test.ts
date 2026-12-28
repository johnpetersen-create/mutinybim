// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { electricalLinkDesign } from "@permitzip/bim-pack-electrical";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import example from "../examples/branch-wire";
import { defineScript, electrical, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

test("the branch-wire example applies and a later script cannot save an undersized phase", async () => {
  let model: ModelState = { modelId: "branch-wire", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = await runScript(example, {
    slice: sliceModel(model, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:branch-wire",
  });
  if (output.kind !== "edits") throw new Error("Expected a branch circuit edit");
  withUpgradePolicy(() => true, () => {
    for (const batch of output.batches) for (const cmd of batch.commands) {
      const result = executeCommand(model, cmd);
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    }
  });
  const branch = Object.values(model.elements).find(el => el.kind === "service_link" && el.role === "branch");
  if (branch?.kind !== "service_link") throw new Error("Missing branch");
  expect(electricalLinkDesign(branch)).toMatchObject({ ratingA: 20, conductors: { material: "cu", phaseSize: "10", groundSize: "10" } });
  const edit = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type", "service_link"] }, parameters: {},
    run(ctx) { electrical.setBranchWire(ctx, { linkId: branch.id, phaseSize: "14", necEdition: "2020" }); },
  });
  await expect(runScript(edit, {
    slice: sliceModel(model, edit.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:branch-undersize",
  })).rejects.toThrow(/smaller than the breaker minimum/);
});

test("uses the checked branch even if the script supplies a changing link ID", async () => {
  const b = referenceDistribution();
  b.ok({ type: "create_service_link", linkId: "twenty", sourceId: "l1", positions: [1], members: [], electrical: { ratingA: 20 } });
  b.ok({ type: "create_service_link", linkId: "sixty", sourceId: "l1", positions: [3], members: [], electrical: { ratingA: 60 } });
  const run = (spec: Parameters<typeof electrical.setBranchWire>[1]) => {
    const script = defineScript({
      kind: "layout", reads: { kinds: ["part", "part_type", "service_link"] }, parameters: {},
      run(ctx) { electrical.setBranchWire(ctx, spec); },
    });
    return runScript(script, {
      slice: sliceModel(b.head, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:branch-target",
    });
  };
  let reads = 0;
  const output = await run({
    get linkId() { return ++reads === 1 ? "twenty" : "sixty"; },
    phaseSize: "10", necEdition: "2020",
  });
  expect(output).toMatchObject({
    kind: "edits", steps: 1, batches: [{ commands: [{
      type: "edit_service_link", linkId: "twenty", electrical: { conductors: { phaseSize: "10", groundSize: "10" } },
    }] }],
  });
  expect(reads).toBe(1);
  const typo = { linkId: "twenty", phaseSize: "10", necEdition: "2020", groundSzie: "8" } as const;
  await expect(run(typo)).rejects.toThrow(/groundSzie/);
});

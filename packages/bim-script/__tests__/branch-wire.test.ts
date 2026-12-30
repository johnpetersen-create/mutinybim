// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { electricalLinkDesign } from "@permitzip/bim-pack-electrical";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import example from "../examples/branch-wire";
import settingsExample from "../examples/branch-wire-settings";
import { defineScript, electrical, runScript, searchReference, sliceModel, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();

function applyEdits(model: ModelState, output: Extract<ScriptOutput, { kind: "edits" }>): ModelState {
  withUpgradePolicy(() => true, () => {
    for (const batch of output.batches) for (const cmd of batch.commands) {
      const result = executeCommand(model, cmd);
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    }
  });
  return model;
}

test("the branch-wire example applies and a later script cannot save an undersized phase", async () => {
  let model: ModelState = { modelId: "branch-wire", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = await runScript(example, {
    slice: sliceModel(model, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:branch-wire",
  });
  if (output.kind !== "edits") throw new Error("Expected a branch circuit edit");
  model = applyEdits(model, output);
  const branch = Object.values(model.elements).find(el => el.kind === "service_link" && el.role === "branch");
  if (branch?.kind !== "service_link") throw new Error("Missing branch");
  expect(electricalLinkDesign(branch)).toMatchObject({ ratingA: 20, conductors: { material: "cu", phaseSize: "10", neutralSize: "10", groundSize: "10" } });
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

test("project defaults persist, a spare stays unwired, and review reads the working copy", async () => {
  let model: ModelState = { modelId: "settings", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = await runScript(settingsExample, {
    slice: sliceModel(model, settingsExample.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:settings",
  });
  if (output.kind !== "edits") throw new Error("Expected project wire settings and a circuit");
  model = applyEdits(model, output);
  const read = defineScript({
    kind: "check", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.report("Project wire defaults", electrical.branchWireSettings(ctx));
      ctx.report("Branch wire review", electrical.reviewBranchWires(ctx));
    },
  });
  const saved = await runScript(read, {
    slice: sliceModel(model, read.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:read-settings",
  });
  expect(output.report).toEqual(expect.arrayContaining(saved.report ?? []));
  expect(saved.report).toMatchObject([
    { value: { copper: { 15: "14", 20: "12", 30: "10" }, dropPct: 2.5 } },
    { value: [{ ratingA: 15, baseline: "14", actual: "14" }] },
  ]);
  const change = defineScript({
    kind: "layout", reads: { kinds: ["determination"] }, parameters: {},
    run(ctx) {
      const settings = electrical.branchWireSettings(ctx);
      electrical.setBranchWireSettings(ctx, { ...settings, copper: { ...settings.copper, 20: "10" } }, {
        decidedBy: "Example team", decidedAt: "2026-02-01T00:00:00Z", reasoning: "Use #10 for longer 20 A runs.",
      });
      ctx.report("Changed defaults", electrical.branchWireSettings(ctx));
    },
  });
  const changed = await runScript(change, {
    slice: sliceModel(model, change.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:change-settings",
  });
  expect(changed).toMatchObject({
    steps: 1, batches: [{ commands: [{ type: "supersede_determination" }] }],
    report: [{ value: { copper: { 15: "14", 20: "10", 30: "10" }, dropPct: 2.5 } }],
  });
  const branches = Object.values(model.elements).filter(el => el.kind === "service_link");
  expect(branches).toHaveLength(2);
  for (const branch of branches) expect(electricalLinkDesign(branch)?.conductors).toBeUndefined();
});

test("wire settings refuse incomplete slices, typos and an undersized default", async () => {
  const model = referenceDistribution().head;
  const run = (run: (ctx: ScriptContext) => void, full = false) => {
    const script = defineScript({ kind: "layout", reads: full ? { all: true } : { levels: true }, parameters: {}, run });
    return runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:invalid-settings",
    });
  };
  await expect(run(ctx => electrical.branchWireSettings(ctx))).rejects.toThrow(/determination/);
  await expect(run(ctx => electrical.reviewBranchWires(ctx))).rejects.toThrow(/all: true/);
  const decision = { decidedBy: "Example team", decidedAt: "2026-01-01T00:00:00Z", reasoning: "Check branch sizes." };
  // Report typos before attempting to read the missing determinations.
  const settings = { copper: { 15: "14", 20: "12", 30: "10" }, dropPct: 3 };
  const typo = { ...settings, droPct: 5 };
  const unsupported = { ...settings, copper: { ...settings.copper, 25: "10" } };
  await expect(run(ctx => electrical.setBranchWireSettings(ctx, unsupported, decision))).rejects.toThrow(/copper.*25/);
  const decisionTypo = { ...decision, decidedAtT: decision.decidedAt };
  await expect(run(ctx => electrical.setBranchWireSettings(ctx, typo, decision))).rejects.toThrow(/"droPct".*"dropPct"/);
  await expect(run(ctx => electrical.setBranchWireSettings(ctx, settings, decisionTypo))).rejects.toThrow(/"decidedAtT".*"decidedAt"/);
  await expect(run(ctx => electrical.setBranchWireSettings(ctx, {
    copper: { 15: "14", 20: "14", 30: "10" }, dropPct: 3,
  }, decision), true)).rejects.toThrow(/20/);
});

test("wire defaults, changes and checks are discoverable from the script reference", () => {
  const top = (query: string) => searchReference(query, 3).map(hit => hit.name);
  expect(top("default wire size")).toContain("electrical.branchWireSettings");
  expect(top("set default wire size")).toContain("electrical.setBranchWireSettings");
  expect(top("oversized wire")).toContain("electrical.reviewBranchWires");
});

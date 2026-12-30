// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { ScriptReadError, checks, defineScript, runScript, sliceModel } from "../src";

const model: ModelState = { modelId: "merge-slice", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
function apply(m: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
const base = apply(apply(model, { type: "create_level", levelId: "L1", name: "L1", elevationMm: 0 }), {
  type: "create_element", kind: "wall", elementId: "W", levelId: "L1",
  placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 2000, y: 0 } }, size: { thicknessMm: 150 },
});
const editWall: Command = {
  type: "set_element_placement",
  elementId: "W",
  placement: {
    kind: "line", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 2500, y: 0 },
    startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom",
  },
};
const theirs = apply(base, editWall);

async function previewMerge(full: boolean, explicit: boolean, explicitSlice?: unknown) {
  const reads = full ? { all: true } : { levels: true };
  const slice = sliceModel(base, reads, [], []);
  const def = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      const oursOpt = explicitSlice !== undefined ? { ours: explicitSlice as ModelState } : explicit ? { ours: base } : {};
      const result = checks.mergeBranches(ctx, { base, theirs, ...oursOpt });
      ctx.report("merge", { writes: result.writes.length, conflictKinds: result.conflicts.map((x) => x.kind), clean: result.clean });
    },
  });
  const output = await runScript(def, { slice, values: {}, scriptHash: "dot-merge-slice" });
  const report = "report" in output ? output.report?.find((r) => r.label === "merge")?.value : undefined;
  return { complete: slice.complete ?? false, report, batches: output.kind === "edits" ? output.batches : undefined };
}

async function previewRebase(full: boolean, explicit: boolean, command: Command, features?: readonly string[]) {
  const reads = full ? { all: true } : { levels: true };
  const rawSlice = sliceModel(base, reads, [], []);
  const slice = features ? { ...rawSlice, features } : rawSlice;
  const def = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      const result = checks.rebaseCommands(ctx, { base, commands: [command], ...(explicit ? { head: base } : {}) });
      ctx.report("rebase", { status: result.status, conflicts: result.conflicts.length });
    },
  });
  const output = await runScript(def, { slice, values: {}, scriptHash: "dot-rebase-slice" });
  const report = "report" in output ? output.report?.find((r) => r.label === "rebase")?.value : undefined;
  return { complete: slice.complete ?? false, report, batches: output.kind === "edits" ? output.batches : undefined };
}

test("checks.mergeBranches: a complete working model and explicit ours agree; a partial model or partial slice is refused as ScriptReadError", async () => {
  const before = JSON.stringify(base);
  expect(theirs.elements.W).not.toEqual(base.elements.W);
  const complete = await previewMerge(true, false);
  const explicit = await previewMerge(false, true);
  expect(complete.complete).toBe(true);
  expect(explicit.complete).toBe(false);
  const clean = { writes: 1, conflictKinds: [], clean: true };
  expect(complete.report).toEqual(clean);
  expect(explicit.report).toEqual(clean);
  expect(complete.batches).toEqual([]);
  expect(explicit.batches).toEqual([]);
  await expect(previewMerge(false, false)).rejects.toThrow(ScriptReadError);
  await expect(previewMerge(false, false)).rejects.toThrow(/needs a complete working model when ours is omitted/);
  const partialSlice = sliceModel(base, { levels: true }, [], []);
  await expect(previewMerge(false, false, partialSlice)).rejects.toThrow(/cannot use an incomplete model slice for ours/);
  expect(JSON.stringify(base)).toBe(before);
});

test("checks.mergeBranches finds unchanged sheet tables in working models and nullable snapshots, including during resolution", async () => {
  const sheet = apply(model, {
    type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Schedules", titleBlock: "arch_d_mutinybim",
  });
  const fork = apply(sheet, {
    type: "create_text_note", itemId: "old", ownerId: "s-1", at: { x: 180, y: 194 }, width: 80,
    paragraphs: ["EQUIPMENT SCHEDULE", "MARK | TYPE", "F1 | FAN"].map((text) => ({ runs: [{ text }] })),
  });
  const incoming = apply(apply(fork, {
    type: "create_view", viewId: "v-1", name: "Equipment schedule", viewType: "schedule",
    props: { schedule: { category: "mechanical_equipment", columns: [{ field: "mark" }, { field: "level" }] } },
  }), { type: "place_viewport", viewportId: "vp-1", sheetId: "s-1", viewId: "v-1", center: { x: 220, y: 200 } });
  const reads = { all: true };
  const def = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) {
      const spec = { base: fork, theirs: incoming, changedOnOurs: [], changedOnTheirs: ["v-1", "vp-1", "s-1"] };
      const ours = { ...fork.elements, removed: null, missing: undefined };
      const outputs = [
        checks.mergeBranches(ctx, spec),
        checks.mergeBranches(ctx, { ...spec, ours: fork }),
        checks.mergeBranches(ctx, { ...spec, ours, resolutions: [{ elementId: asElementId("vp-1"), choose: "theirs" }] }),
        checks.mergeBranches(ctx, { ...spec, ours: { ...ours, old: null }, changedOnOurs: ["old"] }),
      ];
      ctx.report("previews", outputs.map((out) => out.clean ? "clean" : out.conflicts[0]?.duplicateOfElementId ?? "other"));
    },
  });
  const output = await runScript(def, { slice: sliceModel(fork, reads, [], []), values: {}, scriptHash: "mixed-merge-preview" });
  const report = "report" in output ? output.report?.find((r) => r.label === "previews")?.value : undefined;
  expect(report).toEqual(["old", "old", "old", "clean"]);
});

test("checks.rebaseCommands: refuses partial working model, accepts complete read or explicit head, and propagates slice upgrade features", async () => {
  const moveWall: Command = { type: "move_elements", ids: ["W"], delta: { x: 0, y: 500 } };
  const before = JSON.stringify(base);
  const complete = await previewRebase(true, false, moveWall);
  const explicit = await previewRebase(false, true, moveWall);
  expect(complete.complete).toBe(true);
  expect(explicit.complete).toBe(false);
  expect(complete.report).toEqual({ status: "clean", conflicts: 0 });
  expect(explicit.report).toEqual({ status: "clean", conflicts: 0 });
  expect(complete.batches).toEqual([]);
  expect(explicit.batches).toEqual([]);
  await expect(previewRebase(false, false, moveWall)).rejects.toThrow(ScriptReadError);
  await expect(previewRebase(false, false, moveWall)).rejects.toThrow(/needs a complete working model when head is omitted/);
  // Rebase honors the slice's advertised server features (e.g. elements:core for set_element_placement).
  const typedRebase = await previewRebase(true, false, editWall, ["elements:core"]);
  expect(typedRebase.report).toEqual({ status: "clean", conflicts: 0 });
  expect(JSON.stringify(base)).toBe(before);
});

test("missing link geometry is distinct from no clashes, and unresolved merges have no clash verdict", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      expect(checks.mergeBranches(ctx, { base, theirs, compareClashes: true }).clashComparison?.linked).toBeNull();
      const conflict = checks.mergeBranches(ctx, { base: model, theirs, compareClashes: true });
      expect(conflict.clean).toBe(false);
      expect(conflict.clashComparison).toBeUndefined();
      ctx.report("Unresolved conflicts", conflict.conflicts.length);
    },
  });
  await runScript(script, { slice: sliceModel(base, script.manifest.reads, [], []), values: {}, scriptHash: "merge-conflict" });
});

test("a merge preview needs the whole working target and does not read undeclared links", async () => {
  const run = async (all: boolean, linked: boolean, areaOnly = false) => {
    const script = defineScript({
      kind: "layout", reads: { ...(all ? { all: true } : { levels: true }), ...(linked ? { linked: true } : {}) }, parameters: {},
      run(ctx) {
        expect(() => checks.mergeBranches(ctx, { base, theirs, ours: base, compareClashes: true })).toThrow(ScriptReadError);
        const area = { ...sliceModel(base, { all: true }, [], []), areaOnly: true } as unknown as ModelState;
        expect(() => checks.mergeBranches(ctx, { base, theirs: area, compareClashes: true })).toThrow(ScriptReadError);
        const report = checks.mergeBranches(ctx, { base, theirs, compareClashes: true });
        expect(report.clean).toBe(true);
        const delta = report.clashComparison;
        expect(delta?.native).toBeDefined();
        expect(delta?.linked).toBeNull();
        expect(delta?.linkedModelIds).toEqual(linked ? ["shell"] : []);
        expect(delta?.linkedUnread).toEqual(linked ? ["Mechanical"] : []);
        if (linked) expect(report.clashComparisonWarning).toMatch(/incomplete/i);
        ctx.report("Merge coverage", report.clashComparisonWarning ?? "Native only");
      },
    });
    const slice = sliceModel(base, script.manifest.reads, [], [], {}, {
      linkedIncomplete: true, linkedUnread: ["Mechanical"],
      linkedSources: [{ modelId: "shell", label: "Shell", discipline: "architecture", elements: [
        { globalId: "deck", name: "Deck", ifcClass: "IfcSlab", kind: "slab", box: [0, 0, -300, 11000, 3000, 0] },
      ] }],
    });
    return runScript(script, { slice: areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "partial-merge" });
  };
  await expect(run(false, true)).rejects.toThrow(ScriptReadError);
  await expect(run(true, true, true)).rejects.toThrow(ScriptReadError);
  await run(true, true);
  await run(true, false);
});

test.each([true, "writes"] as const)("withholds the linked clash comparison when a nonempty source was only partly read (%s)", async (compareClashes) => {
  const script = defineScript({
    kind: "layout", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      const preview = checks.mergeBranches(ctx, { base, theirs, compareClashes });
      expect(preview.clean).toBe(true);
      expect(preview.clashComparison?.native).toBeDefined();
      expect(preview.clashComparison?.linked).toBeNull();
      expect(preview.clashComparisonWarning).toMatch(/incomplete/i);
      ctx.report("Preview", preview.clean);
    },
  });
  const slice = sliceModel(base, script.manifest.reads, [], [], {}, {
    linkedSources: [{ modelId: "shell", label: "Shell", partlyRead: true, elements: [
      { globalId: "distant", name: "Column", ifcClass: "IfcColumn", kind: "column", box: [9000, 0, 0, 9500, 500, 3000] },
    ] }],
  });
  const result = await runScript(script, { slice, values: {}, scriptHash: "partly-read-merge" });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
});

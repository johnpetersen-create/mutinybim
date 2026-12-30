/**
 * @jest-environment node
 */
import { DEFAULT_SETTINGS, freezeElements, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { checks, defineScript, runScript, searchReference, sliceModel, units } from "../src";
import savedOperationExample from "../examples/saved-operation-check";

const emptyModel = (modelId: string): ModelState => ({
  modelId,
  revision: 0 as Revision,
  elements: freezeElements({}),
  connections: [],
  settings: DEFAULT_SETTINGS,
});

describe("saved operations script kit API (#3739)", () => {
  it("runs the saved-operation-check example cleanly and reports clear", async () => {
    const model = emptyModel("kit-op-example");
    const out = await runScript(savedOperationExample, {
      slice: sliceModel(model, savedOperationExample.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:saved-operation-example",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const cmds = out.batches.flatMap((b) => b.commands);
    expect(cmds.some((c) => c.type === "set_saved_operation")).toBe(true);
    expect(out.report?.[0]?.value).toMatchObject({
      summary: { total: 1, clear: 1, blocked: 0, unchecked: 0 },
    });
  });

  it("saves, lists, checks, and removes an operation and stays honest on partial reads", async () => {
    const showcase = createShowcaseDemoModel("showcase-op-kit");

    // 1. Complete read: Showcase Q-211 unit has a clear saved operation out of the box.
    const checkAll = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const listed = checks.listOperations(ctx, "q211-unit");
        const report = checks.checkOperations(ctx, { partId: "q211-unit" });
        ctx.report("q211", { listedCount: listed.length, summary: report.summary, first: report.operations[0]?.status });
      },
    });
    const full = await runScript(checkAll, {
      slice: sliceModel(showcase, checkAll.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:q211-full",
    });
    expect(full.report?.[0]?.value).toMatchObject({
      listedCount: 1,
      summary: { total: 1, clear: 1, blocked: 0, unchecked: 0 },
      first: "clear",
    });

    // 2. Partial read (only parts, no walls/pipes): MUST report unchecked, NEVER clear!
    const checkPartial = defineScript({
      kind: "layout",
      reads: { kinds: ["part"] },
      parameters: {},
      run(ctx) {
        const report = checks.checkOperations(ctx, { partId: "q211-unit" });
        ctx.report("partial", { summary: report.summary, status: report.operations[0]?.status });
      },
    });
    const partial = await runScript(checkPartial, {
      slice: sliceModel(showcase, checkPartial.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:q211-partial",
    });
    expect(partial.report?.[0]?.value).toMatchObject({
      summary: { total: 1, clear: 0, blocked: 0, unchecked: 1 },
      status: "unchecked",
    });

    // 3. Remove operation emits remove_saved_operation and clears the listing.
    const removeIt = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      notes: { publicNote: "Removed Q-211 saved operation in test." },
      run(ctx) {
        checks.removeOperation(ctx, "q211-unit", "remove-service-module");
        ctx.label("Remove Q-211 saved operation");
        ctx.report("remaining", checks.listOperations(ctx, "q211-unit").length);
      },
    });
    const removed = await runScript(removeIt, {
      slice: sliceModel(showcase, removeIt.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:q211-remove",
    });
    expect(removed.kind).toBe("edits");
    if (removed.kind === "edits") {
      expect(removed.batches.flatMap((b) => b.commands)).toContainEqual({ type: "remove_saved_operation", partId: "q211-unit", operationId: "remove-service-module" });
      expect(removed.report?.[0]?.value).toBe(0);
    }
  });

  it("is discoverable via natural searchReference queries", () => {
    const queries: readonly [string, string][] = [
      ["save operation", "checks.saveOperation"],
      ["check saved operations", "checks.checkOperations"],
      ["list saved operations", "checks.listOperations"],
      ["remove saved operation", "checks.removeOperation"],
      ["equipment removal sequence", "checks.saveOperation"],
      ["blocked step swept volume", "checks.checkOperations"],
    ];
    for (const [q, expected] of queries) {
      const hits = searchReference(q, 5).map((h) => h.name);
      expect(hits).toContain(expected);
    }
  });
});


it("keeps an operation's removed hatch in the script summary even when it is the destination", async () => {
  const out = await runScript(savedOperationExample, {
    slice: sliceModel(emptyModel("summary"), savedOperationExample.manifest.reads, [], SERVER_FEATURES),
    values: {}, scriptHash: "sha256:hatch-summary",
  });
  if (out.kind !== "edits") throw new Error("Expected the saved operation edit.");
  expect(out.report?.[0]?.value).toMatchObject({
    saved: { removedElementIds: ["access-hatch-1"], destinationElementId: "access-hatch-1" },
  });
});

it("refuses a misspelled destination tolerance for a saved operation", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const destination = { kind: "point" as const, point: [units.mm(10), units.mm(0), units.mm(0)] as const, tolerence: units.mm(1) };
      checks.saveOperation(ctx, { partId: "cart", name: "Move", steps: [{ delta: [units.mm(10), units.mm(0), units.mm(0)] }], destination });
    },
  });
  await expect(runScript(script, {
    slice: sliceModel(emptyModel("tolerance"), script.manifest.reads, [], SERVER_FEATURES),
    values: {}, scriptHash: "sha256:destination",
  })).rejects.toThrow(/tolerence/);
});

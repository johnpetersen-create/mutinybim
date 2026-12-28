/**
 * #1339: the kit's branch-to-branch functions. `branches.create({ from })`,
 * `branches.mergeInto` and `branches.rebase({ onto })` emit one branch action
 * each, parse and check; a merge into Main is refused before anything is sent;
 * parentId reads through the slice; `rebaseFromMain` keeps working.
 */
import { DEFAULT_SETTINGS, mergeResolutionsInputSchema, type ModelState } from "@permitzip/bim-kernel";
import {
  MERGE_INTO_MAIN_SCRIPT_ERROR,
  branches,
  checkScriptOutput,
  defineScript,
  parseScriptOutput,
  runScript,
  searchReference,
  sliceModel,
  type ScriptContext,
  type SliceBranchInfo,
} from "../src/index";

function baseModel(): ModelState {
  return { modelId: "demo", revision: 7 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

const KNOWN: readonly SliceBranchInfo[] = [
  { id: "br-unified", name: "Unified set", state: "open", baseRevision: 3, parentId: null },
  { id: "br-plumb", name: "Plumbing", state: "open", baseRevision: 5, parentId: "br-unified" },
];

async function run(body: (ctx: ScriptContext) => void, branch: SliceBranchInfo | null = KNOWN[1]!) {
  return runScript(defineScript({ kind: "layout", reads: {}, parameters: {}, run: body }), {
    slice: sliceModel(baseModel(), {}, [], [], {}, { branch, branches: KNOWN }),
    values: {},
    scriptHash: "sha256:merge-into-kit",
  });
}

describe("branches kit: branch to branch (#1339)", () => {
  it("reads parentId through the slice", async () => {
    const out = await run((ctx) => {
      ctx.report("current", branches.current(ctx));
      ctx.report("list", branches.list(ctx));
    });
    expect(out.report).toEqual([
      { label: "current", value: { ...KNOWN[1], revision: 7 } },
      { label: "list", value: KNOWN },
    ]);
  });

  it.each(["merge only selected walls", "branch merge", "merge selected elements"])("finds a selective merge for %s", query => {
    expect(searchReference(query, 3).map(hit => hit.name)).toContain("branches.mergeInto");
  });

  it("requires a bounded explicit selection and never silently changes it to a full merge", async () => {
    const target = "Unified set";
    const includeIds = ["wall-1"];
    await expect(run(ctx => branches.mergeInto(ctx, { target, includeIds, resolutions: [{ choose: "ours", elementIds: includeIds }] }))).rejects.toThrow(/includeIds/);
    const out = await run(ctx => branches.mergeInto(ctx, { target, includeIds }));
    expect(out).toMatchObject({ branchAction: { includeIds } });
    for (const invalid of [[], [""], [" "], ["wall-1", "wall-1"], undefined]) {
      const spec = { target, includeIds: invalid };
      await expect(run(ctx => branches.mergeInto(ctx, spec))).rejects.toThrow(/includeIds/);
    }
    await expect(run(ctx => branches.mergeInto(ctx, { target, includeIds, closeSource: true }))).rejects.toThrow(/closeSource/);
  });

  it("refuses unsupported merge options before a limited request can become a full merge", async () => {
    // A variable passes TypeScript's structural check, so the kit itself must check the keys.
    const scoped = { target: "Unified set", onlyIds: ["item-1"] };
    await expect(run(ctx => branches.mergeInto(ctx, scoped))).rejects.toThrow(/Unknown branches\.mergeInto option "onlyIds".*target/);
    const typo = { target: "Unified set", resolutons: [{ elementId: "item-1", choose: "ours" }] };
    await expect(run(ctx => branches.mergeInto(ctx, typo))).rejects.toThrow(/resolutons.*did you mean "resolutions"/);
    expect(() => parseScriptOutput({ kind: "branch_action", label: "Review", branchAction: { action: "merge_into", ...scoped } })).toThrow();
  });

  it("rejects unsupported proposal filters before requesting review of the whole branch", async () => {
    const scoped = { summary: "Review the selected wall", onlyIds: ["wall-1"] };
    await expect(run(ctx => branches.proposeMerge(ctx, scoped))).rejects.toThrow(
      /Unknown branches\.proposeMerge option "onlyIds".*summary/,
    );
    expect(() => parseScriptOutput({ kind: "branch_action", label: "Review", branchAction: { action: "propose_merge", ...scoped } })).toThrow();
    const valid = { summary: "Review the whole branch", onlyIds: undefined };
    expect(await run(ctx => branches.proposeMerge(ctx, valid))).toMatchObject({
      branchAction: { action: "propose_merge", summary: valid.summary },
    });
  });

  it("emits merge_into with resolutions and closeSource; it parses and checks", async () => {
    const out = await run((ctx) =>
      branches.mergeInto(ctx, { target: " Unified set ", summary: "Condensate interface", resolutions: [{ elementId: "lvl-1", field: "name", choose: "theirs" }], closeSource: true }),
    );
    expect(out).toMatchObject({
      kind: "branch_action",
      label: 'Merge the current branch into branch "Unified set": Condensate interface',
      branchAction: { action: "merge_into", target: "Unified set", summary: "Condensate interface", resolutions: [{ elementId: "lvl-1", field: "name", choose: "theirs" }], closeSource: true },
    });
    expect(parseScriptOutput(JSON.parse(JSON.stringify(out)))).toMatchObject({ kind: "branch_action", branchAction: { action: "merge_into" } });
    expect(checkScriptOutput(baseModel(), JSON.parse(JSON.stringify(out)))).toMatchObject({ kind: "branch_action", ok: true });
  });

  it("keeps one bounded explicit target group compact through script output, and older resolution schemas refuse it", async () => {
    const elementIds = Array.from({ length: 3200 }, (_, i) => `copy-${i}`);
    const resolutions = [{ choose: "ours" as const, elementIds }, { choose: "theirs" as const, elementId: "other" }];
    const out = await run(ctx => branches.mergeInto(ctx, { target: "Unified set", resolutions }));
    const json = JSON.parse(JSON.stringify(out));
    expect(parseScriptOutput(json)).toMatchObject({ branchAction: { resolutions } });
    expect(checkScriptOutput(baseModel(), json)).toMatchObject({ ok: true });
    expect(mergeResolutionsInputSchema.safeParse(resolutions).success).toBe(false);
    const group = { choose: "ours", elementIds: ["a", "b"] };
    for (const entries of [
      [group, { ...group, elementIds: ["c"] }], [group, { elementId: "b", choose: "theirs" }],
      [{ ...group, field: "name" }], [{ ...group, elementId: "c" }], [{ ...group, choose: "theirs" }],
      ...[[], ["a", "a"], [" a "], ["x".repeat(201)], Array.from({ length: 4096 }, (_, i) => `id-${i}`)]
        .map(ids => [{ ...group, elementIds: ids }, { choose: "ours", elementId: "extra" }]),
    ]) {
      await expect(run(ctx => branches.mergeInto(ctx, { target: "Unified set", resolutions: entries as never }))).rejects.toThrow();
      expect(() => parseScriptOutput({ ...json, branchAction: { ...json.branchAction, resolutions: entries } })).toThrow();
    }
  });

  it("normalizes and rejects resolutions the same way for both rebase calls", async () => {
    for (const rebase of [branches.rebase, branches.rebaseFromMain]) {
      const out = await run(ctx => rebase(ctx, {
        resolutions: [{ elementId: " lvl-1 ", field: " name ", choose: "custom", value: "Roof" }],
      }));
      expect(out).toMatchObject({
        branchAction: { resolutions: [{ elementId: "lvl-1", field: "name", choose: "custom", value: "Roof" }] },
      });
      await expect(run(ctx => rebase(ctx, {
        resolutions: [{ elementId: " ", choose: "ours" }],
      }))).rejects.toThrow("resolutions[0].elementId must not be empty");
      await expect(run(ctx => rebase(ctx, {
        resolutions: [{ elementId: "lvl-1", choose: "custom" }],
      }))).rejects.toThrow("resolutions[0].value is required");
    }
  });

  it("requires an explicit custom value even in raw branch actions", () => {
    for (const action of [{ action: "rebase" }, { action: "rebase_from_main" }, { action: "merge_into", target: "Facade" }]) {
      const parse = (fields: Record<string, unknown>) => parseScriptOutput({
        kind: "branch_action", label: "Review", branchAction: { ...action, resolutions: [{ elementId: "lvl-1", choose: "custom", ...fields }] },
      });
      expect(() => parse({})).toThrow(/explicit value/);
      expect(() => parse({ value: null })).not.toThrow();
    }
  });

  it("refuses Main as a target (any case), Main as a source and a branch into itself, before sending anything", async () => {
    await expect(run((ctx) => branches.mergeInto(ctx, { target: "MAIN" }))).rejects.toThrow(MERGE_INTO_MAIN_SCRIPT_ERROR);
    await expect(run((ctx) => branches.mergeInto(ctx, { source: "main", target: "Unified set" }))).rejects.toThrow(/Main isn't merged into a branch/);
    await expect(run((ctx) => branches.mergeInto(ctx, { source: "Plumbing", target: "Plumbing" }))).rejects.toThrow(/into itself/);
    // A raw output can't name Main either.
    expect(() => parseScriptOutput({ kind: "branch_action", label: "x", branchAction: { action: "merge_into", target: "Main" } })).toThrow(/proposeMerge/);
  });

  it("emits create with from, rebase with onto, and keeps rebaseFromMain", async () => {
    expect(await run((ctx) => branches.create(ctx, { name: "Mechanical", from: "Unified set" }), null)).toMatchObject({
      label: 'Create branch "Mechanical" from "Unified set"',
      branchAction: { action: "create", name: "Mechanical", from: "Unified set" },
    });
    expect(await run((ctx) => branches.rebase(ctx))).toMatchObject({ label: "Rebase current branch onto its parent", branchAction: { action: "rebase" } });
    expect(await run((ctx) => branches.rebase(ctx, { onto: "main", summary: "Pick up Main" }))).toMatchObject({ branchAction: { action: "rebase", onto: "main", summary: "Pick up Main" } });
    await expect(run((ctx) => branches.rebase(ctx, { onto: "sideways" as never }))).rejects.toThrow(/onto must be/);
    expect(await run((ctx) => branches.rebaseFromMain(ctx))).toMatchObject({ branchAction: { action: "rebase_from_main" } });
  });

  it("keeps reviewed choices together across rebase, its alias and merge up to 2000", async () => {
    const resolutions = Array.from({ length: 2000 }, (_, i) => ({ elementId: `item-${i}`, choose: "ours" as const }));
    for (const send of [branches.rebase, branches.rebaseFromMain, branches.mergeInto]) {
      const batch = resolutions.slice(0, 1250);
      const sample = await run((ctx) => send(ctx, { target: "Unified set", resolutions: batch }));
      expect(parseScriptOutput(sample)).toMatchObject({ branchAction: { resolutions: batch } });
      const out = await run((ctx) => send(ctx, { target: "Unified set", resolutions }));
      if (out.kind !== "branch_action") throw new Error("Expected one branch action");
      expect(parseScriptOutput(out)).toMatchObject({ branchAction: { resolutions } });
      const extra = [...resolutions, { elementId: "extra", choose: "theirs" as const }];
      await expect(run((ctx) => send(ctx, { target: "Unified set", resolutions: extra }))).rejects.toThrow(/2000/);
      expect(() => parseScriptOutput({ ...out, branchAction: { ...out.branchAction, resolutions: extra } })).toThrow();
    }
  });

  it("emits ours on a whole element (a pinned element, or any change without a conflict) unchanged", async () => {
    const out = await run((ctx) => branches.mergeInto(ctx, { source: "Facade", target: "Unified set", resolutions: [{ elementId: "wall-storefront", choose: "ours" }] }));
    expect(out).toMatchObject({ branchAction: { action: "merge_into", source: "Facade", target: "Unified set", resolutions: [{ elementId: "wall-storefront", choose: "ours" }] } });
    expect(checkScriptOutput(baseModel(), JSON.parse(JSON.stringify(out)))).toMatchObject({ kind: "branch_action", ok: true });
  });

  it("the searchable reference says a merge names target locks up front and how to proceed", () => {
    for (const query of ["merge refused locked element", "merge pinned element on target", "locked_on_target"]) {
      expect(searchReference(query, 3).map((h) => h.name)).toContain("branches.mergeInto");
    }
    const entry = searchReference("branches.mergeInto", 1)[0]!;
    expect(entry.name).toBe("branches.mergeInto");
    const text = JSON.stringify(entry);
    expect(text).toContain("locked_on_target");
    expect(text).toContain("building.unlock");
    expect(text).toContain("`ours` on the whole element also applies to an element without a conflict");
    expect(text).toContain("`unmatched`");
  });

  it("refuses mixing a merge with model edits", async () => {
    await expect(
      run((ctx) => {
        ctx.edit({ type: "create_level", levelId: "L9", name: "L9", elevationMm: 0 });
        branches.mergeInto(ctx, { target: "Unified set" });
      }),
    ).rejects.toThrow(/own script/);
  });
});

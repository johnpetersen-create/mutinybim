import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  ScriptBuildError,
  branches,
  checkScriptOutput,
  defineScript,
  kitDeclarations,
  parseScriptOutput,
  runScript,
  queryKitNamespace,
  referenceTopic,
  searchReference,
  sliceModel,
  type SliceBranchInfo,
} from "../src/index";

function baseModel(revision = 5): ModelState {
  return {
    modelId: "demo",
    revision: revision as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const KNOWN_BRANCHES: readonly SliceBranchInfo[] = [
  { id: "br-opt-a", name: "Option A", state: "open", baseRevision: 3 },
  { id: "br-opt-b", name: "Option B", state: "open", baseRevision: 5 },
];

describe("bim-script branches kit (#672)", () => {
  it("reads current branch (null on Main, metadata on a branch) and lists known branches", async () => {
    const inspect = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        ctx.report("current", branches.current(ctx));
        ctx.report("list", branches.list(ctx));
      },
    });

    const onMain = await runScript(inspect, {
      slice: sliceModel(baseModel(), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-read-main",
    });
    expect(onMain.kind).toBe("edits");
    expect(onMain.report).toEqual([
      { label: "current", value: null },
      { label: "list", value: KNOWN_BRANCHES },
    ]);

    const onBranch = await runScript(inspect, {
      slice: sliceModel(baseModel(), {}, [], [], {}, { branch: KNOWN_BRANCHES[0], branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-read-branch",
    });
    expect(onBranch.report).toEqual([
      { label: "current", value: { ...KNOWN_BRANCHES[0], revision: 5 } },
      { label: "list", value: KNOWN_BRANCHES },
    ]);
  });

  it("only checks a fork revision against a model it starts from", () => {
    const check = (modelId: string, from: string) => checkScriptOutput({ ...baseModel(2), modelId }, {
      kind: "branch_action", label: "Start review",
      branchAction: { action: "create", name: "Review", from, fromRevision: 3 },
    }).ok;
    expect(check("demo", "Main")).toBe(false);
    expect(check("demo~br-opt-a", "br-opt-a")).toBe(false);
    expect(check("demo~br-opt-a", "demo~br-opt-a")).toBe(false);
    expect(check("demo", "br-opt-a")).toBe(true);
    expect(check("demo~br-opt-a", "main")).toBe(true);
    expect(check("demo~br-opt-a", "br-opt-b")).toBe(true);
  });

  it.each([
    [{ form: "Option A" }, /Unknown branches.create option "form".*did you mean "from"/],
    [{ fromRevison: 2 }, /Unknown branches.create option "fromRevison".*did you mean "fromRevision"/],
  ] as const)("refuses a misspelled fork point instead of using the current head (%j)", async (options, error) => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.create(ctx, { name: "Canopy", ...options });
      },
    });
    await expect(runScript(script, {
      slice: sliceModel(baseModel(), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:fork-options",
    })).rejects.toThrow(error);
  });

  it("emits kind: branch_action for create, checkout, and proposeMerge and passes parse + check", async () => {
    const createScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.create(ctx, { name: "  Design Option C  ", fromRevision: 3 });
      },
    });
    const created = await runScript(createScript, {
      slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-create",
    });
    expect(created).toMatchObject({
      kind: "branch_action",
      label: 'Create branch "Design Option C" from Rev 3',
      branchAction: { action: "create", name: "Design Option C", fromRevision: 3 },
    });
    expect(parseScriptOutput(created)).toEqual(created);
    expect(checkScriptOutput(baseModel(5), created)).toMatchObject({
      kind: "branch_action",
      ok: true,
      problems: [],
    });
    // fromRevision newer than current revision fails checkScriptOutput
    expect(checkScriptOutput(baseModel(2), created)).toMatchObject({
      kind: "branch_action",
      ok: false,
      problems: [expect.stringContaining("fromRevision (3) is newer")],
    });

    const checkoutScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.checkout(ctx, { target: "Option A" });
      },
    });
    const checkedOut = await runScript(checkoutScript, {
      slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-checkout",
    });
    expect(checkedOut).toMatchObject({
      kind: "branch_action",
      label: 'Switch to branch "Option A"',
      branchAction: { action: "checkout", target: "Option A" },
    });
    expect(parseScriptOutput(checkedOut)).toEqual(checkedOut);

    const mergeScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.proposeMerge(ctx, { summary: "Coordinate Level 2 layout" });
      },
    });
    const proposed = await runScript(mergeScript, {
      slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: KNOWN_BRANCHES[0], branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-propose",
    });
    expect(proposed).toMatchObject({
      kind: "branch_action",
      label: "Propose merge: Coordinate Level 2 layout",
      branchAction: { action: "propose_merge", summary: "Coordinate Level 2 layout" },
    });
    expect(parseScriptOutput(proposed)).toEqual(proposed);

    const rebaseScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.rebaseFromMain(ctx, { summary: "Pull latest Main walls" });
      },
    });
    const rebased = await runScript(rebaseScript, {
      slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: KNOWN_BRANCHES[0], branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-rebase",
    });
    expect(rebased).toMatchObject({
      kind: "branch_action",
      label: "Rebase from Main: Pull latest Main walls",
      branchAction: { action: "rebase_from_main", summary: "Pull latest Main walls" },
    });
    expect(parseScriptOutput(rebased)).toEqual(rebased);
    expect(checkScriptOutput(baseModel(5), rebased)).toMatchObject({
      kind: "branch_action",
      ok: true,
      problems: [],
    });

    const rebaseNoSummary = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.rebaseFromMain(ctx);
      },
    });
    const rebasedDefault = await runScript(rebaseNoSummary, {
      slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: KNOWN_BRANCHES[0], branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:branch-rebase-default",
    });
    expect(rebasedDefault).toMatchObject({
      kind: "branch_action",
      label: "Rebase current branch from Main",
      branchAction: { action: "rebase_from_main" },
    });
  });

  it("emits an exact-id reopen and refuses Main, display names and composite ids", async () => {
    const reopen = (target: string) => runScript(
      defineScript({ kind: "layout", reads: {}, parameters: {}, run: ctx => branches.reopen(ctx, { target }) }),
      { slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES }), values: {}, scriptHash: "sha256:branch-reopen" },
    );
    const result = await reopen(" br-opt-a ");
    expect(parseScriptOutput(result)).toEqual({
      kind: "branch_action", label: 'Reopen branch "br-opt-a"', branchAction: { action: "reopen", target: "br-opt-a" },
    });
    for (const target of ["MAIN", "other~br-opt-a", "Option A"]) {
      await expect(reopen(target)).rejects.toThrow(/closed branch id/i);
      expect(() => parseScriptOutput({ ...result, branchAction: { action: "reopen", target } })).toThrow();
    }
    expect(searchReference("reopen branch", 3).map(h => h.name)).toContain("branches.reopen");
  });

  describe("branches.close (#1244)", () => {
    const slice = () => sliceModel(baseModel(5), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES });
    const closeScript = (spec: Parameters<typeof branches.close>[1]) =>
      defineScript({ kind: "layout", reads: {}, parameters: {}, run: (ctx) => branches.close(ctx, spec) });

    it("records a close branch action (target trimmed, optional reason) that parses and checks clean", async () => {
      const closed = await runScript(closeScript({ target: "  br-opt-a ", reason: " Carried into the unified set " }), {
        slice: slice(),
        values: {},
        scriptHash: "sha256:branch-close",
      });
      expect(closed).toEqual({
        kind: "branch_action",
        label: 'Close branch "br-opt-a": Carried into the unified set',
        branchAction: { action: "close", target: "br-opt-a", reason: "Carried into the unified set" },
      });
      expect(parseScriptOutput(closed)).toEqual(closed);
      expect(checkScriptOutput(baseModel(5), closed)).toMatchObject({ kind: "branch_action", ok: true, problems: [] });

      const noReason = await runScript(closeScript({ target: "Option B" }), { slice: slice(), values: {}, scriptHash: "sha256:branch-close-2" });
      expect(noReason).toEqual({ kind: "branch_action", label: 'Close branch "Option B"', branchAction: { action: "close", target: "Option B" } });
    });

    it("refuses to close Main and rejects bad targets and reasons", async () => {
      for (const target of ["main", " MAIN "]) {
        await expect(runScript(closeScript({ target }), { slice: slice(), values: {}, scriptHash: "sha256:close-main" })).rejects.toThrow(
          "Main can't be closed",
        );
      }
      for (const spec of [{ target: "" }, { target: "bad\nid" }, { target: "x".repeat(201) }, { target: "br-opt-a", reason: "  " }, { target: "br-opt-a", reason: "r".repeat(401) }]) {
        await expect(runScript(closeScript(spec), { slice: slice(), values: {}, scriptHash: "sha256:close-bad" })).rejects.toBeInstanceOf(ScriptBuildError);
      }
      // A raw output from another runner can't close Main either: the output schema refuses it.
      expect(() => parseScriptOutput({ kind: "branch_action", label: "x", branchAction: { action: "close", target: "Main" } })).toThrow();
      expect(() => parseScriptOutput({ kind: "branch_action", label: "x", branchAction: { action: "close", target: "br-opt-a", delete: true } })).toThrow();
    });

    it("is mutually exclusive with edits and with another branch action", async () => {
      const mixed = defineScript({
        kind: "layout",
        reads: {},
        parameters: {},
        run(ctx) {
          branches.close(ctx, { target: "br-opt-a" });
          ctx.edit({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 });
        },
      });
      await expect(runScript(mixed, { slice: slice(), values: {}, scriptHash: "sha256:close-mixed" })).rejects.toThrow(
        "Create, switch, merge or close a branch in its own script first",
      );
      const two = defineScript({
        kind: "layout",
        reads: {},
        parameters: {},
        run(ctx) {
          branches.close(ctx, { target: "br-opt-a" });
          branches.close(ctx, { target: "br-opt-b" });
        },
      });
      await expect(runScript(two, { slice: slice(), values: {}, scriptHash: "sha256:close-two" })).rejects.toThrow("at most one branch action per run");
    });
  });

  it("validates branch name, checkout target, fromRevision, and summary with ScriptBuildError", async () => {
    const slice = sliceModel(baseModel(5), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES });
    const runBad = async (fn: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void) => {
      const s = defineScript({ kind: "layout", reads: {}, parameters: {}, run: fn });
      await expect(runScript(s, { slice, values: {}, scriptHash: "sha256:bad" })).rejects.toBeInstanceOf(ScriptBuildError);
    };

    await runBad((ctx) => branches.create(ctx, { name: "   " }));
    await runBad((ctx) => branches.create(ctx, { name: "a".repeat(81) }));
    await runBad((ctx) => branches.create(ctx, { name: "bad\nname" }));
    await runBad((ctx) => branches.create(ctx, { name: "ok", fromRevision: -1 }));
    await runBad((ctx) => branches.create(ctx, { name: "ok", fromRevision: 1.5 }));
    await runBad((ctx) => branches.checkout(ctx, { target: "" }));
    await runBad((ctx) => branches.checkout(ctx, { target: "bad\tbranch" }));
    await runBad((ctx) => branches.proposeMerge(ctx, { summary: "   " }));
    await runBad((ctx) => branches.proposeMerge(ctx, { target: "   " }));
    await runBad((ctx) => branches.proposeMerge(ctx, { target: "bad\nname" }));
    await runBad((ctx) => branches.rebaseFromMain(ctx, { summary: "   " }));
    await runBad((ctx) => branches.rebaseFromMain(ctx, { summary: "bad\nline" }));
  });

  it("supports an explicit sibling destination target on branches.proposeMerge (#1436)", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.proposeMerge(ctx, { target: "  Option B  ", summary: "Sync Option A into Option B" });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(baseModel(5), {}, [], [], {}, { branch: KNOWN_BRANCHES[0], branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:propose-sibling",
    });
    expect(out).toMatchObject({
      kind: "branch_action",
      branchAction: { action: "propose_merge", target: "Option B", summary: "Sync Option A into Option B" },
    });
    expect(parseScriptOutput(out)).toEqual(out);
    expect(checkScriptOutput(baseModel(5), out)).toMatchObject({ kind: "branch_action", ok: true, problems: [] });
  });

  it("enforces mutual exclusion between branch actions and model edits, and allows at most one branch action per script", async () => {
    const slice = sliceModel(baseModel(5), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES });

    const branchThenEdit = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.create(ctx, { name: "Option C" });
        ctx.edit({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 });
      },
    });
    await expect(runScript(branchThenEdit, { slice, values: {}, scriptHash: "sha256:mix1" })).rejects.toThrow(
      "Create, switch, merge or close a branch in its own script first, then run your edit script on that branch.",
    );

    const editThenBranch = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 });
        branches.checkout(ctx, { target: "main" });
      },
    });
    await expect(runScript(editThenBranch, { slice, values: {}, scriptHash: "sha256:mix2" })).rejects.toThrow(
      "Create, switch, merge or close a branch in its own script first, then run your edit script on that branch.",
    );

    const twoBranchActions = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.create(ctx, { name: "Option C" });
        branches.checkout(ctx, { target: "main" });
      },
    });
    await expect(runScript(twoBranchActions, { slice, values: {}, scriptHash: "sha256:two" })).rejects.toThrow(
      "at most one branch action per run",
    );
  });

  it("keeps common branch actions discoverable alongside exact close requests", () => {
    expect(searchReference("branch", 8).map((hit) => hit.name)).toEqual(
      expect.arrayContaining(["branches.create", "branches.checkout", "branches.proposeMerge"]),
    );
    for (const query of ["close  branch", "how do I close a branch", "close my branch", "branch-close"]) {
      expect(searchReference(query)[0]?.name).toBe("branches.close");
    }
    expect(searchReference("close pipe branch")[0]?.name).toMatch(/^routes\./);
    for (const query of ["merge branch", "merge a branch into main", "propose branch merge", "send branch for review", "merge to main"]) {
      expect(searchReference(query)[0]?.name).toBe("branches.proposeMerge");
    }
    for (const phrase of ["close branch", "close a branch", "close hosted branch", "close a hosted branch", "branch close", "close the branch", "closing a branch", "close branches", "closing branches", "close hosted branches"]) {
      expect(searchReference(phrase.toUpperCase() + "?")[0]?.name).toBe("branches.close");
      expect(queryKitNamespace("branches", phrase)?.functions[0]?.name).toBe("branches.close");
      // A direct topic lookup still prefers the existing recipe when both are tagged.
      expect(referenceTopic(phrase)?.name).toBe(phrase === "close branch" ? "Hosted model branching" : "branches.close");
    }
  });

  it("surfaces branches kit functions and recipe in reference search and kitDeclarations", () => {
    // A namespace search lists its functions first. Ask for one more hit for the recipe.
    const functions = searchReference("branches.*").map(hit => hit.name);
    const hits = searchReference("branch", functions.length + 1).map(hit => hit.name);
    expect(hits.slice(0, functions.length).sort()).toEqual(functions.sort());
    expect(hits[functions.length]).toBe("Hosted model branching");
    expect(hits).toEqual(
      expect.arrayContaining([
        "branches.current",
        "branches.list",
        "branches.create",
        "branches.checkout",
        "branches.proposeMerge",
        "branches.rebaseFromMain",
        "branches.modelAccess",
      ]),
    );
    expect(searchReference("close branch", 3).map((h) => h.name)).toContain("branches.close");
    const dts = kitDeclarations();
    expect(dts).toContain("export const branches:");
    expect(dts).toContain("SliceBranchInfo");
    expect(dts).toContain("BranchCreateSpec");
    expect(dts).toContain("BranchRebaseFromMainSpec");
    expect(dts).toContain("BranchCloseSpec");
    expect(dts).toContain("close(ctx: ScriptContext, spec: BranchCloseSpec): void;");
    expect(dts).toContain("BranchReviewRulesSpec");
    expect(dts).toContain("setReviewRules(ctx: ScriptContext, spec: BranchReviewRulesSpec): void;");
  });

  it("requires a separate Main change to include unattended merges and pins the current setting", async () => {
    const model = { ...baseModel(), settings: { ...DEFAULT_SETTINGS, branchApprovals: "none" as const } };
    const setScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        ctx.report("before", branches.approvals(ctx));
        branches.setApprovals(ctx, { approvals: "none_including_merges" });
      },
    });
    const run = (branch: SliceBranchInfo | null) => runScript(setScript, {
      slice: sliceModel(model, {}, [], [], {}, { branch, branches: KNOWN_BRANCHES }),
      values: {},
      scriptHash: "sha256:merge-approvals",
    });
    const output = await run(null);
    expect(output).toMatchObject({
      kind: "edits",
      report: [{ label: "before", value: "none" }],
      batches: [{ commands: [{ type: "set_branch_approvals", approvals: "none_including_merges", expected: "none" }] }],
    });
    await expect(run(KNOWN_BRANCHES[0]!)).rejects.toThrow("the rule is set on Main");
    expect(kitDeclarations()).toContain('"none_including_merges"');
    expect(searchReference("yolo merge")[0]?.name).toBe("branches.setApprovals");
  });

  it("supports branches.reviewRules, branches.setReviewRules, confirm on proposeMerge, and rank 1-2 discovery (#4417)", async () => {
    const mainSlice = sliceModel(baseModel(), {}, [], [], {}, { branch: null, branches: KNOWN_BRANCHES });
    const setScript = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        ctx.report("before", branches.reviewRules(ctx));
        branches.setReviewRules(ctx, { autoSubmitBranches: ["agent/*", "Option ?"] });
      },
    });
    const setOut = await runScript(setScript, { slice: mainSlice, values: {}, scriptHash: "sha256:rev-rules" });
    expect(setOut.kind).toBe("edits");
    expect(setOut.report).toEqual([{ label: "before", value: { autoSubmitBranches: [] } }]);
    if (setOut.kind === "edits") {
      expect(setOut.batches[0]?.commands).toEqual([
        { type: "set_branch_review_rules", autoSubmitBranches: ["agent/*", "Option ?"], expected: [] },
      ]);
    }

    // Refused on a branch
    const branchSlice = sliceModel(baseModel(), {}, [], [], {}, {
      branch: { id: "br-1", name: "agent/one", state: "open", baseRevision: 1 },
      branches: KNOWN_BRANCHES,
    });
    await expect(runScript(setScript, { slice: branchSlice, values: {}, scriptHash: "sha256:rev-branch" })).rejects.toThrow(
      "the rule is set on Main",
    );

    // confirm: true on proposeMerge is preserved in branchAction output
    const confirmPropose = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        branches.proposeMerge(ctx, { summary: "Ask first", confirm: true });
      },
    });
    const proposeOut = await runScript(confirmPropose, { slice: branchSlice, values: {}, scriptHash: "sha256:confirm" });
    expect(proposeOut).toMatchObject({
      kind: "branch_action",
      branchAction: { action: "propose_merge", summary: "Ask first", confirm: true },
    });

    // Natural queries find branches.setReviewRules at rank 1-2
    for (const query of [
      "auto submit branch review",
      "automatic review submission",
      "branch review rules",
      "update review automatically",
      "submit review without confirmation",
    ]) {
      const top2 = searchReference(query, 2).map((h) => h.name);
      expect(top2).toContain("branches.setReviewRules");
    }
  });
});

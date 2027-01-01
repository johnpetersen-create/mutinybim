/**
 * @jest-environment node
 *
 * #850: `branches.approveMerge` kit validation, schema parsing, mutual exclusion
 * with model edits, and reference discoverability.
 */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import {
  MAIN_CANNOT_APPROVE_MERGE_SCRIPT_ERROR,
  branches,
  checkScriptOutput,
  defineScript,
  kitDeclarations,
  parseScriptOutput,
  runScript,
  searchReference,
  sliceModel,
} from "../src/index";

const baseModel = () => createDemoModel("approve-merge-kit-demo");

async function runBranchScript(body: Parameters<typeof defineScript>[0]["run"]) {
  const model = baseModel();
  const slice = sliceModel(model, {}, [], [], {}, {
    branch: { id: "b-1", name: "HVAC Option", state: "open", baseRevision: Number(model.revision), parentId: null },
    branches: [{ id: "b-1", name: "HVAC Option", state: "open", baseRevision: Number(model.revision), parentId: null }],
  });
  const def = defineScript({ kind: "layout", reads: {}, parameters: {}, run: body });
  return { model, output: await runScript(def, { slice, values: {}, scriptHash: "sha256:test" }) };
}

describe("branches.approveMerge kit (#850)", () => {
  it("emits a valid branch_action output with default or explicit options", async () => {
    const { model, output } = await runBranchScript((ctx) => {
      branches.approveMerge(ctx, { branch: "HVAC Option", proposalId: "00000000-0000-4000-8000-000000000001", note: "Approved for Main" });
    });
    expect(output).toEqual({
      kind: "branch_action",
      label: 'Approve and merge branch "HVAC Option": Approved for Main',
      branchAction: {
        action: "approve_merge",
        branch: "HVAC Option",
        proposalId: "00000000-0000-4000-8000-000000000001",
        note: "Approved for Main",
      },
    });
    expect(parseScriptOutput(output)).toEqual(output);
    expect(checkScriptOutput(model, output)).toMatchObject({ kind: "branch_action", ok: true, problems: [] });

    const minimal = await runBranchScript((ctx) => {
      branches.approveMerge(ctx);
    });
    expect(minimal.output).toEqual({
      kind: "branch_action",
      label: "Approve and merge current branch",
      branchAction: { action: "approve_merge" },
    });
  });

  it("refuses targeting Main, unknown options, control characters, and mixing with edits", async () => {
    await expect(runBranchScript((ctx) => {
      branches.approveMerge(ctx, { branch: "main" });
    })).rejects.toThrow(MAIN_CANNOT_APPROVE_MERGE_SCRIPT_ERROR);

    await expect(runBranchScript((ctx) => {
      branches.approveMerge(ctx, { branch: "MAIN" });
    })).rejects.toThrow(MAIN_CANNOT_APPROVE_MERGE_SCRIPT_ERROR);

    await expect(runBranchScript((ctx) => {
      branches.approveMerge(ctx, { branch: "   " });
    })).rejects.toThrow(/must not be empty/i);

    await expect(runBranchScript((ctx) => {
      branches.approveMerge(ctx, { unknownOpt: true } as unknown as Parameters<typeof branches.approveMerge>[1]);
    })).rejects.toThrow(/unknownOpt/i);

    await expect(runBranchScript((ctx) => {
      branches.approveMerge(ctx, { note: "bad\u0007note" });
    })).rejects.toThrow(/control characters/i);

    await expect(runBranchScript((ctx) => {
      branches.approveMerge(ctx, { branch: "HVAC Option" });
      ctx.edit({ type: "create_level", levelId: "lvl-x", name: "X", elevationMm: 3000 });
    })).rejects.toThrow(/in its own script/i);

    expect(() => parseScriptOutput({
      kind: "branch_action",
      label: "Bad",
      branchAction: { action: "approve_merge", branch: "main" },
    })).toThrow(/Main can't be merged into Main/);
  });

  it("shows both merge destinations when the user searches for branches.merge", () => {
    const names = searchReference("branches.merge", 5).map((hit) => hit.name);
    expect(names).toEqual(expect.arrayContaining(["branches.mergeInto", "branches.proposeMerge", "branches.approveMerge"]));
    expect(searchReference("branches.mergeInto", 1)[0]?.name).toBe("branches.mergeInto");
  });

  it("is documented in kitDeclarations and discoverable in searchReference", () => {
    const decls = kitDeclarations();
    expect(decls).toContain("export interface BranchApproveMergeSpec");
    expect(decls).toContain("approveMerge(ctx: ScriptContext, spec?: BranchApproveMergeSpec): void");

    for (const q of ["approveMerge", "branches.approveMerge", "branches.merge", "approve and merge branch", "merge branch into main"]) {
      expect(searchReference(q, 5).map(hit => hit.name)).toContain("branches.approveMerge");
    }
  });
});

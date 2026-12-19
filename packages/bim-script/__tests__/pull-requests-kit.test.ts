import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, parseScriptOutput, pullRequests, runScript, sliceModel, type ScriptPullRequest } from "../src/index";

function reviewFixture() {
  const model: ModelState = { modelId: "demo", revision: 2 as ModelState["revision"], elements: {}, settings: DEFAULT_SETTINGS, connections: [] };
  const pull: ScriptPullRequest = {
    id: "00000000-0000-4000-8000-000000000001", number: 1, version: 4, title: "Check level", body: "",
    status: "open", author: { id: "author", name: "Alex" }, createdAt: "", updatedAt: "",
    branchId: "upper", branchName: "Upper", targetId: null, targetName: "Main", branchHead: 3, mainHead: 2, baseRevision: 2,
    elementIds: ["level"], blockers: [], canComment: true, reviewers: [{ id: "reviewer", name: "Chris", state: "pending" }],
    checks: null, threads: [], events: [],
  };
  const reads = { pullRequests: pull.id };
  const input = { slice: sliceModel(model, reads, [], [], {}, { pullRequests: [pull] }), values: {}, scriptHash: "sha256:review" };
  return { pull, reads, input };
}

test.each([
  { kind: "revision" as const, id: "99", expected: "3" },
  { kind: "element" as const, id: "level", expected: "level" },
])("previews the same $kind anchor ID the discussion saves", async ({ kind, id, expected }) => {
  const { reads, input } = reviewFixture();
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { pullRequests.finding(ctx, { anchor: { kind, id, revision: 3 }, body: "Check the level." }); },
  });
  const output = await runScript(script, input);
  expect(parseScriptOutput(output)).toMatchObject({ branchAction: { anchor: { kind, id: expected, revision: 3 } } });
});

test("model pull request scripts can request review without choosing recipients, author or decision", async () => {
  const { pull, reads, input } = reviewFixture();
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { pullRequests.requestReview(ctx, { body: "Review the upper level." }); },
  });
  const output = await runScript(script, input);
  const action = { action: "pull_comment", purpose: "request_review", body: "Review the upper level.", id: pull.id, version: pull.version };
  expect(parseScriptOutput(output)).toMatchObject({ kind: "branch_action", branchAction: action });
  for (const fields of [{ recipients: [] }, { author: pull.author }, { agent: pull.author }, { decision: "approved" }, { purpose: "merge" }]) {
    expect(() => parseScriptOutput({ ...output, branchAction: { ...action, ...fields } })).toThrow();
  }
});

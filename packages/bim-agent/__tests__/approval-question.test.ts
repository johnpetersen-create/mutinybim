/**
 * @jest-environment node
 *
 * The question a person reads before an agent's edit lands says what the
 * apply really does (the tool's consequences, from the staged steps and the
 * model diff), not only the agent's summary.
 */
import type { ApprovalProposal } from "@permitzip/bim-mcp";
import { applyConsequences } from "@permitzip/bim-script";
import { DEFAULT_SETTINGS, type BimElement } from "@permitzip/bim-kernel";
import { approvalQuestion, type ApplyReview, type ApprovalTrail } from "../src/approval";
import { AGENT_RUN_META_KEY, agentRunOf, type AgentRun } from "../src/provenance";

function element(id: string, kind: string, fields: Record<string, unknown>): BimElement {
  return { id, kind, version: 1, authoredRev: {}, ...fields } as unknown as BimElement;
}

describe("approvalQuestion", () => {
  it("lists the consequences by family, deletes and exports first, with before → after values", () => {
    const before = {
      settings: DEFAULT_SETTINGS,
      elements: {
        "wall-a": element("wall-a", "wall", { start: { x: 0, y: 0 }, end: { x: 6096, y: 0 } }),
        "wall-b": element("wall-b", "wall", { start: { x: 0, y: 3048 }, end: { x: 6096, y: 3048 } }),
      },
    };
    const after = {
      settings: DEFAULT_SETTINGS,
      elements: { "wall-a": element("wall-a", "wall", { version: 2, start: { x: 0, y: 610 }, end: { x: 6096, y: 610 } }) },
    };
    const consequences = applyConsequences({
      before, after, operations: ["move_elements", "delete_elements"],
      exports: [{ target: "ifc", label: "Coordination model" }],
    });
    const proposal: ApprovalProposal = {
      tool: "bim_apply_output", projectId: "p", modelId: "m",
      summary: "land \"Tidy up\" (the agent's description) in model m as one undo step: 0 new, 1 changed, 1 deleted, then export 1 file(s)",
      tier: "ask_every_time", reasons: ["It deletes 1 element."],
      exportDetails: ["Export \"Coordination model\" as ifc (whole model)."],
      consequences,
    };
    const review: ApplyReview = { proposal, script: null, agentRun: null, extra: {} };
    expect(approvalQuestion(review).split("\n")).toEqual([
      "The agent wants to apply to m: land \"Tidy up\" (the agent's description) in model m as one undo step: 0 new, 1 changed, 1 deleted, then export 1 file(s)",
      "  - What it does (read from the staged steps, not the agent's description):",
      "  - DELETES 1 element (delete_elements)",
      "    - wall wall-b",
      "  - EXPORTS 1 file after saving",
      "    - Export \"Coordination model\" as ifc (whole model).",
      "  - Moves, reshapes or resizes: 1 element (move_elements)",
      "    - wall wall-a moved 24.016\" in y",
      "  - It deletes 1 element.",
      "Apply it?",
    ]);
  });

  it("keeps the export lines when a proposal carries no consequences", () => {
    const proposal: ApprovalProposal = {
      tool: "bim_apply_output", projectId: "p", summary: "save a part", tier: "ask_every_time",
      exportDetails: ["Export \"Part\" as glb (1 named element(s))."],
    };
    expect(approvalQuestion({ proposal, script: null, agentRun: null, extra: {} })).toBe(
      "The agent wants to apply to p: save a part\n  - Export \"Part\" as glb (1 named element(s)).\nApply it?",
    );
  });

  it("shows 'How the AI got here' under the proposal lines with script, checks/previews, reads, and AI details", () => {
    const proposal: ApprovalProposal = {
      tool: "bim_apply_output", projectId: "p", modelId: "m1",
      summary: "land \"Add doors\" in model m1 as one undo step: 2 new",
      tier: "ask_every_time",
      reasons: ["Adds 2 elements."],
      outputEvidence: { baseRevision: 3, previewHash: "sha256:" + "a".repeat(64), outputHash: "sha256:" + "b".repeat(64) },
    };
    const trail: ApprovalTrail = {
      script: {
        source: "export default defineScript({\n  kind: \"layout\",\n  reads: { levels: true, kinds: [\"wall\", \"door\"] },\n  run(ctx) {}\n});\n",
        digest: "sha384:" + "1".repeat(96),
        outputHash: "sha256:" + "b".repeat(64),
        declaredReads: ["levels", "wall", "door"],
      },
      checks: { total: 3, failed: 1, reasons: ["wrong_kind"] },
      previews: { total: 2, lastStatus: "previewed", lastFindings: 0, outputHash: "sha256:" + "b".repeat(64) },
      read: { queriedCount: 14, queriedLevels: ["Level 2"], lookups: ["search: door"], declaredReads: ["levels", "wall", "door"] },
    };
    const verifiedRun: AgentRun = {
      runId: "r-1", agentName: "mutiny agent", endpointId: "corp", llmModel: "claude-sonnet",
      upstreamId: "claude-sonnet", aiVendor: "anthropic", profile: null, calls: 5,
      tokens: { input: 2400, output: 600, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 3000 },
      cost: { usd: null, source: "unknown", unpricedCalls: 5 }, verified: true,
    };
    const text = approvalQuestion({ proposal, script: { source: trail.script!.source! }, agentRun: verifiedRun, trail, extra: {} });
    const reasonAt = text.indexOf("Adds 2 elements.");
    const howAt = text.indexOf("How the AI got here:");
    expect(howAt).toBeGreaterThan(reasonAt);
    expect(text).toContain("Script (script sha384:1111111111111111…, preview sha256:bbbbbbbbbbbbbbbb…):");
    expect(text).toContain("export default defineScript({");
    expect(text).toContain("Checks and previews: 3 scripts checked, 1 failed (wrong_kind); 2 previews, the last one has 0 findings.");
    expect(text).toContain("Read: Queried 14 elements on Level 2; looked up search: door; the script reads levels, wall, door.");
    expect(text).toContain("AI: anthropic / claude-sonnet, 5 calls, 3000 tokens (2400 in, 600 out), unpriced");
    expect(text).not.toContain("reported by the assistant, not checked");
    expect(text.endsWith("\nApply it?")).toBe(true);
  });

  it("labels outside/untrusted assistant metadata as 'reported by the assistant, not checked'", () => {
    const proposal: ApprovalProposal = {
      tool: "bim_apply_output", projectId: "p", modelId: "m1",
      summary: "land \"Edit\" in model m1", tier: "ask_every_time",
    };
    const claimed: AgentRun = {
      runId: "ext-1", agentName: "External Assistant", endpointId: "ext", llmModel: "gpt-4.1",
      upstreamId: "gpt-4.1", aiVendor: "openai", profile: null, calls: 2,
      tokens: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 600 },
      cost: { usd: 0.0125, source: "price-table", unpricedCalls: 0 }, verified: true,
    };
    const untrusted = agentRunOf({ _meta: { [AGENT_RUN_META_KEY]: claimed } }, { trusted: false });
    expect(untrusted?.verified).toBe(false);
    const text = approvalQuestion({ proposal, script: null, agentRun: untrusted, extra: {} });
    expect(text).toContain("AI: openai / gpt-4.1, 2 calls, 600 tokens (500 in, 100 out), $0.0125 (reported by the assistant, not checked)");
  });
});

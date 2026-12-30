/**
 * @jest-environment node
 *
 * The hosted approval page shows "How the AI got here" under the proposal and
 * consequences card: folded script with digest matching preview, server-observed
 * checks/previews and reads, and AI details clearly labelled when reported by an
 * outside assistant rather than checked by MutinyBIM.
 */
import { applyConsequences, consequenceLines, CONSEQUENCES_HEADING } from "@permitzip/bim-script";
import { DEFAULT_SETTINGS, type BimElement } from "@permitzip/bim-kernel";
import { AGENT_RUN_META_KEY, type AgentRun } from "@permitzip/bim-agent/provenance";
import { approvalPage } from "../src/pages";
import { approvalPlanEvidence } from "../src/approval-plan";
import { approvalProvenance, SessionProvenanceTracker, withApprovalProvenance, type ApprovalProvenance } from "../src/approval-provenance";
import { approvalWork } from "../src/approval-work";
import { needsReviewAccess, type PendingApproval } from "../src/assistant-approvals";
import type { WebConfig } from "../src/config";
import type { UserRow } from "../src/db";

const config = { port: 0, host: "127.0.0.1", origin: "http://127.0.0.1", dataDir: "", modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false } as unknown as WebConfig;
const user = { id: "u1", email: "sam@example.com", display_name: "Sam Example", password_hash: "x", color_scheme: "system" } as unknown as UserRow;
const element = (id: string, fields: Record<string, unknown>) => ({ id, kind: "wall", version: 1, authoredRev: {}, ...fields }) as unknown as BimElement;

function item(details: readonly string[], landing: unknown, modelId = "m1"): PendingApproval {
  return {
    id: "approval-prov-1", userId: "u1", clientName: "Outside Assistant", modelId, modelName: "Example model",
    summary: "land \"Add walls\" (the agent's description) in model m1 as one undo step: 1 new",
    details, createdAt: 0, kind: "retry", key: "k", state: "waiting", outcome: null, landing,
  };
}

const SCRIPT_WITH_SECRET = `import { defineScript, building, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "door"] },
  parameters: {},
  run(ctx) {
    // key sk-${"z".repeat(24)} from /Users/alice/plan.ifc
    building.level(ctx, { name: "Level 2", elevation: units.m(3.5) });
  },
});
`;

describe("SessionProvenanceTracker", () => {
  it("observes checks, previews, reads and scripts server-side, redacts secrets, and marks client AgentRun unverified", async () => {
    const tracker = new SessionProvenanceTracker();
    await tracker.observe("bim_script_reference", { search: "level" }, { content: [{ type: "text", text: JSON.stringify({ status: "ok" }) }] });
    await tracker.observe("bim_query_elements", { model_id: "m1", level: "Level 2" }, {
      content: [{ type: "text", text: JSON.stringify({ rows: [{ id: "w-1", level: "Level 2" }, { id: "d-1", level: "Level 2" }] }) }],
    });
    await tracker.observe("bim_check_output", { script: { source: "bad" } }, {
      content: [{ type: "text", text: JSON.stringify({ status: "has_issues", findings: [{ code: "wrong_kind", message: "Wrong kind" }] }) }],
    });
    await tracker.observe("bim_check_output", { script: { source: SCRIPT_WITH_SECRET } }, {
      content: [{ type: "text", text: JSON.stringify({ status: "ok", script_id: "s-1", findings: [] }) }],
    });
    const outputHash = "sha256:" + "a".repeat(64);
    await tracker.observe("bim_run_script", { model_id: "m1", script: { id: "s-1" } }, {
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "previewed",
          findings: [],
          apply_with: { tool: "bim_apply_output", args: { model_id: "m1", output_hash: outputHash, base_revision: 4 } },
        }),
      }],
    });

    // Outside assistant claims verified: true in _meta; server MUST read it with trusted: false -> verified: false.
    const claimed: AgentRun = {
      runId: "ext-9", agentName: "Outside Assistant", endpointId: "ext", llmModel: "gpt-4.1",
      upstreamId: "gpt-4.1", aiVendor: "openai", profile: null, calls: 4,
      tokens: { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1500 },
      cost: { usd: null, source: "unknown", unpricedCalls: 4 }, verified: true,
    };
    const snap = tracker.snapshot(outputHash, { _meta: { [AGENT_RUN_META_KEY]: claimed } }, "m1");
    expect(snap).toBeDefined();
    expect(snap!.agentRun?.verified).toBe(false);
    expect(snap!.trail.checks).toEqual({ total: 2, failed: 1, reasons: ["wrong_kind"] });
    expect(snap!.trail.previews).toEqual({ total: 1, lastStatus: "previewed", lastFindings: 0, outputHash });
    expect(snap!.trail.read.queriedCount).toBe(2);
    expect(snap!.trail.read.queriedLevels).toEqual(["Level 2"]);
    expect(snap!.trail.read.lookups).toEqual(["search: level"]);
    expect(snap!.trail.read.declaredReads).toEqual(["levels", "wall", "door"]);
    expect(snap!.trail.script?.digest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(snap!.trail.script?.source).toContain("[redacted]");
    expect(snap!.trail.script?.source).toContain("[path]");
    expect(snap!.trail.script?.source).not.toContain("zzzzzz");
    expect(snap!.trail.script?.source).not.toContain("alice");
  });

  it("counts hosted folder previews separately from read-only listings", async () => {
    const tracker = new SessionProvenanceTracker();
    const answer = (body: object) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
    const target = { model_id: "m1", branch: "main", script: { key: "host.upload-folders", version: "1" } };
    await tracker.observe("bim_check_output", target, answer({ ok: true, findings: [] }));
    await tracker.observe("bim_run_script", target, answer({ files: [], folders: [], nothing_changed: true }));
    await tracker.observe("bim_run_script", target, answer({
      status: "preview", nothing_changed: true, apply_with: { tool: "bim_apply_output", args: { ...target, output_hash: "folder" } },
    }));
    const evidence = tracker.snapshot("folder", {}, "m1");
    expect(evidence?.trail.checks).toMatchObject({ total: 1, failed: 0 });
    expect(evidence?.trail.previews).toMatchObject({ total: 1, lastStatus: "preview", outputHash: "folder" });
    expect(evidence?.trail.script).toBeUndefined();
    expect(tracker.snapshot("folder", {}, "other")).toBeUndefined();
  });

  it("keeps the exact preview evidence apart across models and account-only approvals", async () => {
    const tracker = new SessionProvenanceTracker();
    const answer = (body: object) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
    const preview = async (model: string, hash: string, count: number) => tracker.observe("bim_run_script",
      { model_id: model, script: { source: "export default {}" } },
      answer({ status: "previewed", findings: Array(count).fill({}), apply_with: { args: { model_id: model, output_hash: hash } } }));
    await tracker.observe("bim_query_elements", { model_id: "a", ids: ["read", "missing"] },
      answer({ rows: [{ id: "read", level: "Private floor" }] }));
    await preview("a", "first", 3);
    await preview("a", "second", 0);
    await preview("b", "third", 1);
    const first = tracker.snapshot("first", {}, "a");
    expect(first?.trail.previews).toMatchObject({ total: 1, lastFindings: 3 });
    expect(first?.trail.read).toMatchObject({ queriedCount: 1, queriedLevels: ["Private floor"] });
    expect(tracker.snapshot("third", {}, "b")?.trail.read.queriedLevels).toEqual([]);
    expect(tracker.snapshot("first", {}, "b")).toBeUndefined();
    expect(tracker.snapshot(undefined, {}, "")).toBeUndefined();
  });

  it("attaches cleanly onto script-plan/v1 without breaking plan evidence or work tracking", () => {
    const prov: ApprovalProvenance = {
      format: "script-provenance/v1",
      trail: {
        checks: { total: 1, failed: 0, reasons: [] },
        previews: { total: 1, lastStatus: "previewed", lastFindings: 0, outputHash: "sha256:" + "c".repeat(64) },
        read: { queriedCount: 3, queriedLevels: ["Level 1"], lookups: [], declaredReads: ["levels"] },
      },
      agentRun: null,
    };
    const planLanding = {
      format: "script-plan/v1" as const,
      baseRevision: 2,
      recipientGrant: "grant-1",
      work: "work-hash-1",
      plan: { omitted: 0, panels: [{ level: "Level 1", before: "", after: "M10.00 10.00L20.00 20.00", unchanged: "" }] },
    };
    const combined = withApprovalProvenance(planLanding, prov);
    expect(approvalPlanEvidence(combined)).toBeDefined();
    expect(approvalWork(combined)).toMatchObject({ work: "work-hash-1", baseRevision: 2 });
    expect(approvalProvenance(combined)).toEqual(prov);
  });
});

describe("ApprovalProvenanceCard on approvalPage", () => {
  it("renders 'How the AI got here' after consequences with theme tokens only and untrusted AI badge", () => {
    const consequences = applyConsequences({
      before: { settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" }, elements: { a: element("a", { start: { x: 0, y: 0 } }) } },
      after: { settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" }, elements: { a: element("a", { version: 2, start: { x: 0, y: 610 } }) } },
      operations: ["move_elements"],
      exports: [],
    });
    const prov: ApprovalProvenance = {
      format: "script-provenance/v1",
      trail: {
        script: {
          source: "export default defineScript({ kind: \"layout\", reads: { levels: true }, run(ctx) {} });",
          digest: "sha384:" + "2".repeat(96),
          outputHash: "sha256:" + "d".repeat(64),
          declaredReads: ["levels"],
        },
        checks: { total: 2, failed: 1, reasons: ["wrong_kind"] },
        previews: { total: 1, lastStatus: "previewed", lastFindings: 0, outputHash: "sha256:" + "d".repeat(64) },
        read: { queriedCount: 5, queriedLevels: ["Level 2"], lookups: ["search: wall"], declaredReads: ["levels"] },
      },
      agentRun: {
        runId: "ext-1", agentName: "Outside Assistant", endpointId: "ext", llmModel: "claude-sonnet",
        upstreamId: "claude-sonnet", aiVendor: "anthropic", profile: null, calls: 3,
        tokens: { input: 900, output: 150, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1050 },
        cost: { usd: null, source: "unknown", unpricedCalls: 3 }, verified: false,
      },
    };
    const html = approvalPage(config, user, item([CONSEQUENCES_HEADING, ...consequenceLines(consequences)], prov));
    const consequencesAt = html.indexOf('data-testid="approval-consequences"');
    const provAt = html.indexOf('data-testid="approval-provenance"');
    expect(consequencesAt).toBeGreaterThan(-1);
    expect(provAt).toBeGreaterThan(consequencesAt);

    const card = html.slice(provAt, html.indexOf("All approvals"));
    expect(card).toContain("How the AI got here");
    expect(card).toContain("Show script source");
    expect(card).toContain("Matches preview");
    expect(card).toContain("The digest covers the original script.");
    expect(card).toContain("sha384:2222222222222222…");
    expect(card).toContain("2 scripts checked, 1 failed (wrong_kind); 1 preview, the last one has 0 findings.");
    expect(card).toContain("Queried 5 elements on Level 2; looked up search: wall; the script reads levels.");
    expect(card).toContain("Reported by the assistant, not checked");
    expect(card).toContain("Unpriced");
    // Only theme tokens: no inline styles or raw hex colours.
    expect(card).not.toMatch(/#[0-9a-fA-F]{3,8}\b|style="/);
  });

  it("enforces review access control on model approvals carrying provenance, while sparing library saves", () => {
    const prov: ApprovalProvenance = {
      format: "script-provenance/v1",
      trail: {
        checks: { total: 1, failed: 0, reasons: [] },
        previews: { total: 1, lastStatus: "previewed", lastFindings: 0, outputHash: null },
        read: { queriedCount: 0, queriedLevels: [], lookups: [], declaredReads: [] },
      },
      agentRun: null,
    };
    expect(needsReviewAccess(item([], prov, "m1"))).toBe(true);
    expect(needsReviewAccess(item([], prov, ""))).toBe(false);
    expect(needsReviewAccess(item([], null, "m1"))).toBe(false);
  });
});

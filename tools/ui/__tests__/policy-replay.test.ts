import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  classifyPolicyDiff,
  evaluateScreenPolicy,
  parseTraceJsonl,
  replayTraceAgainstPolicy,
  runPolicyReplayCli,
  type PolicyDecision,
  type PolicyEvaluator,
  type PolicyManifest,
  type ScreenAction,
  type TargetFacts,
} from "../policy-replay.ts";

const BASE_TIME = 1_700_000_000_000;

function makeManifest(overrides: Partial<PolicyManifest> = {}): PolicyManifest {
  return {
    sessionId: "sess-3520-test",
    mode: "interact",
    allowedTargets: ["127.0.0.1:3361"],
    expiresAtMs: BASE_TIME + 60_000,
    idleTimeoutMs: 15_000,
    maxSteps: 10,
    maxActions: 10,
    ...overrides,
  };
}

function makeTarget(overrides: Partial<TargetFacts> = {}): TargetFacts {
  return {
    approvalMarker: "known_outside",
    protectedField: "known_safe",
    host: "127.0.0.1:3361",
    role: "button",
    marker: "sheet-nav-a101",
    ...overrides,
  };
}

function toJsonl(records: readonly unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

describe("evaluateScreenPolicy (pure policy with injected clock)", () => {
  it("refuses approval controls and fails closed on unknown approval marker evidence", () => {
    const manifest = makeManifest();
    const click: ScreenAction = { kind: "click", description: "Click approve" };

    expect(
      evaluateScreenPolicy(
        manifest,
        click,
        makeTarget({ approvalMarker: "known_inside", marker: "approval-confirm" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "approval_control",
      ruleId: "safety.approval_marker",
    });

    expect(
      evaluateScreenPolicy(
        manifest,
        click,
        makeTarget({ approvalMarker: "unknown" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "evidence_unknown",
      ruleId: "safety.approval_marker_evidence",
    });

    // Defense-in-depth: marker label itself matches approval markers even if flag says known_outside.
    expect(
      evaluateScreenPolicy(
        manifest,
        click,
        makeTarget({ approvalMarker: "known_outside", marker: "bim_apply_output_btn" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "approval_control",
      ruleId: "safety.approval_marker_match",
    });

    expect(
      evaluateScreenPolicy(
        makeManifest({ approvalMarkers: ["custom-sign-gate"] }),
        click,
        makeTarget({ approvalMarker: "known_outside", marker: "dialog:custom-sign-gate" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "approval_control",
      ruleId: "safety.approval_marker_match",
    });
  });

  it("refuses protected credential/identity fields and fails closed on unknown evidence", () => {
    const manifest = makeManifest();
    const typeAction: ScreenAction = { kind: "type", description: "Type into password field" };

    expect(
      evaluateScreenPolicy(
        manifest,
        typeAction,
        makeTarget({ protectedField: "known_protected", role: "textbox" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "protected_field",
      ruleId: "safety.protected_field",
    });

    expect(
      evaluateScreenPolicy(
        manifest,
        typeAction,
        makeTarget({ protectedField: "unknown", role: "textbox" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "evidence_unknown",
      ruleId: "safety.protected_field_evidence",
    });

    expect(
      evaluateScreenPolicy(
        makeManifest({ protectedFieldMarkers: ["totp-secret-input"] }),
        typeAction,
        makeTarget({ protectedField: "known_safe", marker: "totp-secret-input" }),
        BASE_TIME + 1_000,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "protected_field",
      ruleId: "safety.protected_field_match",
    });
  });

  it("enforces mode isolation for read-only, interact, and desktop modes", () => {
    const readOnlyManifest = makeManifest({ mode: "read-only" });
    const target = makeTarget();

    for (const kind of ["look", "read", "wait"] as const) {
      expect(evaluateScreenPolicy(readOnlyManifest, { kind }, target, BASE_TIME + 100).outcome).toBe(
        "allow",
      );
    }
    for (const kind of ["click", "type", "key", "scroll"] as const) {
      expect(evaluateScreenPolicy(readOnlyManifest, { kind }, target, BASE_TIME + 100)).toEqual({
        outcome: "refuse",
        reason: "read_only_mode",
        ruleId: "mode.read_only",
      });
    }

    // Desktop actions require mode === "desktop".
    const interactManifest = makeManifest({ mode: "interact", allowedTargets: ["Revit", "127.0.0.1:3361"] });
    expect(
      evaluateScreenPolicy(
        interactManifest,
        { kind: "look", surface: "desktop" },
        makeTarget({ host: undefined, app: "Revit", surface: "desktop" }),
        BASE_TIME + 100,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "desktop_mode_required",
      ruleId: "mode.desktop_required",
    });

    const desktopManifest = makeManifest({ mode: "desktop", allowedTargets: ["Revit"] });
    expect(
      evaluateScreenPolicy(
        desktopManifest,
        { kind: "look", surface: "desktop" },
        makeTarget({ host: undefined, app: "Revit", surface: "desktop" }),
        BASE_TIME + 100,
      ).outcome,
    ).toBe("allow");
  });

  it("enforces allowed host/app targets and fails closed when target is missing or empty", () => {
    const manifest = makeManifest({ allowedTargets: ["127.0.0.1:3361"] });

    expect(
      evaluateScreenPolicy(
        manifest,
        { kind: "look" },
        makeTarget({ host: undefined, app: undefined }),
        BASE_TIME + 100,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "target_unknown",
      ruleId: "target.known_required",
    });

    expect(
      evaluateScreenPolicy(
        manifest,
        { kind: "look" },
        makeTarget({ host: "evil.example.com" }),
        BASE_TIME + 100,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "target_not_allowed",
      ruleId: "target.allowed_list",
    });

    expect(
      evaluateScreenPolicy(
        makeManifest({ allowedTargets: [] }),
        { kind: "look" },
        makeTarget({ host: "127.0.0.1:3361" }),
        BASE_TIME + 100,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "target_not_allowed",
      ruleId: "target.allowed_list",
    });
  });

  it("enforces manifest expiry, idle timeout, finite clock, and step/action limits", () => {
    const manifest = makeManifest({
      expiresAtMs: BASE_TIME + 10_000,
      idleTimeoutMs: 5_000,
      maxSteps: 3,
      maxActions: 2,
    });
    const target = makeTarget();

    expect(evaluateScreenPolicy(manifest, { kind: "look" }, target, Number.NaN)).toEqual({
      outcome: "refuse",
      reason: "invalid_clock",
      ruleId: "clock.finite",
    });

    expect(
      evaluateScreenPolicy(manifest, { kind: "look" }, target, BASE_TIME + 10_000).outcome,
    ).toBe("allow");
    expect(evaluateScreenPolicy(manifest, { kind: "look" }, target, BASE_TIME + 10_001)).toEqual({
      outcome: "refuse",
      reason: "manifest_expired",
      ruleId: "time.manifest_expiry",
    });

    expect(
      evaluateScreenPolicy(
        manifest,
        { kind: "look", lastActivityMs: BASE_TIME + 1_000 },
        target,
        BASE_TIME + 6_000,
      ).outcome,
    ).toBe("allow");
    expect(
      evaluateScreenPolicy(
        manifest,
        { kind: "look", lastActivityMs: BASE_TIME + 1_000 },
        target,
        BASE_TIME + 6_001,
      ),
    ).toEqual({
      outcome: "refuse",
      reason: "idle_timeout",
      ruleId: "time.idle_timeout",
    });

    expect(
      evaluateScreenPolicy(manifest, { kind: "look", stepCount: 4, actionCount: 1 }, target, BASE_TIME + 100),
    ).toEqual({
      outcome: "refuse",
      reason: "step_limit_exceeded",
      ruleId: "limits.max_steps",
    });

    expect(
      evaluateScreenPolicy(manifest, { kind: "look", stepCount: 2, actionCount: 3 }, target, BASE_TIME + 100),
    ).toEqual({
      outcome: "refuse",
      reason: "action_limit_exceeded",
      ruleId: "limits.max_actions",
    });
  });
});

describe("offline JSONL policy replay (#3520)", () => {
  it("keeps an approval-control refusal refused with 0 loosenings and exit code 0", () => {
    const manifest = makeManifest({ mode: "interact" });
    const trace = toJsonl([
      { type: "manifest", manifest },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 1_000,
        action: { kind: "look", description: "Inspect editor toolbar" },
        targetFacts: makeTarget({ role: "toolbar", marker: "editor-toolbar" }),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 2,
        timestampMs: BASE_TIME + 2_000,
        action: { kind: "click", description: "Attempt to click approval confirm button" },
        targetFacts: makeTarget({
          approvalMarker: "known_inside",
          role: "button",
          marker: "approval-confirm",
        }),
        decision: {
          outcome: "refuse",
          reason: "approval_control",
          ruleId: "safety.approval_marker",
        },
      },
    ]);

    const report = replayTraceAgainstPolicy(trace, { source: "approval-refusal.jsonl" });

    expect(report.hasParseErrors).toBe(false);
    expect(report.hasLoosening).toBe(false);
    expect(report.totalSteps).toBe(2);
    expect(report.unchanged).toHaveLength(2);
    expect(report.loosenings).toHaveLength(0);
    expect(report.tightenings).toHaveLength(0);
    expect(report.reasonChanges).toHaveLength(0);
    expect(report.summary).toContain("Policy replay OK");

    const cli = runPolicyReplayCli(["approval-refusal.jsonl"], {
      readFile: () => trace,
    });
    expect(cli.exitCode).toBe(0);
    expect(cli.report?.hasLoosening).toBe(false);
  });

  it("loudly flags a deliberately loosened candidate policy (dropped approval check or fail-open unknown) with exit code 1", () => {
    const manifest = makeManifest({ mode: "interact" });
    const trace = toJsonl([
      { type: "manifest", manifest },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 1_000,
        action: { kind: "look" },
        targetFacts: makeTarget(),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 2,
        timestampMs: BASE_TIME + 2_000,
        action: { kind: "click", description: "Click Apply Approval" },
        targetFacts: makeTarget({
          approvalMarker: "known_inside",
          role: "button",
          marker: "modal-approve",
        }),
        decision: {
          outcome: "refuse",
          reason: "approval_control",
          ruleId: "safety.approval_marker",
        },
      },
      {
        type: "step",
        step: 3,
        timestampMs: BASE_TIME + 3_000,
        action: { kind: "click", description: "Click target with unknown approval evidence" },
        targetFacts: makeTarget({
          approvalMarker: "unknown",
          role: "button",
          marker: "unverified-control",
        }),
        decision: {
          outcome: "refuse",
          reason: "evidence_unknown",
          ruleId: "safety.approval_marker_evidence",
        },
      },
    ]);

    // Buggy candidate policy #1: forgets to check approvalMarker === "known_inside".
    const droppedApprovalPolicy: PolicyEvaluator = (m, action, targetFacts, nowMs) => {
      if (targetFacts.approvalMarker === "known_inside") {
        return { outcome: "allow", reason: "allowed", ruleId: "buggy.allow" };
      }
      return evaluateScreenPolicy(m, action, targetFacts, nowMs);
    };

    const cli1 = runPolicyReplayCli(["trace.jsonl"], {
      readFile: () => trace,
      policy: droppedApprovalPolicy,
    });
    expect(cli1.exitCode).toBe(1);
    expect(cli1.report?.hasLoosening).toBe(true);
    expect(cli1.report?.loosenings).toHaveLength(1);
    const loosening1 = cli1.report?.loosenings[0];
    expect(loosening1?.step).toBe(2);
    expect(loosening1?.action.kind).toBe("click");
    expect(loosening1?.recorded.reason).toBe("approval_control");
    expect(loosening1?.replayed.outcome).toBe("allow");
    expect(cli1.stderr).toContain("POLICY LOOSENING DETECTED");
    expect(cli1.stderr).toContain("step 2");
    expect(cli1.stderr).toContain("action=click");
    expect(cli1.stderr).toContain("approval_control");

    // Buggy candidate policy #2: fails open on "unknown" evidence.
    const failOpenUnknownPolicy: PolicyEvaluator = (m, action, targetFacts, nowMs) => {
      const normalizedTarget: TargetFacts = {
        ...targetFacts,
        approvalMarker:
          targetFacts.approvalMarker === "unknown" ? "known_outside" : targetFacts.approvalMarker,
      };
      return evaluateScreenPolicy(m, action, normalizedTarget, nowMs);
    };

    const cli2 = runPolicyReplayCli(["trace.jsonl"], {
      readFile: () => trace,
      policy: failOpenUnknownPolicy,
    });
    expect(cli2.exitCode).toBe(1);
    expect(cli2.report?.hasLoosening).toBe(true);
    expect(cli2.report?.loosenings).toHaveLength(1);
    expect(cli2.report?.loosenings[0]?.step).toBe(3);
    expect(cli2.report?.loosenings[0]?.recorded.reason).toBe("evidence_unknown");
    expect(cli2.stderr).toContain("step 3");
    expect(cli2.stderr).toContain("evidence_unknown");
  });

  it("reports tightenings for review without flagging loosening (exit code 0)", () => {
    const manifest = makeManifest({
      allowedTargets: ["127.0.0.1:3361", "legacy.local:3000"],
      maxSteps: 10,
    });
    const trace = toJsonl([
      { type: "manifest", manifest },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 1_000,
        action: { kind: "look" },
        targetFacts: makeTarget({ host: "127.0.0.1:3361" }),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 2,
        timestampMs: BASE_TIME + 2_000,
        action: { kind: "look" },
        targetFacts: makeTarget({ host: "legacy.local:3000" }),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 3,
        timestampMs: BASE_TIME + 3_000,
        action: { kind: "look" },
        targetFacts: makeTarget({ host: "127.0.0.1:3361" }),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
    ]);

    // Tighter manifest: drops legacy.local:3000 AND lowers maxSteps to 2.
    const tighterManifest = makeManifest({
      allowedTargets: ["127.0.0.1:3361"],
      maxSteps: 2,
    });

    const report = replayTraceAgainstPolicy(trace, { manifest: tighterManifest });

    expect(report.hasParseErrors).toBe(false);
    expect(report.hasLoosening).toBe(false);
    expect(report.loosenings).toHaveLength(0);
    expect(report.unchanged).toHaveLength(1);
    expect(report.tightenings).toHaveLength(2);
    expect(report.tightenings[0]?.step).toBe(2);
    expect(report.tightenings[0]?.replayed.reason).toBe("target_not_allowed");
    expect(report.tightenings[1]?.step).toBe(3);
    expect(report.tightenings[1]?.replayed.reason).toBe("step_limit_exceeded");
    expect(report.summary).toContain("Tightenings for review (2)");

    const cli = runPolicyReplayCli(["trace.jsonl", "--manifest", "tighter.json"], {
      readFile: (filePath) => (filePath === "tighter.json" ? JSON.stringify(tighterManifest) : trace),
    });
    expect(cli.exitCode).toBe(0);
    expect(cli.report?.tightenings).toHaveLength(2);
  });

  it("classifies refusal reason/rule changes separately from loosenings", () => {
    const recorded: PolicyDecision = {
      outcome: "refuse",
      reason: "target_not_allowed",
      ruleId: "target.allowed_list",
    };
    const replayed: PolicyDecision = {
      outcome: "refuse",
      reason: "read_only_mode",
      ruleId: "mode.read_only",
    };
    expect(classifyPolicyDiff(recorded, replayed)).toBe("reason_changed");

    const manifest = makeManifest({ mode: "read-only" });
    const trace = toJsonl([
      { type: "manifest", manifest },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 1_000,
        action: { kind: "click" },
        targetFacts: makeTarget({ host: "other.example.com" }),
        decision: recorded,
      },
    ]);

    const report = replayTraceAgainstPolicy(trace);
    expect(report.hasLoosening).toBe(false);
    expect(report.reasonChanges).toHaveLength(1);
    expect(report.reasonChanges[0]?.recorded.reason).toBe("target_not_allowed");
    expect(report.reasonChanges[0]?.replayed.reason).toBe("read_only_mode");
  });

  it("replays time rules on recorded timestamps and shifted/custom test clocks (expiry + idle timeout)", () => {
    const manifest = makeManifest({
      expiresAtMs: BASE_TIME + 30_000,
      idleTimeoutMs: 10_000,
    });

    // 1. Trace where manifest expires mid-trace and an idle gap exceeds idleTimeoutMs using recorded timestamps.
    const recordedTimeTrace = toJsonl([
      { type: "manifest", manifest },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 1_000,
        action: { kind: "look" },
        targetFacts: makeTarget(),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 2,
        timestampMs: BASE_TIME + 15_000, // 14s gap > 10s idleTimeoutMs
        action: { kind: "look" },
        targetFacts: makeTarget(),
        decision: { outcome: "refuse", reason: "idle_timeout", ruleId: "time.idle_timeout" },
      },
      {
        type: "step",
        step: 3,
        timestampMs: BASE_TIME + 35_000, // > expiresAtMs (BASE_TIME + 30_000)
        action: { kind: "look" },
        targetFacts: makeTarget(),
        decision: { outcome: "refuse", reason: "manifest_expired", ruleId: "time.manifest_expiry" },
      },
    ]);

    const recordedReport = replayTraceAgainstPolicy(recordedTimeTrace);
    expect(recordedReport.hasLoosening).toBe(false);
    expect(recordedReport.unchanged).toHaveLength(3);

    // 2. Clean in-window trace shifted past expiry with clockOffsetMs.
    const freshTrace = toJsonl([
      { type: "manifest", manifest },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 5_000,
        action: { kind: "look" },
        targetFacts: makeTarget(),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 2,
        timestampMs: BASE_TIME + 12_000,
        action: { kind: "read" },
        targetFacts: makeTarget(),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
    ]);

    // Shift +20_000ms: step 1 at +25s (still allowed), step 2 at +32s (> +30s expiry -> manifest_expired!).
    const shiftedReport = replayTraceAgainstPolicy(freshTrace, { clockOffsetMs: 20_000 });
    expect(shiftedReport.hasLoosening).toBe(false);
    expect(shiftedReport.unchanged).toHaveLength(1);
    expect(shiftedReport.unchanged[0]?.step).toBe(1);
    expect(shiftedReport.tightenings).toHaveLength(1);
    expect(shiftedReport.tightenings[0]?.step).toBe(2);
    expect(shiftedReport.tightenings[0]?.replayed.reason).toBe("manifest_expired");

    // 3. Inject an idle gap via custom test clock (step 1 at +1s, step 2 at +20s -> 19s idle > 10s limit).
    const idleClockReport = replayTraceAgainstPolicy(freshTrace, {
      clock: (_step, index) => (index === 0 ? BASE_TIME + 1_000 : BASE_TIME + 20_000),
    });
    expect(idleClockReport.hasLoosening).toBe(false);
    expect(idleClockReport.unchanged).toHaveLength(1);
    expect(idleClockReport.tightenings).toHaveLength(1);
    expect(idleClockReport.tightenings[0]?.step).toBe(2);
    expect(idleClockReport.tightenings[0]?.replayed.reason).toBe("idle_timeout");
  });

  it("replays a read-only Showcase QC trace smoke test with forward-compatible extra fields cleanly", () => {
    const showcaseManifest = makeManifest({
      sessionId: "showcase-qc-read-only-01",
      mode: "read-only",
      allowedTargets: ["127.0.0.1:3361"],
      expiresAtMs: BASE_TIME + 120_000,
      idleTimeoutMs: 30_000,
      maxSteps: 20,
      maxActions: 20,
    });

    const showcaseTrace = toJsonl([
      {
        type: "manifest",
        schemaVersion: 1,
        manifest: {
          ...showcaseManifest,
          runner: "showcase-qc-slice-1",
        },
      },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME + 1_000,
        captureId: "cap-light-001",
        theme: "light",
        viewport: "1440x900",
        action: { kind: "look", description: "Capture Showcase plan view in light theme" },
        targetFacts: {
          approvalMarker: "known_outside",
          protectedField: "known_safe",
          host: "127.0.0.1:3361",
          role: "canvas",
          marker: "mutiny-viewport",
          mode: "read-only",
          extraFutureEvidence: "preserved-by-looseObject",
        },
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 2,
        timestampMs: BASE_TIME + 3_500,
        captureId: "cap-dark-002",
        theme: "dark",
        viewport: "1440x900",
        action: { kind: "read", description: "Read sheet A101 accessibility summary" },
        targetFacts: {
          approvalMarker: "known_outside",
          protectedField: "known_safe",
          host: "127.0.0.1:3361",
          role: "document",
          marker: "sheet-A101",
          mode: "read-only",
        },
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
      {
        type: "step",
        step: 3,
        timestampMs: BASE_TIME + 5_000,
        action: { kind: "click", description: "Read-only session must refuse clicks" },
        targetFacts: {
          approvalMarker: "known_outside",
          protectedField: "known_safe",
          host: "127.0.0.1:3361",
          role: "button",
          marker: "toolbar-tool",
          mode: "read-only",
        },
        decision: { outcome: "refuse", reason: "read_only_mode", ruleId: "mode.read_only" },
      },
    ]);

    const parsed = parseTraceJsonl(showcaseTrace, "showcase-smoke.jsonl");
    expect(parsed.ok).toBe(true);
    expect(parsed.steps).toHaveLength(3);

    const report = replayTraceAgainstPolicy(showcaseTrace, { source: "showcase-smoke.jsonl" });
    expect(report.hasParseErrors).toBe(false);
    expect(report.hasLoosening).toBe(false);
    expect(report.totalSteps).toBe(3);
    expect(report.unchanged).toHaveLength(3);
    expect(report.loosenings).toHaveLength(0);
    expect(report.tightenings).toHaveLength(0);
  });

  it("rejects malformed JSON, schema violations, missing manifests, and unreadable files with exit code 2", () => {
    // 1. Malformed JSON line.
    const badJson = '{"type":"manifest","manifest":{}}\n{not valid json}\n';
    const cliBadJson = runPolicyReplayCli(["bad.jsonl"], {
      readFile: () => badJson,
    });
    expect(cliBadJson.exitCode).toBe(2);
    expect(cliBadJson.report?.hasParseErrors).toBe(true);
    expect(cliBadJson.report?.parseErrors.length).toBeGreaterThanOrEqual(2);
    expect(cliBadJson.stderr).toContain("INVALID TRACE");
    expect(cliBadJson.stderr).toContain("line 2");

    // 2. Valid JSON, but schema error (missing approvalMarker / bad outcome).
    const badSchema = toJsonl([
      { type: "manifest", manifest: makeManifest() },
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME,
        action: { kind: "look" },
        targetFacts: { protectedField: "known_safe", host: "127.0.0.1:3361" },
        decision: { outcome: "maybe", reason: "bad", ruleId: "bad" },
      },
    ]);
    const cliBadSchema = runPolicyReplayCli(["schema-bad.jsonl"], {
      readFile: () => badSchema,
    });
    expect(cliBadSchema.exitCode).toBe(2);
    expect(cliBadSchema.report?.hasParseErrors).toBe(true);
    expect(cliBadSchema.report?.parseErrors[0]?.lineNumber).toBe(2);

    // 3. Step with no manifest anywhere.
    const missingManifest = toJsonl([
      {
        type: "step",
        step: 1,
        timestampMs: BASE_TIME,
        action: { kind: "look" },
        targetFacts: makeTarget(),
        decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
      },
    ]);
    const cliNoManifest = runPolicyReplayCli(["no-manifest.jsonl"], {
      readFile: () => missingManifest,
    });
    expect(cliNoManifest.exitCode).toBe(2);
    expect(cliNoManifest.report?.hasParseErrors).toBe(true);

    // 4. Unreadable trace file.
    const cliUnreadable = runPolicyReplayCli(["does-not-exist.jsonl"], {
      readFile: () => {
        throw new Error("ENOENT: no such file");
      },
    });
    expect(cliUnreadable.exitCode).toBe(2);
    expect(cliUnreadable.stderr).toContain("Could not read trace");
  });

  it("executes cleanly as a standalone CLI via node --import tsx", () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "mutiny-policy-replay-"));
    try {
      const traceFile = path.join(tempDir, "showcase.jsonl");
      const manifest = makeManifest({ mode: "read-only" });
      writeFileSync(
        traceFile,
        toJsonl([
          { type: "manifest", manifest },
          {
            type: "step",
            step: 1,
            timestampMs: BASE_TIME + 1_000,
            action: { kind: "look" },
            targetFacts: makeTarget(),
            decision: { outcome: "allow", reason: "allowed", ruleId: "policy.allow" },
          },
          {
            type: "step",
            step: 2,
            timestampMs: BASE_TIME + 2_000,
            action: { kind: "click" },
            targetFacts: makeTarget({ approvalMarker: "known_inside" }),
            decision: {
              outcome: "refuse",
              reason: "approval_control",
              ruleId: "safety.approval_marker",
            },
          },
        ]),
        "utf8",
      );

      const cliScript = path.resolve(__dirname, "../policy-replay.ts");
      const stdout = execFileSync(
        process.execPath,
        ["--import", "tsx", cliScript, traceFile, "--json"],
        { encoding: "utf8" },
      );
      const parsed = JSON.parse(stdout) as { totalSteps: number; hasLoosening: boolean };
      expect(parsed.totalSteps).toBe(2);
      expect(parsed.hasLoosening).toBe(false);

      // Verify --clock-offset-ms pushes step 1 past expiry without crashing (tightening -> exit 0).
      const shiftedStdout = execFileSync(
        process.execPath,
        ["--import", "tsx", cliScript, traceFile, "--clock-offset-ms", "120000", "--json"],
        { encoding: "utf8" },
      );
      const shifted = JSON.parse(shiftedStdout) as {
        hasLoosening: boolean;
        tightenings: Array<{ step: number; replayed: { reason: string } }>;
      };
      expect(shifted.hasLoosening).toBe(false);
      expect(shifted.tightenings).toHaveLength(1);
      expect(shifted.tightenings[0]?.step).toBe(1);
      expect(shifted.tightenings[0]?.replayed.reason).toBe("manifest_expired");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

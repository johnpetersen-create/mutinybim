import {
  LOOK_STOP_REASONS,
  OBSERVATION_STATUSES,
  READ_ERROR_CLASSES,
  absentEvidence,
  checkApprovalMarkerPolicy,
  checkElementGone,
  checkNoUnnamedActionableControls,
  classifyReadError,
  diffScreenLooks,
  evidenceSchema,
  formatLookCompletenessNotice,
  isAbsentEvidence,
  isKnownEvidence,
  isKnownFalse,
  isKnownFalseOrAbsent,
  isKnownTrue,
  isLookTrulyComplete,
  isPositivelyNot,
  isUnknownEvidence,
  knownEvidence,
  observationResultSchema,
  observationToUnknownEvidence,
  parseScreenLook,
  requireKnownEvidence,
  screenLookSchema,
  unknownEvidence,
  type ObservationResult,
  type ScreenLook,
  type ScreenNode,
} from "../fail-closed-evidence";
import { z } from "zod";

function makeNode(
  overrides: Partial<ScreenNode> & { readonly id: string },
): ScreenNode {
  return {
    parentId: knownEvidence<string | null>(null),
    role: knownEvidence("region"),
    name: knownEvidence("Panel"),
    actionable: knownEvidence(false),
    approvalMarker: knownEvidence(false),
    ...overrides,
  };
}

describe("fail-closed evidence (#3498)", () => {
  describe("three-state Evidence<T> & positive-only guards", () => {
    it("distinguishes known, absent, and unknown without any fail-open coercion", () => {
      const kTrue = knownEvidence(true);
      const kFalse = knownEvidence(false);
      const abs = absentEvidence();
      const unk = unknownEvidence("ax_timeout");

      expect(isKnownEvidence(kTrue)).toBe(true);
      expect(isAbsentEvidence(abs)).toBe(true);
      expect(isUnknownEvidence(unk)).toBe(true);

      // Positive-only boolean guards never return true on unknown.
      expect(isKnownTrue(kTrue)).toBe(true);
      expect(isKnownTrue(kFalse)).toBe(false);
      expect(isKnownTrue(abs)).toBe(false);
      expect(isKnownTrue(unk)).toBe(false);

      expect(isKnownFalse(kFalse)).toBe(true);
      expect(isKnownFalse(kTrue)).toBe(false);
      expect(isKnownFalse(abs)).toBe(false);
      expect(isKnownFalse(unk)).toBe(false);

      expect(isKnownFalseOrAbsent(kFalse)).toBe(true);
      expect(isKnownFalseOrAbsent(abs)).toBe(true);
      expect(isKnownFalseOrAbsent(kTrue)).toBe(false);
      expect(isKnownFalseOrAbsent(unk)).toBe(false);

      // Positive-not guard fails closed on absent and unknown.
      expect(isPositivelyNot(knownEvidence("text"), "password")).toBe(true);
      expect(isPositivelyNot(knownEvidence("password"), "password")).toBe(false);
      expect(isPositivelyNot(absentEvidence(), "password")).toBe(false);
      expect(isPositivelyNot(unknownEvidence("timeout"), "password")).toBe(false);
      expect(
        isPositivelyNot(knownEvidence("button"), (role) => role === "password"),
      ).toBe(true);
      expect(
        isPositivelyNot(unknownEvidence("detached"), (role) => role === "password"),
      ).toBe(false);

      // requireKnownEvidence only succeeds on known.
      expect(requireKnownEvidence(kFalse)).toEqual({ ok: true, value: false });
      expect(requireKnownEvidence(abs)).toEqual({
        ok: false,
        state: "absent",
        reason: "evidence_absent",
      });
      expect(requireKnownEvidence(unk)).toEqual({
        ok: false,
        state: "unknown",
        reason: "ax_timeout",
      });
    });

    it("normalizes empty unknown reasons to a non-empty fallback", () => {
      expect(unknownEvidence("   ")).toEqual({
        state: "unknown",
        reason: "unclassified_unknown",
      });
    });

    it("validates three-state evidence with Zod and rejects blank unknown reasons", () => {
      const boolEvidence = evidenceSchema(z.boolean());
      expect(boolEvidence.safeParse(knownEvidence(true)).success).toBe(true);
      expect(boolEvidence.safeParse(absentEvidence()).success).toBe(true);
      expect(boolEvidence.safeParse(unknownEvidence("ipc_timeout")).success).toBe(true);
      expect(boolEvidence.safeParse({ state: "unknown", reason: "   " }).success).toBe(false);
      expect(boolEvidence.safeParse({ state: "maybe", value: true }).success).toBe(false);
    });
  });

  describe("ScreenLook completeness & Zod schema invariants", () => {
    it("enforces the closed stopReason list", () => {
      expect(LOOK_STOP_REASONS).toEqual([
        "complete",
        "node_limit",
        "depth_limit",
        "timeout",
        "read_error",
      ]);

      const invalidStopReason = parseScreenLook({
        lookId: "look-bad-reason",
        complete: false,
        stopReason: "unknown_reason",
        nodes: [],
      });
      expect(invalidStopReason.success).toBe(false);
    });

    it("rejects inconsistent { complete: true, stopReason: 'node_limit' }", () => {
      const result = screenLookSchema.safeParse({
        lookId: "look-inconsistent-1",
        complete: true,
        stopReason: "node_limit",
        nodes: [],
      });
      expect(result.success).toBe(false);
    });

    it("rejects { complete: false, stopReason: 'complete' }", () => {
      const result = screenLookSchema.safeParse({
        lookId: "look-inconsistent-2",
        complete: false,
        stopReason: "complete",
        nodes: [],
      });
      expect(result.success).toBe(false);
    });

    it("rejects { complete: true, stopReason: 'complete' } when any node is truncated", () => {
      const result = screenLookSchema.safeParse({
        lookId: "look-inconsistent-3",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({
            id: "root",
            truncated: { stopReason: "depth_limit", knownChildCount: 4 },
          }),
        ],
      });
      expect(result.success).toBe(false);
    });

    it("rejects duplicate node ids inside a look", () => {
      const result = screenLookSchema.safeParse({
        lookId: "look-dup",
        complete: true,
        stopReason: "complete",
        nodes: [makeNode({ id: "n1" }), makeNode({ id: "n1" })],
      });
      expect(result.success).toBe(false);
    });

    it("accepts a valid truncated look and formats an explicit agent-readable cut notice", () => {
      const look: ScreenLook = {
        lookId: "look-cut-1",
        complete: false,
        stopReason: "node_limit",
        nodes: [
          makeNode({
            id: "root",
            truncated: { stopReason: "node_limit", knownChildCount: 12 },
          }),
        ],
      };

      expect(parseScreenLook(look).success).toBe(true);
      expect(isLookTrulyComplete(look)).toBe(false);

      const notice = formatLookCompletenessNotice(look);
      expect(notice).toContain("CUT SHORT");
      expect(notice).toContain("stop_reason=node_limit");
      expect(notice).toContain("known_children=12");
      expect(notice).toContain("Absence cannot be concluded");
    });
  });

  describe("approval-marker policy check (checkApprovalMarkerPolicy)", () => {
    it("refuses when the target itself is positively inside an approval marker", () => {
      const look: ScreenLook = {
        lookId: "look-marker-self",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root", parentId: knownEvidence<string | null>(null) }),
          makeNode({
            id: "approve-btn",
            parentId: knownEvidence<string | null>("root"),
            role: knownEvidence("button"),
            name: knownEvidence("Approve"),
            actionable: knownEvidence(true),
            approvalMarker: knownEvidence(true),
          }),
        ],
      };

      const decision = checkApprovalMarkerPolicy(look, "approve-btn");
      expect(decision.allowed).toBe(false);
      expect(decision.decision).toBe("refuse");
      expect(decision.reason).toBe("inside_approval_marker");
      expect(decision.matchedMarkerNodeId).toBe("approve-btn");
    });

    it("refuses when any ancestor carries a positive approval marker", () => {
      const look: ScreenLook = {
        lookId: "look-marker-ancestor",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root", parentId: knownEvidence<string | null>(null) }),
          makeNode({
            id: "approval-dialog",
            parentId: knownEvidence<string | null>("root"),
            approvalMarker: knownEvidence(true),
          }),
          makeNode({
            id: "confirm-btn",
            parentId: knownEvidence<string | null>("approval-dialog"),
            role: knownEvidence("button"),
            name: knownEvidence("Confirm"),
            actionable: knownEvidence(true),
            approvalMarker: knownEvidence(false),
          }),
        ],
      };

      const decision = checkApprovalMarkerPolicy(look, "confirm-btn");
      expect(decision.allowed).toBe(false);
      expect(decision.decision).toBe("refuse");
      expect(decision.reason).toBe("inside_approval_marker");
      expect(decision.matchedMarkerNodeId).toBe("approval-dialog");
    });

    it("allows when target and every ancestor up to root are known(false) or absent on a complete chain", () => {
      const look: ScreenLook = {
        lookId: "look-outside-clean",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({
            id: "root",
            parentId: knownEvidence<string | null>(null),
            approvalMarker: knownEvidence(false),
          }),
          makeNode({
            id: "toolbar",
            parentId: knownEvidence<string | null>("root"),
            approvalMarker: absentEvidence(),
          }),
          makeNode({
            id: "zoom-btn",
            parentId: knownEvidence<string | null>("toolbar"),
            role: knownEvidence("button"),
            name: knownEvidence("Zoom Fit"),
            actionable: knownEvidence(true),
            approvalMarker: knownEvidence(false),
          }),
        ],
      };

      const decision = checkApprovalMarkerPolicy(look, "zoom-btn");
      expect(decision.allowed).toBe(true);
      expect(decision.decision).toBe("allow");
      expect(decision.reason).toBe("known_outside_approval_marker");
      expect(decision.inspectedAncestryIds).toEqual(["zoom-btn", "toolbar", "root"]);
    });

    it("refuses with evidence_unknown when an ancestor's approvalMarker is unknown", () => {
      const look: ScreenLook = {
        lookId: "look-unknown-marker",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root", parentId: knownEvidence<string | null>(null) }),
          makeNode({
            id: "panel",
            parentId: knownEvidence<string | null>("root"),
            approvalMarker: unknownEvidence("attribute_read_timeout"),
          }),
          makeNode({
            id: "btn",
            parentId: knownEvidence<string | null>("panel"),
            approvalMarker: knownEvidence(false),
          }),
        ],
      };

      const decision = checkApprovalMarkerPolicy(look, "btn");
      expect(decision.allowed).toBe(false);
      expect(decision.decision).toBe("refuse");
      expect(decision.reason).toBe("evidence_unknown");
      expect(decision.unknownNodeId).toBe("panel");
    });

    it("refuses with evidence_unknown when parent link is unknown or parent node is missing", () => {
      const unknownParentLook: ScreenLook = {
        lookId: "look-unknown-parent",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({
            id: "btn",
            parentId: unknownEvidence("parent_handle_stale"),
            approvalMarker: knownEvidence(false),
          }),
        ],
      };

      const d1 = checkApprovalMarkerPolicy(unknownParentLook, "btn");
      expect(d1.allowed).toBe(false);
      expect(d1.reason).toBe("evidence_unknown");

      const missingParentLook: ScreenLook = {
        lookId: "look-missing-parent",
        complete: false,
        stopReason: "node_limit",
        nodes: [
          makeNode({
            id: "btn",
            parentId: knownEvidence<string | null>("dropped-ancestor"),
            approvalMarker: knownEvidence(false),
          }),
        ],
      };

      const d2 = checkApprovalMarkerPolicy(missingParentLook, "btn");
      expect(d2.allowed).toBe(false);
      expect(d2.reason).toBe("evidence_unknown");
      expect(d2.stopReason).toBe("node_limit");
    });

    it("refuses with evidence_unknown when the tree was cut short above the target", () => {
      const look: ScreenLook = {
        lookId: "look-truncated-above",
        complete: false,
        stopReason: "depth_limit",
        nodes: [
          makeNode({
            id: "root",
            parentId: knownEvidence<string | null>(null),
            approvalMarker: knownEvidence(false),
          }),
          makeNode({
            id: "panel",
            parentId: knownEvidence<string | null>("root"),
            approvalMarker: knownEvidence(false),
            truncated: { stopReason: "depth_limit", knownChildCount: 5 },
          }),
          makeNode({
            id: "btn",
            parentId: knownEvidence<string | null>("panel"),
            approvalMarker: knownEvidence(false),
          }),
        ],
      };

      const decision = checkApprovalMarkerPolicy(look, "btn");
      expect(decision.allowed).toBe(false);
      expect(decision.decision).toBe("refuse");
      expect(decision.reason).toBe("evidence_unknown");
      expect(decision.unknownNodeId).toBe("panel");
      expect(decision.stopReason).toBe("depth_limit");
    });

    it("refuses with evidence_unknown when target is missing or ancestry contains a cycle", () => {
      const emptyLook: ScreenLook = {
        lookId: "look-empty",
        complete: true,
        stopReason: "complete",
        nodes: [],
      };
      expect(checkApprovalMarkerPolicy(emptyLook, "missing").reason).toBe("evidence_unknown");

      const cycleLook: ScreenLook = {
        lookId: "look-cycle",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "a", parentId: knownEvidence<string | null>("b") }),
          makeNode({ id: "b", parentId: knownEvidence<string | null>("a") }),
        ],
      };
      const cycleDecision = checkApprovalMarkerPolicy(cycleLook, "a");
      expect(cycleDecision.allowed).toBe(false);
      expect(cycleDecision.reason).toBe("evidence_unknown");
    });
  });

  describe("fail-closed accessible-name absence check (#3447)", () => {
    it("returns unknown (NEVER pass) on a fixed truncated snapshot with zero observed unnamed controls", () => {
      const truncatedSnapshot: ScreenLook = {
        lookId: "ax-truncated-fixture",
        complete: false,
        stopReason: "node_limit",
        nodes: [
          makeNode({
            id: "root",
            truncated: { stopReason: "node_limit", knownChildCount: 25 },
          }),
          makeNode({
            id: "btn-1",
            parentId: knownEvidence<string | null>("root"),
            role: knownEvidence("button"),
            name: knownEvidence("Plan View"),
            actionable: knownEvidence(true),
          }),
        ],
      };

      const result = checkNoUnnamedActionableControls(truncatedSnapshot);
      expect(result.outcome).toBe("unknown");
      expect(result.outcome).not.toBe("pass");
      if (result.outcome === "unknown") {
        expect(result.stopReason).toBe("node_limit");
        expect(result.reason).toBe("look_incomplete");
        expect(result.notice).toContain("CUT SHORT");
      }
    });

    it("returns pass on a complete clean snapshot", () => {
      const cleanSnapshot: ScreenLook = {
        lookId: "ax-clean-fixture",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root" }),
          makeNode({
            id: "btn-1",
            parentId: knownEvidence<string | null>("root"),
            role: knownEvidence("button"),
            name: knownEvidence("Sheets"),
            actionable: knownEvidence(true),
          }),
          makeNode({
            id: "btn-2",
            parentId: knownEvidence<string | null>("root"),
            role: knownEvidence("button"),
            name: knownEvidence("3D View"),
            actionable: knownEvidence(true),
          }),
        ],
      };

      const result = checkNoUnnamedActionableControls(cleanSnapshot);
      expect(result.outcome).toBe("pass");
      if (result.outcome === "pass") {
        expect(result.checkedNodeCount).toBe(3);
        expect(result.actionableNodeCount).toBe(2);
      }
    });

    it("returns fail when an unnamed actionable control is observed, setting incompleteCaveat on partial looks", () => {
      const completeWithUnnamed: ScreenLook = {
        lookId: "ax-unnamed-complete",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root" }),
          makeNode({
            id: "icon-btn",
            parentId: knownEvidence<string | null>("root"),
            role: knownEvidence("button"),
            name: absentEvidence(),
            actionable: knownEvidence(true),
          }),
        ],
      };

      const r1 = checkNoUnnamedActionableControls(completeWithUnnamed);
      expect(r1.outcome).toBe("fail");
      if (r1.outcome === "fail") {
        expect(r1.incompleteCaveat).toBe(false);
        expect(r1.findings).toHaveLength(1);
        expect(r1.findings[0]?.nodeId).toBe("icon-btn");
        expect(r1.findings[0]?.nameState).toBe("absent");
      }

      const partialWithUnnamed: ScreenLook = {
        lookId: "ax-unnamed-partial",
        complete: false,
        stopReason: "timeout",
        nodes: [
          makeNode({
            id: "root",
            truncated: { stopReason: "timeout" },
          }),
          makeNode({
            id: "blank-btn",
            parentId: knownEvidence<string | null>("root"),
            role: knownEvidence("button"),
            name: knownEvidence("   "),
            actionable: knownEvidence(true),
          }),
        ],
      };

      const r2 = checkNoUnnamedActionableControls(partialWithUnnamed);
      expect(r2.outcome).toBe("fail");
      if (r2.outcome === "fail") {
        expect(r2.incompleteCaveat).toBe(true);
        expect(r2.stopReason).toBe("timeout");
        expect(r2.findings[0]?.nameState).toBe("empty_string");
      }
    });

    it("returns unknown when an actionable control's name is unknown", () => {
      const look: ScreenLook = {
        lookId: "ax-unknown-name",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({
            id: "btn-unknown-name",
            role: knownEvidence("button"),
            name: unknownEvidence("ax_name_timeout"),
            actionable: knownEvidence(true),
          }),
        ],
      };

      const result = checkNoUnnamedActionableControls(look);
      expect(result.outcome).toBe("unknown");
      if (result.outcome === "unknown") {
        expect(result.reason).toBe("evidence_unknown");
        expect(result.unknownNodeIds).toEqual(["btn-unknown-name"]);
      }
    });
  });

  describe("diffScreenLooks & safe removal reporting", () => {
    it("refuses to claim removals when the after look is incomplete", () => {
      const before: ScreenLook = {
        lookId: "before-complete",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root" }),
          makeNode({ id: "banner-err", parentId: knownEvidence<string | null>("root") }),
        ],
      };
      const after: ScreenLook = {
        lookId: "after-cut",
        complete: false,
        stopReason: "node_limit",
        nodes: [
          makeNode({
            id: "root",
            truncated: { stopReason: "node_limit", knownChildCount: 1 },
          }),
        ],
      };

      const diff = diffScreenLooks(before, after);
      expect(diff.beforeComplete).toBe(true);
      expect(diff.afterComplete).toBe(false);
      expect(diff.removals.state).toBe("unknown");
      expect(diff.additions.state).toBe("unknown");
      expect(diff.notice).toContain("cannot report element removals");
    });

    it("reports known additions and removals only when both before and after looks are complete", () => {
      const before: ScreenLook = {
        lookId: "before-1",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root" }),
          makeNode({ id: "old-toast", parentId: knownEvidence<string | null>("root") }),
        ],
      };
      const after: ScreenLook = {
        lookId: "after-1",
        complete: true,
        stopReason: "complete",
        nodes: [
          makeNode({ id: "root" }),
          makeNode({ id: "new-badge", parentId: knownEvidence<string | null>("root") }),
        ],
      };

      const diff = diffScreenLooks(before, after);
      expect(diff.removals).toEqual(knownEvidence(["old-toast"]));
      expect(diff.additions).toEqual(knownEvidence(["new-badge"]));
    });
  });

  describe("four distinct observation results never treated as absent/gone", () => {
    it("keeps unavailable, empty, partial, and hidden_for_privacy strictly distinct and never proves gone", () => {
      expect(OBSERVATION_STATUSES).toEqual([
        "unavailable",
        "empty",
        "partial",
        "hidden_for_privacy",
      ]);

      const observations: readonly ObservationResult[] = [
        { status: "unavailable", reason: "ax_tree_not_enabled" },
        { status: "empty", reason: "canvas_returned_zero_nodes" },
        { status: "partial", stopReason: "depth_limit", reason: "cut_at_depth_8" },
        { status: "hidden_for_privacy", reason: "secure_input_redacted" },
      ];

      const look: ScreenLook = {
        lookId: "look-check-gone",
        complete: true,
        stopReason: "complete",
        nodes: [makeNode({ id: "root" })],
      };

      const reasons = new Set<string>();
      for (const obs of observations) {
        expect(observationResultSchema.safeParse(obs).success).toBe(true);

        const ev = observationToUnknownEvidence(obs);
        expect(ev.state).toBe("unknown");
        expect(ev.state).not.toBe("absent");
        reasons.add(ev.reason);

        const goneCheck = checkElementGone(look, "error-banner", obs);
        expect(goneCheck.outcome).toBe("unknown");
        expect(goneCheck.outcome).not.toBe("gone");
        if (goneCheck.outcome === "unknown") {
          expect(goneCheck.observationStatus).toBe(obs.status);
          expect(goneCheck.reason).toBe("observation_cannot_prove_gone");
        }
      }
      expect(reasons.size).toBe(4);
    });

    it("proves element gone ONLY on a complete look without degraded observation status", () => {
      const completeLook: ScreenLook = {
        lookId: "complete-without-banner",
        complete: true,
        stopReason: "complete",
        nodes: [makeNode({ id: "root" })],
      };
      expect(checkElementGone(completeLook, "error-banner").outcome).toBe("gone");

      const incompleteLook: ScreenLook = {
        lookId: "cut-without-banner",
        complete: false,
        stopReason: "timeout",
        nodes: [makeNode({ id: "root", truncated: { stopReason: "timeout" } })],
      };
      const cutResult = checkElementGone(incompleteLook, "error-banner");
      expect(cutResult.outcome).toBe("unknown");
      if (cutResult.outcome === "unknown") {
        expect(cutResult.stopReason).toBe("timeout");
      }

      const presentLook: ScreenLook = {
        lookId: "banner-still-here",
        complete: false,
        stopReason: "node_limit",
        nodes: [
          makeNode({ id: "root", truncated: { stopReason: "node_limit" } }),
          makeNode({ id: "error-banner", parentId: knownEvidence<string | null>("root") }),
        ],
      };
      const presentResult = checkElementGone(presentLook, "error-banner");
      expect(presentResult.outcome).toBe("still_present");
      if (presentResult.outcome === "still_present") {
        expect(presentResult.matchedNodeIds).toEqual(["error-banner"]);
        expect(presentResult.incompleteCaveat).toBe(true);
      }
    });
  });

  describe("read-error classifier (classifyReadError)", () => {
    it("maps known read errors into the four closed classes and defaults unclassified errors to terminal", () => {
      expect(READ_ERROR_CLASSES).toEqual([
        "settled_absence",
        "retryable",
        "element_gone",
        "terminal",
      ]);

      const settled = classifyReadError({ code: "ATTRIBUTE_ABSENT", message: "no attr" });
      expect(settled.classification).toBe("settled_absence");
      expect(settled.retryable).toBe(false);
      expect(settled.evidenceState).toBe("absent");

      const retryable = classifyReadError({ code: "TIMEOUT", message: "read timed out" });
      expect(retryable.classification).toBe("retryable");
      expect(retryable.retryable).toBe(true);
      expect(retryable.evidenceState).toBe("unknown");

      const gone = classifyReadError(new Error("Node with given id does not belong to the document"));
      expect(gone.classification).toBe("element_gone");
      expect(gone.retryable).toBe(false);
      expect(gone.evidenceState).toBe("unknown");

      const terminalKnown = classifyReadError({ code: "PERMISSION_DENIED" });
      expect(terminalKnown.classification).toBe("terminal");
      expect(terminalKnown.retryable).toBe(false);
      expect(terminalKnown.evidenceState).toBe("unknown");

      // Unclassified error MUST default to terminal and NEVER be retried by guess.
      const unclassified = classifyReadError(new Error("unexpected kernel cosmic ray"));
      expect(unclassified.classification).toBe("terminal");
      expect(unclassified.retryable).toBe(false);
      expect(unclassified.evidenceState).toBe("unknown");
      expect(unclassified.reason).toContain("terminal_unclassified");

      const strangeValue = classifyReadError({ weird: 42 });
      expect(strangeValue.classification).toBe("terminal");
      expect(strangeValue.retryable).toBe(false);
      expect(strangeValue.evidenceState).toBe("unknown");
    });
  });
});

// SPDX-License-Identifier: Apache-2.0
import {
  absentEvidence,
  knownEvidence,
  unknownEvidence,
} from "../fail-closed-evidence";
import {
  approvalUnderPoint,
  checkElementReachability,
  collectElementReachabilityProbe,
  collectHitStackProbe,
  DATA_MUTINY_APPROVAL_ATTR,
  evaluateClickReachability,
  evidenceToApprovalMarkerState,
  reachable,
  type HitStackEntry,
  type HitStackSnapshot,
  type ModalLayer,
  type ReachabilityTarget,
  type RectBox,
  type ViewportRect,
} from "../click-reachability";

// ---------------------------------------------------------------------------
// Test fixture helpers
// ---------------------------------------------------------------------------

const DEFAULT_VIEWPORT: ViewportRect = { x: 0, y: 0, width: 1440, height: 900 };

function makeHitEntry(overrides: Partial<HitStackEntry> = {}): HitStackEntry {
  return {
    id: "btn-layer",
    tagName: "button",
    role: "button",
    label: "Toggle Layers",
    approvalMarker: "non_approval",
    ancestors: [
      { id: "toolbar", tagName: "div", approvalMarker: "non_approval", relation: "ancestor" },
      { id: "app-root", tagName: "main", approvalMarker: "non_approval", relation: "ancestor" },
    ],
    ancestryComplete: true,
    pointerEvents: "auto",
    opacity: 1,
    occludes: true,
    ...overrides,
  };
}

function makeHitSnapshot(overrides: Partial<HitStackSnapshot> = {}): HitStackSnapshot {
  return {
    point: { x: 240, y: 120 },
    captureId: "cap-001",
    stack: [
      makeHitEntry(),
      makeHitEntry({
        id: "canvas-wrap",
        tagName: "div",
        role: "region",
        label: "Workspace",
      }),
    ],
    complete: true,
    ...overrides,
  };
}

function makeTarget(overrides: Partial<ReachabilityTarget> = {}): ReachabilityTarget {
  return {
    id: "btn-zoom-fit",
    tagName: "button",
    role: "button",
    label: "Zoom to Fit",
    connected: true,
    evidenceComplete: true,
    approvalMarker: "non_approval",
    rect: { x: 100, y: 80, width: 120, height: 36 },
    display: "inline-flex",
    visibility: "visible",
    opacity: 1,
    disabled: false,
    ariaDisabled: false,
    inert: false,
    inDisabledFieldset: false,
    hiddenAttr: false,
    ariaHidden: false,
    ancestorHidden: false,
    inClosedDetails: false,
    inHiddenTabPanel: false,
    inCollapsedPanel: false,
    ancestorIds: ["toolbar", "editor-shell", "body"],
    scrollClips: [],
    hitTest: {
      point: { x: 160, y: 98 },
      complete: true,
      topElementId: "btn-zoom-fit",
      hitsTargetOrDescendant: true,
      occludingElementIds: [],
    },
    ...overrides,
  };
}

function mockElementRect(el: Element, rect: RectBox): void {
  const domRect: DOMRect = {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    top: rect.y,
    left: rect.x,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
    toJSON() {
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        top: rect.y,
        left: rect.x,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
      };
    },
  };
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => domRect,
  });
}

// ---------------------------------------------------------------------------
// 1. Hit-stack approval checks (`approvalUnderPoint`)
// ---------------------------------------------------------------------------

describe("approvalUnderPoint (full hit-stack pixel click check)", () => {
  it("maps three-state Evidence<boolean> cleanly to ApprovalMarkerState", () => {
    expect(evidenceToApprovalMarkerState(knownEvidence(true))).toBe("approval");
    expect(evidenceToApprovalMarkerState(knownEvidence(false))).toBe("non_approval");
    expect(evidenceToApprovalMarkerState(absentEvidence())).toBe("non_approval");
    expect(evidenceToApprovalMarkerState(unknownEvidence("timeout"))).toBe("unknown");
  });

  it("allows a clean, complete hit stack when every element and ancestor is positively non_approval", () => {
    const res = approvalUnderPoint(makeHitSnapshot({ expectedCaptureId: "cap-001", expectedTargetId: "btn-layer" }));
    expect(res.allowed).toBe(true);
    expect(res.decision).toBe("allow");
    expect(res.code).toBe("allowed");
    expect(res.policyReason).toBe("allowed");
    expect(res.inspectedCount).toBe(6);
    expect(res.matched).toBeUndefined();
  });

  it("refuses when a fading toast sits on top of an approval button", () => {
    const snapshot = makeHitSnapshot({
      stack: [
        makeHitEntry({
          id: "toast-saved",
          tagName: "div",
          role: "status",
          label: "View saved",
          approvalMarker: "non_approval",
          opacity: 0.4,
        }),
        makeHitEntry({
          id: "btn-apply-edits",
          tagName: "button",
          role: "button",
          label: "Apply changes",
          approvalMarker: "approval",
          approvalMarkerAttribute: DATA_MUTINY_APPROVAL_ATTR,
          approvalMarkerValue: "apply",
        }),
      ],
    });

    const res = approvalUnderPoint(snapshot);
    expect(res.allowed).toBe(false);
    expect(res.decision).toBe("refuse");
    expect(res.code).toBe("approval_under_point");
    expect(res.policyReason).toBe("approval_control");
    expect(res.matched).toMatchObject({
      stackIndex: 1,
      hitElementId: "btn-apply-edits",
      matchedNodeId: "btn-apply-edits",
      relation: "self",
      ancestorDepth: 0,
      coveredByTopElementId: "toast-saved",
      attribute: DATA_MUTINY_APPROVAL_ATTR,
      value: "apply",
    });
    expect(res.detail).toContain("underneath topmost element");
  });

  it("refuses when a transparent overlay, tooltip, drag ghost, or animating panel covers an approval control", () => {
    const overlayKinds = [
      { id: "transparent-backdrop", opacity: 0, pointerEvents: "none" },
      { id: "hover-tooltip", role: "tooltip", opacity: 1, pointerEvents: "none" },
      { id: "drag-ghost-card", opacity: 0.7, pointerEvents: "none" },
      { id: "animating-drawer", opacity: 0.9, pointerEvents: "auto" },
    ];

    for (const overlay of overlayKinds) {
      const res = approvalUnderPoint(
        makeHitSnapshot({
          stack: [
            makeHitEntry({
              id: overlay.id,
              role: overlay.role ?? "presentation",
              approvalMarker: "non_approval",
              opacity: overlay.opacity,
              pointerEvents: overlay.pointerEvents,
            }),
            makeHitEntry({
              id: "btn-branch-approve",
              approvalMarker: "approval",
              approvalMarkerAttribute: DATA_MUTINY_APPROVAL_ATTR,
              approvalMarkerValue: "branch",
            }),
          ],
        }),
      );
      expect(res.allowed).toBe(false);
      expect(res.code).toBe("approval_under_point");
      expect(res.policyReason).toBe("approval_control");
      expect(res.matched?.coveredByTopElementId).toBe(overlay.id);
    }
  });

  it("refuses when an approval control slides over a previously harmless button", () => {
    const res = approvalUnderPoint(
      makeHitSnapshot({
        expectedTargetId: "btn-harmless-zoom",
        stack: [
          makeHitEntry({
            id: "btn-apply-slid-in",
            label: "Apply",
            approvalMarker: "approval",
            approvalMarkerAttribute: DATA_MUTINY_APPROVAL_ATTR,
          }),
          makeHitEntry({
            id: "btn-harmless-zoom",
            label: "Zoom",
            approvalMarker: "non_approval",
          }),
        ],
      }),
    );

    expect(res.allowed).toBe(false);
    expect(res.code).toBe("approval_under_point");
    expect(res.policyReason).toBe("approval_control");
    expect(res.matched?.stackIndex).toBe(0);
    expect(res.detail).toContain('now sits over expected target "btn-harmless-zoom"');
  });

  it("refuses when the approval marker is three ancestors up on a hit element", () => {
    const res = approvalUnderPoint(
      makeHitSnapshot({
        stack: [
          makeHitEntry({
            id: "icon-span",
            tagName: "span",
            approvalMarker: "non_approval",
            ancestors: [
              { id: "btn-inner", tagName: "div", approvalMarker: "non_approval", relation: "ancestor" },
              { id: "card-footer", tagName: "footer", approvalMarker: "non_approval", relation: "ancestor" },
              {
                id: "approval-card",
                tagName: "section",
                approvalMarker: "approval",
                approvalMarkerAttribute: DATA_MUTINY_APPROVAL_ATTR,
                approvalMarkerValue: "card",
                relation: "ancestor",
              },
              { id: "app-root", tagName: "main", approvalMarker: "non_approval", relation: "ancestor" },
            ],
          }),
        ],
      }),
    );

    expect(res.allowed).toBe(false);
    expect(res.code).toBe("approval_under_point");
    expect(res.matched).toMatchObject({
      stackIndex: 0,
      hitElementId: "icon-span",
      matchedNodeId: "approval-card",
      relation: "ancestor",
      ancestorDepth: 3,
    });
  });

  it("refuses when the approval marker is inside an open shadow root, on a shadow host, or on an iframe host", () => {
    const inShadowDescendant = approvalUnderPoint(
      makeHitSnapshot({
        stack: [
          makeHitEntry({
            id: "approval-widget-host",
            approvalMarker: "non_approval",
            shadowHits: [
              makeHitEntry({
                id: "shadow-apply-btn",
                approvalMarker: "approval",
                approvalMarkerAttribute: DATA_MUTINY_APPROVAL_ATTR,
              }),
            ],
          }),
        ],
      }),
    );
    expect(inShadowDescendant.allowed).toBe(false);
    expect(inShadowDescendant.code).toBe("approval_under_point");
    expect(inShadowDescendant.matched?.relation).toBe("shadow_descendant");
    expect(inShadowDescendant.matched?.matchedNodeId).toBe("shadow-apply-btn");

    const onShadowHost = approvalUnderPoint(
      makeHitSnapshot({
        stack: [
          makeHitEntry({
            id: "shadow-inner-label",
            approvalMarker: "non_approval",
            ancestors: [
              {
                id: "approval-shadow-host",
                approvalMarker: "approval",
                relation: "shadow_host",
              },
            ],
          }),
        ],
      }),
    );
    expect(onShadowHost.allowed).toBe(false);
    expect(onShadowHost.matched?.relation).toBe("shadow_host");

    const onIframeHost = approvalUnderPoint(
      makeHitSnapshot({
        stack: [
          makeHitEntry({
            id: "iframe-inner-btn",
            approvalMarker: "non_approval",
            ancestors: [
              {
                id: "approval-iframe",
                approvalMarker: "approval",
                relation: "iframe_host",
              },
            ],
          }),
        ],
      }),
    );
    expect(onIframeHost.allowed).toBe(false);
    expect(onIframeHost.matched?.relation).toBe("iframe_host");
  });

  it("supports optional safetyMarginPx to refuse points right next to an approval control edge", () => {
    const nearEdge = approvalUnderPoint(
      makeHitSnapshot({
        point: { x: 202, y: 120 },
        safetyMarginPx: 4,
        nearbyApprovalElements: [
          {
            id: "btn-apply",
            approvalMarker: "approval",
            rect: { x: 205, y: 100, width: 80, height: 36 },
          },
        ],
      }),
    );
    expect(nearEdge.allowed).toBe(false);
    expect(nearEdge.code).toBe("approval_under_point");
    expect(nearEdge.matched?.relation).toBe("nearby_margin");

    const farFromEdge = approvalUnderPoint(
      makeHitSnapshot({
        point: { x: 180, y: 120 },
        safetyMarginPx: 4,
        nearbyApprovalElements: [
          {
            id: "btn-apply",
            approvalMarker: "approval",
            rect: { x: 205, y: 100, width: 80, height: 36 },
          },
        ],
      }),
    );
    expect(farFromEdge.allowed).toBe(true);
  });

  it("fails closed on three-state unknown approval markers or incomplete ancestry", () => {
    const unknownSelf = approvalUnderPoint(
      makeHitSnapshot({
        stack: [
          makeHitEntry({
            id: "opaque-node",
            approvalMarker: "unknown",
            approvalMarkerReason: "cdp_timeout",
          }),
        ],
      }),
    );
    expect(unknownSelf.allowed).toBe(false);
    expect(unknownSelf.code).toBe("approval_marker_unknown");
    expect(unknownSelf.policyReason).toBe("evidence_unknown");
    expect(unknownSelf.unknownNodeId).toBe("opaque-node");

    const unknownAncestor = approvalUnderPoint(
      makeHitSnapshot({
        stack: [
          makeHitEntry({
            id: "child-btn",
            approvalMarker: "non_approval",
            ancestors: [
              {
                id: "unreadable-parent",
                approvalMarker: "unknown",
                approvalMarkerReason: "detached_parent",
              },
            ],
          }),
        ],
      }),
    );
    expect(unknownAncestor.allowed).toBe(false);
    expect(unknownAncestor.code).toBe("approval_marker_unknown");
    expect(unknownAncestor.unknownNodeId).toBe("unreadable-parent");

    const incompleteAncestry = approvalUnderPoint(
      makeHitSnapshot({
        stack: [makeHitEntry({ id: "deep-node", ancestryComplete: false })],
      }),
    );
    expect(incompleteAncestry.allowed).toBe(false);
    expect(incompleteAncestry.code).toBe("approval_marker_unknown");
  });

  it("fails closed when hit-stack evidence is missing, malformed, empty, truncated, or errored", () => {
    expect(approvalUnderPoint(null).code).toBe("missing_hit_stack");
    expect(approvalUnderPoint(undefined).code).toBe("missing_hit_stack");
    expect(approvalUnderPoint({ point: { x: Number.NaN, y: 10 }, stack: [], complete: true }).code).toBe(
      "missing_hit_stack",
    );
    expect(approvalUnderPoint(makeHitSnapshot({ complete: false })).code).toBe("missing_hit_stack");
    expect(approvalUnderPoint(makeHitSnapshot({ truncationReason: "depth_limit" })).code).toBe(
      "missing_hit_stack",
    );
    expect(approvalUnderPoint(makeHitSnapshot({ readError: "page_navigating" })).code).toBe(
      "missing_hit_stack",
    );
    expect(approvalUnderPoint(makeHitSnapshot({ stack: [] })).code).toBe("missing_hit_stack");
  });

  it("prioritizes positive approval_under_point even when the hit stack is also truncated", () => {
    const res = approvalUnderPoint(
      makeHitSnapshot({
        complete: false,
        truncationReason: "node_limit",
        stack: [
          makeHitEntry({ id: "toast", approvalMarker: "non_approval" }),
          makeHitEntry({ id: "apply-btn", approvalMarker: "approval" }),
        ],
      }),
    );
    expect(res.allowed).toBe(false);
    expect(res.code).toBe("approval_under_point");
  });

  it("refuses stale looks and moved targets, while allowing child hit inside expectedTargetId", () => {
    const stale = approvalUnderPoint(
      makeHitSnapshot({
        captureId: "cap-002",
        expectedCaptureId: "cap-001",
      }),
    );
    expect(stale.allowed).toBe(false);
    expect(stale.code).toBe("stale_look");
    expect(stale.policyReason).toBe("stale_target");

    const moved = approvalUnderPoint(
      makeHitSnapshot({
        expectedTargetId: "btn-expected",
        stack: [
          makeHitEntry({ id: "btn-different" }),
          makeHitEntry({ id: "btn-expected" }), // buried under another control
        ],
      }),
    );
    expect(moved.allowed).toBe(false);
    expect(moved.code).toBe("target_moved");
    expect(moved.policyReason).toBe("stale_target");

    const childOfExpected = approvalUnderPoint(
      makeHitSnapshot({
        expectedTargetId: "btn-expected",
        stack: [
          makeHitEntry({
            id: "btn-icon-svg",
            ancestors: [
              { id: "btn-expected", approvalMarker: "non_approval", relation: "ancestor" },
            ],
          }),
        ],
      }),
    );
    expect(childOfExpected.allowed).toBe(true);
  });

  it("preserves forward compatibility via z.looseObject for extra fields", () => {
    const res = approvalUnderPoint({
      ...makeHitSnapshot(),
      futureField: "ignored-safely",
      stack: [
        {
          ...makeHitEntry(),
          futureEntryMeta: { version: 2 },
        },
      ],
    });
    expect(res.allowed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. Human reachability checks (`reachable` / `checkElementReachability`)
// ---------------------------------------------------------------------------

describe("reachable (human reachability checks for element & pixel actions)", () => {
  it("allows a genuine visible, enabled, unobstructed, non-approval control", () => {
    const res = reachable(makeTarget(), [], DEFAULT_VIEWPORT);
    expect(res.allowed).toBe(true);
    expect(res.decision).toBe("allow");
    expect(res.code).toBe("reachable");
    expect(res.issueCode).toBe("reachable");
    expect(res.visibleRect).toEqual({ x: 100, y: 80, width: 120, height: 36 });
  });

  it("refuses controls behind an open modal dialog (aria-modal, <dialog>, approval dialog, discard prompt)", () => {
    const approvalModal: ModalLayer = {
      id: "approval-dialog",
      kind: "aria_modal",
      open: true,
      isApprovalModal: true,
      label: "Approve Model Edits",
    };
    const behindApproval = reachable(
      makeTarget({ ancestorIds: ["toolbar", "editor-shell"] }),
      [approvalModal],
      DEFAULT_VIEWPORT,
    );
    expect(behindApproval.allowed).toBe(false);
    expect(behindApproval.code).toBe("obscured_by_modal");
    expect(behindApproval.issueCode).toBe("blocked_by_modal");
    expect(behindApproval.blockingModalId).toBe("approval-dialog");
    expect(behindApproval.subReason).toBe("approval_modal");

    const discardPrompt: ModalLayer = {
      id: "discard-modal",
      kind: "html_dialog_modal",
      open: true,
      label: "Discard changes?",
    };
    const behindDiscard = reachable(
      makeTarget({ ancestorIds: ["editor-shell"] }),
      [discardPrompt],
      DEFAULT_VIEWPORT,
    );
    expect(behindDiscard.allowed).toBe(false);
    expect(behindDiscard.code).toBe("obscured_by_modal");
    expect(behindDiscard.detail).toContain("Discard changes?");
  });

  it("allows targets inside the topmost open modal, and enforces strict stacking for two stacked modals", () => {
    const modal1: ModalLayer = { id: "settings-modal", kind: "bim_dialog_layer", open: true };
    const modal2: ModalLayer = { id: "confirm-modal", kind: "aria_modal", open: true };

    // Inside single open modal -> allowed.
    const insideSingle = reachable(
      makeTarget({ id: "btn-settings-ok", ancestorIds: ["settings-modal", "body"] }),
      [modal1],
      DEFAULT_VIEWPORT,
    );
    expect(insideSingle.allowed).toBe(true);

    // Two stacked modals: target inside bottom modal is refused; target inside top modal is allowed.
    const insideBottom = reachable(
      makeTarget({ id: "btn-settings-ok", ancestorIds: ["settings-modal", "body"] }),
      [modal1, modal2],
      DEFAULT_VIEWPORT,
    );
    expect(insideBottom.allowed).toBe(false);
    expect(insideBottom.code).toBe("obscured_by_modal");
    expect(insideBottom.blockingModalId).toBe("confirm-modal");

    const insideTop = reachable(
      makeTarget({ id: "btn-confirm-cancel", ancestorIds: ["confirm-modal", "body"] }),
      [modal1, modal2],
      DEFAULT_VIEWPORT,
    );
    expect(insideTop.allowed).toBe(true);

    // If top modal is closed, bottom open modal becomes topmost again.
    const topClosed = reachable(
      makeTarget({ id: "btn-settings-ok", ancestorIds: ["settings-modal", "body"] }),
      [modal1, { ...modal2, open: false }],
      DEFAULT_VIEWPORT,
    );
    expect(topClosed.allowed).toBe(true);
  });

  it("fails closed when an open modal exists and target ancestry/containment is omitted", () => {
    const res = reachable(
      makeTarget({ ancestorIds: undefined, containingModalId: undefined }),
      [{ id: "modal-1", kind: "aria_modal", open: true }],
      DEFAULT_VIEWPORT,
    );
    expect(res.allowed).toBe(false);
    expect(res.code).toBe("missing_reachability_evidence");
    expect(res.subReason).toBe("missing_modal_ancestry");
  });

  it("refuses hidden, zero-size, display:none, visibility:hidden, opacity:0, closed details, hidden tab, and collapsed panel", () => {
    const cases: Array<{ name: string; patch: Partial<ReachabilityTarget>; subReason: string }> = [
      { name: "disconnected", patch: { connected: false }, subReason: "disconnected" },
      { name: "display:none", patch: { display: "none" }, subReason: "display_none" },
      { name: "visibility:hidden", patch: { visibility: "hidden" }, subReason: "visibility_hidden" },
      { name: "visibility:collapse", patch: { visibility: "collapse" }, subReason: "visibility_collapse" },
      { name: "opacity:0", patch: { opacity: 0 }, subReason: "opacity_zero" },
      { name: "zero-area", patch: { rect: { x: 10, y: 10, width: 0, height: 24 } }, subReason: "zero_size" },
      { name: "hidden attr", patch: { hiddenAttr: true }, subReason: "hidden_attribute" },
      { name: "aria-hidden", patch: { ariaHidden: true }, subReason: "aria_hidden" },
      { name: "ancestor hidden", patch: { ancestorHidden: true }, subReason: "ancestor_hidden" },
      { name: "closed details", patch: { inClosedDetails: true }, subReason: "closed_details" },
      { name: "hidden tab panel", patch: { inHiddenTabPanel: true }, subReason: "hidden_tab_panel" },
      { name: "collapsed panel", patch: { inCollapsedPanel: true }, subReason: "collapsed_panel" },
    ];

    for (const tc of cases) {
      const res = reachable(makeTarget(tc.patch), [], DEFAULT_VIEWPORT);
      expect(res.allowed).toBe(false);
      expect(res.code).toBe("target_not_visible");
      expect(res.issueCode).toBe("element_not_shown");
      expect(res.subReason).toBe(tc.subReason);
    }
  });

  it("refuses disabled, aria-disabled, disabled fieldset, and inert controls", () => {
    const cases: Array<{ patch: Partial<ReachabilityTarget>; subReason: string }> = [
      { patch: { disabled: true }, subReason: "disabled" },
      { patch: { ariaDisabled: true }, subReason: "aria_disabled" },
      { patch: { inDisabledFieldset: true }, subReason: "disabled_fieldset" },
      { patch: { inert: true }, subReason: "inert" },
    ];

    for (const tc of cases) {
      const res = reachable(makeTarget(tc.patch), [], DEFAULT_VIEWPORT);
      expect(res.allowed).toBe(false);
      expect(res.code).toBe("target_disabled");
      expect(res.issueCode).toBe("element_disabled");
      expect(res.subReason).toBe(tc.subReason);
    }
  });

  it("refuses offscreen or scroll-clipped controls for click/type, while allowing scroll on offscreen controls", () => {
    const offscreen = makeTarget({ rect: { x: 100, y: 1200, width: 120, height: 36 } });
    const clickRes = reachable(offscreen, [], DEFAULT_VIEWPORT, { actionKind: "click" });
    expect(clickRes.allowed).toBe(false);
    expect(clickRes.code).toBe("target_outside_viewport");
    expect(clickRes.issueCode).toBe("element_offscreen");
    expect(clickRes.subReason).toBe("outside_viewport");

    const scrollRes = reachable(
      { ...offscreen, hitTest: undefined },
      [],
      DEFAULT_VIEWPORT,
      { actionKind: "scroll" },
    );
    expect(scrollRes.allowed).toBe(true);

    const scrollClipped = makeTarget({
      rect: { x: 100, y: 450, width: 120, height: 36 },
      scrollClips: [{ x: 0, y: 0, width: 500, height: 300 }],
    });
    const clippedRes = reachable(scrollClipped, [], DEFAULT_VIEWPORT);
    expect(clippedRes.allowed).toBe(false);
    expect(clippedRes.code).toBe("target_outside_viewport");
    expect(clippedRes.subReason).toBe("clipped_by_scroll_container");
  });

  it("refuses occluded controls and incomplete occlusion probes", () => {
    const occluded = reachable(
      makeTarget({
        hitTest: {
          point: { x: 160, y: 98 },
          complete: true,
          topElementId: "floating-inspector-card",
          hitsTargetOrDescendant: false,
          occludingElementIds: ["floating-inspector-card"],
        },
      }),
      [],
      DEFAULT_VIEWPORT,
    );
    expect(occluded.allowed).toBe(false);
    expect(occluded.code).toBe("target_occluded");
    expect(occluded.issueCode).toBe("element_occluded");
    expect(occluded.occludingElementIds).toEqual(["floating-inspector-card"]);

    const missingHitTest = reachable(
      makeTarget({ hitTest: undefined }),
      [],
      DEFAULT_VIEWPORT,
      { requireHitTest: true },
    );
    expect(missingHitTest.allowed).toBe(false);
    expect(missingHitTest.code).toBe("missing_reachability_evidence");

    const erroredHitTest = reachable(
      makeTarget({
        hitTest: {
          point: { x: 160, y: 98 },
          complete: false,
          readError: "frame_navigating",
          hitsTargetOrDescendant: false,
        },
      }),
      [],
      DEFAULT_VIEWPORT,
    );
    expect(erroredHitTest.allowed).toBe(false);
    expect(erroredHitTest.code).toBe("missing_reachability_evidence");
  });

  it("fails closed on missing/invalid reachability evidence and defense-in-depth approval markers", () => {
    expect(reachable(null, [], DEFAULT_VIEWPORT).code).toBe("missing_reachability_evidence");
    expect(reachable(makeTarget(), "not-an-array", DEFAULT_VIEWPORT).code).toBe(
      "missing_reachability_evidence",
    );
    expect(reachable(makeTarget(), [], { width: 0, height: 900 }).code).toBe(
      "missing_reachability_evidence",
    );
    expect(reachable(makeTarget({ evidenceComplete: false }), [], DEFAULT_VIEWPORT).code).toBe(
      "missing_reachability_evidence",
    );
    expect(reachable(makeTarget({ readError: "cdp_error" }), [], DEFAULT_VIEWPORT).code).toBe(
      "missing_reachability_evidence",
    );
    expect(checkElementReachability({ target: null }).code).toBe("missing_reachability_evidence");

    const approvalTarget = reachable(
      makeTarget({ approvalMarker: "approval" }),
      [],
      DEFAULT_VIEWPORT,
    );
    expect(approvalTarget.allowed).toBe(false);
    expect(approvalTarget.code).toBe("approval_under_point");
    expect(approvalTarget.issueCode).toBe("approval_control");

    const unknownApproval = reachable(
      makeTarget({ approvalMarker: "unknown" }),
      [],
      DEFAULT_VIEWPORT,
    );
    expect(unknownApproval.allowed).toBe(false);
    expect(unknownApproval.code).toBe("approval_marker_unknown");
  });
});

// ---------------------------------------------------------------------------
// 3. Combined interact-mode gate (`evaluateClickReachability`)
// ---------------------------------------------------------------------------

describe("evaluateClickReachability (combined fail-closed gate)", () => {
  it("refuses pixel mode without hitStack and element mode without reachability", () => {
    expect(evaluateClickReachability({ mode: "pixel" }).code).toBe("missing_hit_stack");
    expect(evaluateClickReachability({ mode: "element" }).code).toBe(
      "missing_reachability_evidence",
    );
  });

  it("prioritizes approval refusal over reachability refusal when both are present", () => {
    const res = evaluateClickReachability({
      mode: "element",
      hitStack: makeHitSnapshot({
        stack: [
          makeHitEntry({ id: "toast", approvalMarker: "non_approval" }),
          makeHitEntry({ id: "apply-btn", approvalMarker: "approval" }),
        ],
      }),
      reachability: {
        target: makeTarget({ disabled: true }),
        modalStack: [],
        viewport: DEFAULT_VIEWPORT,
      },
    });

    expect(res.allowed).toBe(false);
    expect(res.code).toBe("approval_under_point");
  });

  it("allows when both hit-stack approval and human reachability pass", () => {
    const res = evaluateClickReachability({
      mode: "pixel",
      actionKind: "click",
      requireHitTest: true,
      hitStack: makeHitSnapshot(),
      reachability: {
        target: makeTarget(),
        modalStack: [],
        viewport: DEFAULT_VIEWPORT,
      },
    });
    expect(res.allowed).toBe(true);
    expect(res.code).toBe("allowed");
  });
});

// ---------------------------------------------------------------------------
// 4. Live read-only DOM probes (`collectHitStackProbe`, `collectElementReachabilityProbe`)
// ---------------------------------------------------------------------------

describe("in-page DOM probes in JSDOM (read-only, zero clicks)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps built-in approval markers when callers supply additional markers", () => {
    document.body.innerHTML = '<section data-mutiny-approval="card"><button>Apply</button></section>';
    const button = document.querySelector("button")!;
    for (const approvalMarkerAttrs of [[], ["data-team-approval"]]) {
      const hit = collectHitStackProbe(document, { x: 10, y: 20 }, {
        approvalMarkerAttrs, elementsFromPoint: () => [button, document.body],
      });
      expect(approvalUnderPoint(hit).code).toBe("approval_under_point");
    }
  });

  it("collectHitStackProbe detects toast over Apply button, 3-level approval ancestor, and open shadow root", () => {
    document.body.innerHTML = `
      <div id="toast" role="status">Saved draft</div>
      <section id="approval-card" data-mutiny-approval="card">
        <div id="card-body">
          <div id="card-actions">
            <button id="apply-btn" type="button"><span id="apply-label">Apply</span></button>
          </div>
        </div>
      </section>
      <div id="shadow-host"></div>
      <button id="safe-btn" type="button">Zoom</button>
    `;

    const toast = document.getElementById("toast")!;
    const applyLabel = document.getElementById("apply-label")!;
    const safeBtn = document.getElementById("safe-btn")!;
    const shadowHost = document.getElementById("shadow-host")!;

    const shadow = shadowHost.attachShadow({ mode: "open" });
    const shadowApply = document.createElement("button");
    shadowApply.id = "shadow-apply";
    shadowApply.setAttribute(DATA_MUTINY_APPROVAL_ATTR, "branch");
    shadowApply.textContent = "Approve Branch";
    shadow.appendChild(shadowApply);

    // 1. Toast on top of Apply label (4 ancestors up: apply-btn -> card-actions -> card-body -> approval-card) -> refused.
    const toastOverApply = collectHitStackProbe(
      document,
      { x: 100, y: 100 },
      {
        elementsFromPoint: () => [toast, applyLabel, document.body],
      },
    );
    const toastVerdict = approvalUnderPoint(toastOverApply);
    expect(toastVerdict.allowed).toBe(false);
    expect(toastVerdict.code).toBe("approval_under_point");
    expect(toastVerdict.matched?.stackIndex).toBe(1);
    expect(toastVerdict.matched?.matchedNodeId).toBe("approval-card");
    expect(toastVerdict.matched?.ancestorDepth).toBe(4);
    expect(toastVerdict.matched?.coveredByTopElementId).toBe("toast");

    // 2. Approval control inside open shadow root -> refused.
    const shadowProbe = collectHitStackProbe(
      document,
      { x: 200, y: 200 },
      {
        elementsFromPoint: () => [shadowHost, document.body],
        shadowElementsFromPoint: () => [shadowApply],
      },
    );
    const shadowVerdict = approvalUnderPoint(shadowProbe);
    expect(shadowVerdict.allowed).toBe(false);
    expect(shadowVerdict.code).toBe("approval_under_point");
    expect(shadowVerdict.matched?.relation).toBe("shadow_descendant");
    expect(shadowVerdict.matched?.matchedNodeId).toBe("shadow-apply");

    // 3. Safe button -> allowed.
    const safeProbe = collectHitStackProbe(
      document,
      { x: 50, y: 50 },
      {
        elementsFromPoint: () => [safeBtn, document.body],
        expectedTargetId: "safe-btn",
      },
    );
    expect(approvalUnderPoint(safeProbe).allowed).toBe(true);
  });

  it("collectHitStackProbe fails closed when elementsFromPoint is unavailable or throws", () => {
    const unavailable = collectHitStackProbe(document, { x: 10, y: 10 });
    expect(unavailable.complete).toBe(false);
    expect(approvalUnderPoint(unavailable).code).toBe("missing_hit_stack");

    const throws = collectHitStackProbe(
      document,
      { x: 10, y: 10 },
      {
        elementsFromPoint: () => {
          throw new Error("frame detached");
        },
      },
    );
    expect(throws.complete).toBe(false);
    expect(approvalUnderPoint(throws).code).toBe("missing_hit_stack");
  });

  it("collectElementReachabilityProbe enforces modals, hidden tabs, closed details, disabled fieldsets, inert, scroll clip, and occlusion", () => {
    document.body.innerHTML = `
      <div id="workspace">
        <button id="bg-btn" type="button">Background Button</button>

        <div id="tab-inactive" role="tabpanel" data-state="inactive">
          <input id="hidden-tab-input" type="text" />
        </div>

        <details id="closed-details">
          <summary id="details-summary">More options</summary>
          <input id="details-input" type="text" />
        </details>

        <fieldset id="disabled-fs" disabled>
          <legend><input id="legend-cb" type="checkbox" /></legend>
          <button id="fs-btn" type="button">Disabled Inside Fieldset</button>
        </fieldset>

        <div id="inert-region" inert>
          <button id="inert-btn" type="button">Inert Button</button>
        </div>

        <div id="scroll-box" style="overflow: hidden;">
          <button id="clipped-btn" type="button">Clipped Off</button>
        </div>

        <button id="occluded-btn" type="button">Behind Card</button>
        <div id="occluder-card" style="pointer-events: auto;">Floating Card</div>
      </div>

      <div id="modal-1" data-slot="dialog-content" data-state="open" style="z-index: 80;">
        <button id="modal-1-btn" type="button">Modal 1 Action</button>
      </div>
      <dialog id="modal-2" open style="z-index: 90;">
        <button id="modal-2-btn" type="button">Modal 2 Action</button>
      </dialog>
    `;

    const ids = [
      "bg-btn",
      "hidden-tab-input",
      "details-summary",
      "details-input",
      "legend-cb",
      "fs-btn",
      "inert-btn",
      "clipped-btn",
      "occluded-btn",
      "occluder-card",
      "modal-1-btn",
      "modal-2-btn",
    ];
    for (const id of ids) {
      mockElementRect(document.getElementById(id)!, { x: 100, y: 100, width: 120, height: 32 });
    }
    mockElementRect(document.getElementById("scroll-box")!, {
      x: 0,
      y: 0,
      width: 200,
      height: 80,
    });
    mockElementRect(document.getElementById("clipped-btn")!, {
      x: 10,
      y: 250,
      width: 100,
      height: 30,
    });

    const modal2Btn = document.getElementById("modal-2-btn")!;
    const modal1Btn = document.getElementById("modal-1-btn")!;
    const bgBtn = document.getElementById("bg-btn")!;

    // Stacked modals: modal-2 is topmost, so modal-2-btn is reachable while modal-1-btn and bg-btn are obscured.
    const topModalSnap = collectElementReachabilityProbe(document, modal2Btn, {
      viewport: DEFAULT_VIEWPORT,
      elementsFromPoint: () => [modal2Btn, document.getElementById("modal-2")!],
    });
    expect(checkElementReachability(topModalSnap).allowed).toBe(true);

    const lowerModalSnap = collectElementReachabilityProbe(document, modal1Btn, {
      viewport: DEFAULT_VIEWPORT,
    });
    const lowerModalVerdict = checkElementReachability(lowerModalSnap);
    expect(lowerModalVerdict.allowed).toBe(false);
    expect(lowerModalVerdict.code).toBe("obscured_by_modal");
    expect(lowerModalVerdict.blockingModalId).toBe("modal-2");

    const bgBehindModal = collectElementReachabilityProbe(document, bgBtn, {
      viewport: DEFAULT_VIEWPORT,
    });
    expect(checkElementReachability(bgBehindModal).code).toBe("obscured_by_modal");

    // Remove modals to test non-modal reachability states cleanly.
    document.getElementById("modal-1")!.remove();
    document.getElementById("modal-2")!.remove();

    // Normal visible button -> allowed.
    const bgClear = collectElementReachabilityProbe(document, bgBtn, {
      viewport: DEFAULT_VIEWPORT,
      requireHitTest: true,
      elementsFromPoint: () => [bgBtn, document.body],
    });
    expect(checkElementReachability(bgClear).allowed).toBe(true);

    // Inactive tab panel -> refused.
    const tabSnap = collectElementReachabilityProbe(
      document,
      document.getElementById("hidden-tab-input")!,
      { viewport: DEFAULT_VIEWPORT },
    );
    expect(checkElementReachability(tabSnap).code).toBe("target_not_visible");

    // Closed <details>: <summary> is reachable; body input is refused.
    const summaryEl = document.getElementById("details-summary")!;
    const summarySnap = collectElementReachabilityProbe(document, summaryEl, {
      viewport: DEFAULT_VIEWPORT,
      elementsFromPoint: () => [summaryEl],
    });
    expect(checkElementReachability(summarySnap).allowed).toBe(true);

    const detailsInputSnap = collectElementReachabilityProbe(
      document,
      document.getElementById("details-input")!,
      { viewport: DEFAULT_VIEWPORT },
    );
    expect(checkElementReachability(detailsInputSnap).code).toBe("target_not_visible");

    // Disabled <fieldset>: first <legend> checkbox is reachable; body button is refused.
    const legendCb = document.getElementById("legend-cb")!;
    const legendSnap = collectElementReachabilityProbe(document, legendCb, {
      viewport: DEFAULT_VIEWPORT,
      elementsFromPoint: () => [legendCb],
    });
    expect(checkElementReachability(legendSnap).allowed).toBe(true);

    const fsBtnSnap = collectElementReachabilityProbe(
      document,
      document.getElementById("fs-btn")!,
      { viewport: DEFAULT_VIEWPORT },
    );
    expect(checkElementReachability(fsBtnSnap).code).toBe("target_disabled");

    // Inert region -> refused.
    const inertSnap = collectElementReachabilityProbe(
      document,
      document.getElementById("inert-btn")!,
      { viewport: DEFAULT_VIEWPORT },
    );
    expect(checkElementReachability(inertSnap).code).toBe("target_disabled");

    // Clipped outside scroll container -> refused.
    const clippedSnap = collectElementReachabilityProbe(
      document,
      document.getElementById("clipped-btn")!,
      { viewport: DEFAULT_VIEWPORT },
    );
    expect(checkElementReachability(clippedSnap).code).toBe("target_outside_viewport");

    // Occluded by opaque floating card -> refused.
    const occludedBtn = document.getElementById("occluded-btn")!;
    const occluderCard = document.getElementById("occluder-card")!;
    const occludedSnap = collectElementReachabilityProbe(document, occludedBtn, {
      viewport: DEFAULT_VIEWPORT,
      requireHitTest: true,
      elementsFromPoint: () => [occluderCard, occludedBtn, document.body],
    });
    const occludedVerdict = checkElementReachability(occludedSnap);
    expect(occludedVerdict.allowed).toBe(false);
    expect(occludedVerdict.code).toBe("target_occluded");
    expect(occludedVerdict.occludingElementIds).toEqual(["occluder-card"]);
  });
});

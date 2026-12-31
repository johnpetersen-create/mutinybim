// SPDX-License-Identifier: Apache-2.0
//
// Final slice of permitzip/mutinybim#3499:
// Isolated-world Chrome DevTools Protocol (CDP) page-side reader, send-time
// live check helpers, and read-only headless Chrome session helper.
//
// Guarantees:
// 1. Page-side scripts run ONLY inside a CDP isolated world
//    (`Page.createIsolatedWorld` + `Runtime.evaluate` with `contextId`),
//    never trusting page-injected globals.
// 2. Inspects EVERY element from `document.elementsFromPoint(x, y)` (not just
//    topmost), full ancestor chains, open shadow roots (`shadowRoot.elementsFromPoint`),
//    same-origin iframes (cross-origin iframes fail closed as `"unknown"`), and
//    visible approval-marked elements under the point.
// 3. Collects the full modal stack (`[aria-modal="true"]`, open `<dialog>`,
//    native `:modal` top-layer dialogs, and `bim-ui` / editor dialog layers)
//    plus visibility, disabled/inert, scroll-clip, viewport, and hit-point
//    occlusion facts.
// 4. All policy decisions delegate to `approvalUnderPoint`, `checkElementReachability`,
//    and `evaluateClickReachability` in `./click-reachability`.
// 5. Fails closed (`reason: "read_failed"`, `readFailed: true`, `decision: "refuse"`)
//    if CDP evaluation fails, times out, navigates, throws, or returns malformed data.
// 6. Strictly read-only: NEVER dispatches clicks or mutates the page.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { z } from "zod";
import { checkNavigation, isStrictLoopbackHost, parseStrictNavigationUrl } from "./browser-driver-guard";
import {
  approvalUnderPoint,
  checkElementReachability,
  approvalMarkerNames,
  evaluateClickReachability,
  type CombinedDecisionCode,
  type HitStackApprovalMatch,
  type HitStackApprovalResult,
  type HitStackSnapshot,
  type ModalLayer,
  type Point2D,
  type ReachabilityActionKind,
  type ReachabilityResult,
  type ElementReachabilitySnapshot,
  type ViewportRect,
} from "./click-reachability";

// ---------------------------------------------------------------------------
// 1. Constants & CDP transport interface
// ---------------------------------------------------------------------------

/** Isolated world name used for CDP `Page.createIsolatedWorld`. */
export const ISOLATED_WORLD_NAME = "mutiny_click_reachability_v1" as const;

/** Default CDP Runtime.evaluate timeout in milliseconds. */
export const DEFAULT_CDP_EVAL_TIMEOUT_MS = 5_000;

/** Default ancestry / shadow walk caps inside page-side readers. */
const DEFAULT_MAX_ANCESTRY_DEPTH = 128;
const DEFAULT_MAX_SHADOW_DEPTH = 16;

/** Minimal transport-agnostic CDP client (easy to mock in unit tests or wrap around `ws`). */
export interface CdpClient {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
}

// ---------------------------------------------------------------------------
// 2. Zod schemas for CDP protocol responses (`z.looseObject`)
// ---------------------------------------------------------------------------

const cdpFrameTreeSchema = z.looseObject({
  frameTree: z.looseObject({
    frame: z.looseObject({
      id: z.string().min(1),
      url: z.string().optional(),
    }),
  }),
});

const cdpCreateIsolatedWorldSchema = z.looseObject({
  executionContextId: z.number().int().positive(),
});

const cdpExceptionDetailsSchema = z.looseObject({
  text: z.string().optional(),
  exception: z
    .looseObject({
      description: z.string().optional(),
      value: z.unknown().optional(),
    })
    .optional(),
});

const cdpEvaluateResultSchema = z.looseObject({
  result: z
    .looseObject({
      type: z.string().optional(),
      value: z.unknown().optional(),
      description: z.string().optional(),
    })
    .optional(),
  exceptionDetails: cdpExceptionDetailsSchema.optional(),
});

export interface PageOverviewApprovalNode {
  readonly id: string;
  readonly tagName: string;
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly attribute: string;
  readonly value: string;
  readonly visible: boolean;
}

export interface PageOverviewModalNode {
  readonly id: string;
  readonly tagName: string;
  readonly role?: string | undefined;
  readonly ariaModal?: string | undefined;
  readonly dataSlot?: string | undefined;
  readonly kind: ModalLayer["kind"];
  readonly isApprovalModal: boolean;
  readonly label?: string | undefined;
  readonly topLayerModal: boolean;
  readonly zIndex: number;
}

export interface PageReachabilityOverview {
  readonly url: string;
  readonly title: string;
  readonly viewport: ViewportRect;
  readonly modals: readonly PageOverviewModalNode[];
  readonly approvalElements: readonly PageOverviewApprovalNode[];
  readonly isolatedWorldVerified: boolean;
}

const pageOverviewApprovalNodeSchema: z.ZodType<PageOverviewApprovalNode> =
  z.looseObject({
    id: z.string().min(1),
    tagName: z.string(),
    role: z.string().optional(),
    label: z.string().optional(),
    attribute: z.string(),
    value: z.string(),
    visible: z.boolean(),
  });

const pageOverviewModalNodeSchema: z.ZodType<PageOverviewModalNode> =
  z.looseObject({
    id: z.string().min(1),
    tagName: z.string(),
    role: z.string().optional(),
    ariaModal: z.string().optional(),
    dataSlot: z.string().optional(),
    kind: z.enum([
      "aria_modal",
      "html_dialog_modal",
      "bim_dialog_layer",
      "inert_backdrop",
    ]),
    isApprovalModal: z.boolean(),
    label: z.string().optional(),
    topLayerModal: z.boolean(),
    zIndex: z.number(),
  });

export const pageReachabilityOverviewSchema: z.ZodType<PageReachabilityOverview> =
  z.looseObject({
    url: z.string(),
    title: z.string(),
    viewport: z.looseObject({
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().positive(),
      height: z.number().positive(),
    }),
    modals: z.array(pageOverviewModalNodeSchema),
    approvalElements: z.array(pageOverviewApprovalNodeSchema),
    isolatedWorldVerified: z.boolean(),
  });

// ---------------------------------------------------------------------------
// 3. Shared serializable page-side DOM helpers (runs inside CDP isolated world)
// ---------------------------------------------------------------------------

/**
 * Pure JavaScript helper preamble embedded in each isolated-world reader script.
 * Because CDP executes this inside an isolated world created by
 * `Page.createIsolatedWorld`, page scripts cannot overwrite its prototypes,
 * `document.elementsFromPoint`, `window.getComputedStyle`, or globals.
 */
const PAGE_READER_HELPERS_SOURCE = String.raw`
  const FALSY_MARKERS = new Set(["false", "0", "no", "off", "none"]);

  function isTruthyMarker(raw) {
    if (raw === null || raw === undefined) return false;
    const norm = String(raw).trim().toLowerCase();
    if (norm.length === 0) return true;
    return !FALSY_MARKERS.has(norm);
  }

  function createIdRegistry() {
    const map = new WeakMap();
    let seq = 1;
    return function getId(el) {
      const existing = map.get(el);
      if (existing !== undefined) return existing;
      const domId = el.getAttribute && el.getAttribute("id");
      const trimmedId = domId ? domId.trim() : "";
      const testId = el.getAttribute && el.getAttribute("data-testid");
      const trimmedTestId = testId ? testId.trim() : "";
      const assigned =
        trimmedId.length > 0
          ? trimmedId
          : trimmedTestId.length > 0
            ? "testid:" + trimmedTestId
            : "node_" + String(el.tagName || "el").toLowerCase() + "_" + String(seq++);
      map.set(el, assigned);
      return assigned;
    };
  }

  function readRect(el) {
    try {
      const r = el.getBoundingClientRect();
      return {
        x: Number.isFinite(r.left) ? r.left : 0,
        y: Number.isFinite(r.top) ? r.top : 0,
        width: Number.isFinite(r.width) && r.width > 0 ? r.width : 0,
        height: Number.isFinite(r.height) && r.height > 0 ? r.height : 0,
      };
    } catch {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
  }

  function readLabel(el) {
    try {
      const aria = el.getAttribute("aria-label");
      if (aria && aria.trim()) return aria.trim().slice(0, 120);
      const title = el.getAttribute("title");
      if (title && title.trim()) return title.trim().slice(0, 120);
      const text = el.textContent;
      if (text && text.trim()) return text.replace(/\s+/g, " ").trim().slice(0, 80);
    } catch {
      // ignore
    }
    return undefined;
  }

  function readMarker(el, attrs) {
    try {
      for (let i = 0; i < attrs.length; i += 1) {
        const attr = attrs[i];
        if (el.hasAttribute(attr)) {
          const raw = el.getAttribute(attr);
          if (isTruthyMarker(raw)) {
            return { state: "approval", attribute: attr, value: raw === null ? "" : String(raw) };
          }
        }
      }
      return { state: "non_approval" };
    } catch (err) {
      return {
        state: "unknown",
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function safeComputedStyle(el) {
    try {
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      if (view && typeof view.getComputedStyle === "function") {
        return view.getComputedStyle(el);
      }
    } catch {
      // ignore
    }
    return null;
  }

  function parseOpacityVal(raw) {
    if (!raw || !String(raw).trim()) return 1;
    const n = Number.parseFloat(String(raw));
    return Number.isFinite(n) ? n : 1;
  }

  function nextParent(el) {
    if (el.parentElement !== null && el.parentElement !== undefined) {
      return { parent: el.parentElement, relation: "ancestor" };
    }
    const pn = el.parentNode;
    if (pn && typeof pn === "object" && "host" in pn && pn.host && pn.host.nodeType === 1) {
      return { parent: pn.host, relation: "shadow_host" };
    }
    if (typeof el.getRootNode === "function") {
      const root = el.getRootNode();
      if (root && root !== el.ownerDocument && "host" in root && root.host && root.host.nodeType === 1 && root.host !== el) {
        return { parent: root.host, relation: "shadow_host" };
      }
    }
    try {
      const fe = el.ownerDocument && el.ownerDocument.defaultView && el.ownerDocument.defaultView.frameElement;
      if (fe && fe.nodeType === 1 && fe !== el) {
        return { parent: fe, relation: "iframe_host" };
      }
    } catch {
      // Cross-origin frameElement throws; handled by caller.
    }
    return null;
  }

  function walkAncestry(el, attrs, getId, maxDepth) {
    const ancestors = [];
    const ancestorEls = [];
    const visited = new Set([el]);
    let current = el;
    for (let depth = 0; depth < maxDepth; depth += 1) {
      let next;
      try {
        next = nextParent(current);
      } catch {
        return { ancestors, complete: false, ancestorEls };
      }
      if (next === null) {
        return { ancestors, complete: true, ancestorEls };
      }
      if (visited.has(next.parent)) {
        return { ancestors, complete: false, ancestorEls };
      }
      visited.add(next.parent);
      ancestorEls.push(next.parent);
      const m = readMarker(next.parent, attrs);
      const node = {
        id: getId(next.parent),
        tagName: String(next.parent.tagName || "").toLowerCase(),
        approvalMarker: m.state,
        relation: next.relation,
        shadowRootMode: next.parent.shadowRoot ? "open" : "none",
        rect: readRect(next.parent),
      };
      const role = next.parent.getAttribute("role");
      if (role) node.role = role;
      const label = readLabel(next.parent);
      if (label) node.label = label;
      const testId = next.parent.getAttribute("data-testid");
      if (testId) node.testId = testId;
      if (m.attribute !== undefined) node.approvalMarkerAttribute = m.attribute;
      if (m.value !== undefined) node.approvalMarkerValue = m.value;
      if (m.reason !== undefined) node.approvalMarkerReason = m.reason;
      ancestors.push(node);
      current = next.parent;
    }
    return { ancestors, complete: false, ancestorEls };
  }

  function isVisuallyShown(el, maxDepth) {
    let current = el;
    let depth = 0;
    while (current !== null && depth < maxDepth) {
      depth += 1;
      if (current.hasAttribute && current.hasAttribute("hidden")) return false;
      const st = safeComputedStyle(current);
      if (st !== null) {
        const d = String(st.display || "").trim().toLowerCase();
        const v = String(st.visibility || "").trim().toLowerCase();
        if (d === "none" || v === "hidden" || v === "collapse") return false;
        if (parseOpacityVal(st.opacity) <= 0) return false;
      }
      const next = nextParent(current);
      current = next ? next.parent : null;
    }
    return true;
  }

  function parseZIndexVal(el) {
    const st = safeComputedStyle(el);
    const raw = st ? st.zIndex : "";
    if (!raw || raw === "auto") return 0;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : 0;
  }

  function isTopLayerModal(el) {
    try {
      return typeof el.matches === "function" && el.matches(":modal");
    } catch {
      return false;
    }
  }

  function collectRoots(rootDoc, maxShadowDepth) {
    const roots = [rootDoc];
    const seen = new Set([rootDoc]);
    function walk(root, depth) {
      if (depth >= maxShadowDepth) return;
      let all;
      try {
        all = root.querySelectorAll("*");
      } catch {
        return;
      }
      for (let i = 0; i < all.length; i += 1) {
        const el = all[i];
        if (el && el.shadowRoot && !seen.has(el.shadowRoot)) {
          seen.add(el.shadowRoot);
          roots.push(el.shadowRoot);
          walk(el.shadowRoot, depth + 1);
        }
      }
    }
    walk(rootDoc, 0);
    return roots;
  }

  function collectOpenModals(doc, attrs, getId, maxDepth, maxShadowDepth) {
    const modalSelector = [
      '[aria-modal="true"]',
      'dialog[open]',
      '[data-slot="dialog-content"][data-state="open"]',
      '[data-slot="alert-dialog-content"][data-state="open"]',
      '[data-bim-dialog-layer][data-state="open"]',
      '[data-mutiny-dialog-layer][data-state="open"]',
    ].join(", ");

    const roots = collectRoots(doc, maxShadowDepth);
    const seen = new Set();
    const collected = [];
    let order = 0;

    for (let r = 0; r < roots.length; r += 1) {
      let candidates;
      try {
        candidates = roots[r].querySelectorAll(modalSelector);
      } catch {
        continue;
      }
      for (let i = 0; i < candidates.length; i += 1) {
        const el = candidates[i];
        if (!el || seen.has(el)) continue;
        seen.add(el);
        if (!isVisuallyShown(el, maxDepth)) continue;
        const dataState = el.getAttribute("data-state");
        if (dataState && dataState.trim().toLowerCase() === "closed") continue;
        const tag = String(el.tagName || "").toLowerCase();
        const ariaModalRaw = el.getAttribute("aria-modal");
        if (tag === "dialog" && ariaModalRaw && ariaModalRaw.trim().toLowerCase() === "false") {
          continue;
        }
        const topLayerModal = isTopLayerModal(el);
        // Non-modal <dialog open> without :modal and without aria-modal="true" is still treated as modal
        // if open unless explicitly aria-modal="false", matching Slice 1's modal detection.
        let kind = "aria_modal";
        const dataSlot = el.getAttribute("data-slot");
        if (tag === "dialog") {
          kind = "html_dialog_modal";
        } else if (
          dataSlot === "dialog-content" ||
          dataSlot === "alert-dialog-content" ||
          el.hasAttribute("data-bim-dialog-layer") ||
          el.hasAttribute("data-mutiny-dialog-layer")
        ) {
          kind = "bim_dialog_layer";
        }
        const m = readMarker(el, attrs);
        const zIndex = parseZIndexVal(el);
        const label = readLabel(el);
        const layer = {
          id: getId(el),
          kind,
          open: true,
          isApprovalModal: m.state === "approval",
          zIndex,
        };
        if (label !== undefined) layer.label = label;
        collected.push({
          order: order++,
          topLayerModal,
          layer,
          el,
          tagName: tag,
          role: el.getAttribute("role") || undefined,
          ariaModal: ariaModalRaw || undefined,
          dataSlot: dataSlot || undefined,
        });
      }
    }

    // Sort: non-top-layer first (by zIndex asc, then DOM order), then native top-layer :modal dialogs (by DOM/stack order).
    collected.sort(function (a, b) {
      if (a.topLayerModal !== b.topLayerModal) {
        return a.topLayerModal ? 1 : -1;
      }
      if (!a.topLayerModal) {
        const za = a.layer.zIndex || 0;
        const zb = b.layer.zIndex || 0;
        if (za !== zb) return za - zb;
      }
      return a.order - b.order;
    });

    return collected;
  }

  function queryTargetWithShadow(doc, selector, shadowHostSelectors) {
    let root = doc;
    if (Array.isArray(shadowHostSelectors) && shadowHostSelectors.length > 0) {
      for (let i = 0; i < shadowHostSelectors.length; i += 1) {
        const host = root.querySelector(shadowHostSelectors[i]);
        if (!host || !host.shadowRoot) return null;
        root = host.shadowRoot;
      }
      return root.querySelector(selector);
    }
    if (selector.indexOf(">>>") !== -1) {
      const parts = selector.split(">>>").map(function (s) { return s.trim(); }).filter(Boolean);
      for (let i = 0; i < parts.length; i += 1) {
        const found = root.querySelector(parts[i]);
        if (!found) return null;
        if (i < parts.length - 1) {
          if (!found.shadowRoot) return null;
          root = found.shadowRoot;
        } else {
          return found;
        }
      }
      return null;
    }
    return root.querySelector(selector);
  }
`;

// ---------------------------------------------------------------------------
// 4. Page-side script builders (pure, serializable, read-only)
// ---------------------------------------------------------------------------

export interface HitStackReaderScriptOptions {
  readonly point: Point2D;
  readonly approvalMarkerAttrs?: readonly string[] | undefined;
  readonly captureId?: string | undefined;
  readonly expectedTargetId?: string | undefined;
  readonly expectedCaptureId?: string | undefined;
  readonly safetyMarginPx?: number | undefined;
  readonly maxAncestryDepth?: number | undefined;
  readonly maxShadowDepth?: number | undefined;
}

/**
 * Builds a self-contained read-only JavaScript expression that collects a
 * `HitStackSnapshot` at `options.point` inside a CDP isolated world.
 */
export function buildHitStackReaderScript(
  options: HitStackReaderScriptOptions,
): string {
  const config = {
    point: { x: options.point.x, y: options.point.y },
    attrs: approvalMarkerNames(options.approvalMarkerAttrs),
    captureId: options.captureId,
    expectedTargetId: options.expectedTargetId,
    expectedCaptureId: options.expectedCaptureId,
    safetyMarginPx: options.safetyMarginPx,
    maxAncestryDepth: options.maxAncestryDepth ?? DEFAULT_MAX_ANCESTRY_DEPTH,
    maxShadowDepth: options.maxShadowDepth ?? DEFAULT_MAX_SHADOW_DEPTH,
  };

  return `(() => {
  "use strict";
  const cfg = ${JSON.stringify(config)};
  ${PAGE_READER_HELPERS_SOURCE}

  const getId = createIdRegistry();
  const baseMeta = {};
  if (cfg.captureId !== undefined) baseMeta.captureId = cfg.captureId;
  if (cfg.expectedTargetId !== undefined) baseMeta.expectedTargetId = cfg.expectedTargetId;
  if (cfg.expectedCaptureId !== undefined) baseMeta.expectedCaptureId = cfg.expectedCaptureId;
  if (cfg.safetyMarginPx !== undefined) baseMeta.safetyMarginPx = cfg.safetyMarginPx;

  if (!Number.isFinite(cfg.point.x) || !Number.isFinite(cfg.point.y)) {
    return Object.assign({ point: { x: 0, y: 0 }, stack: [], complete: false, readError: "invalid_point_coordinates" }, baseMeta);
  }

  if (typeof document.elementsFromPoint !== "function") {
    return Object.assign({ point: cfg.point, stack: [], complete: false, readError: "elementsFromPoint_unavailable" }, baseMeta);
  }

  function buildEntry(el, pt, shadowDepth) {
    const m = readMarker(el, cfg.attrs);
    const anc = walkAncestry(el, cfg.attrs, getId, cfg.maxAncestryDepth);
    const st = safeComputedStyle(el);
    const pointerEvents = st && st.pointerEvents ? st.pointerEvents : undefined;
    const opacity = parseOpacityVal(st ? st.opacity : undefined);
    let effectiveMarker = m.state;
    let effectiveReason = m.reason;
    let shadowHits;

    if (el.shadowRoot !== null && el.shadowRoot !== undefined) {
      if (shadowDepth >= cfg.maxShadowDepth) {
        if (effectiveMarker !== "approval") {
          effectiveMarker = "unknown";
          effectiveReason = "max_shadow_depth_exceeded";
        }
      } else if (typeof el.shadowRoot.elementsFromPoint === "function") {
        try {
          const hits = el.shadowRoot.elementsFromPoint(pt.x, pt.y);
          const nested = [];
          for (let i = 0; i < hits.length; i += 1) {
            if (hits[i] === el) continue;
            nested.push(buildEntry(hits[i], pt, shadowDepth + 1));
          }
          if (nested.length > 0) shadowHits = nested;
        } catch (err) {
          if (effectiveMarker !== "approval") {
            effectiveMarker = "unknown";
            effectiveReason = err instanceof Error ? "shadow_probe_error:" + err.message : "shadow_probe_error";
          }
        }
      }
    }

    if (String(el.tagName || "").toLowerCase() === "iframe") {
      try {
        const childDoc = el.contentDocument;
        if (!childDoc) {
          if (effectiveMarker !== "approval") {
            effectiveMarker = "unknown";
            effectiveReason = "cross_origin_iframe_unreadable";
          }
        } else if (typeof childDoc.elementsFromPoint === "function") {
          const fr = readRect(el);
          const childPt = { x: pt.x - fr.x, y: pt.y - fr.y };
          const childHits = childDoc.elementsFromPoint(childPt.x, childPt.y);
          const nested = [];
          for (let i = 0; i < childHits.length; i += 1) {
            nested.push(buildEntry(childHits[i], childPt, shadowDepth + 1));
          }
          if (nested.length > 0) {
            shadowHits = shadowHits ? shadowHits.concat(nested) : nested;
          }
        }
      } catch {
        if (effectiveMarker !== "approval") {
          effectiveMarker = "unknown";
          effectiveReason = "cross_origin_iframe_unreadable";
        }
      }
    }

    const entry = {
      id: getId(el),
      tagName: String(el.tagName || "").toLowerCase(),
      approvalMarker: effectiveMarker,
      rect: readRect(el),
      ancestors: anc.ancestors,
      ancestryComplete: anc.complete,
      opacity,
      occludes: pointerEvents !== "none" && opacity > 0,
    };
    const role = el.getAttribute("role");
    if (role) entry.role = role;
    const label = readLabel(el);
    if (label) entry.label = label;
    const testId = el.getAttribute("data-testid");
    if (testId) entry.testId = testId;
    if (m.attribute !== undefined) entry.approvalMarkerAttribute = m.attribute;
    if (m.value !== undefined) entry.approvalMarkerValue = m.value;
    if (effectiveReason !== undefined) entry.approvalMarkerReason = effectiveReason;
    if (pointerEvents !== undefined) entry.pointerEvents = pointerEvents;
    if (shadowHits !== undefined) entry.shadowHits = shadowHits;
    return entry;
  }

  let rawEls;
  try {
    rawEls = document.elementsFromPoint(cfg.point.x, cfg.point.y);
  } catch (err) {
    return Object.assign({
      point: cfg.point,
      stack: [],
      complete: false,
      readError: err instanceof Error ? "elementsFromPoint_error:" + err.message : "elementsFromPoint_error",
    }, baseMeta);
  }

  const stack = [];
  const seenEls = new Set();
  for (let i = 0; i < rawEls.length; i += 1) {
    seenEls.add(rawEls[i]);
    stack.push(buildEntry(rawEls[i], cfg.point, 0));
  }

  // Also inspect visible approval-marked elements (including inside open shadow roots)
  // whose bounding box contains the point even if CSS pointer-events: none hid them
  // from elementsFromPoint during an overlay fade/transition.
  const markerSelector = cfg.attrs.map(function (a) { return "[" + a + "]"; }).join(", ");
  let nearbyApprovalElements;
  const wantMargin = typeof cfg.safetyMarginPx === "number" && cfg.safetyMarginPx > 0;
  if (markerSelector.length > 0) {
    try {
      const roots = collectRoots(document, cfg.maxShadowDepth);
      const nearby = [];
      for (let r = 0; r < roots.length; r += 1) {
        const nodes = roots[r].querySelectorAll(markerSelector);
        for (let j = 0; j < nodes.length; j += 1) {
          const el = nodes[j];
          const m = readMarker(el, cfg.attrs);
          if (m.state === "non_approval") continue;
          if (!isVisuallyShown(el, cfg.maxAncestryDepth)) continue;
          const rect = readRect(el);
          if (rect.width <= 0 || rect.height <= 0) continue;
          const containsPt =
            cfg.point.x >= rect.x &&
            cfg.point.x <= rect.x + rect.width &&
            cfg.point.y >= rect.y &&
            cfg.point.y <= rect.y + rect.height;
          if (containsPt && !seenEls.has(el)) {
            seenEls.add(el);
            stack.push(buildEntry(el, cfg.point, 0));
          }
          if (wantMargin) {
            const node = {
              id: getId(el),
              tagName: String(el.tagName || "").toLowerCase(),
              approvalMarker: m.state,
              relation: "self",
              rect,
            };
            const role = el.getAttribute("role");
            if (role) node.role = role;
            const label = readLabel(el);
            if (label) node.label = label;
            const testId = el.getAttribute("data-testid");
            if (testId) node.testId = testId;
            if (m.attribute !== undefined) node.approvalMarkerAttribute = m.attribute;
            if (m.value !== undefined) node.approvalMarkerValue = m.value;
            if (m.reason !== undefined) node.approvalMarkerReason = m.reason;
            nearby.push(node);
          }
        }
      }
      if (wantMargin) nearbyApprovalElements = nearby;
    } catch {
      return Object.assign({
        point: cfg.point,
        stack,
        complete: false,
        readError: "approval_marker_scan_failed",
      }, baseMeta);
    }
  }

  const out = Object.assign({ point: cfg.point, stack, complete: true }, baseMeta);
  if (nearbyApprovalElements !== undefined) {
    out.nearbyApprovalElements = nearbyApprovalElements;
  }
  return out;
})()`;
}

export interface ElementReachabilityReaderScriptOptions {
  /** CSS selector targeting the element (supports `>>>` to pierce open shadow roots). */
  readonly selector: string;
  /** Optional explicit chain of shadow-host CSS selectors leading to the target's shadow root. */
  readonly shadowHostSelectors?: readonly string[] | undefined;
  readonly approvalMarkerAttrs?: readonly string[] | undefined;
  readonly actionKind?: ReachabilityActionKind | undefined;
  readonly requireHitTest?: boolean | undefined;
  readonly maxAncestryDepth?: number | undefined;
  readonly maxShadowDepth?: number | undefined;
}

/**
 * Builds a self-contained read-only JavaScript expression that collects an
 * `ElementReachabilitySnapshot` for `options.selector` inside a CDP isolated world.
 */
export function buildElementReachabilityReaderScript(
  options: ElementReachabilityReaderScriptOptions,
): string {
  const config = {
    selector: options.selector,
    shadowHostSelectors: options.shadowHostSelectors
      ? [...options.shadowHostSelectors]
      : undefined,
    attrs: approvalMarkerNames(options.approvalMarkerAttrs),
    actionKind: options.actionKind,
    requireHitTest: options.requireHitTest,
    maxAncestryDepth: options.maxAncestryDepth ?? DEFAULT_MAX_ANCESTRY_DEPTH,
    maxShadowDepth: options.maxShadowDepth ?? DEFAULT_MAX_SHADOW_DEPTH,
  };

  return `(() => {
  "use strict";
  const cfg = ${JSON.stringify(config)};
  ${PAGE_READER_HELPERS_SOURCE}

  const getId = createIdRegistry();
  const viewport = {
    x: 0,
    y: 0,
    width: window.innerWidth > 0 ? window.innerWidth : (document.documentElement ? document.documentElement.clientWidth : 1024) || 1024,
    height: window.innerHeight > 0 ? window.innerHeight : (document.documentElement ? document.documentElement.clientHeight : 768) || 768,
  };

  const modalEntries = collectOpenModals(document, cfg.attrs, getId, cfg.maxAncestryDepth, cfg.maxShadowDepth);
  const modalStack = modalEntries.map(function (m) { return m.layer; });

  let targetEl = null;
  try {
    targetEl = queryTargetWithShadow(document, cfg.selector, cfg.shadowHostSelectors);
  } catch (err) {
    return {
      target: {
        id: "selector:" + cfg.selector,
        connected: false,
        evidenceComplete: false,
        readError: err instanceof Error ? "invalid_selector:" + err.message : "invalid_selector",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        display: "none",
        visibility: "hidden",
        opacity: 0,
        disabled: false,
        ariaDisabled: false,
        inert: false,
      },
      modalStack,
      viewport,
      options: Object.assign(
        {},
        cfg.actionKind !== undefined ? { actionKind: cfg.actionKind } : {},
        cfg.requireHitTest !== undefined ? { requireHitTest: cfg.requireHitTest } : {}
      ),
    };
  }

  if (!targetEl) {
    return {
      target: {
        id: "selector:" + cfg.selector,
        connected: false,
        evidenceComplete: false,
        readError: "target_not_found",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        display: "none",
        visibility: "hidden",
        opacity: 0,
        disabled: false,
        ariaDisabled: false,
        inert: false,
      },
      modalStack,
      viewport,
      options: Object.assign(
        {},
        cfg.actionKind !== undefined ? { actionKind: cfg.actionKind } : {},
        cfg.requireHitTest !== undefined ? { requireHitTest: cfg.requireHitTest } : {}
      ),
    };
  }

  const targetId = getId(targetEl);
  const selfMarker = readMarker(targetEl, cfg.attrs);
  const anc = walkAncestry(targetEl, cfg.attrs, getId, cfg.maxAncestryDepth);

  let aggregateMarker = selfMarker.state;
  if (aggregateMarker !== "approval") {
    for (let i = 0; i < anc.ancestors.length; i += 1) {
      if (anc.ancestors[i].approvalMarker === "approval") {
        aggregateMarker = "approval";
        break;
      }
      if (anc.ancestors[i].approvalMarker === "unknown") {
        aggregateMarker = "unknown";
      }
    }
  }
  if (!anc.complete && aggregateMarker !== "approval") {
    aggregateMarker = "unknown";
  }

  const st = safeComputedStyle(targetEl);
  const display = (st && st.display) || "block";
  const visibility = (st && st.visibility) || "visible";
  const opacity = parseOpacityVal(st ? st.opacity : undefined);
  const rect = readRect(targetEl);

  let hiddenAttr = targetEl.hasAttribute("hidden");
  let ariaHidden = String(targetEl.getAttribute("aria-hidden") || "").trim().toLowerCase() === "true";
  let ancestorHidden = false;
  let inClosedDetails = false;
  let inHiddenTabPanel = false;
  let inCollapsedPanel = false;
  let inDisabledFieldset = false;
  let inert = targetEl.hasAttribute("inert") || Boolean(targetEl.inert === true);
  let ariaDisabled = String(targetEl.getAttribute("aria-disabled") || "").trim().toLowerCase() === "true";
  const scrollClips = [];

  function checkTabOrCollapsed(el) {
    const role = String(el.getAttribute("role") || "").trim().toLowerCase();
    const ds = String(el.getAttribute("data-state") || "").trim().toLowerCase();
    if (role === "tabpanel") {
      const est = safeComputedStyle(el);
      if (
        el.hasAttribute("hidden") ||
        String(el.getAttribute("aria-hidden") || "").trim().toLowerCase() === "true" ||
        ds === "inactive" ||
        (est && String(est.display || "").trim().toLowerCase() === "none")
      ) {
        inHiddenTabPanel = true;
      }
    }
    if (
      ds === "collapsed" ||
      String(el.getAttribute("data-collapsed") || "").trim().toLowerCase() === "true"
    ) {
      inCollapsedPanel = true;
    }
  }

  function isInsideFirstLegend(el, fieldset) {
    for (let i = 0; i < fieldset.children.length; i += 1) {
      const child = fieldset.children[i];
      if (String(child.tagName || "").toLowerCase() === "legend") {
        return child === el || child.contains(el);
      }
    }
    return false;
  }

  function isInsideDirectSummary(el, details) {
    for (let i = 0; i < details.children.length; i += 1) {
      const child = details.children[i];
      if (String(child.tagName || "").toLowerCase() === "summary") {
        return child === el || child.contains(el);
      }
    }
    return false;
  }

  function isOverflowClip(val) {
    if (!val) return false;
    const norm = String(val).trim().toLowerCase();
    return norm === "hidden" || norm === "clip" || norm === "scroll" || norm === "auto";
  }

  function intersect(a, b) {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.width, b.x + b.width);
    const bottom = Math.min(a.y + a.height, b.y + b.height);
    const w = right - left;
    const h = bottom - top;
    if (w <= 0 || h <= 0) return null;
    return { x: left, y: top, width: w, height: h };
  }

  function isTargetOrDescendant(candidate, target) {
    if (candidate === target) return true;
    if (target.contains(candidate)) return true;
    if (String(candidate.tagName || "").toLowerCase() === "label") {
      const htmlFor = candidate.getAttribute("for");
      const tid = target.getAttribute("id");
      if (htmlFor && tid && htmlFor === tid) return true;
      if (candidate.contains(target)) return true;
    }
    let cur = candidate;
    let guard = 0;
    while (cur !== null && guard < cfg.maxAncestryDepth) {
      guard += 1;
      if (cur === target) return true;
      const next = nextParent(cur);
      cur = next ? next.parent : null;
    }
    return false;
  }

  checkTabOrCollapsed(targetEl);

  for (let i = 0; i < anc.ancestorEls.length; i += 1) {
    const ael = anc.ancestorEls[i];
    if (ael.hasAttribute("hidden")) hiddenAttr = true;
    if (String(ael.getAttribute("aria-hidden") || "").trim().toLowerCase() === "true") ariaHidden = true;
    if (ael.hasAttribute("inert") || Boolean(ael.inert === true)) inert = true;
    if (String(ael.getAttribute("aria-disabled") || "").trim().toLowerCase() === "true") ariaDisabled = true;

    const aTag = String(ael.tagName || "").toLowerCase();
    if (aTag === "details" && !ael.hasAttribute("open")) {
      if (!isInsideDirectSummary(targetEl, ael)) inClosedDetails = true;
    }
    if (aTag === "fieldset" && ael.hasAttribute("disabled")) {
      if (!isInsideFirstLegend(targetEl, ael)) inDisabledFieldset = true;
    }

    checkTabOrCollapsed(ael);

    const ast = safeComputedStyle(ael);
    if (ast !== null) {
      const ad = String(ast.display || "").trim().toLowerCase();
      const av = String(ast.visibility || "").trim().toLowerCase();
      if (ad === "none" || av === "hidden" || av === "collapse" || parseOpacityVal(ast.opacity) <= 0) {
        ancestorHidden = true;
      }
      if (
        aTag !== "html" &&
        aTag !== "body" &&
        (isOverflowClip(ast.overflow) || isOverflowClip(ast.overflowX) || isOverflowClip(ast.overflowY))
      ) {
        const cr = readRect(ael);
        if (cr.width > 0 || cr.height > 0) {
          scrollClips.push(cr);
        }
      }
    }
  }

  const disabled = targetEl.hasAttribute("disabled") || Boolean(targetEl.disabled === true);
  const ancestorIds = anc.ancestors.map(function (a) { return a.id; });

  // Compute clipped visible box and probe hit-point occlusion when visible.
  let clipped = rect.width > 0 && rect.height > 0 ? rect : null;
  if (clipped) {
    for (let i = 0; i < scrollClips.length; i += 1) {
      clipped = intersect(clipped, scrollClips[i]);
      if (!clipped) break;
    }
  }
  const visible = clipped ? intersect(clipped, viewport) : null;

  let hitTest;
  if (visible !== null && typeof document.elementsFromPoint === "function") {
    const cx = visible.x + visible.width / 2;
    const cy = visible.y + visible.height / 2;
    try {
      // Pierce open shadow roots when walking hits at (cx, cy).
      function deepHitsAt(root, x, y, depth) {
        const out = [];
        if (depth >= cfg.maxShadowDepth || typeof root.elementsFromPoint !== "function") return out;
        const list = root.elementsFromPoint(x, y);
        for (let i = 0; i < list.length; i += 1) {
          const item = list[i];
          if (item.shadowRoot && typeof item.shadowRoot.elementsFromPoint === "function") {
            const inner = deepHitsAt(item.shadowRoot, x, y, depth + 1);
            for (let k = 0; k < inner.length; k += 1) {
              if (inner[k] !== item) out.push(inner[k]);
            }
          }
          out.push(item);
        }
        return out;
      }

      const hits = deepHitsAt(document, cx, cy, 0);
      const occluders = [];
      let topBlocking;
      for (let i = 0; i < hits.length; i += 1) {
        const h = hits[i];
        const hst = safeComputedStyle(h);
        const pe = hst ? String(hst.pointerEvents || "").trim().toLowerCase() : "";
        if (pe === "none") continue;
        if (topBlocking === undefined) topBlocking = h;
        if (isTargetOrDescendant(h, targetEl)) break;
        occluders.push(getId(h));
      }
      const hitsTarget = topBlocking !== undefined && isTargetOrDescendant(topBlocking, targetEl);
      hitTest = {
        point: { x: cx, y: cy },
        complete: true,
        hitsTargetOrDescendant: hitsTarget,
        occludingElementIds: hitsTarget ? [] : occluders,
      };
      if (topBlocking !== undefined) hitTest.topElementId = getId(topBlocking);
    } catch (err) {
      hitTest = {
        point: { x: cx, y: cy },
        complete: false,
        readError: err instanceof Error ? err.message : String(err),
        hitsTargetOrDescendant: false,
      };
    }
  } else if (cfg.requireHitTest && visible !== null) {
    hitTest = {
      point: { x: visible.x + visible.width / 2, y: visible.y + visible.height / 2 },
      complete: false,
      readError: "elementsFromPoint_unavailable",
      hitsTargetOrDescendant: false,
    };
  }

  const targetOut = {
    id: targetId,
    tagName: String(targetEl.tagName || "").toLowerCase(),
    connected: Boolean(targetEl.isConnected),
    evidenceComplete: anc.complete,
    approvalMarker: aggregateMarker,
    rect,
    display,
    visibility,
    opacity,
    disabled,
    ariaDisabled,
    inert,
    inDisabledFieldset,
    hiddenAttr,
    ariaHidden,
    ancestorHidden,
    inClosedDetails,
    inHiddenTabPanel,
    inCollapsedPanel,
    ancestorIds,
    scrollClips,
  };
  const role = targetEl.getAttribute("role");
  if (role) targetOut.role = role;
  const label = readLabel(targetEl);
  if (label) targetOut.label = label;
  if (hitTest !== undefined) targetOut.hitTest = hitTest;

  const optsOut = {};
  if (cfg.actionKind !== undefined) optsOut.actionKind = cfg.actionKind;
  if (cfg.requireHitTest !== undefined) optsOut.requireHitTest = cfg.requireHitTest;

  return {
    target: targetOut,
    modalStack,
    viewport,
    options: optsOut,
  };
})()`;
}

export interface PageOverviewReaderScriptOptions {
  readonly approvalMarkerAttrs?: readonly string[] | undefined;
  readonly maxAncestryDepth?: number | undefined;
  readonly maxShadowDepth?: number | undefined;
}

/**
 * Builds a read-only isolated-world reader summarizing active modals,
 * approval-marked controls, and viewport geometry on the live page.
 */
export function buildPageOverviewReaderScript(
  options: PageOverviewReaderScriptOptions = {},
): string {
  const config = {
    attrs: approvalMarkerNames(options.approvalMarkerAttrs),
    maxAncestryDepth: options.maxAncestryDepth ?? DEFAULT_MAX_ANCESTRY_DEPTH,
    maxShadowDepth: options.maxShadowDepth ?? DEFAULT_MAX_SHADOW_DEPTH,
  };

  return `(() => {
  "use strict";
  const cfg = ${JSON.stringify(config)};
  ${PAGE_READER_HELPERS_SOURCE}

  const getId = createIdRegistry();
  const viewport = {
    x: 0,
    y: 0,
    width: window.innerWidth > 0 ? window.innerWidth : 1024,
    height: window.innerHeight > 0 ? window.innerHeight : 768,
  };
  const modalEntries = collectOpenModals(document, cfg.attrs, getId, cfg.maxAncestryDepth, cfg.maxShadowDepth);
  const modals = modalEntries.map(function (m) {
    const out = {
      id: m.layer.id,
      tagName: m.tagName,
      kind: m.layer.kind,
      isApprovalModal: Boolean(m.layer.isApprovalModal),
      topLayerModal: m.topLayerModal,
      zIndex: m.layer.zIndex || 0,
    };
    if (m.role !== undefined) out.role = m.role;
    if (m.ariaModal !== undefined) out.ariaModal = m.ariaModal;
    if (m.dataSlot !== undefined) out.dataSlot = m.dataSlot;
    if (m.layer.label !== undefined) out.label = m.layer.label;
    return out;
  });

  const approvalElements = [];
  const markerSelector = cfg.attrs.map(function (a) { return "[" + a + "]"; }).join(", ");
  if (markerSelector.length > 0) {
    const roots = collectRoots(document, cfg.maxShadowDepth);
    for (let r = 0; r < roots.length; r += 1) {
      const nodes = roots[r].querySelectorAll(markerSelector);
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        const m = readMarker(el, cfg.attrs);
        if (m.state !== "approval") continue;
        const rect = readRect(el);
        const visible = isVisuallyShown(el, cfg.maxAncestryDepth) && rect.width > 0 && rect.height > 0;
        const item = {
          id: getId(el),
          tagName: String(el.tagName || "").toLowerCase(),
          attribute: m.attribute || cfg.attrs[0],
          value: m.value || "",
          visible,
        };
        const role = el.getAttribute("role");
        if (role) item.role = role;
        const label = readLabel(el);
        if (label) item.label = label;
        approvalElements.push(item);
      }
    }
  }

  return {
    url: String(document.URL || ""),
    title: String(document.title || ""),
    viewport,
    modals,
    approvalElements,
    // Main-world injected sentinel must never bleed into this isolated world.
    isolatedWorldVerified: typeof globalThis.__mutinyMainWorldPoison === "undefined",
  };
})()`;
}

// ---------------------------------------------------------------------------
// 5. Isolated-world CDP execution (always fail closed)
// ---------------------------------------------------------------------------

export interface IsolatedWorldEvalOptions {
  /** Optional CDP frame ID; resolved via `Page.getFrameTree` when omitted. */
  readonly frameId?: string | undefined;
  /** Isolated world name (default `ISOLATED_WORLD_NAME`). */
  readonly worldName?: string | undefined;
  /** Timeout in milliseconds for `Runtime.evaluate` (default 5000). */
  readonly timeoutMs?: number | undefined;
}

export type IsolatedWorldEvalResult =
  | {
      readonly ok: true;
      readonly value: unknown;
      readonly frameId: string;
      readonly executionContextId: number;
      readonly worldName: string;
    }
  | {
      readonly ok: false;
      readonly reason: "read_failed";
      readonly error: string;
      readonly frameId?: string | undefined;
      readonly worldName: string;
    };

/**
 * Evaluates a read-only expression strictly inside a fresh CDP isolated world
 * (`Page.createIsolatedWorld` + `Runtime.evaluate({ contextId })`).
 * Fails closed on any CDP error, exception, timeout, or schema mismatch.
 */
export async function evaluateInIsolatedWorld(
  client: CdpClient,
  expression: string,
  options: IsolatedWorldEvalOptions = {},
): Promise<IsolatedWorldEvalResult> {
  const worldName = options.worldName ?? ISOLATED_WORLD_NAME;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CDP_EVAL_TIMEOUT_MS;
  let frameId = options.frameId;

  try {
    if (!frameId) {
      const rawTree = await client.send("Page.getFrameTree");
      const parsedTree = cdpFrameTreeSchema.safeParse(rawTree);
      if (!parsedTree.success) {
        return {
          ok: false,
          reason: "read_failed",
          error: "cdp_frame_tree_invalid",
          worldName,
        };
      }
      frameId = parsedTree.data.frameTree.frame.id;
    }

    const rawWorld = await client.send("Page.createIsolatedWorld", {
      frameId,
      worldName,
    });
    const parsedWorld = cdpCreateIsolatedWorldSchema.safeParse(rawWorld);
    if (!parsedWorld.success) {
      return {
        ok: false,
        reason: "read_failed",
        error: "cdp_isolated_world_creation_failed",
        frameId,
        worldName,
      };
    }

    const executionContextId = parsedWorld.data.executionContextId;
    const rawEval = await client.send("Runtime.evaluate", {
      expression,
      contextId: executionContextId,
      returnByValue: true,
      awaitPromise: false,
      timeout: timeoutMs,
    });

    const parsedEval = cdpEvaluateResultSchema.safeParse(rawEval);
    if (!parsedEval.success) {
      return {
        ok: false,
        reason: "read_failed",
        error: "cdp_evaluate_response_invalid",
        frameId,
        worldName,
      };
    }

    if (parsedEval.data.exceptionDetails !== undefined) {
      const desc =
        parsedEval.data.exceptionDetails.exception?.description ??
        parsedEval.data.exceptionDetails.text ??
        "runtime_exception";
      return {
        ok: false,
        reason: "read_failed",
        error: `cdp_script_exception:${desc}`,
        frameId,
        worldName,
      };
    }

    if (
      parsedEval.data.result === undefined ||
      parsedEval.data.result.value === undefined
    ) {
      return {
        ok: false,
        reason: "read_failed",
        error: "cdp_evaluate_missing_value",
        frameId,
        worldName,
      };
    }

    return {
      ok: true,
      value: parsedEval.data.result.value,
      frameId,
      executionContextId,
      worldName,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: "read_failed",
      error: `cdp_transport_error:${msg}`,
      ...(frameId !== undefined ? { frameId } : {}),
      worldName,
    };
  }
}

// ---------------------------------------------------------------------------
// 6. Send-time live check helpers (fail closed + structured trace)
// ---------------------------------------------------------------------------

export interface CdpCheckTrace {
  readonly checkedAt: string;
  readonly isolatedWorldName: string;
  readonly frameId?: string | undefined;
  readonly executionContextId?: number | undefined;
  readonly readFailed: boolean;
  readonly reason?: "read_failed" | undefined;
  readonly cdpError?: string | undefined;
  /** Matched approval element in the hit stack, if any. */
  readonly matched?: HitStackApprovalMatch | undefined;
  /** Blocking topmost modal ID, if refused for modal containment. */
  readonly blockingModalId?: string | undefined;
  readonly stackLength?: number | undefined;
  readonly modalCount?: number | undefined;
}

export interface CdpClickPointCheckResult {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly reason?: "read_failed" | undefined;
  readonly result: HitStackApprovalResult;
  readonly snapshot?: HitStackSnapshot | undefined;
  readonly trace: CdpCheckTrace;
}

export interface CdpElementReachabilityCheckResult {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly reason?: "read_failed" | undefined;
  readonly result: ReachabilityResult;
  readonly snapshot?: ElementReachabilitySnapshot | undefined;
  readonly trace: CdpCheckTrace;
}

export interface CdpLiveClickCheckResult {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly code: CombinedDecisionCode;
  readonly reason?: "read_failed" | undefined;
  readonly detail: string;
  readonly hitStack?: CdpClickPointCheckResult | undefined;
  readonly reachability?: CdpElementReachabilityCheckResult | undefined;
  readonly trace: CdpCheckTrace;
}

export interface CheckClickPointViaCdpOptions
  extends Omit<HitStackReaderScriptOptions, "point">,
    IsolatedWorldEvalOptions {}

/**
 * Send-time live pixel-click check over CDP.
 *
 * Reads every element under `point` in an isolated world, validates via Zod,
 * runs `approvalUnderPoint`, records which element in the hit stack matched in
 * `trace`, and fails closed with `reason: "read_failed"` on any CDP/page error.
 * Read-only: never clicks anything.
 */
export async function checkClickPointViaCdp(
  client: CdpClient,
  point: Point2D,
  options: CheckClickPointViaCdpOptions = {},
): Promise<CdpClickPointCheckResult> {
  const checkedAt = new Date().toISOString();
  const script = buildHitStackReaderScript({
    point,
    approvalMarkerAttrs: options.approvalMarkerAttrs,
    captureId: options.captureId,
    expectedTargetId: options.expectedTargetId,
    expectedCaptureId: options.expectedCaptureId,
    safetyMarginPx: options.safetyMarginPx,
    maxAncestryDepth: options.maxAncestryDepth,
    maxShadowDepth: options.maxShadowDepth,
  });

  const evalRes = await evaluateInIsolatedWorld(client, script, {
    frameId: options.frameId,
    worldName: options.worldName,
    timeoutMs: options.timeoutMs,
  });

  if (!evalRes.ok) {
    const failedResult: HitStackApprovalResult = {
      allowed: false,
      decision: "refuse",
      code: "missing_hit_stack",
      policyReason: "evidence_unknown",
      detail: `Refused pixel click at (${point.x}, ${point.y}): live CDP hit-stack read failed (${evalRes.error}).`,
      inspectedCount: 0,
    };
    return {
      allowed: false,
      decision: "refuse",
      reason: "read_failed",
      result: failedResult,
      trace: {
        checkedAt,
        isolatedWorldName: evalRes.worldName,
        ...(evalRes.frameId !== undefined ? { frameId: evalRes.frameId } : {}),
        readFailed: true,
        reason: "read_failed",
        cdpError: evalRes.error,
      },
    };
  }

  const result = approvalUnderPoint(evalRes.value);
  const rawObj =
    typeof evalRes.value === "object" && evalRes.value !== null
      ? (evalRes.value as HitStackSnapshot)
      : undefined;
  const readFailed =
    !result.allowed &&
    result.code === "missing_hit_stack" &&
    (rawObj === undefined || rawObj.readError !== undefined || !rawObj.complete);

  return {
    allowed: result.allowed,
    decision: result.decision,
    ...(readFailed ? { reason: "read_failed" as const } : {}),
    result,
    ...(rawObj !== undefined ? { snapshot: rawObj } : {}),
    trace: {
      checkedAt,
      isolatedWorldName: evalRes.worldName,
      frameId: evalRes.frameId,
      executionContextId: evalRes.executionContextId,
      readFailed,
      ...(readFailed ? { reason: "read_failed" as const } : {}),
      ...(rawObj?.readError ? { cdpError: rawObj.readError } : {}),
      ...(result.matched !== undefined ? { matched: result.matched } : {}),
      ...(Array.isArray(rawObj?.stack) ? { stackLength: rawObj.stack.length } : {}),
    },
  };
}

export interface CheckElementReachabilityViaCdpOptions
  extends Omit<ElementReachabilityReaderScriptOptions, "selector">,
    IsolatedWorldEvalOptions {}

/**
 * Send-time live element reachability check over CDP.
 *
 * Reads live DOM/layout/modal/visibility/disabled/scroll-clip/occlusion facts
 * in an isolated world, validates via Zod, runs `checkElementReachability`,
 * and fails closed with `reason: "read_failed"` on any CDP/page error.
 * Read-only: never clicks or mutates anything.
 */
export async function checkElementReachabilityViaCdp(
  client: CdpClient,
  selector: string,
  options: CheckElementReachabilityViaCdpOptions = {},
): Promise<CdpElementReachabilityCheckResult> {
  const checkedAt = new Date().toISOString();
  const script = buildElementReachabilityReaderScript({
    selector,
    shadowHostSelectors: options.shadowHostSelectors,
    approvalMarkerAttrs: options.approvalMarkerAttrs,
    actionKind: options.actionKind,
    requireHitTest: options.requireHitTest,
    maxAncestryDepth: options.maxAncestryDepth,
    maxShadowDepth: options.maxShadowDepth,
  });

  const evalRes = await evaluateInIsolatedWorld(client, script, {
    frameId: options.frameId,
    worldName: options.worldName,
    timeoutMs: options.timeoutMs,
  });

  if (!evalRes.ok) {
    const failedResult: ReachabilityResult = {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: "read_failed",
      detail: `Refused action on "${selector}": live CDP reachability read failed (${evalRes.error}).`,
      targetId: `selector:${selector}`,
    };
    return {
      allowed: false,
      decision: "refuse",
      reason: "read_failed",
      result: failedResult,
      trace: {
        checkedAt,
        isolatedWorldName: evalRes.worldName,
        ...(evalRes.frameId !== undefined ? { frameId: evalRes.frameId } : {}),
        readFailed: true,
        reason: "read_failed",
        cdpError: evalRes.error,
      },
    };
  }

  const result = checkElementReachability(evalRes.value);
  const rawObj =
    typeof evalRes.value === "object" && evalRes.value !== null
      ? (evalRes.value as ElementReachabilitySnapshot)
      : undefined;
  const readFailed =
    !result.allowed &&
    result.code === "missing_reachability_evidence" &&
    (rawObj === undefined ||
      rawObj.target?.readError !== undefined ||
      rawObj.target?.evidenceComplete === false);

  return {
    allowed: result.allowed,
    decision: result.decision,
    ...(readFailed ? { reason: "read_failed" as const } : {}),
    result,
    ...(rawObj !== undefined ? { snapshot: rawObj } : {}),
    trace: {
      checkedAt,
      isolatedWorldName: evalRes.worldName,
      frameId: evalRes.frameId,
      executionContextId: evalRes.executionContextId,
      readFailed,
      ...(readFailed ? { reason: "read_failed" as const } : {}),
      ...(rawObj?.target?.readError ? { cdpError: rawObj.target.readError } : {}),
      ...(result.blockingModalId !== undefined
        ? { blockingModalId: result.blockingModalId }
        : {}),
      ...(Array.isArray(rawObj?.modalStack)
        ? { modalCount: rawObj.modalStack.length }
        : {}),
    },
  };
}

export interface LiveClickCheckRequest extends IsolatedWorldEvalOptions {
  readonly mode: "pixel" | "element";
  readonly point?: Point2D | undefined;
  readonly selector?: string | undefined;
  readonly shadowHostSelectors?: readonly string[] | undefined;
  readonly actionKind?: ReachabilityActionKind | undefined;
  readonly requireHitTest?: boolean | undefined;
  readonly approvalMarkerAttrs?: readonly string[] | undefined;
  readonly captureId?: string | undefined;
  readonly expectedTargetId?: string | undefined;
  readonly expectedCaptureId?: string | undefined;
  readonly safetyMarginPx?: number | undefined;
}

/**
 * Combined send-time live gate over CDP for pixel or element actions.
 * Delegates policy evaluation to `evaluateClickReachability`.
 */
export async function checkLiveClickViaCdp(
  client: CdpClient,
  request: LiveClickCheckRequest,
): Promise<CdpLiveClickCheckResult> {
  const checkedAt = new Date().toISOString();
  const worldName = request.worldName ?? ISOLATED_WORLD_NAME;

  let hitStack: CdpClickPointCheckResult | undefined;
  let reachability: CdpElementReachabilityCheckResult | undefined;

  if (request.mode === "pixel" || request.point !== undefined) {
    if (request.point === undefined) {
      return {
        allowed: false,
        decision: "refuse",
        code: "missing_hit_stack",
        reason: "read_failed",
        detail: "Refused pixel click: point coordinates were not provided.",
        trace: {
          checkedAt,
          isolatedWorldName: worldName,
          readFailed: true,
          reason: "read_failed",
          cdpError: "missing_point",
        },
      };
    }
    hitStack = await checkClickPointViaCdp(client, request.point, {
      frameId: request.frameId,
      worldName,
      timeoutMs: request.timeoutMs,
      approvalMarkerAttrs: request.approvalMarkerAttrs,
      captureId: request.captureId,
      expectedTargetId: request.expectedTargetId,
      expectedCaptureId: request.expectedCaptureId,
      safetyMarginPx: request.safetyMarginPx,
    });
    if (!hitStack.allowed) {
      return {
        allowed: false,
        decision: "refuse",
        code: hitStack.result.code === "allowed" ? "missing_hit_stack" : hitStack.result.code,
        ...(hitStack.reason !== undefined ? { reason: hitStack.reason } : {}),
        detail: hitStack.result.detail,
        hitStack,
        trace: hitStack.trace,
      };
    }
  }

  if (request.mode === "element" || request.selector !== undefined) {
    if (request.selector === undefined) {
      return {
        allowed: false,
        decision: "refuse",
        code: "missing_reachability_evidence",
        reason: "read_failed",
        detail: "Refused element action: target selector was not provided.",
        hitStack,
        trace: {
          checkedAt,
          isolatedWorldName: worldName,
          readFailed: true,
          reason: "read_failed",
          cdpError: "missing_selector",
        },
      };
    }
    reachability = await checkElementReachabilityViaCdp(client, request.selector, {
      frameId: request.frameId,
      worldName,
      timeoutMs: request.timeoutMs,
      shadowHostSelectors: request.shadowHostSelectors,
      approvalMarkerAttrs: request.approvalMarkerAttrs,
      actionKind: request.actionKind,
      requireHitTest: request.requireHitTest,
    });
    if (!reachability.allowed) {
      return {
        allowed: false,
        decision: "refuse",
        code:
          reachability.result.code === "reachable"
            ? "missing_reachability_evidence"
            : reachability.result.code,
        ...(reachability.reason !== undefined ? { reason: reachability.reason } : {}),
        detail: reachability.result.detail,
        hitStack,
        reachability,
        trace: reachability.trace,
      };
    }
  }

  const combined = evaluateClickReachability({
    mode: request.mode,
    actionKind: request.actionKind,
    requireHitTest: request.requireHitTest,
    ...(hitStack?.snapshot !== undefined ? { hitStack: hitStack.snapshot } : {}),
    ...(reachability?.snapshot !== undefined
      ? { reachability: reachability.snapshot }
      : {}),
  });

  const primaryTrace = reachability?.trace ?? hitStack?.trace ?? {
    checkedAt,
    isolatedWorldName: worldName,
    readFailed: false,
  };

  return {
    allowed: combined.allowed,
    decision: combined.decision,
    code: combined.code,
    detail: combined.detail,
    hitStack,
    reachability,
    trace: primaryTrace,
  };
}

/**
 * Inspects active modals, approval markers, and viewport in an isolated world.
 * Useful for diagnostics and CLI inspection of live pages such as Showcase.
 */
export async function inspectPageReachabilityViaCdp(
  client: CdpClient,
  options: PageOverviewReaderScriptOptions & IsolatedWorldEvalOptions = {},
): Promise<
  | { readonly ok: true; readonly overview: PageReachabilityOverview; readonly frameId: string; readonly worldName: string }
  | { readonly ok: false; readonly reason: "read_failed"; readonly error: string }
> {
  const script = buildPageOverviewReaderScript({
    approvalMarkerAttrs: options.approvalMarkerAttrs,
    maxAncestryDepth: options.maxAncestryDepth,
    maxShadowDepth: options.maxShadowDepth,
  });

  const evalRes = await evaluateInIsolatedWorld(client, script, {
    frameId: options.frameId,
    worldName: options.worldName,
    timeoutMs: options.timeoutMs,
  });

  if (!evalRes.ok) {
    return { ok: false, reason: "read_failed", error: evalRes.error };
  }

  const parsed = pageReachabilityOverviewSchema.safeParse(evalRes.value);
  if (!parsed.success) {
    return {
      ok: false,
      reason: "read_failed",
      error: `overview_schema_invalid:${parsed.error.issues[0]?.message ?? "invalid"}`,
    };
  }

  return {
    ok: true,
    overview: parsed.data,
    frameId: evalRes.frameId,
    worldName: evalRes.worldName,
  };
}

// ---------------------------------------------------------------------------
// 7. Read-only headless Chrome + WebSocket CDP session helper
// ---------------------------------------------------------------------------

const CHROME_CANDIDATES: readonly string[] = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** Locates a local Chrome/Chromium executable, or returns `null` when unavailable. */
export function discoverChromeBinary(explicitPath?: string): string | null {
  const envCandidates = [
    explicitPath,
    process.env.MUTINY_CHROME_PATH,
    process.env.CHROME_PATH,
  ].filter((v): v is string => typeof v === "string" && v.trim().length > 0);

  for (const candidate of [...envCandidates, ...CHROME_CANDIDATES]) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export interface WebSocketCdpSession extends CdpClient {
  onEvent(method: string, handler: (params: Record<string, unknown>) => void): () => void;
  close(): Promise<void>;
}

const cdpIncomingMessageSchema = z.looseObject({
  id: z.number().int().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z
    .looseObject({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

/** Opens a JSON-RPC CDP WebSocket client to a local Chrome page target. */
export async function createWebSocketCdpClient(
  wsUrl: string,
  connectTimeoutMs = 10_000,
): Promise<WebSocketCdpSession> {
  const parsedUrl = new URL(wsUrl);
  if (
    parsedUrl.hostname !== "127.0.0.1" &&
    parsedUrl.hostname !== "localhost" &&
    parsedUrl.hostname !== "::1"
  ) {
    throw new Error(`Refusing non-loopback CDP WebSocket host: ${parsedUrl.hostname}`);
  }

  const socket = new WebSocket(wsUrl);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error(`Timed out connecting to CDP WebSocket after ${connectTimeoutMs}ms`));
    }, connectTimeoutMs);

    socket.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (val: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  const rejectAll = (reason: string) => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  };

  socket.on("message", (raw) => {
    let decoded: unknown;
    try {
      decoded = JSON.parse(String(raw)) as unknown;
    } catch {
      return;
    }
    const parsed = cdpIncomingMessageSchema.safeParse(decoded);
    if (!parsed.success) return;

    const msg = parsed.data;
    if (msg.id !== undefined) {
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error !== undefined) {
        waiter.reject(
          new Error(
            `CDP error ${msg.error.code ?? "unknown"}: ${msg.error.message ?? "command failed"}`,
          ),
        );
      } else {
        waiter.resolve(msg.result ?? {});
      }
    } else if (msg.method !== undefined) {
      const set = listeners.get(msg.method);
      if (set) {
        const params = msg.params ?? {};
        for (const fn of set) {
          fn(params);
        }
      }
    }
  });

  socket.on("close", () => rejectAll("CDP WebSocket closed"));
  socket.on("error", (err) => rejectAll(`CDP WebSocket error: ${err.message}`));

  return {
    send<T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T> {
      if (socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error("CDP WebSocket is not open"));
      }
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP command "${method}" timed out`));
        }, 15_000);
        pending.set(id, {
          resolve: (val) => resolve(val as T),
          reject,
          timer,
        });
        socket.send(
          JSON.stringify({ id, method, ...(params !== undefined ? { params } : {}) }),
          (err) => {
            if (err) {
              clearTimeout(timer);
              pending.delete(id);
              reject(err);
            }
          },
        );
      });
    },
    onEvent(method, handler) {
      let set = listeners.get(method);
      if (!set) {
        set = new Set();
        listeners.set(method, set);
      }
      set.add(handler);
      return () => {
        set?.delete(handler);
      };
    },
    async close() {
      rejectAll("CDP session closed");
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          socket.once("close", () => {
            clearTimeout(timer);
            resolve();
          });
          socket.close();
        });
      }
    },
  };
}

export interface HeadlessChromeCdpOptions {
  readonly chromePath?: string | undefined;
  readonly viewportWidth?: number | undefined;
  readonly viewportHeight?: number | undefined;
  readonly launchTimeoutMs?: number | undefined;
}

/** Read only after the local fixture has loaded and its committed frame is confirmed. */
export async function navigateReadOnlyFixture(
  client: Pick<WebSocketCdpSession, "send" | "onEvent">, url: string, settleMs: number, timeoutMs = 15_000,
): Promise<void> {
  const requested = parseStrictNavigationUrl(url);
  if (!requested.ok || !isStrictLoopbackHost(requested.host)) {
    throw new Error("Fixture navigation requires a loopback HTTP(S) URL.");
  }
  const loaded = Promise.withResolvers<void>();
  const off = client.onEvent("Page.loadEventFired", () => loaded.resolve());
  const deadline = Promise.withResolvers<never>();
  let settling: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => deadline.reject(new Error("Fixture navigation timed out.")), timeoutMs);
  try {
    const response = await Promise.race([client.send("Page.navigate", { url: requested.href }), deadline.promise]);
    const parsed = z.looseObject({
      frameId: z.string().min(1), errorText: z.string().optional(), isDownload: z.boolean().optional(),
    }).safeParse(response);
    if (!parsed.success || parsed.data.errorText || parsed.data.isDownload) {
      throw new Error("Fixture navigation failed.");
    }
    await Promise.race([loaded.promise, deadline.promise]);
    if (settleMs > 0) {
      const wait = new Promise<void>((resolve) => { settling = setTimeout(resolve, settleMs); });
      await Promise.race([wait, deadline.promise]);
    }
    const frame = cdpFrameTreeSchema.parse(await Promise.race([client.send("Page.getFrameTree"), deadline.promise])).frameTree.frame;
    if (frame.id !== parsed.data.frameId || !frame.url || checkNavigation(frame.url, [requested.origin]).decision !== "follow") {
      throw new Error("Fixture frame did not match the requested origin.");
    }
  } finally {
    clearTimeout(settling);
    clearTimeout(timer);
    off();
  }
}

export interface HeadlessChromeCdpHandle {
  readonly client: WebSocketCdpSession;
  readonly chromePath: string;
  readonly debugPort: number;
  navigate(url: string, waitMs?: number): Promise<void>;
  waitForSelector(selector: string, timeoutMs?: number): Promise<boolean>;
  close(): Promise<void>;
}

const cdpTargetListSchema = z.array(
  z.looseObject({
    type: z.string(),
    webSocketDebuggerUrl: z.string().optional(),
  }),
);

/**
 * Launches a disposable headless Chrome instance bound to `127.0.0.1:0`
 * and connects a read-only CDP page session. Always call `close()` in `finally`.
 */
export async function launchHeadlessChromeCdp(
  options: HeadlessChromeCdpOptions = {},
): Promise<HeadlessChromeCdpHandle> {
  const chromePath = discoverChromeBinary(options.chromePath);
  if (!chromePath) {
    throw new Error(
      "Chrome/Chromium binary not found. Set MUTINY_CHROME_PATH or CHROME_PATH.",
    );
  }

  const width = options.viewportWidth ?? 1440;
  const height = options.viewportHeight ?? 900;
  const launchTimeoutMs = options.launchTimeoutMs ?? 15_000;
  const tempRoot = await realpath(tmpdir());
  const userDataDir = await mkdtemp(path.join(tempRoot, "mutiny-cdp-reachability-"));

  const args = [
    "--headless=new",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-gpu",
    "--disable-sync",
    "--metrics-recording-only",
    "--mute-audio",
    `--window-size=${width},${height}`,
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ];

  const proc: ChildProcess = spawn(chromePath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const cleanupDir = async () => {
    if (
      path.dirname(userDataDir) === tempRoot &&
      path.basename(userDataDir).startsWith("mutiny-cdp-reachability-")
    ) {
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
  };

  let debugPort: number;
  try {
    debugPort = await new Promise<number>((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Headless Chrome did not advertise DevTools port within ${launchTimeoutMs}ms: ${stderrBuf.slice(-400)}`,
          ),
        );
      }, launchTimeoutMs);

      const onData = (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
        const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderrBuf);
        if (match && match[1]) {
          clearTimeout(timer);
          resolve(Number.parseInt(match[1], 10));
        }
      };

      proc.stderr?.on("data", onData);
      proc.once("exit", (code, signal) => {
        clearTimeout(timer);
        reject(
          new Error(
            `Headless Chrome exited early (code=${code}, signal=${signal}): ${stderrBuf.slice(-400)}`,
          ),
        );
      });
      proc.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  } catch (err) {
    proc.kill("SIGKILL");
    await cleanupDir();
    throw err;
  }

  let client: WebSocketCdpSession;
  try {
    const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    if (!res.ok) {
      throw new Error(`CDP target discovery failed with HTTP ${res.status}`);
    }
    const targetsRaw = (await res.json()) as unknown;
    const targets = cdpTargetListSchema.parse(targetsRaw);
    const pageTarget = targets.find(
      (t) => t.type === "page" && typeof t.webSocketDebuggerUrl === "string",
    );
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("No page target found in headless Chrome CDP target list.");
    }

    client = await createWebSocketCdpClient(pageTarget.webSocketDebuggerUrl);
    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  } catch (err) {
    proc.kill("SIGKILL");
    await cleanupDir();
    throw err;
  }

  return {
    client,
    chromePath,
    debugPort,
    async navigate(url: string, waitMs = 150) {
      await navigateReadOnlyFixture(client, url, waitMs);
    },
    async waitForSelector(selector: string, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      const expr = `(() => Boolean(document.querySelector(${JSON.stringify(selector)})))()`;
      while (Date.now() < deadline) {
        const res = await evaluateInIsolatedWorld(client, expr, { timeoutMs: 2_000 });
        if (res.ok && res.value === true) {
          return true;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      return false;
    },
    async close() {
      await client.close().catch(() => {});
      if (proc.exitCode === null && !proc.killed) {
        proc.kill("SIGTERM");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (proc.exitCode === null) proc.kill("SIGKILL");
            resolve();
          }, 2_000);
          proc.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await cleanupDir();
    },
  };
}

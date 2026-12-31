// SPDX-License-Identifier: Apache-2.0
//
// Final slice of permitzip/mutinybim#3508:
// Live single-tab hardened Chrome DevTools Protocol (CDP) browser driver.
//
// Enforces every security invariant from `tools/ui/browser-driver-guard.ts`
// against a real Chromium process over loopback CDP:
//   1. Fixed hardened launch (fresh temp profile cleaned up on close, sandbox ON,
//      extensions/plugins/sync/default-apps/background-networking OFF).
//   2. Strictly one active target (popups and new tabs are closed immediately;
//      allowed targets redirect the single active page; disallowed targets emit
//      a trace refusal; prior view tokens are invalidated either way).
//   3. Every navigation and HTTP 30x redirect checked BEFORE completion via
//      `Fetch.requestPaused` (Request + Response stages), `Page.frameRequestedNavigation`,
//      and `Page.frameNavigated`.
//   4. Trusted origin verification via a private isolated world invoking the
//      native `Window.prototype.origin` getter cross-checked against CDP
//      `Page.getFrameTree` (page-script spoofing cannot fool it).
//   5. Downloads strictly denied (`Browser.setDownloadBehavior: "deny"`) with
//      `Browser.downloadWillBegin` recorded as `download_refused`.
//   6. Certificate errors never ignored (`Security.setIgnoreCertificateErrors: false`)
//      and terminate the session immediately (`certificate_error`).
//   7. Zero live-page overlays — debug click markers annotate only the trace
//      screenshot copy/metadata, never mutating the live page DOM.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket, { type RawData } from "ws";
import { z } from "zod";
import {
  BrowserDriverGuardError,
  ISOLATED_WORLD_ORIGIN_EXPRESSION,
  assertHardenedLaunchConfig,
  buildHardenedLaunchConfig,
  checkDebugOverlayTarget,
  checkNavigation,
  createSingleTabController,
  isCertificateInterstitialUrl,
  isStrictLoopbackHost,
  sanitizeUrlForTrace,
  type AllowedOriginsInput,
  type AllowedRemoteDebuggingAddress,
  type BrowserGuardTraceRefusal,
  type ControllerNavigationOutcome,
  type ControllerNewTargetOutcome,
  type DebugOverlayTarget,
  type HardenedLaunchConfig,
  type NavigationEventKind,
  type NewTargetKind,
  type RedirectKind,
  type SingleTabController,
  type SingleTabStateSnapshot,
  type TrustedOriginVerificationResult,
} from "./browser-driver-guard";

// ---------------------------------------------------------------------------
// 1. CDP Transport Abstraction & Zod Wire Validation
// ---------------------------------------------------------------------------

export interface CdpEvent {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId?: string;
}

export type CdpEventListener = (event: CdpEvent) => void;

export interface CdpTransport {
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
  onEvent(listener: CdpEventListener): () => void;
  close(): Promise<void>;
}

const cdpErrorObjectSchema = z.looseObject({
  code: z.number().optional(),
  message: z.string(),
});

const cdpWireMessageSchema = z.looseObject({
  id: z.number().int().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: cdpErrorObjectSchema.optional(),
});

const targetInfoSchema = z.looseObject({
  targetId: z.string().min(1),
  type: z.string(),
  url: z.string().optional(),
  openerId: z.string().optional(),
});

const getTargetsResultSchema = z.looseObject({
  targetInfos: z.array(targetInfoSchema),
});

const attachToTargetResultSchema = z.looseObject({
  sessionId: z.string().min(1),
});

const createTargetResultSchema = z.looseObject({
  targetId: z.string().min(1),
});

const frameTreeResultSchema = z.looseObject({
  frameTree: z.looseObject({
    frame: z.looseObject({
      id: z.string().min(1),
      url: z.string(),
    }),
  }),
});

const isolatedWorldResultSchema = z.looseObject({
  executionContextId: z.number().int(),
});

const runtimeEvaluateResultSchema = z.looseObject({
  result: z
    .looseObject({
      type: z.string().optional(),
      value: z.unknown().optional(),
    })
    .optional(),
  exceptionDetails: z
    .looseObject({
      text: z.string().optional(),
    })
    .optional(),
});

const captureScreenshotResultSchema = z.looseObject({
  data: z.string(),
});

const navigateResultSchema = z.looseObject({
  frameId: z.string().optional(),
  errorText: z.string().optional(),
});

const targetCreatedEventSchema = z.looseObject({
  targetInfo: targetInfoSchema,
});

const windowOpenEventSchema = z.looseObject({
  url: z.string(),
  windowName: z.string().optional(),
  userGesture: z.boolean().optional(),
});

const fetchHeaderSchema = z.looseObject({
  name: z.string(),
  value: z.string(),
});

const fetchRequestPausedEventSchema = z.looseObject({
  requestId: z.string().min(1),
  request: z.looseObject({
    url: z.string(),
  }),
  frameId: z.string().optional(),
  resourceType: z.string().optional(),
  responseStatusCode: z.number().int().optional(),
  responseHeaders: z.array(fetchHeaderSchema).optional(),
  redirectedRequestId: z.string().optional(),
});

const frameRequestedNavigationEventSchema = z.looseObject({
  frameId: z.string(),
  reason: z.string().optional(),
  url: z.string(),
  disposition: z.string().optional(),
});

const frameNavigatedEventSchema = z.looseObject({
  frame: z.looseObject({
    id: z.string(),
    parentId: z.string().optional(),
    url: z.string(),
  }),
});

const downloadWillBeginEventSchema = z.looseObject({
  frameId: z.string().optional(),
  guid: z.string().optional(),
  url: z.string().optional(),
  suggestedFilename: z.string().optional(),
});

const certificateErrorEventSchema = z.looseObject({
  eventId: z.number().int(),
  errorType: z.string(),
  requestURL: z.string(),
});

interface PendingCdpCommand {
  readonly method: string;
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function rawDataToUtf8(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw).toString("utf8");
}

export interface WebSocketCdpTransportOptions {
  readonly commandTimeoutMs?: number;
}

/**
 * Loopback-only WebSocket CDP transport using strict Zod message validation.
 */
export class WebSocketCdpTransport implements CdpTransport {
  private readonly socket: WebSocket;
  private readonly commandTimeoutMs: number;
  private readonly pending = new Map<number, PendingCdpCommand>();
  private readonly listeners = new Set<CdpEventListener>();
  private nextCommandId = 1;
  private closed = false;

  private constructor(socket: WebSocket, commandTimeoutMs: number) {
    this.socket = socket;
    this.commandTimeoutMs = commandTimeoutMs;

    socket.on("message", (raw: RawData) => {
      this.handleMessage(rawDataToUtf8(raw));
    });

    socket.on("close", () => {
      this.closed = true;
      this.rejectAllPending(new Error("CDP WebSocket closed."));
    });

    socket.on("error", (err: Error) => {
      this.closed = true;
      this.rejectAllPending(new Error(`CDP WebSocket error: ${err.message}`));
    });
  }

  static async connect(
    wsUrl: string,
    options: WebSocketCdpTransportOptions = {},
  ): Promise<WebSocketCdpTransport> {
    let parsed: URL;
    try {
      parsed = new URL(wsUrl);
    } catch {
      throw new BrowserDriverGuardError("hardened_launch_violation", "Invalid CDP WebSocket URL.");
    }
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new BrowserDriverGuardError(
        "hardened_launch_violation",
        `CDP WebSocket scheme "${parsed.protocol}" is forbidden.`,
      );
    }
    if (!isStrictLoopbackHost(parsed.hostname.toLowerCase())) {
      throw new BrowserDriverGuardError(
        "hardened_launch_violation",
        `CDP WebSocket host "${parsed.hostname}" is not a strict loopback host.`,
      );
    }

    const commandTimeoutMs = options.commandTimeoutMs ?? 15_000;
    const socket = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      const connectTimer = setTimeout(() => {
        socket.terminate();
        reject(new Error(`Timed out connecting to CDP WebSocket after ${commandTimeoutMs}ms.`));
      }, commandTimeoutMs);

      const onOpen = () => {
        clearTimeout(connectTimer);
        socket.off("error", onError);
        resolve();
      };
      const onError = (err: Error) => {
        clearTimeout(connectTimer);
        socket.off("open", onOpen);
        reject(err);
      };

      socket.once("open", onOpen);
      socket.once("error", onError);
    });

    return new WebSocketCdpTransport(socket, commandTimeoutMs);
  }

  private handleMessage(rawText: string): void {
    let decoded: unknown;
    try {
      decoded = JSON.parse(rawText) as unknown;
    } catch {
      return;
    }

    const parsed = cdpWireMessageSchema.safeParse(decoded);
    if (!parsed.success) return;
    const msg = parsed.data;

    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`));
      } else {
        entry.resolve(msg.result ?? {});
      }
      return;
    }

    if (msg.method !== undefined) {
      const event: CdpEvent = {
        method: msg.method,
        params: msg.params ?? {},
        ...(msg.sessionId !== undefined ? { sessionId: msg.sessionId } : {}),
      };
      for (const listener of [...this.listeners]) {
        try {
          listener(event);
        } catch {
          // Listener errors are isolated so one event consumer never breaks transport dispatch.
        }
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Cannot send CDP ${method}: transport is closed.`));
    }

    const id = this.nextCommandId;
    this.nextCommandId += 1;

    const payload = JSON.stringify({
      id,
      method,
      params,
      ...(sessionId !== undefined ? { sessionId } : {}),
    });

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${this.commandTimeoutMs}ms.`));
      }, this.commandTimeoutMs);

      this.pending.set(id, { method, resolve, reject, timer });
      this.socket.send(payload, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  onEvent(listener: CdpEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAllPending(new Error("CDP transport closing."));
    if (
      this.socket.readyState === WebSocket.OPEN ||
      this.socket.readyState === WebSocket.CONNECTING
    ) {
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        this.socket.once("close", done);
        this.socket.close();
        const forceTimer = setTimeout(() => {
          this.socket.off("close", done);
          this.socket.terminate();
          resolve();
        }, 1_000);
        forceTimer.unref();
      });
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Chromium Binary Discovery
// ---------------------------------------------------------------------------

const DEFAULT_CHROMIUM_PATHS_DARWIN: readonly string[] = Object.freeze([
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]);

const DEFAULT_CHROMIUM_PATHS_LINUX: readonly string[] = Object.freeze([
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/usr/local/bin/chromium",
]);

const DEFAULT_CHROMIUM_PATHS_WIN32: readonly string[] = Object.freeze([
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
]);

/**
 * Discovers an installed Chromium / Google Chrome executable without invoking
 * shell lookups or touching any signed-in browser profile.
 */
export function resolveChromiumBinaryPath(
  options: {
    readonly explicitPath?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly platform?: NodeJS.Platform;
    readonly fileExists?: (filePath: string) => boolean;
  } = {},
): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const fileExists = options.fileExists ?? existsSync;

  const envCandidates = [
    options.explicitPath,
    env.MUTINYBIM_CHROME_PATH,
    env.CHROME_PATH,
    env.CHROMIUM_PATH,
  ].filter((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);

  for (const candidate of envCandidates) {
    if (fileExists(candidate.trim())) {
      return candidate.trim();
    }
  }

  const platformCandidates =
    platform === "darwin"
      ? DEFAULT_CHROMIUM_PATHS_DARWIN
      : platform === "win32"
        ? DEFAULT_CHROMIUM_PATHS_WIN32
        : DEFAULT_CHROMIUM_PATHS_LINUX;

  for (const candidate of platformCandidates) {
    if (fileExists(candidate)) {
      return candidate;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// 3. Driver Trace, View Snapshot & Trace-Only Debug Marker Types
// ---------------------------------------------------------------------------

export interface DriverInfoTraceEvent {
  readonly type:
    | "driver_initialized"
    | "navigation_followed"
    | "target_redirected"
    | "origin_verified"
    | "view_captured"
    | "trace_marker_recorded"
    | "session_closed";
  readonly timestamp: string;
  readonly activeTargetId: string;
  readonly sanitizedUrl?: string;
  readonly origin?: string;
  readonly closedTargetId?: string;
  readonly viewGeneration?: number;
  readonly viewToken?: string;
  readonly markerCount?: number;
  readonly reason?: string;
}

export type DriverTraceEntry = BrowserGuardTraceRefusal | DriverInfoTraceEvent;

export interface ViewSnapshot {
  readonly viewToken: string;
  readonly viewGeneration: number;
  readonly targetId: string;
  readonly url: string;
  readonly sanitizedUrl: string;
  readonly origin: string;
  readonly screenshotBase64: string;
  readonly capturedAt: string;
}

export interface TraceClickMarker {
  readonly x: number;
  readonly y: number;
  readonly label?: string;
  readonly timestamp?: string;
}

export interface NormalizedTraceClickMarker {
  readonly x: number;
  readonly y: number;
  readonly label?: string;
  readonly timestamp: string;
}

export interface AnnotatedTraceScreenshot {
  readonly target: "trace_screenshot_copy";
  readonly viewToken: string;
  readonly viewGeneration: number;
  readonly screenshotBase64: string;
  readonly markers: readonly NormalizedTraceClickMarker[];
  readonly svgOverlay: string;
  readonly livePageMutated: false;
}

export type AnnotateTraceScreenshotResult =
  | {
      readonly ok: true;
      readonly annotated: AnnotatedTraceScreenshot;
    }
  | {
      readonly ok: false;
      readonly code: "live_page_overlay_forbidden";
      readonly message: string;
      readonly traceEvent: BrowserGuardTraceRefusal;
    };

export interface LivePageTargetInfo {
  readonly targetId: string;
  readonly type: string;
  readonly url: string;
}

export interface ZeroOverlaysVerification {
  readonly ok: boolean;
  readonly driverDomMutationCount: number;
  readonly overlayElementsFound: number;
}

export interface CdpBrowserDriverState extends SingleTabStateSnapshot {
  readonly activeSessionId: string;
  readonly mainFrameId: string;
  readonly driverDomMutationCount: number;
  readonly closed: boolean;
  readonly launchConfig: HardenedLaunchConfig | null;
}

export interface NavigateOptions {
  readonly waitForLoad?: boolean;
  readonly waitForLoadMs?: number;
}

export interface CdpBrowserDriver {
  getState(): CdpBrowserDriverState;
  getLaunchConfig(): HardenedLaunchConfig | null;
  navigate(url: string, options?: NavigateOptions): Promise<ControllerNavigationOutcome>;
  readTrustedOrigin(): Promise<TrustedOriginVerificationResult>;
  captureViewSnapshot(): Promise<ViewSnapshot>;
  isViewTokenFresh(viewToken: string): boolean;
  clickAt(x: number, y: number): Promise<void>;
  annotateTraceScreenshot(input: {
    readonly snapshot: ViewSnapshot;
    readonly markers: readonly TraceClickMarker[];
    readonly target?: DebugOverlayTarget;
  }): AnnotateTraceScreenshotResult;
  verifyZeroInjectedOverlays(): Promise<ZeroOverlaysVerification>;
  listLivePageTargets(): Promise<readonly LivePageTargetInfo[]>;
  getTrace(): readonly DriverTraceEntry[];
  getTraceRefusals(): readonly BrowserGuardTraceRefusal[];
  flushPendingEvents(): Promise<void>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// 4. Helper Functions (Redirects, Cert Detection, SVG Trace Overlay)
// ---------------------------------------------------------------------------

const RAW_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const CERT_ERROR_TEXT_RE = /ERR_CERT_|ERR_SSL_|CERT_AUTHORITY|CERT_DATE|CERT_COMMON_NAME/i;

function redirectKindFromHttpStatus(statusCode: number): RedirectKind | null {
  switch (statusCode) {
    case 301:
      return "http_301";
    case 302:
      return "http_302";
    case 303:
      return "http_303";
    case 307:
      return "http_307";
    case 308:
      return "http_308";
    default:
      return null;
  }
}

function resolveRedirectLocationUrl(baseUrl: string, rawLocation: string): string {
  const trimmed = rawLocation.trim();
  const schemeMatch = RAW_SCHEME_RE.exec(trimmed);
  if (schemeMatch?.[1]) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      // Preserve dangerous schemes verbatim so `checkNavigation` refuses them cleanly.
      return trimmed;
    }
  }
  try {
    return new URL(trimmed, baseUrl).href;
  } catch {
    return trimmed;
  }
}

function mapFrameNavigationReason(reason: string | undefined): {
  readonly eventKind: NavigationEventKind;
  readonly redirectKind?: RedirectKind;
} {
  switch (reason) {
    case "metaTagRefresh":
      return { eventKind: "redirect", redirectKind: "meta_refresh" };
    case "httpHeaderRefresh":
      return { eventKind: "redirect", redirectKind: "http_302" };
    case "scriptInitiated":
      return { eventKind: "redirect", redirectKind: "js_location" };
    case "historyNavigation":
      return { eventKind: "history" };
    case "anchorClick":
    case "formSubmissionGet":
    case "formSubmissionPost":
    default:
      return { eventKind: "link_click" };
  }
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildTraceMarkerSvgOverlay(
  markers: readonly { readonly x: number; readonly y: number; readonly label?: string }[],
): string {
  const shapes = markers.map((marker, idx) => {
    const cx = Math.round(marker.x);
    const cy = Math.round(marker.y);
    const labelText = marker.label ? escapeXml(marker.label) : `#${idx + 1}`;
    return [
      `<circle cx="${cx}" cy="${cy}" r="10" fill="none" stroke="#ff3b30" stroke-width="2" />`,
      `<circle cx="${cx}" cy="${cy}" r="2.5" fill="#ff3b30" />`,
      `<text x="${cx + 14}" y="${cy + 4}" font-family="monospace" font-size="12" fill="#ff3b30">${labelText}</text>`,
    ].join("");
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" data-mutinybim-trace-overlay="true">${shapes.join("")}</svg>`;
}

/**
 * Pure helper that annotates a trace screenshot copy with click markers without
 * ever mutating the live page. Refuses `target: "live_page"` via
 * `checkDebugOverlayTarget`.
 */
export function annotateTraceScreenshotCopy(input: {
  readonly snapshot: ViewSnapshot;
  readonly markers: readonly TraceClickMarker[];
  readonly target?: DebugOverlayTarget;
  readonly timestamp?: string;
}): AnnotateTraceScreenshotResult {
  const target: DebugOverlayTarget = input.target ?? "trace_screenshot_copy";
  const decision = checkDebugOverlayTarget(target, input.timestamp);
  if (decision.decision === "refuse") {
    return Object.freeze({
      ok: false,
      code: "live_page_overlay_forbidden",
      message: decision.message,
      traceEvent: decision.traceEvent,
    });
  }

  const now = input.timestamp ?? new Date().toISOString();
  const normalizedMarkers = Object.freeze(
    input.markers.map((marker) =>
      Object.freeze({
        x: marker.x,
        y: marker.y,
        ...(marker.label !== undefined ? { label: marker.label } : {}),
        timestamp: marker.timestamp ?? now,
      }),
    ),
  );

  const annotated: AnnotatedTraceScreenshot = Object.freeze({
    target: "trace_screenshot_copy",
    viewToken: input.snapshot.viewToken,
    viewGeneration: input.snapshot.viewGeneration,
    screenshotBase64: input.snapshot.screenshotBase64,
    markers: normalizedMarkers,
    svgOverlay: buildTraceMarkerSvgOverlay(normalizedMarkers),
    livePageMutated: false,
  });

  return Object.freeze({ ok: true, annotated });
}

const ZERO_OVERLAY_ISOLATED_EXPRESSION =
  "(() => { const nodes = document.querySelectorAll('[data-mutinybim-overlay],[data-mutinybim-click-marker],[data-cu-debug-overlay]'); return nodes.length; })()";

// ---------------------------------------------------------------------------
// 5. Core Single-Tab Hardened CDP Driver (`createCdpBrowserDriver`)
// ---------------------------------------------------------------------------

export interface CreateCdpBrowserDriverOptions {
  readonly transport: CdpTransport;
  readonly allowedHosts: AllowedOriginsInput;
  readonly loopbackOnly?: boolean;
  readonly launchConfig?: HardenedLaunchConfig | null;
  readonly initialUrl?: string;
  readonly defaultWaitForLoad?: boolean;
  readonly defaultWaitForLoadMs?: number;
  readonly clock?: () => string;
  readonly onTraceRefusal?: (event: BrowserGuardTraceRefusal) => void;
  readonly onCloseCleanup?: () => Promise<void> | void;
}

interface PendingWindowOpen {
  readonly url: string;
  readonly receivedAtMs: number;
}

interface PendingRequestedNav {
  readonly url: string;
  readonly eventKind: NavigationEventKind;
  readonly redirectKind?: RedirectKind;
  readonly recordedAtMs: number;
}

/**
 * Attaches the hardened single-tab security boundary to an active browser-level
 * CDP transport (either real Chromium over WebSocket or a mock transport in tests).
 */
export async function createCdpBrowserDriver(
  options: CreateCdpBrowserDriverOptions,
): Promise<CdpBrowserDriver> {
  const { transport } = options;
  const loopbackOnly = options.loopbackOnly ?? true;
  const nowIso = options.clock ?? (() => new Date().toISOString());
  const defaultWaitForLoad = options.defaultWaitForLoad ?? true;
  const defaultWaitForLoadMs = options.defaultWaitForLoadMs ?? 10_000;

  const validatedLaunchConfig =
    options.launchConfig != null ? assertHardenedLaunchConfig(options.launchConfig) : null;

  const trace: DriverTraceEntry[] = [];
  const recordInfo = (event: Omit<DriverInfoTraceEvent, "timestamp">): void => {
    trace.push(
      Object.freeze({
        ...event,
        timestamp: nowIso(),
      }),
    );
  };

  // 1. Enforce downloads OFF at the browser level before touching any page.
  await transport.send("Browser.setDownloadBehavior", {
    behavior: "deny",
    eventsEnabled: true,
  });

  // 2. Enforce strictly ONE active page target.
  const rawTargets = await transport.send("Target.getTargets", {});
  const parsedTargets = getTargetsResultSchema.parse(rawTargets);
  const pageTargets = parsedTargets.targetInfos.filter((t) => t.type === "page");

  let activeTargetId: string;
  if (pageTargets[0]) {
    activeTargetId = pageTargets[0].targetId;
    for (const extra of pageTargets.slice(1)) {
      await transport.send("Target.closeTarget", { targetId: extra.targetId }).catch(() => {});
    }
  } else {
    const createdRaw = await transport.send("Target.createTarget", { url: "about:blank" });
    activeTargetId = createTargetResultSchema.parse(createdRaw).targetId;
  }

  const attachedRaw = await transport.send("Target.attachToTarget", {
    targetId: activeTargetId,
    flatten: true,
  });
  const activeSessionId = attachToTargetResultSchema.parse(attachedRaw).sessionId;

  // 3. Discover every future target creation so popups/new tabs are intercepted immediately.
  await transport.send("Target.setDiscoverTargets", { discover: true });

  // 4. Enable Page, Security (cert errors NEVER ignored), and Fetch interception.
  await transport.send("Page.enable", {}, activeSessionId);
  await transport.send("Security.enable", {}, activeSessionId);
  await transport.send("Security.setIgnoreCertificateErrors", { ignore: false }, activeSessionId);
  await transport.send(
    "Fetch.enable",
    {
      patterns: [
        { resourceType: "Document", requestStage: "Request" },
        { resourceType: "Document", requestStage: "Response" },
      ],
    },
    activeSessionId,
  );

  const frameTreeRaw = await transport.send("Page.getFrameTree", {}, activeSessionId);
  const mainFrameId = frameTreeResultSchema.parse(frameTreeRaw).frameTree.frame.id;

  const controller: SingleTabController = createSingleTabController({
    activeTargetId,
    allowedHosts: options.allowedHosts,
    loopbackOnly,
    clock: nowIso,
    onTraceRefusal: (refusal) => {
      trace.push(refusal);
      options.onTraceRefusal?.(refusal);
    },
  });

  // Track view tokens -> generation so prior tokens are deterministically invalidated.
  const viewTokenGenerations = new Map<string, number>();
  const handledNewTargetIds = new Set<string>([activeTargetId]);
  const pendingWindowOpens: PendingWindowOpen[] = [];
  const preAuthorizedUrls = new Set<string>();
  const recentlyRefusedUrls = new Map<string, number>();
  const redirectChainsByRequestId = new Map<string, string[]>();
  const pendingAsyncTasks = new Set<Promise<void>>();
  const loadWaiters = new Set<() => void>();

  let lastRequestedNav: PendingRequestedNav | null = null;
  let lastNavigationRefusal: ControllerNavigationOutcome | null = null;
  const getLastNavigationRefusal = (): ControllerNavigationOutcome | null => lastNavigationRefusal;
  let lastCommittedAllowedUrl: string | null = null;
  let blockedByGuardUntilMs = 0;
  let closed = false;
  let closingPromise: Promise<void> | null = null;
  const driverDomMutationCount = 0;

  const trackAsync = (task: Promise<void>): void => {
    pendingAsyncTasks.add(task);
    void task.finally(() => {
      pendingAsyncTasks.delete(task);
    });
  };

  const notifyLoadWaiters = (): void => {
    for (const resolve of [...loadWaiters]) {
      loadWaiters.delete(resolve);
      resolve();
    }
  };

  const markRecentlyRefused = (url: string): void => {
    recentlyRefusedUrls.set(url, Date.now());
  };

  const wasRecentlyRefused = (url: string): boolean => {
    const ts = recentlyRefusedUrls.get(url);
    if (ts === undefined) return false;
    if (Date.now() - ts > 2_000) {
      recentlyRefusedUrls.delete(url);
      return false;
    }
    return true;
  };

  const consumePendingWindowOpenUrl = (targetUrl: string): string => {
    const now = Date.now();
    while (pendingWindowOpens.length > 0 && now - (pendingWindowOpens[0]?.receivedAtMs ?? 0) > 5_000) {
      pendingWindowOpens.shift();
    }
    const trimmed = targetUrl.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== "about:blank") {
      if (pendingWindowOpens[0]?.url === trimmed) {
        pendingWindowOpens.shift();
      }
      return trimmed;
    }
    const queued = pendingWindowOpens.shift();
    if (queued) {
      return queued.url;
    }
    return trimmed.length > 0 ? trimmed : "about:blank";
  };

  const closeDriverInternal = async (reason: string): Promise<void> => {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      if (closed) return;
      closed = true;
      notifyLoadWaiters();
      unsubscribeEvents();
      recordInfo({
        type: "session_closed",
        activeTargetId,
        reason,
      });
      try {
        await transport.send("Browser.close", {}).catch(() => {});
      } finally {
        await transport.close().catch(() => {});
        if (options.onCloseCleanup) {
          await Promise.resolve(options.onCloseCleanup()).catch(() => {});
        }
      }
    })();
    return closingPromise;
  };

  const handleTargetCreated = async (params: Record<string, unknown>): Promise<void> => {
    const parsed = targetCreatedEventSchema.safeParse(params);
    if (!parsed.success) return;
    const { targetInfo } = parsed.data;
    if (targetInfo.type !== "page") return;
    if (handledNewTargetIds.has(targetInfo.targetId)) return;
    handledNewTargetIds.add(targetInfo.targetId);

    // Close the new target immediately before it can execute or remain open.
    await transport.send("Target.closeTarget", { targetId: targetInfo.targetId }).catch(() => {});

    const resolvedUrl = consumePendingWindowOpenUrl(targetInfo.url ?? "");
    const kind: NewTargetKind = targetInfo.openerId ? "popup" : "new_tab";

    const outcome: ControllerNewTargetOutcome = controller.handleNewTarget({
      targetId: targetInfo.targetId,
      url: resolvedUrl,
      kind,
      source: "cdp_target_url",
    });

    if (outcome.decision === "follow") {
      recordInfo({
        type: "target_redirected",
        activeTargetId,
        closedTargetId: targetInfo.targetId,
        sanitizedUrl: outcome.sanitizedUrl,
        origin: outcome.origin,
        viewGeneration: outcome.viewGeneration,
      });
      preAuthorizedUrls.add(outcome.loadUrlInActiveTarget);
      await transport
        .send("Page.navigate", { url: outcome.loadUrlInActiveTarget }, activeSessionId)
        .catch(() => {});
    } else if (outcome.endsSession) {
      await closeDriverInternal(outcome.code);
    }
  };

  const handleFetchRequestPaused = async (params: Record<string, unknown>): Promise<void> => {
    const parsed = fetchRequestPausedEventSchema.safeParse(params);
    if (!parsed.success) return;
    const {
      requestId,
      request,
      frameId,
      responseStatusCode,
      responseHeaders,
      redirectedRequestId,
    } = parsed.data;

    const failRequest = async (markBlockedByGuard = true): Promise<void> => {
      if (markBlockedByGuard) {
        blockedByGuardUntilMs = Date.now() + 3_000;
      }
      await transport
        .send(
          "Fetch.failRequest",
          { requestId, errorReason: "BlockedByClient" },
          activeSessionId,
        )
        .catch(() => {});
    };

    const continueStage = async (isResponseStage: boolean): Promise<void> => {
      const method = isResponseStage ? "Fetch.continueResponse" : "Fetch.continueRequest";
      await transport.send(method, { requestId }, activeSessionId).catch(() => {});
    };

    if (controller.getState().sessionEnded || closed) {
      await failRequest();
      return;
    }

    const isMainFrame = !frameId || frameId === mainFrameId;

    // Response stage: inspect HTTP 30x redirects BEFORE Chrome follows Location!
    if (responseStatusCode !== undefined) {
      const redirectKind = redirectKindFromHttpStatus(responseStatusCode);
      if (redirectKind !== null && responseHeaders) {
        const locationHeader = responseHeaders.find((h) => h.name.toLowerCase() === "location");
        if (locationHeader && locationHeader.value.trim().length > 0) {
          const targetUrl = resolveRedirectLocationUrl(request.url, locationHeader.value);
          const priorChain = redirectChainsByRequestId.get(requestId) ?? [];
          const nextChain = [...priorChain, request.url];

          if (isMainFrame) {
            const outcome = controller.handleNavigation({
              url: targetUrl,
              eventKind: "redirect",
              redirectKind,
              redirectChain: nextChain,
            });
            if (outcome.decision === "refuse") {
              lastNavigationRefusal = outcome;
              markRecentlyRefused(targetUrl);
              await failRequest();
              notifyLoadWaiters();
              if (outcome.endsSession) {
                await closeDriverInternal(outcome.code);
              }
              return;
            }
            preAuthorizedUrls.add(outcome.url);
            redirectChainsByRequestId.set(requestId, nextChain);
          } else {
            const subDecision = checkNavigation(targetUrl, options.allowedHosts, {
              eventKind: "redirect",
              redirectKind,
              redirectChain: nextChain,
              loopbackOnly,
            });
            if (subDecision.decision === "refuse") {
              await failRequest();
              return;
            }
          }
        }
      }
      await continueStage(true);
      return;
    }

    // Request stage: check every Document request before sending it on the wire.
    if (!isMainFrame) {
      if (request.url === "about:blank") {
        await continueStage(false);
        return;
      }
      const subCheck = checkNavigation(request.url, options.allowedHosts, {
        eventKind: redirectedRequestId ? "redirect" : "link_click",
        loopbackOnly,
      });
      if (subCheck.decision === "refuse") {
        await failRequest();
      } else {
        await continueStage(false);
      }
      return;
    }

    // Main-frame Request stage.
    if (wasRecentlyRefused(request.url)) {
      await failRequest();
      notifyLoadWaiters();
      return;
    }

    // If this exact URL was already authorized by `driver.navigate`, Response-stage
    // redirect, or allowed popup redirect, re-verify fail-closed with pure `checkNavigation`
    // without double-incrementing viewGeneration.
    if (preAuthorizedUrls.has(request.url)) {
      preAuthorizedUrls.delete(request.url);
      const recheck = checkNavigation(request.url, options.allowedHosts, {
        eventKind: redirectedRequestId ? "redirect" : "typed_url",
        loopbackOnly,
      });
      if (recheck.decision === "follow") {
        await continueStage(false);
        return;
      }
    }

    let eventKind: NavigationEventKind = "link_click";
    let redirectKind: RedirectKind | undefined;
    let redirectChain: readonly string[] | undefined;

    if (redirectedRequestId) {
      eventKind = "redirect";
      redirectKind = "http_302";
      redirectChain = redirectChainsByRequestId.get(redirectedRequestId);
    } else if (
      lastRequestedNav &&
      lastRequestedNav.url === request.url &&
      Date.now() - lastRequestedNav.recordedAtMs <= 3_000
    ) {
      eventKind = lastRequestedNav.eventKind;
      redirectKind = lastRequestedNav.redirectKind;
      lastRequestedNav = null;
    }

    const outcome = controller.handleNavigation({
      url: request.url,
      eventKind,
      ...(redirectKind !== undefined ? { redirectKind } : {}),
      ...(redirectChain !== undefined ? { redirectChain } : {}),
    });

    if (outcome.decision === "refuse") {
      lastNavigationRefusal = outcome;
      markRecentlyRefused(request.url);
      await failRequest();
      notifyLoadWaiters();
      if (outcome.endsSession) {
        await closeDriverInternal(outcome.code);
      }
      return;
    }

    recordInfo({
      type: "navigation_followed",
      activeTargetId,
      sanitizedUrl: outcome.sanitizedUrl,
      origin: outcome.origin,
      viewGeneration: outcome.viewGeneration,
    });
    await continueStage(false);
  };

  const handleFrameRequestedNavigation = async (params: Record<string, unknown>): Promise<void> => {
    const parsed = frameRequestedNavigationEventSchema.safeParse(params);
    if (!parsed.success) return;
    const { frameId, reason, url, disposition } = parsed.data;
    if (frameId !== mainFrameId) return;
    if (disposition === "newTab" || disposition === "newWindow") return;

    const mapped = mapFrameNavigationReason(reason);
    const preview = checkNavigation(url, options.allowedHosts, {
      eventKind: mapped.eventKind,
      ...(mapped.redirectKind !== undefined ? { redirectKind: mapped.redirectKind } : {}),
      loopbackOnly,
    });

    if (preview.decision === "refuse") {
      if (!wasRecentlyRefused(url)) {
        markRecentlyRefused(url);
        const outcome = controller.handleNavigation({
          url,
          eventKind: mapped.eventKind,
          ...(mapped.redirectKind !== undefined ? { redirectKind: mapped.redirectKind } : {}),
        });
        lastNavigationRefusal = outcome;
        await transport.send("Page.stopLoading", {}, activeSessionId).catch(() => {});
        notifyLoadWaiters();
        if (outcome.endsSession) {
          await closeDriverInternal(outcome.code);
        }
      }
      return;
    }

    lastRequestedNav = {
      url: preview.url,
      eventKind: mapped.eventKind,
      ...(mapped.redirectKind !== undefined ? { redirectKind: mapped.redirectKind } : {}),
      recordedAtMs: Date.now(),
    };
  };

  const handleFrameNavigated = async (params: Record<string, unknown>): Promise<void> => {
    const parsed = frameNavigatedEventSchema.safeParse(params);
    if (!parsed.success) return;
    const { frame } = parsed.data;
    if (frame.id !== mainFrameId || frame.parentId !== undefined) return;
    if (frame.url === "about:blank") return;

    // Defense-in-depth: detect certificate interstitials or disallowed main-frame URLs.
    if (isCertificateInterstitialUrl(frame.url)) {
      const causedByOwnGuardBlock =
        Date.now() <= blockedByGuardUntilMs &&
        lastNavigationRefusal !== null &&
        lastNavigationRefusal.decision === "refuse" &&
        lastNavigationRefusal.code !== "certificate_error";

      if (causedByOwnGuardBlock) {
        // Chromium renders chrome-error://chromewebdata/ for ERR_BLOCKED_BY_CLIENT after
        // our Fetch guard aborts a disallowed redirect/navigation. Restore the last
        // allowed loopback URL so the active tab never remains on an error page.
        if (lastCommittedAllowedUrl) {
          const restoreUrl = lastCommittedAllowedUrl;
          preAuthorizedUrls.add(restoreUrl);
          await transport
            .send("Page.navigate", { url: restoreUrl }, activeSessionId)
            .catch(() => {});
        }
        notifyLoadWaiters();
        return;
      }

      const outcome = controller.handleNavigation({
        url: frame.url,
        eventKind: "redirect",
        isCertificateError: true,
      });
      lastNavigationRefusal = outcome;
      await transport.send("Page.stopLoading", {}, activeSessionId).catch(() => {});
      notifyLoadWaiters();
      await closeDriverInternal("certificate_error");
      return;
    }

    const check = checkNavigation(frame.url, options.allowedHosts, {
      eventKind: "redirect",
      loopbackOnly,
    });
    if (check.decision === "follow") {
      lastCommittedAllowedUrl = check.url;
      return;
    }
    if (!wasRecentlyRefused(frame.url)) {
      markRecentlyRefused(frame.url);
      const outcome = controller.handleNavigation({
        url: frame.url,
        eventKind: "redirect",
      });
      lastNavigationRefusal = outcome;
      await transport.send("Page.stopLoading", {}, activeSessionId).catch(() => {});
      notifyLoadWaiters();
      if (outcome.endsSession) {
        await closeDriverInternal(outcome.code);
      }
    }
  };

  const handleDownloadWillBegin = async (params: Record<string, unknown>): Promise<void> => {
    const parsed = downloadWillBeginEventSchema.safeParse(params);
    if (!parsed.success) return;
    const { guid, url, suggestedFilename } = parsed.data;
    controller.handleDownload({
      ...(url !== undefined ? { url } : {}),
      ...(suggestedFilename !== undefined ? { suggestedFilename } : {}),
      targetId: activeTargetId,
      activeTargetId,
    });
    if (guid) {
      await transport.send("Browser.cancelDownload", { guid }).catch(() => {});
    }
  };

  const handleCertificateError = async (params: Record<string, unknown>): Promise<void> => {
    const parsed = certificateErrorEventSchema.safeParse(params);
    if (!parsed.success) return;
    const { eventId, errorType, requestURL } = parsed.data;
    await transport
      .send("Security.handleCertificateError", { eventId, action: "cancel" }, activeSessionId)
      .catch(() => {});
    const outcome = controller.handleNavigation({
      url: requestURL,
      eventKind: "typed_url",
      certificateError: { code: errorType },
    });
    lastNavigationRefusal = outcome;
    notifyLoadWaiters();
    await closeDriverInternal("certificate_error");
  };

  const unsubscribeEvents = transport.onEvent((event: CdpEvent) => {
    if (closed) return;
    switch (event.method) {
      case "Page.windowOpen": {
        const parsed = windowOpenEventSchema.safeParse(event.params);
        if (parsed.success) {
          pendingWindowOpens.push({ url: parsed.data.url, receivedAtMs: Date.now() });
        }
        break;
      }
      case "Target.targetCreated": {
        trackAsync(handleTargetCreated(event.params));
        break;
      }
      case "Fetch.requestPaused": {
        trackAsync(handleFetchRequestPaused(event.params));
        break;
      }
      case "Page.frameRequestedNavigation": {
        trackAsync(handleFrameRequestedNavigation(event.params));
        break;
      }
      case "Page.frameNavigated": {
        trackAsync(handleFrameNavigated(event.params));
        break;
      }
      case "Page.loadEventFired": {
        notifyLoadWaiters();
        break;
      }
      case "Browser.downloadWillBegin": {
        trackAsync(handleDownloadWillBegin(event.params));
        break;
      }
      case "Security.certificateError": {
        trackAsync(handleCertificateError(event.params));
        break;
      }
      default:
        break;
    }
  });

  recordInfo({
    type: "driver_initialized",
    activeTargetId,
  });

  const driver: CdpBrowserDriver = {
    getState(): CdpBrowserDriverState {
      const base = controller.getState();
      return Object.freeze({
        ...base,
        activeSessionId,
        mainFrameId,
        driverDomMutationCount,
        closed,
        launchConfig: validatedLaunchConfig,
      });
    },

    getLaunchConfig(): HardenedLaunchConfig | null {
      return validatedLaunchConfig;
    },

    async navigate(url: string, navOptions: NavigateOptions = {}): Promise<ControllerNavigationOutcome> {
      lastNavigationRefusal = null;
      const outcome = controller.handleNavigation({
        url,
        eventKind: "typed_url",
      });

      if (outcome.decision === "refuse") {
        if (outcome.endsSession) {
          await closeDriverInternal(outcome.code);
        }
        return outcome;
      }

      if (closed) {
        return controller.handleNavigation({
          url,
          eventKind: "typed_url",
        });
      }

      const waitForLoad = navOptions.waitForLoad ?? defaultWaitForLoad;
      const waitForLoadMs = navOptions.waitForLoadMs ?? defaultWaitForLoadMs;

      preAuthorizedUrls.add(outcome.url);

      let loadPromise: Promise<void> | null = null;
      let loadTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveLoad: (() => void) | null = null;

      if (waitForLoad && waitForLoadMs > 0) {
        loadPromise = new Promise<void>((resolve) => {
          resolveLoad = resolve;
          loadWaiters.add(resolve);
          loadTimer = setTimeout(() => {
            loadWaiters.delete(resolve);
            resolve();
          }, waitForLoadMs);
        });
      }

      let navRaw: Record<string, unknown>;
      try {
        navRaw = await transport.send("Page.navigate", { url: outcome.url }, activeSessionId);
      } catch (err) {
        if (loadTimer) clearTimeout(loadTimer);
        if (resolveLoad) loadWaiters.delete(resolveLoad);
        preAuthorizedUrls.delete(outcome.url);
        throw err;
      }

      const navParsed = navigateResultSchema.safeParse(navRaw);
      const errorText = navParsed.success ? navParsed.data.errorText : undefined;

      if (errorText) {
        if (loadTimer) clearTimeout(loadTimer);
        if (resolveLoad) loadWaiters.delete(resolveLoad);
        await driver.flushPendingEvents();

        if (CERT_ERROR_TEXT_RE.test(errorText)) {
          const certOutcome = controller.handleNavigation({
            url: outcome.url,
            eventKind: "typed_url",
            certificateError: { code: errorText },
          });
          await closeDriverInternal("certificate_error");
          return certOutcome;
        }

        const activeRefusal = getLastNavigationRefusal();
        if (activeRefusal && activeRefusal.decision === "refuse") {
          if (!activeRefusal.endsSession && lastCommittedAllowedUrl && !closed) {
            const restoreUrl = lastCommittedAllowedUrl;
            const restoredLoad = new Promise<void>((resolve) => {
              loadWaiters.add(resolve);
              const timer = setTimeout(() => {
                loadWaiters.delete(resolve);
                resolve();
              }, 3_000);
              timer.unref();
            });
            preAuthorizedUrls.add(restoreUrl);
            await transport
              .send("Page.navigate", { url: restoreUrl }, activeSessionId)
              .catch(() => {});
            await restoredLoad;
            await driver.flushPendingEvents();
          }
          return activeRefusal;
        }
      }

      if (loadPromise) {
        await loadPromise;
        if (loadTimer) clearTimeout(loadTimer);
      }

      await driver.flushPendingEvents();

      const postLoadRefusal = getLastNavigationRefusal();
      if (postLoadRefusal && postLoadRefusal.decision === "refuse") {
        return postLoadRefusal;
      }

      recordInfo({
        type: "navigation_followed",
        activeTargetId,
        sanitizedUrl: outcome.sanitizedUrl,
        origin: outcome.origin,
        viewGeneration: outcome.viewGeneration,
      });
      return outcome;
    },

    async readTrustedOrigin(): Promise<TrustedOriginVerificationResult> {
      const frameTreeData = frameTreeResultSchema.parse(
        await transport.send("Page.getFrameTree", {}, activeSessionId),
      );
      const frameId = frameTreeData.frameTree.frame.id;
      const cdpUrl = frameTreeData.frameTree.frame.url;

      const worldData = isolatedWorldResultSchema.parse(
        await transport.send(
          "Page.createIsolatedWorld",
          {
            frameId,
            worldName: "mutinybim_trusted_origin",
            grantUniveralAccess: false,
          },
          activeSessionId,
        ),
      );

      const evalData = runtimeEvaluateResultSchema.parse(
        await transport.send(
          "Runtime.evaluate",
          {
            expression: ISOLATED_WORLD_ORIGIN_EXPRESSION,
            contextId: worldData.executionContextId,
            returnByValue: true,
          },
          activeSessionId,
        ),
      );

      const isolatedOrigin =
        typeof evalData.result?.value === "string" ? evalData.result.value : "";

      const verification = controller.verifyOrigin({
        trustedChannel: {
          source: "isolated_world_native_getter",
          origin: isolatedOrigin,
          isIsolatedWorld: true,
          nativeGetterUsed: true,
          worldId: String(worldData.executionContextId),
        },
        cdpUrl,
      });

      if (verification.ok) {
        recordInfo({
          type: "origin_verified",
          activeTargetId,
          origin: verification.origin,
          sanitizedUrl: sanitizeUrlForTrace(cdpUrl),
        });
      }

      return verification;
    },

    async captureViewSnapshot(): Promise<ViewSnapshot> {
      const originCheck = await driver.readTrustedOrigin();
      if (!originCheck.ok) {
        throw new BrowserDriverGuardError(originCheck.code, originCheck.message);
      }

      const stateBefore = controller.getState();
      const generation = stateBefore.viewGeneration;

      const screenshotData = captureScreenshotResultSchema.parse(
        await transport.send("Page.captureScreenshot", { format: "png" }, activeSessionId),
      );

      controller.markViewCaptured(generation);
      const viewToken = `view-${generation}-${randomUUID()}`;
      viewTokenGenerations.set(viewToken, generation);

      const frameTreeData = frameTreeResultSchema.parse(
        await transport.send("Page.getFrameTree", {}, activeSessionId),
      );
      const url = frameTreeData.frameTree.frame.url;
      const sanitizedUrl = sanitizeUrlForTrace(url);
      const capturedAt = nowIso();

      recordInfo({
        type: "view_captured",
        activeTargetId,
        sanitizedUrl,
        origin: originCheck.origin,
        viewGeneration: generation,
        viewToken,
      });

      return Object.freeze({
        viewToken,
        viewGeneration: generation,
        targetId: activeTargetId,
        url,
        sanitizedUrl,
        origin: originCheck.origin,
        screenshotBase64: screenshotData.data,
        capturedAt,
      });
    },

    isViewTokenFresh(viewToken: string): boolean {
      const generation = viewTokenGenerations.get(viewToken);
      if (generation === undefined) return false;
      return controller.isSnapshotFresh(generation);
    },

    async clickAt(x: number, y: number): Promise<void> {
      if (controller.getState().sessionEnded || closed) {
        throw new BrowserDriverGuardError(
          "session_ended",
          "Cannot dispatch click after browser session has ended.",
        );
      }
      await transport.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x, y },
        activeSessionId,
      );
      await transport.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed", x, y, button: "left", clickCount: 1 },
        activeSessionId,
      );
      await transport.send(
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", x, y, button: "left", clickCount: 1 },
        activeSessionId,
      );
    },

    annotateTraceScreenshot(input): AnnotateTraceScreenshotResult {
      const result = annotateTraceScreenshotCopy({
        snapshot: input.snapshot,
        markers: input.markers,
        ...(input.target !== undefined ? { target: input.target } : {}),
        timestamp: nowIso(),
      });
      if (!result.ok) {
        trace.push(result.traceEvent);
        options.onTraceRefusal?.(result.traceEvent);
      } else {
        recordInfo({
          type: "trace_marker_recorded",
          activeTargetId,
          viewToken: result.annotated.viewToken,
          viewGeneration: result.annotated.viewGeneration,
          markerCount: result.annotated.markers.length,
        });
      }
      return result;
    },

    async verifyZeroInjectedOverlays(): Promise<ZeroOverlaysVerification> {
      const frameTreeData = frameTreeResultSchema.parse(
        await transport.send("Page.getFrameTree", {}, activeSessionId),
      );
      const worldData = isolatedWorldResultSchema.parse(
        await transport.send(
          "Page.createIsolatedWorld",
          {
            frameId: frameTreeData.frameTree.frame.id,
            worldName: "mutinybim_overlay_audit",
            grantUniveralAccess: false,
          },
          activeSessionId,
        ),
      );
      const evalData = runtimeEvaluateResultSchema.parse(
        await transport.send(
          "Runtime.evaluate",
          {
            expression: ZERO_OVERLAY_ISOLATED_EXPRESSION,
            contextId: worldData.executionContextId,
            returnByValue: true,
          },
          activeSessionId,
        ),
      );
      const overlayElementsFound =
        typeof evalData.result?.value === "number" ? evalData.result.value : -1;
      return Object.freeze({
        ok: driverDomMutationCount === 0 && overlayElementsFound === 0,
        driverDomMutationCount,
        overlayElementsFound,
      });
    },

    async listLivePageTargets(): Promise<readonly LivePageTargetInfo[]> {
      const raw = await transport.send("Target.getTargets", {});
      const parsed = getTargetsResultSchema.parse(raw);
      return Object.freeze(
        parsed.targetInfos
          .filter((t) => t.type === "page")
          .map((t) =>
            Object.freeze({
              targetId: t.targetId,
              type: t.type,
              url: sanitizeUrlForTrace(t.url ?? ""),
            }),
          ),
      );
    },

    getTrace(): readonly DriverTraceEntry[] {
      return Object.freeze([...trace]);
    },

    getTraceRefusals(): readonly BrowserGuardTraceRefusal[] {
      return controller.getTraceRefusals();
    },

    async flushPendingEvents(): Promise<void> {
      let guard = 0;
      while (pendingAsyncTasks.size > 0 && guard < 20) {
        guard += 1;
        await Promise.allSettled([...pendingAsyncTasks]);
      }
    },

    async close(): Promise<void> {
      await closeDriverInternal("explicit_close");
    },
  };

  if (options.initialUrl !== undefined) {
    const initialOutcome = await driver.navigate(options.initialUrl);
    if (initialOutcome.decision === "refuse") {
      await driver.close();
      throw new BrowserDriverGuardError(initialOutcome.code, initialOutcome.message);
    }
  }

  return driver;
}

// ---------------------------------------------------------------------------
// 6. Hardened Headless Chromium Launcher (`launchHardenedCdpDriver`)
// ---------------------------------------------------------------------------

export interface LaunchHardenedCdpDriverOptions {
  readonly allowedHosts: AllowedOriginsInput;
  readonly loopbackOnly?: boolean;
  readonly executablePath?: string;
  readonly userDataDir?: string;
  readonly headless?: boolean;
  readonly remoteDebuggingAddress?: AllowedRemoteDebuggingAddress;
  readonly remoteDebuggingPort?: number;
  readonly windowSize?: { readonly width: number; readonly height: number };
  readonly extraArgs?: readonly string[];
  readonly initialUrl?: string;
  readonly launchTimeoutMs?: number;
  readonly commandTimeoutMs?: number;
  readonly clock?: () => string;
  readonly onTraceRefusal?: (event: BrowserGuardTraceRefusal) => void;
}

export interface LaunchedCdpBrowserDriver extends CdpBrowserDriver {
  readonly userDataDir: string;
  readonly executablePath: string;
  readonly pid: number | undefined;
}

const DEVTOOLS_LISTENING_RE = /DevTools listening on (ws:\/\/[^\s]+)/;

async function waitForDevToolsWsUrl(
  child: ChildProcess,
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let stderrBuf = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stderr?.off("data", onStderr);
      child.off("exit", onExit);
      child.off("error", onError);
      fn();
    };

    const onStderr = (chunk: Buffer | string) => {
      stderrBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const match = DEVTOOLS_LISTENING_RE.exec(stderrBuf);
      if (match?.[1]) {
        const wsUrl = match[1].trim();
        finish(() => resolve(wsUrl));
      }
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      finish(() =>
        reject(
          new Error(
            `Chromium exited before DevTools became ready (code=${String(code)}, signal=${String(signal)}). stderr: ${stderrBuf.slice(-400)}`,
          ),
        ),
      );
    };

    const onError = (err: Error) => {
      finish(() => reject(err));
    };

    const timer = setTimeout(() => {
      finish(() =>
        reject(
          new Error(
            `Timed out waiting ${timeoutMs}ms for Chromium DevTools endpoint. stderr: ${stderrBuf.slice(-400)}`,
          ),
        ),
      );
    }, timeoutMs);

    child.stderr?.on("data", onStderr);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(killTimer);
      clearTimeout(giveUpTimer);
      child.off("exit", finish);
      resolve();
    };
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already gone.
        }
      }
    }, 2_000);
    killTimer.unref();
    const giveUpTimer = setTimeout(finish, 4_000);
    giveUpTimer.unref();
  });
}

/**
 * Spawns a hardened Chromium instance with a fresh isolated temporary profile
 * (cleaned up automatically on close or launch failure), enforces the frozen
 * hardened launch flag list from `browser-driver-guard.ts`, and connects the
 * live single-tab CDP driver.
 */
export async function launchHardenedCdpDriver(
  options: LaunchHardenedCdpDriverOptions,
): Promise<LaunchedCdpBrowserDriver> {
  const executablePath = resolveChromiumBinaryPath({ explicitPath: options.executablePath });
  if (!executablePath) {
    throw new Error(
      "Could not find a local Chrome/Chromium executable. Set MUTINYBIM_CHROME_PATH or install Chrome/Chromium.",
    );
  }

  const ownsUserDataDir = options.userDataDir === undefined;
  const userDataDir =
    options.userDataDir ?? mkdtempSync(path.join(tmpdir(), "mutinybim-cdp-profile-"));

  const cleanupProfile = (): void => {
    if (ownsUserDataDir) {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  };

  let launchConfig: HardenedLaunchConfig;
  try {
    const windowSize = options.windowSize ?? { width: 1440, height: 900 };
    const extraArgs = [
      `--window-size=${windowSize.width},${windowSize.height}`,
      ...(options.extraArgs ?? []),
    ];
    launchConfig = buildHardenedLaunchConfig({
      userDataDir,
      headless: options.headless ?? true,
      remoteDebuggingAddress: options.remoteDebuggingAddress ?? "127.0.0.1",
      remoteDebuggingPort: options.remoteDebuggingPort ?? 0,
      extraArgs,
    });
  } catch (err) {
    cleanupProfile();
    throw err;
  }

  const spawnArgs = [
    ...launchConfig.args,
    `--user-data-dir=${launchConfig.userDataDir}`,
    `--remote-debugging-port=${String(launchConfig.remoteDebuggingPort)}`,
    "about:blank",
  ];

  const child = spawn(executablePath, spawnArgs, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const launchTimeoutMs = options.launchTimeoutMs ?? 15_000;
  let transport: WebSocketCdpTransport | null = null;

  try {
    const wsUrl = await waitForDevToolsWsUrl(child, launchTimeoutMs);
    transport = await WebSocketCdpTransport.connect(wsUrl, {
      commandTimeoutMs: options.commandTimeoutMs ?? 15_000,
    });

    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: options.allowedHosts,
      loopbackOnly: options.loopbackOnly ?? true,
      launchConfig,
      initialUrl: options.initialUrl,
      clock: options.clock,
      onTraceRefusal: options.onTraceRefusal,
      onCloseCleanup: async () => {
        await stopChildProcess(child);
        cleanupProfile();
      },
    });

    return Object.assign(driver, {
      userDataDir,
      executablePath,
      pid: child.pid,
    });
  } catch (err) {
    await transport?.close().catch(() => {});
    await stopChildProcess(child);
    cleanupProfile();
    throw err;
  }
}

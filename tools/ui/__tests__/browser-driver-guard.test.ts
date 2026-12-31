// SPDX-License-Identifier: Apache-2.0
import {
  ALLOWED_NAVIGATION_SCHEMES,
  BrowserDriverGuardError,
  FORBIDDEN_LAUNCH_FLAGS,
  HARDENED_CHROMIUM_ARGS,
  ISOLATED_WORLD_ORIGIN_EXPRESSION,
  LOOPBACK_HOSTS,
  REQUIRED_HARDENING_FLAGS,
  assertHardenedLaunchConfig,
  browserGuardTraceRefusalSchema,
  buildHardenedLaunchConfig,
  checkDebugOverlayTarget,
  checkDownload,
  checkNavigation,
  createLoopbackAllowList,
  createSingleTabController,
  isStrictLoopbackHost,
  normalizeAllowedOrigins,
  onNewTarget,
  parseStrictNavigationUrl,
  sanitizeUrlForTrace,
  validateHardenedLaunchConfig,
  verifyTrustedOrigin,
  type BrowserGuardTraceRefusal,
} from "../browser-driver-guard";

const FIXED_TIME = "2026-12-31T03:00:00.000Z";
const DEFAULT_ALLOW_LIST = createLoopbackAllowList([3383]);

describe("browser-driver-guard: strict loopback allow-list & navigation checks (#3508)", () => {
  it("allows loopback 127.0.0.1, localhost, and [::1] on http/https with explicit port matching", () => {
    const allowedUrls = [
      "http://127.0.0.1:3383/m/showcase-demo?view=plan",
      "https://127.0.0.1:3383/m/showcase-demo",
      "http://localhost:3383/m/showcase-demo",
      "https://localhost:3383/api/health",
      "http://[::1]:3383/m/showcase-demo",
      "https://[::1]:3383/m/showcase-demo#section",
    ];

    for (const url of allowedUrls) {
      const res = checkNavigation(url, DEFAULT_ALLOW_LIST, {
        eventKind: "typed_url",
        timestamp: FIXED_TIME,
      });
      expect(res.decision).toBe("follow");
      if (res.decision === "follow") {
        expect(res.port).toBe(3383);
        expect(res.endsStep).toBe(false);
        expect(res.endsSession).toBe(false);
        expect(LOOPBACK_HOSTS).toContain(res.host);
        expect(ALLOWED_NAVIGATION_SCHEMES).toContain(res.scheme);
      }
    }
  });

  it("enforces explicit port and scheme matching and refuses mismatched ports or schemes", () => {
    const httpOnly = ["http://127.0.0.1:3383"];

    const wrongPort = checkNavigation("http://127.0.0.1:3384/m/showcase-demo", httpOnly, {
      eventKind: "typed_url",
      timestamp: FIXED_TIME,
    });
    expect(wrongPort.decision).toBe("refuse");
    if (wrongPort.decision === "refuse") {
      expect(wrongPort.code).toBe("disallowed_origin");
      expect(wrongPort.reasonCode).toBe("port_not_allowed");
      expect(wrongPort.endsStep).toBe(true);
      expect(wrongPort.endsSession).toBe(false);
      expect(() => browserGuardTraceRefusalSchema.parse(wrongPort.traceEvent)).not.toThrow();
    }

    // Implicit port 80 does not match explicit port 3383.
    const implicitPort = checkNavigation("http://127.0.0.1/m/showcase-demo", httpOnly, {
      eventKind: "link_click",
      timestamp: FIXED_TIME,
    });
    expect(implicitPort.decision).toBe("refuse");
    if (implicitPort.decision === "refuse") {
      expect(implicitPort.code).toBe("disallowed_origin");
      expect(implicitPort.reasonCode).toBe("port_not_allowed");
    }

    // Scheme mismatch (`https:` when only `http:` is allow-listed).
    const wrongScheme = checkNavigation("https://127.0.0.1:3383/m/showcase-demo", httpOnly, {
      eventKind: "typed_url",
      timestamp: FIXED_TIME,
    });
    expect(wrongScheme.decision).toBe("refuse");
    if (wrongScheme.decision === "refuse") {
      expect(wrongScheme.code).toBe("disallowed_origin");
      expect(wrongScheme.reasonCode).toBe("scheme_not_allowed");
    }

    // Different loopback hostname when only 127.0.0.1 is listed.
    const otherLoopbackHost = checkNavigation("http://localhost:3383/m/showcase-demo", httpOnly, {
      eventKind: "link_click",
      timestamp: FIXED_TIME,
    });
    expect(otherLoopbackHost.decision).toBe("refuse");
    if (otherLoopbackHost.decision === "refuse") {
      expect(otherLoopbackHost.code).toBe("disallowed_origin");
      expect(otherLoopbackHost.reasonCode).toBe("host_not_allowed");
    }
  });

  it("refuses dangerous schemes (file:, javascript:, data:, chrome:, about:srcdoc, about:blank, blob:, ws:, ftp:)", () => {
    const disallowedSchemeUrls = [
      "file:///etc/passwd",
      "file:///Users/kenny/secret.pdf",
      "javascript:alert(document.domain)",
      "JAVASCRIPT:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "chrome://settings",
      "chrome://flags",
      "chrome-extension://abcdefghijklmnop/popup.html",
      "about:srcdoc",
      "about:blank",
      "blob:http://127.0.0.1:3383/550e8400-e29b-41d4-a716-446655440000",
      "ws://127.0.0.1:3383/sync",
      "ftp://127.0.0.1:3383/file.zip",
      "view-source:http://127.0.0.1:3383/",
    ];

    for (const url of disallowedSchemeUrls) {
      const res = checkNavigation(url, DEFAULT_ALLOW_LIST, {
        eventKind: "link_click",
        timestamp: FIXED_TIME,
      });
      expect(res.decision).toBe("refuse");
      if (res.decision === "refuse") {
        expect(res.code).toBe("disallowed_origin");
        expect(res.reasonCode).toBe("scheme_not_allowed");
        expect(res.endsStep).toBe(true);
        // Never leak javascript/data/file payloads into trace events.
        expect(res.traceEvent.sanitizedUrl).toMatch(/^[a-z0-9+.-]+:<redacted>$/);
      }
    }
  });

  it("refuses userinfo credentials, control-char smuggling, and backslash authority confusion", () => {
    const userinfoUrls = [
      "http://alice:hunter2@127.0.0.1:3383/m/showcase-demo",
      "http://token@localhost:3383/m/showcase-demo",
      "http://@127.0.0.1:3383/m/showcase-demo",
      "http://127.0.0.1:3383@evil.example:3383/path",
    ];
    for (const url of userinfoUrls) {
      const res = checkNavigation(url, DEFAULT_ALLOW_LIST, {
        eventKind: "typed_url",
        timestamp: FIXED_TIME,
      });
      expect(res.decision).toBe("refuse");
      if (res.decision === "refuse") {
        expect(res.code).toBe("disallowed_origin");
        expect(res.reasonCode).toBe("userinfo_not_allowed");
        expect(res.traceEvent.sanitizedUrl).not.toContain("hunter2");
        expect(res.traceEvent.sanitizedUrl).not.toContain("alice:");
      }
    }

    const smuggledUrls = [
      "java\tscript:alert(1)",
      "http://127.0.0.1:3383/\r\nX-Injected: 1",
      "http://evil.com\\@127.0.0.1:3383/",
      "http://127.0.0.1\\evil.com:3383/",
      "http://127.0.0.1:03383/",
      "http://127.0.0.1:3383/path with space",
    ];
    for (const url of smuggledUrls) {
      const res = checkNavigation(url, DEFAULT_ALLOW_LIST, {
        eventKind: "typed_url",
        timestamp: FIXED_TIME,
      });
      expect(res.decision).toBe("refuse");
      if (res.decision === "refuse") {
        expect(res.code).toBe("disallowed_origin");
        expect(res.reasonCode).toBe("invalid_url");
      }
    }
  });

  it("refuses IPv4-mapped IPv6 bypasses, non-canonical IP encodings, unspecified binds, and DNS/non-loopback hosts", () => {
    const bypassUrls = [
      // IPv4-mapped IPv6
      "http://[::ffff:127.0.0.1]:3383/",
      "http://[::ffff:7f00:1]:3383/",
      "http://[0:0:0:0:0:ffff:127.0.0.1]:3383/",
      "http://[::ffff:169.254.169.254]:3383/",
      // Non-canonical IPv6 & IPv4 encodings
      "http://[0:0:0:0:0:0:0:1]:3383/",
      "http://0x7f000001:3383/",
      "http://0x7f.0.0.1:3383/",
      "http://0177.0.0.1:3383/",
      "http://2130706433:3383/",
      "http://127.1:3383/",
      "http://127.0.0.2:3383/",
      // Unspecified bind addresses
      "http://0.0.0.0:3383/",
      "http://[::]:3383/",
      // Subdomains, trailing dot, cloud metadata, external DNS
      "http://sub.localhost:3383/",
      "http://localhost.:3383/",
      "http://127.0.0.1.nip.io:3383/",
      "http://169.254.169.254:3383/latest/meta-data/",
      "https://example.com:3383/",
      "https://evil.example/",
    ];

    for (const url of bypassUrls) {
      const res = checkNavigation(url, DEFAULT_ALLOW_LIST, {
        eventKind: "typed_url",
        timestamp: FIXED_TIME,
      });
      expect(res.decision).toBe("refuse");
      if (res.decision === "refuse") {
        expect(res.code).toBe("disallowed_origin");
        expect(res.reasonCode).toBe("host_not_allowed");
      }
    }

    expect(isStrictLoopbackHost("127.0.0.1")).toBe(true);
    expect(isStrictLoopbackHost("localhost")).toBe(true);
    expect(isStrictLoopbackHost("[::1]")).toBe(true);
    expect(isStrictLoopbackHost("[::ffff:127.0.0.1]")).toBe(false);
    expect(isStrictLoopbackHost("0.0.0.0")).toBe(false);
    expect(isStrictLoopbackHost("example.com")).toBe(false);
  });

  it("checks HTTP 301/302/meta/JS redirects, multi-hop redirect chains, and history moves", () => {
    const redirect301 = checkNavigation("https://evil.example/phish?token=secret123", DEFAULT_ALLOW_LIST, {
      eventKind: "redirect",
      redirectKind: "http_301",
      timestamp: FIXED_TIME,
    });
    expect(redirect301.decision).toBe("refuse");
    if (redirect301.decision === "refuse") {
      expect(redirect301.code).toBe("disallowed_redirect");
      expect(redirect301.reasonCode).toBe("host_not_allowed");
      expect(redirect301.redirectKind).toBe("http_301");
      expect(redirect301.endsStep).toBe(true);
      expect(redirect301.endsSession).toBe(false);
      // Query secrets stripped from trace event.
      expect(redirect301.traceEvent.sanitizedUrl).toBe("https://evil.example/phish");
      expect(redirect301.traceEvent.sanitizedUrl).not.toContain("secret123");
    }

    const redirect302 = checkNavigation("http://127.0.0.1:9999/other-service", DEFAULT_ALLOW_LIST, {
      eventKind: "redirect",
      redirectKind: "http_302",
      timestamp: FIXED_TIME,
    });
    expect(redirect302.decision).toBe("refuse");
    if (redirect302.decision === "refuse") {
      expect(redirect302.code).toBe("disallowed_redirect");
      expect(redirect302.reasonCode).toBe("port_not_allowed");
    }

    const metaRefresh = checkNavigation("javascript:alert(1)", DEFAULT_ALLOW_LIST, {
      eventKind: "redirect",
      redirectKind: "meta_refresh",
      timestamp: FIXED_TIME,
    });
    expect(metaRefresh.decision).toBe("refuse");
    if (metaRefresh.decision === "refuse") {
      expect(metaRefresh.code).toBe("disallowed_redirect");
      expect(metaRefresh.reasonCode).toBe("scheme_not_allowed");
    }

    // Bounce attack: loopback -> evil.example -> loopback MUST be caught on hop 1!
    const bounceRedirect = checkNavigation("http://127.0.0.1:3383/done", DEFAULT_ALLOW_LIST, {
      eventKind: "redirect",
      redirectKind: "http_302",
      redirectChain: ["http://127.0.0.1:3383/start", "https://evil.example/steal-cookie"],
      timestamp: FIXED_TIME,
    });
    expect(bounceRedirect.decision).toBe("refuse");
    if (bounceRedirect.decision === "refuse") {
      expect(bounceRedirect.code).toBe("disallowed_redirect");
      expect(bounceRedirect.reasonCode).toBe("host_not_allowed");
      expect(bounceRedirect.failedHopIndex).toBe(1);
    }

    // History navigation (back/forward) to disallowed origin is also refused.
    const historyRefusal = checkNavigation("https://external.example/docs", DEFAULT_ALLOW_LIST, {
      eventKind: "history",
      timestamp: FIXED_TIME,
    });
    expect(historyRefusal.decision).toBe("refuse");
    if (historyRefusal.decision === "refuse") {
      expect(historyRefusal.code).toBe("disallowed_origin");
      expect(historyRefusal.eventKind).toBe("history");
    }

    // Loopback-to-loopback redirect within allow-list is allowed.
    const safeRedirect = checkNavigation("http://127.0.0.1:3383/m/showcase-demo?view=3d", DEFAULT_ALLOW_LIST, {
      eventKind: "redirect",
      redirectKind: "http_302",
      redirectChain: ["http://127.0.0.1:3383/"],
      timestamp: FIXED_TIME,
    });
    expect(safeRedirect.decision).toBe("follow");
  });

  it("refuses certificate errors and browser interstitial pages and terminates the session", () => {
    const certErr = checkNavigation("https://127.0.0.1:3383/m/showcase-demo", DEFAULT_ALLOW_LIST, {
      eventKind: "typed_url",
      certificateError: { code: "ERR_CERT_AUTHORITY_INVALID" },
      timestamp: FIXED_TIME,
    });
    expect(certErr.decision).toBe("refuse");
    if (certErr.decision === "refuse") {
      expect(certErr.code).toBe("certificate_error");
      expect(certErr.reasonCode).toBe("certificate_error");
      expect(certErr.endsStep).toBe(true);
      expect(certErr.endsSession).toBe(true);
      expect(certErr.traceEvent.endsSession).toBe(true);
    }

    const interstitial = checkNavigation("chrome-error://chromewebdata/", DEFAULT_ALLOW_LIST, {
      eventKind: "redirect",
      timestamp: FIXED_TIME,
    });
    expect(interstitial.decision).toBe("refuse");
    if (interstitial.decision === "refuse") {
      expect(interstitial.code).toBe("certificate_error");
      expect(interstitial.reasonCode).toBe("certificate_error");
      expect(interstitial.endsSession).toBe(true);
    }

    const firefoxCert = checkNavigation("about:certerror?e=nssBadCert", DEFAULT_ALLOW_LIST, {
      eventKind: "typed_url",
      timestamp: FIXED_TIME,
    });
    expect(firefoxCert.decision).toBe("refuse");
    if (firefoxCert.decision === "refuse") {
      expect(firefoxCert.code).toBe("certificate_error");
      expect(firefoxCert.endsSession).toBe(true);
    }
  });

  it("fails closed when allow-list is empty, has wildcards, lacks explicit ports, or includes non-loopback hosts", () => {
    expect(checkNavigation("http://127.0.0.1:3383/", []).decision).toBe("refuse");
    expect(() => normalizeAllowedOrigins(["http://*.localhost:3383"])).toThrow(BrowserDriverGuardError);
    expect(() => normalizeAllowedOrigins(["http://127.0.0.1"])).toThrow(BrowserDriverGuardError);
    expect(() => normalizeAllowedOrigins(["127.0.0.1"])).toThrow(BrowserDriverGuardError);
    expect(() => normalizeAllowedOrigins(["https://example.com:443"])).toThrow(BrowserDriverGuardError);
    expect(() => normalizeAllowedOrigins(["http://127.0.0.1:3383/path"])).toThrow(BrowserDriverGuardError);
    expect(() => createLoopbackAllowList([])).toThrow(BrowserDriverGuardError);
    expect(() => createLoopbackAllowList([70000])).toThrow(BrowserDriverGuardError);

    // Even if passed directly to checkNavigation, an invalid non-loopback allow-list fails closed.
    const res = checkNavigation("https://example.com:443/", ["https://example.com:443"]);
    expect(res.decision).toBe("refuse");
  });

  it("sanitizes trace URLs without leaking userinfo, query params, or fragments", () => {
    expect(sanitizeUrlForTrace("http://user:pw@127.0.0.1:3383/m/demo?auth=secret#frag")).toBe(
      "http://127.0.0.1:3383/m/demo",
    );
    expect(sanitizeUrlForTrace("javascript:fetch('https://evil.test')")).toBe("javascript:<redacted>");
    expect(parseStrictNavigationUrl("http://127.0.0.1:3383/m/demo?a=1#h").ok).toBe(true);
  });
});

describe("browser-driver-guard: single-tab invariant & popup/new-tab handling (#3508)", () => {
  it("onNewTarget loads an allowed popup in the active tab, closes the new target, and stales views", () => {
    const decision = onNewTarget("http://127.0.0.1:3383/m/showcase-demo?view=sheet", DEFAULT_ALLOW_LIST, {
      kind: "popup",
      targetId: "tab-popup-1",
      activeTargetId: "tab-main",
      timestamp: FIXED_TIME,
    });

    expect(decision.decision).toBe("follow");
    if (decision.decision === "follow") {
      expect(decision.action).toBe("load_in_active_and_close_new");
      expect(decision.closeNewTarget).toBe(true);
      expect(decision.loadUrlInActiveTarget).toBe("http://127.0.0.1:3383/m/showcase-demo?view=sheet");
      expect(decision.viewStale).toBe(true);
    }
  });

  it("onNewTarget closes a disallowed popup, emits a trace refusal, and stales views", () => {
    const decision = onNewTarget("https://evil.example/oauth?code=xyz", DEFAULT_ALLOW_LIST, {
      kind: "new_tab",
      targetId: "tab-evil-1",
      activeTargetId: "tab-main",
      timestamp: FIXED_TIME,
    });

    expect(decision.decision).toBe("refuse");
    if (decision.decision === "refuse") {
      expect(decision.action).toBe("close_new_and_refuse");
      expect(decision.closeNewTarget).toBe(true);
      expect(decision.code).toBe("disallowed_origin");
      expect(decision.reasonCode).toBe("host_not_allowed");
      expect(decision.viewStale).toBe(true);
      expect(decision.endsStep).toBe(true);
      expect(decision.traceEvent.sanitizedUrl).toBe("https://evil.example/oauth");
      expect(decision.traceEvent.viewStale).toBe(true);
    }
  });

  it("onNewTarget refuses popup URLs reported via untrusted page-script source", () => {
    const decision = onNewTarget("http://127.0.0.1:3383/m/showcase-demo", DEFAULT_ALLOW_LIST, {
      kind: "popup",
      source: "page_script",
      timestamp: FIXED_TIME,
    });

    expect(decision.decision).toBe("refuse");
    if (decision.decision === "refuse") {
      expect(decision.code).toBe("untrusted_origin_source");
      expect(decision.closeNewTarget).toBe(true);
      expect(decision.viewStale).toBe(true);
    }
  });

  it("SingleTabController maintains strictly one active target and invalidates views on every popup", () => {
    const recorded: BrowserGuardTraceRefusal[] = [];
    const controller = createSingleTabController({
      activeTargetId: "target-primary",
      allowedHosts: DEFAULT_ALLOW_LIST,
      initialUrl: "http://127.0.0.1:3383/m/showcase-demo?view=plan",
      clock: () => FIXED_TIME,
      onTraceRefusal: (ev) => recorded.push(ev),
    });

    // Capture fresh view snapshot at generation 0.
    expect(controller.getState().openTargetIds).toEqual(["target-primary"]);
    expect(controller.markViewCaptured(0)).toBe(true);
    expect(controller.isSnapshotFresh(0)).toBe(true);

    // 1. Allowed popup: redirects single active tab, closes popup, bumps view generation, stales views.
    const allowedPopup = controller.handleNewTarget({
      targetId: "target-popup-allowed",
      url: "http://localhost:3383/m/showcase-demo?view=3d",
      kind: "popup",
      source: "cdp_target_url",
    });
    expect(allowedPopup.decision).toBe("follow");
    expect(allowedPopup.closedTargetId).toBe("target-popup-allowed");
    expect(allowedPopup.viewStale).toBe(true);
    expect(controller.getState().openTargetIds).toEqual(["target-primary"]);
    expect(controller.getState().currentUrl).toBe("http://localhost:3383/m/showcase-demo?view=3d");
    expect(controller.getState().viewGeneration).toBe(1);
    expect(controller.isSnapshotFresh(0)).toBe(false);
    // Stale snapshot (gen 0) cannot clear viewStale!
    expect(controller.markViewCaptured(0)).toBe(false);
    expect(controller.getState().viewStale).toBe(true);
    // Fresh snapshot at gen 1 clears viewStale.
    expect(controller.markViewCaptured(1)).toBe(true);
    expect(controller.isSnapshotFresh(1)).toBe(true);

    // 2. Disallowed new_tab: closes new tab, keeps currentUrl, records trace refusal, STILL stales views!
    const disallowedTab = controller.handleNewTarget({
      targetId: "target-tab-evil",
      url: "https://attacker.example/drive-by",
      kind: "new_tab",
      source: "cdp_target_url",
    });
    expect(disallowedTab.decision).toBe("refuse");
    expect(disallowedTab.closedTargetId).toBe("target-tab-evil");
    expect(disallowedTab.viewStale).toBe(true);
    expect(controller.getState().openTargetIds).toEqual(["target-primary"]);
    expect(controller.getState().currentUrl).toBe("http://localhost:3383/m/showcase-demo?view=3d");
    expect(controller.getState().viewGeneration).toBe(2);
    expect(controller.getState().viewStale).toBe(true);
    expect(controller.isSnapshotFresh(1)).toBe(false);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.code).toBe("disallowed_origin");

    // 3. Certificate error terminates the session; subsequent navigations are refused with session_ended.
    const certNav = controller.handleNavigation({
      url: "https://127.0.0.1:3383/m/showcase-demo",
      eventKind: "link_click",
      certificateError: { code: "ERR_CERT_DATE_INVALID" },
    });
    expect(certNav.decision).toBe("refuse");
    if (certNav.decision === "refuse") {
      expect(certNav.code).toBe("certificate_error");
      expect(certNav.endsSession).toBe(true);
    }
    expect(controller.getState().sessionEnded).toBe(true);
    expect(controller.getState().sessionEndReason).toBe("certificate_error");

    const afterCert = controller.handleNavigation({
      url: "http://127.0.0.1:3383/m/showcase-demo",
      eventKind: "typed_url",
    });
    expect(afterCert.decision).toBe("refuse");
    if (afterCert.decision === "refuse") {
      expect(afterCert.code).toBe("session_ended");
      expect(afterCert.endsSession).toBe(true);
    }
    expect(controller.getTraceRefusals()).toHaveLength(3);
  });
});

describe("browser-driver-guard: trusted-origin verification & anti-spoofing (#3508)", () => {
  it("exposes a native-getter isolated-world expression that never reads window.location.origin", () => {
    expect(ISOLATED_WORLD_ORIGIN_EXPRESSION).toContain("getOwnPropertyDescriptor");
    expect(ISOLATED_WORLD_ORIGIN_EXPRESSION).toContain("Window.prototype");
    expect(ISOLATED_WORLD_ORIGIN_EXPRESSION).not.toContain("location.origin");
  });

  it("accepts verified CDP / Playwright frame / isolated-world native-getter origins on allow-listed loopback", () => {
    const cdpVerified = verifyTrustedOrigin({
      trustedChannel: {
        source: "cdp_target_url",
        url: "http://127.0.0.1:3383/m/showcase-demo?view=plan",
      },
      allowedHosts: DEFAULT_ALLOW_LIST,
      timestamp: FIXED_TIME,
    });
    expect(cdpVerified.ok).toBe(true);
    if (cdpVerified.ok) {
      expect(cdpVerified.origin).toBe("http://127.0.0.1:3383");
      expect(cdpVerified.derivedFrom).toBe("cdp_target_url");
      expect(cdpVerified.spoofDetected).toBe(false);
    }

    const isolatedVerified = verifyTrustedOrigin({
      trustedChannel: {
        source: "isolated_world_native_getter",
        origin: "http://127.0.0.1:3383",
        isIsolatedWorld: true,
        nativeGetterUsed: true,
        worldId: "isolated-42",
      },
      cdpUrl: "http://127.0.0.1:3383/m/showcase-demo",
      allowedHosts: DEFAULT_ALLOW_LIST,
      timestamp: FIXED_TIME,
    });
    expect(isolatedVerified.ok).toBe(true);
    if (isolatedVerified.ok) {
      expect(isolatedVerified.origin).toBe("http://127.0.0.1:3383");
      expect(isolatedVerified.derivedFrom).toBe("isolated_world_native_getter");
    }
  });

  it("rejects untrusted page-script origin sources even if they claim an allow-listed loopback URL", () => {
    const untrustedSources = [
      "page_script",
      "window_location_origin",
      "document_origin",
      "dom_attribute",
      "unknown",
    ] as const;

    for (const source of untrustedSources) {
      const res = verifyTrustedOrigin({
        trustedChannel: {
          source,
          origin: "http://127.0.0.1:3383",
          url: "http://127.0.0.1:3383/m/showcase-demo",
        },
        allowedHosts: DEFAULT_ALLOW_LIST,
        timestamp: FIXED_TIME,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("untrusted_origin_source");
        expect(res.trusted).toBe(false);
        expect(res.traceEvent.originSource).toBe(source);
      }
    }

    // Isolated-world channel missing positive isIsolatedWorld or nativeGetterUsed fails closed.
    const missingNativeFlag = verifyTrustedOrigin({
      trustedChannel: {
        source: "isolated_world_native_getter",
        origin: "http://127.0.0.1:3383",
        isIsolatedWorld: true,
        nativeGetterUsed: false,
      },
      allowedHosts: DEFAULT_ALLOW_LIST,
      timestamp: FIXED_TIME,
    });
    expect(missingNativeFlag.ok).toBe(false);
    if (!missingNativeFlag.ok) {
      expect(missingNativeFlag.code).toBe("untrusted_origin_source");
    }
  });

  it("catches origin spoof attempts when page script or isolated world disagrees with trusted CDP origin", () => {
    const spoofedByPageScript = verifyTrustedOrigin({
      trustedChannel: {
        source: "playwright_frame_url",
        url: "http://127.0.0.1:3383/m/showcase-demo",
      },
      pageScriptClaimedOrigin: "https://evil.example:443",
      allowedHosts: DEFAULT_ALLOW_LIST,
      timestamp: FIXED_TIME,
    });
    expect(spoofedByPageScript.ok).toBe(false);
    if (!spoofedByPageScript.ok) {
      expect(spoofedByPageScript.code).toBe("origin_spoof_detected");
      expect(spoofedByPageScript.spoofDetected).toBe(true);
      expect(spoofedByPageScript.traceEvent.code).toBe("origin_spoof_detected");
    }

    const mismatchedCdp = verifyTrustedOrigin({
      trustedChannel: {
        source: "isolated_world_native_getter",
        origin: "http://127.0.0.1:3383",
        isIsolatedWorld: true,
        nativeGetterUsed: true,
      },
      cdpUrl: "http://127.0.0.1:9999/spoofed",
      allowedHosts: DEFAULT_ALLOW_LIST,
      timestamp: FIXED_TIME,
    });
    expect(mismatchedCdp.ok).toBe(false);
    if (!mismatchedCdp.ok) {
      expect(mismatchedCdp.code).toBe("origin_spoof_detected");
      expect(mismatchedCdp.spoofDetected).toBe(true);
    }
  });
});

describe("browser-driver-guard: downloads disabled & debug overlay guard (#3508)", () => {
  it("unconditionally refuses and cancels browser download events and records trace refusal", () => {
    const controller = createSingleTabController({
      activeTargetId: "tab-1",
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
    });

    const dl = controller.handleDownload({
      url: "http://127.0.0.1:3383/exports/sheet.pdf?token=topsecret",
      suggestedFilename: "../../etc/passwd",
      mimeType: "application/pdf",
    });

    expect(dl.decision).toBe("refuse");
    expect(dl.action).toBe("cancel_and_refuse");
    expect(dl.cancelDownload).toBe(true);
    expect(dl.code).toBe("download_refused");
    expect(dl.reasonCode).toBe("download_refused");
    expect(dl.endsStep).toBe(true);
    expect(dl.endsSession).toBe(false);
    expect(dl.traceEvent.code).toBe("download_refused");
    expect(dl.traceEvent.sanitizedUrl).toBe("http://127.0.0.1:3383/exports/sheet.pdf");
    expect(dl.traceEvent.sanitizedUrl).not.toContain("topsecret");
    expect(controller.getTraceRefusals()).toHaveLength(1);

    const direct = checkDownload({ url: "https://evil.example/payload.exe", timestamp: FIXED_TIME });
    expect(direct.code).toBe("download_refused");
    expect(direct.cancelDownload).toBe(true);
  });

  it("forbids live-page debug overlays and allows drawing only on trace screenshot copies", () => {
    expect(checkDebugOverlayTarget("trace_screenshot_copy").decision).toBe("follow");
    const live = checkDebugOverlayTarget("live_page", FIXED_TIME);
    expect(live.decision).toBe("refuse");
    if (live.decision === "refuse") {
      expect(live.code).toBe("live_page_overlay_forbidden");
      expect(live.traceEvent.code).toBe("live_page_overlay_forbidden");
    }
  });
});

describe("browser-driver-guard: fixed hardened browser launch config (#3508)", () => {
  it("keeps HARDENED_CHROMIUM_ARGS frozen and free of any sandbox-disabling or forbidden flag", () => {
    expect(Object.isFrozen(HARDENED_CHROMIUM_ARGS)).toBe(true);
    const normalizedHardened = HARDENED_CHROMIUM_ARGS.map((f) => f.split("=")[0]?.toLowerCase());
    for (const forbidden of FORBIDDEN_LAUNCH_FLAGS) {
      expect(normalizedHardened).not.toContain(forbidden);
    }
    for (const required of REQUIRED_HARDENING_FLAGS) {
      expect(normalizedHardened).toContain(required);
    }
    expect(HARDENED_CHROMIUM_ARGS).toContain("--remote-debugging-address=127.0.0.1");
  });

  it("builds a deterministic, deeply frozen hardened launch specification", () => {
    const config = buildHardenedLaunchConfig({
      userDataDir: "/tmp/mutinybim-cu-profile-a1b2c3",
      remoteDebuggingPort: 9222,
    });

    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.args)).toBe(true);
    expect(config.ignoreHTTPSErrors).toBe(false);
    expect(config.acceptDownloads).toBe(false);
    expect(config.cdpDownloadBehavior).toBe("deny");
    expect(config.sandboxEnabled).toBe(true);
    expect(config.isolatedFreshProfile).toBe(true);
    expect(config.signedInProfileAllowed).toBe(false);
    expect(config.livePageOverlaysAllowed).toBe(false);
    expect(config.remoteDebuggingAddress).toBe("127.0.0.1");
    expect(config.remoteDebuggingPort).toBe(9222);
    expect(config.args).toContain("--headless=new");
    expect(config.args).toContain("--disable-extensions");
    expect(config.args).toContain("--disable-sync");
    expect(config.args).toContain("--disable-background-networking");
    expect(config.args).toContain("--disable-autofill");
    expect(config.args).toContain("--disable-plugins");
    expect(config.args).toContain("--remote-debugging-address=127.0.0.1");

    const validated = validateHardenedLaunchConfig(config, FIXED_TIME);
    expect(validated.ok).toBe(true);
  });

  it("rejects caller attempts to weaken ignoreHTTPSErrors, acceptDownloads, sandbox, debugging bind, or flags", () => {
    const validBase = buildHardenedLaunchConfig({
      userDataDir: "/tmp/mutinybim-cu-profile-valid",
    });

    // 1. ignoreHTTPSErrors: true
    const badCert = validateHardenedLaunchConfig({ ...validBase, ignoreHTTPSErrors: true }, FIXED_TIME);
    expect(badCert.ok).toBe(false);
    if (!badCert.ok) {
      expect(badCert.code).toBe("hardened_launch_violation");
      expect(badCert.traceEvent.code).toBe("hardened_launch_violation");
    }

    // 2. acceptDownloads: true
    const badDownloads = validateHardenedLaunchConfig({ ...validBase, acceptDownloads: true }, FIXED_TIME);
    expect(badDownloads.ok).toBe(false);

    // 3. cdpDownloadBehavior: "allow"
    const badCdpDl = validateHardenedLaunchConfig({ ...validBase, cdpDownloadBehavior: "allow" }, FIXED_TIME);
    expect(badCdpDl.ok).toBe(false);

    // 4. Non-loopback debugging bind address
    const badBindField = validateHardenedLaunchConfig(
      { ...validBase, remoteDebuggingAddress: "0.0.0.0" },
      FIXED_TIME,
    );
    expect(badBindField.ok).toBe(false);

    expect(() =>
      buildHardenedLaunchConfig({
        userDataDir: "/tmp/mutinybim-cu-profile-x",
        extraArgs: ["--remote-debugging-address=0.0.0.0"],
      }),
    ).toThrow(BrowserDriverGuardError);

    expect(() =>
      buildHardenedLaunchConfig({
        userDataDir: "/tmp/mutinybim-cu-profile-x",
        extraArgs: ["--remote-allow-origins=*"],
      }),
    ).toThrow(BrowserDriverGuardError);

    // 5. Forbidden sandbox / TLS / web-security / popup / extension flags (including single-dash variant)
    const forbiddenFlagAttempts = [
      ["--no-sandbox"],
      ["-no-sandbox"],
      ["--disable-setuid-sandbox"],
      ["--disable-gpu-sandbox"],
      ["--ignore-certificate-errors"],
      ["--allow-insecure-localhost"],
      ["--disable-web-security"],
      ["--disable-popup-blocking"],
      ["--load-extension=/tmp/evil-ext"],
      ["--disable-features=IsolateOrigins,SitePerProcess"],
      ["--profile-directory=Default"],
    ];
    for (const extraArgs of forbiddenFlagAttempts) {
      expect(() =>
        buildHardenedLaunchConfig({
          userDataDir: "/tmp/mutinybim-cu-profile-x",
          extraArgs,
        }),
      ).toThrow(BrowserDriverGuardError);
    }

    // 6. Missing required hardening flags
    const strippedArgs = validBase.args.filter((a) => a !== "--disable-extensions");
    expect(() => assertHardenedLaunchConfig({ ...validBase, args: strippedArgs })).toThrow(
      BrowserDriverGuardError,
    );

    // 7. Signed-in / persistent / relative / traversal userDataDir
    const badProfiles = [
      "relative/profile",
      "/tmp/mutinybim/../chrome",
      "/Users/kenny/Library/Application Support/Google/Chrome",
      "/home/alice/.config/google-chrome",
      "/home/alice/.config/chromium",
      "C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data",
    ];
    for (const userDataDir of badProfiles) {
      expect(() => buildHardenedLaunchConfig({ userDataDir })).toThrow(BrowserDriverGuardError);
    }
  });
});

/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  BrowserDriverGuardError,
  ISOLATED_WORLD_ORIGIN_EXPRESSION,
  buildHardenedLaunchConfig,
  createLoopbackAllowList,
  type BrowserGuardTraceRefusal,
} from "../browser-driver-guard";
import {
  createCdpBrowserDriver,
  launchHardenedCdpDriver,
  resolveChromiumBinaryPath,
  type CdpEvent,
  type CdpEventListener,
  type CdpTransport,
  type LaunchedCdpBrowserDriver,
} from "../cdp-browser-driver";
import { runCdpBrowserDriverCli } from "../cdp-browser-driver-cli";

const FIXED_TIME = "2026-12-31T13:30:00.000Z";
const DEFAULT_ALLOW_LIST = createLoopbackAllowList([3506]);

interface SentCdpCommand {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId?: string;
}

/**
 * Deterministic in-memory CDP transport for testing every single guard path
 * without touching the network or spawning Chromium.
 */
class MockCdpTransport implements CdpTransport {
  readonly sent: SentCdpCommand[] = [];
  readonly listeners = new Set<CdpEventListener>();
  closed = false;

  targets: { targetId: string; type: string; url: string }[] = [
    { targetId: "target-main", type: "page", url: "about:blank" },
  ];
  mainFrameId = "frame-main";
  currentFrameUrl = "http://127.0.0.1:3506/m/showcase-demo";
  isolatedWorldOrigin = "http://127.0.0.1:3506";
  overlayElementsFound = 0;
  nextContextId = 100;
  navigateErrorText: string | undefined;
  emitLoadOnNavigate = true;

  async send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    this.sent.push({
      method,
      params,
      ...(sessionId !== undefined ? { sessionId } : {}),
    });

    switch (method) {
      case "Target.getTargets":
        return { targetInfos: this.targets.map((t) => ({ ...t })) };
      case "Target.createTarget": {
        const created = {
          targetId: `target-created-${this.targets.length + 1}`,
          type: "page",
          url: typeof params.url === "string" ? params.url : "about:blank",
        };
        this.targets.push(created);
        return { targetId: created.targetId };
      }
      case "Target.attachToTarget":
        return { sessionId: `session-${String(params.targetId ?? "main")}` };
      case "Target.closeTarget": {
        const targetId = String(params.targetId ?? "");
        this.targets = this.targets.filter((t) => t.targetId !== targetId);
        return { success: true };
      }
      case "Page.getFrameTree":
        return {
          frameTree: {
            frame: {
              id: this.mainFrameId,
              url: this.currentFrameUrl,
            },
          },
        };
      case "Page.createIsolatedWorld": {
        const id = this.nextContextId;
        this.nextContextId += 1;
        return { executionContextId: id };
      }
      case "Runtime.evaluate": {
        const expr = typeof params.expression === "string" ? params.expression : "";
        if (expr === ISOLATED_WORLD_ORIGIN_EXPRESSION) {
          return { result: { type: "string", value: this.isolatedWorldOrigin } };
        }
        if (expr.includes("data-mutinybim-overlay")) {
          return { result: { type: "number", value: this.overlayElementsFound } };
        }
        return { result: { type: "undefined" } };
      }
      case "Page.navigate": {
        if (this.navigateErrorText) {
          return { frameId: this.mainFrameId, errorText: this.navigateErrorText };
        }
        const url = typeof params.url === "string" ? params.url : this.currentFrameUrl;
        this.currentFrameUrl = url;
        if (this.targets[0]) {
          this.targets[0].url = url;
        }
        try {
          this.isolatedWorldOrigin = new URL(url).origin;
        } catch {
          // Keep existing isolated origin if URL is non-standard.
        }
        if (this.emitLoadOnNavigate) {
          queueMicrotask(() => {
            this.emit({
              method: "Page.loadEventFired",
              params: { timestamp: 1 },
              sessionId,
            });
          });
        }
        return { frameId: this.mainFrameId };
      }
      case "Page.captureScreenshot":
        return { data: Buffer.from("fake-png-bytes").toString("base64") };
      default:
        return {};
    }
  }

  onEvent(listener: CdpEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: CdpEvent): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

describe("cdp-browser-driver: unit tests with mocked CDP transport (#3508)", () => {
  it("enforces downloads=deny, ignoreCertificateErrors=false, Fetch interception, and collapses extra startup tabs", async () => {
    const transport = new MockCdpTransport();
    transport.targets = [
      { targetId: "target-main", type: "page", url: "about:blank" },
      { targetId: "target-extra", type: "page", url: "about:blank" },
    ];

    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
    });

    expect(transport.sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "Browser.setDownloadBehavior",
          params: { behavior: "deny", eventsEnabled: true },
        }),
        expect.objectContaining({
          method: "Target.closeTarget",
          params: { targetId: "target-extra" },
        }),
        expect.objectContaining({
          method: "Target.setDiscoverTargets",
          params: { discover: true },
        }),
        expect.objectContaining({
          method: "Security.setIgnoreCertificateErrors",
          params: { ignore: false },
          sessionId: "session-target-main",
        }),
        expect.objectContaining({
          method: "Fetch.enable",
          sessionId: "session-target-main",
        }),
      ]),
    );

    expect(driver.getState().openTargetIds).toEqual(["target-main"]);
    expect(await driver.listLivePageTargets()).toHaveLength(1);
    await driver.close();
  });

  it("refuses any launch config weakening sandbox, certs, downloads, or using signed-in profiles", async () => {
    const transport = new MockCdpTransport();
    const validConfig = buildHardenedLaunchConfig({
      userDataDir: "/tmp/mutinybim-cu-unit-profile",
    });

    await expect(
      createCdpBrowserDriver({
        transport,
        allowedHosts: DEFAULT_ALLOW_LIST,
        launchConfig: {
          ...validConfig,
          args: [...validConfig.args, "--no-sandbox"],
        },
      }),
    ).rejects.toThrow(BrowserDriverGuardError);

    // Also verify launchHardenedCdpDriver refuses forbidden flags before spawning Chrome.
    const fakeBin = __filename;
    await expect(
      launchHardenedCdpDriver({
        allowedHosts: DEFAULT_ALLOW_LIST,
        executablePath: fakeBin,
        extraArgs: ["--no-sandbox"],
      }),
    ).rejects.toThrow(BrowserDriverGuardError);

    await expect(
      launchHardenedCdpDriver({
        allowedHosts: DEFAULT_ALLOW_LIST,
        executablePath: fakeBin,
        userDataDir: "/Users/alice/Library/Application Support/Google/Chrome",
      }),
    ).rejects.toThrow(BrowserDriverGuardError);
  });

  it("handles popups: allowed host redirects single active tab & stales view; disallowed host closes popup, refuses in trace, & stales view", async () => {
    const transport = new MockCdpTransport();
    const refusals: BrowserGuardTraceRefusal[] = [];
    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
      onTraceRefusal: (ev) => refusals.push(ev),
    });

    const nav = await driver.navigate("http://127.0.0.1:3506/m/showcase-demo");
    expect(nav.decision).toBe("follow");

    const snap1 = await driver.captureViewSnapshot();
    expect(driver.isViewTokenFresh(snap1.viewToken)).toBe(true);

    // 1. Disallowed popup -> closed, refused (`host_not_allowed`), active tab unchanged, snap1 stale!
    transport.targets.push({
      targetId: "target-popup-evil",
      type: "page",
      url: "https://evil.example/phish?token=leak",
    });
    transport.emit({
      method: "Target.targetCreated",
      params: {
        targetInfo: {
          targetId: "target-popup-evil",
          type: "page",
          url: "https://evil.example/phish?token=leak",
          openerId: "target-main",
        },
      },
    });
    await driver.flushPendingEvents();

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Target.closeTarget",
        params: { targetId: "target-popup-evil" },
      }),
    );
    expect(driver.getState().openTargetIds).toEqual(["target-main"]);
    expect(driver.getState().currentUrl).toBe("http://127.0.0.1:3506/m/showcase-demo");
    expect(driver.isViewTokenFresh(snap1.viewToken)).toBe(false);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({
      code: "disallowed_origin",
      reasonCode: "host_not_allowed",
      sanitizedUrl: "https://evil.example/phish",
      viewStale: true,
    });

    // Capture fresh view snapshot after refusal.
    const snap2 = await driver.captureViewSnapshot();
    expect(driver.isViewTokenFresh(snap2.viewToken)).toBe(true);

    // 2. Allowed popup -> closed, loaded in single active tab, snap2 stale!
    transport.targets.push({
      targetId: "target-popup-ok",
      type: "page",
      url: "http://127.0.0.1:3506/m/showcase-demo?view=sheet",
    });
    transport.emit({
      method: "Target.targetCreated",
      params: {
        targetInfo: {
          targetId: "target-popup-ok",
          type: "page",
          url: "http://127.0.0.1:3506/m/showcase-demo?view=sheet",
          openerId: "target-main",
        },
      },
    });
    await driver.flushPendingEvents();

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Target.closeTarget",
        params: { targetId: "target-popup-ok" },
      }),
    );
    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Page.navigate",
        params: { url: "http://127.0.0.1:3506/m/showcase-demo?view=sheet" },
        sessionId: "session-target-main",
      }),
    );
    expect(driver.getState().openTargetIds).toEqual(["target-main"]);
    expect(driver.getState().currentUrl).toBe("http://127.0.0.1:3506/m/showcase-demo?view=sheet");
    expect(driver.isViewTokenFresh(snap2.viewToken)).toBe(false);

    await driver.close();
  });

  it("intercepts HTTP 302 redirects, dangerous schemes, and history navigations before completion", async () => {
    const transport = new MockCdpTransport();
    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
    });

    // Direct dangerous schemes are refused BEFORE Page.navigate is ever sent.
    for (const badUrl of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<h1>x</h1>",
    ]) {
      const res = await driver.navigate(badUrl);
      expect(res.decision).toBe("refuse");
      if (res.decision === "refuse") {
        expect(res.code).toBe("disallowed_origin");
        expect(res.reasonCode).toBe("scheme_not_allowed");
      }
    }
    expect(transport.sent.filter((c) => c.method === "Page.navigate")).toHaveLength(0);

    // HTTP 302 redirect at Fetch Response stage to disallowed host is aborted with BlockedByClient.
    transport.emit({
      method: "Fetch.requestPaused",
      sessionId: "session-target-main",
      params: {
        requestId: "req-302",
        request: { url: "http://127.0.0.1:3506/redirect" },
        frameId: "frame-main",
        resourceType: "Document",
        responseStatusCode: 302,
        responseHeaders: [{ name: "Location", value: "https://evil.example/bounce?key=secret" }],
      },
    });
    await driver.flushPendingEvents();

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Fetch.failRequest",
        params: { requestId: "req-302", errorReason: "BlockedByClient" },
        sessionId: "session-target-main",
      }),
    );

    // Client-initiated history navigation to disallowed origin triggers Page.stopLoading and trace refusal.
    transport.emit({
      method: "Page.frameRequestedNavigation",
      sessionId: "session-target-main",
      params: {
        frameId: "frame-main",
        reason: "historyNavigation",
        url: "https://external.example/history-entry",
      },
    });
    await driver.flushPendingEvents();

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Page.stopLoading",
        sessionId: "session-target-main",
      }),
    );

    const refusals = driver.getTraceRefusals();
    expect(refusals.some((r) => r.code === "disallowed_redirect" && r.reasonCode === "host_not_allowed")).toBe(true);
    expect(refusals.some((r) => r.eventKind === "history" && r.reasonCode === "host_not_allowed")).toBe(true);

    await driver.close();
  });

  it("reads trusted origin from private isolated world and catches origin mismatch spoofing", async () => {
    const transport = new MockCdpTransport();
    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
    });

    const okRes = await driver.readTrustedOrigin();
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.origin).toBe("http://127.0.0.1:3506");
      expect(okRes.derivedFrom).toBe("isolated_world_native_getter");
    }

    // Verify Runtime.evaluate was invoked with an isolated execution contextId and the native getter expression.
    const evalCall = transport.sent.find((c) => c.method === "Runtime.evaluate");
    expect(evalCall).toBeDefined();
    expect(evalCall?.params.expression).toBe(ISOLATED_WORLD_ORIGIN_EXPRESSION);
    expect(typeof evalCall?.params.contextId).toBe("number");

    // Simulate spoofed mismatch between isolated world and CDP frame tree URL.
    transport.isolatedWorldOrigin = "http://127.0.0.1:9999";
    const spoofRes = await driver.readTrustedOrigin();
    expect(spoofRes.ok).toBe(false);
    if (!spoofRes.ok) {
      expect(spoofRes.code).toBe("origin_spoof_detected");
      expect(spoofRes.spoofDetected).toBe(true);
    }

    await driver.close();
  });

  it("denies download attempts with download_refused and ends session immediately on certificate errors", async () => {
    const transport = new MockCdpTransport();
    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
    });

    // 1. Download attempt -> Browser.cancelDownload + download_refused in trace.
    transport.emit({
      method: "Browser.downloadWillBegin",
      params: {
        frameId: "frame-main",
        guid: "dl-guid-1",
        url: "http://127.0.0.1:3506/export/plan.pdf?token=secret",
        suggestedFilename: "plan.pdf",
      },
    });
    await driver.flushPendingEvents();

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Browser.cancelDownload",
        params: { guid: "dl-guid-1" },
      }),
    );
    expect(driver.getTraceRefusals()).toContainEqual(
      expect.objectContaining({
        code: "download_refused",
        reasonCode: "download_refused",
        sanitizedUrl: "http://127.0.0.1:3506/export/plan.pdf",
      }),
    );

    // 2. Certificate error -> cancels error, records certificate_error, terminates session cleanly!
    transport.emit({
      method: "Security.certificateError",
      sessionId: "session-target-main",
      params: {
        eventId: 77,
        errorType: "ERR_CERT_AUTHORITY_INVALID",
        requestURL: "https://127.0.0.1:3506/m/showcase-demo",
      },
    });
    await driver.flushPendingEvents();

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        method: "Security.handleCertificateError",
        params: { eventId: 77, action: "cancel" },
        sessionId: "session-target-main",
      }),
    );
    expect(driver.getState().sessionEnded).toBe(true);
    expect(driver.getState().sessionEndReason).toBe("certificate_error");
    expect(driver.getState().closed).toBe(true);
    expect(transport.closed).toBe(true);

    // Subsequent navigations are refused with session_ended.
    const postCert = await driver.navigate("http://127.0.0.1:3506/m/showcase-demo");
    expect(postCert.decision).toBe("refuse");
    if (postCert.decision === "refuse") {
      expect(postCert.code).toBe("session_ended");
      expect(postCert.endsSession).toBe(true);
    }
  });

  it("forbids live-page overlays, annotates trace screenshot copies only, and keeps DOM mutation count at zero", async () => {
    const transport = new MockCdpTransport();
    const driver = await createCdpBrowserDriver({
      transport,
      allowedHosts: DEFAULT_ALLOW_LIST,
      clock: () => FIXED_TIME,
    });

    await driver.navigate("http://127.0.0.1:3506/m/showcase-demo");
    const snap = await driver.captureViewSnapshot();
    const sentBeforeAnnotate = transport.sent.length;

    const okAnnotate = driver.annotateTraceScreenshot({
      snapshot: snap,
      markers: [{ x: 120, y: 240, label: "click-1" }],
      target: "trace_screenshot_copy",
    });
    expect(okAnnotate.ok).toBe(true);
    if (okAnnotate.ok) {
      expect(okAnnotate.annotated.livePageMutated).toBe(false);
      expect(okAnnotate.annotated.svgOverlay).toContain('cx="120" cy="240"');
    }
    // Annotating trace copy must NEVER touch CDP or the live page.
    expect(transport.sent.length).toBe(sentBeforeAnnotate);

    const refusedLive = driver.annotateTraceScreenshot({
      snapshot: snap,
      markers: [{ x: 10, y: 20 }],
      target: "live_page",
    });
    expect(refusedLive.ok).toBe(false);
    if (!refusedLive.ok) {
      expect(refusedLive.code).toBe("live_page_overlay_forbidden");
    }

    const overlayAudit = await driver.verifyZeroInjectedOverlays();
    expect(overlayAudit).toEqual({
      ok: true,
      driverDomMutationCount: 0,
      overlayElementsFound: 0,
    });
    expect(driver.getState().driverDomMutationCount).toBe(0);

    await driver.close();
  });

  it("CLI verifies read-only loopback URL with structured JSON output and refuses non-loopback targets", async () => {
    const captureIo = () => {
      const out: string[] = [];
      const err: string[] = [];
      return {
        out,
        err,
        io: {
          stdout: (line: string) => out.push(line),
          stderr: (line: string) => err.push(line),
        },
      };
    };

    // Non-loopback host rejected with exit 2.
    const badHost = captureIo();
    expect(await runCdpBrowserDriverCli(["https://example.com:443/"], badHost.io)).toBe(2);
    expect(badHost.err.join("\n")).toContain("strict loopback");

    // Unknown option rejected with exit 2.
    const badOpt = captureIo();
    expect(await runCdpBrowserDriverCli(["--unknown"], badOpt.io)).toBe(2);

    // Valid loopback run with mocked launcher returns exit 0 and JSON summary.
    const okRun = captureIo();
    const code = await runCdpBrowserDriverCli(
      ["http://127.0.0.1:3506/m/showcase-demo"],
      okRun.io,
      {
        profileExists: () => false,
        launchDriver: async (opts) => {
          const transport = new MockCdpTransport();
          const launchConfig = buildHardenedLaunchConfig({
            userDataDir: "/tmp/mutinybim-cli-mock-profile",
          });
          const inner = await createCdpBrowserDriver({
            transport,
            allowedHosts: opts.allowedHosts,
            launchConfig,
            clock: () => FIXED_TIME,
          });
          const launched: LaunchedCdpBrowserDriver = Object.assign(inner, {
            userDataDir: launchConfig.userDataDir,
            executablePath: "/mock/chrome",
            pid: 12345,
          });
          return launched;
        },
      },
    );

    expect(code).toBe(0);
    expect(okRun.err).toEqual([]);
    const summary = JSON.parse(okRun.out.join("\n")) as Record<string, unknown>;
    expect(summary).toMatchObject({
      ok: true,
      targetUrl: "http://127.0.0.1:3506/m/showcase-demo",
      refusalCount: 0,
      checks: {
        hardenedLaunch: {
          ok: true,
          sandboxEnabled: true,
          ignoreHTTPSErrors: false,
          acceptDownloads: false,
          cdpDownloadBehavior: "deny",
        },
        trustedOrigin: {
          ok: true,
          origin: "http://127.0.0.1:3506",
          derivedFrom: "isolated_world_native_getter",
        },
        singleTab: {
          ok: true,
          controllerTargetCount: 1,
          livePageTargetCount: 1,
        },
        zeroOverlays: {
          ok: true,
          driverDomMutationCount: 0,
          overlayElementsFound: 0,
        },
        tempProfileCleaned: true,
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Live Headless Chrome CDP Integration Test (ephemeral 127.0.0.1:0 server)
// ---------------------------------------------------------------------------

const CHROME_BINARY = resolveChromiumBinaryPath();
const describeLiveChrome = CHROME_BINARY ? describe : describe.skip;

describeLiveChrome("cdp-browser-driver: live headless Chrome CDP integration (#3508)", () => {
  let server: http.Server;
  let port: number;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");

      if (reqUrl.pathname === "/index") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>MutinyBIM CDP Guard Test</title>
  <style>
    body { margin: 0; padding: 0; font-family: sans-serif; }
    button, a { position: fixed; display: block; width: 160px; height: 40px; }
    #popup-evil { left: 20px; top: 20px; }
    #popup-allowed { left: 20px; top: 80px; }
    #download-link { left: 20px; top: 140px; }
  </style>
  <script>
    // Deliberately attempt to spoof window.origin & Window.prototype.origin in main world.
    try {
      Object.defineProperty(window, "origin", {
        get: () => "https://evil.example",
        configurable: true,
      });
    } catch {}
    try {
      Object.defineProperty(Window.prototype, "origin", {
        get: () => "https://evil.example",
        configurable: true,
      });
    } catch {}
  </script>
</head>
<body>
  <button id="popup-evil" onclick="window.open('https://evil.example/popup?tok=secret', '_blank')">Evil Popup</button>
  <button id="popup-allowed" onclick="window.open('/popup-landing', '_blank')">Allowed Popup</button>
  <a id="download-link" href="/download" download="report.txt">Download Report</a>
</body>
</html>`);
        return;
      }

      if (reqUrl.pathname === "/popup-landing") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><head><title>Allowed Landing</title></head><body><h1>Allowed Landing</h1></body></html>");
        return;
      }

      if (reqUrl.pathname === "/redirect-evil") {
        res.writeHead(302, {
          Location: "https://evil.example/steal?token=topsecret",
        });
        res.end();
        return;
      }

      if (reqUrl.pathname === "/download") {
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="report.txt"',
        });
        res.end("should-never-land-on-disk");
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    port = addr.port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it(
    "enforces hardened launch, isolated-world origin anti-spoofing, popup/redirect/download refusals, single-tab invariant, and temp profile cleanup against real Chrome",
    async () => {
      const driver = await launchHardenedCdpDriver({
        allowedHosts: createLoopbackAllowList([port], { hosts: ["127.0.0.1"], schemes: ["http"] }),
        loopbackOnly: true,
        launchTimeoutMs: 20_000,
        commandTimeoutMs: 15_000,
      });

      const tempProfileDir = driver.userDataDir;
      expect(existsSync(tempProfileDir)).toBe(true);
      expect(driver.getLaunchConfig()?.sandboxEnabled).toBe(true);
      expect(driver.getLaunchConfig()?.ignoreHTTPSErrors).toBe(false);
      expect(driver.getLaunchConfig()?.acceptDownloads).toBe(false);

      try {
        // 1. Navigate to allowed loopback page with main-world origin spoofing script.
        const navOk = await driver.navigate(`${baseUrl}/index`, { waitForLoadMs: 10_000 });
        expect(navOk.decision).toBe("follow");

        // 2. Trusted isolated-world origin read SUCCEEDS despite main-world global spoofing!
        const originCheck = await driver.readTrustedOrigin();
        expect(originCheck.ok).toBe(true);
        if (originCheck.ok) {
          expect(originCheck.origin).toBe(baseUrl);
          expect(originCheck.derivedFrom).toBe("isolated_world_native_getter");
          expect(originCheck.spoofDetected).toBe(false);
        }

        // 3. Capture view snapshot & verify zero overlays.
        const snap = await driver.captureViewSnapshot();
        expect(snap.screenshotBase64.length).toBeGreaterThan(100);
        expect(driver.isViewTokenFresh(snap.viewToken)).toBe(true);
        expect(await driver.verifyZeroInjectedOverlays()).toEqual({
          ok: true,
          driverDomMutationCount: 0,
          overlayElementsFound: 0,
        });

        // 4. Trigger disallowed popup (`window.open("https://evil.example/popup?tok=secret")`) via real click.
        await driver.clickAt(80, 40);
        await new Promise((r) => setTimeout(r, 400));
        await driver.flushPendingEvents();

        expect(driver.isViewTokenFresh(snap.viewToken)).toBe(false);
        expect(await driver.listLivePageTargets()).toHaveLength(1);
        const evilPopupRefusal = driver
          .getTraceRefusals()
          .find((r) => r.code === "disallowed_origin" && r.reasonCode === "host_not_allowed");
        expect(evilPopupRefusal).toBeDefined();
        expect(evilPopupRefusal?.sanitizedUrl).toBe("https://evil.example/popup");
        // Single active tab stayed on the allowed loopback origin.
        const afterEvilOrigin = await driver.readTrustedOrigin();
        expect(afterEvilOrigin.ok).toBe(true);

        // 5. Trigger download (`<a download href="/download">`) via real click -> denied with download_refused!
        await driver.clickAt(80, 160);
        await new Promise((r) => setTimeout(r, 400));
        await driver.flushPendingEvents();

        const downloadRefusal = driver
          .getTraceRefusals()
          .find((r) => r.code === "download_refused");
        expect(downloadRefusal).toBeDefined();
        expect(downloadRefusal?.reasonCode).toBe("download_refused");

        // 6. Trigger allowed popup (`window.open("/popup-landing")`) via real click -> closes popup, loads in single active tab!
        await driver.clickAt(80, 100);
        await new Promise((r) => setTimeout(r, 500));
        await driver.flushPendingEvents();

        expect(await driver.listLivePageTargets()).toHaveLength(1);
        expect(driver.getState().currentUrl).toBe(`${baseUrl}/popup-landing`);

        // 7. Navigate to 302 redirect -> disallowed origin intercepted & refused before completion!
        const redirectOutcome = await driver.navigate(`${baseUrl}/redirect-evil`, {
          waitForLoadMs: 5_000,
        });
        expect(redirectOutcome.decision).toBe("refuse");
        if (redirectOutcome.decision === "refuse") {
          expect(redirectOutcome.code).toBe("disallowed_redirect");
          expect(redirectOutcome.reasonCode).toBe("host_not_allowed");
          expect(redirectOutcome.sanitizedUrl).toBe("https://evil.example/steal");
        }
        const postRedirectOrigin = await driver.readTrustedOrigin();
        expect(postRedirectOrigin.ok).toBe(true);
        if (postRedirectOrigin.ok) {
          expect(postRedirectOrigin.origin).toBe(baseUrl);
        }
      } finally {
        await driver.close();
      }

      // 8. Clean shutdown removed temp profile dir completely.
      expect(existsSync(tempProfileDir)).toBe(false);
    },
    30_000,
  );
});

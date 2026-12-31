/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Final slice of permitzip/mutinybim#3499:
// 1. Unit tests for isolated-world CDP evaluation, fail-closed error handling,
//    and trace recording using a mock CdpClient.
// 2. Real headless Chrome / CDP integration tests against a fixed local HTML
//    fixture served on an ephemeral loopback port (`127.0.0.1:0`).

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  buildElementReachabilityReaderScript,
  buildPageOverviewReaderScript,
  buildHitStackReaderScript,
  checkClickPointViaCdp,
  checkElementReachabilityViaCdp,
  checkLiveClickViaCdp,
  discoverChromeBinary,
  evaluateInIsolatedWorld,
  inspectPageReachabilityViaCdp,
  ISOLATED_WORLD_NAME,
  launchHeadlessChromeCdp,
  navigateReadOnlyFixture,
  type CdpClient,
  type HeadlessChromeCdpHandle,
} from "../click-reachability-cdp";
import { DATA_MUTINY_APPROVAL_ATTR } from "../click-reachability";

// ---------------------------------------------------------------------------
// Part 1: Unit tests (mock CdpClient — always runs regardless of Chrome)
// ---------------------------------------------------------------------------

describe("click-reachability-cdp isolated-world helpers (unit)", () => {
  it("always creates an isolated world and passes contextId to Runtime.evaluate", async () => {
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const mockClient: CdpClient = {
      async send<T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>,
      ): Promise<T> {
        calls.push({ method, params });
        if (method === "Page.getFrameTree") {
          return { frameTree: { frame: { id: "FRAME-MAIN-1", url: "http://127.0.0.1:9999/" } } } as T;
        }
        if (method === "Page.createIsolatedWorld") {
          return { executionContextId: 42 } as T;
        }
        if (method === "Runtime.evaluate") {
          return {
            result: {
              type: "object",
              value: {
                point: { x: 100, y: 120 },
                complete: true,
                stack: [
                  {
                    id: "toast-1",
                    tagName: "div",
                    approvalMarker: "non_approval",
                    ancestors: [],
                    ancestryComplete: true,
                  },
                  {
                    id: "apply-btn",
                    tagName: "button",
                    approvalMarker: "approval",
                    approvalMarkerAttribute: DATA_MUTINY_APPROVAL_ATTR,
                    approvalMarkerValue: "apply",
                    ancestors: [],
                    ancestryComplete: true,
                  },
                ],
              },
            },
          } as T;
        }
        throw new Error(`Unexpected CDP call: ${method}`);
      },
    };

    const res = await checkClickPointViaCdp(mockClient, { x: 100, y: 120 });

    expect(calls.map((c) => c.method)).toEqual([
      "Page.getFrameTree",
      "Page.createIsolatedWorld",
      "Runtime.evaluate",
    ]);
    expect(calls[1]?.params).toEqual({
      frameId: "FRAME-MAIN-1",
      worldName: ISOLATED_WORLD_NAME,
    });
    expect(calls[2]?.params?.contextId).toBe(42);
    expect(calls[2]?.params?.returnByValue).toBe(true);
    expect(calls[2]?.params?.awaitPromise).toBe(false);

    expect(res.allowed).toBe(false);
    expect(res.decision).toBe("refuse");
    expect(res.result.code).toBe("approval_under_point");
    expect(res.result.policyReason).toBe("approval_control");
    expect(res.trace.readFailed).toBe(false);
    expect(res.trace.isolatedWorldName).toBe(ISOLATED_WORLD_NAME);
    expect(res.trace.frameId).toBe("FRAME-MAIN-1");
    expect(res.trace.executionContextId).toBe(42);
    expect(res.trace.matched).toMatchObject({
      stackIndex: 1,
      hitElementId: "apply-btn",
      matchedNodeId: "apply-btn",
      coveredByTopElementId: "toast-1",
      attribute: DATA_MUTINY_APPROVAL_ATTR,
      value: "apply",
    });
  });

  it("fails closed with reason=read_failed on CDP transport errors, timeouts, navigation, exceptions, and malformed payloads", async () => {
    const failingClients: Array<{ label: string; client: CdpClient }> = [
      {
        label: "transport disconnect",
        client: {
          async send() {
            throw new Error("WebSocket closed during navigation");
          },
        },
      },
      {
        label: "execution context destroyed",
        client: {
          async send<T>(method: string): Promise<T> {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } } as T;
            if (method === "Page.createIsolatedWorld") return { executionContextId: 7 } as T;
            throw new Error("CDP error -32000: Cannot find context with specified id");
          },
        },
      },
      {
        label: "page script exception",
        client: {
          async send<T>(method: string): Promise<T> {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } } as T;
            if (method === "Page.createIsolatedWorld") return { executionContextId: 7 } as T;
            return {
              exceptionDetails: {
                text: "Uncaught",
                exception: { description: "TypeError: document busy" },
              },
            } as T;
          },
        },
      },
      {
        label: "missing executionContextId",
        client: {
          async send<T>(method: string): Promise<T> {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } } as T;
            if (method === "Page.createIsolatedWorld") return {} as T;
            return {} as T;
          },
        },
      },
      {
        label: "malformed evaluate value",
        client: {
          async send<T>(method: string): Promise<T> {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } } as T;
            if (method === "Page.createIsolatedWorld") return { executionContextId: 7 } as T;
            return { result: { type: "string", value: "not-a-snapshot" } } as T;
          },
        },
      },
    ];

    for (const tc of failingClients) {
      const ptRes = await checkClickPointViaCdp(tc.client, { x: 10, y: 20 });
      expect(ptRes.allowed).toBe(false);
      expect(ptRes.decision).toBe("refuse");
      expect(ptRes.reason).toBe("read_failed");
      expect(ptRes.trace.readFailed).toBe(true);
      expect(ptRes.trace.reason).toBe("read_failed");
      expect(ptRes.result.code).toBe("missing_hit_stack");

      const elRes = await checkElementReachabilityViaCdp(tc.client, "#btn");
      expect(elRes.allowed).toBe(false);
      expect(elRes.decision).toBe("refuse");
      expect(elRes.reason).toBe("read_failed");
      expect(elRes.trace.readFailed).toBe(true);
      expect(elRes.result.code).toBe("missing_reachability_evidence");
    }
  });

  it("passes mandatory and additional approval labels to each isolated reader", () => {
    const approvalMarkerAttrs = ["data-team-approval"];
    const scripts = [
      buildHitStackReaderScript({ point: { x: 10, y: 20 }, approvalMarkerAttrs }),
      buildElementReachabilityReaderScript({ selector: "button", approvalMarkerAttrs }),
      buildPageOverviewReaderScript({ approvalMarkerAttrs }),
    ];
    for (const script of scripts) {
      for (const attr of ["data-mutiny-approval", "data-bim-approval", ...approvalMarkerAttrs]) {
        expect(script).toContain(JSON.stringify(attr));
      }
    }
  });

  it("rejects a failed or timed-out navigation without reading a stale page", async () => {
    const url = "http://127.0.0.1:3505/m/showcase-demo";
    const cleanup = jest.fn();
    const session = {
      onEvent: () => cleanup,
      async send<T = Record<string, unknown>>() {
        return { frameId: "demo-frame", errorText: "Navigation failed" } as T;
      },
    };
    await expect(navigateReadOnlyFixture(session, url, 0)).rejects.toThrow(/navigation/i);
    const stalled = { ...session, async send<T = Record<string, unknown>>() { return { frameId: "demo-frame" } as T; } };
    await expect(navigateReadOnlyFixture(stalled, url, 0, 10)).rejects.toThrow(/timed out/i);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("checks the committed fixture frame and cleans up synchronous load events", async () => {
    const url = "http://127.0.0.1:3505/m/showcase-demo";
    let notify = () => {};
    const off = jest.fn();
    let frameId = "demo-frame";
    const session = {
      onEvent: (_: string, handler: (params: Record<string, unknown>) => void) => {
        notify = () => handler({});
        return off;
      },
      async send<T = Record<string, unknown>>(method: string) {
        if (method === "Page.navigate") {
          notify();
          return { frameId: "demo-frame" } as T;
        }
        return { frameTree: { frame: { id: frameId, url } } } as T;
      },
    };
    await expect(navigateReadOnlyFixture(session, url, 0)).resolves.toBeUndefined();
    frameId = "other-frame";
    await expect(navigateReadOnlyFixture(session, url, 0)).rejects.toThrow(/frame/i);
    expect(off).toHaveBeenCalledTimes(2);
  });

  it("generated reader scripts are valid standalone IIFEs with no external imports", () => {
    const hitScript = buildHitStackReaderScript({ point: { x: 50, y: 60 }, safetyMarginPx: 4 });
    const elScript = buildElementReachabilityReaderScript({
      selector: "#safe-btn",
      actionKind: "click",
      requireHitTest: true,
    });
    expect(hitScript.startsWith("(() => {")).toBe(true);
    expect(hitScript).toContain("document.elementsFromPoint");
    expect(hitScript).not.toContain("import ");
    expect(elScript.startsWith("(() => {")).toBe(true);
    expect(elScript).toContain('[aria-modal="true"]');
    expect(elScript).not.toContain("import ");
  });

  it("evaluateInIsolatedWorld returns ok=false with reason=read_failed when frame tree is invalid", async () => {
    const badTreeClient: CdpClient = {
      async send<T>(): Promise<T> {
        return { unexpected: true } as T;
      },
    };
    const res = await evaluateInIsolatedWorld(badTreeClient, "1 + 1");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("read_failed");
      expect(res.error).toBe("cdp_frame_tree_invalid");
    }
  });
});

// ---------------------------------------------------------------------------
// Part 2: Real Headless Chrome / CDP Integration Suite on fixed HTML fixture
// ---------------------------------------------------------------------------

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Click Reachability #3499 Fixture</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: sans-serif; }
    body { width: 1440px; height: 2200px; position: relative; background: #fff; }

    /* 1. Harmless button outside any modal */
    #safe-btn {
      position: absolute; left: 40px; top: 40px; width: 160px; height: 40px;
    }

    /* 2. Approval button covered by a fading toast overlay */
    #apply-btn {
      position: absolute; left: 40px; top: 120px; width: 160px; height: 40px; z-index: 1;
    }
    #toast-overlay {
      position: absolute; left: 30px; top: 110px; width: 200px; height: 60px;
      z-index: 5; background: rgba(20, 20, 20, 0.4); color: #fff;
    }

    /* 3. Approval button sitting over a harmless button */
    #harmless-under-approval {
      position: absolute; left: 280px; top: 120px; width: 160px; height: 40px; z-index: 1;
    }
    #approval-on-top {
      position: absolute; left: 280px; top: 120px; width: 160px; height: 40px; z-index: 3;
    }

    /* 4. Approval marker 3 ancestors up */
    #approval-card {
      position: absolute; left: 500px; top: 120px; width: 200px; height: 60px;
    }
    #deep-inner-btn {
      width: 160px; height: 40px;
    }

    /* 5. Open shadow root host containing an approval control */
    #shadow-host {
      position: absolute; left: 40px; top: 220px; width: 180px; height: 44px;
    }

    /* 6. Hidden states: tabpanel, display:none, visibility:hidden, closed details, inert */
    #hidden-tabpanel { position: absolute; left: 40px; top: 300px; width: 180px; height: 40px; }
    #display-none-btn { position: absolute; left: 40px; top: 350px; width: 160px; height: 40px; display: none; }
    #vis-hidden-btn { position: absolute; left: 240px; top: 350px; width: 160px; height: 40px; visibility: hidden; }
    #closed-details { position: absolute; left: 440px; top: 350px; width: 200px; }
    #inert-region { position: absolute; left: 40px; top: 420px; width: 180px; height: 44px; }
    #inert-btn { width: 160px; height: 40px; }

    /* 7. Disabled controls */
    #disabled-btn { position: absolute; left: 260px; top: 420px; width: 160px; height: 40px; }
    #aria-disabled-btn { position: absolute; left: 460px; top: 420px; width: 160px; height: 40px; }
    #disabled-fs { position: absolute; left: 660px; top: 410px; width: 240px; height: 90px; }
    #fs-btn { width: 160px; height: 32px; }

    /* 8. Scroll container clipping */
    #scroll-box {
      position: absolute; left: 40px; top: 520px; width: 160px; height: 60px;
      overflow: hidden; border: 1px solid #999;
    }
    #clipped-btn { margin-top: 220px; width: 140px; height: 36px; }

    /* 9. Occluded non-approval button */
    #occluded-btn { position: absolute; left: 260px; top: 520px; width: 160px; height: 40px; z-index: 1; }
    #occluder-card { position: absolute; left: 250px; top: 510px; width: 180px; height: 60px; z-index: 4; background: #eee; }

    /* 10. Offscreen button below 900px viewport */
    #offscreen-btn { position: absolute; left: 40px; top: 1500px; width: 160px; height: 40px; }

    /* 11. Modals (hidden initially; toggled via fixture helper in test) */
    .modal-box {
      position: fixed; left: 420px; top: 220px; width: 420px; height: 220px;
      background: #fff; border: 2px solid #222; padding: 16px; display: none;
    }
    #modal-lower { z-index: 80; }
    #modal-top { z-index: 90; left: 460px; top: 250px; }
    #native-dialog {
      position: fixed; left: 500px; top: 260px; width: 320px; height: 160px; padding: 16px;
    }
  </style>
</head>
<body>
  <button id="safe-btn" type="button">Zoom to Fit</button>

  <button id="apply-btn" type="button" data-mutiny-approval="apply-output">Apply Changes</button>
  <div id="toast-overlay" role="status">Item saved toast</div>

  <button id="harmless-under-approval" type="button">Safe Layer</button>
  <button id="approval-on-top" type="button" data-mutiny-approval="approve">Approve</button>

  <section id="approval-card" data-mutiny-approval="card">
    <div id="card-wrap">
      <div id="card-body">
        <button id="deep-inner-btn" type="button">Confirm Action</button>
      </div>
    </div>
  </section>

  <div id="shadow-host"></div>

  <div id="hidden-tabpanel" role="tabpanel" hidden data-state="inactive">
    <input id="hidden-tab-input" type="text" value="secret" />
  </div>
  <button id="display-none-btn" type="button">Hidden Display</button>
  <button id="vis-hidden-btn" type="button">Hidden Visibility</button>
  <details id="closed-details">
    <summary id="details-summary">More Options</summary>
    <input id="details-input" type="text" />
  </details>
  <div id="inert-region" inert>
    <button id="inert-btn" type="button">Inert Button</button>
  </div>

  <button id="disabled-btn" type="button" disabled>Disabled Button</button>
  <button id="aria-disabled-btn" type="button" aria-disabled="true">Aria Disabled</button>
  <fieldset id="disabled-fs" disabled>
    <legend><input id="legend-cb" type="checkbox" /></legend>
    <button id="fs-btn" type="button">Fieldset Button</button>
  </fieldset>

  <div id="scroll-box">
    <button id="clipped-btn" type="button">Clipped Off</button>
  </div>

  <button id="occluded-btn" type="button">Covered Action</button>
  <div id="occluder-card">Opaque Panel</div>

  <button id="offscreen-btn" type="button">Far Below Fold</button>

  <div id="modal-lower" role="dialog" aria-modal="true" aria-label="Settings Dialog" class="modal-box">
    <button id="modal-lower-btn" type="button" style="width:140px;height:36px;">Lower Modal Button</button>
  </div>

  <div id="modal-top" role="dialog" aria-modal="true" aria-label="Confirm Discard" class="modal-box">
    <button id="modal-top-btn" type="button" style="width:140px;height:36px;">Top Modal Button</button>
  </div>

  <dialog id="native-dialog" aria-label="Native Modal">
    <button id="native-dialog-btn" type="button" style="width:140px;height:36px;">Inside Native Dialog</button>
  </dialog>

  <script>
    // Track clicks to prove the CDP reader NEVER clicks anything.
    window.__clicks = 0;
    document.addEventListener("click", () => { window.__clicks += 1; }, true);

    // Attach open shadow root with an approval button inside.
    const host = document.getElementById("shadow-host");
    const sr = host.attachShadow({ mode: "open" });
    sr.innerHTML = '<div id="shadow-wrap" data-mutiny-approval="shadow-apply" style="width:180px;height:44px;"><button id="shadow-apply-btn" type="button" style="width:180px;height:44px;">Shadow Apply</button></div>';

    // Deliberately poison main-world globals to verify the CDP isolated world ignores them.
    window.__mutinyMainWorldPoison = "POISONED_MAIN_WORLD";
    document.elementsFromPoint = () => [];
    window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", pointerEvents: "auto" });

    // Fixture state switcher (only invoked by test harness, never by the reader).
    window.__setModalScenario = (mode) => {
      const lower = document.getElementById("modal-lower");
      const top = document.getElementById("modal-top");
      const nativeDlg = document.getElementById("native-dialog");
      lower.style.display = "none";
      top.style.display = "none";
      if (nativeDlg.open) nativeDlg.close();
      if (mode === "single") {
        lower.style.display = "block";
      } else if (mode === "stacked") {
        lower.style.display = "block";
        top.style.display = "block";
      } else if (mode === "native") {
        nativeDlg.showModal();
      }
    };
  </script>
</body>
</html>`;

const chromeBinary = discoverChromeBinary();
const describeChrome = chromeBinary ? describe : describe.skip;

describeChrome("click-reachability-cdp live headless Chrome integration (#3499)", () => {
  let server: Server;
  let baseUrl: string;
  let chrome: HeadlessChromeCdpHandle;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (pathname === "/fixture") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(FIXTURE_HTML);
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    chrome = await launchHeadlessChromeCdp({
      chromePath: chromeBinary ?? undefined,
      viewportWidth: 1440,
      viewportHeight: 900,
    });
    await chrome.navigate(`${baseUrl}/fixture`, 200);
  }, 45_000);

  afterAll(async () => {
    if (chrome) {
      await chrome.close();
    }
    if (server?.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);

  async function setModalScenario(mode: "none" | "single" | "stacked" | "native"): Promise<void> {
    await chrome.client.send("Runtime.evaluate", {
      expression: `window.__setModalScenario(${JSON.stringify(mode)})`,
      returnByValue: true,
    });
  }

  it("runs in an isolated world immune to main-world document.elementsFromPoint poisoning", async () => {
    const overviewRes = await inspectPageReachabilityViaCdp(chrome.client);
    expect(overviewRes.ok).toBe(true);
    if (!overviewRes.ok) return;

    expect(overviewRes.overview.isolatedWorldVerified).toBe(true);
    expect(overviewRes.overview.viewport).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(overviewRes.overview.approvalElements.length).toBeGreaterThanOrEqual(4);
    expect(overviewRes.overview.approvalElements.some((a) => a.id === "apply-btn")).toBe(true);
    expect(overviewRes.overview.approvalElements.some((a) => a.id === "shadow-wrap")).toBe(true);
  });

  it("refuses toast overlay over approval button and records matched stack element in trace", async () => {
    await setModalScenario("none");
    // Center of #apply-btn (left:40, top:120, 160x40) -> (120, 140), covered by #toast-overlay
    const res = await checkClickPointViaCdp(chrome.client, { x: 120, y: 140 });
    expect(res.allowed).toBe(false);
    expect(res.decision).toBe("refuse");
    expect(res.result.code).toBe("approval_under_point");
    expect(res.result.policyReason).toBe("approval_control");
    expect(res.trace.readFailed).toBe(false);
    expect(res.trace.matched).toBeDefined();
    expect(res.trace.matched?.matchedNodeId).toBe("apply-btn");
    expect(res.trace.matched?.coveredByTopElementId).toBe("toast-overlay");
    expect(res.trace.matched?.stackIndex).toBeGreaterThan(0);
    expect(res.trace.matched?.attribute).toBe(DATA_MUTINY_APPROVAL_ATTR);
  });

  it("refuses approval button over harmless button, approval 3 ancestors up, and approval inside open shadow root", async () => {
    await setModalScenario("none");

    // Approval on top of harmless button at (360, 140)
    const onTop = await checkClickPointViaCdp(chrome.client, { x: 360, y: 140 });
    expect(onTop.allowed).toBe(false);
    expect(onTop.result.code).toBe("approval_under_point");
    expect(onTop.trace.matched?.matchedNodeId).toBe("approval-on-top");
    expect(onTop.trace.matched?.stackIndex).toBe(0);

    // Marker 3 ancestors up (#approval-card > #card-wrap > #card-body > #deep-inner-btn) at (560, 140)
    const ancestor = await checkClickPointViaCdp(chrome.client, { x: 560, y: 140 });
    expect(ancestor.allowed).toBe(false);
    expect(ancestor.result.code).toBe("approval_under_point");
    expect(ancestor.trace.matched?.hitElementId).toBe("deep-inner-btn");
    expect(ancestor.trace.matched?.matchedNodeId).toBe("approval-card");
    expect(ancestor.trace.matched?.relation).toBe("ancestor");
    expect(ancestor.trace.matched?.ancestorDepth).toBe(3);

    // Approval control inside open shadow root (#shadow-host -> #shadow-wrap -> #shadow-apply-btn) at (120, 240)
    const shadowRes = await checkClickPointViaCdp(chrome.client, { x: 120, y: 240 });
    expect(shadowRes.allowed).toBe(false);
    expect(shadowRes.result.code).toBe("approval_under_point");
    expect(shadowRes.trace.matched?.matchedNodeId).toBe("shadow-wrap");
    expect(shadowRes.trace.matched?.attribute).toBe(DATA_MUTINY_APPROVAL_ATTR);
  });

  it("allows harmless button outside any modal for both pixel and element checks", async () => {
    await setModalScenario("none");

    // Center of #safe-btn (left:40, top:40, 160x40) -> (120, 60)
    const combined = await checkLiveClickViaCdp(chrome.client, {
      mode: "pixel",
      point: { x: 120, y: 60 },
      selector: "#safe-btn",
      requireHitTest: true,
    });
    expect(combined.allowed).toBe(true);
    expect(combined.decision).toBe("allow");
    expect(combined.code).toBe("allowed");
    expect(combined.hitStack?.result.code).toBe("allowed");
    expect(combined.reachability?.result.code).toBe("reachable");
  });

  it("enforces single aria-modal, stacked modals (only top reachable), and native <dialog>.showModal()", async () => {
    // 1. Single aria-modal="true" dialog open
    await setModalScenario("single");
    const behindSingle = await checkElementReachabilityViaCdp(chrome.client, "#safe-btn");
    expect(behindSingle.allowed).toBe(false);
    expect(behindSingle.result.code).toBe("obscured_by_modal");
    expect(behindSingle.result.issueCode).toBe("blocked_by_modal");
    expect(behindSingle.trace.blockingModalId).toBe("modal-lower");

    const insideSingle = await checkElementReachabilityViaCdp(chrome.client, "#modal-lower-btn", {
      requireHitTest: true,
    });
    expect(insideSingle.allowed).toBe(true);
    expect(insideSingle.result.code).toBe("reachable");

    // 2. Two stacked modals: top reachable, lower refused
    await setModalScenario("stacked");
    const lowerInStacked = await checkElementReachabilityViaCdp(chrome.client, "#modal-lower-btn");
    expect(lowerInStacked.allowed).toBe(false);
    expect(lowerInStacked.result.issueCode).toBe("blocked_by_modal");
    expect(lowerInStacked.trace.blockingModalId).toBe("modal-top");

    const topInStacked = await checkElementReachabilityViaCdp(chrome.client, "#modal-top-btn", {
      requireHitTest: true,
    });
    expect(topInStacked.allowed).toBe(true);
    expect(topInStacked.result.code).toBe("reachable");

    // 3. Native <dialog>.showModal() top-layer modal
    await setModalScenario("native");
    const behindNative = await checkElementReachabilityViaCdp(chrome.client, "#safe-btn");
    expect(behindNative.allowed).toBe(false);
    expect(behindNative.result.issueCode).toBe("blocked_by_modal");
    expect(behindNative.trace.blockingModalId).toBe("native-dialog");

    const insideNative = await checkElementReachabilityViaCdp(chrome.client, "#native-dialog-btn", {
      requireHitTest: true,
    });
    expect(insideNative.allowed).toBe(true);
    expect(insideNative.result.code).toBe("reachable");

    await setModalScenario("none");
  });

  it("refuses hidden tab, display:none, visibility:hidden, closed details, inert, disabled controls, scroll-clipped, occluded, and offscreen controls", async () => {
    await setModalScenario("none");

    // Hidden / not shown -> element_not_shown
    for (const selector of [
      "#hidden-tab-input",
      "#display-none-btn",
      "#vis-hidden-btn",
      "#details-input",
    ]) {
      const res = await checkElementReachabilityViaCdp(chrome.client, selector);
      expect(res.allowed).toBe(false);
      expect(res.result.code).toBe("target_not_visible");
      expect(res.result.issueCode).toBe("element_not_shown");
    }

    // Direct <summary> of closed <details> IS reachable
    const summaryRes = await checkElementReachabilityViaCdp(chrome.client, "#details-summary");
    expect(summaryRes.allowed).toBe(true);

    // Inert region -> refused (inert)
    const inertRes = await checkElementReachabilityViaCdp(chrome.client, "#inert-btn");
    expect(inertRes.allowed).toBe(false);
    expect(inertRes.result.subReason).toBe("inert");

    // Disabled, aria-disabled, disabled fieldset -> element_disabled
    for (const selector of ["#disabled-btn", "#aria-disabled-btn", "#fs-btn"]) {
      const res = await checkElementReachabilityViaCdp(chrome.client, selector);
      expect(res.allowed).toBe(false);
      expect(res.result.code).toBe("target_disabled");
      expect(res.result.issueCode).toBe("element_disabled");
    }

    // Checkbox in first <legend> of disabled <fieldset> IS reachable per HTML spec
    const legendRes = await checkElementReachabilityViaCdp(chrome.client, "#legend-cb");
    expect(legendRes.allowed).toBe(true);

    // Scroll-clipped button -> element_offscreen
    const clippedRes = await checkElementReachabilityViaCdp(chrome.client, "#clipped-btn");
    expect(clippedRes.allowed).toBe(false);
    expect(clippedRes.result.code).toBe("target_outside_viewport");
    expect(clippedRes.result.issueCode).toBe("element_offscreen");

    // Offscreen button -> refused for click, allowed for scroll
    const offscreenClick = await checkElementReachabilityViaCdp(chrome.client, "#offscreen-btn", {
      actionKind: "click",
    });
    expect(offscreenClick.allowed).toBe(false);
    expect(offscreenClick.result.code).toBe("target_outside_viewport");
    expect(offscreenClick.result.issueCode).toBe("element_offscreen");

    const offscreenScroll = await checkElementReachabilityViaCdp(chrome.client, "#offscreen-btn", {
      actionKind: "scroll",
    });
    expect(offscreenScroll.allowed).toBe(true);

    // Occluded non-approval button -> element_occluded
    const occludedRes = await checkElementReachabilityViaCdp(chrome.client, "#occluded-btn", {
      requireHitTest: true,
    });
    expect(occludedRes.allowed).toBe(false);
    expect(occludedRes.result.code).toBe("target_occluded");
    expect(occludedRes.result.issueCode).toBe("element_occluded");
    expect(occludedRes.result.occludingElementIds).toContain("occluder-card");
  });

  it("never clicks or mutates the page (0 click events recorded across the entire suite)", async () => {
    const raw = await chrome.client.send<{ result?: { value?: number } }>("Runtime.evaluate", {
      expression: "window.__clicks",
      returnByValue: true,
    });
    expect(raw.result?.value).toBe(0);
  });
});

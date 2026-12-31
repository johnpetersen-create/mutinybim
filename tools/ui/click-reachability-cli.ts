// SPDX-License-Identifier: Apache-2.0
//
// Read-only CLI for issue #3499 live CDP hit-stack & reachability inspection.
// Connects headless Chrome to a local URL, runs isolated-world readers (never
// clicks or mutates anything), and reports modal stack, approval markers, and
// any requested point or selector checks.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkClickPointViaCdp,
  checkElementReachabilityViaCdp,
  inspectPageReachabilityViaCdp,
  launchHeadlessChromeCdp,
  type CdpClickPointCheckResult,
  type CdpElementReachabilityCheckResult,
  type PageReachabilityOverview,
} from "./click-reachability-cdp";
import type { Point2D, ReachabilityActionKind } from "./click-reachability";

export interface ClickReachabilityCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

const USAGE = [
  "Usage: node --import tsx tools/ui/click-reachability-cli.ts --url <url> [options]",
  "",
  "Options:",
  "  --url <url>              Target page URL (e.g. http://127.0.0.1:3505/m/showcase-demo)",
  "  --point <x,y>            Check hit-stack approval markers at pixel point (repeatable)",
  "  --selector <css>         Check element reachability for CSS selector (repeatable)",
  "  --action <kind>          Action kind for selector checks: click|type|key|scroll|read (default: click)",
  "  --viewport <WxH>         Viewport dimensions (default: 1440x900)",
  "  --wait-selector <css>    Wait until CSS selector appears before reading",
  "  --wait-ms <ms>           Additional settle time in ms after load (default: 400)",
  "  --chrome <path>          Explicit Chrome/Chromium binary path",
  "  --json                   Emit machine-readable JSON",
  "  --help, -h               Show help",
].join("\n");

const VALID_ACTIONS = new Set<ReachabilityActionKind>([
  "click",
  "type",
  "key",
  "scroll",
  "read",
  "look",
  "wait",
]);

function parsePointArg(raw: string): Point2D | null {
  const parts = raw.split(",");
  if (parts.length !== 2) return null;
  const x = Number.parseFloat(parts[0]?.trim() ?? "");
  const y = Number.parseFloat(parts[1]?.trim() ?? "");
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function parseViewportArg(raw: string): { width: number; height: number } | null {
  const match = /^(\d+)x(\d+)$/i.exec(raw.trim());
  if (!match || !match[1] || !match[2]) return null;
  const width = Number.parseInt(match[1], 10);
  const height = Number.parseInt(match[2], 10);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

export interface ClickReachabilityCliReport {
  readonly url: string;
  readonly overview: PageReachabilityOverview;
  readonly pointChecks: readonly {
    readonly point: Point2D;
    readonly result: CdpClickPointCheckResult;
  }[];
  readonly elementChecks: readonly {
    readonly selector: string;
    readonly result: CdpElementReachabilityCheckResult;
  }[];
}

/**
 * Executes the read-only live CDP click-reachability CLI.
 *
 * Exit codes:
 * - `0`: page read succeeded and all requested checks were allowed (or overview-only mode succeeded)
 * - `1`: at least one requested point/selector check was refused
 * - `2`: invalid arguments, Chrome unavailable, or CDP read failed
 */
export async function runClickReachabilityCli(
  args: readonly string[],
  io?: ClickReachabilityCliIo,
): Promise<number> {
  const stdout = io?.stdout ?? ((line: string) => console.log(line));
  const stderr = io?.stderr ?? ((line: string) => console.error(line));

  let url: string | undefined;
  const points: Point2D[] = [];
  const selectors: string[] = [];
  let actionKind: ReachabilityActionKind = "click";
  let viewportWidth = 1440;
  let viewportHeight = 900;
  let waitSelector: string | undefined;
  let waitMs = 400;
  let chromePath: string | undefined;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--help" || arg === "-h") {
      stdout(USAGE);
      return 0;
    }
    if (arg === "--json") {
      jsonOutput = true;
      continue;
    }
    const next = args[i + 1];
    if (arg === "--url") {
      if (!next || next.startsWith("-")) {
        stderr("Error: --url requires a URL.");
        return 2;
      }
      url = next;
      i += 1;
      continue;
    }
    if (arg === "--point") {
      if (!next) {
        stderr("Error: --point requires x,y coordinates.");
        return 2;
      }
      const pt = parsePointArg(next);
      if (!pt) {
        stderr(`Error: invalid --point value "${next}" (expected x,y).`);
        return 2;
      }
      points.push(pt);
      i += 1;
      continue;
    }
    if (arg === "--selector") {
      if (!next) {
        stderr("Error: --selector requires a CSS selector.");
        return 2;
      }
      selectors.push(next);
      i += 1;
      continue;
    }
    if (arg === "--action") {
      if (!next || !VALID_ACTIONS.has(next as ReachabilityActionKind)) {
        stderr(`Error: invalid --action value "${next ?? ""}".`);
        return 2;
      }
      actionKind = next as ReachabilityActionKind;
      i += 1;
      continue;
    }
    if (arg === "--viewport") {
      if (!next) {
        stderr("Error: --viewport requires WxH (e.g. 1440x900).");
        return 2;
      }
      const parsed = parseViewportArg(next);
      if (!parsed) {
        stderr(`Error: invalid --viewport value "${next}" (expected WxH).`);
        return 2;
      }
      viewportWidth = parsed.width;
      viewportHeight = parsed.height;
      i += 1;
      continue;
    }
    if (arg === "--wait-selector") {
      if (!next) {
        stderr("Error: --wait-selector requires a CSS selector.");
        return 2;
      }
      waitSelector = next;
      i += 1;
      continue;
    }
    if (arg === "--wait-ms") {
      if (!next || !/^\d+$/.test(next)) {
        stderr(`Error: invalid --wait-ms value "${next ?? ""}".`);
        return 2;
      }
      waitMs = Number.parseInt(next, 10);
      i += 1;
      continue;
    }
    if (arg === "--chrome") {
      if (!next) {
        stderr("Error: --chrome requires an executable path.");
        return 2;
      }
      chromePath = next;
      i += 1;
      continue;
    }
    stderr(`Error: unknown option "${arg}".`);
    stderr(USAGE);
    return 2;
  }

  if (!url) {
    stderr("Error: --url is required.");
    stderr(USAGE);
    return 2;
  }

  let browser;
  try {
    browser = await launchHeadlessChromeCdp({
      chromePath,
      viewportWidth,
      viewportHeight,
    });
  } catch (err) {
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  try {
    await browser.navigate(url, waitMs);
    if (waitSelector) {
      const appeared = await browser.waitForSelector(waitSelector, 15_000);
      if (!appeared) {
        stderr(`Warning: wait-selector "${waitSelector}" did not appear within 15s.`);
      }
    }

    const overviewRes = await inspectPageReachabilityViaCdp(browser.client);
    if (!overviewRes.ok) {
      stderr(`Error: live isolated-world inspection failed (${overviewRes.error}).`);
      return 2;
    }

    const pointChecks: Array<{ point: Point2D; result: CdpClickPointCheckResult }> = [];
    for (const point of points) {
      const result = await checkClickPointViaCdp(browser.client, point);
      pointChecks.push({ point, result });
    }

    const elementChecks: Array<{
      selector: string;
      result: CdpElementReachabilityCheckResult;
    }> = [];
    for (const selector of selectors) {
      const result = await checkElementReachabilityViaCdp(browser.client, selector, {
        actionKind,
        requireHitTest: true,
      });
      elementChecks.push({ selector, result });
    }

    const report: ClickReachabilityCliReport = {
      url: overviewRes.overview.url,
      overview: overviewRes.overview,
      pointChecks,
      elementChecks,
    };

    if (jsonOutput) {
      stdout(JSON.stringify(report, null, 2));
    } else {
      stdout(
        `URL: ${report.overview.url} (${report.overview.viewport.width}x${report.overview.viewport.height})`,
      );
      stdout(
        `Isolated world verified: ${report.overview.isolatedWorldVerified ? "yes" : "no"}`,
      );
      stdout(
        `Open modals: ${report.overview.modals.length} | Approval markers: ${report.overview.approvalElements.length}`,
      );
      for (const m of report.overview.modals) {
        stdout(
          `  modal id="${m.id}" kind=${m.kind} role=${m.role ?? "-"} aria-modal=${m.ariaModal ?? "-"} approval=${m.isApprovalModal}`,
        );
      }
      for (const a of report.overview.approvalElements) {
        stdout(
          `  approval id="${a.id}" attr=${a.attribute}="${a.value}" visible=${a.visible}`,
        );
      }
      for (const pc of pointChecks) {
        stdout(
          `Point (${pc.point.x}, ${pc.point.y}): ${pc.result.decision} [${pc.result.result.code}] — ${pc.result.result.detail}`,
        );
      }
      for (const ec of elementChecks) {
        stdout(
          `Selector "${ec.selector}": ${ec.result.decision} [${ec.result.result.code}/${ec.result.result.issueCode}] — ${ec.result.result.detail}`,
        );
      }
    }

    const anyRefused =
      pointChecks.some((c) => !c.result.allowed) ||
      elementChecks.some((c) => !c.result.allowed);
    return anyRefused ? 1 : 0;
  } catch (err) {
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  } finally {
    await browser.close();
  }
}

const isMain =
  typeof process !== "undefined" &&
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  void runClickReachabilityCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

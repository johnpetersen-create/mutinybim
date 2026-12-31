// SPDX-License-Identifier: Apache-2.0
//
// Read-only live Showcase verification CLI for permitzip/mutinybim#3508.
// Launches hardened headless Chromium against a loopback Showcase URL,
// verifies hardened launch invariants, trusted isolated-world origin,
// single-tab invariant, zero injected overlays, and temp profile cleanup,
// printing a structured JSON trace summary.

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createLoopbackAllowList,
  isStrictLoopbackHost,
  parseStrictNavigationUrl,
  type BrowserGuardTraceRefusal,
} from "./browser-driver-guard";
import {
  launchHardenedCdpDriver,
  type DriverTraceEntry,
  type LaunchHardenedCdpDriverOptions,
  type LaunchedCdpBrowserDriver,
} from "./cdp-browser-driver";

export interface CdpDriverCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

export interface CdpDriverCliDependencies {
  readonly launchDriver?: (
    options: LaunchHardenedCdpDriverOptions,
  ) => Promise<LaunchedCdpBrowserDriver>;
  readonly profileExists?: (dirPath: string) => boolean;
}

export interface CdpDriverCliSummary {
  readonly ok: boolean;
  readonly targetUrl: string;
  readonly checks: {
    readonly hardenedLaunch: {
      readonly ok: boolean;
      readonly sandboxEnabled: boolean;
      readonly ignoreHTTPSErrors: boolean;
      readonly acceptDownloads: boolean;
      readonly cdpDownloadBehavior: string | null;
      readonly isolatedFreshProfile: boolean;
      readonly signedInProfileAllowed: boolean;
      readonly remoteDebuggingAddress: string | null;
    };
    readonly trustedOrigin: {
      readonly ok: boolean;
      readonly origin: string | null;
      readonly derivedFrom: string | null;
      readonly spoofDetected: boolean;
    };
    readonly singleTab: {
      readonly ok: boolean;
      readonly controllerTargetCount: number;
      readonly livePageTargetCount: number;
      readonly activeTargetId: string;
    };
    readonly zeroOverlays: {
      readonly ok: boolean;
      readonly driverDomMutationCount: number;
      readonly overlayElementsFound: number;
    };
    readonly tempProfileCleaned: boolean;
  };
  readonly viewToken: string | null;
  readonly viewGeneration: number;
  readonly refusalCount: number;
  readonly refusals: readonly BrowserGuardTraceRefusal[];
  readonly traceEventCount: number;
  readonly trace: readonly DriverTraceEntry[];
}

const USAGE =
  "Usage: node --import tsx tools/ui/cdp-browser-driver-cli.ts <loopback-url> [--timeout-ms <ms>] [--chrome <path>]";

/**
 * Runs the read-only hardened CDP driver verification against a loopback URL
 * (such as Showcase at `http://127.0.0.1:3506/m/showcase-demo`) and prints a
 * structured JSON trace summary.
 *
 * Exit codes:
 * - `0`: all hardened driver checks passed cleanly
 * - `1`: runtime / verification failure
 * - `2`: invalid CLI arguments or non-loopback target URL
 */
export async function runCdpBrowserDriverCli(
  args: readonly string[],
  io: CdpDriverCliIo = {},
  deps: CdpDriverCliDependencies = {},
): Promise<number> {
  const stdout = io.stdout ?? ((line: string) => console.log(line));
  const stderr = io.stderr ?? ((line: string) => console.error(line));
  const launchDriver = deps.launchDriver ?? launchHardenedCdpDriver;
  const profileExists = deps.profileExists ?? existsSync;

  let targetUrl: string | undefined;
  let timeoutMs = 15_000;
  let executablePath: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--help" || arg === "-h") {
      stdout(USAGE);
      return 0;
    }
    if (arg === "--url") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        stderr("Error: --url requires a loopback URL.");
        stderr(USAGE);
        return 2;
      }
      targetUrl = next;
      i += 1;
      continue;
    }
    if (arg.startsWith("--url=")) {
      targetUrl = arg.slice("--url=".length).trim();
      continue;
    }
    if (arg === "--timeout-ms") {
      const next = args[i + 1];
      const parsed = next ? Number(next) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed < 1000) {
        stderr("Error: --timeout-ms must be a number >= 1000.");
        return 2;
      }
      timeoutMs = Math.floor(parsed);
      i += 1;
      continue;
    }
    if (arg.startsWith("--timeout-ms=")) {
      const parsed = Number(arg.slice("--timeout-ms=".length));
      if (!Number.isFinite(parsed) || parsed < 1000) {
        stderr("Error: --timeout-ms must be a number >= 1000.");
        return 2;
      }
      timeoutMs = Math.floor(parsed);
      continue;
    }
    if (arg === "--chrome") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        stderr("Error: --chrome requires an executable path.");
        return 2;
      }
      executablePath = next;
      i += 1;
      continue;
    }
    if (arg.startsWith("--chrome=")) {
      executablePath = arg.slice("--chrome=".length).trim();
      continue;
    }
    if (arg.startsWith("-")) {
      stderr(`Error: unknown option "${arg}".`);
      stderr(USAGE);
      return 2;
    }
    if (!targetUrl) {
      targetUrl = arg;
    } else {
      stderr(`Error: unexpected extra argument "${arg}".`);
      stderr(USAGE);
      return 2;
    }
  }

  if (!targetUrl) {
    stderr("Error: missing target loopback URL.");
    stderr(USAGE);
    return 2;
  }

  const parsedTarget = parseStrictNavigationUrl(targetUrl);
  if (!parsedTarget.ok) {
    stderr(`Error: invalid target URL: ${parsedTarget.message}`);
    return 2;
  }
  if (!isStrictLoopbackHost(parsedTarget.host)) {
    stderr(`Error: target host "${parsedTarget.host}" is not a strict loopback host.`);
    return 2;
  }

  const allowedHosts = createLoopbackAllowList([parsedTarget.port], {
    hosts: [parsedTarget.host],
    schemes: [parsedTarget.scheme],
  });

  let driver: LaunchedCdpBrowserDriver | null = null;
  let userDataDir = "";

  try {
    driver = await launchDriver({
      allowedHosts,
      loopbackOnly: true,
      ...(executablePath !== undefined ? { executablePath } : {}),
      launchTimeoutMs: timeoutMs,
      commandTimeoutMs: timeoutMs,
    });
    userDataDir = driver.userDataDir;

    const navOutcome = await driver.navigate(parsedTarget.href, {
      waitForLoad: true,
      waitForLoadMs: timeoutMs,
    });

    if (navOutcome.decision === "refuse") {
      stderr(`Error: navigation refused (${navOutcome.code}): ${navOutcome.message}`);
      await driver.close();
      return 1;
    }

    const originResult = await driver.readTrustedOrigin();
    const liveTargets = await driver.listLivePageTargets();
    const overlayResult = await driver.verifyZeroInjectedOverlays();

    let viewToken: string | null = null;
    if (originResult.ok) {
      const snapshot = await driver.captureViewSnapshot();
      viewToken = snapshot.viewToken;
    }

    const state = driver.getState();
    const launchCfg = driver.getLaunchConfig();
    const refusals = driver.getTraceRefusals();

    await driver.close();
    const trace = driver.getTrace();
    const tempProfileCleaned = userDataDir.length > 0 ? !profileExists(userDataDir) : true;

    const hardenedLaunchOk =
      launchCfg !== null &&
      launchCfg.sandboxEnabled === true &&
      launchCfg.ignoreHTTPSErrors === false &&
      launchCfg.acceptDownloads === false &&
      launchCfg.cdpDownloadBehavior === "deny" &&
      launchCfg.isolatedFreshProfile === true &&
      launchCfg.signedInProfileAllowed === false;

    const singleTabOk =
      state.openTargetIds.length === 1 &&
      liveTargets.length === 1 &&
      liveTargets[0]?.targetId === state.activeTargetId;

    const allOk =
      hardenedLaunchOk &&
      originResult.ok &&
      singleTabOk &&
      overlayResult.ok &&
      tempProfileCleaned &&
      refusals.length === 0;

    const summary: CdpDriverCliSummary = {
      ok: allOk,
      targetUrl: parsedTarget.sanitizedUrl,
      checks: {
        hardenedLaunch: {
          ok: hardenedLaunchOk,
          sandboxEnabled: launchCfg?.sandboxEnabled ?? false,
          ignoreHTTPSErrors: launchCfg?.ignoreHTTPSErrors ?? true,
          acceptDownloads: launchCfg?.acceptDownloads ?? true,
          cdpDownloadBehavior: launchCfg?.cdpDownloadBehavior ?? null,
          isolatedFreshProfile: launchCfg?.isolatedFreshProfile ?? false,
          signedInProfileAllowed: launchCfg?.signedInProfileAllowed ?? true,
          remoteDebuggingAddress: launchCfg?.remoteDebuggingAddress ?? null,
        },
        trustedOrigin: {
          ok: originResult.ok,
          origin: originResult.ok ? originResult.origin : null,
          derivedFrom: originResult.ok ? originResult.derivedFrom : null,
          spoofDetected: originResult.spoofDetected,
        },
        singleTab: {
          ok: singleTabOk,
          controllerTargetCount: state.openTargetIds.length,
          livePageTargetCount: liveTargets.length,
          activeTargetId: state.activeTargetId,
        },
        zeroOverlays: {
          ok: overlayResult.ok,
          driverDomMutationCount: overlayResult.driverDomMutationCount,
          overlayElementsFound: overlayResult.overlayElementsFound,
        },
        tempProfileCleaned,
      },
      viewToken,
      viewGeneration: state.viewGeneration,
      refusalCount: refusals.length,
      refusals,
      traceEventCount: trace.length,
      trace,
    };

    stdout(JSON.stringify(summary, null, 2));
    return allOk ? 0 : 1;
  } catch (err) {
    if (driver) {
      await driver.close().catch(() => {});
    }
    const detail = err instanceof Error ? err.message : String(err);
    stderr(`Error: ${detail}`);
    return 1;
  }
}

const isMain =
  typeof process !== "undefined" &&
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  void runCdpBrowserDriverCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

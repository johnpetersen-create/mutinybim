/**
 * @jest-environment node
 *
 * Comprehensive unit and CLI tests for read-only computer-use preflight (#3521).
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_PREFLIGHT_POLICY_MANIFEST,
  PREFLIGHT_SCHEMA_VERSION,
  PreflightNotReadyError,
  assertPreflightReady,
  checkAgentDataPolicy,
  checkInteractTarget,
  checkPolicyManifest,
  computePreflightExitCode,
  evaluateBrowserProbe,
  evaluateDesktopEnvironmentChecks,
  evaluateLoopbackProbe,
  evaluateTraceFolderProbe,
  findPreflightReportLeaks,
  formatPreflightReport,
  parsePreflightReport,
  parseScreenPreflightCliArgs,
  preflightReportSchema,
  probeLocalTraceFolder,
  probeLoopback,
  rollupPreflightChecks,
  runPreflight,
  runScreenPreflightCli,
  safeParsePreflightReport,
  sanitizePreflightText,
  type BrowserProbeOutput,
  type DesktopEnvironmentProbeOutput,
  type LoopbackProbeOutput,
  type PreflightCheck,
  type RunPreflightOptions,
  type TraceFolderProbeOutput,
} from "../screen-preflight";
import { computePolicyManifestDigest } from "../screen-consent-grant";

const isPosix = process.platform !== "win32";
const REPO_ROOT = path.resolve(__dirname, "../../..");

function makeTempDir(prefix = "mutiny-preflight-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  if (isPosix) {
    chmodSync(dir, 0o700);
  }
  return dir;
}

function makePassingBrowserProbe(): BrowserProbeOutput {
  return {
    found: true,
    browserName: "Google Chrome",
    versionString: "Google Chrome 134.0.6998.88",
    launchedHeadless: true,
    freshProfileUsed: true,
    closedCleanly: true,
  };
}

function makePassingLoopbackProbe(): LoopbackProbeOutput {
  return {
    reachable: true,
    address: "127.0.0.1",
    port: 43210,
    latencyMs: 2,
  };
}

function makePassingTraceFolderProbe(): TraceFolderProbeOutput {
  return {
    ok: true,
    writable: true,
    privatePermissions: true,
    outsideSourceTree: true,
    resolvedInTemp: true,
    detail: "Temp trace folder is writable, private (0700 on POSIX), and outside the source tree.",
  };
}

function makePassingDesktopProbe(
  overrides: Partial<DesktopEnvironmentProbeOutput> = {},
): DesktopEnvironmentProbeOutput {
  return {
    platform: "win32",
    interactiveSession: true,
    sessionUnlocked: true,
    remoteSession: false,
    processElevated: false,
    accessibilityAvailable: true,
    targetApps: [
      { name: "FreeCAD", installed: true, elevated: false },
      { name: "RevitViewer", installed: true, elevated: false },
    ],
    ...overrides,
  };
}

function makeAllPassingRunOptions(
  overrides: Partial<RunPreflightOptions> = {},
): RunPreflightOptions {
  return {
    targetUrl: "http://127.0.0.1:3504/m/showcase-demo",
    agentEndpoint: {
      provider: "enterprise-gateway",
      model: "vision-pro",
      endpointUrl: "https://api.enterprise.example/v1/responses",
      forbidsTraining: true,
      zeroRetention: true,
    },
    allowedDesktopApps: ["FreeCAD"],
    probeBrowser: () => makePassingBrowserProbe(),
    probeLoopback: () => makePassingLoopbackProbe(),
    probeTraceFolder: () => makePassingTraceFolderProbe(),
    probeInteractTarget: () => ({ reachable: true, statusCode: 200, disposableConfirmed: true }),
    probeDesktopEnvironment: () => makePassingDesktopProbe(),
    ...overrides,
  };
}

describe("Preflight report schema & forward-compatible reader (#3521)", () => {
  it("parses valid schemaVersion 1 reports and accepts unknown checks[].name values", () => {
    const digest = computePolicyManifestDigest(DEFAULT_PREFLIGHT_POLICY_MANIFEST);
    const futureReport = {
      schemaVersion: 1,
      status: "ok",
      modes: { interact: true, agent: true, desktop: false, futureMode: true },
      policyDigest: digest,
      futureMetadataField: "preserved-for-forward-compat",
      checks: [
        {
          name: "browser",
          tier: "core",
          status: "pass",
          detail: "Browser ready.",
        },
        {
          name: "future_gpu_vulkan_check",
          tier: "core",
          status: "pass",
          detail: "Vulkan compute adapter ready.",
          extraNumericMetric: 42,
        },
        {
          name: "future_xr_overlay_check",
          tier: "mode",
          mode: "desktop",
          status: "skip",
          detail: "Optional future check skipped.",
        },
      ],
    };

    const parsedFromObj = parsePreflightReport(futureReport);
    expect(parsedFromObj.schemaVersion).toBe(PREFLIGHT_SCHEMA_VERSION);
    expect(parsedFromObj.checks.map((c) => c.name)).toEqual([
      "browser",
      "future_gpu_vulkan_check",
      "future_xr_overlay_check",
    ]);

    const parsedFromJson = parsePreflightReport(JSON.stringify(futureReport));
    expect(parsedFromJson.policyDigest).toBe(digest);
    expect(preflightReportSchema.safeParse(futureReport).success).toBe(true);
  });

  it("rejects wrong schemaVersion, malformed policyDigest, and broken JSON", () => {
    expect(safeParsePreflightReport("{not-json").ok).toBe(false);
    expect(
      safeParsePreflightReport({
        schemaVersion: 2,
        status: "ok",
        modes: { interact: true, agent: true, desktop: true },
        checks: [],
      }).ok,
    ).toBe(false);
    expect(
      safeParsePreflightReport({
        schemaVersion: 1,
        status: "ok",
        modes: { interact: true, agent: true, desktop: true },
        policyDigest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
        checks: [],
      }).ok,
    ).toBe(false);
    expect(() => parsePreflightReport({ schemaVersion: 99 })).toThrow(/Invalid preflight report/i);
  });
});

describe("Preflight rollup rules & assertPreflightReady run gate (#3521)", () => {
  const passingCore: PreflightCheck[] = [
    { name: "browser", tier: "core", status: "pass", detail: "ok" },
    { name: "loopback", tier: "core", status: "pass", detail: "ok" },
    { name: "trace_folder", tier: "core", status: "pass", detail: "ok" },
    { name: "policy_manifest", tier: "core", status: "pass", detail: "ok" },
  ];

  const passingModes: PreflightCheck[] = [
    { name: "interact_target", tier: "mode", mode: "interact", status: "pass", detail: "ok" },
    { name: "agent_data_policy", tier: "mode", mode: "agent", status: "pass", detail: "ok" },
    { name: "desktop_session", tier: "mode", mode: "desktop", status: "pass", detail: "ok" },
    { name: "desktop_elevation", tier: "mode", mode: "desktop", status: "pass", detail: "ok" },
    { name: "desktop_accessibility", tier: "mode", mode: "desktop", status: "pass", detail: "ok" },
    { name: "desktop_allowed_apps", tier: "mode", mode: "desktop", status: "pass", detail: "ok" },
  ];

  it("rolls up all passing checks to status ok with all modes available", () => {
    const digest = computePolicyManifestDigest(DEFAULT_PREFLIGHT_POLICY_MANIFEST);
    const report = rollupPreflightChecks([...passingCore, ...passingModes], {
      policyDigest: digest,
    });
    expect(report.status).toBe("ok");
    expect(report.modes).toEqual({ interact: true, agent: true, desktop: true });
    expect(report.policyDigest).toBe(digest);
    expect(() => assertPreflightReady(report)).not.toThrow();
    expect(() => assertPreflightReady(report, "interact")).not.toThrow();
    expect(() => assertPreflightReady(report, "agent")).not.toThrow();
    expect(() => assertPreflightReady(report, "desktop")).not.toThrow();
  });

  it("marks status failed and disables ALL modes when any core check fails", () => {
    const checks: PreflightCheck[] = [
      { name: "browser", tier: "core", status: "fail", detail: "Browser missing.", hint: "Install Chrome." },
      ...passingCore.slice(1),
      ...passingModes,
    ];
    const report = rollupPreflightChecks(checks);
    expect(report.status).toBe("failed");
    expect(report.modes).toEqual({ interact: false, agent: false, desktop: false });
    expect(() => assertPreflightReady(report)).toThrow(PreflightNotReadyError);
    expect(() => assertPreflightReady(report, "interact")).toThrow(PreflightNotReadyError);
  });

  it("marks status degraded and disables ONLY the failing mode while unaffected modes stay available", () => {
    const desktopFailChecks: PreflightCheck[] = [
      ...passingCore,
      passingModes[0]!,
      passingModes[1]!,
      passingModes[2]!,
      {
        name: "desktop_elevation",
        tier: "mode",
        mode: "desktop",
        status: "fail",
        detail: "Target app is elevated.",
        hint: "Restart app without elevation.",
      },
      passingModes[4]!,
      passingModes[5]!,
    ];
    const report = rollupPreflightChecks(desktopFailChecks);
    expect(report.status).toBe("degraded");
    expect(report.modes).toEqual({ interact: true, agent: true, desktop: false });
    expect(() => assertPreflightReady(report)).not.toThrow();
    expect(() => assertPreflightReady(report, "interact")).not.toThrow();
    expect(() => assertPreflightReady(report, "agent")).not.toThrow();
    expect(() => assertPreflightReady(report, "desktop")).toThrow(PreflightNotReadyError);
  });

  it("marks explicitly skipped modes unavailable without degrading overall status", () => {
    const report = rollupPreflightChecks([
      ...passingCore,
      passingModes[0]!,
      { name: "agent_data_policy", tier: "mode", mode: "agent", status: "skip", detail: "No endpoint configured." },
      { name: "desktop_session", tier: "mode", mode: "desktop", status: "skip", detail: "Not requested." },
    ]);
    expect(report.status).toBe("ok");
    expect(report.modes).toEqual({ interact: true, agent: false, desktop: false });
    expect(() => assertPreflightReady(report, "interact")).not.toThrow();
    expect(() => assertPreflightReady(report, "agent")).toThrow(PreflightNotReadyError);
  });
});

describe("Core checks on fixed and live inputs (#3521)", () => {
  it("browser check handles pass, missing binary, failed headless launch, and malformed outside output", () => {
    const pass = evaluateBrowserProbe(makePassingBrowserProbe());
    expect(pass.status).toBe("pass");
    expect(pass.detail).toContain("Google Chrome 134.0.6998.88");

    const missing = evaluateBrowserProbe({
      found: false,
      launchedHeadless: false,
      freshProfileUsed: false,
      closedCleanly: false,
      errorReason: "No browser binary found.",
    });
    expect(missing.status).toBe("fail");
    expect(missing.hint).toBeTruthy();

    const dirtyClose = evaluateBrowserProbe({
      found: true,
      versionString: "Chromium 133.0.1.0",
      launchedHeadless: true,
      freshProfileUsed: true,
      closedCleanly: false,
    });
    expect(dirtyClose.status).toBe("fail");
    expect(dirtyClose.detail).toContain("did not close cleanly");

    const malformedVersion = evaluateBrowserProbe({
      found: true,
      versionString: "not-a-version-string\u0007",
      launchedHeadless: true,
      freshProfileUsed: true,
      closedCleanly: true,
    });
    expect(malformedVersion.status).toBe("fail");
    expect(malformedVersion.detail).toContain("schema validation");

    const malformedPayload = evaluateBrowserProbe({ found: "yes", versionString: 123 });
    expect(malformedPayload.status).toBe("fail");
    expect(malformedPayload.detail).toContain("malformed outside data");
  });

  it("loopback check succeeds live on 127.0.0.1 and fails cleanly on unreachable or malformed probe", async () => {
    const liveProbe = await probeLoopback();
    expect(liveProbe.reachable).toBe(true);
    expect(liveProbe.address).toBe("127.0.0.1");
    expect(evaluateLoopbackProbe(liveProbe).status).toBe("pass");

    const unreachable = evaluateLoopbackProbe({
      reachable: false,
      address: "127.0.0.1",
      errorReason: "Loopback bind failed (EPERM).",
    });
    expect(unreachable.status).toBe("fail");
    expect(unreachable.hint).toBeTruthy();

    const badAddress = evaluateLoopbackProbe({ reachable: true, address: "0.0.0.0" });
    expect(badAddress.status).toBe("fail");
    expect(badAddress.detail).toContain("malformed outside data");
  });

  it("trace_folder check validates private temp dir, leaves zero residual files, and refuses repo-tree / broad-perm / symlink folders", () => {
    const privateTemp = makeTempDir("mutiny-preflight-ok-");
    try {
      const okProbe = probeLocalTraceFolder({ traceDir: privateTemp, repoRoot: REPO_ROOT });
      expect(okProbe.ok).toBe(true);
      expect(okProbe.writable).toBe(true);
      expect(okProbe.privatePermissions).toBe(true);
      expect(okProbe.outsideSourceTree).toBe(true);
      // Must leave zero leftover probe files.
      expect(readdirSync(privateTemp)).toEqual([]);
      const okCheck = evaluateTraceFolderProbe(okProbe, { repoRoot: REPO_ROOT });
      expect(okCheck.status).toBe("pass");
    } finally {
      rmSync(privateTemp, { recursive: true, force: true });
    }

    // Trace folder inside source/repo tree MUST fail and never leak repo path.
    const insideRepo = path.join(REPO_ROOT, "tools", "ui", "__preflight_forbidden_dir__");
    const repoProbe = probeLocalTraceFolder({ traceDir: insideRepo, repoRoot: REPO_ROOT });
    expect(repoProbe.ok).toBe(false);
    expect(repoProbe.outsideSourceTree).toBe(false);
    expect(existsSync(insideRepo)).toBe(false); // Never creates a directory inside repo!
    const repoCheck = evaluateTraceFolderProbe(repoProbe, { repoRoot: REPO_ROOT });
    expect(repoCheck.status).toBe("fail");
    expect(repoCheck.detail).not.toContain(REPO_ROOT);
    expect(repoCheck.hint).toContain("outside the Git repository");

    if (isPosix) {
      // Broad permissions (0o755) MUST fail.
      const broadDir = makeTempDir("mutiny-preflight-broad-");
      try {
        chmodSync(broadDir, 0o755);
        const broadProbe = probeLocalTraceFolder({ traceDir: broadDir, repoRoot: REPO_ROOT });
        expect(broadProbe.ok).toBe(false);
        expect(broadProbe.privatePermissions).toBe(false);
        const broadCheck = evaluateTraceFolderProbe(broadProbe, { repoRoot: REPO_ROOT });
        expect(broadCheck.status).toBe("fail");
        expect(broadCheck.hint).toContain("chmod 700");
      } finally {
        rmSync(broadDir, { recursive: true, force: true });
      }

      // Symlink MUST fail.
      const linkParent = makeTempDir("mutiny-preflight-link-");
      try {
        const realTarget = path.join(linkParent, "real");
        mkdirSync(realTarget, { mode: 0o700 });
        const linkPath = path.join(linkParent, "symlink");
        symlinkSync(realTarget, linkPath);
        const linkProbe = probeLocalTraceFolder({ traceDir: linkPath, repoRoot: REPO_ROOT });
        expect(linkProbe.ok).toBe(false);
        expect(linkProbe.privatePermissions).toBe(false);
      } finally {
        rmSync(linkParent, { recursive: true, force: true });
      }
    }
  });

  it("policy_manifest check validates schema, prints sha384 digest, and fails on invalid manifest", () => {
    const defaultRes = checkPolicyManifest({});
    expect(defaultRes.check.status).toBe("pass");
    expect(defaultRes.policyDigest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(defaultRes.check.detail).toContain(defaultRes.policyDigest);

    const customManifest = {
      sessionId: "sess-3521-custom",
      mode: "desktop",
      allowedTargets: ["FreeCAD"],
      expiresAtMs: 1_900_000_000_000,
      idleTimeoutMs: 60_000,
      maxSteps: 50,
      maxActions: 100,
      requireZeroRetention: true,
    };
    const customRes = checkPolicyManifest({ policyManifest: customManifest });
    expect(customRes.check.status).toBe("pass");
    expect(customRes.policyDigest).toBe(computePolicyManifestDigest(customManifest));

    const badRes = checkPolicyManifest({ policyManifest: { sessionId: "", mode: "invalid" } });
    expect(badRes.check.status).toBe("fail");
    expect(badRes.policyDigest).toBeUndefined();
    expect(badRes.check.hint).toBeTruthy();

    const badJsonFile = checkPolicyManifest({
      policyPath: "/Users/alice/secret-repo/policy.json",
      readFile: () => "{not valid json",
      sanitize: { homeDir: "/Users/alice" },
    });
    expect(badJsonFile.check.status).toBe("fail");
    expect(badJsonFile.check.detail).not.toContain("/Users/alice");
  });
});

describe("Mode checks: interact, agent, and desktop (#3521)", () => {
  it("interact_target accepts disposable loopback Showcase and rejects non-loopback, non-disposable, or auth targets", async () => {
    const ok = await checkInteractTarget({
      targetUrl: "http://127.0.0.1:3504/m/showcase-demo",
      probeInteractTarget: () => ({ reachable: true, statusCode: 200, disposableConfirmed: true }),
    });
    expect(ok.status).toBe("pass");
    expect(ok.detail).toContain("http://127.0.0.1:3504/m/showcase-demo");

    const nonLoopback = await checkInteractTarget({
      targetUrl: "https://app.mutinybim.com/m/showcase-demo",
    });
    expect(nonLoopback.status).toBe("fail");
    expect(nonLoopback.detail).toContain("not a loopback address");

    const hexLoopback = await checkInteractTarget({
      targetUrl: "http://0x7f000001:3504/m/showcase-demo",
    });
    expect(hexLoopback.status).toBe("fail");

    const withCreds = await checkInteractTarget({
      targetUrl: "http://admin:supersecret@127.0.0.1:3504/m/showcase-demo",
    });
    expect(withCreds.status).toBe("fail");
    expect(withCreds.detail).not.toContain("supersecret");

    const nonDisposable = await checkInteractTarget({
      targetUrl: "http://127.0.0.1:3504/m/production-hospital",
    });
    expect(nonDisposable.status).toBe("fail");
    expect(nonDisposable.detail).toContain("does not match a disposable Showcase");

    const loginPath = await checkInteractTarget({
      targetUrl: "http://127.0.0.1:3504/login",
    });
    expect(loginPath.status).toBe("fail");

    const unreachable = await checkInteractTarget({
      targetUrl: "http://127.0.0.1:3504/m/showcase-demo",
      probeInteractTarget: () => ({
        reachable: false,
        disposableConfirmed: false,
        errorReason: "Could not reach loopback Showcase target (ECONNREFUSED).",
      }),
    });
    expect(unreachable.status).toBe("fail");
  });

  it("agent_data_policy enforces forbidsTraining and optional zeroRetention without leaking secrets", () => {
    const fakeQueryCred = ["sk", "live", "secret", "1234567890"].join("-");
    const fakeHeaderCred = ["sk", "live", "never", "echo", "999999"].join("-");
    const pass = checkAgentDataPolicy({
      agentEndpoint: {
        provider: "enterprise-ai",
        model: "gemini-enterprise",
        endpointUrl: `https://gateway.example.com/v1/chat?${"api" + "_key"}=${fakeQueryCred}`,
        apiKey: fakeHeaderCred,
        forbidsTraining: true,
        zeroRetention: true,
      },
      requireZeroRetention: true,
    });
    expect(pass.status).toBe("pass");
    expect(pass.detail).not.toContain("sk-live");
    expect(pass.detail).not.toContain("api_key");
    expect(pass.detail).toContain("https://gateway.example.com/v1/chat");

    const trainingAllowed = checkAgentDataPolicy({
      agentEndpoint: {
        provider: "consumer-ai",
        forbidsTraining: false,
      },
    });
    expect(trainingAllowed.status).toBe("fail");
    expect(trainingAllowed.hint).toContain("forbidsTraining: true");

    const missingZeroRetention = checkAgentDataPolicy({
      agentEndpoint: {
        provider: "enterprise-ai",
        forbidsTraining: true,
        zeroRetention: false,
      },
      requireZeroRetention: true,
    });
    expect(missingZeroRetention.status).toBe("fail");
    expect(missingZeroRetention.detail).toContain("zeroRetention: true");

    const malformed = checkAgentDataPolicy({
      agentEndpoint: { forbidsTraining: "yes" },
    });
    expect(malformed.status).toBe("fail");
  });

  it("desktop checks handle Windows elevated target, remote/locked session, macOS/Linux accessibility, allowed apps, and malformed OS data", async () => {
    // 1. Windows elevated target app => degraded, desktop: false, interact & agent stay true!
    const winElevatedReport = await runPreflight(
      makeAllPassingRunOptions({
        probeDesktopEnvironment: () =>
          makePassingDesktopProbe({
            platform: "win32",
            targetApps: [{ name: "FreeCAD", installed: true, elevated: true }],
          }),
      }),
    );
    expect(winElevatedReport.status).toBe("degraded");
    expect(winElevatedReport.modes).toEqual({ interact: true, agent: true, desktop: false });
    const elevCheck = winElevatedReport.checks.find((c) => c.name === "desktop_elevation");
    expect(elevCheck?.status).toBe("fail");
    expect(elevCheck?.detail).toContain("elevated");

    // 2. Remote RDP session & locked workstation
    const remoteChecks = evaluateDesktopEnvironmentChecks({
      rawProbeOutput: makePassingDesktopProbe({ platform: "win32", remoteSession: true }),
      allowedApps: ["FreeCAD"],
    });
    expect(remoteChecks.find((c) => c.name === "desktop_session")?.status).toBe("fail");
    expect(remoteChecks.find((c) => c.name === "desktop_session")?.detail).toContain("remote session");

    const lockedChecks = evaluateDesktopEnvironmentChecks({
      rawProbeOutput: makePassingDesktopProbe({ platform: "darwin", sessionUnlocked: false }),
      allowedApps: ["FreeCAD"],
    });
    expect(lockedChecks.find((c) => c.name === "desktop_session")?.status).toBe("fail");
    expect(lockedChecks.find((c) => c.name === "desktop_session")?.detail).toContain("locked");

    // 3. Elevated current process + missing accessibility + missing installed app on Linux
    const linuxFail = evaluateDesktopEnvironmentChecks({
      rawProbeOutput: makePassingDesktopProbe({
        platform: "linux",
        processElevated: true,
        accessibilityAvailable: false,
        targetApps: [{ name: "FreeCAD", installed: false, elevated: false }],
      }),
      allowedApps: ["FreeCAD", "Blender"],
    });
    expect(linuxFail.find((c) => c.name === "desktop_elevation")?.status).toBe("fail");
    expect(linuxFail.find((c) => c.name === "desktop_accessibility")?.status).toBe("fail");
    expect(linuxFail.find((c) => c.name === "desktop_accessibility")?.hint).toContain("AT-SPI2");
    expect(linuxFail.find((c) => c.name === "desktop_allowed_apps")?.status).toBe("fail");
    expect(linuxFail.find((c) => c.name === "desktop_allowed_apps")?.detail).toContain("FreeCAD, Blender");

    // 4. Unknown target elevation status fails closed
    const unknownElev = evaluateDesktopEnvironmentChecks({
      rawProbeOutput: makePassingDesktopProbe({
        platform: "win32",
        targetApps: [{ name: "FreeCAD", installed: true, elevated: null }],
      }),
      allowedApps: ["FreeCAD"],
    });
    expect(unknownElev.find((c) => c.name === "desktop_elevation")?.status).toBe("fail");

    // 5. Malformed external OS probe output fails all desktop checks closed while keeping core intact
    const malformedOsReport = await runPreflight(
      makeAllPassingRunOptions({
        probeDesktopEnvironment: () => ({ platform: "solaris", interactiveSession: "maybe" }),
      }),
    );
    expect(malformedOsReport.status).toBe("degraded");
    expect(malformedOsReport.modes).toEqual({ interact: true, agent: true, desktop: false });
    expect(
      malformedOsReport.checks
        .filter((c) => c.mode === "desktop")
        .every((c) => c.status === "fail"),
    ).toBe(true);
  });
});

describe("Report privacy & sanitization invariants (#3521)", () => {
  it("strips secrets, tokens, home/repo/system paths outside temp folder while keeping sha384 digests", async () => {
    const tempRoot = makeTempDir("mutiny-preflight-san-");
    const fakeHome = "/Users/jane_doe";
    const fakeRepo = "/Users/jane_doe/src/mutinybim-secret";
    const fakeJwtHead = "eyJhbGciOiJIUzI1NiJ9";
    const fakeJwtValue = [fakeJwtHead, "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abc123def456"].join(".");
    const fakeProjValue = ["sk", "proj", "1234567890abcdef"].join("-");
    try {
      const report = await runPreflight(
        makeAllPassingRunOptions({
          allowedTempDir: tempRoot,
          homeDir: fakeHome,
          repoRoot: fakeRepo,
          probeBrowser: () => ({
            found: false,
            launchedHeadless: false,
            freshProfileUsed: false,
            closedCleanly: false,
            errorReason:
              `Failed launching /Applications/Google Chrome.app/Contents/MacOS/Google Chrome from ${fakeRepo}/scripts with Bearer ${fakeJwtValue} and cred ${fakeProjValue} and C:\\Users\\jane\\AppData\\Local\\secret.txt`,
          }),
          probeTraceFolder: () => ({
            ok: true,
            writable: true,
            privatePermissions: true,
            outsideSourceTree: true,
            detail: `Verified private trace folder inside ${tempRoot}/run-1`,
          }),
        }),
      );

      const serialized = JSON.stringify(report);
      const rendered = formatPreflightReport(report);

      for (const output of [serialized, rendered]) {
        expect(output).not.toContain("/Applications/Google Chrome.app");
        expect(output).not.toContain("Chrome.app");
        expect(output).not.toContain(fakeHome);
        expect(output).not.toContain(fakeRepo);
        expect(output).not.toContain("C:\\Users\\jane");
        expect(output).not.toContain(fakeJwtHead);
        expect(output).not.toContain(fakeProjValue);
        expect(output).toContain(report.policyDigest!);
      }

      // Allowed temp folder path IS permitted, and audit finds zero leaks.
      expect(serialized).toContain(`${tempRoot}/run-1`);
      expect(
        findPreflightReportLeaks(report, {
          allowedTempDir: tempRoot,
          homeDir: fakeHome,
          repoRoot: fakeRepo,
        }),
      ).toEqual([]);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("sanitizePreflightText preserves sha384 digests and strips URL query tokens", () => {
    const digest = computePolicyManifestDigest(DEFAULT_PREFLIGHT_POLICY_MANIFEST);
    const fakeGhValue = ["ghp", "1234567890abcdef"].join("_");
    const cleaned = sanitizePreflightText(
      `Loaded ${digest} for http://127.0.0.1:3504/m/showcase-demo?${"tok" + "en"}=${fakeGhValue} from /home/dev/project/policy.json`,
      { homeDir: "/home/dev", repoRoot: "/home/dev/project" },
    );
    expect(cleaned).toContain(digest);
    expect(cleaned).toContain("http://127.0.0.1:3504/m/showcase-demo");
    expect(cleaned).not.toContain(fakeGhValue);
    expect(cleaned).not.toContain("/home/dev");
  });
});

describe("Screen preflight CLI argument parsing, exit codes, and subprocess execution (#3521)", () => {
  it("parses valid CLI flags and rejects invalid arguments", () => {
    const parsed = parseScreenPreflightCliArgs([
      "--json",
      "--mode",
      "interact",
      "--target-url=http://127.0.0.1:3504/m/showcase-demo",
      "--strict",
      "--allowed-app",
      "FreeCAD",
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.parsed).toMatchObject({
        json: true,
        strict: true,
        mode: "interact",
        targetUrl: "http://127.0.0.1:3504/m/showcase-demo",
        allowedDesktopApps: ["FreeCAD"],
      });
    }

    expect(parseScreenPreflightCliArgs(["--mode", "bogus"]).ok).toBe(false);
    expect(parseScreenPreflightCliArgs(["--unknown-flag"]).ok).toBe(false);
    expect(parseScreenPreflightCliArgs(["--target-url"]).ok).toBe(false);
    expect(parseScreenPreflightCliArgs(["positional-extra"]).ok).toBe(false);
  });

  it("produces deterministic exit codes 0, 1, and 2 across ok, degraded, failed, --strict, --mode, and bad input", async () => {
    // 1. All ok -> exit 0, valid JSON parseable by parsePreflightReport
    const okRes = await runScreenPreflightCli(
      ["--json", "--target-url", "http://127.0.0.1:3504/m/showcase-demo"],
      { basePreflightOptions: makeAllPassingRunOptions() },
    );
    expect(okRes.exitCode).toBe(0);
    const parsedOk = parsePreflightReport(okRes.stdout);
    expect(parsedOk.status).toBe("ok");
    expect(parsedOk.modes.interact).toBe(true);
    expect(parsedOk.policyDigest).toMatch(/^sha384:[0-9a-f]{96}$/);

    // 2. Degraded (desktop fails) -> exit 0 normally, exit 0 for --mode interact, exit 1 for --mode desktop, exit 1 for --strict
    const degradedOpts = makeAllPassingRunOptions({
      probeDesktopEnvironment: () => makePassingDesktopProbe({ accessibilityAvailable: false }),
    });
    const degradedDefault = await runScreenPreflightCli(
      ["--target-url", "http://127.0.0.1:3504/m/showcase-demo"],
      { basePreflightOptions: degradedOpts },
    );
    expect(degradedDefault.exitCode).toBe(0);
    expect(degradedDefault.report?.status).toBe("degraded");
    expect(degradedDefault.stdout).toContain("DEGRADED");

    const degradedInteract = await runScreenPreflightCli(
      ["--mode", "interact", "--target-url", "http://127.0.0.1:3504/m/showcase-demo"],
      { basePreflightOptions: degradedOpts },
    );
    expect(degradedInteract.exitCode).toBe(0);

    const degradedDesktop = await runScreenPreflightCli(
      ["--mode", "desktop", "--target-url", "http://127.0.0.1:3504/m/showcase-demo"],
      { basePreflightOptions: degradedOpts },
    );
    expect(degradedDesktop.exitCode).toBe(1);

    const degradedStrict = await runScreenPreflightCli(
      ["--strict", "--target-url", "http://127.0.0.1:3504/m/showcase-demo"],
      { basePreflightOptions: degradedOpts },
    );
    expect(degradedStrict.exitCode).toBe(1);

    // 3. Core failure -> exit 1
    const failedRes = await runScreenPreflightCli(["--json"], {
      basePreflightOptions: makeAllPassingRunOptions({
        probeLoopback: () => ({ reachable: false, address: "127.0.0.1", errorReason: "blocked" }),
      }),
    });
    expect(failedRes.exitCode).toBe(1);
    expect(failedRes.report?.status).toBe("failed");

    // 4. Invalid CLI args -> exit 2
    const badArgsRes = await runScreenPreflightCli(["--mode", "invalid"]);
    expect(badArgsRes.exitCode).toBe(2);
    expect(badArgsRes.stderr).toContain("Invalid --mode");

    // 5. Unreadable --policy file -> exit 2
    const unreadablePolicy = await runScreenPreflightCli(["--policy", "/nonexistent/policy.json"], {
      readFile: () => {
        const err = new Error("ENOENT") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      },
    });
    expect(unreadablePolicy.exitCode).toBe(2);
    expect(unreadablePolicy.stderr).toContain("ENOENT");

    // 6. Readable --policy file with valid JSON but invalid PolicyManifest schema -> exit 1 with failed report
    const tempDir = makeTempDir("mutiny-preflight-cli-");
    try {
      const badSchemaPath = path.join(tempDir, "bad-policy.json");
      writeFileSync(badSchemaPath, JSON.stringify({ sessionId: "", mode: "nope" }), "utf8");
      const badSchemaRes = await runScreenPreflightCli(["--json", "--policy", badSchemaPath], {
        basePreflightOptions: makeAllPassingRunOptions(),
      });
      expect(badSchemaRes.exitCode).toBe(1);
      expect(badSchemaRes.report?.status).toBe("failed");
      expect(
        badSchemaRes.report?.checks.find((c) => c.name === "policy_manifest")?.status,
      ).toBe("fail");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }

    // 7. --help -> exit 0
    const helpRes = await runScreenPreflightCli(["--help"]);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("Usage:");

    // Direct helper check
    expect(
      computePreflightExitCode(parsedOk, { mode: "interact", strict: true }),
    ).toBe(0);
  });

  it("executes cleanly as a standalone node --import tsx CLI subprocess", () => {
    const cliPath = path.join(REPO_ROOT, "tools", "ui", "screen-preflight.ts");
    const stdout = execFileSync(process.execPath, ["--import", "tsx", cliPath, "--help"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(stdout).toContain("screen-preflight.ts");
    expect(stdout).toContain("--json");
  });
});

// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import {
  APP_ADAPTER_SCHEMA_VERSION,
  bindWindowByTitle,
  checkWindowBinding,
  computeSha384Digest,
  createProcessOwnershipSession,
  evaluateSideEffectsPolicy,
  formatDryRunReport,
  loadAppAdapterFile,
  loadAppAdapterFromJson,
  matchesExecutablePathPattern,
  normalizeWindowTitle,
  parseAppAdapter,
  planAdapterDryRun,
  renderSafeArgv,
  resolveWindowElementHandle,
  verifyAdapterPostconditions,
  verifyProcessFingerprint,
  withWindowTreeBaseline,
  type AppAdapter,
  type DryRunProbes,
  type OsWindowInfo,
  type Sha384Digest,
} from "../app-adapter";

const FIXTURES_DIR = path.join(__dirname, "fixtures", "adapters");
const FREECAD_FIXTURE = path.join(FIXTURES_DIR, "freecad-ifc-roundtrip.json");
const VIEWER_FIXTURE = path.join(FIXTURES_DIR, "ifc-viewer-screen-fallback.json");

const VALID_SHA384: Sha384Digest =
  "sha384:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_SHA384: Sha384Digest =
  "sha384:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const VALID_IFC_BYTES = new TextEncoder().encode(
  [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('roundtrip.ifc','2026-12-30T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPROJECT('0x0001',$,'Demo',$,$,$,$,$,$);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n"),
);

function makeBaseAdapterRaw(): Record<string, unknown> {
  return {
    schemaVersion: APP_ADAPTER_SCHEMA_VERSION,
    id: "freecad-ifc-roundtrip",
    name: "FreeCAD IFC Round-Trip Check",
    appId: "freecad",
    preconditions: [
      { kind: "file_exists", id: "input-exists", pathTemplate: "{{inputFile}}", required: true },
      {
        kind: "app_installed",
        id: "app-version",
        appId: "freecad",
        allowedVersions: ["1.0.*", "1.1.*"],
        required: true,
      },
      {
        kind: "no_other_copy_open",
        id: "no-open-copy",
        pathTemplate: "{{inputFile}}",
        matchBy: "filename",
        required: true,
      },
    ],
    routes: [
      {
        kind: "cli",
        id: "freecad-cli",
        argsTemplate: ["--console", "{{inputFile}}", "--out", "{{outputFile}}"],
      },
      {
        kind: "file",
        id: "ifc-file",
        format: "ifc",
        operation: "read",
      },
      {
        kind: "screen",
        id: "freecad-gui",
        windowTitlePattern: "{{documentTitle}} - FreeCAD",
        matchMode: "contains",
      },
    ],
    outputs: [
      {
        name: "roundtrip_ifc",
        pathTemplate: "{{outputFile}}",
        format: "ifc",
      },
    ],
    postconditions: [
      { kind: "output_exists", outputName: "roundtrip_ifc" },
      { kind: "newer_than_run_start", outputName: "roundtrip_ifc" },
      { kind: "min_size_bytes", outputName: "roundtrip_ifc", minBytes: 128 },
      { kind: "format_parse", outputName: "roundtrip_ifc", format: "ifc" },
    ],
    side_effects: {
      may_change: ["temp_files", "recent_files_list"],
      reversible: true,
      danger: "low",
    },
    executable: {
      pathPattern: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      sha384: VALID_SHA384,
      argsTemplate: ["--no-gui"],
    },
    open_read_only: {
      mode: "disposable_copy",
      copyPrefix: "mutinybim-ro-",
      cleanupAfterRun: true,
      avoidSavePrompts: true,
    },
  };
}

function loadValidAdapter(): AppAdapter {
  const res = parseAppAdapter(makeBaseAdapterRaw(), "unit-test-adapter");
  if (!res.ok) {
    throw new Error(`Expected valid base adapter, got: ${res.message}`);
  }
  return res.adapter;
}

function makeHealthyProbes(overrides: Partial<DryRunProbes> = {}): DryRunProbes {
  return {
    fileExists: (filePath) => ({
      exists: filePath === "/tmp/demo/model.ifc",
      isFile: true,
      sizeBytes: 4096,
      mtimeMs: 1_700_000_000_000,
    }),
    appInstalled: () => ({
      installed: true,
      version: "1.0.2",
      executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      sha384: VALID_SHA384,
    }),
    openFilePaths: () => [],
    windows: () => [],
    ...overrides,
  };
}

describe("App adapter schema & loader (#3527)", () => {
  it("loads and validates both example adapter fixtures from disk and preserves loose fields", () => {
    const freecad = loadAppAdapterFile(FREECAD_FIXTURE);
    expect(freecad.ok).toBe(true);
    if (freecad.ok) {
      expect(freecad.adapter.id).toBe("freecad-ifc-roundtrip");
      expect(freecad.adapter.routes.map((r) => r.kind)).toEqual(["cli", "file", "screen"]);
      expect(freecad.adapter.open_read_only.mode).toBe("disposable_copy");
    }

    const viewer = loadAppAdapterFile(VIEWER_FIXTURE);
    expect(viewer.ok).toBe(true);
    if (viewer.ok) {
      expect(viewer.adapter.id).toBe("ifc-viewer-screen-fallback");
      expect(viewer.adapter.routes.map((r) => r.kind)).toEqual(["file", "screen"]);
      expect(viewer.adapter.open_read_only.mode).toBe("read_only_flag");
    }

    // z.looseObject preserves forward-compatible unknown fields without dropping them.
    const withFutureField = {
      ...makeBaseAdapterRaw(),
      futureAdapterExtension: { vendorNote: "forward-compatible" },
    };
    const parsed = parseAppAdapter(withFutureField, "future-adapter.json");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect((parsed.adapter as Record<string, unknown>)["futureAdapterExtension"]).toEqual({
        vendorNote: "forward-compatible",
      });
    }
  });

  it("refuses malformed JSON and missing files with source context", () => {
    const badJson = loadAppAdapterFromJson("{ not valid json", "broken.json");
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.errorCode).toBe("INVALID_JSON");
      expect(badJson.message).toContain("broken.json");
    }

    const missing = loadAppAdapterFile(path.join(FIXTURES_DIR, "does-not-exist.json"));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errorCode).toBe("FILE_READ_FAILED");
    }
  });

  it("refuses weak, non-sha384, and unprefixed executable digests (CNSA 2.0)", () => {
    const badDigests = [
      "md5:0123456789abcdef0123456789abcdef",
      "sha1:0123456789abcdef0123456789abcdef01234567",
      "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "sha384:SHORT",
      "sha384:0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ];

    for (const digest of badDigests) {
      const raw = makeBaseAdapterRaw();
      raw["executable"] = {
        pathPattern: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
        sha384: digest,
        argsTemplate: [],
      };
      const res = parseAppAdapter(raw, `bad-digest-${digest.slice(0, 8)}`);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errorCode).toBe("INVALID_ADAPTER_SCHEMA");
        expect(res.message).toMatch(/sha384/i);
      }
    }
  });

  it("refuses shell binaries, shell flags, shell routes, and shell metacharacters", () => {
    // 1. Shell binary in executable.pathPattern
    for (const shellPath of [
      "/bin/sh",
      "/bin/bash",
      "/bin/zsh",
      "C:\\Windows\\System32\\cmd.exe",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "/usr/bin/osascript",
    ]) {
      const raw = makeBaseAdapterRaw();
      raw["executable"] = { pathPattern: shellPath, sha384: VALID_SHA384, argsTemplate: [] };
      const res = parseAppAdapter(raw);
      expect(res.ok).toBe(false);
    }

    // 2. shell: true on executable or cli route (caught even with z.looseObject)
    const rawWithShellFlag = makeBaseAdapterRaw();
    rawWithShellFlag["executable"] = {
      pathPattern: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      sha384: VALID_SHA384,
      argsTemplate: [],
      shell: true,
    };
    expect(parseAppAdapter(rawWithShellFlag).ok).toBe(false);

    // 3. route kind: "shell"
    const rawWithShellRoute = makeBaseAdapterRaw();
    rawWithShellRoute["routes"] = [
      { kind: "shell", command: "FreeCADCmd {{inputFile}}" },
    ];
    expect(parseAppAdapter(rawWithShellRoute).ok).toBe(false);

    // 4. Shell metacharacters in argsTemplate
    for (const badArg of [
      "{{inputFile}}; rm -rf /",
      "$(whoami)",
      "foo | cat /etc/passwd",
      "foo && bar",
      "`id`",
      "out > /tmp/pwn",
    ]) {
      const raw = makeBaseAdapterRaw();
      raw["routes"] = [
        { kind: "cli", argsTemplate: ["--open", badArg] },
      ];
      expect(parseAppAdapter(raw).ok).toBe(false);
    }

    // 5. Path traversal or relative path in executable.pathPattern
    const rawRel = makeBaseAdapterRaw();
    rawRel["executable"] = { pathPattern: "FreeCADCmd", sha384: VALID_SHA384, argsTemplate: [] };
    expect(parseAppAdapter(rawRel).ok).toBe(false);

    const rawTraversal = makeBaseAdapterRaw();
    rawTraversal["executable"] = {
      pathPattern: "/Applications/FreeCAD.app/../../../bin/FreeCADCmd",
      sha384: VALID_SHA384,
      argsTemplate: [],
    };
    expect(parseAppAdapter(rawTraversal).ok).toBe(false);
  });

  it("refuses any cli route that claims or attempts direct MutinyBIM model writes", () => {
    // Explicit writesToMutinyModel: true
    const rawFlag = makeBaseAdapterRaw();
    rawFlag["routes"] = [
      {
        kind: "cli",
        argsTemplate: ["--open", "{{inputFile}}"],
        writesToMutinyModel: true,
      },
    ];
    const flagRes = parseAppAdapter(rawFlag);
    expect(flagRes.ok).toBe(false);
    if (!flagRes.ok) {
      expect(flagRes.message).toMatch(/MutinyBIM model/i);
    }

    // targetKind targeting model write
    const rawTarget = makeBaseAdapterRaw();
    rawTarget["routes"] = [
      {
        kind: "cli",
        argsTemplate: ["--open", "{{inputFile}}"],
        targetKind: "mutiny_model",
      },
    ];
    expect(parseAppAdapter(rawTarget).ok).toBe(false);

    // Direct sync / apply / bim-authority CLI arguments
    for (const args of [
      ["--write-model", "showcase-demo"],
      ["--target", "ws://127.0.0.1:3095/sync"],
      ["bim_apply_output", "--auto"],
    ]) {
      const raw = makeBaseAdapterRaw();
      raw["routes"] = [{ kind: "cli", argsTemplate: args }];
      expect(parseAppAdapter(raw).ok).toBe(false);
    }
  });

  it("enforces cli -> file -> screen route ordering and output/postcondition consistency", () => {
    // screen listed before cli is refused
    const wrongOrder = makeBaseAdapterRaw();
    wrongOrder["routes"] = [
      { kind: "screen", windowTitlePattern: "FreeCAD" },
      { kind: "cli", argsTemplate: ["{{inputFile}}"] },
    ];
    expect(parseAppAdapter(wrongOrder).ok).toBe(false);

    // postcondition referencing undeclared output is refused
    const badPost = makeBaseAdapterRaw();
    badPost["postconditions"] = [{ kind: "output_exists", outputName: "undeclared_output" }];
    expect(parseAppAdapter(badPost).ok).toBe(false);

    // ui_toast postcondition is refused
    const toastPost = makeBaseAdapterRaw();
    toastPost["postconditions"] = [{ kind: "ui_toast", text: "Exported!" }];
    expect(parseAppAdapter(toastPost).ok).toBe(false);
  });

  it("maps side_effects danger and reversibility to policy allow / ask / refuse", () => {
    expect(
      evaluateSideEffectsPolicy({ may_change: ["temp_files"], reversible: true, danger: "none" })
        .action,
    ).toBe("allow");
    expect(
      evaluateSideEffectsPolicy({ may_change: ["temp_files"], reversible: true, danger: "low" })
        .action,
    ).toBe("allow");
    expect(
      evaluateSideEffectsPolicy({ may_change: ["app_settings"], reversible: false, danger: "low" })
        .action,
    ).toBe("ask");
    expect(
      evaluateSideEffectsPolicy({ may_change: ["app_settings"], reversible: true, danger: "medium" })
        .action,
    ).toBe("ask");
    expect(
      evaluateSideEffectsPolicy({ may_change: ["registry"], reversible: true, danger: "high" })
        .action,
    ).toBe("ask");
    expect(
      evaluateSideEffectsPolicy({ may_change: ["system_files"], reversible: false, danger: "high" })
        .action,
    ).toBe("refuse");
    expect(
      evaluateSideEffectsPolicy({ may_change: ["anything"], reversible: true, danger: "critical" })
        .action,
    ).toBe("refuse");
  });

  it("matches allow-listed executable path patterns safely without crossing directories", () => {
    expect(
      matchesExecutablePathPattern(
        "C:\\Program Files\\FreeCAD *\\bin\\FreeCADCmd.exe",
        "C:\\Program Files\\FreeCAD 1.0\\bin\\FreeCADCmd.exe",
      ),
    ).toBe(true);
    expect(
      matchesExecutablePathPattern(
        "C:\\Program Files\\FreeCAD *\\bin\\FreeCADCmd.exe",
        "C:\\Program Files\\FreeCAD 1.0\\evil\\sub\\bin\\FreeCADCmd.exe",
      ),
    ).toBe(false);
    expect(
      renderSafeArgv(["--input", "{{inputFile}}"], { inputFile: "/tmp/a.ifc" }),
    ).toEqual({ ok: true, argv: ["--input", "/tmp/a.ifc"] });
    expect(
      renderSafeArgv(["--input", "{{inputFile}}"], { inputFile: "/tmp/a.ifc\n--evil" }).ok,
    ).toBe(false);
  });
});

describe("Dry-run precondition evaluator & route planner (#3527)", () => {
  const vars = {
    inputFile: "/tmp/demo/model.ifc",
    outputFile: "/tmp/demo/out.ifc",
    documentTitle: "model.ifc",
  };

  it("selects cli over file over screen when all routes are available and never launches a process", () => {
    const adapter = loadValidAdapter();
    const plan = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes(),
    });

    expect(plan.status).toBe("ready");
    expect(plan.launchedProcess).toBe(false);
    expect(plan.chosenRoute?.kind).toBe("cli");
    expect(plan.chosenRoute?.resolvedArgv).toEqual([
      "--no-gui",
      "--console",
      "/tmp/demo/model.ifc",
      "--out",
      "/tmp/demo/out.ifc",
    ]);
    expect(plan.skippedRoutes).toEqual([]);
    expect(plan.preconditionResults.every((p) => p.passed)).toBe(true);

    const report = formatDryRunReport(plan);
    expect(report).toContain("Chosen route: cli");
    expect(report).toContain("Launched process: false (dry-run)");
  });

  it("falls back from cli -> file -> screen and records why earlier routes were skipped", () => {
    const adapter = loadValidAdapter();

    // CLI unavailable -> selects file
    const filePlan = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        routeAvailability: {
          cli: { available: false, reason: "headless_cli_not_licensed_on_host" },
        },
      }),
    });
    expect(filePlan.status).toBe("ready");
    expect(filePlan.chosenRoute?.kind).toBe("file");
    expect(filePlan.skippedRoutes).toEqual([
      { kind: "cli", routeId: "freecad-cli", reason: "headless_cli_not_licensed_on_host" },
    ]);

    // Both CLI and file unavailable -> selects screen
    const screenPlan = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        routeAvailability: {
          cli: { available: false, reason: "cli_missing" },
          file: { available: false, reason: "ifc_direct_reader_disabled" },
        },
      }),
    });
    expect(screenPlan.status).toBe("ready");
    expect(screenPlan.chosenRoute?.kind).toBe("screen");
    expect(screenPlan.chosenRoute?.normalizedWindowTitlePattern).toBe("model.ifc - freecad");
    expect(screenPlan.skippedRoutes.map((s) => s.kind)).toEqual(["cli", "file"]);
  });

  it("blocks before starting anything when any required precondition fails", () => {
    const adapter = loadValidAdapter();

    // 1. Missing input file
    const missingFilePlan = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        fileExists: () => ({ exists: false }),
      }),
    });
    expect(missingFilePlan.status).toBe("blocked");
    expect(missingFilePlan.refusalCode).toBe("PRECONDITION_FAILED");
    expect(missingFilePlan.chosenRoute).toBeNull();
    expect(missingFilePlan.launchedProcess).toBe(false);

    // 2. Unsupported app version
    const wrongVersionPlan = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        appInstalled: () => ({
          installed: true,
          version: "0.19.4",
          executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
          sha384: VALID_SHA384,
        }),
      }),
    });
    expect(wrongVersionPlan.status).toBe("blocked");
    expect(wrongVersionPlan.refusalCode).toBe("PRECONDITION_FAILED");

    // 3. Another copy of the file already open in a user window (even with em-dash & ZWSP!)
    const alreadyOpenPlan = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        windows: () => [
          {
            windowId: "win-user-1",
            title: "model\u200B.ifc \u2014 FreeCAD",
            pid: 4444,
            processStartTimeMs: 1000,
            executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
            isOpen: true,
          },
        ],
      }),
    });
    expect(alreadyOpenPlan.status).toBe("blocked");
    expect(alreadyOpenPlan.refusalCode).toBe("PRECONDITION_FAILED");
    expect(alreadyOpenPlan.summary).toContain("win-user-1");
  });

  it("refuses CLI execution when binary sha384 digest or path mismatches, or when runtime args try to write to MutinyBIM model", () => {
    const adapter = loadValidAdapter();

    const digestMismatch = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        appInstalled: () => ({
          installed: true,
          version: "1.0.2",
          executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
          sha384: OTHER_SHA384,
        }),
      }),
    });
    expect(digestMismatch.status).toBe("refused");
    expect(digestMismatch.refusalCode).toBe("EXECUTABLE_DIGEST_MISMATCH");

    const pathNotAllowed = planAdapterDryRun(adapter, {
      variables: vars,
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes({
        appInstalled: () => ({
          installed: true,
          version: "1.0.2",
          executablePath: "/tmp/untrusted/FreeCADCmd",
          sha384: VALID_SHA384,
        }),
      }),
    });
    expect(pathNotAllowed.status).toBe("refused");
    expect(pathNotAllowed.refusalCode).toBe("EXECUTABLE_PATH_NOT_ALLOWED");

    // Runtime template variable attempting direct sync write is caught at plan time
    const directWriteAttempt = planAdapterDryRun(adapter, {
      variables: {
        ...vars,
        outputFile: "ws://127.0.0.1:3095/sync",
      },
      nowMs: 1_700_000_001_000,
      probes: makeHealthyProbes(),
    });
    expect(directWriteAttempt.status).toBe("refused");
    expect(directWriteAttempt.refusalCode).toBe("CLI_DIRECT_MODEL_WRITE_FORBIDDEN");
  });
});

describe("Outside-the-app postcondition verifier (#3527)", () => {
  const runStartMs = 1_700_000_000_000;
  const vars = { outputFile: "/tmp/demo/exported.ifc" };

  it("passes only when all external file checks and format parse pass, and records app toasts without counting them", () => {
    const adapter = loadValidAdapter();
    const res = verifyAdapterPostconditions(adapter, {
      runStartMs,
      variables: vars,
      appMessages: ["Exported successfully!"],
      probes: {
        statFile: () => ({
          exists: true,
          isFile: true,
          sizeBytes: VALID_IFC_BYTES.byteLength,
          mtimeMs: runStartMs + 500,
        }),
        readFileBytes: () => ({ ok: true, bytes: VALID_IFC_BYTES }),
      },
    });

    expect(res.passed).toBe(true);
    expect(res.appMessagesCountedAsProof).toBe(false);
    expect(res.recordedAppMessages).toEqual(["Exported successfully!"]);
    expect(res.results.every((r) => r.passed)).toBe(true);
  });

  it("fails on missing file, stale mtime (<= runStartMs), below minBytes, or corrupt format even when app toast claims success", () => {
    const adapter = loadValidAdapter();

    // Missing file + optimistic UI toast
    const missing = verifyAdapterPostconditions(adapter, {
      runStartMs,
      variables: vars,
      appMessages: ["Toast: Export complete!"],
      probes: {
        statFile: () => ({ exists: false }),
        readFileBytes: () => ({ ok: false, error: "ENOENT" }),
      },
    });
    expect(missing.passed).toBe(false);
    expect(missing.appMessagesCountedAsProof).toBe(false);
    expect(missing.recordedAppMessages).toEqual(["Toast: Export complete!"]);

    // Stale mtime === runStartMs (not strictly newer)
    const stale = verifyAdapterPostconditions(adapter, {
      runStartMs,
      variables: vars,
      appMessages: ["Exported!"],
      probes: {
        statFile: () => ({
          exists: true,
          isFile: true,
          sizeBytes: VALID_IFC_BYTES.byteLength,
          mtimeMs: runStartMs,
        }),
        readFileBytes: () => ({ ok: true, bytes: VALID_IFC_BYTES }),
      },
    });
    expect(stale.passed).toBe(false);
    expect(stale.results.find((r) => r.kind === "newer_than_run_start")?.passed).toBe(false);

    // Below minimum size
    const tiny = verifyAdapterPostconditions(adapter, {
      runStartMs,
      variables: vars,
      probes: {
        statFile: () => ({
          exists: true,
          isFile: true,
          sizeBytes: 32,
          mtimeMs: runStartMs + 1000,
        }),
        readFileBytes: () => ({ ok: true, bytes: VALID_IFC_BYTES }),
      },
    });
    expect(tiny.passed).toBe(false);
    expect(tiny.results.find((r) => r.kind === "min_size_bytes")?.passed).toBe(false);

    // Corrupt IFC payload (fails format_parse)
    const corrupt = verifyAdapterPostconditions(adapter, {
      runStartMs,
      variables: vars,
      appMessages: ["Exported!"],
      probes: {
        statFile: () => ({
          exists: true,
          isFile: true,
          sizeBytes: 256,
          mtimeMs: runStartMs + 1000,
        }),
        readFileBytes: () => ({
          ok: true,
          bytes: new TextEncoder().encode("not an ifc step file at all"),
        }),
      },
    });
    expect(corrupt.passed).toBe(false);
    expect(corrupt.results.find((r) => r.kind === "format_parse")?.passed).toBe(false);
  });
});

describe("Window title normaliser (#3527)", () => {
  it("normalises hyphen, en-dash, em-dash, figure-dash, and mathematical minus variants identically", () => {
    const variants = [
      "Hospital Wing - Level 1 - FreeCAD",
      "Hospital Wing \u2010 Level 1 \u2010 FreeCAD", // Unicode hyphen
      "Hospital Wing \u2011 Level 1 \u2011 FreeCAD", // non-breaking hyphen
      "Hospital Wing \u2012 Level 1 \u2012 FreeCAD", // figure dash
      "Hospital Wing \u2013 Level 1 \u2013 FreeCAD", // en-dash
      "Hospital Wing \u2014 Level 1 \u2014 FreeCAD", // em-dash
      "Hospital Wing \u2212 Level 1 \u2212 FreeCAD", // minus sign
    ];

    const expected = "hospital wing - level 1 - freecad";
    for (const v of variants) {
      expect(normalizeWindowTitle(v)).toBe(expected);
    }
  });

  it("strips zero-width, BOM, soft hyphen, and bidi format characters and collapses whitespace/case", () => {
    const sneaky =
      "\uFEFF  Hosp\u200Bital\u200C\u200D Wing\u00AD\u200E \u00A0\u2014\t\u202A Level  1 \u202C \u2066FreeCAD\u2069  ";
    expect(normalizeWindowTitle(sneaky)).toBe("hospital wing - level 1 freecad");
  });
});

describe("Window binding & fail-closed re-verification (#3527)", () => {
  const sampleWindows: OsWindowInfo[] = [
    {
      windowId: "win-user-project",
      title: "ClientTower.ifc — FreeCAD",
      pid: 5001,
      processStartTimeMs: 1_700_000_000_100,
      executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
      isOpen: true,
    },
    {
      windowId: "win-our-roundtrip",
      title: "mutinybim\u200B-ro-model.ifc \u2013 FreeCAD",
      pid: 5001,
      processStartTimeMs: 1_700_000_000_100,
      executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
      isOpen: true,
    },
  ];

  it("binds to the exact matching window across dash/zero-width variants and isolates per-window handles", () => {
    const bound = bindWindowByTitle(sampleWindows, {
      title: "mutinybim-ro-model.ifc - FreeCAD",
      matchMode: "exact",
    });
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;

    expect(bound.binding.windowId).toBe("win-our-roundtrip");
    expect(bound.binding.owner).toEqual({
      pid: 5001,
      startTimeMs: 1_700_000_000_100,
      executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
    });
    expect(bound.binding.ownedBySessionProcess).toBe(false);

    // Per-window handle & tree baseline tracking
    const baseline = computeSha384Digest({ windowId: "win-our-roundtrip", nodes: ["btn-export"] });
    const withHandles = withWindowTreeBaseline(bound.binding, baseline, [
      { handleId: "ref-1", role: "button", name: "Export IFC" },
    ]);
    const resolved = resolveWindowElementHandle(withHandles, "ref-1");
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.handle.windowId).toBe("win-our-roundtrip");
    }

    // Sibling window has its own independent handle table
    const userBound = bindWindowByTitle(sampleWindows, {
      title: "ClientTower.ifc - FreeCAD",
      matchMode: "exact",
    });
    expect(userBound.ok).toBe(true);
    if (userBound.ok) {
      const crossWindow = resolveWindowElementHandle(userBound.binding, "ref-1");
      expect(crossWindow.ok).toBe(false);
    }
  });

  it("refuses 0 matches with window_not_found and >1 matches with ambiguous_window listing all candidates", () => {
    const zero = bindWindowByTitle(sampleWindows, {
      title: "Nonexistent.ifc - FreeCAD",
      matchMode: "exact",
    });
    expect(zero.ok).toBe(false);
    if (!zero.ok) {
      expect(zero.code).toBe("window_not_found");
      expect(zero.candidates).toEqual([]);
    }

    // Contains "FreeCAD" matches BOTH open windows -> must refuse as ambiguous with both candidates!
    const ambiguous = bindWindowByTitle(sampleWindows, {
      title: "FreeCAD",
      matchMode: "contains",
    });
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      expect(ambiguous.code).toBe("ambiguous_window");
      expect(ambiguous.candidates.map((c) => c.windowId)).toEqual([
        "win-user-project",
        "win-our-roundtrip",
      ]);
    }
  });

  it("fails closed when the bound window closes and NEVER falls through to a sibling window", () => {
    const bound = bindWindowByTitle(sampleWindows, {
      title: "mutinybim-ro-model.ifc - FreeCAD",
      matchMode: "exact",
    });
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;

    // Even if a sibling window in the SAME process remains open (or has the same title!),
    // removing win-our-roundtrip MUST fail with window_not_found.
    const afterClose: OsWindowInfo[] = [
      sampleWindows[0]!,
      {
        windowId: "win-sibling-same-title",
        title: "mutinybim-ro-model.ifc - FreeCAD",
        pid: 5001,
        processStartTimeMs: 1_700_000_000_100,
        executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
        isOpen: true,
      },
    ];
    const check = checkWindowBinding(bound.binding, afterClose);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.code).toBe("window_not_found");
      expect(check.actionRefusalCode).toBe("window_not_found");
    }
  });

  it("fails closed when the bound window changes owning process (pid, startTimeMs, or executablePath)", () => {
    const bound = bindWindowByTitle(sampleWindows, {
      title: "mutinybim-ro-model.ifc - FreeCAD",
      matchMode: "exact",
    });
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;

    // Same windowId, different processStartTimeMs (reused PID / replaced owner)
    const replacedOwner: OsWindowInfo[] = [
      {
        windowId: "win-our-roundtrip",
        title: "mutinybim-ro-model.ifc - FreeCAD",
        pid: 5001,
        processStartTimeMs: 1_700_000_999_999,
        executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
        isOpen: true,
      },
    ];
    const check = checkWindowBinding(bound.binding, replacedOwner);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.code).toBe("window_owner_changed");
      expect(check.actionRefusalCode).toBe("window_not_found");
    }
  });
});

describe("Session process fingerprint ownership registry (#3527)", () => {
  it("allows close/kill ONLY for session-started processes with matching {pid, startTimeMs, executablePath}", () => {
    const { registry, hostRegistrar } = createProcessOwnershipSession();

    const spawned = {
      pid: 9100,
      startTimeMs: 1_700_000_500_000,
      executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      alive: true,
    };
    const recorded = hostRegistrar.recordSpawnedProcess(spawned);
    expect(recorded.ok).toBe(true);

    expect(registry.isOwned(spawned).owned).toBe(true);
    expect(registry.authorizeProcessAction("close", spawned).allowed).toBe(true);
    expect(registry.authorizeProcessAction("kill", spawned).allowed).toBe(true);
    expect(registry.listOwnedFingerprints()).toHaveLength(1);
  });

  it("refuses external user-started processes and refuses reused PIDs with changed startTimeMs or executablePath", () => {
    const { registry, hostRegistrar } = createProcessOwnershipSession();

    const spawned = {
      pid: 9200,
      startTimeMs: 1_700_000_500_000,
      executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      alive: true,
    };
    hostRegistrar.recordSpawnedProcess(spawned);

    // External user process (never started by session)
    const userProc = {
      pid: 1234,
      startTimeMs: 1_700_000_100_000,
      executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
      alive: true,
    };
    const extClose = registry.authorizeProcessAction("close", userProc);
    expect(extClose.allowed).toBe(false);
    if (!extClose.allowed) {
      expect(extClose.code).toBe("process_not_owned_by_session");
    }

    // Reused PID with a DIFFERENT startTimeMs -> strictly refused!
    const reusedPidStartTime = {
      pid: 9200,
      startTimeMs: 1_700_000_888_888,
      executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      alive: true,
    };
    const reusedRes = registry.authorizeProcessAction("kill", reusedPidStartTime);
    expect(reusedRes.allowed).toBe(false);
    if (!reusedRes.allowed) {
      expect(reusedRes.code).toBe("pid_reused_start_time_mismatch");
    }

    // Reused PID with a DIFFERENT executablePath -> strictly refused!
    const reusedPidExe = {
      pid: 9200,
      startTimeMs: 1_700_000_500_000,
      executablePath: "/Applications/Notes.app/Contents/MacOS/Notes",
      alive: true,
    };
    const exeRes = registry.authorizeProcessAction("kill", reusedPidExe);
    expect(exeRes.allowed).toBe(false);
    if (!exeRes.allowed) {
      expect(exeRes.code).toBe("executable_path_mismatch");
    }

    // Pure verifyProcessFingerprint direct check
    const directReused = verifyProcessFingerprint(
      {
        pid: 9200,
        startTimeMs: 1_700_000_500_000,
        executablePath: "/Applications/FreeCAD.app/Contents/Resources/bin/FreeCADCmd",
      },
      reusedPidStartTime,
    );
    expect(directReused.ok).toBe(false);
    if (!directReused.ok) {
      expect(directReused.code).toBe("pid_reused_start_time_mismatch");
    }

    // Once marked exited, a later process that reuses PID 9200 is still refused!
    expect(registry.markExited(9200, 1_700_000_500_000)).toBe(true);
    const afterExitReused = registry.authorizeProcessAction("kill", reusedPidStartTime);
    expect(afterExitReused.allowed).toBe(false);
    if (!afterExitReused.allowed) {
      expect(afterExitReused.code).toBe("pid_reused_start_time_mismatch");
    }
  });

  it("forbids adapter fields or tool arguments from registering processes, and refuses closing a user process hosting our window", () => {
    const { registry, hostRegistrar } = createProcessOwnershipSession();

    // Registry exposes NO registration/adoption method to adapters or tool calls.
    expect("recordSpawnedProcess" in registry).toBe(false);
    expect("register" in registry).toBe(false);
    expect("adopt" in registry).toBe(false);
    expect(Object.isFrozen(registry)).toBe(true);

    // Even if an adapter JSON contains sneaky extra fields trying to claim PID 7777,
    // loading/planning it never adds PID 7777 to the registry.
    const sneakyAdapterRaw = {
      ...makeBaseAdapterRaw(),
      ownedPids: [7777],
      adoptProcess: { pid: 7777, startTimeMs: 1000, executablePath: "/usr/bin/app" },
    };
    const parsed = parseAppAdapter(sneakyAdapterRaw);
    expect(parsed.ok).toBe(true);

    const userProcess = {
      pid: 7777,
      startTimeMs: 1000,
      executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
      alive: true,
    };
    expect(registry.isOwned(userProcess).owned).toBe(false);

    // Binding our window inside an existing user process binds ONLY the window,
    // never granting permission to close or kill the user's process.
    const windows: OsWindowInfo[] = [
      {
        windowId: "win-hosted-in-user-proc",
        title: "mutinybim-ro-model.ifc - FreeCAD",
        pid: 7777,
        processStartTimeMs: 1000,
        executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
        isOpen: true,
      },
    ];
    const bound = bindWindowByTitle(
      windows,
      { title: "mutinybim-ro-model.ifc - FreeCAD", matchMode: "exact" },
      { processRegistry: registry },
    );
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;

    expect(bound.binding.ownedBySessionProcess).toBe(false);
    const closeAttempt = registry.canCloseWindowProcess(bound.binding, userProcess, "close");
    expect(closeAttempt.allowed).toBe(false);
    if (!closeAttempt.allowed) {
      expect(closeAttempt.code).toBe("hosted_in_user_process");
    }

    // Contrast: when our session DID spawn the process hosting the window, close is allowed.
    const sessionProc = {
      pid: 8888,
      startTimeMs: 2000,
      executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
      alive: true,
    };
    hostRegistrar.recordSpawnedProcess(sessionProc);
    const ownBound = bindWindowByTitle(
      [
        {
          windowId: "win-own-proc",
          title: "mutinybim-ro-model.ifc - FreeCAD",
          pid: 8888,
          processStartTimeMs: 2000,
          executablePath: "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
          isOpen: true,
        },
      ],
      { title: "mutinybim-ro-model.ifc - FreeCAD", matchMode: "exact" },
      { processRegistry: registry },
    );
    expect(ownBound.ok).toBe(true);
    if (!ownBound.ok) return;

    expect(ownBound.binding.ownedBySessionProcess).toBe(true);
    expect(registry.canCloseWindowProcess(ownBound.binding, sessionProc, "close").allowed).toBe(true);
  });
});

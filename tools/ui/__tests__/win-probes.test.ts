/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import {
  PROBE_IDS,
  assertNoUnredactedPersonalData,
  digestContentText,
  findUnredactedPersonalData,
  findingsLedgerSchema,
  normalizeProbeCapture,
  redactWindowsProbeCapture,
  serializeNormalizedTwin,
  validateFindingsLedger,
  validateProbeRunManifest,
  type ProbeId,
} from "../win-probes/probe-corpus";

const WIN_PROBES_DIR = path.resolve(__dirname, "../win-probes");
const PROBES_DIR = path.join(WIN_PROBES_DIR, "probes");
const LEDGER_PATH = path.join(WIN_PROBES_DIR, "ledger.json");

const EXPECTED_PROBE_SCRIPTS: Readonly<Record<ProbeId, string>> = {
  W1: "W1-environment.ps1",
  W2: "W2-showcase-tree-census.ps1",
  W3: "W3-offered-patterns.ps1",
  W4: "W4-background-invoke-probe.ps1",
  W5: "W5-elevation-check.ps1",
};

function makeRawSampleCapture(probeId: ProbeId, overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: "1.0.0",
    probeId,
    readOnly: true,
    capturedAt: "2026-12-31T01:23:45.678Z",
    durationMs: 142.7,
    host: {
      userName: "JordanMiller",
      userDomain: "ACMECORP",
      machineName: "CAD-WKSTN-904",
      userProfilePath: "C:\\Users\\JordanMiller",
      userSid: "S-1-5-21-3623811015-3361044348-30300820-1001",
    },
    data: {
      windowFound: true,
      window: {
        windowTitle: "JordanMiller - CAD-WKSTN-904 - MutinyBIM Showcase",
        controlType: "ControlType.Window",
        localizedControlType: "window",
        className: "Chrome_WidgetWin_1",
        frameworkId: "Chrome",
        nativeWindowHandle: "0x001A0F24",
        processId: 18420,
        runtimeId: [42, 1707812],
        boundingRectangle: { x: 120, y: 80, width: 1440, height: 900 },
      },
      census: {
        treeBuildMs: 88.4,
        totalNodes: 3,
      },
      samples: [
        {
          controlType: "ControlType.Button",
          localizedControlType: "button",
          className: "mutiny-toolbar-btn",
          frameworkId: "Chrome",
          patterns: ["InvokePatternIdentifiers.Pattern", "TogglePatternIdentifiers.Pattern"],
          name: "Open C:\\Users\\JordanMiller\\Documents\\Project.ifc",
          value: "ACMECORP\\JordanMiller",
          helpText: "Signed in on CAD-WKSTN-904",
          runtimeId: [42, 1707812, 4, 99],
          boundingRectangle: { x: 240, y: 112, width: 96, height: 32 },
        },
      ],
      diagnosticsPath: "C:\\Users\\JordanMiller\\AppData\\Local\\Temp\\probe.log",
      ownerSid: "S-1-5-21-3623811015-3361044348-30300820-1001",
      integritySid: "S-1-16-8192",
    },
    ...overrides,
  };
}

describe("Windows UIA probe corpus — redaction", () => {
  it("catches planted account/machine names, profile paths, and machine SIDs while hashing content text with sha384 and preserving UIA control types/patterns", () => {
    const raw = makeRawSampleCapture("W2");
    const redacted = redactWindowsProbeCapture(raw, {
      accountNames: ["JordanMiller"],
      machineNames: ["CAD-WKSTN-904"],
      domainNames: ["ACMECORP"],
    });

    const serialized = JSON.stringify(redacted);

    // Zero planted identity strings, raw profile paths, or machine SID sub-authorities remain.
    expect(serialized).not.toContain("JordanMiller");
    expect(serialized).not.toContain("CAD-WKSTN-904");
    expect(serialized).not.toContain("ACMECORP");
    expect(serialized).not.toContain("3623811015-3361044348-30300820");
    expect(serialized).not.toContain("sha256:");

    // Well-known SID structure and RID are preserved without machine sub-authorities.
    const host = redacted["host"] as Record<string, unknown>;
    expect(host["userName"]).toBe("<REDACTED-USER>");
    expect(host["machineName"]).toBe("<REDACTED-MACHINE>");
    expect(host["userDomain"]).toBe("<REDACTED-DOMAIN>");
    expect(host["userProfilePath"]).toBe("C:\\Users\\<REDACTED-USER>");
    expect(host["userSid"]).toBe("S-1-5-21-<REDACTED-MACHINE>-1001");

    const data = redacted["data"] as Record<string, unknown>;
    expect(data["diagnosticsPath"]).toBe("C:\\Users\\<REDACTED-USER>\\AppData\\Local\\Temp\\probe.log");
    expect(data["ownerSid"]).toBe("S-1-5-21-<REDACTED-MACHINE>-1001");
    // Well-known integrity SIDs (S-1-16-8192 = Medium) have no machine identifier and remain intact.
    expect(data["integritySid"]).toBe("S-1-16-8192");

    // Content text fields are reduced to { length, sha384 } using CNSA 2.0 sha384Digest.
    const rawWindow = (raw["data"] as Record<string, unknown>)["window"] as Record<string, unknown>;
    const redactedWindow = data["window"] as Record<string, unknown>;
    const expectedTitle = String(rawWindow["windowTitle"]);
    expect(redactedWindow["windowTitle"]).toEqual({
      length: expectedTitle.length,
      sha384: sha384Digest(utf8Bytes(expectedTitle)),
    });

    const samples = data["samples"] as Array<Record<string, unknown>>;
    const firstSample = samples[0];
    expect(firstSample).toBeDefined();
    expect(firstSample?.["name"]).toEqual(
      digestContentText("Open C:\\Users\\JordanMiller\\Documents\\Project.ifc"),
    );
    expect(firstSample?.["value"]).toEqual(digestContentText("ACMECORP\\JordanMiller"));
    expect(firstSample?.["helpText"]).toEqual(digestContentText("Signed in on CAD-WKSTN-904"));

    // UIA structural metadata stays completely untouched.
    expect(redactedWindow["controlType"]).toBe("ControlType.Window");
    expect(redactedWindow["localizedControlType"]).toBe("window");
    expect(redactedWindow["className"]).toBe("Chrome_WidgetWin_1");
    expect(redactedWindow["frameworkId"]).toBe("Chrome");
    expect(firstSample?.["controlType"]).toBe("ControlType.Button");
    expect(firstSample?.["localizedControlType"]).toBe("button");
    expect(firstSample?.["className"]).toBe("mutiny-toolbar-btn");
    expect(firstSample?.["frameworkId"]).toBe("Chrome");
    expect(firstSample?.["patterns"]).toEqual([
      "InvokePatternIdentifiers.Pattern",
      "TogglePatternIdentifiers.Pattern",
    ]);

    // CI assertion passes cleanly on the redacted capture.
    expect(() =>
      assertNoUnredactedPersonalData(redacted, ["JordanMiller", "CAD-WKSTN-904", "ACMECORP"]),
    ).not.toThrow();
  });

  it("assertNoUnredactedPersonalData fails on unredacted captures, raw paths, raw SIDs, sha256 digests, and planted secrets", () => {
    const raw = makeRawSampleCapture("W2");
    expect(() =>
      assertNoUnredactedPersonalData(raw, ["JordanMiller", "CAD-WKSTN-904"]),
    ).toThrow(/Windows probe redaction check failed/);

    const violations = findUnredactedPersonalData(raw, ["JordanMiller", "CAD-WKSTN-904"]);
    const codes = new Set(violations.map((v) => v.code));
    expect(codes.has("raw_profile_path")).toBe(true);
    expect(codes.has("raw_machine_sid")).toBe(true);
    expect(codes.has("unredacted_identity_field")).toBe(true);
    expect(codes.has("unredacted_content_text")).toBe(true);
    expect(codes.has("planted_secret_leaked")).toBe(true);

    // Reject disallowed sha256 content digest.
    const badDigest = {
      ...redactWindowsProbeCapture(raw),
      data: {
        name: { length: 5, sha256: "sha256:0000000000000000000000000000000000000000000000000000000000000000" },
      },
    };
    expect(() => assertNoUnredactedPersonalData(badDigest)).toThrow(/disallowed_digest_algorithm/);
  });
});

describe("Windows UIA probe corpus — normalized twin", () => {
  it("produces byte-identical canonical JSON when two captures differ only in hwnd, runtimeId, timings, timestamps, and coordinates", () => {
    const runA = redactWindowsProbeCapture(makeRawSampleCapture("W3", {
      capturedAt: "2026-12-30T10:00:00.000Z",
      durationMs: 111.5,
      data: {
        windowFound: true,
        window: {
          windowTitle: "MutinyBIM Showcase",
          controlType: "ControlType.Window",
          className: "Chrome_WidgetWin_1",
          frameworkId: "Chrome",
          hwnd: "0x000100AA",
          nativeWindowHandle: "0x000100AA",
          processId: 4001,
          runtimeId: [42, 1001],
          boundingRectangle: { x: 0, y: 0, width: 1440, height: 900 },
        },
        treeBuildMs: 52.1,
        samples: [
          {
            controlType: "ControlType.Button",
            patterns: ["TogglePatternIdentifiers.Pattern", "InvokePatternIdentifiers.Pattern"],
            runtimeId: [42, 1001, 4, 7],
            boundingRectangle: { x: 10, y: 20, width: 80, height: 30 },
          },
        ],
      },
    }));

    const runB = redactWindowsProbeCapture(makeRawSampleCapture("W3", {
      capturedAt: "2026-12-31T22:15:09.999Z",
      durationMs: 984.2,
      data: {
        treeBuildMs: 390.8,
        windowFound: true,
        samples: [
          {
            boundingRectangle: { x: 310, y: 420, width: 120, height: 48 },
            runtimeId: [42, 99999, 8, 512],
            patterns: ["InvokePatternIdentifiers.Pattern", "TogglePatternIdentifiers.Pattern"],
            controlType: "ControlType.Button",
          },
        ],
        window: {
          boundingRectangle: { x: 250, y: 120, width: 1920, height: 1080 },
          runtimeId: [42, 99999],
          processId: 91234,
          nativeWindowHandle: "0x00FF8822",
          hwnd: "0x00FF8822",
          frameworkId: "Chrome",
          className: "Chrome_WidgetWin_1",
          controlType: "ControlType.Window",
          windowTitle: "MutinyBIM Showcase",
        },
      },
    }));

    const twinA = serializeNormalizedTwin(runA);
    const twinB = serializeNormalizedTwin(runB);
    expect(twinA).toBe(twinB);

    // Real UIA drift (different controlType or pattern) produces a non-empty diff.
    const drifted = redactWindowsProbeCapture(makeRawSampleCapture("W3", {
      capturedAt: "2026-12-31T22:15:09.999Z",
      durationMs: 984.2,
      data: {
        windowFound: true,
        window: {
          windowTitle: "MutinyBIM Showcase",
          controlType: "ControlType.Window",
          className: "Chrome_WidgetWin_1",
          frameworkId: "Chrome",
          hwnd: "0x00FF8822",
          nativeWindowHandle: "0x00FF8822",
          processId: 91234,
          runtimeId: [42, 99999],
          boundingRectangle: { x: 250, y: 120, width: 1920, height: 1080 },
        },
        treeBuildMs: 390.8,
        samples: [
          {
            controlType: "ControlType.Custom",
            patterns: ["InvokePatternIdentifiers.Pattern"],
            runtimeId: [42, 99999, 8, 512],
            boundingRectangle: { x: 310, y: 420, width: 120, height: 48 },
          },
        ],
      },
    }));

    expect(serializeNormalizedTwin(drifted)).not.toBe(twinA);
    expect(normalizeProbeCapture(runA)).toEqual(normalizeProbeCapture(runB));
  });
});

describe("Windows UIA probe corpus — missing-is-a-failure capture gate", () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(path.join(tmpdir(), "mutiny-win-probes-gate-"));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function writeCompleteRedactedRun(): Record<string, unknown> {
    const captures = PROBE_IDS.map((probeId) => {
      const redacted = redactWindowsProbeCapture(makeRawSampleCapture(probeId));
      const captureRel = `${probeId}.redacted.json`;
      const normalizedRel = `${probeId}.normalized.json`;
      writeFileSync(path.join(workDir, captureRel), JSON.stringify(redacted, null, 2), "utf8");
      writeFileSync(path.join(workDir, normalizedRel), serializeNormalizedTwin(redacted), "utf8");
      return { probeId, capturePath: captureRel, normalizedPath: normalizedRel };
    });
    return {
      schemaVersion: "1.0.0",
      runId: "test-run-01",
      environmentLabel: "synthetic-redacted-fixture",
      captures,
    };
  }

  it("passes when all 5 declared captures and normalized twins exist, are valid JSON, redacted, and non-placeholder", () => {
    const manifest = writeCompleteRedactedRun();
    const result = validateProbeRunManifest(manifest, { baseDir: workDir });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.validatedProbes).toEqual([...PROBE_IDS]);
  });

  it("rejects missing capture files", () => {
    const manifest = writeCompleteRedactedRun();
    rmSync(path.join(workDir, "W3.redacted.json"));
    const result = validateProbeRunManifest(manifest, { baseDir: workDir });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("W3") && e.includes("missing"))).toBe(true);
  });

  it("rejects empty capture files", () => {
    const manifest = writeCompleteRedactedRun();
    writeFileSync(path.join(workDir, "W2.redacted.json"), "   \n", "utf8");
    const result = validateProbeRunManifest(manifest, { baseDir: workDir });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("W2") && e.includes("empty"))).toBe(true);
  });

  it("rejects invalid JSON capture files", () => {
    const manifest = writeCompleteRedactedRun();
    writeFileSync(path.join(workDir, "W4.redacted.json"), "{not-valid-json", "utf8");
    const result = validateProbeRunManifest(manifest, { baseDir: workDir });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("W4") && e.includes("invalid JSON"))).toBe(true);
  });

  it("rejects placeholder captures (TODO, TBD, placeholder, not run)", () => {
    const manifest = writeCompleteRedactedRun();
    const placeholderCapture = {
      schemaVersion: "1.0.0",
      probeId: "W5",
      readOnly: true,
      capturedAt: "2026-12-31T00:00:00Z",
      status: "placeholder",
      data: { note: "TODO: run on Windows" },
    };
    writeFileSync(path.join(workDir, "W5.redacted.json"), JSON.stringify(placeholderCapture), "utf8");
    const result = validateProbeRunManifest(manifest, { baseDir: workDir });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("W5") && /placeholder/i.test(e))).toBe(true);
  });

  it("rejects manifests missing any of W1..W5", () => {
    const manifest = writeCompleteRedactedRun();
    const captures = manifest["captures"] as Array<Record<string, unknown>>;
    manifest["captures"] = captures.slice(0, 4);
    const result = validateProbeRunManifest(manifest, { baseDir: workDir });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("W5"))).toBe(true);
  });
});

describe("Windows UIA probe scripts & findings ledger on disk", () => {
  it("ships all 5 read-only PowerShell probe scripts with SPDX headers and zero mutating input calls", () => {
    const forbiddenCalls = [
      /\bSendKeys\b/i,
      /\bmouse_event\b/i,
      /\bSendInput\b/i,
      /\bkeybd_event\b/i,
      /\bSetCursorPos\b/i,
      /\.SetFocus\s*\(/i,
      /\.Invoke\s*\(/i,
      /\.SetValue\s*\(/i,
    ];

    for (const probeId of PROBE_IDS) {
      const scriptName = EXPECTED_PROBE_SCRIPTS[probeId];
      const fullPath = path.join(PROBES_DIR, scriptName);
      const source = readFileSync(fullPath, "utf8");

      expect(source).toContain("# SPDX-License-Identifier: Apache-2.0");
      expect(source).toContain(`probeId = "${probeId}"`);
      expect(source).toContain("readOnly = $true");

      for (const pattern of forbiddenCalls) {
        expect(source).not.toMatch(pattern);
      }
    }
  });

  it("validates tools/ui/win-probes/ledger.json cleanly and covers all 5 probes W1..W5", () => {
    const raw: unknown = JSON.parse(readFileSync(LEDGER_PATH, "utf8"));
    const direct = findingsLedgerSchema.safeParse(raw);
    expect(direct.success).toBe(true);

    const checked = validateFindingsLedger(raw);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;

    const coveredProbes = new Set(checked.ledger.rows.map((r) => r.probeId));
    for (const probeId of PROBE_IDS) {
      expect(coveredProbes.has(probeId)).toBe(true);
    }

    // Every probe declared in ledger.json points to an existing script on disk.
    for (const probe of checked.ledger.probes) {
      const scriptPath = path.join(WIN_PROBES_DIR, probe.script);
      expect(readFileSync(scriptPath, "utf8").length).toBeGreaterThan(0);
    }
  });

  it("rejects ledger rows that are deferred without a deferredReason or confirmed without a captureRef", () => {
    const baseRaw: unknown = JSON.parse(readFileSync(LEDGER_PATH, "utf8"));
    const base = baseRaw as Record<string, unknown>;
    const rows = (base["rows"] as Array<Record<string, unknown>>).map((r) => ({ ...r }));

    const badDeferred = {
      ...base,
      rows: rows.map((r, i) => (i === 0 ? { ...r, deferredReason: undefined } : r)),
    };
    expect(validateFindingsLedger(badDeferred).ok).toBe(false);

    const badConfirmed = {
      ...base,
      rows: rows.map((r, i) => (i === 0 ? { ...r, verdict: "confirms", captureRef: null } : r)),
    };
    expect(validateFindingsLedger(badConfirmed).ok).toBe(false);
  });
});

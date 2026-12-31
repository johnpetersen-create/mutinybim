/**
 * @jest-environment node
 *
 * `mutiny conformance --profile station-9` and `--badge <file.svg>` (#2269,
 * later steps 2 & 3): real Station 9 benchmark runner integration (self-check,
 * external envelope `--output`, and `#2157` release archive verification),
 * `--only` filtering, and deterministic XML-safe versioned SVG badge output.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runMutiny, type MutinyIo } from "../src/cli";
import {
  CONFORMANCE_PROFILES,
  CONFORMANCE_SUITE_VERSION,
  conformanceText,
  describeConformanceBadge,
  escapeBadgeXml,
  renderConformanceBadgeSvg,
  runConformance,
  STATION9_ARCHIVE_CHECK,
  STATION9_CONFORMANCE_CHECKS,
  type ConformanceReport,
} from "../src/conformance";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BIN = path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs");
const TSX_CLI = path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");
const STATION9_RUNNER = path.join(REPO_ROOT, "benchmarks/station-9/run.mts");
const STATION9_ARCHIVE_CLI = path.join(REPO_ROOT, "tools/release/station9-archive.mjs");

const statusOf = (report: ConformanceReport, id: string) => report.results.find((r) => r.id === id);

async function mutiny(
  argv: string[],
  options: { readonly allowWrite?: boolean } = {},
): Promise<{ code: number; out: string; err: string; written: Map<string, string> }> {
  const out: string[] = [];
  const err: string[] = [];
  const written = new Map<string, string>();
  const io: MutinyIo = {
    repoRoot: REPO_ROOT,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async (file, bytes) => {
      if (!options.allowWrite) throw new Error("conformance writes no file without --badge");
      written.set(file, new TextDecoder().decode(bytes));
      await writeFile(file, bytes);
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  const code = await runMutiny(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n"), written };
}

describe("conformance: station-9 profile", () => {
  it("registers station-9 in CONFORMANCE_PROFILES and bumps suite version to 1.2.0", () => {
    expect(CONFORMANCE_PROFILES).toContain("station-9");
    expect(CONFORMANCE_SUITE_VERSION).toBe("1.2.0");
  });

  it("passes all 12 fast-tier checks on this build (and marks planned m7.load-table as skipped)", async () => {
    const report = await runConformance({ profile: "station-9", repoRoot: REPO_ROOT });
    expect(report).toMatchObject({
      suite: CONFORMANCE_SUITE_VERSION,
      profile: "station-9",
      passed: 12,
      failed: 0,
      skipped: 1,
    });
    for (const id of STATION9_CONFORMANCE_CHECKS) {
      const row = statusOf(report, id);
      expect(row).toBeDefined();
      if (id === "station-9:m7.load-table") {
        expect(row?.status).toBe("skipped");
        expect(row?.reason).toContain("planned");
      } else {
        expect(row?.status).toBe("passed");
      }
    }
  }, 60_000);

  it("supports --only filtering by short and full check names, and rejects invalid names", async () => {
    const report = await runConformance({
      profile: "station-9",
      only: ["bay.watertight", "station-9:m7.erv-airflow"],
      repoRoot: REPO_ROOT,
    });
    expect(report.results).toEqual([
      { id: "station-9:bay.watertight", status: "passed" },
      { id: "station-9:m7.erv-airflow", status: "passed" },
    ]);
    expect(report).toMatchObject({ passed: 2, failed: 0, skipped: 0 });

    await expect(runConformance({ profile: "station-9", only: [], repoRoot: REPO_ROOT })).rejects.toThrow(
      "--only needs at least one station-9 check name",
    );
    await expect(runConformance({ profile: "station-9", only: ["not-a-check"], repoRoot: REPO_ROOT })).rejects.toThrow(
      "No station-9 check named not-a-check",
    );
  }, 60_000);

  it("validates a real external envelope --target and catches a tampered answer or malformed file without throwing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "conformance-s9-env-"));
    try {
      const validEnvelope = path.join(dir, "envelope.json");
      const gen = spawnSync(process.execPath, [TSX_CLI, STATION9_RUNNER, "--write-output", validEnvelope], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(gen.error).toBeUndefined();
      expect(gen.status).toBe(0);

      // 1. Valid envelope passes all 11 --output checks (erv-leaving-air + load-table skipped).
      const passing = await runConformance({ profile: "station-9", target: validEnvelope, repoRoot: REPO_ROOT });
      expect(passing).toMatchObject({
        suite: CONFORMANCE_SUITE_VERSION,
        profile: "station-9",
        target: validEnvelope,
        passed: 11,
        failed: 0,
        skipped: 2,
      });
      expect(statusOf(passing, "station-9:bay.net-wall-area")?.status).toBe("passed");
      expect(statusOf(passing, "station-9:m7.erv-leaving-air")?.status).toBe("skipped");

      // 2. Tampered envelope (corrupt bay exteriorWallNetAreaM2) fails structured check rows, never crashes.
      const envelopeData = JSON.parse(await readFile(validEnvelope, "utf8")) as {
        boundaries: { spaces: Array<{ spaceNumber?: string; exteriorWallNetAreaM2?: number }> };
      };
      const baySpace = envelopeData.boundaries.spaces.find((s) => String(s.spaceNumber) === "117");
      expect(baySpace).toBeDefined();
      if (baySpace) baySpace.exteriorWallNetAreaM2 = 12.34;
      const tamperedEnvelope = path.join(dir, "tampered.json");
      await writeFile(tamperedEnvelope, JSON.stringify(envelopeData));

      const failing = await runConformance({ profile: "station-9", target: tamperedEnvelope, repoRoot: REPO_ROOT });
      expect(failing.failed).toBeGreaterThanOrEqual(1);
      expect(statusOf(failing, "station-9:bay.net-wall-area")).toMatchObject({
        id: "station-9:bay.net-wall-area",
        status: "failed",
        reason: expect.stringContaining("12.34"),
      });

      // 3. Malformed envelope fails cleanly with station-9:output instead of throwing.
      const badEnvelope = path.join(dir, "malformed.json");
      await writeFile(badEnvelope, JSON.stringify({ notAnEnvelope: true }));
      const malformed = await runConformance({ profile: "station-9", target: badEnvelope, repoRoot: REPO_ROOT });
      expect(malformed).toMatchObject({ passed: 0, failed: 1, skipped: 0 });
      expect(malformed.results[0]).toMatchObject({
        id: "station-9:output",
        status: "failed",
        reason: expect.stringContaining("OUTPUT INVALID"),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("verifies a versioned #2157 Station 9 release archive and catches a tampered checksum", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "conformance-s9-archive-"));
    try {
      const releaseDir = path.join(dir, "release");
      const built = spawnSync(process.execPath, [STATION9_ARCHIVE_CLI, "--out-dir", releaseDir, "--json"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(built.error).toBeUndefined();
      expect(built.status).toBe(0);

      const files = await readdir(releaseDir);
      const tarFile = files.find((f) => f.endsWith(".tar.gz"));
      expect(tarFile).toBeDefined();

      // Release directory passes station-9:archive.
      const dirReport = await runConformance({ profile: "station-9", target: releaseDir, repoRoot: REPO_ROOT });
      expect(dirReport.results).toEqual([{ id: STATION9_ARCHIVE_CHECK, status: "passed" }]);
      expect(dirReport.failed).toBe(0);

      // Single .tar.gz archive passes with --only archive.
      const tarReport = await runConformance({
        profile: "station-9",
        target: path.join(releaseDir, tarFile ?? ""),
        only: ["archive"],
        repoRoot: REPO_ROOT,
      });
      expect(tarReport.results).toEqual([{ id: STATION9_ARCHIVE_CHECK, status: "passed" }]);

      // Archive target rejects non-archive --only selections with UsageError.
      await expect(
        runConformance({ profile: "station-9", target: releaseDir, only: ["bay.watertight"], repoRoot: REPO_ROOT }),
      ).rejects.toThrow("Archive targets run station-9:archive");

      // Tamper with SHA384SUMS -> fails station-9:archive with clear digest mismatch reason.
      const sumsPath = path.join(releaseDir, "SHA384SUMS");
      const originalSums = await readFile(sumsPath, "utf8");
      await writeFile(sumsPath, originalSums.replace(/^[0-9a-f]/, (ch) => (ch === "0" ? "1" : "0")));

      const tamperedReport = await runConformance({ profile: "station-9", target: releaseDir, repoRoot: REPO_ROOT });
      expect(tamperedReport.failed).toBe(1);
      expect(tamperedReport.results[0]).toMatchObject({
        id: STATION9_ARCHIVE_CHECK,
        status: "failed",
        reason: expect.stringMatching(/SHA384SUMS|digest mismatch/i),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("reports a structured failure for a missing or unsupported target without throwing", async () => {
    const missing = await runConformance({
      profile: "station-9",
      target: path.join(REPO_ROOT, "no-such-station9-target.json"),
      repoRoot: REPO_ROOT,
    });
    expect(missing.results).toEqual([
      { id: "station-9:target", status: "failed", reason: expect.stringContaining("Target does not exist") },
    ]);

    const emptyDir = await mkdtemp(path.join(tmpdir(), "conformance-s9-empty-"));
    try {
      const unsupported = await runConformance({ profile: "station-9", target: emptyDir, repoRoot: REPO_ROOT });
      expect(unsupported.results).toEqual([
        { id: "station-9:target", status: "failed", reason: expect.stringContaining("neither a Station 9 envelope JSON file") },
      ]);
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  });
});

describe("conformance: versioned SVG badge", () => {
  it("renders deterministic, accessible pass, fail, partial, and empty SVG badges tied to report.suite", () => {
    const passReport = { suite: CONFORMANCE_SUITE_VERSION, profile: "station-9", passed: 12, failed: 0, skipped: 1 };
    const passSvg1 = renderConformanceBadgeSvg(passReport);
    const passSvg2 = renderConformanceBadgeSvg(passReport);
    expect(passSvg1).toBe(passSvg2);
    expect(passSvg1).toContain(`mutinybim conformance v${CONFORMANCE_SUITE_VERSION}`);
    expect(passSvg1).toContain("station-9: 12/12 pass");
    expect(passSvg1).toContain('role="img"');
    expect(passSvg1).toContain(`<title>mutinybim conformance v${CONFORMANCE_SUITE_VERSION}: station-9: 12/12 pass (1 skipped)</title>`);
    expect(passSvg1).toContain('fill="#15803d"');

    const failSvg = renderConformanceBadgeSvg({ suite: "1.2.0", profile: "station-9", passed: 10, failed: 2, skipped: 0 });
    expect(failSvg).toContain("mutinybim conformance v1.2.0");
    expect(failSvg).toContain("station-9: 10/12 failing");
    expect(failSvg).toContain('fill="#b91c1c"');

    const partialSvg = renderConformanceBadgeSvg({ suite: "1.2.0", profile: "pack", passed: 0, failed: 0, skipped: 3 });
    expect(partialSvg).toContain("pack: partial (3 skipped)");
    expect(partialSvg).toContain('fill="#b45309"');
    expect(describeConformanceBadge({ suite: "1.2.0", profile: "pack", passed: 0, failed: 0, skipped: 3 }).status).toBe("partial");

    const emptySvg = renderConformanceBadgeSvg({ suite: "1.2.0", profile: "kit", passed: 0, failed: 0, skipped: 0 });
    expect(emptySvg).toContain("kit: 0 checks");
    expect(emptySvg).toContain('fill="#475569"');
  });

  it("strictly XML-escapes special characters and control chars to prevent SVG/XSS injection", () => {
    expect(escapeBadgeXml('<script>"a & b\'</script>\u0000\n')).toBe("&lt;script&gt;&quot;a &amp; b&#39;&lt;/script&gt;");

    const hostileSvg = renderConformanceBadgeSvg({
      suite: '1.2.0"><script>alert(1)</script>',
      profile: 'x & <img src=x onerror="alert(2)">',
      passed: 1,
      failed: 0,
      skipped: 0,
    });
    expect(hostileSvg).not.toContain("<script>");
    expect(hostileSvg).not.toContain("<img ");
    expect(hostileSvg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(hostileSvg).toContain("x &amp; &lt;img src=x onerror=&quot;alert(2)&quot;&gt;");
  });

  it("writes a valid SVG badge via CLI --badge on both passing and failing runs and refuses invalid --badge paths", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "conformance-badge-cli-"));
    try {
      const passBadge = path.join(dir, "station9-pass.svg");
      const run = spawnSync(
        process.execPath,
        [BIN, "conformance", "--profile", "station-9", "--only", "bay.watertight,m7.erv-airflow", "--badge", passBadge, "--json"],
        { encoding: "utf8", timeout: 60_000 },
      );
      expect(run.error).toBeUndefined();
      expect(run.status).toBe(0);
      const report = JSON.parse(run.stdout) as ConformanceReport & { badge?: string };
      expect(report).toMatchObject({
        suite: CONFORMANCE_SUITE_VERSION,
        profile: "station-9",
        passed: 2,
        failed: 0,
        badge: passBadge,
      });
      const svg = await readFile(passBadge, "utf8");
      expect(svg.startsWith("<svg ")).toBe(true);
      expect(svg).toContain(`mutinybim conformance v${CONFORMANCE_SUITE_VERSION}`);
      expect(svg).toContain("station-9: 2/2 pass");
      expect(svg).toContain('fill="#15803d"');

      // Failing run still writes a red failing badge and exits 1.
      const failBadge = path.join(dir, "station9-fail.svg");
      const failed = await mutiny(
        ["conformance", "--profile", "station-9", "--target", path.join(dir, "missing.json"), "--badge", failBadge],
        { allowWrite: true },
      );
      expect(failed.code).toBe(1);
      expect(failed.out).toContain(`badge  ${failBadge}`);
      const failSvg = await readFile(failBadge, "utf8");
      expect(failSvg).toContain("station-9: 0/1 failing");
      expect(failSvg).toContain('fill="#b91c1c"');

      // Text formatter includes badge path only when supplied.
      expect(
        conformanceText(
          { suite: "1.2.0", profile: "station-9", passed: 1, failed: 0, skipped: 0, results: [{ id: "station-9:bay.watertight", status: "passed" }] },
          "out.svg",
        ),
      ).toContain("badge  out.svg");

      // Invalid --badge flags fail closed with exit 2 and never write a file.
      const existingDir = path.join(dir, "a-dir.svg");
      await mkdir(existingDir);
      expect((await mutiny(["conformance", "--profile", "station-9", "--badge"])).code).toBe(2);
      expect((await mutiny(["conformance", "--profile", "station-9", "--badge", path.join(dir, "badge.png")])).code).toBe(2);
      expect((await mutiny(["conformance", "--profile", "station-9", "--badge", existingDir])).code).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

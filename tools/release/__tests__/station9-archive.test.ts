/**
 * @jest-environment node
 *
 * Tests for the deterministic Station 9 benchmark release archive builder and
 * fail-closed verifier (issue #2157, option (c)).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ARCHIVE_NAME,
  ATTRIBUTION_LINE_SINGLE,
  DUAL_LICENSE,
  buildStation9Archive,
  checkStation9Unchanged,
  computeContractVersion,
  createDeterministicTarGz,
  isExcludedInternalPath,
  parseTarGz,
  prepareStation9Archive,
  sha384Digest,
  sha384Hex,
  verifyStation9Archive,
} from "../station9-archive.mjs";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const CLI = path.resolve(__dirname, "../station9-archive.mjs");
const TSX_CLI = path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");
const RUN_MTS = path.join(REPO_ROOT, "benchmarks/station-9/run.mts");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(tmpdir(), prefix));
}

describe("Station 9 versioned release archive builder (#2157)", () => {
  const dirsToClean: string[] = [];
  const track = (dir: string) => {
    dirsToClean.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds byte-identical archives, manifests, and SHA-384/SHA-256 sums across repeated runs", () => {
    const outA = track(makeTempDir("station9-det-a-"));
    const outB = track(makeTempDir("station9-det-b-"));

    const builtA = buildStation9Archive({ repoRoot: REPO_ROOT, outDir: outA });
    const builtB = buildStation9Archive({ repoRoot: REPO_ROOT, outDir: outB });

    expect(builtA.version).toBe(builtB.version);
    expect(builtA.version).toMatch(/^c44-[0-9a-f]{12}$/);
    expect(builtA.contractDigest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(builtA.archiveDigest).toBe(builtB.archiveDigest);
    expect(builtA.archiveSha256).toBe(builtB.archiveSha256);

    for (const file of [
      path.basename(builtA.archivePath),
      path.basename(builtA.manifestPath),
      "SHA384SUMS",
      "SHA256SUMS",
    ]) {
      const bytesA = fs.readFileSync(path.join(outA, file));
      const bytesB = fs.readFileSync(path.join(outB, file));
      expect(bytesA.equals(bytesB)).toBe(true);
    }

    // Contract version changes if and only if answers.json or the model changes.
    const answersBytes = fs.readFileSync(path.join(REPO_ROOT, "benchmarks/station-9/answers.json"));
    const modelBytes = fs.readFileSync(path.join(REPO_ROOT, "benchmarks/station-9/model/station9-c44-public.json.gz"));
    const same = computeContractVersion({ answersBytes, modelBytes, candidate: "44" });
    expect(same.version).toBe(builtA.version);
    const alteredAnswers = computeContractVersion({
      answersBytes: Buffer.concat([answersBytes, Buffer.from(" ")]),
      modelBytes,
      candidate: "44",
    });
    expect(alteredAnswers.version).not.toBe(builtA.version);
    const alteredModel = computeContractVersion({
      answersBytes,
      modelBytes: Buffer.concat([modelBytes, Buffer.from([0])]),
      candidate: "44",
    });
    expect(alteredModel.version).not.toBe(builtA.version);
  });

  it("includes both licences, exact attribution, benchmark data, and checker while excluding internal artifacts", () => {
    const outDir = track(makeTempDir("station9-contents-"));
    const built = buildStation9Archive({ repoRoot: REPO_ROOT, outDir });

    const manifest = JSON.parse(fs.readFileSync(built.manifestPath, "utf8"));
    expect(manifest.license).toBe(DUAL_LICENSE);
    expect(manifest.licenses).toEqual({
      code: { spdx: "Apache-2.0", file: "LICENSE" },
      data: { spdx: "CC-BY-4.0", file: "LICENSE-DATA" },
    });
    expect(manifest.attribution).toBe(ATTRIBUTION_LINE_SINGLE);
    expect(manifest.excludedInternalArtifacts).toEqual([
      "test-mutations.py",
      "heavy/",
      "station9-in-your-browser.ipynb",
      "tools/mutinybench",
    ]);

    const parsed = parseTarGz(fs.readFileSync(built.archivePath));
    const prefix = `${ARCHIVE_NAME}-${built.version}/`;
    const relPaths = [...parsed.files.keys()].map((p) => {
      expect(p.startsWith(prefix)).toBe(true);
      return p.slice(prefix.length);
    }).sort();

    expect(relPaths).toEqual([
      "LICENSE",
      "LICENSE-DATA",
      "README.md",
      "SHA256SUMS",
      "SHA384SUMS",
      "answers.json",
      "manifest.json",
      "model/SHA256SUMS",
      "model/station9-c44-public.json.gz",
      "opening-fragments.mts",
      "run.mts",
      "tender-SHA256SUMS.txt",
    ]);

    // Strictly absent: internal dev artifacts.
    for (const rel of relPaths) {
      expect(isExcludedInternalPath(rel)).toBe(false);
    }
    expect(relPaths.join("\n")).not.toMatch(/test-mutations\.py|heavy\/|station9-in-your-browser\.ipynb|mutinybench/);

    // Verify README carries attribution, both licences, limits, and --output docs.
    const readme = parsed.files.get(`${prefix}README.md`)!.toString("utf8");
    expect(readme.replace(/\s+/g, " ")).toContain(ATTRIBUTION_LINE_SINGLE);
    expect(readme).toContain("Apache-2.0");
    expect(readme).toContain("CC BY 4.0");
    expect(readme).toContain("sha384sum -c SHA384SUMS");
    expect(readme).toContain("run.mts --output");
    expect(readme.replace(/\s+/g, " ")).toContain("not an as-built record");

    // Verify standard system tar can extract the generated archive cleanly.
    const extractDir = track(makeTempDir("station9-tar-extract-"));
    execFileSync("tar", ["-xzf", built.archivePath, "-C", extractDir]);
    const unpackedRoot = path.join(extractDir, `${ARCHIVE_NAME}-${built.version}`);
    expect(verifyStation9Archive(unpackedRoot)).toMatchObject({
      ok: true,
      mode: "extracted-dir",
      version: built.version,
      license: DUAL_LICENSE,
    });
    expect(verifyStation9Archive(built.archivePath)).toMatchObject({
      ok: true,
      mode: "archive",
      version: built.version,
    });
    expect(verifyStation9Archive(outDir)).toMatchObject({
      ok: true,
      mode: "release-dir",
      version: built.version,
    });
  });

  it("fails closed on tampered files, missing licence, missing attribution, bad SHA-384, and excluded artifacts", () => {
    const outDir = track(makeTempDir("station9-tamper-out-"));
    const built = buildStation9Archive({ repoRoot: REPO_ROOT, outDir });

    const extractClean = () => {
      const dir = track(makeTempDir("station9-tamper-case-"));
      execFileSync("tar", ["-xzf", built.archivePath, "-C", dir]);
      return path.join(dir, `${ARCHIVE_NAME}-${built.version}`);
    };

    // 1. Tampered payload file (run.mts).
    const tamperedPayload = extractClean();
    fs.appendFileSync(path.join(tamperedPayload, "run.mts"), "\n// tampered\n");
    const resTamper = verifyStation9Archive(tamperedPayload);
    expect(resTamper.ok).toBe(false);
    expect(resTamper.problems.join("\n")).toMatch(/SHA-384 mismatch for run\.mts/);

    // 2. Missing Apache-2.0 LICENSE.
    const missingLicense = extractClean();
    fs.unlinkSync(path.join(missingLicense, "LICENSE"));
    const resMissingLic = verifyStation9Archive(missingLicense);
    expect(resMissingLic.ok).toBe(false);
    expect(resMissingLic.problems.join("\n")).toMatch(/Required file missing from archive: LICENSE/);

    // 3. Missing CC BY 4.0 LICENSE-DATA.
    const missingDataLicense = extractClean();
    fs.unlinkSync(path.join(missingDataLicense, "LICENSE-DATA"));
    const resMissingDataLic = verifyStation9Archive(missingDataLicense);
    expect(resMissingDataLic.ok).toBe(false);
    expect(resMissingDataLic.problems.join("\n")).toMatch(/Required file missing from archive: LICENSE-DATA/);

    // 4. Mismatched SHA-384 digest in manifest.json.
    const badManifestDigest = extractClean();
    const mPath = path.join(badManifestDigest, "manifest.json");
    const mDoc = JSON.parse(fs.readFileSync(mPath, "utf8"));
    mDoc.files[0].digest = `sha384:${"0".repeat(96)}`;
    fs.writeFileSync(mPath, `${JSON.stringify(mDoc, null, 2)}\n`);
    const resBadDigest = verifyStation9Archive(badManifestDigest);
    expect(resBadDigest.ok).toBe(false);
    expect(resBadDigest.problems.join("\n")).toMatch(/SHA-384 mismatch/);

    // 5. Missing attribution in README.md (even if checksums are recomputed!).
    const strippedAttribution = extractClean();
    const readmePath = path.join(strippedAttribution, "README.md");
    fs.writeFileSync(readmePath, "# Station 9\nApache-2.0 and CC BY 4.0, not for construction.\n");
    const resNoAttr = verifyStation9Archive(strippedAttribution);
    expect(resNoAttr.ok).toBe(false);
    expect(resNoAttr.problems.join("\n")).toMatch(/missing the exact attribution line/);

    // 6. Presence of excluded internal files (test-mutations.py, heavy/, notebook, mutinybench).
    for (const badRel of [
      "test-mutations.py",
      "heavy/chain/step.ts",
      "station9-in-your-browser.ipynb",
      "tools/mutinybench/run.ts",
    ]) {
      const polluted = extractClean();
      const full = path.join(polluted, badRel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "internal");
      const resExcluded = verifyStation9Archive(polluted);
      expect(resExcluded.ok).toBe(false);
      expect(resExcluded.problems.join("\n")).toMatch(/Excluded internal/);
    }

    // 7. Repacked .tar.gz with an excluded file inside fails --verify on the archive directly.
    const prepared = prepareStation9Archive({ repoRoot: REPO_ROOT });
    const parsed = parseTarGz(prepared.archiveBytes);
    const prefix = `${prepared.rootDir}/`;
    const tamperedEntries = new Map<string, Buffer>();
    for (const [k, v] of parsed.files.entries()) {
      tamperedEntries.set(k.slice(prefix.length), v);
    }
    tamperedEntries.set("test-mutations.py", Buffer.from("print('leak')\n"));
    const badTarPath = path.join(track(makeTempDir("station9-bad-tar-")), "bad.tar.gz");
    fs.writeFileSync(badTarPath, createDeterministicTarGz(prepared.rootDir, tamperedEntries));
    const resBadTar = verifyStation9Archive(badTarPath);
    expect(resBadTar.ok).toBe(false);
    expect(resBadTar.problems.join("\n")).toMatch(/Excluded internal artifact found: test-mutations\.py/);

    // 8. Tampered .tar.gz in release output directory fails outer SHA384SUMS + manifest check.
    const releaseTamperDir = track(makeTempDir("station9-rel-tamper-"));
    const builtRel = buildStation9Archive({ repoRoot: REPO_ROOT, outDir: releaseTamperDir });
    const orig = fs.readFileSync(builtRel.archivePath);
    const flipped = Buffer.from(orig);
    const lastIdx = flipped.length - 1;
    flipped[lastIdx] = (flipped[lastIdx] ?? 0) ^ 0xff;
    fs.writeFileSync(builtRel.archivePath, flipped);
    const resRelTamper = verifyStation9Archive(releaseTamperDir);
    expect(resRelTamper.ok).toBe(false);
    expect(resRelTamper.problems.join("\n")).toMatch(/Outer manifest archive\.digest|SHA384SUMS digest mismatch/);
  });

  it("supports CLI --out-dir, --verify, --check-unchanged, and --print-version", () => {
    const outDir = track(makeTempDir("station9-cli-"));

    const buildRes = spawnSync(process.execPath, [CLI, "--out-dir", outDir, "--json"], { encoding: "utf8" });
    expect(buildRes.status).toBe(0);
    const built = JSON.parse(buildRes.stdout);
    expect(built.archiveDigest).toBe(sha384Digest(fs.readFileSync(built.archivePath)));

    const verifyRes = spawnSync(process.execPath, [CLI, "--verify", outDir, "--json"], { encoding: "utf8" });
    expect(verifyRes.status).toBe(0);
    expect(JSON.parse(verifyRes.stdout).ok).toBe(true);

    const unchangedDir = spawnSync(process.execPath, [CLI, "--check-unchanged", "--out-dir", outDir, "--json"], { encoding: "utf8" });
    expect(unchangedDir.status).toBe(0);
    expect(JSON.parse(unchangedDir.stdout).unchanged).toBe(true);

    const unchangedManifest = spawnSync(process.execPath, [CLI, "--check-unchanged", built.manifestPath, "--json"], { encoding: "utf8" });
    expect(unchangedManifest.status).toBe(0);
    expect(JSON.parse(unchangedManifest.stdout).unchanged).toBe(true);

    const changedVersion = spawnSync(process.execPath, [CLI, "--check-unchanged", "c44-000000000000", "--json"], { encoding: "utf8" });
    expect(changedVersion.status).toBe(1);
    expect(JSON.parse(changedVersion.stdout).unchanged).toBe(false);

    const printVer = spawnSync(process.execPath, [CLI, "--print-version"], { encoding: "utf8" });
    expect(printVer.status).toBe(0);
    expect(printVer.stdout.trim()).toBe(built.version);

    // Checksums file matches outer archive hex.
    const sums = fs.readFileSync(built.sha384SumsPath, "utf8");
    expect(sums).toContain(`${sha384Hex(fs.readFileSync(built.archivePath))}  ${path.basename(built.archivePath)}`);

    // Programmatic helper agrees.
    expect(checkStation9Unchanged({ repoRoot: REPO_ROOT, target: outDir }).unchanged).toBe(true);
  });

  it("runs run.mts --output cleanly from an unpacked release archive with zero node_modules", () => {
    const outDir = track(makeTempDir("station9-smoke-out-"));
    const extractDir = track(makeTempDir("station9-smoke-extract-"));
    const envelopePath = path.join(extractDir, "envelope.json");

    // 1. Produce a real envelope result from the repository engine.
    const gen = spawnSync(process.execPath, [TSX_CLI, RUN_MTS, "--write-output", envelopePath, "--ci"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(gen.status).toBe(0);
    expect(fs.existsSync(envelopePath)).toBe(true);

    // 2. Build and extract the standalone release archive outside the repo.
    const built = buildStation9Archive({ repoRoot: REPO_ROOT, outDir });
    execFileSync("tar", ["-xzf", built.archivePath, "-C", extractDir]);
    const unpackedRoot = path.join(extractDir, `${ARCHIVE_NAME}-${built.version}`);

    // 3. Run the extracted checker directly with plain Node (no tsx, no node_modules!).
    const check = spawnSync(process.execPath, [path.join(unpackedRoot, "run.mts"), "--output", envelopePath, "--ci"], {
      cwd: unpackedRoot,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(check.status).toBe(0);
    expect(check.stdout).toContain("export.integrity PASS");
    expect(check.stdout).toContain("bay.doors-in-envelope PASS");
    expect(check.stdout).toContain("bay.door-host-placement PASS");
    expect(check.stdout).toContain("bay.net-wall-area PASS");
    expect(check.stdout).toContain("0 fail");
  }, 45_000);
});

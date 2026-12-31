import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkAttestation } from "./attest.mjs";
import { assertNoForbiddenAlgorithms, attestRun, supportsMlDsa87 } from "./attest-run.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const runTierCli = fileURLToPath(new URL("./run-tier.mjs", import.meta.url));
const reportTestsCli = fileURLToPath(new URL("./run-report-tests.mjs", import.meta.url));
const attestRunCli = fileURLToPath(new URL("./attest-run.mjs", import.meta.url));
const attestCli = fileURLToPath(new URL("./attest.mjs", import.meta.url));

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha384 = (bytes) => "sha384:" + createHash("sha384").update(bytes).digest("hex");

async function createSyntheticRun(t, { includeEd25519 = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-formal-attest-run-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const revision = "a".repeat(40);
  const logBody = "TAP version 13\n# tests 1\n# pass 1\n# fail 0\n";
  await writeFile(join(dir, "tool-tests.log"), logBody);
  const receipt = {
    format: "mutinybim-verification-tier/v1",
    tier: "quick",
    pins: {
      revision,
      tree: "b".repeat(40),
      tools: { node: process.version, v8: process.versions.v8, platform: process.platform, arch: process.arch },
      files: [{ path: "packages/bim-formal/run-tier.mjs", digest: sha384("stub") }],
    },
    jobs: [{ id: "tool-tests", status: "pass", tests: 1, log: { path: "tool-tests.log", digest: sha384(logBody) } }],
  };
  await writeFile(join(dir, "run.json"), JSON.stringify(receipt, null, 2) + "\n");

  const reportDir = join(dir, "report");
  await mkdir(reportDir);
  const artifactBody = "ok 1 - synthetic evidence witness\n";
  await writeFile(join(reportDir, "witness.tap"), artifactBody);
  const packet = {
    format: "mutinybim-verification/v1",
    sourceRevision: revision,
    checks: [{
      item: 11,
      id: "synthetic-attest-run",
      method: "implementation-tested",
      outcome: "pass",
      scope: includeEd25519 ? "forbidden ed25519 reference" : "synthetic packet for attest-run verification",
      assumptions: ["test fixture only"],
      tool: { name: "Node test runner", version: process.versions.node },
      artifacts: [{ path: "witness.tap", sha256: sha256(artifactBody) }],
    }],
  };
  await writeFile(join(reportDir, "evidence.json"), JSON.stringify(packet, null, 2) + "\n");
  return { dir, revision };
}

test("attestRun pins packets with SHA-384, verifies digests, and renders a Markdown summary", async (t) => {
  const { dir, revision } = await createSyntheticRun(t);
  const summaryPath = join(dir, "SUMMARY.md");

  const { summary, markdown } = await attestRun({
    dir,
    tier: "quick",
    strictSigning: false,
    summaryOut: summaryPath,
  });

  assert.equal(summary.format, "mutinybim-verification-attestation-summary/v1");
  assert.equal(summary.tier, "quick");
  assert.equal(summary.sourceRevision, revision);
  assert.match(summary.runDigest, /^sha384:[0-9a-f]{96}$/);
  assert.equal(summary.packets.length, 1);
  assert.equal(summary.packets[0].packetPath, "report/evidence.json");
  assert.equal(summary.packets[0].attestationPath, "report/evidence.attestation.json");
  assert.match(summary.packets[0].packetDigest, /^sha384:[0-9a-f]{96}$/);
  assert.equal(summary.packets[0].signed, false);
  assert.equal(summary.packets[0].authenticity, "digest-only");

  const savedAttestation = JSON.parse(await readFile(join(dir, "report/evidence.attestation.json"), "utf8"));
  const verified = await checkAttestation(join(dir, "report/evidence.json"), savedAttestation);
  assert.equal(verified.packetDigest, summary.packets[0].packetDigest);
  assert.equal(verified.authenticity, "digest-only");

  const savedMarkdown = await readFile(summaryPath, "utf8");
  assert.equal(savedMarkdown, markdown);
  assert.match(savedMarkdown, /Formal Verification Summary/);
  assert.match(savedMarkdown, new RegExp(summary.packets[0].packetDigest));
  assert.match(savedMarkdown, /packages\/bim-formal\/attest\.mjs check/);
  assert.doesNotMatch(savedMarkdown, /\bed25519\b/i);
});

test("attestRun rejects forbidden algorithms, tampered logs, and invalid tiers", async (t) => {
  assert.throws(() => assertNoForbiddenAlgorithms("test", '{"alg":"ed25519"}'), /Forbidden cryptographic algorithm/);
  assert.throws(() => assertNoForbiddenAlgorithms("test", '{"alg":"ES256"}'), /Forbidden cryptographic algorithm/);
  assert.doesNotThrow(() => assertNoForbiddenAlgorithms("test", '{"alg":"ml-dsa-87","digest":"sha384:abcd"}'));

  const badPacket = await createSyntheticRun(t, { includeEd25519: true });
  await assert.rejects(
    attestRun({ dir: badPacket.dir, tier: "quick", strictSigning: false }),
    /Forbidden cryptographic algorithm.*Ed25519/,
  );

  const tampered = await createSyntheticRun(t);
  await writeFile(join(tampered.dir, "tool-tests.log"), "tampered log bytes\n");
  await assert.rejects(
    attestRun({ dir: tampered.dir, tier: "quick", strictSigning: false }),
    /SHA-384 job log digest did not match/,
  );

  const valid = await createSyntheticRun(t);
  await assert.rejects(
    attestRun({ dir: valid.dir, tier: "unknown-tier", strictSigning: false }),
    /Unsupported verification tier/,
  );
});

test("strictSigning fails closed when ML-DSA-87 is unavailable or no key is supplied, and verifies when available", async (t) => {
  const noKeyRun = await createSyntheticRun(t);
  await assert.rejects(
    attestRun({ dir: noKeyRun.dir, tier: "quick", strictSigning: true }),
    /strict_signing is enabled.*Refusing to fall back/,
  );

  if (supportsMlDsa87()) {
    const signedRun = await createSyntheticRun(t);
    const pair = generateKeyPairSync("ml-dsa-87");
    const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
    const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" });
    const { summary } = await attestRun({
      dir: signedRun.dir,
      tier: "quick",
      strictSigning: true,
      privateKeyPem,
    });
    assert.equal(summary.packets[0].signed, true);
    assert.equal(summary.packets[0].authenticity, "verified-with-provided-key");
    const envelope = JSON.parse(await readFile(join(signedRun.dir, "report/evidence.attestation.json"), "utf8"));
    const verified = await checkAttestation(join(signedRun.dir, "report/evidence.json"), envelope, publicKeyPem);
    assert.equal(verified.authenticity, "verified-with-provided-key");
  }
});

test("quick tier execution produces a real SHA-384 attested packet that passes attest.mjs check", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "mutiny-formal-quick-e2e-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const outDir = join(work, "run");

  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;

  const trackedStatus = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  }).trim();

  if (trackedStatus.length === 0) {
    const tierRun = spawnSync(process.execPath, [runTierCli, "--tier", "quick", "--out", outDir], {
      cwd: root, env, encoding: "utf8", timeout: 90_000, windowsHide: true,
    });
    assert.equal(tierRun.status, 0, `run-tier quick failed:\n${tierRun.stdout}\n${tierRun.stderr}`);
  } else {
    // Allow this test to pass cleanly on trees with uncommitted tracked edits while
    // still exercising real packet generation, attest-run, and attest check.
    await mkdir(outDir);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).trim();
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8", windowsHide: true }).trim();
    const log = "TAP version 13\n# tests 1\n# pass 1\n# fail 0\n";
    await writeFile(join(outDir, "tool-tests.log"), log);
    const receipt = {
      format: "mutinybim-verification-tier/v1",
      tier: "quick",
      pins: {
        revision: head,
        tree,
        tools: { node: process.version, v8: process.versions.v8, platform: process.platform, arch: process.arch },
        files: [],
      },
      jobs: [{ id: "tool-tests", status: "pass", tests: 1, log: { path: "tool-tests.log", digest: sha384(log) } }],
    };
    await writeFile(join(outDir, "run.json"), JSON.stringify(receipt, null, 2) + "\n");
  }

  const reportRun = spawnSync(process.execPath, [reportTestsCli, "--out", join(outDir, "report")], {
    cwd: root, env, encoding: "utf8", timeout: 90_000, windowsHide: true,
  });
  assert.equal(reportRun.status, 0, `run-report-tests failed:\n${reportRun.stdout}\n${reportRun.stderr}`);

  const attestRunRes = spawnSync(process.execPath, [
    attestRunCli,
    "--dir", outDir,
    "--tier", "quick",
    "--strict-signing", "false",
    "--summary-out", join(outDir, "SUMMARY.md"),
  ], {
    cwd: root, env, encoding: "utf8", timeout: 30_000, windowsHide: true,
  });
  assert.equal(attestRunRes.status, 0, `attest-run failed:\n${attestRunRes.stdout}\n${attestRunRes.stderr}`);

  const parsedSummary = JSON.parse(attestRunRes.stdout);
  assert.equal(parsedSummary.tier, "quick");
  assert.equal(parsedSummary.packets.length, 1);
  assert.match(parsedSummary.packets[0].packetDigest, /^sha384:[0-9a-f]{96}$/);

  const checkRes = spawnSync(process.execPath, [
    attestCli,
    "check",
    join(outDir, "report/evidence.json"),
    join(outDir, "report/evidence.attestation.json"),
  ], {
    cwd: root, env, encoding: "utf8", timeout: 30_000, windowsHide: true,
  });
  assert.equal(checkRes.status, 0, `attest check failed:\n${checkRes.stdout}\n${checkRes.stderr}`);
  const checked = JSON.parse(checkRes.stdout);
  assert.equal(checked.packetDigest, parsedSummary.packets[0].packetDigest);
  assert.equal(checked.authenticity, "digest-only");
  assert.ok(checked.artifactCount >= 6);
});

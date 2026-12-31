/**
 * Attest and verify a formal verification tier run directory, then emit a
 * Markdown summary for local review or $GITHUB_STEP_SUMMARY.
 *
 * Every evidence packet is always pinned by SHA-384 via attest.mjs. Optional
 * signing uses only FIPS 204 ML-DSA-87 (docs/CRYPTOGRAPHY.md) when both the
 * Node.js runtime and an ML-DSA-87 private key are available. Forbidden
 * classical algorithms (including Ed25519 and P-256) are always rejected.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { access, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkAttestation, pinPacket, signPacket } from "./attest.mjs";
import { isSha384 } from "./evidence-format.mjs";

const SUMMARY_FORMAT = "mutinybim-verification-attestation-summary/v1";
const ALLOWED_TIERS = new Set(["quick", "review", "full"]);
const PACKET_CANDIDATES = Object.freeze(["report/evidence.json", "alloy/evidence.json"]);
const FORBIDDEN_ALGORITHMS = [
  { name: "Ed25519", pattern: /\bed25519\b/iu },
  { name: "EdDSA", pattern: /\beddsa\b/iu },
  { name: "P-256", pattern: /\bp-256\b/iu },
  { name: "ES256", pattern: /\bes256\b/iu },
  { name: "X25519", pattern: /\bx25519\b/iu },
  { name: "secp256k1", pattern: /\bsecp256k1\b/iu },
  { name: "RSA-2048", pattern: /\brsa-2048\b/iu },
];

const sha384 = (bytes) => "sha384:" + createHash("sha384").update(bytes).digest("hex");

function insist(condition, message) {
  if (!condition) throw new Error(message);
}

/** Probe whether the current Node.js runtime exposes native FIPS 204 ML-DSA-87. */
export function supportsMlDsa87() {
  try {
    const pair = generateKeyPairSync("ml-dsa-87");
    return pair.publicKey.asymmetricKeyType === "ml-dsa-87";
  } catch {
    return false;
  }
}

/** Reject any forbidden signature or key-exchange algorithm token in serialized artifacts. */
export function assertNoForbiddenAlgorithms(label, text) {
  insist(typeof text === "string", `Expected UTF-8 text when inspecting ${label}.`);
  for (const { name, pattern } of FORBIDDEN_ALGORITHMS) {
    insist(!pattern.test(text), `Forbidden cryptographic algorithm reference (${name}) detected in ${label}.`);
  }
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveContainedFile(rootReal, relPath) {
  const target = await realpath(resolve(rootReal, ...relPath.split("/")));
  const rel = relative(rootReal, target);
  insist(rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel),
    `Path escapes run directory: ${relPath}`);
  return target;
}

/** Verify run.json metadata and every recorded job log's SHA-384 digest. */
export async function verifyRunReceipt(runDir, label = "run.json") {
  const dirReal = await realpath(resolve(runDir));
  const receiptPath = await resolveContainedFile(dirReal, "run.json");
  const rawBytes = await readFile(receiptPath);
  const rawText = rawBytes.toString("utf8");
  assertNoForbiddenAlgorithms(label, rawText);
  const receipt = JSON.parse(rawText);
  insist(receipt?.format === "mutinybim-verification-tier/v1", `Unsupported verification run receipt format in ${label}.`);
  insist(typeof receipt.pins?.revision === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(receipt.pins.revision),
    `Missing full Git revision in ${label}.`);
  insist(Array.isArray(receipt.jobs) && receipt.jobs.length > 0, `Verification run receipt has no jobs in ${label}.`);
  for (const job of receipt.jobs) {
    insist(job?.status === "pass", `Verification job ${job?.id ?? "<unknown>"} did not pass in ${label}.`);
    insist(typeof job.log?.path === "string" && isSha384(job.log?.digest), `Invalid SHA-384 job log pin for ${job.id} in ${label}.`);
    const logPath = await resolveContainedFile(dirReal, job.log.path);
    const logDigest = sha384(await readFile(logPath));
    insist(logDigest === job.log.digest, `Recorded SHA-384 job log digest did not match for ${job.log.path} in ${label}.`);
  }
  return { receipt, digest: sha384(rawBytes) };
}

/** Format a clean Markdown summary for local review or $GITHUB_STEP_SUMMARY. */
export function formatMarkdownSummary(summary) {
  const lines = [
    "## Formal Verification Summary (Opt-in)",
    "",
    "| Field | Value |",
    "| --- | --- |",
    `| Workflow tier | \`${summary.tier}\` (runner tier: \`${summary.runTier}\`) |`,
    `| Source revision | \`${summary.sourceRevision}\` |`,
    `| Run receipt (\`run.json\`) | \`${summary.runDigest}\` |`,
    `| Runtime | Node \`${summary.runtime.node}\` (\`${summary.runtime.platform}/${summary.runtime.arch}\`) |`,
    `| Strict ML-DSA-87 signing | \`${summary.strictSigning}\` (runtime ML-DSA-87 support: \`${summary.runtimeMlDsa87Supported}\`) |`,
  ];
  if (summary.replay !== null) {
    lines.push(`| Replay check | \`${summary.replay.matches ? "matched" : "mismatch"}\` (\`${summary.replay.digest}\`) |`);
  }
  lines.push(
    "",
    "### Attested Evidence Packets",
    "",
    "| Packet | Attestation | SHA-384 Packet Digest | Artifacts | Authenticity |",
    "| --- | --- | --- | ---: | --- |",
  );
  for (const pkt of summary.packets) {
    lines.push(
      `| \`${pkt.packetPath}\` | \`${pkt.attestationPath}\` | \`${pkt.packetDigest}\` | ${pkt.artifactCount} | \`${pkt.authenticity}\` |`,
    );
  }
  lines.push(
    "",
    "### Verify Locally",
    "",
    "After downloading and unpacking the workflow artifact into `<artifact-dir>`, verify each packet against its SHA-384 attestation:",
    "",
    "```bash",
  );
  for (const pkt of summary.packets) {
    if (pkt.signed) {
      lines.push(`node packages/bim-formal/attest.mjs check "<artifact-dir>/${pkt.packetPath}" "<artifact-dir>/${pkt.attestationPath}" /path/to/trusted-ml-dsa-87-public.pem`);
    } else {
      lines.push(`node packages/bim-formal/attest.mjs check "<artifact-dir>/${pkt.packetPath}" "<artifact-dir>/${pkt.attestationPath}"`);
    }
  }
  lines.push(
    "```",
    "",
    "> Scope note: Opt-in developer verification evidence from `packages/bim-formal`. This workflow is not a required PR check, release gate, or professional engineering seal.",
    "",
  );
  return lines.join("\n");
}

/**
 * Attest all evidence packets inside a run directory, verify every SHA-384 pin
 * (and ML-DSA-87 signature when signed), and write attestation-summary.json
 * plus an optional Markdown summary file.
 */
export async function attestRun({ dir, tier, strictSigning = false, privateKeyPem, summaryOut }) {
  insist(typeof dir === "string" && dir.trim().length > 0, "A verification run directory (--dir) is required.");
  insist(ALLOWED_TIERS.has(tier), `Unsupported verification tier: ${String(tier)}. Choose quick, review, or full.`);
  insist(typeof strictSigning === "boolean", "strictSigning must be a boolean.");

  const dirReal = await realpath(resolve(dir));
  const { receipt, digest: runDigest } = await verifyRunReceipt(dirReal, "run.json");

  let replay = null;
  const replayDir = join(dirReal, "replay");
  if (await fileExists(join(replayDir, "run.json"))) {
    const verifiedReplay = await verifyRunReceipt(replayDir, "replay/run.json");
    insist(verifiedReplay.receipt.replayMatches === true, "Replay run receipt reported replayMatches !== true.");
    insist(verifiedReplay.receipt.replayOf === runDigest, "Replay run receipt does not pin the primary run.json SHA-384 digest.");
    replay = { matches: true, digest: verifiedReplay.digest };
  }

  const foundPackets = [];
  for (const relPath of PACKET_CANDIDATES) {
    if (await fileExists(join(dirReal, ...relPath.split("/")))) {
      foundPackets.push(relPath);
    }
  }
  insist(foundPackets.length > 0, "No evidence.json packet found in verification run directory.");

  const runtimeMlDsa87Supported = supportsMlDsa87();
  const hasPrivateKey = typeof privateKeyPem === "string" && privateKeyPem.trim().length > 0;
  const shouldSign = runtimeMlDsa87Supported && hasPrivateKey;

  if (strictSigning && !shouldSign) {
    const reasons = [];
    if (!runtimeMlDsa87Supported) reasons.push("this Node.js runtime does not expose native FIPS 204 ML-DSA-87 (requires OpenSSL 3.5+ with Node ML-DSA support)");
    if (!hasPrivateKey) reasons.push("no ML-DSA-87 private key was provided");
    throw new Error(`strict_signing is enabled, but ML-DSA-87 signing cannot run: ${reasons.join(" and ")}. Refusing to fall back.`);
  }

  let publicKeyPem;
  if (shouldSign) {
    const privateKey = createPrivateKey(privateKeyPem);
    insist(privateKey.asymmetricKeyType === "ml-dsa-87", "Signing key must be an ML-DSA-87 private key.");
    publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  }

  const packets = [];
  for (const relPath of foundPackets) {
    const packetPath = await resolveContainedFile(dirReal, relPath);
    const packetText = await readFile(packetPath, "utf8");
    assertNoForbiddenAlgorithms(relPath, packetText);

    const attestationRelPath = relPath.replace(/\.json$/u, ".attestation.json");
    const attestationPath = resolve(dirReal, ...attestationRelPath.split("/"));

    const envelope = shouldSign
      ? await signPacket(packetPath, privateKeyPem)
      : await pinPacket(packetPath);
    const serialized = JSON.stringify(envelope, null, 2) + "\n";
    assertNoForbiddenAlgorithms(attestationRelPath, serialized);
    await writeFile(attestationPath, serialized, { flag: "wx" });

    const reread = JSON.parse(await readFile(attestationPath, "utf8"));
    const verified = shouldSign
      ? await checkAttestation(packetPath, reread, publicKeyPem)
      : await checkAttestation(packetPath, reread);

    insist(isSha384(verified.packetDigest), `Expected SHA-384 packet digest for ${relPath}.`);
    insist(verified.sourceRevision === receipt.pins.revision,
      `Packet source revision (${verified.sourceRevision}) does not match run.json revision (${receipt.pins.revision}).`);
    if (shouldSign) {
      insist(verified.signed === true && verified.authenticity === "verified-with-provided-key",
        `ML-DSA-87 attestation verification did not complete for ${relPath}.`);
    } else {
      insist(verified.signed === false && verified.authenticity === "digest-only",
        `SHA-384 attestation verification did not complete for ${relPath}.`);
    }

    packets.push({
      packetPath: relPath,
      attestationPath: attestationRelPath,
      packetDigest: verified.packetDigest,
      sourceRevision: verified.sourceRevision,
      artifactCount: verified.artifactCount,
      signed: verified.signed,
      authenticity: verified.authenticity,
      ...(verified.keyDigest ? { keyDigest: verified.keyDigest } : {}),
    });
  }

  const summary = {
    format: SUMMARY_FORMAT,
    tier,
    runTier: receipt.tier,
    sourceRevision: receipt.pins.revision,
    runDigest,
    runtime: {
      node: receipt.pins.tools?.node ?? process.version,
      platform: receipt.pins.tools?.platform ?? process.platform,
      arch: receipt.pins.tools?.arch ?? process.arch,
    },
    strictSigning,
    runtimeMlDsa87Supported,
    replay,
    packets,
  };

  const summaryJson = JSON.stringify(summary, null, 2) + "\n";
  assertNoForbiddenAlgorithms("attestation-summary.json", summaryJson);
  await writeFile(join(dirReal, "attestation-summary.json"), summaryJson, { flag: "wx" });

  const markdown = formatMarkdownSummary(summary);
  assertNoForbiddenAlgorithms("SUMMARY.md", markdown);
  if (summaryOut) {
    await writeFile(resolve(summaryOut), markdown, { flag: "wx" });
  }

  return { summary, markdown };
}

const USAGE = "Usage: node packages/bim-formal/attest-run.mjs --dir <run-dir> --tier <quick|review|full> [--strict-signing <true|false>] [--signing-key-env <ENV_NAME>] [--summary-out <file.md>]";

function parseArgs(args) {
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    insist(["--dir", "--tier", "--strict-signing", "--signing-key-env", "--summary-out"].includes(name) && value && !value.startsWith("--") && !options.has(name),
      `Unknown, repeated, or missing option.\n${USAGE}`);
    options.set(name, value);
  }
  insist(options.has("--dir") && options.has("--tier"), USAGE);
  const strictRaw = options.get("--strict-signing") ?? "false";
  insist(strictRaw === "true" || strictRaw === "false", `--strict-signing must be true or false.\n${USAGE}`);
  const envName = options.get("--signing-key-env");
  if (envName !== undefined) {
    insist(/^[A-Z][A-Z0-9_]*$/u.test(envName), `Invalid environment variable name for --signing-key-env: ${envName}`);
  }
  return {
    dir: options.get("--dir"),
    tier: options.get("--tier"),
    strictSigning: strictRaw === "true",
    privateKeyPem: envName ? process.env[envName] : undefined,
    summaryOut: options.get("--summary-out"),
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const { summary } = await attestRun(opts);
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

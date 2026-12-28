import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkAttestation, pinPacket, signPacket } from "./attest.mjs";

const cli = fileURLToPath(new URL("./attest.mjs", import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const log = "local test result\n";
const asPrivate = (key) => key.export({ type: "pkcs8", format: "pem" });
const asPublic = (key) => key.export({ type: "spki", format: "pem" });

/** ML-DSA-87 needs OpenSSL 3.5+. Older runtimes must refuse to sign instead of skipping. */
function mlDsaKeys() {
  try {
    return generateKeyPairSync("ml-dsa-87");
  } catch {
    return undefined;
  }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "mutiny-evidence-attestation-"));
  const file = join(root, "packet.json");
  const artifact = join(root, "witness.log");
  const extra = [];
  t.after(async () => {
    for (const path of [file, artifact, ...extra]) await rm(path, { force: true });
    await rmdir(root);
  });
  const model = {
    format: "mutinybim-verification/v1", sourceRevision: "a".repeat(40),
    sourceFiles: [{ path: "test-fixture.mts", sha256: hash("fixture") }],
    checks: [{ item: 53, id: "local-test", method: "implementation-tested", outcome: "pass", scope: "one synthetic control",
      assumptions: ["test only"], tool: { name: "Node.js", version: "test version" },
      artifacts: [{ path: "witness.log", sha256: hash(log) }] }],
  };
  await writeFile(artifact, log);
  await writeFile(file, JSON.stringify(model) + "\n");
  return { root, file, artifact, model, extra };
}

test("an unsigned attestation pins the exact packet bytes by SHA-384", async (t) => {
  const f = await fixture(t);
  const pinned = await pinPacket(f.file);
  assert.match(pinned.packetDigest, /^sha384:[0-9a-f]{96}$/);
  assert.equal(pinned.signature, null);
  for (const signature of [undefined, false, {}, "unreadable"]) {
    await assert.rejects(checkAttestation(f.file, { ...pinned, signature }), /Malformed attestation signature/);
  }
  assert.deepEqual(await checkAttestation(f.file, pinned), {
    sourceRevision: f.model.sourceRevision, packetDigest: pinned.packetDigest, artifactCount: 1, signed: false, authenticity: "digest-only",
  });
  await assert.rejects(checkAttestation(f.file, { ...pinned, packetDigest: "sha256:" + hash("x") }), /malformed attestation/);
  await assert.rejects(checkAttestation(f.file, { ...pinned, sourceRevision: "b".repeat(40) }), /revision did not match/);
});

test("a changed revision, checker, input or outcome no longer matches the pinned digest", async (t) => {
  const f = await fixture(t);
  const pinned = await pinPacket(f.file);
  for (const edit of [
    (packet) => { packet.sourceRevision = "b".repeat(40); },
    (packet) => { packet.checks[0].tool.version = "different checker"; },
    (packet) => { packet.sourceFiles[0].sha256 = hash("different input"); },
    (packet) => { packet.checks[0].outcome = "fail"; },
  ]) {
    const changed = structuredClone(f.model);
    edit(changed);
    await writeFile(f.file, JSON.stringify(changed) + "\n");
    await assert.rejects(checkAttestation(f.file, pinned), /Packet digest did not match/);
  }
});

test("an attestation cannot vouch for a missing or changed output artifact", async (t) => {
  const f = await fixture(t);
  const pinned = await pinPacket(f.file);
  await writeFile(f.artifact, "replacement\n");
  await assert.rejects(checkAttestation(f.file, pinned), /Artifact digest did not match/);
  await assert.rejects(pinPacket(f.file), /Artifact digest did not match/);
  await rm(f.artifact);
  await assert.rejects(checkAttestation(f.file, pinned), /ENOENT/);
});

test("the tool refuses out-of-directory artifacts and ambiguous tool records", async (t) => {
  const f = await fixture(t);
  f.model.checks[0].artifacts[0].path = "../witness.log";
  await writeFile(f.file, JSON.stringify(f.model));
  await assert.rejects(pinPacket(f.file), /Invalid artifact path/);
  f.model.checks[0].artifacts[0].path = "witness.log";
  f.model.checks[0].tool.version = "";
  await writeFile(f.file, JSON.stringify(f.model));
  await assert.rejects(pinPacket(f.file), /must record its tool and version/);
});

test("signing accepts only ML-DSA-87 and verifies with a separately trusted key", async (t) => {
  const f = await fixture(t);
  const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" });
  const keys = mlDsaKeys();
  if (!keys) {
    // This runtime's OpenSSL has no ML-DSA. Signing must refuse, not fall back.
    await assert.rejects(signPacket(f.file, asPrivate(p384.privateKey)), /ML-DSA-87 key is required/);
    return;
  }
  const signed = await signPacket(f.file, asPrivate(keys.privateKey));
  await assert.rejects(checkAttestation(f.file, { ...signed, signature: { ...signed.signature, signature: "bad" } }), /signature encoding/);
  await assert.rejects(checkAttestation(f.file, { ...signed, signature: { ...signed.signature, payloadDigest: signed.packetDigest } }), /signature metadata/);
  assert.equal(signed.signature.alg, "ml-dsa-87");
  assert.match(signed.signature.keyId, /^sha384:[0-9a-f]{96}$/);
  assert.deepEqual(await checkAttestation(f.file, signed, asPublic(keys.publicKey)), {
    sourceRevision: f.model.sourceRevision, packetDigest: signed.packetDigest, artifactCount: 1,
    signed: true, keyDigest: signed.signature.keyId, authenticity: "verified-with-provided-key",
  });
  assert.equal((await checkAttestation(f.file, signed)).authenticity, "digest-only");
  await assert.rejects(checkAttestation(f.file, signed, asPublic(generateKeyPairSync("ml-dsa-87").publicKey)), /trusted key/);
  await assert.rejects(checkAttestation(f.file, await pinPacket(f.file), asPublic(keys.publicKey)), /not signed/);
  await assert.rejects(signPacket(f.file, asPrivate(p384.privateKey)), /ML-DSA-87 key is required/);
  await assert.rejects(checkAttestation(f.file, signed, asPublic(p384.publicKey)), /ML-DSA-87 key is required/);
  await assert.rejects(checkAttestation(f.file, { ...signed, signature: { ...signed.signature, alg: "other" } }, asPublic(keys.publicKey)),
    /Unsupported signature algorithm/);
  const flipped = Buffer.from(signed.signature.signature, "base64url");
  flipped[0] ^= 1;
  await assert.rejects(checkAttestation(f.file, { ...signed, signature: { ...signed.signature, signature: flipped.toString("base64url") } },
    asPublic(keys.publicKey)), /signature did not match/);
});

test("the CLI pins once, checks the pin and will not overwrite an attestation", async (t) => {
  const f = await fixture(t);
  const out = join(f.root, "packet.attestation.json");
  f.extra.push(out);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", windowsHide: true });
  assert.equal(run("pin", f.file, out).status, 0);
  const first = await readFile(out, "utf8");
  assert.equal(run("pin", f.file, out).status, 1);
  assert.equal(await readFile(out, "utf8"), first);
  const checked = run("check", f.file, out);
  assert.equal(checked.status, 0);
  assert.equal(JSON.parse(checked.stdout).authenticity, "digest-only");
  assert.equal(run("verify", f.file, out).status, 1);
});

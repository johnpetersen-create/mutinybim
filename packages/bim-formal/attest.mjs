/**
 * Attestations pin an evidence packet's exact bytes. They do not vouch for its claims.
 *
 * Every attestation pins the packet by SHA-384. Signing is optional and uses only
 * FIPS 204 ML-DSA-87 (see docs/CRYPTOGRAPHY.md). It needs a Node.js runtime built
 * with OpenSSL 3.5 or later. No other signature algorithm is accepted.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isSha384, readSignatureEnvelope, writeSignatureEnvelope } from "./evidence-format.mjs";
import { safeRelativePath } from "./claim-registry.mjs";

const format = "mutinybim-verification-attestation/v2";
const algorithm = "ml-dsa-87";
const signatureBytes = 4627;
const domain = Buffer.from(format + "\0", "utf8");
const sha384 = (bytes) => "sha384:" + createHash("sha384").update(bytes).digest("hex");
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const text = (value) => typeof value === "string" && value.trim().length > 0;
const isSha256 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const provider = "formal.local-key";
const revision = (value) => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

function require(ok, message) {
  if (!ok) throw new Error(message);
}

function loadKey(load, pem) {
  let key;
  try {
    key = load(pem);
  } catch (error) {
    throw new Error("Could not read the key. Signing needs an ML-DSA-87 key and a Node.js runtime with OpenSSL 3.5 or later (" + error.message + ").");
  }
  require(key.asymmetricKeyType === algorithm, "An ML-DSA-87 key is required.");
  return key;
}

const keyDigest = (publicKey) => sha384(publicKey.export({ type: "spki", format: "der" }));
const signedBytes = (packet) => Buffer.concat([domain, packet]);

/** Check the packet shape and recheck each artifact's recorded SHA-256 against the files beside it. */
async function checkPacket(file, bytes) {
  const packet = JSON.parse(bytes.toString("utf8"));
  require(packet?.format === "mutinybim-verification/v1" && revision(packet.sourceRevision), "Expected a versioned verification packet with a full source revision.");
  require(Array.isArray(packet.checks) && packet.checks.length > 0, "The packet records no checks.");
  const expectedFiles = new Map();
  const checkIds = new Set();
  for (const check of packet.checks) {
    require(Number.isSafeInteger(check?.item) && check.item > 0 && text(check.id), "A check has no stable identity.");
    const identity = `${check.item}:${check.id}`;
    require(!checkIds.has(identity), "A check identity is repeated.");
    checkIds.add(identity);
    require(text(check.tool?.name) && text(check.tool?.version), "Every check must record its tool and version.");
    require(Array.isArray(check.artifacts) && check.artifacts.length > 0, "Every check must record hashed artifacts.");
    const withinCheck = new Set();
    for (const artifact of check.artifacts) {
      require(safeRelativePath(artifact?.path) && isSha256(artifact?.sha256), "Invalid artifact path or digest.");
      require(!withinCheck.has(artifact.path), "An artifact path is repeated within a check.");
      withinCheck.add(artifact.path);
      const previous = expectedFiles.get(artifact.path);
      require(!previous || previous === artifact.sha256, "Checks disagree on an artifact digest.");
      expectedFiles.set(artifact.path, artifact.sha256);
    }
  }
  const directory = await realpath(dirname(resolve(file)));
  for (const [name, expected] of expectedFiles) {
    const target = await realpath(resolve(directory, ...name.split("/")));
    const rel = relative(directory, target);
    require(rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel), "An artifact escapes its packet directory.");
    require(sha256Hex(await readFile(target)) === expected, "Artifact digest did not match: " + name);
  }
  return { sourceRevision: packet.sourceRevision, packetDigest: sha384(bytes), artifactCount: expectedFiles.size };
}

/** An unsigned attestation: the packet's SHA-384 and revision, after its artifacts are rechecked. */
export async function pinPacket(file) {
  const checked = await checkPacket(file, await readFile(file));
  return { format, packetDigest: checked.packetDigest, sourceRevision: checked.sourceRevision, signature: null };
}

/** A detached ML-DSA-87 signature over the exact packet bytes. */
export async function signPacket(file, privatePem) {
  const secret = loadKey(createPrivateKey, privatePem);
  const bytes = await readFile(file);
  const checked = await checkPacket(file, bytes);
  const keyId = keyDigest(createPublicKey(secret));
  const payload = signedBytes(bytes);
  const signature = writeSignatureEnvelope({
    v: 1, provider, alg: algorithm, keyId,
    // The local key identifies its holder here. It carries no account or licence claim.
    signer: { kind: "person", provider, subject: keyId },
    payloadDigest: sha384(payload),
    signature: sign(null, payload, secret).toString("base64url"),
  });
  return { format, packetDigest: checked.packetDigest, sourceRevision: checked.sourceRevision, signature };
}

/**
 * Check an attestation against the packet. Without a trusted public key this checks the digest only.
 * Trust comes only from a key the reviewer supplies, never from the attestation itself.
 */
export async function checkAttestation(file, envelope, publicPem) {
  require(envelope?.format === format && isSha384(envelope.packetDigest) && revision(envelope.sourceRevision), "Unsupported or malformed attestation.");
  const bytes = await readFile(file);
  require(sha384(bytes) === envelope.packetDigest, "Packet digest did not match.");
  const checked = await checkPacket(file, bytes);
  require(checked.sourceRevision === envelope.sourceRevision, "Packet revision did not match the attestation.");
  if (envelope.signature === null) {
    require(publicPem === undefined, "The attestation is not signed.");
    return { ...checked, signed: false, authenticity: "digest-only" };
  }
  const parsed = readSignatureEnvelope(envelope.signature);
  require(parsed.ok, "Malformed attestation signature.");
  const sig = parsed.value;
  require(sig.alg === algorithm, "Unsupported signature algorithm.");
  require(sig.v === 1 && sig.provider === provider && isSha384(sig.keyId) &&
    sig.signer.kind === "person" && sig.signer.provider === provider && sig.signer.subject === sig.keyId &&
    sig.payloadDigest === sha384(signedBytes(bytes)), "Malformed attestation signature metadata.");
  const raw = Buffer.from(sig.signature, "base64url");
  require(raw.length === signatureBytes && raw.toString("base64url") === sig.signature, "Malformed attestation signature encoding.");
  if (publicPem === undefined) return { ...checked, signed: true, authenticity: "digest-only" };
  const key = loadKey(createPublicKey, publicPem);
  require(sig.keyId === keyDigest(key), "Attestation does not use the reviewer's trusted key.");
  require(verify(null, signedBytes(bytes), key, raw), "Packet signature did not match.");
  return { ...checked, signed: true, keyDigest: sig.keyId, authenticity: "verified-with-provided-key" };
}

const usage = "Usage: node packages/bim-formal/attest.mjs pin <packet.json> <attestation.json>\n" +
  "       node packages/bim-formal/attest.mjs sign <packet.json> <ml-dsa-87-private.pem> <attestation.json>\n" +
  "       node packages/bim-formal/attest.mjs check <packet.json> <attestation.json> [trusted-ml-dsa-87-public.pem]";

async function main(args) {
  const [action, file, ...rest] = args;
  const write = (path, envelope) => writeFile(path, JSON.stringify(envelope, null, 2) + "\n", { flag: "wx" });
  if (action === "pin" && rest.length === 1) {
    await write(rest[0], await pinPacket(file));
  } else if (action === "sign" && rest.length === 2) {
    await write(rest[1], await signPacket(file, await readFile(rest[0])));
  } else if (action === "check" && (rest.length === 1 || rest.length === 2)) {
    const envelope = JSON.parse(await readFile(rest[0], "utf8"));
    const key = rest[1] === undefined ? undefined : await readFile(rest[1]);
    console.log(JSON.stringify(await checkAttestation(file, envelope, key), null, 2));
  } else {
    throw new Error(usage);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

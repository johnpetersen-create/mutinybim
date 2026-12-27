/**
 * @jest-environment node
 *
 * Packages under the post-quantum policy (docs/CRYPTOGRAPHY.md): sha512 or
 * sha384 content hashes, ML-DSA-87 signatures through the envelope, and
 * signatures with an algorithm neither CNSA 2.0 nor 1.0 approves refused
 * for new packages (by the verifier, when signing, and when publishing).
 */
import { generateKeyPairSync } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { IdentityProviderRegistry, base64UrlEncode, createMlDsa87Provider, generateMlDsa87Key, payloadDigest, signWithMlDsa87, type AuthorRef, type IdentityProviderDef, type SignatureEnvelope } from "@permitzip/bim-kernel";
import {
  PackageFormatError,
  RegistryError,
  assemblePackage,
  packPackageTgz,
  packageSigningPayload,
  publishToRegistry,
  readManifestJson,
  verifyPackage,
  withPackageSignature,
  type PackageCodec,
  type PackageFiles,
  type RegistryStore,
} from "../index";

// ML-DSA-87 is native from Node 24.7 (OpenSSL 3.5). On an older runtime these cases skip; the rest still run.
const HAS_ML_DSA_87 = (() => {
  try {
    generateKeyPairSync("ml-dsa-87" as Parameters<typeof generateKeyPairSync>[0]);
    return true;
  } catch {
    return false;
  }
})();
const withMlDsa = HAS_ML_DSA_87 ? it : it.skip;

const enc = (s: string) => new TextEncoder().encode(s);
const CODEC: PackageCodec = { gzip: async (b) => new Uint8Array(gzipSync(b)), gunzip: async (b) => new Uint8Array(gunzipSync(b)) };
const AUTHOR: AuthorRef = { provider: "pack-key", subject: "acme-author", kind: "person", displayName: "A. Author" };

function draft(hash?: "sha256" | "sha384" | "sha512"): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>([
    ["addons/acme.json", enc('{"format":"mutinybim-addon","formatVersion":1,"tier":"data","manifest":{"id":"acme","name":"Acme","version":"1.0.0","kernel":"^1.9.0"},"contributions":[]}\n')],
    ["LICENSE", enc("Apache License 2.0 (text elided in the test)\n")],
  ]);
  return assemblePackage(
    {
      format: "mutinybim-package",
      formatVersion: 1,
      name: "@acme/doors",
      version: "1.0.0",
      license: "Apache-2.0",
      authors: [AUTHOR],
      requires: { kernelContract: "^1.9.0" },
      contents: [{ type: "addon", id: "acme", path: "addons/acme.json" }],
      rightsDeclaration: { basis: "own_work", statement: "Our own rows.", declaredBy: AUTHOR, declaredAt: "2026-12-23T12:00:00Z" },
    },
    files,
    hash ? { hash } : {},
  );
}

const payloadOf = (files: PackageFiles) => {
  const m = readManifestJson(files);
  if (!m.ok) throw new Error(m.reason);
  return packageSigningPayload(m.json);
};

async function mlDsaSigned(files: PackageFiles) {
  const key = await generateMlDsa87Key();
  const env = await signWithMlDsa87({ payload: payloadOf(files), privateKey: key.privateKey, publicKey: key.publicKey, signer: AUTHOR });
  const identity = new IdentityProviderRegistry([createMlDsa87Provider([{ subject: AUTHOR.subject, keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) }])]);
  return { signed: withPackageSignature(files, env), identity };
}

/** A provider that says yes to everything in one algorithm: stands in for a classical one, to show the policy refuses it before asking. */
function permissive(alg: string): IdentityProviderDef {
  return { id: "pack-key", label: "Permissive", version: "1.0.0", algorithms: [alg], resolveAuthor: async () => null, verify: async () => ({ status: "valid", signer: AUTHOR }) };
}

function classicalSignature(files: PackageFiles, alg: string): Map<string, Uint8Array> {
  const env = { v: 1, alg, provider: "pack-key", keyId: "classical-key", signer: AUTHOR, payloadDigest: payloadDigest(payloadOf(files)), signature: "AAAA" };
  return new Map(files).set("signatures/1.json", enc(JSON.stringify(env)));
}

function memoryStore(): RegistryStore {
  const files = new Map<string, Uint8Array>();
  return {
    getText: async (p) => (files.has(p) ? new TextDecoder().decode(files.get(p)) : null),
    getBytes: async (p) => files.get(p) ?? null,
    put: async (p, b) => void files.set(p, b),
  };
}

describe("post-quantum package signing", () => {
  it.each(["sha512", "sha384"] as const)("writes %s content hashes when asked; sha256 stays the default", (alg) => {
    const m = readManifestJson(draft(alg));
    if (!m.ok) throw new Error(m.reason);
    expect((m.json as { contents: { hash: string }[] }).contents[0]?.hash).toMatch(new RegExp(`^${alg}:[0-9a-f]{${alg === "sha512" ? 128 : 96}}$`));
    const plain = readManifestJson(draft());
    expect(plain.ok && (plain.json as { contents: { hash: string }[] }).contents[0]?.hash).toMatch(/^sha256:/);
  });

  withMlDsa("verifies an ML-DSA-87 signed sha512 package with native and portable hashing; a changed byte fails both", async () => {
    const { signed, identity } = await mlDsaSigned(draft("sha512"));
    for (const subtle of [undefined, null] as const) {
      const v = await verifyPackage(signed, { identity, ...(subtle === null ? { subtle } : {}) });
      expect(v.problems).toEqual([]);
      expect(v.ok).toBe(true);
      expect(v.work.hasher).toBe(subtle === null ? "portable" : "native");
      expect(v.signers.map((s) => s.subject)).toEqual(["acme-author"]);
    }
    const tampered = new Map(signed).set("addons/acme.json", enc('{"changed":true}\n'));
    for (const subtle of [undefined, null] as const) {
      const v = await verifyPackage(tampered, { identity, ...(subtle === null ? { subtle } : {}) });
      expect(v.checks.hashes.problems.join(" ")).toMatch(/has changed since the package was made/);
    }
  });

  it("refuses a content hash in an algorithm this reader doesn't accept", async () => {
    const files = draft();
    const m = readManifestJson(files);
    if (!m.ok) throw new Error(m.reason);
    const json = m.json as { contents: { hash: string }[] };
    json.contents[0]!.hash = `sha1:${"a".repeat(40)}`;
    const v = await verifyPackage(new Map(files).set("mutinybim.json", enc(JSON.stringify(json))), { identity: new IdentityProviderRegistry() });
    expect(v.ok).toBe(false);
    expect(v.checks.manifest.problems.join(" ")).toMatch(/sha512:, sha384: or sha256:/);
  });

  it.each(["ed25519", "webauthn-es256", "rsa-2048"])("refuses a %s signature on a package unless the host keeps reading older packages", async (alg) => {
    const files = classicalSignature(draft("sha512"), alg);
    const identity = new IdentityProviderRegistry([permissive(alg)]);
    const strict = await verifyPackage(files, { identity });
    expect(strict.ok).toBe(false);
    expect(strict.checks.signature.problems.join(" ")).toMatch(new RegExp(`"${alg}" signatures aren't accepted on packages.*ml-dsa-87`));
    const legacy = await verifyPackage(files, { identity, acceptForbiddenSignatureAlgorithms: true });
    expect(legacy.checks.signature.status).toBe("pass");
    expect(legacy.checks.signature.notes.join(" ")).toMatch(/new packages can't use/);
  });

  it("won't add a forbidden-algorithm signature, and won't publish a package that carries one", async () => {
    const files = draft("sha512");
    const env: SignatureEnvelope = { v: 1, alg: "ed25519", provider: "pack-key", keyId: "classical-key", signer: AUTHOR, payloadDigest: payloadDigest(payloadOf(files)), signature: "AAAA" };
    expect(() => withPackageSignature(files, env)).toThrow(PackageFormatError);
    const tgz = await packPackageTgz(classicalSignature(files, "ed25519"), CODEC);
    await expect(publishToRegistry(memoryStore(), tgz, { now: () => "2026-12-23T12:00:00Z", registryName: "Test", codec: CODEC })).rejects.toThrow(RegistryError);
    await expect(publishToRegistry(memoryStore(), tgz, { now: () => "2026-12-23T12:00:00Z", registryName: "Test", codec: CODEC })).rejects.toThrow(/aren't accepted on packages/);
  });

  withMlDsa("publishes an ML-DSA-87 signed package", async () => {
    const { signed } = await mlDsaSigned(draft("sha512"));
    await expect(publishToRegistry(memoryStore(), await packPackageTgz(signed, CODEC), { now: () => "2026-12-23T12:00:00Z", registryName: "Test", codec: CODEC })).resolves.toMatchObject({ status: "published", signatures: 1 });
  });
});

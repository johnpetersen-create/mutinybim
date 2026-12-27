/** @jest-environment node */
import { generateKeyPairSync } from "node:crypto";
import {
  FORBIDDEN_SIGNATURE_ALGORITHMS,
  IdentityProviderRegistry,
  ML_DSA_87_ALG,
  base64UrlEncode,
  createMlDsa87Provider,
  generateMlDsa87Key,
  isForbiddenSignatureAlgorithm,
  mlDsa87KeyId,
  readSignatureEnvelope,
  signWithMlDsa87,
  writeSignatureEnvelope,
  type AuthorRef,
} from "@permitzip/bim-kernel";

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

const person: AuthorRef = { provider: "pack-key", subject: "author-1", kind: "person", displayName: "A. Author" };
const payload = new TextEncoder().encode('{"name":"@acme/doors","version":"1.0.0"}');

async function keyFor(subject = person.subject) {
  const key = await generateMlDsa87Key();
  return { ...key, trusted: { subject, displayName: "A. Author", keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) } };
}

describe("ML-DSA-87 signature envelopes", () => {
  withMlDsa("signs a payload that a provider trusting the key verifies, through the wire format", async () => {
    const key = await keyFor();
    const env = await signWithMlDsa87({ payload, privateKey: key.privateKey, publicKey: key.publicKey, signer: person, signedAt: "2026-12-23T12:00:00Z" });
    expect(env).toMatchObject({ v: 1, alg: ML_DSA_87_ALG, provider: "pack-key", keyId: mlDsa87KeyId(key.publicKey), signer: { subject: "author-1", keyId: key.keyId } });
    expect(key.keyId).toMatch(/^sha512:[0-9a-f]{128}$/);
    const read = readSignatureEnvelope(writeSignatureEnvelope(env));
    if (!read.ok) throw new Error(read.reason);
    const registry = new IdentityProviderRegistry([createMlDsa87Provider([key.trusted])]);
    await expect(registry.verifyEnvelope(read.value, payload)).resolves.toMatchObject({ status: "valid", signer: { subject: "author-1", provider: "pack-key" } });
  });

  withMlDsa("fails a changed byte, a different signature and an untrusted key", async () => {
    const key = await keyFor();
    const other = await keyFor();
    const env = await signWithMlDsa87({ payload, privateKey: key.privateKey, publicKey: key.publicKey, signer: person });
    const registry = new IdentityProviderRegistry([createMlDsa87Provider([key.trusted])]);
    const changed = payload.slice();
    changed[3] = changed[3]! ^ 1;
    await expect(registry.verifyEnvelope(env, changed)).resolves.toMatchObject({ status: "invalid", reason: expect.stringMatching(/changed since it was signed/) });
    // Same digest, signature bytes from another key: the provider's own check catches it.
    const forged = await signWithMlDsa87({ payload, privateKey: other.privateKey, publicKey: other.publicKey, signer: person });
    await expect(registry.verifyEnvelope({ ...env, signature: forged.signature }, payload)).resolves.toMatchObject({ status: "invalid", reason: expect.stringMatching(/doesn't match the key/) });
    await expect(registry.verifyEnvelope(forged, payload)).resolves.toMatchObject({ status: "invalid", reason: expect.stringMatching(/isn't one this app trusts/) });
  });

  withMlDsa("binds a key to one subject: someone else's name on it is invalid", async () => {
    const key = await keyFor("someone-else");
    const env = await signWithMlDsa87({ payload, privateKey: key.privateKey, publicKey: key.publicKey, signer: person });
    const registry = new IdentityProviderRegistry([createMlDsa87Provider([key.trusted])]);
    await expect(registry.verifyEnvelope(env, payload)).resolves.toMatchObject({ status: "invalid", reason: expect.stringMatching(/someone-else|A\. Author's, not/) });
  });

  withMlDsa("refuses an agent signer, mismatched key halves and a public key that doesn't match its id", async () => {
    const key = await keyFor();
    const other = await keyFor();
    const agent: AuthorRef = { provider: "pack-key", subject: "agent:1", kind: "agent", onBehalfOf: person };
    await expect(signWithMlDsa87({ payload, privateKey: key.privateKey, publicKey: key.publicKey, signer: agent })).rejects.toThrow(/Only people sign/);
    await expect(signWithMlDsa87({ payload, privateKey: key.privateKey, publicKey: other.publicKey, signer: person })).rejects.toThrow(/aren't a pair/);
    expect(() => createMlDsa87Provider([{ ...key.trusted, keyId: other.keyId }])).toThrow(/doesn't match its key id/);
  });

  withMlDsa("reads unverifiable, never valid, where the runtime has no ML-DSA-87", async () => {
    const key = await keyFor();
    const env = await signWithMlDsa87({ payload, privateKey: key.privateKey, publicKey: key.publicKey, signer: person });
    const noMlDsa = { importKey: async () => { throw new Error("Unrecognized algorithm name"); } } as unknown as SubtleCrypto;
    const registry = new IdentityProviderRegistry([createMlDsa87Provider([key.trusted], { subtle: noMlDsa })]);
    await expect(registry.verifyEnvelope(env, payload)).resolves.toMatchObject({ status: "unverifiable" });
    await expect(generateMlDsa87Key({ generateKey: async () => { throw new Error("nope"); } } as unknown as SubtleCrypto)).rejects.toThrow(/can't make ML-DSA-87 keys/);
  });

  it("names the algorithms neither CNSA 2.0 nor 1.0 approves, and not ML-DSA-87", () => {
    for (const alg of ["ed25519", "EdDSA", "es256", "webauthn-es256", "P-256", "rsa-2048", "secp256k1"]) expect(isForbiddenSignatureAlgorithm(alg)).toBe(true);
    for (const alg of [ML_DSA_87_ALG, "ml-dsa-65", "slh-dsa-shake-256f", "es384", "test-sha256"]) expect(isForbiddenSignatureAlgorithm(alg)).toBe(false);
    expect(Object.isFrozen(FORBIDDEN_SIGNATURE_ALGORITHMS)).toBe(true);
  });
});

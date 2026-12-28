// SPDX-License-Identifier: Apache-2.0
import { payloadDigest } from "./canonical";
import { contentDigestOfSync } from "./content-digest";
import { PROVIDER_ID } from "./author";
import type { AuthorRef, IdentityProviderDef, SignatureEnvelope, VerifyOutcome } from "./types";
import { base64UrlDecode, base64UrlEncode } from "./webauthn";

/**
 * ML-DSA-87 (NIST FIPS 204) signatures in a `SignatureEnvelope`, through the
 * host's Web Crypto (`"ML-DSA-87"`). Node 24.7 and later have it; a runtime
 * without it can't sign, and its checks read "unverifiable", never "valid".
 *
 * Keys are a person's own: the private key never leaves their machine, and
 * agents can't sign. A verifier trusts a list of public keys, each bound to
 * one subject. Who holds which key (a verified publisher identity) is the
 * host's identity registry's job, not this file's.
 */

export const ML_DSA_87_ALG = "ml-dsa-87";

/** Web Crypto's name for the algorithm. */
const WEB_CRYPTO_NAME = "ML-DSA-87";

/**
 * Signature algorithms that neither CNSA 2.0 nor CNSA 1.0 approves
 * (`docs/CRYPTOGRAPHY.md`). New signatures with one of them are refused
 * wherever this list is checked. Compared without case.
 */
export const FORBIDDEN_SIGNATURE_ALGORITHMS: readonly string[] = Object.freeze([
  "ed25519",
  "eddsa",
  "es256",
  "webauthn-es256",
  "p-256",
  "ecdsa-p256",
  "secp256k1",
  "es256k",
  "dsa",
  "rsa-2048",
]);

/** Whether `alg` is one of `FORBIDDEN_SIGNATURE_ALGORITHMS`. */
export function isForbiddenSignatureAlgorithm(alg: string): boolean {
  return FORBIDDEN_SIGNATURE_ALGORITHMS.includes(alg.trim().toLowerCase());
}

/** One trusted public key: whose it is, and its SPKI bytes as base64url. */
export interface MlDsa87PublicKey {
  readonly subject: string;
  readonly displayName?: string;
  /** `mlDsa87KeyId` of the key. Checked against the key itself. */
  readonly keyId: string;
  /** SubjectPublicKeyInfo (DER), base64url. */
  readonly publicKey: string;
}

type Subtle = Pick<SubtleCrypto, "importKey" | "sign" | "verify" | "generateKey" | "exportKey">;

function hostSubtle(subtle: Subtle | null | undefined): Subtle | null {
  return subtle === undefined ? (globalThis.crypto?.subtle ?? null) : subtle;
}

const copy = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;

/** A key's id: `sha512:` of its SPKI bytes. The same key gets the same id everywhere. */
export function mlDsa87KeyId(spki: Uint8Array): string {
  return contentDigestOfSync(spki, "sha512");
}

/** A new ML-DSA-87 key pair: SPKI and PKCS #8 bytes. Throws, in words, when the runtime has no ML-DSA-87. */
export async function generateMlDsa87Key(subtle?: Subtle | null): Promise<{ readonly publicKey: Uint8Array; readonly privateKey: Uint8Array; readonly keyId: string }> {
  const s = hostSubtle(subtle);
  if (!s) throw new Error("This runtime has no Web Crypto, so it can't make an ML-DSA-87 key.");
  let pair: CryptoKeyPair;
  try {
    pair = (await s.generateKey({ name: WEB_CRYPTO_NAME }, true, ["sign", "verify"])) as CryptoKeyPair;
  } catch (err) {
    throw new Error(`This runtime can't make ML-DSA-87 keys (Node 24.7 or later can): ${err instanceof Error ? err.message : String(err)}`);
  }
  const publicKey = new Uint8Array(await s.exportKey("spki", pair.publicKey));
  const privateKey = new Uint8Array(await s.exportKey("pkcs8", pair.privateKey));
  return { publicKey, privateKey, keyId: mlDsa87KeyId(publicKey) };
}

export interface MlDsa87SignInput {
  /** The canonical bytes to sign (a package's signing payload). */
  readonly payload: Uint8Array;
  /** The signer's PKCS #8 private key bytes. */
  readonly privateKey: Uint8Array;
  /** The signer's SPKI public key bytes: its id goes in the envelope, and the signature is checked against it before it is returned. */
  readonly publicKey: Uint8Array;
  /** The person signing. Only people sign. */
  readonly signer: AuthorRef;
  readonly signedAt?: string;
}

/** An ML-DSA-87 envelope by `signer` over `payload`. The provider is the signer's. Refuses an agent or a key that doesn't match. */
export async function signWithMlDsa87(input: MlDsa87SignInput, subtle?: Subtle | null): Promise<SignatureEnvelope> {
  if (input.signer.kind !== "person") throw new Error("Only people sign. An agent can't sign with a person's key.");
  const s = hostSubtle(subtle);
  if (!s) throw new Error("This runtime has no Web Crypto, so it can't sign with ML-DSA-87.");
  let signature: Uint8Array;
  try {
    const key = await s.importKey("pkcs8", copy(input.privateKey), { name: WEB_CRYPTO_NAME }, false, ["sign"]);
    signature = new Uint8Array(await s.sign({ name: WEB_CRYPTO_NAME }, key, copy(input.payload)));
  } catch (err) {
    throw new Error(`This key couldn't sign with ML-DSA-87 (is it an ML-DSA-87 private key?): ${err instanceof Error ? err.message : String(err)}`);
  }
  const pub = await s.importKey("spki", copy(input.publicKey), { name: WEB_CRYPTO_NAME }, false, ["verify"]);
  if (!(await s.verify({ name: WEB_CRYPTO_NAME }, pub, copy(signature), copy(input.payload)))) throw new Error("The private key and the public key aren't a pair.");
  const keyId = mlDsa87KeyId(input.publicKey);
  return {
    v: 1,
    alg: ML_DSA_87_ALG,
    provider: input.signer.provider,
    keyId,
    signer: { ...input.signer, keyId },
    payloadDigest: payloadDigest(input.payload),
    signature: base64UrlEncode(signature),
    ...(input.signedAt ? { signedAt: input.signedAt } : {}),
  };
}

export interface MlDsa87ProviderOptions {
  /** The provider id authors and envelopes carry. Default `pack-key`. */
  readonly id?: string;
  readonly label?: string;
  /** Web Crypto with ML-DSA-87. Absent: the host's. */
  readonly subtle?: Subtle | null;
}

/** The provider id `mutiny pack` writes into authors and envelopes. */
export const PACK_KEY_PROVIDER_ID = "pack-key";

/**
 * An identity provider that checks ML-DSA-87 envelopes against public keys
 * the host trusts. A key not in the list, a key whose id doesn't match its
 * bytes, or a signer who isn't the key's subject reads "invalid"; a runtime
 * without ML-DSA-87 reads "unverifiable".
 */
export function createMlDsa87Provider(keys: readonly MlDsa87PublicKey[], options: MlDsa87ProviderOptions = {}): IdentityProviderDef {
  const id = options.id ?? PACK_KEY_PROVIDER_ID;
  if (!PROVIDER_ID.test(id)) throw new Error(`"${id}" isn't a provider id.`);
  const label = options.label ?? "Trusted ML-DSA-87 keys";
  const byKey = new Map<string, MlDsa87PublicKey & { readonly spki: Uint8Array }>();
  for (const k of keys) {
    const spki = base64UrlDecode(k.publicKey);
    if (!spki || spki.length === 0) throw new Error(`The public key for ${k.subject} isn't base64url.`);
    if (mlDsa87KeyId(spki) !== k.keyId) throw new Error(`The public key for ${k.subject} doesn't match its key id.`);
    byKey.set(k.keyId, { ...k, spki });
  }
  const ref = (k: MlDsa87PublicKey): AuthorRef => ({ provider: id, subject: k.subject, kind: "person", keyId: k.keyId, ...(k.displayName ? { displayName: k.displayName } : {}) });
  return {
    id,
    label,
    version: "1.0.0",
    algorithms: [ML_DSA_87_ALG],
    resolveAuthor: async (subject) => {
      const k = [...byKey.values()].find((key) => key.subject === subject);
      return k ? { author: ref(k), licences: [] } : null;
    },
    verify: async (env: SignatureEnvelope, payload: Uint8Array): Promise<VerifyOutcome> => {
      const k = byKey.get(env.keyId);
      if (!k) return { status: "invalid", reason: `This key (${env.keyId.slice(0, 19)}…) isn't one this app trusts.` };
      if (k.subject !== env.signer.subject) return { status: "invalid", reason: `This key is ${k.displayName ?? k.subject}'s, not ${env.signer.displayName ?? env.signer.subject}'s.` };
      const signature = base64UrlDecode(env.signature);
      if (!signature) return { status: "invalid", reason: "The signature value isn't base64url." };
      const s = hostSubtle(options.subtle);
      if (!s) return { status: "unverifiable", reason: "This runtime has no Web Crypto, so it can't check ML-DSA-87 signatures." };
      let ok: boolean;
      try {
        const key = await s.importKey("spki", copy(k.spki), { name: WEB_CRYPTO_NAME }, false, ["verify"]);
        ok = await s.verify({ name: WEB_CRYPTO_NAME }, key, copy(signature), copy(payload));
      } catch (err) {
        return { status: "unverifiable", reason: `This runtime can't check ML-DSA-87 signatures: ${err instanceof Error ? err.message : String(err)}` };
      }
      return ok ? { status: "valid", signer: ref(k) } : { status: "invalid", reason: "The signature doesn't match the key and the signed bytes." };
    },
  };
}

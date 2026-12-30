// SPDX-License-Identifier: Apache-2.0
import { payloadDigest } from "./canonical";
import { contentDigestOfSync } from "./content-digest";
import { PROVIDER_ID } from "./author";
import type { AuthorRef, IdentityProviderDef, SignatureEnvelope, VerifyOutcome } from "./types";
import { base64UrlDecode, base64UrlEncode } from "./webauthn";

/**
 * CNSA 1.0 interim fallback (`ES384` / `P-384` with `SHA-384`), through Web
 * Crypto (`{ name: "ECDSA", namedCurve: "P-384" }`).
 *
 * Per `docs/CRYPTOGRAPHY.md`, `es384` is ONLY permitted where pure PQC
 * (`ml-dsa-87`) is not yet available in the browser or hardware token, and
 * MUST be paired with a server-side `ml-dsa-87` counter-signature on issued
 * record sets. Standalone `es384` is never accepted for record sets.
 *
 * Forbidden curves and algorithms (`P-256` / `ES256`, `Ed25519`, `RSA-2048`)
 * are never used here.
 */

export const INTERIM_ES384_ALG = "es384";
export const INTERIM_P384_PROVIDER_ID = "record-interim";

const WEB_CRYPTO_KEY_ALG = { name: "ECDSA", namedCurve: "P-384" } as const;
const WEB_CRYPTO_SIGN_ALG = { name: "ECDSA", hash: "SHA-384" } as const;

/** One trusted interim P-384 public key: whose it is, and its SPKI bytes as base64url. */
export interface P384PublicKey {
  readonly subject: string;
  readonly displayName?: string;
  /** `p384KeyId` of the key (`sha512:` of its SPKI bytes). Checked against the key itself. */
  readonly keyId: string;
  /** SubjectPublicKeyInfo (DER), base64url. */
  readonly publicKey: string;
}

type Subtle = Pick<SubtleCrypto, "importKey" | "sign" | "verify" | "generateKey" | "exportKey">;

function hostSubtle(subtle: Subtle | null | undefined): Subtle | null {
  return subtle === undefined ? (globalThis.crypto?.subtle ?? null) : subtle;
}

const copy = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;

/** A P-384 key's id: `sha512:` of its SPKI bytes. The same key gets the same id everywhere. */
export function p384KeyId(spki: Uint8Array): string {
  return contentDigestOfSync(spki, "sha512");
}

/** A new P-384 key pair: SPKI and PKCS #8 bytes. Throws, in words, when the runtime has no Web Crypto P-384. */
export async function generateP384Key(subtle?: Subtle | null): Promise<{ readonly publicKey: Uint8Array; readonly privateKey: Uint8Array; readonly keyId: string }> {
  const s = hostSubtle(subtle);
  if (!s) throw new Error("This runtime has no Web Crypto, so it can't make a P-384 key.");
  let pair: CryptoKeyPair;
  try {
    pair = (await s.generateKey(WEB_CRYPTO_KEY_ALG, true, ["sign", "verify"])) as CryptoKeyPair;
  } catch (err) {
    throw new Error(`This runtime can't make P-384 keys: ${err instanceof Error ? err.message : String(err)}`);
  }
  const publicKey = new Uint8Array(await s.exportKey("spki", pair.publicKey));
  const privateKey = new Uint8Array(await s.exportKey("pkcs8", pair.privateKey));
  return { publicKey, privateKey, keyId: p384KeyId(publicKey) };
}

export interface P384InterimSignInput {
  readonly payload: Uint8Array;
  readonly privateKey: Uint8Array;
  readonly publicKey: Uint8Array;
  /** The person signing. Only people sign. */
  readonly signer: AuthorRef;
  readonly signedAt?: string;
}

/**
 * An interim `es384` (P-384 / SHA-384) envelope by `signer` over `payload`.
 * On record sets this MUST be paired with a server-side `ml-dsa-87`
 * counter-signature (`counterSignRecordSet`).
 */
export async function signWithP384Interim(input: P384InterimSignInput, subtle?: Subtle | null): Promise<SignatureEnvelope> {
  if (input.signer.kind !== "person") throw new Error("Only people sign. An agent can't sign with a person's key.");
  const s = hostSubtle(subtle);
  if (!s) throw new Error("This runtime has no Web Crypto, so it can't sign with P-384.");
  let signature: Uint8Array;
  try {
    const key = await s.importKey("pkcs8", copy(input.privateKey), WEB_CRYPTO_KEY_ALG, false, ["sign"]);
    signature = new Uint8Array(await s.sign(WEB_CRYPTO_SIGN_ALG, key, copy(input.payload)));
  } catch (err) {
    throw new Error(`This key couldn't sign with P-384 (is it a P-384 private key?): ${err instanceof Error ? err.message : String(err)}`);
  }
  const pub = await s.importKey("spki", copy(input.publicKey), WEB_CRYPTO_KEY_ALG, false, ["verify"]);
  if (!(await s.verify(WEB_CRYPTO_SIGN_ALG, pub, copy(signature), copy(input.payload)))) {
    throw new Error("The P-384 private key and public key aren't a pair.");
  }
  const keyId = p384KeyId(input.publicKey);
  return {
    v: 1,
    alg: INTERIM_ES384_ALG,
    provider: input.signer.provider,
    keyId,
    signer: { ...input.signer, keyId },
    payloadDigest: payloadDigest(input.payload),
    signature: base64UrlEncode(signature),
    ...(input.signedAt ? { signedAt: input.signedAt } : {}),
  };
}

export interface P384InterimProviderOptions {
  readonly id?: string;
  readonly label?: string;
  readonly subtle?: Subtle | null;
}

/**
 * An identity provider that checks CNSA 1.0 interim `es384` (P-384) envelopes
 * against trusted public keys. On record sets, callers MUST also verify the
 * paired server-side `ml-dsa-87` counter-signature.
 */
export function createP384InterimProvider(keys: readonly P384PublicKey[], options: P384InterimProviderOptions = {}): IdentityProviderDef {
  const id = options.id ?? INTERIM_P384_PROVIDER_ID;
  if (!PROVIDER_ID.test(id)) throw new Error(`"${id}" isn't a provider id.`);
  const label = options.label ?? "Trusted interim P-384 keys";
  const byKey = new Map<string, P384PublicKey & { readonly spki: Uint8Array }>();
  for (const k of keys) {
    const spki = base64UrlDecode(k.publicKey);
    if (!spki || spki.length === 0) throw new Error(`The public key for ${k.subject} isn't base64url.`);
    if (p384KeyId(spki) !== k.keyId) throw new Error(`The public key for ${k.subject} doesn't match its key id.`);
    byKey.set(k.keyId, { ...k, spki });
  }
  const ref = (k: P384PublicKey): AuthorRef => ({ provider: id, subject: k.subject, kind: "person", keyId: k.keyId, ...(k.displayName ? { displayName: k.displayName } : {}) });
  return {
    id,
    label,
    version: "1.0.0",
    algorithms: [INTERIM_ES384_ALG],
    resolveAuthor: async (subject) => {
      const k = [...byKey.values()].find((key) => key.subject === subject);
      return k ? { author: ref(k), licences: [] } : null;
    },
    verify: async (env: SignatureEnvelope, payload: Uint8Array): Promise<VerifyOutcome> => {
      const k = byKey.get(env.keyId);
      if (!k) return { status: "invalid", reason: `This interim key (${env.keyId.slice(0, 19)}…) isn't one this app trusts.` };
      if (k.subject !== env.signer.subject) return { status: "invalid", reason: `This key is ${k.displayName ?? k.subject}'s, not ${env.signer.displayName ?? env.signer.subject}'s.` };
      const signature = base64UrlDecode(env.signature);
      if (!signature) return { status: "invalid", reason: "The signature value isn't base64url." };
      const s = hostSubtle(options.subtle);
      if (!s) return { status: "unverifiable", reason: "This runtime has no Web Crypto, so it can't check P-384 signatures." };
      let ok: boolean;
      try {
        const key = await s.importKey("spki", copy(k.spki), WEB_CRYPTO_KEY_ALG, false, ["verify"]);
        ok = await s.verify(WEB_CRYPTO_SIGN_ALG, key, copy(signature), copy(payload));
      } catch (err) {
        return { status: "unverifiable", reason: `This runtime can't check P-384 signatures: ${err instanceof Error ? err.message : String(err)}` };
      }
      return ok ? { status: "valid", signer: ref(k) } : { status: "invalid", reason: "The P-384 signature doesn't match the key and the signed bytes." };
    },
  };
}

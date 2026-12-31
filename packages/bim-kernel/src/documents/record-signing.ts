// SPDX-License-Identifier: Apache-2.0
import {
  INTERIM_ES384_ALG,
  ML_DSA_87_ALG,
  PROVIDER_ID,
  canonicalBytes,
  contentDigestOfSync,
  createMlDsa87Provider,
  createP384InterimProvider,
  isForbiddenSignatureAlgorithm,
  payloadDigest,
  readSignatureEnvelope,
  signWithMlDsa87,
  signWithP384Interim,
  writeSignatureEnvelope,
  type AuthorRef,
  type ContentDigest,
  type MlDsa87PublicKey,
  type P384PublicKey,
  type SignatureEnvelope,
} from "../authorship";
import { RecordSetError } from "../drawing/record-set-format";

/**
 * Shared ML-DSA-87 and CNSA 1.0 interim (`es384` + mandatory host `ml-dsa-87`
 * counter-signature) signing and verification primitives for formal record
 * manifests (#2294, #2298).
 *
 * Both issued drawing record sets and formal signed metrics reports run
 * through this exact envelope path: zero duplicate cryptography, zero
 * parallel signature formats, and the same human-only signer enforcement.
 */

export const RECORD_SET_INTERIM_ALG = "es384+ml-dsa-87";

export type RecordSetSigningMode = typeof ML_DSA_87_ALG | typeof RECORD_SET_INTERIM_ALG;

/** Why a record signature with `alg` is refused for new work, in words. */
export function recordSetAlgorithmWords(alg: string): string {
  if (isForbiddenSignatureAlgorithm(alg)) return `"${alg}" signatures aren't accepted on record sets: neither CNSA 2.0 nor CNSA 1.0 approves it. Sign with ${ML_DSA_87_ALG}.`;
  if (alg.trim().toLowerCase() === INTERIM_ES384_ALG) {
    return `Direct record-set signing takes ${ML_DSA_87_ALG} only; standalone "${alg}" isn't taken. Pair "${alg}" with a server-side ${ML_DSA_87_ALG} counter-signature via counterSignRecordSet or signRecordSetInterim.`;
  }
  return `Record sets are signed with ${ML_DSA_87_ALG} only (or interim ${INTERIM_ES384_ALG} paired with a server-side ${ML_DSA_87_ALG} counter-signature); "${alg}" isn't taken.`;
}

export type RecordSignSubtle = Parameters<typeof signWithMlDsa87>[1];

export interface RecordSetSignInput {
  /** The person the host's identity registry resolved. Never an agent. */
  readonly signer: AuthorRef;
  /** PKCS #8 bytes of the signer's ML-DSA-87 private key. It stays on the host. */
  readonly privateKey: Uint8Array;
  /** SPKI bytes of the matching public key. */
  readonly publicKey: Uint8Array;
  /** Default and only accepted value: `ml-dsa-87`. */
  readonly alg?: string;
  readonly signedAt?: string;
}

export interface RecordSetCounterSignInput {
  /** The host authority / person counter-signing with ML-DSA-87. Never an agent. */
  readonly counterSigner: AuthorRef;
  /** PKCS #8 bytes of the ML-DSA-87 counter-signing private key (stays on the host). */
  readonly privateKey: Uint8Array;
  /** SPKI bytes of the matching ML-DSA-87 public key. */
  readonly publicKey: Uint8Array;
  /** When supplied, the host verifies the primary interim P-384 signature before counter-signing. */
  readonly primaryPublicKey?: P384PublicKey;
  readonly signedAt?: string;
}

export interface RecordSetInterimSignInput {
  /** The person signing with the interim P-384 key. Never an agent. */
  readonly signer: AuthorRef;
  readonly interimPrivateKey: Uint8Array;
  readonly interimPublicKey: Uint8Array;
  /** The host counter-signer (defaults to `signer`). Never an agent. */
  readonly counterSigner?: AuthorRef;
  readonly counterPrivateKey: Uint8Array;
  readonly counterPublicKey: Uint8Array;
  readonly signedAt?: string;
}

export interface RecordSetCounterSignatureCheck {
  readonly alg: string;
  readonly signer: { readonly subject: string; readonly displayName?: string } | null;
  readonly keyId: string;
  readonly signedAt: string | null;
}

export interface RecordSetVerifyOptions {
  /** The ML-DSA-87 public keys this check trusts, each bound to one person. Omitted or empty: the signature can't be checked. */
  readonly trustedKeys?: readonly MlDsa87PublicKey[];
  /** Trusted interim P-384 public keys, used when verifying an `es384` envelope paired with an `ml-dsa-87` counter-signature. */
  readonly trustedInterimKeys?: readonly P384PublicKey[];
  /** Trusted ML-DSA-87 counter-signing public keys (defaults to `trustedKeys` when omitted). */
  readonly trustedCounterSignKeys?: readonly MlDsa87PublicKey[];
  /** Web Crypto with ML-DSA-87 / P-384. Absent: the runtime's. */
  readonly subtle?: RecordSignSubtle;
}

export type RecordEnvelopeStatus = "signed" | "unsigned" | "broken" | "unverifiable";

export interface RecordEnvelopeCheck {
  readonly status: RecordEnvelopeStatus;
  readonly alg: string | null;
  readonly signingMode: RecordSetSigningMode | null;
  readonly signer: { readonly subject: string; readonly displayName?: string } | null;
  readonly keyId: string | null;
  readonly signedAt: string | null;
  readonly counterSignature: RecordSetCounterSignatureCheck | null;
  readonly manifestDigest: ContentDigest;
  readonly reasons: readonly string[];
}

export function stripCounterSignature(env: SignatureEnvelope): SignatureEnvelope {
  if (!env.extensions || !Object.hasOwn(env.extensions, "counterSignature")) return env;
  const { counterSignature: _drop, ...rest } = env.extensions;
  return {
    v: env.v,
    alg: env.alg,
    provider: env.provider,
    keyId: env.keyId,
    signer: env.signer,
    payloadDigest: env.payloadDigest,
    signature: env.signature,
    ...(env.certChain ? { certChain: env.certChain } : {}),
    ...(env.signedAt !== undefined ? { signedAt: env.signedAt } : {}),
    ...(Object.keys(rest).length > 0 ? { extensions: rest } : {}),
  };
}

/**
 * The canonical bytes a server-side ML-DSA-87 counter-signature covers: the
 * manifest's `sha512:` digest bound to the exact primary interim (`es384`)
 * signature envelope.
 */
export function counterSignaturePayloadForDigest(manifestDigest: ContentDigest, primaryEnvelope: SignatureEnvelope): Uint8Array {
  return canonicalBytes({
    kind: "mutiny.record_set_counter_signature/v1",
    manifestDigest,
    primaryEnvelope: writeSignatureEnvelope(stripCounterSignature(primaryEnvelope)),
  });
}

/** Sign canonical manifest bytes with ML-DSA-87. Refuses non-person signers and every other algorithm. */
export async function signRecordBytes(
  payload: Uint8Array,
  input: RecordSetSignInput,
  subjectLabel: string,
  subtle?: RecordSignSubtle,
): Promise<SignatureEnvelope> {
  const alg = input.alg ?? ML_DSA_87_ALG;
  if (alg.trim().toLowerCase() !== ML_DSA_87_ALG) throw new RecordSetError(recordSetAlgorithmWords(alg));
  if (input.signer.kind !== "person") throw new RecordSetError(`Only people sign a ${subjectLabel}. An agent can prepare it; the responsible person signs it on the host.`);
  try {
    return await signWithMlDsa87(
      {
        payload,
        privateKey: input.privateKey,
        publicKey: input.publicKey,
        signer: input.signer,
        ...(input.signedAt ? { signedAt: input.signedAt } : {}),
      },
      subtle,
    );
  } catch (err) {
    throw new RecordSetError(err instanceof Error ? err.message : String(err));
  }
}

/** Counter-sign an interim `es384` envelope over `payload` with a mandatory host `ml-dsa-87` counter-signature. */
export async function counterSignRecordBytes(
  payload: Uint8Array,
  primaryEnvelope: unknown,
  input: RecordSetCounterSignInput,
  subjectLabel: string,
  subtle?: RecordSignSubtle,
): Promise<SignatureEnvelope> {
  if (input.counterSigner.kind !== "person") throw new RecordSetError(`Only people sign a ${subjectLabel}. An agent cannot counter-sign a ${subjectLabel}.`);
  const parsed = readSignatureEnvelope(primaryEnvelope);
  if (!parsed.ok) throw new RecordSetError(`The primary interim signature can't be read: ${parsed.reason}`);
  const primary = stripCounterSignature(parsed.value);
  if (primary.alg.trim().toLowerCase() !== INTERIM_ES384_ALG) throw new RecordSetError(recordSetAlgorithmWords(primary.alg));
  if (primary.signer.kind !== "person") throw new RecordSetError(`Only people sign a ${subjectLabel}. An agent can prepare it; the responsible person signs it on the host.`);
  if (primary.payloadDigest !== payloadDigest(payload)) throw new RecordSetError("The primary interim signature is over different manifest bytes.");
  if (input.primaryPublicKey) {
    const provider = createP384InterimProvider([input.primaryPublicKey], {
      ...(PROVIDER_ID.test(primary.provider) ? { id: primary.provider } : {}),
      ...(subtle !== undefined ? { subtle } : {}),
    });
    const checked = await provider.verify(primary, payload);
    if (checked.status !== "valid") throw new RecordSetError(`The primary interim signature failed verification: ${checked.reason}`);
  }
  const manifestDigest = contentDigestOfSync(payload, "sha512");
  const counterPayload = counterSignaturePayloadForDigest(manifestDigest, primary);
  let counterEnv: SignatureEnvelope;
  try {
    counterEnv = await signWithMlDsa87(
      {
        payload: counterPayload,
        privateKey: input.privateKey,
        publicKey: input.publicKey,
        signer: input.counterSigner,
        ...(input.signedAt ? { signedAt: input.signedAt } : {}),
      },
      subtle,
    );
  } catch (err) {
    throw new RecordSetError(err instanceof Error ? err.message : String(err));
  }
  return {
    ...primary,
    extensions: {
      ...(primary.extensions ?? {}),
      counterSignature: writeSignatureEnvelope(counterEnv),
    },
  };
}

/** Sign canonical manifest bytes with CNSA 1.0 interim P-384 (`es384`) paired with a mandatory host `ml-dsa-87` counter-signature. */
export async function signRecordBytesInterim(
  payload: Uint8Array,
  input: RecordSetInterimSignInput,
  subjectLabel: string,
  subtle?: RecordSignSubtle,
): Promise<SignatureEnvelope> {
  if (input.signer.kind !== "person") throw new RecordSetError(`Only people sign a ${subjectLabel}. An agent can prepare it; the responsible person signs it on the host.`);
  let primary: SignatureEnvelope;
  try {
    primary = await signWithP384Interim(
      {
        payload,
        privateKey: input.interimPrivateKey,
        publicKey: input.interimPublicKey,
        signer: input.signer,
        ...(input.signedAt ? { signedAt: input.signedAt } : {}),
      },
      subtle,
    );
  } catch (err) {
    throw new RecordSetError(err instanceof Error ? err.message : String(err));
  }
  return counterSignRecordBytes(
    payload,
    primary,
    {
      counterSigner: input.counterSigner ?? input.signer,
      privateKey: input.counterPrivateKey,
      publicKey: input.counterPublicKey,
      ...(input.signedAt ? { signedAt: input.signedAt } : {}),
    },
    subjectLabel,
    subtle,
  );
}

/** Verify an ML-DSA-87 or paired interim `es384` + `ml-dsa-87` signature envelope over canonical manifest bytes. */
export async function verifyRecordEnvelope(
  payload: Uint8Array,
  envelope: unknown,
  options: RecordSetVerifyOptions,
  subjectLabel: string,
): Promise<RecordEnvelopeCheck> {
  const manifestDigest = contentDigestOfSync(payload, "sha512");
  if (envelope === undefined || envelope === null) {
    return {
      status: "unsigned",
      alg: null,
      signingMode: null,
      signer: null,
      keyId: null,
      signedAt: null,
      counterSignature: null,
      manifestDigest,
      reasons: [`The ${subjectLabel} carries no signature.`],
    };
  }
  const env = readSignatureEnvelope(envelope);
  if (!env.ok) {
    return {
      status: "broken",
      alg: null,
      signingMode: null,
      signer: null,
      keyId: null,
      signedAt: null,
      counterSignature: null,
      manifestDigest,
      reasons: [`The signature can't be read: ${env.reason}`],
    };
  }
  const e = env.value;
  const algLower = e.alg.trim().toLowerCase();
  const base = {
    alg: e.alg,
    signingMode: null as RecordSetSigningMode | null,
    signer: null,
    keyId: e.keyId,
    signedAt: e.signedAt ?? null,
    counterSignature: null as RecordSetCounterSignatureCheck | null,
    manifestDigest,
  };
  if (e.signer.kind !== "person") {
    return { status: "broken", ...base, reasons: [`Only people sign a ${subjectLabel}; this signature names someone who isn't a person.`] };
  }
  if (e.payloadDigest !== payloadDigest(payload)) {
    return { status: "broken", ...base, reasons: [`The ${subjectLabel} changed since it was signed: the signature is over other bytes.`] };
  }

  // Interim CNSA 1.0 fallback (P-384 / es384) paired with a mandatory host ML-DSA-87 counter-signature.
  if (algLower === INTERIM_ES384_ALG) {
    const rawCounter = e.extensions?.counterSignature;
    if (rawCounter === undefined || rawCounter === null) {
      return {
        status: "broken",
        ...base,
        reasons: [`Standalone "${e.alg}" signatures aren't accepted on ${subjectLabel}s without a server-side ${ML_DSA_87_ALG} counter-signature.`],
      };
    }
    const counterRead = readSignatureEnvelope(rawCounter);
    if (!counterRead.ok) {
      return { status: "broken", ...base, reasons: [`The server-side counter-signature can't be read: ${counterRead.reason}`] };
    }
    const counterEnv = counterRead.value;
    const counterBase: RecordSetCounterSignatureCheck = {
      alg: counterEnv.alg,
      signer: null,
      keyId: counterEnv.keyId,
      signedAt: counterEnv.signedAt ?? null,
    };
    const interimBase = { ...base, alg: RECORD_SET_INTERIM_ALG, signingMode: RECORD_SET_INTERIM_ALG as RecordSetSigningMode, counterSignature: counterBase };
    if (counterEnv.alg.trim().toLowerCase() !== ML_DSA_87_ALG) {
      return { status: "broken", ...interimBase, reasons: [`The counter-signature must use ${ML_DSA_87_ALG}; "${counterEnv.alg}" isn't accepted.`] };
    }
    if (counterEnv.signer.kind !== "person") {
      return { status: "broken", ...interimBase, reasons: [`Only people counter-sign a ${subjectLabel}; the counter-signature names someone who isn't a person.`] };
    }
    const primary = stripCounterSignature(e);
    const counterPayload = counterSignaturePayloadForDigest(manifestDigest, primary);
    if (counterEnv.payloadDigest !== payloadDigest(counterPayload)) {
      return { status: "broken", ...interimBase, reasons: [`The ${subjectLabel} or primary signature changed since the ML-DSA-87 counter-signature was applied.`] };
    }
    const interimKeys = options.trustedInterimKeys ?? [];
    const counterKeys = options.trustedCounterSignKeys ?? options.trustedKeys ?? [];
    if (interimKeys.length === 0 || counterKeys.length === 0) {
      const missingKeyMsg = interimKeys.length === 0 && counterKeys.length === 0
        ? "No trusted interim P-384 or ML-DSA-87 counter-signing keys were given, so the paired signature couldn't be checked."
        : interimKeys.length === 0
          ? "No trusted interim P-384 keys were given, so the primary es384 signature couldn't be checked."
          : "No trusted ML-DSA-87 counter-signing keys were given, so the counter-signature couldn't be checked.";
      return { status: "unverifiable", ...interimBase, reasons: [missingKeyMsg] };
    }
    let primaryOutcome;
    let counterOutcome;
    try {
      const p384Provider = createP384InterimProvider(interimKeys, {
        ...(PROVIDER_ID.test(primary.provider) ? { id: primary.provider } : {}),
        ...(options.subtle !== undefined ? { subtle: options.subtle } : {}),
      });
      primaryOutcome = await p384Provider.verify(primary, payload);
    } catch (err) {
      return { status: "unverifiable", ...interimBase, reasons: [`The trusted interim P-384 keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
    }
    if (primaryOutcome.status === "invalid") return { status: "broken", ...interimBase, reasons: [primaryOutcome.reason] };
    try {
      const mldsaProvider = createMlDsa87Provider(counterKeys, {
        ...(PROVIDER_ID.test(counterEnv.provider) ? { id: counterEnv.provider } : {}),
        ...(options.subtle !== undefined ? { subtle: options.subtle } : {}),
      });
      counterOutcome = await mldsaProvider.verify(counterEnv, counterPayload);
    } catch (err) {
      return { status: "unverifiable", ...interimBase, reasons: [`The trusted ML-DSA-87 counter-signing keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
    }
    if (counterOutcome.status === "invalid") return { status: "broken", ...interimBase, reasons: [counterOutcome.reason] };
    if (primaryOutcome.status === "unverifiable") return { status: "unverifiable", ...interimBase, reasons: [primaryOutcome.reason] };
    if (counterOutcome.status === "unverifiable") return { status: "unverifiable", ...interimBase, reasons: [counterOutcome.reason] };
    if (primaryOutcome.status !== "valid" || counterOutcome.status !== "valid") {
      return { status: "broken", ...interimBase, reasons: ["The paired interim signature didn't check."] };
    }
    const primarySigner = { subject: primaryOutcome.signer.subject, ...(primaryOutcome.signer.displayName ? { displayName: primaryOutcome.signer.displayName } : {}) };
    const counterSigner = { subject: counterOutcome.signer.subject, ...(counterOutcome.signer.displayName ? { displayName: counterOutcome.signer.displayName } : {}) };
    return {
      status: "signed",
      ...interimBase,
      signer: primarySigner,
      counterSignature: { ...counterBase, signer: counterSigner },
      reasons: [],
    };
  }

  if (algLower !== ML_DSA_87_ALG) return { status: "broken", ...base, reasons: [recordSetAlgorithmWords(e.alg)] };
  const keys = options.trustedKeys ?? [];
  if (keys.length === 0) {
    return { status: "unverifiable", ...base, signingMode: ML_DSA_87_ALG, reasons: ["No trusted keys were given, so the signature couldn't be checked."] };
  }
  let outcome;
  try {
    const provider = createMlDsa87Provider(keys, {
      ...(PROVIDER_ID.test(e.provider) ? { id: e.provider } : {}),
      ...(options.subtle !== undefined ? { subtle: options.subtle } : {}),
    });
    outcome = await provider.verify(e, payload);
  } catch (err) {
    return { status: "unverifiable", ...base, signingMode: ML_DSA_87_ALG, reasons: [`The trusted keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (outcome.status === "invalid") return { status: "broken", ...base, signingMode: ML_DSA_87_ALG, reasons: [outcome.reason] };
  if (outcome.status === "unverifiable") return { status: "unverifiable", ...base, signingMode: ML_DSA_87_ALG, reasons: [outcome.reason] };
  if (outcome.status !== "valid") return { status: "broken", ...base, signingMode: ML_DSA_87_ALG, reasons: ["The signature didn't check."] };
  const { subject, displayName } = outcome.signer;
  return {
    status: "signed",
    ...base,
    signingMode: ML_DSA_87_ALG,
    signer: { subject, ...(displayName ? { displayName } : {}) },
    reasons: [],
  };
}

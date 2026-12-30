// SPDX-License-Identifier: Apache-2.0
import {
  CONTENT_DIGEST_RE,
  INTERIM_ES384_ALG,
  ML_DSA_87_ALG,
  PROVIDER_ID,
  canonicalBytes,
  contentDigestOfSync,
  createMlDsa87Provider,
  createP384InterimProvider,
  isForbiddenSignatureAlgorithm,
  parseDigest,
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
import { ambiguousSheetReferenceMessage, documentIndex, duplicatePrintedSheetNumberMessage, sheetReferenceMatches } from "../commands/views";
import { sheetFieldBlocks } from "../blocks/render";
import { DEFAULT_SETTINGS, asElementId, asRevision, type ElementId, type ModelState, type Sheet } from "../types";
import { setOrder } from "./set-order";

import {
  RECORD_SET_DRAFT_KIND,
  RECORD_SET_FORMAT,
  RECORD_SET_ISO_TIME as ISO_TIME,
  RECORD_SET_KIND,
  RECORD_SET_MAX_SHEETS,
  RecordSetError,
  readRecordSetManifest,
  type RecordSetDraft,
  type RecordSetIssuedSheet,
  type RecordSetManifest,
  type RecordSetSheet,
  type RecordSetSource,
  type RecordSetSourceInput,
} from "./record-set-format";

export * from "./record-set-format";

type SheetHash = (model: ModelState, sheetId: string, projectName: string) => ContentDigest;

/**
 * A record set (#2294): the sheets as built, issued at closeout and signed
 * by the responsible person. Only an issued record set is signed, never the
 * live model.
 *
 * - `recordSetPlan` reads the model: which sheets, each one's page
 *   fingerprint as it prints now (`sha384:`, `sheetPrintHash`), and what
 *   stops the set being issued. Nothing is signed or stored.
 * - `recordSetManifest` is the host's: the plan plus each sheet's issued
 *   PDF digest (`sha384:` or `sha512:`). Its canonical bytes are what is
 *   signed (`recordSetPayload`); `recordSetDigest` names it (`sha512:`).
 * - `signRecordSet` signs those bytes with ML-DSA-87 through the signature
 *   envelope. It refuses every other algorithm, and an agent as signer.
 * - `verifyRecordSet` checks an envelope over a manifest and the PDF digests
 *   measured now: signed, unsigned, broken (with the pages that changed) or
 *   unverifiable.
 * - `recordSetChanges` compares the recorded page fingerprints with the
 *   sheets as they print now: the live part of the record set check table.
 *
 * The envelope's `payloadDigest` stays `sha256:` (the identity registry
 * checks only that format today, as for add-on packages); the ML-DSA-87
 * signature itself covers the full canonical manifest bytes.
 */

/** Host-supplied provenance for verifying that a record set really comes from an as-built copy or a matching saved version. */
export interface RecordSetSourceProvenance {
  /** The active copy's lineage role as resolved by the host (e.g. "as_built", "design_record", "proposal"). */
  readonly lineageRole?: string | null;
  /** Display name of the active copy/branch, for clear refusal messages. */
  readonly lineageName?: string | null;
  /** Named saved versions the host knows on this model. */
  readonly savedVersions?: readonly { readonly name: string; readonly revision: number }[];
  /** Model revision being checked against a named saved version. */
  readonly modelRevision?: number;
}

export type RecordSetSourceCheckStatus = "verified" | "unverified" | "not_as_built" | "version_not_found" | "version_mismatch";

export interface RecordSetSourceCheck {
  readonly ok: boolean;
  readonly status: RecordSetSourceCheckStatus;
  readonly reason: string | null;
}

/**
 * Check whether the host's active copy or saved version really matches the
 * declared record-set source (`"as_built"` vs `{ version }`). Refuses issuing
 * an `"as_built"` record set from a non-as-built copy (such as a working draft
 * or design_record main) or from an unknown/mismatched saved version.
 */
export function checkRecordSetSource(source: RecordSetSource, provenance: RecordSetSourceProvenance): RecordSetSourceCheck {
  if (source.kind === "as_built") {
    const role = provenance.lineageRole?.trim() ?? "";
    if (role === "as_built") return { ok: true, status: "verified", reason: null };
    if (role !== "") {
      const name = provenance.lineageName?.trim() ? ` ("${provenance.lineageName.trim()}")` : "";
      return {
        ok: false,
        status: "not_as_built",
        reason: `This copy${name} has role "${role}", not "as_built". Switch to an as-built copy or issue the record set from a named saved version instead.`,
      };
    }
    return {
      ok: false,
      status: "unverified",
      reason: "Cannot confirm this model is an as-built copy: the host did not provide copy provenance. Switch to an as-built copy or issue from a named saved version.",
    };
  }
  if (provenance.savedVersions === undefined) {
    return {
      ok: false,
      status: "unverified",
      reason: `Cannot confirm saved version "${source.name}": the host did not provide saved versions.`,
    };
  }
  const matched = provenance.savedVersions.find((v) => v.name === source.name);
  if (!matched) {
    return {
      ok: false,
      status: "version_not_found",
      reason: `No saved version named "${source.name}" exists on this model.`,
    };
  }
  if (provenance.modelRevision !== undefined && matched.revision !== provenance.modelRevision) {
    return {
      ok: false,
      status: "version_mismatch",
      reason: `Saved version "${source.name}" is at Rev ${matched.revision}, not Rev ${provenance.modelRevision}. Issue from Rev ${matched.revision} or save a new version at Rev ${provenance.modelRevision}.`,
    };
  }
  return { ok: true, status: "verified", reason: null };
}

export interface RecordSetPlanOptions {
  readonly from: RecordSetSourceInput;
  /** Sheet ids or numbers, in issue order. Omitted: every sheet in binding order. Empty: none, which can't be issued. */
  readonly sheets?: readonly string[];
  /** The project name the title blocks print. It is part of each page's fingerprint. Default "". */
  readonly projectName?: string;
  /** Optional host-resolved copy/version provenance; when provided, `recordSetPlan` checks that the source really matches. */
  readonly provenance?: RecordSetSourceProvenance;
}

export interface RecordSetPlan {
  readonly source: RecordSetSource;
  readonly projectName: string;
  readonly modelRevision: number;
  readonly sheets: readonly RecordSetSheet[];
  /** Sheet references that match no sheet, or more than one. */
  readonly missing: readonly string[];
  /** Why the set can't be issued as planned, in words. Empty when it can. */
  readonly problems: readonly string[];
  readonly ready: boolean;
  /** Present when host provenance was supplied to `recordSetPlan`. */
  readonly sourceCheck?: RecordSetSourceCheck;
}

const PLAN_KEYS = new Set(["from", "sheets", "projectName", "provenance"]);

function sourceOf(from: unknown): RecordSetSource {
  if (from === "as_built") return { kind: "as_built" };
  if (typeof from === "object" && from !== null && !Array.isArray(from)) {
    const keys = Object.keys(from);
    const version = (from as { version?: unknown }).version;
    if (keys.length === 1 && typeof version === "string" && version.trim() !== "" && version.trim().length <= 200) return { kind: "version", name: version.trim() };
  }
  throw new RecordSetError('Say where the record set comes from: from: "as_built", or from: { version: "<saved version name>" }.');
}

/** Words for a source, as a sheet prints it. */
export function recordSetSourceWords(source: RecordSetSource): string {
  return source.kind === "as_built" ? "As-built copy" : `Saved version "${source.name}"`;
}

function lastRevision(sheet: Sheet): string | null {
  const rows = sheet.props?.revisions ?? [];
  return rows[rows.length - 1]?.number ?? null;
}

/** Whether a sheet carries a record set check table. Such a sheet reads other sheets as they print, so it can't be fingerprinted itself. */
export function sheetHoldsRecordSetCheck(model: Pick<ModelState, "elements" | "connections">, sheetId: string): boolean {
  return sheetFieldBlocks(model, asElementId(sheetId)).some((item) => item.block?.table?.kind === "record_set");
}

/** A full model state from what a block renderer holds: the elements, and the connections and settings when it has them. */
function asModel(model: Pick<ModelState, "elements"> & Partial<ModelState>): ModelState {
  return { modelId: "", revision: asRevision(0), connections: [], settings: DEFAULT_SETTINGS, ...model } as ModelState;
}

/** Check the request before BIMScript asks for a full model. */
export function assertRecordSetOptions(options: RecordSetPlanOptions): void {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new RecordSetError("Give the record set options as an object ({ from, sheets, projectName }).");
  const unknown = Object.keys(options).filter((k) => !PLAN_KEYS.has(k));
  if (unknown.length > 0) throw new RecordSetError(`${unknown.join(", ")} isn't a record set option; use from, sheets or projectName.`);
  if (options.sheets !== undefined) {
    const message = "sheets must be a list of sheet ids or numbers.";
    if (!Array.isArray(options.sheets)) throw new RecordSetError(message);
    // A sparse list yields undefined here, unlike Array.some which skips the slot.
    for (const ref of options.sheets) if (typeof ref !== "string") throw new RecordSetError(message);
  }
}

/**
 * Plan a record set: the sheets it would hold, each page's fingerprint as it
 * prints now, and what stops it being issued. Reads only; signs nothing.
 */
export function recordSetPlanWithHash(sheetPrintHash: SheetHash, model: ModelState, options: RecordSetPlanOptions): RecordSetPlan {
  assertRecordSetOptions(options);
  const source = sourceOf(options.from);
  if (options.projectName !== undefined && typeof options.projectName !== "string") throw new RecordSetError("projectName must be words.");
  const projectName = options.projectName ?? "";

  const problems: string[] = [];
  const missing: string[] = [];
  let sourceCheck: RecordSetSourceCheck | undefined;
  if (options.provenance !== undefined) {
    sourceCheck = checkRecordSetSource(source, { modelRevision: model.revision, ...options.provenance });
    if (!sourceCheck.ok && sourceCheck.reason) problems.push(sourceCheck.reason);
  }
  let chosen: Sheet[];
  if (options.sheets === undefined) {
    chosen = setOrder(documentIndex(model).sheets);
    if (chosen.length === 0) problems.push("This model has no sheets to issue.");
  } else {
    if (options.sheets.length === 0) problems.push("No sheets chosen. List the sheets the record set holds, or leave sheets out to take every sheet.");
    chosen = [];
    const seen = new Set<string>();
    for (const ref of options.sheets) {
      const matches = sheetReferenceMatches(model, ref);
      if (matches.length > 1) {
        problems.push(ambiguousSheetReferenceMessage(ref, matches));
        continue;
      }
      const sheet = matches[0];
      if (!sheet) {
        missing.push(ref);
        continue;
      }
      if (seen.has(sheet.id)) {
        problems.push(`Sheet ${sheet.number} is listed twice.`);
        continue;
      }
      seen.add(sheet.id);
      chosen.push(sheet);
    }
    if (missing.length > 0) problems.push(`No single sheet ${missing.map((m) => `"${m}"`).join(", ")}. List views and sheets first.`);
  }
  const dup = duplicatePrintedSheetNumberMessage(chosen);
  if (dup) problems.push(dup);
  if (chosen.length > RECORD_SET_MAX_SHEETS) problems.push(`A record set holds at most ${RECORD_SET_MAX_SHEETS} sheets; this one has ${chosen.length}.`);

  const sheets: RecordSetSheet[] = [];
  for (const sheet of chosen.slice(0, RECORD_SET_MAX_SHEETS)) {
    if (sheetHoldsRecordSetCheck(model, sheet.id)) {
      problems.push(`Sheet ${sheet.number} holds a record set check, which reads other sheets as they print. Leave it out of the record set.`);
      continue;
    }
    sheets.push({ sheetId: sheet.id, number: sheet.number, title: sheet.title, revision: lastRevision(sheet), pageFingerprint: sheetPrintHash(model, sheet.id, projectName) });
  }
  return {
    source,
    projectName,
    modelRevision: model.revision,
    sheets,
    missing,
    problems,
    ready: problems.length === 0 && sheets.length > 0,
    ...(sourceCheck ? { sourceCheck } : {}),
  };
}

/** The plan as a record set check table stores it. Refuses a plan with problems. */
export function recordSetDraft(plan: RecordSetPlan): RecordSetDraft {
  if (!plan.ready) throw new RecordSetError(`This record set can't be issued as planned: ${plan.problems.join(" ") || "it has no sheets."}`);
  return { kind: RECORD_SET_DRAFT_KIND, v: RECORD_SET_FORMAT, source: plan.source, projectName: plan.projectName, modelRevision: plan.modelRevision, sheets: plan.sheets.map((s) => ({ ...s })) };
}

/** Whether `digest` is a complete `sha384:` or `sha512:` digest, the ones new record sets take. */
function strongDigest(digest: unknown): digest is string {
  return typeof digest === "string" && CONTENT_DIGEST_RE.test(digest) && !digest.startsWith("sha256:");
}

function issuedPageDigest(digest: unknown, number: string): string {
  if (!strongDigest(digest)) throw new RecordSetError(`Sheet ${number}'s PDF digest must be a complete sha512 (or sha384) digest in lowercase hex; sha256, md5 and sha1 aren't taken for new record sets.`);
  return digest;
}

export interface RecordSetManifestInput {
  readonly name: string;
  readonly modelId: string;
  /** ISO 8601 date and time of the issue. */
  readonly issuedAt: string;
  /** Each planned sheet's issued PDF digest, by sheet id: `sha512:` (preferred) or `sha384:`. */
  readonly pdfDigests: Readonly<Record<string, string>>;
}

/** The host's manifest for an issued record set: the plan and each sheet's PDF digest. Refuses, in words, what can't be signed. */
export function recordSetManifest(plan: RecordSetPlan, input: RecordSetManifestInput): RecordSetManifest {
  if (!plan.ready) throw new RecordSetError(`This record set can't be issued as planned: ${plan.problems.join(" ") || "it has no sheets."}`);
  if (typeof input.name !== "string" || input.name.trim() === "" || input.name.trim().length > 200) throw new RecordSetError("Name the record set (1-200 characters).");
  if (typeof input.modelId !== "string" || input.modelId === "") throw new RecordSetError("Say which model the record set is issued from.");
  if (typeof input.issuedAt !== "string" || !ISO_TIME.test(input.issuedAt)) throw new RecordSetError("issuedAt must be an ISO 8601 date and time.");
  const digests = input.pdfDigests;
  if (digests === null || typeof digests !== "object" || Array.isArray(digests)) throw new RecordSetError("pdfDigests must map each sheet id to its PDF digest.");
  const planned = new Set(plan.sheets.map((s) => s.sheetId));
  const extra = Object.keys(digests).filter((id) => !planned.has(id));
  if (extra.length > 0) throw new RecordSetError(`pdfDigests names sheets the plan doesn't hold: ${extra.join(", ")}.`);
  const sheets = plan.sheets.map((s): RecordSetIssuedSheet => {
    const digest = Object.hasOwn(digests, s.sheetId) ? digests[s.sheetId] : undefined;
    if (digest === undefined) throw new RecordSetError(`Sheet ${s.number} has no PDF digest.`);
    return { ...s, pdfDigest: issuedPageDigest(digest, s.number) };
  });
  return {
    kind: RECORD_SET_KIND,
    v: RECORD_SET_FORMAT,
    purpose: "record",
    name: input.name.trim(),
    source: plan.source,
    modelId: input.modelId,
    modelRevision: plan.modelRevision,
    projectName: plan.projectName,
    issuedAt: input.issuedAt,
    sheets,
  };
}

/** The bytes a record set signature covers: the manifest's canonical JSON (RFC 8785), as written. */
export function recordSetPayload(manifest: RecordSetManifest): Uint8Array {
  return canonicalBytes(manifest);
}

/** The record set's name for a pin or a sheet: `sha512:` of its signed bytes. */
export function recordSetDigest(manifest: RecordSetManifest): ContentDigest {
  return contentDigestOfSync(recordSetPayload(manifest), "sha512");
}

export const RECORD_SET_INTERIM_ALG = "es384+ml-dsa-87";

export type RecordSetSigningMode = typeof ML_DSA_87_ALG | typeof RECORD_SET_INTERIM_ALG;

/** Why a record set signature with `alg` is refused for new work, in words. */
export function recordSetAlgorithmWords(alg: string): string {
  if (isForbiddenSignatureAlgorithm(alg)) return `"${alg}" signatures aren't accepted on record sets: neither CNSA 2.0 nor CNSA 1.0 approves it. Sign with ${ML_DSA_87_ALG}.`;
  if (alg.trim().toLowerCase() === INTERIM_ES384_ALG) {
    return `Direct record-set signing takes ${ML_DSA_87_ALG} only; standalone "${alg}" isn't taken. Pair "${alg}" with a server-side ${ML_DSA_87_ALG} counter-signature via counterSignRecordSet or signRecordSetInterim.`;
  }
  return `Record sets are signed with ${ML_DSA_87_ALG} only (or interim ${INTERIM_ES384_ALG} paired with a server-side ${ML_DSA_87_ALG} counter-signature); "${alg}" isn't taken.`;
}

type Subtle = Parameters<typeof signWithMlDsa87>[1];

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

/** The host's step: an ML-DSA-87 envelope over the manifest's canonical bytes. Refuses every other algorithm, an agent and a manifest that doesn't read. */
export async function signRecordSet(manifest: RecordSetManifest, input: RecordSetSignInput, subtle?: Subtle): Promise<SignatureEnvelope> {
  const alg = input.alg ?? ML_DSA_87_ALG;
  if (alg.trim().toLowerCase() !== ML_DSA_87_ALG) throw new RecordSetError(recordSetAlgorithmWords(alg));
  if (input.signer.kind !== "person") throw new RecordSetError("Only people sign a record set. An agent can prepare it; the responsible person signs it on the host.");
  const read = readRecordSetManifest(manifest);
  if (!read.ok) throw new RecordSetError(read.reason);
  for (const sheet of read.value.sheets) issuedPageDigest(sheet.pdfDigest, sheet.number);
  try {
    return await signWithMlDsa87({ payload: recordSetPayload(read.value), privateKey: input.privateKey, publicKey: input.publicKey, signer: input.signer, ...(input.signedAt ? { signedAt: input.signedAt } : {}) }, subtle);
  } catch (err) {
    throw new RecordSetError(err instanceof Error ? err.message : String(err));
  }
}

function withoutCounterSignature(env: SignatureEnvelope): SignatureEnvelope {
  if (!env.extensions || !Object.hasOwn(env.extensions, "counterSignature")) return env;
  const { counterSignature: _drop, ...rest } = env.extensions;
  const out: SignatureEnvelope = {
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
  return out;
}

/**
 * The canonical bytes a server-side ML-DSA-87 counter-signature covers: the
 * record set's `sha512:` manifest digest bound to the exact primary interim
 * (`es384`) signature envelope.
 */
export function recordSetCounterSignaturePayload(manifest: RecordSetManifest, primaryEnvelope: SignatureEnvelope): Uint8Array {
  return canonicalBytes({
    kind: "mutiny.record_set_counter_signature/v1",
    manifestDigest: recordSetDigest(manifest),
    primaryEnvelope: writeSignatureEnvelope(withoutCounterSignature(primaryEnvelope)),
  });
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

/**
 * Pair a CNSA 1.0 interim `es384` (P-384) signature with a mandatory
 * server-side `ml-dsa-87` counter-signature over `(manifestDigest, primaryEnvelope)`.
 */
export async function counterSignRecordSet(
  manifest: RecordSetManifest,
  primaryEnvelope: unknown,
  input: RecordSetCounterSignInput,
  subtle?: Subtle,
): Promise<SignatureEnvelope> {
  if (input.counterSigner.kind !== "person") throw new RecordSetError("Only people sign a record set. An agent cannot counter-sign a record set.");
  const read = readRecordSetManifest(manifest);
  if (!read.ok) throw new RecordSetError(read.reason);
  for (const sheet of read.value.sheets) issuedPageDigest(sheet.pdfDigest, sheet.number);
  const parsed = readSignatureEnvelope(primaryEnvelope);
  if (!parsed.ok) throw new RecordSetError(`The primary interim signature can't be read: ${parsed.reason}`);
  const primary = withoutCounterSignature(parsed.value);
  if (primary.alg.trim().toLowerCase() !== INTERIM_ES384_ALG) throw new RecordSetError(recordSetAlgorithmWords(primary.alg));
  if (primary.signer.kind !== "person") throw new RecordSetError("Only people sign a record set. An agent can prepare it; the responsible person signs it on the host.");
  const payload = recordSetPayload(read.value);
  if (primary.payloadDigest !== payloadDigest(payload)) throw new RecordSetError("The primary interim signature is over different manifest bytes.");
  if (input.primaryPublicKey) {
    const provider = createP384InterimProvider([input.primaryPublicKey], {
      ...(PROVIDER_ID.test(primary.provider) ? { id: primary.provider } : {}),
      ...(subtle !== undefined ? { subtle } : {}),
    });
    const checked = await provider.verify(primary, payload);
    if (checked.status !== "valid") throw new RecordSetError(`The primary interim signature failed verification: ${checked.reason}`);
  }
  const counterPayload = recordSetCounterSignaturePayload(read.value, primary);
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

/**
 * Documented CNSA 1.0 interim fallback: sign the manifest with P-384 (`es384`)
 * and immediately attach the mandatory host-side `ml-dsa-87` counter-signature.
 */
export async function signRecordSetInterim(manifest: RecordSetManifest, input: RecordSetInterimSignInput, subtle?: Subtle): Promise<SignatureEnvelope> {
  if (input.signer.kind !== "person") throw new RecordSetError("Only people sign a record set. An agent can prepare it; the responsible person signs it on the host.");
  const read = readRecordSetManifest(manifest);
  if (!read.ok) throw new RecordSetError(read.reason);
  for (const sheet of read.value.sheets) issuedPageDigest(sheet.pdfDigest, sheet.number);
  let primary: SignatureEnvelope;
  try {
    primary = await signWithP384Interim(
      {
        payload: recordSetPayload(read.value),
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
  return counterSignRecordSet(
    read.value,
    primary,
    {
      counterSigner: input.counterSigner ?? input.signer,
      privateKey: input.counterPrivateKey,
      publicKey: input.counterPublicKey,
      ...(input.signedAt ? { signedAt: input.signedAt } : {}),
    },
    subtle,
  );
}

export type RecordSetStatus = "signed" | "unsigned" | "broken" | "unverifiable";
export type RecordSetPageStatus = "matches" | "changed" | "missing" | "not_comparable";

export interface RecordSetPageCheck {
  readonly sheetId: string;
  readonly number: string;
  readonly recorded: string;
  /** The digest given now, or null when none was given. */
  readonly now: string | null;
  readonly status: RecordSetPageStatus;
}

export interface RecordSetCounterSignatureCheck {
  readonly alg: string;
  readonly signer: { readonly subject: string; readonly displayName?: string } | null;
  readonly keyId: string;
  readonly signedAt: string | null;
}

export interface RecordSetCheck {
  readonly status: RecordSetStatus;
  /** The envelope's algorithm (`ml-dsa-87` or `es384+ml-dsa-87`), or null when unsigned or unreadable. */
  readonly alg: string | null;
  /** Which compliant signing mode was used (`ml-dsa-87` or `es384+ml-dsa-87`), or null when unsigned/unreadable/non-compliant. */
  readonly signingMode?: RecordSetSigningMode | null;
  readonly signer: { readonly subject: string; readonly displayName?: string } | null;
  readonly keyId: string | null;
  readonly signedAt: string | null;
  /** Present when the interim `es384` path with a server-side `ml-dsa-87` counter-signature was used. */
  readonly counterSignature?: RecordSetCounterSignatureCheck | null;
  /** `sha512:` of the manifest's signed bytes, or null when it doesn't read. */
  readonly manifestDigest: string | null;
  readonly pages: readonly RecordSetPageCheck[];
  /** Numbers of the sheets whose PDF changed, is missing, or can't be compared. */
  readonly changedPages: readonly string[];
  /** Sheet ids given a digest that the record set doesn't hold. */
  readonly extraPages: readonly string[];
  readonly reasons: readonly string[];
}

export interface RecordSetVerifyOptions {
  /** The ML-DSA-87 public keys this check trusts, each bound to one person. Omitted or empty: the signature can't be checked. */
  readonly trustedKeys?: readonly MlDsa87PublicKey[];
  /** Trusted interim P-384 public keys, used when verifying an `es384` envelope paired with an `ml-dsa-87` counter-signature. */
  readonly trustedInterimKeys?: readonly P384PublicKey[];
  /** Trusted ML-DSA-87 counter-signing public keys (defaults to `trustedKeys` when omitted). */
  readonly trustedCounterSignKeys?: readonly MlDsa87PublicKey[];
  /** Web Crypto with ML-DSA-87 / P-384. Absent: the runtime's. */
  readonly subtle?: Subtle;
}

/**
 * Check a record set: each PDF digest measured now against the manifest, and
 * the envelope over the manifest. Broken wins over unverifiable, which wins
 * over unsigned: a changed page reads broken even with a good signature.
 */
export async function verifyRecordSet(manifest: unknown, pdfDigests: unknown, envelope: unknown, options: RecordSetVerifyOptions = {}): Promise<RecordSetCheck> {
  const reasons: string[] = [];
  const read = readRecordSetManifest(manifest);
  const empty = { alg: null, signingMode: null, signer: null, keyId: null, signedAt: null, counterSignature: null, manifestDigest: null, pages: [], changedPages: [], extraPages: [] };
  if (!read.ok) return { status: "broken", ...empty, reasons: [read.reason] };
  const m = read.value;
  const given = pdfDigests !== null && typeof pdfDigests === "object" && !Array.isArray(pdfDigests) ? (pdfDigests as Record<string, unknown>) : null;
  if (!given) reasons.push("No PDF digests were given (an object of sheet id to digest), so no page could be checked.");
  const pages = m.sheets.map((s): RecordSetPageCheck => {
    const raw = given && Object.hasOwn(given, s.sheetId) ? given[s.sheetId] : undefined;
    if (raw === undefined) return { sheetId: s.sheetId, number: s.number, recorded: s.pdfDigest, now: null, status: "missing" };
    const now = typeof raw === "string" ? raw : null;
    const recordedAlg = parseDigest(s.pdfDigest)?.alg;
    if (now === null || !CONTENT_DIGEST_RE.test(now)) {
      reasons.push(`Sheet ${s.number}: the digest given isn't a complete sha256, sha384 or sha512 digest in lowercase hex.`);
      return { sheetId: s.sheetId, number: s.number, recorded: s.pdfDigest, now, status: "not_comparable" };
    }
    if (parseDigest(now)?.alg !== recordedAlg) {
      reasons.push(`Sheet ${s.number}: the record holds a ${recordedAlg} digest, but a ${parseDigest(now)?.alg} digest was given. Measure the PDF with ${recordedAlg}.`);
      return { sheetId: s.sheetId, number: s.number, recorded: s.pdfDigest, now, status: "not_comparable" };
    }
    return { sheetId: s.sheetId, number: s.number, recorded: s.pdfDigest, now, status: now === s.pdfDigest ? "matches" : "changed" };
  });
  const changedPages = pages.filter((p) => p.status !== "matches").map((p) => p.number);
  for (const p of pages) {
    if (p.status === "changed") reasons.push(`Sheet ${p.number}'s PDF changed since the record set was issued.`);
    if (p.status === "missing" && given) reasons.push(`Sheet ${p.number} has no PDF digest given.`);
  }
  const held = new Set(m.sheets.map((s) => s.sheetId));
  const extraPages = given ? Object.keys(given).filter((k) => !held.has(k)).sort() : [];
  if (extraPages.length > 0) reasons.push(`Digests were given for sheets the record set doesn't hold: ${extraPages.join(", ")}. They weren't checked.`);
  const payload = recordSetPayload(m);
  const base = { manifestDigest: contentDigestOfSync(payload, "sha512"), pages, changedPages, extraPages };
  const pagesBroken = changedPages.length > 0;

  if (envelope === undefined || envelope === null) {
    reasons.push("The record set carries no signature.");
    return { status: pagesBroken ? "broken" : "unsigned", alg: null, signingMode: null, signer: null, keyId: null, signedAt: null, counterSignature: null, ...base, reasons };
  }
  const env = readSignatureEnvelope(envelope);
  if (!env.ok) return { status: "broken", alg: null, signingMode: null, signer: null, keyId: null, signedAt: null, counterSignature: null, ...base, reasons: [...reasons, `The signature can't be read: ${env.reason}`] };
  const e = env.value;
  const algLower = e.alg.trim().toLowerCase();
  const signed = { alg: e.alg, signingMode: null as RecordSetSigningMode | null, signer: null, keyId: e.keyId, signedAt: e.signedAt ?? null, counterSignature: null as RecordSetCounterSignatureCheck | null, ...base };
  if (e.signer.kind !== "person") return { status: "broken", ...signed, reasons: [...reasons, "Only people sign a record set; this signature names someone who isn't a person."] };
  if (e.payloadDigest !== payloadDigest(payload)) return { status: "broken", ...signed, reasons: [...reasons, "The record set changed since it was signed: the signature is over other bytes."] };

  // Interim CNSA 1.0 fallback (P-384 / es384) paired with a mandatory host ML-DSA-87 counter-signature.
  if (algLower === INTERIM_ES384_ALG) {
    const rawCounter = e.extensions?.counterSignature;
    if (rawCounter === undefined || rawCounter === null) {
      return {
        status: "broken",
        ...signed,
        reasons: [...reasons, `Standalone "${e.alg}" signatures aren't accepted on record sets without a server-side ${ML_DSA_87_ALG} counter-signature.`],
      };
    }
    const counterRead = readSignatureEnvelope(rawCounter);
    if (!counterRead.ok) {
      return { status: "broken", ...signed, reasons: [...reasons, `The server-side counter-signature can't be read: ${counterRead.reason}`] };
    }
    const counterEnv = counterRead.value;
    const counterBase: RecordSetCounterSignatureCheck = {
      alg: counterEnv.alg,
      signer: null,
      keyId: counterEnv.keyId,
      signedAt: counterEnv.signedAt ?? null,
    };
    const interimSigned = { ...signed, alg: RECORD_SET_INTERIM_ALG, signingMode: RECORD_SET_INTERIM_ALG as RecordSetSigningMode, counterSignature: counterBase };
    if (counterEnv.alg.trim().toLowerCase() !== ML_DSA_87_ALG) {
      return { status: "broken", ...interimSigned, reasons: [...reasons, `The counter-signature must use ${ML_DSA_87_ALG}; "${counterEnv.alg}" isn't accepted.`] };
    }
    if (counterEnv.signer.kind !== "person") {
      return { status: "broken", ...interimSigned, reasons: [...reasons, "Only people counter-sign a record set; the counter-signature names someone who isn't a person."] };
    }
    const primary = withoutCounterSignature(e);
    const counterPayload = recordSetCounterSignaturePayload(m, primary);
    if (counterEnv.payloadDigest !== payloadDigest(counterPayload)) {
      return { status: "broken", ...interimSigned, reasons: [...reasons, "The record set or primary signature changed since the ML-DSA-87 counter-signature was applied."] };
    }
    const interimKeys = options.trustedInterimKeys ?? [];
    const counterKeys = options.trustedCounterSignKeys ?? options.trustedKeys ?? [];
    if (interimKeys.length === 0 || counterKeys.length === 0) {
      const missingKeyMsg = interimKeys.length === 0 && counterKeys.length === 0
        ? "No trusted interim P-384 or ML-DSA-87 counter-signing keys were given, so the paired signature couldn't be checked."
        : interimKeys.length === 0
          ? "No trusted interim P-384 keys were given, so the primary es384 signature couldn't be checked."
          : "No trusted ML-DSA-87 counter-signing keys were given, so the counter-signature couldn't be checked.";
      return { status: pagesBroken ? "broken" : "unverifiable", ...interimSigned, reasons: [...reasons, missingKeyMsg] };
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
      return { status: pagesBroken ? "broken" : "unverifiable", ...interimSigned, reasons: [...reasons, `The trusted interim P-384 keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
    }
    if (primaryOutcome.status === "invalid") return { status: "broken", ...interimSigned, reasons: [...reasons, primaryOutcome.reason] };
    try {
      const mldsaProvider = createMlDsa87Provider(counterKeys, {
        ...(PROVIDER_ID.test(counterEnv.provider) ? { id: counterEnv.provider } : {}),
        ...(options.subtle !== undefined ? { subtle: options.subtle } : {}),
      });
      counterOutcome = await mldsaProvider.verify(counterEnv, counterPayload);
    } catch (err) {
      return { status: pagesBroken ? "broken" : "unverifiable", ...interimSigned, reasons: [...reasons, `The trusted ML-DSA-87 counter-signing keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
    }
    if (counterOutcome.status === "invalid") return { status: "broken", ...interimSigned, reasons: [...reasons, counterOutcome.reason] };
    if (primaryOutcome.status === "unverifiable") return { status: pagesBroken ? "broken" : "unverifiable", ...interimSigned, reasons: [...reasons, primaryOutcome.reason] };
    if (counterOutcome.status === "unverifiable") return { status: pagesBroken ? "broken" : "unverifiable", ...interimSigned, reasons: [...reasons, counterOutcome.reason] };
    if (primaryOutcome.status !== "valid" || counterOutcome.status !== "valid") {
      return { status: "broken", ...interimSigned, reasons: [...reasons, "The paired interim signature didn't check."] };
    }
    const primarySigner = { subject: primaryOutcome.signer.subject, ...(primaryOutcome.signer.displayName ? { displayName: primaryOutcome.signer.displayName } : {}) };
    const counterSigner = { subject: counterOutcome.signer.subject, ...(counterOutcome.signer.displayName ? { displayName: counterOutcome.signer.displayName } : {}) };
    return {
      status: pagesBroken ? "broken" : "signed",
      ...interimSigned,
      signer: primarySigner,
      counterSignature: { ...counterBase, signer: counterSigner },
      reasons,
    };
  }

  if (algLower !== ML_DSA_87_ALG) return { status: "broken", ...signed, reasons: [...reasons, recordSetAlgorithmWords(e.alg)] };
  const keys = options.trustedKeys ?? [];
  if (keys.length === 0) return { status: pagesBroken ? "broken" : "unverifiable", ...signed, signingMode: ML_DSA_87_ALG, reasons: [...reasons, "No trusted keys were given, so the signature couldn't be checked."] };
  let outcome;
  try {
    const provider = createMlDsa87Provider(keys, { ...(PROVIDER_ID.test(e.provider) ? { id: e.provider } : {}), ...(options.subtle !== undefined ? { subtle: options.subtle } : {}) });
    outcome = await provider.verify(e, payload);
  } catch (err) {
    return { status: pagesBroken ? "broken" : "unverifiable", ...signed, signingMode: ML_DSA_87_ALG, reasons: [...reasons, `The trusted keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (outcome.status === "invalid") return { status: "broken", ...signed, signingMode: ML_DSA_87_ALG, reasons: [...reasons, outcome.reason] };
  if (outcome.status === "unverifiable") return { status: pagesBroken ? "broken" : "unverifiable", ...signed, signingMode: ML_DSA_87_ALG, reasons: [...reasons, outcome.reason] };
  if (outcome.status !== "valid") return { status: "broken", ...signed, signingMode: ML_DSA_87_ALG, reasons: [...reasons, "The signature didn't check."] };
  const { subject, displayName } = outcome.signer;
  const signer = { subject, ...(displayName ? { displayName } : {}) };
  return { status: pagesBroken ? "broken" : "signed", ...signed, signingMode: ML_DSA_87_ALG, signer, reasons };
}

export type RecordSetLiveStatus = "matches" | "changed" | "deleted" | "not_fingerprintable";

export interface RecordSetLiveSheet {
  readonly sheetId: string;
  readonly number: string;
  readonly recorded: string;
  /** The page fingerprint now, or null when the sheet is gone or can't be fingerprinted. */
  readonly now: string | null;
  readonly status: RecordSetLiveStatus;
}

/**
 * The recorded page fingerprints against the sheets as they print now. A
 * deleted sheet is named, never dropped. A sheet that holds a record set
 * check isn't drawn here (it reads other sheets), so it reads
 * not_fingerprintable. Fingerprints of another algorithm aren't compared.
 */
export function recordSetChangesWithHash(sheetPrintHash: SheetHash, model: Pick<ModelState, "elements"> & Partial<ModelState>, record: Pick<RecordSetDraft, "projectName" | "sheets">): readonly RecordSetLiveSheet[] {
  const full = asModel(model);
  const live = new Set(documentIndex(full).sheets.map((s) => s.id as string));
  return record.sheets.map((s): RecordSetLiveSheet => {
    const base = { sheetId: s.sheetId, number: s.number, recorded: s.pageFingerprint };
    if (!live.has(s.sheetId)) return { ...base, now: null, status: "deleted" };
    if (sheetHoldsRecordSetCheck(full, s.sheetId) || !s.pageFingerprint.startsWith("sha384:")) return { ...base, now: null, status: "not_fingerprintable" };
    const now = sheetPrintHash(full, s.sheetId as ElementId, record.projectName);
    return { ...base, now, status: now === s.pageFingerprint ? "matches" : "changed" };
  });
}

const short = (digest: string | null): string => {
  if (!digest) return "—";
  const p = parseDigest(digest);
  return p ? `${p.alg}:${p.hex.slice(0, 12)}…` : digest.slice(0, 20);
};

const LIVE_WORDS: Readonly<Record<RecordSetLiveStatus, string>> = {
  matches: "MATCHES RECORD",
  changed: "CHANGED SINCE RECORD",
  deleted: "SHEET DELETED",
  not_fingerprintable: "NOT CHECKED (reads other sheets)",
};

/**
 * The record set check table (`table: { kind: "record_set" }`): each recorded
 * sheet against how it prints now, the record's digests, and the signature
 * the host attached. Live: an edit that changes a listed sheet's print
 * changes this table. The sheet never claims a signature is valid; only
 * `verifyRecordSet`, with trusted keys, says that.
 */
export function renderRecordSetTableWithHash(sheetPrintHash: SheetHash, model: Pick<ModelState, "elements"> & Partial<ModelState>, spec: { readonly record: RecordSetDraft | RecordSetManifest; readonly signature?: unknown }): { readonly text: string; readonly unresolved: readonly string[]; readonly dependsOn: readonly ElementId[] } {
  const record = spec.record;
  const issued = record.kind === RECORD_SET_KIND ? record : null;
  const live = recordSetChangesWithHash(sheetPrintHash, model, record);
  const lines: string[] = [];
  lines.push(issued ? "Sheet | Title | Rev | Page fingerprint (recorded) | Now | Issued PDF" : "Sheet | Title | Rev | Page fingerprint (planned) | Now");
  record.sheets.forEach((s, i) => {
    const l = live[i];
    const now = l ? LIVE_WORDS[l.status] : "—";
    const pdf = issued ? ` | ${short((s as RecordSetIssuedSheet).pdfDigest)}` : "";
    lines.push(`${s.number} | ${s.title || "—"} | ${s.revision ?? "—"} | ${short(s.pageFingerprint)} | ${now}${pdf}`);
  });
  const changed = live.filter((l) => l.status !== "matches");
  lines.push("Section: Record and signature");
  lines.push("Record | Source | Model Rev | Record digest | Signature | Claimed signer (unverified) | Key");
  const env = spec.signature === undefined ? null : readSignatureEnvelope(spec.signature);
  const e = env && env.ok ? env.value : null;
  const eAlg = e ? e.alg.trim().toLowerCase() : null;
  const counterRead = e?.extensions?.counterSignature !== undefined ? readSignatureEnvelope(e.extensions.counterSignature) : null;
  const counterOk = Boolean(
    e &&
      eAlg === INTERIM_ES384_ALG &&
      counterRead?.ok &&
      counterRead.value.alg.trim().toLowerCase() === ML_DSA_87_ALG &&
      counterRead.value.signer.kind === "person" &&
      issued &&
      counterRead.value.payloadDigest === payloadDigest(recordSetCounterSignaturePayload(issued, withoutCounterSignature(e))),
  );
  const recordName = issued ? issued.name : "Planned, not issued";
  const recordDigest = issued ? short(recordSetDigest(issued)) : "—";
  const sigWords = !issued ? "None (only an issued set is signed)" : !env ? "UNSIGNED" : !e ? "UNREADABLE" : counterOk ? "ES384 + ML-DSA-87" : e.alg.toUpperCase();
  lines.push(`${recordName} | ${recordSetSourceWords(record.source)} | ${record.modelRevision} | ${recordDigest} | ${sigWords} | ${e ? (e.signer.displayName ?? e.signer.subject) : "—"} | ${e ? short(e.keyId) : "—"}`);
  let status: string;
  if (changed.length > 0) status = `CHANGED SINCE RECORD: ${changed.map((c) => `${c.number} (${LIVE_WORDS[c.status].toLowerCase()})`).join(", ")}.`;
  else if (!issued) status = `PLANNED: ${record.sheets.length} sheet${record.sheets.length === 1 ? "" : "s"} print as planned. Not issued, not signed.`;
  else if (!env) status = "UNSIGNED: every sheet prints as recorded; the record set carries no signature.";
  else if (!e) status = "BROKEN: the attached signature can't be read.";
  else if (eAlg === INTERIM_ES384_ALG && !counterOk) status = "BROKEN: standalone es384 requires a valid server-side ml-dsa-87 counter-signature.";
  else if (eAlg !== ML_DSA_87_ALG && !counterOk) status = `BROKEN: ${recordSetAlgorithmWords(e.alg)}`;
  else if (e.payloadDigest !== payloadDigest(recordSetPayload(issued))) status = "BROKEN: the record changed since it was signed.";
  else if (counterOk) status = "SIGNATURE ATTACHED (interim ES384 + host ML-DSA-87 counter-signature) over this record; every sheet prints as recorded. Check it with documents.verifyRecordSet and trusted keys.";
  else status = "SIGNATURE ATTACHED over this record; every sheet prints as recorded. Check it with documents.verifyRecordSet and the signer's trusted key.";
  lines.push(`Status: ${status}`);
  lines.push("Signing applies to the issued record set only, never to the live model. New record sets are signed with ML-DSA-87.");
  const deps = record.sheets.map((s) => asElementId(s.sheetId)).sort();
  return { text: lines.join("\n"), unresolved: [], dependsOn: deps };
}

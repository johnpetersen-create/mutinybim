// SPDX-License-Identifier: Apache-2.0
import {
  CONTENT_DIGEST_RE,
  ML_DSA_87_ALG,
  PROVIDER_ID,
  canonicalBytes,
  contentDigestOfSync,
  createMlDsa87Provider,
  isForbiddenSignatureAlgorithm,
  parseDigest,
  payloadDigest,
  readSignatureEnvelope,
  signWithMlDsa87,
  type AuthorRef,
  type ContentDigest,
  type MlDsa87PublicKey,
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

export interface RecordSetPlanOptions {
  readonly from: RecordSetSourceInput;
  /** Sheet ids or numbers, in issue order. Omitted: every sheet in binding order. Empty: none, which can't be issued. */
  readonly sheets?: readonly string[];
  /** The project name the title blocks print. It is part of each page's fingerprint. Default "". */
  readonly projectName?: string;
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
}

const PLAN_KEYS = new Set(["from", "sheets", "projectName"]);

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
  return { source, projectName, modelRevision: model.revision, sheets, missing, problems, ready: problems.length === 0 && sheets.length > 0 };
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

/** Why a record set signature with `alg` is refused for new work, in words. */
export function recordSetAlgorithmWords(alg: string): string {
  if (isForbiddenSignatureAlgorithm(alg)) return `"${alg}" signatures aren't accepted on record sets: neither CNSA 2.0 nor CNSA 1.0 approves it. Sign with ${ML_DSA_87_ALG}.`;
  return `Record sets are signed with ${ML_DSA_87_ALG} only in this release; "${alg}" isn't taken. The interim P-384 path, with a server-side ${ML_DSA_87_ALG} counter-signature, isn't built yet.`;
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

export interface RecordSetCheck {
  readonly status: RecordSetStatus;
  /** The envelope's algorithm, or null when unsigned or unreadable. */
  readonly alg: string | null;
  readonly signer: { readonly subject: string; readonly displayName?: string } | null;
  readonly keyId: string | null;
  readonly signedAt: string | null;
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
  /** The public keys this check trusts, each bound to one person. Omitted or empty: the signature can't be checked. */
  readonly trustedKeys?: readonly MlDsa87PublicKey[];
  /** Web Crypto with ML-DSA-87. Absent: the runtime's. */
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
  const empty = { alg: null, signer: null, keyId: null, signedAt: null, manifestDigest: null, pages: [], changedPages: [], extraPages: [] };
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
    return { status: pagesBroken ? "broken" : "unsigned", alg: null, signer: null, keyId: null, signedAt: null, ...base, reasons };
  }
  const env = readSignatureEnvelope(envelope);
  if (!env.ok) return { status: "broken", alg: null, signer: null, keyId: null, signedAt: null, ...base, reasons: [...reasons, `The signature can't be read: ${env.reason}`] };
  const e = env.value;
  const signed = { alg: e.alg, signer: null, keyId: e.keyId, signedAt: e.signedAt ?? null, ...base };
  if (e.alg.trim().toLowerCase() !== ML_DSA_87_ALG) return { status: "broken", ...signed, reasons: [...reasons, recordSetAlgorithmWords(e.alg)] };
  if (e.signer.kind !== "person") return { status: "broken", ...signed, reasons: [...reasons, "Only people sign a record set; this signature names someone who isn't a person."] };
  if (e.payloadDigest !== payloadDigest(payload)) return { status: "broken", ...signed, reasons: [...reasons, "The record set changed since it was signed: the signature is over other bytes."] };
  const keys = options.trustedKeys ?? [];
  if (keys.length === 0) return { status: pagesBroken ? "broken" : "unverifiable", ...signed, reasons: [...reasons, "No trusted keys were given, so the signature couldn't be checked."] };
  let outcome;
  try {
    const provider = createMlDsa87Provider(keys, { ...(PROVIDER_ID.test(e.provider) ? { id: e.provider } : {}), ...(options.subtle !== undefined ? { subtle: options.subtle } : {}) });
    outcome = await provider.verify(e, payload);
  } catch (err) {
    return { status: pagesBroken ? "broken" : "unverifiable", ...signed, reasons: [...reasons, `The trusted keys can't be used: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (outcome.status === "invalid") return { status: "broken", ...signed, reasons: [...reasons, outcome.reason] };
  if (outcome.status === "unverifiable") return { status: pagesBroken ? "broken" : "unverifiable", ...signed, reasons: [...reasons, outcome.reason] };
  if (outcome.status !== "valid") return { status: "broken", ...signed, reasons: [...reasons, "The signature didn't check."] };
  const { subject, displayName } = outcome.signer;
  const signer = { subject, ...(displayName ? { displayName } : {}) };
  return { status: pagesBroken ? "broken" : "signed", ...signed, signer, reasons };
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
  const recordName = issued ? issued.name : "Planned, not issued";
  const recordDigest = issued ? short(recordSetDigest(issued)) : "—";
  const sigWords = !issued ? "None (only an issued set is signed)" : !env ? "UNSIGNED" : !e ? "UNREADABLE" : e.alg.toUpperCase();
  lines.push(`${recordName} | ${recordSetSourceWords(record.source)} | ${record.modelRevision} | ${recordDigest} | ${sigWords} | ${e ? (e.signer.displayName ?? e.signer.subject) : "—"} | ${e ? short(e.keyId) : "—"}`);
  let status: string;
  if (changed.length > 0) status = `CHANGED SINCE RECORD: ${changed.map((c) => `${c.number} (${LIVE_WORDS[c.status].toLowerCase()})`).join(", ")}.`;
  else if (!issued) status = `PLANNED: ${record.sheets.length} sheet${record.sheets.length === 1 ? "" : "s"} print as planned. Not issued, not signed.`;
  else if (!env) status = "UNSIGNED: every sheet prints as recorded; the record set carries no signature.";
  else if (!e) status = "BROKEN: the attached signature can't be read.";
  else if (e.alg.trim().toLowerCase() !== ML_DSA_87_ALG) status = `BROKEN: ${recordSetAlgorithmWords(e.alg)}`;
  else if (e.payloadDigest !== payloadDigest(recordSetPayload(issued))) status = "BROKEN: the record changed since it was signed.";
  else status = "SIGNATURE ATTACHED over this record; every sheet prints as recorded. Check it with documents.verifyRecordSet and the signer's trusted key.";
  lines.push(`Status: ${status}`);
  lines.push("Signing applies to the issued record set only, never to the live model. New record sets are signed with ML-DSA-87.");
  const deps = record.sheets.map((s) => asElementId(s.sheetId)).sort();
  return { text: lines.join("\n"), unresolved: [], dependsOn: deps };
}

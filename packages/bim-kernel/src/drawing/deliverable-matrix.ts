// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { contentDigestOfSync } from "../authorship/content-digest";
import type { AuthorRef } from "../authorship/types";
import { CONTENT_DIGEST_RE, documentEvidenceOf, type DocumentEvidenceAnchor } from "../graph/document-evidence";
import type { ModelState } from "../types";
import { RECORD_SET_KIND, readRecordSetManifest, type RecordSetManifest } from "./record-set-format";

export type DeliverableKind = "sheet" | "calculation" | "report" | "editable";
export type DeliverableStatus = "missing" | "waived" | "received" | "reviewed" | "signed";
export type DeliverableTarget = "received" | "reviewed" | "signed";

export interface DeliverableScope {
  readonly phase: string;
  readonly discipline: string;
  readonly deliverable: string;
}

export interface DeliverableRequirement {
  readonly id: string;
  readonly label: string;
  readonly kind: DeliverableKind;
  readonly requiredStanding: DeliverableTarget;
  /** A known native sheet id, held apart from evidence that the file was received. */
  readonly sheetId?: string;
}

export interface DeliverableTemplate {
  readonly id: string;
  readonly version: string;
  readonly rules: readonly {
    readonly phases: readonly string[];
    readonly disciplines: readonly string[];
    readonly requirements: readonly DeliverableRequirement[];
  }[];
  /** A documented exception applies only to its exact generated row. */
  readonly waivers?: readonly (DeliverableScope & { readonly decisionRef: string; readonly reason: string })[];
}

export interface DeliverableArtifact {
  readonly sourceId: string;
  readonly revision: string;
  readonly digest: string;
}

export interface DeliverableReceipt extends DeliverableScope {
  readonly artifact: DeliverableArtifact;
  /** A receipt or issued-file id, not an assertion that somebody signed. */
  readonly receiptRef: string;
  /** A sheet id carried by a native receipt. An external file need not have one. */
  readonly sheetId?: string;
  /** Optional verified source-document anchor (PDF page region, image region, or worksheet cells). */
  readonly evidence?: DocumentEvidenceAnchor;
}

export interface DeliverableReview extends DeliverableScope {
  readonly artifact: DeliverableArtifact;
  readonly reviewRef: string;
}

export interface DeliverableEvidence {
  /** Exactly one current report/file receipt for any generated row. */
  readonly receipts?: readonly DeliverableReceipt[];
  readonly reviews?: readonly DeliverableReview[];
}

/** The read-only subset of an existing drawing-set issue manifest or an issued record-set manifest. */
export type IssuedDeliverableSheetManifest =
  | {
      readonly kind: "drawing_set";
      readonly issueId: string;
      readonly modelId: string;
      readonly modelRevision: number;
      readonly sheetFiles?: readonly { readonly sheetId: string; readonly file: string; readonly sha256: string; readonly sha512?: string }[];
    }
  | RecordSetManifest;

/**
 * Read the existing issued page's fingerprint (from either a drawing-set issue
 * manifest or a record-set manifest). The caller supplies the retained
 * manifest and a digest measured from its file. An issue is not a signature.
 */
export function issuedSheetDeliverableReceipt(
  scope: DeliverableScope,
  manifest: IssuedDeliverableSheetManifest,
  file: { readonly modelId: string; readonly sheetId: string; readonly digest: string; readonly sourceId?: string },
): DeliverableReceipt {
  if (manifest.kind === RECORD_SET_KIND) {
    const read = readRecordSetManifest(manifest);
    if (!read.ok) throw new Error(read.reason);
    const m = read.value;
    if (m.modelId !== file.modelId || !Number.isSafeInteger(m.modelRevision) || m.modelRevision < 0) {
      throw new Error("Choose an issued record set for this exact model.");
    }
    named(file.sheetId, "the exact sheet");
    const rows = m.sheets.filter((row) => row.sheetId === file.sheetId);
    const row = rows[0];
    if (rows.length !== 1 || !row || !CONTENT_DIGEST_RE.test(row.pdfDigest) || row.pdfDigest.startsWith("sha256:") || row.pdfDigest !== file.digest) {
      throw new Error("The file doesn't match one exact issued sheet in this record set manifest.");
    }
    const sourceId = file.sourceId ?? `${row.number}.pdf`;
    named(sourceId, "the issued page's filename");
    const manifestDigest = contentDigestOfSync(canonicalBytes(m), "sha512");
    return {
      ...scopeOf(scope),
      receiptRef: manifestDigest,
      sheetId: file.sheetId,
      artifact: { sourceId, revision: row.revision ?? String(m.modelRevision), digest: file.digest },
    };
  }
  if (manifest.kind !== "drawing_set" || manifest.modelId !== file.modelId || !Number.isSafeInteger(manifest.modelRevision) || manifest.modelRevision < 0) {
    throw new Error("Choose an issued drawing set for this exact model.");
  }
  named(manifest.issueId, "the drawing set's issue id");
  named(file.sheetId, "the exact sheet");
  const rows = manifest.sheetFiles?.filter((row) => row.sheetId === file.sheetId) ?? [];
  const row = rows[0];
  const matchesSha256 = Boolean(row && /^[a-f0-9]{64}$/.test(row.sha256) && `sha256:${row.sha256}` === file.digest);
  const matchesSha512 = Boolean(row?.sha512 && /^[a-f0-9]{128}$/.test(row.sha512) && `sha512:${row.sha512}` === file.digest);
  if (rows.length !== 1 || !row || (!matchesSha256 && !matchesSha512)) {
    throw new Error("The file doesn't match one exact issued sheet in this manifest.");
  }
  named(row.file, "the issued page's filename");
  return { ...scopeOf(scope), receiptRef: manifest.issueId, sheetId: file.sheetId,
    artifact: { sourceId: row.file, revision: String(manifest.modelRevision), digest: file.digest } };
}

export interface DeliverableApprovalBinding {
  readonly modelId: string;
  readonly templateDigest: string;
  readonly scope: DeliverableScope;
  readonly artifact: DeliverableArtifact;
}

export interface VerifiedDeliverableApproval extends DeliverableApprovalBinding {
  readonly approvalRef: string;
  readonly signer: AuthorRef;
  /** Verified signature algorithm (e.g. "ml-dsa-87" or "es384+ml-dsa-87"), when resolved from a signed record set. */
  readonly alg?: string;
  /** `sha512:` digest of the signed record-set manifest, when resolved from a signed record set. */
  readonly manifestDigest?: string;
}

/** A trusted host resolves existing, authorized sign-offs for an exact current artifact. A JSON input cannot provide this authority. */
export type DeliverableApprovalLookup = (binding: DeliverableApprovalBinding) => VerifiedDeliverableApproval | null;

export interface DeliverableRow extends DeliverableScope {
  readonly label: string;
  readonly kind: DeliverableKind;
  readonly status: DeliverableStatus;
  readonly requiredStanding: DeliverableTarget;
  readonly requiredAction: "obtain" | "review" | "sign" | null;
  readonly sheet: { readonly id: string; readonly number: string } | null;
  readonly receipt?: DeliverableReceipt;
  readonly reviewRef?: string;
  readonly staleReviewRefs: readonly string[];
  readonly waiver?: { readonly decisionRef: string; readonly reason: string };
  readonly approval?: {
    readonly approvalRef: string;
    readonly signer: AuthorRef;
    readonly alg?: string;
    readonly manifestDigest?: string;
  };
}

export interface DeliverableMatrix {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly template: { readonly id: string; readonly version: string; readonly digest: string };
  readonly rows: readonly DeliverableRow[];
  readonly counts: Readonly<Record<DeliverableStatus, number>>;
  readonly outstanding: readonly DeliverableScope[];
  /** This reports input evidence, never authority to release an issue. */
  readonly approvalsChecked: boolean;
}

const digestOf = (value: unknown) => payloadDigest(canonicalBytes(value));
const rowKey = ({ phase, discipline, deliverable }: DeliverableScope) => JSON.stringify([phase, discipline, deliverable]);
const scopeOf = ({ phase, discipline, deliverable }: DeliverableScope): DeliverableScope => ({ phase, discipline, deliverable });
const artifactOf = ({ sourceId, revision, digest }: DeliverableArtifact): DeliverableArtifact => ({ sourceId, revision, digest });
const sameArtifact = (a: DeliverableArtifact, b: DeliverableArtifact) => a.sourceId === b.sourceId && a.revision === b.revision && a.digest === b.digest;
const statuses = ["missing", "waived", "received", "reviewed", "signed"] as const;
const approvalStandings = ["received", "reviewed", "signed"] as const;
const kinds = ["sheet", "calculation", "report", "editable"] as const;
const word = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 240 &&
  value.trim() === value && !/\p{Cc}/u.test(value);

function named(value: unknown, what: string): asserts value is string {
  if (!word(value)) throw new Error(`Name ${what} before building the deliverable matrix.`);
}

function validateArtifact(artifact: DeliverableArtifact): void {
  named(artifact?.sourceId, "an artifact source");
  named(artifact.revision, "the artifact revision");
  if (typeof artifact.digest !== "string" || !CONTENT_DIGEST_RE.test(artifact.digest)) throw new Error("Pin the artifact with a complete sha256, sha384, or sha512 digest.");
}

function normalize(template: DeliverableTemplate) {
  named(template.id, "the deliverable template");
  named(template.version, "the deliverable template version");
  const requirements = new Map<string, { readonly scope: DeliverableScope; readonly requirement: DeliverableRequirement }>();
  for (const rule of template.rules) {
    if (!rule.phases.length || !rule.disciplines.length || !rule.requirements.length) throw new Error("Each deliverable rule needs a phase, a discipline and at least one deliverable.");
    for (const phase of rule.phases) for (const discipline of rule.disciplines) for (const req of rule.requirements) {
      named(phase, "the phase");
      named(discipline, "the discipline");
      named(req.id, "the deliverable");
      named(req.label, "the deliverable label");
      if (!kinds.includes(req.kind) || !approvalStandings.includes(req.requiredStanding)) throw new Error(`Choose a known deliverable kind and required standing for ${req.id}.`);
      if (req.sheetId !== undefined) {
        named(req.sheetId, "the native sheet id");
        if (req.kind !== "sheet") throw new Error("A native sheet link belongs on a sheet deliverable.");
      }
      const scope = { phase, discipline, deliverable: req.id };
      const key = rowKey(scope);
      if (requirements.has(key)) throw new Error(`Two template rules declare ${phase} / ${discipline} / ${req.id}. Declare that row once.`);
      if (requirements.size >= 3000) throw new Error("The template expands to over 3000 rows. Split it by project phase.");
      const { id, label, kind, requiredStanding, sheetId } = req;
      requirements.set(key, { scope, requirement: { id, label, kind, requiredStanding, ...(sheetId === undefined ? {} : { sheetId }) } });
    }
  }
  if (!requirements.size) throw new Error("The deliverable template has no expected rows.");
  const waivers = new Map<string, NonNullable<DeliverableRow["waiver"]>>();
  for (const waiver of template.waivers ?? []) {
    const key = rowKey(waiver);
    if (!requirements.has(key) || waivers.has(key)) throw new Error("A waiver must name one declared phase, discipline and deliverable, once.");
    named(waiver.decisionRef, "the waiver's decision reference");
    named(waiver.reason, "why the deliverable was waived");
    waivers.set(key, { decisionRef: waiver.decisionRef, reason: waiver.reason });
  }
  const rows = [...requirements].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { requirements, rows, waivers, digest: digestOf({ id: template.id, version: template.version, rows: rows.map(([key, row]) =>
    ({ ...row, ...(waivers.has(key) ? { waiver: waivers.get(key) } : {}) })) }) };
}

function requiredAction(status: DeliverableStatus, target: DeliverableTarget): DeliverableRow["requiredAction"] {
  if (status === "waived" || statuses.indexOf(status) >= statuses.indexOf(target)) return null;
  return status === "missing" ? "obtain" : status === "received" ? "review" : "sign";
}

/** Compare declared requirements against exact receipts. Neither this view nor a printed matrix authorizes issue. */
export function buildDeliverableMatrix(
  model: Pick<ModelState, "modelId" | "revision" | "elements">,
  template: DeliverableTemplate,
  evidence: DeliverableEvidence = {},
  verifiedApproval?: DeliverableApprovalLookup,
): DeliverableMatrix {
  const { requirements, rows, waivers, digest } = normalize(template);
  const receipts = new Map<string, DeliverableReceipt>();
  for (const receipt of evidence.receipts ?? []) {
    const key = rowKey(receipt);
    const declared = requirements.get(key);
    if (!declared || receipts.has(key)) throw new Error("Each receipt must name one declared row, with only one current receipt per row.");
    validateArtifact(receipt.artifact);
    named(receipt.receiptRef, "the receipt reference");
    const sheetId = receipt.sheetId;
    if (sheetId !== undefined) {
      named(sheetId, "the receipt's native sheet");
      const expected = declared.requirement;
      if (expected.kind !== "sheet" || (expected.sheetId !== undefined && expected.sheetId !== sheetId)) {
        throw new Error("The native issue receipt is for a different sheet or kind than this deliverable.");
      }
    }
    let evidenceAnchor: DocumentEvidenceAnchor | undefined;
    if (receipt.evidence !== undefined) {
      const checkedEvidence = documentEvidenceOf(receipt.evidence);
      if (!checkedEvidence) throw new Error("Give each deliverable receipt a valid document evidence anchor.");
      if (checkedEvidence.digest !== receipt.artifact.digest) throw new Error("A deliverable receipt's document locator must point to the exact received file digest.");
      evidenceAnchor = checkedEvidence;
    }
    receipts.set(key, {
      ...scopeOf(receipt),
      artifact: artifactOf(receipt.artifact),
      receiptRef: receipt.receiptRef,
      ...(sheetId === undefined ? {} : { sheetId }),
      ...(evidenceAnchor ? { evidence: evidenceAnchor } : {}),
    });
  }
  const reviews = new Map<string, DeliverableReview[]>();
  const reviewRefs = new Set<string>();
  for (const review of evidence.reviews ?? []) {
    const key = rowKey(review);
    if (!requirements.has(key)) throw new Error("A review must name one declared phase, discipline and deliverable.");
    validateArtifact(review.artifact);
    named(review.reviewRef, "the review reference");
    const refKey = JSON.stringify([key, review.reviewRef]);
    if (reviewRefs.has(refKey)) throw new Error("A review reference may appear only once for a deliverable.");
    reviewRefs.add(refKey);
    const list = reviews.get(key) ?? [];
    if (!reviews.has(key)) reviews.set(key, list);
    list.push({ ...scopeOf(review), artifact: artifactOf(review.artifact), reviewRef: review.reviewRef });
  }
  const view: DeliverableRow[] = [];
  for (const [key, { scope, requirement }] of rows) {
    const { label, kind, requiredStanding, sheetId } = requirement;
    const native = sheetId === undefined ? undefined : model.elements[sheetId];
    const sheet = native?.kind === "sheet" && !native.deleted ? { id: String(native.id), number: native.number } : null;
    const receipt = receipts.get(key);
    const waiver = waivers.get(key);
    const scopedReviews = reviews.get(key) ?? [];
    const matches = (review: DeliverableReview) => receipt !== undefined && sameArtifact(review.artifact, receipt.artifact);
    const review = scopedReviews.find(matches);
    const binding = receipt ? { modelId: model.modelId, templateDigest: digest, scope, artifact: receipt.artifact } : undefined;
    const checked = !waiver && binding && verifiedApproval ? verifiedApproval(binding) : null;
    if (checked && (!binding || checked.modelId !== binding.modelId || checked.templateDigest !== digest || rowKey(checked.scope) !== key ||
      !sameArtifact(checked.artifact, binding.artifact) || checked.signer.kind !== "person" || !word(checked.approvalRef))) {
      throw new Error(`The verified approval did not identify this exact model, template, row and artifact for ${label}.`);
    }
    const status: DeliverableStatus = waiver ? "waived" : checked ? "signed" : review ? "reviewed" : receipt ? "received" : "missing";
    view.push({ ...scope, label, kind, status, requiredStanding, requiredAction: requiredAction(status, requiredStanding), sheet,
      ...(receipt ? { receipt } : {}), ...(review ? { reviewRef: review.reviewRef } : {}), ...(waiver ? { waiver } : {}),
      staleReviewRefs: scopedReviews.filter((item) => !matches(item)).map((item) => item.reviewRef),
      ...(checked
        ? {
            approval: {
              approvalRef: checked.approvalRef,
              signer: checked.signer,
              ...(checked.alg ? { alg: checked.alg } : {}),
              ...(checked.manifestDigest ? { manifestDigest: checked.manifestDigest } : {}),
            },
          }
        : {}) });
  }
  const counts = { missing: 0, waived: 0, received: 0, reviewed: 0, signed: 0 };
  for (const row of view) counts[row.status] += 1;
  return { modelId: model.modelId, modelRevision: model.revision, template: { id: template.id, version: template.version, digest }, rows: view, counts,
    outstanding: view.filter((row) => row.requiredAction !== null).map(scopeOf), approvalsChecked: verifiedApproval !== undefined };
}

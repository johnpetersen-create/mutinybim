// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CONTENT_DIGEST_RE, readSignatureEnvelope, type SignatureEnvelopeJson } from "../authorship";

/**
 * The stored shape of a record set (#2294): the draft a plan becomes, the
 * manifest the responsible person signs, and the record set check table a
 * sheet carries. Shapes and readers only (no drawing imports), so command
 * schemas that hold a record set stay light. The work is in record-set.ts.
 */

export const RECORD_SET_KIND = "mutiny.record_set";
export const RECORD_SET_DRAFT_KIND = "mutiny.record_set_draft";
export const RECORD_SET_FORMAT = 1;
/** As many sheets as one drawing set issue takes. */
export const RECORD_SET_MAX_SHEETS = 256;

export class RecordSetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordSetError";
  }
}

/** Where the record set comes from: the as-built copy, or a named saved version. */
export type RecordSetSource = { readonly kind: "as_built" } | { readonly kind: "version"; readonly name: string };
/** `"as_built"` or `{ version: "<saved version name>" }`. */
export type RecordSetSourceInput = "as_built" | { readonly version: string };

/** One sheet of a record set, as it printed when planned. */
export interface RecordSetSheet {
  readonly sheetId: string;
  readonly number: string;
  readonly title: string;
  /** The sheet's last revision number, or null when it has none. */
  readonly revision: string | null;
  /** `sha384:` of what the sheet prints (`sheetPrintHash`). */
  readonly pageFingerprint: string;
}

/** A plan as a sheet table stores it: what the record set would hold. Not issued, never signed. */
export interface RecordSetDraft {
  readonly kind: typeof RECORD_SET_DRAFT_KIND;
  readonly v: typeof RECORD_SET_FORMAT;
  readonly source: RecordSetSource;
  readonly projectName: string;
  readonly modelRevision: number;
  readonly sheets: readonly RecordSetSheet[];
}

/** One issued sheet: as planned, with its issued PDF's digest. */
export interface RecordSetIssuedSheet extends RecordSetSheet {
  /** `sha384:` or `sha512:` of the sheet's issued PDF. */
  readonly pdfDigest: string;
}

/** Optional metrics package or milestone series bound into an issued record set (#2298). */
export interface RecordSetMetricsAttachment {
  readonly format: "mutinybim.metrics-package" | "mutinybim.metrics-package-series";
  readonly setId: string;
  readonly setDigest: string;
  readonly modelId: string;
  readonly revision: number;
  /** `sha512:` digest of the canonical metrics package or series (`digest`). */
  readonly payloadDigest: string;
  /** For a single metrics package: its `valuesDigest` (`sha512:`). */
  readonly valuesDigest?: string;
  /** For a milestone series: how many milestones it covers. */
  readonly milestones?: number;
}

/** What the responsible person signs. Its canonical bytes (`recordSetPayload`) are the signed bytes. */
export interface RecordSetManifest {
  readonly kind: typeof RECORD_SET_KIND;
  readonly v: typeof RECORD_SET_FORMAT;
  readonly purpose: "record";
  readonly name: string;
  readonly source: RecordSetSource;
  readonly modelId: string;
  readonly modelRevision: number;
  readonly projectName: string;
  readonly issuedAt: string;
  readonly sheets: readonly RecordSetIssuedSheet[];
  readonly metricsReport?: RecordSetMetricsAttachment;
}

/** ISO 8601 date and time, as signature envelopes take it. */
export const RECORD_SET_ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const id = z.string().min(1).max(200);
const digestText = z.string().regex(CONTENT_DIGEST_RE);
// Stored names are part of the signed bytes. Validate without normalizing.
const storedName = z.string().max(200).refine((name) => name.trim().length > 0);
const sourceSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("as_built") }),
  z.looseObject({ kind: z.literal("version"), name: storedName }),
]);
const sheetSchema = z
  .object({ sheetId: id, number: z.string().min(1).max(40), title: z.string().max(400), revision: z.string().max(40).nullable(), pageFingerprint: digestText })
  .strict();

export const recordSetDraftSchema = z
  .object({
    kind: z.literal(RECORD_SET_DRAFT_KIND),
    v: z.literal(RECORD_SET_FORMAT),
    source: sourceSchema,
    projectName: z.string().max(200),
    modelRevision: z.number().int().min(0),
    sheets: z.array(sheetSchema).min(1).max(RECORD_SET_MAX_SHEETS).readonly(),
  })
  .strict();

const metricsAttachmentSchema = z.looseObject({
  format: z.enum(["mutinybim.metrics-package", "mutinybim.metrics-package-series"]),
  setId: z.string().min(1).max(64),
  setDigest: digestText,
  modelId: id,
  revision: z.number().int().min(0),
  payloadDigest: digestText,
  valuesDigest: digestText.optional(),
  milestones: z.number().int().min(1).max(12).optional(),
});

// Retain additions at every level so canonical signing and verification
// include fields introduced by a newer producer of this manifest version.
export const recordSetManifestSchema = z
  .looseObject({
    kind: z.literal(RECORD_SET_KIND),
    v: z.literal(RECORD_SET_FORMAT),
    purpose: z.literal("record"),
    name: storedName,
    source: sourceSchema,
    modelId: id,
    modelRevision: z.number().int().min(0),
    projectName: z.string().max(200),
    issuedAt: z.string().regex(RECORD_SET_ISO_TIME),
    sheets: z.array(z.looseObject({ ...sheetSchema.shape, pdfDigest: digestText })).min(1).max(RECORD_SET_MAX_SHEETS).readonly(),
    metricsReport: metricsAttachmentSchema.optional(),
  });

function duplicateSheet(sheets: readonly { readonly sheetId: string; readonly number: string }[]): string | null {
  const seen = new Set<string>();
  for (const s of sheets) {
    if (seen.has(s.sheetId)) return s.number;
    seen.add(s.sheetId);
  }
  return null;
}

/** Read a manifest from JSON: the value, or why it isn't a record set manifest. */
export function readRecordSetManifest(value: unknown): { readonly ok: true; readonly value: RecordSetManifest } | { readonly ok: false; readonly reason: string } {
  const parsed = recordSetManifestSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, reason: `This isn't a record set manifest: ${issue?.path.join(".") || "the value"} ${issue?.message ?? "doesn't read"}.` };
  }
  const twice = duplicateSheet(parsed.data.sheets);
  if (twice) return { ok: false, reason: `This record set lists sheet ${twice} twice.` };
  return { ok: true, value: parsed.data as RecordSetManifest };
}

/** What a record set check table shows: a planned set (draft) or an issued one (manifest), and the issued set's signature as the host wrote it. */
export interface RecordSetTableSpec {
  readonly kind: "record_set";
  readonly record: RecordSetDraft | RecordSetManifest;
  /** The envelope the host signed the manifest with (wire form). Only with a manifest. Shown on the sheet, checked by `verifyRecordSet`. */
  readonly signature?: SignatureEnvelopeJson;
}

const signatureSchema = z.custom<SignatureEnvelopeJson>((value) => readSignatureEnvelope(value).ok, { message: "isn't a signature envelope" });

export const recordSetTableInputSchema = z
  .object({ kind: z.literal("record_set"), record: z.union([recordSetDraftSchema, recordSetManifestSchema]), signature: signatureSchema.optional() })
  .strict()
  .superRefine((value, ctx) => {
    if (value.signature !== undefined && value.record.kind !== RECORD_SET_KIND) ctx.addIssue({ code: "custom", path: ["signature"], message: "only an issued record set (a manifest) carries a signature" });
    const twice = duplicateSheet(value.record.sheets);
    if (twice) ctx.addIssue({ code: "custom", path: ["record", "sheets"], message: `lists sheet ${twice} twice` });
  });

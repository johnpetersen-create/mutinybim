// SPDX-License-Identifier: Apache-2.0
import {
  RecordSetError,
  assertRecordSetOptions,
  blockTableInputSchema,
  recordSetDraft,
  recordSetPlan,
  sheetReferenceMatches,
  verifyRecordSet,
  type MlDsa87PublicKey,
  type P384PublicKey,
  type RecordSetCheck,
  type RecordSetDraft,
  type RecordSetManifest,
  type RecordSetPlan,
  type RecordSetPlanOptions,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onCompleteWorking, onWorking } from "./working";

/**
 * Record sets (#2294): plan, show and check an as-built record set. A script
 * never holds a key and never signs. The responsible person's host signs the
 * issued set with ML-DSA-87; a script plans it, places the live check on a
 * sheet, and verifies an issued set against trusted public keys.
 */

export type { RecordSetCheck, RecordSetManifest, RecordSetPlan, RecordSetPlanOptions };

/** `documents.recordSetPlan`: the sheets, each page's sha384 fingerprint as it prints now, and what stops the issue. Reads the whole model. */
export function recordSetPlanRead(ctx: ScriptContext, options: RecordSetPlanOptions): RecordSetPlan {
  try {
    assertRecordSetOptions(options);
  } catch (err) {
    throw new ScriptRunError(`documents.recordSetPlan: ${err instanceof Error ? err.message : String(err)}`);
  }
  return onCompleteWorking(
    ctx,
    "documents.recordSetPlan",
    (model) => {
      try {
        return recordSetPlan(model, options);
      } catch (err) {
        throw new ScriptRunError(`documents.recordSetPlan: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    "documents.recordSetPlan fingerprints each sheet as it prints, which reads the whole model. Set reads: { all: true } and run the script again.",
  );
}

export interface RecordSetCheckInput {
  /** The sheet the check goes on (id or number). It can't be one of the record set's own sheets. */
  readonly sheet: string;
  /** A ready plan (stored as a draft), or an issued manifest. */
  readonly record: RecordSetPlan | RecordSetDraft | RecordSetManifest;
  /** The envelope the host signed the manifest with. Only with a manifest. */
  readonly signature?: unknown;
  /** Where on the sheet, paper mm. Default { x: 40, y: 60 }. */
  readonly at?: { readonly x: number; readonly y: number };
  readonly id?: string;
}

const CHECK_KEYS = new Set(["sheet", "record", "signature", "at", "id"]);

/** `documents.recordSetCheck`: place a live record set check table on a sheet. Returns the block's id. */
export function recordSetCheck(ctx: ScriptContext, input: RecordSetCheckInput): string {
  const helper = "documents.recordSetCheck";
  if (input === null || typeof input !== "object") throw new ScriptRunError(`${helper}: give { sheet, record }.`);
  const unknown = Object.keys(input).filter((k) => !CHECK_KEYS.has(k));
  if (unknown.length > 0) throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use sheet, record, signature, at or id.`);
  const record = input.record as RecordSetPlan | RecordSetDraft | RecordSetManifest;
  let stored: RecordSetDraft | RecordSetManifest;
  if (record && typeof record === "object" && !("kind" in record) && "ready" in record) {
    try {
      stored = recordSetDraft(record);
    } catch (err) {
      throw new ScriptRunError(`${helper}: ${err instanceof RecordSetError ? err.message : String(err)}`);
    }
  } else stored = record as RecordSetDraft | RecordSetManifest;
  const table = blockTableInputSchema.safeParse({ kind: "record_set", record: stored, ...(input.signature !== undefined ? { signature: input.signature } : {}) });
  if (!table.success) throw new ScriptRunError(`${helper}: the record doesn't read (${table.error.issues[0]?.path.join(".")}: ${table.error.issues[0]?.message}). Pass a plan from documents.recordSetPlan or an issued manifest.`);
  const sheetId = onWorking(ctx, helper, (model) => {
    const matches = sheetReferenceMatches(model, input.sheet);
    if (matches.length !== 1 || !matches[0]) throw new ScriptRunError(`${helper}: no single sheet "${input.sheet}".`);
    return matches[0].id as string;
  });
  if (stored.sheets.some((s) => s.sheetId === sheetId)) throw new ScriptRunError(`${helper}: put the check on a sheet the record set doesn't hold.`);
  const itemId = input.id ?? ctx.id("record-set-check");
  ctx.edit({
    type: "add_field_block",
    itemId,
    sheetId,
    at: input.at ?? { x: 40, y: 60 },
    textSize: 2.4,
    block: { title: "RECORD SET CHECK", template: "Record set check", table: table.data },
  });
  return itemId;
}

export interface RecordSetVerifyInput {
  /** The ML-DSA-87 public keys to trust, each bound to one person. Omitted or empty: the signature reads unverifiable. */
  readonly trustedKeys?: readonly MlDsa87PublicKey[];
  /** Trusted interim P-384 public keys, used when verifying an `es384` envelope paired with an `ml-dsa-87` counter-signature. */
  readonly trustedInterimKeys?: readonly P384PublicKey[];
  /** Trusted ML-DSA-87 counter-signing public keys (defaults to `trustedKeys` when omitted). */
  readonly trustedCounterSignKeys?: readonly MlDsa87PublicKey[];
  /** Optional metrics package or milestone series payload to check against `manifest.metricsReport` when attached. */
  readonly metricsPayload?: unknown;
}

const VERIFY_KEYS = new Set(["trustedKeys", "trustedInterimKeys", "trustedCounterSignKeys", "metricsPayload"]);

/** `documents.verifyRecordSet`: signed, unsigned, broken (with the pages that changed) or unverifiable. Needs no model. */
export async function verifyRecordSetRead(manifest: unknown, pdfDigests: unknown, envelope: unknown, options: RecordSetVerifyInput = {}): Promise<RecordSetCheck> {
  if (options === null || typeof options !== "object") throw new ScriptRunError("documents.verifyRecordSet: options must be an object ({ trustedKeys, trustedInterimKeys, trustedCounterSignKeys, metricsPayload }).");
  const unknown = Object.keys(options).filter((k) => !VERIFY_KEYS.has(k));
  if (unknown.length > 0) throw new ScriptRunError(`documents.verifyRecordSet: ${unknown.join(", ")} isn't an option; use trustedKeys, trustedInterimKeys, trustedCounterSignKeys or metricsPayload.`);
  if (options.trustedKeys !== undefined && !Array.isArray(options.trustedKeys)) throw new ScriptRunError("documents.verifyRecordSet: trustedKeys must be a list of { subject, keyId, publicKey }.");
  if (options.trustedInterimKeys !== undefined && !Array.isArray(options.trustedInterimKeys)) throw new ScriptRunError("documents.verifyRecordSet: trustedInterimKeys must be a list of { subject, keyId, publicKey }.");
  if (options.trustedCounterSignKeys !== undefined && !Array.isArray(options.trustedCounterSignKeys)) throw new ScriptRunError("documents.verifyRecordSet: trustedCounterSignKeys must be a list of { subject, keyId, publicKey }.");
  return verifyRecordSet(manifest, pdfDigests, envelope ?? null, {
    ...(options.trustedKeys ? { trustedKeys: options.trustedKeys } : {}),
    ...(options.trustedInterimKeys ? { trustedInterimKeys: options.trustedInterimKeys } : {}),
    ...(options.trustedCounterSignKeys ? { trustedCounterSignKeys: options.trustedCounterSignKeys } : {}),
    ...(options.metricsPayload !== undefined ? { metricsPayload: options.metricsPayload } : {}),
  });
}

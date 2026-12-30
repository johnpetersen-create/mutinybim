import { canonicalBytes, parseContentDigest } from "../authorship/canonical";
import { sha384Digest } from "../authorship/sha384";
import { elementsOfKind } from "../store";
import { storedField } from "../stored-record";
import { asElementId, type BimElement, type ElementId, type ModelElementBase, type ModelState } from "../types";
import type { DrawingUnderlay, UnderlayVectorData } from "./types";

/**
 * Immutable vector geometry for linked CAD (DWG/DXF) and vector PDF underlays,
 * stored in its own content-addressed `underlay_vectors` record (`underlays:vector_records`)
 * so setting changes on `drawing_underlay` (opacity, layer visibility, lock,
 * color mode, move) never rewrite or fingerprint the drawing's linework again.
 *
 * Every reader resolves linework through `resolveUnderlayVectors` (or
 * `underlayVectorsOf`), which reads both new `vectorsDigest` references and
 * legacy inline `DrawingUnderlay.vectors` without rewriting saved history. Check
 * the content once per immutable record and reuse that result across views.
 */

export const UNDERLAY_VECTORS_KIND = "underlay_vectors";
export const UNDERLAYS_VECTOR_RECORDS_FEATURE = "underlays:vector_records";

export interface UnderlayVectorsRecord extends ModelElementBase {
  readonly kind: typeof UNDERLAY_VECTORS_KIND;
  /** Content digest (`sha384:<hex>`) of `canonicalBytes(vectors)`. */
  readonly digest: string;
  readonly vectors: UnderlayVectorData;
}

export type ResolvedUnderlayVectors =
  | {
      readonly status: "ready";
      readonly vectors: UnderlayVectorData;
      readonly source: "record" | "inline";
      readonly recordId?: ElementId;
      readonly digest?: string;
    }
  | {
      readonly status: "missing";
      readonly digest: string;
      readonly recordId: ElementId;
      readonly reason: string;
    }
  | { readonly status: "none" };

export interface UnderlayTruncation {
  readonly truncated: boolean;
  readonly droppedSegments: number;
  readonly droppedTexts: number;
  /** Plain-language summary of what was omitted, or null when nothing was omitted. */
  readonly note: string | null;
}

/** Deterministic content digest (`sha384:<hex>`) of a vector payload. */
export function underlayVectorsDigest(vectors: UnderlayVectorData): string {
  return sha384Digest(canonicalBytes(vectors));
}

/** Deterministic element id for an `underlay_vectors` record from its digest. */
export function underlayVectorsId(digest: string): ElementId {
  const parsed = parseContentDigest(digest);
  if (!parsed) throw new Error(`not a content digest: ${digest}`);
  return asElementId(`uv.${parsed.alg}.${parsed.hex.slice(0, 48)}`);
}

/** Build the immutable, content-addressed `underlay_vectors` record for a vector payload. */
export function underlayVectorsRecord(vectors: UnderlayVectorData, partition?: ModelElementBase["partition"]): UnderlayVectorsRecord {
  const digest = underlayVectorsDigest(vectors);
  return {
    id: underlayVectorsId(digest),
    kind: UNDERLAY_VECTORS_KIND,
    version: 0,
    authoredRev: {},
    ...(partition ? { partition } : {}),
    digest,
    vectors,
  };
}

const checkedVectorRecords = new WeakMap<object, { readonly digest: string; readonly vectors: UnderlayVectorData } | null>();

/** Validate and read the digest and vectors carried by an `underlay_vectors` record, or null if invalid. */
export function underlayVectorsRecordData(el: object | undefined): { readonly digest: string; readonly vectors: UnderlayVectorData } | null {
  if (!el || String(storedField(el, "kind")) !== UNDERLAY_VECTORS_KIND) return null;
  const cached = checkedVectorRecords.get(el);
  if (cached !== undefined) return cached;
  const digest: unknown = storedField(el, "digest");
  if (typeof digest !== "string" || !parseContentDigest(digest)) {
    checkedVectorRecords.set(el, null);
    return null;
  }
  const vectors: unknown = storedField(el, "vectors");
  if (typeof vectors !== "object" || vectors === null) {
    checkedVectorRecords.set(el, null);
    return null;
  }
  const layers: unknown = Reflect.get(vectors, "layers");
  const segments: unknown = Reflect.get(vectors, "segments");
  const bounds: unknown = Reflect.get(vectors, "bounds");
  if (!Array.isArray(layers) || !Array.isArray(segments) || typeof bounds !== "object" || bounds === null) {
    checkedVectorRecords.set(el, null);
    return null;
  }
  // A record at the expected key can still have stale or damaged linework.
  // Never substitute those vectors for the drawing that named this digest.
  try {
    if (storedField(el, "id") !== underlayVectorsId(digest) || underlayVectorsDigest(vectors as UnderlayVectorData) !== digest) {
      checkedVectorRecords.set(el, null);
      return null;
    }
  } catch {
    checkedVectorRecords.set(el, null);
    return null;
  }
  const result = { digest, vectors: vectors as UnderlayVectorData };
  checkedVectorRecords.set(el, result);
  return result;
}

/** Whether a `DrawingUnderlay` carries vector linework (inline or by digest), even if its record is missing. */
export function underlayHasVectorSource(underlay: DrawingUnderlay): boolean {
  return underlay.vectorsDigest !== undefined || underlay.vectors !== undefined;
}

/** The `underlay_vectors` record id referenced by `underlay`, or null when inline or raster. */
export function underlayVectorsIdOf(underlay: DrawingUnderlay): ElementId | null {
  if (underlay.vectorsDigest === undefined) return null;
  if (!parseContentDigest(underlay.vectorsDigest)) return null;
  return underlayVectorsId(underlay.vectorsDigest);
}

/**
 * Single shared resolver for a `DrawingUnderlay`'s vector linework (O(1) after validation).
 * Supports both content-addressed `underlay_vectors` records (`vectorsDigest`)
 * and legacy inline `vectors`. Never silently treats a missing vector record as
 * an empty drawing: returns `{ status: "missing", reason }`.
 */
export function resolveUnderlayVectors(
  elements: Readonly<Record<string, BimElement>> | undefined,
  underlay: DrawingUnderlay,
): ResolvedUnderlayVectors {
  if (underlay.vectorsDigest !== undefined) {
    if (!parseContentDigest(underlay.vectorsDigest)) {
      return {
        status: "missing",
        digest: underlay.vectorsDigest,
        recordId: asElementId(underlay.vectorsDigest),
        reason: `The vector linework reference for "${underlay.source.name}" is not a valid content digest (${underlay.vectorsDigest}). Reload the drawing.`,
      };
    }
    const recordId = underlayVectorsId(underlay.vectorsDigest);
    const rec = elements ? elements[recordId] : undefined;
    const data = underlayVectorsRecordData(rec);
    if (data && data.digest === underlay.vectorsDigest) {
      return { status: "ready", vectors: data.vectors, source: "record", recordId, digest: data.digest };
    }
    return {
      status: "missing",
      digest: underlay.vectorsDigest,
      recordId,
      reason: `Missing vector linework for "${underlay.source.name}" (record ${recordId} is unavailable or does not match). Reload the drawing or restore the record.`,
    };
  }
  if (underlay.vectors !== undefined) {
    return { status: "ready", vectors: underlay.vectors, source: "inline" };
  }
  return { status: "none" };
}

/** Convenience accessor returning resolved `UnderlayVectorData` when ready, or null. */
export function underlayVectorsOf(
  elements: Readonly<Record<string, BimElement>> | undefined,
  underlay: DrawingUnderlay,
): UnderlayVectorData | null {
  const resolved = resolveUnderlayVectors(elements, underlay);
  return resolved.status === "ready" ? resolved.vectors : null;
}

/** Shared truncation summary for a vector payload so UI, scripts, alignment, and lint always agree. */
export function underlayTruncationOf(vectors: UnderlayVectorData | null | undefined): UnderlayTruncation {
  const droppedSegments = typeof vectors?.droppedSegments === "number" && vectors.droppedSegments > 0 ? vectors.droppedSegments : 0;
  const droppedTexts = typeof vectors?.droppedTexts === "number" && vectors.droppedTexts > 0 ? vectors.droppedTexts : 0;
  const truncated = droppedSegments > 0 || droppedTexts > 0;
  if (!truncated) return { truncated: false, droppedSegments: 0, droppedTexts: 0, note: null };
  const parts: string[] = [];
  if (droppedSegments > 0) {
    parts.push(`${droppedSegments.toLocaleString("en-US")} ${droppedSegments === 1 ? "line" : "lines"}`);
  }
  if (droppedTexts > 0) {
    parts.push(`${droppedTexts.toLocaleString("en-US")} ${droppedTexts === 1 ? "text item" : "text items"}`);
  }
  return {
    truncated: true,
    droppedSegments,
    droppedTexts,
    note: `Partial drawing: ${parts.join(" and ")} omitted at the import limit.`,
  };
}

/**
 * Which `underlay_vectors` records about to be removed by an undo or branch discard
 * must stay because another surviving `drawing_underlay` still references them.
 */
export function underlayVectorsStillNamed(
  before: ModelState["elements"],
  after: Readonly<Record<string, BimElement>>,
  going: Iterable<ElementId>,
): readonly ElementId[] {
  const candidates = new Set<ElementId>();
  for (const id of going) if (String(before[id]?.kind) === UNDERLAY_VECTORS_KIND) candidates.add(id);
  if (candidates.size === 0) return [];
  const keep = new Set<ElementId>();
  for (const u of elementsOfKind(after, "drawing_underlay")) {
    const vecId = underlayVectorsIdOf(u);
    if (vecId && candidates.has(vecId)) keep.add(vecId);
  }
  return [...keep];
}

/**
 * Refusal when `delete_elements` tries to remove an `underlay_vectors` record
 * that a surviving `drawing_underlay` still references.
 */
export function underlayVectorRecordRefusal(
  elements: Readonly<Record<string, BimElement>>,
  removed: ReadonlySet<ElementId>,
): { readonly message: string; readonly elementIds: readonly ElementId[] } | null {
  const records = [...removed].filter((id) => String(elements[id]?.kind) === UNDERLAY_VECTORS_KIND);
  if (records.length === 0) return null;
  const going = new Set<ElementId>(records);
  const naming = elementsOfKind(elements, "drawing_underlay").filter((u) => {
    if (removed.has(u.id)) return false;
    const vecId = underlayVectorsIdOf(u);
    return vecId !== null && going.has(vecId);
  });
  if (naming.length === 0) return null;
  const names = naming.slice(0, 5).map((u) => u.source.name);
  const noun = naming.length === 1 ? "linked drawing" : "linked drawings";
  const these = records.length === 1 ? "this vector record" : "these vector records";
  return {
    message: `Nothing deleted: ${naming.length} ${noun} (${names.join(", ")}${naming.length > 5 ? ", …" : ""}) still ${naming.length === 1 ? "reads its" : "read their"} linework from ${these}. Remove ${naming.length === 1 ? "that drawing" : "those drawings"} first; once none names it, the vector record may go.`,
    elementIds: [...naming.map((u) => u.id), ...records],
  };
}

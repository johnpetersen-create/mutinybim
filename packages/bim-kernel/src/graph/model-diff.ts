// SPDX-License-Identifier: Apache-2.0
/**
 * Discipline-agnostic model comparison bedrock.
 *
 * Compares two `ModelState` snapshots (or bounded `state_at` slices) and
 * classifies every added, modified, and removed record with shallow/nested
 * field-level before/after diffs. Private notes (`privateNote` / `privateNotes`)
 * are stripped fail-closed before comparison so internal firm notes can never
 * leak into branch diffs, agent review queues, or shared UIs.
 */
import { withoutPrivateNote } from "./records";
import { IFC_IMPORT_KIND } from "../import/import-record";
import type { BimElement, ModelState } from "../types";
import { isLiveElement } from "../store";
import { storedFields } from "../stored-record";

export type ElementDiffStatus = "added" | "modified" | "removed";

export interface ElementFieldDiff {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

export interface ElementRecordDiff {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly status: ElementDiffStatus;
  readonly fields: readonly ElementFieldDiff[];
}

export interface ModelDiffCounts {
  readonly added: number;
  readonly modified: number;
  readonly removed: number;
  readonly total: number;
}

export interface ModelDiffSummary {
  readonly added: readonly ElementRecordDiff[];
  readonly modified: readonly ElementRecordDiff[];
  readonly removed: readonly ElementRecordDiff[];
  readonly counts: ModelDiffCounts;
  readonly changedIds: readonly string[];
  /** True when `model.settings` (project metadata, units, catalogs) changed between snapshots. */
  readonly settingsChanged?: boolean;
  /** True when `model.connections` (run and service-link graph edges) changed between snapshots. */
  readonly connectionsChanged?: boolean;
  /** Element IDs at the endpoints of any added or removed connections. */
  readonly connectionEndpointIds?: readonly string[];
}

export interface CompareModelOptions {
  /** Optional subset of element IDs to inspect (defaults to the union of both snapshots). */
  readonly ids?: readonly string[];
  /** Maximum changed fields reported per element (defaults to 24). */
  readonly maxFieldsPerElement?: number;
}

const SKIP_KEYS = new Set([
  "id",
  "version",
  "revision",
  "authoredRev",
  "updatedAt",
  "createdAt",
  "privateNote",
  "privateNotes",
  "deleted",
]);

function recordLabel(el: BimElement): string {
  const rec = storedFields(el);
  const mark = typeof rec.mark === "string" && rec.mark.trim() ? rec.mark.trim() : "";
  const number = typeof rec.number === "string" && rec.number.trim() ? rec.number.trim() : "";
  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "";
  const title = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "";
  const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : "";
  if (mark && name) return `${mark} — ${name}`;
  if (number && name) return `${number} — ${name}`;
  return mark || number || name || title || label || el.id;
}

function formatValue(value: unknown): string {
  if (value === undefined) return "(none)";
  if (value === null) return "(empty)";
  if (typeof value === "string") return value.length > 96 ? `${value.slice(0, 93)}...` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const json = JSON.stringify(value);
    return json.length > 96 ? `${json.slice(0, 93)}...` : json;
  } catch {
    return String(value);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rawValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function collectFieldDiffs(
  before: unknown,
  after: unknown,
  prefix: string,
  out: ElementFieldDiff[],
  limit: number,
  depth = 0,
): void {
  if (out.length >= limit) return;
  if (Object.is(before, after)) return;
  if (isPlainObject(before) && isPlainObject(after) && depth < 3) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      if (out.length >= limit) return;
      if (SKIP_KEYS.has(key)) continue;
      const nextPath = prefix ? `${prefix}.${key}` : key;
      collectFieldDiffs(before[key], after[key], nextPath, out, limit, depth + 1);
    }
    return;
  }
  if (rawValueEqual(before, after)) return;
  if (prefix === "reconciliation") {
    const versions = (v: unknown) => Array.isArray(v) ? v.map((item: unknown) => item && typeof item === "object" && "revision" in item ? "r" + String(item.revision) : "unknown").join(", ") : "(none)";
    out.push({ path: "Source baseline", before: versions(before), after: versions(after) });
    return;
  }
  const bStr = formatValue(before);
  const aStr = formatValue(after);
  out.push({ path: prefix || "record", before: bStr, after: aStr === bStr ? `${aStr} (updated)` : aStr });
}

/**
 * The changes to one record a person reads, without the import's check value (`provenance.ifcSetsOf`): a command that
 * renews it changes nothing a person can judge. It stays when it is all that changed, so no changed record goes unnamed.
 */
export function withoutImportCheckValue<T>(changes: readonly T[], pathOf: (change: T) => string): readonly T[] {
  const readable = changes.filter((c) => pathOf(c) !== "provenance.ifcSetsOf");
  return readable.length > 0 ? readable : changes;
}

/**
 * Compares two element maps (for example from a `state_at` branch compare or
 * two `ModelState` heads). Private notes are stripped fail-closed before any
 * comparison runs.
 */
export function compareModelSnapshots(
  beforeElements: Readonly<Record<string, BimElement | null | undefined>>,
  afterElements: Readonly<Record<string, BimElement | null | undefined>>,
  idsOrOptions?: readonly string[] | CompareModelOptions,
): ModelDiffSummary {
  const opts: CompareModelOptions = Array.isArray(idsOrOptions) ? { ids: idsOrOptions } : ((idsOrOptions as CompareModelOptions | undefined) ?? {});
  const maxFields = opts.maxFieldsPerElement ?? 24;
  const candidateIds = opts.ids
    ? [...new Set(opts.ids)].sort()
    : [...new Set([...Object.keys(beforeElements), ...Object.keys(afterElements)])].sort();

  const added: ElementRecordDiff[] = [];
  const modified: ElementRecordDiff[] = [];
  const removed: ElementRecordDiff[] = [];

  for (const id of candidateIds) {
    const rawBefore = beforeElements[id];
    const rawAfter = afterElements[id];
    if (!isLiveElement(rawBefore)) {
      if (!isLiveElement(rawAfter)) continue;
      const cleanAfter = withoutPrivateNote(rawAfter, null);
      added.push({ id, kind: cleanAfter.kind, label: recordLabel(cleanAfter), status: "added", fields: [] });
      continue;
    }
    if (!isLiveElement(rawAfter)) {
      const cleanBefore = withoutPrivateNote(rawBefore, null);
      removed.push({ id, kind: cleanBefore.kind, label: recordLabel(cleanBefore), status: "removed", fields: [] });
      continue;
    }

    const cleanBefore = withoutPrivateNote(rawBefore, null);
    const cleanAfter = withoutPrivateNote(rawAfter, null);
    const found: ElementFieldDiff[] = [];
    // One more than fits, in place of the check value left out.
    collectFieldDiffs(cleanBefore, cleanAfter, "", found, maxFields + 1);
    const fields = withoutImportCheckValue(found, (f) => f.path).slice(0, maxFields);
    if (fields.length > 0) {
      modified.push({ id, kind: cleanAfter.kind, label: recordLabel(cleanAfter), status: "modified", fields });
    }
  }

  const changedIds = [
    ...added.map((r) => r.id),
    ...modified.map((r) => r.id),
    ...removed.map((r) => r.id),
  ];

  return {
    added,
    modified,
    removed,
    counts: {
      added: added.length,
      modified: modified.length,
      removed: removed.length,
      total: changedIds.length,
    },
    changedIds,
  };
}

function connectionKey(c: unknown): string {
  try {
    return JSON.stringify(c);
  } catch {
    return String(c);
  }
}

function connectionEndpoints(c: unknown): string[] {
  if (!c || typeof c !== "object") return [];
  const rec = c as Record<string, unknown>;
  const out: string[] = [];
  for (const side of [rec.from, rec.to, rec.a, rec.b]) {
    if (typeof side === "string") out.push(side);
    else if (side && typeof side === "object") {
      const id = (side as { elementId?: unknown; id?: unknown }).elementId ?? (side as { id?: unknown }).id;
      if (typeof id === "string") out.push(id);
    }
  }
  for (const key of ["fromId", "toId", "sourceId", "targetId", "elementId"]) {
    if (typeof rec[key] === "string") out.push(rec[key] as string);
  }
  return out;
}

/** Compares two complete `ModelState` snapshots fail-closed on private notes (elements, connections, and settings). */
export function compareModels(before: ModelState, after: ModelState, options?: CompareModelOptions): ModelDiffSummary {
  const base = compareModelSnapshots(before.elements, after.elements, options);
  const settingsChanged = JSON.stringify(before.settings) !== JSON.stringify(after.settings);
  const bConns = before.connections ?? [];
  const aConns = after.connections ?? [];
  const bSet = new Set(bConns.map(connectionKey));
  const aSet = new Set(aConns.map(connectionKey));
  const endpointSet = new Set<string>();
  let connectionsChanged = false;
  for (const c of bConns) {
    if (!aSet.has(connectionKey(c))) {
      connectionsChanged = true;
      for (const ep of connectionEndpoints(c)) endpointSet.add(ep);
    }
  }
  for (const c of aConns) {
    if (!bSet.has(connectionKey(c))) {
      connectionsChanged = true;
      for (const ep of connectionEndpoints(c)) endpointSet.add(ep);
    }
  }
  if (!settingsChanged && !connectionsChanged) return base;
  return {
    ...base,
    ...(settingsChanged ? { settingsChanged: true } : {}),
    ...(connectionsChanged ? { connectionsChanged: true, connectionEndpointIds: [...endpointSet].sort() } : {}),
  };
}

/** How many elements of one kind a comparison added, modified and removed. */
export interface ModelDiffKindCounts extends Omit<ModelDiffCounts, "total"> {
  readonly kind: string;
}

export interface ModelDiffElementCounts extends Omit<ModelDiffCounts, "total"> {
  readonly byKind: readonly ModelDiffKindCounts[];
}

/** Totals for the same per-kind rows as a live sheet, saved comparison or script. */
export function modelDiffElementCounts(byKind: readonly ModelDiffKindCounts[]): ModelDiffElementCounts {
  let added = 0;
  let modified = 0;
  let removed = 0;
  for (const row of byKind) {
    added += row.added;
    modified += row.modified;
    removed += row.removed;
  }
  return { added, modified, removed, byKind };
}

/** Shared bounds for the element counts a saved-version comparison sends to a script. */
export const VERSION_DELTA_MAX_KINDS = 2000;
export const VERSION_DELTA_MAX_KIND_LENGTH = 200;

/**
 * A comparison's element counts per kind (#2274): one row per kind with any
 * change, in kind order, so the same comparison always gives the same rows.
 * The record an IFC import leaves is a note, not an element, so it isn't counted.
 */
export function modelDiffCountsByKind(summary: Pick<ModelDiffSummary, "added" | "modified" | "removed">): ModelDiffKindCounts[] {
  const byKind = new Map<string, { added: number; modified: number; removed: number }>();
  const tally = (records: readonly ElementRecordDiff[], status: ElementDiffStatus) => {
    for (const r of records) {
      if (r.kind === IFC_IMPORT_KIND) continue;
      const row = byKind.get(r.kind) ?? { added: 0, modified: 0, removed: 0 };
      row[status] += 1;
      byKind.set(r.kind, row);
    }
  };
  tally(summary.added, "added");
  tally(summary.modified, "modified");
  tally(summary.removed, "removed");
  return [...byKind.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([kind, row]) => ({ kind, ...row }));
}

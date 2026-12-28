import { createHash } from "node:crypto";

/**
 * A stable fingerprint per element and the difference between two models.
 *
 * An element's fingerprint is a hash of its fields in a fixed key order,
 * leaving out the bookkeeping fields the kernel bumps on every write
 * (`version`, `authoredRev`). That is the comparison the request set names
 * under `nothing_else_changed`. Pure: no kernel import, no file access.
 */

/** Top-level element fields left out of the fingerprint. */
export const IGNORED_ELEMENT_FIELDS: readonly string[] = ["version", "authoredRev"];

export interface ElementEntry {
  readonly id: string;
  /** The element's kind, with its shape when it has one ("drawing_item/markup"). */
  readonly kind: string;
  /** What a person would call it: its mark, number or name, or "". */
  readonly label: string;
}

export interface ElementFingerprint extends ElementEntry {
  readonly fp: string;
}

export interface ModelFingerprint {
  readonly revision: number;
  readonly elements: Readonly<Record<string, ElementFingerprint>>;
  readonly settings_fp: string;
  readonly connections_fp: string;
  /** One hash for the whole model (elements, settings and connections; not the revision). */
  readonly model_fp: string;
}

export interface ModelDiff {
  readonly revision: readonly [number, number];
  readonly added: readonly ElementEntry[];
  readonly removed: readonly ElementEntry[];
  readonly changed: readonly ElementEntry[];
  readonly unchanged: number;
  readonly by_kind: { readonly added: Readonly<Record<string, number>>; readonly removed: Readonly<Record<string, number>>; readonly changed: Readonly<Record<string, number>> };
  readonly settings_changed: boolean;
  readonly connections_changed: boolean;
  /** True when any element, the settings or the connections differ. */
  readonly any_change: boolean;
}

/** JSON with object keys sorted at every depth; `undefined` and missing read the same. */
export function stableJson(value: unknown, skipTopLevel: readonly string[] = []): string {
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined && !skipTopLevel.includes(k))
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function fingerprintElement(element: unknown): string {
  return hash(stableJson(element, IGNORED_ELEMENT_FIELDS));
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function entryOf(id: string, element: unknown): ElementEntry {
  const el = (element && typeof element === "object" ? element : {}) as Record<string, unknown>;
  const kind = text(el.kind) || "unknown";
  const shape = text(el.shape);
  return { id, kind: shape ? `${kind}/${shape}` : kind, label: text(el.mark) || text(el.number) || text(el.name) };
}

export interface ModelLike {
  readonly revision?: unknown;
  /** By id, or a list of elements that each carry an `id`. */
  readonly elements?: unknown;
  readonly settings?: unknown;
  readonly connections?: unknown;
}

function elementsById(elements: unknown): Record<string, unknown> {
  if (Array.isArray(elements)) return Object.fromEntries(elements.map((el, i) => [text((el as { id?: unknown } | null)?.id) || `#${i}`, el]));
  return elements && typeof elements === "object" ? (elements as Record<string, unknown>) : {};
}

export function fingerprintModel(model: ModelLike): ModelFingerprint {
  const byId = elementsById(model.elements);
  const elements: Record<string, ElementFingerprint> = {};
  for (const id of Object.keys(byId).sort()) elements[id] = { ...entryOf(id, byId[id]), fp: fingerprintElement(byId[id]) };
  const settings_fp = hash(stableJson(model.settings ?? null));
  const connections_fp = hash(stableJson(model.connections ?? []));
  const model_fp = hash(`${Object.values(elements).map((e) => `${e.id}=${e.fp}`).join(";")}|${settings_fp}|${connections_fp}`);
  return { revision: typeof model.revision === "number" ? model.revision : 0, elements, settings_fp, connections_fp, model_fp };
}

function countByKind(entries: readonly ElementEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  return counts;
}

function plain(e: ElementEntry): ElementEntry {
  return { id: e.id, kind: e.kind, label: e.label };
}

export function diffFingerprints(before: ModelFingerprint, after: ModelFingerprint): ModelDiff {
  const added: ElementEntry[] = [];
  const removed: ElementEntry[] = [];
  const changed: ElementEntry[] = [];
  let unchanged = 0;
  for (const [id, el] of Object.entries(after.elements)) {
    const was = before.elements[id];
    if (!was) added.push(plain(el));
    else if (was.fp !== el.fp) changed.push(plain(el));
    else unchanged++;
  }
  for (const [id, el] of Object.entries(before.elements)) if (!after.elements[id]) removed.push(plain(el));
  const settings_changed = before.settings_fp !== after.settings_fp;
  const connections_changed = before.connections_fp !== after.connections_fp;
  return {
    revision: [before.revision, after.revision],
    added,
    removed,
    changed,
    unchanged,
    by_kind: { added: countByKind(added), removed: countByKind(removed), changed: countByKind(changed) },
    settings_changed,
    connections_changed,
    any_change: added.length + removed.length + changed.length > 0 || settings_changed || connections_changed,
  };
}

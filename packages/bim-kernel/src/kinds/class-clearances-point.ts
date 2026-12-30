import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { ClearancePurposeId } from "../part-model/clearance";
import { recognizes } from "../registry/recognition";
import type { ObjectClass, Registry } from "../registry/types";
import type { BimElement, ModelState, Vec2 } from "../types";

/**
 * Clearance zones by class (contract 1.47.0, `kernel.class_clearances` v1).
 *
 * A row keyed by a class id declares static keep-clear volumes for elements of
 * that class (and its subclasses) without editing the kernel or competing for a
 * single shared derived-zone rule id. Any add-on can supply rectangular
 * clearance volumes in world coordinates and reuse the existing clearance lint
 * and reach index.
 */

export interface ClassClearanceZone {
  /** Stable key within the owner element (used as the finding subject). */
  readonly id: string;
  /** Human-readable zone name surfaced in findings and annotations. */
  readonly name: string;
  /** Optional clearance purpose id (built-in or add-on registered); absent defaults to warning-level keep-clear. */
  readonly purpose?: ClearancePurposeId;
  /** Optional basis note surfaced alongside findings. */
  readonly cite?: string | null;
  /** Four counter-clockwise plan corners in world millimetres. */
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2];
  /** Lower and upper model elevations in millimetres. */
  readonly bottomMm: number;
  readonly topMm: number;
}

export type ClassClearancesFace = (model: ModelState, el: BimElement) => readonly ClassClearanceZone[];

export interface ClassClearancesRow {
  /** The class it supplies zones for (e.g. `zz.access_hatch`). One row per class. */
  readonly classId: string;
  readonly label: string;
  readonly clearances: ClassClearancesFace;
}

export const CLASS_CLEARANCES_POINT = defineExtensionPoint<ClassClearancesRow>({
  id: "kernel.class_clearances",
  version: 1,
  label: "Clearance zones by class",
  idOf: (row) => row.classId,
});

/** Problems with class clearance rows (pack conformance), in words. */
export function classClearancesRowProblems(rows: readonly ClassClearancesRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.classId)) out.push(`class clearances ${row.classId} is declared twice`);
    seen.add(row.classId);
    if (row.label.trim().length === 0) out.push(`class clearances ${row.classId} has no label`);
    if (typeof row.clearances !== "function") out.push(`class clearances ${row.classId}: clearances must be a function`);
  }
  return out;
}

interface Candidate {
  readonly cls: ObjectClass;
  readonly row: ClassClearancesRow;
}

interface Table {
  readonly rows: ReadonlyMap<string, ClassClearancesRow>;
  registry: Registry | null;
  readonly byKind: Map<string, readonly Candidate[]>;
}

const tableOf = (set: PackSet): Table => ({
  rows: new Map(set.items(CLASS_CLEARANCES_POINT).map((r) => [r.classId, r] as const)),
  registry: null,
  byKind: new Map(),
});

function rowFor(registry: Registry, rows: ReadonlyMap<string, ClassClearancesRow>, classId: string): ClassClearancesRow | null {
  const seen = new Set<string>();
  for (let id: string | undefined = classId; id !== undefined && !seen.has(id); id = registry.getClass(id)?.parent) {
    seen.add(id);
    const row = rows.get(id);
    if (row) return row;
  }
  return null;
}

function depthOf(registry: Registry, cls: ObjectClass): number {
  let d = 0;
  for (let p = cls.parent; p !== undefined && d < 32; p = registry.getClass(p)?.parent) d++;
  return d;
}

function candidates(registry: Registry, table: Table, kind: string): readonly Candidate[] {
  if (table.registry !== registry) {
    table.registry = registry;
    table.byKind.clear();
  }
  const hit = table.byKind.get(kind);
  if (hit) return hit;
  const out: Candidate[] = [];
  for (const cls of registry.listClasses()) {
    const kinds: readonly string[] = cls.recognize?.elementKinds ?? [];
    if (!kinds.includes(kind)) continue;
    const row = rowFor(registry, table.rows, cls.id);
    if (row) out.push({ cls, row });
  }
  out.sort((a, b) => depthOf(registry, b.cls) - depthOf(registry, a.cls));
  table.byKind.set(kind, out);
  return out;
}

function classRowOf(el: BimElement, elements: Readonly<Record<string, BimElement>>, registry: Registry): ClassClearancesRow | null {
  const table = activePackSet().memo("kernel.class_clearances#table", tableOf);
  if (table.rows.size === 0) return null;
  const explicit = "classId" in el && typeof el.classId === "string" ? rowFor(registry, table.rows, el.classId) : null;
  if (explicit) return explicit;
  const found = candidates(registry, table, el.kind);
  for (const c of found) if (recognizes(c.cls, el, elements)) return c.row;
  return null;
}

/** Static clearance zones contributed for `el`'s class (or nearest ancestor) under `registry`. */
export function classClearancesOf(model: ModelState, el: BimElement, registry: Registry): readonly ClassClearanceZone[] {
  const row = classRowOf(el, model.elements, registry);
  return row ? row.clearances(model, el) : [];
}

/** True when any pack in the active set contributes class clearance zones. */
export function hasClassClearances(): boolean {
  return activePackSet().memo("kernel.class_clearances#table", tableOf).rows.size > 0;
}

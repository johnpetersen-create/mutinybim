import type { FramedSettings } from "../hosting/framed-layout";
import { glazingMaterialOf } from "../materials/registry";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { recognizes } from "../registry/recognition";
import type { KindSolidContext, KindSolidShape } from "../registry/kind-row-faces";
import type { ObjectClass, Registry } from "../registry/types";
import type { BimElement, SectionPoint } from "../types";

/**
 * Bodies by class (contract 1.13.0, `kernel.class_solids` v1).
 *
 * A row keyed by a class id gives the records of that class (and its
 * subclasses) a body, whatever their kind: an add-on builds a filler for the
 * kernel's own hosted void, or a louvre for another firm's kind, without
 * owning the kind. 3D views, sections and elevations read it before the kind
 * row's `solid`; a row that answers null leaves the record to the kind row
 * and the drawing's own cases.
 *
 * A body is several parts, each one of the `KindSolidShape` forms with a
 * look: `solid` (shaded as its role), `glazing` (see-through in 3D, cut like
 * any other part in sections) or `closure` (what moves to close an
 * opening, whichever way it goes).
 *
 * A row that builds a sloped beam's body multiplies the section's heights by
 * `beamDepthScale(el)`, or the body disagrees with a beam whose depth is
 * square to it everywhere else that beam is read.
 */

/** How one part of a class body looks in 3D. Absent: `solid`. */
export const SOLID_LOOKS = ["solid", "glazing", "closure", "translucent"] as const;
export type SolidLook = (typeof SOLID_LOOKS)[number];

/** Optional presentation motion from the authored pose to fully open. Coordinates
 * are world mm, positive rotation is counterclockwise about model Z. Parts
 * sharing a motion move together. No pose is stored in the document. */
export type OpenMotion =
  | { readonly pivotMm: { readonly x: number; readonly y: number }; readonly angleDeg: number;
      /** A sliding hinge on a folding pair travels toward its fixed hinge as the pair folds. */
      readonly foldTowardMm?: { readonly x: number; readonly y: number } }
  | { readonly shiftMm: { readonly x: number; readonly y: number; readonly z: number } };

export interface ClassSolidPart {
  readonly openMotion?: OpenMotion;
  readonly shape: KindSolidShape;
  readonly look?: SolidLook;
  /** Contract 1.20.0. This part's own material (a storefront's bars beside its glass). Absent: the record's. */
  readonly materialId?: string;
  /** Contract 1.15.0: the returned prismatic pieces use a resolved engineering section, not a drawing fallback.
   * Derived provider evidence only; not a document or storage field. */
  readonly resolvedSection?: true;
  /** Plain-words basis when this provider substituted an assumed dimension (e.g. default thickness) for an unstated value.
   * Derived provider evidence only; not a document or storage field. */
  readonly assumed?: string;
  /** Exact closed cross-section outline (mm, member coordinates: beam top at y=0, +x to the left looking along it)
   * when this part's mesh is that constant profile swept straight along the member.
   * Absent when the mesh varies along the member (e.g. notched or blocked out), so exporters keep the mesh. */
  readonly profile?: readonly SectionPoint[];
}

/** Null defers to the kind. An empty array withholds an unverified body from checks. */
export type ClassSolidsFace = (el: BimElement, ctx: KindSolidContext) => readonly ClassSolidPart[] | null;

/** The catalogue's section in member coordinates (mm): beam top at y=0, column around its insertion point.
 * Published area can include fillets omitted from the outline; absent when nobody published or gave one. */
export interface CatalogueProfile {
  /** Through-openings in a column section, in the same local frame as its outer ring. */
  readonly holes?: readonly (readonly SectionPoint[])[];
  readonly outline: readonly SectionPoint[];
  readonly areaMm2?: number;
  /** The section's dimensions were given with the member (`detailFields`), not taken from the catalogue. */
  readonly stated?: true;
}

export interface ClassSolidsRow {
  /** The class it builds (a pack's class id, e.g. `zz.louvre`). One row per class. */
  readonly classId: string;
  readonly label: string;
  readonly solids: ClassSolidsFace;
  /** Contract 1.22.0. How a framed host of this class (a storefront) is framed, so its plan matches its body. Absent or null: the usual frame. */
  readonly framing?: (el: BimElement, elements: Readonly<Record<string, BimElement>>) => FramedSettings | null;
  /** Plain-words reason why this class withholds a check solid for `el` (e.g. a required thickness, height, or length is unstated); null when complete or not withheld. */
  readonly missingBody?: (el: BimElement, elements: Readonly<Record<string, BimElement>>) => string | null;
  /** A catalogue also used by plain members through this field. Null for a free-form name. */
  readonly sectionCatalogue?: {
    readonly kind: "beam" | "column";
    readonly field: string;
    /** Other parameters that say what the named section is (a section given with its own dimensions). Editing one redraws the member. */
    readonly detailFields?: readonly string[];
    /** `valueOf` reads the member's value of a detail field: its own, else its type's. */
    readonly lookup: (name: string, valueOf?: (field: string) => unknown) => CatalogueProfile | null;
  };
}

export const CLASS_SOLIDS_POINT = defineExtensionPoint<ClassSolidsRow>({
  id: "kernel.class_solids",
  version: 1,
  label: "Bodies by class",
  idOf: (row) => row.classId,
});

/** Problems with class solids rows (pack conformance), in words. */
export function classSolidsRowProblems(rows: readonly ClassSolidsRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.classId)) out.push(`class body ${row.classId} is declared twice`);
    seen.add(row.classId);
    if (row.label.trim().length === 0) out.push(`class body ${row.classId} has no label`);
    const catalogue = row.sectionCatalogue;
    if (catalogue && (!(catalogue.kind === "beam" || catalogue.kind === "column") || !catalogue.field?.trim() || typeof catalogue.lookup !== "function")) {
      out.push(`class body ${row.classId}: a section catalogue needs a member kind, field and lookup`);
    }
    if (typeof row.solids !== "function") out.push(`class body ${row.classId}: solids must be a function`);
    if (row.framing !== undefined && typeof row.framing !== "function") out.push(`class body ${row.classId}: framing must be a function`);
    if (row.missingBody !== undefined && typeof row.missingBody !== "function") out.push(`class body ${row.classId}: missingBody must be a function`);
  }
  return out;
}

interface Candidate {
  readonly cls: ObjectClass;
  readonly row: ClassSolidsRow;
}

interface Table {
  readonly rows: ReadonlyMap<string, ClassSolidsRow>;
  /** The registry `byKind` was built under. */
  registry: Registry | null;
  /** Per element kind, the classes that recognise it and have a row (themselves or an ancestor), deepest first. */
  readonly byKind: Map<string, readonly Candidate[]>;
}

const tableOf = (set: PackSet): Table => ({ rows: new Map(set.items(CLASS_SOLIDS_POINT).map((r) => [r.classId, r] as const)), registry: null, byKind: new Map() });

function rowFor(registry: Registry, rows: ReadonlyMap<string, ClassSolidsRow>, classId: string): ClassSolidsRow | null {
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

/** `el`'s class body row under `registry`: its explicit class's, else the deepest recognised class's; null when none has one. */
function classRowOf(el: BimElement, elements: Readonly<Record<string, BimElement>>, registry: Registry): ClassSolidsRow | null {
  const table = activePackSet().memo("kernel.class_solids#table", tableOf);
  if (table.rows.size === 0) return null;
  const explicit = "classId" in el && typeof el.classId === "string" ? rowFor(registry, table.rows, el.classId) : null;
  if (explicit) return explicit;
  const found = candidates(registry, table, el.kind);
  for (const c of found) if (recognizes(c.cls, el, elements)) return c.row;
  return null;
}

/** The face that builds `el`'s body by its class under `registry`, or null when its classes have no row. */
export function classSolidsFace(el: BimElement, elements: Readonly<Record<string, BimElement>>, registry: Registry): ClassSolidsFace | null {
  return classRowOf(el, elements, registry)?.solids ?? null;
}

/** How `el`'s class frames it (`ClassSolidsRow.framing`), for `framedLayoutOf`; undefined for the usual frame. */
export function classFramingOf(el: BimElement, elements: Readonly<Record<string, BimElement>>, registry: Registry): FramedSettings | undefined {
  return classRowOf(el, elements, registry)?.framing?.(el, elements) ?? undefined;
}

/** Plain-words reason why `el`'s class withholds a check body (`ClassSolidsRow.missingBody`), or null when complete or not withheld. */
export function classMissingBodyOf(el: BimElement, elements: Readonly<Record<string, BimElement>>, registry: Registry): string | null {
  return classRowOf(el, elements, registry)?.missingBody?.(el, elements) ?? null;
}

export type ClassSolidPurpose = "display" | "check";

/** Glass takes the material `el` or its type names for it, whatever its class. A row's own finish for the glass stands until one does. */
function glazed(el: BimElement, elements: Readonly<Record<string, BimElement>>, parts: readonly ClassSolidPart[]): readonly ClassSolidPart[] {
  if (!parts.some((p) => p.look === "glazing")) return parts;
  const materialId = glazingMaterialOf(elements, el)?.id;
  return materialId === undefined ? parts : parts.map((p) => (p.look === "glazing" ? { ...p, materialId } : p));
}

/**
 * A missing row or null lets the kind supply its ordinary geometry. A class
 * can return [] to allow a display fallback while declining to supply a body
 * for measurements such as clash checks or import comparisons.
 */
export function classSolidsOf(el: BimElement, ctx: KindSolidContext, registry: Registry, purpose: ClassSolidPurpose = "display"): readonly ClassSolidPart[] | null {
  const face = classSolidsFace(el, ctx.elements, registry);
  const built = face ? face(el, ctx) : null;
  const parts = built && glazed(el, ctx.elements, built);
  return purpose === "display" && parts?.length === 0 ? null : parts;
}

/** True when any class row is in force (a quick skip for drawings with no add-on bodies). */
export function hasClassSolids(): boolean {
  return activePackSet().memo("kernel.class_solids#table", tableOf).rows.size > 0;
}

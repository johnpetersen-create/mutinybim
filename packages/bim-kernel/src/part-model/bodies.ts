import type { TriangleMesh } from "@permitzip/bim-geometry";
import type { DetailLevel } from "./schema";
import type { ImportedBodyRef } from "./schema-2";
import type { AnyPartModel } from "./schema-3";
import type { SkinFile } from "./skin-file";

/**
 * Imported bodies (a vendor's glTF or OBJ) reach the kernel through the host,
 * by content hash: the browser, worker or model server reads the stored file
 * once (bim-geometry `readBody`, sanitized and capped), decimates it for
 * coarse and medium drawings, and registers a source here. The kernel never
 * opens a file. A part whose body isn't loaded says so; it is never drawn as
 * an empty shape.
 */
export interface ImportedBodySource {
  /** The body in the part's frame (millimetres, z up) for one detail level, or null when the host hasn't loaded it. */
  body(ref: ImportedBodyRef, detail: DetailLevel): TriangleMesh | null;
  /** The surface that bends with this digest (`skin-file.ts`), or null when the host hasn't loaded it. */
  skin?(digest: string): SkinFile | null;
  /** For a source that answers differently from one model to another: a number for what it has for the model being read, different whenever that may differ, and 0 while it has nothing for it. */
  readonly heldKey?: () => number;
}

let source: ImportedBodySource | null = null;
let epoch = 0;
const geometryListeners = new Set<() => void>();

/**
 * Calls `listener` whenever parts' shapes may read differently: the geometry engine registered or cleared, or imported
 * bodies or mesh files loaded (`partGeometryEpoch` in `mesh-provider.ts` changed). Returns the call that stops it.
 */
export function onPartGeometryChange(listener: () => void): () => void {
  geometryListeners.add(listener);
  return () => { geometryListeners.delete(listener); };
}

/** Tell the listeners that parts' shapes changed. */
export function partGeometryChanged(): void {
  for (const listener of [...geometryListeners]) listener();
}

/** Changes whenever the bodies a host has loaded change (a source set, a fallback added or gone, a file loaded): a drawing cached before is stale. It also differs between two models that hold different files, so neither is given the other's drawing. */
export function importedBodiesEpoch(): string {
  let key = String(epoch);
  let at = 0;
  for (const f of fallbacks) {
    at++;
    const held = f.heldKey?.();
    if (held) key += `:${at}.${held}`;
  }
  return key;
}

/** Say that the loaded bodies changed (a source loaded another file). */
export function importedBodiesChanged(): void {
  epoch++;
  partGeometryChanged();
}

export function setImportedBodySource(next: ImportedBodySource | null): void {
  source = next;
  epoch++;
  partGeometryChanged();
}

// Secondary sources can provide a verified local preview without replacing
// the model host. A host that has loaded an asset always takes precedence.
const fallbacks = new Set<ImportedBodySource>();

export function addImportedBodyFallback(fallback: ImportedBodySource): () => void {
  fallbacks.add(fallback);
  // One that says what it holds is in the key by that: while it has nothing for a model, that model's drawings stay good.
  if (!fallback.heldKey) epoch++;
  // Either way the key may read differently now (a source that already holds a file for the open model), so say so.
  partGeometryChanged();
  return () => { fallbacks.delete(fallback); epoch++; partGeometryChanged(); };
}

export function effectiveImportedBody(ref: ImportedBodyRef, detail: DetailLevel): TriangleMesh | null {
  return importedBody(ref, detail) ?? (detail === "fine" ? null : importedBody(ref, "fine"));
}

const geometryKeys = new WeakMap<object, number>();
let nextGeometryKey = 1;

/** The geometry actually selected at this detail, including a fallback or replacement. */
export function importedBodyGeometryKey(ref: ImportedBodyRef, detail: DetailLevel): number {
  return keyOf(effectiveImportedBody(ref, detail));
}

function keyOf(shape: object | null): number {
  if (!shape) return 0;
  let key = geometryKeys.get(shape);
  if (key === undefined) {
    key = nextGeometryKey++;
    geometryKeys.set(shape, key);
  }
  return key;
}

/** The loaded surface with this digest, for a skin that names it. */
export function loadedSkinFile(digest: string): SkinFile | null {
  if (source?.skin) return source.skin(digest);
  for (const fallback of fallbacks) {
    const skin = fallback.skin?.(digest);
    if (skin) return skin;
  }
  return null;
}

export type AnyFeature = AnyPartModel["features"][number];

/** Features whose shape is in a file beside the model. */
export function shapesFromFiles(features: readonly AnyFeature[]): readonly AnyFeature[] {
  return features.filter((f) => f.kind === "imported" || (f.kind === "skin" && f.surface !== undefined));
}

/** What the files of these features hold as loaded now, a number for each: 0 for one not loaded. */
export function fileShapeKeys(features: readonly AnyFeature[], detail: DetailLevel): number[] {
  return features.flatMap((f) => (f.kind === "imported" ? [importedBodyGeometryKey(f.body, detail)] : f.kind === "skin" && f.surface ? [keyOf(loadedSkinFile(f.surface.contentHash))] : []));
}

/** Whether every file these features take a shape from is loaded here. A part that waits for one is left out, never drawn as a box in its place. */
export function fileShapesLoaded(features: readonly AnyFeature[] | undefined): boolean {
  return !features || !fileShapeKeys(shapesFromFiles(features), "fine").includes(0);
}

export function importedBody(ref: ImportedBodyRef, detail: DetailLevel): TriangleMesh | null {
  const primary = source?.body(ref, detail);
  if (primary || fallbacks.size === 0) return primary ?? null;
  if (detail !== "fine" && source?.body(ref, "fine")) return null;
  for (const fallback of fallbacks) {
    const mesh = fallback.body(ref, detail);
    if (mesh) return mesh;
  }
  return null;
}

/** A source over bodies already read, keyed by content hash (hosts and tests). */
export class ImportedBodyStore implements ImportedBodySource {
  private readonly bodies = new Map<string, Partial<Record<DetailLevel, TriangleMesh>> & { fine: TriangleMesh }>();

  /** Keep a body; `coarse` / `medium` default to the fine one. */
  put(contentHash: string, levels: Partial<Record<DetailLevel, TriangleMesh>> & { fine: TriangleMesh }): void {
    this.bodies.set(contentHash, levels);
  }

  has(contentHash: string): boolean {
    return this.bodies.has(contentHash);
  }

  body(ref: ImportedBodyRef, detail: DetailLevel): TriangleMesh | null {
    const b = this.bodies.get(ref.contentHash);
    if (!b) return null;
    return b[detail] ?? (detail === "coarse" ? b.medium : undefined) ?? b.fine;
  }
}

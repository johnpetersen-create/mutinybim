import type { ConvexPieceOptions, ConvexPieces, SolidProgram, TriangleMesh } from "@permitzip/bim-geometry";
import { canonicalJson } from "../canonical";
import type { ParamValue } from "../types";
import { timedWork } from "../work-clock";
import { fileShapeKeys, importedBodiesEpoch, shapesFromFiles } from "./bodies";
import type { DetailLevel } from "./schema";
import { isSolidProgramModel, type AnyPartModel } from "./schema-3";
import { skinText } from "./skin";

export interface PartMeshProvider {
  get(key: string, program: () => SolidProgram): TriangleMesh;
  /** The same solid as convex pieces (clash); `MeshCache` keeps them under the same key. */
  pieces(key: string, program: () => SolidProgram, options?: ConvexPieceOptions): ConvexPieces;
}

export let partMeshProvider: PartMeshProvider | null = null;
export let partMeshProviderGeneration = 0;

/** Both the host engine and its imported files can become available after a drawing is cached. */
export function partGeometryEpoch(): string {
  return `${partMeshProviderGeneration}|${importedBodiesEpoch()}`;
}

export function registerPartMeshProvider(next: PartMeshProvider | null): void {
  partMeshProvider = next && {
    get: (key, program) => timedWork("part meshes", undefined, () => next.get(key, program)),
    pieces: (key, program, options) => timedWork("part solids for clashes", undefined, () => next.pieces(key, program, options)),
  };
  partMeshProviderGeneration++;
}

const modelKeys = new WeakMap<AnyPartModel, { readonly shape: string; readonly imports: ReturnType<typeof shapesFromFiles> }>();

/**
 * What a part type's solids depend on beside its definition and sizes: the solid engine, and the files it takes a shape
 * from as loaded now. Solids kept while this stays the same are still right, whatever other files have come.
 */
export function partShapeSources(model: AnyPartModel | undefined): string {
  if (!model) return "";
  const { imports } = keyOfModel(model);
  return imports.length === 0 ? `${partMeshProviderGeneration}` : `${partMeshProviderGeneration}|${fileShapeKeys(imports, "fine").join(",")}`;
}

function keyOfModel(model: AnyPartModel) {
  let key = modelKeys.get(model);
  if (!key) {
    const { types: _sizes, ...rest } = model;
    // A skin is thousands of points, so its text is written once and shared.
    const skins = isSolidProgramModel(model) ? model.features.flatMap((f) => (f.kind === "skin" ? [skinText(f)] : [])) : [];
    const shape = skins.length > 0 ? { ...rest, features: model.features.map((f) => (f.kind === "skin" ? f.id : f)) } : rest;
    const imports = shapesFromFiles(model.features);
    key = { shape: [canonicalJson(shape), ...skins].join("|"), imports };
    modelKeys.set(model, key);
  }
  return key;
}

/** The model's shape, without its types table (sizes don't change the recipe). */
export function modelMeshKey(model: AnyPartModel, detail: DetailLevel): string {
  const key = keyOfModel(model);
  if (key.imports.length === 0) return key.shape;
  return `${key.shape}|imports:${fileShapeKeys(key.imports, detail).join(",")}`;
}

/** Everything the bodies' drawn solids depend on (each body adds its id). */
export function bodiesMeshKey(model: AnyPartModel, detail: DetailLevel, resolved: Readonly<Record<string, ParamValue | null>>): string {
  return `${detail}|${modelMeshKey(model, detail)}|${canonicalJson(resolved)}`;
}

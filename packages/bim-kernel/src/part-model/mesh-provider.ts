import type { ConvexPieces, SolidProgram, TriangleMesh } from "@permitzip/bim-geometry";
import { canonicalJson } from "../canonical";
import type { ParamValue } from "../types";
import { timedWork } from "../work-clock";
import { importedBodyGeometryKey } from "./bodies";
import type { DetailLevel } from "./schema";
import type { ImportedBodyRef } from "./schema-2";
import { isSolidProgramModel, type AnyPartModel } from "./schema-3";

export interface PartMeshProvider {
  get(key: string, program: () => SolidProgram): TriangleMesh;
  /** The same solid as convex pieces (clash); `MeshCache` keeps them under the same key. */
  pieces(key: string, program: () => SolidProgram): ConvexPieces;
}

export let partMeshProvider: PartMeshProvider | null = null;
export let partMeshProviderGeneration = 0;

export function registerPartMeshProvider(next: PartMeshProvider | null): void {
  partMeshProvider = next && {
    get: (key, program) => timedWork("part meshes", undefined, () => next.get(key, program)),
    pieces: (key, program) => timedWork("part solids for clashes", undefined, () => next.pieces(key, program)),
  };
  partMeshProviderGeneration++;
}

const modelKeys = new WeakMap<AnyPartModel, { readonly shape: string; readonly imports: readonly ImportedBodyRef[] }>();

/** The model's shape, without its types table (sizes don't change the recipe). */
export function modelMeshKey(model: AnyPartModel, detail: DetailLevel): string {
  let key = modelKeys.get(model);
  if (!key) {
    const { types: _sizes, ...shape } = model;
    const imports = isSolidProgramModel(model) ? model.features.flatMap((f) => f.kind === "imported" ? [f.body] : []) : [];
    key = { shape: canonicalJson(shape), imports };
    modelKeys.set(model, key);
  }
  if (key.imports.length === 0) return key.shape;
  return `${key.shape}|imports:${key.imports.map((ref) => importedBodyGeometryKey(ref, detail)).join(",")}`;
}

/** Everything the bodies' drawn solids depend on (each body adds its id). */
export function bodiesMeshKey(model: AnyPartModel, detail: DetailLevel, resolved: Readonly<Record<string, ParamValue | null>>): string {
  return `${detail}|${modelMeshKey(model, detail)}|${canonicalJson(resolved)}`;
}

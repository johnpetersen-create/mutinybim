import type { Primitive, PrimitiveSource } from "./sheet";

/** Say more about what every primitive from `from` on draws. */
export function addSource(prims: Primitive[], from: number, source: PrimitiveSource): void {
  for (const [i, prim] of prims.slice(from).entries()) prims[from + i] = { ...prim, source: { ...prim.source, ...source } };
}

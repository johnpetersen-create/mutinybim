// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "../types";

export function provenanceOf(el: BimElement): unknown {
  return Reflect.get(el, "provenance");
}

/** The live record's exact imported product and any source parts folded into it. */
export function importSourceOf(el: BimElement): { readonly globalId: string; readonly source: string; readonly referenceId: string | null; readonly partGlobalIds: readonly string[] } | null {
  if ("deleted" in el && el.deleted) return null;
  const provenance = provenanceOf(el);
  if (typeof provenance !== "object" || provenance === null) return null;
  const globalId: unknown = Reflect.get(provenance, "ifcGlobalId");
  const source: unknown = Reflect.get(provenance, "source");
  if (typeof globalId !== "string" || !globalId || typeof source !== "string" || !source) return null;
  const parts: unknown = Reflect.get(provenance, "ifcPartGlobalIds");
  const partGlobalIds = Array.isArray(parts) && parts.every((part): part is string => typeof part === "string" && !!part) ? parts : [];
  const referenceId: unknown = Reflect.get(provenance, "ifcReferenceId");
  return { globalId, source, referenceId: typeof referenceId === "string" && referenceId ? referenceId : null, partGlobalIds };
}

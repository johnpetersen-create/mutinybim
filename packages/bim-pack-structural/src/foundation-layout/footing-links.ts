// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { BimElement } from "@permitzip/bim-kernel";

/** On a footing or pedestal laid out for a wall or column: that element's id. */
export const FOUNDATION_FOR_KEY = "struct.foundation_for";
/** The laid footings a strip's end was cut to, or a step's leg joins, `{ ids }`: with it they carry the wall's whole length. */
export const FOUNDATION_WITH_KEY = "struct.foundation_with";
/** "leg" or "infill", on the concrete of a step. */
export const FOUNDATION_PART_KEY = "struct.foundation_part";

const linksSchema: z.ZodType<{ ids: string[] }> = z.looseObject({ ids: z.array(z.string()) });
const valueOf = (el: BimElement, key: string): unknown => ("values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined)?.[key] : undefined);
/** The element ids a footing keeps under one of these keys. */
export function linkedIds(el: BimElement, key: string): readonly string[] {
  const v = valueOf(el, key);
  if (typeof v !== "string") return [];
  try {
    const read: unknown = JSON.parse(v), links = linksSchema.safeParse(read);
    return links.success ? links.data.ids : [];
  } catch { return []; }
}
export const foundationPart = (el: BimElement): string | null => { const v = valueOf(el, FOUNDATION_PART_KEY); return typeof v === "string" ? v : null; };

/** A laid strip and a shared pad both can be oblong. Read what was placed. */
export function laidFootingFamily(el: BimElement): "continuous" | "pad" | null {
  if (el.kind !== "component" || !el.values?.[FOUNDATION_FOR_KEY]) return null;
  if (el.classId === "struct.footing_pad") return "pad";
  return el.classId === "struct.footing" ? "continuous" : null;
}

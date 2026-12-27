// SPDX-License-Identifier: Apache-2.0
import { levelOf, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import type { z } from "zod";

/**
 * A structured value stored on a component as JSON across several text fields
 * of 400 characters (the most one holds): the key, then key_2, key_3 and so
 * on. Read back whole and checked once; a value that can't be read is
 * reported in words, never read as empty and written back.
 */

export const JSON_PART_MAX = 400;
export interface JsonField<T> {
  readonly key: string;
  /** Characters across its fields. */
  readonly max: number;
  readonly label: string;
  readonly description: string;
  /** The property's name in IFC. */
  readonly property: string;
  readonly schema: z.ZodType<T>;
}

export const partKeys = (f: Pick<JsonField<unknown>, "key" | "max">): readonly string[] => Array.from({ length: Math.ceil(f.max / JSON_PART_MAX) }, (_, i) => (i === 0 ? f.key : `${f.key}_${i + 1}`));

export function jsonParameters(fields: readonly JsonField<unknown>[], at: { readonly classId: string; readonly group: string; readonly pset: string }): PackParameterSet["parameters"] {
  return fields.flatMap((f) => partKeys(f).map((key, i) => ({
    key, label: i === 0 ? f.label : `${f.label}, continued (${i + 1})`, classes: [at.classId], valueType: "text" as const, maxLength: JSON_PART_MAX, group: at.group,
    description: i === 0 ? `${f.description} Up to ${f.max} characters; a longer value continues in the next fields.` : "Carries on from the field above.",
    ifc: { pset: at.pset, property: i === 0 ? f.property : `${f.property}${i + 1}` },
  })));
}

const issuesOf = (e: z.ZodError) => e.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ");

/** The stored value, or undefined when none is stored or it can't be read (then said in `problems`). */
export const readJson = <T>(el: BimElement, f: JsonField<T>, problems: string[]): T | undefined => readJsonValues(el.kind === "component" ? el.values : undefined, f, problems);

export function readJsonValues<T>(values: Readonly<Record<string, unknown>> | undefined, f: JsonField<T>, problems: string[]): T | undefined {
  const parts = partKeys(f).map((k) => values?.[k]);
  if (parts.every((p) => p === undefined || p === null || p === "")) return undefined;
  if (parts.some((p) => p !== undefined && p !== null && typeof p !== "string")) { problems.push(`${f.label} is not text`); return undefined; }
  let json: unknown;
  try { json = JSON.parse(parts.filter((p): p is string => typeof p === "string").join("")); } catch { problems.push(`${f.label} is not JSON`); return undefined; }
  const r = f.schema.safeParse(json);
  if (!r.success) { problems.push(`${f.label}: ${issuesOf(r.error)}`); return undefined; }
  return r.data;
}

/** Puts `value` into `out` as its fields (unused ones cleared), or says why not. */
export function writeJson<T>(f: JsonField<T>, value: T, out: Record<string, string | null>): string | null {
  const r = f.schema.safeParse(value);
  if (!r.success) return `${f.label}: ${issuesOf(r.error)}`;
  const v = JSON.stringify(r.data);
  if (v.length > f.max) return `${f.label} would be ${v.length} characters; at most ${f.max}. Shorten the sources or split it in two.`;
  let rest = v;
  for (const k of partKeys(f)) {
    if (!rest) { out[k] = null; continue; }
    // Never cut at a space: a field's ends may be trimmed.
    let cut = Math.min(rest.length, JSON_PART_MAX);
    while (cut < rest.length && cut > 1 && (/\s/.test(rest[cut - 1] ?? "") || /\s/.test(rest[cut] ?? ""))) cut--;
    out[k] = rest.slice(0, cut);
    rest = rest.slice(cut);
  }
  return rest ? `${f.label} does not fit its fields. Shorten the sources.` : null;
}

/** A short, stable digest (FNV-1a, 32 bits). Not a security digest: it tells two inputs apart. */
export function inputDigest(value: unknown): string {
  const text = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The highest level among some placed records: a set that speaks for several stands there, so a floor's own plan draws it. */
export function highestLevelOf(elements: Readonly<Record<string, BimElement>>, ids: readonly string[]): string | null {
  let best: { readonly id: string; readonly z: number } | null = null;
  for (const id of ids) {
    const el = elements[id];
    const level = el ? levelOf(elements, el) : null;
    if (level && (!best || level.elevationMm > best.z)) best = { id: level.id, z: level.elevationMm };
  }
  return best?.id ?? null;
}

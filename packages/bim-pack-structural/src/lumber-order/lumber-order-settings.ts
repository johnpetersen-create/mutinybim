// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * What a lumber order stores: which framing it buys for, the wood the
 * engineer specifies for it, the lengths the yard sells, and the saw cut.
 * The sticks, cuts and offcuts are worked out on every read.
 */

export const LUMBER_ORDER_CLASS = "struct.lumber_order";
export const LUMBER_ORDER_CATEGORY = "lumber_order";

const id = z.string().trim().min(1).max(200);
const words = (max: number) => z.string().trim().min(1).max(max);
const source = z.string().trim().min(3).max(200);
const unique = (l: readonly unknown[]) => new Set(l).size === l.length;

const settings = z.strictObject({
  /** Wall, floor and roof framing sets and fire blocking sets. */
  sets: z.array(id).min(1).max(120).refine(unique, "names a set twice"),
  /** What one saw cut takes, in inches. */
  kerfIn: z.number().finite().nonnegative().max(1),
  /** The wood, by size. A later entry goes over an earlier one, so a general entry comes first. */
  materials: z.array(z.strictObject({
    id: words(40),
    sizes: z.array(words(20)).min(1).max(20),
    /** Only these roles (bottom_plate) or sets. Left out, all of them. */
    roles: z.array(words(40)).min(1).max(20).optional(),
    sets: z.array(id).min(1).max(120).optional(),
    species: words(60),
    grade: words(60),
    treatment: words(80).optional(),
    /** The lengths sold, inches, precut studs too. */
    stockIn: z.array(z.number().finite().positive().max(1200)).min(1).max(20),
    source,
    /** Extra sticks of each length, for culls and mistakes: a share of the plan's own, rounded up. Left out, none. */
    spare: z.strictObject({ percent: z.number().finite().min(0).max(50), source }).optional(),
  })).min(1).max(20).refine((l) => unique(l.map((m) => m.id)), "names a material twice"),
  /** Members the engineer lets be made of shorter pieces end to end (plates). Nothing else is ever joined. */
  joined: z.strictObject({ roles: z.array(words(40)).min(1).max(10), minPieceIn: z.number().finite().positive().max(240), source }).optional(),
});
export type LumberOrderSettings = z.output<typeof settings>;
export type LumberOrderInput = z.input<typeof settings>;

/** An order's material id is local. Match physical stock across orders by the full
 * specification, including optional treatment. Lengths keep delimiters in free
 * text unambiguous without exceeding the purchase item's 512-character limit. */
export function lumberStockKey(material: LumberOrderSettings["materials"][number], size: string): string {
  return [material.id, size, material.species, material.grade, material.treatment ?? ""].map((part) => `${part.length}:${part}`).join("/");
}

const FIELD: JsonField<LumberOrderSettings> = {
  key: "struct.lumber_order", max: 6400, label: "Lumber order", property: "LumberOrder", schema: settings,
  description: "JSON: { sets, kerfIn, materials: [{ id, sizes, roles?, sets?, species, grade, treatment?, stockIn, source, spare?: { percent, source } }], joined?: { roles, minPieceIn, source } }. The wood and the lengths sold are typed by the engineer with a source. None is assumed.",
};
export const lumberOrderParameters = (): PackParameterSet["parameters"] => jsonParameters([FIELD], { classId: LUMBER_ORDER_CLASS, group: "Lumber order", pset: "MutinyBIM_LumberOrder" });

export const isLumberOrder = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === LUMBER_ORDER_CLASS;
export const lumberOrders = (elements: Readonly<Record<string, BimElement>>): BimElement[] => elementsOfKind(elements, "component").filter(isLumberOrder).sort((a, b) => a.id.localeCompare(b.id));

const memo = new WeakMap<BimElement, { settings: LumberOrderSettings | null; problems: readonly string[] }>();
export function readLumberOrderSettings(el: BimElement): { readonly settings: LumberOrderSettings | null; readonly problems: readonly string[] } {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const out = { settings: readJson(el, FIELD, problems) ?? null, problems };
  memo.set(el, out);
  return out;
}
export function lumberOrderValues(value: LumberOrderInput): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const parsed = settings.safeParse(value);
  const bad = writeJson(FIELD, parsed.success ? parsed.data : (value as LumberOrderSettings), out);
  return bad ? { refused: bad } : { values: out };
}

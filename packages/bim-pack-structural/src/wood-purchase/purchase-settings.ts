// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { isCurrencyCode } from "@permitzip/bim-units";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * What a purchase list stores: the framing it buys for, the nails between its
 * members as the engineer's schedule gives them, what goes with a piece of
 * hardware, and prices as a supplier gave them. Every quantity is worked out
 * from the model on every read, and no price, nail or allowance is built in.
 */
export const WOOD_PURCHASE_CLASS = "struct.wood_purchase";
export const WOOD_PURCHASE_CATEGORY = "wood_purchase";

const id = z.string().trim().min(1).max(200);
const words = (max: number) => z.string().trim().min(1).max(max);
const source = z.string().trim().min(3).max(200);
const day = z.iso.date();
const unique = (l: readonly unknown[]) => new Set(l).size === l.length;

export const FASTENING_COUNTS = ["piece", "end", "seat", "length", "seam"] as const;
/** What a price is for one of. */
export const PRICE_UNITS = ["ea", "pack", "ft", "bd_ft", "sq_ft"] as const;
export type PriceUnit = (typeof PRICE_UNITS)[number];

const row = z.strictObject({
  id: words(40),
  /** What the schedule calls the joint: "Stud to plate, end nailed". */
  joint: words(80),
  roles: z.array(words(40)).min(1).max(20),
  /** Only these sets. Left out, every set listed. */
  sets: z.array(id).min(1).max(120).optional(),
  fastener: words(80),
  /** piece: for each member. end: at each end that no hanger holds. seat: at each end that bears on a support. length and seam: along it at everyIn, in rows; a seam is between two plies. */
  per: z.enum(FASTENING_COUNTS),
  count: z.number().int().positive().max(100).optional(),
  everyIn: z.number().finite().positive().max(120).optional(),
  rows: z.number().int().positive().max(12).optional(),
  source,
}).refine((r) => (r.per === "length" || r.per === "seam" ? r.everyIn !== undefined && r.count === undefined : r.count !== undefined && r.everyIn === undefined && r.rows === undefined), "states count for a piece, end or seat, and everyIn (and rows) for a length or seam");
export type FasteningRow = z.output<typeof row>;

const price = z.strictObject({
  /** The item's key in the list. */
  // An escaped panel key carries name, three dimensions, treatment and grade.
  item: words(512),
  supplier: words(80),
  productId: words(80).optional(),
  unit: z.enum(PRICE_UNITS),
  /** How many come in a pack. */
  perPack: z.number().int().positive().max(1_000_000).optional(),
  price: z.number().finite().nonnegative().max(10_000_000),
  currency: z.string().refine(isCurrencyCode, "is not a currency code such as USD"),
  /** A list price or estimate, or a supplier's quotation for a stated quantity. */
  kind: z.enum(["list", "estimate", "quote"]),
  /** How many the quotation is for, in the item's own unit. */
  quoted: z.number().finite().positive().optional(),
  source, date: day,
  revision: words(40).optional(),
  validUntil: day.optional(),
  availability: words(80).optional(),
}).refine((p) => (p.unit === "pack") === (p.perPack !== undefined), "states perPack for a pack, and only for a pack")
  .refine((p) => (p.kind === "quote") === (p.quoted !== undefined), "states quoted, the quantity, for a quote and only for a quote");
export type PurchasePrice = z.output<typeof price>;

const settings = z.strictObject({
  /** Wall, floor and roof framing sets and fire blocking sets. */
  framing: z.array(id).min(1).max(120).refine(unique, "names a set twice"),
  lumberOrders: z.array(id).max(10).refine(unique, "names an order twice").optional(),
  panels: z.array(id).max(10).refine(unique, "names a layout twice").optional(),
  fastening: z.array(row).max(60).refine((l) => unique(l.map((r) => r.id)), "names a joint twice").optional(),
  /** Roles whose fastening another document covers, with which. They are not reported as missing. */
  fastenedElsewhere: z.array(z.strictObject({ roles: z.array(words(40)).min(1).max(20), source })).max(10).optional(),
  /** What goes with an anchor or connector and is bought with it: a nut, a plate washer. */
  hardware: z.array(z.strictObject({ item: words(80), with: words(200), count: z.number().int().positive().max(100), source })).max(20).optional(),
  /** More fasteners than counted, for the ones dropped, bent or lost. */
  fastenerAllowance: z.strictObject({ percent: z.number().finite().min(0).max(100), source }).optional(),
});
export type WoodPurchaseSettings = z.output<typeof settings>;
export type WoodPurchaseInput = z.input<typeof settings>;
const prices = z.strictObject({
  /** The day prices are judged on: a quotation past its last day is out of date. */
  asOf: day,
  rows: z.array(price).max(150),
});
export type WoodPrices = z.output<typeof prices>;
export type WoodPricesInput = z.input<typeof prices>;

const SETTINGS: JsonField<WoodPurchaseSettings> = {
  key: "struct.wood_purchase", max: 8000, label: "Wood purchase list", property: "WoodPurchase", schema: settings,
  description: "JSON: { framing, lumberOrders?, panels?, fastening?: [{ id, joint, roles, sets?, fastener, per (piece | end | seat | length | seam), count | everyIn, rows?, source }], fastenedElsewhere?: [{ roles, source }], hardware?: [{ item, with, count, source }], fastenerAllowance?: { percent, source } }. Typed with its sources; nothing is assumed.",
};
const PRICES: JsonField<WoodPrices> = {
  key: "struct.wood_prices", max: 24000, label: "Wood prices", property: "WoodPrices", schema: prices,
  description: "JSON: { asOf, rows: [{ item, supplier, productId?, unit (ea | pack | ft | bd_ft | sq_ft), perPack?, price, currency, kind (list | estimate | quote), quoted?, source, date, revision?, validUntil?, availability? }] }. Prices as a supplier gave them, by the list's item keys. None is built in.",
};
export const woodPurchaseParameters = (): PackParameterSet["parameters"] => jsonParameters([SETTINGS, PRICES], { classId: WOOD_PURCHASE_CLASS, group: "Wood purchase", pset: "MutinyBIM_WoodPurchase" });
export const isWoodPurchase = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === WOOD_PURCHASE_CLASS;
export const woodPurchases = (elements: Readonly<Record<string, BimElement>>): BimElement[] => elementsOfKind(elements, "component").filter(isWoodPurchase).sort((a, b) => (a.id < b.id ? -1 : 1));

export interface ReadWoodPurchase { readonly settings: WoodPurchaseSettings | null; readonly prices: WoodPrices | null; readonly problems: readonly string[] }
const memo = new WeakMap<BimElement, ReadWoodPurchase>();
export function readWoodPurchase(el: BimElement): ReadWoodPurchase {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const out = { settings: readJson(el, SETTINGS, problems) ?? null, prices: readJson(el, PRICES, problems) ?? null, problems };
  memo.set(el, out);
  return out;
}
type Written = { readonly values: Record<string, string | null> } | { readonly refused: string };
const write = <T>(field: JsonField<T>, schema: z.ZodType<T>, value: unknown): Written => {
  const out: Record<string, string | null> = {};
  const parsed = schema.safeParse(value);
  const bad = writeJson(field, parsed.success ? parsed.data : (value as T), out);
  return bad ? { refused: bad } : { values: out };
};
export const woodPurchaseValues = (value: WoodPurchaseInput): Written => write(SETTINGS, settings, value);
/** Prices are written apart from the list, so a new quotation never rewrites what is bought. */
export const woodPricesValues = (value: WoodPricesInput): Written => write(PRICES, prices, value);
export const woodPriceSchema = price;

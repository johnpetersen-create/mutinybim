// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * What a piece list stores: which framing it is of, which pieces it draws and
 * what was issued. The pieces, their cuts and their marks are worked out from
 * the framing on every read. An issue keeps each mark and a digest of its
 * cuts, so a later change to the framing shows against what the shop holds.
 */
export const WOOD_FABRICATION_CLASS = "struct.wood_fabrication";
export const WOOD_FABRICATION_CATEGORY = "wood_fabrication";
const id = z.string().trim().min(1).max(200);
const words = (max: number) => z.string().trim().min(1).max(max);
const unique = (l: readonly unknown[]) => new Set(l).size === l.length;

const settings = z.strictObject({
  framing: z.array(id).min(1).max(120).refine(unique, "names a set twice"),
  /** Which pieces are drawn, by role. Left out, every piece that isn't cut square. */
  draw: z.strictObject({
    roles: z.array(words(40)).min(1).max(30).optional(),
    /** Paper width the drawings are laid out in, inches, at the scale of the view that shows them. */
    widthIn: z.number().finite().min(4).max(40).optional(),
  }).optional(),
});
export type WoodFabricationSettings = z.output<typeof settings>;
export type WoodFabricationInput = z.input<typeof settings>;
const issue = z.strictObject({
  revision: words(20),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "is a date like 2026-12-26"),
  note: words(200).optional(),
  /** Highest number used for each prefix, including marks no longer in the list.
   * An older list supplies just its issued marks. */
  lastNumbers: z.record(z.string().regex(/^[A-Z]+$/), z.number().int().positive()).optional(),
  /** [mark, digest of its cuts, how many]. */
  marks: z.array(z.tuple([z.string().max(12), z.string().max(8), z.number().int().positive()])).max(700),
  /** [mark, digest of its holes and notches], for marks that have any. Left out by an issue made before they were kept: then nothing is said of them. */
  holes: z.array(z.tuple([z.string().max(12), z.string().max(8)])).max(700).optional(),
});
export type WoodFabricationIssue = z.output<typeof issue>;

const SETTINGS: JsonField<WoodFabricationSettings> = {
  key: "struct.wood_fabrication", max: 6000, label: "Wood piece list", property: "WoodFabrication", schema: settings,
  description: "JSON: { framing: [framing set ids], draw?: { roles?: [roles], widthIn? } }. Marks, lengths and cuts are worked out from the framing.",
};
const ISSUED: JsonField<WoodFabricationIssue> = {
  key: "struct.wood_fabrication_issued", max: 16000, label: "Issued pieces", property: "WoodFabricationIssued", schema: issue,
  description: "Written when a piece list is issued: { revision, date, note?, marks: [[mark, digest, count]], holes?: [[mark, digest]] }. What the shop was given, to compare with the framing as it is now.",
};
export const woodFabricationParameters = (): PackParameterSet["parameters"] => jsonParameters([SETTINGS, ISSUED], { classId: WOOD_FABRICATION_CLASS, group: "Wood pieces", pset: "MutinyBIM_WoodFabrication" });
export const isWoodFabrication = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === WOOD_FABRICATION_CLASS;
export const woodFabrications = (elements: Readonly<Record<string, BimElement>>): BimElement[] => elementsOfKind(elements, "component").filter(isWoodFabrication).sort((a, b) => (a.id < b.id ? -1 : 1));

export interface ReadWoodFabrication { readonly settings: WoodFabricationSettings | null; readonly issued: WoodFabricationIssue | null; readonly problems: readonly string[] }
const memo = new WeakMap<BimElement, ReadWoodFabrication>();
export function readWoodFabrication(el: BimElement): ReadWoodFabrication {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const out = { settings: readJson(el, SETTINGS, problems) ?? null, issued: readJson(el, ISSUED, problems) ?? null, problems };
  memo.set(el, out);
  return out;
}
type Written = { readonly values: Record<string, string | null> } | { readonly refused: string };
export function woodFabricationValues(value: WoodFabricationInput): Written {
  const out: Record<string, string | null> = {};
  const refused = writeJson(SETTINGS, value, out);
  return refused ? { refused } : { values: out };
}
export function woodFabricationIssueValues(value: WoodFabricationIssue): Written {
  const out: Record<string, string | null> = {};
  const refused = writeJson(ISSUED, value, out);
  return refused ? { refused } : { values: out };
}

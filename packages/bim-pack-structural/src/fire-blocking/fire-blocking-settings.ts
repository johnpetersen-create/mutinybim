// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, readJson, writeJson, type JsonField } from "../json-parts";
import { concealedSpace, repeatedSpace, type ConcealedSpace } from "./concealed-spaces";
import { isoDay, listedAssembly, stampComparisons, type ListedAssembly } from "./listed-assemblies";

/**
 * Residential fire blocking: what is stored.
 *
 * A fire blocking set is a `component` of class `struct.fire_blocking`. It
 * names the wall, floor and roof framing it coordinates, what the building is,
 * the fireblocking material and, for each place the model can't settle, what
 * the engineer decided. The places and blocks themselves are worked out from
 * the framing on every read until they are saved as parts.
 */

export const FIRE_BLOCKING_CLASS = "struct.fire_blocking";
export const FIRE_BLOCKING_CATEGORY = "fire_blocking";
/** On a part saved from a set: which set, and which block. */
export const FIRE_BLOCK_PART_KEYS = { set: "struct.fire_block_set_id", block: "struct.fire_block_key" } as const;
/** Only in a guest's copy: where the blocks are, and nothing else. */
export const FIRE_BLOCKS_DRAWN_KEY = "struct.fire_blocks_drawn";

/** IRC 2021 R302.11.1, by item. Only two-inch lumber is cut into members here; the others are counted by their face area. */
export const FIREBLOCK_MATERIALS = {
  lumber_2x: "two-inch nominal lumber (R302.11.1 item 1)",
  lumber_two_1x: "two thicknesses of one-inch nominal lumber with broken lap joints (item 2)",
  wsp_23_32: "23/32 in. wood structural panel, joints backed (item 3)",
  particleboard_3_4: "3/4 in. particleboard, joints backed (item 4)",
  gypsum_1_2: "1/2 in. gypsum board (item 5)",
  cement_millboard_1_4: "1/4 in. cement-based millboard (item 6)",
  batts: "batts or blankets of mineral wool or glass fiber, held in place (item 7)",
  cellulose: "cellulose insulation installed as tested for the application (item 8)",
} as const;
export type FireblockMaterial = keyof typeof FIREBLOCK_MATERIALS;

const source = z.string().trim().min(3).max(160);
const ident = z.string().trim().min(1).max(200);
const scope = z.strictObject({
  framing: z.array(ident).min(1).max(40),
  /** R302.11 is for buildings of combustible construction under the IRC; a two-family dwelling has cornice rules of its own. */
  dwelling: z.strictObject({ kind: z.enum(["one_family", "two_family", "townhouse"]), source }),
  material: z.strictObject({ kind: z.enum(Object.keys(FIREBLOCK_MATERIALS) as [FireblockMaterial, ...FireblockMaterial[]]), source }),
  /** The local amendments to R302.11 and R302.12, as the engineer read them ("none", with the ordinance). */
  amendments: z.strictObject({ text: z.string().trim().min(2).max(200), source }).optional(),
  /** The day the set is issued for, to check a listing's last day against. */
  asOf: isoDay.optional(),
});
export type FireBlockingScope = z.infer<typeof scope>;
const decision = z.strictObject({
  /** The place's key, as the set reads it. */
  at: z.string().trim().min(1).max(300),
  /** block: cut blocks there. noted: it is handled as the note says. */
  do: z.enum(["block", "noted"]),
  note: z.string().trim().min(3).max(200).optional(),
  source,
});
export type FireBlockingDecision = z.infer<typeof decision>;
const floor = z.strictObject({ framing: ident, members: z.enum(["solid", "open_web"]), ceiling: z.enum(["direct", "suspended"]),
  /** What its draftstops are made of (R302.12.1). */
  draftstop: z.strictObject({ material: z.enum(["gypsum_board", "wood_structural_panel", "other_approved"]), thicknessIn: z.number().positive().max(6), text: z.string().trim().min(3).max(120).optional(), source }).optional(),
  source });
export type FireBlockingFloor = z.infer<typeof floor>;
const saved = z.strictObject({ signature: z.string().max(16), count: z.number().int().nonnegative() });

const SCOPE: JsonField<FireBlockingScope> = {
  key: "struct.fire_blocking_scope", max: 6000, label: "Fire blocking scope", property: "Scope", schema: scope,
  description: "JSON: { framing: [framing set ids], dwelling: { kind: one_family | two_family | townhouse, source }, material: { kind, source }, amendments?: { text, source }, asOf?: YYYY-MM-DD }.",
};
const DECISIONS: JsonField<FireBlockingDecision[]> = {
  key: "struct.fire_blocking_decisions", max: 6000, label: "Fire blocking decisions", property: "Decisions", schema: z.array(decision).max(60),
  description: "JSON list: { at (a place's key), do: block | noted, note?, source }. What the engineer decided where the model can't settle it.",
};
const FLOORS: JsonField<FireBlockingFloor[]> = {
  key: "struct.fire_blocking_floors", max: 1600, label: "Floor assemblies", property: "FloorAssemblies", schema: z.array(floor).max(20),
  description: "JSON list: { framing, members: solid | open_web, ceiling: direct | suspended, draftstop?: { material, thicknessIn, source }, source }. What draftstopping (R302.12) turns on, for a floor over 1,000 sq ft.",
};
const SPACES: JsonField<ConcealedSpace[]> = {
  key: "struct.fire_blocking_spaces", max: 8000, label: "Concealed spaces the model doesn't draw", property: "Spaces", schema: z.array(concealedSpace).max(30),
  description: "JSON list, mm: { kind: soffit | stringers | under_stair | chimney | fireplace | chase | unit_separation, ..., source }. What the engineer states of a soffit, a stair's stringers, the space under it, a chimney, a chase or the line between two dwelling units.",
};
const ASSEMBLIES: JsonField<ListedAssembly[]> = {
  key: "struct.fire_blocking_assemblies", max: 6000, label: "Listed assemblies supplied", property: "ListedAssemblies", schema: z.array(listedAssembly).max(20),
  description: "JSON list: { id, kind: shaft | penetration, covers, design, document, standard, hours, permits, limits, builtAnnularIn?, built?, expires?, matched?, source }. Tested or listed assemblies someone supplied for a rated chase or a service through a rated wall or floor. Never worked out here.",
};
const SAVED: JsonField<z.infer<typeof saved>> = { key: "struct.fire_blocking_saved", max: 200, label: "Saved as parts", property: "Saved", schema: saved, description: "Written when the blocks are saved as parts: what they were worked out from, and how many." };

export const fireBlockingParameters = (): PackParameterSet["parameters"] => {
  const part = (key: string, label: string, property: string, copyReference?: "elementId") => ({ key, label, classes: ["struct.framing_part"], valueType: "text" as const, maxLength: 300, group: "Fire blocking", description: label, ifc: { pset: "MutinyBIM_FireBlocking", property }, ...(copyReference ? { copyReference } : {}) });
  return [
    ...jsonParameters([SCOPE, DECISIONS, FLOORS, SPACES, ASSEMBLIES, SAVED], { classId: FIRE_BLOCKING_CLASS, group: "Fire blocking", pset: "MutinyBIM_FireBlocking" }),
    part(FIRE_BLOCK_PART_KEYS.set, "Fire blocking set this block was saved from", "BlockingSet", "elementId"),
    part(FIRE_BLOCK_PART_KEYS.block, "Which block of the set this is", "Block"),
  ];
};
export const isFireBlocking = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === FIRE_BLOCKING_CLASS;

export interface FireBlockingSettings { readonly scope: FireBlockingScope | null; readonly decisions: readonly FireBlockingDecision[]; readonly floors: readonly FireBlockingFloor[]; readonly spaces: readonly ConcealedSpace[]; readonly assemblies: readonly ListedAssembly[]; readonly saved: z.infer<typeof saved> | null }
export function readFireBlockingSettings(el: BimElement): { readonly settings: FireBlockingSettings; readonly problems: readonly string[] } {
  const problems: string[] = [];
  return { settings: { scope: readJson(el, SCOPE, problems) ?? null, decisions: readJson(el, DECISIONS, problems) ?? [], floors: readJson(el, FLOORS, problems) ?? [], spaces: readJson(el, SPACES, problems) ?? [], assemblies: readJson(el, ASSEMBLIES, problems) ?? [], saved: readJson(el, SAVED, problems) ?? null }, problems };
}
export function fireBlockingValues(s: { readonly scope: FireBlockingScope; readonly decisions?: readonly FireBlockingDecision[]; readonly floors?: readonly FireBlockingFloor[]; readonly spaces?: readonly ConcealedSpace[]; readonly assemblies?: readonly ListedAssembly[]; /** The listings stored before: a comparison made with one keeps its digest. */ readonly had?: readonly ListedAssembly[] }): { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string } {
  const out: Record<string, string | null> = {};
  const refused = writeJson(SCOPE, s.scope, out) ?? writeJson(DECISIONS, [...(s.decisions ?? [])], out) ?? writeJson(FLOORS, [...(s.floors ?? [])], out) ?? writeJson(SPACES, [...(s.spaces ?? [])], out) ?? writeJson(ASSEMBLIES, stampComparisons(s.assemblies ?? [], s.had), out);
  if (refused) return { refused };
  const twice = repeatedSpace(s.spaces ?? []);
  if (twice) return { refused: `${twice.replace("_", " ")} is stated twice in spaces: give each its own id, or merge them.` };
  const covered = new Map<string, string>();
  for (const a of s.assemblies ?? []) {
    if (a.permits.annularIn && a.permits.annularIn.min > a.permits.annularIn.max) return { refused: `assembly ${a.id}'s smallest gap is larger than its largest.` };
    if (a.permits.insulationIn && a.permits.insulationIn.min > a.permits.insulationIn.max) return { refused: `assembly ${a.id}'s least insulation is more than its most.` };
    for (const c of a.covers) {
      const other = covered.get(c);
      if (other !== undefined) return { refused: `assemblies ${other} and ${a.id} both cover ${c}: name one.` };
      covered.set(c, a.id);
    }
  }
  for (const d of s.decisions ?? []) if (d.do === "noted" && !d.note) return { refused: `the decision at ${d.at} is "noted" and has no note: say how the place is handled.` };
  return { values: out };
}
export function savedValues(v: { readonly signature: string; readonly count: number } | null): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (v) writeJson(SAVED, v, out);
  else out[SAVED.key] = null;
  return out;
}
export function readDrawnBlocks(el: BimElement): readonly (readonly number[])[] | null {
  const values = el.kind === "component" ? el.values : undefined;
  const raw = values?.[FIRE_BLOCKS_DRAWN_KEY];
  if (typeof raw !== "string" || values?.[SCOPE.key] !== undefined) return null;
  try { return z.array(z.array(z.number().finite()).length(7)).safeParse(JSON.parse(raw)).data ?? []; } catch { return []; }
}

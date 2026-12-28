// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * A frost-protected shallow foundation against IRC 2021 R403.3: the insulation
 * provided against what the engineer read from the code's table for the site's
 * air-freezing index, and the conditions the section sets on it. The table is
 * never looked up here. A thing not stated is not checked, and never passes.
 * A design to ASCE 32 is outside this and is refused.
 */

const words = z.string().trim().min(3).max(200);
const non = z.number().finite().nonnegative();
const layout = {
  verticalR: non.max(100), wallR: non.max(100), cornerR: non.max(100),
  /** The dimensions the code's figure letters: horizontal insulation out from the wall, out at the corners, and along the wall from each corner. 0 where the table asks for none. */
  aIn: non.max(240), bIn: non.max(240), cIn: non.max(240),
};
export const frostInsulationSchema = z.strictObject({
  design: z.enum(["irc", "asce32"]),
  /** Degree-days F below freezing. */
  airFreezingIndex: z.strictObject({ value: non.max(20_000), source: words }).optional(),
  /** The least monthly mean temperature the building is held at. */
  heated: z.strictObject({ monthlyMeanF: z.number().finite().min(-60).max(120), source: words }).optional(),
  /** Any unheated space on this foundation or against it: a porch, garage, carport, utility room, or an unheated basement or crawl space. */
  unheatedSpaces: z.strictObject({ any: z.boolean(), source: words }).optional(),
  /** The engineer's reading of the code's table at that index. */
  required: z.strictObject({ ...layout, depthIn: non.max(240), source: words }).optional(),
  provided: z.strictObject({
    ...layout, material: z.enum(["EPS", "XPS", "other"]),
    /** The standard on its label. */
    standard: z.string().trim().min(3).max(60),
    /** The R-values are long-term ones for damp ground, not the dry ones on a data sheet. */
    longTermR: z.boolean(), source: words,
  }).optional(),
  /** Over the horizontal insulation, where there is any. */
  cover: z.strictObject({ belowGradeIn: non.max(240), protectedBy: words.optional() }).optional(),
  drainage: z.strictObject({ gradeFallsAway: z.boolean(), groupISoil: z.boolean(), gravelDrained: z.boolean().optional(), source: words }).optional(),
  termites: z.strictObject({ veryHeavy: z.boolean(), accepted: words.optional(), source: words }).optional(),
});
export type FrostInsulation = z.output<typeof frostInsulationSchema>;

export interface InsulationItem { readonly key: string; readonly label: string; readonly status: "met" | "short" | "not_checked"; readonly clause: string; readonly why: string }
export interface InsulationRead {
  /** "met" only when every item is. */
  readonly status: "met" | "short" | "not_checked";
  readonly items: readonly InsulationItem[];
  readonly depthIn: number | null;
}
/** IRC 2021 R403.3. */
export const FROST_HEATED_F = 64;
const HORIZONTAL_COVER_IN = 12, HORIZONTAL_OUT_IN = 24;

export function checkFrostInsulation(x: FrostInsulation | undefined): InsulationRead {
  if (!x) return { status: "not_checked", depthIn: null, items: [{ key: "insulation", label: "Frost insulation", status: "not_checked", clause: "IRC 2021 R403.3", why: "State the insulation: the air-freezing index, what the code asks for and what is there." }] };
  if (x.design === "asce32") return { status: "not_checked", depthIn: null, items: [{ key: "insulation", label: "Frost insulation", status: "not_checked", clause: "ASCE 32", why: "A design to ASCE 32 is outside this check. State the depth it gives as the frost depth, with its source." }] };
  const items: InsulationItem[] = [];
  const say = (key: string, label: string, clause: string, ok: boolean | null, why: string) => { items.push({ key, label, clause: `IRC 2021 ${clause}`, status: ok === null ? "not_checked" : ok ? "met" : "short", why }); };
  const { airFreezingIndex: index, heated, unheatedSpaces: cold, required: need, provided: have, cover, drainage, termites } = x;

  say("index", "Air-freezing index", "R403.3", index ? true : null, index ? `${index.value} F-days (${index.source}).` : "State the air-freezing index and its source: the code's table is read by it.");
  say("heated", "Heated building", "R403.3", heated ? heated.monthlyMeanF >= FROST_HEATED_F - 1e-9 : null, heated ? `Held at a monthly mean of ${heated.monthlyMeanF} F (${heated.source}); at least 64 F is asked for.` : "State the monthly mean temperature it is held at. Heat is never assumed.");
  say("unheated", "No unheated space on it", "R403.3, R403.3.1", cold ? !cold.any : null, !cold ? "State whether any unheated space stands on this foundation or against it." : cold.any ? `There is one (${cold.source}). The section leaves unheated spaces out, and where one adjoins, its own insulation isn't checked here.` : cold.source);
  const parts = [["verticalR", "Vertical insulation, R"], ["wallR", "Horizontal insulation along walls, R"], ["cornerR", "Horizontal insulation at corners, R"], ["aIn", "Horizontal insulation out from the wall (A), in"], ["bIn", "Horizontal insulation out at corners (B), in"], ["cIn", "Along the wall from each corner (C), in"]] as const;
  if (!need || !have) say("amount", "Insulation provided", "Table R403.3(1)", null, [...(need ? [] : ["State required: the values the engineer reads from the code's table at this index."]), ...(have ? [] : ["State provided: what is there."])].join(" "));
  else for (const [k, label] of parts) say(k, label, "Table R403.3(1)", have[k] >= need[k] - 1e-9, `${have[k]} there, ${need[k]} asked for (${need.source}).`);
  if (have) {
    say("material", "Insulation material", "R403.3", have.material !== "other" && /\bC ?578\b/i.test(have.standard), have.material === "other" ? "Only expanded or extruded polystyrene is allowed." : `${have.material}, labeled ${have.standard}. ASTM C578 is asked for.`);
    say("long_term", "Long-term R-values", "Table R403.3(1)", have.longTermR ? true : null, have.longTermR ? "Stated for damp ground over time." : "Show the long-term R-values in damp ground. Dry ones are higher.");
    const out = Math.max(have.aIn, have.bIn);
    if (out > 0) {
      const thin = cover !== undefined && cover.belowGradeIn < HORIZONTAL_COVER_IN - 1e-9, far = out > HORIZONTAL_OUT_IN + 1e-9;
      say("cover", "Cover over horizontal insulation", "R403.3.2", !cover ? null : !(thin || far) || cover.protectedBy !== undefined, !cover ? "State how deep the horizontal insulation lies." : !(thin || far) ? `${cover.belowGradeIn} in below grade and no more than 24 in out.` : `${thin ? `It lies ${cover.belowGradeIn} in below grade, under 12 in` : `It runs ${out} in out, over 24 in`}: ${cover.protectedBy ? `protected by ${cover.protectedBy}` : "a slab, board or paving over it is asked for and none is stated"}.`);
    }
  }
  say("drainage", "Drainage", "R403.3.3", !drainage ? null : drainage.gradeFallsAway && (drainage.groupISoil || drainage.gravelDrained === true), !drainage ? "State whether the ground falls away, the soil group and any drain." : !drainage.gradeFallsAway ? "The ground isn't said to fall away from the building." : drainage.groupISoil ? `Ground falls away; Group I soil (${drainage.source}).` : drainage.gravelDrained ? `Ground falls away, and the gravel under it drains to daylight or a sewer (${drainage.source}).` : "The soil isn't Group I, so gravel drained to daylight or a sewer is asked for and isn't stated.");
  say("termites", "Foam in the ground and termites", "R403.3.4", !termites ? null : !termites.veryHeavy || termites.accepted !== undefined, !termites ? "State whether termite damage here is very heavy." : !termites.veryHeavy ? termites.source : termites.accepted ? `Very heavy, and accepted by R318.4: ${termites.accepted}.` : "Very heavy, and foam in the ground isn't shown to be allowed by R318.4.");
  return { status: items.some((i) => i.status === "short") ? "short" : items.every((i) => i.status === "met") ? "met" : "not_checked", items, depthIn: need?.depthIn ?? null };
}

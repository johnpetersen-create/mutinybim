// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { CfsCheck } from "./cfs-check";

/**
 * How the building's lean gets into a wall's shear, strapped or sheathed. S100 C1.2.1.1 grows
 * every force that comes from the lean by B2, a number for a whole story and
 * direction that one wall can't work out. So the engineer says: the shear has
 * the lean in it, or it doesn't and this is its B2. Silence is not one of the
 * answers. Nor is the building code's own limit on when to count the lean: that
 * can be said, but S100 asks for B2 all the same, so it closes nothing.
 *
 * All of a wall's own force is in proportion to its shear, so B2
 * multiplies that, once. Gravity on the chord comes without the lean and is
 * never multiplied, and the story above has its own B2.
 * docs/review/cfs-verification/SWAY.md has the reasons and what isn't settled.
 */

const words = z.string().trim().min(3).max(300);
export const cfsSwaySchema = z.discriminatedUnion("kind", [
  /** The shear comes from an analysis that has the lean in it. `b2`: how much the lean grew it, where that is known. */
  z.strictObject({ kind: z.literal("included"), b2: z.number().finite().min(1).max(5).optional(), source: words }),
  /** The shear is first-order. `method` is the one B2 was worked out for: ASD's B2 is larger, and is not LRFD's. */
  z.strictObject({ kind: z.literal("factor"), b2: z.number().finite().min(1).max(5), method: z.enum(["ASD", "LRFD"]), source: words }),
  /** Seismic only: the building code leaves the lean out at this story's stability coefficient. It is recorded, and S100's B2 stays open. */
  z.strictObject({ kind: z.literal("not_required"), stabilityCoefficient: z.number().finite().nonnegative().max(1), source: words }),
]);
export type CfsSway = z.output<typeof cfsSwaySchema>;

/** S100 C1.1.1.2: past this the notional loads go in with the lateral ones too, which a factor on the shear leaves out. */
export const B2_MOST = 1.7;
/**
 * The stability coefficient ASCE 7-16 12.8.7 counts the lean from. Read in the 2015 NEHRP Provisions (FEMA P-1050),
 * whose commentary on that section says it doesn't set aside a material standard that always asks for the lean.
 * S100 C1 is one, so no coefficient closes the check.
 */
export const STABILITY_MOST = 0.1;

export function swayRefusal(sway: CfsSway | undefined, i: { readonly basis: "seismic" | "other"; readonly method: "ASD" | "LRFD" }): string | null {
  if (sway?.kind === "factor") {
    if (sway.method !== i.method) return `The B2 was worked out for ${sway.method} and this wall is ${i.method}. S100 C1.2.1.1 puts 1.6 times the loads in an ASD one, so they aren't the same number.`;
    if (sway.b2 > B2_MOST) return `A B2 of ${sway.b2} is over ${B2_MOST}. S100 C1.1.1.2 then wants the notional loads beside the lateral ones. State the shear from an analysis that has both (sway kind included).`;
  }
  if (sway?.kind === "not_required") {
    if (i.basis !== "seismic") return "Only a seismic design can leave the building's lean out by its stability coefficient (ASCE 7 12.8.7). State a shear that has it, or its B2.";
    if (sway.stabilityCoefficient > STABILITY_MOST) return `A stability coefficient of ${sway.stabilityCoefficient} is over ${STABILITY_MOST}, so ASCE 7 12.8.7 doesn't let the lean be left out. State a shear that has it, or its B2.`;
  }
  return null;
}

/** What the stated shear is multiplied by. */
export const swayFactor = (sway: CfsSway | undefined): number => (sway?.kind === "factor" ? sway.b2 : 1);

/**
 * How much more a chord's moments would be if B2 grew them even past the force
 * the wall yields at. The parts stop at that force. AISI's 2020 commentary
 * grows the moment and doesn't mention the stop. `grew` is how much the stated B2 did
 * raise the force. An analysis that doesn't say how much is taken at the most.
 */
export const growthLeft = (sway: CfsSway, atYield: boolean, grew: number): number =>
  !atYield || sway.kind === "not_required" ? 1 : Math.max(1, (sway.b2 ?? B2_MOST) / grew);

/** The check every wall that has to say it gets. `left` over 1 is where the two readings of a yielding wall part, and `over` whether the larger fails its chords. */
export function swayCheck(sway: CfsSway | undefined, w: { readonly firstOrderLb: number; readonly shearLb: number; readonly left: number; readonly over: boolean }): CfsCheck {
  const row = { key: "sway", label: "The building's lean (P-Delta, B2)", demand: null, capacity: null, unit: "lbf", ratio: null, clause: "C1.2.1.1" } as const;
  if (!sway) return { ...row, status: "not_checked", how: "Nothing says whether the stated shear has the building's lean in it. The lean adds to the shear, and through it to the strap, chords, hold-downs and track. State a shear that has it, a B2 for it, or why none is needed (sway)" };
  const said = sway.kind === "included" ? `in the stated shear${sway.b2 === undefined ? "" : `, which it grew ${sway.b2} times`}, from ${sway.source}`
    : sway.kind === "factor" ? `${Math.round(w.firstOrderLb)} lb times a B2 of ${sway.b2} is ${Math.round(w.shearLb)} lb, from ${sway.source}`
    : `left out at a stability coefficient of ${sway.stabilityCoefficient}, from ${sway.source}`;
  if (w.over) return { ...row, status: "not_checked", how: `${said}. The wall yields before the chords' moments grow by all of it, and they are checked at that force. AISI's 2020 commentary grows the moment by B2 and doesn't mention that limit. Grown ${w.left.toFixed(2)} times more, the chord would be over${sway.kind === "included" && sway.b2 === undefined ? `. That is the most S100 allows without more loads: state how much the lean grew the shear (sway.b2)` : ""}. Settle which applies` };
  if (sway.kind === "not_required") return { ...row, status: "not_checked", how: `${said}. ASCE 7 12.8.7 allows that for its own drift and story forces, and doesn't set aside S100 C1.2.1.1, which multiplies member forces by B2 with no such limit. At this coefficient B2 is about ${(1 / (1 - sway.stabilityCoefficient)).toFixed(2)} or more. State a B2 (kind factor), or a shear that has it (kind included)` };
  return { ...row, status: "ok", how: said };
}

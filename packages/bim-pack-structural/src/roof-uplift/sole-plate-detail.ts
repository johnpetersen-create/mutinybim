// SPDX-License-Identifier: Apache-2.0
import type { SolePlate } from "./roof-uplift-settings";

/**
 * A bottom plate pulled up between its bolts bends across its grain, and NDS
 * 2018 gives no design value for that (3.8.2: avoid it, or reinforce for all
 * of it). So it is never passed by a stress: only by the detail that keeps
 * it from happening. SDPWS 2021 4.3.6.4.3 and 4.4.1.6: a steel plate washer
 * under each nut, at least 0.229 by 3 by 3 in., its edge within 1/2 in. of
 * the plate's edge on the sheathed side; a slotted hole at most 3/16 in. wide
 * over the bolt and 1-3/4 in. long, with a standard cut washer under the nut.
 *
 * 4.3.6.4.3 lets a wall under 400 plf nominal, or one whose bolts resist shear
 * only, use less. Neither is taken here: these bolts are pulled up.
 *
 * Returns what is wrong with the detail; nothing when it is as the standard
 * has it. One function on its own, so that the pack's shared one can take its
 * place.
 */
const PLATE_WASHER = { thicknessIn: 0.229, sideIn: 3, edgeIn: 0.5, slotOverIn: 3 / 16, slotLengthIn: 1.75, section: "SDPWS 2021 4.3.6.4.3 and 4.4.1.6" } as const;
export function solePlateIssues(p: Pick<SolePlate, "load" | "washer">): readonly string[] {
  if (p.load === "past_plate") return [];
  const w = p.washer, r = PLATE_WASHER, out: string[] = [];
  if (!w) return [`state the plate washers: across its grain a bottom plate has no design value (NDS 3.8.2)`];
  if (w.thicknessIn < r.thicknessIn - 1e-9) out.push(`its plate washers are ${w.thicknessIn} in. thick, under ${r.thicknessIn}`);
  if (Math.min(w.widthIn, w.lengthIn) < r.sideIn - 1e-9) out.push(`its plate washers are ${w.widthIn} x ${w.lengthIn} in., under 3 x 3`);
  if (w.edgeIn > r.edgeIn + 1e-9) out.push(`its plate washers stop ${w.edgeIn} in. from the plate's sheathed edge, more than 1/2`);
  if (w.slot) {
    if (w.slot.overIn > r.slotOverIn + 1e-9 || w.slot.lengthIn > r.slotLengthIn + 1e-9) out.push(`its washers' slots are over 3/16 in. wider than the bolt or 1-3/4 in. long`);
    if (!w.slot.cutWasher) out.push("its slotted washers have no standard cut washer under the nut");
  }
  return out;
}

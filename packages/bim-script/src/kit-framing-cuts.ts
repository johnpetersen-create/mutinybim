// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf } from "@permitzip/bim-kernel";
import { framingCutsOf, isWoodFramingSet, type FramingCutGroup } from "@permitzip/bim-pack-structural";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { onWorkingIfAny } from "./working";

/**
 * structural.framingCuts: what the pipes, ducts and conduits cut out of the
 * wood framing, member by member, against the 2021 IRC's cutting, boring and
 * notching limits. Read only: no run is moved and no member is cut.
 */
export interface FramingCutInfo {
  readonly run: string;
  readonly system: string;
  readonly framing: string;
  /** The worst of its cuts. over: past a limit. review: allowed only with something the model doesn't show. not_checked: no confirmed IRC 2021 record. not_covered: the code gives no limit. */
  readonly status: "ok" | "review" | "over" | "not_covered" | "not_checked";
  readonly cuts: readonly {
    readonly member: string; readonly role: string; readonly size: string; readonly shape: "bore" | "notch" | "severed" | "lengthwise";
    readonly cut: Measure; readonly depth: Measure; readonly edge: Measure; readonly at: { readonly x: Measure; readonly y: Measure; readonly elevation: Measure };
    readonly status: FramingCutInfo["status"]; readonly clause: string; readonly why: string; readonly shieldPlate: boolean;
  }[];
  /** What can be done, and by whom: the trade moves its run, the structural engineer changes a member. */
  readonly options: readonly { readonly owner: "trade" | "structural"; readonly text: string }[];
}
const mm = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
const info = (g: FramingCutGroup): FramingCutInfo => ({
  run: g.runId, system: g.systemId, framing: g.framingId, status: g.status, options: g.options,
  cuts: g.cuts.map((c) => ({ member: c.member, role: c.role, size: c.size, shape: c.shape, cut: mm(c.cutMm), depth: mm(c.depthMm), edge: mm(c.edgeMm), at: { x: mm(c.at.x), y: mm(c.at.y), elevation: mm(c.at.z) }, status: c.status, clause: c.clause, why: c.why, shieldPlate: c.shieldPlate })),
});

export const framingCuts = {
  /** Every run through one wall, floor or roof framing set, or through all of them, worst first. */
  framingCuts(ctx: ScriptContext, framing?: string): FramingCutInfo[] {
    const elements = elementsOf(ctx);
    const one = framing === undefined ? undefined : elements[framing];
    if (framing !== undefined && (!one || !isWoodFramingSet(one))) throw new ScriptRunError(`structural.framingCuts: ${framing} is not a wood wall, floor or roof framing set in what this script reads.`);
    const units = onWorkingIfAny(ctx, unitSystemOf);
    const sets = one ? [one] : Object.values(elements).filter(isWoodFramingSet).sort((a, b) => (a.id < b.id ? -1 : 1));
    return sets.flatMap((el) => framingCutsOf(elements, el, units)?.groups ?? []).map(info);
  },
};

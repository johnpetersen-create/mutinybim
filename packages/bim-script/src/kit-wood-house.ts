// SPDX-License-Identifier: Apache-2.0
import { houseSetsOf, isHouseSubject, woodHouseStatus, woodTakeoffOf, type HouseStage, type HouseState, type TakeoffGroup, type TakeoffLine } from "@permitzip/bim-pack-structural";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.woodHouseStatus / woodTakeoff: a whole wood house at once. The
 * first says which stage of it is done, failing, out of date or not started;
 * the second counts what it is built from. Both only read, and both say what
 * they could not.
 */
export interface WoodHouseOptions {
  /** The house's wall, floor and roof framing sets; or a lumber order, gravity load transfer or fire blocking set, which stands for the framing it lists. */
  readonly framing: readonly string[];
}
export interface WoodHouseStatusInfo {
  /** The worst state of any row. A pass is not an approval. */
  readonly state: HouseState;
  readonly rows: readonly { readonly stage: HouseStage; readonly id: string | null; readonly state: HouseState; readonly reasons: readonly string[] }[];
}
export interface WoodTakeoffInfo {
  readonly lines: readonly { readonly group: TakeoffGroup; readonly item: string; readonly quantity: Measure | number; readonly unit: "ea" | "bd ft" | "length" | "area"; readonly from: readonly string[]; readonly basis: string }[];
  /** What could not be counted, and what would supply it. */
  readonly missing: readonly { readonly group: TakeoffGroup; readonly why: string }[];
}
const OPTIONS = knownOptionKeys<WoodHouseOptions>({ framing: true });

function setsOf(ctx: ScriptContext, options: WoodHouseOptions, call: string): readonly string[] {
  assertKnownOptions(options, OPTIONS, call);
  const elements = elementsOf(ctx);
  return [...new Set(options.framing.flatMap((id) => {
    const el = elements[id];
    if (!isHouseSubject(el)) throw new ScriptRunError(`${call}: ${id} is not a wood framing set, lumber order, gravity load transfer or fire blocking set in what this script reads.`);
    return houseSetsOf(elements, el);
  }))];
}
const quantity = (l: TakeoffLine): Pick<WoodTakeoffInfo["lines"][number], "quantity" | "unit"> =>
  l.unit === "mm" ? { quantity: measure("length", Math.round(l.quantity) / 1000, "m"), unit: "length" }
    : l.unit === "mm2" ? { quantity: measure("area", Math.round(l.quantity / 1e4) / 100, "m2"), unit: "area" }
      : { quantity: Math.round(l.quantity * 10) / 10, unit: l.unit };

export const woodHouse = {
  /** Every stage of a wood house, from framing to lumber order: pass, fail, stale, incomplete, unsupported, not started or review required, each with why. */
  woodHouseStatus(ctx: ScriptContext, options: WoodHouseOptions): WoodHouseStatusInfo {
    const s = woodHouseStatus(elementsOf(ctx), setsOf(ctx, options, "structural.woodHouseStatus"), unitsOf(ctx));
    return { state: s.state, rows: s.rows };
  },
  /** What a wood house is built from, counted from its sets, and what could not be counted. */
  woodTakeoff(ctx: ScriptContext, options: WoodHouseOptions): WoodTakeoffInfo {
    const t = woodTakeoffOf(elementsOf(ctx), setsOf(ctx, options, "structural.woodTakeoff"), unitsOf(ctx));
    return { lines: t.lines.map((l) => ({ group: l.group, item: l.item, ...quantity(l), from: l.from, basis: l.basis })), missing: t.missing };
  },
};

// SPDX-License-Identifier: Apache-2.0
import { framingSetsOf, isWoodOrderSubject, woodOrderOf, type WoodCutRow } from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.woodCutList: one lumber list from the framing as it is now, every
 * cut and the stock to order. Read only.
 */
export interface WoodCutListOptions {
  /** Wall, floor and roof framing sets and fire blocking sets. A fire blocking set stands for the whole house it lists. */
  readonly framing: readonly string[];
  /** Stock lengths to cut from; 8 to 24 ft when left out. */
  readonly stock?: readonly Measure[];
  readonly kerf?: Measure;
}
export interface WoodCutInfo { readonly size: string; readonly length: Measure; readonly count: number; readonly uses: readonly string[] }
export interface WoodCutListInfo {
  readonly pieces: number;
  readonly cuts: readonly WoodCutInfo[];
  readonly stock: readonly { readonly size: string; readonly length: Measure; readonly count: number; readonly boardFeet: number }[];
  readonly boardFeet: number;
  /** Share of the stock's length left over, 0 to 1. No waste allowance is added. */
  readonly leftOver: number;
  /** Sizes whose boards are a good plan, not proved the least that could be bought. */
  readonly notLeast: readonly string[];
  /** Sawn pieces longer than any stock, and engineered wood, which its maker cuts. */
  readonly tooLong: readonly WoodCutInfo[];
  readonly engineered: readonly WoodCutInfo[];
  readonly notes: readonly string[];
}
const OPTIONS = knownOptionKeys<WoodCutListOptions>({ framing: true, stock: true, kerf: true });
const mm = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
const row = (r: WoodCutRow): WoodCutInfo => ({ size: r.size, length: mm(r.lengthMm), count: r.count, uses: r.uses });

export const woodOrder = {
  /** Every cut in these framing sets, and the stock lengths to order for them. */
  woodCutList(ctx: ScriptContext, options: WoodCutListOptions): WoodCutListInfo {
    const call = "structural.woodCutList";
    assertKnownOptions(options, OPTIONS, call);
    const elements = elementsOf(ctx);
    const sets = options.framing.flatMap((id) => { const el = elements[id]; if (!isWoodOrderSubject(el)) throw new ScriptRunError(`${call}: ${id} is not a wood framing or fire blocking set in what this script reads.`); return framingSetsOf(elements, el); });
    const o = woodOrderOf(elements, sets, { ...(options.stock ? { stockFeet: options.stock.map((s) => measureIn(s, "ft")) } : {}), ...(options.kerf ? { kerfMm: measureIn(options.kerf, "mm") } : {}) });
    return { pieces: o.pieces.length, cuts: o.cuts.map(row), stock: o.stock.map((s) => ({ size: s.size, length: mm(s.stockFt * 304.8), count: s.count, boardFeet: Math.round(s.boardFeet * 10) / 10 })), boardFeet: Math.round(o.boardFeet), leftOver: Math.round(o.leftOver * 1000) / 1000, notLeast: o.notLeast, tooLong: o.tooLong.map(row), engineered: o.engineered.map(row), notes: o.notes };
  },
};

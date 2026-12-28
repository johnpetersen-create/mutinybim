// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  isFireBlocking, isFloorFraming, isLumberOrder, isRoofFraming, isWallFraming, LUMBER_ORDER_CATEGORY, LUMBER_ORDER_CLASS, lumberOrderOf, lumberOrders, lumberOrderValues,
  type LumberOrderInput, type OrderPiece,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.lumberOrder / lumberOrderOf / lumberOrders: what to buy for the
 * wood framing, and how to cut it.
 *
 * The engineer states the wood for each size, the lengths sold and the saw
 * cut, with a source. The kit counts the framing's own members, plans the
 * cuts and says what it left out. It assumes no species, grade or length,
 * and changes no framing.
 */

export type LumberOrderSpec = LumberOrderInput & {
  /** The level it is listed on. Left out: the first framing set's own. */
  readonly level?: string;
  /** Rewrite this order; leave out to create one. */
  readonly id?: string;
};
/** Inches throughout. */
export interface LumberGroupInfo {
  readonly material: string; readonly size: string; readonly species: string; readonly grade: string; readonly treatment: string | null; readonly source: string;
  readonly pieces: number;
  /** spare: sticks over the plan's count. The other figures are the plan alone. */
  readonly buy: readonly { readonly lengthIn: number; readonly count: number; readonly spare: number }[];
  readonly netIn: number; readonly sawCutsIn: number; readonly offcutsIn: number; readonly boughtIn: number; readonly boardFeet: number | null; readonly orderedBoardFeet: number | null;
  /** No plan from the stated lengths buys less than leastIn; least says whether this plan reaches the least there is. */
  readonly leastIn: number; readonly least: boolean;
  readonly cuts: readonly { readonly sticks: number; readonly lengthIn: number; readonly each: readonly { readonly lengthIn: number; readonly count: number }[]; readonly offcutIn: number; readonly pieces: readonly string[] }[];
}
export interface LumberOrderInfo {
  readonly id: string;
  /** Every member of the listed framing is in the plan, and that framing has no errors. */
  readonly complete: boolean;
  readonly groups: readonly LumberGroupInfo[];
  readonly leftOut: readonly { readonly why: "no_material" | "too_long" | "not_sawn"; readonly set: string; readonly member: string; readonly role: string; readonly size: string; readonly lengthIn: number }[];
  readonly count: { readonly framing: number; readonly whole: number; readonly joined: number; readonly leftOut: number };
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC = knownOptionKeys<LumberOrderSpec>({ sets: true, kerfIn: true, materials: true, joined: true, level: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const feet = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
const inch = (mm: number) => Math.round((mm / 25.4) * 10000) / 10000;

function info(ctx: ScriptContext, el: BimElement): LumberOrderInfo {
  const r = lumberOrderOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail("structural.lumberOrderOf", `${el.id} is not a lumber order.`);
  const piece = (p: OrderPiece) => ({ set: p.set, member: p.member, role: p.role, size: p.size, lengthIn: inch(p.lengthMm) });
  return {
    id: r.id, complete: r.complete,
    groups: r.groups.map((g) => ({
      material: g.material.id, size: g.size, species: g.material.species, grade: g.material.grade, treatment: g.material.treatment ?? null, source: g.material.source, pieces: g.pieces.length,
      buy: g.buy.map((b) => ({ lengthIn: inch(b.stockMm), count: b.count, spare: b.spare })), netIn: inch(g.netMm), sawCutsIn: inch(g.kerfMm), offcutsIn: inch(g.offcutMm), boughtIn: inch(g.boughtMm), boardFeet: feet(g.boardFeet), orderedBoardFeet: feet(g.orderedBoardFeet),
      leastIn: inch(g.boundMm), least: g.least,
      cuts: g.patterns.map((p) => ({ sticks: p.count, lengthIn: inch(p.stockMm), each: p.cuts.map((c) => ({ lengthIn: inch(c.lengthMm), count: c.count })), offcutIn: inch(p.offcutMm), pieces: p.pieces })),
    })),
    leftOut: r.leftOut.map((l) => ({ why: l.why, ...piece(l.piece) })), count: r.count,
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}

export const lumberOrder = {
  /**
   * State what a lumber order buys for and from: framing sets, the wood and lengths sold for each size, and the saw
   * cut. With the id of an order, rewrites it. The cutting plan is worked out on every read. Returns its id.
   */
  lumberOrder(ctx: ScriptContext, spec: LumberOrderSpec): string {
    const call = "structural.lumberOrder";
    assertKnownOptions(spec, SPEC, call);
    const { level, id: given, ...input } = spec;
    const elements = elementsOf(ctx);
    const encoded = lumberOrderValues(input);
    if ("refused" in encoded) return fail(call, encoded.refused);
    for (const id of input.sets) {
      const set = elements[id];
      if (!(isWallFraming(set) || isFloorFraming(set) || isRoofFraming(set) || isFireBlocking(set))) fail(call, `${id} is not a wood wall, floor or roof framing set or a fire blocking set.`);
    }
    const had = given === undefined ? undefined : elements[given];
    if (had) {
      if (!isLumberOrder(had)) fail(call, `${had.id} is a ${had.kind}, not a lumber order.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const first = elements[input.sets[0] ?? ""];
    if (first?.kind !== "component" || first.placement?.kind !== "point") return fail(call, `${input.sets[0]} has no place on a level.`);
    if (level !== undefined && elements[level]?.kind !== "level") fail(call, `${level} is not a level.`);
    const id = given ?? ctx.id("lumber-order");
    ctx.edit({
      type: "create_element", elementId: id, levelId: level ?? first.placement.levelId, kind: "component", category: LUMBER_ORDER_CATEGORY, classId: LUMBER_ORDER_CLASS,
      placement: { kind: "point", position: { x: first.placement.position.x - 1200, y: first.placement.position.y }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read an order: what to buy, how to cut each stick and which members come from it, net against bought, and what was left out and why. */
  lumberOrderOf(ctx: ScriptContext, id: string): LumberOrderInfo {
    const el = elementsOf(ctx)[id];
    return info(ctx, el && isLumberOrder(el) ? el : fail("structural.lumberOrderOf", `there is no lumber order ${id}. Read components in the script's reads.`));
  },
  /** Every lumber order in the model. */
  lumberOrders(ctx: ScriptContext): LumberOrderInfo[] { return lumberOrders(elementsOf(ctx)).map((el) => info(ctx, el)); },
};

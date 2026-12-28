import { z } from "zod";
import { DEFAULT_UNIT_SYSTEM, type UnitSystem } from "../display-units";

/**
 * How much one person carries at once. A game that says so (`WalkGame.carries`)
 * lets people hold several of its items, as far as their hands and their
 * strength go, and whatever is left takes another trip. A game that doesn't
 * lets them hold one thing at a time, whatever it is.
 */
export interface WalkCarries {
  /** Default `DEFAULT_WALK_CARRIES`. */
  readonly hands?: number;
  /** Everything held together, kilograms. Default `DEFAULT_WALK_CARRIES`. */
  readonly kg?: number;
}

/** Two hands, and what a person can lift again and again under good conditions. */
export const DEFAULT_WALK_CARRIES = { hands: 2, kg: 23 } as const satisfies Required<WalkCarries>;

/** What it takes to carry something. */
export interface WalkCarryLoad {
  /** Hands it takes: 0 rides on a belt or in a pocket. Default 1. */
  readonly hands?: number;
  /** Absent: nobody has said, so nobody finds it too heavy. */
  readonly kg?: number;
}

export const walkCarriesSchema = z.looseObject({
  hands: z.number().int().min(1).max(4).optional(),
  kg: z.number().finite().positive().max(1000).optional(),
});
export const walkCarryLoadShape = {
  hands: z.number().int().min(0).max(4).optional(),
  kg: z.number().finite().positive().max(100_000).optional(),
};

/** Why someone can't pick something up. `alone`: they couldn't with nothing else in their hands either. */
export type CarryRefusal = { readonly why: "hands" | "weight"; readonly needs: number; readonly has: number; readonly alone: boolean };

// Optional script arguments can be present with an undefined value.
// Resolve each limit exactly as if the caller had omitted that argument.
const limitsOf = (limit: WalkCarries): Required<WalkCarries> => ({
  kg: limit.kg ?? DEFAULT_WALK_CARRIES.kg,
  hands: limit.hands ?? DEFAULT_WALK_CARRIES.hands,
});

const SAME = 1e-6;
const handsOf = (load: WalkCarryLoad) => load.hands ?? 1;

/** Null when it goes with what they have. */
export function carryRefusal(limit: WalkCarries, held: readonly WalkCarryLoad[], load: WalkCarryLoad): CarryRefusal | null {
  const most = limitsOf(limit);
  const over = (why: CarryRefusal["why"], needs: number, all: number, used: number): CarryRefusal | null =>
    needs > SAME && needs > all - used + SAME ? { why, needs, has: Math.max(0, needs > all ? all : all - used), alone: needs > all + SAME } : null;
  const kg = over("weight", load.kg ?? 0, most.kg, held.reduce((sum, h) => sum + (h.kg ?? 0), 0));
  const hands = over("hands", handsOf(load), most.hands, held.reduce((sum, h) => sum + handsOf(h), 0));
  // What no second trip helps with comes first.
  return kg?.alone ? kg : hands?.alone ? hands : hands ?? kg;
}

const POUNDS_IN_A_KG = 2.204_622_6;
/** What is needed rounds up and what there is rounds down, so one never reads as the other. */
function weightText(kg: number, units: UnitSystem, round: "up" | "down"): string {
  const n = units === "imperial" ? kg * POUNDS_IN_A_KG : kg;
  const whole = round === "up" ? Math.ceil(n - 1e-3) : Math.floor(n + 1e-3);
  return `${whole.toLocaleString("en-US")} ${units === "imperial" ? "lb" : "kg"}`;
}
const handsText = (n: number) => (n === 0 ? "no hand" : n === 1 ? "one hand" : n === 2 ? "two hands" : `${n} hands`);

/** The refusal as the person reads it, with both numbers. */
export function carryRefusalText(name: string, { why, needs, has, alone }: CarryRefusal, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (why === "hands") return alone ? `${name} takes ${handsText(needs)}, and one person has ${handsText(has)}` : `${name} takes ${handsText(needs)}, and you have ${handsText(has)} free`;
  return `${name} weighs ${weightText(needs, units, "up")}. You can carry ${weightText(has, units, "down")}${alone ? "" : " more"}`;
}

export interface CarryTrips {
  /** What goes on each trip, by place in the list. */
  readonly trips: readonly (readonly number[])[];
  /** What one person can't carry at all. */
  readonly never: readonly number[];
}

/** Up to this many things, the fewest trips there can be. Past it, a good packing: the heaviest first, each on the first trip it fits. */
const EXACT = 12;
/** Packings tried before the best one so far has to do. */
const MAX_TRIES = 20_000;

/** The fewest trips one person needs to carry all of these. It costs the list, and needs no walk and no model. */
export function tripsFor(limit: WalkCarries, loads: readonly WalkCarryLoad[]): CarryTrips {
  const most = limitsOf(limit);
  const never = loads.flatMap((load, i) => (carryRefusal(limit, [], load) ? [i] : []));
  const left = new Set(never);
  const share = (load: WalkCarryLoad) => Math.max((load.kg ?? 0) / most.kg, handsOf(load) / most.hands);
  const order = loads.flatMap((load, i) => (left.has(i) ? [] : [{ i, load, share: share(load) }])).sort((a, b) => b.share - a.share || a.i - b.i);
  const fits = (trip: readonly number[], load: WalkCarryLoad) => carryRefusal(limit, trip.flatMap((i) => loads[i] ?? []), load) === null;

  let best: number[][] = [];
  for (const { i, load } of order) {
    const trip = best.find((t) => fits(t, load));
    if (trip) trip.push(i);
    else best.push([i]);
  }
  const need = Math.max(...(["kg", "hands"] as const).map((of) => Math.ceil(order.reduce((sum, { load }) => sum + (of === "kg" ? load.kg ?? 0 : handsOf(load)), 0) / most[of] - SAME)), order.length > 0 ? 1 : 0);
  let tries = 0;
  const pack = (n: number, trips: number[][]): void => {
    if (trips.length >= best.length || best.length <= need || tries++ > MAX_TRIES) return;
    const next = order[n];
    if (!next) {
      best = trips.map((t) => [...t]);
      return;
    }
    for (const trip of trips) {
      if (!fits(trip, next.load)) continue;
      trip.push(next.i);
      pack(n + 1, trips);
      trip.pop();
    }
    pack(n + 1, [...trips, [next.i]]);
  };
  if (order.length <= EXACT) pack(0, []);
  return { trips: best.map((t) => t.sort((a, b) => a - b)), never };
}

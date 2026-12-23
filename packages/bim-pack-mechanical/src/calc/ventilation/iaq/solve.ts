// SPDX-License-Identifier: Apache-2.0
/**
 * Steady-state mass balance of one contaminant in the zones of one
 * recirculating unit. Airflows are in m³/h, concentrations in the
 * contaminant's own unit and emissions in that unit times m³/h.
 *
 *   zone i      Ez·V·(C − Cs) + K·C = N
 *   return      Cr = Σ (V − E)·C / Σ (V − E)
 *   supply      Cs = (1 − ηs)·[Vo·(1 − ηo)·Co + (Vs − Vo)·(1 − ηr)·Cr] / Vs + G / Vs
 *
 * V supply to the zone, E air exhausted from it that never returns, K clean
 * air delivered by a cleaner in the room, N emission, Vo outdoor air, Vs = Σ V,
 * G what a cleaner itself gives off. Room air is taken to return at the
 * breathing-zone concentration, as the balance equations in ASHRAE 62.1's
 * informative appendix do. With no cleaning, one zone gives
 * C = Co + N / (Ez·Vo), which is the rate method's own dilution.
 *
 * Each C is a straight line in Cs, so the whole linear system reduces exactly
 * to one equation in Cs. The tests solve the full matrix and compare.
 */

export interface BalanceZone {
  readonly supply: number;
  readonly exhaust: number;
  readonly ez: number;
  readonly emission: number;
  /** Clean air from cleaners in the room, m³/h. */
  readonly cleanAir: number;
}

export interface BalanceInput {
  readonly zones: readonly BalanceZone[];
  readonly outdoorConcentration: number;
  /** Fraction removed from each airstream, 0 to 1. */
  readonly removal: { readonly outdoorAir: number; readonly return: number; readonly supply: number };
  /** Given off into the supply air by the cleaners in the unit. Added after them, so none of it is taken out on the first pass. */
  readonly supplyEmission: number;
}

export interface BalanceResult {
  readonly supply: number;
  readonly return: number;
  readonly zones: readonly number[];
}

export const totalSupply = (zones: readonly Pick<BalanceZone, "supply">[]): number => zones.reduce((t, z) => t + z.supply, 0);
export const totalExhaust = (zones: readonly Pick<BalanceZone, "exhaust">[]): number => zones.reduce((t, z) => t + z.exhaust, 0);

/** The parts of the supply equation that don't depend on the outdoor airflow. */
function reduce(input: BalanceInput) {
  const vs = totalSupply(input.zones);
  const returned = vs - totalExhaust(input.zones);
  let fromEmission = 0;
  let fromSupply = 0;
  for (const z of input.zones) {
    const share = returned > 0 ? (z.supply - z.exhaust) / returned : 0;
    const loss = z.ez * z.supply + z.cleanAir;
    fromEmission += (share * z.emission) / loss;
    fromSupply += (share * z.ez * z.supply) / loss;
  }
  const { removal } = input;
  return {
    vs,
    fromEmission,
    fromSupply,
    outdoorPass: (1 - removal.supply) * (1 - removal.outdoorAir),
    returnPass: (1 - removal.supply) * (1 - removal.return),
  };
}

/** Null when nothing takes the contaminant away, so it never settles. The caller checks that the airflows are possible. */
export function solveBalance(input: BalanceInput, outdoorAir: number): BalanceResult | null {
  const r = reduce(input);
  const recirculated = r.vs - outdoorAir;
  const denominator = r.vs - r.returnPass * recirculated * r.fromSupply;
  if (!(denominator > 1e-9 * r.vs)) return null;
  const supply = (outdoorAir * r.outdoorPass * input.outdoorConcentration + r.returnPass * recirculated * r.fromEmission + input.supplyEmission) / denominator;
  return {
    supply,
    return: r.fromEmission + r.fromSupply * supply,
    zones: input.zones.map((z) => (z.emission + z.ez * z.supply * supply) / (z.ez * z.supply + z.cleanAir)),
  };
}

export interface OutdoorAirRange {
  /** Least and most outdoor air in [`from`, `to`] that keep every zone at or under the target; null when none does. */
  readonly min: number | null;
  readonly max: number | null;
  /** The zone that reaches the target first. */
  readonly zone: number;
}

/**
 * The outdoor airflows that keep every zone at or under `target`. All zones
 * rise and fall with Cs, so one zone sets the highest Cs allowed, and the
 * supply equation at that Cs is a straight line in Vo: there is one crossing
 * and no search.
 */
export function outdoorAirFor(input: BalanceInput, target: number, from: number, to: number): OutdoorAirRange {
  const r = reduce(input);
  let zone = 0;
  let allowed = Infinity;
  input.zones.forEach((z, i) => {
    const cs = (target * (z.ez * z.supply + z.cleanAir) - z.emission) / (z.ez * z.supply);
    if (cs < allowed) {
      allowed = cs;
      zone = i;
    }
  });
  // excess(Vo) = slope·Vo + constant, at or under zero where the target holds.
  const ret = r.returnPass * (r.fromEmission + r.fromSupply * allowed);
  const slope = r.outdoorPass * input.outdoorConcentration - ret;
  const constant = ret * r.vs + input.supplyEmission - allowed * r.vs;
  const slack = 1e-9 * Math.max(1, Math.abs(allowed)) * r.vs;
  const holds = (vo: number): boolean => slope * vo + constant <= slack;
  if (holds(from) && holds(to)) return { min: from, max: to, zone };
  if (!holds(from) && !holds(to)) return { min: null, max: null, zone };
  const crossing = Math.min(to, Math.max(from, -constant / slope));
  return holds(to) ? { min: crossing, max: to, zone } : { min: from, max: crossing, zone };
}

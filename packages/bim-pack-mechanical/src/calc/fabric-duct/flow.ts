// SPDX-License-Identifier: Apache-2.0
import { frictionRate, PA_PER_IN_WC, type AirProperties } from "../../routing/pressure";

/**
 * Airflow out of a duct that delivers air along its length (a fabric duct, or
 * any duct with holes, nozzles or a porous wall), solved outlet by outlet.
 *
 * Walking from the inlet to the closed end:
 *  - an outlet passes Cd x A x sqrt(2 p / density), at the static pressure
 *    just upstream of it (orifice flow);
 *  - cloth passes its permeability x area x p / 0.5 in. w.g.;
 *  - between outlets the duct loses friction, from the same Darcy and
 *    Colebrook engine as the duct pressure report;
 *  - where air leaves, the duct slows down and part of the velocity pressure
 *    comes back as static pressure (static regain).
 *
 * The inlet static pressure is the one that leaves no air over at the end.
 */

const M3S_PER_CFM = 0.00047194745;
const FPM_PER_MPS = 196.850394;
const M_PER_FT = 0.3048;
const M2_PER_IN2 = 0.00064516;
/** The static pressure cloth permeability is rated at (Eq. (13), K2). */
export const CLOTH_RATED_IN_WC = 0.5;
/** More than this is a layout mistake, not a duct: fabric runs near 0.5 in. w.g. */
export const MAX_STATIC_IN_WC = 10;

export interface FabricDuctBody {
  readonly diameterIn: number;
  readonly lengthFt: number;
  readonly roughnessFt: number;
  /** Part of the lost velocity pressure that returns as static pressure, 0 to 1. */
  readonly regain: number;
  /** Cloth permeability, CFM per ft² at 0.5 in. w.g.; 0 for tight cloth. */
  readonly permeabilityCfmFt2: number;
  readonly air: AirProperties;
  /** Leaves friction out, to compare with the exact solution. */
  readonly frictionless?: boolean;
}

export interface FabricOutletRow {
  /** From the inlet, ascending. */
  readonly positionsFt: readonly number[];
  readonly diameterIn: number;
  readonly cd: number;
}

export interface OutletFlow {
  readonly row: number;
  readonly atFt: number;
  readonly staticInWc: number;
  readonly cfm: number;
  /** Airflow over the hole's own area. */
  readonly velocityFpm: number;
}

export interface FabricDuctFlow {
  readonly inletStaticInWc: number;
  readonly inletVelocityFpm: number;
  readonly inletVelocityPressureInWc: number;
  readonly endStaticInWc: number;
  /** Over the length of the duct. */
  readonly averageStaticInWc: number;
  readonly clothCfm: number;
  readonly outlets: readonly OutletFlow[];
  /** Static pressure and airflow left in the duct along its length. */
  readonly profile: readonly { readonly atFt: number; readonly staticInWc: number; readonly cfm: number }[];
}

export class FabricDuctRefusal extends Error {}

interface Hole {
  readonly row: number;
  readonly atFt: number;
  readonly areaIn2: number;
  /** Cd x A, m². */
  readonly effectiveM2: number;
}
/** Holes at one distance from the inlet take the same static pressure. */
interface Station {
  readonly atFt: number;
  readonly holes: readonly Hole[];
}

function stationsOf(rows: readonly FabricOutletRow[]): Station[] {
  const holes = rows.flatMap((r, row) => {
    const areaIn2 = (Math.PI * r.diameterIn ** 2) / 4;
    return r.positionsFt.map((atFt): Hole => ({ row, atFt, areaIn2, effectiveM2: r.cd * areaIn2 * M2_PER_IN2 }));
  });
  holes.sort((a, b) => a.atFt - b.atFt || a.row - b.row);
  const out: { atFt: number; holes: Hole[] }[] = [];
  for (const h of holes) {
    const last = out[out.length - 1];
    if (last && h.atFt - last.atFt < 1e-6) last.holes.push(h);
    else out.push({ atFt: h.atFt, holes: [h] });
  }
  return out;
}

interface Walk {
  /** Airflow left at the closed end, CFM. Negative once the outlets ask for more than there is. */
  readonly left: number;
  readonly endPa: number;
}
interface Recorder {
  readonly outlets: OutletFlow[];
  readonly profile: { atFt: number; staticInWc: number; cfm: number }[];
  clothCfm: number;
  staticFeet: number;
}

function walk(duct: FabricDuctBody, stations: readonly Station[], inletCfm: number, inletPa: number, record?: Recorder): Walk {
  const size = { shape: "round" as const, diameter: duct.diameterIn * 25.4 };
  const areaM2 = (Math.PI * duct.diameterIn ** 2 * M2_PER_IN2) / 4;
  const rho = duct.air.densityKgM3;
  const velocityPa = (cfm: number) => (rho * ((cfm * M3S_PER_CFM) / areaM2) ** 2) / 2;
  const clothPerFt = duct.permeabilityCfmFt2 * Math.PI * (duct.diameterIn / 12) / (CLOTH_RATED_IN_WC * PA_PER_IN_WC);
  // Cloth leaks all along, so a clear stretch is walked in short steps.
  const stepFt = clothPerFt > 0 ? duct.lengthFt / 200 : Infinity;
  let q = inletCfm;
  let p = inletPa;
  let x = 0;
  const note = () => record?.profile.push({ atFt: x, staticInWc: p / PA_PER_IN_WC, cfm: Math.max(q, 0) });
  const leave = (cfm: number) => {
    p += duct.regain * (velocityPa(q) - velocityPa(Math.max(q - cfm, 0)));
    q -= cfm;
  };
  const run = (toFt: number) => {
    const steps = Math.max(1, Math.ceil((toFt - x) / stepFt - 1e-9));
    const h = (toFt - x) / steps;
    for (let i = 0; i < steps && h > 0; i++) {
      const before = p;
      const leak = clothPerFt * h * Math.max(p, 0);
      if (!duct.frictionless && q > 0) p -= frictionRate(Math.max(q - leak / 2, 0), size, duct.air, duct.roughnessFt * M_PER_FT * 1000) * h * M_PER_FT;
      if (leak > 0) leave(leak);
      if (record) {
        record.clothCfm += leak;
        record.staticFeet += ((before + p) / 2) * h;
      }
      x = i === steps - 1 ? toFt : x + h;
      if (clothPerFt > 0 && i < steps - 1 && i % 5 === 4) note();
    }
  };
  note();
  for (const s of stations) {
    run(s.atFt);
    if (q < 0 && !record) return { left: q, endPa: p };
    const speed = Math.sqrt((2 * Math.max(p, 0)) / rho);
    let out = 0;
    for (const h of s.holes) {
      const cfm = (h.effectiveM2 * speed) / M3S_PER_CFM;
      out += cfm;
      record?.outlets.push({ row: h.row, atFt: h.atFt, staticInWc: p / PA_PER_IN_WC, cfm, velocityFpm: ((cfm * M3S_PER_CFM) / (h.areaIn2 * M2_PER_IN2)) * FPM_PER_MPS });
    }
    leave(out);
    note();
  }
  run(duct.lengthFt);
  note();
  return { left: q, endPa: p };
}

/** The root of a rising function between two points of opposite sign. */
function bisect(f: (v: number) => number, low: number, high: number): number {
  let lo = low;
  let hi = high;
  for (let i = 0; i < 60 && hi - lo > 1e-11 * hi; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The air's own outlets and pressures at the inlet static pressure that uses up exactly `cfm`. */
export function fabricDuctFlow(duct: FabricDuctBody, rows: readonly FabricOutletRow[], cfm: number): FabricDuctFlow {
  const stations = stationsOf(rows);
  if (stations.length === 0 && duct.permeabilityCfmFt2 <= 0) throw new FabricDuctRefusal("The air has nowhere to leave this duct. Give it at least one row of outlets, or cloth with a permeability.");
  const limit = MAX_STATIC_IN_WC * PA_PER_IN_WC;
  // More static pressure always pushes more air out, so less is left over.
  const over = (pa: number) => -walk(duct, stations, cfm, pa).left;
  let high = 1;
  while (high < limit && over(high) < 0) high = Math.min(high * 2, limit);
  if (over(high) < 0) throw new FabricDuctRefusal(`These outlets can't pass ${cfm} CFM below ${MAX_STATIC_IN_WC} in. w.g. of static pressure. Add outlets, make them larger or check the units.`);
  const inletPa = bisect(over, 0, high);
  const section = (Math.PI * duct.diameterIn ** 2 * M2_PER_IN2) / 4;
  const v = (cfm * M3S_PER_CFM) / section;
  const vpPa = (duct.air.densityKgM3 * v * v) / 2;
  // Far below the 1.3 x velocity pressure that keeps a fabric duct inflated, the answer rests on regain alone.
  if (inletPa < vpPa * 0.1) {
    throw new FabricDuctRefusal("There is too much open area for this duct: static regain alone pushes the air out, which leaves almost no static pressure at the inlet to hold the duct open. Use fewer or smaller outlets, or a larger duct.");
  }
  const record: Recorder = { outlets: [], profile: [], clothCfm: 0, staticFeet: 0 };
  const end = walk(duct, stations, cfm, inletPa, record);
  return {
    inletStaticInWc: inletPa / PA_PER_IN_WC,
    inletVelocityFpm: v * FPM_PER_MPS,
    inletVelocityPressureInWc: vpPa / PA_PER_IN_WC,
    endStaticInWc: end.endPa / PA_PER_IN_WC,
    averageStaticInWc: record.staticFeet / duct.lengthFt / PA_PER_IN_WC,
    clothCfm: record.clothCfm,
    outlets: record.outlets,
    profile: record.profile,
  };
}

/** The airflow the same duct passes with `staticInWc` at its inlet, or null past any airflow the walk can settle. */
export function airflowAtStatic(duct: FabricDuctBody, rows: readonly FabricOutletRow[], staticInWc: number, nearCfm: number): number | null {
  const stations = stationsOf(rows);
  const left = (cfm: number) => walk(duct, stations, cfm, staticInWc * PA_PER_IN_WC).left;
  let high = nearCfm;
  for (let i = 0; i < 20 && left(high) < 0; i++) high *= 2;
  return left(high) < 0 ? null : bisect(left, 0, high);
}

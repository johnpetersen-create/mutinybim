// SPDX-License-Identifier: Apache-2.0
import { completeSum } from "@permitzip/bim-kernel";
import { z } from "zod";
import { rankSupplyLayouts } from "./supply-layouts";
import { rankThermostats } from "./thermostat-sites";

export interface OptimizePlacementSpec {
  readonly diffuserCount: number;
  readonly minSpacingMm: number;
  readonly minSensorDistanceMm: number;
  readonly maxSpeedMps: number;
  readonly toleranceK: number;
  readonly maxBiasK: number;
  readonly supplies: readonly { readonly id: string; readonly xyzMm: readonly [number, number, number]; readonly blockers: readonly string[] }[];
  readonly thermostats: readonly { readonly id: string; readonly xyzMm: readonly [number, number, number]; readonly blockers: readonly string[] }[];
  readonly seatIds: readonly string[];
  readonly cases: readonly { readonly id: string; readonly targetC: number; readonly weight: number }[];
  readonly runs: readonly {
    readonly runId: string; readonly caseId: string; readonly supplyIds: readonly string[];
    readonly seats: readonly { readonly id: string; readonly airC: number; readonly operativeC: number; readonly speedMps: number }[];
    readonly sensors: readonly { readonly id: string; readonly airC: number }[];
  }[];
}
export interface OptimizePlacementResult {
  readonly status: "needs-runs" | "infeasible" | "review";
  readonly missing: readonly { readonly supplyIds: readonly string[]; readonly caseIds: readonly string[] }[];
  readonly excluded: readonly { readonly supplyIds: readonly string[]; readonly reason: string }[];
  readonly feasiblePairs: number;
  readonly proposal: {
    readonly supplies: OptimizePlacementSpec["supplies"];
    readonly thermostat: OptimizePlacementSpec["thermostats"][number];
    readonly worstFraction: number; readonly controllingSeat: string; readonly controllingCase: string;
    readonly supplyFraction: number; readonly worstBiasK: number; readonly rmsBiasK: number;
    readonly biases: readonly { readonly runId: string; readonly caseId: string; readonly biasK: number }[];
  } | null;
}

const id = z.string().min(1).max(96).refine(s => s.trim() === s);
const coordinate = z.number().finite();
const site = z.strictObject({ id, xyzMm: z.tuple([coordinate, coordinate, coordinate]), blockers: z.array(id).max(16) });
const temperature = z.number().min(-273.15).lt(1000);
const schema: z.ZodType<OptimizePlacementSpec> = z.strictObject({
  diffuserCount: z.int().min(1).max(8), minSpacingMm: z.number().nonnegative(), minSensorDistanceMm: z.number().nonnegative(),
  maxSpeedMps: z.number().positive(), toleranceK: z.number().positive(), maxBiasK: z.number().nonnegative(),
  supplies: z.array(site).min(1).max(8), thermostats: z.array(site).min(1).max(16), seatIds: z.array(id).min(1).max(64),
  cases: z.array(z.strictObject({ id, targetC: temperature, weight: z.number().positive().max(1e9) })).min(1).max(8),
  runs: z.array(z.strictObject({
    runId: id, caseId: id, supplyIds: z.array(id).min(1).max(8),
    seats: z.array(z.strictObject({ id, airC: temperature, operativeC: temperature, speedMps: z.number().nonnegative() })).max(64),
    sensors: z.array(z.strictObject({ id, airC: temperature })).max(16),
  })).max(560),
});

type Site = OptimizePlacementSpec["supplies"][number];
function distance(a: Site, b: Site) {
  return Math.hypot(a.xyzMm[0] - b.xyzMm[0], a.xyzMm[1] - b.xyzMm[1], a.xyzMm[2] - b.xyzMm[2]);
}
function distinct(values: readonly string[]) {
  if (new Set(values).size !== values.length) throw Error("Use distinct site, case, seat and run IDs and distinct site locations.");
}
function sameSet(values: readonly string[], expected: readonly string[]) {
  distinct(values);
  if (values.length !== expected.length || values.some(v => !expected.includes(v))) throw Error("Supply one reading per seat and eligible thermostat in each run.");
}
function byId(a: Site, b: Site) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }

// Enumerate C(n,k) layouts, at most 70. A run belongs to one unordered layout and one case.
// Never estimate a missing layout by superposing velocities from isolated outlets.
export function optimizePlacement(input: OptimizePlacementSpec): OptimizePlacementResult {
  const spec = schema.parse(input);
  const { supplies, thermostats, cases, seatIds, runs, diffuserCount, maxBiasK } = spec;
  if (diffuserCount > supplies.length) throw Error("Give enough supply sites for the diffuser count.");
  for (const group of [supplies, thermostats]) {
    distinct(group.map(s => s.id));
    distinct(group.map(s => s.xyzMm.join(",")));
  }
  distinct(seatIds);
  distinct(cases.map(c => c.id));
  distinct(runs.map(r => r.runId));
  const sensors = thermostats.filter(s => !s.blockers.length).sort(byId);
  const ordered = [...supplies].sort(byId);
  const index = new Map<string, typeof runs[number]>();
  const key = (ids: readonly string[], c: string) => JSON.stringify([ids, c]);
  for (const run of runs) {
    distinct(run.supplyIds);
    if (run.supplyIds.length !== diffuserCount || run.supplyIds.some(x => !supplies.some(s => s.id === x)) ||
        !cases.some(c => c.id === run.caseId)) throw Error("A run names an unknown layout or operating case.");
    const k = key([...run.supplyIds].sort(), run.caseId);
    if (index.has(k)) throw Error("Give one run per layout and case.");
    sameSet(run.seats.map(s => s.id), seatIds);
    sameSet(run.sensors.map(s => s.id), sensors.map(s => s.id));
    index.set(k, run);
  }
  const missing: OptimizePlacementResult["missing"][number][] = [];
  const excluded: OptimizePlacementResult["excluded"][number][] = [];
  let best: OptimizePlacementResult["proposal"] = null;
  let feasiblePairs = 0;
  function score(layout: Site[]) {
    const supplyIds = layout.map(s => s.id);
    const exclude = (reason: string) => { excluded.push({ supplyIds, reason }); };
    const blocked = layout.find(s => s.blockers.length);
    if (blocked) return exclude(blocked.id + " — " + blocked.blockers[0]);
    if (layout.some((s, i) => layout.slice(i + 1).some(t => distance(s, t) < spec.minSpacingMm))) return exclude("Insufficient diffuser spacing.");
    const eligible = sensors.filter(s => layout.every(d => distance(s,d) >= spec.minSensorDistanceMm));
    if (!eligible.length) return exclude("No unobstructed thermostat meets the clearance.");
    const caseIds = cases.filter(c => !index.has(key(supplyIds, c.id))).map(c => c.id);
    if (caseIds.length) { missing.push({ supplyIds, caseIds }); return; }
    const matched = cases.map(c => {
      const run = index.get(key(supplyIds, c.id));
      if (!run) throw Error("Missing operating case.");
      return { c, run, seats: new Map(run.seats.map(s => [s.id, s])), sensors: new Map(run.sensors.map(s => [s.id, s.airC])) };
    });
    const probes = matched.flatMap(({ c, seats, run }) => seatIds.map(seat => {
      const sample = seats.get(seat);
      if (!sample) throw Error("Missing occupied reading.");
      return { id: JSON.stringify([c.id, seat]), caseId: c.id, targetC: c.targetC, seat, sample, runId: run.runId };
    }));
    const observations = Object.fromEntries(probes.map(p => [p.id, { ...p.sample, runId: p.runId }]));
    const supply = rankSupplyLayouts({ maxSpeedMps: spec.maxSpeedMps, toleranceK: spec.toleranceK,
      probes, layouts: [{ id: "layout", diffusers: layout, blockers: [], observations }] });
    const air = supply.ranked[0];
    if (!air) return exclude(supply.excluded[0]?.reasons[0] ?? "No compliant layout.");
    const controlling = probes.find(p => p.id === air.controllingProbe);
    if (!controlling) throw Error("Missing controlling probe.");
    const result = rankThermostats({ maxBiasK,
      cases: matched.map(({ c, run }) => {
        // Sum offsets so identical readings preserve zero bias even for a large seating area.
        const referenceC = Math.min(...run.seats.map(s => s.airC));
        const offsetsK = completeSum(run.seats.map(s => s.airC - referenceC));
        if (offsetsK === null) throw Error("Check occupied air temperatures.");
        return { ...c, runId: run.runId, occupiedC: referenceC + offsetsK / seatIds.length };
      }),
      sites: eligible.map(s => ({ ...s, readingsC: Object.fromEntries(matched.map(({ c, sensors: readings }) => [c.id, readings.get(s.id) ?? NaN])) })),
    });
    if (!result.ranked.length) return exclude("All eligible thermostats exceed the bias limit.");
    for (const t of result.ranked) {
      feasiblePairs++;
      const worstFraction = Math.max(air.worst, maxBiasK ? Math.min(1, t.worstK / maxBiasK) : 0);
      // Equal maxima prefer smaller weighted RMS bias, then stable layout and site order.
      if (best && (best.worstFraction < worstFraction || (best.worstFraction === worstFraction && best.rmsBiasK <= t.rmsK))) continue;
      const thermostat = eligible.find(s => s.id === t.id);
      if (!thermostat) throw Error("Missing thermostat site.");
      best = { supplies: layout, thermostat, worstFraction, controllingSeat: controlling.seat, controllingCase: controlling.caseId,
        supplyFraction: air.worst, worstBiasK: t.worstK, rmsBiasK: t.rmsK, biases: t.biases };
    }
  }
  function visit(layout: Site[], start: number) {
    if (layout.length === diffuserCount) { score(layout); return; }
    for (let i = start; i <= ordered.length - diffuserCount + layout.length; i++) {
      const site = ordered[i];
      if (site) visit([...layout, site], i + 1);
    }
  }
  visit([], 0);
  return { status: missing.length ? "needs-runs" : best ? "review" : "infeasible", missing, excluded, feasiblePairs, proposal: missing.length ? null : best };
}

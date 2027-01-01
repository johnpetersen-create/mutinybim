// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { RAFTER_TIES_REFERENCES } from "./rafter-ties-references";

/**
 * `struct.rafter_ties`: the force in the ties of two rafters that lean on each other at a ridge board.
 *
 * Statics alone, for one pair of rafters: pinned together at the ridge, each bearing on its wall, the walls taking no
 * push. With `a` and `b` the plan runs from each wall's seat to the ridge, `wa` and `wb` the plumb loads per plan foot,
 * and `r` the height from the tie's centre to the point where the rafters meet, the moments about the ridge give
 *
 *   Va a − wa a² / 2 = T r = Vb b − wb b² / 2,   Va + Vb = wa a + wb b
 *
 * For a = b and one load w this is T = w (2a)² / (8 r). A tie on every nth pair takes n pairs' push. The tie also bends
 * each rafter: its moment is worked at the tie and between the tie, the wall and the ridge.
 *
 * Uplift pulls the pair apart at the ridge instead. That pull is worked for a collar tie or strap from the stated net
 * uplift, about the rafter tie: `T h = w a b / 2` with `h` from the tie's centre up to the collar tie's. A strap over the
 * ridge has the whole height for its arm, and a collar tie below it has less, so it pulls harder. A collar tie is never
 * counted against the push: it is too close to the ridge to hold the walls.
 *
 * The engineer states every load and every capacity, with its source. A capacity that isn't stated leaves the design
 * incomplete.
 */

export const RAFTER_TIES_CALC_ID = "struct.rafter_ties";
export const RAFTER_TIES_VERSION = "1.2.0";
export const RAFTER_TIES_REVIEW = "A design aid. It works the forces of one rafter pair by statics from the loads you state. Compare the loads, the capacities and the result with the project's own calculation before relying on it.";
export const RAFTER_TIES_NOT_CHECKED = "Not checked: the rafters themselves under this moment and thrust, their bending at a collar tie under uplift, the rafter tie pushed under uplift, splices in the ties, the plates between tied pairs, wind across the building, and unbalanced loads other than those stated for each side.";

/** Below this share of the roof's height a tie is a rafter tie; the code's prescriptive tie rules stop above the lower third. */
const LOWER_THIRD = 1 / 3;

const need = (what: string) => ({ error: `State ${what}` });
const positive = (what: string, max: number) => z.number(need(what)).finite().positive().max(max);
const source = (what: string) => z.string(need(what)).trim().min(3).max(300);

export const RAFTER_TIE_GEOMETRY_KEYS = ["pair", "runs_ft", "ridge_above_plate_in", "tie_above_plate_in", "rafter_spacing_in", "every", "collar_every", "collar_above_plate_in"] as const;

export const rafterTiesSchema = z.strictObject({
  pair: z.string().trim().min(1).max(120).optional(),
  runs_ft: z.tuple([positive("the plan run from each wall seat to the ridge, in feet", 60), positive("the plan run from each wall seat to the ridge, in feet", 60)]),
  ridge_above_plate_in: positive("ridge_above_plate_in: from the plate to where the rafters meet", 600),
  tie_above_plate_in: z.number(need("tie_above_plate_in: from the plate to the tie's centre")).finite().nonnegative().max(600),
  rafter_spacing_in: positive("rafter_spacing_in", 96),
  every: z.number(need("every: 1 when each pair is tied")).int().min(1).max(12),
  collar_every: z.number().int().min(1).max(12).optional(),
  /** To the collar tie's centre. For a strap over the ridge, the ridge's own height. */
  collar_above_plate_in: positive("collar_above_plate_in: from the plate to the collar tie's centre, or the ridge's height for a strap over it", 600).optional(),
  down_psf: z.tuple([z.number().finite().nonnegative().max(500), z.number().finite().nonnegative().max(500)], need("down_psf: the governing downward roof load on plan for each side, dead included")),
  /** Net of the dead load that holds the roof down. */
  net_uplift_psf: z.number().finite().nonnegative().max(200).optional(),
  load_source: source("load_source: the load combination and where its loads come from"),
  tie_capacity_lb: positive("tie_capacity_lb", 100_000).optional(),
  tie_capacity_source: source("tie_capacity_source").optional(),
  heel_connection_capacity_lb: positive("heel_connection_capacity_lb", 100_000).optional(),
  heel_connection_source: source("heel_connection_source").optional(),
  collar_connection_capacity_lb: positive("collar_connection_capacity_lb", 100_000).optional(),
  collar_connection_source: source("collar_connection_source").optional(),
}).superRefine((v, ctx) => {
  if (v.tie_above_plate_in >= v.ridge_above_plate_in) ctx.addIssue({ code: "custom", path: ["tie_above_plate_in"], message: "The tie is at or above the ridge" });
  const collar = v.collar_above_plate_in;
  if (collar !== undefined && (collar > v.ridge_above_plate_in + 1e-6 || collar <= v.tie_above_plate_in)) ctx.addIssue({ code: "custom", path: ["collar_above_plate_in"], message: "The collar tie is above the rafter tie and no higher than the ridge" });
  for (const [c, s] of [["tie_capacity_lb", "tie_capacity_source"], ["heel_connection_capacity_lb", "heel_connection_source"], ["collar_connection_capacity_lb", "collar_connection_source"]] as const) {
    if (v[c] !== undefined && v[s] === undefined) ctx.addIssue({ code: "custom", path: [s], message: `State ${s}: where ${c} comes from` });
  }
});
export type RafterTiesInput = z.input<typeof rafterTiesSchema>;

export interface RafterTieForces {
  /** Pull in one tie, lb. */
  readonly tieLb: number;
  /** Plumb reaction at each wall, per pair, lb. */
  readonly reactionsLb: readonly [number, number];
  /** The largest moment in either rafter, lb-ft, and how far in plan from its seat. */
  readonly rafterMomentLbFt: number;
  readonly momentAtFt: number;
  /** Pull per collar tie or strap for a tie at the plate, at the collar tie's own height. Raised ties require a compression path. */
  readonly ridgePullLb: number | null;
  /** Equal and opposite horizontal forces at the ridge and tie per pair.
   * Conditional on a stable raised tie and connections that transmit compression. */
  readonly raisedUpliftPairLb: number | null;
  readonly inLowerThird: boolean;
}

export function rafterTieForces(v: z.output<typeof rafterTiesSchema>): RafterTieForces {
  const [a, b] = v.runs_ft;
  const width = v.rafter_spacing_in / 12;
  const [wa, wb] = [v.down_psf[0] * width, v.down_psf[1] * width];
  const ridge = v.ridge_above_plate_in / 12;
  const tie = v.tie_above_plate_in / 12;
  const arm = (v.ridge_above_plate_in - v.tie_above_plate_in) / 12;
  const total = wa * a + wb * b;
  const va = ((wa * a * a - wb * b * b) / 2 + total * b) / (a + b);
  const vb = total - va;
  const push = Math.max(0, (va * a - (wa * a * a) / 2) / arm);
  let worst = { m: 0, x: 0 };
  for (const [run, w, r] of [[a, wa, va], [b, wb, vb]] as const) {
    const rise = ridge / run;
    const at = tie / rise;
    const moment = (x: number) => r * x - (w * x * x) / 2 - push * Math.max(0, x * rise - tie);
    // Where the shear is zero below the tie, and above it.
    for (const x of [at, ...(w > 0 ? [Math.min(at, r / w), Math.min(run, Math.max(at, (r - push * rise) / w))] : [])]) if (Math.abs(moment(x)) > Math.abs(worst.m)) worst = { m: moment(x), x };
  }
  const up = v.net_uplift_psf === undefined ? null : v.net_uplift_psf * width;
  // Uniform reversing load: each seat takes up * (a + b) / 2.
  // Taking moments about the ridge leaves up * a * b / 2 on either side.
  // The reversed moment is balanced by a horizontal couple only if the
  // lower member can push. Raising it shortens that couple's lever arm.
  // What pulls the rafters together is the collar tie, at its own height.
  const pair = up === 0 ? 0 : up === null || v.collar_above_plate_in === undefined
    ? null : (up * a * b) / (2 * (v.collar_above_plate_in - v.tie_above_plate_in) / 12);
  const raisedUpliftPairLb = tie > 0 ? pair : null;
  const pull = tie > 0 || pair === null || v.collar_every === undefined ? null : pair * v.collar_every;
  return { tieLb: push * v.every, reactionsLb: [va, vb], rafterMomentLbFt: worst.m, momentAtFt: worst.x, raisedUpliftPairLb, ridgePullLb: pull, inLowerThird: v.tie_above_plate_in <= v.ridge_above_plate_in * LOWER_THIRD + 1e-9 };
}

const statics: CalcValue["cite"][number] = { source: "design_criteria", code: "Statics", edition: null, clause: "stated", detail: "two rafters pinned at the ridge and held by a tie", text: "Statics: two rafters pinned at the ridge and held by a tie" };
const statedAt = (s: string): CalcValue["cite"][number] => ({ source: "design_criteria", code: "Stated", edition: null, clause: "stated", detail: s, text: s });
const tagged = (v: CalcValue[]) => v;
const n0 = (x: number) => String(Math.round(x));
const n2 = (x: number) => String(Math.round(x * 100) / 100);

export function runRafterTies(raw: unknown): CalcOutput<RafterTieForces | null> {
  const parsed = rafterTiesSchema.safeParse(raw);
  const review: CalcIssue[] = [{ severity: "info", message: RAFTER_TIES_REVIEW, cite: [] }, { severity: "info", message: RAFTER_TIES_NOT_CHECKED, cite: [] }];
  const listed = [statedAt("each check listed, against the limit stated for it")];
  const status = (value: string, passes: boolean): CalcValue[] => [{ key: "status", label: "Design status", value, unit: null, cite: listed }, { key: "passes", label: "Every check listed is within its limit", value: passes, unit: null, cite: listed }];
  if (!parsed.success) return { values: status("incomplete", false), steps: [], issues: [...review, ...parsed.error.issues.map((i): CalcIssue => ({ severity: "error", message: `${i.path.join(".") || "input"}: ${i.message}`, cite: [] }))], detail: null };
  const v = parsed.data;
  const f = rafterTieForces(v);
  const checks: { key: string; label: string; force: number; capacity: number; from: string }[] = [];
  const open: string[] = [];
  const check = (key: string, label: string, force: number, capacity: number | undefined, from: string | undefined, field: string) => {
    if (capacity === undefined || from === undefined) open.push(`${label}: state ${field} with its source, to compare with ${n0(force)} lb.`);
    else checks.push({ key, label, force, capacity, from });
  };
  check("tie", "Tie in tension", f.tieLb, v.tie_capacity_lb, v.tie_capacity_source, "tie_capacity_lb");
  check("heel", "Tie to rafter connection", f.tieLb, v.heel_connection_capacity_lb, v.heel_connection_source, "heel_connection_capacity_lb");
  const raised = f.raisedUpliftPairLb;
  if (v.net_uplift_psf && v.net_uplift_psf > 0) {
    if (v.collar_every === undefined) open.push("Uplift at the ridge: state collar ties or ridge straps (collar_every) to find the force on each.");
    if (v.collar_above_plate_in === undefined) {
      // A strap at the ridge gives the longest lever arm, hence the least
      // possible force. Keep that comparison separate from a design load.
      const [a, b] = v.runs_ft;
      const minimum = v.net_uplift_psf * v.rafter_spacing_in * a * b / (2 * (v.ridge_above_plate_in - v.tie_above_plate_in));
      open.push(`Uplift: state collar_above_plate_in. A strap over the ridge pulls ${n0(minimum)} lb per pair, and a collar tie below it pulls harder.`);
    }
    if (v.tie_above_plate_in > 0) {
      const demand = raised === null ? "" : ` The ${n0(raised)} lb pull per pair assumes a stable compression path.`;
      open.push(`Uplift at the ridge with a raised tie: the tie is pushed under uplift.${demand} Verify tie buckling, reversed connections and load transfer between pairs. Tension ratings do not establish compression capacity.`);
    }
    if (f.ridgePullLb !== null) check("collar", "Collar tie or ridge strap connection", f.ridgePullLb, v.collar_connection_capacity_lb, v.collar_connection_source, "collar_connection_capacity_lb");
  }
  const ratio = (c: (typeof checks)[number]) => c.force / c.capacity;
  const governing = checks.reduce<(typeof checks)[number] | null>((m, c) => (!m || ratio(c) > ratio(m) ? c : m), null);
  const over = !!governing && ratio(governing) > 1 + 1e-9;
  // A check over its limit fails whatever else is missing.
  const state = over ? "fails" : open.length ? "incomplete" : "passes";
  const arm = v.ridge_above_plate_in - v.tie_above_plate_in;
  const values: CalcValue[] = [
    ...status(state, state === "passes"),
    ...(v.pair ? [{ key: "pair", label: "Rafter pair", value: v.pair, unit: null, cite: [statedAt("roof framing")] }] : []),
    { key: "tie_force_lb", label: "Pull in each tie", value: Math.round(f.tieLb * 10) / 10, unit: "lbf", cite: [statics] },
    { key: "wall_reactions_lb", label: "Plumb reaction at each wall, per pair", value: f.reactionsLb.map(n0).join(" / "), unit: "lbf", cite: [statics] },
    { key: "rafter_moment_lbft", label: "Largest rafter moment", value: Math.round(f.rafterMomentLbFt * 10) / 10, unit: "lbf.ft", cite: [statics] },
    ...(raised === null ? [] : tagged([
      { key: "conditional_ridge_pull_per_pair_lb", label: "Ridge pull per pair if the raised tie resists compression", value: Math.round(raised * 10) / 10, unit: "lbf", cite: [statics] },
      { key: "conditional_tie_compression_lb", label: "Compression in each raised tie if stable", value: Math.round(raised * v.every * 10) / 10, unit: "lbf", cite: [statics] },
      ...(v.collar_every === undefined ? [] : tagged([{ key: "conditional_ridge_pull_lb", label: "Ridge pull per strap if the raised ties resist compression", value: Math.round(raised * v.collar_every * 10) / 10, unit: "lbf", cite: [statics] }])),
    ])),
    ...(f.ridgePullLb !== null ? tagged([{ key: "ridge_pull_lb", label: "Pull under uplift, each collar tie or ridge strap", value: Math.round(f.ridgePullLb * 10) / 10, unit: "lbf", cite: [statics] }]) : []),
    ...(state !== "incomplete" && governing ? tagged([{ key: "governing", label: "Governing check", value: governing.label, unit: null, cite: [statedAt(governing.from)] }, { key: "max_utilisation", label: "Largest demand / limit", value: Math.round(ratio(governing) * 1000) / 1000, unit: null, cite: [statedAt(governing.from)] }]) : []),
    ...checks.map((c): CalcValue => ({ key: `${c.key}_utilisation`, label: `${c.label}: ${n0(c.force)} lb of ${n0(c.capacity)} lb`, value: Math.round(ratio(c) * 1000) / 1000, unit: null, cite: [statedAt(c.from)] })),
  ];
  const [a, b] = v.runs_ft;
  const w = v.down_psf.map((p) => (p * v.rafter_spacing_in) / 12) as [number, number];
  return {
    values,
    steps: [
      { label: "Load per rafter", detail: `${n2(v.down_psf[0])} and ${n2(v.down_psf[1])} psf on plan at ${n2(v.rafter_spacing_in)} in.: ${n2(w[0])} and ${n2(w[1])} plf (${v.load_source})`, cite: [statedAt(v.load_source)] },
      { label: "Wall reactions", detail: `runs ${n2(a)} and ${n2(b)} ft: ${n0(f.reactionsLb[0])} and ${n0(f.reactionsLb[1])} lb`, cite: [statics] },
      { label: "Tie", detail: `(${n0(f.reactionsLb[0])} x ${n2(a)} − ${n2(w[0])} x ${n2(a)}² / 2) / ${n2(arm / 12)} ft x every ${v.every} = ${n0(f.tieLb)} lb`, cite: [statics] },
      ...(raised === null || v.net_uplift_psf === undefined ? [] : [{ label: "Uplift with a stable raised tie", detail: `${n2(v.net_uplift_psf * v.rafter_spacing_in / 12)} plf × ${n2(a)} ft × ${n2(b)} ft / (2 × ${n2(((v.collar_above_plate_in ?? v.ridge_above_plate_in) - v.tie_above_plate_in) / 12)} ft) = ${n0(raised)} lb per pair. The ridge pulls and the tie pushes. Multiply by the pairs served by each.`, cite: [statics] }]),
      ...(f.ridgePullLb === null || !v.net_uplift_psf || v.collar_above_plate_in === undefined ? [] : [{ label: "Pull at the ridge under uplift", detail: `${n2(v.net_uplift_psf * v.rafter_spacing_in / 12)} plf × ${n2(a)} ft × ${n2(b)} ft / (2 × ${n2(v.collar_above_plate_in / 12)} ft) x every ${v.collar_every ?? 1} = ${n0(f.ridgePullLb)} lb. The rafter ties push with ${n0(f.ridgePullLb / (v.collar_every ?? 1))} lb a pair then.`, cite: [statics] }]),
      { label: "Rafter moment", detail: `${n0(f.rafterMomentLbFt)} lb-ft, ${n2(f.momentAtFt)} ft in plan from its seat`, cite: [statics] },
    ],
    issues: [
      ...review,
      ...open.map((message): CalcIssue => ({ severity: "error", message, cite: [] })),
      ...(f.inLowerThird ? [] : [{ severity: "warning" as const, message: "The tie is above the lower third of the roof's height, so it bends the rafters more: check them under the moment above.", cite: [] }]),
      ...(over && governing ? [{ severity: "error" as const, message: `${governing.label}: ${n0(governing.force)} lb is over ${n0(governing.capacity)} lb.`, cite: [] }] : []),
    ],
    detail: f,
  };
}

export const RAFTER_TIES_EXAMPLE = {
  pair: "R5", runs_ft: [12, 12], ridge_above_plate_in: 72, tie_above_plate_in: 0, rafter_spacing_in: 16, every: 1, down_psf: [32, 32],
  load_source: "SAMPLE: 12 psf dead and 20 psf roof live on plan",
  tie_capacity_lb: 2000, tie_capacity_source: "SAMPLE number for the worked example", heel_connection_capacity_lb: 600, heel_connection_source: "SAMPLE number for the worked example",
} as const satisfies RafterTiesInput;

export const RAFTER_TIES_CALC = defineCalc({
  id: RAFTER_TIES_CALC_ID, version: RAFTER_TIES_VERSION, domain: "struct",
  title: "Rafter tie and collar tie forces",
  summary: "Two rafters leaning on a ridge board: the pull in the ties that stop them pushing the walls out, the moment a raised tie puts in the rafters, and the pull at the ridge under uplift, by statics, against capacities the engineer states with a source. A collar tie is never counted as a rafter tie.",
  codeFamily: null, needsModel: false, input: rafterTiesSchema, example: RAFTER_TIES_EXAMPLE,
  references: RAFTER_TIES_REFERENCES,
  run: (input) => runRafterTies(input),
});

// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CalcStep, CalcValue, Check } from "../aci-concrete";
import { measure, say } from "../calc-words";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { combine, type LoadCase, type LoadCombination } from "../wood-member/load-combinations";
import { SAMPLE_MEMBER_VALUES } from "../wood-member/wood-member-calc";
import { checkFrameMember, frameMemberSchema, stiffnessOf, type FrameMember, type FrameMemberInput, type MemberForces } from "./frame-members";
import { PlaneFrameError, solvePlaneFrame, type FrameBar, type FrameLoad, type FrameNode, type FrameResponse, type FrameSupport } from "./plane-frame";
import { asce7Schema, combinationsOf, loadCase, mark, n0, n2, needed, positive, runToNds, stated, statics, words, WorstChecks, type Worked } from "./worked";

/**
 * `struct.wood_sloped_member`: a rafter, hip or valley as what it is, a
 * sloped member that carries axial force as well as bending, with the ties
 * that hold a pair of rafters together.
 *
 * The end that isn't a wall is one of three things: another rafter at a ridge
 * board, with a rafter tie taking the push; a ridge beam or post that holds
 * the peak up; or a push the engineer states. Forces come from the frame's
 * own statics, combination by combination. The bending, axial force and shear
 * are then checked by `frame-members.ts`.
 *
 * An overhang lifts the middle of the rafter and eases the tie. That relief is
 * left out unless the engineer chooses to count it.
 *
 * A collar tie holds the ridge together when the wind lifts the roof. It is
 * never counted against the push on the walls.
 */

export const WOOD_SLOPED_MEMBER_CALC_ID = "struct.wood_sloped_member";
export const WOOD_SLOPED_MEMBER_VERSION = "1.0.0";

const connection = z.strictObject({ capacity_lb: positive("the connection's capacity, in pounds, adjusted for these combinations", 200_000), source: words("where the connection's capacity comes from") });
const force = z.number(needed("the load")).finite().min(-20_000).max(20_000);
const slopeLoad = z.discriminatedUnion("on", [
  /** Down. `plan` counts the roof's plan area and `slope` the area of its surface. */
  z.strictObject({ on: z.enum(["plan", "slope"]), case: loadCase, side: z.enum(["both", "a", "b"]).default("both"), psf: force }),
  /** Square to the roof: positive presses on it, negative lifts it. */
  z.strictObject({ on: z.literal("square"), case: loadCase, side: z.enum(["both", "a", "b"]).default("both"), psf: force }),
  /** Down, per foot of plan along the member, from its wall to its peak: what jack rafters bring to a hip or valley. */
  z.strictObject({ on: z.literal("line"), case: loadCase, wall_plf: force, peak_plf: force }),
], { error: "Say what each load acts on: plan, slope, square or line" });

const tie = frameMemberSchema.safeExtend({
  /** From the plate to the tie's centre. */
  above_plate_in: z.number(needed("above_plate_in: from the plate to the tie's centre")).finite().min(0).max(600),
  /** 1 when every pair has a tie. */
  every: z.number(needed("every: 1 when each pair is tied")).int().min(1).max(12),
  connection: connection.optional(),
});

export const woodSlopedMemberInputSchema = z.strictObject({
  mark,
  nds: ndsBasisSchema,
  method: z.enum(["ASD", "LRFD"], needed("the design method: ASD or LRFD")),
  asce7: asce7Schema,
  rafter: frameMemberSchema,
  /** Plan distance from each wall's seat to the peak. One for a single member, two for a pair. */
  runs_ft: z.array(positive("the plan run from the wall's seat to the peak, in feet", 60)).min(1, "State the plan run").max(2),
  rise_in: positive("rise_in: from the plate to where the member meets the peak, measured on one line of the rafter", 900),
  overhangs_ft: z.array(z.number(needed("each overhang on plan, 0 for none")).finite().min(0).max(10)).min(1, "State each overhang on plan, 0 for none").max(2),
  overhang_relief: z.enum(["not_counted", "counted"]).default("not_counted"),
  spacing_in: positive("the rafters' spacing, in inches", 96).optional(),
  peak: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("ridge_board"), tie, collar: z.strictObject({ above_plate_in: positive("how high the collar tie sits above the plate", 900), every: z.number().int().min(1).max(12), connection: connection.optional() }).optional() }),
    z.strictObject({ kind: z.literal("ridge_beam"), sideways_held_at: z.enum(["wall", "peak"], needed("which end takes sideways force: wall or peak")) }),
    /** Pushes out along the plan at the peak, on this member, by case. */
    z.strictObject({ kind: z.literal("stated_push"), push: z.array(z.strictObject({ case: loadCase, lb: force })).min(1).max(20), source: words("where the push comes from") }),
  ], { error: "State what the peak is: ridge_board, ridge_beam or stated_push" }),
  loads: z.array(slopeLoad).min(1, "Give the member a load").max(40),
  load_source: words("where the loads come from"),
}).superRefine((v, ctx) => {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const pair = v.peak.kind === "ridge_board";
  if (pair && v.runs_ft.length !== 2) bad(["runs_ft"], "A ridge board needs both rafters: state both runs");
  if (!pair && v.runs_ft.length !== 1) bad(["runs_ft"], "State one run: each side of a ridge beam is its own member");
  if (v.overhangs_ft.length !== v.runs_ft.length) bad(["overhangs_ft"], "State an overhang for each run");
  if (v.loads.some((l) => l.on !== "line") && v.spacing_in === undefined) bad(["spacing_in"], "State the rafters' spacing for loads in psf");
  if (pair && v.loads.some((l) => l.on === "line")) bad(["loads"], "A line load is for one member. Give a pair its loads in psf");
  if (v.peak.kind === "ridge_board") {
    if (v.peak.tie.above_plate_in >= v.rise_in) bad(["peak", "tie", "above_plate_in"], "The tie is at or above the peak");
    if (v.peak.collar && (v.peak.collar.above_plate_in <= v.peak.tie.above_plate_in || v.peak.collar.above_plate_in > v.rise_in)) bad(["peak", "collar", "above_plate_in"], "The collar tie sits between the rafter tie and the peak");
  }
});
export type WoodSlopedMemberInput = z.input<typeof woodSlopedMemberInputSchema>;
export type WoodSlopedMemberParsed = z.output<typeof woodSlopedMemberInputSchema>;

export interface WoodSlopedMemberResult {
  readonly members: readonly MemberForces[];
  /** Largest pull and push in one tie, each over `every` pairs. */
  readonly tie: { readonly pullLb: number; readonly pushLb: number } | null;
  readonly collarPullLb: number | null;
  /** Down and up at each wall, and sideways where the wall holds the member. */
  readonly walls: readonly { readonly side: "a" | "b"; readonly downLb: number; readonly upLb: number; readonly sidewaysLb: number }[];
  readonly checks: readonly Check[];
  /** What is not worked out, in words. */
  readonly open: readonly string[];
}

const cased = (loads: ReadonlyMap<LoadCase, readonly FrameLoad[]>, solve: (sets: readonly (readonly FrameLoad[])[]) => readonly FrameResponse[]): ReadonlyMap<LoadCase, FrameResponse> => {
  const solved = solve([...loads.values()]);
  return new Map([...loads.keys()].flatMap((k, n) => { const r = solved[n]; return r ? [[k, r] as const] : []; }));
};

export function woodSlopedMember(i: WoodSlopedMemberParsed): Worked<WoodSlopedMemberResult> | string {
  const rafter = stiffnessOf(i.rafter, i.method);
  if (typeof rafter === "string") return `rafter: ${rafter}`;
  const pair = i.peak.kind === "ridge_board" ? i.peak : null;
  const held = pair ? stiffnessOf(pair.tie, i.method) : null;
  if (typeof held === "string") return `tie: ${held}`;
  const sides = (pair ? ["a", "b"] : ["a"]) as ("a" | "b")[];
  const nodes: FrameNode[] = [{ id: "peak", x: 0, y: i.rise_in }];
  const bars: FrameBar[] = [];
  const main: Record<"a" | "b", string[]> = { a: [], b: [] };
  const tail: Record<"a" | "b", string | null> = { a: null, b: null };
  const slopes: Record<"a" | "b", { run: number; slope: number; length: number }> = { a: { run: 0, slope: 0, length: 0 }, b: { run: 0, slope: 0, length: 0 } };
  for (const [k, side] of sides.entries()) {
    const run = (i.runs_ft[k] ?? 0) * 12;
    const over = (i.overhangs_ft[k] ?? 0) * 12;
    const sign = side === "a" ? -1 : 1;
    const slope = i.rise_in / run;
    slopes[side] = { run, slope, length: Math.hypot(run, i.rise_in) };
    const stops: { id: string; x: number }[] = [{ id: `seat_${side}`, x: run }];
    if (pair && pair.tie.above_plate_in > 1e-6) stops.push({ id: `tie_${side}`, x: run - pair.tie.above_plate_in / slope });
    nodes.push(...stops.map((s) => ({ id: s.id, x: sign * s.x, y: (run - s.x) * slope })));
    const path = [...stops.map((s) => s.id), "peak"];
    const bar = (id: string, from: string, to: string) => {
      const [p, q] = side === "a" ? [from, to] : [to, from];
      bars.push({ id, from: p, to: q, ea: rafter.ea, ei: rafter.ei, piece: `rafter_${side}` });
      return id;
    };
    path.slice(1).forEach((to, n) => main[side].push(bar(`rafter_${side}_${n}`, path[n] as string, to)));
    if (over > 0) { nodes.push({ id: `tail_${side}`, x: sign * (run + over), y: -over * slope }); tail[side] = bar(`tail_${side}`, `tail_${side}`, `seat_${side}`); }
  }
  if (pair && held) { const at = pair.tie.above_plate_in > 1e-6 ? "tie" : "seat"; bars.push({ id: "tie", from: `${at}_a`, to: `${at}_b`, ea: held.ea, ei: held.ei }); }
  const supports: FrameSupport[] = pair ? [{ node: "seat_a", holdsX: true, holdsY: true }, { node: "seat_b", holdsX: false, holdsY: true }]
    : i.peak.kind === "ridge_beam" ? [{ node: "seat_a", holdsX: i.peak.sideways_held_at === "wall", holdsY: true }, { node: "peak", holdsX: i.peak.sideways_held_at === "peak", holdsY: true }]
      : [{ node: "seat_a", holdsX: true, holdsY: true }, { node: "peak", holdsX: false, holdsY: true }];

  const loadsOf = (withTails: boolean) => {
    const by = new Map<LoadCase, FrameLoad[]>();
    const put = (c: LoadCase, l: FrameLoad) => { const list = by.get(c); if (list) list.push(l); else by.set(c, [l]); };
    for (const l of i.loads) {
      if (l.on === "line") {
        // From wall to peak along plan; the tail carries the wall's value.
        put(l.case, { kind: "plumb", bar: main.a[0] as string, per: "plan", fromPli: l.wall_plf / 12, toPli: l.peak_plf / 12 });
        if (tail.a && withTails) put(l.case, { kind: "plumb", bar: tail.a, per: "plan", fromPli: l.wall_plf / 12, toPli: l.wall_plf / 12 });
        continue;
      }
      const pli = (l.psf * (i.spacing_in ?? 0)) / 144;
      for (const side of sides) {
        if (l.side !== "both" && l.side !== side) continue;
        for (const bar of [...main[side], ...(tail[side] && withTails ? [tail[side]] : [])]) put(l.case, l.on === "square" ? { kind: "square", bar, fromPli: pli, toPli: pli } : { kind: "plumb", bar, per: l.on === "plan" ? "plan" : "length", fromPli: pli, toPli: pli });
      }
    }
    if (i.peak.kind === "stated_push") for (const p of i.peak.push) put(p.case, { kind: "node", node: "peak", xLb: -p.lb, yLb: 0 });
    return by;
  };
  const hasTail = sides.some((s) => tail[s]);
  let models: ReadonlyMap<LoadCase, FrameResponse>[];
  try {
    const solve = (sets: readonly (readonly FrameLoad[])[]) => solvePlaneFrame(nodes, bars, supports, sets);
    models = [cased(loadsOf(true), solve), ...(hasTail && i.overhang_relief === "not_counted" ? [cased(loadsOf(false), solve)] : [])];
  } catch (e) { if (e instanceof PlaneFrameError) return e.message; throw e; }
  const combos: readonly LoadCombination[] = combinationsOf(i.method, i.asce7.edition, new Set([...(models[0]?.keys() ?? [])]));
  const sum = (c: LoadCombination, m: ReadonlyMap<LoadCase, FrameResponse>, of: (r: FrameResponse) => number) => combine(c.factors, Object.fromEntries([...m].map(([k, r]) => [k, of(r)])));

  const checks: Check[] = [];
  const open: string[] = [];
  const notes: string[] = [];
  const members: MemberForces[] = [];
  const run = (id: string, label: string, member: FrameMember, of: readonly string[], columnLengthIn: number): string | null => {
    const o = checkFrameMember({ id, label, member, bars: of, columnLengthIn }, i, combos, models);
    if (typeof o === "string") return o;
    checks.push(...o.checks); open.push(...o.open); members.push(o.forces);
    return null;
  };
  for (const side of sides) {
    const name = pair ? `Rafter ${side.toUpperCase()}` : "Member";
    const wrong = run(pair ? `rafter_${side}` : "member", name, i.rafter, [...(tail[side] ? [tail[side]] : []), ...main[side]], slopes[side].length);
    if (wrong) return wrong;
  }

  // The tie, over every pair it holds.
  let tieForce: WoodSlopedMemberResult["tie"] = null;
  let collarPull: number | null = null;
  if (pair && held) {
    const forces = models.flatMap((m) => combos.map((c) => ({ c, n: sum(c, m, (r) => r.at("tie", 0).n) * pair.tie.every })));
    const worst = new WorstChecks();
    const pull = forces.reduce((a, b) => (b.n > a.n ? b : a));
    const push = forces.reduce((a, b) => (b.n < a.n ? b : a));
    tieForce = { pullLb: Math.max(0, pull.n), pushLb: Math.max(0, -push.n) };
    const scaled = models.map((m) => new Map([...m].map(([k, r]) => [k, { ...r, at: (b: string, x: number) => { const a = r.at(b, x); return { n: a.n * pair.tie.every, v: a.v * pair.tie.every, m: a.m * pair.tie.every }; } }] as const)));
    const tieLength = Math.abs((nodes.find((n) => n.id === bars[bars.length - 1]?.to)?.x ?? 0) - (nodes.find((n) => n.id === bars[bars.length - 1]?.from)?.x ?? 0));
    const o = checkFrameMember({ id: "tie", label: "Rafter tie", member: pair.tie, bars: ["tie"], columnLengthIn: tieLength }, i, combos, scaled);
    if (typeof o === "string") return o;
    checks.push(...o.checks); open.push(...o.open); members.push(o.forces);
    const joined = pair.tie.connection;
    const most = Math.max(tieForce.pullLb, tieForce.pushLb);
    if (!joined) open.push(`Rafter tie: state its connection to the rafter, to compare with ${n0(most)} lb.`);
    else worst.add({ key: "tie_connection", label: "Tie to rafter connection", utilisation: most / joined.capacity_lb, cite: [statics("the tie's force"), stated("Stated capacity", joined.source)], ...say((w) => w`${measure(most, "lb", 0)} lb vs ${measure(joined.capacity_lb, "lb", 0)} lb`) });
    if (pair.tie.above_plate_in > i.rise_in / 3 + 1e-6) notes.push("The tie is above the lower third of the roof's height. It is worked out here where it is; the IRC's own tables for rafter ties stop at the lower third.");
    // Lifted, the pair opens at the peak: the collar takes that about the rafter tie, which is then in compression.
    if (tieForce.pushLb > 1) {
      const c = pair.collar;
      if (!c) open.push(`The roof lifts and pulls the rafters apart at the peak with ${n0(tieForce.pushLb / pair.tie.every)} lb a pair: state a collar tie or ridge strap.`);
      else {
        collarPull = ((tieForce.pushLb / pair.tie.every) * (i.rise_in - pair.tie.above_plate_in) * c.every) / (c.above_plate_in - pair.tie.above_plate_in);
        const force = collarPull;
        if (!c.connection) open.push(`Collar tie: state its connection, to compare with ${n0(force)} lb.`);
        else { const cap = c.connection; worst.add({ key: "collar_connection", label: "Collar tie connection, roof lifting", utilisation: force / cap.capacity_lb, cite: [statics("moments about the rafter tie"), stated("Stated capacity", cap.source)], ...say((w) => w`${measure(force, "lb", 0)} lb vs ${measure(cap.capacity_lb, "lb", 0)} lb`) }); }
      }
      notes.push("The roof lifts under some combination. The rafter tie is then pushed along its length, and is checked as a column.");
    }
    checks.push(...worst.list());
  }

  const walls = sides.map((side) => {
    const at = (c: LoadCombination, m: ReadonlyMap<LoadCase, FrameResponse>, k: "xLb" | "yLb") => sum(c, m, (r) => r.reactions.get(`seat_${side}`)?.[k] ?? 0);
    const y = models.flatMap((m) => combos.map((c) => at(c, m, "yLb")));
    const x = models.flatMap((m) => combos.map((c) => Math.abs(at(c, m, "xLb"))));
    return { side, downLb: Math.max(0, ...y), upLb: Math.max(0, ...y.map((v) => -v)), sidewaysLb: Math.max(0, ...x) };
  });
  const sideways = Math.max(...walls.map((w) => w.sidewaysLb));
  if (sideways > 1) notes.push(`The wall${pair ? " at side A" : ""} is taken to hold ${n0(sideways)} lb sideways for each ${pair ? "pair" : "member"}. Carry that into the ceiling, the wall's bracing or the ridge.`);
  const lifted = Math.max(...walls.map((w) => w.upLb));
  if (lifted > 1) notes.push(`${n0(lifted)} lb lifts at a wall: design the tie from the rafter to the wall separately.`);
  if (hasTail) notes.push(i.overhang_relief === "counted" ? "The overhang's load is counted as easing the span and the tie, as chosen. It has to be there whenever the rest is." : "The overhang's load is not counted as easing the span or the tie: each is also checked without it.");
  if (i.rafter.nominal && hasTail) notes.push("The seat cut is not in this check. Check the rafter at its birdsmouth with struct.wood_cut_section.");

  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"]): CalcValue => ({ key, label, value, unit, cite: [statics("the rafters and their ties as a frame")] });
  const steps: CalcStep[] = [
    { label: "Geometry", detail: `${sides.map((s) => `run ${n2(slopes[s].run / 12)} ft, ${n2(slopes[s].length / 12)} ft on the slope`).join("; ")}; rise ${n2(i.rise_in / 12)} ft; ${pair ? `tie ${n2(pair.tie.above_plate_in)} in. above the plate, on every ${pair.tie.every === 1 ? "pair" : `${pair.tie.every} pairs`}` : i.peak.kind === "ridge_beam" ? "held up at the peak" : "with a stated push at the peak"}`, cite: [statics("the member's own geometry")] },
    { label: "Loads", detail: `${i.loads.map((l) => (l.on === "line" ? `${l.case} ${n2(l.wall_plf)} to ${n2(l.peak_plf)} plf` : `${l.case} ${n2(l.psf)} psf on ${l.on === "square" ? "the face of the roof" : l.on}${l.side === "both" ? "" : `, side ${l.side.toUpperCase()}`}`)).join("; ")} (${i.load_source})`, cite: [stated("Stated loads", i.load_source)] },
    ...members.map((m): CalcStep => ({ label: m.label, detail: `${m.size}: pull ${n0(m.tensionLb)} lb, push ${n0(m.compressionLb)} lb, moment ${n0(m.momentLbIn / 12)} lb·ft, shear ${n0(m.shearLb)} lb`, cite: [statics("the largest of every combination")] })),
  ];
  return {
    name: i.mark ?? (pair ? "Rafter pair" : "Sloped member"), checks, open, notes, steps,
    values: [
      ...(tieForce ? [v("tie_pull_lb", "Pull in each rafter tie", Math.round(tieForce.pullLb), "lbf"), v("tie_push_lb", "Push in each rafter tie, roof lifting", Math.round(tieForce.pushLb), "lbf")] : []),
      ...(collarPull !== null ? [v("collar_pull_lb", "Pull in each collar tie, roof lifting", Math.round(collarPull), "lbf")] : []),
      ...walls.flatMap((w) => [v(`wall_${w.side}_down_lb`, `Down on wall ${w.side.toUpperCase()}, each`, Math.round(w.downLb), "lbf"), v(`wall_${w.side}_up_lb`, `Up at wall ${w.side.toUpperCase()}, each`, Math.round(w.upLb), "lbf")]),
      ...members.filter((m) => m.id !== "tie").map((m) => v(`${m.id}_push_lb`, `${m.label}: push along it`, Math.round(m.compressionLb), "lbf")),
    ],
    detail: { members, tie: tieForce, collarPullLb: collarPull, walls, checks, open },
  };
}

export const WOOD_SLOPED_MEMBER_NOTICE = "A design aid, not a finding of NDS or IRC compliance. Compare the loads, the geometry, every stated value and each result with the project's own calculations before relying on it.";
export const WOOD_SLOPED_MEMBER_NOT_CHECKED = "Not checked: deflection, bearing at the plate and at the peak, the seat cut, splices in a tie, the ridge board, the plates between tied pairs, and how the walls carry sideways force.";
export const runWoodSlopedMember = (raw: unknown): CalcOutput<WoodSlopedMemberResult | null> => runToNds(woodSlopedMemberInputSchema, raw, WOOD_SLOPED_MEMBER_CALC_ID, WOOD_SLOPED_MEMBER_NOTICE, WOOD_SLOPED_MEMBER_NOT_CHECKED, woodSlopedMember);

const sample = (nominal: string): FrameMemberInput => ({ values: SAMPLE_MEMBER_VALUES, nominal, ft_psi: 600, ft_source: "SAMPLE, not a real grade", weak_axis: "braced_by_sheathing", ke: 1, top_edge: "continuously_braced", bottom_edge: { unbraced_length_in: 24 } });
export const WOOD_SLOPED_MEMBER_EXAMPLE: WoodSlopedMemberInput = {
  mark: "Rafter pair at grid 4", nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" }, method: "ASD",
  asce7: { edition: "2016", source_reference: "SAMPLE: the project's ASCE 7 Code of Record, for the worked example" },
  rafter: { ...sample("2x10"), repetitive_member: true }, runs_ft: [12, 12], rise_in: 96, overhangs_ft: [1, 1], spacing_in: 16,
  peak: { kind: "ridge_board", tie: { ...sample("2x8"), weak_axis: { unbraced_length_in: 48, ke: 1 }, above_plate_in: 0, every: 1, connection: { capacity_lb: 1200, source: "SAMPLE: nails worked out with struct.wood_connection" } }, collar: { above_plate_in: 72, every: 2, connection: { capacity_lb: 700, source: "SAMPLE: nails worked out with struct.wood_connection" } } },
  loads: [{ on: "slope", case: "D", psf: 12 }, { on: "plan", case: "S", psf: 25 }, { on: "square", case: "W", psf: -20 }],
  load_source: "SAMPLE: 12 psf dead, 25 psf roof snow and 20 psf of wind lifting",
};

export const WOOD_SLOPED_MEMBER_CALC = defineCalc({
  id: WOOD_SLOPED_MEMBER_CALC_ID, version: WOOD_SLOPED_MEMBER_VERSION, domain: "struct",
  title: "Sloped rafter, hip or valley with its ties (NDS 2018 or 2024)",
  summary: "A rafter pair at a ridge board, or one rafter, hip or valley held up at its peak or under a stated push: axial force, bending and shear along the slope for every ASCE 7 combination, the rafter tie as a member with its connection, and the collar tie when the roof lifts. An overhang's relief counts only by choice, and a collar tie never counts as a rafter tie.",
  codeFamily: null, needsModel: false, input: woodSlopedMemberInputSchema, example: WOOD_SLOPED_MEMBER_EXAMPLE,
  run: (input) => runWoodSlopedMember(input),
});

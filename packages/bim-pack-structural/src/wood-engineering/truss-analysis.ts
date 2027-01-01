// SPDX-License-Identifier: Apache-2.0
import { intervalsAtMost } from "@permitzip/bim-kernel";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CalcStep, CalcValue, Check } from "../aci-concrete";
import { measure, say, type WordSystem } from "../calc-words";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { combine, type LoadCase } from "../wood-member/load-combinations";
import { SAMPLE_MEMBER_VALUES } from "../wood-member/wood-member-calc";
import { checkFrameMember, frameMemberSchema, stiffnessOf, type FrameMemberInput, type MemberForces } from "./frame-members";
import { PlaneFrameError, solvePlaneFrame, type FrameBar, type FrameLoad, type FrameResponse } from "./plane-frame";
import { asce7Schema, combinationsOf, loadCase, mark, n0, n2, needed, positive, runToNds, stated, statics, words, WorstChecks, type Worked } from "./worked";

/**
 * `struct.wood_truss_analysis`: the forces in a wood truss, and its lumber
 * checked for them.
 *
 * Chords are continuous through their joints and bend under the load between
 * them. Webs are pinned at both ends. The joints stand on the members'
 * centrelines. Every load case is solved once and combined by ASCE 7; the
 * lumber is checked through `struct.wood_beam_column`.
 *
 * The metal plates are the plate maker's. A joint is compared with a capacity
 * the engineer states from that maker, and with nothing else. Until every
 * joint has one the truss doesn't pass, whatever its lumber does. The force on
 * a plate is the whole force it hands a member, across the member as well as
 * along it.
 *
 * A member whose stated unbraced length is under its own length counts on
 * something holding it sideways. Each of those is listed with the force it
 * takes, where the engineer says what share of the compression that is.
 */

export const WOOD_TRUSS_ANALYSIS_CALC_ID = "struct.wood_truss_analysis";
export const WOOD_TRUSS_ANALYSIS_VERSION = "1.1.0";

const id = z.string().trim().min(1).max(40);
const coordinate = z.number(needed("x_in and y_in of each joint")).finite().min(-2_400).max(2_400);
const amount = z.number(needed("the size of each load")).finite().min(-100_000).max(100_000);
const load = z.union([
  /** `plan`: down, per foot of plan. `length`: down, per foot of the member. `square`: onto the upper face. */
  z.strictObject({ case: loadCase, on: id, per: z.enum(["plan", "length", "square"]), plf: amount }),
  z.strictObject({ case: loadCase, joint: id, down_lb: amount.default(0), right_lb: amount.default(0) }),
], { error: "Each load is { case, on, per, plf } on a member, top_chords or bottom_chords, or { case, joint, down_lb, right_lb }" });

// Load targets have one meaning in validation and analysis. Group names never
// double as member ids, nor can a stated load silently land on an empty group.
const chordGroups = new Map([["top_chords", "top_chord"], ["bottom_chords", "bottom_chord"]]);
function loadTargets(members: readonly { readonly id: string; readonly role: string }[]): ReadonlyMap<string, readonly string[]> {
  const targets = new Map<string, string[]>();
  for (const m of members) if (!chordGroups.has(m.id)) targets.set(m.id, [m.id]);
  for (const [group, role] of chordGroups) {
    const ids = members.filter((m) => m.role === role).map((m) => m.id);
    if (ids.length) targets.set(group, ids);
  }
  return targets;
}

export const woodTrussAnalysisInputSchema = z.strictObject({
  mark, nds: ndsBasisSchema,
  method: z.enum(["ASD", "LRFD"], needed("the design method: ASD or LRFD")),
  asce7: asce7Schema,
  /** The drawing or model state it was worked out for. */
  revision: words("the revision of the truss these numbers are for"),
  /** On the members' centrelines. */
  joints: z.array(z.strictObject({ id, x_in: coordinate, y_in: coordinate })).min(3, "State the joints").max(80),
  lumber: z.record(id, frameMemberSchema),
  members: z.array(z.strictObject({
    id, role: z.enum(["top_chord", "bottom_chord", "web"], needed("each member's role: top_chord, bottom_chord or web")),
    /** The joints it runs through, in order. A web has two. */
    joints: z.array(id).min(2).max(40),
    lumber: id,
    /** Where the member is held sideways, if that differs from its lumber's. */
    weak_axis: z.union([z.literal("braced_by_sheathing"), z.strictObject({ unbraced_length_in: positive("the unbraced length", 1_200), ke: z.number().finite().min(0.5).max(2.5) })]).optional(),
  })).min(3, "State the members").max(120),
  supports: z.array(z.strictObject({ joint: id, kind: z.enum(["pin", "roller"], needed("each support: pin, which holds the truss sideways, or roller")) })).min(2, "State at least two supports").max(8),
  /** Loads that act together, such as balanced snow, unbalanced snow and wind lifting. Each set is combined on its own. */
  load_sets: z.array(z.strictObject({ name: words("each load set's name"), loads: z.array(load).min(1).max(200) })).min(1, "State the loads").max(12),
  load_source: words("where the loads come from"),
  /** The plate maker's capacity for each member at each joint, for the whole force the plate hands it: along the member and across it. */
  plates: z.array(z.strictObject({ joint: id, member: id, capacity_lb: positive("the plate's capacity, in pounds", 200_000), source: words("the plate maker's document") })).max(400).default([]),
  /** What each row of bracing is to hold, as a share of the largest compression in the member. */
  lateral_brace: z.strictObject({ percent: positive("the bracing force, as a percent of the compression", 25), source: words("where the bracing percent comes from") }).optional(),
  /** Span / limit for the sag of the joints under load cases added together, unfactored. */
  deflection: z.array(z.strictObject({ cases: z.array(loadCase).min(1).max(8), limit_over: z.number(needed("limit_over: 360 for span / 360")).finite().min(60).max(2_000), source: words("where the deflection limit comes from") })).max(4).optional(),
}).superRefine((v, ctx) => {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const joints = new Set(v.joints.map((j) => j.id));
  const members = new Set(v.members.map((m) => m.id));
  if (joints.size !== v.joints.length) bad(["joints"], "Two joints have the same name");
  if (members.size !== v.members.length) bad(["members"], "Two members have the same name");
  v.members.forEach((m, k) => {
    if (chordGroups.has(m.id)) bad(["members", k, "id"], `${m.id} is reserved for a chord group. Give this member a different name.`);
    for (const j of m.joints) if (!joints.has(j)) bad(["members", k], `${m.id} runs to ${j}, which isn't a joint`);
    if (m.role === "web" && m.joints.length !== 2) bad(["members", k], `${m.id} is a web: it runs between two joints`);
    if (!v.lumber[m.lumber]) bad(["members", k], `${m.id} is cut from ${m.lumber}, which isn't in lumber`);
  });
  v.supports.forEach((s, k) => { if (!joints.has(s.joint)) bad(["supports", k], `${s.joint} isn't a joint`); if (v.supports.findIndex((o) => o.joint === s.joint) !== k) bad(["supports", k], `${s.joint} is a support twice`); });
  if (!v.supports.some((s) => s.kind === "pin")) bad(["supports"], "Nothing holds the truss sideways: make one support a pin");
  const targets = loadTargets(v.members);
  v.load_sets.forEach((set, n) => set.loads.forEach((l, k) => {
    if ("on" in l ? !targets.has(l.on) : !joints.has(l.joint)) bad(["load_sets", n, "loads", k], `${"on" in l ? l.on : l.joint} isn't in the truss`);
  }));
  const scheduled = new Set<string>();
  v.plates.forEach((p, k) => {
    if (!v.members.find((m) => m.id === p.member)?.joints.includes(p.joint)) bad(["plates", k], `${p.member} doesn't reach ${p.joint}`);
    const key = JSON.stringify([p.joint, p.member]);
    if (scheduled.has(key)) bad(["plates", k], `State one plate capacity for ${p.member} at ${p.joint}`);
    scheduled.add(key);
  });
  v.deflection?.forEach((d, k) => {
    if (new Set(d.cases).size !== d.cases.length) bad(["deflection", k, "cases"], "Count each deflection load case once");
  });
});
export type WoodTrussAnalysisInput = z.input<typeof woodTrussAnalysisInputSchema>;
export type WoodTrussAnalysisParsed = z.output<typeof woodTrussAnalysisInputSchema>;

/** One support's reaction to one load case, unfactored. Down on the support is positive, and right. */
export interface TrussReaction { readonly set: string; readonly joint: string; readonly case: LoadCase; readonly downLb: number; readonly rightLb: number }
interface RestraintPanel {
  readonly from: string; readonly to: string;
  readonly startIn: number; readonly lengthIn: number; readonly rows: number;
}

export interface WoodTrussAnalysisResult {
  readonly members: readonly MemberForces[];
  readonly reactions: readonly TrussReaction[];
  /** Over every combination of every set. */
  readonly supports: readonly { readonly joint: string; readonly downLb: number; readonly upLb: number; readonly sidewaysLb: number }[];
  /** The largest force along each member at each joint it reaches, pulling and pushing. */
  readonly ends: readonly { readonly joint: string; readonly member: string; readonly pullLb: number; readonly pushLb: number; /** The whole force the plates there hand it, in any direction. */ readonly plateLb: number }[];
  readonly revision: string;
  readonly platesChecked: boolean;
  /** Members held sideways between their joints: how many rows, no further apart than their stated unbraced length, and the force on each where a share is stated. */
  readonly restraints: readonly { readonly member: string; readonly lengthIn: number; readonly unbracedIn: number; readonly rows: number; readonly panels: readonly RestraintPanel[]; readonly compressionLb: number; readonly forceLb: number | null }[];
}

export function woodTrussAnalysis(i: WoodTrussAnalysisParsed): Worked<WoodTrussAnalysisResult> | string {
  const bars: FrameBar[] = [];
  const parts = new Map<string, { bar: string; from: string; to: string }[]>();
  for (const m of i.members) {
    const lumber = i.lumber[m.lumber];
    if (!lumber) return `${m.id}: no lumber`;
    const stiff = stiffnessOf(lumber, i.method);
    if (typeof stiff === "string") return `${m.id}: ${stiff}`;
    const list = m.joints.slice(1).map((to, k) => ({ bar: `${m.id}/${k + 1}`, from: m.joints[k] as string, to }));
    parts.set(m.id, list);
    for (const p of list) bars.push({ id: p.bar, from: p.from, to: p.to, ea: stiff.ea, ei: stiff.ei, piece: m.id });
  }
  const targets = loadTargets(i.members);
  const sets: { name: string; by: ReadonlyMap<LoadCase, FrameResponse> }[] = [];
  try {
    for (const set of i.load_sets) {
      const by = new Map<LoadCase, FrameLoad[]>();
      for (const l of set.loads) {
        const list = by.get(l.case) ?? [];
        by.set(l.case, list);
        if ("joint" in l) { list.push({ kind: "node", node: l.joint, xLb: l.right_lb, yLb: -l.down_lb }); continue; }
        const on = targets.get(l.on);
        if (!on) return `${l.on} isn't in the truss`;
        const pli = l.plf / 12;
        for (const member of on) for (const p of parts.get(member) ?? []) list.push(l.per === "square" ? { kind: "square", bar: p.bar, fromPli: pli, toPli: pli } : { kind: "plumb", bar: p.bar, per: l.per, fromPli: pli, toPli: pli });
      }
      const solved = solvePlaneFrame(i.joints.map((j) => ({ id: j.id, x: j.x_in, y: j.y_in })), bars, i.supports.map((s) => ({ node: s.joint, holdsX: s.kind === "pin", holdsY: true })), [...by.values()]);
      sets.push({ name: set.name, by: new Map([...by.keys()].flatMap((c, k) => { const r = solved[k]; return r ? [[c, r] as const] : []; })) });
    }
  } catch (e) { if (e instanceof PlaneFrameError) return e.message; throw e; }
  const combos = combinationsOf(i.method, i.asce7.edition, new Set(sets.flatMap((s) => [...s.by.keys()])));
  const models = sets.map((s) => s.by);
  const lengthOf = (bar: string) => [...(models[0]?.values() ?? [])][0]?.lengths.get(bar) ?? 0;

  const checks: Check[] = [];
  const open: string[] = [];
  const notes: string[] = [];
  const members: MemberForces[] = [];
  const restraints: WoodTrussAnalysisResult["restraints"][number][] = [];
  for (const m of i.members) {
    const list = parts.get(m.id) ?? [];
    const lumber = i.lumber[m.lumber];
    if (!lumber) continue;
    const longest = Math.max(...list.map((p) => lengthOf(p.bar)));
    const held = m.weak_axis ?? lumber.weak_axis;
    // Between joints: the longest panel stands for the chord.
    const o = checkFrameMember({ id: m.id, label: m.id, member: m.weak_axis ? { ...lumber, weak_axis: m.weak_axis } : lumber, bars: list.map((p) => p.bar), columnLengthIn: longest }, i, combos, models);
    if (typeof o === "string") return o;
    // One line a member: its worst check. The rest are in its row.
    const top = o.checks.reduce<Check | null>((a, c) => (a && a.utilisation >= c.utilisation ? a : c), null);
    if (top) checks.push({ ...top, key: m.id });
    open.push(...o.open);
    members.push(o.forces);
    // Each joint is assumed restrained. The longest panel governs the member check,
    // but every panel that needs intermediate restraint contributes rows.
    if (held && held !== "braced_by_sheathing" && o.forces.compressionLb > 1) {
      let startIn = 0, rows = 0;
      const panels: RestraintPanel[] = [];
      for (const p of list) {
        const lengthIn = lengthOf(p.bar);
        const intervals = intervalsAtMost(lengthIn, held.unbraced_length_in);
        if (intervals === undefined || !Number.isSafeInteger(rows + (intervals - 1)))
          return `${m.id}: check the unbraced length. The restraint count cannot be represented.`;
        if (intervals > 1) panels.push({ from: p.from, to: p.to, startIn, lengthIn, rows: intervals - 1 });
        rows += intervals - 1;
        startIn += lengthIn;
      }
      if (rows > 0) restraints.push({ member: m.id, lengthIn: o.forces.lengthIn, unbracedIn: held.unbraced_length_in, rows, panels, compressionLb: o.forces.compressionLb, forceLb: i.lateral_brace ? (i.lateral_brace.percent / 100) * o.forces.compressionLb : null });
    }
  }

  const every = (of: (r: FrameResponse) => number): number[] => models.flatMap((by) => combos.map((c) => combine(c.factors, Object.fromEntries([...by].map(([k, r]) => [k, of(r)])))));
  const jointAt = new Map(i.joints.map((j) => [j.id, j] as const));
  const supported = new Set(i.supports.map((s) => s.joint));
  /** The bars that reach each joint, and which way each one leaves it. */
  const reach = new Map<string, { member: string; bar: string; x: number; end: boolean; c: number; s: number }[]>();
  for (const [member, list] of parts) for (const p of list) for (const end of [false, true]) {
    const [a, b, l] = [jointAt.get(p.from), jointAt.get(p.to), lengthOf(p.bar)];
    if (!a || !b || !l) continue;
    const joint = end ? p.to : p.from;
    reach.set(joint, [...(reach.get(joint) ?? []), { member, bar: p.bar, x: end ? l : 0, end, c: (b.x_in - a.x_in) / l, s: (b.y_in - a.y_in) / l }]);
  }
  /** The largest force handed to some bar ends together, over every combination. Shear is up on a bar's near end and down on its far one. */
  const resultant = (on: readonly { bar: string; x: number; end: boolean; c: number; s: number }[]): number => {
    const part = (of: (f: { n: number; v: number }, b: { c: number; s: number }) => number) => every((r) => on.reduce((t, b) => t + (b.end ? 1 : -1) * of(r.at(b.bar, b.x), b), 0));
    const [x, y] = [part((f, b) => f.n * b.c + f.v * b.s), part((f, b) => f.n * b.s - f.v * b.c)];
    return Math.max(0, ...x.map((v, k) => Math.hypot(v, y[k] ?? 0)));
  };
  const ends = i.members.flatMap((m) => {
    const list = parts.get(m.id) ?? [];
    return m.joints.map((joint, k) => {
      const at = list.flatMap((p) => (p.from === joint ? [{ bar: p.bar, x: 0 }] : p.to === joint ? [{ bar: p.bar, x: lengthOf(p.bar) }] : []));
      // A chord that runs on through a joint hands the plate the change in its force; one that stops there, all of it.
      const through = at.length === 2 && k > 0 && k < m.joints.length - 1;
      // Combined with their signs first: two cases that push opposite ways are never added.
      const n = every((r) => (through ? r.at((at[1] as { bar: string }).bar, 0).n - r.at((at[0] as { bar: string }).bar, (at[0] as { x: number }).x).n : at[0] ? r.at(at[0].bar, at[0].x).n : 0));
      const rest = (reach.get(joint) ?? []).filter((b) => b.member !== m.id);
      // Loads and reactions go straight into a chord that runs through, so its plate carries what the others bring. Where every
      // member stops, a load or reaction can enter any of them: the larger of the member's own force and the others'.
      const direct = supported.has(joint) || i.load_sets.some((s) => s.loads.some((l) => "joint" in l && l.joint === joint));
      const own = through ? 0 : resultant((reach.get(joint) ?? []).filter((b) => b.member === m.id));
      return { joint, member: m.id, pullLb: Math.max(0, ...n), pushLb: Math.max(0, ...n.map((v) => -v)), plateLb: Math.max(own, through || direct ? resultant(rest) : 0) };
    });
  });
  const worst = new WorstChecks();
  const bare = new Set<string>();
  for (const e of ends) {
    const p = i.plates.find((x) => x.joint === e.joint && x.member === e.member);
    const force = e.plateLb;
    if (!p) { if (force > 1) bare.add(e.joint); continue; }
    worst.add({ key: `plate_${e.joint}_${e.member}`, label: `Plate at ${e.joint}, on ${e.member}`, utilisation: force / p.capacity_lb, cite: [stated("Plate maker's value", p.source)], ...say((w) => w`${measure(force, "lb", 0)} lb vs ${measure(p.capacity_lb, "lb", 0)} lb stated from ${p.source}`) });
  }
  checks.push(...worst.list());
  if (bare.size) open.push(`Plates not checked at ${bare.size === new Set(ends.map((e) => e.joint)).size ? "any joint" : [...bare].join(", ")}. State the plate maker's capacity for each member there (plates). No plate value is worked out here.`);

  const reactions = sets.flatMap((s) => i.supports.flatMap((p) => [...s.by].map(([c, r]): TrussReaction => { const a = r.reactions.get(p.joint); return { set: s.name, joint: p.joint, case: c, downLb: a?.yLb ?? 0, rightLb: -(a?.xLb ?? 0) }; })));
  const supports = i.supports.map((p) => {
    const y = every((r) => r.reactions.get(p.joint)?.yLb ?? 0);
    const x = every((r) => r.reactions.get(p.joint)?.xLb ?? 0).map(Math.abs);
    return { joint: p.joint, downLb: Math.max(0, ...y), upLb: Math.max(0, ...y.map((v) => -v)), sidewaysLb: Math.max(0, ...x) };
  });
  for (const s of supports) if (s.upLb > 1) notes.push(`${n0(s.upLb)} lb lifts at ${s.joint}: the tie there is designed separately.`);
  if (i.supports.filter((s) => s.kind === "pin").length > 1) notes.push("More than one support is a pin, so the supports push against each other. Both have to be able to hold that.");
  notes.push("The loads are the ones stated. Unbalanced snow, a load on one panel at a time and handling loads count only where a load set has them.");
  if (restraints.length) notes.push("The rows are additional restraints between joints. Check that every joint is held sideways.");
  for (const r of restraints) notes.push(`${r.member} is counted on as held sideways every ${n0(r.unbracedIn)} in.: ${r.rows} row${r.rows === 1 ? "" : "s"} of bracing in its ${n0(r.lengthIn)} in. ${r.forceLb === null ? "State lateral_brace for the force on each." : `Each row takes ${n0(r.forceLb)} lb (${n2(i.lateral_brace?.percent ?? 0)}% of ${n0(r.compressionLb)} lb).`} The bracing, and where it hands that force on, is designed apart.`);
  if (i.deflection) {
    const stands = i.supports.map((s) => jointAt.get(s.joint)?.x_in ?? 0).sort((a, b) => a - b);
    const past = i.joints.filter((j) => j.x_in < (stands[0] ?? 0) - 1e-6 || j.x_in > (stands[stands.length - 1] ?? 0) + 1e-6);
    i.deflection.forEach((d, k) => {
      const missing = d.cases.filter((c) => !sets.some((s) => s.by.has(c)));
      if (missing.length) { open.push(`Deflection under ${d.cases.join(" + ")}: no load set has ${missing.join(", ")}.`); return; }
      const together = sets.filter((s) => d.cases.every((c) => s.by.has(c)));
      if (!together.length) { open.push(`Deflection under ${d.cases.join(" + ")}: no load set has all those cases together.`); return; }
      let top: { u: number; sag: number; limit: number; joint: string; set: string } | null = null;
      for (const s of together) for (const j of i.joints) {
        if (supported.has(j.id)) continue;
        const right = stands.findIndex((x) => x >= j.x_in - 1e-6);
        const span = (stands[Math.max(1, right)] ?? 0) - (stands[Math.max(1, right) - 1] ?? 0);
        if (right < 0 || j.x_in < (stands[0] ?? 0) - 1e-6 || !(span > 0)) continue;
        const sag = Math.abs(d.cases.reduce((t, c) => t + (s.by.get(c)?.sway.get(j.id)?.yIn ?? 0), 0));
        const limit = span / d.limit_over;
        if (!top || sag / limit > top.u) top = { u: sag / limit, sag, limit, joint: j.id, set: s.name };
      }
      if (!top) { open.push(`Deflection under ${d.cases.join(" + ")}: no joint is between two supports.`); return; }
      const t = top;
      checks.push({ key: `deflection_${k + 1}`, label: `Sag under ${d.cases.join(" + ")}, span / ${n0(d.limit_over)}`, utilisation: t.u, cite: [statics("the truss as a frame, joints without slip"), stated("Stated limit", d.source)], ...say((w) => w`${measure(t.sag, "in", 3)} in. at ${t.joint} (${t.set}) vs ${measure(t.limit, "in", 3)} in.`) });
    });
    notes.push("Sag is of the joints, as soon as the load is on. Creep, slip in the plates and bending between joints add to it.");
    if (past.length) notes.push(`Joints past the last support (${past.map((j) => j.id).join(", ")}) have no sag check.`);
  }
  const drop = Math.max(...sets.flatMap((s) => [...s.by.values()].flatMap((r) => [...r.sway.values()].map((v) => Math.abs(v.yIn)))));
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"]): CalcValue => ({ key, label, value, unit, cite: [statics("the truss as a frame, chords continuous and webs pinned")] });
  return {
    name: i.mark ?? "Truss", checks, open: [...new Set(open)], notes,
    values: [
      v("revision", "Truss revision", i.revision, null), v("plates", "Plates", bare.size ? "not checked" : "checked against stated values", null),
      ...supports.flatMap((s) => [v(`down_${s.joint}_lb`, `Down at ${s.joint}`, Math.round(s.downLb), "lbf"), v(`up_${s.joint}_lb`, `Up at ${s.joint}`, Math.round(s.upLb), "lbf"), ...(s.sidewaysLb > 1 ? [v(`sideways_${s.joint}_lb`, `Sideways at ${s.joint}`, Math.round(s.sidewaysLb), "lbf")] : [])]),
      v("movement_in", "Largest drop of a joint in one load case, joints taken as rigid", Math.round(drop * 1000) / 1000, "in"),
    ],
    steps: [
      { label: "Truss", detail: `${i.joints.length} joints, ${i.members.length} members, revision ${i.revision}. Loads: ${i.load_source}`, cite: [stated("Stated loads", i.load_source)] },
      ...members.map((m): CalcStep => ({ label: `${m.label}, ${m.size}`, detail: `pull ${n0(m.tensionLb)} lb, push ${n0(m.compressionLb)} lb, moment ${n0(m.momentLbIn / 12)} lb·ft, ${n2(m.lengthIn / 12)} ft long; ${n2(m.utilisation * 100)}% (${m.governs.split(": ")[1] ?? m.governs})`, cite: [statics("the largest of every combination")] })),
      { label: "Reactions by case", detail: reactions.map((r) => `${r.set}, ${r.joint} ${r.case} ${n0(r.downLb)} lb${Math.abs(r.rightLb) > 1 ? ` and ${n0(r.rightLb)} lb sideways` : ""}`).join("; "), cite: [statics("each case alone, unfactored")] },
    ],
    detail: { members, reactions, supports, ends, revision: i.revision, platesChecked: bare.size === 0, restraints },
  };
}

export const WOOD_TRUSS_ANALYSIS_NOTICE = "A design aid, not a truss design. A metal-plate-connected truss is designed by its maker. Compare the geometry, the loads, every stated value and each result with that design before relying on it.";
export const WOOD_TRUSS_ANALYSIS_NOT_CHECKED = "Not checked: plate sizes and teeth, bearing at the supports, joints off the members' centrelines, slip at the joints, sag unless a limit is stated, the bracing itself and what holds it, and handling and erection.";
export const runWoodTrussAnalysis = (raw: unknown, units: WordSystem = "imperial"): CalcOutput<WoodTrussAnalysisResult | null> => runToNds(woodTrussAnalysisInputSchema, raw, WOOD_TRUSS_ANALYSIS_CALC_ID, WOOD_TRUSS_ANALYSIS_NOTICE, WOOD_TRUSS_ANALYSIS_NOT_CHECKED, woodTrussAnalysis, units);

const wood = (nominal: string, o: Partial<FrameMemberInput> = {}): FrameMemberInput => ({ values: SAMPLE_MEMBER_VALUES, nominal, ft_psi: 600, ft_source: "SAMPLE, not a real grade", ke: 1, weak_axis: "braced_by_sheathing", top_edge: "continuously_braced", bottom_edge: { unbraced_length_in: 24 }, ...o });
/** A 24 ft king-post truss at 6/12, sample values. */
export const WOOD_TRUSS_ANALYSIS_EXAMPLE: WoodTrussAnalysisInput = {
  mark: "T1", nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" }, method: "ASD",
  asce7: { edition: "2016", source_reference: "SAMPLE: the project's ASCE 7 Code of Record, for the worked example" }, revision: "SAMPLE A",
  joints: [{ id: "A", x_in: 0, y_in: 0 }, { id: "B", x_in: 144, y_in: 0 }, { id: "C", x_in: 288, y_in: 0 }, { id: "D", x_in: 72, y_in: 36 }, { id: "E", x_in: 144, y_in: 72 }, { id: "F", x_in: 216, y_in: 36 }],
  lumber: { chord: wood("2x6"), web: wood("2x4", { weak_axis: { unbraced_length_in: 41, ke: 1 } }) },
  members: [
    { id: "TC1", role: "top_chord", joints: ["A", "D", "E"], lumber: "chord" }, { id: "TC2", role: "top_chord", joints: ["E", "F", "C"], lumber: "chord" },
    { id: "BC", role: "bottom_chord", joints: ["A", "B", "C"], lumber: "chord" },
    { id: "W1", role: "web", joints: ["D", "B"], lumber: "web" }, { id: "W2", role: "web", joints: ["B", "E"], lumber: "web" }, { id: "W3", role: "web", joints: ["B", "F"], lumber: "web" },
  ],
  supports: [{ joint: "A", kind: "pin" }, { joint: "C", kind: "roller" }],
  load_sets: [
    { name: "Balanced snow", loads: [{ case: "D", on: "top_chords", per: "plan", plf: 20 }, { case: "D", on: "bottom_chords", per: "plan", plf: 10 }, { case: "S", on: "top_chords", per: "plan", plf: 40 }] },
    { name: "Wind lifting", loads: [{ case: "D", on: "top_chords", per: "plan", plf: 20 }, { case: "D", on: "bottom_chords", per: "plan", plf: 10 }, { case: "W", on: "top_chords", per: "square", plf: -45 }] },
  ],
  load_source: "SAMPLE: 10 psf dead on top, 5 below, 20 psf snow and 22.5 psf of wind lifting, at 24 in.",
};

export const WOOD_TRUSS_ANALYSIS_CALC = defineCalc({
  id: WOOD_TRUSS_ANALYSIS_CALC_ID, version: WOOD_TRUSS_ANALYSIS_VERSION, domain: "struct",
  title: "Wood truss forces, lumber and reactions (NDS 2018 or 2024)",
  summary: "A plane wood truss under load sets you state: force along every member, bending in the chords, the lumber checked through struct.wood_beam_column, and reactions by load case with sideways force and uplift. Plates are compared only with the plate maker's values you state. Without them the truss is incomplete, never a pass.",
  codeFamily: null, needsModel: false, input: woodTrussAnalysisInputSchema, example: {
    ...WOOD_TRUSS_ANALYSIS_EXAMPLE,
    // Only the catalogue demonstration supplies this sample schedule. Real runs need a project source.
    plates: WOOD_TRUSS_ANALYSIS_EXAMPLE.members.flatMap((m) => m.joints.map((joint) => ({
      joint, member: m.id, capacity_lb: 3000, source: "Synthetic plate schedule for the T1 worked example only",
    }))),
  },
  run: (input) => runWoodTrussAnalysis(input),
});

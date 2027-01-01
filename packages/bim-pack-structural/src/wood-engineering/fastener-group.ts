// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CalcStep, CalcValue } from "../aci-concrete";
import { measure, say, type WordSystem } from "../calc-words";
import { ndsBasisSchema } from "../wood-design/nds-edition";
import { WOOD_CONNECTION_EXAMPLE, woodConnection, woodConnectionFromPoints, woodConnectionInputSchema, type MeasuredLayout, type WoodConnectionInput } from "../wood-connection/connection-calc";
import { combinedValue } from "../wood-connection/dowel";
import { mark, n0, n2, nds, needed, runToNds, stated, statics, words, WorstChecks, type Worked } from "./worked";

/**
 * `struct.wood_fastener_group`: a group of nails, screws, lag screws or bolts
 * whose load doesn't run through its middle, or doesn't run along the grain.
 *
 * The fasteners stand where they are, in rows of any length. Each one gets its
 * share of the load and of the twist about the group's centre, by statics with
 * equal fasteners. Its value then comes from `struct.wood_connection` at the
 * angle its own force makes with each member's grain (Hankinson's formula).
 * A row runs with the load: along the grain, across it, or read both ways where
 * the force is at an angle. The smallest geometry factor serves the whole group.
 *
 * Each load is its own case: lift, sideways and down are never added together
 * or set against each other. A load across the grain needs the member's own
 * shear at the connection, and the NDS gives no strength in tension across the
 * grain, so that is refused unless reinforcement is named.
 */

export const WOOD_FASTENER_GROUP_CALC_ID = "struct.wood_fastener_group";
export const WOOD_FASTENER_GROUP_VERSION = "1.1.0";

const coordinate = (what: string) => z.number(needed(what)).finite().min(-240).max(240);
const point = z.strictObject({ x_in: coordinate("x_in"), y_in: coordinate("y_in") });
/** Where the wood ends, in the member's own axes: along its grain, and square to it. Null where it runs on. */
const outline = z.strictObject({
  start_in: coordinate("start").nullable(), end_in: coordinate("end").nullable(),
  low_in: coordinate("the low edge"), high_in: coordinate("the high edge"),
}, needed("the member's outline: { start_in, end_in, low_in, high_in } in its own axes, null for an end that runs on"));
const member = {
  /** The grain's direction from the x axis, turning toward y. */
  grain_deg: z.number(needed("the direction of the grain, in degrees from x")).finite().min(-180).max(180),
  outline: outline.optional(),
  /** Whether the load pulls the wood apart across its grain, and what holds it. */
  across_grain: z.union([z.literal("none"), z.literal("unreinforced"), z.strictObject({ reinforced_by: words("the reinforcement and where it is designed") })]).optional(),
  /** Fv' of the member with every factor for this load, and where it comes from. */
  shear: z.strictObject({ fv_adjusted_psi: z.number(needed("Fv' of the member")).finite().positive().max(1_000), source: words("where Fv' comes from") }).optional(),
};
const base = woodConnectionInputSchema.shape;

export const woodFastenerGroupInputSchema = z.strictObject({
  mark, nds: ndsBasisSchema,
  fastener: base.fastener,
  main: base.main.omit({ load_to_grain_deg: true }).extend(member),
  side: base.side.omit({ load_to_grain_deg: true }).extend({ ...member, grain_deg: member.grain_deg.optional() }),
  shear: base.shear, installation: base.installation,
  softwood: z.boolean(needed("whether the wood is a softwood")).optional(),
  splitting_prevented: base.splitting_prevented,
  /** Where each fastener is, on one pair of axes in the plane of the joint. */
  fasteners: z.array(point).min(1, "State where the fasteners are").max(80),
  loads: z.array(z.strictObject({
    name: words("each load's name"),
    kind: z.enum(["down", "uplift", "sideways", "other"], needed("what the load is: down, uplift, sideways or other")),
    /** What the side member pushes on the main member with, in the plane of the joint. */
    x_lb: z.number().finite().min(-1_000_000).max(1_000_000).default(0), y_lb: z.number().finite().min(-1_000_000).max(1_000_000).default(0),
    /** A point on the load's line. */
    at: point,
    twist_lb_in: z.number().finite().min(-100_000_000).max(100_000_000).default(0),
    /** Pulls the members apart, along the fasteners. */
    pull_lb: z.number().finite().min(0).max(1_000_000).default(0),
    pull_at: point.optional(),
    load_duration_factor: base.load_duration_factor,
    source: words("where each load comes from"),
  })).min(1, "Give the group a load").max(40),
  service: base.service, wet_factor_lateral: base.wet_factor_lateral, wet_factor_withdrawal: base.wet_factor_withdrawal,
}).superRefine((v, ctx) => {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (v.side.material !== "steel" && v.side.grain_deg === undefined) bad(["side", "grain_deg"], "State the direction of the side member's grain");
  if (v.fastener.diameter_in >= 0.25) {
    if (v.softwood === undefined) bad(["softwood"], "State whether the wood is a softwood");
    for (const who of ["main", "side"] as const) if (v[who].material !== "steel" && !v[who].outline) bad([who, "outline"], "Fasteners 1/4 in. and larger need the distances to each edge and end: state the member's outline");
  }
  for (const who of ["main", "side"] as const) { const o = v[who].outline; if (o && (o.high_in <= o.low_in || (o.start_in !== null && o.end_in !== null && o.end_in <= o.start_in))) bad([who, "outline"], "The outline is inside out"); }
  const seen = new Set<string>();
  v.fasteners.forEach((p, k) => { const id = `${p.x_in.toFixed(3)}:${p.y_in.toFixed(3)}`; if (seen.has(id)) bad(["fasteners", k], "Two fasteners are in one place"); seen.add(id); });
  v.loads.forEach((l, k) => { if (l.pull_lb > 0 && !l.pull_at) bad(["loads", k, "pull_at"], "State where the pull acts"); if (Math.abs(l.x_lb) + Math.abs(l.y_lb) + Math.abs(l.twist_lb_in) + l.pull_lb <= 0) bad(["loads", k], "This load is nothing"); });
});
export type WoodFastenerGroupInput = z.input<typeof woodFastenerGroupInputSchema>;
export type WoodFastenerGroupParsed = z.output<typeof woodFastenerGroupInputSchema>;

export interface XY { readonly x: number; readonly y: number }
/** In-plane force on each fastener, lb: an equal share of the load, and of its twist about the centre in proportion to distance. */
export function inPlaneForces(at: readonly XY[], load: XY, on: XY, twist = 0): readonly XY[] | string {
  const n = at.length;
  const c = { x: at.reduce((t, p) => t + p.x, 0) / n, y: at.reduce((t, p) => t + p.y, 0) / n };
  const m = (on.x - c.x) * load.y - (on.y - c.y) * load.x + twist;
  const j = at.reduce((t, p) => t + (p.x - c.x) ** 2 + (p.y - c.y) ** 2, 0);
  if (j < 1e-9 && Math.abs(m) > 1) return "one fastener can't hold a load off its own line";
  return at.map((p) => ({ x: load.x / n - (j ? (m * (p.y - c.y)) / j : 0), y: load.y / n + (j ? (m * (p.x - c.x)) / j : 0) }));
}
/** Pull on each fastener, lb, varying evenly across the group about its centre. Negative where the members press together. */
export function pullForces(at: readonly XY[], pull: number, on: XY): readonly number[] | string {
  const n = at.length;
  const c = { x: at.reduce((t, p) => t + p.x, 0) / n, y: at.reduce((t, p) => t + p.y, 0) / n };
  const [xx, yy, xy] = at.reduce(([a, b, d], p) => [a + (p.x - c.x) ** 2, b + (p.y - c.y) ** 2, d + (p.x - c.x) * (p.y - c.y)], [0, 0, 0] as [number, number, number]);
  const [mx, my] = [pull * (on.x - c.x), pull * (on.y - c.y)];
  const det = xx * yy - xy * xy;
  let [a, b] = [0, 0];
  if (Math.abs(mx) + Math.abs(my) > 1e-6 * pull) {
    if (det > 1e-9 * (xx + yy) ** 2) [a, b] = [(mx * yy - my * xy) / det, (my * xx - mx * xy) / det];
    else {
      // All on one line: they can only hold a pull off centre along that line.
      const total = xx + yy;
      const dir = total > 1e-9 ? (xx >= yy ? { x: xx, y: xy } : { x: xy, y: yy }) : null;
      const size = dir ? Math.hypot(dir.x, dir.y) : 0;
      if (!dir || Math.abs(mx * dir.y - my * dir.x) / size > 1e-3 * pull) return "the fasteners are in one line, and the pull is off to its side: nothing there holds it";
      const [ux, uy] = [dir.x / size, dir.y / size];
      const k = (mx * ux + my * uy) / total;
      [a, b] = [k * ux, k * uy];
    }
  }
  return at.map((p) => pull / n + a * (p.x - c.x) + b * (p.y - c.y));
}

export interface FastenerForce { readonly n: number; readonly xIn: number; readonly yIn: number; readonly lateralLb: number; readonly pullLb: number; readonly capacityLb: number; readonly utilisation: number }
export interface WoodFastenerGroupResult { readonly loads: readonly { readonly name: string; readonly kind: string; readonly worst: number; readonly fasteners: readonly FastenerForce[] }[] }

const DEG = 180 / Math.PI;
/** A direction in a member's own axes: u along its grain, v square to it. */
const own = (p: XY, grain: number): XY => { const g = grain / DEG; return { x: p.x * Math.cos(g) + p.y * Math.sin(g), y: -p.x * Math.sin(g) + p.y * Math.cos(g) }; };

/** How the group stands in rows along x: turn the points first where the load runs across the grain. */
function rowsOf(points: readonly XY[]): { readonly longest: number; readonly rows: number; readonly spacing: number; readonly least: number; readonly gap: number; readonly widestGap: number; readonly staggered: MeasuredLayout["staggered"] } {
  const lines: XY[][] = [];
  for (const p of [...points].sort((a, b) => a.y - b.y)) { const last = lines[lines.length - 1]; if (last && Math.abs((last[0] as XY).y - p.y) < 0.1) last.push(p); else lines.push([p]); }
  let [spacing, least, gap, widestGap] = [0, Infinity, Infinity, 0];
  for (const l of lines) { const xs = l.map((p) => p.x).sort((a, b) => a - b); xs.slice(1).forEach((x, k) => { const s = x - (xs[k] as number); spacing = Math.max(spacing, s); least = Math.min(least, s); }); }
  const staggered: { count: number; spacing: number }[] = [];
  lines.slice(1).forEach((line, k) => {
    const prior = lines[k] as XY[];
    const distance = (line[0] as XY).y - (prior[0] as XY).y;
    gap = Math.min(gap, distance);
    widestGap = Math.max(widestGap, distance);
    // NDS 11.3.6.2. Pair adjacent rows. For an odd number try either
    // pairing. The least group factor ultimately serves all fasteners.
    if (lines.length % 2 === 0 && k % 2 !== 0) return;
    const closest = Math.min(...line.flatMap((p) => prior.map((q) => Math.abs(p.x - q.x))));
    if (4 * distance >= closest - 1e-9) return;
    const xs = [...line, ...prior].map((p) => p.x).sort((a, b) => a - b);
    staggered.push({ count: xs.length, spacing: Math.max(...xs.slice(1).map((x, j) => x - (xs[j] as number))) });
  });
  return { longest: Math.max(...lines.map((l) => l.length)), rows: lines.length, spacing, least, gap, widestGap, staggered };
}

export function woodFastenerGroup(i: WoodFastenerGroupParsed): Worked<WoodFastenerGroupResult> | string {
  const at = i.fasteners.map((p) => ({ x: p.x_in, y: p.y_in }));
  const sideGrain = i.side.grain_deg ?? 0;
  const woods = [{ who: "main" as const, name: "Main member", m: i.main, grain: i.main.grain_deg }, ...(i.side.material === "steel" ? [] : [{ who: "side" as const, name: "Side member", m: i.side, grain: sideGrain }])];
  // Layout belongs to the member. Reuse it for each fastener and every load.
  const layouts = woods.map((w) => {
    const mine = at.map((p) => own(p, w.grain));
    const ys = mine.map((p) => p.y);
    return { ...w, mine, alongRows: rowsOf(mine), crossRows: rowsOf(mine.map((p) => ({ x: p.y, y: p.x }))), outer: Math.max(...ys) - Math.min(...ys) };
  });
  const checks = new WorstChecks();
  const open = new Set<string>();
  const notes: string[] = [];
  let crossed = false;
  const large = i.fastener.diameter_in >= 0.25;
  const results: WoodFastenerGroupResult["loads"][number][] = [];
  const strip = (m: WoodFastenerGroupParsed["main"] | WoodFastenerGroupParsed["side"]) => { const { grain_deg: _g, outline: _o, across_grain: _a, shear: _s, ...rest } = m; return rest; };
  const lb = (v: number) => measure(v, "lb", 0);

  for (const [n, load] of i.loads.entries()) {
    const total = { x: load.x_lb, y: load.y_lb };
    const each = inPlaneForces(at, total, { x: load.at.x_in, y: load.at.y_in }, load.twist_lb_in);
    if (typeof each === "string") return `${load.name}: ${each}`;
    const pulls = load.pull_lb > 0 && load.pull_at ? pullForces(at, load.pull_lb, { x: load.pull_at.x_in, y: load.pull_at.y_in }) : at.map(() => 0);
    if (typeof pulls === "string") return `${load.name}: ${pulls}`;
    const rows: FastenerForce[] = [];
    const valued: { readonly k: number; readonly p: XY; readonly lateral: number; readonly pull: number; readonly z: number; readonly w0: number; readonly h0: number; readonly angle: number }[] = [];
    let smallest = 1;
    for (const [k, p] of at.entries()) {
      const f = each[k] as XY;
      const lateral = Math.hypot(f.x, f.y);
      const pull = Math.max(0, pulls[k] ?? 0);
      if (lateral < 0.5 && pull < 0.5) { rows.push({ n: k + 1, xIn: p.x, yIn: p.y, lateralLb: lateral, pullLb: pull, capacityLb: 0, utilisation: 0 }); continue; }
      const angle = (grain: number) => { if (lateral < 0.5) return 0; const u = own(f, grain); const a = Math.atan2(Math.abs(u.y), Math.abs(u.x)) * DEG; return a < 0.01 ? 0 : a > 89.99 ? 90 : a; };
      const request = (layout: WoodConnectionInput["layout"], count: { rows: number; per: number }): WoodConnectionInput => ({
        nds: i.nds, fastener: i.fastener, main: { ...strip(i.main), load_to_grain_deg: angle(i.main.grain_deg) }, side: { ...strip(i.side), load_to_grain_deg: i.side.material === "steel" ? 0 : angle(sideGrain) },
        shear: i.shear, installation: i.installation, rows: count.rows, per_row: count.per, ...(layout ? { layout } : {}), ...(i.splitting_prevented === undefined ? {} : { splitting_prevented: i.splitting_prevented }),
        lateral_lb: Math.max(lateral, 0.5) * count.rows * count.per, withdrawal_lb: pull * count.rows * count.per, load_source: load.source, load_duration_factor: load.load_duration_factor, service: i.service,
        ...(i.wet_factor_lateral === undefined ? {} : { wet_factor_lateral: i.wet_factor_lateral }), ...(i.wet_factor_withdrawal === undefined ? {} : { wet_factor_withdrawal: i.wet_factor_withdrawal }),
      });
      const asks: { input: WoodConnectionInput; layout?: MeasuredLayout }[] = [];
      if (!large) asks.push({ input: request(undefined, { rows: 1, per: 1 }) });
      else for (const w of layouts) {
        const o = w.m.outline;
        if (!o) continue;
        const { mine, alongRows, crossRows, outer } = w;
        const theta = angle(w.grain);
        // Rows follow the load (11.3.6, Tables 12.5.1B and D). At an angle neither reading is the code's own, so both are asked.
        const readings = theta === 0 ? [alongRows] : theta === 90 ? [crossRows] : [alongRows, crossRows];
        if (theta > 0 && crossRows.longest > 1) crossed = true;
        const [q, g] = [mine[k] as XY, own(f, w.grain)];
        // The wood is pushed the way the force on it acts.
        const [low, high] = [q.y - o.low_in, o.high_in - q.y];
        if (low <= 0 || high <= 0 || (o.start_in !== null && q.x <= o.start_in) || (o.end_in !== null && q.x >= o.end_in)) return `Fastener ${k + 1} is off the ${w.name.toLowerCase()}`;
        const sign = w.who === "main" ? 1 : -1;
        const [toward, away] = sign * g.y >= 0 ? [high, low] : [low, high];
        const ends = [{ d: o.end_in === null ? null : o.end_in - q.x, loaded: sign * g.x > 1e-6 * lateral }, { d: o.start_in === null ? null : q.x - o.start_in, loaded: sign * g.x < -1e-6 * lateral }];
        for (const group of readings) for (const e of ends) asks.push({ layout: { member: w.who, widestGap: group.widestGap, staggered: group.staggered }, input: request({
          end_distance_in: Math.min(120, e.d ?? 120), end_loading: e.loaded ? "tension" : "compression", loaded_edge_in: Math.min(60, toward), unloaded_edge_in: Math.min(60, away), softwood: i.softwood ?? true,
          ...(group.longest > 1 ? { spacing_in_row_in: Math.min(60, group.least), largest_spacing_in_row_in: Math.min(240, group.spacing) } : {}), ...(group.rows > 1 ? { row_spacing_in: Math.min(60, group.gap) } : {}), ...(outer > 0 ? { outer_across_grain_in: Math.min(240, outer) } : {}),
        }, { rows: group.rows, per: group.longest }) });
      }
      let [z0, w0, h0] = [Infinity, Infinity, Infinity];
      for (const ask of asks) {
        const parsed = woodConnectionInputSchema.safeParse(ask.input);
        if (!parsed.success) return [...new Set(parsed.error.issues.map((x) => x.message))].join("; ");
        const o = ask.layout ? woodConnectionFromPoints(parsed.data, ask.layout) : woodConnection(parsed.data);
        if (!o.ok) return `${load.name}, fastener ${k + 1}: ${o.refusals.map((r) => `${r.message} (${r.clause})`).join(" ")}`;
        // Without its own geometry factor: the group's smallest goes on every fastener (12.5.1.2).
        z0 = Math.min(z0, o.result.zAdjusted / o.result.factors.cDelta); smallest = Math.min(smallest, o.result.factors.cDelta); w0 = Math.min(w0, o.result.withdrawalAdjusted ?? Infinity); h0 = Math.min(h0, o.result.pullThroughAdjusted ?? Infinity);
      }
      valued.push({ k, p, lateral, pull, z: z0, w0, h0, angle: angle(i.main.grain_deg) });
    }
    for (const { k, p, lateral, pull, z, w0, h0, angle } of valued) {
      const z0 = z * smallest;
      const name = `${load.name}: fastener ${k + 1} at ${n2(p.x)}, ${n2(p.y)} in.`;
      let top = 0;
      const add = (key: string, label: string, demand: number, limit: number, clause: string, what: string, tail = "") => {
        const u = demand / limit;
        top = Math.max(top, u);
        checks.add({ key: `${key}_${n + 1}`, label: `${load.name}: ${label}`, utilisation: u, cite: [nds(clause, what), statics("each fastener's share of the load and of its twist")], ...say((w, metric) => w`${metric ? w`${load.name}: fastener ${k + 1} at ${measure(p.x, "in")}, ${measure(p.y, "in")}` : name}: ${lb(demand)} lb vs ${lb(limit)} lb${tail}`) });
      };
      if (lateral >= 0.5) add("lateral", "worst fastener sideways", lateral, z0, "12.3.1", "yield limit equations", `, at ${n0(angle)}° to the main member's grain`);
      if (pull >= 0.5) {
        add("withdrawal", "worst fastener pulling out", pull, w0, "12.2", "withdrawal design values");
        if (Number.isFinite(h0)) add("pull_through", "worst head pulling through", pull, h0, "12.2.5", "fastener head pull-through");
        if (lateral >= 0.5) { const alpha = Math.atan2(pull, lateral) * DEG; add("combined", "worst fastener, sideways and out together", Math.hypot(lateral, pull), combinedValue(i.fastener.type, w0, z0, alpha), "12.4", "combined lateral and withdrawal loads"); }
      }
      rows.push({ n: k + 1, xIn: p.x, yIn: p.y, lateralLb: lateral, pullLb: pull, capacityLb: z0, utilisation: top });
    }
    rows.sort((a, b) => a.n - b.n);
    results.push({ name: load.name, kind: load.kind, worst: Math.max(...rows.map((r) => r.utilisation)), fasteners: rows });

    // What the load does to each piece of wood across its grain.
    for (const w of woods) {
      const across = (w.who === "main" ? 1 : -1) * own(total, w.grain).y;
      // A twist pushes one end of the group up and the other down: the wood between them carries that in shear, though the group's load nets to nothing.
      const pushes = at.map((q, k) => ({ x: own(q, w.grain).x, v: own(each[k] as XY, w.grain).y })).sort((a, b) => a.x - b.x);
      // Cut from either end. With a net load and a twist the larger force can
      // be on either side of the cut, independent of the sign of the x axis.
      let [sum, between] = [0, 0];
      const net = pushes.reduce((total, q) => total + q.v, 0);
      pushes.forEach((q, k) => { sum += q.v; const next = pushes[k + 1]; if (next && next.x - q.x > 0.1) between = Math.max(between, Math.abs(sum), Math.abs(net - sum)); });
      const twisted = between > Math.abs(across) + 1e-9;
      const p = Math.max(Math.abs(across), twisted ? between : 0);
      if (p < 1) continue;
      const o = w.m.outline;
      const ys = at.map((q) => own(q, w.grain).y);
      const depth = o ? o.high_in - o.low_in : null;
      // The effective depth: all but what is beyond the fasteners on the edge the load pushes away from.
      const used = !o ? null : twisted ? Math.min(o.high_in - Math.min(...ys), Math.max(...ys) - o.low_in) : across > 0 ? o.high_in - Math.min(...ys) : Math.max(...ys) - o.low_in;
      const said = w.m.across_grain;
      if (said === undefined) open.add(`${w.name}: ${n0(p)} lb acts across its grain. Say whether it pulls the wood apart there (across_grain: none, unreinforced or { reinforced_by }).`);
      else if (said === "unreinforced") open.add(`${w.name}: the load pulls the wood apart across its grain. The NDS gives no strength for that and says to avoid it, or reinforce for all of it (3.8.2).`);
      else if (said !== "none") notes.push(`${w.name}: tension across the grain is left to the reinforcement named: ${said.reinforced_by}`);
      else if (used !== null && depth !== null && used < depth / 2 - 1e-6) open.add(`${w.name}: every fastener is in the half of the depth the load pushes toward, so the rest of the depth is pulled away across its grain. Name the reinforcement, or move the fasteners past the middle (3.8.2).`);
      if (!w.m.shear || !o || depth === null || used === null) { open.add(`${w.name}: ${n0(p)} lb acts across its grain. State its outline and its Fv' (shear) to check the wood at the connection (3.4.3.3).`); continue; }
      const xs = at.map((q) => own(q, w.grain).x);
      const near = Math.min(o.start_in === null ? Infinity : Math.min(...xs) - o.start_in, o.end_in === null ? Infinity : o.end_in - Math.max(...xs)) < 5 * depth;
      const cap = (2 / 3) * w.m.shear.fv_adjusted_psi * w.m.thickness_in * used * (near ? (used / depth) ** 2 : 1);
      checks.add({ key: `${w.who}_shear_${n + 1}`, label: `${load.name}: ${w.name.toLowerCase()} in shear at the connection`, utilisation: p / cap, cite: [nds("3.4.3.3", `shear at a connection ${near ? "within" : "at least"} five depths ${near ? "of" : "from"} the end`), stated("Stated Fv'", w.m.shear.source)], ...say((q) => q`${lb(p)} lb vs ${lb(cap)} lb on ${measure(used, "in", 2)} in. of ${measure(depth, "in", 2)} in.`) });
    }
  }
  const eccentric = i.loads.some((l, n) => { const rows = results[n]?.fasteners ?? []; return rows.some((r) => Math.abs(r.lateralLb - (rows[0]?.lateralLb ?? 0)) > 1) || l.twist_lb_in !== 0; });
  if (eccentric) notes.push("The load twists the group. Each fastener's share is by statics with equal fasteners, which the NDS leaves to the designer.");
  if (crossed) notes.push("Load across the grain shares along rows that run across it. The gross areas are used as stated: 11.3.6 takes the member's thickness times the group's width along the grain there.");
  if (i.loads.some((l) => l.pull_lb > 0)) notes.push("Pull is shared evenly across the group about its centre. Prying by the side member is not counted.");
  if (!large && woods.some((w) => w.m.shear)) notes.push("The shear equation at a connection is written for bolts and lag screws. It is used here for these smaller fasteners as well.");
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"]): CalcValue => ({ key, label, value, unit, cite: [statics("each fastener's share of the load and of its twist")] });
  return {
    name: i.mark ?? "Fastener group", checks: checks.list(), open: [...open], notes,
    values: [v("fasteners", "Fasteners", at.length, null), ...results.flatMap((r, n) => { const w = r.fasteners.reduce((a, b) => (b.utilisation > a.utilisation ? b : a)); return [v(`worst_fastener_${n + 1}`, `${r.name}: worst fastener`, w.n, null), v(`worst_lateral_lb_${n + 1}`, `${r.name}: sideways on it`, Math.round(w.lateralLb), "lbf"), ...(w.pullLb > 0 ? [v(`worst_pull_lb_${n + 1}`, `${r.name}: pull on it`, Math.round(w.pullLb), "lbf")] : [])]; })],
    steps: [
      { label: "Group", detail: `${at.length} fasteners, ${i.fastener.type.replace("_", " ")} ${i.fastener.diameter_in} x ${i.fastener.length_in} in. (${i.fastener.source})`, cite: [stated("Stated fastener", i.fastener.source)] },
      ...i.loads.map((l, n): CalcStep => ({ label: l.name, detail: `${n0(l.x_lb)} lb along x and ${n0(l.y_lb)} lb along y at ${n2(l.at.x_in)}, ${n2(l.at.y_in)} in.${l.pull_lb ? `, pulling ${n0(l.pull_lb)} lb` : ""} (${l.source}). On the fasteners: ${(results[n]?.fasteners ?? []).map((r) => `${r.n}: ${n0(r.lateralLb)}${r.pullLb ? ` and ${n0(r.pullLb)} out` : ""}`).join(", ")} lb`, cite: [statics("each fastener's share of the load and of its twist")] })),
    ],
    detail: { loads: results },
  };
}

export const WOOD_FASTENER_GROUP_NOTICE = "A design aid, not a finding of NDS compliance. Compare the loads, the layout, every stated value and each result with the project's own calculations before relying on it.";
export const WOOD_FASTENER_GROUP_NOT_CHECKED = "Not checked: net section, row and group tear-out along the grain (struct.wood_connected_member), the steel of a side plate, prying, slip and fire.";
export const runWoodFastenerGroup = (raw: unknown, units: WordSystem = "imperial"): CalcOutput<WoodFastenerGroupResult | null> => runToNds(woodFastenerGroupInputSchema, raw, WOOD_FASTENER_GROUP_CALC_ID, WOOD_FASTENER_GROUP_NOTICE, WOOD_FASTENER_GROUP_NOT_CHECKED, woodFastenerGroup, units);

export const WOOD_FASTENER_GROUP_EXAMPLE: WoodFastenerGroupInput = {
  mark: "Strut to post", nds: WOOD_CONNECTION_EXAMPLE.nds,
  fastener: { type: "bolt", diameter_in: 0.5, length_in: 6, bending_yield_psi: 45_000, source: "SAMPLE bolt" },
  main: { material: "sawn_or_glulam", thickness_in: 3.5, specific_gravity: 0.5, property_source: "SAMPLE: NDS Table 12.3.3A", e_psi: 1_500_000, gross_area_in2: 32.4, grain_deg: 0, outline: { start_in: -5, end_in: null, low_in: -4.625, high_in: 4.625 }, across_grain: "none", shear: { fv_adjusted_psi: 150, source: "SAMPLE" } },
  side: { material: "steel", thickness_in: 0.25, dowel_bearing_psi: 87_000, property_source: "SAMPLE steel plate", e_psi: 29_000_000, gross_area_in2: 1.5 },
  shear: "single", installation: "face", softwood: true,
  fasteners: [{ x_in: 0, y_in: -2 }, { x_in: 0, y_in: 2 }, { x_in: 4, y_in: -2 }, { x_in: 4, y_in: 2 }],
  loads: [
    { name: "Seat, off centre", kind: "down", y_lb: -600, at: { x_in: 5, y_in: 0 }, load_duration_factor: 1, source: "SAMPLE load" },
    { name: "Wind along the beam", kind: "sideways", x_lb: 900, at: { x_in: 0, y_in: 0 }, load_duration_factor: 1.6, source: "SAMPLE load" },
  ],
  service: "dry",
};

export const WOOD_FASTENER_GROUP_CALC = defineCalc({
  id: WOOD_FASTENER_GROUP_CALC_ID, version: WOOD_FASTENER_GROUP_VERSION, domain: "struct",
  title: "Fastener group with a load off its centre or across the grain (NDS 2018 or 2024)",
  summary: "Nails, screws, lag screws or bolts where they stand, in even or uneven rows, under loads that twist the group, pull it unevenly or act at any angle to the grain. The worst fastener is checked at its own angle by Hankinson's formula, and the wood by its shear at the connection. Down, uplift and sideways are separate. Tension across the grain is never given a strength.",
  codeFamily: null, needsModel: false, input: woodFastenerGroupInputSchema, example: WOOD_FASTENER_GROUP_EXAMPLE,
  run: (input) => runWoodFastenerGroup(input),
});

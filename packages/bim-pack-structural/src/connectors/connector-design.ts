// SPDX-License-Identifier: Apache-2.0
import type { ConnectorApplication, ConnectorConnection, ConnectorDirection, ConnectorFastener, ConnectorProduct, ConnectorScope } from "./connector-settings";

/**
 * A connector against its demand: the pure part. Pounds and inches.
 *
 * - Gravity demands are combined by ASCE 7 2.4.1 (combinations 1 to 4): D,
 *   D + L, D + (Lr or S), D + 0.75L + 0.75(Lr or S), with ASCE 7-22's 0.7 on
 *   its strength-level snow. They are ASD, so an LRFD product is refused.
 * - A capacity is used for the load it is published for (an ASD value's load
 *   duration factor, NDS Table 2.3.2; an LRFD value's time effect factor, NDS
 *   Table N3) or for a shorter one: never raised, never scaled. A demand or a
 *   value that doesn't say which load it is for is never matched.
 * - Nothing is compared across ASD and LRFD, or in a direction the source
 *   gives no value for.
 */

export interface GravityLb { readonly dead: number; readonly floor_live: number; readonly roof_live: number; readonly snow: number }
export interface ConnectorDemand {
  readonly name: string;
  readonly direction: ConnectorDirection;
  readonly lb: number;
  readonly basis: "asd" | "lrfd";
  /** The load duration factor of the shortest load in it; null for LRFD. */
  readonly duration: number | null;
  /** The time effect factor of an LRFD demand's combination (NDS Table N3); left out or null for ASD, or where it is not known. */
  readonly timeEffect?: number | null;
  readonly source: string;
  /** Demands in one combination act at once. */
  readonly combination: string;
}

/** ASCE 7 2.4.1 combinations 1 to 4 for a downward reaction. Only combinations with a load beyond dead alone, and dead alone. */
export function gravityCombinations(r: GravityLb, asce7: "2016" | "2022", d: NonNullable<ConnectorScope["duration"]>): ConnectorDemand[] {
  const kS = asce7 === "2022" ? 0.7 : 1;
  const s = kS === 1 ? "S" : "0.7S";
  const out: ConnectorDemand[] = [];
  const add = (name: string, lb: number, duration: number) => { if (lb > 0.5) out.push({ name, direction: "down", lb, basis: "asd", duration, source: `ASCE 7-${asce7 === "2022" ? "22" : "16"} 2.4.1`, combination: name }); };
  add("D", r.dead, 0.9);
  if (r.floor_live > 0) add("D + L", r.dead + r.floor_live, d.floor_live);
  if (r.roof_live > 0) add("D + Lr", r.dead + r.roof_live, d.roof_live);
  if (r.snow > 0) add(`D + ${s}`, r.dead + kS * r.snow, d.snow);
  if (r.floor_live > 0 && r.roof_live > 0) add("D + 0.75L + 0.75Lr", r.dead + 0.75 * (r.floor_live + r.roof_live), d.roof_live);
  if (r.floor_live > 0 && r.snow > 0) add(`D + 0.75L + 0.75(${s})`, r.dead + 0.75 * (r.floor_live + kS * r.snow), d.snow);
  return out;
}

export interface ConnectorCheck {
  readonly demand: ConnectorDemand;
  readonly capacity: number | null;
  readonly ratio: number | null;
  readonly status: "ok" | "over" | "not_stated" | "refused";
  readonly how: string;
}

/** What a value or a demand is matched by: ASD's load duration factor, LRFD's time effect factor. Null where it is not stated. */
const FACTOR = { asd: "load duration factor", lrfd: "time effect factor" } as const;
export const loadFactorOf = (basis: "asd" | "lrfd", v: { readonly duration?: number | null; readonly timeEffect?: number | null }): number | null => (basis === "asd" ? v.duration : v.timeEffect) ?? null;

/** The greatest value published for this direction at the demand's own load factor or a longer load's (a smaller factor). */
export function capacityFor(p: ConnectorProduct, d: ConnectorDemand, sg: number | null = null): ConnectorCheck {
  const none = (status: "not_stated" | "refused", how: string): ConnectorCheck => ({ demand: d, capacity: null, ratio: null, status, how });
  if (p.basis !== d.basis) return none("refused", `the demand is ${d.basis.toUpperCase()} and the product's values are ${p.basis.toUpperCase()}: nothing is converted between them`);
  const published = p.capacities.filter((c) => c.direction === d.direction);
  if (!published.length) return none("not_stated", `its source gives no ${d.direction} capacity`);
  // A value published for a species group holds for wood at least that dense.
  const rows = published.filter((c) => c.sg === undefined || (sg !== null && c.sg <= sg + 1e-9));
  if (!rows.length) {
    const least = Math.min(...published.flatMap((c) => c.sg ?? []));
    return none("not_stated", sg === null ? `its source gives ${d.direction} capacities by the wood's specific gravity (${least} or more), and the connection doesn't state it` : `its source gives no ${d.direction} capacity for wood of a specific gravity of ${sg}: the least it covers is ${least}`);
  }
  const what = FACTOR[d.basis];
  const want = loadFactorOf(d.basis, d);
  if (want === null) return none("not_stated", `the demand gives no ${what}, so no published capacity can be matched to it`);
  const usable = rows.flatMap((c) => { const f = loadFactorOf(p.basis, c); return f !== null && f <= want + 1e-9 ? [{ ...c, f }] : []; }).sort((a, b) => b.lb - a.lb);
  const best = usable[0];
  if (!best) return none("not_stated", `no ${d.direction} capacity is stated at a ${what} of ${want} or less`);
  if (usable.some((c) => c !== best && Math.abs(c.f - best.f) < 1e-9 && c.sg === best.sg)) return none("not_stated", `its source is entered with two ${d.direction} capacities at a ${what} of ${best.f}`);
  const ratio = d.lb / best.lb;
  return { demand: d, capacity: best.lb, ratio, status: ratio <= 1 + 1e-9 ? "ok" : "over", how: `${best.lb} lb ${d.direction} at ${p.basis === "asd" ? "load duration" : "time effect factor"} ${best.f}${best.sg === undefined ? "" : `, wood SG ${best.sg} or more`} (${best.source ?? p.source})` };
}

export interface ConnectorIssue {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  /** Only an individual product rating has its own directional check and ratio. */
  readonly overload?: "product" | "interaction" | "anchorage";
}

/** One place a connector goes, as read from the framing. */
export interface ConnectionPoint {
  readonly id: string;
  readonly kind: "member_end" | "post_top" | "post_base" | "chord" | "wall_tie";
  readonly label: string;
  /** Actual inches of the carried member; null where it isn't read. */
  readonly widthIn: number | null;
  readonly depthIn: number | null;
  readonly to: { readonly kind: string; readonly id: string; readonly widthIn: number | null };
  readonly hung: boolean;
  /** How far from square the two members meet in plan, and how far the carried member slopes; null where it isn't read. */
  readonly skewDeg: number | null;
  readonly slopeDeg: number | null;
  readonly demands: readonly ConnectorDemand[];
  /** Why the path gives this point no demand. */
  readonly noDemand: string | null;
  /** A roof uplift set reads this point, and no case lifts it. */
  readonly heldDown?: boolean;
}

/** What each kind of connector can be put on, and the direction it has to be checked in. */
const USE: Readonly<Record<ConnectorApplication, { readonly on: readonly ConnectionPoint["kind"][]; readonly needs: readonly ConnectorDirection[] }>> = {
  joist_hanger: { on: ["member_end"], needs: ["down"] },
  beam_to_post: { on: ["member_end", "post_top"], needs: ["down"] },
  post_cap: { on: ["post_top", "member_end"], needs: ["down"] },
  post_base: { on: ["post_base"], needs: ["down"] },
  hold_down: { on: ["chord", "wall_tie"], needs: ["up"] },
  strap: { on: ["member_end", "post_top", "post_base", "chord", "wall_tie"], needs: [] },
  tie: { on: ["member_end", "post_top", "post_base", "chord", "wall_tie"], needs: [] },
  roof_to_wall: { on: ["member_end"], needs: ["up"] },
  anchor: { on: ["post_base", "chord", "wall_tie"], needs: ["up"] },
  fastener_assembly: { on: ["member_end", "post_top", "post_base", "chord", "wall_tie"], needs: [] },
};
const WORDS: Readonly<Record<ConnectionPoint["kind"], string>> = { member_end: "a member end", post_top: "a post's top", post_base: "a post's base", chord: "a shear wall chord", wall_tie: "a stud line that lifts" };

// A named combination acts at once. Resolve its resultant in each direction
// before selecting a rating, applying an interaction rule or checking the anchor.
function simultaneousLoads(demands: readonly ConnectorDemand[]): ConnectorDemand[] {
  const sums = new Map<string, ConnectorDemand>();
  for (const d of demands) {
    const key = JSON.stringify([d.combination, d.direction, d.basis]);
    const prior = sums.get(key);
    if (!prior) { sums.set(key, d); continue; }
    // ASD uses the shortest load. An LRFD time effect is stated for the
    // combination itself, so contradictory values cannot supply a rating.
    const duration = prior.duration === null || d.duration === null ? null : Math.max(prior.duration, d.duration);
    sums.set(key, {
      ...d, name: d.combination, lb: prior.lb + d.lb, source: prior.source + "; " + d.source, duration,
      ...(d.basis === "lrfd" && d.timeEffect !== prior.timeEffect ? { timeEffect: null } : {}),
    });
  }
  return [...sums.values()];
}

function fastenerTotals(rows: readonly ConnectorFastener[]): Map<string, ConnectorFastener> {
  const totals = new Map<string, ConnectorFastener>();
  for (const f of rows) {
    const key = JSON.stringify([f.into.toLowerCase(), f.type.toLowerCase()]);
    totals.set(key, { ...f, count: f.count + (totals.get(key)?.count ?? 0) });
  }
  return totals;
}

export function connectorChecks(p: ConnectorProduct, c: Pick<ConnectorConnection, "fasteners" | "service" | "anchorage" | "sg" | "restrictionsMet">, pt: ConnectionPoint): { readonly checks: readonly ConnectorCheck[]; readonly issues: readonly ConnectorIssue[] } {
  const issues: ConnectorIssue[] = [];
  const add = (code: string, severity: ConnectorIssue["severity"], message: string, overload?: ConnectorIssue["overload"]) => issues.push({ code, severity, message, ...(overload ? { overload } : {}) });
  const usable = p.use.filter((u) => USE[u].on.includes(pt.kind) && !(u === "joist_hanger" && !pt.hung) && !(u === "roof_to_wall" && pt.hung));
  if (!usable.length) {
    const seat = p.use.includes("joist_hanger") && pt.kind === "member_end" && !pt.hung;
    add("wrong-application", "error", seat ? "is a joist hanger on a member that sits on its support, not one hung from it" : `is a ${p.use.join(" or ").replace(/_/g, " ")}, and this is ${WORDS[pt.kind]}${pt.hung ? " that hangs" : ""}`);
  }

  // Fasteners: a rating holds only with the fasteners its source tests.
  if (!p.fasteners.length) add("fasteners-missing", "error", "states no fasteners: its capacity can't be relied on without them");
  if (c.fasteners) {
    const got = fastenerTotals(c.fasteners);
    for (const [key, f] of fastenerTotals(p.fasteners)) {
      const n = got.get(key)?.count ?? 0;
      if (n < f.count) add("fasteners-incompatible", "error", `needs ${f.count} ${f.type} into the ${f.into}, and ${n ? `${n} are` : "none is"} specified`);
    }
  }

  // Sizes and installation limits, as the source states them.
  const within = (v: number | null, r: readonly [number, number] | undefined, what: string) => {
    if (!r) return;
    if (v === null) add("size-unread", "warning", `takes ${what} of ${r[0]} to ${r[1]} in, and the model doesn't give it`);
    else if (v < r[0] - 0.05 || v > r[1] + 0.05) add("size-incompatible", "error", `takes ${what} of ${r[0]} to ${r[1]} in, and it is ${Math.round(v * 100) / 100} in`);
  };
  within(pt.widthIn, p.fits?.width, "a carried member width");
  within(pt.depthIn, p.fits?.depth, "a carried member depth");
  within(pt.to.widthIn, p.fits?.onto, "a supporting member thickness");
  const limit = (v: number | null, max: number | undefined, what: string) => {
    if (v === null) { if (max !== undefined) add("angle-unread", "warning", `is limited to a ${what} of ${max} degrees, and the model doesn't give it`); return; }
    if (max !== undefined && v > max + 0.5) add("installation", "error", `allows a ${what} of at most ${max} degrees, and it is ${Math.round(v * 10) / 10}`);
    else if (max === undefined && v > 0.5) add("installation-unstated", "warning", `meets a ${what} of ${Math.round(v * 10) / 10} degrees, and its source's limit is not stated`);
  };
  if (pt.kind === "member_end") { limit(pt.skewDeg, p.limits?.skewDeg, "skew"); limit(pt.slopeDeg, p.limits?.slopeDeg, "slope"); }
  if (p.limits?.service) {
    if (p.limits.service.length === 0) add("installation", "error", "lists no permitted service conditions. Check the source before selecting this connector");
    else if (!c.service) add("service-unstated", "warning", `is limited to ${p.limits.service.join(", ")} service, and the connection's is not stated`);
    else if (!p.limits.service.some((s) => s.toLowerCase() === c.service?.toLowerCase())) add("installation", "error", `is limited to ${p.limits.service.join(", ")} service, not ${c.service}`);
  }

  if (p.restrictions?.length && !c.restrictionsMet) add("restriction-open", "warning", `holds only where its source's conditions are met, and the connection doesn't say they are: ${p.restrictions.join("; ")}`);

  // Demand against capacity, direction by direction.
  // A roof tie on a rafter that sits on its support: the downward load goes into the support, not the tie.
  const seated = !pt.hung && usable.length > 0 && usable.every((u) => u === "roof_to_wall") && !p.capacities.some((k) => k.direction === "down");
  if (seated && pt.demands.some((d) => d.direction === "down")) add("bears-on-seat", "info", "holds against uplift only: the downward load bears on the support, and the wood's bearing there is not checked here");
  const all = simultaneousLoads(seated ? pt.demands.filter((d) => d.direction !== "down") : pt.demands);
  let checks = all.map((d) => capacityFor(p, d, c.sg?.value ?? null));
  // Dead load alone rarely governs (NDS 2.3.2: only where D/0.9 is the greatest). Where it can't, its missing 0.9 value is not asked for.
  const governs = (d: ConnectorDemand) => all.every((o) => o === d || o.direction !== d.direction || o.basis !== d.basis || o.duration === null || d.lb / (d.duration ?? 1) >= o.lb / o.duration - 1e-9);
  checks = checks.filter((k) => !(k.status === "not_stated" && k.demand.name === "D" && k.demand.basis === "asd" && k.demand.duration === 0.9 && all.length > 1 && !governs(k.demand)));
  const lifted = all.some((d) => d.direction === "up");
  if (pt.heldDown && !lifted) add("held-down", "info", "is not lifted by any stated case: the dead load allowed against it holds it down");
  if (seated && pt.demands.length && !all.length && !pt.heldDown) add("demand-missing", "warning", "has no up demand: state it with its source, since it is what this connector is for");
  if (pt.noDemand && !all.length && !pt.heldDown) add("demand-missing", "warning", `has no demand to check: ${pt.noDemand}`);
  for (const dir of new Set(usable.flatMap((u) => USE[u].needs))) {
    if (all.length && !all.some((d) => d.direction === dir) && !(dir === "up" && pt.heldDown)) add("demand-missing", "warning", `has no ${dir} demand: state it with its source, since it is what this connector is for`);
  }
  for (const k of checks) {
    if (k.status === "over") add("over-capacity", "error", `${k.demand.name}: ${Math.round(k.demand.lb)} lb ${k.demand.direction} is over its ${k.how}`, "product");
    else if (k.status !== "ok") add(k.status === "refused" ? "basis-mismatch" : loadFactorOf(k.demand.basis, k.demand) === null ? "demand-duration" : "capacity-missing", "error", `${k.demand.name}: ${Math.round(k.demand.lb)} lb ${k.demand.direction} is not checked, since ${k.how}`);
  }
  // Two directions at once.
  for (const name of new Set(all.map((d) => d.combination))) {
    const now = checks.filter((k) => k.demand.combination === name && k.ratio !== null);
    if (new Set(now.map((k) => k.demand.direction)).size < 2) continue;
    if (!p.interaction) { add("interaction-missing", "error", `${name} loads it in ${now.map((k) => k.demand.direction).join(" and ")} at once, and its source's interaction rule is not stated`); continue; }
    const sum = now.reduce((t, k) => t + (k.ratio ?? 0), 0);
    if (sum > 1 + 1e-9) add("over-capacity", "error", `${name}: ${now.map((k) => `${k.demand.direction} ${(k.ratio ?? 0).toFixed(2)}`).join(" + ")} = ${sum.toFixed(2)} is over 1 (${p.interaction.source})`, "interaction");
  }

  // The concrete is another check, by another standard.
  if (pt.to.kind === "foundation") {
    const need = (dir: "up" | "along") => all.filter((d) => d.direction === dir || (dir === "along" && d.direction === "across"));
    for (const dir of ["up", "along"] as const) {
      const ds = need(dir);
      if (!ds.length) continue;
      const cap = c.anchorage?.[dir];
      if (cap === undefined) { add("anchorage-unverified", "warning", `${dir === "up" ? "tension" : "shear"} goes into ${pt.to.id}: the connector's rating is not the anchor's. State the anchorage's own capacity and its source (steel, breakout, pullout, edge distance)`); continue; }
      for (const d of ds) {
        if (d.basis !== c.anchorage?.basis) add("basis-mismatch", "error", `the anchorage is stated in ${c.anchorage?.basis.toUpperCase()} and ${d.name} is ${d.basis.toUpperCase()}`);
        else if (d.lb > cap * (1 + 1e-9)) add("over-capacity", "error", `${d.name}: ${Math.round(d.lb)} lb ${d.direction} is over the anchorage's stated ${cap} lb (${c.anchorage.source})`, "anchorage");
      }
    }
  }
  return { checks, issues };
}

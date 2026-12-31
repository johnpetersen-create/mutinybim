// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { connectorSetOf, connectorSets } from "../connectors/connectors-from-model";
import type { UpliftJoint } from "./roof-uplift-from-model";
import { upliftChecksOf, type CheckStatus, type UpliftChecksRead } from "./uplift-checks";

/**
 * The uplift from the roof to the ground, link by link: the load, the member
 * that carries it, the joint, the wall, the hold-down, the footing. Each link
 * says the case that governs it, what pulls and what is there to hold it, at
 * which level and by whose word, taken from the checks and the connector sets
 * that already exist. A link nobody has checked is unresolved, never passed
 * over: with no capacity, one at the other level, a product chosen for other
 * loads, or a wind that is not paired.
 */

type Elements = Readonly<Record<string, BimElement>>;
const LB_N = 4.4482216152605, LEAST_N = 2.2;

export interface PathLink {
  readonly step: "load" | "member" | "seat" | "joint" | "wall" | "hold_down" | "footing";
  readonly what: string;
  readonly on: string;
  readonly case: string;
  /** N, except a member's, which is the share of what it can take. Null where there is no one number. */
  readonly demand: number | null;
  readonly capacity: number | null;
  readonly ratio: number | null;
  readonly status: CheckStatus | "stated";
  /** The level its demand and capacity are both at; null where nothing is compared. */
  readonly basis: "asd" | "strength" | null;
  /** Where the capacity comes from, or how it was worked out. */
  readonly by: string;
}
export interface UpliftLoadPath { readonly links: readonly PathLink[]; readonly unresolved: readonly string[]; /** Every link is checked and holds, and nothing is left open. */ readonly complete: boolean; /** What the checks take for granted. */ readonly notes: readonly string[]; readonly dependsOn: readonly string[]; readonly checks: UpliftChecksRead }

const JOINT: Readonly<Record<UpliftJoint["kind"], string>> = { member_end: "member to its support", truss: "truss to its support", wall_top: "plate to studs", wall_base: "studs to what is below", post_top: "beam to post", post_base: "post to what is below" };
const ORDER: readonly UpliftJoint["kind"][] = ["member_end", "truss", "wall_top", "wall_base", "post_top", "post_base"];

const RANK: Readonly<Record<CheckStatus, number>> = { ok: 0, unresolved: 1, over: 2 };
/** What makes every connection of a set unsure, and what the uplift path itself hands to a check that is not here. */
const SET_WIDE = new Set(["unreadable", "scope-lost", "uplift-incomplete", "uplift-other-path", "no-duration", "no-loading-standard"]);
const LOOSE = new Set(["ridge-tie", "uplift-handed-off", "path-incomplete"]);

const cache = new WeakMap<Elements, Map<string, UpliftLoadPath | null>>();
export function upliftLoadPathOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): UpliftLoadPath | null {
  const by = cache.get(elements) ?? new Map<string, UpliftLoadPath | null>(), key = `${el.id}|${units}`;
  cache.set(elements, by);
  if (!by.has(key)) by.set(key, readPath(elements, el, units));
  return by.get(key) ?? null;
}

function readPath(elements: Elements, el: BimElement, units: UnitSystem): UpliftLoadPath | null {
  const checks = upliftChecksOf(elements, el, units);
  if (!checks) return null;
  const read = checks.uplift, links: PathLink[] = [], unresolved: string[] = [], level = read.settings?.basis ?? null;
  for (const p of read.pressures) links.push({ step: "load", what: `${p.psf.toFixed(1)} psf up, ${p.how ? "worked out" : "stated"}, ${p.method === null ? "method not stated" : p.method === "components" ? "components and cladding" : `main system, ${p.method}`}${p.direction ? `, ${p.direction}` : ""}`, on: p.members ? `${p.framing}: ${p.members.join(", ")}` : p.framing, case: p.case, demand: null, capacity: null, ratio: null, status: "stated", basis: "strength", by: p.how ? `${p.how}; ${p.source}` : p.source });
  if (read.trusses.length) links.push({ step: "load", what: `${read.trusses.length} trusses, their supplier's uplift`, on: read.settings?.trusses?.framing.join(", ") ?? "", case: "every case", demand: null, capacity: null, ratio: null, status: "stated", basis: read.settings?.trusses?.basis ?? null, by: read.settings?.trusses?.source ?? "" });
  for (const m of checks.members) {
    const worst = m.items.filter((i) => i.ratio !== null).sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0];
    if (!m.items.length && m.turned) unresolved.push(`Member check ${m.id}: nothing could be checked.`);
    links.push({ step: "member", what: worst ? worst.label.toLowerCase() : "bent or pulled up", on: worst?.on ?? m.on, case: worst?.case ?? "", demand: null, capacity: null, ratio: worst?.ratio ?? null, status: m.status, basis: worst ? level : null, by: worst?.basis ?? "" });
    for (const i of m.items) if (i.why) unresolved.push(`Member check ${m.id}: ${i.why}.`);
  }
  for (const b of checks.seats) {
    const i = b.items[0];
    if (!i) continue;
    links.push({ step: "seat", what: i.label.toLowerCase(), on: i.on, case: i.case, demand: null, capacity: null, ratio: i.ratio, status: b.status, basis: i.ratio === null ? null : level, by: i.basis });
    if (i.why) unresolved.push(`Seat ${b.id}: ${i.why}.`);
  }

  // The connectors of every set that reads this one, at each joint it lifts.
  const held = new Map<string, { readonly ratio: number; readonly capacity: number; readonly status: CheckStatus; readonly by: string; readonly why: string | null }>(), deps = new Set<string>(checks.dependsOn);
  for (const set of connectorSets(elements)) {
    const c = connectorSetOf(elements, set, units);
    if (c?.settings.scope.roofUplift !== read.id) continue;
    deps.add(set.id);
    const lost = c.findings.find((f) => SET_WIDE.has(f.code)), bad = lost ? lost.message : null;
    for (const x of c.connections) for (const p of x.points) {
      const mine = x.checks.filter((k) => k.point === p.id && k.demand.direction === "up");
      const worst = mine.reduce<(typeof mine)[number] | null>((a, b) => (!a || (b.ratio ?? Infinity) > (a.ratio ?? Infinity) ? b : a), null), other = mine.find((k) => (k.demand.basis === "asd") !== (level === "asd"));
      if (!worst) continue;
      const open = x.openByPoint[p.id]?.join("; ");
      const why = bad ?? (other ? `a demand on it is ${other.demand.basis.toUpperCase()}, not this set's level` : x.choice === "stale" ? "its product was chosen for other loads, members or values: check it and choose again" : worst.ratio === null ? worst.how : open ?? (x.status === "incomplete" ? "its connector set says it is not complete" : null));
      const now = { ratio: worst.ratio ?? NaN, capacity: worst.ratio ? (worst.demand.lb * LB_N) / worst.ratio : NaN, status: (worst.ratio ?? 0) > 1 + 1e-9 ? "over" as const : why ? "unresolved" as const : "ok" as const, by: `${x.product ? `${x.product.model}, ${x.product.source}` : x.productId ?? "nothing chosen"} (${x.id})`, why }, had = held.get(p.id);
      // Two connections at one joint: neither is known to share the load, so the worse of them stands.
      if (!had || RANK[now.status] > RANK[had.status] || (now.status === had.status && now.ratio > had.ratio)) held.set(p.id, now);
    }
  }
  // Stud lines the panels carry, in place of a connector at each.
  const panels = new Set(checks.walls.flatMap((w) => w.holds.map((e) => `${w.id}|wall_${e}`)));
  const groups = new Map<string, UpliftJoint[]>();
  for (const j of read.joints) if (j.worst.net > LEAST_N) { const k = `${j.kind}|${j.kind === "truss" ? "" : j.in}|${j.jamb}`; (groups.get(k) ?? groups.set(k, []).get(k) as UpliftJoint[]).push(j); }
  const pointOf = (j: UpliftJoint) => (j.kind === "member_end" || j.kind === "post_top" || j.kind === "post_base" ? j.id : `${read.id}/${j.id}`);
  for (const l of [...groups.values()].sort((a, b) => ORDER.indexOf((a[0] as UpliftJoint).kind) - ORDER.indexOf((b[0] as UpliftJoint).kind))) {
    const first = l[0];
    if (!first || (!first.jamb && panels.has(`${first.in}|${first.kind}`))) continue;
    const bare = l.filter((j) => !held.has(pointOf(j))), rank = (j: UpliftJoint) => held.get(pointOf(j))?.ratio ?? 0;
    const j = bare.length ? bare.reduce((a, b) => (b.worst.net > a.worst.net ? b : a)) : l.reduce((a, b) => (rank(b) > rank(a) ? b : a));
    const h = bare.length ? undefined : held.get(pointOf(j)), all = l.flatMap((x) => { const s = held.get(pointOf(x))?.status; return s ? [s] : []; });
    const status: CheckStatus = all.includes("over") ? "over" : bare.length || all.includes("unresolved") ? "unresolved" : "ok";
    links.push({ step: "joint", what: `${JOINT[j.kind]}${j.jamb ? ", at jambs" : ""}`, on: j.label, case: j.worst.case, demand: j.worst.net, capacity: h && Number.isFinite(h.capacity) ? h.capacity : null, ratio: h && Number.isFinite(h.ratio) ? h.ratio : null, status, basis: h && Number.isFinite(h.ratio) ? level : null, by: h?.by ?? `${bare.length} of ${l.length} with no connector` });
    if (bare.length) unresolved.push(`${bare.length} of ${l.length} joints, ${JOINT[j.kind]}${j.jamb ? " at jambs" : ""} (${first.kind === "truss" ? "trusses" : first.in}): no connector is on them.`);
    else if (status === "unresolved") unresolved.push(`${JOINT[j.kind]} (${first.kind === "truss" ? "trusses" : first.in}): its connector can't be relied on: ${l.map((x) => held.get(pointOf(x))?.why).find((x) => x) ?? "it can't be compared"}.`);
  }
  for (const w of checks.walls) for (const i of w.items) {
    const lb = i.unit === "lb";
    links.push({ step: "wall", what: i.label.toLowerCase(), on: i.on, case: i.case, demand: lb ? i.demand * LB_N : null, capacity: lb && i.capacity ? i.capacity * LB_N : null, ratio: i.ratio, status: i.status, basis: i.ratio === null ? null : level, by: i.basis });
    if (i.why) unresolved.push(`${w.label}: ${i.label.toLowerCase()}: ${i.why}.`);
  }
  // The shear walls' own checks, but not their hold-downs: those are below, with the uplift.
  const shear = new Map<string, NonNullable<typeof checks.lateral>["capacity"][number][]>();
  for (const k of checks.lateral?.capacity ?? []) if (k.what !== "hold_down") (shear.get(k.what) ?? shear.set(k.what, []).get(k.what) as NonNullable<typeof checks.lateral>["capacity"][number][]).push(k);
  for (const [what, l] of shear) {
    const name = `shear walls: ${what.replace(/_/g, " ")}`, open = l.find((k) => k.status === "not_stated" || k.status === "refused"), w = l.reduce((a, b) => ((b.ratio ?? 0) > (a.ratio ?? 0) ? b : a)), at = l.some((k) => k.status === "over") ? "over" as const : open ? "unresolved" as const : "ok" as const, k = at === "unresolved" && open ? open : w;
    links.push({ step: "wall", what: name, on: k.subject, case: k.kind, demand: null, capacity: null, ratio: k.ratio, status: at, basis: k.ratio === null ? null : checks.lateral?.settings.basis?.basis ?? null, by: k.source ?? k.how ?? `lateral system ${checks.lateral?.id}` });
    if (open) unresolved.push(`${name} at ${open.subject}: ${open.how ?? "no value is stated"}.`);
  }
  // Each wall's worst chord stands for the rest: one that is not resolved first, then the nearest to its limit.
  const byWall = new Map<string, { readonly link: PathLink; readonly weight: number }[]>();
  for (const c of checks.chords) {
    if (c.worst.net <= LEAST_N) continue;
    const h = held.get(`${checks.lateral?.id}/${c.chord}`), n = h && Number.isFinite(h.capacity) ? h.capacity : c.holdDown?.n ?? null;
    // A strength typed on the wall type is the hold-down's own: its anchor in the concrete is another link.
    const loose = !h && c.holdDown !== null && c.to.kind === "foundation";
    const status: CheckStatus = h ? h.status : loose && c.status === "ok" ? "unresolved" : c.status, ratio = n ? c.worst.net / n : null, l = byWall.get(c.wallId) ?? [];
    byWall.set(c.wallId, l);
    l.push({ weight: status === "over" ? 1e6 + (ratio ?? 0) : status === "unresolved" ? 1e3 : ratio ?? 0, link: { step: "hold_down", what: `hold-down, ${c.worst.kind === "wind" ? "wind" : "earthquake"}`, on: c.chord, case: c.worst.name, demand: c.worst.net, capacity: n, ratio, status, basis: ratio === null ? null : level, by: h?.by ?? c.holdDown?.source ?? "no hold-down is stated at this level" } });
    if (status === "unresolved") unresolved.push(`Hold-down at ${c.chord}: ${h?.why ?? (loose ? "its anchor in the foundation has no stated strength: put it in a connector set, with the anchorage" : "nothing is stated or chosen for it at this level")}.`);
  }
  for (const l of byWall.values()) { const w = l.reduce((x, y) => (y.weight > x.weight ? y : x)); links.push({ ...w.link, on: l.length > 1 ? `${w.link.on}, worst of ${l.length}` : w.link.on }); }
  for (const f of checks.footings) {
    const w = f.items.filter((i) => i.ratio !== null).sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0], lb = w?.unit === "lb";
    links.push({ step: "footing", what: w ? w.label.toLowerCase() : "held down", on: f.label, case: w?.case ?? "", demand: lb ? w.demand * LB_N : null, capacity: lb && w.capacity ? w.capacity * LB_N : null, ratio: w?.ratio ?? null, status: f.status, basis: w ? level : null, by: w?.basis ?? "no weight or soil values are stated" });
    for (const i of f.items) if (i.why) unresolved.push(`${f.label}: ${i.label.toLowerCase()}: ${i.why}.`);
  }
  unresolved.push(...checks.open, ...read.findings.filter((f) => LOOSE.has(f.code)).map((f) => f.message));
  if (!checks.lateral && !read.settings?.lateral) links.push({ step: "hold_down", what: "shear walls' overturning", on: read.id, case: "", demand: null, capacity: null, ratio: null, status: "unresolved", basis: null, by: "no lateral system is paired" });
  const errors = [...read.findings, ...checks.findings].some((x) => x.severity === "error");
  if (errors) unresolved.unshift("The path itself has errors: see its findings.");
  return { links, unresolved: [...new Set(unresolved)], complete: !unresolved.length && links.every((l) => l.status === "ok" || l.status === "stated"), notes: checks.notes, dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort(), checks };
}

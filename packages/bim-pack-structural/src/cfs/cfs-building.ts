// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { TRANSFER_SUPPORT_KINDS } from "../gravity-transfer/transfer-checks";
import { gravityTransferOf, type GravityTransferRead } from "../gravity-transfer/transfer-from-model";
import { steelOnPath } from "../gravity-transfer/steel-on-path";
import { TRANSFER_CASES, type CaseForces, type TransferCase } from "../gravity-transfer/transfer-engine";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { inputDigest } from "../json-parts";
import { combine, loadCombinations, type LoadCase } from "../wood-member/load-combinations";
import { cfsDeckValues, type CfsDeckDesign } from "./cfs-deck-settings";
import { cfsDeckKind } from "./cfs-deck-settings";
import { changeValues, framingChanges, judge, layChoices, pounds, readNow, ready, tried, type CfsFramingCandidate, type CfsFramingPreview, type CfsGoverning, type CfsStanding, type FramingRead, type Ready } from "./cfs-optimize";
import { asItStands, cfsFramingSettings, cfsStated, choiceKey, choiceName, designOfSet, lower, type CfsChange, type CfsFramingKind, type CfsKeptSearch, type CfsMade } from "./cfs-search";
import { buildingSearchSchema as searchSchema, type CfsBuildingRead, type CfsBuildingSearch } from "./cfs-building-search";
import { designationKey } from "./cfs-section";
import type { CaseLb } from "./cfs-takedown";
import { cfsWallFramingIndex, cfsWallValues, readCfsWallSettings } from "./cfs-wall-settings";

/**
 * The lightest steel framing of several sets on one gravity path, chosen
 * together. A roof, a floor and the walls under them are laid out and checked
 * by the engines that do each of them alone. What is added here is the order,
 * and that a wall is checked under what is chosen over it: other joists put
 * their loads in other places, and other studs over it stand in other places.
 *
 * The sets are taken from the top down. A choice is only gone on with while
 * every set so far passes under it, always from the lightest total so far, so
 * the first that reaches the bottom is the lightest of what was listed. Two
 * ways of framing what is above that load everything below alike are one to
 * what is below, and only the lighter goes on.
 *
 * Every steel set that carries a searched one is weighed and checked too,
 * whether or not it is searched. Nothing here changes a model, moves a wall
 * or an opening, or takes a wall to bear that isn't stated to.
 */

type Elements = Readonly<Record<string, BimElement>>;
type Refused = { readonly refused: string };
const LBF = 4.4482216152605;
const CASE: Readonly<Record<TransferCase, LoadCase>> = { dead: "D", floor_live: "L", roof_live: "Lr", snow: "S", wind_down: "W", wind_up: "Wu" };

type Read = CfsBuildingRead;

export interface CfsBuildingChoice {
  readonly set: string;
  readonly kind: CfsFramingKind;
  readonly host: string;
  /** False for a set that is only affected: it stays as it is, and is weighed and checked under the rest. */
  readonly searched: boolean;
  readonly change: CfsChange;
  readonly label: string;
  readonly standing: CfsStanding;
  readonly reasons: readonly string[];
  readonly weightLb: number | null;
  readonly members: number;
  readonly governs: CfsGoverning | null;
  readonly sections: readonly string[];
  /** Walls: the common studs' section, and how many of the uprights are common studs, or something else. */
  readonly studs: { readonly section: string; readonly common: number; readonly kings: number; readonly jacks: number; readonly ends: number; readonly others: readonly string[] } | null;
  readonly carried: readonly string[];
}
export interface CfsBuildingConfiguration {
  readonly id: string;
  readonly name: string;
  readonly standing: CfsStanding;
  /** Every set in it. Null where one's isn't known. */
  readonly weightLb: number | null;
  readonly sets: readonly CfsBuildingChoice[];
  /** What stops it, or nothing. */
  readonly why: string;
  readonly studSizes: number;
}
export interface CfsGroupResult {
  readonly name: string;
  readonly sets: readonly string[];
  readonly same: readonly string[];
  /** Each value every wall of the group could have, with the lightest building that has it, or what stops it. */
  readonly options: readonly { readonly value: string; readonly weightLb: number | null; readonly configuration: string | null; readonly why: string }[];
}
export interface CfsReaction { readonly id: string; readonly label: string; readonly kind: "foundation" | "handoff" | "wall" | "post" | "member"; readonly beforeLb: CaseLb; readonly afterLb: CaseLb; readonly outstanding: string }
export interface CfsBuildingComparison {
  readonly path: string;
  /** The path, every set's loads, geometry and settings, and the search. */
  readonly basis: string;
  /** From the top down. */
  readonly order: readonly string[];
  readonly current: CfsBuildingConfiguration;
  readonly recommended: string | null;
  readonly outcome: "change" | "keep" | "none";
  readonly why: string;
  /** What was worked out whole and compared: the recommended first where there is one. */
  readonly configurations: readonly CfsBuildingConfiguration[];
  readonly groups: readonly CfsGroupResult[];
  /** What agreeing on sizes costs over the lightest without it. Null where either isn't known. */
  readonly groupsAddLb: number | null;
  /** What the evaluated steel puts on whatever isn't it. */
  readonly reactions: readonly CfsReaction[];
  readonly searched: {
    readonly possible: number; readonly generated: number; readonly same: number; readonly evaluated: number; readonly feasible: number; readonly failed: number; readonly incomplete: number; readonly unsupported: number; readonly unchecked: number; readonly looked: number;
    readonly exhaustive: boolean; readonly said: string;
  };
  /** Of the path itself: loads that reach nothing, and errors. */
  readonly open: readonly string[];
  /** What this takes as given and doesn't work out. Never empty. */
  readonly notWorkedOut: readonly string[];
}

/** One way to frame one set. */
interface Option { readonly c: CfsFramingCandidate; readonly made: CfsMade | null; readonly weight: number }
interface Set_ {
  readonly id: string; readonly el: BimElement; readonly kind: CfsFramingKind; readonly host: string; readonly got: Ready; readonly searched: boolean; readonly now: FramingRead;
  readonly options: readonly Option[];
  /** Its loads come from the path, so what is chosen over it matters. */
  readonly linked: boolean;
  /** Sets over it that it takes load from, by position. */
  readonly over: readonly number[];
  readonly under: boolean;
  /** What stands open for it whatever is chosen. */
  readonly open: readonly string[];
}

const lbs = (f: CaseForces): CaseLb => Object.fromEntries(TRANSFER_CASES.filter((c) => Math.abs(f[c]) > 0.5 * LBF).map((c) => [CASE[c], Math.round((f[c] / LBF) * 10) / 10]));
const swap = (elements: Elements, changed: readonly BimElement[]): Elements => ({ ...elements, ...Object.fromEntries(changed.map((e) => [e.id, e])) });
const plain = (v: CfsChange[string] | undefined): string => (v === undefined ? "none" : typeof v === "object" ? designationKey(v.designation) : typeof v === "string" ? designationKey(v) : choiceKey(v));

/** The set with an option's settings on it, as applying it would leave it. */
function withOption(el: BimElement, made: CfsMade): BimElement | Refused {
  const encoded = made.input.kind === "wall" ? cfsWallValues(made.input.wall) : cfsDeckValues(made.input.deck);
  if ("refused" in encoded) return encoded;
  if (el.kind !== "component") return { refused: `${el.id} is not a framing set.` };
  const values = Object.fromEntries(Object.entries({ ...el.values, ...encoded.values }).filter((e): e is [string, NonNullable<(typeof e)[1]>] => e[1] !== null));
  return { ...el, values };
}

/** Which steel sets the path passes, and which of them carries which. */
function linksOf(elements: Elements, read: GravityTransferRead): { readonly sets: ReadonlyMap<string, BimElement>; readonly over: ReadonlyMap<string, ReadonlySet<string>>; readonly setOf: (node: string) => string | undefined } {
  const walls = cfsWallFramingIndex(elements);
  const sets = new Map<string, BimElement>();
  const by = new Map<string, string>();
  for (const n of read.nodes) if (cfsDeckKind(elements[n.setId])) by.set(n.id, n.setId);
  for (const f of read.framing) { const el = elements[f.id]; if (el && cfsDeckKind(el)) sets.set(f.id, el); }
  for (const w of read.result.walls) { const set = walls.get(w.id)?.setIds[0]; const el = set ? elements[set] : undefined; if (set && el) { sets.set(set, el); by.set(w.id, set); } }
  const over = new Map<string, Set<string>>();
  const link = (from: string | undefined, to: string | undefined) => { if (from && to && from !== to) (over.get(to) ?? over.set(to, new Set()).get(to))?.add(from); };
  for (const e of read.edges) link(by.get(e.from), by.get(e.to));
  // Joists that may run the other way bear on the other walls named for them.
  for (const [deck, el] of sets) for (const s of steelOnPath(elements, el)?.supports ?? []) link(deck, by.get(s));
  return { sets, over, setOf: (node) => by.get(node) };
}

/** From the top down: each after all it takes load from. Among those that could be next, the one that carries the last is, so that a stack is finished before another is begun. */
function ordered(ids: readonly string[], over: ReadonlyMap<string, ReadonlySet<string>>): string[] | null {
  const left = new Set([...ids].sort());
  const out: string[] = [];
  while (left.size) {
    const free = [...left].filter((x) => ![...(over.get(x) ?? [])].some((o) => left.has(o)));
    const last = out[out.length - 1];
    const next = free.find((x) => last !== undefined && over.get(x)?.has(last)) ?? free[0];
    if (next === undefined) return null;
    out.push(next);
    left.delete(next);
  }
  return out;
}

/** What a floor's or roof's own checks leave out of what the path puts on it. */
function deckOpen(elements: Elements, read: GravityTransferRead, set: BimElement, now: FramingRead, d: CfsDeckDesign, kind: "floor" | "roof"): string[] {
  const out: string[] = [];
  const area = Object.fromEntries(read.loads.filter((l) => l.applies === kind).map((l) => [CASE[l.loadCase], l.loadCase === "wind_up" ? -l.psf : l.psf]));
  const edition = asce7Of(elements, read) ?? "2022";
  const combos = loadCombinations({ method: d.method, edition, present: Object.keys(area) as LoadCase[] });
  const most = combos.reduce((best, c) => { const v = combine(c.factors, area); return v > best.v ? { v, by: c.name } : best; }, { v: 0, by: "" });
  const stated = d.steadyPsf + d.patternPsf;
  if (most.v > stated * 1.005 + 0.05) out.push(`Its own checks are for ${stated} psf (${d.combination}), and the path's loads come to ${most.v.toFixed(1)} psf by ${most.by}. State the larger in its design`);
  const lift = combos.reduce((best, c) => { const v = -combine(c.factors, area); return v > best.v ? { v, by: c.name } : best; }, { v: 0, by: "" });
  if (lift.v > (d.uplift?.netPsf ?? 0) * 1.005 + 0.05) out.push(`Its own checks are for ${d.uplift?.netPsf ?? 0} psf of net uplift, and the path's come to ${lift.v.toFixed(1)} psf by ${lift.by}`);
  // A wall or post from over it stands on its joists: a load on one member that its area load doesn't have.
  const mine = new Set(read.nodes.filter((n) => n.setId === set.id).map((n) => n.id));
  const key = new Map(now.members.map((m) => [("id" in m ? String(m.id) : ""), m.key]));
  for (const s of read.result.spans) {
    if (!mine.has(s.id)) continue;
    const foreign = s.pointLoads.filter((p) => !mine.has(p.from));
    if (!foreign.length) continue;
    const sum = foreign.reduce((v, p) => ({ ...v, ...Object.fromEntries(TRANSFER_CASES.map((c) => [CASE[c], (v[CASE[c]] ?? 0) + p.load[c] / LBF])) }), {} as Partial<Record<LoadCase, number>>);
    const need = Math.max(0, ...loadCombinations({ method: d.method, edition, present: (Object.keys(sum) as LoadCase[]).filter((c) => sum[c]) }).map((c) => combine(c.factors, sum)));
    const own = d.members[key.get(s.id) ?? ""]?.points.reduce((v, p) => v + p.loadLb, 0) ?? 0;
    if (need > own * 1.005 + 1) { out.push(`${s.label} carries ${pounds(need)} from ${[...new Set(foreign.map((p) => p.from))].slice(0, 3).join(", ")} over it, and its own checks have ${pounds(own)} there. State it for that member in design.members`); if (out.length > 4) break; }
  }
  return out;
}
/** The edition the steel walls on this path combine loads by. */
function asce7Of(elements: Elements, read: GravityTransferRead): "2016" | "2022" | null {
  const walls = cfsWallFramingIndex(elements);
  for (const w of read.result.walls) { const el = elements[walls.get(w.id)?.setIds[0] ?? ""]; const t = el && readCfsWallSettings(el).settings.design?.takedown; if (t?.path === read.id) return t.asce7; }
  return null;
}

interface Problem { readonly read: GravityTransferRead; readonly q: Read; readonly sets: readonly Set_[]; readonly basis: string; readonly generated: number; readonly same: number; readonly ruledOut: readonly CfsFramingCandidate[]; readonly cut: boolean }

function problemOf(elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, units?: UnitSystem, optionsToo = true): Problem | Refused {
  if (!isGravityTransfer(path)) return { refused: `${path.id} is not a gravity transfer set. Sets are chosen together along a gravity path.` };
  const parsed = searchSchema.safeParse(input);
  if (!parsed.success) return { refused: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "the search"} ${i.message}`).join("; ") };
  // In one order, however it was listed.
  const q: Read = { ...parsed.data, sets: Object.fromEntries(Object.entries(parsed.data.sets).sort(([a], [b]) => (a < b ? -1 : 1))) };
  const asked = Object.keys(q.sets);
  if (!asked.length) return { refused: "The search names no set. Give sets a search each, by the id of its steel framing." };
  const read = gravityTransferOf(elements, path, units);
  if (!read) return { refused: `${path.id} can't be read.` };
  const links = linksOf(elements, read);
  const off = asked.find((x) => !links.sets.has(x));
  if (off) return { refused: `${off} is not steel framing on path ${path.id}. It has: ${[...links.sets.keys()].sort().join(", ") || "none"}.` };
  const lost = (q.groups ?? []).flatMap((g) => g.sets.map((s) => [g.name, s] as const)).find(([, s]) => !links.sets.has(s));
  if (lost) return { refused: `Group ${lost[0]} names ${lost[1]}, which is not steel framing on path ${path.id}.` };
  const order = ordered([...links.sets.keys()], links.over);
  if (!order) return { refused: `The steel framing on path ${path.id} carries itself in a circle.` };
  // Everything searched, whatever takes load from it on the way down, and whatever has to agree with it.
  const inside = new Set([...asked, ...(q.groups ?? []).flatMap((g) => g.sets)]);
  for (const x of order) if ([...(links.over.get(x) ?? [])].some((o) => inside.has(o))) inside.add(x);
  const taken = order.filter((x) => inside.has(x));
  const digests: unknown[] = [];
  for (const [x, el] of [...links.sets].sort(([a], [b]) => (a < b ? -1 : 1))) if (!inside.has(x)) digests.push([x, readNow(elements, el, units)?.digest]);

  const sets: Set_[] = [];
  const ruledOut: CfsFramingCandidate[] = [];
  let [generated, same, cut] = [0, 0, false];
  for (const x of taken) {
    const el = links.sets.get(x);
    if (!el) continue;
    const searched = asked.includes(x);
    const got = ready(elements, el, searched ? q.sets[x] ?? {} : {}, units);
    if ("refused" in got) return { refused: `${x}: ${got.refused}` };
    digests.push([x, got.basis, got.now.unresolved]);
    const { settings: s, now } = got;
    const design = designOfSet(s);
    const linked = s.kind === "wall" && s.wall.design?.takedown?.path === path.id;
    const open = s.kind === "wall"
      ? (linked ? [] : [`Its vertical loads are stated by hand and not taken from path ${path.id}, so nothing chosen over it reaches it. State design.takedown`])
      : deckOpen(elements, read, el, now, design as CfsDeckDesign, s.kind);
    let options: Option[] = [];
    if (searched && optionsToo) {
      const laid = layChoices(elements, el, got, got.search.most?.combinations ?? 500, units);
      if ("refused" in laid) return { refused: `${x}: ${laid.refused}` };
      generated += laid.made;
      same += laid.same;
      cut ||= laid.made < laid.possible;
      ruledOut.push(...laid.out);
      for (const w of laid.waiting) if (w.c.amounts.weightLb === null) ruledOut.push({ ...w.c, reasons: ["The weight of a section isn't known"] }); else options.push({ ...w, weight: w.c.amounts.weightLb });
    } else options = [asItIs(got, units)];
    sets.push({ id: x, el, kind: s.kind, host: got.host, got, searched, now, options, linked, over: [...(links.over.get(x) ?? [])].map((o) => taken.indexOf(o)).filter((i) => i >= 0).sort((a, b) => a - b), under: taken.some((y) => links.over.get(y)?.has(x)), open });
  }
  return { read, q, sets, generated, same, ruledOut, cut, basis: inputDigest([read.signatures, digests, q]) };
}
function asItIs({ settings: s, search: q, now }: Ready, units?: UnitSystem): Option {
  const c = judge(now, { unproven: [], carried: [], input: s }, asItStands(s, ["stud", "joist", "rafter", "spacingMm"]), q, s, units, true, true);
  return { c, made: null, weight: c.amounts.weightLb ?? 0 };
}

/** One choice for each set, by position, or -1 for the set as it is. */
type Picks = readonly number[];
interface Solved { readonly picks: Picks | null; readonly exhaustive: boolean; readonly stopped: string }

class Search {
  evaluated = 0;
  looked = 0;
  out = false;
  readonly tally: Record<CfsStanding, number> = { feasible: 0, failed: 0, incomplete: 0, unsupported: 0 };
  private readonly checks = new Map<string, { readonly c: CfsFramingCandidate; readonly read: FramingRead | null }>();
  private readonly seen = new Map<string, number>();
  private readonly shapes = new Map<string, number>();
  private readonly elementsOf = new Map<string, BimElement | Refused>();
  private readonly states = new Map<string, Elements>();
  private readonly used = new Set<string>();
  readonly limits: { readonly checked: number; readonly combinations: number };

  constructor(private readonly elements: Elements, readonly p: Problem, private readonly units: UnitSystem | undefined) { this.limits = p.q.most ?? { checked: 600, combinations: 20_000 }; }

  private set(i: number): Set_ { const s = this.p.sets[i]; if (!s) throw new Error(`No set ${i} in this search.`); return s; }
  option(i: number, k: number): Option { const s = this.set(i); const o = k < 0 ? undefined : s.options[k]; return o ?? asItIs(s.got, this.units); }

  /** The set with that option on it. */
  element(i: number, k: number): BimElement | Refused {
    const key = `${i}:${k}`;
    const had = this.elementsOf.get(key);
    if (had) return had;
    const { made } = this.option(i, k);
    const el = made ? withOption(this.set(i).el, made) : this.set(i).el;
    this.elementsOf.set(key, el);
    return el;
  }
  /** What the sets under it can tell apart: where its members stand and what they bear on. Never a digest, so two that differ are never taken as one. */
  private shape(i: number, k: number): number {
    const key = `${i}:${k}`;
    const had = this.shapes.get(key);
    if (had !== undefined) return had;
    const s = this.set(i);
    const el = this.element(i, k);
    let text = key;
    if (s.under && !("refused" in el)) {
      const deck = s.kind === "wall" ? null : steelOnPath(swap(this.elements, [el]), el, this.units);
      const { made } = this.option(i, k);
      const wall = s.kind !== "wall" ? null : made ? tried(this.elements, s.el, made.input, this.units, "layout") : s.now;
      text = deck ? JSON.stringify([i, deck.plies, deck.posts, deck.planes, deck.complete]) : wall && !("refused" in wall) ? JSON.stringify([i, wall.complete, wall.members]).replace(/"designation":"[^"]*",?/g, "") : key;
    } else text = `${i}`;
    const n = this.seen.get(text) ?? this.seen.size;
    this.seen.set(text, n);
    this.shapes.set(key, n);
    return n;
  }
  // The load path is fixed for the whole comparison. Cache only the set
  // indices. The choice on each set still comes from the current branch.
  private readonly ancestry = new Map<number, readonly number[]>();
  private above(i: number): readonly number[] {
    const cached = this.ancestry.get(i);
    if (cached) return cached;
    const all = new Set<number>();
    const walk = (j: number) => { for (const o of this.set(j).over) if (!all.has(o)) { all.add(o); walk(o); } };
    walk(i);
    const sorted = [...all].sort((a, b) => a - b);
    this.ancestry.set(i, sorted);
    return sorted;
  }

  /** One set's option under what is picked over it. Null when no more may be checked. */
  check(i: number, k: number, picks: Picks): { readonly c: CfsFramingCandidate; readonly read: FramingRead | null } | null {
    const s = this.set(i);
    const over = s.linked ? this.above(i).filter((o) => picks[o] !== undefined) : [];
    const state = over.map((o) => this.shape(o, picks[o] ?? -1)).join(",");
    const key = `${i}|${k}|${state}`;
    const had = this.checks.get(key);
    if (had) return had;
    if (this.evaluated >= this.limits.checked) { this.out = true; return null; }
    const { c, made } = this.option(i, k);
    const model = this.under(over, picks, state);
    this.used.add(`${i}|${k}`);
    this.evaluated += 1;
    let done: { c: CfsFramingCandidate; read: FramingRead | null };
    if ("refused" in model) done = { c: { ...c, standing: "unsupported", reasons: [String(model.refused)] }, read: null };
    else {
      const r = made ? tried(model, s.el, made.input, this.units) : readNow(model, s.el, this.units);
      const { settings, search } = s.got;
      done = !r || "refused" in r ? { c: { ...c, standing: "unsupported", reasons: [r && "refused" in r ? r.refused : `${s.id} can't be read`] }, read: null }
        : { c: judge(r, made ?? { unproven: [], carried: [], input: settings }, c.change, search, settings, this.units, true, !made), read: r };
      if (s.open.length && done.c.standing === "feasible") done = { ...done, c: { ...done.c, standing: "incomplete", reasons: s.open } };
      else if (s.open.length && done.c.standing === "incomplete") done = { ...done, c: { ...done.c, reasons: [...done.c.reasons, ...s.open] } };
    }
    this.tally[done.c.standing] += 1;
    this.checks.set(key, done);
    return done;
  }
  private under(over: readonly number[], picks: Picks, state: string): Elements | Refused {
    if (!over.length) return this.elements;
    const had = this.states.get(state);
    if (had) return had;
    const els: BimElement[] = [];
    for (const o of over) { const el = this.element(o, picks[o] ?? -1); if ("refused" in el) return { refused: String(el.refused) }; if (el !== this.set(o).el) els.push(el); }
    const made = els.length ? swap(this.elements, els) : this.elements;
    // Each holds a path of its own. A few are kept: a search goes down one stack at a time.
    if (this.states.size >= 24) { const [first] = this.states.keys(); if (first !== undefined) this.states.delete(first); }
    this.states.set(state, made);
    return made;
  }

  /** The lightest that passes, with some choices fixed. */
  solve(o: { readonly grouped: boolean; readonly fixed?: ReadonlyMap<number, number>; readonly values?: ReadonlyMap<string, string> }): Solved {
    const { sets, q } = this.p;
    const n = sets.length;
    const groups = o.grouped ? q.groups ?? [] : [];
    const member = groups.map((g) => sets.map((s) => g.sets.includes(s.id)));
    const value = (g: number, i: number, k: number) => { const s = this.set(i); const { change } = this.option(i, k).c; return (groups[g]?.same ?? []).map((key) => plain(change[key] ?? cfsStated(s.got.settings, key))).join(" + "); };
    const open = (i: number, k: number) => (o.fixed?.get(i) ?? k) === k && groups.every((g, x) => !member[x]?.[i] || !o.values?.has(g.name) || o.values.get(g.name) === value(x, i, k));
    const allowed = sets.map((s, i) => s.options.map((_, k) => k).filter((k) => open(i, k)));
    const none = allowed.findIndex((a) => !a.length);
    if (none >= 0) return { picks: null, exhaustive: true, stopped: `${this.set(none).host} has no choice that could be framed${o.values ? " with it" : ""}` };
    const least = allowed.map((a, i) => this.set(i).options[a[0] ?? 0]?.weight ?? 0);
    const rest = Array.from({ length: n + 1 }, () => 0);
    for (let i = n - 1; i >= 0; i--) rest[i] = (rest[i + 1] ?? 0) + (least[i] ?? 0);
    const agree = (i: number, k: number, picks: Picks) => groups.every((_, x) => !member[x]?.[i] || picks.every((had, j) => !member[x]?.[j] || value(x, j, had) === value(x, i, k)));
    // What is left can only tell apart where members stand over it, and what a group has settled on.
    // After the last downstream set has been chosen, its upstream shapes
    // no longer distinguish two otherwise equivalent branches.
    const lastUse = new Map<number, number>();
    sets.forEach((s, i) => {
      if (s.linked) for (const j of this.above(i)) lastUse.set(j, i);
    });
    const goesOn = (picks: Picks) => {
      const d = picks.length;
      const over = picks.flatMap((k, j) => ((lastUse.get(j) ?? -1) >= d ? [`${j}=${this.shape(j, k)}`] : []));
      const settled = groups.flatMap((_, x) => (member[x]?.some((is, i) => is && i >= d) ? [`${x}:${picks.map((k, j) => (member[x]?.[j] ? value(x, j, k) : "")).find((v) => v) ?? ""}`] : []));
      return `${d}|${over.join(",")}|${settled.join(",")}`;
    };
    let deepest = -1;
    let stopped = "";
    const note = (i: number, c: CfsFramingCandidate) => { if (i >= deepest) { deepest = i; stopped = `${this.set(i).host} with ${c.label}: ${c.reasons[0] ?? c.standing}`; } };
    /** Top down, each set's own lightest. An answer, if there is one, long before the best is known to be. */
    const first = (): Picks | null => {
      const picks: number[] = [];
      for (let i = 0; i < n; i++) {
        const k = allowed[i]?.find((x) => { if (!agree(i, x, picks)) return false; const r = this.check(i, x, picks); if (r && r.c.standing !== "feasible") note(i, r.c); return r?.c.standing === "feasible"; });
        if (k === undefined) return null;
        picks.push(k);
      }
      return picks;
    };
    const total = (picks: Picks) => picks.reduce((sum, k, i) => sum + this.option(i, k).weight, 0);
    let best = first();
    let most = best ? total(best) : Infinity;
    const heap = new Heap();
    const push = (parent: Picks, at: number, cost: number) => {
      const i = parent.length;
      const list = allowed[i] ?? [];
      for (let x = at; x < list.length; x++) {
        const k = list[x] ?? 0;
        if (!agree(i, k, parent)) continue;
        const now = cost + this.option(i, k).weight;
        if (now + (rest[i + 1] ?? 0) < most - 0.005) heap.push({ f: now + (rest[i + 1] ?? 0), cost: now, parent, base: cost, at: x, k });
        return;
      }
    };
    const closed = new Set<string>();
    push([], 0, 0);
    for (let next = heap.pop(); next; next = heap.pop()) {
      if (next.f >= most - 0.005) break;
      if (this.looked >= this.limits.combinations) { this.out = true; return { picks: best, exhaustive: false, stopped }; }
      this.looked += 1;
      push(next.parent, next.at + 1, next.base);
      const i = next.parent.length;
      const r = this.check(i, next.k, next.parent);
      if (!r) return { picks: best, exhaustive: false, stopped };
      if (r.c.standing !== "feasible") { note(i, r.c); continue; }
      const picks = [...next.parent, next.k];
      const key = goesOn(picks);
      if (closed.has(key)) continue;
      closed.add(key);
      if (picks.length === n) { best = picks; most = next.cost; break; }
      push(picks, 0, next.cost);
    }
    return { picks: best, exhaustive: true, stopped: best ? "" : stopped };
  }
  /** Combinations never checked: heavier than what was found, or past a limit. */
  unchecked(): number { return this.p.sets.reduce((n, s, i) => n + s.options.filter((_, k) => !this.used.has(`${i}|${k}`)).length, 0); }

  /** A whole configuration, every set judged under the rest. */
  configuration(name: string, picks: Picks): CfsBuildingConfiguration | null {
    const sets: CfsBuildingChoice[] = [];
    for (const [i, k] of picks.entries()) {
      const r = this.check(i, k, picks);
      if (!r) return null;
      sets.push(this.choice(i, r));
    }
    const rank: Readonly<Record<CfsStanding, number>> = { feasible: 0, incomplete: 1, failed: 2, unsupported: 3 };
    const standing = sets.reduce<CfsStanding>((w, s) => (rank[s.standing] > rank[w] ? s.standing : w), "feasible");
    return {
      id: `b${inputDigest(picks.map((k, i) => [this.set(i).id, k < 0 ? "current" : this.option(i, k).c.id]))}`, name, standing, sets, weightLb: sets.some((s) => s.weightLb === null) ? null : sets.reduce((sum, s) => sum + (s.weightLb ?? 0), 0),
      why: sets.filter((s) => s.standing !== "feasible").map((s) => `${s.host}: ${s.reasons[0] ?? s.standing}`).slice(0, 4).join(" | "), studSizes: new Set(sets.flatMap((s) => (s.studs ? [s.studs.section] : []))).size,
    };
  }
  private choice(i: number, r: { readonly c: CfsFramingCandidate; readonly read: FramingRead | null }): CfsBuildingChoice {
    const s = this.set(i);
    const { c, read } = r;
    const count = (...roles: string[]) => read?.members.filter((m) => roles.includes(m.role)).length ?? 0;
    const common = read?.members.find((m) => m.role === "stud")?.designation ?? read?.members.find((m) => m.role === "end_stud")?.designation;
    const uprights = ["stud", "end_stud", "corner_stud", "tee_backing", "king_stud", "jack_stud", "cripple"];
    return {
      set: s.id, kind: s.kind, host: s.host, searched: s.searched, change: c.change, label: c.label, standing: c.standing, reasons: c.reasons, weightLb: c.amounts.weightLb, members: c.amounts.members, governs: c.governs, carried: c.carried, sections: c.sections.map((x) => x.designation),
      studs: s.kind === "wall" && common ? { section: common, common: count("stud"), kings: count("king_stud"), jacks: count("jack_stud"), ends: count("end_stud", "corner_stud", "tee_backing"), others: [...new Set((read?.members ?? []).filter((m) => uprights.includes(m.role) && m.designation !== common).map((m) => m.designation))].sort() } : null,
    };
  }
  /** The model with a whole configuration on it. */
  model(picks: Picks): Elements | Refused {
    const els: BimElement[] = [];
    for (const [i, k] of picks.entries()) { const el = this.element(i, k); if ("refused" in el) return { refused: String(el.refused) }; if (el !== this.set(i).el) els.push(el); }
    return els.length ? swap(this.elements, els) : this.elements;
  }
}

interface Node { readonly f: number; readonly cost: number; readonly parent: Picks; readonly base: number; readonly at: number; readonly k: number }
/** Lightest first. Of two alike, the one further down, then the one put in first, so that two runs never differ. */
class Heap {
  private readonly list: { readonly n: Node; readonly order: number }[] = [];
  private count = 0;
  private before(a: number, b: number): boolean {
    const [x, y] = [this.list[a], this.list[b]];
    if (!x || !y) return false;
    return Math.abs(x.n.f - y.n.f) > 1e-9 ? x.n.f < y.n.f : x.n.parent.length !== y.n.parent.length ? x.n.parent.length > y.n.parent.length : x.order < y.order;
  }
  private swap(a: number, b: number): void { const [x, y] = [this.list[a], this.list[b]]; if (x && y) { this.list[a] = y; this.list[b] = x; } }
  push(n: Node): void {
    this.list.push({ n, order: this.count++ });
    for (let i = this.list.length - 1; i > 0;) { const up = (i - 1) >> 1; if (!this.before(i, up)) break; this.swap(i, up); i = up; }
  }
  pop(): Node | undefined {
    const [top] = this.list;
    const last = this.list.pop();
    if (!top || !last) return undefined;
    if (this.list.length) {
      this.list[0] = last;
      for (let i = 0; ;) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < this.list.length && this.before(c, m)) m = c; if (m === i) break; this.swap(i, m); i = m; }
    }
    return top.n;
  }
}

/** What the steel puts on what isn't steel framing here, now and with a configuration on the model. */
function reactionsOf(before: GravityTransferRead, after: GravityTransferRead, elements: Elements): CfsReaction[] {
  const steel = cfsWallFramingIndex(elements);
  const others = (r: GravityTransferRead) => [
    ...r.result.foundations.map((f) => ({ id: f.id, label: f.label, kind: "foundation" as const, load: f.load })), ...r.result.handoffs.map((f) => ({ id: f.id, label: f.label, kind: "handoff" as const, load: f.load })),
    ...r.result.walls.filter((w) => !steel.has(w.id)).map((w) => ({ id: w.id, label: w.label, kind: "wall" as const, load: w.received })),
    ...r.result.posts.filter((p) => !r.nodes.some((n) => n.id === p.id && cfsDeckKind(elements[n.setId]))).map((p) => ({ id: p.id, label: p.label, kind: "post" as const, load: p.load })),
    ...r.result.spans.flatMap((s) => { const n = r.nodes.find((x) => x.id === s.id); const foreign = n && !cfsDeckKind(elements[n.setId]) ? s.pointLoads.filter((p) => { const from = r.nodes.find((x) => x.id === p.from); return from ? !!cfsDeckKind(elements[from.setId]) : steel.has(p.from); }) : []; return foreign.length ? [{ id: s.id, label: s.label, kind: "member" as const, load: Object.fromEntries(TRANSFER_CASES.map((c) => [c, foreign.reduce((v, p) => v + p.load[c], 0)])) as CaseForces }] : []; }),
  ];
  const outstanding = { foundation: "Its bearing, settlement and anchorage are not checked here", handoff: "It is handed to another analysis: check it there for this load", wall: "Its own framing's checks have to take this load", post: "Its own checks, and its base, have to take this load", member: "Its own checks have to take this load" } as const;
  const [a, b] = [new Map(others(before).map((x) => [x.id, x])), new Map(others(after).map((x) => [x.id, x]))];
  return [...new Set([...a.keys(), ...b.keys()])].flatMap((x): CfsReaction[] => { const [p, q] = [a.get(x), b.get(x)]; const any = q ?? p; return any ? [{ id: x, label: any.label, kind: any.kind, beforeLb: p ? lbs(p.load) : {}, afterLb: q ? lbs(q.load) : {}, outstanding: outstanding[any.kind] }] : []; });
}

const kept = new WeakMap<BimElement, { model: Elements; readonly packs: ReturnType<typeof activePackSet>; readonly basis: string; readonly units: UnitSystem | undefined; readonly asked: string; readonly result: CfsBuildingComparison; readonly search: Search; readonly picks: ReadonlyMap<string, Picks> }>();
type Compared = NonNullable<ReturnType<typeof kept.get>>;

/** Compare coordinated framing along a gravity path. Changes nothing. */
export function compareCfsBuilding(elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, units?: UnitSystem): CfsBuildingComparison | Refused {
  const had = kept.get(path);
  if (had && had.model !== elements && had.packs === activePackSet() && had.units === units && had.asked === JSON.stringify(input) && bearsNothing(had.model, elements) && samePath(had.basis, elements, path, input, units)) { had.model = elements; return had.result; }
  const r = compared(elements, path, input, units);
  return "refused" in r ? r : r.result;
}
/** What framing here can stand on, be cut by, or be checked under. */
const MATTERS: ReadonlySet<string> = new Set([...TRANSFER_SUPPORT_KINDS, "opening", "component", "determination", "level"]);
/** Whether two models differ only in things no choice of framing could read: a sheet, a note, a pipe. Another support might catch a joist at a spacing not chosen yet, so any change to one counts. */
function bearsNothing(was: Elements, now: Elements): boolean {
  for (const id in now) if (was[id] !== now[id] && (MATTERS.has(now[id]?.kind ?? "") || MATTERS.has(was[id]?.kind ?? ""))) return false;
  for (const id in was) if (!(id in now) && MATTERS.has(was[id]?.kind ?? "")) return false;
  return true;
}
/** Whether the path and every set on it still read as they did: the digest a change is refused by when it is out of date. */
function samePath(basis: string, elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, units?: UnitSystem): boolean {
  const p = problemOf(elements, path, input, units, false);
  return !("refused" in p) && p.basis === basis;
}

function compared(elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, units?: UnitSystem): Compared | Refused {
  const had = kept.get(path);
  if (had?.model === elements && had.packs === activePackSet() && had.units === units && had.asked === JSON.stringify(input)) return had;
  const p = problemOf(elements, path, input, units);
  if ("refused" in p) return p;
  const s = new Search(elements, p, units);
  const { sets, q, read } = p;
  const configurations = new Map<string, CfsBuildingConfiguration>();
  const picks = new Map<string, Picks>();
  const add = (name: string, at: Picks | null): CfsBuildingConfiguration | null => {
    if (!at) return null;
    const c = s.configuration(name, at);
    if (!c) return null;
    if (!configurations.has(c.id)) { configurations.set(c.id, c); picks.set(c.id, at); }
    return configurations.get(c.id) ?? null;
  };
  const standing = sets.map(() => -1);
  const current = s.configuration("As it stands", standing);
  if (!current) return { refused: `The search may check only ${s.limits.checked} sets, fewer than the ${sets.length} it has to read as they stand. Raise most.checked.` };
  const grouped = !!q.groups?.length;
  const main = s.solve({ grouped });
  const rank = (r: Solved) => r.exhaustive && !p.cut ? "Lightest" : "Lightest found";
  const chosen = add(grouped ? `${rank(main)} with the sizes that have to agree` : `${rank(main)} together`, main.picks);
  let exhaustive = main.exhaustive;
  const free = grouped ? s.solve({ grouped: false }) : main;
  exhaustive &&= free.exhaustive;
  const freed = grouped ? add(`${rank(free)}, each wall its own sizes`, free.picks) : chosen;

  // Each group's every value, so that what one size for all costs is there to see.
  const groups: CfsGroupResult[] = (q.groups ?? []).map((g) => {
    const at = sets.flatMap((x, i) => (g.sets.includes(x.id) ? [i] : []));
    const values = at.map((i) => new Set((sets[i]?.options ?? []).map((o) => g.same.map((key) => plain(o.c.change[key] ?? cfsStated(sets[i]?.got.settings ?? never(), key))).join(" + "))));
    const shared = [...(values[0] ?? [])].filter((v) => values.every((x) => x.has(v)));
    const options = shared.map((value) => {
      const r = s.solve({ grouped: true, values: new Map([[g.name, value]]) });
      exhaustive &&= r.exhaustive;
      const c = add(`${g.name}: ${value}`, r.picks);
      return { value, weightLb: c?.weightLb ?? null, configuration: c?.id ?? null, why: c ? "" : p.cut || !r.exhaustive ? "Not settled: the search stopped at its limit" : r.stopped };
    }).sort((a, b) => (a.weightLb ?? Infinity) - (b.weightLb ?? Infinity) || (a.value < b.value ? -1 : 1));
    return { name: g.name, sets: g.sets, same: g.same.map((k) => lower(choiceName(k))), options };
  });

  // What each set would take by itself, the rest as it stands: put together, they need not pass.
  const alone = sets.map((x, i) => (x.searched ? x.options.findIndex((_, k) => s.check(i, k, standing)?.c.standing === "feasible") : -1));
  if (sets.length > 1 && !alone.some((k, i) => k < 0 && sets[i]?.searched)) add(p.cut ? "Each set chosen apart, search incomplete" : "Each set's own lightest, chosen apart", alone);
  // A floor or roof lighter than the chosen one passes by itself. This is what it does to the rest.
  if (main.picks) for (const [i, x] of sets.entries()) {
    if (x.kind === "wall" || !x.searched || (alone[i] ?? -1) < 0 || alone[i] === main.picks[i]) continue;
    const r = s.solve({ grouped, fixed: new Map([[i, alone[i] ?? 0]]) });
    exhaustive &&= r.exhaustive;
    add(`${rank(r)} that keeps ${x.host}'s individual choice`, r.picks);
  }

  const [w, now] = [chosen?.weightLb ?? null, current.weightLb];
  const outcome = !chosen || w === null ? "none" as const : current.standing === "feasible" && now !== null && now <= w + 0.01 ? "keep" as const : "change" as const;
  // Worked out piece by piece. Read once more whole, as the model would be with it applied, before it is recommended.
  const whole = chosen ? s.model(picks.get(chosen.id) ?? []) : null;
  if (whole && "refused" in whole) return { refused: String(whole.refused) };
  if (whole && chosen) for (const [i, x] of sets.entries()) {
    const el = whole[x.id];
    const r = el ? readNow(whole, el, units) : null;
    const want = chosen.sets[i];
    const passes = !!r && r.complete && r.rows.every((row) => row.status === "ok");
    if (want?.standing === "feasible" && !passes) return { refused: `${x.host} passed piece by piece and not in the whole model: ${r?.unresolved[0] ?? "it can't be read"}. Nothing is recommended. This is a fault in the search: report it.` };
  }
  const after = whole && whole !== elements ? gravityTransferOf(whole, whole[path.id] ?? path, units) ?? read : read;
  const less = w !== null && now !== null ? now - w : null;
  const possible = sets.reduce((n, x) => n * (x.searched ? x.options.length : 1), 1);
  const { tally } = s;
  exhaustive &&= !p.cut && !s.out;
  const complete = read.result.missing.length === 0 && read.complete;
  const result: CfsBuildingComparison = {
    path: path.id, basis: p.basis, order: sets.map((x) => x.id), current, outcome, recommended: outcome === "change" ? chosen?.id ?? null : null,
    why: outcome === "none" ? (exhaustive
      ? `Nothing listed passes in every set. ${main.stopped}${main.stopped ? "." : ""}`
      : "No passing combination was found before the search stopped. One may be missed.")
      : outcome === "keep" ? `The framing as it stands passes, and ${exhaustive ? "nothing listed that passes is lighter" : "no lighter passing combination was found before the limit"}: ${pounds(now ?? 0)} of steel in ${sets.length} sets.`
        : `${exhaustive ? "The lightest that passes in every set" : "The lightest found that passes in every set"}: ${pounds(w ?? 0)} of steel in ${sets.length} sets${less === null ? "" : less >= 0 ? `, ${pounds(less)} less than now` : `, ${pounds(-less)} more than now, which ${current.standing === "incomplete" ? "isn't settled" : "doesn't pass"}`}.`,
    configurations: [...configurations.values()], groups, groupsAddLb: grouped && !p.cut && main.exhaustive && free.exhaustive && w !== null && freed?.weightLb !== null && freed?.weightLb !== undefined ? w - freed.weightLb : null,
    reactions: reactionsOf(read, after, elements),
    searched: {
      possible, generated: p.generated, same: p.same, evaluated: s.evaluated, feasible: tally.feasible, failed: tally.failed + p.ruledOut.filter((c) => c.standing === "failed").length, incomplete: tally.incomplete + p.ruledOut.filter((c) => c.standing === "incomplete").length, unsupported: tally.unsupported + p.ruledOut.filter((c) => c.standing === "unsupported").length,
      unchecked: s.unchecked(), looked: s.looked, exhaustive,
      said: `${p.generated} framings made for ${sets.filter((x) => x.searched).length} sets, ${possible} ways to put them together. ${s.evaluated} checks of one set under what is over it. ${exhaustive ? "Every lighter one was ruled out, so of what is listed nothing lighter passes" : p.cut ? "Not all of the choices listed were made (a set's most.combinations), so a lighter one may be missed" : "It stopped at its limit (most), so a lighter one may be missed"}.`,
    },
    open: [...(complete ? [] : [`Path ${path.id} is not whole, so this is not a complete building design`]), ...[...new Set([...read.result.missing.map((x) => `Load from ${x.from} reaches nothing: ${x.why}`), ...read.findings.filter((f) => f.severity === "error").map((f) => f.message)])].slice(0, 8)],
    notWorkedOut: notWorkedOut(sets, read),
  };
  const out: Compared = { model: elements, packs: activePackSet(), basis: p.basis, units, asked: JSON.stringify(input), result, search: s, picks };
  kept.set(path, out);
  return out;
}
const never = (): never => { throw new Error("A set went missing from its own search."); };

function notWorkedOut(sets: readonly Set_[], read: GravityTransferRead): string[] {
  const panels = sets.reduce((n, x) => n + (x.got.settings.kind === "wall" ? x.got.settings.wall.systems?.panels.length ?? 0 : 0), 0);
  const wind = read.loads.some((l) => l.loadCase === "wind_up");
  return [
    `Lateral loads: ${panels ? `the ${panels} braced panels are checked one by one for the force stated on each. How` : "how"} wind or seismic force reaches a wall through the floors and roof is not worked out, and a wall that passes doesn't show that the building stands sideways.`,
    "Foundations: the loads that reach them are listed. Soil, settlement, the footing and anchors into it are not checked.",
    "Dead loads: a floor's and a roof's are the ones stated, taken to have their framing's weight in them. A wall's own is what it states for itself, counted once. None follows the sizes chosen.",
    "Loads not on the path: seismic, rain, flood, soil and ice. Live load isn't reduced for area, nor put on some rooms and not others beyond one continuous member's spans.",
    ...(wind ? ["Uplift is followed through the gravity path. Dead load holds it down only by the share stated as surely there, and ties, hold-downs and anchors only where their strength is stated."] : ["Uplift: no wind lifting the roof is stated on the path, so none is followed."]),
  ];
}

// ---------------------------------------------------------- preview and change

export interface CfsBuildingPreview {
  readonly path: string;
  readonly id: string;
  readonly basis: string;
  readonly before: CfsBuildingConfiguration;
  readonly after: CfsBuildingConfiguration;
  readonly weightLb: number | null;
  /** Only the sets that change. */
  readonly sets: readonly (Pick<CfsFramingPreview, "settings" | "members"> & { readonly set: string; readonly host: string; readonly weightLb: number | null })[];
  /** Every wall whose load or worst stud changes, the ones that stay as they are too. */
  readonly walls: readonly { readonly set: string; readonly host: string; readonly studBeforeLb: number; readonly studAfterLb: number; readonly liftBeforeLb: number; readonly liftAfterLb: number; readonly byBefore: string; readonly byAfter: string }[];
  readonly reactions: readonly CfsReaction[];
  readonly outstanding: readonly string[];
}

function found(elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, want: string, basis: string | undefined, units?: UnitSystem): { readonly at: Compared; readonly picks: Picks; readonly c: CfsBuildingConfiguration } | Refused {
  if (basis !== undefined) {
    const p = problemOf(elements, path, input, units, false);
    if ("refused" in p) return p;
    if (p.basis !== basis) return { refused: "The path, a set on it, its loads or geometry, or the search has changed since this was compared. Compare again." };
  }
  const at = compared(elements, path, input, units);
  if ("refused" in at) return at;
  const [c, picks] = [at.result.configurations.find((x) => x.id === want), at.picks.get(want)];
  return c && picks ? { at, picks, c } : { refused: `The comparison has no configuration ${want}. Take an id from its configurations.` };
}

export function previewCfsBuilding(elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, want: string, units?: UnitSystem, basis?: string): CfsBuildingPreview | Refused {
  const f = found(elements, path, input, want, basis, units);
  if ("refused" in f) return f;
  const { at: { search: s, result }, picks, c } = f;
  const model = s.model(picks);
  if ("refused" in model) return { refused: String(model.refused) };
  const sets: CfsBuildingPreview["sets"][number][] = [];
  const walls: CfsBuildingPreview["walls"][number][] = [];
  const outstanding = [...result.open, ...c.sets.flatMap((x) => [...x.reasons, ...x.carried].map((r) => `${x.host}: ${r}`))];
  for (const [i, x] of s.p.sets.entries()) {
    const el = model[x.id];
    const after = el ? readNow(model, el, units) : null;
    if (!after) return { refused: `${x.id} can't be read with this on it.` };
    const { change, made } = { ...s.option(i, picks[i] ?? -1), change: s.option(i, picks[i] ?? -1).c.change };
    if (made) {
      const { settings, members } = framingChanges(x.got.settings, x.now, after, change, units);
      const [a, b] = [result.current.sets[i]?.weightLb ?? null, c.sets[i]?.weightLb ?? null];
      if (settings.length || members.added.length || members.removed.length || members.changed.length) sets.push({ set: x.id, host: x.host, settings, members, weightLb: a === null || b === null ? null : b - a });
    }
    if (x.kind === "wall") {
      const worst = (r: FramingRead) => { const m = "demand" in r && r.demand ? Object.values((r.demand as { members: Record<string, { downLb: number; by: string; upLb: number }> }).members) : []; const top = m.reduce((v, y) => (y.downLb > v.downLb ? y : v), { downLb: 0, by: "", upLb: 0 }); return { ...top, upLb: Math.max(0, ...m.map((y) => y.upLb)) }; };
      const [a, b] = [worst(x.now), worst(after)];
      if (Math.abs(a.downLb - b.downLb) > 0.5 || Math.abs(a.upLb - b.upLb) > 0.5) walls.push({ set: x.id, host: x.host, studBeforeLb: a.downLb, studAfterLb: b.downLb, liftBeforeLb: a.upLb, liftAfterLb: b.upLb, byBefore: a.by, byAfter: b.by });
    }
    if (after.choice === "stale" && x.now.choice === "current") outstanding.push(`${x.host}: its sizes were accepted for what it carries now. This puts that acceptance out of date`);
    outstanding.push(...after.items.filter((it) => it.status === "stated").map((it) => `${x.host}: ${it.label}, settled elsewhere: ${it.why}`));
  }
  const after = gravityTransferOf(model, model[path.id] ?? path, units) ?? s.p.read;
  if (s.p.read.review.state === "current" && after.review.state === "stale") outstanding.push(`The review of path ${path.id} goes stale: its geometry or supports change`);
  return {
    path: path.id, id: c.id, basis: result.basis, before: result.current, after: c, weightLb: c.weightLb === null || result.current.weightLb === null ? null : c.weightLb - result.current.weightLb,
    sets, walls, reactions: reactionsOf(s.p.read, after, elements), outstanding: [...new Set(outstanding)],
  };
}

/**
 * The values that put one configuration on its sets, all of them or none.
 * Refused unless every set in it passes, and unless the path and everything on
 * it is still what was compared. Acceptances stay with the sets and go out of
 * date by themselves.
 */
export function cfsBuildingChange(elements: Elements, path: BimElement, input: CfsBuildingSearch | Readonly<Record<string, unknown>>, want: string, basis: string, units?: UnitSystem): { readonly sets: readonly { readonly set: string; readonly values: Record<string, string | null>; readonly keep: CfsKeptSearch; readonly carried: readonly string[] }[] } | Refused {
  if (!basis) return { refused: "Give the basis from the comparison before applying a configuration." };
  const f = found(elements, path, input, want, basis, units);
  if ("refused" in f) return f;
  const { at: { search: s }, picks, c } = f;
  if (c.standing !== "feasible") return { refused: `${c.name} doesn't pass (${c.standing}): ${c.why}. Only what passes in every set is put on from a comparison.` };
  const sets: { set: string; values: Record<string, string | null>; keep: CfsKeptSearch; carried: readonly string[] }[] = [];
  for (const [i, x] of s.p.sets.entries()) {
    const k = picks[i] ?? -1;
    const { made, c: listed } = s.option(i, k);
    if (!made) continue;
    const judged = s.check(i, k, picks);
    if (!judged?.read) return { refused: `${x.id} can't be read with this on it.` };
    const own = s.p.q.sets[x.id] ?? {};
    const r = changeValues({ got: x.got, change: listed.change, made, after: judged.read, judged: judged.c }, own);
    if ("refused" in r) return { refused: `${x.host}: ${r.refused}` };
    const same = x.el.kind === "component" ? Object.entries(r.values).every(([key, v]) => (x.el.kind === "component" ? x.el.values?.[key] ?? null : null) === v) : false;
    if (!same) sets.push({ set: x.id, ...r });
  }
  return { sets };
}

/** The sets a path's search would have to name: its steel framing, from the top down. */
export function cfsSetsOnPath(elements: Elements, path: BimElement): readonly { readonly set: string; readonly kind: CfsFramingKind; readonly host: string; readonly linked: boolean; readonly over: readonly string[] }[] {
  const read = isGravityTransfer(path) ? gravityTransferOf(elements, path) : null;
  if (!read) return [];
  const { sets, over } = linksOf(elements, read);
  return (ordered([...sets.keys()], over) ?? [...sets.keys()].sort()).flatMap((x) => {
    const el = sets.get(x);
    const s = el && cfsFramingSettings(el)?.settings;
    if (!s) return [];
    return [{ set: x, kind: s.kind, host: (s.kind === "wall" ? s.wall.wallId : s.deck.hostId) ?? "", linked: s.kind !== "wall" || s.wall.design?.takedown?.path === path.id, over: [...(over.get(x) ?? [])].sort() }];
  });
}

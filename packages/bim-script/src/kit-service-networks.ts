// SPDX-License-Identifier: Apache-2.0
import {
  collectHeightChange, isPumpedSegment, collectRiserElements, elementsOfKind, fineLengthText, isPlumbRiserSegment, levelOf, linksOf, serviceOf, unitSystemOf,
  type BimElement, type Command, type ModelState, type Vec2,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, elementShape, measurePair, type Aabb, type Convex } from "@permitzip/bim-lint";
import { boxSolid, contactHostState, cutBoxesOf, isRatedWall, isWoodFramingSet, isWoodTruss, serviceBodyOf, trussPiecesOf, type HoleRule, type ServiceContact } from "@permitzip/bim-pack-structural";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { contactInfo, holeRuleRows, type HoleRuleSpec, type ServiceContactInfo } from "./kit-framing-cuts";
import { slopeInPerFt, type Slope } from "./kit-routes";
import { applyRouteEdits, aroundOf, build, commandsFor, digest, len, lengthMm, readBuilt, searchLeastSlope, searchRun, whole, type Around, type BuiltConflict } from "./kit-service-routes";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { routeLinkLimits } from "./route-link-coverage";
import { onCompleteWorking, withWorkingEdits } from "./working";

/**
 * structural.suggestNetworkRoutes / useNetworkRoute: ways to take whole
 * connected systems past the wood framing: mains with their branches and
 * taps, risers, drains and vents, several trades at once.
 *
 * Where `suggestServiceRoutes` replaces one straight run between two fixed
 * ends, this moves what is joined with it. Each step is one of the kernel's
 * own edits (a level network up or down, a main to the side, a riser in plan,
 * a length dropped or lifted, a piece between two branches routed another
 * way), so the kernel keeps every joint, and refuses what it can't keep. A
 * step is tried on a copy of the model and the whole network is read again;
 * the best few go on to the next step. Nothing is written until a person
 * picks one and `useNetworkRoute` replays it.
 */
type Elements = ModelState["elements"];
type Run = Extract<BimElement, { kind: "run_segment" }>;
type Piece = Extract<BimElement, { kind: "run_segment" | "run_fitting" }>;
const isPiece = (e: BimElement | undefined): e is Piece => e?.kind === "run_segment" || e?.kind === "run_fitting";

export interface NetworkRoutesSpec {
  /** Runs, fittings or systems, by id or system name, one or several. A run brings everything joined to it in its own system, up to the equipment. */
  readonly of: string | readonly string[];
  /** Clear space from the services' outside to a member they don't cut, a truss's members, and anything else. No default: it is the project's to set. */
  readonly clearance: Measure;
  /** Drains: the least fall allowed. Default: each system's own slope rule for the pipe's size, and for a drain of 8 in. or more 1/8 in. per ft, unless it is already flatter or its system's slopes are. */
  readonly minSlope?: Slope;
  /** How far anything may move, to either side or up or down. Default 4 ft. */
  readonly reach?: Measure;
  /** Ways to give back, 1 to 8. Default 3. */
  readonly maxRoutes?: number;
  /** Copies of the model built and measured at most, 5 to 400. Default 80. A limit on the search. */
  readonly maxTries?: number;
  /** Maker's hole rows to use in place of the ones the framing states. */
  readonly holeRules?: readonly HoleRuleSpec[];
}
export interface NetworkInfo {
  readonly system: string;
  readonly name: string;
  readonly gravity: boolean;
  readonly runs: number;
  readonly risers: number;
  readonly fittings: number;
  readonly flexible: number;
  /** Parts it is joined to: they stay where they are. */
  readonly equipment: readonly string[];
  readonly openEnds: number;
  readonly length: Measure;
}
export interface NetworkRouteCandidate {
  /** 1 leaves the fewest of the meetings there were besides the framing, then adds the least length (to the half foot), then the fewest fittings, then takes the fewest steps, then moves things the least. Null when it isn't clear. */
  readonly rank: number | null;
  /** Each step, in the order it is made. */
  readonly changes: readonly string[];
  /** Why it stands where it does in the order. */
  readonly because: string;
  readonly addedLength: Measure;
  readonly addedFittings: number;
  /** Members passed through a permitted hole in, and how many more that is than now. */
  readonly holes: number;
  readonly addedHoles: number;
  /** The flattest drain afterwards, inches per foot. Null without one. */
  readonly leastSlopeInPerFt: number | null;
  /** Why it isn't clear, one sentence each. */
  readonly reasons: readonly string[];
  readonly contacts: readonly ServiceContactInfo[];
  /** What it leaves for another trade, or leaves as it was. */
  readonly notes: readonly string[];
  /** The kernel's own edits, in order. useNetworkRoute replays them; don't change them. */
  readonly commands: readonly Command[];
}
export interface NetworkRouteSuggestions {
  /** not_needed: clear where it is. found: at least one clear way. none_found: this search found none, which doesn't show that none exists. */
  readonly status: "not_needed" | "found" | "none_found";
  readonly message: string;
  readonly networks: readonly NetworkInfo[];
  /** What it meets now. */
  readonly conflicts: readonly { readonly elements: readonly string[]; readonly text: string }[];
  /** What the members in its way allow. */
  readonly allowed: readonly { readonly member: string; readonly allows: string }[];
  readonly suggestions: readonly NetworkRouteCandidate[];
  /** The nearest misses, with what stops each. */
  readonly rejected: readonly NetworkRouteCandidate[];
  /** What bounded this search, and what it can't do. */
  readonly limits: readonly string[];
  /** What was read: the networks, the framing and everything else near. A way is refused once any of it has changed. */
  readonly basis: string;
  readonly spec: NetworkRoutesSpec;
}

const OPTIONS = knownOptionKeys<NetworkRoutesSpec>({ of: true, clearance: true, minSlope: true, reach: true, maxRoutes: true, maxTries: true, holeRules: true });
const BEAM = 3, DEPTH = 8;
/** Searches for another line round, which take most of the time: one always, the rest only while nothing clear is known. */
const LINE_SEARCHES = 4;
const CANT = [
  "Flexible runs move only with what they hang from, and equipment stays where it is.",
  "Drains keep the fall they were drawn with, or a new even one between two fixed ends: they aren't re-graded piece by piece, and never dip.",
  "Member strength with holes in it, hangers, pressure loss, trap arm and vent lengths aren't checked.",
];
const ALLOWS: Readonly<Record<string, string>> = {
  stud: "a hole to 40% of its depth (60% in an interior nonbearing wall, or doubled), 5/8 in from its edges; a notch to 25% (40% interior nonbearing) (IRC R602.6)",
  plate: "a top plate: half its width before a tie is needed (IRC R602.6.1); a bottom plate: no limit given",
  joist: "a hole to a third of its depth, 2 in from its edges and any other hole; notches to a sixth, outside the middle third (IRC R502.8.1, R802.7.1)",
  engineered: "only what its maker's hole rows allow; without them no hole can be judged (IRC R502.8.2, R802.7.2)",
  truss: "nothing: no member or plate is cut, moved or drilled. A service may pass its open webs with the clearance stated",
  other: "no hole is given for it: headers, girders, posts and hips are gone round, or asked about",
};
const allowsOf = (c: ServiceContact): string => {
  if (c.supplier) return "truss";
  if (/^R[58]02\.[78]\.2/.test(c.clause) || /maker/.test(`${c.why} ${c.missing ?? ""}`)) return "engineered";
  if (/plate/.test(c.role)) return "plate";
  if (/stud|cripple|backing/.test(c.role)) return "stud";
  return /joist|rafter/.test(c.role) ? "joist" : "other";
};

const planLength = (s: Run) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
const runLength = (s: Run) => Math.hypot(planLength(s), s.end.z - s.start.z);
const pitch = (s: Run) => (Math.abs(s.end.z - s.start.z) / planLength(s)) * 12;
const joinedTo = (elements: Elements, e: BimElement): readonly string[] => {
  const out = linksOf(e).map(([, r]) => r.elementId as string);
  if (e.kind === "run_segment") out.push(...e.branches);
  if (e.kind === "run_fitting" && e.host) out.push(e.host.segmentId);
  return out.filter((id) => elements[id]);
};

/** Every run and fitting joined to these, in their own systems. */
function connected(elements: Elements, seeds: readonly string[]): string[] {
  const seen = new Set<string>(), queue = [...seeds];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const e = elements[id];
    if (seen.has(id) || !isPiece(e)) continue;
    seen.add(id);
    for (const n of joinedTo(elements, e)) { const o = elements[n]; if (isPiece(o) && o.systemId === e.systemId) queue.push(n); }
  }
  return [...seen].sort();
}
function named(elements: Elements, of: string | readonly string[], helper: string): string[] {
  const wants = typeof of === "string" ? [of] : of;
  if (wants.length === 0) throw new ScriptRunError(`${helper}: name at least one run or system in \`of\`.`);
  const seeds = wants.flatMap((w) => {
    if (isPiece(elements[w])) return [w];
    const low = w.trim().toLowerCase();
    const system = Object.values(elements).find((e) => e.kind === "mep_system" && (e.id === w || e.name.trim().toLowerCase() === low));
    const found = system ? Object.values(elements).filter((e) => isPiece(e) && e.systemId === system.id).map((e) => e.id as string) : [];
    if (found.length === 0) throw new ScriptRunError(`${helper}: "${w}" is not a run, a fitting or a system with runs in this model.`);
    return found;
  });
  return connected(elements, seeds);
}

const gravityOf = (elements: Elements, e: Piece): "drainage" | "vent" | null => {
  const system = elements[e.systemId];
  const service = system?.kind === "mep_system" ? serviceOf(system.systemKind) : null;
  return service === "drainage" || service === "vent" ? service : null;
};
const elevationOf = (elements: Elements, e: BimElement) => levelOf(elements, e)?.elevationMm ?? 0;

/** The connected groups a set of pieces makes, each with the parts it is joined to and how many ends are open. The same before and after, or something came apart. */
function groupsOf(elements: Elements, ids: readonly string[]) {
  const left = new Set(ids), out: { readonly ids: readonly string[]; readonly parts: readonly string[]; readonly open: number }[] = [];
  for (const id of ids) {
    if (!left.has(id)) continue;
    const group = connected(elements, [id]).filter((k) => left.has(k));
    for (const k of group) left.delete(k);
    const parts = new Set<string>();
    let open = 0;
    for (const k of group) {
      const e = elements[k];
      if (e?.kind === "run_segment") for (const end of ["start", "end"] as const) if (!e.links[end]) open++;
      if (e?.kind === "run_fitting") open += e.ports.filter((p) => !p.link && (!e.host || p.id === "branch")).length;
      if (e) for (const [, r] of linksOf(e)) if (elements[r.elementId]?.kind === "part") parts.add(`${r.elementId}:${r.port}`);
    }
    out.push({ ids: group, parts: [...parts].sort(), open });
  }
  return out;
}
const signature = (elements: Elements, ids: readonly string[]) => groupsOf(elements, ids).map((g) => `${g.parts.join(",")}/${g.open}`).sort().join(" | ");

const nominalOf = (s: Run) => (s.size.shape === "pipe" ? s.size.nominalMm : null);
const FLATTEST = new WeakMap<Elements, ReadonlyMap<string, number>>();
/**
 * The flattest fall (in/ft) a drain's system had at its size, or Infinity: what a piece a step made is held to, as it
 * has no fall of its own from before. `searchRun` holds the piece it replaces to its own. Read once per model.
 */
function flattestWas(was: Elements, s: Run): number {
  const key = (r: Run) => `${r.systemId}|${nominalOf(r)}`;
  let falls = FLATTEST.get(was);
  if (!falls) {
    const found = new Map<string, number>();
    for (const r of elementsOfKind(was, "run_segment")) {
      if (r.domain !== "pipe" || isPlumbRiserSegment(r) || planLength(r) < 25) continue;
      found.set(key(r), Math.min(found.get(key(r)) ?? Infinity, pitch(r)));
    }
    FLATTEST.set(was, (falls = found));
  }
  return falls.get(key(s)) ?? Infinity;
}

/** Falls that are too flat or go the wrong way: each drain at or over its least slope, and every drain and vent rising, or level, all the way out from its lowest end. */
function fallProblems(elements: Elements, ids: readonly string[], least: number | null, was: Elements): { readonly ids: readonly string[]; readonly key: string; readonly text: string }[] {
  const out: { ids: string[]; key: string; text: string }[] = [];
  for (const g of groupsOf(elements, ids)) {
    const runs = g.ids.flatMap((id) => { const e = elements[id]; return e?.kind === "run_segment" ? [e] : []; });
    const kind = runs[0] ? gravityOf(elements, runs[0]) : null;
    if (!kind) continue;
    if (kind === "drainage") for (const s of runs) {
      if (isPumpedSegment(s) || s.flex || isPlumbRiserSegment(s) || planLength(s) < 25) continue;
      const old = was[s.id];
      const need = least ?? searchLeastSlope(elements, s, old?.kind === "run_segment" ? pitch(old) : flattestWas(was, s)).floor;
      // Heights are kept to the thousandth of an inch, so a short piece's slope is only that good.
      if (pitch(s) < need - 0.002 - 0.3 / planLength(s) * 12 && !(least === null && old?.kind === "run_segment" && pitch(s) >= pitch(old) - 0.002)) out.push({ ids: [s.id], key: `slope|${s.id}`, text: `a drain would fall ${pitch(s).toFixed(3)} in per ft: ${need.toFixed(3)} is the least` });
    }
    // From the lowest end outward, nothing may fall again.
    const low = [...runs].sort((a, b) => Math.min(a.start.z, a.end.z) + elevationOf(elements, a) - Math.min(b.start.z, b.end.z) - elevationOf(elements, b))[0];
    if (!low) continue;
    const mine = new Set(g.ids), seen = new Map<string, number>([[low.id, Math.min(low.start.z, low.end.z) + elevationOf(elements, low)]]), queue = [low.id as string];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const e = elements[id], from = seen.get(id) ?? 0;
      if (!isPiece(e)) continue;
      const base = elevationOf(elements, e);
      for (const n of joinedTo(elements, e)) {
        const o = elements[n];
        if (!mine.has(n) || seen.has(n) || !isPiece(o)) continue;
        // Where the two meet: the end of whichever is a run that names the other, or the fitting's own point.
        const end = e.kind === "run_segment" ? (e.links.start?.elementId === n ? e.start.z : e.links.end?.elementId === n ? e.end.z : null) : null;
        const its = o.kind === "run_segment" ? (o.links.start?.elementId === id ? o.start.z : o.links.end?.elementId === id ? o.end.z : null) : null;
        const at = end !== null ? end + base : o.kind === "run_fitting" ? o.position.z + elevationOf(elements, o) : its !== null ? its + elevationOf(elements, o) : from;
        if (at < from - 1.5) out.push({ ids: [id], key: `fall|${g.parts[0] ?? low.id}|${kind}`, text: kind === "vent" ? "a vent would dip and hold water" : "a drain would run back uphill on its way out" });
        seen.set(n, at);
        queue.push(n);
      }
    }
  }
  return out;
}

/** Own pieces that aren't joined and stand closer than the clearance. Swept along x, so a big network isn't read pair by pair. */
function ownMeetings(elements: Elements, ids: readonly string[], clearMm: number) {
  const near = new Map(ids.map((id) => { const e = elements[id]; const one = e ? joinedTo(elements, e) : []; return [id, new Set([...one, ...one.flatMap((n) => { const o = elements[n]; return o ? joinedTo(elements, o) : []; })])]; }));
  const shapes = ids.flatMap((id) => { const e = elements[id], s = e && elementShape(elements, e, () => null); return s ? [{ id, box: s.box, s }] : []; }).sort((a, b) => a.box.min.x - b.box.min.x);
  const out: BuiltConflict[] = [];
  shapes.forEach((a, i) => {
    for (let j = i + 1; j < shapes.length; j++) {
      const b = shapes[j];
      if (!b || b.box.min.x > a.box.max.x + clearMm) break;
      if (near.get(a.id)?.has(b.id) || near.get(b.id)?.has(a.id) || b.box.min.y > a.box.max.y + clearMm || b.box.max.y < a.box.min.y - clearMm || b.box.min.z > a.box.max.z + clearMm || b.box.max.z < a.box.min.z - clearMm) continue;
      const m = measurePair(a.s.pieces(), b.s.pieces(), clearMm + 1), gap = m.kind === "overlap" ? 0 : m.gapMm;
      const [ea, eb] = [elements[a.id], elements[b.id]];
      // Two pieces of one system pass as close as they were drawn; through each other they never do.
      if (gap > 0 && gap >= clearMm - 1e-6 || isPiece(ea) && isPiece(eb) && ea.systemId === eb.systemId && gap > 0) continue;
      out.push({ ids: [a.id, b.id], key: `own|${[a.id, b.id].sort().join("|")}`, framing: false, text: gap <= 0 ? "two of the services named run into each other" : "two of the services named are closer than the clearance stated" });
    }
  });
  return { conflicts: out, boxes: shapes.map((s) => s.box) };
}

interface Neighborhood {
  readonly around: Around;
  readonly barriersTo: (to: P3) => ReturnType<typeof barriersOf>;
  readonly rated: ReadonlyMap<string, string>;
}
interface Work extends Neighborhood { readonly forPlacement: (boxes: readonly Aabb[]) => Neighborhood; readonly before: ModelState; readonly own: readonly string[]; readonly clearMm: number; readonly reach: number; readonly least: number | null; readonly rules: readonly HoleRule[] | undefined; readonly was: ReadonlySet<string>; readonly signature: string; readonly ratedNow: ReadonlySet<string> }
interface Read { readonly nearby: Neighborhood; readonly checkedProjectRules: boolean; readonly ids: readonly string[]; readonly conflicts: readonly BuiltConflict[]; readonly contacts: readonly ServiceContact[]; readonly notes: readonly string[] }
const same = (c: BuiltConflict) => `${c.framing ? "f" : "o"}|${c.key}`;

/** The named networks as they are in a changed model: what was there and still is, and what came in their place. */
function ownNow(before: ModelState, after: ModelState, own: readonly string[]): string[] {
  const mine = new Set(own);
  return [...own.filter((id) => after.elements[id]), ...Object.keys(after.elements).filter((id) => !before.elements[id] && !mine.has(id) && isPiece(after.elements[id]))].sort();
}

function readNetwork(w: Work, model: ModelState, full: boolean): Read {
  const { before } = w, ids = ownNow(before, model, w.own), mine = new Set(ids);
  const conflicts: BuiltConflict[] = [], notes = new Set<string>();
  // What the kernel carried along that wasn't named.
  for (const [id, e] of Object.entries(model.elements)) {
    const old = before.elements[id];
    if (!e || old === e || mine.has(id) || !old) continue;
    if (e.kind === "part" && old.kind === "part" && (Math.hypot(e.position.x - old.position.x, e.position.y - old.position.y) > 0.01 || Math.abs(e.offsetMm - old.offsetMm) > 0.01 || e.rotationDeg !== old.rotationDeg)) conflicts.push({ ids: [], key: `moves|${id}`, framing: false, text: `it would move ${id}, which stays where it is` });
    else if (isPiece(e) && isPiece(old)) conflicts.push({ ids: [], key: `moves|${id}`, framing: false, text: `it would change ${id}, of a system that isn't named: name it in \`of\` to move them together` });
  }
  for (const id of Object.keys(before.elements)) if (!model.elements[id] && !w.own.includes(id)) conflicts.push({ ids: [], key: `gone|${id}`, framing: false, text: `it would remove ${id}` });
  if (signature(model.elements, ids) !== w.signature) conflicts.push({ ids: [], key: "joints", framing: false, text: "it would take a branch, a riser or a unit off its network" });
  const own = ownMeetings(model.elements, ids, w.clearMm);
  conflicts.push(...fallProblems(model.elements, ids, w.least, before.elements).map((p) => ({ ...p, framing: false })), ...own.conflicts);
  const nearby = w.forPlacement(own.boxes);
  const read = readBuilt({ model, ids }, nearby.around, w.clearMm, w.rules, full);
  conflicts.push(...read.found);
  for (const c of read.contacts) {
    const wall = nearby.rated.get(c.hostId);
    if (wall && !w.ratedNow.has(wall)) conflicts.push({ ids: [c.serviceId], key: `rated|${wall}`, framing: false, text: `it would go through ${wall}, a rated wall it doesn't go through now` });
  }
  const at = new Map<string, BuiltConflict>();
  // What it met before and isn't framing (a unit it hangs beside, another trade it touches) is told, not held against it.
  for (const c of conflicts) { if (w.was.has(same(c)) && !c.framing) notes.add(`As now: ${c.text}`); else at.set(`${same(c)}|${c.ids.join(",")}`, c); }
  for (const n of read.notes) notes.add(n);
  return { ids, nearby, conflicts: [...at.values()], contacts: read.contacts, checkedProjectRules: read.checkedProjectRules, notes: [...notes] };
}

interface Move { readonly text: string; readonly commands: readonly Command[] }
interface State { readonly model: ModelState; readonly commands: readonly Command[]; readonly changes: readonly string[]; readonly read: Read }

/** The members near a piece that it meets, as boxes in the world. */
function inWay(w: Work, read: Read, id: string): readonly { readonly box: Aabb; readonly flat: boolean; readonly axis: Vec2; readonly truss: boolean }[] {
  const { elements } = w.before;
  const hits = new Map<string, Set<string>>();
  for (const c of read.conflicts) if (c.framing && c.ids.includes(id)) { const [host = "", ...m] = c.key.split("|"); hits.set(host, (hits.get(host) ?? new Set()).add(m.join("|"))); }
  return [...hits].flatMap(([host, members]): { readonly box: Aabb; readonly flat: boolean; readonly axis: Vec2; readonly truss: boolean }[] => {
    const el = elements[host];
    if (!el) return [];
    if (isWoodTruss(elements, el)) { const t = trussPiecesOf(elements, el); return "problem" in t ? [] : [{ box: aabbOfPoints(t.pieces.flatMap((p) => p.solids.flatMap((s) => s.points))), flat: true, axis: { x: 0, y: 0 }, truss: true }]; }
    return cutBoxesOf(elements, el).boxes.filter((b) => members.has(b.key)).map((b) => ({ box: aabbOfPoints(boxSolid(b).points), flat: Math.abs(b.d.z) > 0.5, axis: { x: b.l.x, y: b.l.y }, truss: false }));
  });
}

/** The walls, floors, ceilings and roofs near, as solids: a service stays on its side of them, and in the wall it runs in. */
function barriersOf(elements: Elements, near: Aabb): readonly { readonly wall: boolean; readonly solids: readonly Convex[] }[] {
  return ["wall", "slab", "ceiling", "roof"].flatMap((kind) => elementsOfKind(elements, kind as "wall")).flatMap((e) => {
    const shape = elementShape(elements, e, () => null);
    return shape && aabbOverlap(shape.box, near) ? [{ wall: e.kind === "wall", solids: shape.pieces() }] : [];
  });
}
type P3 = { readonly x: number; readonly y: number; readonly z: number };
const inside = (s: Convex, p: P3) => s.normals.every((n) => { const v = n.x * p.x + n.y * p.y + n.z * p.z, all = s.points.map((q) => n.x * q.x + n.y * q.y + n.z * q.z); return v > Math.min(...all) && v < Math.max(...all); });
/** Whether a piece would pass through a barrier, leave the wall it runs in, or come out from under or over the building, on its way from one place to the other. */
function leavesItsSide(w: Work, from: P3, to: P3): boolean {
  const barriers = w.barriersTo(to);
  const covered = (p: P3) => barriers.some((b) => !b.wall && b.solids.some((s) => { const zs = s.points.map((q) => q.z); return inside(s, { ...p, z: (Math.min(...zs) + Math.max(...zs)) / 2 }); }));
  if (covered(from) && !covered(to)) return true;
  const long = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z), steps = Math.max(1, Math.ceil(long / 8));
  const lerp = (t: number): P3 => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t });
  return barriers.some(({ wall, solids }) => solids.some((s) => {
    if (inside(s, from)) return wall && !solids.some((o) => inside(o, to));
    // Coming to rest in one is a clash, which is measured.
    if (inside(s, to)) return false;
    for (let i = 1; i < steps; i++) if (inside(s, lerp(i / steps))) return true;
    return false;
  }));
}

/** What could be tried for one piece that meets something, nearest first. */
function movesFor(w: Work, state: State, id: string): Move[] {
  const { model, read } = state, { elements } = model, units = unitSystemOf(model), say = (v: number) => fineLengthText(Math.abs(v), units);
  const el = elements[id];
  const runs = el?.kind === "run_segment" ? [el] : isPiece(el) ? joinedTo(elements, el).flatMap((n) => { const e = elements[n]; return e?.kind === "run_segment" ? [e] : []; }) : [];
  const out: { readonly cost: number; readonly move: Move }[] = [];
  const prefix = (what: unknown) => `net-${digest([w.signature, state.commands, id, what])}`;
  const add = (cost: number, text: string, commands: readonly Command[]) => out.push({ cost, move: { text, commands } });
  for (const run of runs) {
    const body = serviceBodyOf(elements, run), base = elevationOf(elements, run), gravity = gravityOf(elements, run);
    if (run.flex || !body?.line) continue;
    const system = elements[run.systemId], name = `${system?.kind === "mep_system" ? system.name : "the run"}`;
    const [halfW, halfH] = [body.line.w / 2, body.line.h / 2];
    // An elbow or tee is fatter than its pipe, and it is what comes nearest once the run has moved.
    const swell = Math.max(0, ...joinedTo(elements, run).map((n) => {
      const e = elements[n], box = e?.kind === "run_fitting" && !e.host ? elementShape(elements, e, () => null)?.box : undefined;
      return box ? Math.min(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2 - Math.min(halfW, halfH) : 0;
    }));
    const keep = w.clearMm + 1 + swell;
    const blocks = inWay(w, read, id);
    const others = read.conflicts.filter((c) => !c.framing && c.ids.includes(id)).flatMap((c) => {
      const other = c.key.startsWith("body|") ? c.key.slice(5) : c.key.startsWith("own|") ? c.key.slice(4).split("|").find((k) => k !== id) : undefined;
      const known = w.around.bodies.find((b) => b.id === other);
      if (known) return [aabbOfPoints(known.pieces.flatMap((p) => p.points))];
      const e = other ? elements[other] : undefined, s = e && elementShape(elements, e, () => null);
      return s ? [s.box] : [];
    });
    const L = planLength(run), plumb = isPlumbRiserSegment(run) || L < 1;
    const u: Vec2 = plumb ? { x: 1, y: 0 } : { x: (run.end.x - run.start.x) / L, y: (run.end.y - run.start.y) / L }, v: Vec2 = { x: -u.y, y: u.x };
    // To the side: past each edge of what is in the way, and to the middle of a stud or plate's width.
    const middle: P3 = { x: (run.start.x + run.end.x) / 2, y: (run.start.y + run.end.y) / 2, z: base + (run.start.z + run.end.z) / 2 };
    const shift = (dir: Vec2, half: number) => {
      const here = run.start.x * dir.x + run.start.y * dir.y, far = new Set<number>();
      for (const { box, truss } of [...blocks, ...others.map((box) => ({ box, truss: false }))]) {
        if (truss) continue;
        const ends = [box.min.x * dir.x, box.max.x * dir.x], ends2 = [box.min.y * dir.y, box.max.y * dir.y];
        const lo = Math.min(...ends) + Math.min(...ends2), hi = Math.max(...ends) + Math.max(...ends2);
        for (const t of [lo - half - keep, hi + half + keep, ...(hi - lo > 2 * half + 2 ? [(lo + hi) / 2] : [])]) far.add(Math.round((t - here) * 10) / 10);
      }
      return [...far].filter((d) => Math.abs(d) > 0.5 && Math.abs(d) <= w.reach && !leavesItsSide(w, middle, { x: middle.x + dir.x * d, y: middle.y + dir.y * d, z: middle.z }));
    };
    if (plumb) {
      const riser = collectRiserElements(elements, run.id).elementIds;
      if (riser.length) for (const dir of [u, v]) for (const d of shift(dir, dir === u ? halfW : halfH)) add(Math.abs(d), `Move the riser of ${name} ${say(d)} in plan`, [{ type: "move_elements", ids: [...riser], delta: { x: dir.x * d, y: dir.y * d } } as Command]);
      continue;
    }
    for (const d of shift(v, halfW)) add(Math.abs(d), `Move a run of ${name} ${say(d)} to the side, with its branches`, [{ type: "move_elements", ids: [run.id], delta: { x: v.x * d, y: v.y * d } } as Command]);
    // Up or down: the member's middle, a truss's open web, or clear past it.
    const mid = middle.z, swing = halfH + Math.abs(run.end.z - run.start.z) / 2;
    const heights = new Set<number>();
    for (const { box, flat, truss } of [...blocks, ...others.map((box) => ({ box, flat: false, truss: false }))]) {
      heights.add(box.min.z - swing - keep);
      heights.add(box.max.z + swing + keep);
      if (flat) for (const s of truss ? [0.25, 0.375, 0.5, 0.625, 0.75] : [0.5]) heights.add(box.min.z + (box.max.z - box.min.z) * s);
    }
    const lifts = [...heights].map((z) => Math.round((z - mid) * 10) / 10).filter((d) => Math.abs(d) > 0.5 && Math.abs(d) <= w.reach && !leavesItsSide(w, middle, { ...middle, z: middle.z + d }));
    if (lifts.length) {
      // Everything at its height that is joined to it without a riser between goes with it.
      const level = new Set<string>([run.id]), queue = [run.id as string];
      for (let k = queue.pop(); k !== undefined; k = queue.pop()) for (const n of elements[k] ? joinedTo(elements, elements[k] as BimElement) : []) {
        const o = elements[n];
        if (!isPiece(o) || o.systemId !== run.systemId || level.has(n) || o.kind === "run_segment" && isPlumbRiserSegment(o)) continue;
        level.add(n); queue.push(n);
      }
      const set = collectHeightChange(elements, [...level]).elementIds;
      for (const d of lifts) add(Math.abs(d) * 1.1, `${d > 0 ? "Raise" : "Lower"} the level part of ${name} ${say(d)}`, [{ type: "move_elements", ids: [...set], delta: { x: 0, y: 0 }, dzMm: d } as Command]);
    }
    if (gravity) { if (run.branches.length) continue; } else if (blocks.length) {
      // Past it and back: what hangs off that length goes with it.
      const along = blocks.flatMap(({ box }) => [box.min, box.max, { x: box.min.x, y: box.max.y }, { x: box.max.x, y: box.min.y }].map((p) => (p.x - run.start.x) * u.x + (p.y - run.start.y) * u.y));
      const room = 2 * Math.max(halfW, halfH) + keep + 4 * 25.4;
      const from = Math.max(Math.min(...along) - room, 1), to = Math.min(Math.max(...along) + room, L - 1);
      if (from > room && to < L - room && to - from > 2 * room) for (const d of lifts) add(Math.abs(d) * 2 + 400, `${d > 0 ? "Lift" : "Drop"} ${say(to - from)} of ${name} by ${say(d)}, with the branches on it`, [{ type: "change_elevation", idPrefix: prefix(["ce", d]), segmentId: run.id, fromMm: Math.round(from), toMm: Math.round(to), elevationMm: Math.round((mid + d - base) * 10) / 10, style: "90" } as Command]);
    }
  }
  return out.sort((a, b) => a.cost - b.cost).map((o) => o.move);
}

/** Another way for the piece of a run between two branches, by the one-run search. */
function detours(ctx: ScriptContext, w: Work, state: State, id: string, spec: NetworkRoutesSpec): Move[] {
  const run = state.model.elements[id];
  if (run?.kind !== "run_segment" || run.flex || isPlumbRiserSegment(run)) return [];
  const { elements } = state.model, L = planLength(run);
  const u = { x: (run.end.x - run.start.x) / L, y: (run.end.y - run.start.y) / L };
  const at = (p: Vec2) => (p.x - run.start.x) * u.x + (p.y - run.start.y) * u.y;
  let model = state.model, commands: Command[] = [], target = run.id as string;
  if (run.branches.length) {
    const boxes = inWay(w, state.read, id).map((b) => b.box);
    if (boxes.length === 0) return [];
    const mid = boxes.map((b) => at({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 })).sort((a, b) => a - b);
    const taps = run.branches.flatMap((b) => { const e = elements[b]; return e?.kind === "run_fitting" ? [at(e.position)] : []; }).sort((a, b) => a - b);
    const first = mid[0] ?? 0;
    const lo = Math.max(0, ...taps.filter((t) => t < first)), hi = Math.min(L, ...taps.filter((t) => t >= first));
    const room = 200, prefix = `net-${digest([w.signature, state.commands, id, "split"])}`;
    if (hi - lo < 900) return [];
    // From the far end first, so the first cut's distance still holds.
    if (hi < L - 1) commands.push({ type: "split_run", idPrefix: `${prefix}b`, segmentId: run.id, atMm: Math.round(hi - room) });
    if (lo > 1) commands.push({ type: "split_run", idPrefix: `${prefix}a`, segmentId: run.id, atMm: Math.round(lo + room) });
    const cut = build(model, commands);
    if ("refused" in cut) return [];
    const middle = Object.values(cut.model.elements).find((e): e is Run => e?.kind === "run_segment" && (e.id === run.id || !elements[e.id]) && e.branches.length === 0 && at(e.start) <= first && at(e.end) >= first);
    if (!middle) return [];
    model = cut.model; target = middle.id;
  }
  const piece = model.elements[target];
  if (piece?.kind !== "run_segment" || planLength(piece) < 300) return [];
  const drain = gravityOf(model.elements, piece) === "drainage";
  const found = searchRun(ctx, model, { spec: { run: target, clearance: spec.clearance, ...(spec.minSlope ? { minSlope: spec.minSlope } : {}) }, clearMm: w.clearMm, reach: w.reach, maxBends: 6, maxRoutes: 3, rules: w.rules, most: 12 });
  const units = unitSystemOf(model), system = model.elements[piece.systemId];
  return found.suggestions.map((s) => {
    const points = s.points.map((p) => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm"), z: measureIn(p.height, "mm") }));
    const slope = drain ? ((piece.start.z - piece.end.z) / measureIn(s.length, "mm")) * 12 : null;
    return { text: `Take ${fineLengthText(planLength(piece), units)} of ${system?.kind === "mep_system" ? system.name : "the run"} another way (${s.through.replace("_", " ")}, ${s.bends} bends)`, commands: [...commands, ...commandsFor(model, piece, points, `net-${digest([w.signature, state.commands, target, points])}`, slope)] };
  });
}

/** Everything the answer rests on: the networks, the framing near them, and what else is near. */
function basisOf(w: Pick<Work, "before" | "own" | "around">): string {
  const { elements } = w.before;
  return digest([
    w.own.map((id) => { const e = elements[id]; return e?.kind === "run_segment" ? [id, e.start, e.end, e.size, e.insulation ?? null, e.links, e.branches, e.flex ?? null, elevationOf(elements, e)] : e?.kind === "run_fitting" ? [id, e.position, e.ports.map((p) => [p.id, p.position, p.link ?? null])] : id; }),
    w.around.hosts.map((id) => [id, contactHostState(elements, id)]),
    // Left out when nothing linked is near, so an answer worked out without links still holds.
    ...(w.around.linkedNear.length ? [w.around.linkedNear] : []),
    w.around.bodies.map((b) => { const { min, max } = aabbOfPoints(b.pieces.flatMap((p) => p.points)); return [b.id, [min.x, min.y, min.z, max.x, max.y, max.z].map((v) => Math.round(v))]; }).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
  ]);
}

const containsPoint = (box: Aabb, p: P3) =>
  p.x >= box.min.x && p.y >= box.min.y && p.z >= box.min.z && p.x <= box.max.x && p.y <= box.max.y && p.z <= box.max.z;

function workOf(ctx: ScriptContext, model: ModelState, spec: NetworkRoutesSpec, helper: string): Work & { readonly now: Read; readonly infos: readonly NetworkInfo[]; readonly basis: (saved?: string) => string } {
  const { elements } = model, own = named(elements, spec.of, helper);
  const clearMm = lengthMm(spec.clearance, "clearance"), reach = spec.reach ? lengthMm(spec.reach, "reach") : 4 * 304.8;
  const pieces = own.map((id) => elements[id]).filter(isPiece);
  const boxes = pieces.flatMap((e) => { const s = elementShape(elements, e, () => null); return s ? [s.box] : []; });
  if (boxes.length === 0) throw new ScriptRunError(`${helper}: none of these runs has a shape that can be measured.`);
  const all = aabbOfPoints(boxes.flatMap((b) => [b.min, b.max]));
  const near: Aabb = { min: { x: all.min.x - reach, y: all.min.y - reach, z: all.min.z - reach }, max: { x: all.max.x + reach, y: all.max.y + reach, z: all.max.z + reach } };
  // A move is bounded by reach, but several moves can leave the original neighborhood.
  // Measure the proposed geometry against the original obstacles, excluding the original network.
  const neighborhood = (box: Aabb): Neighborhood => {
    const around = aroundOf(ctx, model, pieces, box, clearMm);
    const rated = new Map(around.hosts.flatMap((id) => { const h = elements[id], wall = h && isWoodFramingSet(h) ? elements[cutBoxesOf(elements, h).wallId ?? ""] : undefined; return wall && isRatedWall(elements, wall) ? [[id, wall.id as string] as const] : []; }));
    // The next step can cross a wall just outside this placement even if both ends are clear.
    const barriers = barriersOf(elements, box);
    const barriersTo = (to: P3) => containsPoint(box, to) ? barriers : barriersOf(elements, aabbOfPoints([box.min, box.max, to]));
    return { around, rated, barriersTo };
  };
  const initial = neighborhood(near);
  let measured = near;
  const forPlacement = (placed: readonly Aabb[]): Neighborhood => {
    if (placed.every(({ min, max }) => containsPoint(near, min) && containsPoint(near, max))) return initial;
    const box = aabbOfPoints([near.min, near.max, ...placed.flatMap((b) => [b.min, b.max])]);
    measured = aabbOfPoints([measured.min, measured.max, box.min, box.max]);
    return neighborhood(box);
  };
  const first: Work = { before: model, own, ...initial, forPlacement, clearMm, reach, least: spec.minSlope ? slopeInPerFt(spec.minSlope) : null, rules: spec.holeRules ? holeRuleRows(helper, spec.holeRules) : undefined, was: new Set(), signature: signature(elements, own), ratedNow: new Set(initial.rated.values()) };
  const now = readNetwork(first, model, true);
  // With the framing to clear, what else it met before is told and left. With none, that is what there is to clear.
  const framed = now.conflicts.some((c) => c.framing);
  const work: Work = { ...first, was: new Set(now.conflicts.filter((c) => (c.key.startsWith("slope|") ? first.least === null : framed || c.key.startsWith("fall|"))).map(same)), ratedNow: new Set(now.contacts.flatMap((c) => { const wall = initial.rated.get(c.hostId); return wall ? [wall] : []; })) };
  const infos = [...new Set(pieces.map((p) => p.systemId))].map((id): NetworkInfo => {
    const mine = pieces.filter((p) => p.systemId === id), runs = mine.filter((p): p is Run => p.kind === "run_segment"), system = elements[id], groups = groupsOf(elements, mine.map((p) => p.id));
    return {
      system: id, name: system?.kind === "mep_system" ? system.name : id, gravity: runs[0] !== undefined && gravityOf(elements, runs[0]) !== null,
      runs: runs.length, risers: runs.filter(isPlumbRiserSegment).length, fittings: mine.length - runs.length, flexible: runs.filter((r) => r.flex).length,
      equipment: [...new Set(groups.flatMap((g) => g.parts.map((p) => p.split(":")[0] ?? "")))].sort(), openEnds: groups.reduce((s, g) => s + g.open, 0), length: len(runs.reduce((s, r) => s + runLength(r), 0)),
    };
  });
  // The suggestions share one basis. Keep the bounds of the search with it so replay can
  // re-read outlying placements, including a moved obstacle that still leaves enough space.
  const basis = (saved?: string) => {
    let box = measured;
    if (saved !== undefined && saved.includes(",")) {
      const coords = saved.split(",").slice(1).map(Number);
      if (coords.length !== 6 || !coords.every(Number.isFinite)) return "";
      const [x0 = NaN, y0 = NaN, z0 = NaN, x1 = NaN, y1 = NaN, z1 = NaN] = coords;
      box = { min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } };
      if (!containsPoint(box, near.min) || !containsPoint(box, near.max)) return "";
    }
    if (box === near) return basisOf(work);
    const around = aroundOf(ctx, model, pieces, box, clearMm);
    const { min, max } = box;
    return [digest([box, basisOf({ before: model, own, around })]), min.x, min.y, min.z, max.x, max.y, max.z].join(",");
  };
  return { ...work, now, infos, basis };
}

/** An end with nothing on it that has moved: what goes on there has to follow. */
function openEndsMoved(before: Elements, after: Elements, own: readonly string[]): number {
  let n = 0;
  for (const id of own) {
    const a = before[id], b = after[id];
    if (a?.kind !== "run_segment" || b?.kind !== "run_segment") continue;
    for (const end of ["start", "end"] as const) if (!a.links[end] && !b.links[end] && Math.hypot(a[end].x - b[end].x, a[end].y - b[end].y, a[end].z - b[end].z) > 1) n++;
  }
  return n;
}
function candidateOf(w: Work & { readonly now: Read }, s: State): NetworkRouteCandidate {
  const units = unitSystemOf(w.before), runs = (els: Elements, ids: readonly string[]) => ids.flatMap((id) => { const e = els[id]; return e?.kind === "run_segment" ? [e] : []; });
  const total = (els: Elements, ids: readonly string[]) => runs(els, ids).reduce((t, r) => t + runLength(r), 0), fittings = (els: Elements, ids: readonly string[]) => ids.filter((id) => els[id]?.kind === "run_fitting").length;
  const holesIn = (r: Read) => r.contacts.filter((c) => c.class === "permitted" && !c.supplier).length;
  const added = total(s.model.elements, s.read.ids) - total(w.before.elements, w.own), moreFittings = fittings(s.model.elements, s.read.ids) - fittings(w.before.elements, w.own), holes = holesIn(s.read), more = holes - holesIn(w.now);
  const drains = runs(s.model.elements, s.read.ids).filter((r) => gravityOf(s.model.elements, r) === "drainage" && !isPumpedSegment(r) && !isPlumbRiserSegment(r) && planLength(r) >= 300);
  const open = openEndsMoved(w.before.elements, s.model.elements, w.own);
  const framed = [...new Set(s.read.contacts.filter((c) => c.class === "permitted" && !c.supplier).map((c) => c.hostId))];
  return {
    rank: null, changes: s.changes, because: `${added >= 0 ? `${fineLengthText(added, units)} more` : `${fineLengthText(-added, units)} less`} run, ${moreFittings} more fitting${moreFittings === 1 ? "" : "s"}, ${holes} hole${holes === 1 ? "" : "s"} in the framing`,
    addedLength: len(added), addedFittings: moreFittings, holes, addedHoles: more, leastSlopeInPerFt: drains.length ? Math.round(Math.min(...drains.map(pitch)) * 1000) / 1000 : null,
    reasons: [...new Set(s.read.conflicts.map((c) => c.text))].slice(0, 6), contacts: s.read.contacts.map(contactInfo),
    notes: [
      ...(framed.length ? [`For the framer: ${holes} hole${holes === 1 ? "" : "s"} to bore, in ${framed.length} framing set${framed.length === 1 ? "" : "s"}. The members are not changed.`] : []),
      ...(w.now.contacts.length && !s.read.contacts.length ? ["It leaves the framing it was in: where it shows, it needs a soffit or a finish."] : []),
      ...(open ? [`${open} open end${open === 1 ? " moves" : "s move"}: what is still to be joined there follows.`] : []), ...s.read.notes,
    ],
    commands: s.commands,
  };
}

const size = (e: BimElement | undefined) => (e?.kind === "run_segment" ? ("nominalMm" in e.size ? e.size.nominalMm : "diameter" in e.size ? e.size.diameter : "tradeSizeMm" in e.size ? e.size.tradeSizeMm : Math.max(e.size.width, e.size.height)) : 0);

export const serviceNetworks = {
  suggestNetworkRoutes(ctx: ScriptContext, spec: NetworkRoutesSpec): NetworkRouteSuggestions {
    const helper = "structural.suggestNetworkRoutes";
    if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper} needs { of, clearance }.`);
    assertKnownOptions(spec, OPTIONS, helper);
    if (!spec.clearance) throw new ScriptRunError(`${helper}: state the clearance to keep, like units.in(1). There is no default.`);
    const maxRoutes = whole(spec.maxRoutes, 3, 1, 8, "maxRoutes"), maxTries = whole(spec.maxTries, 80, 5, 400, "maxTries");
    return onCompleteWorking(ctx, helper, (model) => {
      const w = workOf(ctx, model, spec, helper), { now } = w, units = unitSystemOf(model);
      const wrong = now.conflicts.filter((c) => (c.key.startsWith("slope|") ? w.least !== null : !c.key.startsWith("fall|")));
      const allowed = [...new Map(now.contacts.filter((c) => c.class !== "intended").map((c) => { const k = allowsOf(c); return [`${k}|${c.role}`, { member: `${c.role.replace(/_/g, " ")} ${c.size}`.trim(), allows: ALLOWS[k] ?? "" }] as const; })).values()];
      const limits = (tried: number, more: readonly string[] = []) => [
        `${tried} of at most ${maxTries} layouts were built and measured, in steps of one move, keeping the best ${BEAM} each time and at most ${DEPTH} steps deep. Another layout may be shorter, or clear where these aren't.`,
        `Another line round was searched for at most ${LINE_SEARCHES} pieces.`, `Nothing moved more than ${fineLengthText(w.reach, units)} in one step.`, ...CANT, ...more, ...routeLinkLimits(ctx, w.around.unreadLinks),
      ];
      const common = { networks: w.infos, conflicts: wrong.map((c) => ({ elements: c.ids, text: c.text })), allowed, spec };
      if (wrong.length === 0) return { ...common, basis: w.basis(), status: "not_needed", message: "These services are clear where they are.", suggestions: [], rejected: [], limits: limits(0) };

      const start: State = { model, commands: [], changes: [], read: { ...now, conflicts: wrong } };
      const key = (s: State) => digest(s.read.ids.map((id) => { const e = s.model.elements[id]; return e?.kind === "run_segment" ? [e.start, e.end] : e?.kind === "run_fitting" ? e.position : null; }));
      // Two ways within half an inch of each other are one.
      const place = (p: { readonly x: number; readonly y: number; readonly z: number }) => [p.x, p.y, p.z].map((v) => Math.round(v / 12.7));
      const distinct = (states: readonly State[]) => [...new Map(states.map((s) => [digest(s.read.ids.map((id) => { const e = s.model.elements[id]; return e?.kind === "run_segment" ? [place(e.start), place(e.end)] : null; })), s] as const).reverse()).values()].reverse();
      const seen = new Set<string>([key(start)]), clear: State[] = [], misses: State[] = [];
      let beam: State[] = [start], tried = 0, searches = 0;
      const stuck = new Set<string>();
      for (let depth = 0; depth < DEPTH && beam.length && tried < maxTries && distinct(clear).length < maxRoutes; depth++) {
        const next: State[] = [];
        const share = Math.max(4, Math.ceil((maxTries - tried) / (beam.length * (depth === 0 ? 2 : 1))));
        for (const state of beam) {
          // Drains first, since they have the least room to move, then the largest.
          const order = [...new Set(state.read.conflicts.flatMap((c) => c.ids))].filter((id) => state.model.elements[id]).sort((a, b) => {
            const [ea, eb] = [state.model.elements[a], state.model.elements[b]], g = (e: BimElement | undefined) => (isPiece(e) && gravityOf(state.model.elements, e) === "drainage" ? 0 : 1);
            return g(ea) - g(eb) || size(eb) - size(ea) || (a < b ? -1 : 1);
          });
          let spent = 0;
          for (const id of order.slice(0, 3)) {
            const easy = movesFor({ ...w, ...state.read.nearby }, state, id);
            const line = searches < (clear.length ? 1 : LINE_SEARCHES) && spent < share && tried < maxTries;
            if (line) searches++;
            const moves = [...easy, ...(line ? detours(ctx, w, state, id, spec) : [])];
            if (moves.length === 0) stuck.add(id);
            for (const move of moves) {
              if (tried >= maxTries || spent >= share) break;
              const built = build(state.model, move.commands);
              if ("refused" in built) continue;
              tried++; spent++;
              let read = readNetwork(w, built.model, false);
              // A pre-existing contact can be set aside after readBuilt skipped
              // the project checks. Only that case still needs the full read.
              if (!read.checkedProjectRules && read.conflicts.length === 0) read = readNetwork(w, built.model, true);
              const s: State = { model: built.model, commands: [...state.commands, ...move.commands], changes: [...state.changes, move.text], read };
              const k = key(s);
              if (seen.has(k)) continue;
              seen.add(k);
              if (read.conflicts.length === 0) clear.push(s);
              // A step that can't be taken back (a joint lost, a unit moved) goes no further.
              else if (read.conflicts.some((c) => /^(moves|gone)\||^joints$/.test(c.key))) misses.push(s);
              else { next.push(s); misses.push(s); }
            }
          }
        }
        next.sort((a, b) => a.read.conflicts.length - b.read.conflicts.length || a.commands.length - b.commands.length);
        // A step has to help: the same number of conflicts, moved about, is no progress past the first two.
        const best = beam[0]?.read.conflicts.length ?? 0;
        beam = next.filter((s) => s.read.conflicts.length < best || depth < 2).slice(0, BEAM);
      }
      const mm = (m: Measure) => measureIn(m, "mm");
      // Half a foot of run either way is no reason to move more things, or to move them further.
      const about = (c: NetworkRouteCandidate) => Math.round(mm(c.addedLength) / 152.4);
      const shifted = (c: NetworkRouteCandidate) => c.commands.reduce((t, k) => t + (k.type === "move_elements" ? Math.hypot(k.delta.x, k.delta.y) + Math.abs(k.dzMm ?? 0) : 0), 0);
      const left = (c: NetworkRouteCandidate) => c.notes.filter((n) => n.startsWith("As now: ")).length;
      const ranked = distinct(clear).map((s) => candidateOf(w, s)).sort((a, b) => left(a) - left(b) || about(a) - about(b) || a.addedFittings - b.addedFittings || a.changes.length - b.changes.length || shifted(a) - shifted(b) || a.holes - b.holes).slice(0, maxRoutes).map((c, i) => ({ ...c, rank: i + 1 }));
      const rejected = misses.sort((a, b) => a.read.conflicts.length - b.read.conflicts.length || a.commands.length - b.commands.length).slice(0, 6).map((s) => candidateOf(w, s));
      const flexible = [...stuck].filter((id) => { const e = model.elements[id]; return e?.kind === "run_segment" && e.flex; });
      const told = limits(tried, [...(flexible.length ? [`${flexible.length} flexible run${flexible.length === 1 ? " meets" : "s meet"} something and can't be moved on ${flexible.length === 1 ? "its" : "their"} own.`] : []), ...(tried >= maxTries ? [`The search stopped at ${maxTries} layouts (maxTries).`] : [])]);
      const [top] = ranked;
      return {
        ...common, basis: w.basis(), suggestions: ranked, rejected, limits: told, status: top ? "found" : "none_found",
        message: top ? `${ranked.length} clear way${ranked.length === 1 ? "" : "s"}, of ${tried} layouts tried. The first: ${top.changes.join("; ")} (${top.because}). Nothing was changed.`
          : `No clear way was found in ${tried} layouts, which doesn't show that none exists.${rejected[0] ? ` The nearest miss: ${rejected[0].reasons[0]?.replace(/\.$/, "")}.` : ""} A wider reach, more tries, a smaller clearance or a moved unit may open one. An opening in the framing is the structural engineer's to give.`,
      };
    });
  },

  /**
   * Makes a suggested change, as one set of edits in this script's preview for a person to approve, then reads the whole
   * network again. Refused when the services, the framing or anything near has changed since, or when it isn't clear.
   */
  useNetworkRoute(ctx: ScriptContext, from: Pick<NetworkRouteSuggestions, "spec" | "basis">, candidate: Pick<NetworkRouteCandidate, "commands" | "rank">): { readonly pieces: readonly string[]; readonly contacts: readonly ServiceContactInfo[]; readonly notes: readonly string[] } {
    const helper = "structural.useNetworkRoute";
    if (candidate.rank === null) throw new ScriptRunError(`${helper}: that way isn't clear. Pick one of the suggestions.`);
    return withWorkingEdits(ctx, helper, () => {
      const w = onCompleteWorking(ctx, helper, (model) => {
        const work = workOf(ctx, model, from.spec, helper);
        if (typeof from.basis !== "string" || work.basis(from.basis) !== from.basis) throw new ScriptRunError(`${helper}: the services, the framing or something near them has changed since this was suggested. Suggest again.`);
        return work;
      });
      applyRouteEdits(ctx, candidate.commands);
      return onCompleteWorking(ctx, helper, (model) => {
        const read = readNetwork(w, model, true);
        if (read.conflicts.length) throw new ScriptRunError(`${helper}: read again after the change, it isn't clear: ${read.conflicts[0]?.text}. Nothing was changed.`);
        return { pieces: read.ids.filter((id) => model.elements[id] !== w.before.elements[id]), contacts: read.contacts.map(contactInfo), notes: read.notes };
      });
    });
  },
};

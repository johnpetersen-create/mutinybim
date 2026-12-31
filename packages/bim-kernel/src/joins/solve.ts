import { wallSpan } from "../placement/wall-span";
import { ReadIndex, withElementReads } from "../elements/reads";
import { activePackSet, withPackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { phasePairKey, type PhaseStanding } from "../organization/standing";
import { registerRevisionCarry } from "../revision-carry";
import { recordsOfKinds, type ElementChange } from "../store";
import { asElementId, type BimElement, type ElementId, type Vec2, type Wall, type WallEndAttachment } from "../types";
import { DISALLOW_JOIN_KEYS, LINE_JOIN_POINT, type EndCleanup, type LineJoinRow } from "./contract";

/**
 * The join solve (`kernel.line_join`): where line-placed elements meet and
 * how each end is cleaned up. Derived, never stored.
 *
 * An endpoint index per level (a spatial hash of each joinable line's box)
 * is built once per element record and carried to the next revision by
 * moving only the lines that changed, so an edit re-joins only the elements
 * near the edited ends: a query reads one cell. What a row looks up for a line
 * besides its own record (a type, a material, a level) is noted, so a line is
 * asked about again when one of those changes.
 *
 * Each end of a line is one of:
 * - `free`: nothing meets it (or its "Disallow join" value is on);
 * - `butt`: one other end meets it; the higher priority runs to the outer
 *   corner, the lower stops at its inner face (straight continuations stay
 *   as drawn);
 * - `miter`: as butt, both faces cut on the bisector, when both rows allow
 *   it and the higher's default is miter;
 * - `tee`: it stops against another's face, that one running through;
 * - `cross`: three or more meet; the highest priority (and anything in line
 *   with it) runs through, the rest stop at its faces.
 *
 * A view of one phase passes what stands in it (`PhaseStanding`): only those
 * lines meet. One being demolished stops on the ones that stay, which are
 * drawn whole; an end only demolished work meets is `free`, closed on it. The
 * index is the same for every phase; only solved ends are kept per phase, and
 * a phase that tells no two lines apart shares the plain answers.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Ends always meet this close (and up to the thinner one's half width, plus `END_ROUNDING_MM`); an end this close to another's face tees into it. */
export const JOIN_TOLERANCE_MM = 5;
/** Ends drawn exactly half a wall apart are common. A turned import rounds each to 0.1 mm, so they can land this side or that of the reach. */
const END_ROUNDING_MM = 0.5;
const CELL_MM = 4000;
/** A join that would stretch an end further than this many widths is drawn as a butt instead (a very sharp angle). */
const MAX_REACH_WIDTHS = 4;
const MAX_DEPTH = 64;

interface JoinLine {
  readonly id: string;
  readonly kind: string;
  readonly start: Vec2;
  readonly end: Vec2;
  readonly widthMm: number;
  readonly levelId: string;
}

interface Layer {
  readonly parent: Layer | null;
  readonly lines: ReadonlyMap<string, JoinLine | null>;
  readonly cells: ReadonlyMap<string, readonly string[]>;
  readonly depth: number;
  /** Lines whose answers in `parent` no longer hold here. Every other answer is read from there. */
  readonly stale: ReadonlySet<string>;
  readonly priorities: Map<string, number>;
  readonly solved: Map<string, LineJoins>;
  /** The phases its lines were ever built and demolished in, by `phasePairKey`. */
  readonly phases: ReadonlyMap<string, BimElement>;
  /** Per `PhaseStanding.key`: the solved ends in that phase, or null when it tells none of the lines apart (use `solved`). */
  readonly standing: Map<string, Map<string, LineJoins> | null>;
  readonly looked: LookedUp;
}

/**
 * The records the rows looked up for each line, in any revision made from the
 * one it was built for. It only grows, since an undone edit can be read again:
 * a line asked about once too often gives the same line and priority as before.
 */
class LookedUp {
  private readonly index = new ReadIndex();
  private readonly cuts = new Map<string, Set<string>>();

  /** A mixed-width continuation can depend on the other end of its neighbor. */
  watchCut(arm: string, reader: string): void {
    const readers = this.cuts.get(arm);
    if (readers) readers.add(reader);
    else this.cuts.set(arm, new Set([reader]));
  }

  staleCuts(stale: Set<string>): void {
    if (!this.cuts.size) return;
    // Only direct reads: the opposite-end probe itself never probes again.
    for (const id of [...stale]) for (const reader of this.cuts.get(id) ?? NONE) stale.add(reader);
  }

  /** What `work` finds out about a line, noting the records it reads. */
  note<T>(id: string, elements: Elements, work: (elements: Elements) => T): T {
    const { result, reads } = withElementReads(elements, work);
    this.index.add(id, reads);
    return result;
  }

  /** The lines whose row looked up any of what changed. */
  touchedBy(changes: readonly ElementChange[]): ReadonlySet<string> {
    return this.index.touchedBy(changes);
  }
}

type Table = ReadonlyMap<string, LineJoinRow>;
const NONE: readonly string[] = Object.freeze([]);

const tableOf = (set: PackSet): Table => new Map(set.items(LINE_JOIN_POINT).map((r) => [r.kind, r] as const));
const tableIn = (set: PackSet): Table => set.memo("kernel.line_join#table", tableOf);

function lineOf(row: LineJoinRow, el: BimElement, elements: Elements, looked?: LookedUp): JoinLine | null {
  const l = looked ? looked.note(el.id, elements, (view) => row.line(el, view)) : row.line(el, elements);
  if (!l || !Number.isFinite(l.start.x + l.start.y + l.end.x + l.end.y + l.widthMm)) return null;
  if (Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y) < 1e-6) return null;
  // Past the safe integers, adding 1 changes nothing: going through the cells of a line that far off never ends. It joins nothing.
  if (![l.start.x, l.start.y, l.end.x, l.end.y].every((mm) => Math.abs(mm) < Number.MAX_SAFE_INTEGER)) return null;
  return { id: el.id, kind: el.kind, start: l.start, end: l.end, widthMm: Math.max(0, l.widthMm), levelId: l.levelId };
}

function priorityIn(row: LineJoinRow, el: BimElement, elements: Elements, looked: LookedUp): number {
  const p = looked.note(el.id, elements, (view) => row.priority(el, view));
  return Number.isFinite(p) ? p : 0;
}

function cellKeys(line: JoinLine): string[] {
  const pad = line.widthMm / 2 + JOIN_TOLERANCE_MM;
  const x0 = Math.floor((Math.min(line.start.x, line.end.x) - pad) / CELL_MM);
  const x1 = Math.floor((Math.max(line.start.x, line.end.x) + pad) / CELL_MM);
  const y0 = Math.floor((Math.min(line.start.y, line.end.y) - pad) / CELL_MM);
  const y1 = Math.floor((Math.max(line.start.y, line.end.y) + pad) / CELL_MM);
  const out: string[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${line.levelId}|${x}|${y}`);
  return out;
}

function pointKey(levelId: string, p: Vec2): string {
  return `${levelId}|${Math.floor(p.x / CELL_MM)}|${Math.floor(p.y / CELL_MM)}`;
}

function lookupLine(layer: Layer, id: string): JoinLine | null {
  for (let l: Layer | null = layer; l; l = l.parent) {
    const hit = l.lines.get(id);
    if (hit !== undefined) return hit;
  }
  return null;
}

function lookupCell(layer: Layer, key: string): readonly string[] {
  for (let l: Layer | null = layer; l; l = l.parent) {
    const hit = l.cells.get(key);
    if (hit) return hit;
  }
  return NONE;
}

/** An answer kept for a line in this layer, or in one below it since which nothing near the line has changed. */
function lookupAnswer<T>(layer: Layer, id: string, answersOf: (layer: Layer) => ReadonlyMap<string, T> | undefined): T | undefined {
  for (let l: Layer | null = layer; l; l = l.parent) {
    const hit = answersOf(l)?.get(id);
    if (hit !== undefined) return hit;
    if (l.stale.has(id)) return undefined;
  }
  return undefined;
}

function build(elements: Elements, table: Table): Layer {
  const lines = new Map<string, JoinLine | null>();
  const cells = new Map<string, string[]>();
  const phases = new Map<string, BimElement>();
  const looked = new LookedUp();
  if (table.size > 0) {
    for (const el of recordsOfKinds(elements, [...table.keys()])) {
      const row = table.get(el.kind);
      const line = row ? lineOf(row, el, elements, looked) : null;
      if (!line) continue;
      lines.set(el.id, line);
      phases.set(phasePairKey(el), el);
      for (const key of cellKeys(line)) {
        const list = cells.get(key);
        if (list) list.push(el.id);
        else cells.set(key, [el.id]);
      }
    }
  }
  return { parent: null, lines, cells, depth: 0, phases, stale: new Set(), looked, ...unsolved() };
}

const unsolved = (): Pick<Layer, "priorities" | "solved" | "standing"> => ({ priorities: new Map(), solved: new Map(), standing: new Map() });

/** One layer that says what a whole chain does: from the oldest up, each layer's answers go in once the ones it no longer holds to are out. */
function fold(layer: Layer): Layer {
  const chain: Layer[] = [];
  for (let l: Layer | null = layer; l; l = l.parent) chain.push(l);
  const lines = new Map<string, JoinLine | null>();
  const cells = new Map<string, readonly string[]>();
  const { priorities, solved, standing } = unsolved();
  for (const l of chain.reverse()) {
    for (const answers of [priorities, solved, ...standing.values()]) if (answers) for (const id of l.stale) answers.delete(id);
    for (const [id, line] of l.lines) lines.set(id, line);
    for (const [key, ids] of l.cells) cells.set(key, ids);
    for (const [id, priority] of l.priorities) priorities.set(id, priority);
    for (const [id, joins] of l.solved) solved.set(id, joins);
    if (l.phases !== layer.phases) continue;
    for (const [key, answers] of l.standing) {
      const held = standing.get(key);
      if (!answers || !held) standing.set(key, answers && new Map(answers));
      else for (const [id, joins] of answers) held.set(id, joins);
    }
  }
  return { ...layer, parent: null, lines, cells, depth: 0, stale: new Set(), priorities, solved, standing };
}

const sameLine = (a: JoinLine | null, b: JoinLine | null): boolean =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.levelId === b.levelId && a.widthMm === b.widthMm && a.start.x === b.start.x && a.start.y === b.start.y && a.end.x === b.end.x && a.end.y === b.end.y);

function derive(base: Layer, from: Elements, to: Elements, changedIds: readonly string[], table: Table): Layer {
  const { looked } = base;
  const lines = new Map<string, JoinLine | null>();
  const cells = new Map<string, string[]>();
  let phases = base.phases;
  const stale = new Set<string>();
  const near = new Set<string>();
  const cellFor = (key: string): string[] => {
    let list = cells.get(key);
    if (!list) {
      list = [...lookupCell(base, key)];
      cells.set(key, list);
    }
    return list;
  };
  const changed = new Set(changedIds);
  const lookedUp = looked.touchedBy(changedIds.map((id) => ({ id, was: from[id], is: to[id] })));
  for (const id of new Set([...changed, ...lookedUp])) {
    const was = lookupLine(base, id);
    const el = to[id];
    const row = el ? table.get(el.kind) : undefined;
    const now = el && row ? lineOf(row, el, to, looked) : null;
    if (was === null && now === null) continue;
    const same = sameLine(was, now);
    // Only what its row looked up changed: with the line and priority it had, it joins as it did.
    if (same && !changed.has(id) && el && row && priorityIn(row, el, to, looked) === lookupAnswer(base, id, (l) => l.priorities)) continue;
    stale.add(id);
    // Its height, its type or a switch on one of its ends can change a join and leave its line as it was.
    for (const line of [was, now]) if (line) for (const key of cellKeys(line)) near.add(key);
    if (el && now && !phases.has(phasePairKey(el))) phases = new Map(phases).set(phasePairKey(el), el);
    if (same) continue;
    if (was) {
      for (const key of cellKeys(was)) {
        const list = cellFor(key);
        const at = list.indexOf(id);
        if (at >= 0) list.splice(at, 1);
      }
    }
    if (now) for (const key of cellKeys(now)) cellFor(key).push(id);
    lines.set(id, now);
  }
  if (stale.size === 0) return base;
  // Invalidate the local ends, then any arms that read those ends to agree on a shared cut.
  for (const key of near) for (const list of [lookupCell(base, key), cells.get(key) ?? NONE]) for (const id of list) stale.add(id);
  looked.staleCuts(stale);
  const next: Layer = { parent: base, lines, cells, depth: base.depth + 1, phases, stale, looked, ...unsolved() };
  return next.depth > MAX_DEPTH ? fold(next) : next;
}

const cache = new WeakMap<Elements, Map<PackSet, Layer>>();

/**
 * A priority is first read when two lines compete. A revision already made
 * from this one could have changed a record that priority reads, before we
 * knew to invalidate it. Only answers known at carry time may be shared.
 */
const shared = new WeakSet<Layer>();

function forNewAnswers(layer: Layer, elements: Elements, set: PackSet): Layer {
  if (!shared.has(layer)) return layer;
  const next: Layer = {
    parent: layer, lines: new Map(), cells: new Map(), depth: layer.depth + 1,
    phases: layer.phases, stale: new Set(), looked: layer.looked, ...unsolved(),
  };
  const own = next.depth > MAX_DEPTH ? fold(next) : next;
  cache.get(elements)?.set(set, own);
  return own;
}

function indexFor(elements: Elements, set: PackSet): Layer {
  let held = cache.get(elements);
  const hit = held?.get(set);
  if (hit) return hit;
  const layer = build(elements, tableIn(set));
  if (!held) {
    held = new Map();
    cache.set(elements, held);
  }
  held.set(set, layer);
  return layer;
}

export function carryLineJoins(from: Elements, to: Elements, changedIds: readonly string[]): void {
  const held = cache.get(from);
  if (!held) return;
  let target = cache.get(to);
  for (const [set, layer] of held) {
    if (target?.has(set)) continue;
    if (!target) {
      target = new Map();
      cache.set(to, target);
    }
    shared.add(layer);
    target.set(set, withPackSet(set, () => derive(layer, from, to, changedIds, tableIn(set))));
  }
}

registerRevisionCarry("kernel.line_join", carryLineJoins);

// ── geometry ────────────────────────────────────────────────────────────────

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

interface Frame {
  readonly line: JoinLine;
  readonly u: Vec2;
  /** Left of travel. */
  readonly n: Vec2;
  readonly half: number;
  readonly length: number;
}

function frameOf(line: JoinLine): Frame {
  const d = sub(line.end, line.start);
  const length = Math.hypot(d.x, d.y);
  const u = mul(d, 1 / length);
  return { line, u, n: { x: -u.y, y: u.x }, half: line.widthMm / 2, length };
}

/** Distance along `a` (from its start) where its face `side` (1 left, -1 right) crosses `b`'s face `bSide`; null when parallel. */
function faceMeet(a: Frame, side: 1 | -1, b: Frame, bSide: 1 | -1): number | null {
  const f0 = add(a.line.start, mul(a.n, side * a.half));
  const q0 = add(b.line.start, mul(b.n, bSide * b.half));
  const denom = cross(a.u, b.u);
  if (Math.abs(denom) < 1e-9) return null;
  return cross(sub(q0, f0), b.u) / denom;
}

/** The face of `b` that faces a body running from the join in direction `d`. */
const faceToward = (b: Frame, d: Vec2): 1 | -1 => (dot(b.n, d) >= 0 ? 1 : -1);

type End = "start" | "end";
interface EndSolve {
  readonly style: EndCleanup["style"];
  readonly with: readonly string[];
  /** Distance along the line where its left / right face ends. */
  readonly left: number;
  readonly right: number;
}

interface Meeting {
  readonly frame: Frame;
  /** The other's end at the join, or null when the join sits along its face (it runs through). */
  readonly end: End | null;
}

function instanceTrue(el: BimElement | undefined, key: string): boolean {
  if (!el || !("values" in el)) return false;
  const values: unknown = el.values;
  return typeof values === "object" && values !== null && (values as Readonly<Record<string, unknown>>)[key] === true;
}

interface Ctx {
  readonly elements: Elements;
  readonly table: Table;
  readonly layer: Layer;
  /** What stands in the phase being drawn; null when every line does. */
  readonly standing: PhaseStanding | null;
}

/** Where a phase's solved ends are kept, or null when it tells none of the lines apart: they join as they always do. */
function solvedIn(layer: Layer, standing: PhaseStanding): Map<string, LineJoins> | null {
  let solved = layer.standing.get(standing.key);
  if (solved === undefined) {
    const seen = new Set([...layer.phases.values()].map((el) => standing.of(el)));
    const alike = !seen.has("absent") && (!seen.has("leaving") || seen.size === 1);
    solved = alike ? null : new Map();
    layer.standing.set(standing.key, solved);
  }
  return solved;
}

/** Whether a line is being demolished in the phase being drawn. */
function leaving(ctx: Ctx, id: string): boolean {
  const el = ctx.standing ? ctx.elements[id] : undefined;
  return el !== undefined && ctx.standing?.of(el) === "leaving";
}

/** Whether `other` is there to shape `id` in the phase being drawn. */
function standsWith(ctx: Ctx, id: string, other: string): boolean {
  if (!ctx.standing) return true;
  const a = ctx.elements[id];
  const b = ctx.elements[other];
  return !a || !b || ctx.standing.meets(a, b);
}

function priorityOf(ctx: Ctx, f: Frame): number {
  const hit = lookupAnswer(ctx.layer, f.line.id, (l) => l.priorities);
  if (hit !== undefined) return hit;
  const el = ctx.elements[f.line.id];
  const row = ctx.table.get(f.line.kind);
  const value = el && row ? priorityIn(row, el, ctx.elements, ctx.layer.looked) : 0;
  ctx.layer.priorities.set(f.line.id, value);
  return value;
}

/** True when `a` outranks `b`: higher priority, then the lower id. */
function outranks(ctx: Ctx, a: Frame, b: Frame): boolean {
  const pa = priorityOf(ctx, a);
  const pb = priorityOf(ctx, b);
  return pa !== pb ? pa > pb : a.line.id < b.line.id;
}

function canJoin(table: Table, a: string, b: string): boolean {
  return a === b || (table.get(a)?.joinsWith?.includes(b) ?? false) || (table.get(b)?.joinsWith?.includes(a) ?? false);
}

/** How far apart two ends still meet: up to the thinner one's half width (a wall nudged 10 mm off its corner). */
const endReach = (half: number, otherHalf: number): number => Math.max(JOIN_TOLERANCE_MM, Math.min(half, otherHalf) + END_ROUNDING_MM);

/** Which part of the other line this end meets, using the same reach and disallow settings as the join solve. */
function meetingWith(half: number, p: Vec2, other: JoinLine, el: BimElement | undefined): Meeting | null {
  const f = frameOf(other);
  const reach = endReach(half, f.half);
  const toStart = dist(other.start, p);
  const toEnd = dist(other.end, p);
  if (toStart <= reach && toStart <= toEnd) return instanceTrue(el, DISALLOW_JOIN_KEYS.start) ? null : { frame: f, end: "start" };
  if (toEnd <= reach) return instanceTrue(el, DISALLOW_JOIN_KEYS.end) ? null : { frame: f, end: "end" };
  const t = dot(sub(p, other.start), f.u);
  const off = Math.abs(cross(f.u, sub(p, other.start)));
  return t > JOIN_TOLERANCE_MM && t < f.length - JOIN_TOLERANCE_MM && off <= f.half + JOIN_TOLERANCE_MM ? { frame: f, end: null } : null;
}

/** Walls on the same level can be stacked. Mere contact at a horizontal face
 * must not trim the other wall's plan outline or carry its ends on a move. */
function verticallyApart(a: BimElement | undefined, b: BimElement | undefined, at: Vec2): boolean {
  if (a?.kind !== "wall" || b?.kind !== "wall") return false;
  const one = wallSpan(a, at), two = wallSpan(b, at);
  return one.top <= two.base || two.top <= one.base;
}

function meetingsAt(ctx: Ctx, me: Frame, p: Vec2, stands: (id: string, other: string) => boolean = (id, other) => standsWith(ctx, id, other)): Meeting[] {
  const out: Meeting[] = [];
  for (const id of lookupCell(ctx.layer, pointKey(me.line.levelId, p))) {
    if (id === me.line.id) continue;
    const other = lookupLine(ctx.layer, id);
    if (!other || other.levelId !== me.line.levelId || !canJoin(ctx.table, me.line.kind, other.kind) || !stands(me.line.id, id)) continue;
    const meeting = meetingWith(me.half, p, other, ctx.elements[id]);
    if (meeting && !verticallyApart(ctx.elements[me.line.id], ctx.elements[id], p)) out.push(meeting);
  }
  return out.sort((a, b) => (a.frame.line.id < b.frame.line.id ? -1 : 1));
}

/**
 * How a wall end stands to the wall part it names. When they do not meet, `why` says what is in the way:
 * the named wall is gone (`target`) or on another level (`level`), their heights do not overlap (`elevation`), "Disallow join" is on at this end
 * (`own_end_disallowed`) or at the named end (`target_end_disallowed`), the end meets another part of
 * the named wall (`other_part`), the two are apart in plan by `gapMm` (`apart`), or one of the two has
 * no line to measure (`geometry`).
 */
export type WallEndAttachmentContact =
  | { readonly met: true }
  | { readonly met: false; readonly why: "target" | "level" | "elevation" | "own_end_disallowed" | "target_end_disallowed" | "geometry" }
  | { readonly met: false; readonly why: "other_part"; readonly meets: End | "face"; readonly joinDisabled: boolean }
  | { readonly met: false; readonly why: "apart"; readonly gapMm: number };

/** Plan distance from a point to a named part of a line: to that end point, or to the nearer side face. */
function gapToPart(p: Vec2, line: JoinLine, part: string): number {
  if (part === "start" || part === "end") return dist(line[part], p);
  const f = frameOf(line);
  const delta = sub(p, line.start);
  const station = dot(delta, f.u);
  const pastEnd = Math.max(0, -station, station - f.length);
  const distanceFromAxis = Math.abs(dot(delta, f.n));
  return Math.hypot(pastEnd, distanceFromAxis - f.half);
}

/** Whether a single named wall and part meet this end in plan, and why not. Null for unsupported geometry or a future target part. */
export function wallEndAttachmentContact(elements: Elements, wall: Wall, end: End, target: WallEndAttachment): WallEndAttachmentContact | null {
  const other = elements[target.wallId];
  if (target.part !== "start" && target.part !== "end" && target.part !== "face") return null;
  if (wall.placement?.kind === "path" || (other?.kind === "wall" && other.placement?.kind === "path")) return null;
  if (other?.kind !== "wall") return { met: false, why: "target" };
  const row = tableIn(activePackSet()).get("wall");
  const sourceLine = row ? lineOf(row, wall, elements) : null;
  const targetLine = row ? lineOf(row, other, elements) : null;
  if (!sourceLine || !targetLine || wall.id === other.id) return { met: false, why: "geometry" };
  if (sourceLine.levelId !== targetLine.levelId) return { met: false, why: "level" };
  const half = sourceLine.widthMm / 2;
  const p = sourceLine[end];
  // Locate the counterpart within join tolerance before applying either wall's join settings.
  const touching = meetingWith(half, p, targetLine, undefined);
  if (!touching) return { met: false, why: "apart", gapMm: gapToPart(p, targetLine, target.part) };
  if (verticallyApart(wall, other, p)) return { met: false, why: "elevation" };
  const part = touching.end ?? "face";
  const ownDisabled = instanceTrue(wall, DISALLOW_JOIN_KEYS[end]);
  const targetDisabled = touching.end !== null && instanceTrue(other, DISALLOW_JOIN_KEYS[touching.end]);
  if (part !== target.part) return { met: false, why: "other_part", meets: part, joinDisabled: ownDisabled || targetDisabled };
  if (ownDisabled) return { met: false, why: "own_end_disallowed" };
  if (targetDisabled) return { met: false, why: "target_end_disallowed" };
  return { met: true };
}

const bodyDir = (f: Frame, end: End): Vec2 => (end === "start" ? f.u : mul(f.u, -1));
const inLine = (a: Frame, b: Frame): boolean => Math.abs(cross(a.u, b.u)) < 0.02;

/** The met line most square to this one; null when every one is in line with it. */
function mostAcross(me: Frame, meets: readonly Meeting[]): Frame | null {
  let across: Frame | null = null;
  for (const m of meets) if (!inLine(me, m.frame) && (!across || Math.abs(cross(me.u, m.frame.u)) > Math.abs(cross(me.u, across.u)))) across = m.frame;
  return across;
}

type Arm = { frame: Frame; end: End; dir: Vec2 };

/** At a shallow bend, neither equal arm can run across the other:
 * the longest face cut (half width times tan of half the angle) is
 * beyond reach. Let the stem span the joint, each corner reaching
 * the far face of the arm on its own side. Decide for all three ends
 * together so the same surfaces meet in any drawing or ID order. */
function bendCut(me: Frame, stem: Arm, a: Arm, b: Arm, reach: number,
  fits: (f: Frame, end: End, left: number | null, right: number | null) => boolean) {
  const cosine = dot(a.dir, b.dir);
  if (cosine >= 0 || a.frame.half * (1 - cosine) <= reach * Math.abs(cross(a.dir, b.dir))) return null;
  const side = faceToward(stem.frame, a.dir);
  if (side === faceToward(stem.frame, b.dir)) return null;
  const face = (arm: Arm, s: 1 | -1) => {
    if (arm !== stem) return faceMeet(arm.frame, s, stem.frame, faceToward(stem.frame, arm.dir));
    const other = s === side ? a.frame : b.frame;
    return faceMeet(stem.frame, s, other, -faceToward(other, stem.dir) as 1 | -1);
  };
  let own: { left: number; right: number } | null = null;
  for (const arm of [stem, a, b]) {
    const left = face(arm, 1), right = face(arm, -1);
    if (left === null || right === null || !fits(arm.frame, arm.end, left, right)) return null;
    if (arm.frame === me) own = { left, right };
  }
  return own;
}

/**
 * Two lines that each run into the other's body, at or near its far side, make a corner: each only sees the other's
 * side, so both would stop at the near one and leave the corner empty. Only where the two meet nothing else, or a
 * third line would be drawn over. A third line whose own end meets the two, but which neither of their ends meets, isn't
 * seen: it can overlap the filled corner. This is about the shape: `lineMeetingsOf` still says each ends on the other's side.
 */
function crossedCorner(ctx: Ctx, me: Frame, p: Vec2, only: Meeting): Meeting {
  const o = only.frame;
  if (only.end !== null || inLine(me, o)) return only;
  const end: End = dist(o.line.start, p) <= dist(o.line.end, p) ? "start" : "end";
  const q = o.line[end];
  const apart = dist(q, p);
  // Both have to pick the same two ends.
  if (apart > 2 * (me.half + o.half) || apart > Math.min(dist(q, me.line.start), dist(q, me.line.end)) || instanceTrue(ctx.elements[o.line.id], DISALLOW_JOIN_KEYS[end])) return only;
  const theirs = meetingsAt(ctx, o, q);
  return theirs.length === 1 && theirs[0]?.frame.line.id === me.line.id && theirs[0].end === null ? { frame: o, end } : only;
}

function solveEnd(ctx: Ctx, me: Frame, end: End, checkOpposite = true): EndSolve {
  const at = end === "start" ? 0 : me.length;
  const free: EndSolve = { style: "free", with: [], left: at, right: at };
  if (instanceTrue(ctx.elements[me.line.id], DISALLOW_JOIN_KEYS[end])) return free;
  const p = end === "start" ? me.line.start : me.line.end;
  const meets = meetingsAt(ctx, me, p);
  // What this end meets that is being demolished around it (nothing outside a phase's view).
  const goes = ctx.standing && meets.length === 0 && !leaving(ctx, me.line.id) ? meetingsAt(ctx, me, p, (_, other) => leaving(ctx, other)) : [];
  if (meets.length === 0 && goes.length === 0) return free;
  const d = bodyDir(me, end);
  const reach = MAX_REACH_WIDTHS * Math.max(me.line.widthMm, ...meets.concat(goes).map((m) => m.frame.line.widthMm)) + JOIN_TOLERANCE_MM;
  const sane = (s: number | null): number | null => (s !== null && Math.abs(s - at) <= reach ? s : null);
  /** Both faces stop on `other`'s face `side`. */
  const stopAt = (other: Frame, side: 1 | -1): { left: number; right: number } | null => {
    const l = sane(faceMeet(me, 1, other, side));
    const r = sane(faceMeet(me, -1, other, side));
    return l !== null && r !== null ? { left: l, right: r } : null;
  };
  const ids = meets.map((m) => m.frame.line.id);
  const result = (style: EndCleanup["style"], faces: { left: number; right: number } | null): EndSolve => (faces ? { style, with: ids, ...faces } : { style: "butt", with: ids, left: at, right: at });

  // Demolition: what stays is whole, and what goes stops on it.
  if (goes.length > 0) {
    // A free end, closed on the near face of a wall that runs past it, or out to the far face of a corner's other arm.
    const across = goes.filter((m) => !inLine(me, m.frame));
    const o = mostAcross(me, across);
    if (!o) return free;
    const toward = faceToward(o, d);
    const past = across.length > 1 || across.some((m) => m.end === null);
    return { ...free, ...stopAt(o, past ? toward : (-toward as 1 | -1)) };
  }
  if (leaving(ctx, me.line.id)) {
    const stays = meets.filter((m) => !leaving(ctx, m.frame.line.id));
    const o = mostAcross(me, stays);
    if (stays.length > 0) return result("butt", o && stopAt(o, faceToward(o, d)));
  }

  const through = meets.filter((m) => m.end === null);
  if (meets.length === 1) {
    const only = crossedCorner(ctx, me, p, meets[0] as Meeting);
    const o = only.frame;
    // Against a face: stop on the face toward this body.
    if (only.end === null) return result("tee", stopAt(o, faceToward(o, d)));
    if (inLine(me, o)) return { style: "butt", with: ids, left: at, right: at };
    const od = bodyDir(o, only.end);
    const meRow = ctx.table.get(me.line.kind);
    const oRow = ctx.table.get(o.line.kind);
    const high = outranks(ctx, me, o) ? meRow : oRow;
    const low = high === meRow ? oRow : meRow;
    if (high?.styles[0] === "miter" && (low?.styles.includes("miter") ?? false)) {
      // Inner face to inner face, outer to outer.
      const inner: 1 | -1 = dot(me.n, od) > 0 ? 1 : -1;
      const oInner = faceToward(o, d);
      const l = sane(faceMeet(me, 1, o, inner === 1 ? oInner : (-oInner as 1 | -1)));
      const r = sane(faceMeet(me, -1, o, inner === -1 ? oInner : (-oInner as 1 | -1)));
      return result("miter", l !== null && r !== null ? { left: l, right: r } : null);
    }
    // The higher runs to the other's outer face; the lower stops at the higher's inner face.
    if (outranks(ctx, me, o)) return result("butt", stopAt(o, (-faceToward(o, d)) as 1 | -1));
    return result("butt", stopAt(o, faceToward(o, d)));
  }

  // Three or more: the highest priority runs through; at equal priority a collinear continuous run wins over a perpendicular stem.
  const all: Frame[] = [me, ...meets.map((m) => m.frame)];
  let top = all[0] as Frame;
  for (const f of all) if (outranks(ctx, f, top)) top = f;
  const topP = priorityOf(ctx, top);
  const collinear = all.find((a) => priorityOf(ctx, a) === topP && all.some((b) => b !== a && inLine(a, b) && priorityOf(ctx, b) === topP));
  if (collinear) top = collinear;
  // An oblique cut can pass the free end of a short continuation on
  // just one face. Both arms must then keep the square joint, or the
  // longer arm would run into the one that could not take the cut.
  const fits = (arm: Frame, joint: End, l: number | null, r: number | null) => {
    if (l === null || r === null) return false;
    const station = joint === "start" ? 0 : arm.length;
    if (Math.abs(l - station) > reach || Math.abs(r - station) > reach) return false;
    const start = joint === "start";
    if (start ? Math.max(l, r) >= arm.length : Math.min(l, r) <= 0) return false;
    // Two tees can each fit against the authored endpoints while together
    // inverting a face. Compare with the other end's independent proposal.
    // Both neighbors reach the same decision without recursing down the run.
    if (!checkOpposite || (start ? Math.max(l, r) <= 0 : Math.min(l, r) >= arm.length)) return true;
    if (arm !== me) ctx.layer.looked.watchCut(arm.line.id, me.line.id);
    const opposite = solveEnd(ctx, arm, start ? "end" : "start", false);
    return start ? l < opposite.left && r < opposite.right : l > opposite.left && r > opposite.right;
  };
  const [first, second] = meets;
  if (!collinear && meets.length === 2 && first?.end && second?.end &&
      all.every(f => f.line.kind === me.line.kind && f.half === me.half && priorityOf(ctx, f) === topP) &&
      dist(first.frame.line[first.end], p) === 0 && dist(second.frame.line[second.end], p) === 0) {
    const one = { frame: me, end, dir: d };
    const two = { frame: first.frame, end: first.end, dir: bodyDir(first.frame, first.end) };
    const three = { frame: second.frame, end: second.end, dir: bodyDir(second.frame, second.end) };
    const bent = bendCut(me, one, two, three, reach, fits)
      ?? bendCut(me, two, three, one, reach, fits)
      ?? bendCut(me, three, one, two, reach, fits);
    if (bent) return result("cross", bent);
  }
  const runsThrough = top === me || (inLine(me, top) && through.length === 0);
  if (!runsThrough) return result("cross", stopAt(top, faceToward(top, d)));
  if (meets.some((m) => inLine(me, m.frame) && priorityOf(ctx, m.frame) === priorityOf(ctx, me))) {
    return { style: "cross", with: ids, left: at, right: at };
  }
  // Only the winning arm spans the stem. Its lower-priority continuation
  // meets it at that same face, or both arms occupy the full crossing.
  const across = mostAcross(top, meets);
  if (!across) return { style: "cross", with: ids, left: at, right: at };
  const near = faceToward(across, d);
  const side = top === me ? (-near as 1 | -1) : near;
  const cut = stopAt(across, side);
  for (const other of meets) {
    if (!other.end || !inLine(top, other.frame)) continue;
    if (!cut || !fits(me, end, cut.left, cut.right) ||
        !fits(other.frame, other.end, faceMeet(other.frame, 1, across, side), faceMeet(other.frame, -1, across, side))) {
      // Endpoints can snap even when their stations differ. Use the winning
      // arm's square end as the common plane, including on a slightly skew
      // continuation. Keeping both authored ends would leave a gap or overlap.
      const topEnd = top === me ? null : meets.find((m) => m.frame === top)?.end;
      if (topEnd) {
        const along = dot(me.u, top.u); // parallel or nearly parallel arms
        const center = dot(sub(top.line[topEnd], me.line.start), top.u) / along;
        const shift = me.half * dot(me.n, top.u) / along;
        const left = center - shift, right = center + shift;
        if (fits(me, end, left, right)) return { style: "cross", with: ids, left, right };
      }
      return { style: "cross", with: ids, left: at, right: at };
    }
  }
  return result("cross", cut);
}

/** One joined line: its frame, how each end is cleaned up and where each face starts and ends. */
export interface LineJoins {
  readonly elementId: ElementId;
  readonly levelId: string;
  readonly start: Vec2;
  readonly end: Vec2;
  readonly widthMm: number;
  readonly length: number;
  /** Unit direction start → end, and its left normal. */
  readonly u: Vec2;
  readonly n: Vec2;
  /** Along the line from its start: where its left / right face begins (start) and ends (end). */
  readonly faces: { readonly startLeft: number; readonly startRight: number; readonly endLeft: number; readonly endRight: number };
  readonly cleanups: readonly [EndCleanup, EndCleanup];
  /** The plan outline after joins: left face start → end, right face end → start. */
  readonly outline: readonly Vec2[];
}

/** True when no end moved: both ends free or left as drawn. */
export function joinsChangeNothing(j: LineJoins): boolean {
  return j.faces.startLeft === 0 && j.faces.startRight === 0 && j.faces.endLeft === j.length && j.faces.endRight === j.length && j.cleanups.every((c) => c.style === "free");
}

/**
 * The joins of one line-placed element in this record under the set in force, or null when it has no join row (or no line).
 * With `standing`, as they are in that view's phase (`phaseStandingOf`).
 */
export function lineJoinsOf(elements: Elements, id: string, set: PackSet = activePackSet(), standing: PhaseStanding | null = null): LineJoins | null {
  const table = tableIn(set);
  if (table.size === 0) return null;
  const layer = indexFor(elements, set);
  const own = standing ? solvedIn(layer, standing) : null;
  // The same lines stand in a phase for as long as no line is built or demolished in one that was new.
  const cached = lookupAnswer(layer, id, own && standing ? (l) => (l.phases === layer.phases ? (l.standing.get(standing.key) ?? undefined) : undefined) : (l) => l.solved);
  if (cached) return cached;
  const line = lookupLine(layer, id);
  if (!line) return null;
  const writable = forNewAnswers(layer, elements, set);
  const solved = (standing && solvedIn(writable, standing)) ?? writable.solved;
  const ctx: Ctx = { elements, table, layer: writable, standing: own ? standing : null };
  const me = frameOf(line);
  const s = solveEnd(ctx, me, "start");
  const e = solveEnd(ctx, me, "end");
  const at = (dAlong: number, side: 1 | -1): Vec2 => add(add(line.start, mul(me.u, dAlong)), mul(me.n, side * me.half));
  const outline = [at(s.left, 1), at(e.left, 1), at(e.right, -1), at(s.right, -1)];
  const eid = asElementId(id);
  const cleanup = (which: End, r: EndSolve): EndCleanup => ({ elementId: eid, end: which, style: r.style, with: r.with.map(asElementId), outline });
  const result: LineJoins = {
    elementId: eid,
    levelId: line.levelId,
    start: line.start,
    end: line.end,
    widthMm: line.widthMm,
    length: me.length,
    u: me.u,
    n: me.n,
    faces: { startLeft: s.left, startRight: s.right, endLeft: e.left, endRight: e.right },
    cleanups: [cleanup("start", s), cleanup("end", e)],
    outline,
  };
  solved.set(id, result);
  return result;
}

/** Another line met at one of this line's ends: at the other's end (a corner) or along its face (`otherEnd` null: this one tees into it). */
export interface EndMeeting {
  readonly end: "start" | "end";
  readonly otherId: ElementId;
  readonly otherEnd: "start" | "end" | null;
}

/** Another line whose end stops on this line's face (it tees into this one). */
export interface FaceMeeting {
  readonly otherId: ElementId;
  readonly otherEnd: "start" | "end";
}

/**
 * Everywhere another joinable line meets this one, as the solve sees it:
 * at each of its ends, and the other lines whose ends stop on its face.
 * Reads the join index's cells round the line, never every element.
 * With `standing`, only what stands with it in that view's phase.
 */
export function lineMeetingsOf(elements: Elements, id: string, set: PackSet = activePackSet(), standing: PhaseStanding | null = null): { readonly atEnds: readonly EndMeeting[]; readonly onFace: readonly FaceMeeting[] } | null {
  const table = tableIn(set);
  if (table.size === 0) return null;
  const layer = indexFor(elements, set);
  const line = lookupLine(layer, id);
  if (!line) return null;
  const ctx: Ctx = { elements, table, layer, standing: standing && solvedIn(layer, standing) ? standing : null };
  const me = frameOf(line);
  const atEnds: EndMeeting[] = [];
  for (const end of ["start", "end"] as const) {
    if (instanceTrue(elements[id], DISALLOW_JOIN_KEYS[end])) continue;
    for (const m of meetingsAt(ctx, me, end === "start" ? line.start : line.end)) atEnds.push({ end, otherId: asElementId(m.frame.line.id), otherEnd: m.end });
  }
  const seen = new Set<string>();
  const onFace: FaceMeeting[] = [];
  for (const key of cellKeys(line)) {
    for (const otherId of lookupCell(layer, key)) {
      if (otherId === id || seen.has(otherId)) continue;
      seen.add(otherId);
      const other = lookupLine(layer, otherId);
      if (!other || other.levelId !== line.levelId || !canJoin(table, line.kind, other.kind) || !standsWith(ctx, id, otherId)) continue;
      const f = frameOf(other);
      const reach = endReach(me.half, f.half);
      for (const end of ["start", "end"] as const) {
        if (instanceTrue(elements[otherId], DISALLOW_JOIN_KEYS[end])) continue;
        const p = end === "start" ? other.start : other.end;
        // At one of this line's ends it is a corner, already in `atEnds`.
        if (dist(p, line.start) <= reach || dist(p, line.end) <= reach) continue;
        const t = dot(sub(p, line.start), me.u);
        const off = Math.abs(cross(me.u, sub(p, line.start)));
        if (t > JOIN_TOLERANCE_MM && t < me.length - JOIN_TOLERANCE_MM && off <= me.half + JOIN_TOLERANCE_MM &&
            !verticallyApart(elements[id], elements[otherId], p)) {
          onFace.push({ otherId: asElementId(otherId), otherEnd: end });
        }
      }
    }
  }
  onFace.sort((a, b) => (a.otherId < b.otherId ? -1 : a.otherId > b.otherId ? 1 : a.otherEnd < b.otherEnd ? -1 : 1));
  return { atEnds, onFace };
}

/** The joinable lines whose box covers a point on a level (for tools and tests). */
export function joinLinesNear(elements: Elements, levelId: string, p: Vec2, set: PackSet = activePackSet()): readonly string[] {
  return lookupCell(indexFor(elements, set), pointKey(levelId, p));
}

/** The joinable lines on a level whose cells meet a plan box, each once (what a changed floor or ceiling above can reach). Reads only the box's cells. */
export function joinLinesInBox(elements: Elements, levelId: string, box: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }, set: PackSet = activePackSet()): readonly string[] {
  const layer = indexFor(elements, set);
  const out = new Set<string>();
  const x0 = Math.floor(box.minX / CELL_MM);
  const x1 = Math.floor(box.maxX / CELL_MM);
  const y0 = Math.floor(box.minY / CELL_MM);
  const y1 = Math.floor(box.maxY / CELL_MM);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const id of lookupCell(layer, `${levelId}|${x}|${y}`)) out.add(id);
  return [...out];
}

import { polygonAreaAndCentroid } from "@permitzip/bim-kernel";
import { fromCanonical, type Quantity } from "@permitzip/bim-units";
import type { Vec2 } from "@permitzip/bim-kernel/types";

/**
 * Tributary strips of a one-way deck (KERNEL-FOUNDATION §3.15, "tributary
 * areas"). The deck spans along its span direction between parallel supports
 * (beams, joists) running across it. Each support carries the deck from
 * halfway to the support before it to halfway to the support after it; past
 * the first and last support the strip runs to the deck's edge.
 *
 * Plain geometry in the model frame (millimetres), so the derived-zone rule,
 * the load path and the tests share one answer. Limits, said plainly:
 * rectangular one-way decks (the strips use the outline's extent), supports square
 * to the span (within 1°). The neighbours can change along a support.
 */

export interface DeckSpan {
  readonly id: string;
  /** Counter-clockwise outline, mm. */
  readonly outline: readonly Vec2[];
  /** One-way span direction, counter-clockwise from east. */
  readonly spanDirectionDeg: number;
}

export interface SpanSupport {
  readonly id: string;
  readonly start: Vec2;
  readonly end: Vec2;
}

export interface TributaryStrip {
  readonly supportId: string;
  readonly deckId: string;
  /** Width along the span, averaged over the length for a stepped strip. */
  readonly width: Quantity<"length">;
  /** Length along the support that the deck bears on. */
  readonly length: Quantity<"length">;
  readonly area: Quantity<"area">;
  /** Plan corners, counter-clockwise, mm. */
  readonly outline: readonly Vec2[];
  /** All neighbours defining the boundary, including any that end partway along the strip. */
  readonly neighbourIds: readonly string[];
  /** The supports either side at the first station, or null at the deck's edge. */
  readonly previousId: string | null;
  readonly nextId: string | null;
}

/** Square to the span within this angle. */
const SQUARE_TOLERANCE = Math.sin((1 * Math.PI) / 180);
/** A support may sit this far outside the deck's outline and still carry it (an edge beam drawn on the edge). */
export const EDGE_TOLERANCE_MM = 50;
/** Two supports closer than this along the span are one line. */
export const SAME_LINE_MM = 1;

interface Frame {
  readonly s: Vec2;
  readonly p: Vec2;
  readonly sMin: number;
  readonly sMax: number;
  readonly pMin: number;
  readonly pMax: number;
}

const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;

function frameOf(deck: Pick<DeckSpan, "outline" | "spanDirectionDeg">): Frame | null {
  if (deck.outline.length < 3 || !Number.isFinite(deck.spanDirectionDeg)) return null;
  const r = (deck.spanDirectionDeg * Math.PI) / 180;
  const s = { x: Math.cos(r), y: Math.sin(r) };
  const p = { x: -s.y, y: s.x };
  let sMin = Infinity;
  let sMax = -Infinity;
  let pMin = Infinity;
  let pMax = -Infinity;
  for (const v of deck.outline) {
    const a = dot(v, s);
    const b = dot(v, p);
    sMin = Math.min(sMin, a);
    sMax = Math.max(sMax, a);
    pMin = Math.min(pMin, b);
    pMax = Math.max(pMax, b);
  }
  return { s, p, sMin, sMax, pMin, pMax };
}

type Axis = Pick<SpanSupport, "start" | "end">;
interface Placed<T extends Axis = SpanSupport> {
  readonly support: T;
  /** Where it sits along the span. */
  readonly t: number;
  /** Its extent across the span, clipped to the deck. */
  readonly p0: number;
  readonly p1: number;
}

function placed<T extends Axis>(f: Frame, support: T): Placed<T> | null {
  const dx = support.end.x - support.start.x;
  const dy = support.end.y - support.start.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return null;
  if (Math.abs(dx * f.s.x + dy * f.s.y) > SQUARE_TOLERANCE * len) return null;
  const t = (dot(support.start, f.s) + dot(support.end, f.s)) / 2;
  if (t < f.sMin - EDGE_TOLERANCE_MM || t > f.sMax + EDGE_TOLERANCE_MM) return null;
  const a = dot(support.start, f.p);
  const b = dot(support.end, f.p);
  const p0 = Math.max(Math.min(a, b), f.pMin);
  const p1 = Math.min(Math.max(a, b), f.pMax);
  if (p1 - p0 <= SAME_LINE_MM) return null;
  return { support, t, p0, p1 };
}

/** Whether a support carries this deck: square to its span and lying across it. */
export function carriesDeck(deck: DeckSpan, support: SpanSupport): boolean {
  const f = frameOf(deck);
  return f !== null && placed(f, support) !== null;
}

function supportLines<T extends Axis>(f: Frame, supports: readonly T[]): Placed<T>[] {
  return supports.map(s => placed(f, s)).filter((x): x is Placed<T> => x !== null).sort((a, b) => a.t - b.t);
}

/** Each support end is a possible change of span and tributary width. Work in
 * deck coordinates so the check and the load path see the same supports. */
export function* deckBands<T extends Axis>(deck: Pick<DeckSpan, "outline" | "spanDirectionDeg">, supports: readonly T[]) {
  const f = frameOf(deck);
  if (!f) return;
  const sorted = supportLines(f, supports);
  const ends = [...new Set([f.pMin, f.pMax, ...sorted.flatMap(l => [l.p0, l.p1])])].sort((a, b) => a - b);
  for (let i = 1; i < ends.length; i++) {
    const from = ends[i - 1], to = ends[i];
    if (from === undefined || to === undefined || to - from < 1e-6) continue;
    const mid = (from + to) / 2;
    yield { f, from, to, lines: sorted.filter(l => l.p0 <= mid && mid <= l.p1) };
  }
}

/**
 * Where the deck itself lies along its span, strip by strip across it: one piece, or several where the outline leaves an opening between them. A new strip starts at each corner of the outline.
 * `atFrom` and `atTo` are the least and greatest reach at the strip's two sides. They differ along an edge that isn't square
 * to the span.
 */
export function deckReaches(f: Frame, outline: readonly Vec2[]) {
  const corners = outline.map((v) => ({ s: dot(v, f.s), p: dot(v, f.p) }));
  const sides = [...new Set(corners.map((c) => c.p))].sort((a, b) => a - b);
  return sides.slice(1).flatMap((to, i) => {
    const from = sides[i] ?? to;
    if (to - from < 1e-6) return [];
    const mid = (from + to) / 2;
    const crossing = corners.flatMap((a, k) => {
      const b = corners[(k + 1) % corners.length] ?? a;
      if ((a.p <= mid) === (b.p <= mid)) return [];
      const along = (p: number) => a.s + ((b.s - a.s) * (p - a.p)) / (b.p - a.p);
      return [{ atFrom: along(from), atTo: along(to), atMid: along(mid), square: Math.abs(b.s - a.s) <= SQUARE_TOLERANCE * Math.hypot(b.s - a.s, b.p - a.p) }];
    }).sort((a, b) => a.atMid - b.atMid);
    // The outline goes in and out of the deck in turn.
    return crossing.flatMap((first, k) => {
      const last = crossing[k + 1];
      return k % 2 === 0 && last ? [{ from, to, first, last }] : [];
    });
  });
}

const at = (f: Frame, s: number, p: number): Vec2 => ({ x: s * f.s.x + p * f.p.x, y: s * f.s.y + p * f.p.y });

interface Boundary {
  readonly frame: Frame;
  readonly from: number;
  readonly left: Vec2[];
  readonly right: Vec2[];
  readonly neighbours: Set<string>;
  readonly previousId: string | null;
  readonly nextId: string | null;
  lo: number;
  hi: number;
  to: number;
}

/** A strip is one derived zone per support, with a step wherever the next support changes. */
export function tributaryStrips(deck: DeckSpan, supports: readonly SpanSupport[]): Map<string, TributaryStrip> {
  const boundaries = new Map<string, Boundary>();
  for (const { f, from, to, lines } of deckBands(deck, supports)) {
    for (const [i, me] of lines.entries()) {
      const prev = lines[i - 1], next = lines[i + 1];
      const lo = prev ? Math.min(f.sMax, Math.max(f.sMin, (prev.t + me.t) / 2)) : f.sMin;
      const hi = next ? Math.max(f.sMin, Math.min(f.sMax, (me.t + next.t) / 2)) : f.sMax;
      const id = me.support.id;
      let b = boundaries.get(id);
      if (!b) {
        b = { frame: f, from, left: [], right: [at(f, lo, from), at(f, hi, from)], neighbours: new Set(),
          previousId: prev?.support.id ?? null, nextId: next?.support.id ?? null, lo, hi, to };
        boundaries.set(id, b);
      }
      if (prev) b.neighbours.add(prev.support.id);
      if (next) b.neighbours.add(next.support.id);
      if (b.lo !== lo) b.left.push(at(f, b.lo, from), at(f, lo, from));
      if (b.hi !== hi) b.right.push(at(f, b.hi, from), at(f, hi, from));
      b.lo = lo;
      b.hi = hi;
      b.to = to;
    }
  }
  const out = new Map<string, TributaryStrip>();
  for (const [supportId, b] of boundaries) {
    const outline = [...b.right, at(b.frame, b.hi, b.to), at(b.frame, b.lo, b.to), ...b.left.reverse()];
    const length = b.to - b.from;
    const { areaMm2 } = polygonAreaAndCentroid(outline);
    out.set(supportId, {
      supportId, deckId: deck.id, outline,
      width: fromCanonical("length", areaMm2 / length / 1000),
      length: fromCanonical("length", length / 1000),
      area: fromCanonical("area", areaMm2 / 1e6),
      previousId: b.previousId, nextId: b.nextId, neighbourIds: [...b.neighbours],
    });
  }
  return out;
}

export interface DeckPointShare {
  readonly supportId: string;
  /** Share of the load this support takes (the lever rule across the span). */
  readonly fraction: number;
}

interface SupportIndex {
  readonly f: Frame;
  /** Carrying supports, ascending along the span. */
  readonly sorted: readonly Placed[];
}

const indexes = new WeakMap<readonly SpanSupport[], WeakMap<DeckSpan, SupportIndex | null>>();

/** A deck's carrying supports sorted along its span, once per (supports list, deck). */
function supportIndex(deck: DeckSpan, supports: readonly SpanSupport[]): SupportIndex | null {
  let perDeck = indexes.get(supports);
  if (!perDeck) {
    perDeck = new WeakMap();
    indexes.set(supports, perDeck);
  }
  if (perDeck.has(deck)) return perDeck.get(deck) ?? null;
  const f = frameOf(deck);
  const ix = f
    ? {
        f,
        sorted: supportLines(f, supports),
      }
    : null;
  perDeck.set(deck, ix);
  return ix;
}

/**
 * How a point load standing on the deck splits between the supports either
 * side of it, by the lever rule (the deck strip as a simple span between
 * them). With a support on one side only, it takes the whole load and the
 * caller is told (`cantilever`). Pass the same `supports` array for every
 * point on a deck: the sorted supports are kept per array.
 */
export function deckPointShares(deck: DeckSpan, supports: readonly SpanSupport[], point: Vec2): { readonly shares: readonly DeckPointShare[]; readonly cantilever: boolean } {
  const ix = supportIndex(deck, supports);
  if (!ix) return { shares: [], cantilever: false };
  const { f, sorted } = ix;
  const tp = dot(point, f.s);
  const pp = dot(point, f.p);
  const across = (o: Placed) => pp >= o.p0 - SAME_LINE_MM && pp <= o.p1 + SAME_LINE_MM;
  // First support past the point along the span.
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid]?.t ?? Infinity) <= tp) lo = mid + 1;
    else hi = mid;
  }
  let prev: Placed | null = null;
  let next: Placed | null = null;
  for (let k = lo - 1; k >= 0 && !prev; k--) {
    const o = sorted[k];
    if (o && across(o)) prev = o;
  }
  for (let k = lo; k < sorted.length && !next; k++) {
    const o = sorted[k];
    if (o && across(o)) next = o;
  }
  if (prev && next) {
    const d = next.t - prev.t;
    return { shares: [{ supportId: prev.support.id, fraction: (next.t - tp) / d }, { supportId: next.support.id, fraction: (tp - prev.t) / d }], cantilever: false };
  }
  const only = prev ?? next;
  return only ? { shares: [{ supportId: only.support.id, fraction: 1 }], cantilever: Math.abs(only.t - tp) > SAME_LINE_MM } : { shares: [], cantilever: false };
}

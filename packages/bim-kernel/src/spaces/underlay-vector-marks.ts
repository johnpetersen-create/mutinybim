// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "../types";
import type { UnderlayVectorData } from "./types";
import { resolveUnderlayVectors } from "./underlay-vectors";

/**
 * Tell whether one mark on a linked vector PDF page is a copy of another: the same outline moved, turned a
 * quarter turn, scaled uniformly or mirrored. Read only: it counts nothing and places nothing.
 *
 * The comparison is exact. The PDF intake stores coordinates in thousandths of a point, so each point becomes a
 * pair of integers and every test is integer arithmetic, with no snapping, tolerance or simplifying.
 */

/** A change from the exemplar that a script has to accept before a mark counts as a match. */
export type VectorMarkTransform = "quarter_turn" | "uniform_scale" | "mirror";

export interface VectorMarkReviewSpec {
  readonly underlayId: string;
  /** Indexes into the underlay's `vectors.segments`, 2 to 16, joined end to end on one layer. Any order. */
  readonly exemplar: readonly number[];
  /** The mark to compare, picked the same way. */
  readonly candidate: readonly number[];
  /** Transforms that still count as a match. Moving the mark always does. Default none. */
  readonly allow?: readonly VectorMarkTransform[];
}

export interface VectorMarkFit {
  /** `exact` when the candidate is the exemplar moved; `combined` when more than one transform applies. */
  readonly transform: "exact" | VectorMarkTransform | "combined";
  /** Every transform the fit needs, in a fixed order: quarter_turn, mirror, uniform_scale. */
  readonly transforms: readonly VectorMarkTransform[];
  /** Counterclockwise turn on the page (PDF y is up). 0 when mirrored: see mirrorAxisDeg. */
  readonly turnDeg: 0 | 90 | 180 | 270;
  /** The mirror line's angle on the page, when mirrored. */
  readonly mirrorAxisDeg?: 0 | 45 | 90 | 135;
  /** Candidate size over exemplar size, from 0.5 to 2. */
  readonly scale: number;
  /** Points on each chain. */
  readonly corners: number;
  readonly closed: boolean;
}

export type VectorMarkReview =
  | ({ readonly status: "match"; readonly reason: string } & VectorMarkFit)
  /** The candidate is a copy, but only through a transform the script did not allow, so it does not count. */
  | ({ readonly status: "needs_opt_in"; readonly reason: string } & VectorMarkFit)
  | { readonly status: "no_match"; readonly reason: string }
  /** The page or the selection can't be compared. Never read as "no match". */
  | { readonly status: "unavailable"; readonly reason: string };

const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 16;
/** Thousandths of a point, the PDF intake's stored precision. */
const UNITS_PER_POINT = 1000;
const TRANSFORM_ORDER: readonly VectorMarkTransform[] = ["quarter_turn", "mirror", "uniform_scale"];
const TURN_DEG = [0, 90, 180, 270] as const;
/** Mirroring across the vertical axis, then turning by t, mirrors across the line at 90 + t/2 degrees. */
const MIRROR_AXIS_DEG = [90, 135, 0, 45] as const;

/** A point in thousandths of a page point. */
export type VectorMarkPoint = readonly [bigint, bigint];
type Point = VectorMarkPoint;
export interface VectorMarkChain { readonly points: readonly Point[]; readonly closed: boolean }
type Chain = VectorMarkChain;
/** A picked mark read as one chain, with the layer index its segments are on. */
export type VectorMarkChainRead =
  | { readonly ok: true; readonly chain: Chain; readonly layer: number }
  | { readonly ok: false; readonly reason: string };
type ChainRead = VectorMarkChainRead;

const key = (p: Point) => `${p[0]},${p[1]}`;

function stored(v: number): bigint | null {
  const scaled = v * UNITS_PER_POINT;
  const whole = Math.round(scaled);
  // The intake rounds to 0.001 pt; anything finer was not written by it, so it is refused, not snapped.
  if (!Number.isFinite(v) || !Number.isSafeInteger(whole) || whole / UNITS_PER_POINT !== v) return null;
  return BigInt(whole);
}

/** Convert a stored page point (0.001 pt precision) to exact integer thousandths of a point. */
export function toVectorMarkPoint(x: number, y: number): VectorMarkPoint | null {
  const ix = stored(x), iy = stored(y);
  return ix === null || iy === null ? null : [ix, iy];
}

/** Read picked segments as one simple open chain or one closed loop, in walking order. */
export function readVectorMarkChain(vectors: UnderlayVectorData, picked: readonly number[], name: string): ChainRead {
  if (!Array.isArray(picked) || picked.length < MIN_SEGMENTS || picked.length > MAX_SEGMENTS) {
    return { ok: false, reason: `Pick ${MIN_SEGMENTS} to ${MAX_SEGMENTS} segments for the ${name}.` };
  }
  if (new Set(picked).size !== picked.length) return { ok: false, reason: `The ${name} lists a segment twice.` };
  const ends: [Point, Point][] = [];
  let layer: number | undefined;
  for (const i of picked) {
    const seg = typeof i === "number" && Number.isInteger(i) && i >= 0 ? vectors.segments[i] : undefined;
    if (!seg) return { ok: false, reason: `Segment ${String(i)} is not on this page. It has segments 0 to ${vectors.segments.length - 1}.` };
    if (layer !== undefined && seg[4] !== layer) return { ok: false, reason: `The ${name}'s segments are on more than one layer.` };
    layer = seg[4];
    const [x1, y1, x2, y2] = [stored(seg[0]), stored(seg[1]), stored(seg[2]), stored(seg[3])];
    if (x1 === null || y1 === null || x2 === null || y2 === null) {
      return { ok: false, reason: `Segment ${i} is not stored at the PDF intake's 0.001 pt precision, so it can't be compared exactly.` };
    }
    const a: Point = [x1, y1], b: Point = [x2, y2];
    if (key(a) === key(b)) return { ok: false, reason: `Segment ${i} has no length.` };
    ends.push([a, b]);
  }
  const links = new Map<string, { point: Point; next: number[] }>();
  ends.forEach(([a, b], n) => {
    for (const p of [a, b]) {
      const at = links.get(key(p)) ?? { point: p, next: [] };
      at.next.push(n);
      links.set(key(p), at);
    }
  });
  const nodes = [...links.values()];
  const tips = nodes.filter((n) => n.next.length === 1);
  if (nodes.some((n) => n.next.length > 2) || (tips.length !== 0 && tips.length !== 2)) {
    return { ok: false, reason: `The ${name}'s segments branch or don't join into one chain.` };
  }
  const closed = tips.length === 0;
  const start = closed ? nodes[0] : tips[0];
  if (!start) return { ok: false, reason: `The ${name}'s segments don't join into one chain.` };
  const points: Point[] = [start.point];
  const used = new Set<number>();
  let here = start;
  for (;;) {
    const n = here.next.find((s) => !used.has(s));
    if (n === undefined) break;
    used.add(n);
    const edge = ends[n];
    if (!edge) break;
    const there = key(edge[0]) === key(here.point) ? edge[1] : edge[0];
    const next = links.get(key(there));
    if (!next) break;
    here = next;
    if (!(closed && here === start)) points.push(there);
  }
  if (used.size !== ends.length) return { ok: false, reason: `The ${name}'s segments don't join into one chain.` };
  return { ok: true, chain: { points, closed }, layer: layer ?? 0 };
}

/** Quarter turns counterclockwise, after an optional mirror across the page's vertical axis. */
export function orientVectorMarkPoint([x, y]: Point, turns: number, mirror: boolean): Point {
  const mx = mirror ? -x : x;
  switch (turns) {
    case 1: return [-y, mx];
    case 2: return [-mx, -y];
    case 3: return [y, -mx];
    default: return [mx, y];
  }
}

function offsets(points: readonly Point[]): bigint[] {
  const first = points[0];
  if (!first) return [];
  return points.flatMap(([x, y]) => [x - first[0], y - first[1]]);
}

/** The positive ratio `to = from * num / den`, if one exists. */
function ratio(from: readonly bigint[], to: readonly bigint[]): { num: bigint; den: bigint } | null {
  const k = from.findIndex((v) => v !== 0n);
  if (k < 0) return null;
  const num = to[k], den = from[k];
  if (from.length !== to.length || num === undefined || den === undefined || num === 0n || (num > 0n) !== (den > 0n)) return null;
  if (!from.every((v, i) => v * num === (to[i] ?? 0n) * den)) return null;
  return num < 0n ? { num: -num, den: -den } : { num, den };
}

/** Each way to walk the candidate: both directions, and every starting corner of a closed loop. */
function walks(chain: Chain): Point[][] {
  const fwd = [...chain.points];
  const back = [...chain.points].reverse();
  if (!chain.closed) return [fwd, back];
  return [fwd, back].flatMap((pts) => pts.map((_, s) => [...pts.slice(s), ...pts.slice(0, s)]));
}

interface Fit { readonly fit: VectorMarkFit; readonly inRange: boolean }

function fitsOf(exemplar: Chain, candidate: Chain): Fit[] {
  const targets = walks(candidate).map(offsets);
  const fits: Fit[] = [];
  for (const mirror of [false, true]) {
    for (let turns = 0; turns < 4; turns++) {
      const from = offsets(exemplar.points.map((p) => orientVectorMarkPoint(p, turns, mirror)));
      for (const to of targets) {
        const r = ratio(from, to);
        if (!r) continue;
        const scaled = r.num !== r.den;
        const transforms = TRANSFORM_ORDER.filter((t) =>
          t === "quarter_turn" ? !mirror && turns !== 0 : t === "mirror" ? mirror : scaled);
        const [only] = transforms;
        fits.push({ inRange: r.num * 2n >= r.den && r.num <= r.den * 2n, fit: {
          transform: transforms.length === 0 ? "exact" : transforms.length === 1 && only ? only : "combined",
          transforms,
          turnDeg: mirror ? 0 : TURN_DEG[turns] ?? 0,
          ...(mirror ? { mirrorAxisDeg: MIRROR_AXIS_DEG[turns] ?? 90 } : {}),
          scale: Number(r.num) / Number(r.den),
          corners: exemplar.points.length,
          closed: exemplar.closed,
        } });
      }
    }
  }
  return fits;
}

const rank = (f: VectorMarkFit) => f.transforms.reduce((n, t) => n * 4 + TRANSFORM_ORDER.indexOf(t) + 1, f.transforms.length);

function mirrorWords(axis: VectorMarkFit["mirrorAxisDeg"]): string {
  return axis === 90 ? "mirrored left to right" : axis === 0 ? "mirrored top to bottom" : `mirrored across a ${axis}° line`;
}

function describe(fit: VectorMarkFit): string {
  const parts = fit.transforms.map((t) =>
    t === "quarter_turn" ? `turned ${fit.turnDeg}°` : t === "mirror" ? mirrorWords(fit.mirrorAxisDeg) : `scaled ${fit.scale}×`);
  return parts.length ? parts.join(", ") : "the same outline, moved";
}

const unavailable = (reason: string): VectorMarkReview => ({ status: "unavailable", reason });

/** Compare a candidate mark with an exemplar on the same linked PDF page. */
export function reviewUnderlayVectorMarks(model: Pick<ModelState, "elements">, spec: VectorMarkReviewSpec): VectorMarkReview {
  const el = model.elements[spec.underlayId];
  if (!el || el.kind !== "drawing_underlay") return unavailable(`"${spec.underlayId}" is not a linked drawing.`);
  if (el.source.format === "image") return unavailable("The linked drawing is an image. Raster content is not read.");
  if (el.source.format !== "pdf") return unavailable("Only linked PDF pages are compared. This drawing is " + el.source.format.toUpperCase() + ".");
  const resolved = resolveUnderlayVectors(model.elements, el);
  if (resolved.status === "missing") return unavailable(resolved.reason);
  if (resolved.status === "none" || !resolved.vectors.segments.length) return unavailable("This PDF page has no stored vector segments. It may be a scan.");
  return reviewVectorMarks(resolved.vectors, spec);
}

/** The same comparison on a PDF page's stored vectors, before they are linked. */
export function reviewVectorMarks(vectors: UnderlayVectorData, spec: Omit<VectorMarkReviewSpec, "underlayId">): VectorMarkReview {
  const exemplar = readVectorMarkChain(vectors, spec.exemplar, "exemplar");
  if (!exemplar.ok) return unavailable(exemplar.reason);
  if (Array.isArray(spec.candidate) && spec.candidate.length <= MAX_SEGMENTS && spec.exemplar.some((i) => spec.candidate.includes(i))) {
    return unavailable("The exemplar and the candidate share a segment.");
  }
  const candidate = readVectorMarkChain(vectors, spec.candidate, "candidate");
  if (!candidate.ok) {
    // A malformed pick is the script's to fix; a real mark that doesn't join up is simply not a copy.
    return /branch|join/.test(candidate.reason) ? { status: "no_match", reason: candidate.reason } : unavailable(candidate.reason);
  }
  const a = exemplar.chain, b = candidate.chain;
  if (a.closed !== b.closed) {
    return { status: "no_match", reason: `The exemplar is ${a.closed ? "a closed outline" : "an open chain"}; the candidate is ${b.closed ? "closed" : "open"}.` };
  }
  if (a.points.length !== b.points.length) {
    return { status: "no_match", reason: `The candidate has ${b.points.length} corners; the exemplar has ${a.points.length}.` };
  }
  const fits = fitsOf(a, b);
  if (!fits.length) return { status: "no_match", reason: "The outline changed: no turn, mirror or uniform scale maps the exemplar onto the candidate." };
  const inRange = fits.filter((f) => f.inRange);
  if (!inRange.length) {
    return { status: "no_match", reason: `The candidate is ${fits[0]?.fit.scale ?? 0}× the exemplar's size. Uniform scale is checked from 0.5× to 2×.` };
  }
  const allow = new Set(spec.allow ?? []);
  // A symmetric mark can fit both by turning and by mirroring. Ask only for the permissions still needed.
  const needed = (fit: VectorMarkFit) => fit.transforms.filter((t) => !allow.has(t));
  const fit = inRange.map((f) => f.fit).sort((x, y) => needed(x).length - needed(y).length || rank(x) - rank(y))[0];
  if (!fit) return { status: "no_match", reason: "No transform in range maps the exemplar onto the candidate." };
  const missing = needed(fit);
  if (!missing.length) return { status: "match", reason: `A copy: ${describe(fit)}.`, ...fit };
  return {
    status: "needs_opt_in",
    reason: `A copy, ${describe(fit)}, which counts only when the script allows ${missing.join(" and ")}.`,
    ...fit,
  };
}

// SPDX-License-Identifier: Apache-2.0
import { beamTopZ, beamPlanOutline, catalogueSectionOf, clipConvexHalfPlane, convexStripSpan, convexIntersectionArea, levelOf, sectionOutlineBox, signedPolygonArea, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { beamSectionBox } from "./wood-floor/floor-framing-from-model";
import type { FramingFinding } from "./wood-framing/wall-framing-members";
import type { WoodTrussData } from "./wood-truss";
import { readWoodTruss } from "./wood-truss-part";

/**
 * Trusses from a supplier's shop drawings, checked for fit where they are placed: what each bearing sits on, the way
 * they span, how far apart they stand, and whether they fit under the roof or floor they carry. Wood roof framing and
 * steel floor and roof framing read them here. The supplier designs them, and nothing here sizes or replaces one.
 */
type Elements = Readonly<Record<string, BimElement>>;

/** How far the top of a support may be from a truss's seat. */
export const TRUSS_SEAT_TOLERANCE_MM = 13;
/** A truss's peak must sit this close to the roof's underside. */
const TRUSS_FIT_MM = 25;

export interface TrussSupport {
  readonly id: string;
  /** Convex on plan. */
  readonly footprint: readonly Vec2[];
  readonly topAt: (p: Vec2) => number | null;
}
export interface RoofTrussFit {
  readonly partId: string;
  readonly mark: string;
  readonly supplier: string | null;
  readonly spanMm: number;
  readonly plies: number;
  readonly widthMm: number;
  readonly dir: Vec2;
  /** Each bearing names the wall or beam it sits on, or null. */
  readonly bearings: readonly { readonly id: string; readonly on: string | null; readonly at: Vec2; readonly zMm: number; readonly upliftN: number | null }[];
  /** What its shop drawing says, as entered. */
  readonly data: WoodTrussData;
}
/** What steel floors and roofs hold a truss to besides. */
export interface TrussFitStrict {
  readonly host: "floor" | "roof";
  readonly holes: readonly (readonly Vec2[])[];
}
export interface TrussFitInput {
  readonly ids: readonly string[];
  readonly supports: readonly TrussSupport[];
  readonly footprint: readonly Vec2[];
  /** The ways the roof's planes rise on plan. Empty for a floor. */
  readonly rises: readonly Vec2[];
  /** The underside of the roof or floor over a place, world mm. */
  readonly underAt: (p: Vec2) => number | null;
  readonly say: (mm: number) => string;
  readonly strict?: TrussFitStrict;
}
export interface TrussFits {
  readonly fits: readonly RoofTrussFit[];
  readonly findings: readonly FramingFinding[];
  /** By part: the greatest distance to a parallel truss beside it, or null with none. Only with `strict`. */
  readonly gaps: ReadonlyMap<string, number>;
}

export function insideConvex(poly: readonly Vec2[], p: Vec2, margin = 0): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    if (!a || !b) continue;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const c = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / l;
    if (Math.abs(c) <= margin) continue;
    const sg = Math.sign(c);
    if (sign === 0) sign = sg;
    else if (sg !== sign) return false;
  }
  return true;
}

/** A beam's top as something a roof or truss sits on, or why it can't be. `rolled` also reads a catalogue section (cold-formed framing lands on a wide flange; sawn wood needs a nailer first). */
export function trussBeamSupport(elements: Elements, id: string, rolled = true): TrussSupport | { readonly error: string } {
  const el = elements[id];
  if (el?.kind !== "beam") return { error: `support ${id} is ${el ? `a ${el.kind}` : "not in the model"}: list walls and beams` };
  const section = rolled ? catalogueSectionOf(el, elements) : null;
  const size = beamSectionBox(el) ?? (section ? sectionOutlineBox(section.outline) : null);
  if (!size) return { error: `beam ${id} has no section size to bear on` };
  if (el.placement?.kind === "line" && (el.placement.rollDeg ?? 0) % 360 !== 0) return { error: `beam ${id} is rolled, so its top is not level across` };
  const z = beamTopZ(el, levelOf(elements, el)?.elevationMm ?? 0, size.depth);
  const l = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  if (!(l > 0) || !Number.isFinite(l)) return { error: `beam ${id} has no usable length to bear on` };
  const d = { x: (el.end.x - el.start.x) / l, y: (el.end.y - el.start.y) / l };
  const footprint = beamPlanOutline(el, elements, size.width);
  if (!footprint) return { error: `beam ${id} has no usable bearing footprint` };
  return {
    id, footprint,
    // The long corner of a mitre extends the top plane past the axis endpoint.
    topAt: (p) => z.start + (z.end - z.start) * ((p.x - el.start.x) * d.x + (p.y - el.start.y) * d.y) / l,
  };
}

type PlacedTruss = { id: string; at: Vec2; dir: Vec2; spacing: number | null; thick: number; span: number };

/**
 * Sweep finite spans along a common axis. A truss only separates its two
 * neighbours where its own span is present. A joint between bays has no
 * length, so it cannot create an extra support or a gap across that joint.
 */
function neighbouringGaps(run: readonly PlacedTruss[], axis: Vec2, footprint?: readonly Vec2[], holes: readonly (readonly Vec2[])[] = []) {
  const edges = new Map<string, { t: PlacedTruss; gap: number }>();
  const alongAxis = (p: Vec2) => p.x * axis.x + p.y * axis.y;
  const offsetAt = (p: Vec2) => p.y * axis.x - p.x * axis.y;
  const recordEdge = (t: PlacedTruss, gap: number) => {
    if (gap > (edges.get(t.id)?.gap ?? 0)) edges.set(t.id, { t, gap });
  };
  const spans = run.map((t) => {
    const start = alongAxis(t.at);
    const along = t.dir.x * axis.x + t.dir.y * axis.y;
    const end = start + along * t.span;
    const offset = offsetAt(t.at);
    const slope = (t.dir.y * axis.x - t.dir.x * axis.y) / along;
    return { t, low: Math.min(start, end), high: Math.max(start, end), at: (s: number) => offset + slope * (s - start) };
  });
  // Include both ends of the deck in the sweep. A strip beyond the last
  // truss, or between disjoint runs, has no local edge truss to measure from.
  const events: { s: number; span?: typeof spans[number]; add?: boolean }[] =
    spans.flatMap((span) => [{ s: span.low, span, add: true }, { s: span.high, span, add: false }]);
  const unsupported: number[] = [];
  if (footprint?.length) {
    const limits = footprint.map(alongAxis);
    events.push({ s: Math.min(...limits) }, { s: Math.max(...limits) });
  }
  events.sort((a, b) => a.s - b.s);
  const active = new Set<typeof spans[number]>();
  const widest = new Map<string, { a: PlacedTruss; b: PlacedTruss; gap: number }>();
  for (const [i, event] of events.entries()) {
    if (event.span) {
      if (event.add) active.add(event.span);
      else active.delete(event.span);
    }
    const from = event.s, to = events[i + 1]?.s;
    if (to === undefined || to - from < 1e-6) continue;
    const clip = (ring: readonly Vec2[]) => clipConvexHalfPlane(clipConvexHalfPlane(ring, p => alongAxis(p) - from), p => to - alongAxis(p));
    const strip = footprint && clip(footprint);
    const area = strip && strip.length >= 3 ? Math.abs(signedPolygonArea(strip)) : 0;
    if (!active.size) {
      if (area > 1e-6 && area - holes.reduce((sum, hole) => sum + Math.abs(signedPolygonArea(clip(hole))), 0) > 1e-6) {
        unsupported.push(to - from);
      }
      continue;
    }
    const mid = (from + to) / 2;
    const ordered = [...active].sort((a, b) => a.at(mid) - b.at(mid));
    const low = ordered[0], high = ordered[ordered.length - 1];
    if (strip && area > 1e-6 && low && high) {
      // Only a truss spanning this strip can support its edge. Overhang is
      // linear along each clipped edge, even for a skew truss or a taper.
      for (const point of strip) {
        const s = alongAxis(point), offset = offsetAt(point);
        recordEdge(low.t, low.at(s) - offset);
        recordEdge(high.t, offset - high.at(s));
      }
    }
    for (let j = 1; j < ordered.length; j++) {
      const a = ordered[j - 1], b = ordered[j];
      if (!a || !b) continue;
      // Nearly parallel trusses may diverge. The largest gap lies at one end.
      const gap = Math.max(Math.abs(b.at(from) - a.at(from)), Math.abs(b.at(to) - a.at(to)));
      const key = JSON.stringify([a.t.id, b.t.id]);
      if (gap > (widest.get(key)?.gap ?? -1)) widest.set(key, { a: a.t, b: b.t, gap });
    }
  }
  return { pairs: widest.values(), edges: edges.values(), unsupported };
}

export function fitTrusses(elements: Elements, input: TrussFitInput): TrussFits {
  const { supports, say, strict } = input;
  const findings: FramingFinding[] = [];
  const error = (code: string, id: string, message: string) => { findings.push({ code, severity: "error", message, incomplete: true, ...(strict ? { subject: `${code}:${id}` } : {}) }); };
  const warn = (code: string, id: string, message: string) => { findings.push({ code, severity: "warning", message, ...(strict ? { subject: `${code}:${id}` } : {}) }); };
  const fits: RoofTrussFit[] = [];
  const placed: PlacedTruss[] = [];
  for (const id of input.ids) {
    const part = elements[id];
    if (!part || part.kind !== "part") { error("bad-truss", id, `Truss ${id} is not a placed part in the model.`); continue; }
    const type = elements[part.typeId];
    const truss = type?.kind === "part_type" ? readWoodTruss(type.definition) : { ok: false as const, problem: `${id}'s type is not in the model` };
    if (!truss.ok) { error("bad-truss", id, `Truss ${id}: ${truss.problem}`); continue; }
    const d = truss.data;
    if (strict && d.material !== "steel") { error("truss-wood", id, `Truss ${id} (${d.mark}) is wood, and this ${strict.host} is framed in steel. Frame it as a wood ${strict.host}, or place a steel truss.`); continue; }
    if (!strict && d.material === "steel") { error("truss-steel", id, `Truss ${id} (${d.mark}) is steel, and this roof is framed in wood. Frame it with structural.steelRoof.`); continue; }
    const rad = (part.rotationDeg * Math.PI) / 180;
    const dir = { x: Math.cos(rad), y: Math.sin(rad) };
    const zSeat = (levelOf(elements, part)?.elevationMm ?? 0) + part.offsetMm;
    const planAt = (x: number): Vec2 => ({ x: part.position.x + dir.x * x, y: part.position.y + dir.y * x });
    const thick = d.plies * d.plyThicknessMm;
    const bearings = d.bearings.map((b) => {
      const c = planAt(b.fromMm + b.widthMm / 2);
      const z = zSeat + b.elevationMm;
      const none = { id: b.id, on: null, at: c, zMm: z, upliftN: b.upliftN ?? null };
      // A wall can lie directly below a beam. Keep the first plan hit for the
      // height diagnostic, but prefer a full seat at the bearing elevation.
      let first: { id: string; top: number | null } | undefined;
      let seat: { id: string; width: number } | undefined;
      const start = planAt(b.fromMm);
      const minimum = b.widthMm - 2; // Allow 2 mm for drawing and placement rounding.
      for (const support of supports) {
        if (!insideConvex(support.footprint, c)) continue;
        const top = support.topAt(c);
        first ??= { id: support.id, top };
        if (top === null || Math.abs(top - z) > TRUSS_SEAT_TOLERANCE_MM) continue;
        const interval = convexStripSpan(support.footprint, start, dir, b.widthMm, thick);
        if (!interval) { seat ??= { id: support.id, width: 0 }; continue; }
        const width = interval[1] - interval[0];
        if (!seat || width > seat.width) seat = { id: support.id, width };
        if (width >= minimum) break;
      }
      const name = `Truss ${id} (${d.mark}) bearing ${b.id}`;
      if (!first) { error("truss-bearing", `${id}:${b.id}`, `${name} is over no listed wall or beam.`); return none; }
      if (!seat) {
        const { top } = first;
        error("truss-bearing", `${id}:${b.id}`, `${name}: the top of ${first.id} is ${top === null ? "unreadable" : `${say(top - z)} ${top > z ? "above" : "below"} the truss's seat`}.`);
        return none;
      }
      if (seat.width <= 0 || seat.width < minimum) {
        error(strict ? "truss-bearing-short" : "truss-bearing", `${id}:${b.id}`, `${name} sits on ${say(seat.width)} of ${seat.id}. Its drawing needs ${say(b.widthMm)}.`);
        if (!strict || seat.width <= 0) return none;
      }
      return { ...none, on: seat.id };
    });
    if (input.rises.length && !input.rises.some((r) => Math.abs((dir.x * r.y - dir.y * r.x) / (Math.hypot(r.x, r.y) || 1)) < 0.02)) warn("truss-direction", id, `Truss ${id} (${d.mark}) does not span with the roof's slope: check it is the truss for this roof.`);
    if (![planAt(0), planAt(d.spanMm)].every((p) => insideConvex(input.footprint, p, 2))) warn("truss-outside", id, `Truss ${id} (${d.mark}) runs past the ${strict?.host ?? "roof"}'s outline.`);
    // Its peak against the underside above it.
    const peak = Object.values(d.points).reduce((best, p) => (p[1] > best[1] ? p : best), [0, -Infinity] as [number, number]);
    const under = input.underAt(planAt(peak[0]));
    if (under !== null && Number.isFinite(peak[1]) && Math.abs(zSeat + peak[1] - under) > TRUSS_FIT_MM) {
      const off = zSeat + peak[1] - under;
      warn("truss-height", id, `Truss ${id} (${d.mark}): its peak is ${say(off)} ${off > 0 ? "above" : "below"} the ${strict?.host ?? "roof"}'s underside.`);
    }
    for (const [i, hole] of (strict?.holes ?? []).entries()) {
      const along = (p: Vec2) => (p.x - part.position.x) * dir.x + (p.y - part.position.y) * dir.y;
      const across = (p: Vec2) => (p.y - part.position.y) * dir.x - (p.x - part.position.x) * dir.y;
      const met = [along, (p: Vec2) => d.spanMm - along(p), (p: Vec2) => across(p) + thick / 2, (p: Vec2) => thick / 2 - across(p)].reduce((ring, side) => clipConvexHalfPlane(ring, side), [...hole]);
      if (Math.abs(signedPolygonArea(met)) > 100) error("truss-in-opening", `${id}:${i}`, `Truss ${id} (${d.mark}) runs across opening ${i + 1} of the ${strict?.host}. A truss is never cut here: move it, or have its supplier frame the opening.`);
    }
    fits.push({ partId: id, mark: d.mark, supplier: [d.supplier?.name, d.supplier?.job, d.supplier?.drawing].filter(Boolean).join(", ") || null, spanMm: d.spanMm, plies: d.plies, widthMm: d.plies * d.plyThicknessMm, dir, bearings, data: d });
    placed.push({ id, at: part.position, dir, spacing: d.spacingMm ?? null, thick, span: d.spanMm });
  }

  // Spacing: neighbours along the run, against what the supplier designed for. A steel set may hold runs that span different ways.
  const gaps = new Map<string, number>();
  const runs: (typeof placed)[] = [];
  for (const t of placed) {
    const run = runs.find(([r]) => r && Math.abs(r.dir.x * t.dir.y - r.dir.y * t.dir.x) < 0.02);
    if (run) run.push(t); else runs.push([t]);
  }
  for (const run of runs) {
    const [first] = run;
    if (!first) continue;
    const off = (p: Vec2) => p.x * -first.dir.y + p.y * first.dir.x;
    if (strict) {
      // Test finite footprints, not infinite parallel lines. Sweep across the
      // run so separated bays on the same centreline cannot mask a duplicate.
      const footprints = run.map(({ id, at, dir, span, thick }) => {
        const point = (s: number, t: number) => ({ x: at.x + dir.x * s - dir.y * t, y: at.y + dir.y * s + dir.x * t });
        const h = Math.max(0, (thick - 1) / 2); // preserve 1 mm lateral tolerance
        const ring = [point(0, -h), point(span, -h), point(span, h), point(0, h)];
        return { id, ring, low: Math.min(...ring.map(off)), high: Math.max(...ring.map(off)) };
      }).sort((a, b) => a.low - b.low);
      let reach = -Infinity;
      for (const [i, b] of footprints.entries()) {
        if (b.low < reach) {
          for (let j = i - 1; j >= 0; j--) {
            const a = footprints[j];
            if (!a || a.high <= b.low || convexIntersectionArea(a.ring, b.ring) <= 1) continue;
            error("truss-overlap", b.id, `Trusses ${a.id} and ${b.id} overlap. Check the layout before using support loads.`);
            break;
          }
        }
        reach = Math.max(reach, b.high);
      }
    }
    const { pairs, edges, unsupported } = neighbouringGaps(run, first.dir, strict && runs.length === 1 ? input.footprint : undefined, strict?.holes);
    for (const { a, b, gap } of pairs) {
      const limit = Math.min(a.spacing ?? Infinity, b.spacing ?? Infinity);
      if (strict) {
        for (const t of [a, b]) gaps.set(t.id, Math.max(gaps.get(t.id) ?? 0, gap));
      }
      if (Number.isFinite(limit) && gap > limit + TRUSS_SEAT_TOLERANCE_MM) warn("truss-spacing", `${a.id}:${b.id}`, `Trusses ${a.id} and ${b.id} are ${say(gap)} apart, more than the ${say(limit)} the supplier designed them for.`);
    }
    if (!strict) continue;
    for (const [i, length] of unsupported.entries()) {
      warn("truss-edge", `unspanned:${i}`, `No listed truss spans a ${say(length)} strip of the ${strict.host}. Check how that strip is supported.`);
    }
    for (const { t, gap } of edges) {
      if (t.spacing !== null && gap > t.spacing + TRUSS_SEAT_TOLERANCE_MM) warn("truss-edge", t.id, `The ${strict.host} runs ${say(gap)} past its last truss, ${t.id}, more than one spacing. Nothing listed here carries it.`);
    }
  }
  return { fits, findings, gaps };
}

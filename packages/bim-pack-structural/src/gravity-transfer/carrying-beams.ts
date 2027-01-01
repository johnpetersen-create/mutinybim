// SPDX-License-Identifier: Apache-2.0
import {
  assignedMaterialId, beamPlanOutline, beamTopZ, beamVerticalDepthMm, clipPolygonToConvex, elementsOfKind,
  isAnalyticalStandIn, levelOf, pointInPolygon, signedPolygonArea, type BimElement, type Vec2,
} from "@permitzip/bim-kernel";
import { footingPlanOutline } from "../bodies";
import { beamLabelOf, memberSectionOf, type FrameSupports } from "../frame";
import { foundationsUnder } from "../load-path";
import { memberMaterial } from "../member-material";
import { columnPlanPolygonsOf } from "../post-seat";
import { sameStructureAs } from "../support-chain";
import { beamSectionBox } from "../wood-floor/floor-framing-from-model";
import { NO_FORCE, type PostNode, type SpanNode, type Target, type TransferVia } from "./transfer-engine";

type Elements = Readonly<Record<string, BimElement>>;
type Beam = Extract<BimElement, { kind: "beam" }>;
type Ring = readonly Vec2[];
export const PLAN_SLACK_MM = 25;
export const POCKET_FIT_MM = 13;

/** Bound the number of grid cells even for a damaged or exceptionally long member. */
export class Grid<T> {
  private readonly cells = new Map<string, T[]>();
  private readonly large: T[] = [];
  private readonly all: T[] = [];
  constructor(private readonly cell: number) {}

  private keys(min: Vec2, max: Vec2): string[] | null {
    const x = Math.floor(min.x / this.cell), y = Math.floor(min.y / this.cell);
    const nx = Math.floor(max.x / this.cell) - x + 1, ny = Math.floor(max.y / this.cell) - y + 1;
    if (!(nx > 0 && ny > 0 && nx * ny <= 4096)) return null;
    const keys: string[] = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) keys.push(`${x + i},${y + j}`);
    return keys;
  }

  add(item: T, min: Vec2, max: Vec2) {
    this.all.push(item);
    const keys = this.keys(min, max);
    if (!keys) this.large.push(item);
    else for (const k of keys) {
      const list = this.cells.get(k);
      if (list) list.push(item);
      else this.cells.set(k, [item]);
    }
  }

  at(p: Vec2): readonly T[] {
    const hits = this.cells.get(`${Math.floor(p.x / this.cell)},${Math.floor(p.y / this.cell)}`) ?? [];
    return this.large.length ? hits.concat(this.large) : hits;
  }

  near(poly: Ring): Iterable<T> {
    const { min, max } = bounds(poly);
    const keys = this.keys(min, max);
    if (!keys) return this.all;
    const hits = new Set(this.large);
    for (const k of keys) for (const item of this.cells.get(k) ?? []) hits.add(item);
    return hits;
  }
}

function bounds(poly: Ring, pad = 0) {
  const xs = poly.map(p => p.x), ys = poly.map(p => p.y);
  return { min: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad }, max: { x: Math.max(...xs) + pad, y: Math.max(...ys) + pad } };
}

/** Area and area-weighted position of a polygon (either winding). */
export function areaMoment(poly: readonly Vec2[]): { readonly area: number; readonly cx: number; readonly cy: number } {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2;
    const q = poly[(i + 1) % poly.length] as Vec2;
    const k = p.x * q.y - q.x * p.y;
    a += k;
    cx += (p.x + q.x) * k;
    cy += (p.y + q.y) * k;
  }
  if (Math.abs(a) < 1e-9) return { area: 0, cx: 0, cy: 0 };
  return { area: Math.abs(a / 2), cx: cx / (3 * a), cy: cy / (3 * a) };
}

export interface WallGeom {
  readonly id: string;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly baseZ: number;
  readonly topZ: number;
  readonly thickness: number;
  readonly levelId: string;
  /** Its base along it, where the base slopes or steps. */
  readonly baseAt?: (s: number) => number;
}

/** Clip against a counterclockwise beam. Take moments near the origin for sites far from (0,0). */
function contact(outline: Ring, beam: Ring) {
  if (beam.length < 3 || outline.length < 3) return null;
  const poly = clipPolygonToConvex(outline, beam);
  const o = poly[0];
  if (!o) return null;
  const { area, cx, cy } = areaMoment(poly.map(p => ({ x: p.x - o.x, y: p.y - o.y })));
  return area > 1 ? { poly, at: { x: o.x + cx, y: o.y + cy }, area } : null;
}

/** The load acts at the centroid of the part of the post that bears. */
function columnContact(parts: readonly Ring[], beam: Ring) {
  const hits = parts.flatMap(p => contact(p, beam) ?? []);
  const area = hits.reduce((v, h) => v + h.area, 0);
  return area ? hits.reduce((p, h) => ({
    x: p.x + h.at.x * h.area / area, y: p.y + h.at.y * h.area / area,
  }), { x: 0, y: 0 }) : null;
}

/** Extreme sections of a clipped contact, including contacts to one side of the axis. */
function contactEnds(poly: Ring, b: Shape): [Vec2, Vec2] {
  const stations = poly.map(b.station);
  const mid = (s: number) => {
    const edge = poly.filter((_, i) => Math.abs((stations[i] ?? Infinity) - s) < 1e-6);
    return edge.reduce((q, p) => ({ x: q.x + p.x / edge.length, y: q.y + p.y / edge.length }), { x: 0, y: 0 });
  };
  return [mid(Math.min(...stations)), mid(Math.max(...stations))];
}

function axis(a: Vec2, b: Vec2) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const dx = (b.x - a.x) / (length || 1), dy = (b.y - a.y) / (length || 1);
  return {
    length, dx, dy,
    station: (p: Vec2) => (p.x - a.x) * dx + (p.y - a.y) * dy,
    point: (s: number, off = 0) => ({ x: a.x + dx * s - dy * off, y: a.y + dy * s + dx * off }),
  };
}

function beamPlan(elements: Elements, b: Beam) {
  const box = beamSectionBox(b);
  // The nominal band for an unreadable section can only identify a refusal.
  const width = box?.width ?? 300;
  const outline = beamPlanOutline(b, elements, width);
  const poly = outline && signedPolygonArea(outline) < 0 ? [...outline].reverse() : outline;
  return { box, width, poly };
}

function beamShape(elements: Elements, b: Beam, { box, width, poly }: ReturnType<typeof beamPlan>) {
  const line = axis(b.start, b.end);
  const roll = b.placement?.kind === "line" ? (b.placement.rollDeg ?? 0) % 360 : 0;
  const top = beamTopZ(b, levelOf(elements, b)?.elevationMm ?? 0, box?.depth ?? 0);
  const depth = beamVerticalDepthMm(b, box?.depth ?? 0);
  const topAt = (p: Vec2) => top.start + (top.end - top.start) * line.station(p) / (line.length || 1);
  const problem = b.placement?.kind !== "line" || !line.length || !poly || !Number.isFinite(top.start + top.end)
    ? `beam ${b.id} needs a straight line with two different ends and a readable outline`
    : !box ? `beam ${b.id} has no section size, so what bears on it can't be checked`
    : roll !== 0 ? `beam ${b.id} is rolled ${roll}°, so its top is not level across: what bears on it is not checked here` : null;
  return { ...line, id: b.id, poly: poly ?? [], width, depth, topAt, baseAt: (p: Vec2) => topAt(p) - depth, problem,
    topZ: Math.max(top.start, top.end), baseZ: Math.min(top.start, top.end) - depth };
}
type Shape = ReturnType<typeof beamShape>;

/** Index the plan once. Only reached beams have their bearings resolved. */
function supportIndex(elements: Elements, supports: FrameSupports) {
  const grid = new Grid<string>(4000);
  const beams = new Map<string, () => Shape>();
  for (const b of elementsOfKind(elements, "beam")) {
    if (b.kind !== "beam") continue;
    const plan = beamPlan(elements, b);
    let shape: Shape | undefined;
    beams.set(b.id, () => shape ??= beamShape(elements, b, plan));
    const box = bounds(plan.poly ?? [b.start, b.end], PLAN_SLACK_MM);
    grid.add(b.id, box.min, box.max);
  }
  for (const c of supports.columns) {
    const box = bounds([c.position], Math.hypot(c.sizeMm.x, c.sizeMm.y) / 2 + PLAN_SLACK_MM);
    grid.add(c.id, box.min, box.max);
  }
  for (const f of supports.footings) {
    const box = bounds([f.position], f.outline ? Math.max(...f.outline.map(p => Math.hypot(p.x, p.y))) : Math.hypot(f.size.x, f.size.y) / 2);
    grid.add(f.id, box.min, box.max);
  }
  return { grid, beams };
}
const indexes = new WeakMap<Elements, ReturnType<typeof supportIndex>>();

function traceable(elements: Elements, el: BimElement) {
  // memberMaterial checks the steel joist, steel and precast classes as well as designations.
  if (isAnalyticalStandIn(el) || memberSectionOf(elements, el)) return false;
  const { material, family } = memberMaterial({ elements }, el);
  if (material === "conflict" || material === "steel" || material === "precast" || family === "concrete" || family === "masonry") return false;
  const raw = assignedMaterialId(elements, el) ?? ("material" in el ? el.material : undefined);
  return el.kind === "beam" || family === "timber" || (typeof raw === "string" && /^(?:lumber|glulam|architecture\.wood)$/i.test(raw));
}

type Pocket = { id: string; atMm: number; widthMm: number; bearingMm: number };
type Context = {
  elements: Elements;
  supports: FrameSupports;
  walls: Grid<WallGeom>;
  wallDetails: (id: string) => { bearing: boolean; pockets: readonly (Pocket & { framed: boolean })[] };
  dependsOn: Set<string>;
  pocketError: (beam: string, wall: string, pocket: string, at: Vec2, off: number) => string;
};
type Seat = { s: number; at: Vec2; z: number; priority: number; id: string; via: TransferVia; why?: string };
const POCKET = 0, COLUMN = 1, WALL = 2, BEAM = 3, FOUNDATION = 4;
const SAME_SEAT_MM = 100, END_MM = 150;

export function carryingMembers(ctx: Context) {
  const { elements, supports, dependsOn } = ctx;
  const index = () => {
    let hit = indexes.get(elements);
    if (!hit) indexes.set(elements, hit = supportIndex(elements, supports));
    return hit;
  };
  const compatible = (src: string, id: string) => {
    const el = elements[id];
    if (!el || src === id) return false;
    dependsOn.add(id);
    if ("typeId" in el && el.typeId) dependsOn.add(el.typeId);
    const topLevel = supports.columnById.get(id)?.topLevelId;
    if (topLevel) dependsOn.add(topLevel);
    const level = levelOf(elements, el);
    if (level) dependsOn.add(level.id);
    return sameStructureAs({ elements }, src, id);
  };
  const padsAt = (src: string, at: Vec2, z: number) =>
    foundationsUnder(supports.footings, at, z, id => compatible(src, id));

  const targets = new Map<string, Target>();
  const nodes = new Map<string, SpanNode | PostNode>();
  const pending: Shape[] = [];
  function target(id: string): Target {
    const existing = targets.get(id);
    if (existing) return existing;
    dependsOn.add(id);
    const el = elements[id];
    let t: Target = { kind: "handoff", id };
    if (el && traceable(elements, el)) {
      const c = supports.columnById.get(id);
      const b = el.kind === "beam" ? index().beams.get(id)?.() : undefined;
      if (c) {
        nodes.set(id, { kind: "post", id, label: id, setId: "model", at: c.position, baseZ: c.baseZMm, topZ: c.topZMm, widthMm: c.sizeMm.x, depthMm: c.sizeMm.y });
        t = { kind: "node", id };
      } else if (b && !b.problem) {
        pending.push(b);
        t = { kind: "node", id };
      } else t = { kind: "missing", why: b?.problem ?? `check the placement and size of ${id}` };
    }
    targets.set(id, t);
    return t;
  }

  function span(b: Shape): SpanNode {
    const seats: Seat[] = [];
    const infill: Seat[] = [];
    const pads: { seat: Seat; lo: number; hi: number }[] = [];
    const station = (at: Vec2) => Math.max(0, Math.min(b.length, b.station(at)));
    const seat = (id: string, at: Vec2, priority: number, via: TransferVia = "bearing", why?: string): Seat =>
      ({ id, at, priority, via, why, s: station(at), z: b.baseAt(at) });
    for (const id of index().grid.near(b.poly)) {
      if (!compatible(b.id, id)) continue;
      const el = elements[id];
      if (!el) continue;
      const c = supports.columnById.get(id);
      if (c) {
        if (isAnalyticalStandIn(el)) continue;
        const at = columnContact(columnPlanPolygonsOf(elements, c), b.poly);
        if (!at) continue;
        const z = b.baseAt(at), gap = z - c.topZMm;
        if (c.baseZMm < z - PLAN_SLACK_MM && gap >= -25 && gap <= 50) seats.push(seat(id, at, COLUMN));
        continue;
      }
      const other = index().beams.get(id)?.();
      if (other) {
        const hit = contact(other.poly, b.poly);
        if (!hit) continue;
        const { at } = hit;
        const z = b.baseAt(at), gap = z - other.topAt(at);
        const end = Math.min(station(at), b.length - station(at)) <= b.width + 25;
        const s = other.station(at);
        const interior = Math.min(s, other.length - s) > other.width + 25;
        if (gap >= -13 && gap <= 50 && (z > other.baseAt(at) + 13 || !other.depth)) seats.push(seat(id, at, BEAM, "bearing", other.problem ?? undefined));
        else if (end && interior && gap < 0 && b.topAt(at) > other.baseAt(at) && Math.abs(b.dx * other.dy - b.dy * other.dx) > 0.02) {
          seats.push(seat(id, at, BEAM, "hung", other.problem ?? undefined));
        }
        continue;
      }
      const outline = footingPlanOutline(el);
      const hit = outline && contact(outline, b.poly);
      if (!hit) continue;
      const [start, end] = contactEnds(hit.poly, b);
      const lo = station(start), hi = station(end);
      const points: Vec2[] = [];
      if (lo <= 1) points.push(start);
      if (hi >= b.length - 1) points.push(end);
      if (!points.length) points.push(hit.at);
      for (const at of points) {
        for (const pad of padsAt(b.id, at, b.baseAt(at))) {
          // A strip spanning both ends can still carry one end when the other has a seat.
          const strip = points.length === 2;
          pads.push({ seat: seat(pad.id, at, FOUNDATION),
            lo: strip && at === end ? hi - END_MM : lo,
            hi: strip && at === start ? lo + END_MM : hi });
        }
      }
    }

    for (const w of ctx.walls.near(b.poly)) {
      if (!compatible(b.id, w.id)) continue;
      const line = axis(w.a, w.b), half = w.thickness / 2;
      const overlap = (lo: number, hi: number) => contact([line.point(lo, -half), line.point(hi, -half), line.point(hi, half), line.point(lo, half)], b.poly);
      const hit = overlap(0, line.length);
      if (!hit) continue;
      const details = ctx.wallDetails(w.id);
      if (!details.bearing) continue;
      for (const p of details.pockets) {
        const fit = overlap(Math.max(0, p.atMm - p.widthMm / 2), Math.min(line.length, p.atMm + p.widthMm / 2));
        if (!fit) continue;
        const z = b.baseAt(fit.at), off = z - (w.baseZ + p.bearingMm);
        if (Math.abs(off) <= POCKET_FIT_MM) {
          seats.push(seat(w.id, fit.at, POCKET, "bearing", p.framed ? undefined : `pocket ${p.id} in wall ${w.id} has no supporting studs`));
        }
        else if (z >= w.baseZ && z < w.topZ - POCKET_FIT_MM) {
          seats.push(seat(w.id, fit.at, POCKET, "bearing", ctx.pocketError(b.id, w.id, p.id, fit.at, off)));
        }
      }
      const onPlate = (at: Vec2) => b.baseAt(at) - w.topZ >= -13 && b.baseAt(at) - w.topZ <= 25.4;
      const [start, end] = contactEnds(hit.poly, b);
      const lo = station(start), hi = station(end);
      if (Math.abs(line.dx * b.dy - line.dy * b.dx) <= 0.02 && hi - lo > 2 * END_MM) {
        infill.push(...[start, end].filter(onPlate).map(at => seat(w.id, at, WALL)));
      } else if (onPlate(hit.at)) seats.push(seat(w.id, hit.at, WALL));
    }
    // A long parallel plate between posts is infill. Without end bearings use the ends of its contact.
    if (!seats.some(s => s.s <= END_MM) || !seats.some(s => s.s >= b.length - END_MM)) seats.push(...infill);
    // A pad under a short post can also be within the foundation search height.
    // Never turn the same footprint into a second bearing beside the post.
    const bearings = seats.slice();
    for (const pad of pads) {
      if (!bearings.some(s => s.s >= pad.lo && s.s <= pad.hi)) seats.push(pad.seat);
    }

    const chosen: Seat[] = [];
    for (const s of seats.sort((a, b) => a.priority - b.priority || a.s - b.s || a.id.localeCompare(b.id))) {
      if (!chosen.some(x => Math.abs(x.s - s.s) <= SAME_SEAT_MM)) chosen.push(s);
    }
    chosen.sort((a, b) => a.s - b.s);
    const first = chosen[0], last = chosen.at(-1);
    const a = first && (chosen.length > 1 || first.s <= END_MM) ? first : undefined;
    const end = last && (chosen.length > 1 || (!a && last.s >= b.length - END_MM)) ? last : undefined;
    const resolve = (s: Seat | undefined): Target => {
      if (!s) return { kind: "missing", why: chosen.length && !a && !end ? `beam ${b.id} has only one interior support` : `beam ${b.id} has no bearing at this end` };
      if (s.why) return { kind: "missing", why: s.why };
      if (s.priority === FOUNDATION) return { kind: "foundation", id: s.id };
      if (s.priority === WALL || s.priority === POCKET) return { kind: "node", id: s.id };
      return target(s.id);
    };
    const via = (s: Seat | undefined, t: Target): TransferVia => s?.priority === COLUMN && t.kind === "node" ? "post" : s?.via ?? "bearing";
    const left = resolve(a), right = resolve(end);
    const sa = a?.s ?? 0, sb = end?.s ?? b.length;
    const overhang: [number, number] = [sa > 1 ? sa : 0, b.length - sb > 1 ? b.length - sb : 0];
    const between = chosen.slice(1, -1).map(s => {
      const t = resolve(s);
      return { station: s.s - sa, target: t, via: via(s, t), at: s.at, z: s.z };
    });
    const el = elements[b.id];
    return {
      kind: "span", role: "carrying_beam", setId: "model", id: b.id, label: (el && beamLabelOf(elements, el)) || b.id,
      widthMm: b.width, baseZ: b.baseZ, topZ: b.topZ, concentrated: true, ownLoad: NO_FORCE, ownAt: 0, loadIds: [],
      a: b.point(sa), b: b.point(sb), supports: [left, right], vias: [via(a, left), via(end, right)],
      seats: [a ?? seat("", b.point(sa), BEAM), end ?? seat("", b.point(sb), BEAM)],
      ...(overhang.some(Boolean) ? { overhang } : {}),
      ...(between.length || overhang.some(Boolean) ? { continuous: { between, pieces: [] } } : {}),
    };
  }

  function drain() {
    // target() records a beam before appending it, even when two beams name each other.
    for (const b of pending) nodes.set(b.id, span(b));
    pending.length = 0;
    return nodes;
  }

  function below(src: string, at: Vec2, z: number, maxGap: number) {
    const post = supports.columnById.get(src);
    const parts = post && columnPlanPolygonsOf(elements, post);
    const candidates = parts?.length ? index().grid.near(parts.flat()) : index().grid.at(at);
    let best: { id: string; at: Vec2; gap: number; problem?: string | null } | undefined;
    for (const id of candidates) {
      if (!compatible(src, id)) continue;
      const b = index().beams.get(id)?.();
      if (b) {
        const point = parts ? columnContact(parts, b.poly) : pointInPolygon(at, b.poly, PLAN_SLACK_MM) ? at : null;
        if (!point) continue;
        const gap = z - b.topAt(point);
        if (gap >= -PLAN_SLACK_MM && gap <= maxGap && (!best || Math.abs(gap) < Math.abs(best.gap))) {
          best = { id, at: point, gap, problem: b.problem };
        }
      }
      const c = supports.columnById.get(id);
      const el = elements[id];
      if (!c || !el || isAnalyticalStandIn(el)) continue;
      const gap = z - c.topZMm;
      if (gap < -PLAN_SLACK_MM || gap > maxGap || (best && Math.abs(gap) >= Math.abs(best.gap))) continue;
      if (columnPlanPolygonsOf(elements, c).some(poly => pointInPolygon(at, poly, PLAN_SLACK_MM))) best = { id, at, gap };
    }
    if (!best) return null;
    const support: Target = best.problem ? { kind: "missing", why: best.problem } : target(best.id);
    return { target: support, at: best.at };
  }
  return { target, compatible, padsAt, below, drain };
}

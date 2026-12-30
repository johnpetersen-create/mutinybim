// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "../../types";
import { add3, len3, scale3, segmentAxis, sub3 } from "../geometry";
import { spiralSeamOf, spiralStrip } from "./spiral-seam";
import { isFaceConnection } from "../topology";
import type { RunPoint, RunSegment } from "../types";
import { fittingBody, ringPoint, segmentRings, straightPiece, type FittingMesh, type Ring } from "./geometry";

const QUARTER = Math.PI / 2;
const EPS = 1e-8;

/** A quarter of the ring, and one value for each of the four. */
type Quarter = 0 | 1 | 2 | 3;
type PerQuarter = [number, number, number, number];
/** Each quarter with the one after it. */
const QUARTERS: readonly (readonly [Quarter, Quarter])[] = [[0, 1], [1, 2], [2, 3], [3, 0]];

interface Opening {
  face: Quarter; // ring quadrants start on the left, top, right and bottom axes
  s: number;
  along: number;
  across: number;
  round: boolean;
}

/** Half the arc removed, in ringPoint's parameter. Project the connector
 * straight into the near skin: its width across a curved face is a chord. */
function angle(profile: Ring, opening: Opening, s: number): number {
  const { face, along, across, round } = opening;
  const offset = Math.abs(s - opening.s);
  const span = round ? offset >= along - EPS ? 0 : Math.sqrt(along * along - offset * offset) : across;
  const depth = len3(face % 2 ? profile.b : profile.a);
  const half = len3(face % 2 ? profile.a : profile.b);
  if (profile.shape === "rect") return Math.atan(Math.min(1, span / half));
  // A flat oval is a pair of semicircles joined by straight sides.
  const radius = Math.min(depth, half);
  const t = Math.min(half, span);
  const u = Math.max(0, t - (half - radius));
  return Math.atan2(t, depth - radius + Math.sqrt(Math.max(0, radius * radius - u * u)));
}

interface Section {
  s: number;
  center: RunPoint;
  vertices: Map<number, number>;
  cuts: PerQuarter;
  after: PerQuarter;
}

/** Remaining straight pipe by station after inline returns replace their
 * laying length. This is the visible skin only. The routed axis stays whole. */
export function interruptedPipeSpans(elements: ModelState["elements"], seg: RunSegment): [number, number][] | null {
  if (seg.domain !== "pipe" || seg.flex || !seg.branches.length) return null;
  const cuts: [number, number][] = [];
  for (const id of seg.branches) {
    const f = elements[id];
    if (f?.kind !== "run_fitting" || f.fittingType !== "accessory" || f.host?.segmentId !== seg.id) continue;
    const body = fittingBody(elements, f);
    if (body.family?.pipe?.accessory !== "trap" || !body.lengthMm || !body.tubes.length) continue;
    cuts.push([f.host.s - body.lengthMm / 2, f.host.s + body.lengthMm / 2]);
  }
  if (!cuts.length) return null;
  const { cutStart, lengthMm } = straightPiece(elements, seg);
  const last = cutStart + lengthMm;
  let next = cutStart;
  const spans: [number, number][] = [];
  for (const [a, b] of cuts.sort(([x], [y]) => x - y)) {
    if (a > next + EPS) spans.push([next, Math.min(a, last)]);
    next = Math.max(next, b);
    if (next >= last) break;
  }
  if (next < last - EPS) spans.push([next, last]);
  return spans;
}

/**
 * The straight skin between fitting faces, with the connected ports cut out.
 * Coordinates follow fittingMesh (mm above the level unless lifted). No
 * guessed wall gauge, clearance or transition. Null keeps the normal fast
 * path, including for conventional takeoffs with their own fitting body.
 */
export function faceOpeningMesh(elements: ModelState["elements"], seg: RunSegment,
  options: { profile?: Ring; radialSegments?: number; floorMm?: number; splitCreases?: boolean } = {}): FittingMesh | null {
  const seam = options.profile ? null : spiralSeamOf(seg);
  if ((!seg.branches.length && !seam) || seg.flex) return null;
  const spans = interruptedPipeSpans(elements, seg);
  if (!spans && seg.start.z !== seg.end.z) return null;
  const holes: Opening[] = [];
  for (const id of seg.branches) {
    const tap = elements[id];
    if (tap?.kind !== "run_fitting" || tap.host?.segmentId !== seg.id || !isFaceConnection(elements, tap)) continue;
    const { face, s, side } = tap.host;
    const [port] = tap.ports;
    if (!port) continue;
    const { size } = port;
    if (size.shape !== "rect" && size.shape !== "round") continue;
    const width = size.shape === "rect" ? size.width : size.diameter;
    const height = size.shape === "rect" ? size.height : size.diameter;
    holes.push({ face: face === "top" ? 1 : face === "bottom" ? 3 : side === 1 ? 0 : 2, s,
      along: (face ? height : width) / 2, across: (face ? width : height) / 2, round: size.shape === "round" });
  }
  if (!holes.length && !spans && !seam) return null;
  const { start, lengthMm } = segmentRings(elements, seg);
  if (lengthMm <= 0) return null;
  const profile = options.profile ?? start;
  const axis = segmentAxis(seg);
  const first = len3(sub3(start.center, seg.start));
  const last = first + lengthMm;
  const count = Math.min(64, Math.max(2, Math.ceil((options.radialSegments || 32) / 4)));
  const samples = profile.shape === "rect" ? 2 : count;

  // Only a port edge or a circular rim sample needs a new cross-section.
  // Sweep stations in order, considering only ports crossing this strip.
  const stops = new Set(spans?.flat() ?? [first, last]);
  const starts = spans && new Set(spans.map(([a]) => a));
  for (const hole of holes) {
    const n = hole.round ? 2 * count : 1;
    for (let i = 0; i <= n; i++) {
      const s = hole.s - hole.along * Math.cos(Math.PI * i / n);
      if (s > first && s < last) stops.add(s);
    }
  }
  holes.sort((a, b) => (a.s - a.along) - (b.s - b.along));
  // Leave smooth bands for mounts, clipped to the actual fitting faces.
  // The stops also keep partial hole rims out of the folded strips.
  const seats: { lo: number; hi: number }[] = [];
  if (seam) for (const hole of holes) {
    const half = hole.along + Math.max(seam.seat, 0.001);
    const lo = hole.s - half, hi = hole.s + half;
    if (lo > first && lo < last) stops.add(lo);
    if (hi > first && hi < last) stops.add(hi);
    seats.push({ lo, hi });
  }
  let seat = 0;
  const positions: number[] = [];
  const indices: number[] = [];
  const point = (p: RunPoint) => positions.push(p.x, p.y, p.z + (options.floorMm ?? 0)) / 3 - 1;
  const vertex = (section: Section, phi: number) => {
    const key = Math.round((phi >= 4 * QUARTER - EPS ? 0 : phi) / EPS);
    let index = section.vertices.get(key);
    if (index === undefined) {
      index = point(ringPoint({ ...profile, center: section.center }, phi));
      section.vertices.set(key, index);
    }
    return index;
  };

  // A quarter of the ring can be cut from either end. Include the rim
  // vertices of *both* adjoining strips so that no T junctions remain.
  function arc(section: Section, q: Quarter, next: Quarter, cuts: PerQuarter) {
    const lo = q * QUARTER + cuts[q];
    const hi = (q + 1) * QUARTER - cuts[next];
    if (hi < lo - EPS) return [];
    const angles = [lo, hi, q * QUARTER + section.cuts[q], (q + 1) * QUARTER - section.cuts[next]];
    for (let i = 1; i < samples; i++) angles.push((q + i / samples) * QUARTER);
    return angles.filter(a => a >= lo - EPS && a <= hi + EPS).sort((a, b) => a - b)
      .filter((a, i, all) => {
        const before = i ? all[i - 1] : undefined;
        return before === undefined || a > before + EPS;
      })
      .map(a => ({ angle: a, index: vertex(section, a) }));
  }
  const full: PerQuarter = [0, 0, 0, 0];
  function cap(section: Section, end: boolean) {
    // A viewer that averages incident normals needs an independent cap rim.
    const rim = options.splitCreases ? { ...section, vertices: new Map<number, number>() } : section;
    const center = point(section.center);
    for (const [q, next] of QUARTERS) {
      let a: number | undefined;
      for (const { index: b } of arc(rim, q, next, full)) {
        if (a !== undefined) indices.push(center, end ? a : b, end ? b : a);
        a = b;
      }
    }
  }
  const active = new Set<Opening>();
  function cutsAt(s: number) {
    const cuts: PerQuarter = [...full];
    for (const hole of active) cuts[hole.face] = Math.max(cuts[hole.face], angle(profile, hole, s));
    return cuts;
  }
  let prev: Section | undefined;
  let next = 0;
  for (const s of [...stops].sort((a, b) => a - b)) {
    if (prev && s - prev.s < EPS) continue;
    const before = cutsAt(s);
    for (const hole of active) if (hole.s + hole.along <= s + EPS) active.delete(hole);
    for (let hole = holes[next]; hole && hole.s - hole.along <= s + EPS; hole = holes[next]) {
      active.add(hole);
      next++;
    }
    const after = cutsAt(s);
    const cuts: PerQuarter = [Math.max(before[0], after[0]), Math.max(before[1], after[1]), Math.max(before[2], after[2]), Math.max(before[3], after[3])];
    const section: Section = { s, center: add3(seg.start, scale3(axis, s)), vertices: new Map(), after, cuts };
    if (prev && starts?.has(s)) {
      cap(prev, true);
      prev = undefined;
    }
    while (prev && (seats[seat]?.hi ?? Infinity) <= prev.s + EPS) seat++;
    const nextSeat = seats[seat];
    if (!prev) cap(section, false);
    else if (seam && (!nextSeat || nextSeat.lo >= s - EPS) && s - prev.s > seam.width) {
      const rim = [];
      for (let i = 0; i < 4 * samples; i++) {
        const phi = i * QUARTER / samples;
        rim.push({ phi, start: vertex(prev, phi), end: vertex(section, phi) });
      }
      spiralStrip(profile, axis, seam, prev.s - first, s - first, rim, point, indices);
    } else {
      for (const [q, following] of QUARTERS) {
        const a = arc(prev, q, following, prev.after);
        const b = arc(section, q, following, before);
        // Stitch the two ordered arcs even when a curved rim passes a sample.
        let i = 0, j = 0;
        let onA = a[0], onB = b[0];
        while (onA && onB) {
          const nextA = i + 1 < a.length ? a[i + 1] : undefined, nextB = j + 1 < b.length ? b[j + 1] : undefined;
          if (nextA && (!nextB || nextA.angle <= nextB.angle)) {
            indices.push(onA.index, nextA.index, onB.index);
            onA = nextA;
            i++;
          } else if (nextB) {
            indices.push(onA.index, nextB.index, onB.index);
            onB = nextB;
            j++;
          } else break;
        }
      }
    }
    prev = section;
  }
  if (prev) cap(prev, true);
  if (options.splitCreases && profile.shape === "rect") {
    // Every triangle is planar with its neighbours up to a sharp corner.
    const flat: number[] = [];
    for (const i of indices) {
      const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
      if (x === undefined || y === undefined || z === undefined) throw new RangeError(`The run face has no corner ${i}.`);
      flat.push(x, y, z);
    }
    return { positions: flat, indices: indices.map((_, i) => i) };
  }
  return { positions, indices };
}

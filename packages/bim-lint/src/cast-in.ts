// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { facetDepthMm, planarHull, type Convex, type P3 } from "./geometry/convex";
import { dot, splitAt, stretchesIn, type Plane } from "./geometry/containment";
import { boreEntries } from "./shapes";
export { pastHost, type PastHost } from "./geometry/containment";

/**
 * A part cast into another element (`PartInstance.castInId`: a reinforcing
 * cage in its pier) overlaps that one element by design. Only what stands
 * inside it is by design: what comes out is measured here and is reported.
 *
 * A sleeve is the other way round. It is hollow right through, and has to come
 * out at both faces of its host (`seatOf`). Where it does, the concrete was
 * poured round it, so what stands in its bore meets no concrete (`inBoreOf`).
 */

/** The one element a part says it is cast into. */
export function castInHost(el: BimElement | undefined): string | undefined {
  return el?.kind === "part" ? el.castInId : undefined;
}

/** True when either of a pair says it is cast into the other. */
export function isCastInPair(a: BimElement | undefined, b: BimElement | undefined): boolean {
  return !!a && !!b && (castInHost(a) === b.id || castInHost(b) === a.id);
}

/** A sleeve that goes right through its host. */
export interface SeatedSleeve {
  readonly origin: P3;
  /** Unit direction of its bore, from the entry end. */
  readonly axis: P3;
  /** The part of its length that is in the host, mm from the entry end. */
  readonly from: number;
  readonly to: number;
}

/** Why a sleeve doesn't go right through the host it is cast into. */
export interface UnseatedSleeve {
  /** `out`: none of it is in the host. `partly`: one side of it is past the host's edge. `short`: an end stops inside. */
  readonly fault: "out" | "partly" | "short";
  /** How much host is left past the end that stops short, mm. */
  readonly mm: number;
  readonly at: P3;
}

/**
 * How a hollow part stands in the host it is cast into. Every line along its
 * wall has to enter the host and leave it again within the sleeve's length.
 * Null: the part has no bore, so it is no sleeve.
 */
export function seatOf(sleeve: readonly Convex[], host: readonly Convex[], toleranceMm: number): SeatedSleeve | UnseatedSleeve | null {
  if (boreEntries(sleeve).length === 0) return null;
  const lines = sleeve.flatMap(({ points }) => {
    const half = points.length / 2;
    return points.slice(0, half).flatMap((a, i) => {
      const b = points[i + half];
      return b ? [{ a, b }] : [];
    });
  });
  const first = lines[0];
  if (!first) return null;
  const length = Math.hypot(first.b.x - first.a.x, first.b.y - first.a.y, first.b.z - first.a.z);
  let from = Infinity, to = -Infinity, short = 0, shortAt = first.a, missed: P3 | null = null, touched = false;
  for (const { a, b } of lines) {
    const inside = stretchesIn(a, b, host).filter(([lo, hi]) => Math.min(hi, length) - Math.max(lo, 0) > toleranceMm);
    if (inside.length === 0) missed ??= a;
    for (const [lo, hi] of inside) {
      touched = true;
      from = Math.min(from, lo);
      to = Math.max(to, hi);
      if (-lo > short) [short, shortAt] = [-lo, a];
      if (hi - length > short) [short, shortAt] = [hi - length, b];
    }
  }
  if (!touched) return { fault: "out", mm: 0, at: first.a };
  if (missed) return { fault: "partly", mm: 0, at: missed };
  if (short > toleranceMm) return { fault: "short", mm: short, at: shortAt };
  const { a, b } = first;
  return { origin: a, axis: { x: (b.x - a.x) / length, y: (b.y - a.y) / length, z: (b.z - a.z) / length }, from, to };
}

/**
 * Whether all of a body that is level with the host, along the sleeve, stands
 * in the sleeve's bore. Then it meets the sleeve's air and not the host. A
 * body that only just fits is let through: whether it hits the sleeve itself is
 * the clash check between those two.
 */
export function inBoreOf(body: readonly Convex[], sleeve: readonly Convex[], seat: SeatedSleeve): boolean {
  const { axis, origin } = seat;
  const start = dot(axis, origin);
  const near: Plane = { n: { x: -axis.x, y: -axis.y, z: -axis.z }, at: -(start + seat.from) };
  const far: Plane = { n: axis, at: start + seat.to };
  // Seen along the bore: drop the axis's largest component. A straight line stays straight.
  const [ax, ay, az] = [Math.abs(axis.x), Math.abs(axis.y), Math.abs(axis.z)];
  const flat = (p: P3) => {
    const t = dot(axis, p) - start;
    const q = { x: p.x - t * axis.x, y: p.y - t * axis.y, z: p.z - t * axis.z };
    return ax >= ay && ax >= az ? { u: q.y, v: q.z } : ay >= az ? { u: q.x, v: q.z } : { u: q.x, v: q.y };
  };
  const slack = facetDepthMm(sleeve) + facetDepthMm(body) + 0.5;
  const level = body.flatMap(({ points }) => {
    const past = splitAt(points, near).kept;
    return (past && splitAt(past, far).kept) ?? [];
  }).map(flat);
  return level.length > 0 && boreEntries(sleeve).some((ring) => {
    const rim = planarHull(ring.map((p) => { const { u, v } = flat(p); return { x: u, y: v }; }));
    // A bore with a corner turned inwards isn't its own hull: say nothing about it.
    if (rim.length < 3 || rim.length < new Set(ring.map((p) => { const { u, v } = flat(p); return `${u.toFixed(3)},${v.toFixed(3)}`; })).size) return false;
    const turn = Math.sign(rim.reduce((sum, p, i) => { const q = rim[(i + 1) % rim.length] ?? p; return sum + p.x * q.y - q.x * p.y; }, 0));
    return level.every(({ u, v }) => rim.every((p, i) => {
      const q = rim[(i + 1) % rim.length] ?? p;
      const side = Math.hypot(q.x - p.x, q.y - p.y);
      return side < 1e-9 || (turn * ((q.x - p.x) * (v - p.y) - (q.y - p.y) * (u - p.x))) / side >= -slack;
    }));
  });
}

/**
 * What is left of a body before and after the stretch of host its sleeve goes through. A wall with a recess can be met
 * twice by one straight pipe: sleeved where it leaves the recess, and not where it goes in again.
 */
export function pastSeat(body: readonly Convex[], { axis, origin, from, to }: SeatedSleeve): Convex[] {
  const start = dot(axis, origin);
  const near: Plane = { n: { x: -axis.x, y: -axis.y, z: -axis.z }, at: -(start + from) };
  const far: Plane = { n: axis, at: start + to };
  return body.flatMap((piece) => {
    const before = splitAt(piece.points, near);
    const after = before.kept && splitAt(before.kept, far);
    // Its own faces and edges, and those of the cut across it.
    const across = piece.normals.flatMap((n) => {
      const e = { x: n.y * axis.z - n.z * axis.y, y: n.z * axis.x - n.x * axis.z, z: n.x * axis.y - n.y * axis.x };
      const length = Math.hypot(e.x, e.y, e.z);
      return length > 1e-6 ? [{ x: e.x / length, y: e.y / length, z: e.z / length }] : [];
    });
    return [before.out, after?.out].flatMap((points) => (points ? [{ points, normals: [...piece.normals, axis], edges: [...piece.edges, ...across] }] : []));
  });
}

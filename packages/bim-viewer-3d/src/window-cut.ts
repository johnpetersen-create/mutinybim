import * as THREE from "three";
import type { Stretch } from "./hide-triangles";
import { UV_UNIT_MM } from "./material-pictures";

/**
 * Round holes cut out of drawn triangles, on the CPU. The result draws with
 * the material the whole thing had, so a hole needs no shader, no clipping
 * plane and no extra picture of its own. Costs the triangles near the hole.
 */

/** Straight sides a round window is made of. */
export const WINDOW_SIDES = 64;

/** A round hole in scene metres: straight along `axis` from `at`, `depth` deep. */
export interface WindowHole {
  readonly at: THREE.Vector3;
  readonly axis: THREE.Vector3;
  /** Two directions square to `axis` and each other. */
  readonly u: THREE.Vector3;
  readonly v: THREE.Vector3;
  readonly radius: number;
  readonly depth: number;
}

/** How far in front of the surface a hole starts, so that the surface is in it (m). */
const IN_FRONT = 0.02;

/** Texture places per metre, as a wall has them: a layer's finish keeps its real size down the side of a hole. */
const PER_M = 1000 / UV_UNIT_MM;

/** What each corner carries: place, normal, texture place. */
const CORNER = 8;
type Corner = readonly number[];

/** The outward planes of a hole: inside it, every one of them is negative. */
function sidesOf({ at, axis, u, v, radius, depth }: WindowHole): THREE.Plane[] {
  // The flats of the polygon, whose corners lie on the circle.
  const flat = radius * Math.cos(Math.PI / WINDOW_SIDES);
  const planes = [
    new THREE.Plane(axis.clone(), -axis.dot(at) - depth),
    new THREE.Plane(axis.clone().negate(), axis.dot(at) - IN_FRONT),
  ];
  for (let i = 0; i < WINDOW_SIDES; i++) {
    const turn = (2 * Math.PI * (i + 0.5)) / WINDOW_SIDES;
    const out = u.clone().multiplyScalar(Math.cos(turn)).addScaledVector(v, Math.sin(turn));
    planes.push(new THREE.Plane(out, -out.dot(at) - flat));
  }
  return planes;
}

/** Split a flat ring of corners along a plane. */
function split(ring: readonly Corner[], { normal, constant }: THREE.Plane): { readonly out: Corner[]; readonly within: Corner[] } {
  const out: Corner[] = [], within: Corner[] = [];
  const away = ring.map((c) => normal.x * (c[0] ?? 0) + normal.y * (c[1] ?? 0) + normal.z * (c[2] ?? 0) + constant);
  for (const [i, a] of ring.entries()) {
    const j = (i + 1) % ring.length;
    const b = ring[j] ?? a;
    const [da = 0, db = 0] = [away[i], away[j]];
    if (da >= 0) out.push(a);
    if (da <= 0) within.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      const mid = a.map((value, k) => value + ((b[k] ?? 0) - value) * t);
      out.push(mid);
      within.push(mid);
    }
  }
  return { out, within };
}

/** Something drawn: its shape, where it stands, and which of its triangles when the shape is shared. */
export interface DrawnShape {
  readonly geometry: THREE.BufferGeometry;
  readonly place: THREE.Matrix4;
  readonly triangles?: readonly Stretch[];
}

/** One thing's triangles, laid out corner by corner in scene metres, ready to be cut again and again. */
export class CutSource {
  /** Where what `cut` gives stands. Far from the site's zero, scene metres are too coarse for a graphics card. */
  readonly origin: THREE.Vector3;
  private readonly corners: Float64Array;

  constructor({ geometry, place, triangles }: DrawnShape) {
    const position = geometry.getAttribute("position"), normal = geometry.getAttribute("normal"), uv = geometry.getAttribute("uv");
    const index = geometry.getIndex();
    const whole = index?.count ?? position.count;
    const stretches = triangles ?? [{ first: 0, count: Math.floor(whole / 3) }];
    const count = 3 * stretches.reduce((n, stretch) => n + stretch.count, 0);
    this.origin = new THREE.Vector3().setFromMatrixPosition(place);
    this.corners = new Float64Array(count * CORNER);
    const turned = new THREE.Matrix3().getNormalMatrix(place);
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    let i = 0;
    for (const stretch of stretches) for (let corner = 3 * stretch.first; corner < 3 * (stretch.first + stretch.count); corner++) {
      const at = index ? index.getX(corner) : corner;
      p.fromBufferAttribute(position, at).applyMatrix4(place);
      if (normal) n.fromBufferAttribute(normal, at).applyMatrix3(turned).normalize();
      this.corners.set([p.x, p.y, p.z, n.x, n.y, n.z, uv?.getX(at) ?? 0, uv?.getY(at) ?? 0], CORNER * i++);
    }
  }

  /** What is left with these holes in it, from `origin`. The caller disposes it. */
  cut(holes: readonly WindowHole[]): THREE.BufferGeometry {
    const cuts = holes.map(sidesOf);
    const kept: number[] = [];
    const { corners } = this;
    for (let i = 0; i < corners.length; i += 3 * CORNER) {
      let rings: Corner[][] = [[0, 1, 2].map((k) => Array.from(corners.subarray(i + k * CORNER, i + (k + 1) * CORNER)))];
      for (const planes of cuts) {
        rings = rings.flatMap((ring) => {
          // Wholly past one side of it, as nearly every triangle is.
          if (planes.some(({ normal, constant }) => ring.every((c) => normal.x * (c[0] ?? 0) + normal.y * (c[1] ?? 0) + normal.z * (c[2] ?? 0) + constant >= -1e-6))) return [ring];
          const left: Corner[][] = [];
          let within: readonly Corner[] = ring;
          for (const plane of planes) {
            const parts = split(within, plane);
            if (parts.out.length > 2) left.push(parts.out);
            within = parts.within;
            if (within.length < 3) break;
          }
          return left;
        });
      }
      for (const ring of rings) for (let k = 2; k < ring.length; k++) for (const c of [ring[0], ring[k - 1], ring[k]]) kept.push(...(c ?? []));
    }
    return interleaved(kept, this.origin);
  }
}

function interleaved(corners: number[], { x, y, z }: THREE.Vector3): THREE.BufferGeometry {
  for (let i = 0; i < corners.length; i += CORNER) {
    corners[i] = (corners[i] ?? 0) - x;
    corners[i + 1] = (corners[i + 1] ?? 0) - y;
    corners[i + 2] = (corners[i + 2] ?? 0) - z;
  }
  const data = new THREE.InterleavedBuffer(new Float32Array(corners), CORNER);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.InterleavedBufferAttribute(data, 3, 0));
  geometry.setAttribute("normal", new THREE.InterleavedBufferAttribute(data, 3, 3));
  geometry.setAttribute("uv", new THREE.InterleavedBufferAttribute(data, 2, 6));
  return geometry;
}

/** The outline's pieces, two ends each in scene metres. */
export function linesOf(geometry: THREE.BufferGeometry, place: THREE.Matrix4, lines?: readonly Stretch[]): Float64Array {
  const position = geometry.getAttribute("position"), index = geometry.getIndex();
  const stretches = lines ?? [{ first: 0, count: Math.floor((index?.count ?? position.count) / 2) }];
  const out = new Float64Array(6 * stretches.reduce((n, stretch) => n + stretch.count, 0));
  const p = new THREE.Vector3();
  let i = 0;
  for (const { first, count } of stretches) for (let end = 2 * first; end < 2 * (first + count); end++) p.fromBufferAttribute(position, index ? index.getX(end) : end).applyMatrix4(place).toArray(out, 3 * i++);
  return out;
}

/** The same lines without what of them is in a hole, from `origin`. */
export function cutLines(lines: Float64Array, holes: readonly WindowHole[], origin = new THREE.Vector3()): THREE.BufferGeometry {
  const cuts = holes.map(sidesOf);
  const out: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let i = 0; i < lines.length; i += 6) {
    a.fromArray(lines, i);
    b.fromArray(lines, i + 3);
    let left: (readonly [from: number, to: number])[] = [[0, 1]];
    for (const planes of cuts) {
      let [from, to] = [0, 1];
      for (const plane of planes) {
        const [da, db] = [plane.distanceToPoint(a), plane.distanceToPoint(b)];
        if (da >= 0 && db >= 0) from = 1;
        else if (da > 0) from = Math.max(from, da / (da - db));
        else if (db > 0) to = Math.min(to, da / (da - db));
      }
      if (from < to) left = left.flatMap(([s, e]) => ([[s, Math.min(e, from)], [Math.max(s, to), e]] as const).filter(([x, y]) => y - x > 1e-6));
    }
    for (const [from, to] of left) for (const t of [from, to]) out.push(a.x + (b.x - a.x) * t - origin.x, a.y + (b.y - a.y) * t - origin.y, a.z + (b.z - a.z) * t - origin.z);
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
}

/** The round side of a hole between two depths, from `at`. Seen from inside it. */
export function windowSide({ at, axis, u, v }: WindowHole, radius: number, from: number, to: number): THREE.BufferGeometry {
  const out: number[] = [];
  for (let i = 0; i < WINDOW_SIDES; i++) {
    const [a, b] = [i, i + 1].map((k) => (2 * Math.PI * k) / WINDOW_SIDES) as [number, number];
    const corner = (turn: number, depth: number) => {
      const way = u.clone().multiplyScalar(Math.cos(turn)).addScaledVector(v, Math.sin(turn));
      const p = at.clone().addScaledVector(way, radius).addScaledVector(axis, depth);
      return [p.x, p.y, p.z, -way.x, -way.y, -way.z, turn * radius * PER_M, depth * PER_M];
    };
    out.push(...facing([corner(a, from), corner(b, from), corner(b, to), corner(a, to)], u.clone().multiplyScalar(-Math.cos((a + b) / 2)).addScaledVector(v, -Math.sin((a + b) / 2))));
  }
  return interleaved(out, at);
}

/** The face of a layer at a depth, from `inner` (0: all of it) out to `outer`. From `at`, seen from the window. */
export function windowFace({ at, axis, u, v }: WindowHole, inner: number, outer: number, depth: number): THREE.BufferGeometry {
  const out: number[] = [];
  const back = axis.clone().negate();
  const corner = (turn: number, radius: number) => {
    const [x, y] = [radius * Math.cos(turn), radius * Math.sin(turn)];
    const p = at.clone().addScaledVector(u, x).addScaledVector(v, y).addScaledVector(axis, depth);
    return [p.x, p.y, p.z, back.x, back.y, back.z, x * PER_M, y * PER_M];
  };
  for (let i = 0; i < WINDOW_SIDES; i++) {
    const [a, b] = [i, i + 1].map((k) => (2 * Math.PI * k) / WINDOW_SIDES) as [number, number];
    out.push(...facing([corner(a, outer), corner(b, outer), corner(b, inner), corner(a, inner)], back));
  }
  return interleaved(out, at);
}

/** Two triangles for four corners, wound to face `toward`. */
function facing([a = [], b = [], c = [], d = []]: readonly Corner[], toward: THREE.Vector3): number[] {
  const p = (corner: Corner) => new THREE.Vector3(corner[0], corner[1], corner[2]);
  const normal = p(c).sub(p(a)).cross(p(d).sub(p(b))).negate();
  return (normal.dot(toward) > 0 ? [a, c, b, a, d, c] : [a, b, c, a, c, d]).flat();
}

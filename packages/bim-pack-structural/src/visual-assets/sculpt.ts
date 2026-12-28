// SPDX-License-Identifier: Apache-2.0
import { clipConvexHalfPlane, triangulateProfileLoops, type Vec2 } from "@permitzip/bim-kernel";
import { writeGlb } from "@permitzip/bim-kernel/mesh-writers";

/**
 * Builds the display meshes of structural pieces from plain shapes, in millimetres with z up, and writes them as one
 * self-contained GLB: no textures, no files, no network. Grain, veneers and strands are thin faces of slightly different
 * tone that tile a surface exactly, so nothing lies on top of anything and nothing flickers.
 */

export type V3 = readonly [number, number, number];

export interface Paint {
  readonly name: string;
  readonly color: string;
  readonly roughness: number;
  readonly metalness: number;
  /** The structural material a Realistic view draws in its place. */
  readonly finish?: string;
}

/** Where a shape lies: its own x, y and z in the piece's frame, right-handed. */
export interface Frame {
  readonly at: V3;
  readonly x: V3;
  readonly y: V3;
  readonly z: V3;
}

export const vadd = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vunit = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const X: V3 = [1, 0, 0], Y: V3 = [0, 1, 0], Z: V3 = [0, 0, 1];
export const neg = (a: V3): V3 => [-a[0], -a[1], -a[2]];

export const frame = (at: V3, x: V3 = X, y: V3 = Y): Frame => ({ at, x: vunit(x), y: vunit(y), z: vunit(vcross(x, y)) });
/** A frame whose x and y lie in the elevation (along x, up z), pushed along −y. */
export const elevation = (at: V3): Frame => ({ at, x: X, y: Z, z: neg(Y) });
export const inFrame = (f: Frame, p: V3): V3 => vadd(vadd(vadd(f.at, f.x, p[0]), f.y, p[1]), f.z, p[2]);
/** A frame inside another. */
export const nest = (f: Frame, g: Frame): Frame => {
  const turn = (d: V3): V3 => vadd(vadd(vadd([0, 0, 0], f.x, d[0]), f.y, d[1]), f.z, d[2]);
  return { at: inFrame(f, g.at), x: turn(g.x), y: turn(g.y), z: turn(g.z) };
};

export const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
export const circle = (x: number, y: number, r: number, n = 16): Vec2[] =>
  Array.from({ length: n }, (_, i) => ({ x: x + r * Math.cos((2 * Math.PI * i) / n), y: y + r * Math.sin((2 * Math.PI * i) / n) }));
/** A rectangle with rounded corners, counter-clockwise. */
export function rounded(x0: number, y0: number, x1: number, y1: number, r: number, n = 4): Vec2[] {
  const k = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
  const corners: readonly (readonly [number, number, number])[] = [[x1 - k, y0 + k, -90], [x1 - k, y1 - k, 0], [x0 + k, y1 - k, 90], [x0 + k, y0 + k, 180]];
  return corners.flatMap(([cx, cy, from]) => Array.from({ length: n + 1 }, (_, i) => {
    const a = ((from + (90 * i) / n) * Math.PI) / 180;
    return { x: cx + k * Math.cos(a), y: cy + k * Math.sin(a) };
  }));
}

const area2 = (ring: readonly Vec2[]) => ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length] ?? p; return s + p.x * q.y - q.x * p.y; }, 0);
const ccw = (ring: readonly Vec2[]): readonly Vec2[] => (area2(ring) < 0 ? [...ring].reverse() : ring);

/** The same numbers every time, so a piece is drawn the same way on every machine. */
export function noise(seed: number): () => number {
  let s = (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/** Splits a face into tones: given a convex outline, the pieces that tile it and the paint of each. */
export type Tiling = (outline: readonly Vec2[]) => readonly { readonly ring: readonly Vec2[]; readonly paint: Paint }[];
export const plain = (paint: Paint): Tiling => (ring) => [{ ring, paint }];

/** Cuts a convex outline by lines `y = c + slope·x`, lowest first. */
function bands(outline: readonly Vec2[], cuts: readonly { readonly c: number; readonly slope: number }[]): Vec2[][] {
  const out: Vec2[][] = [];
  let rest: readonly Vec2[] = outline;
  for (const { c, slope } of cuts) {
    const above = (p: Vec2) => p.y - c - slope * p.x;
    const below = clipConvexHalfPlane(rest, (p) => -above(p));
    if (below.length > 2 && Math.abs(area2(below)) > 0.5) out.push(below);
    rest = clipConvexHalfPlane(rest, above);
    if (rest.length < 3) return out;
  }
  if (Math.abs(area2(rest)) > 0.5) out.push([...rest]);
  return out;
}

const turned = (ring: readonly Vec2[]): Vec2[] => ring.map((p) => ({ x: p.y, y: p.x }));
const spanOf = (ring: readonly Vec2[], k: "x" | "y"): readonly [number, number] => {
  const v = ring.map((p) => p[k]);
  return [Math.min(...v), Math.max(...v)];
};
const pick = <T>(list: readonly T[], at: number): T => {
  const got = list[Math.min(list.length - 1, Math.floor(at * list.length))];
  if (got === undefined) throw new Error("A piece needs at least one paint.");
  return got;
};

/** Grain along x: bands of uneven width whose edges drift slightly, as a flat-sawn face shows. */
export function grain(paints: readonly Paint[], seed: number, pitchMm = 16): Tiling {
  return (outline) => {
    const next = noise(seed);
    const [y0, y1] = spanOf(outline, "y"), [x0, x1] = spanOf(outline, "x");
    const n = Math.max(2, Math.min(14, Math.round((y1 - y0) / pitchMm)));
    const step = (y1 - y0) / n;
    // Neighbouring edges drift less than half a band across the whole length, so they never cross.
    const cuts = Array.from({ length: n - 1 }, (_, i) => {
      const slope = ((next() - 0.5) * step * 0.45) / Math.max(1, x1 - x0);
      return { slope, c: y0 + (i + 0.72 + next() * 0.56) * step - (slope * (x0 + x1)) / 2 };
    });
    return bands(outline, cuts).map((ring) => ({ ring, paint: pick(paints, next()) }));
  };
}

/** Even layers `layerMm` thick across y (or x), one tone after another: veneers, laminations. */
export function layers(paints: readonly Paint[], layerMm: number, across: "x" | "y" = "y", joint?: { readonly paint: Paint; readonly mm: number }): Tiling {
  return (outline) => {
    const ring = across === "y" ? outline : turned(outline);
    const [y0, y1] = spanOf(ring, "y");
    const n = Math.max(1, Math.min(60, Math.round((y1 - y0) / layerMm)));
    const step = (y1 - y0) / n;
    const cuts = Array.from({ length: n - 1 }, (_, i) => y0 + (i + 1) * step)
      .flatMap((c) => (joint ? [c - joint.mm / 2, c + joint.mm / 2] : [c])).map((c) => ({ c, slope: 0 }));
    return bands(ring, cuts).map((r, i) => {
      const glue = joint !== undefined && i % 2 === 1;
      const layer = joint ? i / 2 : i;
      return { ring: across === "y" ? r : turned(r), paint: glue ? joint.paint : paints[Math.floor(layer) % paints.length] ?? pick(paints, 0) };
    });
  };
}

/** Long strands or flakes: rows across y, each broken at uneven lengths along x. */
export function strands(paints: readonly Paint[], seed: number, rowMm: number, lengthMm: number, maxCells = 220): Tiling {
  return (outline) => {
    const next = noise(seed);
    const [x0, x1] = spanOf(outline, "x"), [y0, y1] = spanOf(outline, "y");
    const rows = Math.max(1, Math.min(26, Math.round((y1 - y0) / rowMm)));
    const long = Math.max(lengthMm, ((x1 - x0) * rows) / maxCells);
    const step = (y1 - y0) / rows;
    return bands(outline, Array.from({ length: rows - 1 }, (_, i) => ({ c: y0 + (i + 0.8 + next() * 0.4) * step, slope: 0 }))).flatMap((row) => {
      const cuts: { c: number; slope: number }[] = [];
      for (let x = x0 + next() * long; x < x1; x += long * (0.55 + next() * 0.9)) cuts.push({ c: x, slope: (next() - 0.5) * 0.8 });
      // Slanted cuts are kept apart by at least their own lean across the row.
      const apart = cuts.filter((c, i) => i === 0 || c.c - (cuts[i - 1]?.c ?? 0) > step * 1.6).map((c) => ({ c: c.c - (c.slope * (y0 + y1)) / 2, slope: 0 }));
      return bands(turned(row), apart).map((r) => ({ ring: turned(r), paint: pick(paints, next()) }));
    });
  };
}

interface Bucket {
  readonly paint: Paint;
  readonly positions: number[];
  readonly normals: number[];
  readonly indices: number[];
}

export class Sculpture {
  private readonly buckets = new Map<string, Bucket>();
  private triangles = 0;
  private quarter = false;

  /** Turns what is drawn from here on a quarter turn clockwise in plan: x to −y, y to x. */
  quarterTurn(): void {
    this.quarter = true;
  }

  private bucket(paint: Paint): Bucket {
    const had = this.buckets.get(paint.name);
    if (had) return had;
    const made: Bucket = { paint, positions: [], normals: [], indices: [] };
    this.buckets.set(paint.name, made);
    return made;
  }

  /** A flat or smooth fan of points, counter-clockwise seen from outside. */
  private put(paint: Paint, points: readonly V3[], normals: readonly V3[], triangles: readonly number[]): void {
    const b = this.bucket(paint);
    const from = b.positions.length / 3;
    const turn = (p: V3): V3 => (this.quarter ? [p[1], -p[0], p[2]] : p);
    for (const p of points) b.positions.push(...turn(p));
    for (const n of normals) b.normals.push(...turn(n));
    for (const i of triangles) b.indices.push(from + i);
    this.triangles += triangles.length / 3;
  }

  /** A flat convex face. */
  face(paint: Paint, points: readonly V3[], normal: V3): void {
    if (points.length < 3) return;
    this.put(paint, points, points.map(() => normal), Array.from({ length: points.length - 2 }, (_, i) => [0, i + 1, i + 2]).flat());
  }

  /** A convex outline in a frame's x and y, seen from its +z, split by a tiling. */
  tiled(tiling: Tiling, outline: readonly Vec2[], f: Frame, z = 0): void {
    for (const { ring, paint } of tiling(ccw(outline))) this.face(paint, ccw(ring).map((p) => inFrame(f, [p.x, p.y, z])), f.z);
  }

  /** A flat face with holes. */
  pierced(paint: Paint, outline: readonly Vec2[], holes: readonly (readonly Vec2[])[], f: Frame, z: number, up: boolean): void {
    const outer = ccw(outline);
    const all = [outer, ...holes.map(ccw)];
    let id = 0;
    const loops = all.map((ring) => ring.map((p) => ({ ...p, id: id++ })));
    const [first, ...rest] = loops;
    const cut = first ? triangulateProfileLoops(first, rest) : null;
    if (!cut) throw new Error("A plate's holes must lie inside it and apart from each other.");
    const flat = all.flat();
    const n = up ? f.z : neg(f.z);
    // The cap algorithm's winding is made to match the side it is seen from.
    const tris: number[] = [];
    for (let i = 0; i + 2 < cut.length; i += 3) {
      const [a, b, c] = [cut[i] ?? 0, cut[i + 1] ?? 0, cut[i + 2] ?? 0];
      const [p, q, r] = [flat[a], flat[b], flat[c]];
      if (!p || !q || !r) continue;
      const left = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0;
      tris.push(...(left === up ? [a, b, c] : [a, c, b]));
    }
    this.put(paint, flat.map((p) => inFrame(f, [p.x, p.y, z])), flat.map(() => n), tris);
  }

  /** The side of an outline pushed from z0 to z1. Corners sharper than 40° stay sharp, so a round hole is smooth. */
  walls(paint: Paint, outline: readonly Vec2[], f: Frame, z0: number, z1: number, inward = false): void {
    const ring = ccw(outline);
    const n = ring.length;
    const normal = (i: number): Vec2 => {
      const a = ring[((i % n) + n) % n], b = ring[(((i + 1) % n) + n) % n];
      if (!a || !b) return { x: 1, y: 0 };
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: (b.y - a.y) / l, y: -(b.x - a.x) / l };
    };
    const soft = (a: Vec2, b: Vec2): Vec2 => {
      if (a.x * b.x + a.y * b.y < 0.766) return a;
      const l = Math.hypot(a.x + b.x, a.y + b.y);
      return { x: (a.x + b.x) / l, y: (a.y + b.y) / l };
    };
    const world = (v: Vec2): V3 => {
      const d = vadd(vadd([0, 0, 0], f.x, v.x), f.y, v.y);
      return inward ? neg(d) : d;
    };
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      if (!a || !b) continue;
      const own = normal(i);
      const na = world(soft(own, normal(i - 1))), nb = world(soft(own, normal(i + 1)));
      const at = (p: Vec2, z: number) => inFrame(f, [p.x, p.y, z]);
      this.put(paint, [at(a, z0), at(b, z0), at(b, z1), at(a, z1)], [na, nb, nb, na], inward ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]);
    }
  }

  /** An outline pushed along its frame's z, with holes through it. */
  prism(paint: Paint, outline: readonly Vec2[], f: Frame, z0: number, z1: number, holes: readonly (readonly Vec2[])[] = []): void {
    this.pierced(paint, outline, holes, f, z1, true);
    this.pierced(paint, outline, holes, f, z0, false);
    this.walls(paint, outline, f, z0, z1);
    for (const h of holes) this.walls(paint, h, f, z0, z1, true);
  }

  box(paint: Paint, min: V3, max: V3, f: Frame = frame([0, 0, 0])): void {
    this.prism(paint, rect(min[0], min[1], max[0], max[1]), f, min[2], max[2]);
  }

  /** A round bar along a frame's z. */
  rod(paint: Paint, f: Frame, r: number, z0: number, z1: number, n = 14): void {
    this.prism(paint, circle(0, 0, r, n), f, z0, z1);
  }

  /** A round bar bent along points (an anchor's hook), closed at both ends. `up` is the way its rings are held when it lies flat. */
  pipe(paint: Paint, path: readonly V3[], r: number, n = 10, up?: V3): void {
    const rings = path.map((p, i) => {
      const a = path[Math.max(0, i - 1)] ?? p, b = path[Math.min(path.length - 1, i + 1)] ?? p;
      const along = vunit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      // A bar that lies in one plane keeps one side all along, or its rings would turn against each other where it bends.
      const side = up && Math.abs(along[0] * up[0] + along[1] * up[1] + along[2] * up[2]) < 0.9 ? up : Math.abs(along[1]) < 0.9 ? Y : X;
      const u = vunit(vcross(side, along)), v = vcross(along, u);
      return { along, points: Array.from({ length: n }, (_, k) => {
        const t = (2 * Math.PI * k) / n;
        const d = vadd(vadd([0, 0, 0], u, Math.cos(t)), v, Math.sin(t));
        return { at: vadd(p, d, r), d };
      }) };
    });
    for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < n; k++) {
      const [a, b, c, d] = [rings[i]?.points[k], rings[i]?.points[(k + 1) % n], rings[i + 1]?.points[(k + 1) % n], rings[i + 1]?.points[k]];
      if (a && b && c && d) this.put(paint, [a.at, b.at, c.at, d.at], [a.d, b.d, c.d, d.d], [0, 1, 2, 0, 2, 3]);
    }
    const first = rings[0], last = rings[rings.length - 1];
    if (first) this.face(paint, [...first.points].reverse().map((p) => p.at), neg(first.along));
    if (last) this.face(paint, last.points.map((p) => p.at), last.along);
  }

  /** A low dome: a nail or rivet head standing on a frame's xy plane. */
  dome(paint: Paint, f: Frame, x: number, y: number, r: number, h: number, n = 8): void {
    const ring = circle(x, y, r, n), top = circle(x, y, r * 0.62, n);
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [ring[i], ring[(i + 1) % n], top[(i + 1) % n], top[i]];
      if (!a || !b || !c || !d) continue;
      const m = { x: (a.x + b.x) / 2 - x, y: (a.y + b.y) / 2 - y };
      const l = Math.hypot(m.x, m.y) || 1;
      const out = vunit(vadd(vadd(vadd([0, 0, 0], f.x, m.x / l), f.y, m.y / l), f.z, 0.7));
      this.face(paint, [inFrame(f, [a.x, a.y, 0]), inFrame(f, [b.x, b.y, 0]), inFrame(f, [c.x, c.y, h]), inFrame(f, [d.x, d.y, h])], out);
    }
    this.face(paint, top.map((p) => inFrame(f, [p.x, p.y, h])), f.z);
  }

  /** A profile of radius and height turned about a frame's z: threads, nuts' chamfers, washers. Closed at both ends. */
  lathe(paint: Paint, f: Frame, profile: readonly (readonly [number, number])[], n = 12): void {
    const dir = (k: number): V3 => {
      const t = (2 * Math.PI * k) / n;
      return vadd(vadd([0, 0, 0], f.x, Math.cos(t)), f.y, Math.sin(t));
    };
    for (let i = 0; i + 1 < profile.length; i++) {
      const [r0, z0] = profile[i] ?? [0, 0], [r1, z1] = profile[i + 1] ?? [0, 0];
      for (let k = 0; k < n; k++) {
        const [a, b] = [dir(k), dir(k + 1)];
        const at = (d: V3, r: number, z: number) => vadd(vadd(f.at, f.z, z), d, r);
        const out = (d: V3) => vunit(vadd(vadd([0, 0, 0], d, z1 - z0), f.z, r0 - r1));
        this.put(paint, [at(a, r0, z0), at(b, r0, z0), at(b, r1, z1), at(a, r1, z1)], [out(a), out(b), out(b), out(a)], [0, 1, 2, 0, 2, 3]);
      }
    }
    const [r0, z0] = profile[0] ?? [0, 0], [r1, z1] = profile[profile.length - 1] ?? [0, 0];
    if (r0 > 0) this.face(paint, circle(0, 0, r0, n).reverse().map((p) => inFrame(f, [p.x, p.y, z0])), neg(f.z));
    if (r1 > 0) this.face(paint, circle(0, 0, r1, n).map((p) => inFrame(f, [p.x, p.y, z1])), f.z);
  }

  get triangleCount(): number {
    return this.triangles;
  }

  /** Lowest and highest corner, mm. */
  bounds(): { readonly min: V3; readonly max: V3 } {
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const { positions } of this.buckets.values()) for (let i = 0; i < positions.length; i++) {
      const k = (i % 3) as 0 | 1 | 2, v = positions[i] ?? 0;
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
    return { min, max };
  }

  toGlb(name: string): Uint8Array {
    const list = [...this.buckets.values()];
    const b = this.bounds();
    return writeGlb({
      nodes: list.map(({ paint, positions, normals, indices }, i) => ({
        id: paint.name, name: `${name} ${paint.name}`, kind: "part", materialIndex: i,
        positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices),
      })),
      materials: list.map(({ paint }) => ({
        id: paint.name, name: paint.name, baseColorFactor: linear(paint.color), hexColor: paint.color, metallicFactor: paint.metalness, roughnessFactor: paint.roughness,
        doubleSided: false, alphaMode: "OPAQUE" as const, ...(paint.finish ? { finish: paint.finish } : {}),
      })),
      warnings: [], skipped: { planned: 0, noGeometry: 0, noProvider: 0, noProviderKinds: [] }, boundsMm: { min: b.min, max: b.max }, triangleCount: this.triangles,
      vertexCount: list.reduce((s, x) => s + x.positions.length / 3, 0), centered: false,
    });
  }
}

function linear(hex: string): readonly [number, number, number, number] {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return Math.round((v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 1e5) / 1e5;
  });
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, 1];
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** The file as an address the viewer opens without asking any server. */
export function dataUri(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i] ?? 0, bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out.push(B64.charAt(n >> 18), B64.charAt((n >> 12) & 63), b === undefined ? "=" : B64.charAt((n >> 6) & 63), c === undefined ? "=" : B64.charAt(n & 63));
  }
  return `data:model/gltf-binary;base64,${out.join("")}`;
}

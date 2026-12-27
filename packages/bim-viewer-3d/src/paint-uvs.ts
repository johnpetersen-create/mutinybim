/**
 * Where a painting goes on a shape. Pure: arrays in, arrays out, no three.js.
 *
 * Each triangle belongs to the side it faces in the object's own frame (front
 * +x, left +y, top +z) and the painting lies flat on that side, upright and
 * never mirrored: read from the front, the front, top and bottom all read the
 * right way up. A curved body takes it as its sides do. A surface that knows
 * how it unrolls takes it that way instead, unless the painting names sides.
 *
 * The answer has a u and a v for each corner of each triangle, as a corner
 * shared by two sides needs one on each. Grows with the triangles, once per
 * shape and way of laying it.
 */
import { laidWhole, type DrawnSurface, type MaterialTextureMaps } from "@permitzip/bim-kernel";

/** Triangles in the object's own frame, millimetres. */
export type PaintSurface = DrawnSurface;

type Laying = Pick<MaterialTextureMaps, "fit" | "faces">;

/** The size one unit of u or v covers at real size, as `ensureBoxUVs` has it. */
const UNIT_MM = 1500;
/** Off the painting: a side it isn't on reads the plain edge around it. */
const OFF = -1;
/** Sides meeting at 45 degrees go to the first of these, whatever the last digit of their normals says. */
const TIE = 1e-3;

const FACES = ["top", "bottom", "front", "back", "left", "right"] as const;

/** The side a triangle faces, as an index into `FACES`. */
function faceOf(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const tie = TIE * (ax + ay + az);
  if (az >= ax - tie && az >= ay - tie) return nz >= 0 ? 0 : 1;
  if (ax >= ay - tie) return nx >= 0 ? 2 : 3;
  return ny >= 0 ? 4 : 5;
}

/** u to the right and v up, as someone looking at that side sees them. */
function uOf(face: number, x: number, y: number): number {
  if (face === 3) return -y;
  if (face === 4) return -x;
  return face === 5 ? x : y;
}
function vOf(face: number, x: number, z: number): number {
  if (face === 0) return -x;
  return face === 1 ? x : z;
}

function layPiece({ positions: p, indices, unrolled }: PaintSurface, laying: Laying, out: Float32Array, at: number): void {
  const own = unrolled && !(laying.fit === "once" && laying.faces) ? unrolled[laidWhole(laying.fit) ? "whole" : "real"] : undefined;
  if (own) {
    indices.forEach((v, i) => {
      out[at + i * 2] = own[v * 2] ?? 0;
      out[at + i * 2 + 1] = own[v * 2 + 1] ?? 0;
    });
    return;
  }
  const triangles = Math.floor(indices.length / 3);
  const faces = new Uint8Array(triangles);
  const lo = new Float64Array(12).fill(Infinity);
  const hi = new Float64Array(12).fill(-Infinity);
  const once = laidWhole(laying.fit);
  for (let t = 0; t < triangles; t++) {
    const a = (indices[t * 3] ?? 0) * 3, b = (indices[t * 3 + 1] ?? 0) * 3, c = (indices[t * 3 + 2] ?? 0) * 3;
    const ax = p[a] ?? 0, ay = p[a + 1] ?? 0, az = p[a + 2] ?? 0;
    const ux = (p[b] ?? 0) - ax, uy = (p[b + 1] ?? 0) - ay, uz = (p[b + 2] ?? 0) - az;
    const vx = (p[c] ?? 0) - ax, vy = (p[c + 1] ?? 0) - ay, vz = (p[c + 2] ?? 0) - az;
    const face = faceOf(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    faces[t] = face;
    for (let k = 0; k < 3; k++) {
      const i = (indices[t * 3 + k] ?? 0) * 3;
      const x = p[i] ?? 0, y = p[i + 1] ?? 0, z = p[i + 2] ?? 0;
      const u = uOf(face, x, y), v = vOf(face, x, z);
      const o = at + (t * 3 + k) * 2;
      out[o] = u / UNIT_MM;
      out[o + 1] = v / UNIT_MM;
      if (!once) continue;
      lo[face * 2] = Math.min(lo[face * 2] ?? u, u);
      hi[face * 2] = Math.max(hi[face * 2] ?? u, u);
      lo[face * 2 + 1] = Math.min(lo[face * 2 + 1] ?? v, v);
      hi[face * 2 + 1] = Math.max(hi[face * 2 + 1] ?? v, v);
    }
  }
  if (!once) return;
  const on = FACES.map((face) => !laying.faces || laying.faces.includes(face));
  for (let t = 0; t < triangles; t++) {
    const face = faces[t] ?? 0;
    for (let k = 0; k < 6; k++) {
      const o = at + t * 6 + k;
      const side = face * 2 + (k & 1);
      const from = (lo[side] ?? 0) / UNIT_MM;
      const span = (hi[side] ?? 0) / UNIT_MM - from;
      out[o] = !on[face] ? OFF : span > 0 ? Math.min(1, Math.max(0, ((out[o] ?? 0) - from) / span)) : 0.5;
    }
  }
}

/** A u and a v for each triangle corner of the pieces, in order. Fitted "once", each piece is fitted by itself. */
export function paintUVs(pieces: readonly PaintSurface[], laying: Laying): Float32Array {
  const out = new Float32Array(pieces.reduce((n, piece) => n + piece.indices.length * 2, 0));
  let at = 0;
  for (const piece of pieces) {
    layPiece(piece, laying, out, at);
    at += piece.indices.length * 2;
  }
  return out;
}

/** Which way of laying a painting this is, as text: shapes laid alike share buffers. */
export function layingKey(textures: MaterialTextureMaps | undefined): string {
  if (!textures?.paint) return "";
  return laidWhole(textures.fit) ? `once:${textures.faces ? [...textures.faces].sort().join() : "all"}` : "repeat";
}

const laid = new WeakMap<Float32Array, Map<string, Float32Array>>();

/** `paintUVs`, kept for as long as the shape's own points are: every redraw and every wearer of one type reads the same answer. */
export function laidUVs(pieces: readonly PaintSurface[], textures: MaterialTextureMaps): Float32Array {
  const first = pieces[0]?.positions;
  if (!first) return new Float32Array(0);
  const key = `${layingKey(textures)}|${pieces.map((p) => p.indices.length).join()}`;
  let byKey = laid.get(first);
  if (!byKey) laid.set(first, (byKey = new Map<string, Float32Array>()));
  let uvs = byKey.get(key);
  if (!uvs) byKey.set(key, (uvs = paintUVs(pieces, textures)));
  return uvs;
}

/** One side of a shape as a sheet laid "once" on it is seen: its real size, and what of the sheet lands on something. */
export interface PaintSide {
  readonly widthMm: number;
  readonly heightMm: number;
  /** x, y for each triangle corner, 0 to 1 from the sheet's top left. */
  readonly outline: Float32Array;
}

/** The side of the largest piece facing `side`, for something to draw it on. Null when no piece faces that way. Grows with the triangles. */
export function paintSide(pieces: readonly PaintSurface[], side: (typeof FACES)[number]): PaintSide | null {
  let best: PaintSide | null = null;
  const face = FACES.indexOf(side);
  for (const { positions: p, indices } of pieces) {
    const at: number[] = [];
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const [a = 0, b = 0, c = 0] = [indices[t], indices[t + 1], indices[t + 2]].map((i) => (i ?? 0) * 3);
      const ax = p[a] ?? 0, ay = p[a + 1] ?? 0, az = p[a + 2] ?? 0;
      const ux = (p[b] ?? 0) - ax, uy = (p[b + 1] ?? 0) - ay, uz = (p[b + 2] ?? 0) - az;
      const vx = (p[c] ?? 0) - ax, vy = (p[c + 1] ?? 0) - ay, vz = (p[c + 2] ?? 0) - az;
      if (faceOf(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) !== face) continue;
      for (const i of [a, b, c]) {
        const x = p[i] ?? 0, y = p[i + 1] ?? 0, z = p[i + 2] ?? 0;
        const u = uOf(face, x, y), v = vOf(face, x, z);
        at.push(u, v);
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        v0 = Math.min(v0, v);
        v1 = Math.max(v1, v);
      }
    }
    const widthMm = u1 - u0, heightMm = v1 - v0;
    if (!(widthMm > 0 && heightMm > 0) || (best && widthMm * heightMm <= best.widthMm * best.heightMm)) continue;
    best = { widthMm, heightMm, outline: Float32Array.from(at, (n, i) => (i % 2 ? (v1 - n) / heightMm : (n - u0) / widthMm)) };
  }
  return best;
}

import type { Mat4Tuple, Vec3Tuple } from "@permitzip/bim-geometry";
import { canonicalJson } from "../canonical";
import type { Dim } from "../part-dim";
import { loadedSkinFile } from "./bodies";
import { must } from "./must";
import type { ModelIssue } from "./resolve-common";
import type { DetailLevel } from "./schema";
import { DEFAULT_SKIN_AROUND, DEFAULT_SKIN_SMOOTH, SKIN_LIMITS, type SkinFeature, type SkinRing, type SkinSurfaceRef } from "./schema-2";
import { fileSkin, type FileSkin } from "./skin-surface";
import { edgesOf, fitMesh, limitMesh, NO_SIDE, refineMesh, splitVertices, type FaceEdges, type FaceMesh } from "./smooth-mesh";
import { finishSteps, inBlocks, type Steps } from "../steps";

/**
 * A skin: rings of points → one smooth surface whose vertices each follow at
 * most four bodies by weight. The points, faces, normals, uvs and weights are
 * worked out once for a type and size. Posing it then costs a matrix a body
 * where a renderer blends vertices, and one pass over them where nobody does.
 *
 * It reads bodies as ids and lines, and means nothing by them.
 */

/** The most bodies one vertex follows. */
export const SKIN_INFLUENCES = 4;
/** Points this near are one point (millimetres). */
const WELD_MM = 0.01;
/** How sharply a point prefers the nearest body: weights fall with this power of the distance. */
const NEARNESS = 6;
/** A body that counts for less than this is left out. */
const LEAST_WEIGHT = 0.02;
/** One unit of `uv`, as every surface without uvs of its own is given them. */
export const SKIN_UV_UNIT_MM = 1500;

/** Where a body is as drawn: the lines from its joint to those it carries, or the point it turns about. */
export type BodyLines = ReadonlyArray<readonly [Vec3Tuple, Vec3Tuple]>;
export interface SkinBody {
  readonly name: string;
  readonly lines: BodyLines;
}

/** One detail level of a skin as drawn, every joint at 0, in the part's frame (millimetres). */
export interface SkinMesh {
  readonly positions: Float32Array;
  /** `SKIN_INFLUENCES` per vertex: places in the skin's `bodies`, and how much each counts (they add to 1). */
  readonly bodyIndex: Uint16Array;
  readonly bodyWeight: Float32Array;
  /** Triangles by material, counter-clockwise from outside. */
  readonly parts: ReadonlyArray<{ readonly material: string | undefined; readonly indices: Uint32Array }>;
  /** What a renderer needs besides. */
  readonly drawn: () => SkinSurface;
  readonly drawSteps: () => Steps<SkinSurface>;
}

/** A skin's buffers as a renderer takes them: its vertices split at seams and breaks. */
export interface SkinSurface {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Round (u, to the right seen from outside) and along (v, up) at real size, `SKIN_UV_UNIT_MM` a unit. */
  readonly uvs: Float32Array;
  /** The same from 0 to 1 over each patch, for a picture stretched over it. */
  readonly pictureUvs: Float32Array;
  readonly bodyIndex: Uint16Array;
  readonly bodyWeight: Float32Array;
  readonly parts: ReadonlyArray<{ readonly material: string | undefined; readonly indices: Uint32Array }>;
}

/** A skin resolved at a type's size. */
export interface ResolvedSkin {
  readonly id: string;
  readonly name: string;
  /** It shows at the detail level resolved for. */
  readonly shows: boolean;
  /** Changes with everything its mesh depends on. */
  readonly key: string;
  /** The bodies its vertices follow. */
  readonly bodies: readonly string[];
  /** For each of `bodies`, the box of the vertices that follow it, as drawn. The skin is inside those boxes' hull wherever the bodies go. */
  readonly boxes: ReadonlyArray<{ readonly body: string; readonly min: Vec3Tuple; readonly max: Vec3Tuple }>;
  mesh(detail: DetailLevel): SkinMesh;
  /** `mesh(detail).drawn()` made in steps. Either is made once. */
  steps(detail: DetailLevel): Steps<SkinSurface>;
}

const sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3Tuple, b: Vec3Tuple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3Tuple): number => Math.sqrt(dot(a, a));
const unit = (a: Vec3Tuple): Vec3Tuple | null => {
  const l = length(a);
  return l < 1e-9 ? null : [a[0] / l, a[1] / l, a[2] / l];
};
const square = (a: Vec3Tuple, to: Vec3Tuple): Vec3Tuple | null => {
  const k = dot(a, to);
  return unit([a[0] - to[0] * k, a[1] - to[1] * k, a[2] - to[2] * k]);
};

/** Squared distance from a point to the segment a–b. */
function distance2(p: Vec3Tuple, [a, b]: readonly [Vec3Tuple, Vec3Tuple]): number {
  // Written out: a skin asks it for each of its points and each line of its bodies.
  const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l2 = x * x + y * y + z * z;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * x + (p[1] - a[1]) * y + (p[2] - a[2]) * z) / l2)) : 0;
  const [dx, dy, dz] = [p[0] - (a[0] + x * t), p[1] - (a[1] + y * t), p[2] - (a[2] + z * t)];
  return dx * dx + dy * dy + dz * dz;
}

/** A ring drawn as a circle, its dimensions worked out. */
interface RoundRing {
  readonly at: Vec3Tuple;
  readonly radius: number;
  readonly across: number;
}

/** Points of a patch's round rings, each square to the way the rings go, turning no more than that takes. */
function roundPoints(rings: readonly SkinRing[], round: ReadonlyMap<number, RoundRing>, around: number, middles: readonly Vec3Tuple[]): Map<number, Vec3Tuple[]> {
  const out = new Map<number, Vec3Tuple[]>();
  let facing: Vec3Tuple = [0, 0, 1];
  let first: Vec3Tuple | null = null;
  rings.forEach((ring, i) => {
    if ("points" in ring) return;
    const { at, radius, across } = must(round.get(i));
    facing = (ring.facing && unit(ring.facing)) ?? unit(sub(must(middles[Math.min(i + 1, rings.length - 1)]), must(middles[Math.max(i - 1, 0)]))) ?? facing;
    const start: Vec3Tuple = Math.abs(facing[0]) > 0.8 ? [0, 0, -1] : [-1, 0, 0];
    first = (ring.toward && square(ring.toward, facing)) ?? (first && square(first, facing)) ?? square(start, facing) ?? start;
    const side = cross(facing, first);
    const [a, b] = [first, side];
    out.set(i, Array.from({ length: around }, (_, j) => {
      const turn = (2 * Math.PI * j) / around;
      const [c, s] = [Math.cos(turn) * radius, Math.sin(turn) * across];
      return [at[0] + a[0] * c + b[0] * s, at[1] + a[1] * c + b[1] * s, at[2] + a[2] * c + b[2] * s];
    }));
  });
  return out;
}

const middle = (points: readonly Vec3Tuple[]): Vec3Tuple => {
  const sum = points.reduce<Vec3Tuple>((m, p) => [m[0] + p[0], m[1] + p[1], m[2] + p[2]], [0, 0, 0]);
  return [sum[0] / points.length, sum[1] / points.length, sum[2] / points.length];
};
const tuple = (at: ArrayLike<number>): Vec3Tuple => [at[0] ?? 0, at[1] ?? 0, at[2] ?? 0];
const triples = (flat: readonly number[]): Vec3Tuple[] => Array.from({ length: flat.length / 3 }, (_, i) => [flat[i * 3] ?? 0, flat[i * 3 + 1] ?? 0, flat[i * 3 + 2] ?? 0]);

interface Tag {
  readonly material: string | undefined;
  readonly uvScale: readonly [number, number];
  readonly bothSides: boolean;
}

interface Cage {
  readonly mesh: FaceMesh;
  /** The mesh as written, before the fit. */
  readonly written: FaceMesh;
  readonly bodies: readonly string[];
  readonly tags: readonly Tag[];
}

/** How far apart the points are, added up along each line and averaged over the lines: 0 at the first. */
function stations(lines: readonly (readonly Vec3Tuple[])[]): number[] {
  const count = must(lines[0]).length;
  const out = [0];
  for (let i = 1; i < count; i++) out.push((out[i - 1] ?? 0) + lines.reduce((sum, line) => sum + length(sub(must(line[i]), must(line[i - 1]))), 0) / lines.length);
  return out;
}

const inSpan = (span: readonly [number, number] | undefined, i: number): boolean => !span || (i >= span[0] && i < span[1]);

/** The coarse mesh: patches as faces, points in one place welded, every face turned out. A string says what is wrong. */
function* cageOf(skin: SkinFeature, patches: readonly (readonly (readonly Vec3Tuple[])[])[], ringWeights: (point: Vec3Tuple, ring: SkinRing, j: number) => Float64Array, bodies: readonly string[], place: (p: Vec3Tuple) => string): Steps<Cage | string> {
  const stride = 3 + bodies.length;
  const welded = new Map<string, number>();
  const values: number[] = [];
  const counts: number[] = [];
  const add = (p: Vec3Tuple, weights: Float64Array): number => {
    const key = p.map((v) => Math.round(v / WELD_MM) + 0).join();
    let v = welded.get(key);
    if (v === undefined) {
      welded.set(key, (v = counts.length));
      values.push(...p, ...weights);
      counts.push(1);
      return v;
    }
    for (let k = 0; k < weights.length; k++) values[v * stride + 3 + k] = (values[v * stride + 3 + k] ?? 0) + (weights[k] ?? 0);
    counts[v] = (counts[v] ?? 0) + 1;
    return v;
  };
  const starts = [0];
  const corners: number[] = [];
  const uvs: number[] = [];
  const faceTags: number[] = [];
  const tags: Tag[] = [];
  const known = new Map<string, number>();
  const sharp: Array<readonly [number, number]> = [];
  const sheets: boolean[] = [];
  type Corner = readonly [vertex: number, u: number, v: number];
  const addFace = (loop: readonly Corner[], tag: number, sheet: boolean): boolean => {
    const kept = loop.filter(([v], i) => v !== must(loop[(i + 1) % loop.length])[0]);
    if (kept.length < 3 || new Set(kept.map(([v]) => v)).size < kept.length) return false;
    for (const [v, u, w] of kept) {
      corners.push(v);
      uvs.push(u, w);
    }
    starts.push(corners.length);
    faceTags.push(tag);
    sheets.push(sheet);
    return true;
  };
  /** How many faces are beside each edge, ends apart: an end with none but its own patch's gets a lid. */
  const beside = new Map<string, number>();
  const lids: Array<() => void> = [];
  const numbered: number[][][] = [];
  for (const [p, patch] of skin.patches.entries()) {
    const rings: number[][] = [];
    for (const [i, ring] of must(patches[p]).entries()) {
      rings.push(ring.map((point, j) => add(point, ringWeights(point, must(patch.rings[i]), j))));
      yield;
    }
    numbered.push(rings);
  }
  const endKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const face = (loop: readonly Corner[], tag: number, sheet: boolean) => {
    if (!addFace(loop, tag, sheet)) return;
    loop.forEach(([v], i) => {
      const key = endKey(v, must(loop[(i + 1) % loop.length])[0]);
      beside.set(key, (beside.get(key) ?? 0) + 1);
    });
  };
  for (const [p, patch] of skin.patches.entries()) {
    yield;
    const rings = must(numbered[p]);
    const points = must(patches[p]);
    const around = must(points[0]).length;
    const loop = !patch.sheet;
    const joined = patch.ends === "joined";
    const closes = (end: "first" | "last"): boolean => {
      if (!loop || joined || patch.ends === "open") return false;
      if (patch.ends) return patch.ends === "closed" || patch.ends === end;
      const ring = end === "first" ? must(rings[0]) : must(rings.at(-1));
      return ring.every((v, j) => (beside.get(endKey(v, ring[(j + 1) % ring.length] ?? 0)) ?? 0) < 2);
    };
    const middles = [middle(must(points[0])), middle(must(points.at(-1)))] as const;
    const reach = (i: 0 | 1) => must(points[i ? points.length - 1 : 0]).reduce((sum, q) => sum + length(sub(q, middles[i])), 0) / around;
    const round = stations(points.map((ring) => (loop ? [...ring, must(ring[0])] : ring)));
    const along = stations(Array.from({ length: around }, (_, j) => [...points.map((ring) => must(ring[j])), ...(joined ? [must(must(points[0])[j])] : [])]));
    // Pictures run over a lid too, where it could have one.
    const lidded = (end: 0 | 1) => (loop && !joined && patch.ends !== "open" && (!patch.ends || patch.ends === "closed" || patch.ends === (end ? "last" : "first")) ? reach(end) : 0);
    const before = lidded(0);
    const girth = Math.max(round.at(-1) ?? 0, 1e-6);
    const run = Math.max(before + (along.at(-1) ?? 0) + lidded(1), 1e-6);
    const u = (j: number) => (round[j] ?? 0) / girth;
    const v = (i: number) => (before + (along[i] ?? 0)) / run;
    const tagAt = (i: number, j: number): number => {
      const painted = patch.materials?.findLast((m) => inSpan(m.rings, i) && inSpan(m.points, j))?.material ?? patch.material ?? skin.material;
      const key = `${p}|${painted ?? ""}`;
      let tag = known.get(key);
      if (tag === undefined) {
        known.set(key, (tag = tags.length));
        tags.push({ material: painted, uvScale: [girth / SKIN_UV_UNIT_MM, run / SKIN_UV_UNIT_MM], bothSides: patch.sheet === true || skin.bothSides === true });
      }
      return tag;
    };
    const lines = loop ? around : around - 1;
    const rows = joined ? rings.length : rings.length - 1;
    for (let i = 0; i < rows; i++) for (let j = 0; j < lines; j++) {
      if (j === 0) yield;
      const [a, b] = [must(rings[i]), must(rings[(i + 1) % rings.length])];
      const k = (j + 1) % around;
      if (patch.holes?.some((h) => inSpan(h.rings, i) && inSpan(h.points, j))) continue;
      face([[a[j] ?? 0, u(j), v(i)], [a[k] ?? 0, u(j + 1), v(i)], [b[k] ?? 0, u(j + 1), v(i + 1)], [b[j] ?? 0, u(j), v(i + 1)]], tagAt(i, j), !loop);
    }
    const breakAt = (i: number) => {
      for (let j = 0; j < lines; j++) sharp.push([must(rings[i])[j] ?? 0, must(rings[i])[(j + 1) % around] ?? 0]);
    };
    patch.rings.forEach((ring, i) => {
      if (ring.sharp) breakAt(i);
    });
    // Once every patch has its sides, so an end another carries on from is known.
    lids.push(() => {
      for (const end of [0, 1] as const) {
        const i = end ? rings.length - 1 : 0;
        const ring = must(rings[i]);
        // A ring of no size is a round tip: nothing to close.
        if (new Set(ring).size === 1 || !closes(end ? "last" : "first")) continue;
        // A lid is flat, so the surface breaks at its rim.
        breakAt(i);
        const shares = must(points[i]).map((q, j) => ringWeights(q, must(patch.rings[i]), j)).reduce((sum, w) => sum.map((x, k) => x + (w[k] ?? 0) / around), new Float64Array(bodies.length));
        const pole = add(middles[end], shares);
        for (let j = 0; j < around; j++) {
          const k = (j + 1) % around;
          const tip = [pole, (u(j) + u(j + 1)) / 2, end] as const;
          const [a, b] = [[ring[j] ?? 0, u(j), v(i)], [ring[k] ?? 0, u(j + 1), v(i)]] as const;
          addFace(end ? [a, b, tip] : [b, a, tip], tagAt(end ? rows - 1 : 0, j), false);
        }
      }
    });
  }
  for (const lid of lids) lid();
  yield;
  if (faceTags.length === 0) return "its points make no faces; give its rings a size and set them apart";
  // Only the bodies some point follows are carried on: every step after this costs what each point holds.
  const followed = bodies.flatMap((_, b) => (counts.some((__, v) => (values[v * stride + 3 + b] ?? 0) > 0) ? [b] : []));
  const slim = 3 + followed.length;
  const held = new Float64Array(counts.length * slim);
  for (let v = 0; v < counts.length; v++) {
    for (let k = 0; k < 3; k++) held[v * slim + k] = values[v * stride + k] ?? 0;
    followed.forEach((b, k) => { held[v * slim + 3 + k] = (values[v * stride + 3 + b] ?? 0) / (counts[v] ?? 0); });
  }
  const mesh: FaceMesh = {
    values: held, stride: slim, starts: Uint32Array.from(starts), corners: Uint32Array.from(corners), uvs: Float64Array.from(uvs), tags: Uint16Array.from(faceTags),
    sharp: new Set(sharp.map(([a, b]) => (a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a))),
  };
  const edges = yield* edgesOf(mesh);
  if (edges.crowded >= 0) {
    const v = (edges.ends[edges.crowded * 2] ?? 0) * slim;
    return `more than two of its faces meet along one line, at ${place([held[v] ?? 0, held[v + 1] ?? 0, held[v + 2] ?? 0])}; a surface has a face on each side of a line, so move one patch's points or leave its end open`;
  }
  turnOut(mesh, edges, sheets);
  yield;
  return { mesh: yield* fitMesh(mesh), written: mesh, bodies: followed.map((b) => must(bodies[b])), tags };
}

/** Wind neighbours the same way round, then every connected piece outwards, in place. A sheet keeps the side it was written with. */
function turnOut({ values, stride, starts, corners, uvs }: FaceMesh, { sides, ofCorner, faceOfCorner, ends }: FaceEdges, sheets: readonly boolean[]): void {
  const faces = starts.length - 1;
  const flipped = new Int8Array(faces).fill(-1);
  for (let seed = 0; seed < faces; seed++) {
    if (flipped[seed] !== -1) continue;
    const piece = [seed];
    flipped[seed] = 0;
    let volume = 0;
    let closed = true;
    const origin = (corners[starts[seed] ?? 0] ?? 0) * stride;
    const at = (c: number): Vec3Tuple => {
      const i = (corners[c] ?? 0) * stride;
      return [(values[i] ?? 0) - (values[origin] ?? 0), (values[i + 1] ?? 0) - (values[origin + 1] ?? 0), (values[i + 2] ?? 0) - (values[origin + 2] ?? 0)];
    };
    for (let n = 0; n < piece.length; n++) {
      const f = piece[n] ?? 0;
      const first = starts[f] ?? 0;
      const way = flipped[f] ? -1 : 1;
      for (let c = first + 1; c + 1 < (starts[f + 1] ?? 0); c++) volume += way * dot(at(first), cross(at(c), at(c + 1)));
      if (sheets[f]) closed = false;
      for (let c = first; c < (starts[f + 1] ?? 0); c++) {
        const e = ofCorner[c] ?? 0;
        const other = sides[e * 2] === c ? (sides[e * 2 + 1] ?? 0) : (sides[e * 2] ?? 0);
        if (other === NO_SIDE) continue;
        const g = faceOfCorner[other] ?? 0;
        if (flipped[g] !== -1) continue;
        // Two faces wound alike run along the edge between them opposite ways.
        const alike = (corners[c] === ends[e * 2]) !== (corners[other] === ends[e * 2]);
        flipped[g] = alike ? (flipped[f] ?? 0) : 1 - (flipped[f] ?? 0);
        piece.push(g);
      }
    }
    if (volume < 0 && closed) for (const f of piece) flipped[f] = 1 - (flipped[f] ?? 0);
  }
  for (let f = 0; f < faces; f++) {
    if (!flipped[f]) continue;
    const [first, end] = [starts[f] ?? 0, starts[f + 1] ?? 0];
    corners.subarray(first, end).reverse();
    const pairs = Array.from({ length: end - first }, (_, i) => [1 - (uvs[(end - 1 - i) * 2] ?? 0), uvs[(end - 1 - i) * 2 + 1] ?? 0]);
    uvs.set(pairs.flat(), first * 2);
  }
}

/** The heaviest `SKIN_INFLUENCES` of each vertex's weights, adding to 1. */
function* influences({ values, stride }: FaceMesh): Steps<Pick<SkinMesh, "bodyIndex" | "bodyWeight">> {
  const vertices = values.length / stride;
  const bodyIndex = new Uint16Array(vertices * SKIN_INFLUENCES);
  const bodyWeight = new Float32Array(vertices * SKIN_INFLUENCES);
  yield* inBlocks(vertices, (v) => {
    const at = v * SKIN_INFLUENCES;
    for (let b = 0; b + 3 < stride; b++) {
      const w = values[v * stride + 3 + b] ?? 0;
      if (w < LEAST_WEIGHT / 4) continue;
      let slot = SKIN_INFLUENCES;
      while (slot > 0 && w > (bodyWeight[at + slot - 1] ?? 0)) slot--;
      if (slot === SKIN_INFLUENCES) continue;
      for (let k = SKIN_INFLUENCES - 1; k > slot; k--) {
        bodyWeight[at + k] = bodyWeight[at + k - 1] ?? 0;
        bodyIndex[at + k] = bodyIndex[at + k - 1] ?? 0;
      }
      bodyWeight[at + slot] = w;
      bodyIndex[at + slot] = b;
    }
    let sum = 0;
    for (let k = 0; k < SKIN_INFLUENCES; k++) sum += (bodyWeight[at + k] ?? 0);
    for (let k = 0; k < SKIN_INFLUENCES; k++) bodyWeight[at + k] = (bodyWeight[at + k] ?? 0) / (sum || 1);
  }, 256);
  return { bodyIndex, bodyWeight };
}

/** Triangles by material, by the vertex `at` gives for each corner. A face on both sides is there twice, its back `behind`. */
function* triangles({ starts, tags: faceTags, values, stride, corners }: FaceMesh, tags: readonly Tag[], at: (corner: number) => number, behind: (corner: number) => number): Steps<SkinMesh["parts"]> {
  const byMaterial = new Map<string | undefined, number[]>();
  yield* inBlocks(starts.length - 1, (f) => {
    const { material, bothSides } = must(tags[faceTags[f] ?? 0]);
    let out = byMaterial.get(material);
    if (!out) byMaterial.set(material, (out = []));
    const first = starts[f] ?? 0;
    const count = (starts[f + 1] ?? 0) - first;
    const gap = (a: number, b: number) => {
      const [i, j] = [(corners[first + a] ?? 0) * stride, (corners[first + b] ?? 0) * stride];
      return ((values[i] ?? 0) - (values[j] ?? 0)) ** 2 + ((values[i + 1] ?? 0) - (values[j + 1] ?? 0)) ** 2 + ((values[i + 2] ?? 0) - (values[j + 2] ?? 0)) ** 2;
    };
    // A bent four-sided face folds along its shorter diagonal.
    const from = count === 4 && gap(1, 3) < gap(0, 2) ? 1 : 0;
    for (let k = 1; k + 1 < count; k++) {
      const [a, b, c] = [first + from, first + ((from + k) % count), first + ((from + k + 1) % count)];
      out.push(at(a), at(b), at(c));
      if (bothSides) out.push(behind(a), behind(c), behind(b));
    }
  }, 2048);
  return Array.from(byMaterial, ([material, indices]) => ({ material, indices: Uint32Array.from(indices) }));
}

function* levelMesh({ mesh: cage, written, tags }: Cage, steps: number): Steps<SkinMesh> {
  let mesh = steps > 0 ? cage : written;
  for (let i = 0; i < steps; i++) mesh = yield* refineMesh(mesh);
  if (steps > 0) mesh = yield* limitMesh(mesh);
  const { values, stride, corners } = mesh;
  const vertices = values.length / stride;
  const positions = new Float32Array(vertices * 3);
  for (let v = 0; v < vertices; v++) for (let k = 0; k < 3; k++) positions[v * 3 + k] = values[v * stride + k] ?? 0;
  const { bodyIndex, bodyWeight } = yield* influences(mesh);
  let surface: SkinSurface | null = null;
  let parts: SkinMesh["parts"] | null = null;
  function* drawSteps(): Steps<SkinSurface> {
    if (surface) return surface;
    const split = yield* splitVertices(mesh);
    const front = split.vertex.length;
    const backs = new Map<number, number>();
    const fromCorner = Array.from(split.corner);
    const parts = yield* triangles(mesh, tags, (c) => split.ofCorner[c] ?? 0, (c) => {
      const own = split.ofCorner[c] ?? 0;
      let back = backs.get(own);
      if (back === undefined) {
        backs.set(own, (back = front + backs.size));
        fromCorner.push(split.corner[own] ?? 0);
      }
      return back;
    });
    const count = fromCorner.length;
    const out = { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), uvs: new Float32Array(count * 2), pictureUvs: new Float32Array(count * 2), bodyIndex: new Uint16Array(count * SKIN_INFLUENCES), bodyWeight: new Float32Array(count * SKIN_INFLUENCES), parts };
    const scales = new Float32Array(corners.length * 2);
    for (let f = 0; f + 1 < mesh.starts.length; f++) for (let c = mesh.starts[f] ?? 0; c < (mesh.starts[f + 1] ?? 0); c++) scales.set(must(tags[mesh.tags[f] ?? 0]).uvScale, c * 2);
    const fronts = [...backs.keys()];
    yield* inBlocks(count, (i) => {
      const c = fromCorner[i] ?? 0;
      const v = corners[c] ?? 0;
      const own = i < front ? i : (fronts[i - front] ?? 0);
      for (let k = 0; k < 3; k++) {
        out.positions[i * 3 + k] = positions[v * 3 + k] ?? 0;
        out.normals[i * 3 + k] = (i < front ? 1 : -1) * (split.normals[own * 3 + k] ?? 0);
      }
      for (let k = 0; k < 2; k++) {
        out.pictureUvs[i * 2 + k] = mesh.uvs[c * 2 + k] ?? 0;
        out.uvs[i * 2 + k] = (mesh.uvs[c * 2 + k] ?? 0) * (scales[c * 2 + k] ?? 0);
      }
      for (let k = 0; k < SKIN_INFLUENCES; k++) {
        out.bodyIndex[i * SKIN_INFLUENCES + k] = bodyIndex[v * SKIN_INFLUENCES + k] ?? 0;
        out.bodyWeight[i * SKIN_INFLUENCES + k] = bodyWeight[v * SKIN_INFLUENCES + k] ?? 0;
      }
    });
    return (surface = out);
  }
  return { positions, bodyIndex, bodyWeight, get parts() { return (parts ??= finishSteps(triangles(mesh, tags, (c) => corners[c] ?? 0, (c) => corners[c] ?? 0))); }, drawn: () => surface ?? finishSteps(drawSteps()), drawSteps };
}

const LEVELS_BELOW: Record<DetailLevel, number> = { fine: 0, medium: 1, coarse: 2 };

interface BuiltSkin {
  readonly bodies: readonly string[];
  readonly boxes: ResolvedSkin["boxes"];
  mesh(steps: number): Steps<SkinMesh>;
}

/** Surfaces from files built lately, by the file as loaded: a file no longer held takes its skins with it. */
const fromFiles = new WeakMap<object, Map<string, FileSkin>>();

/** Skins built lately, by everything they depend on: a type read twice, or worn by many, is built once. */
const built = new Map<string, BuiltSkin | string>();
const BUILT_KEPT = 128;
const written = new WeakMap<SkinFeature, string>();

/** Everything written in a skin, as one string. */
export function skinText(skin: SkinFeature): string {
  let text = written.get(skin);
  if (text === undefined) written.set(skin, (text = canonicalJson(skin)));
  return text;
}

function* buildSkin(cage: Cage, smooth: number): Steps<BuiltSkin> {
  const levels = new Map<number, SkinMesh>();
  function* mesh(steps: number): Steps<SkinMesh> {
    let level = levels.get(steps);
    if (!level) levels.set(steps, (level = yield* levelMesh(cage, steps)));
    return level;
  }
  const min = cage.bodies.map(() => [Infinity, Infinity, Infinity]);
  const max = cage.bodies.map(() => [-Infinity, -Infinity, -Infinity]);
  // Coarser levels stand on the same surface, but their corners may be ones the finest cuts past.
  for (const steps of new Set([smooth, 0])) {
    const { positions, bodyIndex, bodyWeight } = yield* mesh(steps);
    yield* inBlocks(bodyIndex.length, (i) => {
      if (bodyWeight[i] === 0) return;
      const [lo, hi] = [must(min[bodyIndex[i] ?? 0]), must(max[bodyIndex[i] ?? 0])];
      const v = Math.floor(i / SKIN_INFLUENCES) * 3;
      for (let k = 0; k < 3; k++) {
        const p = positions[v + k] ?? 0;
        if (p < (lo[k] ?? 0)) lo[k] = p;
        if (p > (hi[k] ?? 0)) hi[k] = p;
      }
    });
  }
  const boxes = cage.bodies.flatMap((body, b) => ((must(min[b])[0] ?? 0) <= (must(max[b])[0] ?? 0) ? [{ body, min: tuple(must(min[b])), max: tuple(must(max[b])) }] : []));
  return { bodies: cage.bodies, boxes, mesh };
}

/** Every dimension a skin reads. */
export function skinDims({ patches, regions = [] }: SkinFeature): Dim[] {
  const rings = patches.flatMap((p) => p.rings).flatMap((r) => ("points" in r ? [] : [r.at.x, r.at.y, r.at.z, r.radius, ...(r.across !== undefined ? [r.across] : [])]));
  return [...rings, ...regions.flatMap(({ at, radius }) => [at.x, at.y, at.z, ...(Array.isArray(radius) ? radius : [radius])])];
}

export interface SkinInputs {
  readonly num: (d: Dim, field: string) => number | null;
  /** The part's bodies as drawn, `ground` included. */
  readonly bodies: ReadonlyMap<string, SkinBody>;
  readonly shows: boolean;
  readonly place: (p: Vec3Tuple) => string;
  /** Given, a skin not built yet isn't: the steps that build it go here, and the skin is left out. */
  readonly later?: Steps<void>[] | undefined;
}

/** A skin at these dimensions, or null with what is wrong with it added to `issues`. */
export function resolveSkin(skin: SkinFeature, { num, bodies, shows, place, later }: SkinInputs, issues: ModelIssue[], unloaded: ModelIssue[]): ResolvedSkin | null {
  const label = `"${skin.name}"`;
  const wrong = (message: string): null => {
    issues.push({ field: skin.id, message: `${label}: ${message}` });
    return null;
  };
  if (skin.surface) return resolveFromFile(skin, skin.surface, { bodies, shows, later }, wrong, (message) => unloaded.push({ field: skin.id, message: `${label}: ${message}` }));
  if (skin.patches.length === 0) return wrong("it has no patches, and names no file to take its surface from");
  const rings = skin.patches.flatMap((p) => p.rings);
  const named = new Set([...(skin.follow ?? []), ...rings.flatMap((r) => Object.keys(r.follow ?? {})), ...(skin.regions ?? []).map((r) => r.body)]);
  const missing = [...named].filter((id) => !bodies.has(id));
  if (missing.length > 0) return wrong(`it follows ${missing.join(", ")}, which the part doesn't have (it has ${[...bodies.keys()].join(", ")})`);
  const counts: number[] = [];
  for (const [p, patch] of skin.patches.entries()) {
    const sizes = new Set(patch.rings.map((r) => ("points" in r ? r.points.length / 3 : (patch.around ?? DEFAULT_SKIN_AROUND))));
    const [size = 0] = sizes;
    const which = skin.patches.length > 1 ? `patch ${p + 1}` : "it";
    if ([...sizes].some((n) => !Number.isInteger(n))) return wrong(`${which} has a ring whose numbers aren't x, y and z for each point`);
    if (sizes.size > 1) return wrong(`${which} has rings of ${[...sizes].join(" and ")} points; every ring of a patch has as many, so each point joins the same one of the next ring`);
    if (size < (patch.sheet ? 2 : 3)) return wrong(`${which} has rings of ${size} points; a loop needs 3 and a sheet 2`);
    if (patch.ends === "joined" && patch.rings.length < 3) return wrong(`${which} is joined end to end, which takes 3 rings or more`);
    counts.push(size * patch.rings.length);
  }
  const points = counts.reduce((sum, n) => sum + n, 0);
  if (points > SKIN_LIMITS.points) return wrong(`it has ${points} points; at most ${SKIN_LIMITS.points}. Leave some out: the surface is smooth between them`);
  const smooth = skin.smooth ?? DEFAULT_SKIN_SMOOTH;
  if (points * 4 ** smooth > SKIN_LIMITS.drawnVertices) return wrong(`it would be drawn with about ${points * 4 ** smooth} points; at most ${SKIN_LIMITS.drawnVertices}. Lower smooth (now ${smooth}) or write fewer points`);

  const round = skin.patches.map((patch, p) => {
    const out = new Map<number, RoundRing>();
    for (const [i, r] of patch.rings.entries()) {
      if ("points" in r) continue;
      const read = [r.at.x, r.at.y, r.at.z, r.radius, r.across ?? r.radius].map((d) => num(d, `${label} patch ${p + 1} ring ${i + 1}`));
      const [x, y, z, radius, across] = read;
      if (x == null || y == null || z == null || radius == null || across == null) return null;
      const tip = i === 0 || i === patch.rings.length - 1;
      if (radius < 0 || across < 0 || (!tip && (radius === 0 || across === 0))) {
        wrong(`ring ${i + 1}${skin.patches.length > 1 ? ` of patch ${p + 1}` : ""} has no size; only the first and last ring of a patch may close to a point`);
        return null;
      }
      out.set(i, { at: [x, y, z], radius, across });
    }
    return out;
  });
  const regions = (skin.regions ?? []).map(({ body, at, radius, strength = 1 }, i) => {
    const read = [at.x, at.y, at.z, ...(Array.isArray(radius) ? radius : [radius, radius, radius])].map((d) => num(d, `${label} region ${i + 1}`));
    if (read.some((v) => v === null)) return null;
    const [x, y, z, rx, ry, rz] = read as [number, number, number, number, number, number];
    if (!(rx > 0) || !(ry > 0) || !(rz > 0)) return wrong(`region ${i + 1} has no size; its radius must be more than 0`);
    return { body, at: [x, y, z] as Vec3Tuple, radius: [rx, ry, rz] as Vec3Tuple, strength };
  });
  if (round.includes(null) || regions.includes(null)) return null;

  const near = skin.follow ?? [...bodies.keys()].filter((id) => must(bodies.get(id)).lines.length > 0);
  const used = [...new Set([...(near.length > 0 ? near : [...bodies.keys()].slice(0, 1)), ...named])];
  const key = `${skinText(skin)}|${canonicalJson([round.map((r) => [...must(r).values()]), regions, used.map((id) => [id, must(bodies.get(id)).lines])])}`;
  let result = built.get(key);
  const keep = (now: BuiltSkin | string) => {
    built.delete(key);
    if (built.size >= BUILT_KEPT) for (const oldest of built.keys()) {
      built.delete(oldest);
      break;
    }
    built.set(key, now);
  };
  function* build(): Steps<BuiltSkin | string> {
    const lines = used.map((id) => must(bodies.get(id)).lines);
    const nearest = lines.map((of, b) => (near.includes(must(used[b])) ? of : []));
    const gaps = new Float64Array(used.length);
    const weigh = (point: Vec3Tuple, ring: SkinRing, j: number): Float64Array => {
      const w = new Float64Array(used.length);
      if (ring.follow) used.forEach((id, b) => {
        const share = must(ring.follow)[id] ?? 0;
        w[b] = typeof share === "number" ? share : (share[j] ?? 0);
      });
      if (!w.some((v) => v > 0)) {
        let least = Infinity;
        nearest.forEach((of, b) => {
          let gap = Infinity;
          for (const line of of) gap = Math.min(gap, distance2(point, line));
          gaps[b] = gap;
          least = Math.min(least, gap);
        });
        // As a share of the nearest, so nothing overflows on a line.
        gaps.forEach((d, b) => (w[b] = Number.isFinite(d) ? ((least + 1) / (d + 1)) ** (NEARNESS / 2) : 0));
        if (!Number.isFinite(least)) w[0] = 1;
      }
      settle(w);
      for (const r of regions) {
        const d = sub(point, must(r).at);
        const out = Math.sqrt((d[0] / must(r).radius[0]) ** 2 + (d[1] / must(r).radius[1]) ** 2 + (d[2] / must(r).radius[2]) ** 2);
        if (out >= 1) continue;
        const pull = must(r).strength * (1 - out) ** 2 * (1 + 2 * out);
        for (let b = 0; b < w.length; b++) w[b] = (w[b] ?? 0) * (1 - pull);
        w[used.indexOf(must(r).body)] = (w[used.indexOf(must(r).body)] ?? 0) + pull;
      }
      settle(w);
      return w;
    };
    const places = skin.patches.map((patch, p) => {
      const middles = patch.rings.map((ring, i) => ("points" in ring ? middle(triples(ring.points)) : must(must(round[p]).get(i)).at));
      const drawn = roundPoints(patch.rings, must(round[p]), patch.around ?? DEFAULT_SKIN_AROUND, middles);
      return patch.rings.map((ring, i) => ("points" in ring ? triples(ring.points) : must(drawn.get(i))));
    });
    const cage = yield* cageOf(skin, places, weigh, used, place);
    return typeof cage === "string" ? cage : yield* buildSkin(cage, smooth);
  }
  if (result === undefined && later) {
    later.push((function* () { keep(built.get(key) ?? (yield* build())); })());
    return null;
  }
  keep((result ??= finishSteps(build())));
  if (typeof result === "string") return wrong(result);
  const { bodies: followed, boxes, mesh } = result;
  const at = (detail: DetailLevel) => Math.max(0, smooth - LEVELS_BELOW[detail]);
  return { id: skin.id, name: skin.name, shows, key, bodies: followed, boxes, mesh: (detail) => finishSteps(mesh(at(detail))), *steps(detail) { return yield* (yield* mesh(at(detail))).drawSteps(); } };
}

/** A skin whose surface is in a file beside the model. */
function resolveFromFile(skin: SkinFeature, surface: SkinSurfaceRef, { bodies, shows, later }: Pick<SkinInputs, "bodies" | "shows" | "later">, wrong: (message: string) => null, missing: (message: string) => void): ResolvedSkin | null {
  if (skin.patches.length > 0 || skin.follow || skin.regions || skin.smooth !== undefined) return wrong("its surface is in a file, which says itself what is drawn and what follows what. Leave out its patches, follow, regions and smooth, or its surface");
  const unknown = [...new Set(surface.bones)].filter((id) => !bodies.has(id));
  if (unknown.length > 0) return wrong(`it follows ${unknown.join(", ")}, which the part doesn't have (it has ${[...bodies.keys()].join(", ")})`);
  const file = loadedSkinFile(surface.contentHash);
  if (!file) {
    missing(`the file of its surface (${surface.contentHash.slice(0, 19)}…) isn't loaded here, so the part can't be drawn yet`);
    return null;
  }
  const { bones, materials } = file.info;
  if (surface.bones.length !== bones.length) return wrong(`it says which body ${surface.bones.length} bones go with; its file has ${bones.length}`);
  if (surface.materials && surface.materials.length !== materials.length) return wrong(`it has ${surface.materials.length} materials for its surface; its file has ${materials.length}`);
  const kept = fromFiles.get(file) ?? new Map<string, FileSkin>();
  fromFiles.set(file, kept);
  const key = skinText(skin);
  let made = kept.get(key);
  function* build(): Steps<FileSkin> {
    const wears = materials.map((_, i) => surface.materials?.[i]);
    const now = kept.get(key) ?? (yield* fileSkin(must(file), surface.bones, wears, skin.bothSides ?? false, SKIN_UV_UNIT_MM));
    if (kept.size >= FROM_FILE_KEPT) kept.clear();
    kept.set(key, now);
    return now;
  }
  if (!made && later) {
    later.push((function* () { yield* build(); })());
    return null;
  }
  const { bodies: followed, boxes, mesh } = (made ??= finishSteps(build()));
  return { id: skin.id, name: skin.name, shows, key: `${key}|${surface.contentHash}`, bodies: followed, boxes, mesh: (detail) => finishSteps(mesh(detail)), *steps(detail) { return yield* (yield* mesh(detail)).drawSteps(); } };
}
/** How many ways of wearing one file are kept at once. */
const FROM_FILE_KEPT = 16;

/** The largest shares of the point being settled, largest first. */
const most = new Float64Array(SKIN_INFLUENCES);

/** Small shares dropped, the most `SKIN_INFLUENCES` kept, and the rest adding to 1. */
function settle(w: Float64Array): void {
  const sum = w.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return;
  most.fill(0);
  for (let share of w) for (let i = 0; i < SKIN_INFLUENCES && share > 0; i++) {
    const was = most[i] ?? 0;
    if (share <= was) continue;
    most[i] = share;
    share = was;
  }
  const least = Math.max(LEAST_WEIGHT * sum, most[SKIN_INFLUENCES - 1] ?? 0);
  let kept = 0;
  for (let b = 0; b < w.length; b++) {
    if ((w[b] ?? 0) < least) w[b] = 0;
    kept += (w[b] ?? 0);
  }
  for (let b = 0; b < w.length; b++) w[b] = (w[b] ?? 0) / kept;
}

/** The skin's vertices where its bodies now are: each the weighted mean of where they would put it. One pass over the vertices. */
export function posedSkinPositions({ positions, bodyIndex, bodyWeight }: Pick<SkinMesh, "positions" | "bodyIndex" | "bodyWeight">, places: readonly Mat4Tuple[]): Float32Array {
  const out = new Float32Array(positions.length);
  for (let v = 0; v * 3 < positions.length; v++) {
    const [x, y, z] = [positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0];
    let [px, py, pz] = [0, 0, 0];
    for (let i = v * SKIN_INFLUENCES; i < (v + 1) * SKIN_INFLUENCES; i++) {
      const w = bodyWeight[i] ?? 0;
      if (w === 0) continue;
      const m = must(places[bodyIndex[i] ?? 0]);
      px += w * (m[0] * x + m[4] * y + m[8] * z + m[12]);
      py += w * (m[1] * x + m[5] * y + m[9] * z + m[13]);
      pz += w * (m[2] * x + m[6] * y + m[10] * z + m[14]);
    }
    out[v * 3] = px;
    out[v * 3 + 1] = py;
    out[v * 3 + 2] = pz;
  }
  return out;
}

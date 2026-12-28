// SPDX-License-Identifier: Apache-2.0
import type { Vec3Tuple } from "@permitzip/bim-geometry";
import { finishSteps, inBlocks, type Steps } from "../steps";
import { must } from "./must";
import type { DetailLevel } from "./schema";
import type { SkinFile } from "./skin-file";
import type { ResolvedSkin, SkinMesh, SkinSurface } from "./skin";

/**
 * A skin whose surface is in a file: the file's points, each following the
 * bodies its bones were matched to, and the same surface with fewer points
 * for where it is seen from further off. What it costs to draw is what is in
 * the level drawn, however many bones the file has.
 */

const EACH = 4;
/** How far apart points of a level are, in lengths of the file's usual edge. Fine is the file as it is. */
const APART: Record<DetailLevel, number> = { fine: 0, medium: 2.2, coarse: 4.5 };
/** And never farther apart than this share of its own size: what a pixel or two covers from where the level is seen, so a light file keeps its face and hands. */
const MOST_APART: Record<DetailLevel, number> = { fine: 0, medium: 1 / 250, coarse: 1 / 90 };
/** Unless that would leave more triangles than about this many, which a crowd can't all have. */
const MANY: Record<DetailLevel, number> = { fine: Infinity, medium: 20_000, coarse: 10_000 };
/** Fewer points than this are drawn as they are, however far off. */
const FEW = 1500;

type Points = Pick<SkinSurface, "positions" | "normals" | "pictureUvs" | "bodyIndex" | "bodyWeight">;
interface Level extends Points {
  readonly pieces: readonly { readonly material: number; readonly indices: Uint32Array }[];
}

/** The bodies some bone goes with, and the file's points following those in place of its bones. */
function* onBodies(file: SkinFile, bones: readonly string[]): Steps<{ bodies: string[]; level: Level }> {
  const place = new Map<string, number>();
  for (const id of bones) if (!place.has(id)) place.set(id, place.size);
  const bodyOf = bones.map((id) => place.get(id) ?? 0);
  const bodyIndex = new Uint16Array(file.boneIndex.length);
  const bodyWeight = new Float32Array(file.boneWeight.length);
  yield* inBlocks(file.positions.length / 3, (v) => {
    let held = 0;
    for (let i = v * EACH; i < (v + 1) * EACH; i++) {
      const weight = file.boneWeight[i] ?? 0;
      if (weight === 0) continue;
      const body = bodyOf[file.boneIndex[i] ?? 0] ?? 0;
      let k = 0;
      while (k < held && bodyIndex[v * EACH + k] !== body) k++;
      if (k === held) bodyIndex[v * EACH + held++] = body;
      bodyWeight[v * EACH + k] = (bodyWeight[v * EACH + k] ?? 0) + weight;
    }
  });
  const pieces = file.pieces.map(({ material, from, count }) => ({ material, indices: file.indices.subarray(from, from + count) }));
  return { bodies: [...place.keys()], level: { positions: file.positions, normals: file.normals, pictureUvs: file.uvs, bodyIndex, bodyWeight, pieces } };
}

/** The mean length of the triangles' edges, and how many millimetres of surface one width of the picture covers. */
function measures({ positions: p, pictureUvs: t, pieces }: Level): { readonly edge: number; readonly pictureMm: number } {
  let [edges, count, area, painted] = [0, 0, 0, 0];
  for (const { indices } of pieces) for (let i = 0; i + 2 < indices.length; i += 3) {
    const [a, b, c] = [indices[i] ?? 0, indices[i + 1] ?? 0, indices[i + 2] ?? 0];
    const side = (from: number, to: number): Vec3Tuple => [(p[to * 3] ?? 0) - (p[from * 3] ?? 0), (p[to * 3 + 1] ?? 0) - (p[from * 3 + 1] ?? 0), (p[to * 3 + 2] ?? 0) - (p[from * 3 + 2] ?? 0)];
    const [u, v] = [side(a, b), side(a, c)];
    edges += Math.hypot(...u) + Math.hypot(...v) + Math.hypot(...side(b, c));
    count += 3;
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    const [x, y] = [t[a * 2] ?? 0, t[a * 2 + 1] ?? 0];
    painted += Math.abs(((t[b * 2] ?? 0) - x) * ((t[c * 2 + 1] ?? 0) - y) - ((t[c * 2] ?? 0) - x) * ((t[b * 2 + 1] ?? 0) - y));
  }
  return { edge: count > 0 ? edges / count : 0, pictureMm: painted > 0 && area > 0 ? Math.sqrt(area / painted) : 0 };
}

/**
 * The surface with one point for each cube of `apart` a body has points in.
 * Points of a cube stand and bend as one, so no gap opens between them, but
 * keep the picture and the way they face where those jump: at the edge of a
 * piece of picture, and between the two sides of something thin.
 */
function* fewer(full: Level, apart: number): Steps<Level> {
  const { positions, normals, pictureUvs, bodyIndex } = full;
  const spots = new Map<string, number>();
  const known = new Map<string, number>();
  const spotOf: number[] = [];
  const from: number[] = [];
  const now = new Uint32Array(positions.length / 3);
  yield* inBlocks(now.length, (v) => {
    const cube = [0, 1, 2].map((k) => Math.floor((positions[v * 3 + k] ?? 0) / apart)).join();
    const faces = [0, 1, 2].map((k) => ((normals[v * 3 + k] ?? 0) < 0 ? 0 : 1)).join("");
    const spotKey = `${cube}|${bodyIndex[v * EACH] ?? 0}`;
    let spot = spots.get(spotKey);
    if (spot === undefined) spots.set(spotKey, (spot = v));
    const key = `${spotKey}|${faces}|${Math.floor((pictureUvs[v * 2] ?? 0) * 8)},${Math.floor((pictureUvs[v * 2 + 1] ?? 0) * 8)}`;
    let kept = known.get(key);
    if (kept === undefined) {
      known.set(key, (kept = from.length));
      from.push(v);
      spotOf.push(spot);
    }
    now[v] = kept;
  });
  const out = { positions: new Float32Array(from.length * 3), normals: new Float32Array(from.length * 3), pictureUvs: new Float32Array(from.length * 2), bodyIndex: new Uint16Array(from.length * EACH), bodyWeight: new Float32Array(from.length * EACH) };
  yield* inBlocks(from.length, (i) => {
    const [v, spot] = [from[i] ?? 0, spotOf[i] ?? 0];
    out.positions.set(positions.subarray(spot * 3, spot * 3 + 3), i * 3);
    out.normals.set(normals.subarray(v * 3, v * 3 + 3), i * 3);
    out.pictureUvs.set(pictureUvs.subarray(v * 2, v * 2 + 2), i * 2);
    out.bodyIndex.set(bodyIndex.subarray(spot * EACH, spot * EACH + EACH), i * EACH);
    out.bodyWeight.set(full.bodyWeight.subarray(spot * EACH, spot * EACH + EACH), i * EACH);
  });
  const pieces = full.pieces.map(({ material, indices }) => {
    const kept: number[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const [a, b, c] = [now[indices[i] ?? 0] ?? 0, now[indices[i + 1] ?? 0] ?? 0, now[indices[i + 2] ?? 0] ?? 0];
      const [p, q, r] = [spotOf[a], spotOf[b], spotOf[c]];
      if (p !== q && q !== r && p !== r) kept.push(a, b, c);
    }
    return { material, indices: Uint32Array.from(kept) };
  });
  return { ...out, pieces };
}

/** The buffers a renderer takes. A material seen from both sides has its triangles again, facing back. */
function* drawnFrom(level: Level, wears: readonly (string | undefined)[], bothSides: readonly boolean[], uvScale: number): Steps<SkinSurface> {
  const front = level.positions.length / 3;
  const backs = new Map<number, number>();
  const back = (v: number): number => {
    let own = backs.get(v);
    if (own === undefined) backs.set(v, (own = front + backs.size));
    return own;
  };
  const byMaterial = new Map<string | undefined, Uint32Array[]>();
  for (const { material, indices } of level.pieces) {
    const lists = byMaterial.get(wears[material]) ?? [];
    byMaterial.set(wears[material], lists);
    lists.push(indices);
    if (bothSides[material]) lists.push(indices.map((_, i) => back(indices[i % 3 === 0 ? i : i % 3 === 1 ? i + 1 : i - 1] ?? 0)));
    yield;
  }
  const fronts = [...backs.keys()];
  const count = front + fronts.length;
  const grown = <T extends Float32Array | Uint16Array>(list: T, out: T, each: number, sign = 1): T => {
    out.set(list);
    fronts.forEach((v, i) => { for (let k = 0; k < each; k++) out[(front + i) * each + k] = sign * (list[v * each + k] ?? 0); });
    return out;
  };
  const pictureUvs = grown(level.pictureUvs, new Float32Array(count * 2), 2);
  return {
    positions: grown(level.positions, new Float32Array(count * 3), 3), normals: grown(level.normals, new Float32Array(count * 3), 3, -1), pictureUvs, uvs: pictureUvs.map((v) => v * uvScale),
    bodyIndex: grown(level.bodyIndex, new Uint16Array(count * EACH), EACH), bodyWeight: grown(level.bodyWeight, new Float32Array(count * EACH), EACH),
    parts: Array.from(byMaterial, ([material, lists]) => {
      const indices = new Uint32Array(lists.reduce((sum, l) => sum + l.length, 0));
      let at = 0;
      for (const l of lists) { indices.set(l, at); at += l.length; }
      return { material, indices };
    }).filter((p) => p.indices.length > 0),
  };
}

/** What a skin builds once from a file and the bodies its bones go with. */
export interface FileSkin {
  readonly bodies: readonly string[];
  readonly boxes: ResolvedSkin["boxes"];
  mesh(detail: DetailLevel): Steps<SkinMesh>;
}

export function* fileSkin(file: SkinFile, bones: readonly string[], wears: readonly (string | undefined)[], bothSides: boolean, uvUnitMm: number): Steps<FileSkin> {
  const { bodies, level: full } = yield* onBodies(file, bones);
  const { edge, pictureMm } = measures(full);
  const triangles = full.pieces.reduce((sum, { indices }) => sum + indices.length / 3, 0);
  yield;
  const twice = file.info.materials.map((m) => m.bothSides || bothSides);
  const levels = new Map<number, SkinMesh>();
  const min = bodies.map(() => [Infinity, Infinity, Infinity]);
  const max = bodies.map(() => [-Infinity, -Infinity, -Infinity]);
  yield* inBlocks(full.bodyIndex.length, (i) => {
    if (full.bodyWeight[i] === 0) return;
    const [low, high] = [must(min[full.bodyIndex[i] ?? 0]), must(max[full.bodyIndex[i] ?? 0])];
    const v = Math.floor(i / EACH) * 3;
    for (let k = 0; k < 3; k++) {
      const p = full.positions[v + k] ?? 0;
      if (p < (low[k] ?? 0)) low[k] = p;
      if (p > (high[k] ?? 0)) high[k] = p;
    }
  });
  const size = Math.max(0, ...[0, 1, 2].map((k) => Math.max(...max.map((m) => m[k] ?? 0)) - Math.min(...min.map((m) => m[k] ?? 0))));
  const corner = (list: readonly number[]): Vec3Tuple => [list[0] ?? 0, list[1] ?? 0, list[2] ?? 0];
  const boxes = bodies.flatMap((body, b) => (Number.isFinite(must(min[b])[0]) ? [{ body, min: corner(must(min[b])), max: corner(must(max[b])) }] : []));
  function* mesh(detail: DetailLevel): Steps<SkinMesh> {
    const crowded = triangles > MANY[detail] ? edge * Math.sqrt(triangles / MANY[detail]) : 0;
    const apart = full.positions.length / 3 <= FEW ? 0 : Math.min(APART[detail] * edge, Math.max(MOST_APART[detail] * size, crowded));
    let made = levels.get(apart);
    if (made) return made;
    const level = apart > 0 ? yield* fewer(full, apart) : full;
    let surface: SkinSurface | null = null;
    function* drawSteps(): Steps<SkinSurface> {
      return (surface ??= yield* drawnFrom(level, wears, twice, pictureMm / uvUnitMm));
    }
    const drawn = () => surface ?? finishSteps(drawSteps());
    const parts = level.pieces.filter((p) => p.indices.length > 0).map(({ material, indices }) => ({ material: wears[material], indices }));
    levels.set(apart, (made = { positions: level.positions, bodyIndex: level.bodyIndex, bodyWeight: level.bodyWeight, parts, drawn, drawSteps }));
    return made;
  }
  return { bodies, boxes, mesh };
}

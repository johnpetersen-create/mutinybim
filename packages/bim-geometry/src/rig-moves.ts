// SPDX-License-Identifier: Apache-2.0
import { mul, nodeMatrix, type GltfDoc, type GltfFile, type GltfNode, type Mat, type PlacedNode } from "./gltf-file";
import { ImportBodyError } from "./import-limits";
import type { RigMove } from "./program";

/**
 * The movements a rigged file holds, as the positions its bones go through:
 * a fixed number of them evenly over one time round, each bone turned from
 * where the file stands it. That is enough for a part's own joints to follow,
 * so nothing that draws has to know what a glTF animation is.
 */

export const MOVE_LIMITS = {
  /** Positions in one time round, as an avatar's motion takes them. */
  poses: 16,
  moves: 12,
  /** Numbers all of them hold together: they are kept in the model for scripts to read. */
  numbers: 24_000,
  /** Numbers read of the file for them. */
  read: 6_000_000,
} as const;

interface MovedBone { readonly node: number; readonly parent: number; /** Whether a point follows it. */ readonly points: boolean }

const FINE = 2;
/** Turns less than this all the way round are noise. Degrees. */
const TURNS = 0.5;

const rounded = (v: number, to: number) => Math.round(v * to) / to + 0;

/** The turn of a matrix without its size, by columns. */
function turnOf(m: Mat): number[] {
  const out: number[] = [];
  for (const c of [0, 4, 8]) {
    const v = [m[c] ?? 0, m[c + 1] ?? 0, m[c + 2] ?? 0];
    const long = Math.hypot(...v) || 1;
    out.push(...v.map((n) => n / long));
  }
  return out;
}
/** `a` times `b` turned back. */
function beside(a: readonly number[], b: readonly number[]): number[] {
  return [0, 1, 2].flatMap((c) => [0, 1, 2].map((r) => [0, 1, 2].reduce((sum, k) => sum + (a[k * 3 + r] ?? 0) * (b[k * 3 + c] ?? 0), 0)));
}
/** `a` turned back, times `b`. */
function within(a: readonly number[], b: readonly number[]): number[] {
  return [0, 1, 2].flatMap((c) => [0, 1, 2].map((r) => [0, 1, 2].reduce((sum, k) => sum + (a[r * 3 + k] ?? 0) * (b[c * 3 + k] ?? 0), 0)));
}
/** A turn as its axis times its degrees, the short way. */
function axisDegrees(m: readonly number[]): readonly [number, number, number] {
  const at = (r: number, c: number) => m[c * 3 + r] ?? 0;
  const w = Math.sqrt(Math.max(0, 1 + at(0, 0) + at(1, 1) + at(2, 2))) / 2;
  const x = Math.sqrt(Math.max(0, 1 + at(0, 0) - at(1, 1) - at(2, 2))) / 2;
  const y = Math.sqrt(Math.max(0, 1 - at(0, 0) + at(1, 1) - at(2, 2))) / 2;
  const z = Math.sqrt(Math.max(0, 1 - at(0, 0) - at(1, 1) + at(2, 2))) / 2;
  const most = Math.max(w, x, y, z);
  // Each part from the largest, so half a turn keeps its axis.
  const q = most === w ? [(at(2, 1) - at(1, 2)) / (4 * w), (at(0, 2) - at(2, 0)) / (4 * w), (at(1, 0) - at(0, 1)) / (4 * w), w]
    : most === x ? [x, (at(0, 1) + at(1, 0)) / (4 * x), (at(0, 2) + at(2, 0)) / (4 * x), (at(2, 1) - at(1, 2)) / (4 * x)]
    : most === y ? [(at(0, 1) + at(1, 0)) / (4 * y), y, (at(1, 2) + at(2, 1)) / (4 * y), (at(0, 2) - at(2, 0)) / (4 * y)]
    : [(at(0, 2) + at(2, 0)) / (4 * z), (at(1, 2) + at(2, 1)) / (4 * z), z, (at(1, 0) - at(0, 1)) / (4 * z)];
  const [qx = 0, qy = 0, qz = 0, qw = 1] = q;
  const long = Math.hypot(qx, qy, qz);
  if (long < 1e-9) return [0, 0, 0];
  let deg = (2 * Math.atan2(long, qw) * 180) / Math.PI;
  if (deg > 180) deg -= 360;
  return [(qx / long) * deg, (qy / long) * deg, (qz / long) * deg];
}

interface Track { readonly times: readonly number[]; readonly values: readonly number[]; readonly per: 3 | 4; readonly step: boolean; readonly cubic: boolean }

/** A track's value at a time: straight between two keys, or evenly the short way round for a turn; along the curve its keys give where they have one. */
function valueAt({ times, values, per, step, cubic }: Track, t: number): number[] {
  let [low, high] = [0, times.length - 1];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if ((times[mid] ?? 0) <= t) low = mid;
    else high = mid;
  }
  /** A key on a curve is three: how it comes in, where it is, how it goes out. */
  const read = (i: number) => Array.from({ length: per }, (_, k) => values[i * per + k] ?? 0);
  const key = (i: number) => read(cubic ? i * 3 + 1 : i);
  const [from, to] = [times[low] ?? 0, times[high] ?? 0];
  const share = to > from ? Math.min(1, Math.max(0, (t - from) / (to - from))) : 0;
  const a = key(low), b = key(high);
  if (step) return share >= 1 ? b : a;
  if (cubic) {
    const out = read(low * 3 + 2), into = read(high * 3), s2 = share ** 2, s3 = share ** 3, time = to - from;
    return unit(a.map((v, k) => (2 * s3 - 3 * s2 + 1) * v + (s3 - 2 * s2 + share) * time * (out[k] ?? 0) + (3 * s2 - 2 * s3) * (b[k] ?? 0) + (s3 - s2) * time * (into[k] ?? 0)));
  }
  if (per === 3) return a.map((v, k) => v + ((b[k] ?? 0) - v) * share);
  return between(unit(a), unit(b), share);
}

/** From one turn to another the short way round, as far each moment as the last. A turn and its negative are the same one. */
function between(a: readonly number[], b: readonly number[], share: number): number[] {
  const dot = a.reduce((sum, v, k) => sum + v * (b[k] ?? 0), 0);
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  const all = Math.sin(angle);
  // So close that there is no telling which way: straight is the same.
  const [of, to] = all < 1e-6 ? [1 - share, share] : [Math.sin((1 - share) * angle) / all, Math.sin(share * angle) / all];
  return unit(a.map((v, k) => v * of + (b[k] ?? 0) * (dot < 0 ? -to : to)));
}

/** A turn at its length of one again. A place or a size as it is. */
function unit(v: number[]): number[] {
  if (v.length !== 4) return v;
  const long = Math.hypot(...v) || 1;
  return v.map((n) => n / long);
}

type GltfAnimation = NonNullable<GltfDoc["animations"]>[number];
type Tracks = Partial<Record<"translation" | "rotation" | "scale", Track>>;

const TOO_LONG = "The file's movements hold more than can be read. Bring in fewer of them";

/** A movement's tracks, by the node each one places. */
function tracksOf(read: GltfFile["read"], animation: GltfAnimation, name: string, has: (node: number) => boolean): { readonly tracks: ReadonlyMap<number, Tracks>; readonly seconds: number; readonly taken: number } {
  const tracks = new Map<number, Tracks>();
  let seconds = 0, taken = 0;
  for (const { sampler, target } of animation.channels) {
    const { path, node } = target;
    if (node === undefined || !has(node) || (path !== "translation" && path !== "rotation" && path !== "scale")) continue;
    const how = animation.samplers[sampler];
    if (!how) throw new ImportBodyError(`The file's movement ${name} names keys it doesn't have`);
    const times = read(how.input, "SCALAR", "times");
    const per = path === "rotation" ? 4 : 3;
    const values = read(how.output, per === 4 ? "VEC4" : "VEC3", "movement");
    taken += times.length + values.length;
    if (taken > MOVE_LIMITS.read) throw new ImportBodyError(TOO_LONG);
    // glTF 2.0 animation samplers default to LINEAR only if interpolation is absent.
    const mode = how.interpolation ?? "LINEAR";
    if (mode !== "LINEAR" && mode !== "STEP" && mode !== "CUBICSPLINE") throw new ImportBodyError(`The file's movement ${name} uses unsupported interpolation`);
    const cubic = mode === "CUBICSPLINE";
    if (times.length === 0 || values.length !== times.length * per * (cubic ? 3 : 1) || times.some((t, i) => t < 0 || (i > 0 && t <= (times[i - 1] ?? 0)))) {
      throw new ImportBodyError(`The file's movement ${name} has keys that don't match their times`);
    }
    seconds = Math.max(seconds, times.at(-1) ?? 0);
    const track = tracks.get(node) ?? {};
    if (track[path]) throw new ImportBodyError(`The file's movement ${name} sets ${path} twice for node ${node}`);
    track[path] = { times, values, per, step: mode === "STEP", cubic };
    tracks.set(node, track);
  }
  return { tracks, seconds, taken };
}

/** A node where its tracks have it at `t`. */
function placedBy(track: Tracks, node: GltfNode, t: number): GltfNode {
  return { ...node, matrix: undefined, ...(track.translation ? { translation: valueAt(track.translation, t) } : {}), ...(track.rotation ? { rotation: valueAt(track.rotation, t) } : {}), ...(track.scale ? { scale: valueAt(track.scale, t) } : {}) };
}

const namedMoves = (doc: GltfFile["doc"]) => (doc.animations ?? []).map((animation, i) => ({ animation, name: animation.name?.trim().slice(0, 80) || `Movement ${i + 1}` }));

/**
 * The file standing as the movement named `name` begins, in place of how it
 * was drawn: most characters are drawn with their arms held out, which is how
 * one would stand wherever nothing moves it.
 */
export function standingAs(file: GltfFile, name: string): GltfFile {
  const { doc, read } = file;
  const all = namedMoves(doc);
  const found = all.find((a) => a.name === name);
  if (!found) throw new ImportBodyError(`The file has no movement "${name}" to stand as. ${all.length > 0 ? `Its movements are ${all.map((a) => a.name).join(", ")}` : "It has none"}`);
  const { tracks } = tracksOf(read, found.animation, name, (node) => doc.nodes?.[node] !== undefined);
  return { ...file, doc: { ...doc, nodes: doc.nodes?.map((node, i) => { const track = tracks.get(i); return track ? placedBy(track, node, 0) : node; }) } };
}

/** The bone the rest hangs from: from the top, the first with points of its own or with more than one bone below that has any. Bones above it are often a tool's own, and so are bones no point follows. */
function centerOf(bones: readonly MovedBone[]): number {
  const carries = bones.map((b): number => (b.points ? 1 : 0));
  for (let i = bones.length - 1; i >= 0; i--) {
    const above = bones[i]?.parent ?? -1;
    if (above >= 0) carries[above] = (carries[above] ?? 0) + (carries[i] ?? 0);
  }
  const below = (parent: number) => bones.flatMap((b, i) => (b.parent === parent && (carries[i] ?? 0) > 0 ? [i] : []));
  let center = below(-1).reduce((most, i) => ((carries[i] ?? 0) > (carries[most] ?? 0) ? i : most), 0);
  for (let next = below(center); !bones[center]?.points && next.length === 1; next = below(center)) center = next[0] ?? center;
  return center;
}

/**
 * Read them. `bones`: the node each bone is, after the one it hangs from.
 * `only`: the names to bring, or all. What is left out is said in `notes`.
 */
export function readRigMoves({ doc, read }: GltfFile, nodes: readonly PlacedNode[], bones: readonly MovedBone[], mmPerUnit: number, only?: readonly string[]): { readonly moves: RigMove[]; readonly notes: string[] } {
  const all = namedMoves(doc);
  const unknown = (only ?? []).filter((name) => !all.some((a) => a.name === name));
  if (unknown.length > 0) throw new ImportBodyError(`The file has no movement ${unknown.map((n) => `"${n}"`).join(", ")}. ${all.length > 0 ? `Its movements are ${all.map((a) => a.name).join(", ")}` : "It has none"}`);
  const wanted = only ? all.filter((a) => only.includes(a.name)) : all;
  const moves: RigMove[] = [];
  const late: string[] = [];
  const names = new Set<string>();
  let numbers = 0, taken = 0;
  const place = new Map(nodes.map((n, i) => [n.index, i]));
  const center = centerOf(bones);
  const rest = nodes.map((n) => turnOf(n.at));
  const restOf = bones.map((b) => rest[place.get(b.node) ?? -1] ?? []);
  const home = nodes[place.get(bones[center]?.node ?? -1) ?? -1]?.at ?? [];

  for (const { animation, name } of wanted) {
    if (moves.length >= MOVE_LIMITS.moves) { late.push(name); continue; }
    const { tracks, seconds, taken: numbersRead } = tracksOf(read, animation, name, (node) => place.has(node));
    taken += numbersRead;
    if (taken > MOVE_LIMITS.read) throw new ImportBodyError(TOO_LONG);
    if (tracks.size === 0 || !(seconds > 0)) { late.push(name); continue; }

    /** Every node where the movement has it at `t`. */
    const standing = (t: number): Mat[] => {
      const out: Mat[] = [];
      for (const { index, node, parent } of nodes) {
        const track = tracks.get(index);
        const own = track ? placedBy(track, node, t) : node;
        const from = parent === -1 ? undefined : out[place.get(parent) ?? -1];
        const m = nodeMatrix(own);
        out.push(from ? mul(from, m) : m);
      }
      return out;
    };
    const spot = (m: Mat | undefined): readonly [number, number, number] => [(m?.[14] ?? 0) * mmPerUnit, (m?.[12] ?? 0) * mmPerUnit, (m?.[13] ?? 0) * mmPerUnit];
    const turns = bones.map((): number[] => []);
    const places: (readonly [number, number, number])[] = [];
    const steps = MOVE_LIMITS.poses * FINE;
    /** How far the lowest bone a point follows went back while it was the lowest: ground covered by a figure that walks on the spot. */
    let back = 0;
    let before: (readonly [number, number, number])[] = [];
    for (let i = 0; i <= steps; i++) {
      const now = standing((seconds * i) / steps);
      const at = bones.map((b) => spot(now[place.get(b.node) ?? -1]));
      const lowest = before.reduce((low, p, k) => (bones[k]?.points && p[2] < (before[low]?.[2] ?? Infinity) ? k : low), -1);
      if (i > 0) back += (before[lowest]?.[0] ?? 0) - (at[lowest]?.[0] ?? 0);
      before = at;
      places.push(at[center] ?? [0, 0, 0]);
      if (i === steps || i % FINE !== 0) continue;
      const moved = bones.map((b, k) => beside(turnOf(now[place.get(b.node) ?? -1] ?? []), restOf[k] ?? []));
      bones.forEach((b, k) => {
        const own = moved[k] ?? [];
        const above = b.parent < 0 ? undefined : moved[b.parent];
        const [x, y, z] = axisDegrees(above ? within(above, own) : own);
        turns[k]?.push(rounded(z, 10), rounded(x, 10), rounded(y, 10));
      });
    }
    const [first, last] = [places[0] ?? [0, 0, 0], places.at(-1) ?? [0, 0, 0]];
    const gone = [last[0] - first[0], last[1] - first[1]];
    const start = spot(home);
    const shift = Array.from({ length: MOVE_LIMITS.poses }, (_, i) => {
      const p = places[i * FINE] ?? first;
      const share = i / MOVE_LIMITS.poses;
      return [p[0] - first[0] - (gone[0] ?? 0) * share, p[1] - first[1] - (gone[1] ?? 0) * share, p[2] - start[2]].map((v) => rounded(v, 10));
    }).flat();
    const kept = turns.flatMap((by, bone) => (by.some((_, i) => i % 3 === 0 && Math.hypot(by[i] ?? 0, by[i + 1] ?? 0, by[i + 2] ?? 0) > TURNS) ? [{ bone, by }] : []));
    const size = shift.length + kept.reduce((sum, { by }) => sum + by.length, 0);
    if (numbers + size > MOVE_LIMITS.numbers) { late.push(name); continue; }
    numbers += size;
    let own = name;
    for (let n = 2; names.has(own); n++) own = `${name.slice(0, 76)} ${n}`;
    names.add(own);
    // Its own way over the ground, and what its feet pass under it.
    const covered = Math.hypot(...gone) + Math.max(0, back);
    moves.push({ name: own, seconds: rounded(seconds, 1000), turns: kept, center, shift, travelMm: covered > 100 ? Math.round(covered) : 0 });
  }
  return { moves, notes: late.length > 0 ? [`Its ${late.length === 1 ? "movement" : "movements"} ${late.join(", ")} didn't come in: it holds more than one character keeps, or nothing that moves its bones. Name the ones you want to bring those`] : [] };
}

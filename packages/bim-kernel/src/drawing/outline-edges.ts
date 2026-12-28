import { dot3, len3, p3, scale3, sub3 } from "../routing/geometry";
import type { RunPoint } from "../routing/types";
import { centroid, outwardNormal, pieceFaces } from "./projection";
import type { Piece } from "./solids";

/**
 * The lines of a body made of flush pieces: where its outside really turns, and nowhere two pieces only meet.
 * For a body cut up in depth as well as along its length (a wall with a recess), whose joints run across faces that
 * are plain. Each line carries the way the faces beside it look, so a view knows whether it can be seen.
 */
export interface OutlineEdge {
  readonly a: RunPoint;
  readonly b: RunPoint;
  readonly normals: readonly RunPoint[];
}

/** Round-off only. Sampling either side must stay within a 0.001 mm depth layer. */
const SAME_MM = 0.0001;
const PARALLEL = 0.9999;
const CELL_MM = 10;
/** Where along a stretch to look, until one is clear of every seam. */
const LOOK_AT = [0.5, 0.381, 0.659, 0.237, 0.793, 0.119, 0.907];

interface OutsideFace {
  readonly ring: readonly RunPoint[];
  readonly n: RunPoint;
  readonly at: number;
  readonly min: RunPoint;
  readonly max: RunPoint;
}

interface Line {
  readonly from: RunPoint;
  readonly dir: RunPoint;
  /** Where edges on it start and stop, along `dir` from `from`. */
  readonly stops: number[];
}

/** A face beside a line: the way it runs from the line, and the way it looks. */
interface Beside {
  readonly runs: RunPoint;
  readonly n: RunPoint;
}

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const AXES = ["x", "y", "z"] as const;
const along = (line: Line, t: number): RunPoint => ({ x: line.from.x + line.dir.x * t, y: line.from.y + line.dir.y * t, z: line.from.z + line.dir.z * t });

function facesOf(pieces: readonly Piece[]): OutsideFace[] {
  return pieces.flatMap((piece) => {
    const middle = centroid([...piece.r0, ...piece.r1]);
    return pieceFaces(piece).flatMap((ring): OutsideFace[] => {
      const out = outwardNormal(ring, middle);
      const size = len3(out);
      if (!(size > 0)) return [];
      const n = scale3(out, 1 / size);
      const bound = (pick: (...v: number[]) => number): RunPoint => ({ x: pick(...ring.map((p) => p.x)), y: pick(...ring.map((p) => p.y)), z: pick(...ring.map((p) => p.z)) });
      return [{ ring, n, at: dot3(n, ring[0] as RunPoint), min: bound(Math.min), max: bound(Math.max) }];
    });
  });
}

/** Group by a key, so a body of many pieces isn't compared piece by piece. */
function grouped<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** The cells, `CELL_MM` wide, that a line through `p` passes nearest its closest point to `origin`: one, or two where it runs by a cell's edge. */
function cellsOf(p: RunPoint, dir: RunPoint, origin: RunPoint): string[] {
  const at = sub3(p, origin);
  const foot = sub3(at, scale3(dir, dot3(at, dir)));
  const way = AXES.map((k) => Math.round(Math.abs(dir[k]) * 500 + 0.137)).join();
  const spots = AXES.map((k) => [...new Set([foot[k] - 2 * SAME_MM, foot[k] + 2 * SAME_MM].map((v) => Math.floor(v / CELL_MM + 0.137)))]);
  return (spots[0] ?? []).flatMap((x) => (spots[1] ?? []).flatMap((y) => (spots[2] ?? []).map((z) => `${way}|${x},${y},${z}`)));
}

function linesOf(faces: readonly OutsideFace[]): Line[] {
  const lines: Line[] = [];
  const byCell = new Map<string, Line[]>();
  const origin = faces[0]?.ring[0] ?? p3(0, 0, 0);
  const offLine = (line: Line, p: RunPoint): number => len3(cross3(sub3(p, line.from), line.dir));
  for (const { ring } of faces) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length] as RunPoint;
      const size = len3(sub3(b, a));
      if (size < SAME_MM) return;
      const dir = scale3(sub3(b, a), 1 / size);
      const cells = cellsOf(a, dir, origin);
      const known = cells.flatMap((c) => byCell.get(c) ?? []).find((line) => offLine(line, a) < SAME_MM && offLine(line, b) < SAME_MM);
      if (known) {
        known.stops.push(dot3(sub3(a, known.from), known.dir), dot3(sub3(b, known.from), known.dir));
        return;
      }
      const line: Line = { from: a, dir, stops: [0, size] };
      lines.push(line);
      for (const c of cells) byCell.set(c, [...(byCell.get(c) ?? []), line]);
    });
  }
  return lines;
}

/** Whether a face covers a point in its plane. Null on its very edge, where rounding would decide. */
function holds(face: OutsideFace, p: RunPoint): boolean | null {
  let turn = 0;
  let onEdge = false;
  for (let i = 0; i < face.ring.length; i++) {
    const a = face.ring[i] as RunPoint;
    const side = sub3(face.ring[(i + 1) % face.ring.length] as RunPoint, a);
    const size = len3(side);
    if (size < SAME_MM) continue;
    const off = dot3(cross3(side, sub3(p, a)), face.n) / size;
    if (Math.abs(off) < SAME_MM / 5) { onEdge = true; continue; }
    const s = Math.sign(off);
    if (turn !== 0 && s !== turn) return false;
    turn = s;
  }
  return onEdge ? null : true;
}

/** The faces that turn the body's outside at a point on a line. Two pieces back to back there cancel; none left, or one flat face across: no line. Null where the point is on the seam between two faces. */
function turningAt(faces: readonly OutsideFace[], dir: RunPoint, p: RunPoint): readonly Beside[] | null {
  const left: Beside[] = [];
  for (const face of faces) {
    if (Math.abs(dot3(face.n, p) - face.at) > SAME_MM) continue;
    const across = cross3(face.n, dir);
    if (len3(across) < 0.99) continue;
    for (const way of [1, -1]) {
      const runs = scale3(across, way);
      const held = holds(face, { x: p.x + runs.x * 2 * SAME_MM, y: p.y + runs.y * 2 * SAME_MM, z: p.z + runs.z * 2 * SAME_MM });
      if (held === null) return null;
      if (!held) continue;
      const back = left.findIndex((o) => dot3(o.runs, runs) > PARALLEL && dot3(o.n, face.n) < -PARALLEL);
      if (back >= 0) left.splice(back, 1);
      else left.push({ runs, n: face.n });
    }
  }
  const [one, two] = left;
  return left.length === 2 && one && two && dot3(one.n, two.n) > PARALLEL && dot3(one.runs, two.runs) < -PARALLEL ? [] : left;
}

export function outlineEdges(pieces: readonly Piece[]): OutlineEdge[] {
  const faces = facesOf(pieces);
  const origin = faces[0]?.ring[0] ?? p3(0, 0, 0);
  const planes = [...grouped(faces, ({ n, at }) => `${AXES.map((k) => n[k].toFixed(4)).join()}|${Math.round(at - dot3(n, origin))}`).values()];
  const out: OutlineEdge[] = [];
  for (const line of linesOf(faces)) {
    const stops = [...new Set(line.stops)].sort((x, y) => x - y);
    const [head, tail] = [along(line, stops[0] as number), along(line, stops[stops.length - 1] as number)];
    // Faces in one group lie within a millimetre or two of one plane.
    const near = planes.filter(([f]) => f && Math.abs(dot3(f.n, line.dir)) < 0.01 && Math.abs(dot3(f.n, head) - f.at) < 5).flat().filter((f) => AXES.every((k) => f.min[k] <= Math.max(head[k], tail[k]) + SAME_MM && f.max[k] >= Math.min(head[k], tail[k]) - SAME_MM));
    const spans: { readonly from: number; to: number; readonly normals: readonly RunPoint[] }[] = [];
    for (let i = 1; i < stops.length; i++) {
      const [from, to] = [stops[i - 1] as number, stops[i] as number];
      if (to - from < SAME_MM) continue;
      let turning: readonly Beside[] | null = null;
      for (const t of LOOK_AT) if ((turning = turningAt(near, line.dir, along(line, from + (to - from) * t)))) break;
      const normals = (turning ?? []).map((s) => s.n);
      if (normals.length === 0) continue;
      const last = spans[spans.length - 1];
      if (last && from - last.to < SAME_MM && last.normals.length === normals.length && last.normals.every((n) => normals.some((o) => dot3(n, o) > PARALLEL))) last.to = to;
      else spans.push({ from, to, normals });
    }
    for (const { from, to, normals } of spans) out.push({ a: along(line, from), b: along(line, to), normals });
  }
  return out;
}

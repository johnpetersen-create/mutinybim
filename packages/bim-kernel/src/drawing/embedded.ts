import type { DetailLevel, ViewProps, VisualStyle } from "../documents";
import type { SectionGraphic } from "../registry/kind-row-faces";
import type { Vec2 } from "../types";
import { clipPolygonToConvex, pointInPolygon, signedPolygonArea } from "./polygon-clip";
import { FLAT_TURN_DEG, roundedMesh } from "./mesh-projection";
import { lerp, projectSolid, type ProjEdge, type ProjectedSolid, type Projector, type ProjPoint } from "./projection";
import { hull2, type ElementSolid, type Piece } from "./solids";

/**
 * Bodies set inside another (`ObjectClass.embedded`) in a section: where the cut goes through both, the one inside is
 * drawn over the fill of the one around it, and a view can also outline what runs on past the cut inside it
 * (`ViewProps.embeddedBeyond`).
 *
 * What is inside is read from the bodies themselves. At a point past the cut, the cut bodies have to fill the whole way
 * back to the cut plane. So a piece is judged where it is in and not where it sticks out, two bodies that touch count
 * as one, and nothing shows through a gap between them.
 */

/** Past 1 to this, a small round bar is thinner on paper than the line round it, so a view leaves embedded bodies under the fill. */
export const EMBEDDED_MAX_SCALE = 32;

/** Whether a visual style draws edges. A shaded view is fills alone. */
export const drawsEdges = (style: VisualStyle): boolean => style !== "shaded";

/** How much of an embedded body a view draws inside what it cuts: nothing, its cut, or its outline past the cut as well. */
export type EmbeddedShown = "none" | "cut" | "beyond";

/**
 * The one rule for that. The drawing, tags, keynotes and picking all ask here, so none of them finds steel the drawing
 * leaves out. `scale` is the one it prints at, and `detail` the body's own.
 */
export function embeddedShown({ embeddedBeyond, visualStyle }: ViewProps, scale: number, detail: DetailLevel): EmbeddedShown {
  if (detail === "coarse" || scale > EMBEDDED_MAX_SCALE) return "none";
  return embeddedBeyond === true && drawsEdges(visualStyle ?? "hidden_line") ? "beyond" : "cut";
}

/** Two bodies this near each other, mm, touch. */
const TOUCH_MM = 1;
/** Moves a line of sight off the seams between triangles, mm. */
const OFF_U = 0.0091;
const OFF_V = 0.0137;
/** A shared area under this, mm², is only contact. */
const CONTACT_MM2 = 1;

type Triangle = readonly [ProjPoint, ProjPoint, ProjPoint];
export interface Box { readonly minU: number; readonly minV: number; readonly maxU: number; readonly maxV: number }
/** One closed shell as the view sees it. A convex one spans from its first to its last surface on a line of sight. */
interface Shell extends Box { readonly convex: boolean; readonly triangles: readonly (Box & { readonly at: Triangle })[] }
export type Stretch = readonly [ProjPoint, ProjPoint];

function boxOf(points: readonly { readonly u: number; readonly v: number }[]): Box {
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const { u, v } of points) {
    minU = Math.min(minU, u);
    minV = Math.min(minV, v);
    maxU = Math.max(maxU, u);
    maxV = Math.max(maxV, v);
  }
  return { minU, minV, maxU, maxV };
}
const meets = (a: Box, b: Box, by = 0) => a.minU <= b.maxU + by && a.maxU >= b.minU - by && a.minV <= b.maxV + by && a.maxV >= b.minV - by;

function shellOf(convex: boolean, triangles: readonly Triangle[]): Shell {
  return { convex, ...boxOf(triangles.flat()), triangles: triangles.map((at) => ({ at, ...boxOf(at) })) };
}

const shellsRead = new WeakMap<Projector, WeakMap<ElementSolid, readonly Shell[]>>();

/** A solid's pieces and mesh as shells, worked out once for each way of looking at it. */
function shellsOf(solid: ElementSolid, projector: Projector): readonly Shell[] {
  let read = shellsRead.get(projector);
  if (!read) shellsRead.set(projector, (read = new WeakMap<ElementSolid, readonly Shell[]>()));
  let shells = read.get(solid);
  if (!shells) read.set(solid, (shells = readShells(solid, projector)));
  return shells;
}

function readShells(solid: ElementSolid, projector: Projector): Shell[] {
  const fan = (ring: readonly ProjPoint[]): Triangle[] => ring.slice(2).flatMap((c, i) => {
    const [a, b] = [ring[0], ring[i + 1]];
    return a && b ? [[a, b, c] as const] : [];
  });
  const shells = solid.pieces.map((piece) => {
    const r0 = piece.r0.map((q) => projector.project(q));
    const r1 = piece.r1.map((q) => projector.project(q));
    const sides = r0.flatMap((a, i) => {
      const j = (i + 1) % r0.length;
      const [b, c, d] = [r0[j], r1[j], r1[i]];
      return b && c && d ? [[a, b, c] as const, [a, c, d] as const] : [];
    });
    return shellOf(true, [...fan(r0), ...fan(r1), ...sides]);
  });
  if (!solid.mesh) return shells;
  const { positions, indices } = solid.mesh;
  const corner = (i: number) => projector.project({ x: positions[3 * i] ?? 0, y: positions[3 * i + 1] ?? 0, z: positions[3 * i + 2] ?? 0 });
  const triangles: Triangle[] = [];
  for (let t = 0; t + 2 < indices.length; t += 3) triangles.push([corner(indices[t] ?? 0), corner(indices[t + 1] ?? 0), corner(indices[t + 2] ?? 0)]);
  return [...shells, shellOf(false, triangles)];
}

/** How near a triangle is at (u, v), or null where it isn't. */
function nearAt([a, b, c]: Triangle, u: number, v: number): number | null {
  const det = (b.u - a.u) * (c.v - a.v) - (c.u - a.u) * (b.v - a.v);
  if (Math.abs(det) < 1e-9) return null;
  const s = ((u - a.u) * (c.v - a.v) - (c.u - a.u) * (v - a.v)) / det;
  const t = ((b.u - a.u) * (v - a.v) - (u - a.u) * (b.v - a.v)) / det;
  return s < 0 || t < 0 || s + t > 1 ? null : a.near + s * (b.near - a.near) + t * (c.near - a.near);
}

/** The bodies a section cuts, for what is set inside them. */
export class CutBodies {
  private readonly cuts: (Box & { readonly ring: readonly Vec2[] })[] = [];
  private readonly solids: (() => ElementSolid | null)[] = [];
  private shells: Shell[] | null = null;
  /** Their element ids. */
  readonly owners = new Set<string>();

  constructor(private readonly projector: Projector) {}

  /** A cut body: its cut on the plane as convex shapes, and its whole solid, read only if a view shows what is past the cut. */
  add(owner: string, cuts: readonly (readonly Vec2[])[], solid: () => ElementSolid | null): void {
    this.owners.add(owner);
    this.solids.push(solid);
    this.shells = null;
    for (const cut of cuts) {
      const ring = hull2(cut);
      if (ring.length >= 3) this.cuts.push({ ring, ...boxOf(ring.map((q) => ({ u: q.x, v: q.y }))) });
    }
  }

  /** Whether a convex shape on the cut plane is in the cut of one of them. */
  holds(shape: readonly Vec2[]): boolean {
    const box = boxOf(shape.map((q) => ({ u: q.x, v: q.y })));
    return this.cuts.some((cut) => meets(cut, box) && Math.abs(signedPolygonArea(clipPolygonToConvex(shape, cut.ring))) > CONTACT_MM2);
  }

  /** How far past the cut plane they fill without a gap at (u, v): the nearness of the first way out. Null where none is cut. */
  private filledTo(shells: readonly Shell[], u: number, v: number): number | null {
    const spans: (readonly [number, number])[] = [];
    for (const shell of shells) {
      if (u < shell.minU || u > shell.maxU || v < shell.minV || v > shell.maxV) continue;
      const hits: number[] = [];
      for (const t of shell.triangles) {
        const near = u < t.minU || u > t.maxU || v < t.minV || v > t.maxV ? null : nearAt(t.at, u, v);
        if (near !== null) hits.push(near);
      }
      hits.sort((a, b) => b - a);
      if (shell.convex) hits.splice(1, Math.max(0, hits.length - 2));
      for (let i = 0; i + 1 < hits.length; i += 2) spans.push([hits[i] ?? 0, hits[i + 1] ?? 0]);
    }
    spans.sort((a, b) => b[0] - a[0]);
    const plane = this.projector.nearMax;
    let to = plane;
    for (const [near, far] of spans) if (near >= to - TOUCH_MM && far < to) to = far;
    return to < plane ? to : null;
  }

  private allShells(): readonly Shell[] {
    return (this.shells ??= this.solids.flatMap((read) => { const solid = read(); return solid ? shellsOf(solid, this.projector) : []; }));
  }

  /** How far inside a point past the cut is: at least 0 where they fill the whole way to it. Null where none is cut. */
  private depthOf(shells: readonly Shell[], { u, v, near }: ProjPoint): number | null {
    const to = this.filledTo(shells, u + OFF_U, v + OFF_V);
    return to === null ? null : near - to + TOUCH_MM / 2;
  }

  /** Whether a point past the cut lies inside them. */
  contains(point: ProjPoint): boolean {
    return (this.depthOf(this.allShells(), point) ?? -1) >= 0;
  }

  /** The stretches of a straight edge past the cut that lie inside them, and the rest of it. */
  split(a: ProjPoint, b: ProjPoint): { readonly inside: Stretch[]; readonly outside: Stretch[] } {
    const box = boxOf([a, b]);
    const shells = this.allShells().filter((s) => meets(s, box, OFF_V)).map((s) => ({ ...s, triangles: s.triangles.filter((t) => meets(t, box, OFF_V)) }));
    const [du, dv] = [b.u - a.u, b.v - a.v];
    if (shells.length === 0 || Math.hypot(du, dv) < 1e-6) return { inside: [], outside: [[a, b]] };
    // How far the bodies reach changes evenly between two places where the edge crosses the outline of a triangle.
    const stops = [0, 1];
    for (const { triangles } of shells) {
      for (const { at } of triangles) {
        at.forEach((p, i) => {
          const q = at[(i + 1) % 3] ?? p;
          const cross = du * (q.v - p.v) - dv * (q.u - p.u);
          if (Math.abs(cross) < 1e-9) return;
          const t = ((p.u - a.u) * (q.v - p.v) - (p.v - a.v) * (q.u - p.u)) / cross;
          const s = ((p.u - a.u) * dv - (p.v - a.v) * du) / cross;
          if (t > 0 && t < 1 && s >= 0 && s <= 1) stops.push(t);
        });
      }
    }
    stops.sort((x, y) => x - y);
    const depth = (t: number) => this.depthOf(shells, lerp(a, b, t));
    const kinds: { from: number; to: number; inside: boolean }[] = [];
    const push = (from: number, to: number, inside: boolean) => {
      const last = kinds.at(-1);
      if (to - from < 1e-9) return;
      if (last && last.inside === inside) last.to = to;
      else kinds.push({ from, to, inside });
    };
    stops.slice(1).forEach((to, i) => {
      const from = stops[i] ?? to;
      if (to - from < 1e-9) return;
      const [t1, t2] = [from + (to - from) / 3, to - (to - from) / 3];
      const [d1, d2] = [depth(t1), depth(t2)];
      if (d1 === null || d2 === null) return push(from, to, false);
      const slope = (d2 - d1) / (t2 - t1);
      const first = d1 - slope * (t1 - from) >= 0;
      const last = d2 + slope * (to - t2) >= 0;
      if (first === last) return push(from, to, first);
      const turn = Math.min(to, Math.max(from, t1 - d1 / slope));
      push(from, turn, first);
      push(turn, to, last);
    });
    const stretch = ({ from, to }: { from: number; to: number }): Stretch => [lerp(a, b, from), lerp(a, b, to)];
    return { inside: kinds.filter((k) => k.inside).map(stretch), outside: kinds.filter((k) => !k.inside).map(stretch) };
  }
}

/** Whether a ring turns only a little at each corner: a round one drawn with flats. */
function isRound(ring: Piece["r0"]): boolean {
  const away = (from: number) => {
    const [a, b] = [ring[from % ring.length], ring[(from + 1) % ring.length]];
    if (!a || !b) return null;
    const d = [b.x - a.x, b.y - a.y, b.z - a.z] as const;
    const mm = Math.hypot(...d);
    return mm > 0 ? d.map((v) => v / mm) : null;
  };
  const softCos = Math.cos((FLAT_TURN_DEG * Math.PI) / 180);
  return ring.length >= 8 && ring.every((_, i) => {
    const [d, e] = [away(i), away(i + 1)];
    return !d || !e || d.reduce((sum, v, k) => sum + v * (e[k] ?? 0), 0) > softCos;
  });
}

/** The lines of an embedded body past the cut: its outline, without the flats a small round one is made of. Those print as one black bar. */
export function outlineEdges(solid: ElementSolid, projector: Projector): readonly ProjEdge[] {
  return projectSolid({
    ...solid,
    pieces: solid.pieces.map((piece) => (piece.smooth || !isRound(piece.r0) ? piece : { ...piece, smooth: true })),
    ...(solid.mesh ? { mesh: roundedMesh(solid.mesh) } : {}),
  }, projector).edges;
}

/** An embedded body's cut, parted into the shapes drawn solid over the fill round them and the rest, drawn as any cut is. */
export interface EmbeddedCut {
  readonly solid: Pick<ProjectedSolid, "cuts" | "cutFills" | "cutOutlines">;
  readonly rest: ProjectedSolid;
}

const flat = (shape: readonly ProjPoint[]): Vec2[] => shape.map((q) => ({ x: q.u, y: q.v }));

/** Whether a shape is drawn already by one of `marks`: the two take up nearly the same place. */
export function drawnByMark(shape: readonly { readonly u: number; readonly v: number }[], marks: readonly Box[]): boolean {
  if (marks.length === 0 || shape.length === 0) return false;
  const box = boxOf(shape);
  const area = (b: Box) => (b.maxU - b.minU) * (b.maxV - b.minV);
  return marks.some((mark) => {
    const shared = Math.max(0, Math.min(box.maxU, mark.maxU) - Math.max(box.minU, mark.minU)) * Math.max(0, Math.min(box.maxV, mark.maxV) - Math.max(box.minV, mark.minV));
    return shared > 0.5 * (area(box) + area(mark) - shared);
  });
}

/** The marks a host's own class draws inside its cut (`cutGraphics`), as boxes. */
export const markBoxes = (drawn: readonly SectionGraphic[]): Box[] =>
  drawn.flatMap(({ graphic: g }) => (g.form === "polyline" && g.closed ? [boxOf(g.points.map((q) => ({ u: q.x, v: q.y })))] : []));

/**
 * Parts an embedded body's cut. A shape that reaches into a cut body is solid along its whole length, so it reads the
 * same on both sides of that body's face. One already drawn as a mark is left out. Null when none of it is inside.
 */
export function embeddedCut(x: ProjectedSolid, bodies: CutBodies, marks: readonly Box[]): EmbeddedCut | null {
  const solid = { cuts: [] as ProjPoint[][], cutFills: [] as ProjPoint[][], cutOutlines: [] as ProjPoint[][] };
  const rest = { cuts: [] as ProjPoint[][], cutFills: [] as ProjPoint[][], cutOutlines: [] as ProjPoint[][] };
  let found = false;
  const put = (shape: ProjPoint[], inside: boolean, key: "cuts" | "cutFills" | "cutOutlines") => {
    found ||= inside;
    if (inside && drawnByMark(shape, marks)) return false;
    (inside ? solid : rest)[key].push(shape);
    return true;
  };
  for (const cut of x.cuts) put(cut, bodies.holds(hull2(flat(cut))), "cuts");
  // A mesh is filled in strips, and each strip goes the way of the outline round it.
  const loops = x.cutOutlines.map((loop) => {
    const ring = flat(loop);
    const strips = x.cutFills.filter((strip) => pointInPolygon(middle(flat(strip)), ring));
    const inside = strips.some((strip) => bodies.holds(hull2(flat(strip))));
    return { ring, inside, drawn: put(loop, inside, "cutOutlines") };
  });
  for (const strip of x.cutFills) {
    const round = loops.filter((loop) => pointInPolygon(middle(flat(strip)), loop.ring));
    if (round.some((loop) => !loop.drawn)) continue;
    (round.some((loop) => loop.inside) ? solid : rest).cutFills.push(strip);
  }
  return found ? { solid, rest: { ...x, ...rest } } : null;
}

function middle(points: readonly Vec2[]): Vec2 {
  const n = points.length || 1;
  return points.reduce((s, q) => ({ x: s.x + q.x / n, y: s.y + q.y / n }), { x: 0, y: 0 });
}

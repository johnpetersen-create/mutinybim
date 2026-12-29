import {
  applyMat4, inFrame, mountPoint, partBaseMm, partToWorld, resolveDim, resolvePartModel, type ModelState, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { loftConvex, p3, type Convex } from "@permitzip/bim-lint";
import { isConvexQuad, savedMechanism } from "./move-parked-part";

type Outline = readonly (readonly [number, number])[];

/** One solid feature where the saved joints hold it. */
export interface HeldPiece {
  readonly solid: Convex;
  /** Its outline is a circle, filled in if it is a ring. `solid` has only the drawn corners of it: the true round reaches past its flats. */
  readonly round: boolean;
  /** What people call it: the body it moves with, or its own name on the body that stays put. */
  readonly name: string;
  /** The body it moves with, by id. */
  readonly body: string;
  /** The feature it is, by id. */
  readonly feature: string;
}

/** A hole that reaches past its circle may be drawn as more solid, not less. */
function liesInRound(hole: Outline, circle: Outline): boolean {
  const mean = (i: 0 | 1) => circle.reduce((sum, p) => sum + p[i], 0) / circle.length;
  const u = mean(0), v = mean(1), from = ([x, y]: Outline[number]) => Math.hypot(x - u, y - v);
  return Math.max(...hole.map(from)) <= Math.min(...circle.map(from));
}

/**
 * A part made of several bodies (a forklift: truck, mast, forks) as one rigid whole, its joints held where they are
 * saved. One piece per feature, unpadded: a straight-sided extrusion carried by its body's rigid pose is the authored
 * solid itself. Null when any feature is cut, hidden, imported or curved in another way, so no body is ever left out.
 *
 * `only` reads just these bodies, by id and by the same rules, whatever the others are made of. It says nothing about
 * the others: use it for those bodies, never for what the part as a whole meets.
 */
export function moveHeldPieces(m: ModelState, part: PartInstance, def: PartTypeDefinition, only?: ReadonlySet<string>, includeFixed = false): readonly HeldPiece[] | null {
  const model = savedMechanism(m, part, def, includeFixed);
  if (!model) return null;
  const mine = only && new Set(model.bodies.flatMap(b => (only.has(b.id) ? b.features : [])));
  const bodyNames = new Map(model.bodies.flatMap(b => b.features.map(id => [id, b.name] as const)));
  const unread = new Map<string, { round: boolean; name: string }>();
  for (const f of model.features) {
    if (mine && !mine.has(f.id)) continue;
    if (f.kind !== "extrude" || f.operation !== "join" || f.visibility || unread.has(f.id)) return null;
    const profile = model.profiles.find(p => p.id === f.profile);
    const sketch = model.sketches.find(s => s.id === profile?.sketch);
    if (!profile || !sketch) return null;
    const drawn = profile.outer.edges.map(id => sketch.entities.find(e => e.id === id)?.kind);
    const round = drawn.length === 1 && drawn[0] === "circle";
    if (!round && profile.holes?.length) return null;
    if (!round && !drawn.every(kind => kind === "line") && !(drawn.length === 1 && drawn[0] === "rectangle")) return null;
    unread.set(f.id, { round, name: (bodyNames.get(f.id) ?? f.name).replaceAll("_", " ") });
  }

  const pose = resolvePartModel(model, d => resolveDim(def, part.values, d), { detail: "fine" });
  if (pose.issues.length || pose.unloaded?.length || !pose.bodies) return null;
  // A smooth surface that follows one of them is part of it, wherever it is listed.
  if (only && pose.skins?.some(s => s.bodies.some(id => only.has(id)))) return null;
  const base = partBaseMm(m, part);
  const pieces: HeldPiece[] = [];
  for (const body of pose.bodies) {
    if (only && !only.has(body.id)) continue;
    for (const { id, op, operation, transform } of body.program.steps) {
      const feature = unread.get(id), [loop, ...holes] = op.kind === "extrude" ? op.loops : [];
      if (!feature || !loop || op.kind !== "extrude" || operation !== "join" || transform || !(op.end - op.start > 1e-6)) return null;
      if (feature.round ? !holes.every(hole => liesInRound(hole, loop)) : holes.length || !isConvexQuad(loop)) return null;
      unread.delete(id);
      const end = (along: number) => loop.map(([u, v]) => {
        const [x, y, z] = mountPoint(part.mount, applyMat4(body.transform, inFrame(op.frame, u, v, along)));
        const at = partToWorld(part, { x, y });
        return p3(at.x, at.y, base + z);
      });
      pieces.push({ ...feature, body: body.id, feature: id, solid: loftConvex(end(op.start), end(op.end), { preserveDirections: !feature.round }) });
    }
  }
  return unread.size === 0 ? pieces : null;
}

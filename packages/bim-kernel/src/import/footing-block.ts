import { signedPolygonArea } from "../placement/area-pieces";
import { isBentOutlineCorners, outlineChords, outlineProblem, OUTLINE_MIN_VERTICES, OUTLINE_MAX_VERTICES, samePlanBoundary } from "../placement/outline-union";
import { boxFromEvidence, matchesPartBox, type EvidenceBox } from "./box-evidence";
import type { ClassSolidPart } from "../kinds/class-solids-point";
import type { ImportExtrusion, ImportPoint, ImportProduct } from "./types";

/**
 * A footing without a stated outline comes in as one level block: its plan size, its turn, its top and
 * its depth. Drawn here, that block is its body, so a footing whose own shape
 * is anything else (stepped, sloped, notched, round, cut by openings) would
 * come in the wrong size. It converts only when every face of the file's shape
 * is a face of that block (the same face-by-face proof a generic box takes);
 * otherwise it stays linked and the reason says why.
 */

/** The class option naming the field a footing's depth is written to, in millimetres (`ifc.import.options`). */
export const DEPTH_FIELD_OPTION = "depthField";

/** Under a millimetre top to bottom: a footing drawn flat, with nothing to stand on. */
const FLAT_MM = 1;

/** Why a footing doesn't convert, in words; null when it has a block. */
export type FootingBlock = { readonly block: EvidenceBox } | { readonly reason: string };

/** The footing's block from its own shape, proven against every face of it. `depthMm` is the file's height top to bottom. */
export function footingBlock(p: ImportProduct, depthMm: number, upright: (p: ImportProduct) => number | null): FootingBlock {
  if (!(depthMm >= FLAT_MM)) return { reason: "it has no depth in the file, so it has no body to draw" };
  if ((p.openings ?? 0) > 0) return { reason: "the file cuts openings in it separately, and a footing here is one solid block" };
  // The file's own turn chooses among the four a block allows, so copies placed alike come in alike.
  const found = boxFromEvidence(p.geometry, upright(p) ?? 0);
  if (found === "tilted") return { reason: "it is a block tilted out of level, and a footing here is level" };
  if (!found || !matchesPartBox(p.geometry, found.origin, found.rotationDeg, found.size)) {
    return { reason: p.geometry.unread ? `its shape is ${p.geometry.unread}, and a footing here is one level rectangular block` : "its shape isn't one level rectangular block the importer can verify, so drawn as one it would come in the wrong size" };
  }
  return { block: found };
}

/** The class option naming the property (`"<property set>.<property name>"`) in which a footing states its own polygon outline. */
export const OUTLINE_PROPERTY_OPTION = "outlineProperty";

/** How far a stated corner may be from the file's drawn corner, mm: rounding in the file, not a different shape. */
const OUTLINE_MATCH_MM = 0.5;
/** Also bound the area difference caused by per-corner rounding (at least 1 mm²). */
const OUTLINE_AREA_FRACTION = 1e-4;

/** A footing whose polygon outline the file states and its drawn shape proves: its own frame, outline in that frame, depth and bottom. */
export interface FootingOutlineBlock {
  /** The footing's own frame: where its position is, mm, and the turn about the vertical, degrees. */
  readonly origin: ImportPoint;
  readonly rotationDeg: number;
  /** Corners in that frame, mm, in the order the file states them, with curved edges in chords. */
  readonly outline: readonly { readonly x: number; readonly y: number }[];
  readonly bottomZ: number;
  readonly depthMm: number;
}

export type FootingOutlineRead = { readonly block: FootingOutlineBlock } | { readonly reason: string };

/**
 * A footing that states its own polygon outline, accepted only when the file's drawn shape reproduces it. The statement
 * alone is not trusted and the shape alone is not trusted: a footing from another tool has no statement and stays
 * linked however L-shaped it is, and a statement that disagrees with the drawn body (an edited property, a different
 * solid) is refused with that reason. A stepped bottom has the stated outline at its top. The caller must also
 * verify every extrusion against the regenerated class solids before accepting the candidate.
 */
export function statedOutlineBlock(p: ImportProduct, stated: unknown, upright: (p: ImportProduct) => number | null): FootingOutlineRead {
  let parsed: unknown;
  try {
    parsed = typeof stated === "string" ? JSON.parse(stated) : stated;
  } catch {
    return { reason: "the outline it states is not valid JSON" };
  }
  if (!isBentOutlineCorners(parsed)) {
    return { reason: `the outline it states is not a list of ${OUTLINE_MIN_VERTICES} to ${OUTLINE_MAX_VERTICES} [x, y] corners, each with at most a bulge` };
  }
  // A corner's third number is the bulge of the edge that leaves it. The body is drawn with that edge in chords, so it is checked in chords.
  const want = outlineChords(parsed.map(([x, y, bulge]) => ({ x, y, ...(bulge ? { bulge } : {}) })));
  const problem = outlineProblem(want);
  if (problem) return { reason: `the outline it states is invalid: ${problem}` };
  if (p.features?.length) return { reason: "its separate cuts or projections cannot be kept as one plain polygon" };
  const g = p.geometry;
  if (g.unread) return { reason: `its shape is ${g.unread}, and a footing with a stated outline is one upright extruded polygon` };
  if ((p.openings ?? 0) > 0) return { reason: "the file cuts openings in it separately, and a footing here is one solid" };
  if (!g.extrusions.length || g.pieces?.length || g.meshes?.length || g.mesh || g.sweptDisks?.length) return { reason: "its body is not made of extruded polygons" };
  // Bounds are optional. Use the actual layer heights even for a downward extrusion.
  let top = -Infinity;
  let bottomZ = Infinity;
  for (const piece of g.extrusions) {
    const start = piece.base[0]?.z;
    if (start === undefined || !Number.isFinite(start) || !Number.isFinite(start + piece.along.z)) {
      return { reason: "its extrusion has no measurable height" };
    }
    top = Math.max(top, start, start + piece.along.z);
    bottomZ = Math.min(bottomZ, start, start + piece.along.z);
  }
  if (g.bounds && (Math.abs(top - g.bounds.max.z) > 0.01 || Math.abs(bottomZ - g.bounds.min.z) > 0.01)) {
    return { reason: "its layer heights disagree with the bounds of its body" };
  }
  const x = g.extrusions.find((piece) => {
    const vertex = piece.base[0];
    return vertex && Math.abs(vertex.z + Math.max(0, piece.along.z) - top) <= 0.01;
  });
  if (!x) return { reason: "the top of its body has no extruded polygon to compare to the outline" };
  if (x.circle || x.holes?.length || x.topCuts?.length || x.footCuts?.length || x.outerBound) return { reason: "its extruded shape has holes, cuts or only an outer bound, and a footing with a stated outline is one plain polygon" };
  if (Math.abs(x.along.x) > 0.01 || Math.abs(x.along.y) > 0.01) return { reason: "its extrusion leans out of level, and a footing here is level" };
  const turn = upright(p);
  if (turn === null || !p.placement) return { reason: "it is not upright in a placement the importer can read" };
  const depthMm = top - bottomZ;
  if (!(depthMm >= FLAT_MM)) return { reason: "it has no depth in the file, so it has no body to draw" };
  const first = x.base[0];
  const last = x.base[x.base.length - 1];
  if (!first || !last) return { reason: "its drawn outline has no corners" };
  const base = x.base.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-6 ? x.base.slice(0, -1) : x.base;
  if (base.length !== want.length) return { reason: `its drawn outline has ${base.length} corners and the outline it states has ${want.length}` };
  const baseZ = first.z;
  if (base.some((b) => Math.abs(b.z - baseZ) > 0.01)) return { reason: "its outline is not flat, and a footing here is level" };
  const o = p.placement.origin;
  const r = (turn * Math.PI) / 180;
  const local = base.map((b) => ({ x: (b.x - o.x) * Math.cos(-r) - (b.y - o.y) * Math.sin(-r), y: (b.x - o.x) * Math.sin(-r) + (b.y - o.y) * Math.cos(-r) }));
  if (outlineProblem(local) || !samePlanBoundary(want, local, OUTLINE_MATCH_MM)) {
    return { reason: "the outline's corners or their order differ, so the statement and the body disagree" };
  }
  const drawn = Math.abs(signedPolygonArea(local));
  const said = Math.abs(signedPolygonArea(want));
  if (Math.abs(drawn - said) > Math.max(1, OUTLINE_AREA_FRACTION * drawn)) return { reason: "the areas differ beyond rounding, so the statement and the body disagree" };
  return { block: { origin: { x: o.x, y: o.y, z: baseZ }, rotationDeg: ((turn % 360) + 360) % 360, outline: want, bottomZ, depthMm } };
}

/**
 * Match every uncut, upright IFC extrusion to a distinct solid drawn by the candidate class. The file need not list
 * them in the same order. Checking world corners and both elevations catches a changed intermediate layer even when
 * the bounding box and total volume still agree. Only the importer's placement rounding is allowed.
 */
export function matchesExtrudedPrisms(pieces: readonly ImportExtrusion[], parts: readonly ClassSolidPart[] | null): boolean {
  if (!parts?.length || pieces.length !== parts.length) return false;
  const left = new Set(parts);
  for (const piece of pieces) {
    if (piece.circle || piece.holes?.length || piece.topCuts?.length || piece.footCuts?.length || piece.outerBound) return false;
    const { base, along } = piece;
    const first = base[0], last = base[base.length - 1];
    if (!first || !last || !(Math.hypot(along.x, along.y) <= 0.01) || !(Math.abs(along.z) > 0)) return false;
    if (!base.every((q) => Math.abs(q.z - first.z) <= 0.01)) return false;
    const corners = Math.hypot(first.x - last.x, first.y - last.y) < 1e-6 ? base.slice(0, -1) : base;
    const lo = first.z + Math.min(0, along.z), hi = first.z + Math.max(0, along.z);
    const area = Math.abs(signedPolygonArea(corners));
    let matched = false;
    for (const part of left) {
      const s = part.shape;
      if (s.form !== "prism" || Math.abs(s.z0 - lo) > 0.1 || Math.abs(s.z1 - hi) > 0.1) continue;
      if (!samePlanBoundary(s.outline, corners, 0.1)) continue;
      if (Math.abs(Math.abs(signedPolygonArea(s.outline)) - area) > Math.max(1, OUTLINE_AREA_FRACTION * area)) continue;
      left.delete(part);
      matched = true;
      break;
    }
    if (!matched) return false;
  }
  return !left.size;
}

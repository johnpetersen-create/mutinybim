import type { RevolveOp } from "@permitzip/bim-geometry";
import { lengthText, type UnitSystem } from "../display-units";
import { localBounds, resolveConnectors, resolveDim, resolveGeometry, type PartTypeDefinition, type ResolvedConnector } from "../parts";
import { AIR_RUN_DOMAIN } from "../routing/types";
import type { ParamValue } from "../types";
import { partGeometryReady, partMesh } from "./engine";
import { allPlanes, boundsOf, inFrame, resolvePartModel, type ResolvedPartModel } from "./resolve";
import { isSolidProgramModel } from "./schema-3";
import { definitionTypes } from "./types-table";

/**
 * Where a connector can't take a run, as warnings (a part that breaks them
 * still saves): below the part's base, off its body, inside one of its solid
 * pieces, or on its outline facing into it (a run would go through the body).
 *
 * Cylinders use their circular cross section. Other solid pieces use
 * bounding boxes. Cuts are not subtracted. So an opening at the
 * bottom of a hollow curb, or at the cabinet's bottom face looking down into
 * the curb, passes; a connector strictly inside a piece's box (even inside a
 * hollow piece's open middle) is flagged.
 */

const MM_PER_IN = 25.4;
const SLACK_MM = 1;
const inch = (mm: number) => Math.round((mm / MM_PER_IN) * 100) / 100;

export interface PlacementBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
  /** A right cylinder inscribed in this box, along the specified axis. */
  readonly cylinderAxis?: "x" | "y" | "z";
}

export interface PlacedConnectorFrame {
  readonly label: string;
  readonly position: readonly number[];
  readonly direction: readonly number[];
}

/** Positive distances point inside. Measure from the round wall and both caps. */
function cylinderDistances(p: readonly number[], b: PlacementBox, axis: "x" | "y" | "z") {
  const k = { x: 0, y: 1, z: 2 }[axis];
  const i = (k + 1) % 3;
  const j = (k + 2) % 3;
  const offset = (a: number) => (p[a] ?? 0) - ((b.max[a] ?? 0) + (b.min[a] ?? 0)) / 2;
  const radius = ((b.max[i] ?? 0) - (b.min[i] ?? 0)) / 2;
  const u = offset(i);
  const v = offset(j);
  const wall = radius - Math.hypot(u, v);
  const cap = ((b.max[k] ?? 0) - (b.min[k] ?? 0)) / 2 - Math.abs(offset(k));
  return { wall, cap, i, j, k, u, v };
}

/** How deep a point lies inside a solid piece, or null when it isn't strictly inside. */
function depthInside(p: readonly number[], b: PlacementBox): number | null {
  if (b.cylinderAxis) {
    const { wall, cap } = cylinderDistances(p, b, b.cylinderAxis);
    return Math.min(wall, cap) > SLACK_MM ? Math.min(wall, cap) : null;
  }
  let depth = Infinity;
  for (let i = 0; i < 3; i++) {
    const v = p[i] ?? 0;
    const d = Math.min(v - (b.min[i] ?? 0), (b.max[i] ?? 0) - v);
    if (d <= SLACK_MM) return null;
    depth = Math.min(depth, d);
  }
  return depth;
}

/**
 * Warnings for one size. `box` is the part's overall box; `pieces` its solid
 * pieces (leave out to check against the overall box only).
 */
export function connectorPlacementWarnings(size: string, box: PlacementBox, connectors: readonly PlacedConnectorFrame[], pieces: readonly PlacementBox[] = []): string[] {
  const out: string[] = [];
  if (![...box.min, ...box.max].every(Number.isFinite)) return out;
  for (const c of connectors) {
    const [x = 0, y = 0, z = 0] = c.position;
    const baseZ = box.min[2] ?? 0;
    if (z < baseZ - SLACK_MM) {
      out.push(`${size}: ${c.label} is ${inch(baseZ - z)} in below the part's base; connectors sit on the part.`);
      continue;
    }
    const within = [x, y, z].every((v, i) => v >= (box.min[i] ?? 0) - SLACK_MM && v <= (box.max[i] ?? 0) + SLACK_MM);
    if (!within) {
      const off = Math.hypot(...[x, y, z].map((v, i) => Math.max((box.min[i] ?? 0) - v, 0, v - (box.max[i] ?? 0))));
      out.push(`${size}: ${c.label} is ${inch(off)} in off the part's body; connectors sit on a face of the part.`);
      continue;
    }
    const buried = pieces.map((piece) => depthInside(c.position, piece)).filter((d): d is number => d !== null);
    if (buried.length > 0) {
      out.push(`${size}: ${c.label} is inside the part's body (${inch(Math.max(...buried))} in from the nearest face), so a run would start inside it; put it on a face, pointing out.`);
      continue;
    }
    // For a single cylinder the corners of its box are empty. The wall
    // normal rotates with the point, including at non-cardinal angles.
    const only = pieces.length === 1 ? pieces[0] : undefined;
    if (only?.cylinderAxis) {
      const { wall, cap, i, j, k, u, v } = cylinderDistances(c.position, only, only.cylinderAxis);
      if (wall < -SLACK_MM) {
        out.push(`${size}: ${c.label} is ${inch(-wall)} in off the part's body; connectors sit on a face of the part.`);
        continue;
      }
      const towardWall = u * (c.direction[i] ?? 0) + v * (c.direction[j] ?? 0);
      const towardCap = ((c.position[k] ?? 0) - ((only.min[k] ?? 0) + (only.max[k] ?? 0)) / 2) * (c.direction[k] ?? 0);
      if ((wall > SLACK_MM || towardWall < 0) && (cap > SLACK_MM || towardCap < 0)) {
        out.push(`${size}: ${c.label} faces into the part. Turn it outward to keep the run clear of the body.`);
      }
      continue;
    }
    // How far the connector looks into the part along its own direction, against the part's depth that way.
    let reach = Infinity;
    let depth = 0;
    [x, y, z].forEach((v, i) => {
      const d = c.direction[i] ?? 0;
      const lo = box.min[i] ?? 0;
      const hi = box.max[i] ?? 0;
      if (Math.abs(d) < 1e-6) return;
      reach = Math.min(reach, d > 0 ? (hi - v) / d : (lo - v) / d);
      depth += Math.abs(d) * (hi - lo);
    });
    if (reach > depth / 2) out.push(`${size}: ${c.label} faces into the part (${inch(reach)} in of body ahead of it), so a run would go through it; put it on a face, pointing out.`);
  }
  return out;
}

// A taper, recess or bend can have an outward-facing surface well inside
// its bounding box. Verify a reported collision against the solved solid
// before asking the user to move a connector off that surface.
function onExteriorFace(mesh: ReturnType<typeof partMesh>, c: PlacedConnectorFrame): boolean {
  return (meshFacing(mesh, c)?.facing ?? 0) > 1e-4;
}

/** The same for a solved solid's own faces. */
function meshFacing(mesh: ReturnType<typeof partMesh>, c: PlacedConnectorFrame): FaceFacing | null {
  let best: FaceFacing | null = null;
  const { positions: v, indices } = mesh;
  const [x = 0, y = 0, z = 0] = c.position;
  const [dx = 0, dy = 0, dz = 0] = c.direction;
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t], ib = indices[t + 1], ic = indices[t + 2];
    if (ia === undefined || ib === undefined || ic === undefined) continue;
    const a = ia * 3, b = ib * 3, k = ic * 3;
    // A corner the mesh hasn't got is NaN, which no test below takes for a face.
    const ax = v[a] ?? NaN, ay = v[a + 1] ?? NaN, az = v[a + 2] ?? NaN;
    const ux = (v[b] ?? NaN) - ax, uy = (v[b + 1] ?? NaN) - ay, uz = (v[b + 2] ?? NaN) - az;
    const vx = (v[k] ?? NaN) - ax, vy = (v[k + 1] ?? NaN) - ay, vz = (v[k + 2] ?? NaN) - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area2 = nx * nx + ny * ny + nz * nz;
    const facing = nx * dx + ny * dy + nz * dz;
    if (!(area2 > 0)) continue;
    const px = x - ax, py = y - ay, pz = z - az;
    const distance = nx * px + ny * py + nz * pz;
    if (distance * distance > SLACK_MM * SLACK_MM * area2) continue;
    // Barycentric coordinates of the perpendicular projection onto the face.
    const pu = px * ux + py * uy + pz * uz, pv = px * vx + py * vy + pz * vz;
    const uv = ux * vx + uy * vy + uz * vz;
    const s = (pu * (vx * vx + vy * vy + vz * vz) - pv * uv) / area2;
    const r = (pv * (ux * ux + uy * uy + uz * uz) - pu * uv) / area2;
    if (s >= -1e-6 && r >= -1e-6 && s + r <= 1.000001) {
      const n = Math.sqrt(area2);
      best = better(best, { facing: facing / n, normal: [nx / n, ny / n, nz / n] });
    }
  }
  return best;
}

// A complete turn sweeps each radial end edge into a flat cap. At its
// centre the sketch gives a more stable normal than the triangles meeting
// there. Elsewhere return undefined and defer to the mesh.
function turnedCapFacing(op: RevolveOp, c: PlacedConnectorFrame): boolean | undefined {
  const loop = op.loops[0];
  if (!loop || op.loops.length !== 1 || op.endDeg - op.startDeg !== 360) return;
  const [u, v] = op.axisPoint, [du, dv] = op.axisDirection;
  const { uAxis, vAxis } = op.frame;
  const facing = c.direction.reduce((sum, x, i) => sum + x * (du * (uAxis[i] ?? 0) + dv * (vAxis[i] ?? 0)), 0);
  const tol = 1e-6;
  // BIMScript stores sketch coordinates to a micron. Allow that rounding
  // only on the edge's axial projection, never on the hole or centre.
  const grid = 0.001;
  const rounded = loop.every(point => point.every(x => Math.abs(x - Math.round(x / grid) * grid) <= tol));
  const edgeTolMm = tol + (rounded ? grid * (Math.abs(du) + Math.abs(dv)) : 0);
  const profile = loop.map(([a, b]) => ({
    along: (a - u) * du + (b - v) * dv,
    radius: (b - v) * du - (a - u) * dv,
  }));
  if (profile.some(p => p.radius < -tol) && profile.some(p => p.radius > tol)) return;
  const lo = profile.reduce((min, p) => Math.min(min, p.along), Infinity);
  const hi = profile.reduce((max, p) => Math.max(max, p.along), -Infinity);
  if (hi - lo <= 2 * edgeTolMm) return;
  for (const [i, { along, radius }] of profile.entries()) {
    const point = loop[i];
    if (!point || Math.abs(radius) > tol) continue;
    const normal = hi - along <= edgeTolMm ? 1 : along - lo <= edgeTolMm ? -1 : 0;
    if (!normal) continue;
    const neighbours = [profile[(i + 1) % loop.length], profile[(i + loop.length - 1) % loop.length]];
    const edge = neighbours.find(p => p && Math.abs(p.along - along) <= edgeTolMm && Math.abs(p.radius) > tol);
    if (!edge) continue;
    const centre = inFrame(op.frame, ...point, 0);
    if (Math.hypot(...centre.map((x, k) => x - (c.position[k] ?? NaN))) < tol) {
      // Even allowing for a rounded edge, tangency cannot prove outward travel.
      return normal * facing >= 1e-4 + Math.abs((edge.along - along) / edge.radius);
    }
  }
  return undefined;
}

function exposedCapFacing(solid: ResolvedPartModel, c: PlacedConnectorFrame): boolean | undefined {
  if (solid.issues.length || solid.bodies || solid.program.steps.some(s => s.operation !== "join")) return;
  // Another join at the same point could cover the cap.
  const touching = solid.featureBounds.filter(b =>
    c.position.every((x, i) => x >= (b.min[i] ?? NaN) - SLACK_MM && x <= (b.max[i] ?? NaN) + SLACK_MM));
  if (touching.length !== 1) return;
  const step = solid.program.steps.find(s => s.id === touching[0]?.id);
  return step?.op.kind === "revolve" && !step.transform ? turnedCapFacing(step.op, c) : undefined;
}

type Vec = readonly [number, number, number];
/** How squarely a direction leaves the face a connector stands on (1 straight out, 0 along it, -1 straight in), and that face's outward normal. */
interface FaceFacing {
  readonly facing: number;
  readonly normal: Vec;
}
const better = (best: FaceFacing | null, next: FaceFacing) => (!best || next.facing > best.facing ? next : best);

/** The box or cylinder face a point lies on that its direction leaves best; on an edge or a seam that is one of several. Null on none. */
function piecesFacing(c: PlacedConnectorFrame, pieces: readonly PlacementBox[]): FaceFacing | null {
  const [p, d] = [c.position, c.direction];
  let best: FaceFacing | null = null;
  const take = (normal: Vec) => { best = better(best, { facing: normal.reduce((sum, n, i) => sum + n * (d[i] ?? 0), 0), normal }); };
  const along = (axis: number, sign: number): Vec => [axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0];
  for (const b of pieces) {
    if (distanceTo(p, b) > SLACK_MM) continue;
    if (b.cylinderAxis) {
      const { wall, cap, i, k, u, v } = cylinderDistances(p, b, b.cylinderAxis);
      const r = Math.hypot(u, v);
      if (Math.abs(wall) <= SLACK_MM && r > 0) {
        const [nu, nv] = [u / r, v / r];
        take(i === 1 ? [0, nu, nv] : i === 2 ? [nv, 0, nu] : [nu, nv, 0]);
      }
      if (Math.abs(cap) <= SLACK_MM) take(along(k, (p[k] ?? 0) > ((b.min[k] ?? 0) + (b.max[k] ?? 0)) / 2 ? 1 : -1));
      continue;
    }
    for (let i = 0; i < 3; i++) {
      if (Math.abs((p[i] ?? 0) - (b.min[i] ?? 0)) <= SLACK_MM) take(along(i, -1));
      if (Math.abs((b.max[i] ?? 0) - (p[i] ?? 0)) <= SLACK_MM) take(along(i, 1));
    }
  }
  return best;
}

/** How far a point is from a solid piece; 0 on it or inside it. */
function distanceTo(p: readonly number[], b: PlacementBox): number {
  if (b.cylinderAxis) {
    const { wall, cap } = cylinderDistances(p, b, b.cylinderAxis);
    return Math.hypot(Math.max(0, -wall), Math.max(0, -cap));
  }
  return Math.hypot(...[0, 1, 2].map((i) => Math.max((b.min[i] ?? 0) - (p[i] ?? 0), 0, (p[i] ?? 0) - (b.max[i] ?? 0))));
}

/** From an opening's centre to its farthest edge; null when it has no size. */
function openingReach(c: ResolvedConnector): number | null {
  const reach = c.shape === "round" ? (c.diameter ?? 0) / 2 : Math.hypot(c.width ?? 0, c.height ?? 0) / 2;
  return reach > 0 ? reach : null;
}

type PartValues = Readonly<Record<string, ParamValue>>;

/** One size's solid pieces and overall box, as its connectors are checked against them. */
function solidPieces(definition: PartTypeDefinition, values: PartValues) {
  const model = definition.model;
  // Reuse one solve for the conservative boxes and the cap profiles. Recover
  // the axis only when the sketch unambiguously describes a single disk.
  let axis: PlacementBox["cylinderAxis"];
  if (model && !isSolidProgramModel(model) && model.features.length === 1) {
    const feature = model.features[0];
    if (feature?.kind === "extrude") {
      const sketch = model.sketches.find(s => s.id === feature.sketch);
      if (sketch?.entities.length === 1 && sketch.entities[0]?.kind === "circle") {
        axis = allPlanes(model).find(p => p.id === sketch.plane)?.axis;
      }
    }
  }
  const resolved = model && resolvePartModel(model, d => resolveDim(definition, values, d));
  const prims = resolved ? [] : resolveGeometry(definition, values);
  const pieces = resolved
    ? resolved.featureBounds.map(b => ({ ...b, cylinderAxis: axis }))
    : prims.map(p => ({ ...localBounds([p]), cylinderAxis: p.kind === "cylinder" ? p.axis : axis }));
  const box = resolved?.featureBounds.length
    ? boundsOf(resolved.featureBounds.flatMap(b => [b.min, b.max]))
    : localBounds(prims);
  // Imported geometry that isn't loaded: nobody can say where the body is.
  const known = !resolved?.unloaded?.length;
  return { resolved, pieces, box, known };
}

/**
 * A run leaves a face at 15 degrees or more. Flatter than that it lies against the body, so it is a problem unless the
 * face ends first: once the run is one and a half openings out, all of it is clear of the body (a pipe across a small head).
 */
const MIN_FACING = Math.sin((15 * Math.PI) / 180);
const CLEAR_WITHIN = 3;

/** The connectors a pipe or air run leaves; a wired point has no opening to face. */
const OPENING_DOMAINS: ReadonlySet<string> = new Set([AIR_RUN_DOMAIN, "pipe"]);

/** Why a run can't leave this connector the way it points, or null when it can or its face isn't known. */
function directionProblem(c: ResolvedConnector, pieces: readonly PlacementBox[], mesh: ReturnType<typeof partMesh> | null): string | null {
  const reach = openingReach(c);
  const length = Math.hypot(...c.direction);
  if (reach === null || !(length > 0) || !OPENING_DOMAINS.has(c.domain)) return null;
  const [dx = 0, dy = 0, dz = 0] = c.direction.map((d) => d / length);
  const unit = { ...c, direction: [dx, dy, dz] as const };
  const face = mesh ? meshFacing(mesh, unit) : piecesFacing(unit, pieces);
  if (!face || face.facing >= MIN_FACING - 1e-12) return null;
  const [x = 0, y = 0, z = 0] = c.position;
  const out = CLEAR_WITHIN * reach;
  const ahead = [x + dx * out, y + dy * out, z + dz * out];
  // A short tangent may clear a narrow face immediately. A run aimed into
  // the face still crosses the body even if the far sample is clear again.
  const inward = face.facing <= -MIN_FACING + 1e-12;
  if (!inward && pieces.every((b) => distanceTo(ahead, b) >= reach)) return null;
  const degrees = Math.round((Math.asin(Math.min(1, Math.abs(face.facing))) * 180) / Math.PI);
  const normal = face.normal.map((n) => Math.round(n * 1000) / 1000 + 0).join(", ");
  return inward
    ? `faces into the part, so a run would go through it; point it outward: direction (${normal})`
    : `points along its face (${degrees} degrees off it), so a run would follow the wall; point it outward: direction (${normal})`;
}

/** One size's faces to check directions against: its solved solid where it has one, else its boxes and cylinders. Null when neither says where they are. */
function facesOf(definition: PartTypeDefinition, values: PartValues, solid: ReturnType<typeof solidPieces>): { readonly mesh: ReturnType<typeof partMesh> | null } | null {
  if (!solid.known) return null;
  if (!solid.resolved || solid.pieces.every((b) => b.cylinderAxis)) return { mesh: null };
  if (!partGeometryReady()) return null;
  try {
    return { mesh: partMesh(definition, values) };
  } catch {
    // A draft that can't be built has no faces to read yet.
    return null;
  }
}

/** The catalogue size's connector problems: the shared placement warnings, then directions that run along the body. */
function sizeWarnings(definition: PartTypeDefinition): string[] {
  if (!definition.connectors.length) return [];
  const solid = solidPieces(definition, {});
  const { resolved, pieces, box } = solid;
  const turned = resolved?.program.steps.some(s => s.op.kind === "revolve");
  let mesh: ReturnType<typeof partMesh> | null | undefined;
  let faces: ReturnType<typeof facesOf> | undefined;
  return resolveConnectors(definition, {}).flatMap(c => {
    const warnings = connectorPlacementWarnings(definition.typeName, box, [c], pieces);
    if (!warnings.length) {
      if (faces === undefined) faces = facesOf(definition, {}, solid);
      const wrong = faces && directionProblem(c, pieces, faces.mesh);
      return wrong ? [`${definition.typeName}: ${c.label} ${wrong}.`] : [];
    }
    if (!resolved || resolved.unloaded?.length) return warnings;
    const outward = turned ? exposedCapFacing(resolved, c) : undefined;
    if (outward !== undefined) return outward ? [] : warnings;
    if (!partGeometryReady()) return warnings;
    if (mesh === undefined) {
      try {
        mesh = partMesh(definition);
      } catch {
        // Missing imported geometry or a draft that cannot build. Keep the conservative check.
        mesh = null;
      }
    }
    return mesh && onExteriorFace(mesh, c) ? [] : warnings;
  });
}

/**
 * How far a connector stands outside the part altogether; 0 on or inside it, null when nobody can say. The open space
 * between a part's pieces counts as the part: a basin's supply is often set beside the shape drawn for it.
 */
function outsideBody(c: ResolvedConnector, { pieces, box, known }: ReturnType<typeof solidPieces>): number | null {
  const only = pieces.length === 1 ? pieces[0] : undefined;
  // A part with nothing drawn has no body to be outside of.
  if (!known || pieces.length === 0 || ![...box.min, ...box.max].every(Number.isFinite)) return null;
  return distanceTo(c.position, only ?? box);
}

/** Connector placement warnings for every size of a part definition, checked against each size's solid pieces. */
export function partConnectorWarnings(def: PartTypeDefinition): string[] {
  return definitionTypes(def).flatMap(({ definition }) => sizeWarnings(definition));
}

export interface PlacedConnectorProblem {
  readonly connectorId: string;
  readonly label: string;
  /** What is wrong and how to put it right, without the part's name. */
  readonly message: string;
}

// Bound the history of sizes retained while an editor keeps changing a live type.
const MAX_CACHED_PLACEMENTS_PER_TYPE = 128;
const placedProblems = new WeakMap<PartTypeDefinition, Map<string, readonly PlacedConnectorProblem[]>>();

/**
 * A placed part's pipe and air connectors a run can't leave properly: outside the part altogether, facing into it, or
 * pointing along its face. Its own values resize the body and move the connectors, so a type that is right at its
 * catalogue size can be wrong here. In the part's own frame, so turning or mounting it changes nothing. Kept per type and values.
 */
export function placedConnectorProblems(def: PartTypeDefinition, values: PartValues = {}, units: UnitSystem = "imperial"): readonly PlacedConnectorProblem[] {
  let byValues = placedProblems.get(def);
  if (!byValues) placedProblems.set(def, byValues = new Map<string, readonly PlacedConnectorProblem[]>());
  // The solver may load after the first look, and a solid's faces are only known then.
  const key = `${units}:${def.model && partGeometryReady() ? "solved" : ""}${JSON.stringify(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)))}`;
  let found = byValues.get(key);
  if (!found) {
    const connectors = resolveConnectors(def, values).filter((c) => OPENING_DOMAINS.has(c.domain));
    const solid = connectors.length ? solidPieces(def, values) : null;
    const faces = solid && facesOf(def, values, solid);
    found = !solid ? [] : connectors.flatMap((c) => {
      const off = outsideBody(c, solid) ?? 0;
      const message = off > SLACK_MM
        ? `is ${units === "metric" ? lengthText(off, units) : inch(off) + " in"} outside the part's own body; put it on a face, or draw the stub it stands on`
        : faces && directionProblem(c, solid.pieces, faces.mesh);
      return message ? [{ connectorId: c.id, label: c.label, message }] : [];
    });
    if (byValues.size >= MAX_CACHED_PLACEMENTS_PER_TYPE) {
      const oldest = byValues.keys().next();
      if (!oldest.done) byValues.delete(oldest.value);
    }
    byValues.set(key, found);
  }
  return found;
}

/**
 * Why a run can't join this connector of a placed part, or null when it can: it stands so far outside the part that
 * nothing of its opening can touch it, so the run would end in the air.
 */
export function connectorOffBodyReason(def: PartTypeDefinition, values: PartValues, connectorId: string, units: UnitSystem): string | null {
  const c = resolveConnectors(def, values, connectorId)[0];
  const reach = c && openingReach(c);
  const off = c && reach ? outsideBody(c, solidPieces(def, values)) : null;
  if (!c || !reach || off === null || off <= reach + SLACK_MM) return null;
  return `is ${lengthText(off, units)} off the part's own body, so a run joined there would end in the air. In ${def.typeName}, move ${c.label} onto a face, pointing out, or draw the stub it stands on, then route again`;
}

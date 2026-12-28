import { indexedRun } from "./indexed-path";
import { geometryAt, correspondingSectionProfiles, interpolateSectionProfile, tessellateSectionedSolid, type ImportIndexedMesh, type ImportPoint, type SectionedStation, type Vec2 } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import { coversStation, curveFrameAtDistance, evaluateCurveAtDistance, getEvaluatedCurve, lengthValue, resolveLinearStation, type AlignmentCurveCache } from "./alignment-reader";
import { apply, compose, rotate, type Frame } from "./frame";

/**
 * IFC 4.3 alignment-swept & sectioned solid importer:
 *   - `IfcSectionedSolidHorizontal`
 *   - `IfcFixedReferenceSweptAreaSolid`
 *   - `IfcDirectrixDerivedReferenceSweptAreaSolid`
 *
 * Isolated in its own module so upstream `geometry.ts` only needs a 3-case
 * switch dispatch, keeping upstream rebases clean while unlocking 100% of
 * curved/haunched viaduct decks in the bridge corpus.
 */

export interface ReadProfile2d {
  readonly points: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  readonly outerBound?: true;
  readonly unread?: string;
}

export interface SectionedSolidReaderHost {
  readonly file: StepFile;
  readonly scale: number;
  readonly curveCache: AlignmentCurveCache;
  entity(t: StepToken | undefined): ReadEntity | null;
  num(t: StepToken | undefined): number | null;
  direction(t: StepToken | undefined, fallback: ImportPoint): ImportPoint;
  axis2(t: StepToken | undefined): Frame;
  sectionArc(a: ImportPoint, mid: ImportPoint, b: ImportPoint): ImportPoint[] | null;
  profile(t: StepToken | undefined): ReadProfile2d | null;
}

const cross3 = (a: ImportPoint, b: ImportPoint): ImportPoint => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const norm3 = (a: ImportPoint): ImportPoint => {
  const l = Math.hypot(a.x, a.y, a.z);
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};

function pair2d(host: SectionedSolidReaderHost, t: StepToken | undefined, type: "IFCDIRECTION" | "IFCCARTESIANPOINT"): Vec2 | null {
  const e = host.entity(t);
  const items = e?.type === type && e.args[0]?.kind === "list" ? e.args[0].items : null;
  if (items?.length !== 2) return null;
  const x = host.num(items[0]), y = host.num(items[1]);
  if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (type === "IFCCARTESIANPOINT") return { x, y };
  const length = Math.hypot(x, y);
  return length > 0 && Number.isFinite(length) ? { x: x / length, y: y / length } : null;
}

/** Require a continuous, closed section boundary. Dropping one malformed
 * index or hole would change both the skin and the concrete takeoff. */
function sectionLoop(host: SectionedSolidReaderHost, ref: StepToken | undefined): Vec2[] | null {
  const curve = host.entity(ref);
  if (!curve) return null;
  const points: Vec2[] = [];
  if (curve.type === "IFCPOLYLINE" && curve.args[0]?.kind === "list") {
    for (const token of curve.args[0].items) {
      const p = pair2d(host, token, "IFCCARTESIANPOINT");
      if (!p) return null;
      points.push({ x: p.x * host.scale, y: p.y * host.scale });
    }
  } else if (curve.type === "IFCINDEXEDPOLYCURVE") {
    const list = host.entity(curve.args[0]);
    if (list?.type !== "IFCCARTESIANPOINTLIST2D" || list.args[0]?.kind !== "list") return null;
    const raw: ImportPoint[] = [];
    for (const item of list.args[0].items) {
      if (item.kind !== "list" || item.items.length !== 2) return null;
      const x = host.num(item.items[0]), y = host.num(item.items[1]);
      if (x === null || y === null) return null;
      raw.push({ x: x * host.scale, y: y * host.scale, z: 0 });
    }
    const segments = curve.args[1];
    if (segments?.kind === "null") {
      for (const pt of raw) points.push(pt);
    } else if (segments?.kind === "list") {
      let last: number | undefined;
      for (const seg of segments.items) {
        const run = indexedRun(seg, raw.length);
        if (!run || run[0] === undefined) return null;
        if (last !== undefined && last !== run[0]) {
          // Some RC3 rail exports duplicate the shared endpoint. Never bridge a gap.
          const prev = geometryAt(raw, last - 1), next = geometryAt(raw, run[0] - 1);
          if (!host.file.schemas.includes("IFC4X3_RC3") || prev.x !== next.x || prev.y !== next.y) return null;
        }
        last = run[run.length - 1];
        const pts = run.map(i => geometryAt(raw, i - 1));
        const part = seg.kind === "typed" && seg.type === "IFCARCINDEX" ? host.sectionArc(geometryAt(pts, 0), geometryAt(pts, 1), geometryAt(pts, 2)) : pts;
        if (!part) return null;
        for (let i = points.length ? 1 : 0; i < part.length; i++) points.push(geometryAt(part, i));
      }
    }
  }
  if (points.length < 4) return null;
  const last = points.pop(), first = points[0];
  return first && last && last.x === first.x && last.y === first.y ? points : null;
}

/** Resolves a 2D profile including `IfcDerivedProfileDef` and `IfcIndexedPolyCurve` (with arcs). */
function resolveProfile2d(host: SectionedSolidReaderHost, t: StepToken | undefined, depth = 0): ReadProfile2d | null {
  if (depth > 6) return null;
  const e = host.entity(t);
  if (!e) return null;
  if (e.type === "IFCDERIVEDPROFILEDEF") {
    const parent = resolveProfile2d(host, e.args[2], depth + 1);
    if (!parent) return null;
    const op = host.entity(e.args[3]);
    if (!op || (op.type !== "IFCCARTESIANTRANSFORMATIONOPERATOR2D" &&
        op.type !== "IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM")) return null;
    const origin = pair2d(host, op.args[2], "IFCCARTESIANPOINT");
    const a1 = pair2d(host, op.args[0], "IFCDIRECTION");
    const a2 = pair2d(host, op.args[1], "IFCDIRECTION");
    if (!origin || (!a1 && op.args[0]?.kind !== "null") || (!a2 && op.args[1]?.kind !== "null")) return null;
    // IFC 4.3 IfcBaseAxis(2): Axis2 selects handedness when Axis1 is
    // present. Alone it determines both axes. Neither case introduces shear.
    const ax = a1 ?? (a2 ? { x: a2.y, y: -a2.x } : { x: 1, y: 0 });
    const ay = a2 && ax.x * a2.y - ax.y * a2.x < 0 ? { x: ax.y, y: -ax.x } : { x: -ax.y, y: ax.x };
    const ox = origin.x * host.scale, oy = origin.y * host.scale;
    const sx = op.args[3]?.kind === "null" ? 1 : host.num(op.args[3]);
    const sy = op.type === "IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM" && op.args[4]?.kind !== "null"
      ? host.num(op.args[4]) : sx;
    if (sx === null || sy === null || sx <= 0 || sy <= 0 || !Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    const xform = (pt: Vec2): Vec2 => ({
      x: ox + ax.x * pt.x * sx + ay.x * pt.y * sy,
      y: oy + ax.y * pt.x * sx + ay.y * pt.y * sy,
    });
    return {
      points: parent.points.map(xform),
      ...(parent.holes ? { holes: parent.holes.map((h) => h.map(xform)) } : {}),
    };
  }
  if (e.type !== "IFCARBITRARYCLOSEDPROFILEDEF" && e.type !== "IFCARBITRARYPROFILEDEFWITHVOIDS") {
    const profile = host.profile(t);
    // A conservative box is useful for positioning but cannot close a skin.
    return profile?.outerBound || profile?.unread ? null : profile;
  }
  const points = sectionLoop(host, e.args[2]);
  if (!points) return null;
  if (e.type !== "IFCARBITRARYPROFILEDEFWITHVOIDS") return { points };
  const holes: Vec2[][] = [];
  if (e.args[3]?.kind !== "list" || !e.args[3].items.length) return null;
  for (const ref of e.args[3].items) {
    const hole = sectionLoop(host, ref);
    if (!hole) return null;
    holes.push(hole);
  }
  return { points, holes };
}

function frameToStation(worldFrame: Frame, profile: ReadProfile2d): SectionedStation {
  // IFC profile (u, v) sits in the cross-section plane:
  // For IfcAxis2PlacementLinear on IfcSectionedSolidHorizontal, local X is along curve tangent,
  // local Y is lateral (profile U), local Z is vertical (profile V);
  // wait: in IFC 4.3 IfcSectionedSolidHorizontal, CrossSectionPositions places profile X along Y_curve
  // (lateral) and profile Y along Z_curve (vertical) when Axis/RefDirection are omitted!
  return {
    frame: {
      origin: worldFrame.o,
      uAxis: worldFrame.y,
      vAxis: worldFrame.z,
      normal: worldFrame.x,
    },
    outer: profile.points,
    ...(profile.holes && profile.holes.length > 0 ? { holes: profile.holes } : {}),
  };
}

function appendMeshPoints(mesh: ImportIndexedMesh, outPoints: ImportPoint[]): void {
  const p = mesh.positionsMm;
  // tessellateSectionedSolid only returns non-empty, finite meshes.
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const x = geometryAt(p, i);
    const y = geometryAt(p, i + 1);
    const z = geometryAt(p, i + 2);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (Number.isFinite(minX)) {
    outPoints.push({ x: minX, y: minY, z: minZ }, { x: maxX, y: maxY, z: maxZ });
  }
}

/**
 * Reads `IfcSectionedSolidHorizontal(Directrix, CrossSections, CrossSectionPositions)`
 * into an exact world-mm `ImportIndexedMesh`.
 */
export function readSectionedSolidHorizontal(
  host: SectionedSolidReaderHost,
  entity: ReadEntity,
  worldFrame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const sectionsTok = entity.args[1];
  const positionsTok = entity.args[2];
  if (sectionsTok?.kind !== "list" || positionsTok?.kind !== "list") return null;
  const count = sectionsTok.items.length;
  if (count < 2 || count !== positionsTok.items.length) return null;

  const directrix = getEvaluatedCurve(host.file, entity.args[0], host.scale, host.curveCache);
  if (!directrix) return null;
  const parsed: Array<{ readonly distMm: number | null; readonly offset: ImportPoint; readonly frame: Frame; readonly profile: ReadProfile2d }> = [];

  for (let i = 0; i < count; i++) {
    const prof = resolveProfile2d(host, sectionsTok.items[i]);
    if (!prof || prof.points.length < 3) return null;
    const posTok = positionsTok.items[i];
    const posEnt = host.entity(posTok);
    let localFrame: Frame | null = null;
    let distMm: number | null = null;
    let offset = { x: 0, y: 0, z: 0 };
    if (posEnt?.type === "IFCAXIS2PLACEMENTLINEAR" || posEnt?.type === "IFCPOINTBYDISTANCEEXPRESSION") {
      const station = resolveLinearStation(host.file, posEnt, host.scale, host.curveCache);
      if (!station || station.curve !== directrix) return null;
      ({ distMm, offset, frame: localFrame } = station);
    } else if (posEnt?.type === "IFCAXIS2PLACEMENT3D") {
      localFrame = host.axis2(posTok);
    } else {
      // Early IFC 4.3 drafts used distance expressions or bare station lengths.
      if (posEnt && posEnt.type !== "IFCDISTANCEEXPRESSION") return null;
      const d = lengthValue(posEnt ? posEnt.args[0] : posTok);
      if (d === null || !Number.isFinite(d * host.scale)) return null;
      distMm = d * host.scale;
      if (posEnt) {
        const axisOffset = (t: StepToken | undefined) => !t || t.kind === "null" ? 0 : lengthValue(t);
        const lat = axisOffset(posEnt.args[1]), vert = axisOffset(posEnt.args[2]), along = axisOffset(posEnt.args[3]);
        if (lat === null || vert === null || along === null) return null;
        offset = { x: along * host.scale, y: lat * host.scale, z: vert * host.scale };
      }
      localFrame = curveFrameAtDistance(directrix, distMm, offset);
    }
    if (!localFrame) return null;
    parsed.push({ distMm, offset, frame: compose(worldFrame, localFrame), profile: prof });
  }

  const profiles = correspondingSectionProfiles(parsed.map(p => ({ outer: p.profile.points, holes: p.profile.holes })));
  if (!profiles) return null;
  // Build stations, subdividing curved directrix spans between consecutive CrossSectionPositions.
  const stations: SectionedStation[] = [];
  for (let i = 0; i < parsed.length - 1; i++) {
    const a = geometryAt(parsed, i);
    const b = geometryAt(parsed, i + 1);
    if (a.distMm !== null && b.distMm !== null && a.distMm >= b.distMm) return null;
    if (i === 0) stations.push(frameToStation(a.frame, a.profile));

    if (a.distMm !== null && b.distMm !== null && Math.abs(b.distMm - a.distMm) > 2500) {
      const span = b.distMm - a.distMm;
      const steps = Math.min(24, Math.max(2, Math.ceil(Math.abs(span) / 5000)));
      for (let k = 1; k < steps; k++) {
        const f = k / steps;
        const d = a.distMm + span * f;
        const mid = curveFrameAtDistance(directrix, d, {
          x: a.offset.x + (b.offset.x - a.offset.x) * f,
          y: a.offset.y + (b.offset.y - a.offset.y) * f,
          z: a.offset.z + (b.offset.z - a.offset.z) * f,
        });
        if (!mid) return null;
        const midWorld = compose(worldFrame, mid);
        const profile = interpolateSectionProfile(geometryAt(profiles, i), geometryAt(profiles, i + 1), f);
        if (!profile) return null;
        stations.push(frameToStation(midWorld, { points: profile.outer, holes: profile.holes }));
      }
    }

    stations.push(frameToStation(b.frame, b.profile));
  }

  const tess = tessellateSectionedSolid(stations, { capEnds: true });
  if (!tess) return null;
  const mesh: ImportIndexedMesh = { positionsMm: tess.positionsMm, indices: tess.indices, closed: true };
  appendMeshPoints(mesh, outPoints);
  return mesh;
}

/**
 * Reads `IfcFixedReferenceSweptAreaSolid` and `IfcDirectrixDerivedReferenceSweptAreaSolid`:
 * `(SweptArea, Position, Directrix, StartParam, EndParam, FixedReference)`.
 */
export function readDirectrixSweptAreaSolid(
  host: SectionedSolidReaderHost,
  entity: ReadEntity,
  worldFrame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const prof = resolveProfile2d(host, entity.args[0]);
  if (!prof || prof.points.length < 3) return null;

  const posFrame = compose(worldFrame, host.axis2(entity.args[1]));
  const directrix = getEvaluatedCurve(host.file, entity.args[2], host.scale, host.curveCache);
  if (!directrix || directrix.totalLengthMm <= 1e-6) return null;

  const parameter = (t: StepToken | undefined, fallback: number) => {
    if (t?.kind === "null") return fallback;
    const value = lengthValue(t);
    return value === null ? NaN : value * host.scale;
  };
  const s0 = parameter(entity.args[3], 0);
  const s1 = parameter(entity.args[4], directrix.totalLengthMm);
  if (!(s0 >= 0 && s1 > s0 + 1e-6 && s1 <= directrix.totalLengthMm + 1e-6)) return null;

  if (!coversStation(directrix, s0) || !coversStation(directrix, s1)) return null;
  const ref = host.entity(entity.args[5]);
  if (ref?.type !== "IFCDIRECTION" || ref.args[0]?.kind !== "list" || ref.args[0].items.length !== 3) return null;
  const [x, y, z] = ref.args[0].items.map(t => host.num(t));
  if (x == null || y == null || z == null || !Math.hypot(x, y, z)) return null;
  const refDir = rotate(posFrame, { x, y, z });

  const span = s1 - s0;
  const steps = Math.min(48, Math.max(2, Math.ceil(span / 2500)));
  const stations: SectionedStation[] = [];
  for (let i = 0; i <= steps; i++) {
    const d = s0 + (span * i) / steps;
    const sample = evaluateCurveAtDistance(directrix, d);
    const origin = apply(posFrame, sample.p);
    const normal = norm3(rotate(posFrame, sample.t));
    // IfcFixedReferenceSweptAreaSolid projects FixedReference onto the
    // normal plane to define profile X. Profile Y completes the right-handed frame.
    const vRaw = cross3(normal, refDir);
    if (!(Math.hypot(vRaw.x, vRaw.y, vRaw.z) > 1e-12 * Math.hypot(x, y, z))) return null;
    const vAxis = norm3(vRaw);
    const uAxis = cross3(vAxis, normal);
    stations.push({
      frame: { origin, uAxis, vAxis, normal },
      outer: prof.points,
      ...(prof.holes && prof.holes.length > 0 ? { holes: prof.holes } : {}),
    });
  }

  const tess = tessellateSectionedSolid(stations, { capEnds: true });
  if (!tess) return null;
  const mesh: ImportIndexedMesh = { positionsMm: tess.positionsMm, indices: tess.indices, closed: true };
  appendMeshPoints(mesh, outPoints);
  return mesh;
}

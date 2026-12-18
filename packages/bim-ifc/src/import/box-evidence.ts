import type { ImportPoint, ImportProduct } from "@permitzip/bim-kernel";
import type { ReadEntity, StepToken } from "../read";
import { apply, numberList, type Frame, type GeometryReader } from "./geometry";

// Bound the additional evidence retained per source product, including subdivided sides.
const MAX_BOX_FACES = 4096;
// The fewest faces a closed solid of straight sides has (a three-sided prism), and the most corners one face may
// have (a prism's top or bottom face is its whole outline: a part's outline has at most 64).
const MIN_FACES = 5;
const MAX_FACE_CORNERS = 64;

const list = (t: StepToken | undefined): readonly StepToken[] => t?.kind === "list" ? t.items : [];
const single = (items: readonly StepToken[]): StepToken | undefined => items.length === 1 ? items[0] : undefined;

/** A single body in an unambiguous map frame. The normal shape reader applies the target transform. */
function mapItem(geo: GeometryReader, ref: StepToken | undefined): StepToken | undefined {
  const map = geo.entity(ref);
  if (map?.type !== "IFCREPRESENTATIONMAP" || !geo.readsAxisPlacement(map.args[0], 3) || !geo.isBody(map.args[1])) return;
  const { o, x, z } = geo.axis2(map.args[0]);
  if (o.x || o.y || o.z || x.x !== 1 || x.y || x.z || z.x || z.y || z.z !== 1) return;
  const rep = geo.entity(map.args[1]);
  return rep?.type === "IFCSHAPEREPRESENTATION" ? single(list(rep.args[3])) : undefined;
}

/** Only positive axis-aligned scales and translations. Other transforms need independent frame evidence. */
function simpleTarget(geo: GeometryReader, ref: StepToken | undefined): boolean {
  const target = geo.entity(ref);
  const uneven = target?.type === "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM";
  if (!target || (!uneven && target.type !== "IFCCARTESIANTRANSFORMATIONOPERATOR3D") || target.args.length !== (uneven ? 7 : 5)) return false;
  const [x, y, at, scale, z, scale2, scale3] = target.args;
  const valid = (v: StepToken | undefined) => v?.kind === "null" || (v?.kind === "number" && Number.isFinite(v.value) && v.value > 0);
  const point = geo.entity(at);
  return x?.kind === "null" && y?.kind === "null" && z?.kind === "null"
    && point?.type === "IFCCARTESIANPOINT" && numberList(point.args[0], 3)
    && valid(scale) && (!uneven || (valid(scale2) && valid(scale3)));
}

/**
 * Trace the complete body independently of the reader's best-effort bounds. A single extrusion
 * reuses the transformed outline already read: "extrusion" for one of straight edges, "circle" for a
 * solid circle. Only small, direct meshes need additional data. The kernel checks the actual faces
 * and orientation against the box, prism or cylinder it would store.
 */
export function boxEvidence(geo: GeometryReader, frame: Frame, scale: number, shape: StepToken | undefined, maps: StepToken | undefined): ImportProduct["geometry"]["boxEvidence"] {
  const fromType = shape?.kind === "null";
  const body = fromType ? null : geo.bodyRepresentation(shape);
  const ref = fromType ? mapItem(geo, single(list(maps))) : single(list(body?.args[3]));
  const item = geo.entity(ref);
  if (!item) return;
  if (item.type === "IFCMAPPEDITEM") {
    if (fromType || !simpleTarget(geo, item.args[1])) return;
    return geo.exactProfile(mapItem(geo, item.args[0])) ?? undefined;
  }
  if (item.type === "IFCEXTRUDEDAREASOLID") return geo.exactProfile(ref) ?? undefined;
  if (fromType) return;
  const faces = item.type === "IFCTRIANGULATEDFACESET" || item.type === "IFCPOLYGONALFACESET"
    ? faceSet(geo, frame, scale, item) : shell(geo, frame, item);
  if (!faces) return;
  const precisionMm = bodyPrecisionMm(geo, body?.args[0], scale);
  return precisionMm === undefined ? { faces } : { faces, precisionMm };
}

/**
 * Only the Body's own 3D model context can establish its precision. A subcontext inherits
 * Precision from ParentContext. Unrelated representations can have different tolerances.
 */
function bodyPrecisionMm(geo: GeometryReader, ref: StepToken | undefined, scale: number): number | undefined {
  const context = geo.entity(ref);
  const model = context?.type === "IFCGEOMETRICREPRESENTATIONSUBCONTEXT" ? geo.entity(context.args[6]) : context;
  if (model?.type !== "IFCGEOMETRICREPRESENTATIONCONTEXT") return;
  const [, type, dimension, precision] = model.args;
  if (type?.kind !== "string" || type.value.toUpperCase() !== "MODEL" || dimension?.kind !== "number" || dimension.value !== 3) return;
  if (precision?.kind !== "number") return;
  const mm = precision.value * scale;
  return Number.isFinite(mm) && mm > 0 ? mm : undefined;
}

/** Read one simple oriented loop per face, with no inner boundaries or missing coordinates. */
function shell(geo: GeometryReader, frame: Frame, item: ReadEntity): ImportPoint[][] | undefined {
  const brep = item.type === "IFCFACETEDBREP";
  if (!brep && item.type !== "IFCFACEBASEDSURFACEMODEL" && item.type !== "IFCSHELLBASEDSURFACEMODEL") return;
  const set = geo.entity(brep ? item.args[0] : single(list(item.args[0])));
  if (set?.type !== (item.type === "IFCFACEBASEDSURFACEMODEL" ? "IFCCONNECTEDFACESET" : "IFCCLOSEDSHELL")) return;
  const refs = list(set.args[0]);
  if (refs.length < MIN_FACES || refs.length > MAX_BOX_FACES) return;
  const faces: ImportPoint[][] = [];
  for (const ref of refs) {
    const face = geo.entity(ref);
    if (face?.type !== "IFCFACE") return;
    const bound = geo.entity(single(list(face.args[0])));
    if (bound?.type !== "IFCFACEOUTERBOUND" && bound?.type !== "IFCFACEBOUND") return;
    const loop = geo.entity(bound.args[0]);
    const orientation = bound.args[1];
    if (loop?.type !== "IFCPOLYLOOP" || orientation?.kind !== "enum" || !["T", "F"].includes(orientation.value)) return;
    const points = list(loop.args[0]);
    if (points.length < 3 || points.length > MAX_FACE_CORNERS) return;
    const corners: ImportPoint[] = [];
    for (const p of points) {
      const point = geo.point(p);
      if (!point || !numberList(geo.entity(p)?.args[0], 3)) return;
      corners.push(apply(frame, point));
    }
    faces.push(orientation.value === "F" ? corners.reverse() : corners);
  }
  return faces;
}

function faceSet(geo: GeometryReader, frame: Frame, scale: number, item: ReadEntity): ImportPoint[][] | undefined {
  const triangles = item.type === "IFCTRIANGULATEDFACESET";
  const closed = item.args[triangles ? 2 : 1];
  if (closed?.kind !== "null" && !(closed?.kind === "enum" && closed.value === "T")) return;
  const coords = geo.entity(item.args[0]);
  if (coords?.type !== "IFCCARTESIANPOINTLIST3D") return;
  const points = list(coords.args[0]);
  const through = item.args[triangles ? 4 : 3];
  if (through?.kind !== "null" && through?.kind !== "list") return;
  const refs = list(item.args[triangles ? 3 : 2]);
  if (refs.length < MIN_FACES || refs.length > MAX_BOX_FACES) return;
  const faces: ImportPoint[][] = [];
  for (const ref of refs) {
    const face = triangles ? null : geo.entity(ref);
    if (!triangles && face?.type !== "IFCINDEXEDPOLYGONALFACE") return;
    const indices = list(triangles ? ref : face?.args[0]);
    if (indices.length < 3 || indices.length > (triangles ? 3 : MAX_FACE_CORNERS)) return;
    const corners: ImportPoint[] = [];
    for (const index of indices) {
      if (index.kind !== "number") return;
      const at = through.kind === "list" ? through.items[index.value - 1] : index;
      const point = at?.kind === "number" ? points[at.value - 1] : undefined;
      if (!numberList(point, 3)) return;
      const [x, y, z] = point.items.map((v) => v.value * scale);
      if (x === undefined || y === undefined || z === undefined) return;
      corners.push(apply(frame, { x, y, z }));
    }
    faces.push(corners);
  }
  return faces;
}

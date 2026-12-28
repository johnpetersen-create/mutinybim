import { geometryAt, evaluateAlignmentFrame, type Vec3Mm } from "@permitzip/bim-kernel";
import { alignment3dLengthMm, type Alignment3dSpec, type SweptDiskPath } from "@permitzip/bim-pack/runtime";
import { DROPPER_RADIUS_MM, type RailOleWireSpec } from "./elements";

type Span = Required<Pick<RailOleWireSpec, "startDistanceMm" | "endDistanceMm" | "mastSpacingMm" |
  "dropperSpacingMm" | "staggerMm" | "contactHeightMm" | "systemHeightMm" | "catenarySagMm">>;

/** Use exactly the same stations, grade and cant for authoring and checking. */
export function sampleWireSpan(alignment: Alignment3dSpec, d: Span, expectedDroppers?: number) {
  const spanMm = d.endDistanceMm - d.startDistanceMm;
  const mastCount = Math.max(1, Math.ceil(spanMm / d.mastSpacingMm));
  const actualSpanMm = spanMm / mastCount;

  const subSteps = Math.max(2, Math.round(actualSpanMm / d.dropperSpacingMm));
  // Never iterate an untrusted station range beyond the supplied geometry.
  if (expectedDroppers !== undefined && mastCount * (subSteps - 1) !== expectedDroppers) return null;
  const contactPts: Vec3Mm[] = [];
  const catenaryPts: Vec3Mm[] = [];
  const dropperPaths: SweptDiskPath[] = [];

  for (let m = 0; m < mastCount; m++) {
    const s0 = d.startDistanceMm + m * actualSpanMm;
    const stag0 = (m % 2 === 0 ? 1 : -1) * d.staggerMm;
    const stag1 = -stag0;

    for (let k = 0; k <= subSteps; k++) {
      if (m > 0 && k === 0) continue;
      const u = k / subSteps;
      const s = s0 + u * actualSpanMm;
      const lat = stag0 + (stag1 - stag0) * u;
      // Parabolic catenary sag: 4 * sag * u * (1 - u)
      const sag = 4 * d.catenarySagMm * u * (1 - u);
      const cwFrame = evaluateAlignmentFrame(alignment, s, {
        lateralOffsetMm: lat,
        verticalOffsetMm: d.contactHeightMm,
        cantMode: "follow",
      });
      const catFrame = evaluateAlignmentFrame(alignment, s, {
        lateralOffsetMm: lat,
        verticalOffsetMm: d.contactHeightMm + d.systemHeightMm - sag,
        cantMode: "follow",
      });
      contactPts.push(cwFrame.origin);
      catenaryPts.push(catFrame.origin);
      if (k > 0 && k < subSteps) {
        dropperPaths.push({
          radiusMm: DROPPER_RADIUS_MM,
          pointsMm: [cwFrame.origin, catFrame.origin],
        });
      }
    }
  }

  return { contactPts, catenaryPts, dropperPaths };
}

const gap = (p: Vec3Mm, q: Vec3Mm) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
const toleranceMm = 0.001;

// Check every vertex on each run at the same travelled distance on the other.
// This tolerates station removal on straight segments, including at survey
// coordinates where STEP rounding changes which stations look collinear.
function follows(vertices: readonly Vec3Mm[], line: readonly Vec3Mm[]): boolean {
  let index = 1, distance = 0;
  for (let i = 1; i < vertices.length; i++) {
    distance += gap(geometryAt(vertices, i - 1), geometryAt(vertices, i));
    while (index < line.length - 1 && distance > gap(geometryAt(line, index - 1), geometryAt(line, index))) {
      distance -= gap(geometryAt(line, index - 1), geometryAt(line, index));
      index++;
    }
    const a = geometryAt(line, index - 1), b = geometryAt(line, index);
    const t = Math.min(1, distance / gap(a, b));
    const point = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) };
    if (!(gap(point, geometryAt(vertices, i)) <= toleranceMm)) return false;
  }
  return true;
}

// The IFC body is an unordered SET. Either end can be first.
function matches(path: SweptDiskPath, expected: Vec3Mm[]): boolean {
  if (path.closed || path.arcs?.length || path.filletRadiusMm || path.pointsMm.length < 2 || expected.length < 2) return false;
  const actual = gap(geometryAt(path.pointsMm, 0), geometryAt(expected, 0)) <= toleranceMm ? path.pointsMm : [...path.pointsMm].reverse();
  return gap(geometryAt(actual, 0), geometryAt(expected, 0)) <= toleranceMm && gap(geometryAt(actual, actual.length - 1), geometryAt(expected, expected.length - 1)) <= toleranceMm &&
    follows(actual, expected) && follows(expected, actual);
}

export function wireMatchesAlignment(wire: RailOleWireSpec, alignment: Alignment3dSpec | null): boolean {
  const { startDistanceMm, endDistanceMm, mastSpacingMm, dropperSpacingMm, staggerMm,
    contactHeightMm, systemHeightMm, catenarySagMm } = wire;
  if (!alignment || mastSpacingMm === undefined || dropperSpacingMm === undefined || staggerMm === undefined ||
      contactHeightMm === undefined || systemHeightMm === undefined || catenarySagMm === undefined ||
      endDistanceMm > alignment3dLengthMm(alignment) + 0.001) return false;
  const runs = wire.paths.filter(p => p.radiusMm >= 4);
  if (runs.length !== 2) return false;
  const [a, b] = [geometryAt(runs, 0), geometryAt(runs, 1)];
  if (systemHeightMm - catenarySagMm <= a.radiusMm + b.radiusMm) return false;
  const shape = sampleWireSpan(alignment, { startDistanceMm, endDistanceMm, mastSpacingMm,
    dropperSpacingMm, staggerMm, contactHeightMm, systemHeightMm, catenarySagMm }, wire.paths.length - 2);
  if (!shape) return false;
  return (matches(a, shape.contactPts) && matches(b, shape.catenaryPts)) ||
    (matches(b, shape.contactPts) && matches(a, shape.catenaryPts));
}

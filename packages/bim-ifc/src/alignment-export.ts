import { geometryAt, pathPieces, profileElevationAt, type PathPlacement } from "@permitzip/bim-kernel";
import type { Alignment3dSpec, AlignmentProfileStation, ElementKindItem, CantAlignmentSegment, HorizontalAlignmentSegment, Vec2, VerticalAlignmentSegment } from "@permitzip/bim-kernel";
import { $, bool, en, list, real, str, typed, type StepGraph, type StepRef } from "./step";

/**
 * Parametric IFC 4.3 alignment, linear placement and sectioned-solid
 * attribute writer.
 *
 * Isolated in its own module so upstream `export.ts` only requires minimal
 * additive hooks while supporting full IFC 4.3 round-trip export of:
 *   - `IfcAlignment` + `IfcAlignmentHorizontal` / `Vertical` / `Cant` + `IfcAlignmentSegment`
 *   - `IfcCompositeCurve` / `IfcGradientCurve` / `IfcSegmentedReferenceCurve`
 *   - `IfcLinearPlacement` / `IfcAxis2PlacementLinear` / `IfcPointByDistanceExpression`
 *   - `IfcSectionedSolidHorizontal` (multi-station outer + void profiles)
 */

export interface ExportedAlignmentInfo {
  readonly elementId: string;
  readonly productRef: StepRef;
  readonly productGuid: string;
  readonly directrixRef: StepRef;
  readonly frameRef: StepRef;
  readonly floorMm: number;
  readonly spec: Alignment3dSpec;
}

/** Convert a stationed path to the same geometry used for native alignment
 * products. Vertical distances start at zero, profiles use absolute stations
 * and their heights are relative to the path's storey. */
export function stationedAlignment(path: PathPlacement, floorMm: number): Alignment3dSpec | null {
  const horizontal: HorizontalAlignmentSegment[] = [];
  let length = 0;
  for (const piece of pathPieces(path)) {
    if (!(piece.lengthMm > 0)) continue;
    length += piece.lengthMm;
    const base = { startPoint: piece.from, lengthMm: piece.lengthMm };
    if (piece.kind === "line") {
      horizontal.push({ ...base, kind: "line", startDirectionRad: Math.atan2(piece.to.y - piece.from.y, piece.to.x - piece.from.x) });
    } else {
      const sign = Math.sign(piece.sweep), radius = sign * piece.radiusMm;
      horizontal.push({ ...base, kind: "circular_arc", startDirectionRad: piece.startAngle + sign * Math.PI / 2,
        startRadiusMm: radius, endRadiusMm: radius });
    }
  }
  if (!horizontal.length) return null;
  const start = path.startStationMm ?? 0, end = start + length;
  const vertical: VerticalAlignmentSegment[] = [];
  let station = start, height = profileElevationAt(path, start);
  const to = (next: number, elevation: number) => {
    const span = next - station;
    vertical.push({ kind: "constant_gradient", startDistMm: station - start, horizontalLengthMm: span,
      startHeightMm: floorMm + height, startGradient: (elevation - height) / span });
    station = next;
    height = elevation;
  };
  for (const point of path.profile ?? []) {
    if (point.stationMm > station && point.stationMm < end) to(point.stationMm, point.elevationMm);
  }
  to(end, profileElevationAt(path, end));
  return { startStationMm: start, horizontal, vertical };
}

export type AlignmentProjection = NonNullable<ReturnType<NonNullable<ElementKindItem["ifcAlignment"]>>>;
type LinearPlacementSpec = NonNullable<AlignmentProjection["placement"]>;

export interface AlignmentExportContext {
  readonly g: StepGraph;
  readonly context: StepRef;
  readonly derivedGuid: (key: string) => string;
  readonly relGuid: (entity: string, ends: readonly string[]) => string;
}

function pt2(g: StepGraph, x: number, y: number): StepRef {
  return g.add("IFCCARTESIANPOINT", [list([real(x), real(y)])]);
}

function dir2(g: StepGraph, x: number, y: number): StepRef {
  // Callers supply a unit vector. Invalid directions must fail real() validation.
  return g.add("IFCDIRECTION", [list([real(x), real(y)])]);
}

function axis2d(g: StepGraph, x: number, y: number, angleRad: number): StepRef {
  return g.add("IFCAXIS2PLACEMENT2D", [pt2(g, x, y), dir2(g, Math.cos(angleRad), Math.sin(angleRad))]);
}

function writeHorizontalSegmentCurve(g: StepGraph, seg: HorizontalAlignmentSegment, isLast: boolean): StepRef {
  const placement = axis2d(g, seg.startPoint.x, seg.startPoint.y, seg.startDirectionRad);
  const transition = en(isLast ? "DISCONTINUOUS" : "CONTSAMEGRADIENTSAMECURVATURE");
  let parentCurve: StepRef;
  let segStart = 0;
  let segLen = seg.lengthMm;

  // Equal endpoint curvatures reduce a transition to a circle (or to a line).
  const curvature = (r = 0) => Math.abs(r) < 1e-9 ? 0 : 1 / r;
  const k0 = curvature(seg.startRadiusMm);
  const k1 = seg.kind === "circular_arc" ? k0 : curvature(seg.endRadiusMm);
  const constant = Math.abs(k1 - k0) < 1e-15;
  if (seg.kind === "line" || (constant && Math.abs(k0) < 1e-15)) {
    const origin = pt2(g, 0, 0);
    const vec = g.add("IFCVECTOR", [dir2(g, 1, 0), real(1)]);
    parentCurve = g.add("IFCLINE", [origin, vec]);
  } else if (constant) {
    const r = 1 / k0;
    const absR = Math.abs(r);
    const sign = r >= 0 ? 1 : -1;
    // Circle centered at (0, +sign*R) in segment local frame so start tangent is +X and curves toward +sign*Y.
    const circlePos = axis2d(g, 0, sign * absR, sign > 0 ? -Math.PI / 2 : Math.PI / 2);
    parentCurve = g.add("IFCCIRCLE", [circlePos, real(absR)]);
    segStart = 0;
    segLen = sign * seg.lengthMm;
  } else {
    // Clothoid / cubic spiral: IFC ClothoidConstant A where R * s = A^2 (sign gives curvature direction).
    const dk = (k1 - k0) / seg.lengthMm;
    const aSigned = Math.sign(dk) * Math.sqrt(1 / Math.abs(dk));
    const clothPos = axis2d(g, 0, 0, 0);
    parentCurve = g.add("IFCCLOTHOID", [clothPos, real(aSigned)]);
    segStart = k0 / dk;
  }

  return g.add("IFCCURVESEGMENT", [
    transition,
    placement,
    typed("IFCLENGTHMEASURE", real(segStart)),
    typed("IFCLENGTHMEASURE", real(segLen)),
    parentCurve,
  ]);
}

function writeVerticalSegmentCurve(g: StepGraph, seg: VerticalAlignmentSegment, floorMm: number, isLast: boolean): StepRef {
  const z0 = seg.startHeightMm - floorMm;
  const g0 = seg.startGradient;
  const g1 = seg.endGradient ?? g0;
  const L = Math.max(1e-3, seg.horizontalLengthMm);
  const transition = en(isLast ? "DISCONTINUOUS" : "CONTSAMEGRADIENT");

  if (seg.kind === "constant_gradient" || Math.abs(g1 - g0) < 1e-9) {
    const slopeAngle = Math.atan(g0);
    const placement = axis2d(g, seg.startDistMm, z0, slopeAngle);
    const vec = g.add("IFCVECTOR", [dir2(g, 1, 0), real(1)]);
    const line = g.add("IFCLINE", [pt2(g, 0, 0), vec]);
    const arcLen = L * Math.hypot(1, g0);
    return g.add("IFCCURVESEGMENT", [
      transition,
      placement,
      typed("IFCLENGTHMEASURE", real(0)),
      typed("IFCLENGTHMEASURE", real(arcLen)),
      line,
    ]);
  }

  // Parabolic (or shallow circular) vertical curve written as an exact IFC 4.3 IfcPolynomialCurve
  // in (s_local, z_local) space: x(u) = u, y(u) = g0*u + ((g1 - g0)/(2*L))*u^2.
  const placement = axis2d(g, seg.startDistMm, z0, 0);
  const c2 = (g1 - g0) / (2 * L);
  const poly = g.add("IFCPOLYNOMIALCURVE", [
    axis2d(g, 0, 0, 0),
    list([real(0), real(1)]),
    list([real(0), real(g0), real(c2)]),
    $,
  ]);
  return g.add("IFCCURVESEGMENT", [
    transition,
    placement,
    typed("IFCPARAMETERVALUE", real(0)),
    typed("IFCPARAMETERVALUE", real(L)),
    poly,
  ]);
}

/**
 * Writes IFC 4.3 `IfcCompositeCurve` -> `IfcGradientCurve` -> `IfcSegmentedReferenceCurve`
 * geometric representation for an `Alignment3dSpec`.
 */
export function writeAlignmentCurveRepresentation(
  ctx: AlignmentExportContext,
  spec: Alignment3dSpec,
  floorMm: number,
): { readonly representation: StepRef; readonly directrixRef: StepRef } {
  const { g, context } = ctx;
  const hSegs = spec.horizontal.map((s, i) => writeHorizontalSegmentCurve(g, s, i === spec.horizontal.length - 1));
  const horizCurve = g.add("IFCCOMPOSITECURVE", [list(hSegs), bool(false)]);
  let directrixRef = horizCurve;

  if (spec.vertical && spec.vertical.length > 0) {
    const vSegs = spec.vertical.map((s, i, segments) => writeVerticalSegmentCurve(g, s, floorMm, i === segments.length - 1));
    directrixRef = g.add("IFCGRADIENTCURVE", [list(vSegs), bool(false), horizCurve, $]);
  }

  if (spec.cant && spec.cant.length > 0) {
    // Emit a segmented reference curve referencing the vertical/horizontal base curve with cant segment markers.
    const cSegs = spec.cant.map((c, i, segments) => {
      const placement = axis2d(g, c.startDistMm, 0, 0);
      const line = g.add("IFCLINE", [pt2(g, 0, 0), g.add("IFCVECTOR", [dir2(g, 1, 0), real(1)])]);
      return g.add("IFCCURVESEGMENT", [
        en(i === segments.length - 1 ? "DISCONTINUOUS" : "CONTSAMEGRADIENT"),
        placement,
        typed("IFCLENGTHMEASURE", real(0)),
        typed("IFCLENGTHMEASURE", real(c.horizontalLengthMm)),
        line,
      ]);
    });
    directrixRef = g.add("IFCSEGMENTEDREFERENCECURVE", [list(cSegs), bool(false), directrixRef, $]);
  }

  const axisRep = g.add("IFCSHAPEREPRESENTATION", [context, str("Axis"), str("Curve3D"), list([directrixRef])]);
  const representation = g.add("IFCPRODUCTDEFINITIONSHAPE", [$, $, list([axisRep])]);
  return { representation, directrixRef };
}

/**
 * Emits IFC 4.3 semantic business-logic alignment decomposition
 * (`IfcAlignmentHorizontal`, `IfcAlignmentVertical`, `IfcAlignmentCant`, `IfcAlignmentSegment`)
 * nested under an already-written `IfcAlignment` product via `IfcRelNests`.
 */
export function writeAlignmentSemanticDecomposition(
  ctx: AlignmentExportContext,
  info: ExportedAlignmentInfo,
): void {
  const { g, derivedGuid, relGuid } = ctx;
  const nestedLayouts: StepRef[] = [];

  if (info.spec.horizontal.length > 0) {
    const hGuid = derivedGuid(`alignment-h:${info.elementId}`);
    const hRef = g.add("IFCALIGNMENTHORIZONTAL", [str(hGuid), $, str("Horizontal"), $, $, $, $]);
    nestedLayouts.push(hRef);
    const segRefs = info.spec.horizontal.map((seg, i) => {
      const segGuid = derivedGuid(`alignment-h-seg:${info.elementId}:${i}`);
      const pt = pt2(g, seg.startPoint.x, seg.startPoint.y);
      const kindMap: Record<HorizontalAlignmentSegment["kind"], string> = {
        line: "LINE",
        circular_arc: "CIRCULARARC",
        clothoid: "CLOTHOID",
        cubic_spiral: "CUBIC",
        bloss_curve: "BLOSSCURVE",
        cosine_spiral: "COSINECURVE",
        sine_spiral: "SINECURVE",
      };
      const design = g.add("IFCALIGNMENTHORIZONTALSEGMENT", [
        $,
        $,
        pt,
        real(seg.startDirectionRad),
        real(seg.startRadiusMm ?? 0),
        real(seg.endRadiusMm ?? 0),
        real(seg.lengthMm),
        $,
        en(kindMap[seg.kind]),
      ]);
      return g.add("IFCALIGNMENTSEGMENT", [str(segGuid), $, str(`H-${i + 1}`), $, $, $, $, design]);
    });
    g.add("IFCRELNESTS", [str(relGuid("IfcRelNests", [hGuid, ...info.spec.horizontal.map((_, i) => `h${i}`)])), $, $, $, hRef, list(segRefs)]);
  }

  if (info.spec.vertical && info.spec.vertical.length > 0) {
    const vGuid = derivedGuid(`alignment-v:${info.elementId}`);
    const vRef = g.add("IFCALIGNMENTVERTICAL", [str(vGuid), $, str("Vertical"), $, $, $, $]);
    nestedLayouts.push(vRef);
    const segRefs = info.spec.vertical.map((seg, i) => {
      const segGuid = derivedGuid(`alignment-v-seg:${info.elementId}:${i}`);
      const kindMap: Record<VerticalAlignmentSegment["kind"], string> = {
        constant_gradient: "CONSTANTGRADIENT",
        parabolic_arc: "PARABOLICARC",
        circular_arc: "CIRCULARARC",
      };
      const design = g.add("IFCALIGNMENTVERTICALSEGMENT", [
        $,
        $,
        real(seg.startDistMm),
        real(seg.horizontalLengthMm),
        real(seg.startHeightMm - info.floorMm),
        real(seg.startGradient),
        real(seg.endGradient ?? seg.startGradient),
        $,
        en(kindMap[seg.kind]),
      ]);
      return g.add("IFCALIGNMENTSEGMENT", [str(segGuid), $, str(`V-${i + 1}`), $, $, $, $, design]);
    });
    g.add("IFCRELNESTS", [str(relGuid("IfcRelNests", [vGuid, ...info.spec.vertical.map((_, i) => `v${i}`)])), $, $, $, vRef, list(segRefs)]);
  }

  if (info.spec.cant && info.spec.cant.length > 0) {
    const cGuid = derivedGuid(`alignment-c:${info.elementId}`);
    const railHeadDist = info.spec.railHeadDistanceMm ?? 1500;
    const cRef = g.add("IFCALIGNMENTCANT", [str(cGuid), $, str("Cant"), $, $, $, $, real(railHeadDist)]);
    nestedLayouts.push(cRef);
    const segRefs = info.spec.cant.map((seg, i) => {
      const segGuid = derivedGuid(`alignment-c-seg:${info.elementId}:${i}`);
      const kindMap: Record<CantAlignmentSegment["kind"], string> = {
        constant_cant: "CONSTANTCANT",
        linear_transition: "LINEARTRANSITION",
        bloss_curve: "BLOSSCURVE",
        cosine_curve: "COSINECURVE",
        sine_curve: "SINECURVE",
      };
      const design = g.add("IFCALIGNMENTCANTSEGMENT", [
        $,
        $,
        real(seg.startDistMm),
        real(seg.horizontalLengthMm),
        real(seg.startCantLeftMm),
        real(seg.endCantLeftMm ?? seg.startCantLeftMm),
        real(seg.startCantRightMm),
        real(seg.endCantRightMm ?? seg.startCantRightMm),
        en(kindMap[seg.kind]),
      ]);
      return g.add("IFCALIGNMENTSEGMENT", [str(segGuid), $, str(`C-${i + 1}`), $, $, $, $, design]);
    });
    g.add("IFCRELNESTS", [str(relGuid("IfcRelNests", [cGuid, ...info.spec.cant.map((_, i) => `c${i}`)])), $, $, $, cRef, list(segRefs)]);
  }

  if (nestedLayouts.length > 0) {
    g.add("IFCRELNESTS", [
      str(relGuid("IfcRelNests", [info.productGuid, `layouts:${info.elementId}`])),
      $,
      $,
      $,
      info.productRef,
      list(nestedLayouts),
    ]);
  }
}

function closedPolyline2d(g: StepGraph, pts: readonly Vec2[]): StepRef {
  const refs = pts.map((p) => pt2(g, p.x, p.y));
  if (refs.length > 0) refs.push(geometryAt(refs, 0));
  return g.add("IFCPOLYLINE", [list(refs)]);
}

/**
 * Writes an IFC 4.3 `IfcSectionedSolidHorizontal` body representation along an exported alignment directrix.
 */
export function writeSectionedSolidHorizontalBody(
  g: StepGraph,
  context: StepRef,
  directrixRef: StepRef,
  stations: readonly AlignmentProfileStation[],
): StepRef {
  const profileRefs: StepRef[] = [];
  const positionRefs: StepRef[] = [];

  for (const st of stations) {
    // Encode the offset in the profile plane, including voids, so intermediate sections interpolate it too.
    const shifted = (p: Vec2) => ({ x: p.x + (st.lateralOffsetMm ?? 0), y: p.y + (st.verticalOffsetMm ?? 0) });
    const outerCurve = closedPolyline2d(g, st.outer.map(shifted));
    const profRef =
      st.holes && st.holes.length > 0
        ? g.add("IFCARBITRARYPROFILEDEFWITHVOIDS", [
            en("AREA"),
            $,
            outerCurve,
            list(st.holes.map((h) => closedPolyline2d(g, h.map(shifted)))),
          ])
        : g.add("IFCARBITRARYCLOSEDPROFILEDEF", [en("AREA"), $, outerCurve]);
    profileRefs.push(profRef);

    const pde = g.add("IFCPOINTBYDISTANCEEXPRESSION", [
      typed("IFCLENGTHMEASURE", real(st.distanceAlongMm)),
      $,
      $,
      $,
      directrixRef,
    ]);
    const linAxis = g.add("IFCAXIS2PLACEMENTLINEAR", [pde, $, $]);
    positionRefs.push(linAxis);
  }

  const solid = g.add("IFCSECTIONEDSOLIDHORIZONTAL", [directrixRef, list(profileRefs), list(positionRefs)]);
  const rep = g.add("IFCSHAPEREPRESENTATION", [context, str("Body"), str("AdvancedSweptSolid"), list([solid])]);
  return g.add("IFCPRODUCTDEFINITIONSHAPE", [$, $, list([rep])]);
}

/**
 * Emits `IfcLinearPlacement(PlacementRelTo, RelativePlacement, CartesianPosition)` referencing
 * an exported alignment directrix curve.
 */
export function writeLinearPlacement(
  g: StepGraph,
  placementRelTo: StepRef | null,
  directrixRef: StepRef,
  lp: LinearPlacementSpec,
  cartesian: StepRef,
): StepRef {
  const pde = g.add("IFCPOINTBYDISTANCEEXPRESSION", [
    typed("IFCLENGTHMEASURE", real(lp.distanceAlongMm)),
    lp.offsetLateralMm !== undefined ? real(lp.offsetLateralMm) : $,
    lp.offsetVerticalMm !== undefined ? real(lp.offsetVerticalMm) : $,
    $,
    directrixRef,
  ]);
  const axis = g.add("IFCAXIS2PLACEMENTLINEAR", [pde, $, $]);
  return g.add("IFCLINEARPLACEMENT", [placementRelTo ?? $, axis, cartesian]);
}

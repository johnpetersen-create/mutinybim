import { perp, sub } from "../geometry";
import { convexPrismMesh } from "../drawing/prism-mesh";
import type { ConvexLoft, KindSolidContext, KindSolidShape } from "../registry/kind-row-faces";
import type { Beam, BimElement, Vec2 } from "../types";
import { rolledLineSection } from "../placement/geometric-math";
import { beamVerticalDepthMm } from "./beam-depth";
import { catalogueSectionOf } from "./member-catalogue";
import { beamDimensions, statedBeamDimensions } from "./read";

type PrismBlock = Extract<KindSolidShape, { form: "prisms" }>["blocks"][number];

/** Maximum plan mitre cut deviation from square (degrees): no sharper than 30° to the beam's length. */
export const BEAM_END_CUT_MAX_DEG = 60;
/** Minimum remaining length along either long side face of a mitred rectangular beam, mm. */
export const BEAM_END_CUT_MIN_SIDE_MM = 1;
const CUT_ZERO_DEG = 1e-4;

/** Canonical stored form for a plan end-cut angle: rounded to 1e-6 deg, or undefined when square (within 1e-4 deg). */
export function roundBeamEndCutDeg(deg: number | null | undefined): number | undefined {
  if (deg === undefined || deg === null || !Number.isFinite(deg)) return undefined;
  const rounded = Math.round(deg * 1e6) / 1e6;
  if (Math.abs(rounded) < CUT_ZERO_DEG) return undefined;
  return Object.is(rounded, -0) ? undefined : rounded;
}

/** Whether a beam carries a non-zero plan end cut at either end. */
export function hasBeamEndCuts(beam: Pick<Beam, "startCutDeg" | "endCutDeg">): boolean {
  return roundBeamEndCutDeg(beam.startCutDeg) !== undefined || roundBeamEndCutDeg(beam.endCutDeg) !== undefined;
}

/**
 * Validate plan end-cut angles against a beam's geometry and section kind.
 * Returns null when valid, or a clear message when refused.
 */
export function beamEndCutProblem(
  beam: Beam,
  elements: Readonly<Record<string, BimElement>>,
  startCutDeg: number | undefined,
  endCutDeg: number | undefined,
): string | null {
  for (const [which, angle] of [["startCutDeg", startCutDeg], ["endCutDeg", endCutDeg]] as const) {
    if (angle === undefined) continue;
    if (!Number.isFinite(angle)) return `${which} must be a finite number.`;
    if (Math.abs(angle) > BEAM_END_CUT_MAX_DEG + 1e-9) {
      return `${which} (${angle}°) exceeds the maximum ±${BEAM_END_CUT_MAX_DEG}° plan mitre (ends must be at least 30° to the beam's length).`;
    }
  }
  const s = roundBeamEndCutDeg(startCutDeg);
  const e = roundBeamEndCutDeg(endCutDeg);
  if (s === undefined && e === undefined) return null;
  if (beam.sectionOutline !== undefined) {
    return "Plan end cuts apply to rectangular beams only; remove sectionOutline first.";
  }
  if (beam.placement?.kind === "line" && beam.placement.rollDeg !== undefined && beam.placement.rollDeg % 360 !== 0) {
    return "Plan end cuts cannot be combined with a rolled beam placement.";
  }
  if (catalogueSectionOf(beam, elements)) {
    return "Plan end cuts apply to rectangular beams, not catalogue sections.";
  }
  const d = sub(beam.end, beam.start);
  const len = Math.hypot(d.x, d.y);
  if (len < 1e-6) return "The beam has no plan length to cut.";
  const size = statedBeamDimensions(elements, beam);
  if (!size) return "Specify the beam width and depth before cutting its ends.";
  if (!endShifts(len, size.widthMm, s, e)) {
    return "The end cuts overlap or leave less than 1 mm along one side of the beam.";
  }
  return null;
}

function endShifts(length: number, width: number, start?: number, end?: number) {
  if (Math.abs(start ?? 0) > BEAM_END_CUT_MAX_DEG || Math.abs(end ?? 0) > BEAM_END_CUT_MAX_DEG) return null;
  const shift = (cut: number | undefined) => cut ? -width / 2 * Math.tan((cut * Math.PI) / 180) : 0;
  const startShift = shift(start);
  const endShift = shift(end);
  return length - Math.abs(endShift - startShift) < BEAM_END_CUT_MIN_SIDE_MM - 1e-6 ? null : { startShift, endShift };
}

/**
 * Plan corners [startLeft, endLeft, endRight, startRight]. A bearing check
 * supplies its resolved section width. Only a drawing may use a default.
 */
export function beamPlanOutline(beam: Beam, elements: Readonly<Record<string, BimElement>>, widthMm = beamDimensions(elements, beam).widthMm): readonly Vec2[] | null {
  const d = sub(beam.end, beam.start);
  const len = Math.hypot(d.x, d.y);
  if (len < 1e-6) return null;
  const u = { x: d.x / len, y: d.y / len };
  const n = perp(u);
  const halfW = widthMm / 2;
  const cuts = hasBeamEndCuts(beam) ? endShifts(len, widthMm, roundBeamEndCutDeg(beam.startCutDeg), roundBeamEndCutDeg(beam.endCutDeg)) : { startShift: 0, endShift: 0 };
  if (!cuts) return null;
  const { startShift, endShift } = cuts;
  return [
    { x: beam.start.x + n.x * halfW + u.x * startShift, y: beam.start.y + n.y * halfW + u.y * startShift },
    { x: beam.end.x + n.x * halfW + u.x * endShift, y: beam.end.y + n.y * halfW + u.y * endShift },
    { x: beam.end.x - n.x * halfW - u.x * endShift, y: beam.end.y - n.y * halfW - u.y * endShift },
    { x: beam.start.x - n.x * halfW - u.x * startShift, y: beam.start.y - n.y * halfW - u.y * startShift },
  ];
}

/** Before roll, rectangular beams have plumb ends (square or plan-mitred), even when both faces
 * slope between different placement offsets. `beamVerticalDepthMm` gives how deep those ends are. */
export function rectangularBeamPrism(beam: Beam, { elements, floorMm }: KindSolidContext): PrismBlock | null {
  const outline = beamPlanOutline(beam, elements);
  if (!outline) return null;
  const d = sub(beam.end, beam.start);
  const len = Math.hypot(d.x, d.y);
  const u = { x: d.x / len, y: d.y / len };
  const { depthMm } = beamDimensions(elements, beam);
  const depth = beamVerticalDepthMm(beam, depthMm);
  const p = beam.placement?.kind === "line" ? beam.placement : null;
  const startOff = p?.startOffsetMm ?? 0;
  const endOff = p?.endOffsetMm ?? 0;
  const vAlign = p?.vertical ?? "top";
  const zShift = vAlign === "bottom" ? depth : vAlign === "center" ? depth / 2 : 0;
  const zTopStart = floorMm + startOff + zShift;
  const dz = endOff - startOff;
  const tilt = Math.abs(dz) > 1e-6 ? { at: beam.start, rise: { x: (dz / len) * u.x, y: (dz / len) * u.y } } : undefined;
  return { outline, z0: zTopStart - depth, z1: zTopStart, ...(tilt ? { tilt0: tilt, tilt1: tilt } : {}) };
}

/**
 * Rotate the original plumb-ended solid about the placement line, including
 * its rise. A tilted end ring cannot in general be a vertical prism. Use one
 * convex loft for the whole rectangle so penetration is measured across the
 * complete face, without seams between triangles.
 */
export function rolledBeamLoft(beam: Beam, ctx: KindSolidContext): ConvexLoft | null {
  const p = beam.placement;
  if (p?.kind !== "line" || p.rollDeg === undefined || p.rollDeg % 360 === 0) return null;
  const { widthMm, depthMm: stated } = beamDimensions(ctx.elements, beam);
  const depthMm = beamVerticalDepthMm(beam, stated);
  const frame = rolledLineSection({ ...p, start: beam.start, end: beam.end }, widthMm, depthMm);
  if (!frame) return null;
  const { across, up, centre } = frame;
  const dx = beam.end.x - beam.start.x, dy = beam.end.y - beam.start.y;
  const dz = p.endOffsetMm - p.startOffsetMm;
  const corner = (x: number, y: number) => ({
    x: beam.start.x + across.x * x + up.x * y,
    y: beam.start.y + across.y * x + up.y * y,
    z: ctx.floorMm + p.startOffsetMm + across.z * x + up.z * y,
  });
  const right = centre.x - widthMm / 2, left = centre.x + widthMm / 2;
  const bottom = centre.y - depthMm / 2, top = centre.y + depthMm / 2;
  const r0 = [corner(right, bottom), corner(left, bottom), corner(left, top), corner(right, top)];
  return { r0, r1: r0.map(({ x, y, z }) => ({ x: x + dx, y: y + dy, z: z + dz })) };
}

/** The same rings as a closed mesh for sections, 3D and scene export. */
export function rolledBeamMesh(beam: Beam, ctx: KindSolidContext) {
  const loft = rolledBeamLoft(beam, ctx);
  if (!loft) return null;
  const tuples = (ring: ConvexLoft["r0"]) => ring.map(({ x, y, z }) => [x, y, z] as const);
  const mesh = convexPrismMesh([tuples(loft.r0), tuples(loft.r1)]);
  return { positionsMm: Array.from(mesh.positions), indices: Array.from(mesh.indices), convex: [loft] as const };
}

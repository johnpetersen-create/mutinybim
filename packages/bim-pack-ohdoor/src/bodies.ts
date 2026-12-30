import type { BimElement, ClassSolidPart, ClassSolidsRow, KindSolidContext, RunPoint } from "@permitzip/bim-kernel";
import { OHDOOR_CLASS } from "./ids";
import { framePoint, frameRectCCW, openingFrameOf, resolveRollingSpec, resolveSectionalSpec, type OpeningFrame } from "./door-spec";

const PANEL_GAP_MM = 8;
const CURTAIN_THICKNESS_MM = 32;
const SHAFT_DIAMETER_MM = 40;
const DRUM_DIAMETER_MM = 140;
const SPRING_DIAMETER_MM = 96;
const BARREL_DIAMETER_MM = 160;
const RADIUS_SEGMENTS = 3;

function prismPart(
  f: OpeningFrame,
  s0: number,
  s1: number,
  d0: number,
  d1: number,
  z0: number,
  z1: number,
  look?: ClassSolidPart["look"],
): ClassSolidPart {
  return {
    shape: {
      form: "prism",
      outline: frameRectCCW(f, s0, s1, d0, d1),
      z0: Math.min(z0, z1),
      z1: Math.max(z0, z1),
      category: "doors_windows",
      role: "architecture",
    },
    ...(look ? { look } : {}),
  };
}

function pt3(f: OpeningFrame, s: number, dInside: number, z: number): RunPoint {
  const p = framePoint(f, s, dInside);
  return { x: p.x, y: p.y, z };
}

function rectRun(a: RunPoint, b: RunPoint, width: number, height: number): ClassSolidPart {
  return {
    shape: {
      form: "run",
      a,
      b,
      size: { shape: "rect", width, height },
      sizeMm: Math.max(width, height),
      category: "doors_windows",
      role: "architecture",
    },
  };
}

function roundRun(a: RunPoint, b: RunPoint, diameter: number): ClassSolidPart {
  return {
    shape: {
      form: "run",
      a,
      b,
      size: { shape: "round", diameter },
      sizeMm: diameter,
      category: "doors_windows",
      role: "architecture",
    },
  };
}

function roughLining(f: OpeningFrame, out: ClassSolidPart[]): void {
  const top = f.hi + f.cutAbove;
  if (f.cutStart > 0) out.push(prismPart(f, f.a - f.cutStart, f.a, -f.wallHalfMm, f.wallHalfMm, f.lo, top));
  if (f.cutEnd > 0) out.push(prismPart(f, f.b, f.b + f.cutEnd, -f.wallHalfMm, f.wallHalfMm, f.lo, top));
  if (f.cutAbove > 0) out.push(prismPart(f, f.a, f.b, -f.wallHalfMm, f.wallHalfMm, f.hi, top));
}

function sectionalSolids(el: BimElement, ctx: KindSolidContext): readonly ClassSolidPart[] | null {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== OHDOOR_CLASS.sectional) return null;
  const f = openingFrameOf(el, ctx.elements, ctx.floorMm);
  if (!f) return null;
  const spec = resolveSectionalSpec(el, ctx.elements);
  const out: ClassSolidPart[] = [];
  roughLining(f, out);

  // 1. Horizontal sectional door panels across opening with Walk openMotion.
  const panelH = f.heightMm / spec.sectionCount;
  const riseMm = spec.liftType === "vertical_lift"
    ? f.heightMm
    : f.hi + spec.verticalTrackRiseAboveHeadMm + spec.trackRadiusMm - f.lo;
  const openMotion = { shiftMm: { x: 0, y: 0, z: riseMm } };
  for (let i = 0; i < spec.sectionCount; i += 1) {
    const z0 = f.lo + i * panelH + PANEL_GAP_MM / 2;
    const z1 = f.lo + (i + 1) * panelH - PANEL_GAP_MM / 2;
    if (z1 > z0) {
      out.push({
        ...prismPart(f, f.a, f.b, -f.wallHalfMm, f.wallHalfMm, z0, z1, "closure"),
        openMotion,
      });
    }
  }

  // 2. Vertical tracks, curved radius transition, and horizontal or sloped roof-pitched tracks.
  const dWall = f.wallHalfMm;
  const tw = spec.trackSizeMm;
  const td = spec.trackDepthMm;
  const trackCentres = [f.a - tw / 2, f.b + tw / 2] as const;

  if (spec.liftType === "vertical_lift") {
    const vertTop = f.hi + spec.verticalTrackRiseAboveHeadMm;
    for (const sTrack of trackCentres) {
      out.push(prismPart(f, sTrack - tw / 2, sTrack + tw / 2, dWall, dWall + td, f.lo, vertTop));
    }
  } else {
    const bendStartZ = f.hi + spec.verticalTrackRiseAboveHeadMm;
    const pitchRad = (spec.roofPitchDeg * Math.PI) / 180;
    const bendSweepRad = Math.PI / 2 - pitchRad; // 90° for horizontal, smaller for follow-roof
    const r = spec.trackRadiusMm;
    const dVertCentre = dWall + td / 2;
    // Curve center is inset by r from vertical track center, at bendStartZ.
    const dCurveCenter = dVertCentre + r;

    for (const sTrack of trackCentres) {
      // Vertical track from sill to bend start.
      out.push(prismPart(f, sTrack - tw / 2, sTrack + tw / 2, dWall, dWall + td, f.lo, bendStartZ));

      // Curved radius transition approximated by 3 straight run segments.
      let prevD = dVertCentre;
      let prevZ = bendStartZ;
      for (let seg = 1; seg <= RADIUS_SEGMENTS; seg += 1) {
        const theta = (bendSweepRad * seg) / RADIUS_SEGMENTS;
        const nextD = dCurveCenter - r * Math.cos(theta);
        const nextZ = bendStartZ + r * Math.sin(theta);
        out.push(rectRun(pt3(f, sTrack, prevD, prevZ), pt3(f, sTrack, nextD, nextZ), tw, td));
        prevD = nextD;
        prevZ = nextZ;
      }

      // Horizontal or roof-pitched sloped upper track extending to backroom.
      const endD = dWall + spec.horizontalTrackDepthMm;
      const runD = Math.max(200, endD - prevD);
      const endZ = prevZ + runD * Math.tan(pitchRad);
      out.push(rectRun(pt3(f, sTrack, prevD, prevZ), pt3(f, sTrack, prevD + runD, endZ), tw, td));
    }
  }

  // 3. Torsion shaft, cable drums, and springs (round runs).
  const shaftSpanStart = f.a - spec.sideroomLeftMm + 30;
  const shaftSpanEnd = f.b + spec.sideroomRightMm - 30;
  const pitchRad = (spec.roofPitchDeg * Math.PI) / 180;
  const frontShaftD = dWall + td + 60;
  const frontShaftZ = spec.liftType === "vertical_lift"
    ? f.hi + spec.verticalTrackRiseAboveHeadMm + 90
    : spec.liftType === "standard"
      ? f.hi + Math.max(150, spec.trackRadiusMm * 0.45)
      : f.hi + spec.verticalTrackRiseAboveHeadMm + spec.trackRadiusMm + 90;

  const isRearTorsion = spec.springMount === "rear_torsion" && spec.liftType !== "vertical_lift";
  const shaftD = isRearTorsion ? dWall + spec.horizontalTrackDepthMm - 80 : frontShaftD;
  const shaftZ = isRearTorsion
    ? f.hi + spec.verticalTrackRiseAboveHeadMm + spec.trackRadiusMm + (spec.horizontalTrackDepthMm - spec.trackRadiusMm) * Math.tan(pitchRad) + 80
    : frontShaftZ;

  out.push(roundRun(pt3(f, shaftSpanStart, shaftD, shaftZ), pt3(f, shaftSpanEnd, shaftD, shaftZ), SHAFT_DIAMETER_MM));
  // Left and right cable drums just outside jambs.
  out.push(roundRun(pt3(f, f.a - tw - 75, shaftD, shaftZ), pt3(f, f.a - tw - 5, shaftD, shaftZ), DRUM_DIAMETER_MM));
  out.push(roundRun(pt3(f, f.b + tw + 5, shaftD, shaftZ), pt3(f, f.b + tw + 75, shaftD, shaftZ), DRUM_DIAMETER_MM));
  // Torsion spring coil centered along shaft.
  const midS = (f.a + f.b) / 2;
  const springHalf = Math.min(450, f.widthMm * 0.22);
  out.push(roundRun(pt3(f, midS - springHalf, shaftD, shaftZ), pt3(f, midS + springHalf, shaftD, shaftZ), SPRING_DIAMETER_MM));

  // 4. Operator body: jackshaft beside jamb at shaft elevation, or trolley drawbar rail + motor head.
  if (spec.operator === "jackshaft") {
    const opW = 160;
    const opD = 260;
    const opH = 320;
    const opS0 = spec.operatorSide === "left" ? f.a - spec.sideroomLeftMm : f.b + spec.sideroomRightMm - opW;
    const opS1 = opS0 + opW;
    out.push(prismPart(f, opS0, opS1, dWall + 20, dWall + 20 + opD, shaftZ - opH * 0.6, shaftZ + opH * 0.4));
  } else if (spec.operator === "trolley" && spec.liftType !== "vertical_lift") {
    const railZ = f.hi + spec.verticalTrackRiseAboveHeadMm + spec.trackRadiusMm + 70;
    const railEndD = dWall + spec.horizontalTrackDepthMm;
    const railEndZ = railZ + Math.max(0, spec.horizontalTrackDepthMm - spec.trackRadiusMm) * Math.tan(pitchRad);
    // Trolley drawbar rail along centerline.
    out.push(rectRun(pt3(f, midS, dWall + 30, railZ), pt3(f, midS, railEndD - 200, railEndZ), 60, 50));
    // Trolley motor head at rear of rail.
    out.push(prismPart(f, midS - 180, midS + 180, railEndD - 360, railEndD, railEndZ - 90, railEndZ + 110));
  }

  return out;
}

function rollingSolids(el: BimElement, ctx: KindSolidContext): readonly ClassSolidPart[] | null {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== OHDOOR_CLASS.rolling) return null;
  const f = openingFrameOf(el, ctx.elements, ctx.floorMm);
  if (!f) return null;
  const spec = resolveRollingSpec(el, ctx.elements);
  const out: ClassSolidPart[] = [];
  roughLining(f, out);

  // 1. Slatted rolling curtain across clear opening with Walk openMotion lifting into hood.
  const slatCount = Math.max(4, Math.min(24, Math.round(f.heightMm / Math.max(120, spec.slatHeightMm * 2))));
  const slatH = f.heightMm / slatCount;
  const openMotion = { shiftMm: { x: 0, y: 0, z: f.heightMm } };
  for (let i = 0; i < slatCount; i += 1) {
    const z0 = f.lo + i * slatH + 2;
    const z1 = f.lo + (i + 1) * slatH - 2;
    if (z1 > z0) {
      out.push({
        ...prismPart(f, f.a, f.b, -CURTAIN_THICKNESS_MM / 2, CURTAIN_THICKNESS_MM / 2, z0, z1, "closure"),
        openMotion,
      });
    }
  }

  const dWall = f.wallHalfMm;

  // 2. Heavy jamb guides on inside face of wall, floor to hood bottom.
  out.push(prismPart(f, f.a - spec.guideWidthMm, f.a, dWall, dWall + spec.guideDepthMm, f.lo, f.hi));
  out.push(prismPart(f, f.b, f.b + spec.guideWidthMm, dWall, dWall + spec.guideDepthMm, f.lo, f.hi));

  // 3. Overhead hood / coil box above opening + internal barrel shaft.
  const hoodS0 = f.a - spec.guideWidthMm;
  const hoodS1 = f.b + spec.guideWidthMm;
  const hoodZ0 = f.hi;
  const hoodZ1 = f.hi + spec.hoodHeightMm;
  out.push(prismPart(f, hoodS0, hoodS1, dWall, dWall + spec.hoodDepthMm, hoodZ0, hoodZ1));
  const barrelD = dWall + spec.hoodDepthMm / 2;
  const barrelZ = (hoodZ0 + hoodZ1) / 2;
  out.push(roundRun(pt3(f, hoodS0 - 40, barrelD, barrelZ), pt3(f, hoodS1 + 40, barrelD, barrelZ), BARREL_DIAMETER_MM));

  // 4. Side-mounted operator on bracket beside hood (jackshaft or chain hoist).
  if (spec.operator !== "manual") {
    const bracketW = 220;
    const opD = Math.min(spec.hoodDepthMm, 340);
    const opH = spec.operator === "jackshaft" ? 360 : 240;
    const opS0 = spec.operatorSide === "left" ? hoodS0 - bracketW : hoodS1;
    const opS1 = opS0 + bracketW;
    // Mounting bracket plate + operator drive housing.
    out.push(prismPart(f, opS0, opS1, dWall, dWall + 25, hoodZ0 - 40, hoodZ1));
    out.push(prismPart(f, opS0, opS1, dWall + 25, dWall + 25 + opD, barrelZ - opH / 2, barrelZ + opH / 2));
  }

  return out;
}

export const OHDOOR_CLASS_SOLIDS: readonly ClassSolidsRow[] = [
  {
    classId: OHDOOR_CLASS.sectional,
    label: "Sectional overhead door panels, tracks, torsion shaft and operator",
    solids: sectionalSolids,
  },
  {
    classId: OHDOOR_CLASS.rolling,
    label: "Rolling coiling door curtain, jamb guides, hood and operator",
    solids: rollingSolids,
  },
];

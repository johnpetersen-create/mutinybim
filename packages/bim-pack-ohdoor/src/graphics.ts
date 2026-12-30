import type { BimElement, ClassPlanGraphicsRow, PlanGraphic, PlanGraphicsContext } from "@permitzip/bim-kernel";
import { OHDOOR_CLASS } from "./ids";
import { framePoint, frameRectCCW, openingFrameOf, resolveRollingSpec, resolveSectionalSpec } from "./door-spec";

function sectionalPlanGraphics(el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== OHDOOR_CLASS.sectional) return null;
  const f = openingFrameOf(el, ctx.elements, 0);
  if (!f) return null;
  const spec = resolveSectionalSpec(el, ctx.elements);
  const dWall = f.wallHalfMm;
  const out: PlanGraphic[] = [];

  // Mask host wall opening and draw jamb frames + closed door leaf.
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.a, f.b, -dWall - 5, dWall + 5)], closed: true, pen: "none", fill: "#ffffff" });
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.a - 45, f.a, -dWall, dWall)], closed: true, pen: "medium", fill: "#ffffff" });
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.b, f.b + 45, -dWall, dWall)], closed: true, pen: "medium", fill: "#ffffff" });
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.a, f.b, -25, 25)], closed: true, pen: "medium", fill: "#ffffff" });

  // Overhead dashed track footprint (or compact vertical-lift band).
  const leftTrackS = f.a - spec.trackSizeMm / 2;
  const rightTrackS = f.b + spec.trackSizeMm / 2;
  const depth = spec.liftType === "vertical_lift" ? 220 : spec.horizontalTrackDepthMm;
  const l0 = framePoint(f, leftTrackS, dWall);
  const l1 = framePoint(f, leftTrackS, dWall + depth);
  const r0 = framePoint(f, rightTrackS, dWall);
  const r1 = framePoint(f, rightTrackS, dWall + depth);
  out.push({ form: "line", a: l0, b: l1, pen: "thin", dash: "dashed" });
  out.push({ form: "line", a: r0, b: r1, pen: "thin", dash: "dashed" });
  out.push({ form: "line", a: l1, b: r1, pen: "thin", dash: "dashed" });

  // Operator footprint indicator.
  if (spec.operator === "jackshaft") {
    const opS0 = spec.operatorSide === "left" ? f.a - spec.sideroomLeftMm : f.b + spec.sideroomRightMm - 160;
    out.push({ form: "polyline", points: [...frameRectCCW(f, opS0, opS0 + 160, dWall + 20, dWall + 280)], closed: true, pen: "thin", dash: "dashed" });
  } else if (spec.operator === "trolley" && spec.liftType !== "vertical_lift") {
    const midS = (f.a + f.b) / 2;
    out.push({ form: "line", a: framePoint(f, midS, dWall + 30), b: framePoint(f, midS, dWall + depth), pen: "thin", dash: "dashed" });
  }

  return out;
}

function rollingPlanGraphics(el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== OHDOOR_CLASS.rolling) return null;
  const f = openingFrameOf(el, ctx.elements, 0);
  if (!f) return null;
  const spec = resolveRollingSpec(el, ctx.elements);
  const dWall = f.wallHalfMm;
  const out: PlanGraphic[] = [];

  // Mask wall opening, draw jamb guides and slatted curtain across threshold.
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.a, f.b, -dWall - 5, dWall + 5)], closed: true, pen: "none", fill: "#ffffff" });
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.a - spec.guideWidthMm, f.a, dWall, dWall + spec.guideDepthMm)], closed: true, pen: "medium", fill: "#ffffff" });
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.b, f.b + spec.guideWidthMm, dWall, dWall + spec.guideDepthMm)], closed: true, pen: "medium", fill: "#ffffff" });
  out.push({ form: "polyline", points: [...frameRectCCW(f, f.a, f.b, -16, 16)], closed: true, pen: "medium", fill: "#ffffff" });

  // Dashed overhead coil hood box above opening.
  const hoodS0 = f.a - spec.guideWidthMm;
  const hoodS1 = f.b + spec.guideWidthMm;
  out.push({ form: "polyline", points: [...frameRectCCW(f, hoodS0, hoodS1, dWall, dWall + spec.hoodDepthMm)], closed: true, pen: "thin", dash: "dashed" });

  // Dashed operator indicator beside hood.
  if (spec.operator !== "manual") {
    const opS0 = spec.operatorSide === "left" ? hoodS0 - 220 : hoodS1;
    out.push({ form: "polyline", points: [...frameRectCCW(f, opS0, opS0 + 220, dWall + 25, dWall + Math.min(spec.hoodDepthMm, 365))], closed: true, pen: "thin", dash: "dashed" });
  }

  return out;
}

export const OHDOOR_PLAN_GRAPHICS: readonly ClassPlanGraphicsRow[] = [
  {
    classId: OHDOOR_CLASS.sectional,
    label: "Sectional overhead door plan tracks and operator",
    planGraphics: sectionalPlanGraphics,
  },
  {
    classId: OHDOOR_CLASS.rolling,
    label: "Rolling coiling door plan hood, guides and operator",
    planGraphics: rollingPlanGraphics,
  },
];

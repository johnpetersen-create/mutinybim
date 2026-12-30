import type { BimElement, ClassClearancesRow, ClassClearanceZone, ModelState } from "@permitzip/bim-kernel";
import { OHDOOR_CLASS } from "./ids";
import { frameRectCCW, openingFrameOf, resolveRollingSpec, resolveSectionalSpec } from "./door-spec";

const SIDEROOM_DEPTH_MM = 600;

function sectionalClearances(model: ModelState, el: BimElement): readonly ClassClearanceZone[] {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== OHDOOR_CLASS.sectional) return [];
  const f = openingFrameOf(el, model.elements);
  if (!f) return [];
  const spec = resolveSectionalSpec(el, model.elements);
  const zones: ClassClearanceZone[] = [];

  const s0 = f.a - spec.sideroomLeftMm;
  const s1 = f.b + spec.sideroomRightMm;
  const dWall = f.wallHalfMm;

  // Headroom zone over full track run (opening + both siderooms, from inside wall face to backroom).
  zones.push({
    id: "headroom",
    name: "Headroom",
    purpose: "keep_out",
    cite: spec.planningBasis,
    corners: frameRectCCW(f, s0, s1, dWall, dWall + spec.backroomMm),
    bottomMm: f.hi,
    topMm: f.hi + spec.headroomMm,
  });

  // Jamb siderooms from sill to opening head (vertical tracks, brackets, jamb clearance).
  const sideTop = spec.liftType === "vertical_lift" ? f.hi + spec.headroomMm : f.hi;
  if (spec.sideroomLeftMm > 0) {
    zones.push({
      id: "sideroom-left",
      name: "Left sideroom",
      purpose: "keep_out",
      cite: spec.planningBasis,
      corners: frameRectCCW(f, s0, f.a, dWall, dWall + SIDEROOM_DEPTH_MM),
      bottomMm: f.lo,
      topMm: sideTop,
    });
  }
  if (spec.sideroomRightMm > 0) {
    zones.push({
      id: "sideroom-right",
      name: "Right sideroom",
      purpose: "keep_out",
      cite: spec.planningBasis,
      corners: frameRectCCW(f, f.b, s1, dWall, dWall + SIDEROOM_DEPTH_MM),
      bottomMm: f.lo,
      topMm: sideTop,
    });
  }

  // Operator service zone: beside sideroom for jackshaft, or behind trolley motor head at ceiling.
  if (spec.operatorServiceMm > 0) {
    if (spec.operator === "jackshaft") {
      const svcS0 = spec.operatorSide === "left" ? s0 - spec.operatorServiceMm : s1;
      const svcS1 = spec.operatorSide === "left" ? s0 : s1 + spec.operatorServiceMm;
      zones.push({
        id: "operator-service",
        name: "Operator service",
        purpose: "service_access",
        cite: spec.planningBasis,
        corners: frameRectCCW(f, svcS0, svcS1, dWall, dWall + Math.max(SIDEROOM_DEPTH_MM, spec.operatorServiceMm)),
        bottomMm: f.lo,
        topMm: f.hi + spec.headroomMm,
      });
    } else if (spec.operator === "trolley" && spec.liftType !== "vertical_lift") {
      const midS = (f.a + f.b) / 2;
      zones.push({
        id: "operator-service",
        name: "Operator service",
        purpose: "service_access",
        cite: spec.planningBasis,
        corners: frameRectCCW(f, midS - 450, midS + 450, dWall + spec.backroomMm, dWall + spec.backroomMm + spec.operatorServiceMm),
        bottomMm: f.hi,
        topMm: f.hi + spec.headroomMm,
      });
    }
  }

  return zones;
}

function rollingClearances(model: ModelState, el: BimElement): readonly ClassClearanceZone[] {
  if (el.kind !== "opening" || el.openingType !== "door" || el.classId !== OHDOOR_CLASS.rolling) return [];
  const f = openingFrameOf(el, model.elements);
  if (!f) return [];
  const spec = resolveRollingSpec(el, model.elements);
  const zones: ClassClearanceZone[] = [];

  const s0 = f.a - spec.sideroomLeftMm;
  const s1 = f.b + spec.sideroomRightMm;
  const dWall = f.wallHalfMm;

  // Hood / coil box clearance zone above opening.
  zones.push({
    id: "hood-clearance",
    name: "Hood headroom clearance",
    purpose: "keep_out",
    cite: spec.planningBasis,
    corners: frameRectCCW(f, s0, s1, dWall, dWall + spec.backroomMm),
    bottomMm: f.hi,
    topMm: f.hi + spec.headroomMm,
  });

  // Jamb guide siderooms.
  const guideZoneDepth = Math.max(spec.guideDepthMm + 250, 400);
  if (spec.sideroomLeftMm > 0) {
    zones.push({
      id: "sideroom-left",
      name: "Left guide sideroom",
      purpose: "keep_out",
      cite: spec.planningBasis,
      corners: frameRectCCW(f, s0, f.a, dWall, dWall + guideZoneDepth),
      bottomMm: f.lo,
      topMm: f.hi,
    });
  }
  if (spec.sideroomRightMm > 0) {
    zones.push({
      id: "sideroom-right",
      name: "Right guide sideroom",
      purpose: "keep_out",
      cite: spec.planningBasis,
      corners: frameRectCCW(f, f.b, s1, dWall, dWall + guideZoneDepth),
      bottomMm: f.lo,
      topMm: f.hi,
    });
  }

  // Operator service zone beside operator bracket side.
  if (spec.operatorServiceMm > 0 && spec.operator !== "manual") {
    const svcS0 = spec.operatorSide === "left" ? s0 - spec.operatorServiceMm : s1;
    const svcS1 = spec.operatorSide === "left" ? s0 : s1 + spec.operatorServiceMm;
    zones.push({
      id: "operator-service",
      name: "Operator service",
      purpose: "service_access",
      cite: spec.planningBasis,
      corners: frameRectCCW(f, svcS0, svcS1, dWall, dWall + Math.max(spec.backroomMm, spec.operatorServiceMm)),
      bottomMm: f.lo,
      topMm: f.hi + spec.headroomMm,
    });
  }

  return zones;
}

export const OHDOOR_CLASS_CLEARANCES: readonly ClassClearancesRow[] = [
  {
    classId: OHDOOR_CLASS.sectional,
    label: "Sectional overhead door headroom, sideroom and operator clearances",
    clearances: sectionalClearances,
  },
  {
    classId: OHDOOR_CLASS.rolling,
    label: "Rolling coiling door hood, guide sideroom and operator clearances",
    clearances: rollingClearances,
  },
];

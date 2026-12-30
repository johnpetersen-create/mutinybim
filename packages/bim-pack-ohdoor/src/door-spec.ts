import {
  elementLevel,
  elementTypeValue,
  hostLineOf,
  openingBottomOffsetMm,
  openingCutOf,
  openingFillOffsetMm,
  type BimElement,
  type Opening,
  type Vec2,
} from "@permitzip/bim-kernel";
import {
  OHDOOR_DEFAULT_BASIS,
  OHDOOR_PARAM,
  OPERATOR_PHASES,
  OPERATOR_SIDES,
  ROLLING_OPERATORS,
  SECTIONAL_LIFT_TYPES,
  SECTIONAL_OPERATORS,
  SPRING_MOUNTS,
  type OperatorPhase,
  type OperatorSide,
  type RollingOperator,
  type SectionalLiftType,
  type SectionalOperator,
  type SpringMount,
} from "./ids";

type Elements = Readonly<Record<string, BimElement>>;

const IN = 25.4;

function posNum(elements: Elements, el: BimElement, key: string): number | null {
  const v = elementTypeValue(elements, el, key);
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function choiceOf<T extends string>(elements: Elements, el: BimElement, key: string, allowed: readonly T[], fallback: T): T {
  const v = elementTypeValue(elements, el, key);
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

function textOf(elements: Elements, el: BimElement, key: string, fallback: string): string {
  const v = elementTypeValue(elements, el, key);
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback;
}

export interface OperatorElectricalSpec {
  readonly motorized: boolean;
  readonly voltageV: number | null;
  readonly phase: OperatorPhase | null;
  readonly hp: number | null;
  readonly va: number | null;
  readonly label: string;
}

/** Generic planning motor VA estimate when HP is stated without an explicit VA override (approx. 1200 VA/HP, 1Φ/3Φ). */
function resolveElectrical(elements: Elements, el: BimElement, operator: string): OperatorElectricalSpec {
  if (operator === "manual" || operator === "chain_hoist") {
    return {
      motorized: false,
      voltageV: null,
      phase: null,
      hp: null,
      va: null,
      label: operator === "chain_hoist" ? "Manual chain hoist" : "Manual",
    };
  }
  const voltageV = posNum(elements, el, OHDOOR_PARAM.operatorVoltageV) ?? 120;
  const phase = choiceOf(elements, el, OHDOOR_PARAM.operatorPhase, OPERATOR_PHASES, voltageV >= 208 ? "3" : "1");
  const hp = posNum(elements, el, OHDOOR_PARAM.operatorHp) ?? 0.5;
  const explicitVa = posNum(elements, el, OHDOOR_PARAM.operatorVa);
  const va = explicitVa !== null ? Math.round(explicitVa) : Math.round(hp * 1200);
  return {
    motorized: true,
    voltageV,
    phase,
    hp,
    va,
    label: `${voltageV}V ${phase}Φ · ${hp} HP (${va} VA)`,
  };
}

/** Shared wall-local coordinate frame for 3D bodies, clearance zones, and 2D plan graphics so all three agree. */
export interface OpeningFrame {
  readonly start: Vec2;
  /** Unit vector along the host wall from start to end. */
  readonly u: Vec2;
  /** Unit normal pointing into the interior side (`side` applied). */
  readonly inside: Vec2;
  /** Wall left normal (without `side`), for CCW prism orientation. */
  readonly wallLeft: Vec2;
  /** +1 if interior is wall left normal, -1 if wall right normal. */
  readonly side: 1 | -1;
  /** Clear opening jamb stations along wall, mm. */
  readonly a: number;
  readonly b: number;
  /** Extra rough-opening cut beyond clear opening, mm. */
  readonly cutStart: number;
  readonly cutEnd: number;
  readonly cutAbove: number;
  readonly wallHalfMm: number;
  /** World sill and head elevations, mm. */
  readonly lo: number;
  readonly hi: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly levelId: string;
}

export function openingFrameOf(opening: Opening, elements: Elements, floorOverrideMm?: number): OpeningFrame | null {
  const host = elements[opening.hostId];
  if (host?.kind !== "wall") return null;
  const line = hostLineOf(host, elements);
  if (!line) return null;
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0) || !(opening.width > 0) || !(opening.height > 0)) return null;
  const u: Vec2 = { x: dx / len, y: dy / len };
  const wallLeft: Vec2 = { x: -u.y, y: u.x };
  const side: 1 | -1 = opening.values?.["host.side"] === -1 ? -1 : 1;
  const inside: Vec2 = { x: wallLeft.x * side, y: wallLeft.y * side };
  const fillOffset = openingFillOffsetMm(opening) ?? 0;
  const start: Vec2 = { x: line.start.x + wallLeft.x * fillOffset, y: line.start.y + wallLeft.y * fillOffset };
  const wallHalfMm = (line.widthMm > 0 ? line.widthMm : 200) / 2;
  const a = opening.offset - opening.width / 2;
  const b = opening.offset + opening.width / 2;
  const cut = openingCutOf(opening, elements);
  const level = elementLevel(elements, host);
  const floorMm = floorOverrideMm ?? level?.elevationMm;
  if (floorMm === undefined) return null;
  const lo = floorMm + openingBottomOffsetMm(opening, elements);
  const hi = lo + opening.height;
  return {
    start,
    u,
    inside,
    wallLeft,
    side,
    a,
    b,
    cutStart: cut?.start ?? 0,
    cutEnd: cut?.end ?? 0,
    cutAbove: cut?.above ?? 0,
    wallHalfMm,
    lo,
    hi,
    widthMm: opening.width,
    heightMm: opening.height,
    levelId: level?.id ?? "",
  };
}

/** World point from `(s along wall, d into interior from wall centerline)`. */
export function framePoint(f: OpeningFrame, s: number, dInside: number): Vec2 {
  return {
    x: f.start.x + f.u.x * s + f.inside.x * dInside,
    y: f.start.y + f.u.y * s + f.inside.y * dInside,
  };
}

/** Four counter-clockwise plan corners in world coordinates for `[s0..s1]` along wall and `[d0..d1]` into interior. */
export function frameRectCCW(f: OpeningFrame, s0: number, s1: number, d0: number, d1: number): readonly [Vec2, Vec2, Vec2, Vec2] {
  const sLo = Math.min(s0, s1);
  const sHi = Math.max(s0, s1);
  const dLo = Math.min(d0, d1);
  const dHi = Math.max(d0, d1);
  // If side === +1, u × inside = +1 so (sLo,dLo)->(sHi,dLo)->(sHi,dHi)->(sLo,dHi) is CCW.
  // If side === -1, u × inside = -1 so reverse order keeps CCW winding.
  return f.side > 0
    ? [framePoint(f, sLo, dLo), framePoint(f, sHi, dLo), framePoint(f, sHi, dHi), framePoint(f, sLo, dHi)]
    : [framePoint(f, sLo, dLo), framePoint(f, sLo, dHi), framePoint(f, sHi, dHi), framePoint(f, sHi, dLo)];
}

export interface ResolvedSectionalSpec {
  readonly liftType: SectionalLiftType;
  readonly trackSizeMm: number;
  readonly trackDepthMm: number;
  readonly trackRadiusMm: number;
  readonly highLiftMm: number;
  readonly roofPitchDeg: number;
  readonly sectionCount: number;
  readonly springMount: SpringMount;
  readonly operator: SectionalOperator;
  readonly operatorSide: OperatorSide;
  readonly electrical: OperatorElectricalSpec;
  /** Required headroom above opening head, mm (generic planning default unless overridden). */
  readonly headroomMm: number;
  /** Required backroom from inside wall face, mm (generic planning default unless overridden). */
  readonly backroomMm: number;
  /** Horizontal/sloped track run depth into room from inside wall face, mm (0 for vertical_lift). */
  readonly horizontalTrackDepthMm: number;
  /** Elevation above opening head where vertical track ends and bend begins, mm. */
  readonly verticalTrackRiseAboveHeadMm: number;
  readonly sideroomLeftMm: number;
  readonly sideroomRightMm: number;
  readonly operatorServiceMm: number;
  readonly planningBasis: string;
}

export function resolveSectionalSpec(opening: Opening, elements: Elements): ResolvedSectionalSpec {
  const heightMm = Math.max(600, opening.height);
  const liftType = choiceOf(elements, opening, OHDOOR_PARAM.liftType, SECTIONAL_LIFT_TYPES, "standard");
  const trackSizeMm = posNum(elements, opening, OHDOOR_PARAM.trackSizeMm) ?? (liftType === "standard" ? 51 : 76);
  const trackDepthMm = Math.round(trackSizeMm * 1.25);
  const trackRadiusMm = posNum(elements, opening, OHDOOR_PARAM.trackRadiusMm) ?? 381; // 15 in. default
  const defaultHighLift = liftType === "high_lift" ? Math.min(Math.round(heightMm * 0.4), 1219) : 0;
  const rawHighLift = posNum(elements, opening, OHDOOR_PARAM.highLiftMm);
  const highLiftMm = liftType === "high_lift" || liftType === "follow_roof"
    ? Math.min(heightMm - 150, rawHighLift ?? defaultHighLift)
    : 0;
  const rawPitch = posNum(elements, opening, OHDOOR_PARAM.roofPitchDeg) ?? 15;
  const roofPitchDeg = liftType === "follow_roof" ? Math.max(1, Math.min(45, rawPitch)) : 0;
  const pitchRad = (roofPitchDeg * Math.PI) / 180;
  const sectionCount = Math.max(1, Math.min(32, Math.round(posNum(elements, opening, OHDOOR_PARAM.sectionCount) ?? Math.ceil(heightMm / 450))));
  const defaultOperator: SectionalOperator = liftType === "standard" ? "trolley" : "jackshaft";
  const operator = choiceOf(elements, opening, OHDOOR_PARAM.operator, SECTIONAL_OPERATORS, defaultOperator);
  const operatorSide = choiceOf(elements, opening, OHDOOR_PARAM.operatorSide, OPERATOR_SIDES, "right");
  const springMount = choiceOf(elements, opening, OHDOOR_PARAM.springMount, SPRING_MOUNTS, "front_header");
  const electrical = resolveElectrical(elements, opening, operator);

  // Generic planning defaults (explicitly flagged to verify against project/manufacturer submittal):
  let defaultHeadroomMm: number;
  let defaultBackroomMm: number;
  let verticalTrackRiseAboveHeadMm: number;

  if (liftType === "vertical_lift") {
    verticalTrackRiseAboveHeadMm = heightMm + Math.round(12 * IN);
    defaultHeadroomMm = Math.round(heightMm + 18 * IN);
    defaultBackroomMm = 600;
  } else if (liftType === "high_lift") {
    verticalTrackRiseAboveHeadMm = highLiftMm;
    const minReturn = Math.ceil(trackDepthMm / 2 + trackRadiusMm + heightMm);
    const opDepth = Math.round(Math.max(600, heightMm - highLiftMm + (operator === "trolley" ? 48 : 18) * IN));
    defaultBackroomMm = Math.max(opDepth, minReturn);
    defaultHeadroomMm = Math.round(highLiftMm + trackRadiusMm + 6 * IN);
  } else if (liftType === "follow_roof") {
    verticalTrackRiseAboveHeadMm = highLiftMm;
    const slopedLen = Math.max(600, heightMm - highLiftMm + 18 * IN);
    const horizProj = Math.round(slopedLen * Math.cos(pitchRad) + trackRadiusMm);
    const slopeRise = Math.round(slopedLen * Math.sin(pitchRad));
    defaultBackroomMm = horizProj;
    defaultHeadroomMm = Math.round(highLiftMm + trackRadiusMm + 6 * IN + slopeRise);
  } else {
    // standard
    verticalTrackRiseAboveHeadMm = 0;
    defaultBackroomMm = Math.round(heightMm + (operator === "trolley" ? 48 : 18) * IN);
    defaultHeadroomMm = Math.round(trackRadiusMm + (operator === "trolley" ? 4 : 3) * IN);
  }

  const baseSideMm = Math.round(5.5 * IN); // 140 mm
  const opSideMm = operator === "jackshaft" ? Math.round(8 * IN) : baseSideMm; // 203 mm on jackshaft side
  const defaultLeftSide = operatorSide === "left" ? opSideMm : baseSideMm;
  const defaultRightSide = operatorSide === "right" ? opSideMm : baseSideMm;
  const defaultOpService = operator === "jackshaft" ? Math.round(24 * IN) : operator === "trolley" ? Math.round(18 * IN) : 0;

  const headroomMm = posNum(elements, opening, OHDOOR_PARAM.headroomMm) ?? defaultHeadroomMm;
  const backroomMm = posNum(elements, opening, OHDOOR_PARAM.backroomMm) ?? defaultBackroomMm;
  const sideroomLeftMm = posNum(elements, opening, OHDOOR_PARAM.sideroomLeftMm) ?? defaultLeftSide;
  const sideroomRightMm = posNum(elements, opening, OHDOOR_PARAM.sideroomRightMm) ?? defaultRightSide;
  const operatorServiceMm = posNum(elements, opening, OHDOOR_PARAM.operatorServiceMm) ?? defaultOpService;

  return {
    liftType,
    trackSizeMm,
    trackDepthMm,
    trackRadiusMm,
    highLiftMm,
    roofPitchDeg,
    sectionCount,
    springMount,
    operator,
    operatorSide,
    electrical,
    headroomMm,
    backroomMm,
    horizontalTrackDepthMm: liftType === "vertical_lift" ? 0 : backroomMm,
    verticalTrackRiseAboveHeadMm,
    sideroomLeftMm,
    sideroomRightMm,
    operatorServiceMm,
    planningBasis: textOf(elements, opening, OHDOOR_PARAM.planningBasis, OHDOOR_DEFAULT_BASIS),
  };
}

export interface ResolvedRollingSpec {
  readonly hoodHeightMm: number;
  readonly hoodDepthMm: number;
  readonly guideWidthMm: number;
  readonly guideDepthMm: number;
  readonly slatHeightMm: number;
  readonly operator: RollingOperator;
  readonly operatorSide: OperatorSide;
  readonly electrical: OperatorElectricalSpec;
  readonly headroomMm: number;
  readonly backroomMm: number;
  readonly sideroomLeftMm: number;
  readonly sideroomRightMm: number;
  readonly operatorServiceMm: number;
  readonly planningBasis: string;
}

export function resolveRollingSpec(opening: Opening, elements: Elements): ResolvedRollingSpec {
  const heightMm = Math.max(600, opening.height);
  // Generic planning coil hood sizing by opening height (verify against manufacturer coil chart).
  const defaultHoodH = heightMm <= 3050 ? Math.round(16 * IN) : heightMm <= 4270 ? Math.round(18 * IN) : Math.round(20 * IN);
  const hoodHeightMm = posNum(elements, opening, OHDOOR_PARAM.hoodHeightMm) ?? defaultHoodH;
  const hoodDepthMm = posNum(elements, opening, OHDOOR_PARAM.hoodDepthMm) ?? (hoodHeightMm + 25);
  const guideWidthMm = posNum(elements, opening, OHDOOR_PARAM.guideWidthMm) ?? Math.round(4 * IN);
  const guideDepthMm = posNum(elements, opening, OHDOOR_PARAM.guideDepthMm) ?? Math.round(4 * IN);
  const slatHeightMm = posNum(elements, opening, OHDOOR_PARAM.slatHeightMm) ?? Math.round(3 * IN);
  const operator = choiceOf(elements, opening, OHDOOR_PARAM.operator, ROLLING_OPERATORS, "jackshaft");
  const operatorSide = choiceOf(elements, opening, OHDOOR_PARAM.operatorSide, OPERATOR_SIDES, "right");
  const electrical = resolveElectrical(elements, opening, operator);

  const defaultHeadroomMm = hoodHeightMm + Math.round(6 * IN);
  const defaultBackroomMm = hoodDepthMm + Math.round(6 * IN);
  const plainSideMm = guideWidthMm + Math.round(3 * IN);
  const opSideMm = operator === "manual" ? plainSideMm : guideWidthMm + Math.round(10 * IN);
  const defaultLeftSide = operatorSide === "left" ? opSideMm : plainSideMm;
  const defaultRightSide = operatorSide === "right" ? opSideMm : plainSideMm;
  const defaultOpService = operator === "manual" ? 0 : Math.round(24 * IN);

  return {
    hoodHeightMm,
    hoodDepthMm,
    guideWidthMm,
    guideDepthMm,
    slatHeightMm,
    operator,
    operatorSide,
    electrical,
    headroomMm: posNum(elements, opening, OHDOOR_PARAM.headroomMm) ?? defaultHeadroomMm,
    backroomMm: posNum(elements, opening, OHDOOR_PARAM.backroomMm) ?? defaultBackroomMm,
    sideroomLeftMm: posNum(elements, opening, OHDOOR_PARAM.sideroomLeftMm) ?? defaultLeftSide,
    sideroomRightMm: posNum(elements, opening, OHDOOR_PARAM.sideroomRightMm) ?? defaultRightSide,
    operatorServiceMm: posNum(elements, opening, OHDOOR_PARAM.operatorServiceMm) ?? defaultOpService,
    planningBasis: textOf(elements, opening, OHDOOR_PARAM.planningBasis, OHDOOR_DEFAULT_BASIS),
  };
}

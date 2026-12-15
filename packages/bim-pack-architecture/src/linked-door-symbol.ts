import type { LinkedPlanSymbolInput } from "@permitzip/bim-kernel";

/**
 * Dynamic, configurable 2D plan symbol synthesis for linked IFC doors
 * (`kernel.linked_plan_display` -> `synthesizeSymbol` + `symbolConfig`).
 *
 * Used only when a linked IFC door carries no native 2D `FootPrint`/`Plan`
 * representation (common in 3D-only Revit/ArchiCAD IFC exports). Native 2D
 * curves always take precedence.
 *
 * Geometry is generated in the door's local XY frame (millimetres) aligned to
 * its actual 3D body bounds (`input.localBoundsMm`), and every parameter
 * (swing angle, arc tessellation, leaf style/thickness, jamb width, swing side,
 * default operation, and operation-to-symbol map) is driven by plain-data
 * `symbolConfig` so packs and firm overrides can customize it without touching
 * kernel or IFC-cutter code.
 */

export type LinkedDoorSymbolKind =
  | "single_swing_left"
  | "single_swing_right"
  | "double_swing_left"
  | "double_swing_right"
  | "double_door_single_swing"
  | "double_door_single_swing_opposite_left"
  | "double_door_single_swing_opposite_right"
  | "double_door_double_swing"
  | "swing_fixed_left"
  | "swing_fixed_right"
  | "sliding_to_left"
  | "sliding_to_right"
  | "double_door_sliding"
  | "folding_to_left"
  | "folding_to_right"
  | "double_door_folding"
  | "revolving"
  | "rollingup";

/** Plain-data configuration stored on `LinkedPlanDisplayRow.symbolConfig`. */
export interface LinkedDoorPlanSymbolConfig {
  /** Opening swing angle in degrees (default 90; e.g. 45 or 60 for tighter drafting styles). */
  readonly swingAngleDeg?: number;
  /** Explicit arc segments per 90° sweep; when omitted, computed dynamically from `chordErrorMm`. */
  readonly arcSegments?: number;
  /** Swinging leaf thickness in mm (default 45). */
  readonly leafThicknessMm?: number;
  /** Leaf representation: closed rectangle ("box", default) or single line ("line"). */
  readonly leafStyle?: "box" | "line";
  /** Jamb frame width in mm (default 45; 0 omits jambs). */
  readonly jambWidthMm?: number;
  /** Swing side multiplier in IFC local frame: 1 = +Y (default per IFC4), -1 = -Y. */
  readonly swingSide?: 1 | -1;
  /** Active leaf width fraction for swing + fixed panel doors (default 0.6). */
  readonly activeLeafRatio?: number;
  /**
   * Fallback operation when IFC omits `OperationType` (or sets `NOTDEFINED`).
   * Default `"SINGLE_SWING_LEFT"`. Set to `null` to return `null` and fall back
   * to the door's 3D body projection instead.
   */
  readonly defaultOperation?: string | null;
  /** Custom mapping from upper-case IFC OperationType (or UserDefinedOperationType) tokens to symbol kinds. */
  readonly operationMap?: Readonly<Record<string, LinkedDoorSymbolKind>>;
}

export const DEFAULT_DOOR_OPERATION_SYMBOL_MAP: Readonly<Record<string, LinkedDoorSymbolKind>> = {
  SINGLE_SWING_LEFT: "single_swing_left",
  SINGLE_SWING_RIGHT: "single_swing_right",
  DOUBLE_SWING_LEFT: "double_swing_left",
  DOUBLE_SWING_RIGHT: "double_swing_right",
  DOUBLE_DOOR_SINGLE_SWING: "double_door_single_swing",
  DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT: "double_door_single_swing_opposite_left",
  DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT: "double_door_single_swing_opposite_right",
  DOUBLE_DOOR_DOUBLE_SWING: "double_door_double_swing",
  SWING_FIXED_LEFT: "swing_fixed_left",
  SWING_FIXED_RIGHT: "swing_fixed_right",
  SLIDING_TO_LEFT: "sliding_to_left",
  SLIDING_TO_RIGHT: "sliding_to_right",
  DOUBLE_DOOR_SLIDING: "double_door_sliding",
  FOLDING_TO_LEFT: "folding_to_left",
  FOLDING_TO_RIGHT: "folding_to_right",
  DOUBLE_DOOR_FOLDING: "double_door_folding",
  REVOLVING: "revolving",
  ROLLINGUP: "rollingup",
};

export const DEFAULT_LINKED_DOOR_SYMBOL_CONFIG: Readonly<Required<Omit<LinkedDoorPlanSymbolConfig, "arcSegments" | "operationMap">>> = {
  swingAngleDeg: 90,
  leafThicknessMm: 45,
  leafStyle: "box",
  jambWidthMm: 45,
  swingSide: 1,
  activeLeafRatio: 0.6,
  defaultOperation: "SINGLE_SWING_LEFT",
};

interface ResolvedConfig {
  readonly swingAngleDeg: number;
  readonly arcSegments: number | null;
  readonly leafThicknessMm: number;
  readonly leafStyle: "box" | "line";
  readonly jambWidthMm: number;
  readonly swingSide: 1 | -1;
  readonly activeLeafRatio: number;
  readonly defaultOperation: string | null;
  readonly operationMap: Readonly<Record<string, LinkedDoorSymbolKind>>;
}

const VALID_KINDS = new Set<string>(Object.values(DEFAULT_DOOR_OPERATION_SYMBOL_MAP));

function finitePos(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function resolveConfig(raw: Readonly<Record<string, unknown>> | undefined): ResolvedConfig {
  const swingAngleDeg = clamp(finitePos(raw?.swingAngleDeg, DEFAULT_LINKED_DOOR_SYMBOL_CONFIG.swingAngleDeg), 15, 180);
  const rawArcSegs = raw?.arcSegments;
  const arcSegments = typeof rawArcSegs === "number" && Number.isFinite(rawArcSegs) && rawArcSegs >= 3 ? Math.min(64, Math.round(rawArcSegs)) : null;
  const leafThicknessMm = clamp(finitePos(raw?.leafThicknessMm, DEFAULT_LINKED_DOOR_SYMBOL_CONFIG.leafThicknessMm), 5, 150);
  const leafStyle: "box" | "line" = raw?.leafStyle === "line" ? "line" : "box";
  const rawJamb = raw?.jambWidthMm;
  const jambWidthMm = typeof rawJamb === "number" && Number.isFinite(rawJamb) && rawJamb >= 0 ? Math.min(150, rawJamb) : DEFAULT_LINKED_DOOR_SYMBOL_CONFIG.jambWidthMm;
  const swingSide: 1 | -1 = raw?.swingSide === -1 ? -1 : 1;
  const activeLeafRatio = clamp(finitePos(raw?.activeLeafRatio, DEFAULT_LINKED_DOOR_SYMBOL_CONFIG.activeLeafRatio), 0.2, 0.85);
  const rawDefaultOp = raw?.defaultOperation;
  const defaultOperation =
    rawDefaultOp === null
      ? null
      : typeof rawDefaultOp === "string" && rawDefaultOp.trim().length > 0
        ? rawDefaultOp.trim().toUpperCase()
        : DEFAULT_LINKED_DOOR_SYMBOL_CONFIG.defaultOperation;

  let operationMap: Readonly<Record<string, LinkedDoorSymbolKind>> = DEFAULT_DOOR_OPERATION_SYMBOL_MAP;
  const rawMap = raw?.operationMap;
  if (typeof rawMap === "object" && rawMap !== null && !Array.isArray(rawMap)) {
    const merged: Record<string, LinkedDoorSymbolKind> = { ...DEFAULT_DOOR_OPERATION_SYMBOL_MAP };
    for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
      if (typeof v === "string" && VALID_KINDS.has(v)) {
        merged[k.trim().toUpperCase()] = v as LinkedDoorSymbolKind;
      }
    }
    operationMap = merged;
  }

  return {
    swingAngleDeg,
    arcSegments,
    leafThicknessMm,
    leafStyle,
    jambWidthMm,
    swingSide,
    activeLeafRatio,
    defaultOperation,
    operationMap,
  };
}

function resolveKind(operation: string | undefined, cfg: ResolvedConfig): LinkedDoorSymbolKind | null {
  const token = operation?.trim().toUpperCase();
  if (token && token !== "NOTDEFINED") {
    const exact = cfg.operationMap[token];
    if (exact) return exact;
    if (token.includes("DOUBLE_DOOR") && token.includes("SLIDING")) return "double_door_sliding";
    if (token.includes("SLIDING")) return token.includes("RIGHT") ? "sliding_to_right" : "sliding_to_left";
    if (token.includes("DOUBLE_DOOR") && token.includes("FOLDING")) return "double_door_folding";
    if (token.includes("FOLDING")) return token.includes("RIGHT") ? "folding_to_right" : "folding_to_left";
    if (token.includes("REVOLVING")) return "revolving";
    if (token.includes("ROLLING")) return "rollingup";
    if (token.includes("DOUBLE_DOOR") && token.includes("DOUBLE_SWING")) return "double_door_double_swing";
    if (token.includes("DOUBLE_DOOR")) return "double_door_single_swing";
    if (token.includes("DOUBLE_SWING")) return token.includes("RIGHT") ? "double_swing_right" : "double_swing_left";
    if (token.includes("FIXED")) return token.includes("RIGHT") ? "swing_fixed_right" : "swing_fixed_left";
    if (token.includes("RIGHT")) return "single_swing_right";
    if (token.includes("LEFT") || token.includes("SWING")) return "single_swing_left";
  }
  if (cfg.defaultOperation === null) return null;
  return cfg.operationMap[cfg.defaultOperation] ?? "single_swing_left";
}

interface LocalBasis {
  /** Opening left edge along primary span (u = 0) and width W. */
  readonly u0: number;
  readonly u1: number;
  /** Depth/normal span [n0, n1] (n1 is +normal face, n0 is -normal face). */
  readonly n0: number;
  readonly n1: number;
  /** Map local (u, n) coordinates back to element-local (x, y). */
  readonly toXY: (u: number, n: number) => readonly [number, number];
}

function resolveBasis(input: LinkedPlanSymbolInput): LocalBasis | null {
  const b = input.localBoundsMm;
  const spanX = Number.isFinite(b.maxX - b.minX) ? b.maxX - b.minX : 0;
  const spanY = Number.isFinite(b.maxY - b.minY) ? b.maxY - b.minY : 0;
  const nominalW = Number.isFinite(input.widthMm) && input.widthMm > 0 ? input.widthMm : 0;

  // Standard IFC4 door local frame: X = width along wall, Y = thickness / opening normal (+Y = swing side).
  // Auto-align if an exporter authored the door body rotated 90° in its own local frame.
  const rotatedLocal =
    spanY > 10 &&
    spanY > spanX * 1.5 &&
    (nominalW <= 0 || Math.abs(spanY - nominalW) < Math.abs(spanX - nominalW));

  if (rotatedLocal) {
    const u0 = b.minY;
    const u1 = b.maxY;
    const n0 = b.minX;
    const n1 = b.maxX;
    if (u1 - u0 < 10) return null;
    // u along +Y, n along -X (right-handed 90° CCW turn of (X, Y)).
    return { u0, u1, n0: -n1, n1: -n0, toXY: (u, n) => [-n, u] };
  }

  const u0 = spanX >= 10 ? b.minX : 0;
  const u1 = spanX >= 10 ? b.maxX : nominalW;
  if (!(u1 - u0 >= 10)) return null;
  const n0 = spanY >= 1 ? b.minY : -45;
  const n1 = spanY >= 1 ? b.maxY : 45;
  return { u0, u1, n0, n1, toXY: (u, n) => [u, n] };
}

/** Synthesize flat `[x1, y1, x2, y2, ...]` 2D door plan linework in element-local mm, or `null` to fall back to body mesh. */
export function synthesizeLinkedDoorPlanSymbol(input: LinkedPlanSymbolInput): readonly number[] | null {
  const cfg = resolveConfig(input.config);
  const kind = resolveKind(input.operationType, cfg);
  if (!kind) return null;
  const basis = resolveBasis(input);
  if (!basis) return null;

  const out: number[] = [];
  const seg = (uA: number, nA: number, uB: number, nB: number): void => {
    const a = basis.toXY(uA, nA);
    const b = basis.toXY(uB, nB);
    out.push(a[0], a[1], b[0], b[1]);
  };
  const rect = (uA: number, nA: number, uB: number, nB: number): void => {
    seg(uA, nA, uB, nA);
    seg(uB, nA, uB, nB);
    seg(uB, nB, uA, nB);
    seg(uA, nB, uA, nA);
  };

  const W = basis.u1 - basis.u0;
  const D = Math.max(basis.n1 - basis.n0, 40);
  const nMid = (basis.n0 + basis.n1) / 2;
  const nHalf = Math.max((basis.n1 - basis.n0) / 2, 36);
  const s = cfg.swingSide;
  const nFace = s === 1 ? nMid + nHalf : nMid - nHalf;
  const nBack = s === 1 ? nMid - nHalf : nMid + nHalf;

  const jamb = cfg.jambWidthMm > 0 ? Math.min(cfg.jambWidthMm, W * 0.12) : 0;
  const clearW = Math.max(50, W - 2 * jamb);
  const innerL = basis.u0 + jamb;
  const innerR = basis.u1 - jamb;

  // Flush jamb frames on both sides of the opening.
  if (jamb > 0) {
    rect(basis.u0, nMid - nHalf, innerL, nMid + nHalf);
    rect(innerR, nMid - nHalf, basis.u1, nMid + nHalf);
  }

  const arcStepsFor = (radius: number, sweepRad: number): number => {
    if (cfg.arcSegments !== null) {
      return Math.max(3, Math.min(64, Math.round(cfg.arcSegments * (Math.abs(sweepRad) / (Math.PI / 2)))));
    }
    const err = Math.max(input.chordErrorMm > 0 ? input.chordErrorMm : 5, radius * 1e-4);
    const cosHalf = clamp(1 - err / Math.max(radius, 1), -1, 1);
    const maxStep = Math.max(0.05, 2 * Math.acos(cosHalf));
    return Math.max(6, Math.min(64, Math.ceil(Math.abs(sweepRad) / maxStep)));
  };

  const swingingLeaf = (hingeU: number, hingeN: number, closeDirU: 1 | -1, swingDirN: 1 | -1, leafW: number): void => {
    if (!(leafW > 1)) return;
    const rad = (cfg.swingAngleDeg * Math.PI) / 180;
    const openU = closeDirU * Math.cos(rad);
    const openN = swingDirN * Math.sin(rad);

    if (cfg.leafStyle === "line") {
      seg(hingeU, hingeN, hingeU + openU * leafW, hingeN + openN * leafW);
    } else {
      const t = Math.min(cfg.leafThicknessMm, leafW * 0.25);
      // Inward thickness orthogonal to open leaf, facing toward the opening interior.
      const thickU = closeDirU * Math.sin(rad);
      const thickN = -swingDirN * Math.cos(rad);
      const p0u = hingeU;
      const p0n = hingeN;
      const p1u = p0u + thickU * t;
      const p1n = p0n + thickN * t;
      const p2u = p1u + openU * leafW;
      const p2n = p1n + openN * leafW;
      const p3u = p0u + openU * leafW;
      const p3n = p0n + openN * leafW;
      seg(p0u, p0n, p1u, p1n);
      seg(p1u, p1n, p2u, p2n);
      seg(p2u, p2n, p3u, p3n);
      seg(p3u, p3n, p0u, p0n);
    }

    // Swing arc sweeping from closed leaf tip (theta = 0) to open leaf tip (theta = rad).
    const steps = arcStepsFor(leafW, rad);
    let prevU = hingeU + closeDirU * leafW;
    let prevN = hingeN;
    for (let i = 1; i <= steps; i++) {
      const theta = (rad * i) / steps;
      const nextU = hingeU + closeDirU * leafW * Math.cos(theta);
      const nextN = hingeN + swingDirN * leafW * Math.sin(theta);
      seg(prevU, prevN, nextU, nextN);
      prevU = nextU;
      prevN = nextN;
    }
  };

  const slideArrow = (midU: number, midN: number, dirU: 1 | -1, len: number): void => {
    const half = len / 2;
    const head = Math.min(85, len * 0.32);
    const wing = head * 0.55;
    const tailU = midU - dirU * half;
    const tipU = midU + dirU * half;
    seg(tailU, midN, tipU, midN);
    seg(tipU, midN, tipU - dirU * head, midN + wing);
    seg(tipU, midN, tipU - dirU * head, midN - wing);
  };

  const bifoldPair = (anchorU: number, anchorN: number, dirU: 1 | -1, swingDirN: 1 | -1, spanW: number): void => {
    const segW = spanW / 2;
    const peakN = segW * 0.65 * swingDirN;
    const foldSpan = spanW * 0.78;
    const midU = anchorU + dirU * foldSpan * 0.5;
    const endU = anchorU + dirU * foldSpan;
    seg(anchorU, anchorN, midU, anchorN + peakN);
    seg(midU, anchorN + peakN, endU, anchorN);
    // Remaining closed track guide
    seg(endU, anchorN, anchorU + dirU * spanW, anchorN);
  };

  switch (kind) {
    case "single_swing_left":
      swingingLeaf(innerL, nFace, 1, s, clearW);
      break;
    case "single_swing_right":
      swingingLeaf(innerR, nFace, -1, s, clearW);
      break;
    case "double_swing_left":
      swingingLeaf(innerL, nFace, 1, s, clearW);
      swingingLeaf(innerL, nBack, 1, (s === 1 ? -1 : 1), clearW);
      break;
    case "double_swing_right":
      swingingLeaf(innerR, nFace, -1, s, clearW);
      swingingLeaf(innerR, nBack, -1, (s === 1 ? -1 : 1), clearW);
      break;
    case "double_door_single_swing":
      swingingLeaf(innerL, nFace, 1, s, clearW / 2);
      swingingLeaf(innerR, nFace, -1, s, clearW / 2);
      break;
    case "double_door_single_swing_opposite_left":
      swingingLeaf(innerL, nFace, 1, s, clearW / 2);
      swingingLeaf(innerR, nBack, -1, (s === 1 ? -1 : 1), clearW / 2);
      break;
    case "double_door_single_swing_opposite_right":
      swingingLeaf(innerL, nBack, 1, (s === 1 ? -1 : 1), clearW / 2);
      swingingLeaf(innerR, nFace, -1, s, clearW / 2);
      break;
    case "double_door_double_swing":
      swingingLeaf(innerL, nFace, 1, s, clearW / 2);
      swingingLeaf(innerR, nFace, -1, s, clearW / 2);
      swingingLeaf(innerL, nBack, 1, (s === 1 ? -1 : 1), clearW / 2);
      swingingLeaf(innerR, nBack, -1, (s === 1 ? -1 : 1), clearW / 2);
      break;
    case "swing_fixed_left": {
      const activeW = clearW * cfg.activeLeafRatio;
      const leafT = Math.min(cfg.leafThicknessMm, 36);
      swingingLeaf(innerL, nFace, 1, s, activeW);
      rect(innerL + activeW, nMid - leafT / 2, innerR, nMid + leafT / 2);
      break;
    }
    case "swing_fixed_right": {
      const activeW = clearW * cfg.activeLeafRatio;
      const fixedW = clearW - activeW;
      const leafT = Math.min(cfg.leafThicknessMm, 36);
      swingingLeaf(innerR, nFace, -1, s, activeW);
      rect(innerL, nMid - leafT / 2, innerL + fixedW, nMid + leafT / 2);
      break;
    }
    case "double_door_sliding": {
      const panelW = clearW * 0.27;
      const trackOff = Math.min(nHalf * 0.32, 24) * s;
      const leafT = Math.min(36, D * 0.35);
      const midU = innerL + clearW / 2;
      rect(innerL, nMid - trackOff - leafT / 2, innerL + panelW, nMid - trackOff + leafT / 2);
      rect(innerR - panelW, nMid - trackOff - leafT / 2, innerR, nMid - trackOff + leafT / 2);
      rect(midU - panelW, nMid + trackOff - leafT / 2, midU, nMid + trackOff + leafT / 2);
      rect(midU, nMid + trackOff - leafT / 2, midU + panelW, nMid + trackOff + leafT / 2);
      const arrowLen = Math.min(260, panelW * 0.6);
      slideArrow(midU - panelW * 0.5, nFace + s * 120, -1, arrowLen);
      slideArrow(midU + panelW * 0.5, nFace + s * 120, 1, arrowLen);
      break;
    }
    case "sliding_to_left":
    case "sliding_to_right": {
      const toRight = kind === "sliding_to_right";
      const halfSpan = clearW * 0.54;
      const trackOff = Math.min(nHalf * 0.32, 24) * s;
      const leafT = Math.min(36, D * 0.35);
      const leftTrack = toRight ? trackOff : -trackOff;
      const rightTrack = toRight ? -trackOff : trackOff;
      rect(innerL, nMid + leftTrack - leafT / 2, innerL + halfSpan, nMid + leftTrack + leafT / 2);
      rect(innerR - halfSpan, nMid + rightTrack - leafT / 2, innerR, nMid + rightTrack + leafT / 2);
      const arrowLen = Math.min(300, clearW * 0.25);
      const arrowU = toRight ? innerL + halfSpan * 0.5 : innerR - halfSpan * 0.5;
      slideArrow(arrowU, nFace + s * 120, toRight ? 1 : -1, arrowLen);
      break;
    }
    case "double_door_folding":
      bifoldPair(innerL, nFace, 1, s, clearW / 2);
      bifoldPair(innerR, nFace, -1, s, clearW / 2);
      break;
    case "folding_to_right":
      bifoldPair(innerR, nFace, -1, s, clearW);
      break;
    case "folding_to_left":
      bifoldPair(innerL, nFace, 1, s, clearW);
      break;
    case "revolving": {
      const r = clearW / 2;
      const cu = innerL + r;
      const steps = arcStepsFor(r, Math.PI * 2);
      let prevU = cu + r;
      let prevN = nMid;
      for (let i = 1; i <= steps; i++) {
        const theta = (Math.PI * 2 * i) / steps;
        const nextU = cu + r * Math.cos(theta);
        const nextN = nMid + r * Math.sin(theta);
        seg(prevU, prevN, nextU, nextN);
        prevU = nextU;
        prevN = nextN;
      }
      const d = r * Math.SQRT1_2;
      seg(cu - d, nMid - d, cu + d, nMid + d);
      seg(cu - d, nMid + d, cu + d, nMid - d);
      break;
    }
    case "rollingup": {
      const trackDepth = Math.min(clearW * 0.85, 2200) * s;
      rect(innerL, nMid - 25, innerR, nMid + 25);
      seg(innerL, nFace, innerL, nFace + trackDepth);
      seg(innerR, nFace, innerR, nFace + trackDepth);
      seg(innerL, nFace + trackDepth, innerR, nFace + trackDepth);
      break;
    }
  }

  return out.length >= 4 ? out : null;
}

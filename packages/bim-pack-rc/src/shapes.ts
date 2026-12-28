import { geometryAt, type RunPoint } from "@permitzip/bim-kernel";
import { sweptDiskPathLengthMm, type SweptDiskPath } from "@permitzip/bim-pack/runtime";

/**
 * Pure-TypeScript BS 8666:2020 / ISO 3766 reinforcement bar shape-code geometry engine.
 *
 * Every shape is defined in a local orthonormal bar frame `(originMm, uAxis, vAxis, wAxis)`
 * where `(u, v)` is the primary bend plane and `w = u × v` is the out-of-plane normal
 * (typically the distribution axis). All lengths are millimetres; steel density is 7850 kg/m³.
 *
 * Formulas are derived from first principles and follow BS 8666:2020 / EN 1992-1-1 Table 8.1N
 * minimum mandrel diameter conventions (`4d` for d <= 16 mm, `7d` for d > 16 mm).
 */

export const REBAR_SHAPE_CODES = [
  "00", // Straight bar (A)
  "11", // L-bar 90 deg bend (A, B)
  "12", // L-bar with bob/return (A, B, C)
  "13", // Straight bar with 180 deg hook (A, B)
  "21", // U-bar (A, B, C)
  "25", // Cranked / joggled bar (A, B, C)
  "26", // Offset cranked bar (A, B, C, D)
  "31", // Double-return U / closed C-bar (A, B, C, D)
  "32", // Corner U-bar / hairpin (A, B, C, D)
  "33", // Stepped U / hairpin with unequal legs (A, B, C, D)
  "51", // Closed rectangular link / stirrup (A, B, C, D + hook lap)
  "63", // Diagonal trimmer / haunch bar (A, B, angleDeg)
  "99", // Custom 3D polyline (pointsMm)
] as const;

export type RebarShapeCode = (typeof REBAR_SHAPE_CODES)[number];

export const REBAR_LAYERS = [
  "T1",
  "T2",
  "B1",
  "B2",
  "NF1",
  "NF2",
  "NF3",
  "FF1",
  "FF2",
  "FF3",
  "SF",
  "EF",
  "LINK",
  "TRIMMER",
  "HAUNCH",
  "CORNER",
] as const;

export type RebarLayer = (typeof REBAR_LAYERS)[number];

export const REBAR_SURFACES = ["PLAIN", "TEXTURED"] as const;
export type RebarSurface = (typeof REBAR_SURFACES)[number];

export interface RebarShapeDims {
  readonly A?: number;
  readonly B?: number;
  readonly C?: number;
  readonly D?: number;
  readonly E?: number;
  /** Optional bend angle in degrees for shape 63 / cranked shapes (default 45°). */
  readonly angleDeg?: number;
  /** Optional explicit 3D vertices in local bar frame (mm) for shape code "99". */
  readonly pointsMm?: readonly RunPoint[];
  /** True when shape code "99" closes back to its first point. */
  readonly closed?: boolean;
}

export interface RebarFrame {
  /** Base insertion point of bar index 0 in model millimetres. */
  readonly originMm: RunPoint;
  /** Primary leg direction (unit vector). */
  readonly uAxis: RunPoint;
  /** Secondary bend direction in the bar plane (unit vector orthogonal to uAxis). */
  readonly vAxis: RunPoint;
  /** Distribution direction (unit vector; defaults to uAxis × vAxis). */
  readonly distributionAxis?: RunPoint;
}

export interface RebarBarOverride {
  /** Zero-based index inside the rebar set. */
  readonly index: number;
  /** Translation delta in world millimetres (e.g. moving 3No. BM01 along the slab). */
  readonly deltaMm?: RunPoint;
  /** Optional per-bar layer override (e.g. moving to T2 or B2). */
  readonly layer?: RebarLayer;
  /** Optional per-bar shape dimension override. */
  readonly dimsOverride?: Partial<RebarShapeDims>;
  /** When true, omits this index from the generated bar paths. */
  readonly omitted?: boolean;
}

export interface ExtraRebarBar {
  /** Unique local label for the added bar (e.g. "extra-1"). */
  readonly id: string;
  /** World origin offset from the set's frame origin (mm), or absolute origin when `absoluteOriginMm` is given. */
  readonly offsetMm?: RunPoint;
  readonly absoluteOriginMm?: RunPoint;
  /** Optional layer tag (e.g. "T2" / "B2"). */
  readonly layer?: RebarLayer;
  /** Optional shape dimension override for this added bar. */
  readonly dimsOverride?: Partial<RebarShapeDims>;
}

export interface RebarSetSpec {
  readonly id: string;
  readonly levelId: string;
  /** Concrete host element id (e.g. an `rc.concrete_structure`). */
  readonly hostId?: string;
  /** Optional named concrete region within the host (e.g. "apron", "back_wall", "left_wingwall"). */
  readonly regionId?: string;
  /** Bar mark identifier on drawings & BBS (e.g. "BM01", "BM46"). */
  readonly barMark: string;
  /** Optional stepped suffix label (e.g. "a-j", "a-s", "a-f"). */
  readonly markRange?: string;
  readonly shapeCode: RebarShapeCode;
  /** Nominal bar diameter in millimetres (e.g. 12, 16, 20, 25). */
  readonly diameterMm: number;
  /** Steel grade designation (default "B500B"). */
  /** Imported bars can omit material attributes. Never assign a grade from geometry. */
  readonly steelGrade?: string;
  readonly barSurface?: RebarSurface;
  readonly layer: RebarLayer;
  /** Required concrete cover to outer bar surface in millimetres (e.g. 55, 65, 70). */
  readonly coverMm: number;
  /** Internal bend radius in millimetres (centerline fillet radius = bendRadiusMm + diameterMm / 2). */
  readonly bendRadiusMm?: number;
  /** Shape dimensions at bar index 0 (mm). */
  readonly dims: RebarShapeDims;
  /** Optional shape dimensions at bar index `count - 1` for linearly stepped bars like `(a-j)` / `(a-s)`. */
  readonly dimsEnd?: Partial<RebarShapeDims>;
  readonly frame: RebarFrame;
  /** Number of bars in the base distribution array (>= 1). */
  readonly count: number;
  /** Centre-to-centre bar spacing along `distributionAxis` (mm). */
  readonly spacingMm: number;
  /** Optional shift along `distributionAxis` applied to bar index 0 (mm). */
  readonly startOffsetMm?: number;
  /** When true, mirrors/inverts the bar shape across its local u-axis (e.g. NCR-2 inverted spigot detail). */
  readonly inverted?: boolean;
  /** Per-bar translations, omissions, or dimension overrides (e.g. moving 3No. BM01). */
  readonly barOverrides?: readonly RebarBarOverride[];
  /** Individual bars added to this mark (e.g. adding 1No. BM12 in T2 layer or extra lap bars). */
  readonly extraBars?: readonly ExtraRebarBar[];
  /** Schedule annotations attached to verified imported paths, in path order. */
  readonly importedCuts?: readonly (readonly [suffix: string, layer: RebarLayer | null, lengthMm: number])[];
  /** Optional target bar mark this set must lap with (checked by `rc.lap_length`). */
  readonly lapWithMark?: string;
  /** Only the named additions participate when a lap was declared on addRebarBars. */
  readonly lapExtraIds?: readonly string[];
  /** Optional note or NCR/greenline reference. */
  readonly note?: string;
}

export interface ExpandedRebarBar {
  /** Stable identifier within the set (e.g. "0", "1", "extra:lap-1"). */
  readonly slotId: string;
  /** Effective bar mark with stepped sub-letter if `dimsEnd` is present (e.g. "BM01a"). */
  readonly label: string;
  readonly layer: RebarLayer;
  readonly path: SweptDiskPath;
  readonly cutLengthMm: number;
  readonly massKg: number;
}

const STEEL_DENSITY_KG_PER_M3 = 7850;
const EPS = 1e-6;

function vecLen(v: RunPoint): number {
  return Math.hypot(v.x, v.y, v.z);
}

function vecUnit(v: RunPoint, fallback: RunPoint): RunPoint {
  const l = vecLen(v);
  return l > EPS ? { x: v.x / l, y: v.y / l, z: v.z / l } : fallback;
}

function vecCross(a: RunPoint, b: RunPoint): RunPoint {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vecDot(a: RunPoint, b: RunPoint): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Minimum internal bend radius per BS 8666:2020 / EN 1992-1-1 Table 8.1N:
 * mandrel diameter 4d (radius 2d) for d <= 16 mm, 7d (radius 3.5d) for d > 16 mm.
 */
export function minMandrelRadiusMm(diameterMm: number): number {
  return diameterMm <= 16 ? 2 * diameterMm : 3.5 * diameterMm;
}

/** Centerline fillet radius from internal bend radius and nominal diameter. */
export function centerlineFilletRadiusMm(diameterMm: number, internalBendRadiusMm?: number): number {
  const rInt = internalBendRadiusMm !== undefined && Number.isFinite(internalBendRadiusMm) && internalBendRadiusMm > 0 ? internalBendRadiusMm : minMandrelRadiusMm(diameterMm);
  return rInt + diameterMm / 2;
}

/** Steel mass in kilograms for a round bar of nominal diameter `diameterMm` and length `lengthMm`. */
export function computeBarMassKg(diameterMm: number, lengthMm: number): number {
  if (!(diameterMm > 0 && lengthMm > 0)) return 0;
  const areaM2 = (Math.PI * (diameterMm / 1000) * (diameterMm / 1000)) / 4;
  return areaM2 * (lengthMm / 1000) * STEEL_DENSITY_KG_PER_M3;
}

/** BS 8666 schedule cutting length rounded up to the nearest 25 mm increment. */
export function roundBs8666CutLengthMm(exactLengthMm: number): number {
  if (!(exactLengthMm > 0)) return 0;
  // A trigonometric projection of an exact increment can land a few ULPs
  // above it. A real positive excess (even sub-micron) still rounds up.
  const nearest = Math.round(exactLengthMm / 25) * 25;
  if (Math.abs(exactLengthMm - nearest) <= 4 * Number.EPSILON * exactLengthMm) return nearest;
  return Math.ceil(exactLengthMm / 25) * 25;
}

/**
 * Build the 3D local centerline vertices (in the bar's `(u, v, w)` frame, mm) for a BS 8666 / ISO 3766 shape code.
 * Dimensions `A, B, C, D, E` follow outer-to-outer / centerline leg conventions.
 */
export function buildLocalShapeVertices(
  shapeCode: RebarShapeCode,
  dims: RebarShapeDims,
  diameterMm: number,
  inverted = false,
): { readonly points: readonly RunPoint[]; readonly closed: boolean } {
  const A = Math.max(0, dims.A ?? 0);
  const B = Math.max(0, dims.B ?? 0);
  const C = Math.max(0, dims.C ?? 0);
  const D = Math.max(0, dims.D ?? 0);
  const E = Math.max(0, dims.E ?? 0);
  const vSign = inverted ? -1 : 1;
  const pt = (u: number, v: number, w = 0): RunPoint => ({ x: u, y: v * vSign, z: w });

  switch (shapeCode) {
    case "00": {
      return { points: [pt(0, 0), pt(A, 0)], closed: false };
    }
    case "11": {
      // L-bar: leg A along +u, 90° bend into leg B along +v.
      return { points: [pt(0, 0), pt(A, 0), pt(A, B)], closed: false };
    }
    case "12": {
      // L-bar with return bob C along -u.
      return { points: [pt(0, 0), pt(A, 0), pt(A, B), pt(A - C, B)], closed: false };
    }
    case "13": {
      // Straight bar A with 180° hairpin hook of width B (approx 2*rInt + d) and return leg C (default 5d).
      const hookW = B > 0 ? B : minMandrelRadiusMm(diameterMm) * 2 + diameterMm;
      const hookRet = C > 0 ? C : Math.max(5 * diameterMm, 75);
      return { points: [pt(0, 0), pt(A, 0), pt(A, hookW), pt(A - hookRet, hookW)], closed: false };
    }
    case "21": {
      // U-bar: leg A along +v (or -v -> 0), web B along +u, return leg C along +v.
      return { points: [pt(0, A), pt(0, 0), pt(B, 0), pt(B, C > 0 ? C : A)], closed: false };
    }
    case "25": {
      // Cranked bar: straight A, sloped crank (horizontal B, vertical offset C), straight D (or E).
      const run = B > 0 ? B : C;
      const tail = D > 0 ? D : Math.max(A * 0.5, 200);
      return { points: [pt(0, 0), pt(A, 0), pt(A + run, C), pt(A + run + tail, C)], closed: false };
    }
    case "26": {
      // Double-cranked / joggled bar: A straight, crank (B, C), straight D, optional return E.
      const pts: RunPoint[] = [pt(0, 0), pt(A, 0), pt(A + B, C), pt(A + B + D, C)];
      if (E > 0) pts.push(pt(A + B + D, C + E));
      return { points: pts, closed: false };
    }
    case "31":
    case "32":
    case "33": {
      // Closed U / hairpin / corner bar with inward returns:
      // Return D along +u, leg A down, web B along +u, leg C up, return E (or D) along -u.
      const legC = C > 0 ? C : A;
      const ret1 = D > 0 ? D : Math.max(5 * diameterMm, 100);
      const ret2 = E > 0 ? E : ret1;
      return {
        points: [pt(ret1, A), pt(0, A), pt(0, 0), pt(B, 0), pt(B, legC), pt(B - ret2, legC)],
        closed: false,
      };
    }
    case "51": {
      // Closed rectangular link / stirrup: width A along +u, height B along +v, plus anchoring hook legs C, D.
      // Defaults only fill missing lengths. Never clip an authored leg to
      // the link envelope or silently lengthen it to a design assumption.
      const hook = C > 0 ? C : Math.max(10 * diameterMm, 75);
      const hook2 = D > 0 ? D : Math.min(B * 0.6, hook);
      // Slight w-offset on overlapping hook tail to avoid zero-distance self-intersection.
      const wOff = diameterMm * 1.1;
      return {
        points: [
          pt(hook, 0, 0),
          pt(0, 0, 0),
          pt(0, B, 0),
          pt(A, B, 0),
          pt(A, 0, 0),
          pt(0, 0, wOff),
          pt(0, hook2, wOff),
        ],
        closed: false,
      };
    }
    case "63": {
      // Diagonal trimmer / haunch bar: leg A at `angleDeg` (default 45°), optional return B.
      const rad = ((dims.angleDeg ?? 45) * Math.PI) / 180;
      const endU = A * Math.cos(rad);
      const endV = A * Math.sin(rad);
      const pts: RunPoint[] = [pt(0, 0), pt(endU, endV)];
      if (B > 0) pts.push(pt(endU + B, endV));
      return { points: pts, closed: false };
    }
    case "99": {
      const raw = dims.pointsMm ?? [];
      const mapped = raw.map((p) => ({ x: p.x, y: p.y * vSign, z: p.z }));
      return { points: mapped, closed: Boolean(dims.closed) };
    }
  }
}

function lerpDims(start: RebarShapeDims, end: Partial<RebarShapeDims> | undefined, t: number): RebarShapeDims {
  if (!end || t <= 0) return start;
  const lerp = (a: number | undefined, b: number | undefined): number | undefined => {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return a + (b - a) * t;
  };
  const A = lerp(start.A, end.A);
  const B = lerp(start.B, end.B);
  const C = lerp(start.C, end.C);
  const D = lerp(start.D, end.D);
  const E = lerp(start.E, end.E);
  const angleDeg = lerp(start.angleDeg, end.angleDeg);
  return {
    ...start,
    ...(A !== undefined ? { A } : {}),
    ...(B !== undefined ? { B } : {}),
    ...(C !== undefined ? { C } : {}),
    ...(D !== undefined ? { D } : {}),
    ...(E !== undefined ? { E } : {}),
    ...(angleDeg !== undefined ? { angleDeg } : {}),
  };
}

function mergeDims(base: RebarShapeDims, override?: Partial<RebarShapeDims>): RebarShapeDims {
  if (!override) return base;
  return { ...base, ...override };
}

function resolveBasis(frame: RebarFrame): { readonly u: RunPoint; readonly v: RunPoint; readonly w: RunPoint; readonly dist: RunPoint } {
  const u = vecUnit(frame.uAxis, { x: 1, y: 0, z: 0 });
  // Gram-Schmidt orthogonalize v against u.
  const dotUV = vecDot(frame.vAxis, u);
  const vRaw: RunPoint = {
    x: frame.vAxis.x - dotUV * u.x,
    y: frame.vAxis.y - dotUV * u.y,
    z: frame.vAxis.z - dotUV * u.z,
  };
  const fallbackV: RunPoint = Math.abs(u.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };
  const v = vecUnit(vRaw, fallbackV);
  const w = vecUnit(vecCross(u, v), { x: 0, y: 0, z: 1 });
  const dist = frame.distributionAxis ? vecUnit(frame.distributionAxis, w) : w;
  return { u, v, w, dist };
}

function toWorld(origin: RunPoint, basis: { readonly u: RunPoint; readonly v: RunPoint; readonly w: RunPoint }, local: RunPoint): RunPoint {
  return {
    x: origin.x + basis.u.x * local.x + basis.v.x * local.y + basis.w.x * local.z,
    y: origin.y + basis.u.y * local.x + basis.v.y * local.y + basis.w.y * local.z,
    z: origin.z + basis.u.z * local.x + basis.v.z * local.y + basis.w.z * local.z,
  };
}

function stepLetter(index: number): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  let suffix = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / letters.length)) {
    suffix = letters.charAt((n - 1) % letters.length) + suffix;
  }
  return suffix;
}

/**
 * Expand a `RebarSetSpec` into every individual 3D bar path, cutting length, and steel mass.
 * Handles uniform arrays, linearly stepped sets (`(a-j)` / `(a-s)`), per-bar moves/omissions,
 * extra added bars, and inverted layouts.
 */
export function expandRebarSetBars(spec: RebarSetSpec): readonly ExpandedRebarBar[] {
  const basis = resolveBasis(spec.frame);
  const radiusMm = spec.diameterMm / 2;
  const filletRadiusMm = spec.shapeCode === "00" ? 0 : centerlineFilletRadiusMm(spec.diameterMm, spec.bendRadiusMm);
  function placeBar(local: ReturnType<typeof buildLocalShapeVertices>, origin: RunPoint) {
    const source: SweptDiskPath = {
      pointsMm: local.points,
      radiusMm,
      ...(filletRadiusMm > 0 ? { filletRadiusMm } : {}),
      ...(local.closed ? { closed: true } : {}),
    };
    // Measure before rigid placement. World-coordinate roundoff could push a bar
    // exactly on a 25 mm boundary into the next cutting increment.
    const cutLengthMm = sweptDiskPathLengthMm(source);
    return {
      path: { ...source, pointsMm: local.points.map((p) => toWorld(origin, basis, p)) },
      cutLengthMm,
      massKg: computeBarMassKg(spec.diameterMm, cutLengthMm),
    };
  }
  const startOffset = spec.startOffsetMm ?? 0;
  const overridesByIdx = new Map<number, RebarBarOverride>();
  for (const ov of spec.barOverrides ?? []) overridesByIdx.set(ov.index, ov);

  const out: ExpandedRebarBar[] = [];
  const count = Math.max(0, Math.floor(spec.count));
  const stepped = spec.dimsEnd !== undefined && count > 1;

  for (let i = 0; i < count; i++) {
    const ov = overridesByIdx.get(i);
    if (ov?.omitted) continue;
    const t = count > 1 ? i / (count - 1) : 0;
    const effDims = mergeDims(lerpDims(spec.dims, spec.dimsEnd, t), ov?.dimsOverride);
    const local = buildLocalShapeVertices(spec.shapeCode, effDims, spec.diameterMm, Boolean(spec.inverted));
    if (local.points.length < 2) continue;
    const s = startOffset + i * spec.spacingMm;
    const dx = ov?.deltaMm?.x ?? 0;
    const dy = ov?.deltaMm?.y ?? 0;
    const dz = ov?.deltaMm?.z ?? 0;
    const origin: RunPoint = {
      x: spec.frame.originMm.x + basis.dist.x * s + dx,
      y: spec.frame.originMm.y + basis.dist.y * s + dy,
      z: spec.frame.originMm.z + basis.dist.z * s + dz,
    };
    const { path, cutLengthMm, massKg } = placeBar(local, origin);
    out.push({
      slotId: String(i),
      label: stepped ? `${spec.barMark}${stepLetter(i)}` : spec.barMark,
      layer: ov?.layer ?? spec.layer,
      path,
      cutLengthMm,
      massKg,
    });
  }

  for (const extra of spec.extraBars ?? []) {
    const effDims = mergeDims(spec.dims, extra.dimsOverride);
    const local = buildLocalShapeVertices(spec.shapeCode, effDims, spec.diameterMm, Boolean(spec.inverted));
    if (local.points.length < 2) continue;
    const origin: RunPoint = extra.absoluteOriginMm
      ? extra.absoluteOriginMm
      : {
          x: spec.frame.originMm.x + (extra.offsetMm?.x ?? 0),
          y: spec.frame.originMm.y + (extra.offsetMm?.y ?? 0),
          z: spec.frame.originMm.z + (extra.offsetMm?.z ?? 0),
        };
    const { path, cutLengthMm, massKg } = placeBar(local, origin);
    out.push({
      slotId: `extra:${extra.id}`,
      label: spec.barMark,
      layer: extra.layer ?? spec.layer,
      path,
      cutLengthMm,
      massKg,
    });
  }

  return out;
}

/** Expand a `RebarSetSpec` directly into `SweptDiskPath[]` for 3D rendering and IFC export. */
export function expandRebarSetPaths(spec: RebarSetSpec): readonly SweptDiskPath[] {
  return expandRebarSetBars(spec).map((b) => b.path);
}

export interface RebarCut {
  readonly label: string;
  readonly layer: RebarLayer;
  readonly lengthMm: number;
  readonly bs8666CutLengthMm: number;
  readonly barCount: number;
}

/** One source for stored values, IFC attributes and the live bending schedule. */
export function summarizeRebarSet(spec: RebarSetSpec, importedPaths?: readonly SweptDiskPath[]): {
  readonly barCount: number;
  readonly minCutLengthMm: number;
  readonly maxCutLengthMm: number;
  readonly meanCutLengthMm: number;
  readonly uniformCutLengthMm: number | null;
  readonly cuts: readonly RebarCut[];
  readonly totalLengthMm: number;
  readonly totalMassKg: number;
} {
  const cuts = new Map<string, RebarCut>();
  let barCount = 0;
  let minLen = Infinity;
  let maxLen = 0;
  let totalLen = 0;
  let totalMass = 0;
  function add(label: string, layer: RebarLayer, lengthMm: number, massKg: number) {
    barCount++;
    minLen = Math.min(minLen, lengthMm);
    maxLen = Math.max(maxLen, lengthMm);
    totalLen += lengthMm;
    totalMass += massKg;
    const key = JSON.stringify([label, layer, lengthMm]);
    cuts.set(key, {
      label, layer, lengthMm,
      bs8666CutLengthMm: roundBs8666CutLengthMm(lengthMm),
      barCount: (cuts.get(key)?.barCount ?? 0) + 1,
    });
  }
  if (importedPaths?.length) {
    // Reconstructing arcs after an IFC cycle can leave identical translated
    // bars a few floating-point steps apart. Compare against the shortest
    // member of each group to avoid chaining, never across a cutting boundary.
    const lengths = importedPaths.map(path => sweptDiskPathLengthMm(path));
    const representative = new Map<number, number>();
    let first = -Infinity;
    for (const length of [...new Set(lengths)].sort((a, b) => a - b)) {
      if (length - first > 16 * Number.EPSILON * length ||
          roundBs8666CutLengthMm(first) !== roundBs8666CutLengthMm(length)) first = length;
      representative.set(length, first);
    }
    importedPaths.forEach((path, i) => {
      const length = geometryAt(lengths, i);
      const cut = spec.importedCuts?.[i];
      add(spec.barMark + (cut?.[0] ?? ""), cut?.[1] ?? spec.layer, representative.get(length) ?? length, computeBarMassKg(path.radiusMm * 2, length));
    });
  } else {
    for (const bar of expandRebarSetBars(spec)) add(bar.label, bar.layer, bar.cutLengthMm, bar.massKg);
  }
  return {
    barCount,
    minCutLengthMm: barCount ? minLen : 0,
    maxCutLengthMm: maxLen,
    meanCutLengthMm: barCount ? totalLen / barCount : 0,
    uniformCutLengthMm: barCount && minLen === maxLen ? minLen : null,
    cuts: [...cuts.values()],
    totalLengthMm: totalLen,
    totalMassKg: totalMass,
  };
}

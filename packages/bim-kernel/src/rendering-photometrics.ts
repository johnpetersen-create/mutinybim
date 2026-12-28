/**
 * Trade-agnostic 2D angular photometric distribution model (`azimuth × elevation`
 * candela grid) and pure bilinear symmetry-folding evaluator.
 *
 * Drives 3D spotlight projection cookies in `bim-viewer-3d` and allows any
 * photometric add-on (e.g. LM-63 IES parsers) to pass full asymmetric Type C
 * candela webs without coupling the kernel or viewer to trade-specific types.
 */

export type PhotometricSymmetry = "axial" | "quadrant" | "bilateral" | "asymmetric";

export interface PhotometricDistribution {
  /** Angular symmetry class governing horizontal azimuth folding. */
  readonly symmetry: PhotometricSymmetry;
  /** Vertical polar angles in degrees from nadir (`0°`) toward zenith (`90°` or `180°`), monotonically increasing. */
  readonly verticalAnglesDeg: readonly number[];
  /** Horizontal azimuth planes in degrees (`[0]` axial, `0..90` quadrant, `0..180` bilateral, `0..360` asymmetric). */
  readonly horizontalAnglesDeg: readonly number[];
  /** Candela matrix indexed as `candelaGrid[hIndex][vIndex]`. */
  readonly candelaGrid: readonly (readonly number[])[];
  /** Peak candela value across `candelaGrid` (`> 0` for valid distributions). */
  readonly peakCandela: number;
  /** Optional luminaire C0 azimuth alignment offset in degrees (clockwise in plan). */
  readonly yawOffsetDeg?: number;
  /** Optional tilt angle in degrees from nadir. */
  readonly tiltDeg?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** Wrap any angle in degrees into `[0, 360)`. */
export function wrapAzimuthDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped >= 360 ? 0 : wrapped;
}

/**
 * Fold an azimuth angle in degrees (`[0, 360)`) into the canonical domain of
 * the given `PhotometricSymmetry` and `horizontalAnglesDeg` table.
 */
export function foldPhotometricAzimuthDeg(
  azimuthDeg: number,
  symmetry: PhotometricSymmetry,
  horizontalAnglesDeg: readonly number[],
): number {
  if (horizontalAnglesDeg.length <= 1 || symmetry === "axial") {
    return horizontalAnglesDeg[0] ?? 0;
  }
  const phi = wrapAzimuthDeg(azimuthDeg);
  if (symmetry === "quadrant") {
    // Mirror across 90° and 180° into [0, 90]
    const inHalf = phi > 180 ? 360 - phi : phi;
    return inHalf > 90 ? 180 - inHalf : inHalf;
  }
  if (symmetry === "bilateral") {
    const first = horizontalAnglesDeg[0] ?? 0;
    const last = horizontalAnglesDeg[horizontalAnglesDeg.length - 1] ?? 180;
    // Standard 0..180 bilateral (mirror across 0-180 plane)
    if (first <= 1e-6 && last <= 180 + 1e-6) {
      return phi > 180 ? 360 - phi : phi;
    }
    // 90..270 bilateral (mirror across 90-270 plane)
    if (first >= 90 - 1e-6 && last >= 270 - 1e-6) {
      if (phi < 90) return 180 - phi;
      if (phi > 270) return 540 - phi;
      return phi;
    }
    return phi > 180 ? 360 - phi : phi;
  }
  return phi;
}

function findBracket(angles: readonly number[], target: number): { readonly lo: number; readonly hi: number; readonly t: number } {
  const n = angles.length;
  const first = angles[0];
  const last = angles[n - 1];
  if (n <= 1) return { lo: 0, hi: 0, t: 0 };
  if (first !== undefined && target <= first) return { lo: 0, hi: 0, t: 0 };
  if (last !== undefined && target >= last) return { lo: n - 1, hi: n - 1, t: 0 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const angle = angles[mid];
    if (angle !== undefined && angle <= target) lo = mid;
    else hi = mid;
  }
  const from = angles[lo];
  const to = angles[hi];
  if (from === undefined || to === undefined) return { lo, hi, t: 0 };
  const span = to - from;
  const t = span > 1e-9 ? clamp01((target - from) / span) : 0;
  return { lo, hi, t };
}

/**
 * Normalize and sanitize a 2D photometric distribution, computing `peakCandela`
 * if absent or stale and clamping negative entries to `0`.
 */
export function normalizePhotometricDistribution(
  input: Omit<PhotometricDistribution, "peakCandela"> & { readonly peakCandela?: number },
): PhotometricDistribution {
  const verticalAnglesDeg = input.verticalAnglesDeg.map((v) => (Number.isFinite(v) ? v : 0));
  const horizontalAnglesDeg =
    input.horizontalAnglesDeg.length > 0
      ? input.horizontalAnglesDeg.map((h) => (Number.isFinite(h) ? h : 0))
      : [0];
  let computedPeak = 0;
  const candelaGrid = input.candelaGrid.map((row) =>
    row.map((cd) => {
      const clean = Number.isFinite(cd) && cd > 0 ? cd : 0;
      if (clean > computedPeak) computedPeak = clean;
      return clean;
    }),
  );
  const peakCandela =
    input.peakCandela !== undefined && Number.isFinite(input.peakCandela) && input.peakCandela > 0
      ? Math.max(input.peakCandela, computedPeak)
      : computedPeak;
  return {
    symmetry: input.symmetry,
    verticalAnglesDeg,
    horizontalAnglesDeg,
    candelaGrid,
    peakCandela,
    ...(input.yawOffsetDeg !== undefined && Number.isFinite(input.yawOffsetDeg)
      ? { yawOffsetDeg: input.yawOffsetDeg }
      : {}),
    ...(input.tiltDeg !== undefined && Number.isFinite(input.tiltDeg) ? { tiltDeg: input.tiltDeg } : {}),
  };
}

/**
 * Evaluate a normalized `[0, 1]` relative intensity from a 2D
 * `PhotometricDistribution` at polar angle `verticalDeg` (`0°` = nadir) and
 * horizontal azimuth `azimuthDeg` (degrees around nadir).
 */
export function samplePhotometricDistribution(
  dist: PhotometricDistribution,
  verticalDeg: number,
  azimuthDeg: number,
): number {
  if (
    !Number.isFinite(verticalDeg) ||
    verticalDeg < 0 ||
    dist.peakCandela <= 0 ||
    dist.verticalAnglesDeg.length === 0 ||
    dist.candelaGrid.length === 0
  ) {
    return 0;
  }

  const maxV = dist.verticalAnglesDeg[dist.verticalAnglesDeg.length - 1] ?? 90;
  if (verticalDeg > maxV + 1e-6) return 0;

  const vBracket = findBracket(dist.verticalAnglesDeg, Math.max(0, Math.min(maxV, verticalDeg)));

  const hAngles = dist.horizontalAnglesDeg.length > 0 ? dist.horizontalAnglesDeg : [0];
  const adjustedAz = azimuthDeg - (dist.yawOffsetDeg ?? 0);
  const foldedAz = foldPhotometricAzimuthDeg(adjustedAz, dist.symmetry, hAngles);

  // Handle periodic wrap for asymmetric distributions when last horizontal angle < 360°
  let hLo = 0;
  let hHi = 0;
  let hT = 0;
  const firstH = hAngles[0];
  const lastH = hAngles[hAngles.length - 1];
  if (hAngles.length > 1) {
    if (dist.symmetry === "asymmetric" && lastH !== undefined && foldedAz > lastH && lastH < 360 - 1e-6) {
      hLo = hAngles.length - 1;
      hHi = 0;
      const span = firstH === undefined ? 0 : 360 - lastH + firstH;
      hT = span > 1e-9 ? clamp01((foldedAz - lastH) / span) : 0;
    } else {
      const hb = findBracket(hAngles, foldedAz);
      hLo = hb.lo;
      hHi = hb.hi;
      hT = hb.t;
    }
  }

  const rowLo = dist.candelaGrid[Math.min(hLo, dist.candelaGrid.length - 1)];
  const rowHi = dist.candelaGrid[Math.min(hHi, dist.candelaGrid.length - 1)];
  if (!rowLo || !rowHi) return 0;

  const c00 = Math.max(0, rowLo[Math.min(vBracket.lo, rowLo.length - 1)] ?? 0);
  const c01 = Math.max(0, rowLo[Math.min(vBracket.hi, rowLo.length - 1)] ?? 0);
  const c10 = Math.max(0, rowHi[Math.min(vBracket.lo, rowHi.length - 1)] ?? 0);
  const c11 = Math.max(0, rowHi[Math.min(vBracket.hi, rowHi.length - 1)] ?? 0);

  const v0 = c00 + (c01 - c00) * vBracket.t;
  const v1 = c10 + (c11 - c10) * vBracket.t;
  const candela = v0 + (v1 - v0) * hT;
  return clamp01(candela / dist.peakCandela);
}

/**
 * Compute an azimuth-averaged 1D vertical candela curve from `0°` to `90°`
 * (`sampleCount` evenly spaced points) for compact serialization or legacy
 * axially symmetric fallbacks.
 */
export function extractVerticalCandelaCurve(
  dist: PhotometricDistribution,
  sampleCount = 19,
): readonly number[] {
  const n = Math.max(2, Math.min(91, Math.round(sampleCount)));
  const azSamples = dist.symmetry === "axial" ? [0] : [0, 45, 90, 135, 180, 225, 270, 315];
  const curve: number[] = [];
  for (let i = 0; i < n; i++) {
    const theta = (i / (n - 1)) * 90;
    let sum = 0;
    for (const az of azSamples) {
      sum += samplePhotometricDistribution(dist, theta, az);
    }
    curve.push(Math.round((sum / azSamples.length) * 10000) / 10000);
  }
  return curve;
}

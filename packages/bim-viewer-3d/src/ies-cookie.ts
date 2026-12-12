import * as THREE from "three";
import { samplePhotometricDistribution, type PhotometricDistribution } from "@permitzip/bim-kernel";

const IES_COOKIE_SIZE = 128;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Evaluate a normalized `[0, 1]` photometric spotlight projection cookie at
 * texture coordinates `(u, v)` in `[0, 1]²`.
 *
 * When `candelaCurve` is provided, values are treated as evenly spaced vertical
 * IES candela samples from `0°` (nadir) to `90°` (horizontal), normalized by
 * peak candela and linearly interpolated by cone angle with a smooth penumbra
 * aperture taper near the rim (`r -> 1`).
 */
export function sampleIesCookieAlpha(
  u: number,
  v: number,
  beamAngleDeg: number,
  penumbra: number,
  candelaCurve?: readonly number[],
): number {
  const dx = u * 2 - 1;
  const dy = v * 2 - 1;
  const r = Math.hypot(dx, dy);
  if (!Number.isFinite(r) || r >= 1) return 0;

  const clampedBeam = Math.max(10, Math.min(180, Number.isFinite(beamAngleDeg) ? beamAngleDeg : 60));
  const clampedPenumbra = clamp01(penumbra);
  const halfFieldDeg = Math.min(90, clampedBeam * 0.5);
  const thetaDeg = r * halfFieldDeg;

  const edgeStart = Math.max(0.05, 1 - Math.max(0.12, clampedPenumbra * 0.8));
  const edgeFade = 1 - smoothstep(edgeStart, 1.0, r);

  if (candelaCurve && candelaCurve.length > 0) {
    let maxCd = 0;
    for (let i = 0; i < candelaCurve.length; i++) {
      const val = candelaCurve[i] ?? 0;
      if (Number.isFinite(val) && val > maxCd) maxCd = val;
    }
    if (maxCd <= 0) return 0;

    let sampled: number;
    if (candelaCurve.length === 1) {
      sampled = Math.max(0, candelaCurve[0] ?? 0) / maxCd;
    } else {
      const t = clamp01(thetaDeg / 90);
      const scaled = t * (candelaCurve.length - 1);
      const lo = Math.floor(scaled);
      const hi = Math.min(candelaCurve.length - 1, lo + 1);
      const frac = scaled - lo;
      const v0 = Math.max(0, candelaCurve[lo] ?? 0);
      const v1 = Math.max(0, candelaCurve[hi] ?? 0);
      sampled = (v0 + (v1 - v0) * frac) / maxCd;
    }
    return clamp01(sampled * edgeFade);
  }

  // Cosine-power photometric core + subtle optical scallop roll-off
  const halfRad = (halfFieldDeg * Math.PI) / 180;
  const thetaRad = r * halfRad;
  const cosTheta = Math.max(0, Math.cos(thetaRad));
  const beamFactor = Math.max(0.15, Math.cos(halfRad * 0.62));
  const exponent = Math.max(1.25, Math.min(20, Math.log(0.5) / Math.log(beamFactor)));
  const core = Math.pow(cosTheta, exponent);
  // Subtle axial lensing falloff so center stays crisp and outer pool tapers smoothly
  const radialFalloff = 1 - smoothstep(0.0, 1.0, r) * (0.18 + 0.28 * clampedPenumbra);

  return clamp01(core * radialFalloff * edgeFade);
}

/**
 * Build a deterministic `128×128` RGBA `THREE.DataTexture` projective light
 * cookie for `THREE.SpotLight.map`, encoding cosine-power + optional IES
 * vertical candela curve falloff.
 */
export function buildIesSpotTexture(
  beamAngleDeg: number,
  penumbra: number,
  candelaCurve?: readonly number[],
): THREE.DataTexture {
  const size = IES_COOKIE_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const intensity = sampleIesCookieAlpha(u, v, beamAngleDeg, penumbra, candelaCurve);
      const byte = Math.max(0, Math.min(255, Math.round(intensity * 255)));
      const idx = (y * size + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Evaluate a normalized `[0, 1]` true 2D (azimuth × elevation) photometric
 * spotlight projection cookie at texture coordinates `(u, v)` in `[0, 1]²`.
 * Preserves asymmetric wall-wash, bilateral batwing, and Type-II/III roadway
 * lobes directly from a kernel `PhotometricDistribution`.
 */
export function sampleIesCookieAlpha2d(
  u: number,
  v: number,
  beamAngleDeg: number,
  penumbra: number,
  distribution: PhotometricDistribution,
): number {
  const dx = u * 2 - 1;
  const dy = v * 2 - 1;
  const r = Math.hypot(dx, dy);
  if (!Number.isFinite(r) || r >= 1) return 0;

  const clampedBeam = Math.max(10, Math.min(180, Number.isFinite(beamAngleDeg) ? beamAngleDeg : 60));
  const clampedPenumbra = clamp01(penumbra);
  const halfFieldDeg = Math.min(90, clampedBeam * 0.5);
  const thetaDeg = r * halfFieldDeg;
  const azimuthDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

  const edgeStart = Math.max(0.05, 1 - Math.max(0.12, clampedPenumbra * 0.8));
  const edgeFade = 1 - smoothstep(edgeStart, 1.0, r);
  const sampled = samplePhotometricDistribution(distribution, thetaDeg, azimuthDeg);
  return clamp01(sampled * edgeFade);
}

/**
 * Build a deterministic `128×128` RGBA `THREE.DataTexture` 2D photometric
 * spotlight cookie encoding both elevation (`theta`) and horizontal azimuth
 * (`phi`) from a full `PhotometricDistribution` candela web.
 */
export function buildIesSpotTexture2d(
  beamAngleDeg: number,
  penumbra: number,
  distribution: PhotometricDistribution,
): THREE.DataTexture {
  const size = IES_COOKIE_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const intensity = sampleIesCookieAlpha2d(u, v, beamAngleDeg, penumbra, distribution);
      const byte = Math.max(0, Math.min(255, Math.round(intensity * 255)));
      const idx = (y * size + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

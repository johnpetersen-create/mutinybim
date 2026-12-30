// SPDX-License-Identifier: Apache-2.0

import {
  computeSolarPosition,
  extractModelAnalyticalBoundaries,
  isLiveElement,
  pointInPolygon2D,
  siteOf,
  spatialOcclusionOf,
  type AnalyticalSurface,
  type ModelState,
  type SpatialOcclusionIndex,
  type Vec3,
} from "@permitzip/bim-kernel";
import type {
  HourlyWeatherPoint,
  HourlyWeatherSeries,
  PvArraySpec,
  PvConfig,
  ResolvedPvArray,
} from "./types";

/**
 * Deterministic rooftop PV array extraction from BIM geometry, 3D ray-cast shading
 * transmittance, Hay-Davies tilted plane-of-array (POA) irradiance transposition,
 * NOCT/Faiman cell temperature derating, and inverter efficiency/clipping.
 */

const DEG_TO_RAD = Math.PI / 180;
const SOLAR_CONSTANT_W_PER_M2 = 1367;
const DEFAULT_MODULE_EFFICIENCY = 0.21;
const DEFAULT_DC_AC_RATIO = 1.2;
const DEFAULT_INVERTER_EFFICIENCY = 0.96;
const DEFAULT_SYSTEM_LOSS = 0.14;
const DEFAULT_TEMP_COEFF = -0.0035;
const DEFAULT_NOCT_C = 45;
const DEFAULT_ROOF_UTILIZATION = 0.65;
const DEFAULT_FLAT_ROOF_TILT_DEG = 10;
const LIFT_MM = 80;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function norm360(deg: number): number {
  const m = ((deg % 360) + 360) % 360;
  return m === 360 ? 0 : m;
}

function roundN(v: number, digits = 3): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function centroidOf(vertices: readonly Vec3[]): Point3 {
  if (vertices.length === 0) return { x: 0, y: 0, z: 0 };
  let x = 0;
  let y = 0;
  let z = 0;
  for (const v of vertices) {
    x += v[0];
    y += v[1];
    z += v[2];
  }
  return { x: x / vertices.length, y: y / vertices.length, z: z / vertices.length };
}

/** Sample centroid + 4 inset corner points so partial rooftop shading is captured accurately. */
function samplePointsOnSurface(surface: AnalyticalSurface): readonly Point3[] {
  const c = centroidOf(surface.verticesMm);
  const out: Point3[] = [c];
  if (surface.verticesMm.length >= 3) {
    const step = Math.max(1, Math.floor(surface.verticesMm.length / 4));
    for (let i = 0; i < surface.verticesMm.length && out.length < 5; i += step) {
      const v = surface.verticesMm[i];
      if (!v) continue;
      out.push({
        x: c.x + (v[0] - c.x) * 0.55,
        y: c.y + (v[1] - c.y) * 0.55,
        z: c.z + (v[2] - c.z) * 0.55,
      });
    }
  }
  return out;
}

function computeShadeReach(index: SpatialOcclusionIndex) {
  let top = -Infinity;
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let back = -Infinity;
  for (const o of index.walls) {
    top = Math.max(top, o.zMax);
    left = Math.min(left, o.minX);
    right = Math.max(right, o.maxX);
    bottom = Math.min(bottom, o.minY);
    back = Math.max(back, o.maxY);
  }
  for (const o of index.columns) {
    top = Math.max(top, o.zMax);
    left = Math.min(left, o.minX);
    right = Math.max(right, o.maxX);
    bottom = Math.min(bottom, o.minY);
    back = Math.max(back, o.maxY);
  }
  for (const o of index.slabs) {
    top = Math.max(top, o.zTop);
    left = Math.min(left, o.minX);
    right = Math.max(right, o.maxX);
    bottom = Math.min(bottom, o.minY);
    back = Math.max(back, o.maxY);
  }
  if (!Number.isFinite(top)) return () => 0;
  const exit = (a: number, d: number, lo: number, hi: number) =>
    d === 0 ? Infinity : ((d > 0 ? hi + 1000 : lo - 1000) - a) / d;
  return (p: Point3, dx: number, dy: number, dz: number) =>
    Math.min((top + 1000 - p.z) / dz, exit(p.x, dx, left, right), exit(p.y, dy, bottom, back));
}

/**
 * Computes monthly x 24h shading lookup table (12 x 24 = 288 sun positions on the 21st of each month)
 * for a roof surface using `SpatialOcclusionIndex.rayTransmittance`, lifting sample points above
 * the roof normal so the roof does not self-occlude.
 */
function buildMonthlyHourlyShadingTable(
  samples: readonly Point3[],
  normal: Vec3,
  shade: SpatialOcclusionIndex,
  reach: (p: Point3, dx: number, dy: number, dz: number) => number,
  weather: HourlyWeatherSeries,
): Float64Array {
  const table = new Float64Array(12 * 24);
  table.fill(1);
  if (samples.length === 0) return table;

  const repDays = [21, 52, 80, 111, 141, 172, 202, 233, 264, 294, 325, 355] as const;
  const lifted = samples.map((p) => {
    // Space analytical roof surfaces sit at the underside of the roof deck/slab.
    // Mount PV sample points above the host roof slab's exterior top surface so the
    // roof assembly never self-occludes its own rooftop array.
    let mountZ = p.z;
    for (const slab of shade.slabs) {
      if (slab.isCeiling) continue;
      if (p.x < slab.minX || p.x > slab.maxX || p.y < slab.minY || p.y > slab.maxY) continue;
      if (slab.zBottom > p.z + 600 || slab.zTop < p.z - 600) continue;
      if (
        pointInPolygon2D(p.x, p.y, slab.outline) &&
        !slab.holes.some((h) => pointInPolygon2D(p.x, p.y, h))
      ) {
        if (slab.zTop > mountZ) mountZ = slab.zTop;
      }
    }
    return {
      x: p.x + normal[0] * LIFT_MM,
      y: p.y + normal[1] * LIFT_MM,
      z: mountZ + Math.max(LIFT_MM, normal[2] * LIFT_MM),
    };
  });

  for (let m = 0; m < 12; m += 1) {
    const doy = repDays[m] ?? 172;
    for (let h = 1; h <= 24; h += 1) {
      const sun = computeSolarPosition({
        latitudeDeg: weather.latitudeDeg,
        longitudeDeg: weather.longitudeDeg,
        timeZoneOffsetHours: weather.timeZoneOffsetHours,
        dayOfYear: doy,
        localTimeHours: h - 0.5,
        trueNorthDeg: weather.trueNorthDeg,
      });
      if (sun.altitudeDeg <= 1) continue;
      const [dx, dy, dz] = sun.directionModel;
      let sum = 0;
      for (const p of lifted) {
        const far = reach(p, dx, dy, dz);
        if (far <= 0) {
          sum += 1;
        } else {
          sum += shade.rayTransmittance(
            p.x,
            p.y,
            p.z,
            p.x + dx * far,
            p.y + dy * far,
            p.z + dz * far,
            { includeCeilings: false },
          );
        }
      }
      table[m * 24 + (h - 1)] = clamp(sum / lifted.length, 0, 1);
    }
  }
  return table;
}

function polygonAreaM2(outline: readonly { readonly x: number; readonly y: number }[]): number {
  if (outline.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < outline.length; i += 1) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (!a || !b) continue;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5 * 1e-6;
}

interface InternalPvArray {
  readonly spec: ResolvedPvArray;
  readonly shadingTable?: Float64Array;
  readonly hourlyShading?: readonly number[];
  readonly constantShading?: number;
}

export interface ExtractedPvArrays {
  readonly roofAreaM2: number;
  readonly arrays: readonly InternalPvArray[];
  readonly warnings: readonly string[];
}

function resolveArraySpec(
  raw: PvArraySpec,
  index: number,
  config: PvConfig,
  scaleFactor = 1,
): InternalPvArray {
  const moduleEfficiency = clamp(raw.moduleEfficiency ?? config.moduleEfficiency ?? DEFAULT_MODULE_EFFICIENCY, 0.05, 0.45);
  const tiltDeg = clamp(raw.tiltDeg, 0, 90);
  const azimuthTrueDeg = norm360(raw.azimuthTrueDeg);
  const packingFactor = clamp(raw.packingFactor ?? (tiltDeg < 3 ? 0.55 : 0.75), 0.1, 1.0);
  const areaM2 = raw.areaM2 !== undefined && raw.areaM2 > 0
    ? raw.areaM2
    : raw.ratedDcKw !== undefined && raw.ratedDcKw > 0
      ? raw.ratedDcKw / (moduleEfficiency * packingFactor)
      : 0;
  const baseRatedDcKw = raw.ratedDcKw !== undefined
    ? Math.max(0, raw.ratedDcKw)
    : Math.max(0, areaM2 * packingFactor * moduleEfficiency);
  const ratedDcKw = baseRatedDcKw * scaleFactor;
  const dcAcRatio = clamp(raw.dcAcRatio ?? config.dcAcRatio ?? DEFAULT_DC_AC_RATIO, 0.8, 2.0);
  const ratedAcKw = ratedDcKw > 0 ? ratedDcKw / dcAcRatio : 0;
  const inverterEfficiency = clamp(raw.inverterEfficiency ?? config.inverterEfficiency ?? DEFAULT_INVERTER_EFFICIENCY, 0.7, 0.995);
  const systemLossFraction = clamp(raw.systemLossFraction ?? config.systemLossFraction ?? DEFAULT_SYSTEM_LOSS, 0, 0.6);
  const tempCoeffPerC = clamp(raw.tempCoeffPerC ?? config.tempCoeffPerC ?? DEFAULT_TEMP_COEFF, -0.01, 0);
  const noctC = clamp(raw.noctC ?? config.noctC ?? DEFAULT_NOCT_C, 30, 65);
  const skyViewFactor = clamp(raw.skyViewFactor ?? 1.0, 0.1, 1.0);

  let shadingSource: ResolvedPvArray["shadingSource"] = "unshaded";
  let meanShading = 1;
  if (raw.hourlyShadingFactors && raw.hourlyShadingFactors.length > 0) {
    shadingSource = "hourly_override";
    let sum = 0;
    for (const f of raw.hourlyShadingFactors) sum += clamp(f, 0, 1);
    meanShading = sum / raw.hourlyShadingFactors.length;
  } else if (raw.shadingFactor !== undefined) {
    shadingSource = "constant_override";
    meanShading = clamp(raw.shadingFactor, 0, 1);
  }

  return {
    spec: {
      id: raw.id ?? `pv-array-${index + 1}`,
      label: raw.label ?? `PV Array ${index + 1}`,
      areaM2: roundN(areaM2, 2),
      ratedDcKw: roundN(ratedDcKw, 3),
      ratedAcKw: roundN(ratedAcKw, 3),
      tiltDeg: roundN(tiltDeg, 1),
      azimuthTrueDeg: roundN(azimuthTrueDeg, 1),
      moduleEfficiency,
      dcAcRatio,
      inverterEfficiency,
      systemLossFraction,
      tempCoeffPerC,
      noctC,
      meanShadingTransmittance: roundN(meanShading, 3),
      skyViewFactor,
      shadingSource,
      ...(raw.sourceSurfaceId ? { sourceSurfaceId: raw.sourceSurfaceId } : {}),
      ...(raw.sourceElementId ? { sourceElementId: raw.sourceElementId } : {}),
    },
    ...(raw.hourlyShadingFactors ? { hourlyShading: raw.hourlyShadingFactors } : {}),
    ...(raw.shadingFactor !== undefined ? { constantShading: clamp(raw.shadingFactor, 0, 1) } : {}),
  };
}

/**
 * Resolves caller-provided explicit PV arrays without needing a BIM model.
 */
export function resolveExplicitPvArrays(
  specs: readonly PvArraySpec[],
  config: PvConfig = {},
): ExtractedPvArrays {
  if (config.enabled === false || specs.length === 0) {
    return { roofAreaM2: 0, arrays: [], warnings: [] };
  }
  const rawArrays = specs.map((a, idx) => resolveArraySpec(a, idx, config, 1));
  const totalDc = rawArrays.reduce((s, a) => s + a.spec.ratedDcKw, 0);
  const scale =
    config.scaleRatedDcKw !== undefined && totalDc > 0
      ? Math.max(0, config.scaleRatedDcKw) / totalDc
      : 1;
  const arrays = scale === 1 ? rawArrays : specs.map((a, idx) => resolveArraySpec(a, idx, config, scale));
  const roofAreaM2 = arrays.reduce((s, a) => s + a.spec.areaM2, 0);
  return { roofAreaM2: roundN(roofAreaM2, 2), arrays, warnings: [] };
}

/**
 * Extracts rooftop PV arrays from the BIM model's exterior roof surfaces (with 3D
 * ray-cast shading) or resolves caller-provided explicit PV arrays.
 */
export function extractModelPvArrays(
  model: ModelState,
  weather: HourlyWeatherSeries,
  config: PvConfig = {},
): ExtractedPvArrays {
  return prepareModelPvExtraction(model, weather)(config);
}

interface RoofShade {
  readonly table: Float64Array;
  readonly mean: number;
}

/** One immutable model and weather series per comparison. Only the roof faces
 * and shade rays are shared. Each scenario resolves its own panels and ratings. */
export function prepareModelPvExtraction(model: ModelState, weather: HourlyWeatherSeries) {
  let roofs: readonly AnalyticalSurface[] | undefined;
  let shade: SpatialOcclusionIndex | undefined;
  let reach: ReturnType<typeof computeShadeReach> | undefined;
  const bySurface = new Map<AnalyticalSurface, RoofShade>();
  function exteriorRoofs() {
    roofs ??= extractModelAnalyticalBoundaries(model).spaces.flatMap((space) =>
      space.surfaces.filter((s) => s.category === "roof" && s.adjacency.kind === "outside" && s.netAreaM2 > 0.5));
    return roofs;
  }
  function shadeOf(surface: AnalyticalSurface): RoofShade {
    const existing = bySurface.get(surface);
    if (existing) return existing;
    shade ??= spatialOcclusionOf(model);
    reach ??= computeShadeReach(shade);
    const table = buildMonthlyHourlyShadingTable(samplePointsOnSurface(surface), surface.normal, shade, reach, weather);
    const sum = table.reduce((total, value) => total + Math.min(1, value), 0);
    const result = { table, mean: table.length ? sum / table.length : 1 };
    bySurface.set(surface, result);
    return result;
  }
  return (config: PvConfig): ExtractedPvArrays => extractPvArrays(model, weather, config, exteriorRoofs, shadeOf);
}

function extractPvArrays(
  model: ModelState,
  weather: HourlyWeatherSeries,
  config: PvConfig,
  getRoofs: () => readonly AnalyticalSurface[],
  shadeOf: (surface: AnalyticalSurface) => RoofShade,
): ExtractedPvArrays {
  const warnings: string[] = [];
  if (config.enabled === false) {
    return { roofAreaM2: 0, arrays: [], warnings };
  }

  const defaultAzimuth =
    config.defaultFlatRoofAzimuthTrueDeg ?? (weather.latitudeDeg < 0 ? 0 : 180);
  const defaultFlatTilt = config.defaultFlatRoofTiltDeg ?? DEFAULT_FLAT_ROOF_TILT_DEG;
  const utilization = clamp(config.roofUtilizationFraction ?? DEFAULT_ROOF_UTILIZATION, 0.05, 1.0);
  const moduleEfficiency = clamp(config.moduleEfficiency ?? DEFAULT_MODULE_EFFICIENCY, 0.05, 0.45);
  const useModelShading = config.useModelShading !== false;

  // Caller provided explicit array specs
  if (config.arrays && config.arrays.length > 0) {
    return resolveExplicitPvArrays(config.arrays, config);
  }

  const exteriorRoofs = getRoofs();
  const site = siteOf(model);
  const trueNorthDeg = weather.trueNorthDeg ?? site.trueNorthDeg ?? 0;

  const built: InternalPvArray[] = [];
  let totalRoofAreaM2 = 0;

  if (exteriorRoofs.length > 0) {
    for (const [idx, surf] of exteriorRoofs.entries()) {
      totalRoofAreaM2 += surf.netAreaM2;
      const isFlat = surf.tiltDeg < 3;
      const tiltDeg = isFlat ? defaultFlatTilt : clamp(surf.tiltDeg, 0, 90);
      const azimuthTrueDeg = isFlat
        ? norm360(defaultAzimuth)
        : norm360(surf.azimuthDeg - trueNorthDeg);
      const packingFactor = utilization;
      const ratedDcKw = surf.netAreaM2 * packingFactor * moduleEfficiency;

      const shading = useModelShading ? shadeOf(surf) : undefined;
      const resolved = resolveArraySpec(
        {
          id: `roof-pv-${idx + 1}`,
          label: `Roof ${surf.sourceElementId ?? surf.id}`,
          areaM2: surf.netAreaM2,
          packingFactor,
          moduleEfficiency,
          ratedDcKw,
          tiltDeg,
          azimuthTrueDeg,
          sourceSurfaceId: surf.id,
          ...(surf.sourceElementId ? { sourceElementId: String(surf.sourceElementId) } : {}),
        },
        idx,
        config,
        1,
      );

      built.push({
        spec: {
          ...resolved.spec,
          meanShadingTransmittance: roundN(shading?.mean ?? 1, 3),
          shadingSource: shading ? "model_3d_raycast" : "unshaded",
        },
        ...(shading ? { shadingTable: shading.table } : {}),
      });
    }
  } else {
    // Fallback: inspect live architectural roof elements or roof-role slabs directly
    for (const el of Object.values(model.elements)) {
      if (!isLiveElement(el)) continue;
      const isArchRoof = el.kind === "architecture.roof";
      const isRoofSlab =
        el.kind === "slab" &&
        typeof (el as { readonly role?: string }).role === "string" &&
        (el as { readonly role?: string }).role?.toLowerCase().includes("roof");
      if (!isArchRoof && !isRoofSlab) continue;
      const outline = "outline" in el && Array.isArray((el as { readonly outline?: unknown }).outline)
        ? ((el as { readonly outline: readonly { readonly x: number; readonly y: number }[] }).outline)
        : [];
      const areaM2 = polygonAreaM2(outline);
      if (areaM2 < 0.5) continue;
      totalRoofAreaM2 += areaM2;
      const idx = built.length;
      built.push(
        resolveArraySpec(
          {
            id: `roof-pv-${idx + 1}`,
            label: `Roof ${el.id}`,
            areaM2,
            packingFactor: utilization,
            moduleEfficiency,
            tiltDeg: defaultFlatTilt,
            azimuthTrueDeg: norm360(defaultAzimuth),
            sourceElementId: String(el.id),
          },
          idx,
          config,
          1,
        ),
      );
    }
    if (built.length === 0) {
      warnings.push("No exterior roof surfaces were found in the model; rooftop PV capacity is 0 kW unless explicit pv.arrays are supplied.");
    }
  }

  // Optional capacity scaling (e.g. for sizing sweeps)
  if (config.scaleRatedDcKw !== undefined && built.length > 0) {
    const target = Math.max(0, config.scaleRatedDcKw);
    const totalDc = built.reduce((s, a) => s + a.spec.ratedDcKw, 0);
    const scale = totalDc > 0 ? target / totalDc : 0;
    const scaled = built.map((item) => {
      const ratedDcKw = roundN(item.spec.ratedDcKw * scale, 3);
      const ratedAcKw = roundN(ratedDcKw / item.spec.dcAcRatio, 3);
      return {
        ...item,
        spec: {
          ...item.spec,
          ratedDcKw,
          ratedAcKw,
        },
      };
    });
    return { roofAreaM2: roundN(totalRoofAreaM2, 2), arrays: scaled, warnings };
  }

  return { roofAreaM2: roundN(totalRoofAreaM2, 2), arrays: built, warnings };
}

export interface HourlyPvGenerationResult {
  readonly arrays: readonly ResolvedPvArray[];
  readonly totalDcKw: number;
  readonly totalAcKw: number;
  readonly pvDcPotentialKw: Float64Array;
  readonly pvAcKw: Float64Array;
  readonly inverterClippingKw: Float64Array;
  readonly totalDcPotentialKwh: number;
  readonly totalAcGenerationKwh: number;
  readonly totalClippingKwh: number;
}

/**
 * Computes deterministic hourly Plane-of-Array (POA) irradiance, cell temperature,
 * DC generation, inverter efficiency, and AC clipping across all PV arrays.
 */
export function simulateHourlyPvGeneration(
  weather: HourlyWeatherSeries,
  arrays: readonly InternalPvArray[],
  opts?: { readonly windCooling?: boolean },
): HourlyPvGenerationResult {
  const n = weather.points.length;
  const pvDcPotentialKw = new Float64Array(n);
  const pvAcKw = new Float64Array(n);
  const inverterClippingKw = new Float64Array(n);
  const windCooling = opts?.windCooling !== false;

  if (arrays.length === 0 || n === 0) {
    return {
      arrays: [],
      totalDcKw: 0,
      totalAcKw: 0,
      pvDcPotentialKw,
      pvAcKw,
      inverterClippingKw,
      totalDcPotentialKwh: 0,
      totalAcGenerationKwh: 0,
      totalClippingKwh: 0,
    };
  }

  // Precompute solar position per timestep (shared across all arrays on the roof)
  const cosZenith = new Float64Array(n);
  const sinZenith = new Float64Array(n);
  const sunAzRad = new Float64Array(n);
  const etrNormal = new Float64Array(n);

  for (let t = 0; t < n; t += 1) {
    const pt = weather.points[t] as HourlyWeatherPoint;
    if (pt.ghiWPerM2 <= 0 && pt.dniWPerM2 <= 0 && pt.dhiWPerM2 <= 0) continue;
    const sun = computeSolarPosition({
      latitudeDeg: weather.latitudeDeg,
      longitudeDeg: weather.longitudeDeg,
      timeZoneOffsetHours: weather.timeZoneOffsetHours,
      dayOfYear: pt.dayOfYear,
      localTimeHours: pt.hour - 0.5,
      trueNorthDeg: weather.trueNorthDeg,
    });
    if (sun.altitudeDeg <= 0) continue;
    const altRad = sun.altitudeDeg * DEG_TO_RAD;
    const zenRad = Math.PI * 0.5 - altRad;
    cosZenith[t] = Math.cos(zenRad);
    sinZenith[t] = Math.sin(zenRad);
    sunAzRad[t] = sun.azimuthTrueDeg * DEG_TO_RAD;
    etrNormal[t] = SOLAR_CONSTANT_W_PER_M2 * (1 + 0.033 * Math.cos((2 * Math.PI * pt.dayOfYear) / 365));
  }

  let totalDcPotentialKwh = 0;
  let totalAcGenerationKwh = 0;
  let totalClippingKwh = 0;

  for (const item of arrays) {
    const a = item.spec;
    if (a.ratedDcKw <= 0) continue;

    const tiltRad = a.tiltDeg * DEG_TO_RAD;
    const cosTilt = Math.cos(tiltRad);
    const sinTilt = Math.sin(tiltRad);
    const azRad = a.azimuthTrueDeg * DEG_TO_RAD;
    const diffuseView = 0.5 * (1 + cosTilt) * a.skyViewFactor;
    const groundView = 0.5 * (1 - cosTilt);
    const lossFactor = 1 - a.systemLossFraction;

    for (let t = 0; t < n; t += 1) {
      const cz = cosZenith[t] ?? 0;
      if (cz <= 0) continue;
      const pt = weather.points[t] as HourlyWeatherPoint;
      const sz = sinZenith[t] ?? 0;
      const cosAoi = clamp(cz * cosTilt + sz * sinTilt * Math.cos((sunAzRad[t] ?? 0) - azRad), 0, 1);

      // Determine beam shading transmittance for hour t
      let beamShade = 1;
      if (item.hourlyShading) {
        beamShade = clamp(item.hourlyShading[t] ?? 1, 0, 1);
      } else if (item.constantShading !== undefined) {
        beamShade = item.constantShading;
      } else if (item.shadingTable) {
        const idx = (pt.month - 1) * 24 + (pt.hour - 1);
        beamShade = item.shadingTable[idx] ?? 1;
      }

      // Hay-Davies anisotropic POA transposition
      const e0 = Math.max(1, etrNormal[t] ?? SOLAR_CONSTANT_W_PER_M2);
      const ai = clamp(pt.dniWPerM2 / e0, 0, 1);
      const rb = cosAoi / Math.max(cz, 0.087); // cap incidence ratio near horizon (~5° altitude)
      const poaBeam = pt.dniWPerM2 * cosAoi * beamShade;
      const poaDiffuse = pt.dhiWPerM2 * (ai * rb * beamShade + (1 - ai) * diffuseView);
      const poaGround = pt.ghiWPerM2 * pt.albedo * groundView;
      const poaWPerM2 = Math.max(0, poaBeam + poaDiffuse + poaGround);
      if (poaWPerM2 <= 0) continue;

      // Cell temperature (NOCT model with optional Faiman-like wind cooling)
      const windFactor = windCooling ? 1 / (1 + 0.04 * Math.max(0, pt.windSpeedMPerS - 1)) : 1;
      const cellTempC = pt.dryBulbC + (poaWPerM2 / 800) * (a.noctC - 20) * windFactor;
      const tempFactor = Math.max(0.1, 1 + a.tempCoeffPerC * (cellTempC - 25));

      const dcKw = a.ratedDcKw * (poaWPerM2 / 1000) * tempFactor * lossFactor;
      const preClipAcKw = dcKw * a.inverterEfficiency;
      const acKw = Math.min(a.ratedAcKw, preClipAcKw);
      const clipKw = Math.max(0, preClipAcKw - acKw);

      pvDcPotentialKw[t] = (pvDcPotentialKw[t] ?? 0) + dcKw;
      pvAcKw[t] = (pvAcKw[t] ?? 0) + acKw;
      inverterClippingKw[t] = (inverterClippingKw[t] ?? 0) + clipKw;

      totalDcPotentialKwh += dcKw;
      totalAcGenerationKwh += acKw;
      totalClippingKwh += clipKw;
    }
  }

  const totalDcKw = roundN(arrays.reduce((s, a) => s + a.spec.ratedDcKw, 0), 3);
  const totalAcKw = roundN(arrays.reduce((s, a) => s + a.spec.ratedAcKw, 0), 3);

  return {
    arrays: arrays.map((a) => a.spec),
    totalDcKw,
    totalAcKw,
    pvDcPotentialKw,
    pvAcKw,
    inverterClippingKw,
    totalDcPotentialKwh: roundN(totalDcPotentialKwh, 3),
    totalAcGenerationKwh: roundN(totalAcGenerationKwh, 3),
    totalClippingKwh: roundN(totalClippingKwh, 3),
  };
}

import {
  RoofHoles,
  convexPiecesOf,
  elementTypeOf,
  explicitVisibleTransmittance,
  fitSurfacePlane,
  glazingAngularFactor,
  glazingMaterialOf,
  isGlazingMaterial,
  isRoofSlab,
  materialVisibleTransmittance,
  outlineAreaMm2,
  planHostHoles,
  pointInPolygon2D,
  polygonAreaAndCentroid,
  readSuffixedValue,
  resolveElementMaterial,
  resolvePartVisibleTransmittance,
  sharedPieces,
  surfaceFaceRow,
  type BimElement,
  type ModelState,
  type PartInstance,
  type Vec2,
} from "@permitzip/bim-kernel";
import type { OcclusionIndex, RayQueryOptions } from "./occlusion";

/**
 * Native CIE Sky Dome + Direct Solar Beam + Sloped Roof Glazing + Borrowed Light
 * daylighting solver.
 *
 * Uses the kernel's 3D occlusion & glazing `T_vis` index (`includeCeilings: true`)
 * plus exact 3D sloped roof glazing aperture extraction and bounded interior portal
 * flux transfer to compute physically grounded Daylight Factor (`DF%`), diffuse sky
 * illuminance, direct solar beam illuminance, and borrowed daylight across rooms —
 * zero external binaries or runtime dependencies.
 */

export type DaylightSkyModel = "cie_overcast" | "cie_clear" | "cie_intermediate";

export interface DaylightOptions {
  /** Enable daylight contribution (default false so electric-only / nighttime calculations remain unchanged). */
  readonly enabled?: boolean;
  /** CIE sky luminance distribution model (default `"cie_overcast"`, canonical for LEED / EN 17037 Daylight Factor). */
  readonly skyModel?: DaylightSkyModel;
  /** Unobstructed outdoor horizontal diffuse sky illuminance in footcandles (default 1000 fc ≈ 10,764 lux). */
  readonly outdoorHorizontalFc?: number;
  /** Solar azimuth in degrees clockwise from +Y North (default 180° = due South). */
  readonly sunAzimuthDeg?: number;
  /** Solar altitude above the horizon in degrees (default 45°). */
  readonly sunElevationDeg?: number;
  /** Direct normal solar beam illuminance in footcandles for clear/intermediate skies (default 5500 fc clear, 2200 fc intermediate). */
  readonly directSunNormalFc?: number;
  /** Include electric luminaires alongside daylight (default true for `evaluateNormalPhotometrics`; false for pure daylight factor). */
  readonly includeElectric?: boolean;
}

export interface SkyPatch {
  /** Unit direction vector toward the sky patch `(ux, uy, uz)` with `uz > 0`. */
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  /** Pre-integrated horizontal illuminance contribution `L(patch) * dOmega` (fc / cos_theta_surface), normalized to `outdoorHorizontalFc`. */
  readonly fluxFc: number;
}

export interface ResolvedSkyDome {
  readonly skyModel: DaylightSkyModel;
  readonly outdoorHorizontalFc: number;
  readonly sunDir: readonly [number, number, number];
  readonly directSunNormalFc: number;
  /** Normalization factor converting `relativeSkyLuminance(u)` to absolute sky luminance (fc / sr). */
  readonly luminanceScale: number;
  readonly patches: readonly SkyPatch[];
}

export type RoofGlazingApertureKind = "skylight" | "glazed_roof" | "open_roof_light";

export interface RoofGlazingAperture {
  readonly id: string;
  readonly hostRoofId: string;
  readonly fillElementId: string | null;
  readonly kind: RoofGlazingApertureKind;
  /** 3D center of the aperture in model coordinates (mm). */
  readonly centerMm: readonly [number, number, number];
  /** Unit outward (upward) normal of the sloped or flat aperture plane. */
  readonly normal: readonly [number, number, number];
  /** Tilt from horizontal in degrees (`0` = flat, `90` = vertical). */
  readonly tiltDeg: number;
  /** Plan-projected area of the aperture (mm²). */
  readonly planAreaMm2: number;
  /** True sloped surface area along the roof plane (`planAreaMm2 / nz`, mm²). */
  readonly slopedAreaMm2: number;
  /** Plan outline of the aperture for room-overlap checks. */
  readonly planOutline: readonly Vec2[];
  /** Normal-incidence visible light transmittance in `[0, 1]`, or `null` when missing/invalid. */
  readonly visibleTransmittance: number | null;
  /** Explicit issue when roof geometry cannot be read or glazing transmittance is missing/invalid. */
  readonly issue?: "missing_transmittance" | "unreadable_geometry";
  readonly issueMessage?: string;
}

export type BorrowedLightPortalKind = "open_doorway" | "glazed_door" | "interior_window" | "glazed_partition";

export interface InteriorLightPortal {
  readonly id: string;
  readonly wallId: string;
  readonly openingId: string | null;
  readonly kind: BorrowedLightPortalKind;
  readonly roomAId: string;
  readonly roomBId: string;
  /** 3D center of the connecting portal aperture (mm). */
  readonly centerMm: readonly [number, number, number];
  /** Unit tangent along the host wall (for subdividing wide portals). */
  readonly tangent: readonly [number, number];
  /** Unit normal pointing from room A into room B. */
  readonly normalAToB: readonly [number, number, number];
  readonly widthMm: number;
  readonly heightMm: number;
  readonly areaSqFt: number;
  /** Visible light transmittance across the portal (`1.0` = open doorway, `(0, 1)` = glazed door/partition). */
  readonly transmittance: number;
}

export interface BorrowedLightPortalSource {
  readonly id: string;
  readonly wallId: string;
  readonly openingId: string | null;
  readonly kind: BorrowedLightPortalKind;
  readonly sourceRoomId: string;
  readonly targetRoomId: string;
  readonly centerMm: readonly [number, number, number];
  readonly tangent: readonly [number, number];
  /** Unit normal pointing INTO the target room. */
  readonly normalIntoTarget: readonly [number, number, number];
  readonly widthMm: number;
  readonly heightMm: number;
  readonly areaSqFt: number;
  readonly transmittance: number;
  /** Outgoing diffuse luminous exitance into the target room (lm/ft² = fc), bounded by `transmittance * sourceDaylightFc`. */
  readonly exitanceFc: number;
}

export interface RoomEnvelopeInfo {
  readonly id: string;
  readonly outline: readonly Vec2[];
  readonly floorZMm: number;
  readonly topZMm: number;
}

const MM_PER_FT = 304.8;
const SQMM_PER_SQFT = MM_PER_FT * MM_PER_FT;
const SKY_RAY_DIST_MM = 120_000; // 120 m sky dome ray reach (well beyond any building envelope)
const PORTAL_PROBES_MM = [150, 300, 500] as const;
const PARTITION_STEP_MM = 500;
const SKYLIGHT_NAME_RE = /\b(skylight|rooflight|roof[_\s-]?glaz|daylight[_\s-]?dome|roof[_\s-]?window)\b/i;

function sunVector(azimuthDeg: number, elevationDeg: number): readonly [number, number, number] {
  const azRad = (azimuthDeg * Math.PI) / 180;
  const elRad = (Math.max(1, Math.min(89, elevationDeg)) * Math.PI) / 180;
  const cosEl = Math.cos(elRad);
  return [Math.sin(azRad) * cosEl, Math.cos(azRad) * cosEl, Math.sin(elRad)];
}

/** Relative CIE sky luminance at patch direction `(ux, uy, uz)` given sky model & sun vector. */
function relativeSkyLuminance(
  skyModel: DaylightSkyModel,
  ux: number,
  uy: number,
  uz: number,
  sun: readonly [number, number, number],
): number {
  const sinGamma = Math.max(0.02, Math.min(1, uz));
  if (skyModel === "cie_overcast") {
    // CIE Standard Overcast Sky: L(gamma) = Lz * (1 + 2 * sin(gamma)) / 3
    return (1 + 2 * sinGamma) / 3;
  }
  const cosChi = Math.max(-1, Math.min(1, ux * sun[0] + uy * sun[1] + uz * sun[2]));
  const chi = Math.acos(cosChi);
  // CIE Standard Clear Sky (Kittler 1967): gradation * indicatrix
  const gradation = 1 - Math.exp(-0.32 / sinGamma);
  const indicatrix = 0.91 + 10 * Math.exp(-3 * chi) + 0.45 * cosChi * cosChi;
  const clearL = Math.max(0.05, gradation * indicatrix);
  if (skyModel === "cie_clear") return clearL;
  // CIE Intermediate sky blends clear & overcast distributions
  const overcastL = (1 + 2 * sinGamma) / 3;
  return 0.55 * clearL + 0.45 * overcastL * 3.0;
}

/** Absolute CIE sky luminance (fc / sr) in unit sky direction `(ux, uy, uz)` consistent with `sky.outdoorHorizontalFc`. */
export function skyLuminanceFcPerSr(sky: ResolvedSkyDome, ux: number, uy: number, uz: number): number {
  if (uz <= 0.01 || sky.luminanceScale <= 0) return 0;
  return relativeSkyLuminance(sky.skyModel, ux, uy, uz, sky.sunDir) * sky.luminanceScale;
}

/**
 * Build a 48-patch stratified hemispherical CIE sky dome (4 altitude rings × 12 azimuths)
 * normalized so an unobstructed outdoor horizontal sensor receives exactly `outdoorHorizontalFc`.
 */
export function buildSkyDome(options?: DaylightOptions): ResolvedSkyDome {
  const skyModel: DaylightSkyModel = options?.skyModel ?? "cie_overcast";
  const outdoorHorizontalFc = Math.max(50, options?.outdoorHorizontalFc ?? 1000);
  const sunAz = options?.sunAzimuthDeg ?? 180;
  const sunEl = options?.sunElevationDeg ?? 45;
  const sunDir = sunVector(sunAz, sunEl);

  const defaultDirectSun =
    skyModel === "cie_clear" ? 5500 : skyModel === "cie_intermediate" ? 2200 : 0;
  const directSunNormalFc =
    skyModel === "cie_overcast" ? 0 : Math.max(0, options?.directSunNormalFc ?? defaultDirectSun);

  const rings = 4;
  const azCount = 12;
  const dAz = (2 * Math.PI) / azCount;
  const dEl = (Math.PI * 0.5) / rings;

  const raw: { ux: number; uy: number; uz: number; weight: number }[] = [];
  let horizIntegral = 0;

  for (let r = 0; r < rings; r++) {
    const el0 = r * dEl;
    const el1 = (r + 1) * dEl;
    const elMid = 0.5 * (el0 + el1);
    const dOmega = dAz * (Math.sin(el1) - Math.sin(el0));
    const cosEl = Math.cos(elMid);
    const sinEl = Math.sin(elMid);
    // Stagger alternate rings by half an azimuth bin for smoother window sampling
    const azOffset = (r % 2) * (dAz * 0.5);
    for (let a = 0; a < azCount; a++) {
      const az = a * dAz + azOffset;
      const ux = Math.sin(az) * cosEl;
      const uy = Math.cos(az) * cosEl;
      const uz = sinEl;
      const lum = relativeSkyLuminance(skyModel, ux, uy, uz, sunDir);
      const weight = lum * dOmega;
      raw.push({ ux, uy, uz, weight });
      horizIntegral += weight * uz;
    }
  }

  const scale = horizIntegral > 1e-9 ? outdoorHorizontalFc / horizIntegral : 0;
  const patches: SkyPatch[] = raw.map((p) => ({
    ux: p.ux,
    uy: p.uy,
    uz: p.uz,
    fluxFc: p.weight * scale,
  }));

  return {
    skyModel,
    outdoorHorizontalFc,
    sunDir,
    directSunNormalFc,
    luminanceScale: scale,
    patches,
  };
}

// ---------------------------------------------------------------------------
// Sloped Roof Glazing / Skylight Aperture Extraction
// ---------------------------------------------------------------------------

function readPositiveShgc(elements: ModelState["elements"], el: BimElement): number | null {
  const direct = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  let raw = readSuffixedValue(direct, "shgc");
  if (raw === undefined) raw = readSuffixedValue(elementTypeOf(elements, el)?.values, "shgc");
  if (raw === undefined && el.kind === "part") {
    const pt = elements[el.typeId];
    if (pt?.kind === "part_type") raw = readSuffixedValue(pt.definition.typeValues, "shgc");
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= 1) return raw;
  return null;
}

function partLooksLikeSkylight(elements: ModelState["elements"], part: PartInstance): boolean {
  if (readPositiveShgc(elements, part) !== null) return true;
  const pt = elements[part.typeId];
  const label = [
    part.mark ?? "",
    part.classId ?? "",
    pt?.kind === "part_type" ? pt.definition.familyName : "",
    pt?.kind === "part_type" ? pt.definition.typeName : "",
  ].join(" ");
  return SKYLIGHT_NAME_RE.test(label);
}

function partLabel(elements: ModelState["elements"], part: PartInstance): string {
  const pt = elements[part.typeId];
  const name = pt?.kind === "part_type" ? pt.definition.familyName : "";
  return part.mark ? `${part.mark} (${part.id})` : name ? `${name} (${part.id})` : part.id;
}

function roofElementTransmittanceStatus(
  model: ModelState,
  el: BimElement,
):
  | { readonly kind: "opaque" }
  | { readonly kind: "glazed"; readonly vlt: number }
  | { readonly kind: "missing_transmittance"; readonly message: string } {
  const explicit = explicitVisibleTransmittance(model.elements, el);
  if (explicit.status === "invalid") {
    return {
      kind: "missing_transmittance",
      message: `Roof ${el.id} has an invalid visible transmittance (${String(explicit.raw)}); enter a fraction between 0 and 1.`,
    };
  }
  if (explicit.status === "valid") {
    return explicit.value > 0.01 ? { kind: "glazed", vlt: explicit.value } : { kind: "opaque" };
  }
  const gMat = glazingMaterialOf(model.elements, el);
  if (gMat) {
    const t = materialVisibleTransmittance(gMat);
    if (t > 0.01) return { kind: "glazed", vlt: t };
  }
  const mat = resolveElementMaterial(model, el);
  if (mat && isGlazingMaterial(mat)) {
    const t = materialVisibleTransmittance(mat);
    if (t > 0.01) return { kind: "glazed", vlt: t };
  }
  if (readPositiveShgc(model.elements, el) !== null) {
    return {
      kind: "missing_transmittance",
      message: `Glazed roof ${el.id} states SHGC without visible light transmittance; set visible_transmittance (vlt) or assign a glazing material with visibleTransmittance.`,
    };
  }
  return { kind: "opaque" };
}

function polyCentroid(poly: readonly Vec2[]): Vec2 | null {
  const c = polygonAreaAndCentroid(poly).centroid;
  if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) return c;
  if (poly.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (const p of poly) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / poly.length, y: sy / poly.length };
}

function tiltFromNz(nz: number): number {
  const clamped = Math.max(-1, Math.min(1, nz));
  return Math.round(((Math.acos(clamped) * 180) / Math.PI) * 100) / 100;
}

/**
 * Extract all roof glazing apertures (skylights in flat or sloped roofs, glazed sloped roofs,
 * and unglazed overhead roof-light openings) with their true tilted 3D normal, elevation,
 * sloped area, and visible light transmittance.
 *
 * Never guesses missing transmittance on skylights or falls back silently on unreadable roof geometry:
 * returns explicit `issue` entries so `evaluateDaylightStudy` can report `not_checked` clearly.
 */
export function extractRoofGlazingApertures(model: ModelState): readonly RoofGlazingAperture[] {
  const elements = model.elements;
  const apertures: RoofGlazingAperture[] = [];
  const roofHolesReader = new RoofHoles(model);
  const allRoofHoles = roofHolesReader.over(
    [
      { x: -1e9, y: -1e9 },
      { x: 1e9, y: -1e9 },
      { x: 1e9, y: 1e9 },
      { x: -1e9, y: 1e9 },
    ],
    -1e9,
  );
  const holesByHost = new Map<string, (typeof allRoofHoles)[number][]>();
  for (const h of allRoofHoles) {
    const arr = holesByHost.get(h.hostId);
    if (arr) arr.push(h);
    else holesByHost.set(h.hostId, [h]);
  }

  for (const el of Object.values(elements)) {
    const row = surfaceFaceRow(el.kind);
    const isRegisteredRoof = row?.role === "roof";
    const isRoofSlabEl = el.kind === "slab" && isRoofSlab(elements, el);
    const isFallbackRoof = !isRegisteredRoof && typeof el.kind === "string" && el.kind.endsWith(".roof");
    const isUpperOpenSlab = el.kind === "slab" && !isRoofSlabEl && el.placement?.kind === "area" && (el.placement.holes?.length ?? 0) > 0;
    if (!isRegisteredRoof && !isRoofSlabEl && !isFallbackRoof && !isUpperOpenSlab) continue;

    // 1. Validate readability of roof geometry (never silently guess flat when unreadable)
    if (isRegisteredRoof && row) {
      const footprint = row.footprint(el, elements);
      if (!footprint || footprint.length < 3 || outlineAreaMm2(footprint) < 100) {
        apertures.push({
          id: `${el.id}:unreadable`,
          hostRoofId: el.id,
          fillElementId: null,
          kind: "glazed_roof",
          centerMm: [0, 0, 0],
          normal: [0, 0, 1],
          tiltDeg: 0,
          planAreaMm2: 0,
          slopedAreaMm2: 0,
          planOutline: footprint ?? [],
          visibleTransmittance: null,
          issue: "unreadable_geometry",
          issueMessage: `Roof ${el.id} has an unreadable or degenerate footprint; cannot evaluate sloped roof daylight.`,
        });
        continue;
      }

      const rawFacets = row.planarFacets?.(el, elements, true) ?? [footprint];
      const roofStatus = roofElementTransmittanceStatus(model, el);
      const rawHoles = planHostHoles(elements, el);
      const hostHoles = holesByHost.get(el.id) ?? [];

      for (let fi = 0; fi < rawFacets.length; fi++) {
        const facet = rawFacets[fi];
        if (!facet || facet.length < 3) continue;
        const fitted = fitSurfacePlane(facet, (p) => row.faceAt(el, elements, p));
        if (!fitted) {
          const c = polyCentroid(facet) ?? { x: 0, y: 0 };
          apertures.push({
            id: `${el.id}:facet:${fi}:unreadable`,
            hostRoofId: el.id,
            fillElementId: null,
            kind: "glazed_roof",
            centerMm: [c.x, c.y, 0],
            normal: [0, 0, 1],
            tiltDeg: 0,
            planAreaMm2: outlineAreaMm2(facet),
            slopedAreaMm2: outlineAreaMm2(facet),
            planOutline: facet,
            visibleTransmittance: null,
            issue: "unreadable_geometry",
            issueMessage: `Roof ${el.id} facet ${fi + 1} has unreadable elevation or slope geometry.`,
          });
          continue;
        }

        const nx = fitted.plane ? fitted.plane.nx : 0;
        const ny = fitted.plane ? fitted.plane.ny : 0;
        const nz = fitted.plane ? fitted.plane.nz : 1;
        const tiltDeg = tiltFromNz(nz);
        const zAt = (p: Vec2): number => {
          if (fitted.plane) return fitted.plane.c + fitted.plane.gx * p.x + fitted.plane.gy * p.y;
          return (fitted.zBottom + fitted.zTop) * 0.5;
        };

        // 1a. Glazed sloped/flat roof facet itself
        if (roofStatus.kind === "glazed" || roofStatus.kind === "missing_transmittance") {
          const c = polyCentroid(facet);
          if (c) {
            const planArea = outlineAreaMm2(facet);
            if (planArea >= 100) {
              apertures.push({
                id: `${el.id}:facet:${fi}`,
                hostRoofId: el.id,
                fillElementId: null,
                kind: "glazed_roof",
                centerMm: [c.x, c.y, zAt(c)],
                normal: [nx, ny, nz],
                tiltDeg,
                planAreaMm2: planArea,
                slopedAreaMm2: planArea / Math.max(0.05, nz),
                planOutline: facet,
                visibleTransmittance: roofStatus.kind === "glazed" ? roofStatus.vlt : null,
                ...(roofStatus.kind === "missing_transmittance"
                  ? { issue: "missing_transmittance" as const, issueMessage: roofStatus.message }
                  : {}),
              });
            }
          }
        }

        // 1b. Discrete openings/skylights cut into this roof facet
        if (rawHoles.length > 0) {
          const facetPieces = convexPiecesOf(facet);
          for (let hi = 0; hi < rawHoles.length; hi++) {
            const holeRing = rawHoles[hi];
            if (!holeRing) continue;
            const holePieces = convexPiecesOf(holeRing);
            const clipped = sharedPieces(holePieces, facetPieces);
            if (clipped.length === 0) continue;
            const planArea = clipped.reduce((s, p) => s + outlineAreaMm2(p), 0);
            if (planArea < 100) continue;
            const largest = clipped.reduce((a, b) => (outlineAreaMm2(b) > outlineAreaMm2(a) ? b : a));
            const c = polyCentroid(largest);
            if (!c) continue;
            const cz = zAt(c);
            const matchedHole = hostHoles.find((h) => h.ring === holeRing || pointInPolygon2D(c.x, c.y, h.ring));
            const fills = matchedHole ? roofHolesReader.fillsOf(matchedHole) : [];

            if (fills.length === 0) {
              // Empty roof opening: open roof light (T_vis = 1.0)
              apertures.push({
                id: `${el.id}:hole:${hi}:f${fi}`,
                hostRoofId: el.id,
                fillElementId: null,
                kind: "open_roof_light",
                centerMm: [c.x, c.y, cz],
                normal: [nx, ny, nz],
                tiltDeg,
                planAreaMm2: planArea,
                slopedAreaMm2: planArea / Math.max(0.05, nz),
                planOutline: largest,
                visibleTransmittance: 1.0,
              });
              continue;
            }

            // Inspect fills in the opening: duct/pipe runs are opaque; parts may be skylights, hatches, or invalid/missing VLT.
            let hasRun = false;
            let bestVlt = 0;
            let bestFillId: string | null = null;
            let missingMsg: string | null = null;
            let missingFillId: string | null = null;

            for (const fill of fills) {
              if (fill.kind === "run") {
                hasRun = true;
                continue;
              }
              const part = elements[fill.elementId];
              if (!part || part.kind !== "part") continue;
              const explicit = explicitVisibleTransmittance(elements, part);
              if (explicit.status === "invalid") {
                missingFillId = part.id;
                missingMsg = `Skylight ${partLabel(elements, part)} in roof ${el.id} has an invalid visible transmittance (${String(explicit.raw)}); enter a fraction between 0 and 1.`;
                continue;
              }
              const vlt = resolvePartVisibleTransmittance(model, part);
              if (vlt !== null && vlt > 0.01) {
                if (vlt > bestVlt) {
                  bestVlt = vlt;
                  bestFillId = part.id;
                }
              } else if (partLooksLikeSkylight(elements, part)) {
                missingFillId = part.id;
                missingMsg = `Skylight ${partLabel(elements, part)} in roof ${el.id} has no visible light transmittance; set visible_transmittance (vlt) or assign a glazing material with visibleTransmittance.`;
              }
            }

            if (hasRun && bestVlt <= 0.01 && !missingMsg) continue;
            if (bestVlt > 0.01) {
              apertures.push({
                id: `${el.id}:hole:${hi}:f${fi}`,
                hostRoofId: el.id,
                fillElementId: bestFillId,
                kind: "skylight",
                centerMm: [c.x, c.y, cz],
                normal: [nx, ny, nz],
                tiltDeg,
                planAreaMm2: planArea,
                slopedAreaMm2: planArea / Math.max(0.05, nz),
                planOutline: largest,
                visibleTransmittance: bestVlt,
              });
            } else if (missingMsg) {
              apertures.push({
                id: `${el.id}:hole:${hi}:f${fi}`,
                hostRoofId: el.id,
                fillElementId: missingFillId,
                kind: "skylight",
                centerMm: [c.x, c.y, cz],
                normal: [nx, ny, nz],
                tiltDeg,
                planAreaMm2: planArea,
                slopedAreaMm2: planArea / Math.max(0.05, nz),
                planOutline: largest,
                visibleTransmittance: null,
                issue: "missing_transmittance",
                issueMessage: missingMsg,
              });
            }
          }
        }
      }
      continue;
    }

    if (isFallbackRoof) {
      const raw = el as {
        outline?: readonly Vec2[];
        slope?: { directionDeg?: number; rise?: number };
      };
      if (
        !Array.isArray(raw.outline) ||
        raw.outline.length < 3 ||
        (raw.slope && (!Number.isFinite(raw.slope.rise) || !Number.isFinite(raw.slope.directionDeg)))
      ) {
        apertures.push({
          id: `${el.id}:unreadable`,
          hostRoofId: el.id,
          fillElementId: null,
          kind: "glazed_roof",
          centerMm: [0, 0, 0],
          normal: [0, 0, 1],
          tiltDeg: 0,
          planAreaMm2: 0,
          slopedAreaMm2: 0,
          planOutline: Array.isArray(raw.outline) ? raw.outline : [],
          visibleTransmittance: null,
          issue: "unreadable_geometry",
          issueMessage: `Roof ${el.id} has unreadable geometry or non-finite slope parameters.`,
        });
      }
      continue;
    }

    // 2. Roof slabs (flat or sloped) & upper slabs with open roof-light holes
    if (el.kind === "slab") {
      const slabRow = surfaceFaceRow("slab");
      const fitted =
        slabRow && el.placement?.kind === "area" && el.placement.slope
          ? fitSurfacePlane(el.outline, (p) => slabRow.faceAt(el, elements, p))
          : null;
      const nx = fitted?.plane ? fitted.plane.nx : 0;
      const ny = fitted?.plane ? fitted.plane.ny : 0;
      const nz = fitted?.plane ? fitted.plane.nz : 1;
      const tiltDeg = tiltFromNz(nz);
      const baseLvl = el.placement?.kind === "area" ? elements[el.placement.levelId] : undefined;
      const fallbackZ = (baseLvl?.kind === "level" ? baseLvl.elevationMm : 0) + (el.placement?.kind === "area" ? el.placement.offsetMm : 0) - el.thickness * 0.5;
      const zAt = (p: Vec2): number => {
        if (fitted?.plane) return fitted.plane.c + fitted.plane.gx * p.x + fitted.plane.gy * p.y;
        return fallbackZ;
      };
      if (isRoofSlabEl) {
        const roofStatus = roofElementTransmittanceStatus(model, el);
        if (roofStatus.kind === "glazed" || roofStatus.kind === "missing_transmittance") {
          const c = polyCentroid(el.outline);
          const planArea = outlineAreaMm2(el.outline);
          if (c && planArea >= 100) {
            apertures.push({
              id: `${el.id}:slab`,
              hostRoofId: el.id,
              fillElementId: null,
              kind: "glazed_roof",
              centerMm: [c.x, c.y, zAt(c)],
              normal: [nx, ny, nz],
              tiltDeg,
              planAreaMm2: planArea,
              slopedAreaMm2: planArea / Math.max(0.05, nz),
              planOutline: el.outline,
              visibleTransmittance: roofStatus.kind === "glazed" ? roofStatus.vlt : null,
              ...(roofStatus.kind === "missing_transmittance"
                ? { issue: "missing_transmittance" as const, issueMessage: roofStatus.message }
                : {}),
            });
          }
        }
      }
      const slabHoles = el.placement?.kind === "area" && el.placement.holes ? el.placement.holes : [];
      const hostHoles = holesByHost.get(el.id) ?? [];
      for (let hi = 0; hi < slabHoles.length; hi++) {
        const holeRing = slabHoles[hi];
        if (!holeRing) continue;
        const planArea = outlineAreaMm2(holeRing);
        if (planArea < 100) continue;
        const c = polyCentroid(holeRing);
        if (!c) continue;
        const cz = zAt(c);
        const matchedHole = isRoofSlabEl ? hostHoles.find((h) => h.ring === holeRing || pointInPolygon2D(c.x, c.y, h.ring)) : undefined;
        const fills = matchedHole ? roofHolesReader.fillsOf(matchedHole) : [];
        if (fills.length === 0) {
          apertures.push({
            id: `${el.id}:hole:${hi}`,
            hostRoofId: el.id,
            fillElementId: null,
            kind: "open_roof_light",
            centerMm: [c.x, c.y, cz],
            normal: [nx, ny, nz],
            tiltDeg,
            planAreaMm2: planArea,
            slopedAreaMm2: planArea / Math.max(0.05, nz),
            planOutline: holeRing,
            visibleTransmittance: 1.0,
          });
        } else {
          let bestVlt = 0;
          let bestFillId: string | null = null;
          let missingMsg: string | null = null;
          let missingFillId: string | null = null;
          for (const fill of fills) {
            if (fill.kind === "run") continue;
            const part = elements[fill.elementId];
            if (!part || part.kind !== "part") continue;
            const explicit = explicitVisibleTransmittance(elements, part);
            if (explicit.status === "invalid") {
              missingFillId = part.id;
              missingMsg = `Skylight ${partLabel(elements, part)} in roof slab ${el.id} has an invalid visible transmittance (${String(explicit.raw)}).`;
              continue;
            }
            const vlt = resolvePartVisibleTransmittance(model, part);
            if (vlt !== null && vlt > 0.01) {
              if (vlt > bestVlt) {
                bestVlt = vlt;
                bestFillId = part.id;
              }
            } else if (partLooksLikeSkylight(elements, part)) {
              missingFillId = part.id;
              missingMsg = `Skylight ${partLabel(elements, part)} in roof slab ${el.id} has no visible light transmittance; set visible_transmittance (vlt) or assign a glazing material.`;
            }
          }
          if (bestVlt > 0.01) {
            apertures.push({
              id: `${el.id}:hole:${hi}`,
              hostRoofId: el.id,
              fillElementId: bestFillId,
              kind: "skylight",
              centerMm: [c.x, c.y, cz],
              normal: [nx, ny, nz],
              tiltDeg,
              planAreaMm2: planArea,
              slopedAreaMm2: planArea / Math.max(0.05, nz),
              planOutline: holeRing,
              visibleTransmittance: bestVlt,
            });
          } else if (missingMsg) {
            apertures.push({
              id: `${el.id}:hole:${hi}`,
              hostRoofId: el.id,
              fillElementId: missingFillId,
              kind: "skylight",
              centerMm: [c.x, c.y, cz],
              normal: [nx, ny, nz],
              tiltDeg,
              planAreaMm2: planArea,
              slopedAreaMm2: planArea / Math.max(0.05, nz),
              planOutline: holeRing,
              visibleTransmittance: null,
              issue: "missing_transmittance",
              issueMessage: missingMsg,
            });
          }
        }
      }
    }
  }

  return apertures;
}

/** Sample points on a discrete roof aperture for smooth analytic solid-angle integration. */
function apertureSamplePoints(ap: RoofGlazingAperture): readonly { readonly x: number; readonly y: number; readonly z: number; readonly areaMm2: number }[] {
  const [cx, cy, cz] = ap.centerMm;
  if (ap.planAreaMm2 <= 2_500_000 || ap.planOutline.length < 3) {
    return [{ x: cx, y: cy, z: cz, areaMm2: ap.slopedAreaMm2 }];
  }
  const [nx, ny, nz] = ap.normal;
  const gx = nz > 1e-4 ? -nx / nz : 0;
  const gy = nz > 1e-4 ? -ny / nz : 0;
  const samples: { x: number; y: number; z: number; areaMm2: number }[] = [];
  const step = Math.max(1, Math.floor(ap.planOutline.length / 4));
  for (let i = 0; i < ap.planOutline.length && samples.length < 4; i += step) {
    const v = ap.planOutline[i];
    if (!v) continue;
    const sx = cx + (v.x - cx) * 0.5;
    const sy = cy + (v.y - cy) * 0.5;
    const sz = cz + gx * (sx - cx) + gy * (sy - cy);
    samples.push({ x: sx, y: sy, z: sz, areaMm2: 0 });
  }
  if (samples.length === 0) return [{ x: cx, y: cy, z: cz, areaMm2: ap.slopedAreaMm2 }];
  const subArea = ap.slopedAreaMm2 / samples.length;
  for (const s of samples) s.areaMm2 = subArea;
  return samples;
}

/**
 * Evaluate direct sky-dome + direct solar beam illuminance (fc) at a 3D surface point
 * `(pxMm, pyMm, pzMm)` with unit surface normal `(nx, ny, nz)`.
 *
 * Traces rays with `includeCeilings: true` so opaque roofs/ceilings block the sky while
 * windows, glazed curtain walls, and sloped roof glazing / skylights transmit exact `T_vis` daylight.
 * When `roofApertures` are provided, discrete roof openings and skylights are integrated analytically
 * with their true tilted 3D normal, elevation, sloped area, and Fresnel angular transmittance.
 */
export function evaluateDaylightAtPoint(
  sky: ResolvedSkyDome,
  pxMm: number,
  pyMm: number,
  pzMm: number,
  nx: number,
  ny: number,
  nz: number,
  occlusion: OcclusionIndex,
  rayOpts?: RayQueryOptions,
  roofApertures?: readonly RoofGlazingAperture[],
): number {
  const discreteApertures = roofApertures
    ? roofApertures.filter(
        (ap) =>
          (ap.kind === "skylight" || ap.kind === "open_roof_light") &&
          ap.visibleTransmittance !== null &&
          ap.visibleTransmittance > 0.01 &&
          ap.slopedAreaMm2 > 100,
      )
    : [];
  const hasAnalyticRoofApertures = discreteApertures.length > 0;

  const skyRayOpts: RayQueryOptions = {
    includeFurniture: rayOpts?.includeFurniture ?? false,
    includeStairs: rayOpts?.includeStairs ?? true,
    includeCeilings: true,
    ...(hasAnalyticRoofApertures ? { opaqueRoofHoles: true } : {}),
    ...(rayOpts?.ignorePartId ? { ignorePartId: rayOpts.ignorePartId } : {}),
  };

  let fc = 0;

  // 1. Stratified diffuse sky dome (windows, curtain walls, glazed roofs)
  for (const p of sky.patches) {
    const cosInc = p.ux * nx + p.uy * ny + p.uz * nz;
    if (cosInc <= 1e-4) continue;
    const t = occlusion.rayTransmittance(
      pxMm,
      pyMm,
      pzMm,
      pxMm + p.ux * SKY_RAY_DIST_MM,
      pyMm + p.uy * SKY_RAY_DIST_MM,
      pzMm + p.uz * SKY_RAY_DIST_MM,
      skyRayOpts,
    );
    if (t > 0.01) {
      fc += p.fluxFc * cosInc * t;
    }
  }

  // 2. Analytic CIE sky-dome integration for discrete skylights & sloped roof openings
  if (hasAnalyticRoofApertures) {
    const visRayOpts: RayQueryOptions = {
      includeFurniture: rayOpts?.includeFurniture ?? false,
      includeStairs: rayOpts?.includeStairs ?? true,
      includeCeilings: true,
      opaqueRoofHoles: false,
      ...(rayOpts?.ignorePartId ? { ignorePartId: rayOpts.ignorePartId } : {}),
    };
    for (const ap of discreteApertures) {
      const vlt = ap.visibleTransmittance;
      if (vlt === null) continue;
      const [anx, any, anz] = ap.normal;
      for (const sp of apertureSamplePoints(ap)) {
        if (sp.z <= pzMm + 20) continue;
        const dx = sp.x - pxMm;
        const dy = sp.y - pyMm;
        const dz = sp.z - pzMm;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < 100) continue;
        const dist = Math.sqrt(distSq);
        const ux = dx / dist;
        const uy = dy / dist;
        const uz = dz / dist;
        if (uz <= 0.02) continue;
        const cosInc = ux * nx + uy * ny + uz * nz;
        if (cosInc <= 1e-4) continue;
        // Ray must exit the outward face of the tilted aperture toward the sky.
        const cosAp = ux * anx + uy * any + uz * anz;
        if (cosAp <= 1e-4) continue;

        // Check obstructions below the aperture (ceilings, walls, columns, furniture) and above it (higher roofs/buildings).
        const offset = Math.min(80, dist * 0.25);
        const visBelow =
          dist > offset + 20
            ? occlusion.rayTransmittance(pxMm, pyMm, pzMm, sp.x - ux * offset, sp.y - uy * offset, sp.z - uz * offset, visRayOpts)
            : 1;
        if (visBelow <= 0.01) continue;
        const visAbove = occlusion.rayTransmittance(
          sp.x + ux * 80,
          sp.y + uy * 80,
          sp.z + uz * 80,
          sp.x + ux * SKY_RAY_DIST_MM,
          sp.y + uy * SKY_RAY_DIST_MM,
          sp.z + uz * SKY_RAY_DIST_MM,
          visRayOpts,
        );
        if (visAbove <= 0.01) continue;

        const dOmega = (sp.areaMm2 * cosAp) / (distSq + sp.areaMm2 / Math.PI);
        const fresnel = vlt >= 0.999 ? 1 : glazingAngularFactor(cosAp);
        const skyL = skyLuminanceFcPerSr(sky, ux, uy, uz);
        fc += skyL * dOmega * cosInc * vlt * fresnel * visBelow * visAbove;
      }
    }
  }

  // 3. Direct solar beam (clear / intermediate sky models; traces through exact 3D sloped roof planes & skylights)
  if (sky.directSunNormalFc > 1e-3 && sky.sunDir[2] > 0.02) {
    const [sx, sy, sz] = sky.sunDir;
    const cosSun = sx * nx + sy * ny + sz * nz;
    if (cosSun > 1e-4) {
      const sunRayOpts: RayQueryOptions = {
        includeFurniture: rayOpts?.includeFurniture ?? false,
        includeStairs: rayOpts?.includeStairs ?? true,
        includeCeilings: true,
        opaqueRoofHoles: false,
        ...(rayOpts?.ignorePartId ? { ignorePartId: rayOpts.ignorePartId } : {}),
      };
      const t = occlusion.rayTransmittance(
        pxMm,
        pyMm,
        pzMm,
        pxMm + sx * SKY_RAY_DIST_MM,
        pyMm + sy * SKY_RAY_DIST_MM,
        pzMm + sz * SKY_RAY_DIST_MM,
        sunRayOpts,
      );
      if (t > 0.01) {
        fc += sky.directSunNormalFc * cosSun * t;
      }
    }
  }

  return fc;
}

// ---------------------------------------------------------------------------
// Borrowed Light Through Open Doorways & Glazed Interior Partitions
// ---------------------------------------------------------------------------

function findRoomAtProbe(
  rooms: readonly RoomEnvelopeInfo[],
  px: number,
  py: number,
  zLo: number,
  zHi: number,
  excludeId?: string,
): RoomEnvelopeInfo | null {
  for (const r of rooms) {
    if (excludeId && r.id === excludeId) continue;
    if (r.topZMm <= zLo + 50 || r.floorZMm >= zHi - 50) continue;
    if (pointInPolygon2D(px, py, r.outline)) return r;
  }
  return null;
}

/**
 * Discover all interior connecting light portals between adjacent rooms:
 * - open doorways (cased openings, plain wall openings, doors marked open)
 * - glazed interior doors (`glazedLeaf: true` / glazing material / VLT)
 * - interior windows in partition walls
 * - glazed interior partition / storefront walls
 *
 * Closed opaque doors (`transmittance === 0`) are excluded.
 */
export function discoverInteriorPortals(
  occlusion: OcclusionIndex,
  rooms: readonly RoomEnvelopeInfo[],
): readonly InteriorLightPortal[] {
  if (rooms.length < 2) return [];
  const portals: InteriorLightPortal[] = [];

  for (const w of occlusion.walls) {
    const ux = w.dx / w.lengthMm;
    const uy = w.dy / w.lengthMm;
    // Left normal perpendicular to wall direction
    const nx = -uy;
    const ny = ux;

    const probeSide = (px: number, py: number, sign: 1 | -1, zLo: number, zHi: number, excludeId?: string): RoomEnvelopeInfo | null => {
      for (const d of PORTAL_PROBES_MM) {
        const hit = findRoomAtProbe(rooms, px + nx * sign * d, py + ny * sign * d, zLo, zHi, excludeId);
        if (hit) return hit;
      }
      return null;
    };

    // 1. Transmitting openings hosted in the wall (open doorways, glazed doors, interior windows)
    for (let oi = 0; oi < w.openings.length; oi++) {
      const op = w.openings[oi];
      if (!op || op.transmittance <= 0.01) continue;
      const widthMm = Math.max(0, op.s1 - op.s0);
      const heightMm = Math.max(0, op.z1 - op.z0);
      if (widthMm < 100 || heightMm < 100) continue;
      const sMid = (op.s0 + op.s1) * 0.5;
      const px = w.x0 + ux * sMid;
      const py = w.y0 + uy * sMid;
      const zMid = (op.z0 + op.z1) * 0.5;

      const roomPos = probeSide(px, py, 1, op.z0, op.z1);
      if (!roomPos) continue;
      const roomNeg = probeSide(px, py, -1, op.z0, op.z1, roomPos.id);
      if (!roomNeg) continue;

      const kind: BorrowedLightPortalKind =
        op.transmittance >= 0.999
          ? "open_doorway"
          : op.openingType === "door"
            ? "glazed_door"
            : "interior_window";

      portals.push({
        id: op.openingId ? `${w.id}:${op.openingId}` : `${w.id}:op:${oi}`,
        wallId: w.id,
        openingId: op.openingId ?? null,
        kind,
        roomAId: roomPos.id,
        roomBId: roomNeg.id,
        centerMm: [px, py, zMid],
        tangent: [ux, uy],
        normalAToB: [-nx, -ny, 0],
        widthMm,
        heightMm,
        areaSqFt: (widthMm * heightMm) / SQMM_PER_SQFT,
        transmittance: op.transmittance,
      });
    }

    // 2. Glazed interior partition / curtain walls between two rooms
    if (w.transmittance > 0.01) {
      const pairSpans = new Map<string, { roomPos: RoomEnvelopeInfo; roomNeg: RoomEnvelopeInfo; sMin: number; sMax: number }>();
      for (let s = PARTITION_STEP_MM * 0.5; s < w.lengthMm; s += PARTITION_STEP_MM) {
        // Skip segments already covered by a hosted opening
        if (w.openings.some((op) => s >= op.s0 && s <= op.s1)) continue;
        const px = w.x0 + ux * s;
        const py = w.y0 + uy * s;
        const roomPos = probeSide(px, py, 1, w.zMin, w.zMax);
        if (!roomPos) continue;
        const roomNeg = probeSide(px, py, -1, w.zMin, w.zMax, roomPos.id);
        if (!roomNeg) continue;
        const key = `${roomPos.id}|${roomNeg.id}`;
        const existing = pairSpans.get(key);
        const s0 = Math.max(0, s - PARTITION_STEP_MM * 0.5);
        const s1 = Math.min(w.lengthMm, s + PARTITION_STEP_MM * 0.5);
        if (existing) {
          existing.sMin = Math.min(existing.sMin, s0);
          existing.sMax = Math.max(existing.sMax, s1);
        } else {
          pairSpans.set(key, { roomPos, roomNeg, sMin: s0, sMax: s1 });
        }
      }
      let segIdx = 0;
      for (const span of pairSpans.values()) {
        const widthMm = span.sMax - span.sMin;
        const z0 = Math.max(w.zMin, span.roomPos.floorZMm, span.roomNeg.floorZMm);
        const z1 = Math.min(w.zMax, span.roomPos.topZMm, span.roomNeg.topZMm);
        const heightMm = z1 - z0;
        if (widthMm < 200 || heightMm < 200) continue;
        const sMid = (span.sMin + span.sMax) * 0.5;
        portals.push({
          id: `${w.id}:glazed:${segIdx++}`,
          wallId: w.id,
          openingId: null,
          kind: "glazed_partition",
          roomAId: span.roomPos.id,
          roomBId: span.roomNeg.id,
          centerMm: [w.x0 + ux * sMid, w.y0 + uy * sMid, (z0 + z1) * 0.5],
          tangent: [ux, uy],
          normalAToB: [-nx, -ny, 0],
          widthMm,
          heightMm,
          areaSqFt: (widthMm * heightMm) / SQMM_PER_SQFT,
          transmittance: w.transmittance,
        });
      }
    }
  }

  return portals;
}

/**
 * Evaluate diffuse borrowed daylight (fc) arriving at a 3D surface point `(pxMm, pyMm, pzMm)`
 * with unit normal `(nx, ny, nz)` from adjacent daylit rooms through connecting open doorways
 * and glazed interior partitions.
 *
 * Uses regularized disk-to-point diffuse form factor `F = cos_target * cos_portal * A / (pi * r^2 + A)`
 * and 3D occlusion visibility inside the target room, bounded by portal transmittance and source exitance.
 */
export function evaluateBorrowedLightAtPoint(
  portals: readonly BorrowedLightPortalSource[],
  pxMm: number,
  pyMm: number,
  pzMm: number,
  nx: number,
  ny: number,
  nz: number,
  occlusion: OcclusionIndex,
  rayOpts?: RayQueryOptions,
): number {
  if (portals.length === 0) return 0;
  let fc = 0;

  for (const portal of portals) {
    if (portal.exitanceFc <= 1e-4 || portal.areaSqFt <= 1e-4) continue;
    const [cx, cy, cz] = portal.centerMm;
    const [pnx, pny, pnz] = portal.normalIntoTarget;
    const [tx, ty] = portal.tangent;
    // Subdivide wide portals (> 1.8 m) into 2 horizontal sub-apertures for smooth near-portal gradients.
    const subCount = portal.widthMm > 1800 ? 2 : 1;
    const subAreaSqFt = portal.areaSqFt / subCount;

    for (let si = 0; si < subCount; si++) {
      const shift = subCount === 2 ? (si === 0 ? -0.25 : 0.25) * portal.widthMm : 0;
      const sx = cx + tx * shift;
      const sy = cy + ty * shift;
      // Slightly inside the target room so visibility rays do not self-intersect the host partition wall.
      const ax = sx + pnx * 90;
      const ay = sy + pny * 90;
      const az = cz;

      const dx = sx - pxMm;
      const dy = sy - pyMm;
      const dz = cz - pzMm;
      const distMm = Math.hypot(dx, dy, dz);
      if (distMm < 80) continue;
      const ux = dx / distMm;
      const uy = dy / distMm;
      const uz = dz / distMm;

      const cosTarget = ux * nx + uy * ny + uz * nz;
      if (cosTarget <= 1e-4) continue;
      // Portal emits into the target room along `normalIntoTarget`; receiving point must lie on that side.
      const cosPortal = -(ux * pnx + uy * pny + uz * pnz);
      if (cosPortal <= 1e-4) continue;

      const vis =
        distMm > 140
          ? occlusion.rayTransmittance(pxMm, pyMm, pzMm, ax, ay, az, {
              includeFurniture: rayOpts?.includeFurniture ?? false,
              includeStairs: rayOpts?.includeStairs ?? true,
              includeCeilings: true,
              ...(rayOpts?.ignorePartId ? { ignorePartId: rayOpts.ignorePartId } : {}),
            })
          : 1;
      if (vis <= 0.01) continue;

      const distFt = distMm / MM_PER_FT;
      const formFactor = (cosTarget * cosPortal * subAreaSqFt) / (Math.PI * distFt * distFt + subAreaSqFt);
      fc += portal.exitanceFc * formFactor * vis;
    }
  }

  return fc;
}

import {
  storedField,
  areaRingsProblem,
  elementsOfKind,
  outlineAreaMm2,
  localBounds,
  partHosting,
  partToWorld,
  sha256HexOf,
  placedGeometry,
  querySurfaceElevation,
  type BimElement,
  type ElementId,
  type ModelState,
  type Slab,
  type Vec2,
  type Zone,
} from "@permitzip/bim-kernel";
import { collectPlacedLuminaires, emitsNormalLight, type PhotometricGridPoint, type PlacedLuminaire } from "./calc";
import { siteLens } from "./site-lens";
import { sampleCandelaDirection, type IesPhotometricWeb } from "./ies-parser";
import { occlusionIndexOf, type OcclusionIndex } from "./occlusion";

/**
 * Exterior Site Lighting & Photometrics engine extending `bim-pack-electrical`'s
 * existing ANSI/IES LM-63-19 point-by-point + 3D building shadow occlusion engine
 * (Issue #318 — zero duplicate lighting engines).
 *
 * Evaluates exterior calculation zones (parking bays, paved drive aisles,
 * sidewalks, or custom site polygons) draped over site/TIN grade, computes IES
 * RP-8 / RP-20 uniformity ratios (min/max/avg, max:min, avg:min), evaluates
 * property-line spill light along the parcel perimeter, and builds the live
 * Exterior Luminaire Schedule.
 */

const MM_PER_FT = 304.8;
const SQMM_PER_SQFT = MM_PER_FT * MM_PER_FT;
/** Exterior pole luminaires throw up to 200 ft laterally. */
const MAX_EXTERIOR_LUMINAIRE_RADIUS_MM = 200 * MM_PER_FT;

const EXTERIOR_ZONE_CLASSES = new Set([
  "civil.parking_bay",
  "civil.pavement_area",
  "civil.sidewalk",
]);

export interface ExteriorCustomZone {
  readonly id: string;
  readonly name: string;
  readonly outline: readonly Vec2[];
  readonly targetAvgFc?: number;
  readonly targetMinFc?: number;
  readonly maxUniformityRatio?: number;
}

export interface ExteriorSitePhotometricsOptions {
  /** Grid spacing across exterior parking/drive zones in feet (default 10 ft). */
  readonly gridSpacingFt?: number;
  /** Sampling interval along parcel property line in feet (default 10 ft). */
  readonly propertyLineSpacingFt?: number;
  /** Maximum permitted footcandles at the parcel property line (default 0.5 fc per IES/IDA MLO LZ-2/LZ-3). */
  readonly maxPropertyLineFc?: number;
  /** Minimum target average footcandles for parking/drive zones (default 1.0 fc per IES RP-8 / RP-20 Basic). */
  readonly targetAvgFc?: number;
  /** Minimum target point footcandles for parking/drive zones (default 0.2 fc per IES RP-8 / RP-20 Basic). */
  readonly targetMinFc?: number;
  /** Maximum allowed max:min uniformity ratio (default 15:1). */
  readonly maxToMinRatio?: number;
  /** Optional explicit calculation zones evaluated in addition to (or instead of) civil site zones. */
  readonly zones?: readonly ExteriorCustomZone[];
  /** Skip auto-discovered civil parking/pavement/sidewalk zones when `zones` is supplied. */
  readonly zonesOnly?: boolean;
  /** Optional explicit property-line closed polygon (in model mm); defaults to the model's `civil.parcel` zone. */
  readonly propertyLine?: readonly Vec2[];
  /** Include 3D building wall/slab shadow occlusion (default true). */
  readonly includeBuildingShadows?: boolean;
}

export interface ExteriorZoneSummary {
  readonly zoneId: string;
  readonly name: string;
  readonly areaSqFt: number;
  readonly gridCols: number;
  readonly gridRows: number;
  readonly avgFc: number;
  readonly minFc: number;
  readonly maxFc: number;
  readonly maxMinRatio: number;
  readonly avgMinRatio: number;
  readonly targetAvgFc: number;
  readonly targetMinFc: number;
  readonly maxToMinLimit: number;
  readonly pass: boolean;
  readonly failReasons: readonly string[];
  readonly gridPoints: readonly PhotometricGridPoint[];
}

export interface PropertyLineSpillPoint {
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly stationFt: number;
  readonly fc: number;
  readonly fail: boolean;
}

export interface ExteriorLuminaireScheduleRow {
  readonly key: string;
  readonly familyName: string;
  readonly typeName: string;
  readonly profileId: string;
  readonly mountingKind: "pole" | "wall_pack" | "bollard";
  readonly mountingHeightFt: number;
  readonly ratedLumens: number;
  readonly inputWatts: number;
  readonly tiltDeg: number;
  readonly quantity: number;
  readonly totalWatts: number;
  readonly marks: readonly string[];
  readonly elementIds: readonly string[];
}

/** Light the exterior fixtures send above horizontal in normal operation, as mounted and tilted. */
export interface ExteriorUplight {
  /** "not_checked" when there is no fixture to read, or a distribution can't answer for the upper half. */
  readonly status: "none" | "present" | "not_checked";
  /** Marks of the fixtures that send light up. */
  readonly marks: readonly string[];
  /** Marks of the fixtures whose upper half is unknown: an assumed distribution, or one that isn't Type C. */
  readonly uncheckedMarks: readonly string[];
  /** A sampled search found no uplight but the angular extent cannot rule it out. */
  readonly inconclusiveMarks?: readonly string[];
}

export interface ExteriorSitePhotometricsResult {
  readonly gridSpacingFt: number;
  readonly propertyLineSpacingFt: number;
  readonly maxPropertyLineFc: number;
  readonly zones: readonly ExteriorZoneSummary[];
  readonly propertyLinePoints: readonly PropertyLineSpillPoint[];
  readonly maxSpillFc: number;
  readonly avgSpillFc: number;
  readonly spillViolations: number;
  readonly passSpillLight: boolean;
  readonly uplight: ExteriorUplight;
  /** Marks of the fixtures whose light distribution was guessed from the family name, so their light levels are a preview. */
  readonly assumedPhotometryMarks: readonly string[];
  readonly luminaires: readonly ExteriorLuminaireScheduleRow[];
  readonly totalExteriorLuminaires: number;
  readonly totalExteriorWatts: number;
  readonly totalAreaSqFt: number;
  readonly overallAvgFc: number;
  readonly overallMinFc: number;
  readonly overallMaxFc: number;
  readonly overallMaxMinRatio: number;
  readonly overallAvgMinRatio: number;
  readonly gridPoints: readonly PhotometricGridPoint[];
  /** A complete site check needs a sampled perimeter and samples in every calculation zone. */
  readonly status: "pass" | "fail" | "not_checked";
  readonly passZones: boolean;
  readonly pass: boolean;
  readonly elapsedMs: number;
}

function roundNum(n: number, digits = 2): number {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
}

/** Keep extra digits when a spill violation would otherwise print as equal to its limit. */
export function spillFcText(fc: number, limit: number): string {
  let digits = 2;
  while (fc > limit && digits < 6 && Number(fc.toFixed(digits)) <= limit) digits++;
  return fc.toFixed(digits);
}

function pointInPoly(pt: Vec2, poly: readonly Vec2[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a === undefined || b === undefined) throw new Error("A site outline is missing a corner.");
    const xi = a.x;
    const yi = a.y;
    const xj = b.x;
    const yj = b.y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function zoneOutlineOf(zone: Zone): readonly Vec2[] | null {
  const b = zone.bounds as { readonly kind?: string; readonly outline?: readonly Vec2[] } | undefined;
  return b?.kind === "outline" && Array.isArray(b.outline) && b.outline.length >= 3 ? b.outline : null;
}

function directExteriorFc(
  lum: PlacedLuminaire,
  px: number,
  py: number,
  pz: number,
  occlusion: OcclusionIndex | null,
): number {
  const dzMm = pz - lum.zMm;
  const hMm = -dzMm;
  if (hMm <= 50) return 0;

  const dxMm = px - lum.xMm;
  const dyMm = py - lum.yMm;
  const horizSq = dxMm * dxMm + dyMm * dyMm;
  if (horizSq > MAX_EXTERIOR_LUMINAIRE_RADIUS_MM * MAX_EXTERIOR_LUMINAIRE_RADIUS_MM) return 0;

  const distSqMm = horizSq + hMm * hMm;
  const distMm = Math.sqrt(distSqMm);
  const cosTheta = hMm / distMm;
  if (cosTheta <= 1e-4) return 0;

  let lx = dxMm * lum.cosRot + dyMm * lum.sinRot;
  const ly = -dxMm * lum.sinRot + dyMm * lum.cosRot;
  let lz = dzMm;
  if (lum.sinTilt !== 0) {
    const tx = lx * lum.cosTilt - lz * lum.sinTilt;
    const tz = lx * lum.sinTilt + lz * lum.cosTilt;
    lx = tx;
    lz = tz;
  }

  const candela = sampleCandelaDirection(lum.photo.web, lx, ly, lz) * lum.photo.lumenScale * lum.tiltFactor;
  if (candela <= 1e-6) return 0;

  let transmittance = 1.0;
  if (occlusion) {
    // Check building wall/slab shadows (lift start 150 mm above grade so site slab/curb grazing never self-occludes)
    transmittance = occlusion.rayTransmittance(px, py, pz + 150, lum.xMm, lum.yMm, lum.zMm, {
      includeFurniture: false,
      includeStairs: false,
    });
    if (transmittance <= 0.01) return 0;
  }

  const distSqFt = distSqMm / SQMM_PER_SQFT;
  return (candela * lum.photo.llf * transmittance * cosTheta) / distSqFt;
}

/** Whether a Type C distribution, tilted this far, sends any light above horizontal. */
function sendsLightUp(lum: PlacedLuminaire): boolean | null {
  const web = lum.photo.web;
  const tilt = Math.acos(Math.max(-1, Math.min(1, lum.cosTilt)));
  // No tabulated direction, including interpolated values, can reach the upper hemisphere.
  const last = web.verticalAngles.at(-1);
  if (last !== undefined && last + (tilt * 180) / Math.PI <= 90) return false;
  if (lum.sinTilt === 0) return web.upwardLumens > 1e-6 ? true : null;
  // A tilted cutoff can send light above horizontal wholly below the first 1° sample.
  // Check halfway into this band in the direction that rises most with the tilt.
  const x0 = -Math.sign(lum.sinTilt) * Math.cos(tilt / 2);
  const z0 = Math.sin(tilt / 2);
  if (sampleCandelaDirection(web, x0 * lum.cosTilt - z0 * lum.sinTilt, 0, x0 * lum.sinTilt + z0 * lum.cosTilt) > 1e-6) return true;
  for (let elevation = 1; elevation < 90; elevation += 2) {
    const up = Math.sin((elevation * Math.PI) / 180);
    const out = Math.cos((elevation * Math.PI) / 180);
    for (let azimuth = 0; azimuth < 360; azimuth += 5) {
      const x = out * Math.cos((azimuth * Math.PI) / 180);
      const y = out * Math.sin((azimuth * Math.PI) / 180);
      // The same turn into the fixture's own axes as directExteriorFc.
      const candela = sampleCandelaDirection(lum.photo.web, x * lum.cosTilt - up * lum.sinTilt, y, x * lum.sinTilt + up * lum.cosTilt);
      if (candela > 1e-6) return true;
    }
  }
  // The samples can miss a narrow lobe between adjacent angles.
  return null;
}

function uplightOf(lums: readonly PlacedLuminaire[]): ExteriorUplight {
  const marks: string[] = [];
  const uncheckedMarks: string[] = [];
  const inconclusiveMarks: string[] = [];
  for (const lum of lums) {
    if (lum.photo.inferredProfile || lum.photo.web.photometricType !== 1) uncheckedMarks.push(lum.mark);
    else {
      const up = sendsLightUp(lum);
      if (up === true) marks.push(lum.mark);
      else if (up === null) inconclusiveMarks.push(lum.mark);
    }
  }
  const status = marks.length > 0 ? "present" : lums.length === 0 || uncheckedMarks.length > 0 || inconclusiveMarks.length > 0 ? "not_checked" : "none";
  return { status, marks, uncheckedMarks, ...(inconclusiveMarks.length ? { inconclusiveMarks } : {}) };
}

/** The most a post stands clear of its footing: grout, leveling nuts or a base plate. */
const FOOTING_GAP_MM = 75;
/** A solid on a footing is a post only when it reaches higher than this; shorter, it may be the head or cap of a pole drawn down from its light. */
const SHORTEST_POST_MM = 450;
/** A footing is at least this many times as wide as its post, both ways in plan. A shaft is seldom that much wider than its own lantern. */
const FOOTING_TO_POST = 1.5;

type SolidBounds = ReturnType<typeof localBounds>;

/** Clearly more above the insertion than below it: by a tenth, so a centered housing a few millimeters off isn't a post. */
const mostlyAbove = ({ min, max }: SolidBounds): boolean => max[2] > 1 && max[2] > -1.1 * min[2];

/** Whether a floor body stands up from its insertion, rather than being placed at its light. */
function standsOnInsertion(solids: Parameters<typeof localBounds>[0]): boolean {
  // A shaft buried less than it stands still counts.
  if (mostlyAbove(localBounds(solids))) return true;
  // Footings and anchors can go deeper than the body is tall. Then look for a
  // base resting on the insertion, give or take 1 mm, or a post on a clearly
  // wider footing. A pole drawn down from its light can look alike, with its shaft as the
  // footing and its head as the post, so a low head, or one about as wide as the shaft, doesn't count.
  const all = solids.map((solid) => localBounds([solid]));
  return all.some((post) => mostlyAbove(post) && (Math.abs(post.min[2]) < 1 || (post.max[2] > SHORTEST_POST_MM && all.some((footing) =>
    footing.min[2] < 0 && footing.min[2] < post.min[2] && post.min[2] - footing.max[2] <= FOOTING_GAP_MM
    && ([0, 1] as const).every((axis) => footing.min[axis] <= post.min[axis] + 1 && footing.max[axis] >= post.max[axis] - 1
      && footing.max[axis] - footing.min[axis] >= FOOTING_TO_POST * (post.max[axis] - post.min[axis]))))));
}

/** The host determines how a fixture mounts. Only the site designation,
 * product evidence or location can establish that it belongs outside. */
function exteriorEntry(model: ModelState, lum: PlacedLuminaire, buildingOutlines: readonly (readonly Vec2[])[]) {
  const part = model.elements[lum.id];
  if (part?.kind !== "part" || part.planned) return null;
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const { familyName, typeName } = type.definition;
  const text = `${familyName} ${typeName} ${lum.photo.profileId}`.toLowerCase();
  const pole = /\b(pole|area\s*light|site_area_pole|site\s*light|parking|shoebox)\b/.test(text);
  const bollard = /\bbollard\b/.test(text);
  const named = /\b(exterior|wall\s*pack|sconce|flood|site)\b/.test(text) && !/\bexit\b/.test(text);
  const onFace = part.host?.kind === "wall_face" || part.host?.kind === "linked_wall_face";
  // A product label cannot put a wall fixture outside when its modeled
  // face points indoors. Keep explicit site designations authoritative.
  if (!lum.site && ((onFace && buildingOutlines.length > 0) || (!pole && !bollard && !named))) {
    // Local +Y faces out of the host. Probe 1 mm into that side so a
    // fixture exactly on a slab edge is independent of polygon winding.
    const point = onFace ? { x: lum.xMm - lum.sinRot, y: lum.yMm + lum.cosRot } : part.position;
    if (!buildingOutlines.length || buildingOutlines.some(poly => pointInPoly(point, poly))) return null;
  }

  const mountingKind: ExteriorLuminaireScheduleRow["mountingKind"] =
    lum.mountKind === "wall" ? "wall_pack"
      : bollard ? "bollard"
      : lum.mountKind === "pole" || pole || (!named && lum.zMm - lum.levelElevationMm > 4200) ? "pole"
      : "wall_pack";
  // A floor body modeled up from its base moves with its pedestal at
  // every elevation. A marker centered on the light or a pole modeled
  // down from its head already places the source at the insertion.
  if (mountingKind !== "wall_pack" && partHosting(part.typeId, type.definition, part.mount)?.mode === "floor") {
    const solids = placedGeometry(type, part);
    const lens = siteLens(solids);
    if (lens) {
      const center = partToWorld(part, { x: (lens.minX + lens.maxX) / 2, y: (lens.minY + lens.maxY) / 2 });
      lum = { ...lum, xMm: center.x, yMm: center.y, zMm: lum.zMm + lens.minZ };
    } else if (standsOnInsertion(solids)) {
      lum = { ...lum, zMm: lum.zMm + localBounds(solids).max[2] };
    }
  }
  return { lum, mountingKind, familyName, typeName };
}

function findGradingSurfaceId(model: ModelState): ElementId | null {
  let fallback: ElementId | null = null;
  for (const el of Object.values(model.elements) as BimElement[]) {
    if (String(el.kind) !== "civil.grading_surface") continue;
    if (storedField(el, "role") === "proposed") return el.id;
    if (!fallback) fallback = el.id;
  }
  return fallback;
}

function sampleGradeZMm(model: ModelState, surfaceId: ElementId | null, xMm: number, yMm: number, fallbackZMm: number): number {
  if (!surfaceId) return fallbackZMm;
  const q = querySurfaceElevation(model.elements, xMm, yMm, { elementId: surfaceId });
  return q && Number.isFinite(q.elevationMm) ? q.elevationMm : fallbackZMm;
}

// IES names and ratings do not identify the angular distribution. Compare
// optical data only and keep both the LM-63 payload and metadata off the row.
const distributionKeys = new WeakMap<IesPhotometricWeb, string>();
function distributionKey(web: IesPhotometricWeb): string {
  const cached = distributionKeys.get(web);
  if (cached) return cached;
  const key = sha256HexOf(JSON.stringify([
    web.photometricType, web.horizontalAngles, web.verticalAngles, web.candelaScale,
    web.candela, web.tiltMode, web.tilt,
  ]));
  distributionKeys.set(web, key);
  return key;
}

const EXTERIOR_MEMO = new WeakMap<ModelState["elements"], Map<string, ExteriorSitePhotometricsResult>>();

export function evaluateExteriorSitePhotometrics(
  model: ModelState,
  options: ExteriorSitePhotometricsOptions = {},
): ExteriorSitePhotometricsResult {
  const canMemo = !options.zones && !options.zonesOnly && !options.propertyLine;
  const cacheKey = canMemo
    ? `${options.gridSpacingFt ?? 10}|${options.propertyLineSpacingFt ?? 10}|${options.maxPropertyLineFc ?? 0.5}|${options.targetAvgFc ?? 1.0}|${options.targetMinFc ?? 0.2}|${options.maxToMinRatio ?? 15}|${options.includeBuildingShadows ?? true}`
    : null;
  if (cacheKey) {
    const hit = EXTERIOR_MEMO.get(model.elements)?.get(cacheKey);
    if (hit) return hit;
  }

  const t0 = Date.now();
  const gridSpacingFt = Math.max(2, Math.min(40, options.gridSpacingFt ?? 10));
  const propertyLineSpacingFt = Math.max(2, Math.min(50, options.propertyLineSpacingFt ?? 10));
  const maxPropertyLineFc = options.maxPropertyLineFc ?? 0.5;
  const defaultTargetAvgFc = options.targetAvgFc ?? 1.0;
  const defaultTargetMinFc = options.targetMinFc ?? 0.2;
  const defaultMaxToMin = options.maxToMinRatio ?? 15;
  const includeBuildingShadows = options.includeBuildingShadows ?? true;

  // Ground building outlines (exclude roofs and civil site slabs so paving/turf slabs never mask exterior lighting)
  const buildingOutlines: (readonly Vec2[])[] = [];
  for (const slab of elementsOfKind(model.elements, "slab") as Iterable<Slab>) {
    if (storedField(slab, "role") === "roof") continue;
    if (slab.partition?.discipline === "civil") continue;
    if (slab.id.startsWith("site-slab-") || (typeof slab.typeId === "string" && slab.typeId.startsWith("type-slab-civil"))) continue;
    if (Array.isArray(slab.outline) && slab.outline.length >= 3) {
      buildingOutlines.push(slab.outline);
    }
  }

  const exteriorEntries = [];
  for (const lum of collectPlacedLuminaires(model)) {
    const entry = exteriorEntry(model, lum, buildingOutlines);
    if (entry) exteriorEntries.push(entry);
  }
  const exteriorLums = exteriorEntries.map((e) => e.lum).filter(emitsNormalLight);

  // Build Exterior Luminaire Schedule rows
  const schedMap = new Map<
    string,
    {
      familyName: string;
      typeName: string;
      profileId: string;
      mountingKind: "pole" | "wall_pack" | "bollard";
      mountingHeightFt: number;
      ratedLumens: number;
      inputWatts: number;
      tiltDeg: number;
      quantity: number;
      totalWatts: number;
      marks: string[];
      elementIds: string[];
    }
  >();

  let totalExteriorWatts = 0;
  for (const entry of exteriorEntries) {
    const mhFt = roundNum((entry.lum.zMm - entry.lum.levelElevationMm) / MM_PER_FT, 1);
    const lumens = Math.round(entry.lum.photo.normalLumens);
    const watts = roundNum(entry.lum.photo.watts, 1);
    const profileId = entry.lum.photo.profileId ?? "custom_ies";
    const photo = entry.lum.photo;
    const key = JSON.stringify([
      entry.familyName, entry.typeName, profileId, entry.mountingKind, mhFt, lumens, watts,
      photo.tiltDeg, photo.fromFile ? distributionKey(photo.web) : null,
    ]);
    totalExteriorWatts += watts;
    const prev = schedMap.get(key);
    if (prev) {
      prev.quantity += 1;
      prev.totalWatts = roundNum(prev.totalWatts + watts, 1);
      prev.marks.push(entry.lum.mark);
      prev.elementIds.push(entry.lum.id);
    } else {
      schedMap.set(key, {
        familyName: entry.familyName,
        typeName: entry.typeName,
        profileId,
        mountingKind: entry.mountingKind,
        mountingHeightFt: mhFt,
        ratedLumens: lumens,
        inputWatts: watts,
        tiltDeg: roundNum(entry.lum.photo.tiltDeg, 1),
        quantity: 1,
        totalWatts: watts,
        marks: [entry.lum.mark],
        elementIds: [entry.lum.id],
      });
    }
  }
  const luminaires: ExteriorLuminaireScheduleRow[] = [...schedMap.entries()]
    .map(([key, r]) => ({ key, ...r }))
    .sort((a, b) => a.typeName.localeCompare(b.typeName) || a.key.localeCompare(b.key, "en", { numeric: true }));

  // Collect exterior calculation zones
  const targetZones: {
    readonly id: string;
    readonly name: string;
    readonly outline: readonly Vec2[];
    readonly targetAvgFc: number;
    readonly targetMinFc: number;
    readonly maxUniformityRatio: number;
  }[] = [];

  if (!options.zonesOnly) {
    for (const z of elementsOfKind(model.elements, "zone") as Iterable<Zone>) {
      const cls = z.classId ?? String(z.purpose);
      if (!EXTERIOR_ZONE_CLASSES.has(cls)) continue;
      const out = zoneOutlineOf(z);
      targetZones.push({
        id: z.id,
        name: z.name || z.id,
        outline: out ?? [],
        targetAvgFc: defaultTargetAvgFc,
        targetMinFc: defaultTargetMinFc,
        maxUniformityRatio: defaultMaxToMin,
      });
    }
  }
  if (options.zones) {
    for (const cz of options.zones) {
      targetZones.push({
        id: cz.id,
        name: cz.name,
        outline: cz.outline,
        targetAvgFc: cz.targetAvgFc ?? defaultTargetAvgFc,
        targetMinFc: cz.targetMinFc ?? defaultTargetMinFc,
        maxUniformityRatio: cz.maxUniformityRatio ?? defaultMaxToMin,
      });
    }
  }

  // Resolve property line polygon (explicit or civil.parcel zone)
  // An explicit invalid boundary must never fall back to a different parcel.
  let propertyLine: readonly Vec2[] | null = options.propertyLine ?? null;
  if (options.propertyLine === undefined) {
    for (const z of elementsOfKind(model.elements, "zone") as Iterable<Zone>) {
      if (z.classId === "civil.parcel" || String(z.purpose) === "civil.parcel") {
        const out = zoneOutlineOf(z);
        if (out) {
          propertyLine = out;
          break;
        }
      }
    }
  }

  const occlusion = includeBuildingShadows ? occlusionIndexOf(model) : null;
  const surfaceId = findGradingSurfaceId(model);
  const spacingMm = gridSpacingFt * MM_PER_FT;

  // Evaluate exterior calculation zones
  const zoneSummaries: ExteriorZoneSummary[] = [];
  const allGridPoints: PhotometricGridPoint[] = [];
  let totalAreaSqFt = 0;
  let weightedSumFc = 0;
  let overallMinFc = Infinity;
  let overallMaxFc = 0;

  for (const tz of targetZones) {
    // Keep unsampleable areas visible to callers and on the schedule.
    const valid = !areaRingsProblem(tz.outline);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of valid ? tz.outline : []) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const cols = Math.max(1, Math.floor((maxX - minX) / spacingMm));
    const rows = valid ? Math.max(1, Math.floor((maxY - minY) / spacingMm)) : 0;
    const startX = minX + ((maxX - minX) - (cols - 1) * spacingMm) * 0.5;
    const startY = minY + ((maxY - minY) - (rows - 1) * spacingMm) * 0.5;

    const pts: PhotometricGridPoint[] = [];
    let sumFc = 0;
    let minFc = Infinity;
    let maxFc = 0;

    for (let r = 0; r < rows; r++) {
      const y = startY + r * spacingMm;
      for (let c = 0; c < cols; c++) {
        const x = startX + c * spacingMm;
        if (!pointInPoly({ x, y }, tz.outline)) continue;
        // Skip points inside ground building footprint
        if (buildingOutlines.some((b) => pointInPoly({ x, y }, b))) continue;
        const zMm = sampleGradeZMm(model, surfaceId, x, y, 0);
        let fc = 0;
        for (const lum of exteriorLums) {
          fc += directExteriorFc(lum, x, y, zMm, occlusion);
        }
        const roundedFc = roundNum(fc, 2);
        const fail = roundedFc < tz.targetMinFc;
        pts.push({
          xMm: x,
          yMm: y,
          zMm,
          col: c,
          row: r,
          fc: roundedFc,
          directFc: roundedFc,
          fail,
          surfaceKind: "workplane",
        });
        sumFc += roundedFc;
        if (roundedFc < minFc) minFc = roundedFc;
        if (roundedFc > maxFc) maxFc = roundedFc;
      }
    }

    const areaSqFt = valid ? roundNum(outlineAreaMm2(tz.outline) / SQMM_PER_SQFT, 1) : 0;
    const avgFc = pts.length > 0 ? roundNum(sumFc / pts.length, 2) : 0;
    const safeMin = pts.length > 0 ? roundNum(minFc, 2) : 0;
    const safeMax = pts.length > 0 ? roundNum(maxFc, 2) : 0;
    const maxMinRatio = safeMin > 0.01 ? roundNum(safeMax / safeMin, 1) : safeMax > 0 ? 999 : 1;
    const avgMinRatio = safeMin > 0.01 ? roundNum(avgFc / safeMin, 1) : avgFc > 0 ? 999 : 1;

    const failReasons: string[] = [];
    if (pts.length > 0) {
      if (avgFc < tz.targetAvgFc) failReasons.push(`avg ${avgFc} fc < ${tz.targetAvgFc} fc`);
      if (safeMin < tz.targetMinFc) failReasons.push(`min ${safeMin} fc < ${tz.targetMinFc} fc`);
      if (maxMinRatio > tz.maxUniformityRatio) failReasons.push(`max:min ${maxMinRatio}:1 > ${tz.maxUniformityRatio}:1`);
    }

    zoneSummaries.push({
      zoneId: tz.id,
      name: tz.name,
      areaSqFt,
      gridCols: cols,
      gridRows: rows,
      avgFc,
      minFc: safeMin,
      maxFc: safeMax,
      maxMinRatio,
      avgMinRatio,
      targetAvgFc: tz.targetAvgFc,
      targetMinFc: tz.targetMinFc,
      maxToMinLimit: tz.maxUniformityRatio,
      pass: pts.length > 0 && failReasons.length === 0,
      failReasons,
      gridPoints: pts,
    });

    allGridPoints.push(...pts);
    if (pts.length > 0) {
      totalAreaSqFt += areaSqFt;
      weightedSumFc += avgFc * areaSqFt;
      if (safeMin < overallMinFc) overallMinFc = safeMin;
      if (safeMax > overallMaxFc) overallMaxFc = safeMax;
    }
  }

  // Evaluate property-line spill-light points
  const propertyLinePoints: PropertyLineSpillPoint[] = [];
  let maxSpillFc = 0;
  let sumSpillFc = 0;
  let spillViolations = 0;
  const plStepMm = propertyLineSpacingFt * MM_PER_FT;

  if (propertyLine && !areaRingsProblem(propertyLine)) {
    let stationMm = 0;
    for (let i = 0; i < propertyLine.length; i++) {
      const a = propertyLine[i];
      const b = propertyLine[(i + 1) % propertyLine.length];
      if (!a || !b) throw new Error("The property line is missing a corner.");
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(segLen / plStepMm));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        const zMm = sampleGradeZMm(model, surfaceId, x, y, 0);
        let fc = 0;
        for (const lum of exteriorLums) {
          fc += directExteriorFc(lum, x, y, zMm, occlusion);
        }
        const fail = fc > maxPropertyLineFc + 1e-6;
        if (fail) spillViolations++;
        if (fc > maxSpillFc) maxSpillFc = fc;
        sumSpillFc += fc;
        propertyLinePoints.push({
          xMm: x,
          yMm: y,
          zMm,
          stationFt: roundNum((stationMm + segLen * t) / MM_PER_FT, 1),
          fc,
          fail,
        });
      }
      stationMm += segLen;
    }
  }

  const overallAvgFc = totalAreaSqFt > 0 ? roundNum(weightedSumFc / totalAreaSqFt, 2) : 0;
  const safeOverallMin = Number.isFinite(overallMinFc) ? roundNum(overallMinFc, 2) : 0;
  const safeOverallMax = roundNum(overallMaxFc, 2);
  const overallMaxMinRatio = safeOverallMin > 0.01 ? roundNum(safeOverallMax / safeOverallMin, 1) : safeOverallMax > 0 ? 999 : 1;
  const overallAvgMinRatio = safeOverallMin > 0.01 ? roundNum(overallAvgFc / safeOverallMin, 1) : overallAvgFc > 0 ? 999 : 1;
  const avgSpillFc = propertyLinePoints.length > 0 ? roundNum(sumSpillFc / propertyLinePoints.length, 2) : 0;
  const passSpillLight = propertyLinePoints.length > 0 && spillViolations === 0;
  const passZones = zoneSummaries.length > 0 && zoneSummaries.every((z) => z.pass);
  const pass = passZones && passSpillLight;
  // Missing samples cannot clear a site or conceal an observed violation.
  const failed = spillViolations > 0 || zoneSummaries.some((z) => z.failReasons.length > 0);

  const result: ExteriorSitePhotometricsResult = {
    gridSpacingFt,
    propertyLineSpacingFt,
    maxPropertyLineFc,
    zones: zoneSummaries,
    propertyLinePoints,
    maxSpillFc,
    avgSpillFc,
    spillViolations,
    passSpillLight,
    uplight: uplightOf(exteriorLums),
    assumedPhotometryMarks: exteriorLums.filter((l) => l.photo.inferredProfile).map((l) => l.mark),
    luminaires,
    totalExteriorLuminaires: exteriorEntries.length,
    totalExteriorWatts: roundNum(totalExteriorWatts, 1),
    totalAreaSqFt: roundNum(totalAreaSqFt, 1),
    overallAvgFc,
    overallMinFc: safeOverallMin,
    overallMaxFc: safeOverallMax,
    overallMaxMinRatio,
    overallAvgMinRatio,
    gridPoints: allGridPoints,
    passZones,
    pass,
    status: pass ? "pass" : failed ? "fail" : "not_checked",
    elapsedMs: Date.now() - t0,
  };

  if (cacheKey) {
    let bucket = EXTERIOR_MEMO.get(model.elements);
    if (!bucket) {
      bucket = new Map();
      EXTERIOR_MEMO.set(model.elements, bucket);
    }
    bucket.set(cacheKey, result);
  }
  return result;
}

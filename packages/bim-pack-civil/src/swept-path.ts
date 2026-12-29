import { z } from "zod";
import {
  sweptPlanRings,
  storedField,
  elementsOfKind,
  isLiveElement,
  fineLengthText,
  unitSystemOf,
  type UnitSystem,
  type BimElement,
  type ModelState,
  type Primitive,
  type Vec2,
  type Zone,
  partLabelOf,
} from "@permitzip/bim-kernel";
import { defineCalc, type CalcOutput, type CalcValue, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { civilStationText } from "./stationing";
import { GRADING_SURFACE_KIND } from "./surfaces";
import {
  evaluateSweptPathTerrain, trackWidthMmOf, sweptPathLimitsSchema, sweptPathTerrainSchema,
  type SweptPathLimits, type SweptPathTerrainConflict,
} from "./swept-path-terrain";
import { decodeFeatureLineRecord, readFeatureLines, resolveFeatureLinePoints, type FeatureLine } from "./feature-lines";
import { isWholeOutline } from "./building-floors";
import { CIVIL_PACK_ID } from "./ids";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { planBounds, solidsUnderVehicle, SWEPT_PATH_FLUSH_MM, SWEPT_PATH_OVERHEAD_MM, type ModelSolid, type SolidsModel, type SweptSolidCounts, type VehicleRect } from "./swept-path-solids";
import {
  discoverBuildingGeometry,
  isZoneOfCivilClass,
  pointInPolygon,
  polygonsOverlap,
  segmentsIntersectStrict,
  zoneOutlineOf,
} from "./site-zoning";
import { siteDistanceText } from "./units-text";

import { type CivilCitation as Citation } from "./citations";
type CalcStep = NonNullable<CalcOutput<unknown>["steps"]>[number];
type CalcIssue = NonNullable<CalcOutput<unknown>["issues"]>[number];
const round = (n: number, d = 2): number => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/**
 * Pure-TypeScript Kinematic Ackerman / Bicycle & Articulated-Trailer Vehicle
 * Swept-Path Solver (Issue #318 — built-in AutoTURN replacement).
 *
 * Supports AASHTO & NFPA standard design vehicles (`fire_apparatus`, `su_30`,
 * `refuse_truck`, `wb_50`, `wb_67`, plus custom dimensions) driven along any
 * centerline polyline or `civil.feature_line` (`role: "swept_path"`).
 *
 * Outputs body swept envelope polygons, outer/inner tire tracks, clearance
 * buffer polygon, minimum achieved turning radius, and obstacle conflicts
 * checked against model curbs, islands, parking stalls, building footprints and
 * solids that stand above the pavement.
 */

const MM_PER_FT = 304.8;
const DEG = Math.PI / 180;

const CITE_AASHTO_GDHS: Citation = {
  source: "method",
  code: "AASHTO Green Book (GDHS) / NFPA 1901 / IFC App. D",
  edition: "7th Ed. (2018)",
  clause: "Ch. 2 Design Vehicles & IFC Appendix D Fire Apparatus Access",
  text: "AASHTO Policy on Geometric Design of Highways and Streets (7th Ed.) Ch. 2 & IFC Appendix D — kinematic turning templates and minimum fire apparatus access radii (check against the adopted fire code)",
};

/** The WB-50's dimensions are the 2001 edition's, not those of the 7th edition cited for the other vehicles. */
const CITE_WB_50: Citation = {
  source: "method",
  code: "AASHTO Green Book (GDHS) / NCHRP Report 505",
  edition: "2001",
  clause: "NCHRP Report 505, Tables 19 and 20 (WB-50), pp. 24, 26",
  detail: "Table 19 gives 8.5 ft width and 55 ft length. The model uses WB1 and WB2 with a centered kingpin, a 2 ft tractor tail, a 3 ft trailer nose and a 34° steering limit. Table 20 lists 45 ft design, 41 ft front axle centerline and 17 ft inside radii. Simulated body clearance can differ.",
  text: "WB-50 dimensions from the 2001 AASHTO Green Book, NCHRP Report 505, Tables 19 and 20. Verify the vehicle and steering assumptions for this project.",
};

export const DESIGN_VEHICLE_IDS = ["fire_apparatus", "su_30", "refuse_truck", "wb_50", "wb_67"] as const;
export type DesignVehicleId = (typeof DESIGN_VEHICLE_IDS)[number];

/** Optional vertical limits are vehicle or project inputs, never inferred from a vehicle name. */
export interface DesignVehicleSpec extends SweptPathLimits {
  readonly id: string;
  readonly name: string;
  /** Vehicle body width in feet. */
  readonly widthFt: number;
  /** Wheel spacing across the vehicle, center to center, in feet. No more than the body width; defaults to 0.88 of it. */
  readonly trackWidthFt?: number;
  /** Front-to-rear tractor axle wheelbase in feet. */
  readonly wheelbaseFt: number;
  /** Front overhang ahead of front steer axle in feet. */
  readonly frontOverhangFt: number;
  /** Rear overhang behind tractor rear axle in feet. */
  readonly rearOverhangFt: number;
  /** Maximum front-wheel steering angle in degrees. */
  readonly maxSteerAngleDeg: number;
  /** Optional articulated semitrailer dimensions (kingpin to rear trailer axle). */
  readonly trailer?: {
    /** Kingpin offset ahead of tractor rear axle in feet (positive = forward of rear axle). */
    readonly kingpinOffsetFt: number;
    /** Distance from kingpin to trailer rear axle in feet. */
    readonly wheelbaseFt: number;
    /** Trailer overhang ahead of kingpin in feet. */
    readonly frontOverhangFt: number;
    /** Trailer overhang behind rear axle in feet. */
    readonly rearOverhangFt: number;
    /** Trailer body width in feet. */
    readonly widthFt: number;
    /** Trailer wheel spacing in feet. Defaults to 0.88 of the trailer body width. */
    readonly trackWidthFt?: number;
  };
}

// Per-dimension analysis bounds, not vehicle design defaults. The lower bound
// keeps axle and track math above its numerical epsilon. The upper bound keeps
// the existing 300 mm terrain sampling work bounded for each solved station.
const dimensionFt = z.number().finite().min(0.1).max(100);
const overhangFt = z.number().finite().min(0).max(100);
const bodyDimensionsSchema = z.object({
  widthFt: dimensionFt,
  trackWidthFt: dimensionFt.optional(),
  wheelbaseFt: dimensionFt,
  frontOverhangFt: overhangFt,
  rearOverhangFt: overhangFt,
});
// The obstacle and ground coverage checks follow the body outline, so the wheels must stay inside it.
const wheelsInsideBody = (v: { readonly widthFt: number; readonly trackWidthFt?: number | undefined }) =>
  v.trackWidthFt === undefined || v.trackWidthFt <= v.widthFt;
const wheelsOutside = { path: ["trackWidthFt"], message: "Wheel spacing can't be more than the body width. Reduce trackWidthFt or increase widthFt." };
const customVehicleSchema = sweptPathLimitsSchema.extend({
  ...bodyDimensionsSchema.shape,
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  // Below 3°, the existing solver floors tan(steer) for its radius receipt.
  maxSteerAngleDeg: z.number().finite().min(3).max(80),
  trailer: bodyDimensionsSchema.extend({
    kingpinOffsetFt: z.number().finite().min(-100).max(100),
  }).strict().refine(wheelsInsideBody, wheelsOutside).optional(),
}).strict().refine(wheelsInsideBody, wheelsOutside);

const sweptPathVehicleInput = z.union([z.enum(DESIGN_VEHICLE_IDS), customVehicleSchema]);

export const DESIGN_VEHICLES: Readonly<Record<DesignVehicleId, DesignVehicleSpec>> = {
  fire_apparatus: {
    id: "fire_apparatus",
    name: "Fire Apparatus / Aerial Ladder (NFPA 1901 / IFC App. D)",
    widthFt: 8.5,
    wheelbaseFt: 22.0,
    frontOverhangFt: 10.0,
    rearOverhangFt: 10.0,
    maxSteerAngleDeg: 40,
  },
  su_30: {
    id: "su_30",
    name: "AASHTO SU-30 Single-Unit Delivery Truck",
    widthFt: 8.0,
    wheelbaseFt: 20.0,
    frontOverhangFt: 4.0,
    rearOverhangFt: 6.0,
    maxSteerAngleDeg: 31.5,
  },
  refuse_truck: {
    id: "refuse_truck",
    name: "Commercial Front-Loader Refuse Truck",
    widthFt: 8.5,
    wheelbaseFt: 21.0,
    frontOverhangFt: 6.0,
    rearOverhangFt: 8.0,
    maxSteerAngleDeg: 35,
  },
  // 2001 Green Book, NCHRP Report 505, Table 19, US customary (p. 24):
  // 3.0 front + 14.6 WB1 + 35.4 WB2 + 2.0 rear = 55.0 ft. Use the published
  // wheelbases for the single-axle model. The separate 37.5 ft typical kingpin
  // dimension and the tandem rear axle in note e are not additional lengths.
  wb_50: {
    id: "wb_50",
    name: "AASHTO WB-50 Intermediate Semitrailer",
    widthFt: 8.5,
    wheelbaseFt: 14.6,
    frontOverhangFt: 3.0,
    rearOverhangFt: 2.0,
    maxSteerAngleDeg: 34,
    trailer: {
      kingpinOffsetFt: 0,
      wheelbaseFt: 35.4,
      frontOverhangFt: 3.0,
      rearOverhangFt: 2.0,
      widthFt: 8.5,
    },
  },
  wb_67: {
    id: "wb_67",
    name: "AASHTO WB-67 Interstate Semitrailer",
    widthFt: 8.5,
    wheelbaseFt: 21.5,
    frontOverhangFt: 4.0,
    rearOverhangFt: 2.5,
    maxSteerAngleDeg: 34,
    trailer: {
      kingpinOffsetFt: 1.5,
      wheelbaseFt: 45.5,
      frontOverhangFt: 3.0,
      rearOverhangFt: 4.5,
      widthFt: 8.5,
    },
  },
};

export interface SweptPathPose {
  /** Distance along the input centerline from the starting front axle. */
  readonly stationMm: number;
  readonly frontAxle: Vec2;
  readonly rearAxle: Vec2;
  readonly headingRad: number;
  readonly steerAngleDeg: number;
  readonly tractorCorners: readonly [Vec2, Vec2, Vec2, Vec2]; // FL, FR, RR, RL
  readonly trailerCorners?: readonly [Vec2, Vec2, Vec2, Vec2];
}

export interface SweptPathObstacleConflict {
  readonly obstacleId: string;
  readonly obstacleName: string;
  /** `solid`: any modelled body or slab edge that stands above the pavement, such as a curb drawn as a sweep. */
  readonly obstacleKind: "building" | "curb" | "island" | "parking_stall" | "solid";
  readonly contactPointMm: Vec2;
  /** How far a `solid` stands above the pavement. */
  readonly raisedMm?: number;
  readonly message: string;
}

/** Only obstacles drawn this close to the path are counted: a curb across the site says nothing about the curbs here. */
const COUNTED_WITHIN_MM = 9144;

/** How many of each kind stand near the path, so a result can't claim what it didn't look at. */
export interface SweptPathChecked {
  /** `curb_top` feature lines. */
  readonly curbLines: number;
  readonly plantingBeds: number;
  readonly parkingBays: number;
  readonly buildingFootprints: number;
  /** Modelled solids the vehicle passes over, under or through. */
  readonly solids: SweptSolidCounts;
}

export interface SweptPathResult {
  readonly vehicle: DesignVehicleSpec;
  /** Present only when the input supplied custom dimensions rather than a preset id. */
  readonly vehicleSource?: "custom";
  readonly centerlineMm: readonly Vec2[];
  readonly totalLengthFt: number;
  /** A finite turn can also round to the historical 999 ft tangent marker. */
  readonly hasTurn: boolean;
  readonly minTurningRadiusFt: number;
  readonly theoreticalMinRadiusFt: number;
  readonly maxSteerAngleUsedDeg: number;
  readonly steerSaturated: boolean;
  readonly clearanceBufferFt: number;
  readonly poses: readonly SweptPathPose[];
  /** Largest exterior boundary of the sampled tractor and trailer footprints. */
  readonly bodyEnvelopeMm: readonly Vec2[];
  /** Closed polygon outlining body + clearance buffer. */
  readonly clearanceEnvelopeMm: readonly Vec2[];
  /** All sampled boundaries, including separate pieces and clockwise holes. */
  readonly bodyRingsMm: readonly (readonly Vec2[])[];
  readonly clearanceRingsMm: readonly (readonly Vec2[])[];
  /** Per-station extremes. Joining these alone can miss a swinging corner. */
  readonly leftBodyTrackMm: readonly Vec2[];
  readonly rightBodyTrackMm: readonly Vec2[];
  readonly leftTireTrackMm: readonly Vec2[];
  readonly rightTireTrackMm: readonly Vec2[];
  readonly conflicts: readonly SweptPathObstacleConflict[];
  /** Null when no model obstacles were checked. */
  readonly checked: SweptPathChecked | null;
  /** False too when a shape that may be in the way could not be read. */
  readonly pass: boolean;
}

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= 2 * Math.PI;
  while (r < -Math.PI) r += 2 * Math.PI;
  return r;
}

const DEFAULT_STATION_MM = 300;

/** Resample an open polyline at uniform arc-length steps (mm). */
function resamplePolyline(pts: readonly Vec2[], stepMm: number): (Vec2 & { stationMm: number })[] {
  const first = pts[0];
  if (!first) return [];
  const out = [{ x: first.x, y: first.y, stationMm: 0 }];
  let startMm = 0;
  let carry = 0;
  let last = first;
  for (const b of pts.slice(1)) {
    const a = last;
    last = b;
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 1e-6) continue;
    let dist = stepMm - carry;
    while (dist <= segLen) {
      const t = dist / segLen;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, stationMm: startMm + dist });
      dist += stepMm;
    }
    carry = segLen - (dist - stepMm);
    startMm += segLen;
  }
  const tail = out.at(-1);
  if (tail && startMm - tail.stationMm > 1e-6) out.push({ x: last.x, y: last.y, stationMm: startMm });
  return out;
}

function bodyBoxCorners(
  origin: Vec2,
  headingRad: number,
  forwardMm: number,
  backwardMm: number,
  halfWidthMm: number,
): readonly [Vec2, Vec2, Vec2, Vec2] {
  const c = Math.cos(headingRad);
  const s = Math.sin(headingRad);
  // Local +X = forward, local +Y = left
  const toWorld = (lx: number, ly: number): Vec2 => ({
    x: origin.x + lx * c - ly * s,
    y: origin.y + lx * s + ly * c,
  });
  return [
    toWorld(forwardMm, halfWidthMm), // Front-Left
    toWorld(forwardMm, -halfWidthMm), // Front-Right
    toWorld(-backwardMm, -halfWidthMm), // Rear-Right
    toWorld(-backwardMm, halfWidthMm), // Rear-Left
  ];
}

function rectIntersectsPolyline(rect: readonly Vec2[], line: readonly Vec2[]): Vec2 | null {
  for (const p of line) {
    if (pointInPolygon(p, rect)) return p;
  }
  // Runs for every pose against every curb, so it reads the line in place and copies nothing.
  const lastCorner = rect.at(-1);
  let a1 = line[0];
  if (!a1 || !lastCorner) return null;
  for (let i = 1; i < line.length; i++) {
    const a2 = line[i];
    if (!a2) break;
    let b1 = lastCorner;
    for (const b2 of rect) {
      if (segmentsIntersectStrict(a1, a2, b1, b2)) {
        return { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
      }
      b1 = b2;
    }
    a1 = a2;
  }
  return null;
}

/**
 * Pure kinematic Ackerman / bicycle + articulated-trailer solver along a
 * centerline polyline (`centerlineMm` in model millimetres).
 */
export function solveVehicleSweptPath(
  centerlineMm: readonly Vec2[],
  vehicle: DesignVehicleSpec,
  options: {
    readonly stepMm?: number;
    readonly clearanceBufferFt?: number;
    readonly model?: SolidsModel;
    readonly ignoreElementIds?: ReadonlySet<string>;
    /** The feature line being driven, for its level and phases. */
    readonly pathId?: string | undefined;
    /** The surface to measure solids from. Without one: the slab under the vehicle, then a grading surface, then the level. */
    readonly surfaceId?: string | undefined;
    /** An index of the model's solids, when the caller has one. */
    readonly solidsNear?: (box: ModelSolid["box"]) => Iterable<ModelSolid>;
  } = {},
): SweptPathResult {
  const stepMm = Math.max(150, options.stepMm ?? DEFAULT_STATION_MM);
  const clearanceBufferFt = Math.max(0, options.clearanceBufferFt ?? 1.0);
  const clearanceMm = clearanceBufferFt * MM_PER_FT;

  const wbMm = vehicle.wheelbaseFt * MM_PER_FT;
  const fohMm = vehicle.frontOverhangFt * MM_PER_FT;
  const rohMm = vehicle.rearOverhangFt * MM_PER_FT;
  const halfWMm = (vehicle.widthFt * MM_PER_FT) / 2;
  const tireHalfWMm = trackWidthMmOf(vehicle) / 2;
  if (vehicle.trailer) trackWidthMmOf(vehicle.trailer);
  const maxSteerRad = vehicle.maxSteerAngleDeg * DEG;
  const theoreticalMinRadiusFt = vehicle.wheelbaseFt / Math.max(0.05, Math.tan(maxSteerRad));

  const samples = resamplePolyline(centerlineMm, stepMm);
  const [start, second] = samples;
  if (!start || !second) {
    return {
      vehicle,
      centerlineMm,
      totalLengthFt: 0,
      hasTurn: false,
      minTurningRadiusFt: Infinity,
      theoreticalMinRadiusFt: round(theoreticalMinRadiusFt, 1),
      maxSteerAngleUsedDeg: 0,
      steerSaturated: false,
      clearanceBufferFt,
      poses: [],
      bodyEnvelopeMm: [],
      clearanceEnvelopeMm: [],
      bodyRingsMm: [],
      clearanceRingsMm: [],
      leftBodyTrackMm: [],
      rightBodyTrackMm: [],
      leftTireTrackMm: [],
      rightTireTrackMm: [],
      conflicts: [],
      checked: null,
      pass: false,
    };
  }

  // Initial heading from first segment; front axle tracks the centerline, rear axle trails by wheelbase
  let theta = Math.atan2(second.y - start.y, second.x - start.x);
  let frontPos: Vec2 = { x: start.x, y: start.y };
  let rearPos: Vec2 = { x: frontPos.x - wbMm * Math.cos(theta), y: frontPos.y - wbMm * Math.sin(theta) };
  let trailerTheta = theta;

  const poses: SweptPathPose[] = [];
  const leftBody: Vec2[] = [];
  const rightBody: Vec2[] = [];
  const clear: VehicleRect[] = [];
  const trailerBuffer: VehicleRect[] = [];
  const leftTire: Vec2[] = [];
  const rightTire: Vec2[] = [];

  let maxSteerUsedDeg = 0;
  let steerSaturated = false;
  let minRadiusMm = Infinity;

  for (const [i, target] of samples.entries()) {
    let steerDeg = 0;

    const before = samples[i - 1];
    if (before) {
      // Steering follows the chord between samples. At a bend this is shorter than the station interval.
      const ds = Math.hypot(target.x - before.x, target.y - before.y);
      if (ds > 1e-3) {
        // Desired steering angle for front axle to pursue the next centerline sample
        const desiredHeading = Math.atan2(target.y - frontPos.y, target.x - frontPos.x);
        const headingErr = wrapAngle(desiredHeading - theta);
        // Clamp steering angle to physical lock limit (exposes tight-radius curb clipping!)
        let delta = headingErr;
        if (Math.abs(delta) > maxSteerRad) {
          delta = Math.sign(delta) * maxSteerRad;
          steerSaturated = true;
        }
        steerDeg = delta / DEG;
        if (Math.abs(steerDeg) > maxSteerUsedDeg) maxSteerUsedDeg = Math.abs(steerDeg);

        if (Math.abs(delta) > 1e-4) {
          const rMm = wbMm / Math.abs(Math.tan(delta));
          if (rMm < minRadiusMm) minRadiusMm = rMm;
        }

        // ds is the FRONT wheel chord, not the rear-wheel arc length.
        // No lateral rear slip requires 2 L sin(turn / 2) = ds sin(steer).
        // Keep each internal turn on the near branch. A long step or a short
        // custom vehicle may also need subdivisions at the trailer hitch.
        const sinSteer = Math.sin(delta), cosSteer = Math.cos(delta);
        const kp = (vehicle.trailer?.kingpinOffsetFt ?? 0) * MM_PER_FT;
        const trailerWb = vehicle.trailer ? vehicle.trailer.wheelbaseFt * MM_PER_FT : Infinity;
        const hitchRatio = Math.hypot(cosSteer, kp * sinSteer / wbMm);
        const steps = Math.ceil(Math.max(1, ds * Math.abs(sinSteer) / wbMm, ds * hitchRatio / trailerWb));
        if (!Number.isSafeInteger(steps) || steps > 4096) throw new Error("Vehicle turn needs a shorter station spacing or corrected axle dimensions.");
        const chord = ds / steps;
        const dTheta = 2 * Math.asin(chord * sinSteer / (2 * wbMm));
        for (let part = 0; part < steps; part++) {
          const midTheta = theta + 0.5 * dTheta;
          frontPos = {
            x: frontPos.x + chord * Math.cos(midTheta + delta),
            y: frontPos.y + chord * Math.sin(midTheta + delta),
          };
          if (vehicle.trailer) {
            // The trailer follows the kingpin, including its signed offset
            // from the rear axle. Resolve its chord in the old trailer frame.
            // Zero side-slip at the trailer axle gives this half-angle update.
            const angle = midTheta - trailerTheta;
            const along = chord * cosSteer, across = chord * kp * sinSteer / wbMm;
            const forward = along * Math.cos(angle) - across * Math.sin(angle);
            const side = along * Math.sin(angle) + across * Math.cos(angle);
            trailerTheta = wrapAngle(trailerTheta + 2 * Math.atan2(side, 2 * trailerWb + forward));
          }
          theta = wrapAngle(theta + dTheta);
        }
        rearPos = {
          x: frontPos.x - wbMm * Math.cos(theta),
          y: frontPos.y - wbMm * Math.sin(theta),
        };
      }
    }

    const tractorCorners = bodyBoxCorners(rearPos, theta, wbMm + fohMm, rohMm, halfWMm);
    const tractorClear = bodyBoxCorners(rearPos, theta, wbMm + fohMm + clearanceMm, rohMm + clearanceMm, halfWMm + clearanceMm);

    let trailerCorners: readonly [Vec2, Vec2, Vec2, Vec2] | undefined;
    let trailerClear: readonly [Vec2, Vec2, Vec2, Vec2] | undefined;
    if (vehicle.trailer) {
      const kpOffMm = vehicle.trailer.kingpinOffsetFt * MM_PER_FT;
      const kp: Vec2 = { x: rearPos.x + kpOffMm * Math.cos(theta), y: rearPos.y + kpOffMm * Math.sin(theta) };
      const trWbMm = vehicle.trailer.wheelbaseFt * MM_PER_FT;
      const trRear: Vec2 = { x: kp.x - trWbMm * Math.cos(trailerTheta), y: kp.y - trWbMm * Math.sin(trailerTheta) };
      const trHalfW = (vehicle.trailer.widthFt * MM_PER_FT) / 2;
      trailerCorners = bodyBoxCorners(
        trRear,
        trailerTheta,
        trWbMm + vehicle.trailer.frontOverhangFt * MM_PER_FT,
        vehicle.trailer.rearOverhangFt * MM_PER_FT,
        trHalfW,
      );
      trailerClear = bodyBoxCorners(
        trRear,
        trailerTheta,
        trWbMm + vehicle.trailer.frontOverhangFt * MM_PER_FT + clearanceMm,
        vehicle.trailer.rearOverhangFt * MM_PER_FT + clearanceMm,
        trHalfW + clearanceMm,
      );
    }

    // Track outermost left/right swept points at this station.
    // On straight segments front and rear corners share the same lateral offset;
    // tie-break monotonically by forward projection so edges never jump backward to rear corners,
    // and cap the start with the rear bumper and the end with the front bumper.
    const tx = Math.cos(theta);
    const ty = Math.sin(theta);
    const nx = -ty;
    const ny = tx;
    type Corners = readonly [Vec2, ...Vec2[]];
    const allBodyPts: Corners = trailerCorners ? [...tractorCorners, ...trailerCorners] : [...tractorCorners];
    clear.push(tractorClear);
    if (trailerClear) trailerBuffer.push(trailerClear);

    const pickExtreme = (pts: Corners, side: "left" | "right"): Vec2 => {
      let best = pts[0];
      let bestLat = (best.x - rearPos.x) * nx + (best.y - rearPos.y) * ny;
      let bestFwd = (best.x - rearPos.x) * tx + (best.y - rearPos.y) * ty;
      for (const pt of pts) {
        const lat = (pt.x - rearPos.x) * nx + (pt.y - rearPos.y) * ny;
        const fwd = (pt.x - rearPos.x) * tx + (pt.y - rearPos.y) * ty;
        const betterLat = side === "left" ? lat > bestLat + 1.0 : lat < bestLat - 1.0;
        const tiedLat = Math.abs(lat - bestLat) <= 1.0 && fwd > bestFwd;
        if (betterLat || tiedLat) {
          best = pt;
          bestLat = lat;
          bestFwd = fwd;
        }
      }
      return best;
    };

    if (i === 0) {
      const rearCorners = trailerCorners ?? tractorCorners;
      leftBody.push(rearCorners[3]);
      rightBody.push(rearCorners[2]);
    }

    leftBody.push(pickExtreme(allBodyPts, "left"));
    rightBody.push(pickExtreme(allBodyPts, "right"));

    if (i === samples.length - 1) {
      leftBody.push(tractorCorners[0]);
      rightBody.push(tractorCorners[1]);
    }

    // Front-outer & rear-inner tire tracks
    const lt: Vec2 = { x: rearPos.x + tireHalfWMm * nx, y: rearPos.y + tireHalfWMm * ny };
    const rt: Vec2 = { x: rearPos.x - tireHalfWMm * nx, y: rearPos.y - tireHalfWMm * ny };
    leftTire.push(lt);
    rightTire.push(rt);

    poses.push({
      stationMm: round(target.stationMm, 1),
      frontAxle: frontPos,
      rearAxle: rearPos,
      headingRad: theta,
      steerAngleDeg: round(steerDeg, 2),
      tractorCorners,
      ...(trailerCorners ? { trailerCorners } : {}),
    });
  }

  // Union complete footprints, not a pair of lateral extremes. A trailer
  // side can become the inside boundary anywhere between its two corners.
  // Pose-only users (terrain and lint) need no polygon clipping.
  let body: Vec2[][] | undefined;
  let buffer: Vec2[][] | undefined;
  const bodyRings = () => body ??= sweptPlanRings([
    poses.map(p => p.tractorCorners),
    poses.flatMap(p => p.trailerCorners ? [p.trailerCorners] : []),
  ]);
  const clearanceRings = () => clearanceMm === 0 ? bodyRings() : buffer ??= sweptPlanRings([clear, trailerBuffer]);

  // Check obstacles if model is supplied
  const conflicts: SweptPathObstacleConflict[] = [];
  let checked: SweptPathChecked | null = null;
  if (options.model) {
    const seenObstacles = new Set<string>();
    const ignore = options.ignoreElementIds ?? new Set<string>();

    // A curb can lie between two coarse stations. Check a fine solve, and return the stations asked for.
    const checkPoses = stepMm > DEFAULT_STATION_MM ? solveVehicleSweptPath(centerlineMm, vehicle).poses : poses;
    // Sample poses every ~1 m for fast O(N) conflict detection
    const poseStride = Math.max(1, Math.round(1000 / Math.min(stepMm, DEFAULT_STATION_MM)));
    const checkRects: VehicleRect[] = [];
    const reported: (readonly Vec2[])[] = [];
    let curbLines = 0, plantingBeds = 0, parkingBays = 0, buildingFootprints = 0;
    const last = checkPoses.length - 1;
    checkPoses.forEach((pose, i) => {
      if (i % poseStride !== 0 && i !== last) return;
      checkRects.push(pose.tractorCorners);
      if (pose.trailerCorners) checkRects.push(pose.trailerCorners);
    });
    const route = planBounds(checkRects.flat());
    const nearPath = (points: readonly Vec2[]) => {
      const b = planBounds(points);
      return b.x0 <= route.x1 + COUNTED_WITHIN_MM && b.x1 >= route.x0 - COUNTED_WITHIN_MM && b.y0 <= route.y1 + COUNTED_WITHIN_MM && b.y1 >= route.y0 - COUNTED_WITHIN_MM;
    };

    // 1. Building footprints
    const bldg = discoverBuildingGeometry(options.model);
    for (const fp of bldg.groundFootprints) {
      if (ignore.has(fp.elementId) || seenObstacles.has(fp.elementId) || !nearPath(fp.outline)) continue;
      buildingFootprints++;
      for (const rect of checkRects) {
        if (polygonsOverlap(rect, fp.outline)) {
          seenObstacles.add(fp.elementId);
          // Sound corners still establish a conflict. A partial footprint
          // cannot establish that an independent obstacle is inside it.
          if (fp.areaSqFt > 0) reported.push(fp.outline);
          conflicts.push({
            obstacleId: fp.elementId,
            obstacleName: fp.name,
            obstacleKind: "building",
            contactPointMm: rect[0],
            message: `${vehicle.name} swept envelope intersects building footprint "${fp.name}".`,
          });
          break;
        }
      }
    }

    // 2. Curb feature lines (curb_top)
    const fls = readFeatureLines(options.model.elements).featureLines;
    for (const fl of fls) {
      if (fl.role !== "curb_top" || ignore.has(fl.id) || seenObstacles.has(fl.id)) continue;
      const pts = resolveFeatureLinePoints(fl, options.model.elements).map((p) => ({ x: p.xMm, y: p.yMm }));
      const [curbStart] = pts;
      if (!curbStart || pts.length < 2) continue;
      if (nearPath(pts)) curbLines++;
      const linePts = fl.closed ? [...pts, curbStart] : pts;
      for (const rect of checkRects) {
        const hit = rectIntersectsPolyline(rect, linePts);
        if (hit) {
          seenObstacles.add(fl.id);
          conflicts.push({
            obstacleId: fl.id,
            obstacleName: fl.name,
            obstacleKind: "curb",
            contactPointMm: hit,
            message: `${vehicle.name} swept envelope clips curb "${fl.name}".`,
          });
          break;
        }
      }
    }

    // 3. Landscape islands & parking stalls
    const zones = [...elementsOfKind(options.model.elements, "zone")] as Zone[];
    for (const z of zones) {
      if (ignore.has(z.id) || seenObstacles.has(z.id)) continue;
      const isIsland = isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.landscapeBed);
      const isParking = isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay);
      if (!isIsland && !isParking) continue;
      const out = zoneOutlineOf(z);
      if (!out) continue;
      if (!nearPath(out)) continue;
      if (isIsland) plantingBeds++;
      else parkingBays++;
      for (const rect of checkRects) {
        if (polygonsOverlap(rect, out)) {
          seenObstacles.add(z.id);
          conflicts.push({
            obstacleId: z.id,
            obstacleName: z.name || z.id,
            obstacleKind: isIsland ? "island" : "parking_stall",
            contactPointMm: rect[0],
            message: `${vehicle.name} swept envelope encroaches on ${isIsland ? "landscape island" : "parking bay"} "${z.name || z.id}".`,
          });
          break;
        }
      }
    }

    // 4. Anything modelled that stands above the pavement: a curb drawn as a
    // sweep, a site wall, a bollard, a walk's edge.
    const units = unitSystemOf(options.model);
    const footprints = new Set(bldg.groundFootprints.map((fp) => fp.elementId));
    const solids = solidsUnderVehicle(options.model, checkRects, {
      surfaceId: options.surfaceId,
      pathId: options.pathId,
      skip: (id) => ignore.has(id) || footprints.has(id),
      reported,
      damaged: [...elementsOfKind(options.model.elements, "slab")].filter((s) => isLiveElement(s) && !isWholeOutline(s.outline) && !ignore.has(s.id) && !seenObstacles.has(s.id)),
      solidsNear: options.solidsNear,
    });
    for (const hit of solids.hits) {
      const el = options.model.elements[hit.id];
      const name = el ? solidName(options.model, el) : hit.id;
      conflicts.push({
        obstacleId: hit.id,
        obstacleName: name,
        obstacleKind: "solid",
        contactPointMm: hit.at,
        raisedMm: round(hit.raisedMm, 1),
        message: `${vehicle.name} swept envelope meets "${name}", which stands ${fineLengthText(hit.raisedMm, units)} above the pavement.`,
      });
    }
    checked = { curbLines, plantingBeds, parkingBays, buildingFootprints, solids: solids.counts };
  }

  return {
    vehicle,
    centerlineMm,
    totalLengthFt: round((samples.at(-1) ?? second).stationMm / MM_PER_FT, 1),
    hasTurn: Number.isFinite(minRadiusMm),
    minTurningRadiusFt: Number.isFinite(minRadiusMm) ? round(minRadiusMm / MM_PER_FT, 1) : 999,
    theoreticalMinRadiusFt: round(theoreticalMinRadiusFt, 1),
    maxSteerAngleUsedDeg: round(maxSteerUsedDeg, 1),
    steerSaturated,
    clearanceBufferFt,
    poses,
    get bodyEnvelopeMm() { return bodyRings()[0] ?? []; },
    get clearanceEnvelopeMm() { return clearanceRings()[0] ?? []; },
    get bodyRingsMm() { return bodyRings(); },
    get clearanceRingsMm() { return clearanceRings(); },
    leftBodyTrackMm: leftBody,
    rightBodyTrackMm: rightBody,
    leftTireTrackMm: leftTire,
    rightTireTrackMm: rightTire,
    conflicts,
    checked,
    pass: conflicts.length === 0 && !steerSaturated && !checked?.solids.unread,
  };
}

/** A part's label, else the element's mark, else its id. */
function solidName(model: SolidsModel, el: BimElement): string {
  if (el.kind === "part") return partLabelOf(model.elements, el);
  const mark = "mark" in el ? el.mark : "values" in el && el.values && typeof el.values === "object" && "mark" in el.values ? el.values.mark : undefined;
  return typeof mark === "string" && mark.trim() ? mark.trim() : el.id;
}

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The ids of what could not be read: the first few, long ones cut short, then how many more. */
function unreadText({ unread, unreadIds = [] }: SweptSolidCounts, first: number): string {
  return `${unreadIds.slice(0, first).map((id) => (id.length > 40 ? `${id.slice(0, 39)}…` : id)).join(", ")}${unread > first ? ` and ${unread - first} more` : ""}`;
}

/** What the path was compared with, by kind and count. A kind with none is named as none, never as clear. */
export function sweptPathCheckedText(checked: SweptPathChecked, units: UnitSystem): string {
  const { solids } = checked;
  const from = { slab: "the slab under the vehicle", surface: "a grading surface", level: "the level, because no pavement or surface is modelled there" };
  return [
    `Within ${siteDistanceText(COUNTED_WITHIN_MM / MM_PER_FT, units)} of the path: ${many(checked.curbLines, "curb line")}, ${many(checked.plantingBeds, "planting bed")}, ${many(checked.parkingBays, "parking bay")}, ${many(checked.buildingFootprints, "building footprint")}.`,
    `Solids on the path: ${solids.raised} more than ${fineLengthText(SWEPT_PATH_FLUSH_MM, units)} above the pavement, ${solids.flushOrBelow} flush or below it.`,
    ...(solids.overhead ? [`Not checked: ${solids.overhead} overhead, ${siteDistanceText(SWEPT_PATH_OVERHEAD_MM / MM_PER_FT, units)} or more up. Compare them with the vehicle's height.`] : []),
    ...(solids.unread ? [`Not checked: ${solids.unread} whose shape could not be read${solids.unreadIds?.length ? ` (${unreadText(solids, 5)})` : ""}. Redraw ${solids.unread === 1 ? "it" : "them"} and check again.`] : []),
    ...(solids.heightsFrom.length ? [`Heights are from ${solids.heightsFrom.map((h) => from[h]).join(" and ")}.`] : []),
  ].join(" ");
}

/** Match the drawn feature line, including its closing leg. Its elevations
 * do not move plan vertices. Terrain comes only from the selected surface. */
function sweptCenterline(line: FeatureLine): Vec2[] {
  const points = line.vertices.map(v => ({ x: v.xMm, y: v.yMm }));
  const first = points[0], last = points.at(-1);
  if (line.closed && first && last && (first.x !== last.x || first.y !== last.y)) points.push(first);
  return points;
}

interface SelectedRoute {
  readonly centerlineMm: Vec2[];
  /** Set when a saved feature line is the route. */
  readonly pathId?: string;
}

/** Use the first swept path only when the caller left the route unspecified. */
function selectedRoute(
  model: Pick<ModelState, "elements"> | null,
  input: { readonly featureLineId?: string | undefined; readonly centerlineFt?: readonly { readonly xFt: number; readonly yFt: number }[] | undefined },
): SelectedRoute {
  // A caller who supplied two routes did not identify which one to check.
  // Never substitute a curb or other drawing geometry for a vehicle path.
  if (input.featureLineId !== undefined && input.centerlineFt !== undefined) return { centerlineMm: [] };
  if (input.centerlineFt !== undefined) return { centerlineMm: input.centerlineFt.map(p => ({ x: p.xFt * MM_PER_FT, y: p.yFt * MM_PER_FT })) };
  const lines = model ? readFeatureLines(model.elements).featureLines : [];
  const line = input.featureLineId === undefined
    ? lines.find(f => f.role === "swept_path")
    : lines.find(f => f.id === input.featureLineId && f.role === "swept_path");
  return line ? { centerlineMm: sweptCenterline(line), pathId: line.id } : { centerlineMm: [] };
}

/**
 * Model-aware convenience wrapper around `solveVehicleSweptPath`: accepts either
 * a `featureLineId` (`civil.feature_line` with role `swept_path`), an explicit
 * `centerlineFt` polyline, or defaults to the first `swept_path` feature line
 * in `model`, and checks obstacles against `model`.
 */
export function evaluateSweptPath(
  model: SolidsModel,
  options: {
    readonly vehicle?: DesignVehicleId | DesignVehicleSpec;
    readonly featureLineId?: string;
    readonly centerlineFt?: readonly { readonly xFt: number; readonly yFt: number }[];
    readonly clearanceBufferFt?: number;
    readonly checkModelObstacles?: boolean;
  } = {},
): SweptPathResult {
  const vehicle = sweptPathVehicleInput.parse(options.vehicle === undefined ? "fire_apparatus" : options.vehicle);
  const spec = typeof vehicle === "string" ? DESIGN_VEHICLES[vehicle] : vehicle;
  const { centerlineMm, pathId } = selectedRoute(model, options);
  const result = solveVehicleSweptPath(centerlineMm, spec, {
    clearanceBufferFt: options.clearanceBufferFt ?? 1.0,
    ...(options.checkModelObstacles !== false ? { model, pathId } : {}),
  });
  return typeof vehicle === "string" ? result : { ...result, vehicleSource: "custom" };
}

/** Generate clean 2D vector primitives for plan sheets (body envelope, tire tracks, clearance buffer). */
export function sweptPathPrimitives(
  result: SweptPathResult,
  toPaper: (p: Vec2) => Vec2 = (p) => p,
): Primitive[] {
  const prims: Primitive[] = [];
  if (result.bodyEnvelopeMm.length < 3) return prims;

  const mapPts = (pts: readonly Vec2[]) => pts.map(toPaper);
  const envColor = result.pass ? "#dc2626" : "#b91c1c";

  for (const ring of result.bodyRingsMm) prims.push({
    kind: "stroke",
    points: mapPts(ring),
    closed: true,
    sharp: true,
    widthMm: 0.35,
    color: envColor,
  });
  for (const ring of result.clearanceRingsMm) {
    prims.push({
      kind: "stroke",
      points: mapPts(ring),
      closed: true,
      sharp: true,
      widthMm: 0.2,
      opacity: 0.75,
      color: "#ea580c",
    });
  }
  if (result.leftTireTrackMm.length >= 2) {
    prims.push({
      kind: "stroke",
      points: mapPts(result.leftTireTrackMm),
      closed: false,
      sharp: true,
      widthMm: 0.18,
      opacity: 0.7,
      color: "#475569",
    });
  }
  if (result.rightTireTrackMm.length >= 2) {
    prims.push({
      kind: "stroke",
      points: mapPts(result.rightTireTrackMm),
      closed: false,
      sharp: true,
      widthMm: 0.18,
      opacity: 0.7,
      color: "#475569",
    });
  }
  return prims;
}

// ── Registered CALC_POINT: civil.swept_path ──────────────────────────────────

const TERRAIN_CRITERIA: Citation = {
  source: "design_criteria", code: "Project vehicle limits", edition: null, clause: "civil.swept_path terrain",
  text: "At each solved pose, Civil grading checks coverage and angle envelopes through both bumpers and breakover between axles. Different axle cross slopes can leave an angle clearance unproven. Wheel supports and other surface kinds are sampled. Check the limits against the project's vehicle.",
};

const wheelSpacingText = (v: { readonly widthFt: number; readonly trackWidthFt?: number }): string =>
  `wheel spacing ${Math.round(trackWidthMmOf(v) / MM_PER_FT * 100) / 100}'${v.trackWidthFt === undefined ? " assumed (0.88 of width)" : ""}`;

function terrainMessage(c: SweptPathTerrainConflict, units: UnitSystem): string {
  if (c.kind === "ambiguous_surface") {
    return `Ground faces meet or overlap with disagreeing elevations at ${civilStationText(c.stationMm, units)} (${c.body}). Check the elevations on ${c.surfaceId}.`;
  }
  if (c.kind === "sampled_support_budget") {
    return `Sampled ground support at ${civilStationText(c.stationMm, units)} (${c.body}) has too many candidate faces on ${c.surfaceId}; not evaluated.`;
  }
  if (c.kind === "overhang_clearance_unproven") return `The full-width overhang clearance at ${civilStationText(c.stationMm, units)} (${c.body}) cannot be proved where axle cross slopes differ on ${c.surfaceId}. Check the vehicle and terrain there.`;
  const margin = c.marginMm === null ? "not evaluated" : `margin ${fineLengthText(c.marginMm, units)}`;
  return `${c.kind} at ${civilStationText(c.stationMm, units)} (${c.body}), ${margin} on ${c.surfaceId}.`;
}

// One representative per body and issue in summaries. Keep every occurrence in detail.
function terrainSummary(conflicts: readonly SweptPathTerrainConflict[]): SweptPathTerrainConflict[] {
  const worst = new Map<string, SweptPathTerrainConflict>();
  for (const c of conflicts) {
    const key = c.body + c.kind;
    const prior = worst.get(key);
    if (!prior || (c.marginMm ?? 0) < (prior.marginMm ?? 0)) worst.set(key, c);
  }
  return [...worst.values()];
}

const ptFtSchema = z.object({ xFt: z.number().finite(), yFt: z.number().finite() }).strict();

export const sweptPathInput = z
  .object({
    vehicle: sweptPathVehicleInput.default("fire_apparatus").describe(
      "Preset AASHTO/NFPA vehicle id or a custom vehicle: width and wheelbase 0.1–100 ft, overhangs 0–100 ft, steer 3–80°. Optional trackWidthFt is the wheel spacing, center to center, up to the body width; it defaults to 0.88 of the body width. Optional trailer needs complete dimensions plus signed kingpin offset ±100 ft. These are analysis bounds, not design criteria.",
    ),
    featureLineId: z.string().min(1).max(120).optional().describe("Optional civil.feature_line id (role 'swept_path') to trace; if omitted, uses `centerlineFt` or the first swept_path feature line in the model."),
    centerlineFt: z.array(ptFtSchema).min(2).max(500).optional().describe("Optional explicit centerline polyline points in feet [{ xFt, yFt }]."),
    clearanceBufferFt: z.number().finite().min(0).max(10).default(1.0).describe("Lateral/longitudinal clearance buffer outside vehicle body in feet (default 1.0 ft)."),
    stepFt: z.number().finite().positive().optional().describe("Station spacing in feet (default 300 mm, minimum 150 mm, capped at 300 mm when checking terrain). Model obstacles are always checked at 300 mm or closer."),
    terrain: sweptPathTerrainSchema.optional().describe("Sample one model surface. Only supplied limits are checked."),
    checkModelObstacles: z.boolean().default(true).describe("Check the swept envelope against curb_top lines, planting beds, parking bays, building footprints and any solid standing above the pavement (default true)."),
  })
  .strict();

export const SWEPT_PATH_CALC = defineCalc({
  id: "civil.swept_path",
  version: "1.6.0",
  domain: "civil",
  title: "Vehicle swept-path turning envelope & obstacle clearance (AASHTO / NFPA 1901)",
  summary:
    "Runs a pure-TS kinematic Ackerman / bicycle & articulated-trailer swept-path simulation for fire apparatus, SU-30, refuse truck, WB-50, WB-67, or a project-supplied custom vehicle along a centerline, outputting body envelope, tire tracks, clearance buffer, min turning radius, and obstacle conflicts with curb lines, planting beds, parking bays, building footprints and solids standing above the pavement. The result counts what it compared. Optional terrain checks screen grade, cross slope, break-over and overhangs on a named surface. Preliminary: check it against the project's vehicle and the adopted fire code.",
  codeFamily: null,
  needsModel: false,
  readsGivenModel: true,
  input: sweptPathInput,
  example: {
    vehicle: "fire_apparatus",
    centerlineFt: [
      { xFt: 0, yFt: 50 },
      { xFt: 40, yFt: 50 },
      { xFt: 55, yFt: 47 },
      { xFt: 68, yFt: 38 },
      { xFt: 77, yFt: 25 },
      { xFt: 80, yFt: 10 },
      { xFt: 80, yFt: -30 },
    ],
    clearanceBufferFt: 1.0,
    checkModelObstacles: false,
  },
  run: (input, ctx) => {
    const vehicle = input.vehicle;
    const custom = typeof vehicle !== "string";
    const spec = custom ? vehicle : DESIGN_VEHICLES[vehicle];
    const vehicleCite = vehicle === "wb_50" ? CITE_WB_50 : CITE_AASHTO_GDHS;
    const vehicleLabel = custom ? `Custom vehicle: ${spec.name}` : spec.name;
    const { centerlineMm, pathId } = selectedRoute(ctx.model, input);
    if (centerlineMm.length < 2) {
      throw new Error("civil.swept_path requires one route, either `centerlineFt` (at least 2 points) or a model feature line with role 'swept_path'.");
    }

    const obstacleModel = input.checkModelObstacles ? ctx.model : undefined;
    // Keep plan and terrain on the same poses. A coarse plan step can skip
    // an entire trench that the normal terrain screen would detect.
    const requestedMm = input.stepFt === undefined ? DEFAULT_STATION_MM : input.stepFt * MM_PER_FT;
    const res = solveVehicleSweptPath(centerlineMm, spec, {
      stepMm: input.terrain ? Math.min(requestedMm, DEFAULT_STATION_MM) : requestedMm,
      clearanceBufferFt: input.clearanceBufferFt,
      ...(obstacleModel ? { model: obstacleModel, pathId, surfaceId: input.terrain?.surfaceId } : {}),
    });

    if (!res.poses.length) throw new Error("The swept path needs two distinct points.");
    const terrain = input.terrain ? evaluateSweptPathTerrain(res, ctx.model?.elements ?? {}, input.terrain) : undefined;
    const pass = res.pass && (!terrain || terrain.pass);
    const issues: CalcIssue[] = [];
    if (terrain) {
      const mismatch = terrain.peakWheelMismatch;
      if (mismatch) {
        const units = unitSystemOf(ctx.model);
        issues.push({
          severity: "warning",
          message: `At ${civilStationText(mismatch.stationMm, units)}, the tractor wheel heights differ from a rigid plane by ${fineLengthText(mismatch.gapMm, units)} at the fourth corner. Check suspension travel and wheel support separately.`,
          elementIds: [terrain.surfaceId], cite: [TERRAIN_CRITERIA],
        });
      }
      for (const c of terrainSummary(terrain.conflicts)) {
        issues.push({ severity: "error", message: terrainMessage(c, unitSystemOf(ctx.model)), elementIds: [c.surfaceId], cite: [TERRAIN_CRITERIA] });
      }
      if (!terrain.pass && !terrain.conflicts.length) {
        issues.push({ severity: "error", message: "Terrain not evaluated. Supply a nonempty path and at least one limit.", cite: [TERRAIN_CRITERIA] });
      }
    }
    if (res.steerSaturated) {
      issues.push({
        severity: "error",
        message: `Path requires tighter turning radius than ${spec.name} lock limit (min radius ${res.theoreticalMinRadiusFt} ft at ${spec.maxSteerAngleDeg}° steer).`,
        cite: [vehicleCite],
      });
    }
    for (const c of res.conflicts) {
      issues.push({
        severity: "error",
        message: c.message,
        ...(c.obstacleKind === "solid" ? { elementIds: [c.obstacleId] } : {}),
        cite: [vehicleCite],
      });
    }
    const { checked } = res;
    const checkedText = checked ? sweptPathCheckedText(checked, unitSystemOf(ctx.model)) : null;
    // Values print without their steps. Never let a pass stand for a curb, a shape or a height nobody looked at.
    if (checked) {
      if (checked.curbLines === 0) {
        issues.push({
          severity: "warning",
          message: `No curb line was found near the path (a feature line with role "curb_top"), so curbs count only where a modelled solid stands on the path: ${checked.solids.raised} found. A PASS doesn't show that unmodelled curbs are clear.`,
          cite: [vehicleCite],
        });
      }
      issues.push({ severity: checked.solids.unread ? "warning" : "info", message: checkedText ?? "", cite: [vehicleCite] });
    } else {
      issues.push({ severity: "warning", message: "Model obstacles were not checked. The status covers the vehicle's turning only.", cite: [vehicleCite] });
    }

    const steps: CalcStep[] = [
      {
        label: "Design vehicle & kinematic integration",
        detail: `${vehicleLabel} (W=${spec.widthFt}', ${wheelSpacingText(spec)}${spec.trailer ? `, trailer ${wheelSpacingText(spec.trailer)}` : ""}, WB=${spec.wheelbaseFt}', max steer ${spec.maxSteerAngleDeg}°, min R=${res.theoreticalMinRadiusFt}'): ${res.totalLengthFt} LF path, max steer used ${res.maxSteerAngleUsedDeg}°, min achieved R=${res.hasTurn ? `${res.minTurningRadiusFt}'` : "tangent"}.`,
        cite: [vehicleCite],
      },
      {
        label: "Obstacle & curb clearance check",
        detail: checkedText === null
          ? "Model obstacles were not checked."
          : `${res.conflicts.length === 0 ? "No conflict found with the vehicle body." : `${res.conflicts.length} conflict(s): ${res.conflicts.map((c) => c.obstacleName).join(", ")}.`} ${checkedText}`,
        cite: [vehicleCite],
      },
    ];

    issues.push({
      severity: "info",
      message: "Preliminary: check the swept path against the project's vehicle, and fire access with the local fire marshal (IFC Appendix D).",
      cite: [vehicleCite],
    });

    if (terrain) steps.push({
      label: "Sampled vehicle clearance",
      detail: `${terrain.surfaceId}: ${terrain.stations.filter(s => s.evaluated).length}/${terrain.stations.length} stations evaluated. Only supplied limits checked.`,
      cite: [TERRAIN_CRITERIA],
    });
    // Nothing found isn't a pass while something that may be in the way could not be read.
    const isConflict = res.conflicts.length > 0 || res.steerSaturated || terrain?.status === "CONFLICT";
    const values: CalcValue[] = [
      { key: "path_length_ft", label: "Swept path length", value: res.totalLengthFt, unit: "ft", cite: [vehicleCite] },
      { key: "min_turning_radius_ft", label: "Minimum achieved turning radius", value: res.hasTurn ? res.minTurningRadiusFt : 0, unit: "ft", cite: [vehicleCite] },
      { key: "max_steer_angle_deg", label: "Maximum steering angle used", value: res.maxSteerAngleUsedDeg, unit: "deg", cite: [vehicleCite] },
      { key: "conflict_count", label: "Obstacle conflicts", value: res.conflicts.length, unit: "ea", cite: [vehicleCite] },
      { key: "status", label: "Swept-path clearance status", value: isConflict ? "CONFLICT" : checked?.solids.unread ? "NOT_EVALUATED" : terrain?.status ?? "PASS",
        unit: null, cite: terrain ? [vehicleCite, TERRAIN_CRITERIA] : [vehicleCite] },
    ];

    if (checked) values.push(
      { key: "checked_curb_lines", label: "Curb lines near the path", value: checked.curbLines, unit: "ea", cite: [vehicleCite] },
      { key: "checked_planting_beds", label: "Planting beds near the path", value: checked.plantingBeds, unit: "ea", cite: [vehicleCite] },
      { key: "checked_parking_bays", label: "Parking bays near the path", value: checked.parkingBays, unit: "ea", cite: [vehicleCite] },
      { key: "checked_building_footprints", label: "Building footprints near the path", value: checked.buildingFootprints, unit: "ea", cite: [vehicleCite] },
      { key: "raised_solids", label: "Solids above the pavement on the path", value: checked.solids.raised, unit: "ea", cite: [vehicleCite] },
    );

    if (terrain) values.push(
      { key: "terrain_peak_grade_pct", label: "Peak absolute sampled grade", value: terrain.peakGradePct, unit: "%", cite: [TERRAIN_CRITERIA] },
      { key: "terrain_first_conflict_mm", label: "First terrain conflict station", value: terrain.conflicts[0]?.stationMm ?? null, unit: "mm", cite: [TERRAIN_CRITERIA] },
    );

    return {
      values,
      steps,
      issues,
      detail: {
        vehicle: res.vehicle,
        ...(custom ? { vehicleSource: "custom" as const } : {}),
        totalLengthFt: res.totalLengthFt,
        hasTurn: res.hasTurn,
        minTurningRadiusFt: res.minTurningRadiusFt,
        theoreticalMinRadiusFt: res.theoreticalMinRadiusFt,
        maxSteerAngleUsedDeg: res.maxSteerAngleUsedDeg,
        steerSaturated: res.steerSaturated,
        clearanceBufferFt: res.clearanceBufferFt,
        bodyEnvelopeMm: res.bodyEnvelopeMm,
        clearanceEnvelopeMm: res.clearanceEnvelopeMm,
        ...(res.bodyRingsMm.length > 1 ? { bodyRingsMm: res.bodyRingsMm } : {}),
        ...(res.clearanceRingsMm.length > 1 ? { clearanceRingsMm: res.clearanceRingsMm } : {}),
        leftTireTrackMm: res.leftTireTrackMm,
        rightTireTrackMm: res.rightTireTrackMm,
        conflicts: res.conflicts,
        checked,
        ...(terrain ? { terrain } : {}),
        pass,
      },
    };
  },
});

// ── Registered LINT_RULE_POINT: civil.swept_path_conflict ────────────────────

function vehicleIdOfFeatureLine(el: BimElement, fl: FeatureLine): DesignVehicleId {
  const vals = storedField(el, "values");
  const raw = typeof vals === "object" && vals !== null ? storedField(vals, SITE_LAYOUT_PARAM.designVehicle) : undefined;
  if (typeof raw === "string" && (DESIGN_VEHICLE_IDS as readonly string[]).includes(raw)) {
    return raw as DesignVehicleId;
  }
  const lower = fl.name.toLowerCase();
  if (lower.includes("wb-67") || lower.includes("wb67")) return "wb_67";
  if (lower.includes("wb-50") || lower.includes("wb50")) return "wb_50";
  if (lower.includes("refuse") || lower.includes("trash")) return "refuse_truck";
  if (lower.includes("su-30") || lower.includes("su30") || lower.includes("delivery")) return "su_30";
  return "fire_apparatus";
}

/** Grading plans and lint must follow the same saved vehicle, path and limits. */
export function evaluateTerrainLine(model: Pick<ModelState, "elements">, fl: FeatureLine) {
  const el = model.elements[fl.id];
  if (!el || !fl.sweptPathTerrain) return null;
  const points = sweptCenterline(fl);
  const plan = solveVehicleSweptPath(points, DESIGN_VEHICLES[vehicleIdOfFeatureLine(el, fl)]);
  return { plan, terrain: evaluateSweptPathTerrain(plan, model.elements, fl.sweptPathTerrain) };
}

export const SWEPT_PATH_LINT_RULES: readonly RuleDef[] = [
  {
    id: "civil.swept_path_conflict",
    version: 2,
    pack: CIVIL_PACK_ID,
    severity: "error",
    title: "Vehicle swept-path envelope clips a curb, island, parking bay, building footprint or a solid above the pavement",
    scope: "element",
    kinds: ["civil.feature_line"],
    reads: ["civil.feature_line", "zone", "slab", "room", "space", "level", GRADING_SURFACE_KIND, "architecture.roof", "architecture.sweep", "wall", "column", "beam", "component", "part"],
    run(ctx: RuleContext, el: BimElement) {
      const decoded = decodeFeatureLineRecord(el);
      if (!decoded.ok || decoded.featureLine.role !== "swept_path") return;
      const fl = decoded.featureLine;
      const pts = sweptCenterline(fl);
      const middle = pts[Math.floor(pts.length / 2)];
      if (!middle || pts.length < 2) return;
      const vid = vehicleIdOfFeatureLine(el, fl);
      const res = solveVehicleSweptPath(pts, DESIGN_VEHICLES[vid], {
        model: ctx.model,
        ignoreElementIds: new Set([el.id]),
        pathId: el.id,
        surfaceId: fl.sweptPathTerrain?.surfaceId,
        solidsNear: (box) => ctx.bodiesNear(box).flatMap((b) => (b.elementId === null ? [] : [{ id: b.elementId, box: b.box, pieces: () => b.pieces() }])),
      });
      if (res.pass) return;
      const firstConflict = res.conflicts[0];
      const solids = res.checked?.solids;
      // Said beside a conflict too, so accepting the conflict doesn't hide it.
      if (solids?.unread) {
        const ids = solids.unreadIds ?? [];
        ctx.emit({
          rule: "civil.swept_path_conflict",
          severity: "warning",
          // A list of hundreds would be too long to show, so the finding's id covers the rest.
          elementIds: [el.id, ...ids.slice(0, 20)],
          ...(ids.length > 20 ? { group: { lead: [el.id], ids } } : {}),
          subject: "unread",
          at: { level: ctx.levelNameOf(el), x_ft: round(middle.x / MM_PER_FT, 1), y_ft: round(middle.y / MM_PER_FT, 1), z_ft: 0 },
          message: `Vehicle path not cleared: could not read the shape of ${unreadText(solids, 2)}.`,
          fix: { tool: "bim_run_script", hint: "Redraw what is named here, then check the path again." },
        });
      }
      // Nothing else is wrong then. A route that couldn't be compared at all still gets the error below.
      if (solids && !firstConflict && !res.steerSaturated) return;
      const atPt = firstConflict?.contactPointMm ?? middle;
      const detailMsg = firstConflict
        ? firstConflict.message
        : `${res.vehicle.name} turning radius exceeded lock limit (${res.theoreticalMinRadiusFt} ft min).`;
      ctx.emit({
        rule: "civil.swept_path_conflict",
        severity: "error",
        elementIds: firstConflict ? [el.id, firstConflict.obstacleId] : [el.id],
        at: { level: ctx.levelNameOf(el), x_ft: round(atPt.x / MM_PER_FT, 1), y_ft: round(atPt.y / MM_PER_FT, 1), z_ft: 0 },
        message: detailMsg.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Widen the drive-aisle curb radius, move the island, parking bay or solid, or adjust the swept-path centerline." },
      });
    },
  },
  {
    id: "civil.swept_path_terrain",
    version: 4,
    pack: CIVIL_PACK_ID,
    severity: "error",
    title: "Vehicle exceeds a terrain limit or lacks ground coverage",
    scope: "element",
    kinds: ["civil.feature_line"],
    reads: [GRADING_SURFACE_KIND],
    dependencyIds(_model, el) {
      const line = decodeFeatureLineRecord(el);
      return line.ok && line.featureLine.sweptPathTerrain ? [line.featureLine.sweptPathTerrain.surfaceId] : [];
    },
    run(ctx, el) {
      const line = decodeFeatureLineRecord(el);
      if (!line.ok) return;
      const fl = line.featureLine;
      const checked = evaluateTerrainLine(ctx.model, fl);
      if (!checked || checked.terrain.pass) return;
      const { plan, terrain } = checked;
      const causes = terrainSummary(terrain.conflicts);
      for (const c of causes.length ? causes : [null]) {
        const p = plan.poses.find(pose => pose.stationMm === c?.stationMm)?.frontAxle ?? plan.centerlineMm[0];
        if (!p) return;
        ctx.emit({
          rule: "civil.swept_path_terrain", severity: "error", elementIds: [el.id, terrain.surfaceId],
          subject: c ? `${c.body}:${c.kind}` : "not_evaluated",
          at: { level: ctx.levelNameOf(el), x_ft: p.x / MM_PER_FT, y_ft: p.y / MM_PER_FT, z_ft: 0 },
          message: c ? terrainMessage(c, unitSystemOf(ctx.model)).slice(0, 160) : "Terrain not evaluated. Supply a nonempty path and at least one limit.",
        });
      }
    },
  },
];

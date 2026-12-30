// SPDX-License-Identifier: Apache-2.0
import { inchesOfDn, nominalDn } from "@permitzip/bim-kernel";
import { measure, qty, to, type Measure } from "@permitzip/bim-units";
import type { CeilingConstruction, HazardClass, SprinklerTemperatureClass } from "./ids";

/**
 * NFPA 13 (2022) standard-spray reference criteria with typed units (`@permitzip/bim-units`).
 * Screening defaults only — verify against governing NFPA 13 edition, local amendments,
 * hydraulic calculations, and manufacturer listing sheets.
 */

export interface HazardCriteria {
  readonly hazardClass: Exclude<HazardClass, "unprotected_exempt">;
  readonly label: string;
  readonly classificationClause: string;
  readonly spacingClause: string;
  readonly densityClause: string;
  readonly defaultDensityGpmFt2: number;
  readonly defaultRemoteAreaFt2: number;
  /** Max protection area per standard spray sprinkler (hydraulically calculated), ft^2. */
  readonly maxAreaUnobstructedFt2: number;
  /** Max protection area per standard spray sprinkler under obstructed construction, ft^2. */
  readonly maxAreaObstructedFt2: number;
  /** Max spacing between standard spray sprinklers, ft. */
  readonly maxSpacingFt: number;
  /** Max spacing under obstructed construction, ft. */
  readonly maxSpacingObstructedFt: number;
  /** Max perpendicular distance from wall (S_max / 2), ft. */
  readonly maxWallDistanceFt: number;
  /** Minimum spacing between standard spray sprinklers to prevent cold soldering, ft. */
  readonly minSpacingFt: number;
  /** Minimum distance from wall, in. */
  readonly minWallDistanceIn: number;
}

/** NFPA 13 §10.2.5.4: minimum 6 ft (1.8 m) spacing between standard spray sprinklers to prevent cold soldering. */
export const MIN_HEAD_SPACING_FT = 6;
export const MIN_HEAD_SPACING_MM = to(qty("length", MIN_HEAD_SPACING_FT, "ft"), "mm");
export const MIN_HEAD_SPACING_CLAUSE = "NFPA 13 §10.2.5.4 (standard upright/pendent), §10.3.4.4 (sidewall)";

/** NFPA 13 §10.2.5.3.1: minimum 4 in. (102 mm) distance from walls. */
export const MIN_WALL_DISTANCE_IN = 4;
export const MIN_WALL_DISTANCE_MM = to(qty("length", MIN_WALL_DISTANCE_IN, "in"), "mm");
export const MIN_WALL_DISTANCE_CLAUSE = "NFPA 13 §10.2.5.3.1";

/** NFPA 13 §10.2.5.2.1: maximum wall distance is one-half allowable sprinkler spacing (S/2). */
export const MAX_WALL_DISTANCE_CLAUSE = "NFPA 13 §10.2.5.2.1";

/** NFPA 13 §19.1.2 / §28.2.4.4.1: minimum operating pressure for any sprinkler is 7 psi (0.5 bar). */
export const MIN_OPERATING_PRESSURE_PSI = 7;
export const MIN_OPERATING_PRESSURE_CLAUSE = "NFPA 13 §19.1.2";

/** NFPA 13 §16.3.9.2: minimum 1 in. (25 mm) nominal branch line size for steel sprinkler pipe. */
export const MIN_BRANCH_PIPE_IN = 1;
export const MIN_BRANCH_PIPE_MM = 25;
export const MIN_BRANCH_PIPE_CLAUSE = "NFPA 13 §16.3.9.2";

export const HAZARD_CRITERIA: Readonly<Record<Exclude<HazardClass, "unprotected_exempt">, HazardCriteria>> = {
  light: {
    hazardClass: "light",
    label: "Light Hazard",
    classificationClause: "NFPA 13 §4.3.2",
    spacingClause: "NFPA 13 Table 10.2.4.2.1(a)",
    densityClause: "NFPA 13 Table 19.2.3.1.1",
    defaultDensityGpmFt2: 0.1,
    defaultRemoteAreaFt2: 1500,
    maxAreaUnobstructedFt2: 225,
    maxAreaObstructedFt2: 168,
    maxSpacingFt: 15,
    maxSpacingObstructedFt: 15,
    maxWallDistanceFt: 7.5,
    minSpacingFt: MIN_HEAD_SPACING_FT,
    minWallDistanceIn: MIN_WALL_DISTANCE_IN,
  },
  ordinary_1: {
    hazardClass: "ordinary_1",
    label: "Ordinary Hazard Group 1",
    classificationClause: "NFPA 13 §4.3.3.1",
    spacingClause: "NFPA 13 Table 10.2.4.2.1(b)",
    densityClause: "NFPA 13 Table 19.2.3.1.1",
    defaultDensityGpmFt2: 0.15,
    defaultRemoteAreaFt2: 1500,
    maxAreaUnobstructedFt2: 130,
    maxAreaObstructedFt2: 130,
    maxSpacingFt: 15,
    maxSpacingObstructedFt: 15,
    maxWallDistanceFt: 7.5,
    minSpacingFt: MIN_HEAD_SPACING_FT,
    minWallDistanceIn: MIN_WALL_DISTANCE_IN,
  },
  ordinary_2: {
    hazardClass: "ordinary_2",
    label: "Ordinary Hazard Group 2",
    classificationClause: "NFPA 13 §4.3.3.2",
    spacingClause: "NFPA 13 Table 10.2.4.2.1(b)",
    densityClause: "NFPA 13 Table 19.2.3.1.1",
    defaultDensityGpmFt2: 0.2,
    defaultRemoteAreaFt2: 1500,
    maxAreaUnobstructedFt2: 130,
    maxAreaObstructedFt2: 130,
    maxSpacingFt: 15,
    maxSpacingObstructedFt: 15,
    maxWallDistanceFt: 7.5,
    minSpacingFt: MIN_HEAD_SPACING_FT,
    minWallDistanceIn: MIN_WALL_DISTANCE_IN,
  },
  extra_1: {
    hazardClass: "extra_1",
    label: "Extra Hazard Group 1",
    classificationClause: "NFPA 13 §4.3.4.1",
    spacingClause: "NFPA 13 Table 10.2.4.2.1(c)",
    densityClause: "NFPA 13 Table 19.2.3.1.1",
    defaultDensityGpmFt2: 0.3,
    defaultRemoteAreaFt2: 2500,
    maxAreaUnobstructedFt2: 100,
    maxAreaObstructedFt2: 100,
    maxSpacingFt: 12,
    maxSpacingObstructedFt: 12,
    maxWallDistanceFt: 6,
    minSpacingFt: MIN_HEAD_SPACING_FT,
    minWallDistanceIn: MIN_WALL_DISTANCE_IN,
  },
  extra_2: {
    hazardClass: "extra_2",
    label: "Extra Hazard Group 2",
    classificationClause: "NFPA 13 §4.3.4.2",
    spacingClause: "NFPA 13 Table 10.2.4.2.1(c)",
    densityClause: "NFPA 13 Table 19.2.3.1.1",
    defaultDensityGpmFt2: 0.4,
    defaultRemoteAreaFt2: 2500,
    maxAreaUnobstructedFt2: 100,
    maxAreaObstructedFt2: 100,
    maxSpacingFt: 12,
    maxSpacingObstructedFt: 12,
    maxWallDistanceFt: 6,
    minSpacingFt: MIN_HEAD_SPACING_FT,
    minWallDistanceIn: MIN_WALL_DISTANCE_IN,
  },
};

export interface StandardKFactorSpec {
  readonly nominalUs: number;
  readonly nominalMetric: number;
  readonly orificeIn: string;
  readonly label: string;
  readonly clause: string;
}

/** Standard nominal sprinkler K-factors per NFPA 13 Table 7.2.2.1. */
export const STANDARD_K_FACTORS: readonly StandardKFactorSpec[] = [
  { nominalUs: 5.6, nominalMetric: 80, orificeIn: "1/2", label: "K-5.6 (1/2 in.)", clause: "NFPA 13 Table 7.2.2.1" },
  { nominalUs: 8.0, nominalMetric: 115, orificeIn: "17/32", label: "K-8.0 (17/32 in.)", clause: "NFPA 13 Table 7.2.2.1" },
  { nominalUs: 11.2, nominalMetric: 160, orificeIn: "5/8", label: "K-11.2 (5/8 in.)", clause: "NFPA 13 Table 7.2.2.1" },
  { nominalUs: 14.0, nominalMetric: 200, orificeIn: "3/4", label: "K-14.0 (3/4 in., ESFR/CMSA)", clause: "NFPA 13 Table 7.2.2.1" },
  { nominalUs: 16.8, nominalMetric: 240, orificeIn: "3/4", label: "K-16.8 (ESFR)", clause: "NFPA 13 Table 7.2.2.1" },
  { nominalUs: 22.4, nominalMetric: 320, orificeIn: "1", label: "K-22.4 (ESFR)", clause: "NFPA 13 Table 7.2.2.1" },
  { nominalUs: 25.2, nominalMetric: 360, orificeIn: "1", label: "K-25.2 (ESFR)", clause: "NFPA 13 Table 7.2.2.1" },
];

export interface TemperatureRatingSpec {
  readonly temperatureClass: SprinklerTemperatureClass;
  readonly label: string;
  readonly nominalF: number;
  readonly minF: number;
  readonly maxF: number;
  readonly maxCeilingF: number;
  readonly bulbColor: string;
  readonly clause: string;
}

/** Sprinkler temperature ratings per NFPA 13 Table 7.2.5.1. */
export const TEMPERATURE_RATINGS: Readonly<Record<SprinklerTemperatureClass, TemperatureRatingSpec>> = {
  ordinary: {
    temperatureClass: "ordinary",
    label: "Ordinary",
    nominalF: 155,
    minF: 135,
    maxF: 170,
    maxCeilingF: 100,
    bulbColor: "Orange/Red",
    clause: "NFPA 13 Table 7.2.5.1",
  },
  intermediate: {
    temperatureClass: "intermediate",
    label: "Intermediate",
    nominalF: 200,
    minF: 175,
    maxF: 225,
    maxCeilingF: 150,
    bulbColor: "Yellow/Green",
    clause: "NFPA 13 Table 7.2.5.1",
  },
  high: {
    temperatureClass: "high",
    label: "High",
    nominalF: 286,
    minF: 250,
    maxF: 300,
    maxCeilingF: 225,
    bulbColor: "Blue",
    clause: "NFPA 13 Table 7.2.5.1",
  },
  extra_high: {
    temperatureClass: "extra_high",
    label: "Extra High",
    nominalF: 360,
    minF: 325,
    maxF: 375,
    maxCeilingF: 300,
    bulbColor: "Purple",
    clause: "NFPA 13 Table 7.2.5.1",
  },
};

export function temperatureClassFromF(tempF: number): SprinklerTemperatureClass | null {
  for (const spec of Object.values(TEMPERATURE_RATINGS)) {
    if (tempF >= spec.minF && tempF <= spec.maxF) return spec.temperatureClass;
  }
  return null;
}

export interface PipeScheduleLimit {
  readonly nominalIn: number;
  /** DN corresponding to the nominal inch size. */
  readonly dn: number;
  readonly maxHeadsLight: number;
  readonly maxHeadsOrdinary: number;
}

/**
 * Steel pipe-schedule maximum sprinkler counts (screening table):
 * - Light Hazard: NFPA 13 Table 23.7.2.2.1
 * - Ordinary Hazard: NFPA 13 Table 23.7.3.2.1
 * Hydraulic calculations govern for hydraulically designed systems.
 */
export const STEEL_PIPE_SCHEDULE_LIMITS: readonly PipeScheduleLimit[] = [
  { nominalIn: 1, maxHeadsLight: 2, maxHeadsOrdinary: 2 },
  { nominalIn: 1.25, maxHeadsLight: 3, maxHeadsOrdinary: 3 },
  { nominalIn: 1.5, maxHeadsLight: 5, maxHeadsOrdinary: 5 },
  { nominalIn: 2, maxHeadsLight: 10, maxHeadsOrdinary: 10 },
  { nominalIn: 2.5, maxHeadsLight: 30, maxHeadsOrdinary: 20 },
  { nominalIn: 3, maxHeadsLight: 60, maxHeadsOrdinary: 40 },
  { nominalIn: 3.5, maxHeadsLight: 100, maxHeadsOrdinary: 65 },
  { nominalIn: 4, maxHeadsLight: 100, maxHeadsOrdinary: 100 },
  { nominalIn: 5, maxHeadsLight: 100, maxHeadsOrdinary: 160 },
  { nominalIn: 6, maxHeadsLight: 100, maxHeadsOrdinary: 275 },
].map((row) => ({ ...row, dn: nominalDn(ftToMm(row.nominalIn / 12)) }));

export function pipeScheduleMaxHeads(
  nominalMm: number,
  hazardGroup: "light" | "ordinary",
): { readonly nominalIn: number; readonly maxHeads: number; readonly clause: string } | null {
  if (!Number.isFinite(nominalMm) || nominalMm < MIN_BRANCH_PIPE_MM - 0.5) return null;
  // Match NPS and DN through the shared kernel. A 110 mm pipe cannot
  // silently inherit the 4 inch (DN100) schedule, nor an 8 inch main the 6 inch one.
  const nps = inchesOfDn(nominalDn(nominalMm));
  const matched = STEEL_PIPE_SCHEDULE_LIMITS.find((row) => row.nominalIn === nps);
  if (!matched) return null;
  return {
    nominalIn: matched.nominalIn,
    maxHeads: hazardGroup === "light" ? matched.maxHeadsLight : matched.maxHeadsOrdinary,
    clause: hazardGroup === "light" ? "NFPA 13 Table 23.7.2.2.1" : "NFPA 13 Table 23.7.3.2.1",
  };
}

/**
 * Default Hazen-Williams C-factor per NFPA 13 Table 28.2.4.8.1.
 */
export function defaultHazenWilliamsC(material: string | undefined, isDryOrPreaction: boolean): number {
  const mat = (material ?? "").toLowerCase();
  if (mat === "cpvc" || mat === "copper") return 150;
  if (mat === "galvanized" || mat === "black_steel" || mat === "steel") {
    return isDryOrPreaction ? 100 : 120;
  }
  return isDryOrPreaction ? 100 : 120;
}

/**
 * Minimum discharge per sprinkler Q = K * sqrt(P) in gpm (NFPA 13 §28.2.4.4).
 * Returns typed liquid flow Measure.
 */
export function sprinklerDischarge(kGpmSqrtPsi: number, pressurePsi: number): Measure {
  if (!Number.isFinite(kGpmSqrtPsi) || kGpmSqrtPsi <= 0) {
    throw new RangeError("K-factor must be a positive number.");
  }
  if (!Number.isFinite(pressurePsi) || pressurePsi <= 0) {
    throw new RangeError("Operating pressure must be a positive number.");
  }
  const gpm = kGpmSqrtPsi * Math.sqrt(pressurePsi);
  return measure("flow_liquid", gpm, "gpm");
}

/**
 * Resolve effective NFPA 13 spacing & area limits for a classified space in both ft and mm.
 */
export interface EffectiveSpacingLimits {
  readonly hazardClass: Exclude<HazardClass, "unprotected_exempt">;
  readonly label: string;
  readonly ceilingConstruction: CeilingConstruction;
  readonly maxAreaFt2: number;
  readonly maxAreaM2: number;
  readonly maxSpacingFt: number;
  readonly maxSpacingMm: number;
  readonly maxWallDistanceFt: number;
  readonly maxWallDistanceMm: number;
  readonly minSpacingFt: number;
  readonly minSpacingMm: number;
  readonly minWallDistanceIn: number;
  readonly minWallDistanceMm: number;
  readonly densityGpmFt2: number;
  readonly remoteAreaFt2: number;
  readonly spacingClause: string;
  readonly classificationClause: string;
  readonly densityClause: string;
}

export function effectiveSpacingLimits(
  hazardClass: Exclude<HazardClass, "unprotected_exempt">,
  ceilingConstruction: CeilingConstruction = "unobstructed",
  overrides?: {
    readonly listedMaxAreaFt2?: number | null;
    readonly listedMaxSpacingFt?: number | null;
    readonly densityGpmFt2?: number | null;
    readonly remoteAreaFt2?: number | null;
  },
): EffectiveSpacingLimits {
  const base = HAZARD_CRITERIA[hazardClass];
  const baseAreaFt2 = ceilingConstruction === "obstructed" ? base.maxAreaObstructedFt2 : base.maxAreaUnobstructedFt2;
  const baseSpacingFt = ceilingConstruction === "obstructed" ? base.maxSpacingObstructedFt : base.maxSpacingFt;
  const maxAreaFt2 = overrides?.listedMaxAreaFt2 && overrides.listedMaxAreaFt2 > 0 ? overrides.listedMaxAreaFt2 : baseAreaFt2;
  const maxSpacingFt = overrides?.listedMaxSpacingFt && overrides.listedMaxSpacingFt > 0 ? overrides.listedMaxSpacingFt : baseSpacingFt;
  const maxWallDistanceFt = maxSpacingFt / 2;
  const densityGpmFt2 = overrides?.densityGpmFt2 && overrides.densityGpmFt2 > 0 ? overrides.densityGpmFt2 : base.defaultDensityGpmFt2;
  const remoteAreaFt2 = overrides?.remoteAreaFt2 && overrides.remoteAreaFt2 > 0 ? overrides.remoteAreaFt2 : base.defaultRemoteAreaFt2;

  return {
    hazardClass,
    label: base.label,
    ceilingConstruction,
    maxAreaFt2,
    maxAreaM2: to(qty("area", maxAreaFt2, "ft2"), "m2"),
    maxSpacingFt,
    maxSpacingMm: to(qty("length", maxSpacingFt, "ft"), "mm"),
    maxWallDistanceFt,
    maxWallDistanceMm: to(qty("length", maxWallDistanceFt, "ft"), "mm"),
    minSpacingFt: base.minSpacingFt,
    minSpacingMm: to(qty("length", base.minSpacingFt, "ft"), "mm"),
    minWallDistanceIn: base.minWallDistanceIn,
    minWallDistanceMm: to(qty("length", base.minWallDistanceIn, "in"), "mm"),
    densityGpmFt2,
    remoteAreaFt2,
    spacingClause: maxAreaFt2 === baseAreaFt2 && maxSpacingFt === baseSpacingFt
      ? base.spacingClause : "Sprinkler type or product listing limits, verify with the manufacturer",
    classificationClause: base.classificationClause,
    densityClause: base.densityClause,
  };
}

/** Convert square meters to square feet via `@permitzip/bim-units`. */
export function m2ToFt2(areaSqM: number): number {
  return to(qty("area", areaSqM, "m2"), "ft2");
}

/** Convert millimeters to feet via `@permitzip/bim-units`. */
export function mmToFt(mm: number): number {
  return to(qty("length", mm, "mm"), "ft");
}

/** Convert millimeters to inches via `@permitzip/bim-units`. */
export function mmToIn(mm: number): number {
  return to(qty("length", mm, "mm"), "in");
}

/** Convert feet to millimeters via `@permitzip/bim-units`. */
export function ftToMm(ft: number): number {
  return to(qty("length", ft, "ft"), "mm");
}

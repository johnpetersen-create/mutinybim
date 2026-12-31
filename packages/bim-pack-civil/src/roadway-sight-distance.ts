// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { ROADWAY_SIGHT_DISTANCE_CALC_ID } from "./roadway-sight-distance-id";
import { ROADWAY_SIGHT_DISTANCE_REFERENCES } from "./roadway-sight-distance-references";

/**
 * AASHTO *A Policy on Geometric Design of Highways and Streets* (Green Book,
 * 7th Edition, 2018, Chapter 3) roadway sight distance and curve geometry:
 *
 * - Stopping Sight Distance (SSD) on level and longitudinal grades (Eq. 3-2, 3-3, Tables 3-1 & 3-2)
 * - Crest vertical curve minimum length & K-value across both L >= S and L < S regimes (Eq. 3-42 to 3-45)
 * - Sag vertical curve headlight sight distance (L >= S and L < S), rider comfort (Eq. 3-52),
 *   and curbed-roadway drainage K > 167 advisory (§3.4.6.4)
 * - Horizontal curve minimum radius R_min (Eq. 3-8, Table 3-7 f_max) and Horizontal Sightline
 *   Offset HSO / M (Eq. 3-38)
 * - Decision Sight Distance (Table 3-3, Maneuvers A–E) and Passing Sight Distance (Table 3-4)
 */

export const AASHTO_GRAVITY_FT_S2 = 32.2;
export const AASHTO_DEFAULT_REACTION_TIME_S = 2.5;
export const AASHTO_DEFAULT_DECELERATION_FT_S2 = 11.2;
export const AASHTO_DEFAULT_EYE_HEIGHT_FT = 3.5;
export const AASHTO_DEFAULT_OBJECT_HEIGHT_FT = 2.0;
export const AASHTO_DEFAULT_HEADLIGHT_HEIGHT_FT = 2.0;
export const AASHTO_DEFAULT_HEADLIGHT_ANGLE_DEG = 1.0;
export const AASHTO_DEFAULT_LANE_WIDTH_FT = 12.0;
export const AASHTO_DEFAULT_SUPERELEVATION_PCT = 6.0;
export const AASHTO_DRAINAGE_MAX_K = 167;

export const ROADWAY_SIGHT_INPUTS_NOTE =
  "Inputs are supplied by the designer (design speed, longitudinal grade, curve geometry, and sight offset). Confirm posted/design speeds, superelevation policy, and local DOT standards before final design.";

export const ROADWAY_SIGHT_SCOPE_NOTE =
  "Covers AASHTO Green Book (7th Ed.) Chapter 3 stopping, passing, and decision sight distances, parabolic vertical curves, and single circular horizontal curves. Does not check intersection sight triangles (Ch. 9), compound/spiral transitions, truck eye heights, or 3D combined crest-horizontal sightline envelopes.";

export const AASHTO_SSD_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.2.2, Eq. 3-2 & 3-3, Tables 3-1 & 3-2",
  detail:
    "Stopping sight distance SSD = 1.47·V·t + V² / (30·((a / 32.2) + G)) with design defaults t = 2.5 s and a = 11.2 ft/s², rounded up to the next 5 ft for design.",
  text: "AASHTO Green Book (7th Ed., 2018) §3.2.2, Eq. 3-2 & 3-3 — Stopping Sight Distance",
};

export const AASHTO_CREST_VC_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.4.6.2, Eq. 3-42 to 3-45, Table 3-35",
  detail:
    "Crest vertical curve minimum length: L = A·S² / (100·(sqrt(2·h1) + sqrt(2·h2))²) for L >= S and L = 2·S - 100·(sqrt(2·h1) + sqrt(2·h2))² / A for L < S (h1 = 3.5 ft, h2 = 2.0 ft -> C = 2158).",
  text: "AASHTO Green Book (7th Ed., 2018) §3.4.6.2, Eq. 3-42 to 3-45 — Crest Vertical Curves",
};

export const AASHTO_SAG_VC_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.4.6.3, Eq. 3-48 to 3-52, Table 3-37",
  detail:
    "Sag vertical curve headlight sight distance: L = A·S² / (200·(H + S·tan(beta))) for L >= S and L = 2·S - 200·(H + S·tan(beta)) / A for L < S (H = 2.0 ft, beta = 1.0 deg -> 400 + 3.5·S), plus rider comfort L_comfort = A·V² / 46.5.",
  text: "AASHTO Green Book (7th Ed., 2018) §3.4.6.3, Eq. 3-48 to 3-52 — Sag Vertical Curves",
};

export const AASHTO_DRAINAGE_K_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.4.6.4",
  detail:
    "Drainage control for curbed roadways on crest and sag vertical curves: K_max = 167 ft/% corresponds to 0.30% longitudinal grade within 50 ft of the level point.",
  text: "AASHTO Green Book (7th Ed., 2018) §3.4.6.4 — Vertical Curve Drainage Control (K <= 167)",
};

export const AASHTO_HORIZ_RADIUS_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.3.5, Eq. 3-8, Table 3-7",
  detail:
    "Minimum horizontal curve radius R_min = V² / (15·(0.01·e_max + f_max)) with maximum side friction factor f_max from Table 3-7.",
  text: "AASHTO Green Book (7th Ed., 2018) §3.3.5, Eq. 3-8 & Table 3-7 — Minimum Horizontal Radius",
};

export const AASHTO_HSO_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.3.12, Eq. 3-38",
  detail:
    "Horizontal Sightline Offset HSO = R·(1 - cos(28.65·S / R)) [deg] = R·(1 - cos(S / (2·R))) [rad] from centerline of inside lane to sight obstruction.",
  text: "AASHTO Green Book (7th Ed., 2018) §3.3.12, Eq. 3-38 — Horizontal Sightline Offset (HSO)",
};

export const AASHTO_DSD_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.2.3, Table 3-3",
  detail:
    "Decision Sight Distance (DSD) for Avoidance Maneuvers A (rural stop), B (urban stop), C (rural speed/path/direction change), D (suburban change), and E (urban change).",
  text: "AASHTO Green Book (7th Ed., 2018) §3.2.3, Table 3-3 — Decision Sight Distance",
};

export const AASHTO_PSD_CITATION: CivilCitation = {
  source: "code",
  code: "AASHTO Green Book (7th Ed.)",
  edition: "2018",
  clause: "Ch. 3, §3.2.4, Table 3-4",
  detail:
    "Passing Sight Distance (PSD) for design of two-lane highways (20–80 mph, aligned with NCHRP Report 605 / MUTCD).",
  text: "AASHTO Green Book (7th Ed., 2018) §3.2.4, Table 3-4 — Passing Sight Distance",
};

export const ROADWAY_DSD_MANEUVERS = ["A", "B", "C", "D", "E"] as const;
export type RoadwayDsdManeuver = (typeof ROADWAY_DSD_MANEUVERS)[number];

export const ROADWAY_DSD_DESCRIPTIONS: Readonly<Record<RoadwayDsdManeuver, string>> = {
  A: "Stop on rural road",
  B: "Stop on urban road",
  C: "Speed/path/direction change on rural road",
  D: "Speed/path/direction change on suburban road",
  E: "Speed/path/direction change on urban road",
};

/** AASHTO Green Book (7th Ed.) Table 3-7 maximum side friction factors f_max by design speed (mph). */
export const AASHTO_SIDE_FRICTION_TABLE: readonly (readonly [number, number])[] = [
  [15, 0.32],
  [20, 0.27],
  [25, 0.23],
  [30, 0.20],
  [35, 0.18],
  [40, 0.16],
  [45, 0.15],
  [50, 0.14],
  [55, 0.13],
  [60, 0.12],
  [65, 0.11],
  [70, 0.10],
  [75, 0.09],
  [80, 0.08],
];

/** AASHTO Green Book (7th Ed.) Table 3-3 Decision Sight Distance (ft) for Maneuvers A–E (30–80 mph). */
export const AASHTO_DSD_TABLE: readonly {
  readonly speedMph: number;
  readonly A: number;
  readonly B: number;
  readonly C: number;
  readonly D: number;
  readonly E: number;
}[] = [
  { speedMph: 30, A: 220, B: 490, C: 450, D: 535, E: 620 },
  { speedMph: 35, A: 275, B: 590, C: 525, D: 625, E: 720 },
  { speedMph: 40, A: 330, B: 690, C: 600, D: 715, E: 825 },
  { speedMph: 45, A: 395, B: 800, C: 675, D: 800, E: 930 },
  { speedMph: 50, A: 465, B: 910, C: 750, D: 890, E: 1030 },
  { speedMph: 55, A: 535, B: 1030, C: 865, D: 980, E: 1135 },
  { speedMph: 60, A: 610, B: 1150, C: 990, D: 1125, E: 1280 },
  { speedMph: 65, A: 695, B: 1275, C: 1050, D: 1220, E: 1365 },
  { speedMph: 70, A: 780, B: 1410, C: 1105, D: 1275, E: 1445 },
  { speedMph: 75, A: 875, B: 1545, C: 1180, D: 1365, E: 1545 },
  { speedMph: 80, A: 970, B: 1685, C: 1260, D: 1455, E: 1650 },
];

/** AASHTO Green Book (7th Ed.) Table 3-4 Passing Sight Distance (ft) for two-lane highways (20–80 mph). */
export const AASHTO_PSD_TABLE: readonly (readonly [number, number])[] = [
  [20, 400],
  [25, 450],
  [30, 500],
  [35, 550],
  [40, 600],
  [45, 700],
  [50, 800],
  [55, 900],
  [60, 1000],
  [65, 1100],
  [70, 1200],
  [75, 1300],
  [80, 1400],
];

function interpolatePairs(table: readonly (readonly [number, number])[], x: number): number {
  const first = table[0];
  const last = table[table.length - 1];
  if (!first || !last) return 0;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let i = 0; i < table.length - 1; i++) {
    const lo = table[i];
    const hi = table[i + 1];
    if (!lo || !hi) continue;
    if (x >= lo[0] && x <= hi[0]) {
      if (x === lo[0]) return lo[1];
      if (x === hi[0]) return hi[1];
      const frac = (x - lo[0]) / (hi[0] - lo[0]);
      return lo[1] + frac * (hi[1] - lo[1]);
    }
  }
  return last[1];
}

/** Lookup/linearly interpolate AASHTO Table 3-7 side friction factor f_max (15–80 mph). */
export function lookupAashtoSideFriction(speedMph: number): number {
  return Math.round(interpolatePairs(AASHTO_SIDE_FRICTION_TABLE, speedMph) * 10000) / 10000;
}

/** Lookup/interpolate AASHTO Table 3-3 Decision Sight Distance (ft). Below 30 mph, computes from underlying Table 3-3 maneuver time. */
export function lookupAashtoDsd(
  speedMph: number,
  maneuver: RoadwayDsdManeuver,
): { readonly distanceFt: number; readonly belowTableMin: boolean } {
  if (speedMph < 30) {
    let raw: number;
    if (maneuver === "A") {
      raw = 1.47 * speedMph * 3.0 + (1.075 * speedMph * speedMph) / AASHTO_DEFAULT_DECELERATION_FT_S2;
    } else if (maneuver === "B") {
      raw = 1.47 * speedMph * 9.1 + (1.075 * speedMph * speedMph) / AASHTO_DEFAULT_DECELERATION_FT_S2;
    } else {
      const t = maneuver === "C" ? 10.2 : maneuver === "D" ? 12.1 : 14.0;
      raw = 1.47 * speedMph * t;
    }
    return { distanceFt: Math.ceil(raw / 5) * 5, belowTableMin: true };
  }
  const pairs: readonly (readonly [number, number])[] = AASHTO_DSD_TABLE.map((row) => [row.speedMph, row[maneuver]]);
  const value = interpolatePairs(pairs, speedMph);
  return { distanceFt: Math.round(value * 10) / 10, belowTableMin: false };
}

/** Lookup/interpolate AASHTO Table 3-4 Passing Sight Distance (ft). Below 20 mph, clamps to 20 mph table minimum (400 ft). */
export function lookupAashtoPsd(speedMph: number): { readonly distanceFt: number; readonly belowTableMin: boolean } {
  if (speedMph < 20) {
    return { distanceFt: 400, belowTableMin: true };
  }
  const value = interpolatePairs(AASHTO_PSD_TABLE, speedMph);
  return { distanceFt: Math.round(value * 10) / 10, belowTableMin: false };
}

const verticalCurveInputSchema = z
  .object({
    kind: z.enum(["crest", "sag"]),
    g1_pct: z.number().finite().min(-25).max(25),
    g2_pct: z.number().finite().min(-25).max(25),
    provided_length_ft: z.number().finite().positive().optional(),
    h1_eye_ft: z.number().finite().positive().optional(),
    h2_object_ft: z.number().finite().positive().optional(),
    headlight_height_ft: z.number().finite().positive().optional(),
    headlight_angle_deg: z.number().finite().positive().max(15).optional(),
  })
  .strict();

const horizontalCurveInputSchema = z
  .object({
    radius_ft: z.number().finite().positive(),
    provided_offset_ft: z.number().finite().nonnegative().optional(),
    lane_width_ft: z.number().finite().positive().max(24).optional(),
    superelevation_pct: z.number().finite().min(0).max(12).optional(),
    max_side_friction_f: z.number().finite().positive().max(0.5).optional(),
  })
  .strict();

export const roadwaySightDistanceInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    design_speed_mph: z.number().finite().min(15).max(80),
    grade_pct: z.number().finite().min(-25).max(25).optional(),
    reaction_time_s: z.number().finite().positive().max(15).optional(),
    deceleration_ft_s2: z.number().finite().positive().max(32.2).optional(),
    vertical_curve: verticalCurveInputSchema.optional(),
    horizontal_curve: horizontalCurveInputSchema.optional(),
    dsd_maneuver: z.enum(ROADWAY_DSD_MANEUVERS).optional(),
    include_passing_sight: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const t = v.reaction_time_s ?? AASHTO_DEFAULT_REACTION_TIME_S;
    const a = v.deceleration_ft_s2 ?? AASHTO_DEFAULT_DECELERATION_FT_S2;
    const gradePct = v.grade_pct ?? 0;
    const netDecelG = a / AASHTO_GRAVITY_FT_S2 + gradePct / 100;
    if (netDecelG <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["grade_pct"],
        message: `net deceleration rate (a/32.2 + G = ${netDecelG.toFixed(4)}) must be positive; downgrade ${gradePct}% is too steep for a = ${a} ft/s²`,
      });
    }
    if (v.vertical_curve) {
      const vc = v.vertical_curve;
      if (vc.g1_pct === vc.g2_pct) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["vertical_curve", "g2_pct"],
          message: "g1_pct and g2_pct must differ so algebraic grade difference A > 0",
        });
      } else if (vc.kind === "crest" && vc.g1_pct < vc.g2_pct) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["vertical_curve", "kind"],
          message: `crest vertical curve requires g1_pct > g2_pct (got g1 = ${vc.g1_pct}%, g2 = ${vc.g2_pct}%; use kind: "sag" for concave-up grades)`,
        });
      } else if (vc.kind === "sag" && vc.g1_pct > vc.g2_pct) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["vertical_curve", "kind"],
          message: `sag vertical curve requires g1_pct < g2_pct (got g1 = ${vc.g1_pct}%, g2 = ${vc.g2_pct}%; use kind: "crest" for convex-down grades)`,
        });
      }
    }
    if (v.horizontal_curve && netDecelG > 0) {
      const dBr = 1.47 * v.design_speed_mph * t;
      const dB = (v.design_speed_mph * v.design_speed_mph) / (30 * netDecelG);
      const ssdDesignFt = Math.ceil((dBr + dB) / 5) * 5;
      if (ssdDesignFt >= Math.PI * v.horizontal_curve.radius_ft) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["horizontal_curve", "radius_ft"],
          message: `horizontal curve radius ${v.horizontal_curve.radius_ft} ft is too small for design SSD ${ssdDesignFt} ft (S must be less than pi * R for Eq. 3-38 HSO geometry)`,
        });
      }
    }
  });

export type RoadwaySightDistanceInput = z.input<typeof roadwaySightDistanceInputSchema>;
export type RoadwaySightDistanceParsedInput = z.output<typeof roadwaySightDistanceInputSchema>;

export type RoadwaySightDistanceStatus = "PASS" | "FAIL";
export type VerticalCurveRegime = "L>=S" | "L<S";
export type SagControllingCriterion = "headlight_sight_distance" | "rider_comfort";

export interface RoadwayVerticalCurveDetail {
  readonly kind: "crest" | "sag";
  readonly g1Pct: number;
  readonly g2Pct: number;
  readonly algebraicDiffPct: number;
  readonly controllingSsdFt: number;
  readonly h1EyeFt: number | null;
  readonly h2ObjectFt: number | null;
  readonly headlightHeightFt: number | null;
  readonly headlightAngleDeg: number | null;
  readonly lMinLGeSFt: number;
  readonly lMinLLtSRawFt: number;
  readonly lMinLLtSFt: number;
  readonly governingRegime: VerticalCurveRegime;
  readonly lMinSightFt: number;
  readonly lComfortFt: number | null;
  readonly controllingCriterion: "stopping_sight_distance" | SagControllingCriterion;
  readonly lMinFt: number;
  readonly kMin: number;
  readonly providedLengthFt: number | null;
  readonly kProvided: number | null;
  readonly passesLength: boolean | null;
  readonly drainageAdvisory: boolean;
}

export interface RoadwayHorizontalCurveDetail {
  readonly radiusFt: number;
  readonly laneWidthFt: number;
  readonly superelevationPct: number;
  readonly superelevationSource: "input" | "default_6pct";
  readonly fMax: number;
  readonly fMaxSource: "input" | "aashto_table_3_7";
  readonly controllingSsdFt: number;
  readonly rMinFt: number;
  readonly passesRadius: boolean;
  readonly hsoFt: number;
  readonly hsoHalfAngleDeg: number;
  readonly providedOffsetFt: number | null;
  readonly passesHso: boolean | null;
}

export interface RoadwaySightDistanceDetail {
  readonly mark: string | null;
  readonly status: RoadwaySightDistanceStatus;
  readonly failedChecks: readonly string[];
  readonly designSpeedMph: number;
  readonly gradePct: number;
  readonly reactionTimeS: number;
  readonly decelerationFtS2: number;
  readonly brakeReactionDistanceFt: number;
  readonly brakingDistanceLevelFt: number;
  readonly ssdLevelFt: number;
  readonly ssdLevelDesignFt: number;
  readonly brakingDistanceFt: number;
  readonly ssdFt: number;
  readonly ssdDesignFt: number;
  readonly verticalCurve: RoadwayVerticalCurveDetail | null;
  readonly horizontalCurve: RoadwayHorizontalCurveDetail | null;
  readonly dsdManeuver: RoadwayDsdManeuver | null;
  readonly dsdFt: number | null;
  readonly dsdBelowTableMin: boolean;
  readonly psdFt: number | null;
  readonly psdBelowTableMin: boolean;
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const fmt = (n: number, places = 2) => n.toFixed(places);

export function runRoadwaySightDistance(raw: RoadwaySightDistanceParsedInput): CalcOutput<RoadwaySightDistanceDetail> {
  const V = raw.design_speed_mph;
  const gradePct = raw.grade_pct ?? 0;
  const G = gradePct / 100;
  const t = raw.reaction_time_s ?? AASHTO_DEFAULT_REACTION_TIME_S;
  const a = raw.deceleration_ft_s2 ?? AASHTO_DEFAULT_DECELERATION_FT_S2;

  const dBr = 1.47 * V * t;
  const levelDecelG = a / AASHTO_GRAVITY_FT_S2;
  const dBLevel = (V * V) / (30 * levelDecelG);
  const ssdLevelFt = dBr + dBLevel;
  const ssdLevelDesignFt = Math.ceil(ssdLevelFt / 5) * 5;

  const netDecelG = levelDecelG + G;
  const dB = (V * V) / (30 * netDecelG);
  const ssdFt = dBr + dB;
  const ssdDesignFt = Math.ceil(ssdFt / 5) * 5;

  const values: CalcOutput<RoadwaySightDistanceDetail>["values"][number][] = [
    { key: "design_speed_mph", label: "Design speed V", value: V, unit: "mph", cite: [AASHTO_SSD_CITATION] },
    { key: "grade_pct", label: "Longitudinal grade G", value: gradePct, unit: "%", cite: [AASHTO_SSD_CITATION] },
    { key: "brake_reaction_distance_ft", label: "Brake reaction distance d_br", value: r4(dBr), unit: "ft", cite: [AASHTO_SSD_CITATION] },
    { key: "braking_distance_ft", label: "Braking distance on grade d_b", value: r4(dB), unit: "ft", cite: [AASHTO_SSD_CITATION] },
    { key: "ssd_level_ft", label: "Level stopping sight distance (calculated)", value: r4(ssdLevelFt), unit: "ft", cite: [AASHTO_SSD_CITATION] },
    { key: "ssd_ft", label: "Grade-adjusted stopping sight distance (calculated)", value: r4(ssdFt), unit: "ft", cite: [AASHTO_SSD_CITATION] },
    { key: "ssd_design_ft", label: "Design stopping sight distance (AASHTO rounded)", value: ssdDesignFt, unit: "ft", cite: [AASHTO_SSD_CITATION] },
  ];

  const steps: CalcOutput<RoadwaySightDistanceDetail>["steps"][number][] = [
    {
      label: "Brake reaction distance (Eq. 3-2)",
      detail: `d_br = 1.47 × ${V} mph × ${t} s = ${fmt(dBr, 3)} ft`,
      cite: [AASHTO_SSD_CITATION],
    },
    {
      label: "Braking distance on grade (Eq. 3-3)",
      detail: `d_b = ${V}² / (30 × ((${a} / 32.2) + ${fmt(G, 4)})) = ${fmt(dB, 3)} ft (level d_b = ${fmt(dBLevel, 3)} ft)`,
      cite: [AASHTO_SSD_CITATION],
    },
    {
      label: "Stopping sight distance",
      detail: `SSD = ${fmt(dBr, 3)} + ${fmt(dB, 3)} = ${fmt(ssdFt, 3)} ft -> AASHTO design SSD = ${ssdDesignFt} ft (level calculated ${fmt(ssdLevelFt, 3)} ft, level design ${ssdLevelDesignFt} ft)`,
      cite: [AASHTO_SSD_CITATION],
    },
  ];

  const issues: CalcOutput<RoadwaySightDistanceDetail>["issues"][number][] = [];
  const failedChecks: string[] = [];

  // Curve geometry checks use the AASHTO design SSD (rounded up to 5 ft, per Green Book Tables 3-35 / 3-37 & §3.3.12).
  const S = ssdDesignFt;

  let verticalCurve: RoadwayVerticalCurveDetail | null = null;
  if (raw.vertical_curve) {
    const vc = raw.vertical_curve;
    const A = Math.abs(vc.g2_pct - vc.g1_pct);
    const providedLengthFt = vc.provided_length_ft ?? null;

    if (vc.kind === "crest") {
      const h1 = vc.h1_eye_ft ?? AASHTO_DEFAULT_EYE_HEIGHT_FT;
      const h2 = vc.h2_object_ft ?? AASHTO_DEFAULT_OBJECT_HEIGHT_FT;
      const C = 100 * Math.pow(Math.sqrt(2 * h1) + Math.sqrt(2 * h2), 2);
      const lMinLGeSFt = (A * S * S) / C;
      const lMinLLtSRawFt = 2 * S - C / A;
      const lMinLLtSFt = Math.max(0, lMinLLtSRawFt);
      const governingRegime: VerticalCurveRegime = lMinLGeSFt >= S ? "L>=S" : "L<S";
      const lMinSightFt = governingRegime === "L>=S" ? lMinLGeSFt : lMinLLtSFt;
      const lMinFt = lMinSightFt;
      const kMin = lMinFt / A;
      const kProvided = providedLengthFt !== null ? providedLengthFt / A : null;
      const passesLength = providedLengthFt !== null ? providedLengthFt >= lMinFt : null;
      const drainageAdvisory = (kProvided ?? kMin) > AASHTO_DRAINAGE_MAX_K;

      verticalCurve = {
        kind: "crest",
        g1Pct: vc.g1_pct,
        g2Pct: vc.g2_pct,
        algebraicDiffPct: r4(A),
        controllingSsdFt: S,
        h1EyeFt: h1,
        h2ObjectFt: h2,
        headlightHeightFt: null,
        headlightAngleDeg: null,
        lMinLGeSFt: r4(lMinLGeSFt),
        lMinLLtSRawFt: r4(lMinLLtSRawFt),
        lMinLLtSFt: r4(lMinLLtSFt),
        governingRegime,
        lMinSightFt: r4(lMinSightFt),
        lComfortFt: null,
        controllingCriterion: "stopping_sight_distance",
        lMinFt: r4(lMinFt),
        kMin: r4(kMin),
        providedLengthFt,
        kProvided: kProvided !== null ? r4(kProvided) : null,
        passesLength,
        drainageAdvisory,
      };

      values.push(
        { key: "vc_algebraic_diff_pct", label: "Vertical curve algebraic grade difference A", value: r4(A), unit: "%", cite: [AASHTO_CREST_VC_CITATION] },
        { key: "vc_min_length_ft", label: "Crest vertical curve minimum length L_min", value: r4(lMinFt), unit: "ft", cite: [AASHTO_CREST_VC_CITATION] },
        { key: "vc_k_min", label: "Crest vertical curve minimum K_min (ft/%)", value: r4(kMin), unit: null, cite: [AASHTO_CREST_VC_CITATION] },
      );
      if (kProvided !== null) {
        values.push({ key: "vc_k_provided", label: "Crest vertical curve provided K (ft/%)", value: r4(kProvided), unit: null, cite: [AASHTO_CREST_VC_CITATION] });
      }
      steps.push({
        label: `Crest vertical curve (${governingRegime} controls)`,
        detail: `A = |${vc.g2_pct} - ${vc.g1_pct}| = ${fmt(A, 2)}%, C = 100·(sqrt(2·${h1}) + sqrt(2·${h2}))² = ${fmt(C, 2)}; L(L>=S) = ${fmt(lMinLGeSFt, 2)} ft, L(L<S) = ${fmt(lMinLLtSRawFt, 2)} ft -> L_min = ${fmt(lMinFt, 2)} ft, K_min = ${fmt(kMin, 2)} ft/%${providedLengthFt !== null && kProvided !== null ? `; provided L = ${fmt(providedLengthFt, 2)} ft (K = ${fmt(kProvided, 2)} ft/%)` : ""}`,
        cite: [AASHTO_CREST_VC_CITATION],
      });
      if (lMinLLtSRawFt <= 0 && governingRegime === "L<S") {
        issues.push({
          severity: "info",
          message: `Small crest grade break (A = ${fmt(A, 2)}%): stopping sight distance is met even at L = 0 ft; consider AASHTO practical minimum length 3·V = ${fmt(3 * V, 0)} ft.`,
          cite: [AASHTO_CREST_VC_CITATION],
        });
      }
      if (passesLength === false && providedLengthFt !== null && kProvided !== null) {
        failedChecks.push("vertical_curve_length");
        issues.push({
          severity: "error",
          message: `Crest vertical curve length ${fmt(providedLengthFt, 2)} ft is shorter than AASHTO minimum ${fmt(lMinFt, 2)} ft (K_provided = ${fmt(kProvided, 2)} < K_min = ${fmt(kMin, 2)} ft/%).`,
          cite: [AASHTO_CREST_VC_CITATION],
        });
      }
      if (drainageAdvisory) {
        issues.push({
          severity: "warning",
          message: `Vertical curve K = ${fmt(kProvided ?? kMin, 2)} exceeds AASHTO curbed-roadway drainage maximum K = ${AASHTO_DRAINAGE_MAX_K} (§3.4.6.4); verify positive longitudinal drainage near the crest.`,
          cite: [AASHTO_DRAINAGE_K_CITATION],
        });
      }
    } else {
      const H = vc.headlight_height_ft ?? AASHTO_DEFAULT_HEADLIGHT_HEIGHT_FT;
      const betaDeg = vc.headlight_angle_deg ?? AASHTO_DEFAULT_HEADLIGHT_ANGLE_DEG;
      const tanBeta = Math.tan((betaDeg * Math.PI) / 180);
      const denom = 200 * (H + S * tanBeta);
      const lMinLGeSFt = (A * S * S) / denom;
      const lMinLLtSRawFt = 2 * S - denom / A;
      const lMinLLtSFt = Math.max(0, lMinLLtSRawFt);
      const governingRegime: VerticalCurveRegime = lMinLGeSFt >= S ? "L>=S" : "L<S";
      const lMinSightFt = governingRegime === "L>=S" ? lMinLGeSFt : lMinLLtSFt;
      const lComfortFt = (A * V * V) / 46.5;
      const controllingCriterion: SagControllingCriterion = lMinSightFt >= lComfortFt ? "headlight_sight_distance" : "rider_comfort";
      const lMinFt = Math.max(lMinSightFt, lComfortFt);
      const kMin = lMinFt / A;
      const kProvided = providedLengthFt !== null ? providedLengthFt / A : null;
      const passesLength = providedLengthFt !== null ? providedLengthFt >= lMinFt : null;
      const drainageAdvisory = (kProvided ?? kMin) > AASHTO_DRAINAGE_MAX_K;

      verticalCurve = {
        kind: "sag",
        g1Pct: vc.g1_pct,
        g2Pct: vc.g2_pct,
        algebraicDiffPct: r4(A),
        controllingSsdFt: S,
        h1EyeFt: null,
        h2ObjectFt: null,
        headlightHeightFt: H,
        headlightAngleDeg: betaDeg,
        lMinLGeSFt: r4(lMinLGeSFt),
        lMinLLtSRawFt: r4(lMinLLtSRawFt),
        lMinLLtSFt: r4(lMinLLtSFt),
        governingRegime,
        lMinSightFt: r4(lMinSightFt),
        lComfortFt: r4(lComfortFt),
        controllingCriterion,
        lMinFt: r4(lMinFt),
        kMin: r4(kMin),
        providedLengthFt,
        kProvided: kProvided !== null ? r4(kProvided) : null,
        passesLength,
        drainageAdvisory,
      };

      values.push(
        { key: "vc_algebraic_diff_pct", label: "Vertical curve algebraic grade difference A", value: r4(A), unit: "%", cite: [AASHTO_SAG_VC_CITATION] },
        { key: "vc_min_length_ft", label: "Sag vertical curve minimum length L_min", value: r4(lMinFt), unit: "ft", cite: [AASHTO_SAG_VC_CITATION] },
        { key: "vc_comfort_length_ft", label: "Sag vertical curve rider comfort length L_comfort", value: r4(lComfortFt), unit: "ft", cite: [AASHTO_SAG_VC_CITATION] },
        { key: "vc_k_min", label: "Sag vertical curve minimum K_min (ft/%)", value: r4(kMin), unit: null, cite: [AASHTO_SAG_VC_CITATION] },
      );
      if (kProvided !== null) {
        values.push({ key: "vc_k_provided", label: "Sag vertical curve provided K (ft/%)", value: r4(kProvided), unit: null, cite: [AASHTO_SAG_VC_CITATION] });
      }
      steps.push({
        label: `Sag vertical curve (${governingRegime}, ${controllingCriterion.replace(/_/g, " ")} controls)`,
        detail: `A = |${vc.g2_pct} - ${vc.g1_pct}| = ${fmt(A, 2)}%, 200·(${H} + ${S}·tan(${betaDeg}°)) = ${fmt(denom, 2)}; L_headlight(L>=S) = ${fmt(lMinLGeSFt, 2)} ft, L_headlight(L<S) = ${fmt(lMinLLtSRawFt, 2)} ft, L_comfort = ${fmt(lComfortFt, 2)} ft -> L_min = ${fmt(lMinFt, 2)} ft, K_min = ${fmt(kMin, 2)} ft/%${providedLengthFt !== null && kProvided !== null ? `; provided L = ${fmt(providedLengthFt, 2)} ft (K = ${fmt(kProvided, 2)} ft/%)` : ""}`,
        cite: [AASHTO_SAG_VC_CITATION],
      });
      if (passesLength === false && providedLengthFt !== null && kProvided !== null) {
        failedChecks.push("vertical_curve_length");
        issues.push({
          severity: "error",
          message: `Sag vertical curve length ${fmt(providedLengthFt, 2)} ft is shorter than AASHTO minimum ${fmt(lMinFt, 2)} ft (K_provided = ${fmt(kProvided, 2)} < K_min = ${fmt(kMin, 2)} ft/%).`,
          cite: [AASHTO_SAG_VC_CITATION],
        });
      }
      if (drainageAdvisory) {
        issues.push({
          severity: "warning",
          message: `Sag vertical curve K = ${fmt(kProvided ?? kMin, 2)} exceeds AASHTO curbed-roadway drainage maximum K = ${AASHTO_DRAINAGE_MAX_K} (§3.4.6.4); add flanking inlets or verify longitudinal drainage at the sag low point.`,
          cite: [AASHTO_DRAINAGE_K_CITATION],
        });
      }
    }
  }

  let horizontalCurve: RoadwayHorizontalCurveDetail | null = null;
  if (raw.horizontal_curve) {
    const hc = raw.horizontal_curve;
    const R = hc.radius_ft;
    const laneWidthFt = hc.lane_width_ft ?? AASHTO_DEFAULT_LANE_WIDTH_FT;
    const superelevationPct = hc.superelevation_pct ?? AASHTO_DEFAULT_SUPERELEVATION_PCT;
    const superelevationSource = hc.superelevation_pct !== undefined ? "input" : "default_6pct";
    const fMax = hc.max_side_friction_f ?? lookupAashtoSideFriction(V);
    const fMaxSource = hc.max_side_friction_f !== undefined ? "input" : "aashto_table_3_7";

    const rMinFt = (V * V) / (15 * (0.01 * superelevationPct + fMax));
    const passesRadius = R >= rMinFt;

    // AASHTO Eq. 3-38: HSO = R * (1 - cos(28.65 * S / R [deg])) = R * (1 - cos(S / (2 * R) [rad]))
    const halfAngleRad = S / (2 * R);
    const hsoFt = R * (1 - Math.cos(halfAngleRad));
    const hsoHalfAngleDeg = (halfAngleRad * 180) / Math.PI;
    const providedOffsetFt = hc.provided_offset_ft ?? null;
    const passesHso = providedOffsetFt !== null ? providedOffsetFt >= hsoFt : null;

    horizontalCurve = {
      radiusFt: R,
      laneWidthFt,
      superelevationPct,
      superelevationSource,
      fMax,
      fMaxSource,
      controllingSsdFt: S,
      rMinFt: r4(rMinFt),
      passesRadius,
      hsoFt: r4(hsoFt),
      hsoHalfAngleDeg: r4(hsoHalfAngleDeg),
      providedOffsetFt,
      passesHso,
    };

    values.push(
      { key: "hc_f_max", label: "Horizontal curve max side friction f_max", value: fMax, unit: "1", cite: [AASHTO_HORIZ_RADIUS_CITATION] },
      { key: "hc_min_radius_ft", label: "Horizontal curve minimum radius R_min", value: r4(rMinFt), unit: "ft", cite: [AASHTO_HORIZ_RADIUS_CITATION] },
      { key: "hc_hso_ft", label: "Horizontal sightline offset HSO (M)", value: r4(hsoFt), unit: "ft", cite: [AASHTO_HSO_CITATION] },
    );

    steps.push(
      {
        label: "Minimum horizontal curve radius (Eq. 3-8)",
        detail: `R_min = ${V}² / (15 × (${fmt(0.01 * superelevationPct, 4)} + ${fmt(fMax, 3)})) = ${fmt(rMinFt, 2)} ft (provided R = ${fmt(R, 2)} ft, lane width ${fmt(laneWidthFt, 1)} ft)`,
        cite: [AASHTO_HORIZ_RADIUS_CITATION],
      },
      {
        label: "Horizontal sightline offset HSO (Eq. 3-38)",
        detail: `HSO = ${fmt(R, 2)} × (1 - cos(${S} / (2 × ${fmt(R, 2)}))) = ${fmt(hsoFt, 3)} ft (half-angle ${fmt(hsoHalfAngleDeg, 3)} deg)${providedOffsetFt !== null ? `; provided offset = ${fmt(providedOffsetFt, 2)} ft` : ""}`,
        cite: [AASHTO_HSO_CITATION],
      },
    );

    if (superelevationSource === "default_6pct") {
      issues.push({
        severity: "info",
        message: `Superelevation not specified; defaulted to e_max = ${AASHTO_DEFAULT_SUPERELEVATION_PCT}% for R_min check.`,
        cite: [AASHTO_HORIZ_RADIUS_CITATION],
      });
    }
    if (!passesRadius) {
      failedChecks.push("horizontal_curve_radius");
      issues.push({
        severity: "error",
        message: `Horizontal curve radius ${fmt(R, 2)} ft is less than AASHTO minimum R_min = ${fmt(rMinFt, 2)} ft at V = ${V} mph, e = ${superelevationPct}%, f_max = ${fMax}.`,
        cite: [AASHTO_HORIZ_RADIUS_CITATION],
      });
    }
    if (passesHso === false && providedOffsetFt !== null) {
      failedChecks.push("horizontal_sightline_offset");
      issues.push({
        severity: "error",
        message: `Provided horizontal sightline offset ${fmt(providedOffsetFt, 2)} ft is less than required HSO = ${fmt(hsoFt, 2)} ft for design SSD = ${S} ft on R = ${fmt(R, 2)} ft.`,
        cite: [AASHTO_HSO_CITATION],
      });
    }
  }

  let dsdFt: number | null = null;
  let dsdBelowTableMin = false;
  const dsdManeuver = raw.dsd_maneuver ?? null;
  if (dsdManeuver !== null) {
    const dsd = lookupAashtoDsd(V, dsdManeuver);
    dsdFt = dsd.distanceFt;
    dsdBelowTableMin = dsd.belowTableMin;
    values.push({
      key: "dsd_ft",
      label: `Decision sight distance (Maneuver ${dsdManeuver})`,
      value: dsdFt,
      unit: "ft",
      cite: [AASHTO_DSD_CITATION],
    });
    steps.push({
      label: `Decision sight distance — Maneuver ${dsdManeuver} (Table 3-3)`,
      detail: `Maneuver ${dsdManeuver} (${ROADWAY_DSD_DESCRIPTIONS[dsdManeuver]}) at ${V} mph: DSD = ${fmt(dsdFt, 1)} ft${dsdBelowTableMin ? " (computed from Table 3-3 maneuver time below 30 mph)" : ""}`,
      cite: [AASHTO_DSD_CITATION],
    });
    if (dsdBelowTableMin) {
      issues.push({
        severity: "info",
        message: `AASHTO Table 3-3 begins at 30 mph; Maneuver ${dsdManeuver} DSD at ${V} mph (${dsdFt} ft) is computed from the underlying maneuver time.`,
        cite: [AASHTO_DSD_CITATION],
      });
    }
  }

  let psdFt: number | null = null;
  let psdBelowTableMin = false;
  if (raw.include_passing_sight) {
    const psd = lookupAashtoPsd(V);
    psdFt = psd.distanceFt;
    psdBelowTableMin = psd.belowTableMin;
    values.push({
      key: "psd_ft",
      label: "Passing sight distance (two-lane highway)",
      value: psdFt,
      unit: "ft",
      cite: [AASHTO_PSD_CITATION],
    });
    steps.push({
      label: "Passing sight distance (Table 3-4)",
      detail: `Two-lane highway passing sight distance at ${V} mph: PSD = ${fmt(psdFt, 1)} ft${psdBelowTableMin ? " (Table 3-4 minimum at 20 mph)" : ""}`,
      cite: [AASHTO_PSD_CITATION],
    });
    if (psdBelowTableMin) {
      issues.push({
        severity: "info",
        message: `AASHTO Table 3-4 begins at 20 mph; passing sight distance at ${V} mph is held at the 400 ft table minimum.`,
        cite: [AASHTO_PSD_CITATION],
      });
    }
  }

  const status: RoadwaySightDistanceStatus = failedChecks.length === 0 ? "PASS" : "FAIL";
  values.push({
    key: "status",
    label: "Governing geometric sight check status",
    value: status,
    unit: null,
    cite: [AASHTO_SSD_CITATION],
  });

  issues.push(
    { severity: "info", message: ROADWAY_SIGHT_SCOPE_NOTE, cite: [AASHTO_SSD_CITATION] },
    { severity: "info", message: ROADWAY_SIGHT_INPUTS_NOTE, cite: [] },
  );

  return {
    values,
    steps,
    issues,
    detail: {
      mark: raw.mark ?? null,
      status,
      failedChecks,
      designSpeedMph: V,
      gradePct,
      reactionTimeS: t,
      decelerationFtS2: a,
      brakeReactionDistanceFt: r4(dBr),
      brakingDistanceLevelFt: r4(dBLevel),
      ssdLevelFt: r4(ssdLevelFt),
      ssdLevelDesignFt,
      brakingDistanceFt: r4(dB),
      ssdFt: r4(ssdFt),
      ssdDesignFt,
      verticalCurve,
      horizontalCurve,
      dsdManeuver,
      dsdFt,
      dsdBelowTableMin,
      psdFt,
      psdBelowTableMin,
    },
  };
}

export const ROADWAY_SIGHT_DISTANCE_EXAMPLE: RoadwaySightDistanceInput = {
  mark: "STA 14+50 CREST VC-1",
  design_speed_mph: 55,
  grade_pct: -4,
  vertical_curve: {
    kind: "crest",
    g1_pct: 3,
    g2_pct: -4,
    provided_length_ft: 950,
  },
  dsd_maneuver: "A",
  include_passing_sight: true,
};

export const ROADWAY_SIGHT_DISTANCE_CALC = defineCalc({
  id: ROADWAY_SIGHT_DISTANCE_CALC_ID,
  version: "1.0.0",
  domain: "civil",
  title: "Roadway sight distance and curve geometry (AASHTO Green Book)",
  summary:
    "AASHTO Green Book (7th Ed., Ch. 3) stopping sight distance on level and longitudinal grades, crest and sag vertical curve minimum lengths and K-values (L >= S and L < S regimes, sag rider comfort, K <= 167 drainage check), horizontal curve minimum radius and sightline offset HSO, decision sight distance (Maneuvers A-E), and two-lane passing sight distance.",
  codeFamily: null,
  needsModel: false,
  input: roadwaySightDistanceInputSchema,
  example: ROADWAY_SIGHT_DISTANCE_EXAMPLE,
  references: ROADWAY_SIGHT_DISTANCE_REFERENCES,
  run: (input) => runRoadwaySightDistance(input),
});

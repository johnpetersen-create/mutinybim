// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ROADWAY_SIGHT_DISTANCE_SHEET_ID } from "./roadway-sight-distance-id";
import {
  AASHTO_DRAINAGE_MAX_K,
  ROADWAY_DSD_DESCRIPTIONS,
  ROADWAY_SIGHT_INPUTS_NOTE,
  ROADWAY_SIGHT_SCOPE_NOTE,
  roadwaySightDistanceInputSchema,
  runRoadwaySightDistance,
  type RoadwaySightDistanceInput,
} from "./roadway-sight-distance";

/**
 * `civil.roadway_sight_distance` as a live calculation sheet block (`CALC_SHEET_POINT`).
 * All options are flat scalars so placed sheet blocks store exact, deterministic AASHTO
 * Green Book Ch. 3 parameters (`design_speed_mph`, `grade_pct`, `vc_*`, `hc_*`,
 * `dsd_maneuver`, `include_passing_sight`, `mark`).
 */

const KNOWN_KEYS = new Set<string>([
  "mark",
  "design_speed_mph",
  "grade_pct",
  "reaction_time_s",
  "deceleration_ft_s2",
  "vc_kind",
  "vc_g1_pct",
  "vc_g2_pct",
  "vc_provided_length_ft",
  "vc_h1_eye_ft",
  "vc_h2_object_ft",
  "vc_headlight_height_ft",
  "vc_headlight_angle_deg",
  "hc_radius_ft",
  "hc_provided_offset_ft",
  "hc_lane_width_ft",
  "hc_superelevation_pct",
  "hc_max_side_friction_f",
  "dsd_maneuver",
  "include_passing_sight",
]);

const VC_KEYS = [
  "vc_kind",
  "vc_g1_pct",
  "vc_g2_pct",
  "vc_provided_length_ft",
  "vc_h1_eye_ft",
  "vc_h2_object_ft",
  "vc_headlight_height_ft",
  "vc_headlight_angle_deg",
] as const;

const HC_KEYS = [
  "hc_radius_ft",
  "hc_provided_offset_ft",
  "hc_lane_width_ft",
  "hc_superelevation_pct",
  "hc_max_side_friction_f",
] as const;

const roundTo = (v: number, places = 2) => {
  const factor = 10 ** places;
  return Math.round(v * factor) / factor;
};

const fmt = (v: number, places = 2) =>
  roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean ASCII-safe printable sheet text with no pipe (`|`) characters. */
const text = (s: string) =>
  s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/×/g, "x")
    .replace(/·/g, " ")
    .replace(/²/g, "^2")
    .replace(/°/g, " deg")
    .replace(/§/g, "Sec. ")
    .replace(/[–—]/g, "-");

export type RoadwaySightDistanceSheetOptions = Readonly<Record<string, string | number | boolean>>;

/** Convert structured `RoadwaySightDistanceInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function roadwaySightDistanceSheetOptions(
  input: RoadwaySightDistanceInput,
): { readonly options: RoadwaySightDistanceSheetOptions } | { readonly refused: string } {
  const parsed = roadwaySightDistanceInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The roadway sight distance block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number | boolean> = {
    design_speed_mph: i.design_speed_mph,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.grade_pct !== undefined) options.grade_pct = i.grade_pct;
  if (i.reaction_time_s !== undefined) options.reaction_time_s = i.reaction_time_s;
  if (i.deceleration_ft_s2 !== undefined) options.deceleration_ft_s2 = i.deceleration_ft_s2;
  if (i.vertical_curve !== undefined) {
    const vc = i.vertical_curve;
    options.vc_kind = vc.kind;
    options.vc_g1_pct = vc.g1_pct;
    options.vc_g2_pct = vc.g2_pct;
    if (vc.provided_length_ft !== undefined) options.vc_provided_length_ft = vc.provided_length_ft;
    if (vc.h1_eye_ft !== undefined) options.vc_h1_eye_ft = vc.h1_eye_ft;
    if (vc.h2_object_ft !== undefined) options.vc_h2_object_ft = vc.h2_object_ft;
    if (vc.headlight_height_ft !== undefined) options.vc_headlight_height_ft = vc.headlight_height_ft;
    if (vc.headlight_angle_deg !== undefined) options.vc_headlight_angle_deg = vc.headlight_angle_deg;
  }
  if (i.horizontal_curve !== undefined) {
    const hc = i.horizontal_curve;
    options.hc_radius_ft = hc.radius_ft;
    if (hc.provided_offset_ft !== undefined) options.hc_provided_offset_ft = hc.provided_offset_ft;
    if (hc.lane_width_ft !== undefined) options.hc_lane_width_ft = hc.lane_width_ft;
    if (hc.superelevation_pct !== undefined) options.hc_superelevation_pct = hc.superelevation_pct;
    if (hc.max_side_friction_f !== undefined) options.hc_max_side_friction_f = hc.max_side_friction_f;
  }
  if (i.dsd_maneuver !== undefined) options.dsd_maneuver = i.dsd_maneuver;
  if (i.include_passing_sight !== undefined) options.include_passing_sight = i.include_passing_sight;
  return { options };
}

/** Rebuild structured `civil.roadway_sight_distance` inputs from flat sheet block options. */
export function roadwaySightDistanceInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_KEYS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The roadway sight distance block doesn't take ${unknown.join(", ")}: give design_speed_mph and optional mark, grade_pct, reaction_time_s, deceleration_ft_s2, vc_*, hc_*, dsd_maneuver, include_passing_sight`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.design_speed_mph !== undefined) inputs.design_speed_mph = opts.design_speed_mph;
  if (opts.grade_pct !== undefined) inputs.grade_pct = opts.grade_pct;
  if (opts.reaction_time_s !== undefined) inputs.reaction_time_s = opts.reaction_time_s;
  if (opts.deceleration_ft_s2 !== undefined) inputs.deceleration_ft_s2 = opts.deceleration_ft_s2;

  if (VC_KEYS.some((k) => opts[k] !== undefined)) {
    const vc: Record<string, unknown> = {};
    if (opts.vc_kind !== undefined) vc.kind = opts.vc_kind;
    if (opts.vc_g1_pct !== undefined) vc.g1_pct = opts.vc_g1_pct;
    if (opts.vc_g2_pct !== undefined) vc.g2_pct = opts.vc_g2_pct;
    if (opts.vc_provided_length_ft !== undefined) vc.provided_length_ft = opts.vc_provided_length_ft;
    if (opts.vc_h1_eye_ft !== undefined) vc.h1_eye_ft = opts.vc_h1_eye_ft;
    if (opts.vc_h2_object_ft !== undefined) vc.h2_object_ft = opts.vc_h2_object_ft;
    if (opts.vc_headlight_height_ft !== undefined) vc.headlight_height_ft = opts.vc_headlight_height_ft;
    if (opts.vc_headlight_angle_deg !== undefined) vc.headlight_angle_deg = opts.vc_headlight_angle_deg;
    inputs.vertical_curve = vc;
  }

  if (HC_KEYS.some((k) => opts[k] !== undefined)) {
    const hc: Record<string, unknown> = {};
    if (opts.hc_radius_ft !== undefined) hc.radius_ft = opts.hc_radius_ft;
    if (opts.hc_provided_offset_ft !== undefined) hc.provided_offset_ft = opts.hc_provided_offset_ft;
    if (opts.hc_lane_width_ft !== undefined) hc.lane_width_ft = opts.hc_lane_width_ft;
    if (opts.hc_superelevation_pct !== undefined) hc.superelevation_pct = opts.hc_superelevation_pct;
    if (opts.hc_max_side_friction_f !== undefined) hc.max_side_friction_f = opts.hc_max_side_friction_f;
    inputs.horizontal_curve = hc;
  }

  if (opts.dsd_maneuver !== undefined) inputs.dsd_maneuver = opts.dsd_maneuver;
  if (opts.include_passing_sight !== undefined) inputs.include_passing_sight = opts.include_passing_sight;
  return { inputs };
}

export function roadwaySightDistanceSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = roadwaySightDistanceInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = roadwaySightDistanceInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The roadway sight distance block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = runRoadwaySightDistance(parsed.data).detail;
  const mark = r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("v", "Design speed V", "mph", r.designSpeedMph, "AASHTO Green Book Ch. 3 (15-80 mph)", 1),
    typed("grade", "Longitudinal grade G", "%", r.gradePct, r.gradePct < 0 ? "Downgrade" : r.gradePct > 0 ? "Upgrade" : "Level roadway", 2),
    typed("t", "Brake reaction time t", "s", r.reactionTimeS, "AASHTO default 2.5 s (Sec. 3.2.2)", 2),
    typed("a", "Deceleration rate a", "ft/s2", r.decelerationFtS2, "AASHTO default 11.2 ft/s2 (Sec. 3.2.2)", 2),
    typed("d_br", "Brake reaction distance d_br", "ft", roundTo(r.brakeReactionDistanceFt, 2), "1.47 x V x t", 2),
    typed("d_b", "Braking distance on grade d_b", "ft", roundTo(r.brakingDistanceFt, 2), `Level d_b = ${fmt(r.brakingDistanceLevelFt, 2)} ft`, 2),
    typed("ssd_design", "Design stopping sight distance S", "ft", r.ssdDesignFt, `Calculated ${fmt(r.ssdFt, 2)} ft (level ${fmt(r.ssdLevelFt, 2)} ft)`, 0),
  ];

  const sections: { readonly title: string; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }[] = [];

  if (r.verticalCurve) {
    const vc = r.verticalCurve;
    const vcRows: string[][] = [
      [
        `${vc.kind === "crest" ? "Crest" : "Sag"} vertical curve`,
        `g1 = ${fmt(vc.g1Pct, 2)}%, g2 = ${fmt(vc.g2Pct, 2)}% (A = ${fmt(vc.algebraicDiffPct, 2)}%)`,
        `L_min = ${fmt(vc.lMinFt, 1)} ft (${vc.governingRegime})`,
        `K_min = ${fmt(vc.kMin, 2)} ft/%`,
        vc.passesLength === null ? "INFO" : vc.passesLength ? "PASS" : "FAIL",
      ],
      [
        "Provided curve length",
        vc.providedLengthFt !== null ? `L = ${fmt(vc.providedLengthFt, 1)} ft` : "Not supplied",
        vc.kProvided !== null ? `K_prov = ${fmt(vc.kProvided, 2)} ft/%` : "n/a",
        vc.kind === "sag" && vc.lComfortFt !== null ? `L_comfort = ${fmt(vc.lComfortFt, 1)} ft` : `h1=${vc.h1EyeFt} ft, h2=${vc.h2ObjectFt} ft`,
        vc.passesLength === null ? "n/a" : vc.passesLength ? "PASS" : "FAIL",
      ],
      [
        "Drainage control (Sec. 3.4.6.4)",
        `K = ${fmt(vc.kProvided ?? vc.kMin, 2)} ft/%`,
        `K_max = ${AASHTO_DRAINAGE_MAX_K} ft/% (curbed)`,
        vc.drainageAdvisory ? "Check positive drainage" : "Within curbed limit",
        vc.drainageAdvisory ? "ADVISORY" : "OK",
      ],
    ];
    sections.push({
      title: `Vertical curve geometry (${vc.kind.toUpperCase()}, S = ${vc.controllingSsdFt} ft)`,
      headers: ["Check", "Input / Provided", "Required / Limit", "Parameter", "Status"],
      rows: vcRows.map((row) => row.map(text)),
    });
  }

  if (r.horizontalCurve) {
    const hc = r.horizontalCurve;
    const hcRows: string[][] = [
      [
        "Minimum radius (Eq. 3-8)",
        `R = ${fmt(hc.radiusFt, 1)} ft`,
        `R_min = ${fmt(hc.rMinFt, 1)} ft`,
        `e = ${fmt(hc.superelevationPct, 1)}%, f_max = ${fmt(hc.fMax, 3)}`,
        hc.passesRadius ? "PASS" : "FAIL",
      ],
      [
        "Sightline offset HSO (Eq. 3-38)",
        hc.providedOffsetFt !== null ? `M_prov = ${fmt(hc.providedOffsetFt, 2)} ft` : "Not supplied",
        `HSO_req = ${fmt(hc.hsoFt, 2)} ft`,
        `Half-angle = ${fmt(hc.hsoHalfAngleDeg, 2)} deg (lane ${fmt(hc.laneWidthFt, 1)} ft)`,
        hc.passesHso === null ? "INFO" : hc.passesHso ? "PASS" : "FAIL",
      ],
    ];
    sections.push({
      title: `Horizontal curve & sightline offset (S = ${hc.controllingSsdFt} ft)`,
      headers: ["Check", "Provided", "Required", "Basis", "Status"],
      rows: hcRows.map((row) => row.map(text)),
    });
  }

  const supplementalRows: string[][] = [];
  if (r.dsdManeuver !== null && r.dsdFt !== null) {
    supplementalRows.push([
      `Decision sight distance (Maneuver ${r.dsdManeuver})`,
      `${fmt(r.dsdFt, 1)} ft`,
      ROADWAY_DSD_DESCRIPTIONS[r.dsdManeuver],
      r.dsdBelowTableMin ? "Formula (<30 mph)" : "AASHTO Table 3-3",
    ]);
  }
  if (r.psdFt !== null) {
    supplementalRows.push([
      "Passing sight distance (2-lane highway)",
      `${fmt(r.psdFt, 1)} ft`,
      "Two-lane highway passing design",
      r.psdBelowTableMin ? "Table 3-4 floor (<20 mph)" : "AASHTO Table 3-4",
    ]);
  }
  if (supplementalRows.length > 0) {
    sections.push({
      title: "Supplemental sight distances",
      headers: ["Criterion", "Required Distance", "Application", "Reference"],
      rows: supplementalRows.map((row) => row.map(text)),
    });
  }

  sections.push({
    title: "Governing sight distance summary",
    headers: ["Location / Mark", "Design SSD", "Summary", "Status"],
    rows: [
      [
        text(mark ?? "Roadway Segment"),
        `${r.ssdDesignFt} ft (${fmt(r.ssdFt, 1)} ft calc)`,
        r.failedChecks.length === 0 ? "All geometric checks satisfied" : text(`Failed: ${r.failedChecks.join(", ")}`),
        r.status,
      ],
    ],
  });

  return {
    template: ROADWAY_SIGHT_DISTANCE_SHEET_ID,
    title: text(`AASHTO roadway sight distance${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "ssd_calc", label: "Calculated SSD = d_br + d_b", formula: "{d_br} + {d_b}", unit: "ft" },
    ],
    checks: [],
    citations: [
      { section: "AASHTO Green Book (7th Ed.) Ch. 3, Eq. 3-2 & 3-3", edition: "2018", note: text("Stopping sight distance on level and longitudinal grades (Tables 3-1 & 3-2)") },
      { section: "AASHTO Green Book (7th Ed.) Sec. 3.4.6 & 3.3.12", edition: "2018", note: text("Crest/sag vertical curves (Eq. 3-42 to 3-52), drainage K <= 167, R_min (Eq. 3-8), and HSO (Eq. 3-38)") },
      { section: "Basis", note: text(ROADWAY_SIGHT_INPUTS_NOTE) },
      { section: "Not checked here", note: text(ROADWAY_SIGHT_SCOPE_NOTE) },
    ],
    sections,
    result: { key: "ssd_design", label: `Governing status: ${r.status} (Design SSD)` },
  };
}

export const ROADWAY_SIGHT_DISTANCE_SHEET: CalcSheetTemplateRow = {
  id: ROADWAY_SIGHT_DISTANCE_SHEET_ID,
  label: "AASHTO roadway sight distance & curve geometry",
  discipline: "civil",
  build: (_model, request) => roadwaySightDistanceSheetSpec(request),
  additionalReads: () => () => false,
};

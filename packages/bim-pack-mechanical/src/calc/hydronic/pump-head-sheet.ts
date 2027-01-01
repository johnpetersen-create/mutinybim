// SPDX-License-Identifier: Apache-2.0
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetCheck,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  HYDRONIC_PUMP_HEAD_CALC_ID,
  hydronicPumpHeadInput,
  runHydronicPumpHead,
  type HydronicPumpHeadInput,
  type HydronicPumpHeadRawInput,
} from "./pump-head";

/**
 * `mech.hydronic_pump_head` as a live calculation sheet block (`CALC_SHEET_POINT`).
 *
 * Uses flat block options plus kernel `optionPieces` chunking for `segments_json`
 * (and optional `suction_json`) so arbitrary index-circuit segment lists round-trip
 * cleanly inside `CALC_OPTION_LENGTH`. Validates and solves through the exact same
 * Zod schema and `runHydronicPumpHead` solver as `CALC_POINT` so script runs and
 * live sheet blocks never diverge.
 */

export const HYDRONIC_PUMP_HEAD_SHEET_ID = HYDRONIC_PUMP_HEAD_CALC_ID;

const SCALAR_KEYS = [
  "mark",
  "fluid_type",
  "glycol_pct",
  "temp_f",
  "pipe_material",
  "pump_flow_gpm",
  "static_head_ft",
  "safety_factor_pct",
  "pump_efficiency",
  "motor_efficiency",
  "max_velocity_fps",
  "max_head_loss_ft_per_100ft",
] as const;

const KNOWN = new Set<string>([...SCALAR_KEYS, "segments_json", "suction_json", "useBuiltinFallback"]);

/** Keep block table text ASCII/print-safe and free of `|` column splitters. */
function cleanCell(s: string): string {
  return s
    .replace(/\|/g, "/")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function fmt(v: number, digits = 2): string {
  return round(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function typed(key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 3): CalcSheetInput {
  return {
    key,
    label: cleanCell(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanCell(basis),
    maximumFractionDigits,
  };
}

/** Build flat `CalcBlockSpec` options for `mech.hydronic_pump_head`, chunking JSON arrays when longer than `CALC_OPTION_LENGTH`. */
export function hydronicPumpHeadSheetOptions(inputs: HydronicPumpHeadRawInput | HydronicPumpHeadInput): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (inputs.mark !== undefined) out.mark = inputs.mark;
  if (inputs.fluid_type !== undefined) out.fluid_type = inputs.fluid_type;
  if (inputs.glycol_pct !== undefined) out.glycol_pct = inputs.glycol_pct;
  out.temp_f = inputs.temp_f;
  if (inputs.pipe_material !== undefined) out.pipe_material = inputs.pipe_material;
  if (inputs.pump_flow_gpm !== undefined) out.pump_flow_gpm = inputs.pump_flow_gpm;
  if (inputs.static_head_ft !== undefined) out.static_head_ft = inputs.static_head_ft;
  if (inputs.safety_factor_pct !== undefined) out.safety_factor_pct = inputs.safety_factor_pct;
  if (inputs.pump_efficiency !== undefined) out.pump_efficiency = inputs.pump_efficiency;
  if (inputs.motor_efficiency !== undefined) out.motor_efficiency = inputs.motor_efficiency;
  if (inputs.max_velocity_fps !== undefined) out.max_velocity_fps = inputs.max_velocity_fps;
  if (inputs.max_head_loss_ft_per_100ft !== undefined) out.max_head_loss_ft_per_100ft = inputs.max_head_loss_ft_per_100ft;

  const segEncoded = JSON.stringify(inputs.segments);
  if (segEncoded.length <= CALC_OPTION_LENGTH) out.segments_json = segEncoded;
  else Object.assign(out, optionPieces("segments_json_", segEncoded));

  if (inputs.suction !== undefined) {
    const sucEncoded = JSON.stringify(inputs.suction);
    if (sucEncoded.length <= CALC_OPTION_LENGTH) out.suction_json = sucEncoded;
    else Object.assign(out, optionPieces("suction_json_", sucEncoded));
  }
  return out;
}

/** Parse flat sheet options into `hydronicPumpHeadInput`'s raw shape. Refuses unknown or conflicting keys. */
export function hydronicPumpHeadInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k) && !/^segments_json_\d+$/.test(k) && !/^suction_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The hydronic pump head block doesn't take ${unknown.join(", ")}: pass temp_f, fluid/pump options, segments_json (or segments_json_0, ...), and optional suction_json.`,
    };
  }

  const segPieces = readOptionPieces(opts, "segments_json_");
  if (segPieces !== null && typeof segPieces === "object" && "refused" in segPieces) return segPieces;
  if (segPieces !== null && opts.segments_json !== undefined) {
    return { refused: "Provide either segments_json or its numbered pieces, not both." };
  }
  const rawSegments = segPieces ?? (typeof opts.segments_json === "string" ? opts.segments_json : null);
  if (rawSegments === null) {
    return { refused: "The hydronic pump head block requires segments_json (or segments_json_0, ...)." };
  }
  let segments: unknown;
  try {
    segments = JSON.parse(rawSegments);
  } catch {
    return { refused: "The hydronic pump head block's segments_json is not valid JSON." };
  }

  const inputs: Record<string, unknown> = { segments };
  for (const key of SCALAR_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }

  const sucPieces = readOptionPieces(opts, "suction_json_");
  if (sucPieces !== null && typeof sucPieces === "object" && "refused" in sucPieces) return sucPieces;
  if (sucPieces !== null && opts.suction_json !== undefined) {
    return { refused: "Provide either suction_json or its numbered pieces, not both." };
  }
  const rawSuction = sucPieces ?? (typeof opts.suction_json === "string" ? opts.suction_json : null);
  if (rawSuction !== null) {
    try {
      inputs.suction = JSON.parse(rawSuction);
    } catch {
      return { refused: "The hydronic pump head block's suction_json is not valid JSON." };
    }
  }

  return { inputs };
}

export function hydronicPumpHeadSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = hydronicPumpHeadInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = hydronicPumpHeadInput.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The hydronic pump head block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const d = runHydronicPumpHead(parsed.data).detail;
  const fluidLabel =
    d.fluid.fluidType === "water"
      ? `Water at ${d.fluid.tempF} F`
      : `${d.fluid.glycolPct}% ${d.fluid.fluidType === "propylene_glycol" ? "PG" : "EG"} at ${d.fluid.tempF} F`;

  const inputs: CalcSheetInput[] = [
    typed("temp_f", `Fluid (${fluidLabel})`, "degF", d.fluid.tempF, `rho=${fmt(d.fluid.densityLbFt3, 2)} lb/ft3, SG=${fmt(d.fluid.specificGravity, 4)}, mu=${fmt(d.fluid.dynamicViscosityCp, 2)} cP, cp=${fmt(d.fluid.specificHeatBtuLbF, 3)}`, 1),
    typed("fluid_sg", "Specific gravity SG", "1", d.fluid.specificGravity, "ASHRAE Fundamentals Ch. 31 / NIST", 4),
    typed("pump_flow", "Pump design flow Q", "gpm", d.pumpFlowGpm, d.pumpFlowSource === "given" ? "Specified pump flow" : "Max segment flow along index circuit", 2),
    typed("pipe_head", "Straight pipe friction loss", "ft_wc", d.totalPipeHeadFt, `Darcy-Weisbach / Colebrook-White across ${d.segments.length} seg(s)`, 2),
    typed("fitting_head", "Fitting minor loss", "ft_wc", d.totalFittingHeadFt, "Crane TP-410 K * V^2/(2g)", 2),
    typed("equip_head", "Equipment head loss", "ft_wc", d.totalEquipmentHeadFt, "Sum of coil, chiller/boiler & valve drops", 2),
    typed("static_head", "Open-loop static head", "ft_wc", d.staticHeadFt, d.staticHeadFt > 0 ? "Open circuit static lift" : "Closed loop (0 ft)", 2),
    typed("sf_mult", "Safety factor multiplier", "1", 1 + d.safetyFactorPct / 100, d.safetyFactorPct > 0 ? `+${fmt(d.safetyFactorPct, 1)}% explicit safety factor` : "0% (none applied)", 3),
    typed("eta_pump", "Pump efficiency", "1", d.pumpEfficiency, "Hydraulic efficiency", 3),
    typed("eta_motor", "Motor efficiency", "1", d.motorEfficiency, "NEMA motor efficiency", 3),
    typed("max_vel_util", `Peak velocity utilization (${d.maxVelocitySegmentId})`, "%", d.maxVelocityUtilPct, `Peak V = ${fmt(d.maxVelocityFps, 2)} ft/s`, 1),
    typed("max_fric_util", `Peak friction utilization (${d.maxFrictionSegmentId})`, "%", d.maxFrictionUtilPct, `Peak S = ${fmt(d.maxFrictionFtPer100Ft, 2)} ft/100 ft`, 1),
    ...(d.npsh
      ? [
          typed(
            "npsha",
            "Available NPSH (NPSHa)",
            "ft_wc",
            d.npsh.npshaFt,
            `Elev ${d.npsh.elevationFt} ft (Hatm=${fmt(d.npsh.atmosphericHeadFt, 2)} ft), Hs=${fmt(d.npsh.staticHeadFt, 2)}, hf=${fmt(d.npsh.frictionLossFt, 2)}, Hv=${fmt(d.npsh.vaporHeadFt, 2)} ft`,
            2,
          ),
          ...(d.npsh.requiredNpshWithMarginFt !== null
            ? [
                typed(
                  "npsh_req",
                  "Required NPSH + safety margin",
                  "ft_wc",
                  d.npsh.requiredNpshWithMarginFt,
                  `NPSHr ${fmt(d.npsh.npshrFt as number, 2)} ft + ${fmt(d.npsh.safetyMarginFt, 2)} ft margin`,
                  2,
                ),
              ]
            : []),
        ]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "tdh_calc", label: "Calculated TDH", formula: "{pipe_head} + {fitting_head} + {equip_head} + {static_head}", unit: "ft_wc" },
    { key: "tdh_design", label: "Design pump TDH", formula: "{tdh_calc} * {sf_mult}", unit: "ft_wc" },
    { key: "whp", label: "Hydraulic horsepower (WHP)", formula: "{pump_flow} * {tdh_design} * {fluid_sg} / 3960", unit: "hp" },
    { key: "bhp", label: "Brake horsepower (BHP)", formula: "{whp} / {eta_pump}", unit: "hp" },
    { key: "motor_kw", label: "Motor input power", formula: "{bhp} * 0.7457 / {eta_motor}", unit: "kW" },
    ...(d.npsh && d.npsh.requiredNpshWithMarginFt !== null
      ? [{ key: "npsh_shortfall", label: "NPSH shortfall (<= 0 OK)", formula: "{npsh_req} - {npsha}", unit: "ft_wc" }]
      : []),
  ];

  const checks: CalcSheetCheck[] = [
    {
      key: "velocity_check",
      label: "Pipe velocity criterion",
      value: "max_vel_util",
      limit: { quantity: "ratio", discipline: "mechanical" },
      maxOverride: { value: 100, unit: "%", label: "100% of ASHRAE velocity limit" },
    },
    {
      key: "friction_check",
      label: "Pipe friction gradient criterion",
      value: "max_fric_util",
      limit: { quantity: "ratio", discipline: "mechanical" },
      maxOverride: { value: 100, unit: "%", label: "100% of ASHRAE friction limit" },
    },
    ...(d.npsh && d.npsh.requiredNpshWithMarginFt !== null
      ? [
          {
            key: "npsh_check",
            label: "Cavitation / NPSHa criterion",
            value: "npsh_shortfall",
            limit: { quantity: "pressure", discipline: "mechanical" },
            maxOverride: { value: 0, unit: "ft_wc", label: "0 ft shortfall (NPSHa >= NPSHr + margin)" },
          },
        ]
      : []),
  ];

  const segmentRows = d.segments.map((s) => [
    cleanCell(s.id),
    fmt(s.flowGpm, 1),
    cleanCell(`${s.nominalSizeIn}" ${s.pipeMaterialShort}`),
    fmt(s.velocityFps, 2),
    fmt(s.frictionFtPer100Ft, 2),
    fmt(s.fittingHeadLossFt, 2),
    fmt(s.equipmentHeadLossFt, 2),
    fmt(s.totalHeadLossFt, 2),
    s.segmentPass ? "PASS" : "FAIL",
  ]);

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Index-Circuit Segment Schedule",
      headers: ["Seg", "GPM", "Size / Mat", "V (fps)", "hf/100", "Fit (ft)", "Eqp (ft)", "Head (ft)", "Status"],
      rows: [
        ...segmentRows,
        [
          "TOTAL",
          fmt(d.pumpFlowGpm, 1),
          d.recommendedMotorHp !== null ? `NEMA ${d.recommendedMotorHp} HP` : ">500 HP",
          fmt(d.maxVelocityFps, 2),
          fmt(d.maxFrictionFtPer100Ft, 2),
          fmt(d.totalFittingHeadFt, 2),
          fmt(d.totalEquipmentHeadFt, 2),
          fmt(d.tdhDesignFt, 2),
          d.status,
        ],
      ],
    },
  ];

  return {
    template: HYDRONIC_PUMP_HEAD_SHEET_ID,
    title: cleanCell(`Hydronic Pump Head & Pipe Sizing${d.mark ? ` - ${d.mark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks,
    sections,
    citations: [
      { section: "ASHRAE Handbook—Fundamentals Ch. 22 & Ch. 31", note: "Darcy-Weisbach pipe sizing, velocity/friction limits, and water/glycol properties" },
      { section: "Crane Technical Paper No. 410", note: "Colebrook-White friction factor, ASME/ASTM pipe IDs, and fitting K = (L/D)_eq * f_T" },
      { section: "ASHRAE HVAC Systems & Equipment Ch. 13 & Ch. 44 / NEMA MG 1", note: `TDH, WHP/BHP/kW, NPSHa, next NEMA motor ${d.recommendedMotorHp !== null ? `${d.recommendedMotorHp} HP` : ">500 HP"}` },
    ],
    result: { key: "tdh_design", label: "Design pump TDH (ft)" },
  };
}

export const HYDRONIC_PUMP_HEAD_SHEET: CalcSheetTemplateRow = {
  id: HYDRONIC_PUMP_HEAD_SHEET_ID,
  label: "Hydronic pump head & pipe sizing (ASHRAE / Crane TP-410)",
  discipline: "mechanical",
  build: (_model, request) => hydronicPumpHeadSheetSpec(request),
  // Every input is stored on the block options: no element edit changes what it prints.
  additionalReads: () => () => false,
};

// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetStep, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  CULVERT_HYDRAULICS_CALC_ID,
  culvertHydraulicsInput,
  solveCulvertHydraulics,
  type CulvertHydraulicsInput,
} from "./culvert-hydraulics";

/**
 * `civil.culvert_hydraulics` as a live calculation sheet block
 * (`CALC_SHEET_POINT`). Stores only the culvert design inputs in flat block
 * options and validates/solves through the exact same Zod schema and FHWA HDS-5
 * solver as `CALC_POINT` so script runs and sheet prints cannot diverge.
 */

export const CULVERT_HYDRAULICS_SHEET_ID = CULVERT_HYDRAULICS_CALC_ID;

const KNOWN_SHEET_OPTION_KEYS = new Set<string>([
  "shape",
  "barrels",
  "diameter_in",
  "span_ft",
  "rise_ft",
  "entrance_type",
  "flow_cfs",
  "length_ft",
  "inlet_invert_ft",
  "outlet_invert_ft",
  "tailwater_depth_ft",
  "roadway_crest_elev_ft",
  "material",
  "manning_n",
  "manning_n_source",
  "max_hw_to_d",
  "min_freeboard_ft",
  "max_outlet_velocity_fps",
  "mark",
  "useBuiltinFallback",
]);

const sanitize = (s: string): string => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
const fmt = (v: number, digits: number): string => {
  const factor = Math.pow(10, digits);
  const rounded = Math.round(v * factor) / factor;
  return Object.is(rounded, -0) ? (0).toFixed(digits) : rounded.toFixed(digits);
};
const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 3): CalcSheetInput => ({
  key,
  label: sanitize(label),
  unit,
  bind: { from: "typed", value },
  basis: sanitize(basis),
  maximumFractionDigits,
});

/** Build flat `CalcBlockSpec` options for `civil.culvert_hydraulics`. */
export function culvertHydraulicsSheetOptions(
  inputs: CulvertHydraulicsInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    shape: inputs.shape,
    entrance_type: inputs.entrance_type,
    flow_cfs: inputs.flow_cfs,
    length_ft: inputs.length_ft,
    inlet_invert_ft: inputs.inlet_invert_ft,
    outlet_invert_ft: inputs.outlet_invert_ft,
    roadway_crest_elev_ft: inputs.roadway_crest_elev_ft,
  };
  if (inputs.barrels !== undefined) out.barrels = inputs.barrels;
  if (inputs.diameter_in !== undefined) out.diameter_in = inputs.diameter_in;
  if (inputs.span_ft !== undefined) out.span_ft = inputs.span_ft;
  if (inputs.rise_ft !== undefined) out.rise_ft = inputs.rise_ft;
  if (inputs.tailwater_depth_ft !== undefined) out.tailwater_depth_ft = inputs.tailwater_depth_ft;
  if (inputs.material !== undefined) out.material = inputs.material;
  if (inputs.manning_n !== undefined) out.manning_n = inputs.manning_n;
  if (inputs.manning_n_source !== undefined) out.manning_n_source = inputs.manning_n_source;
  if (inputs.max_hw_to_d !== undefined) out.max_hw_to_d = inputs.max_hw_to_d;
  if (inputs.min_freeboard_ft !== undefined) out.min_freeboard_ft = inputs.min_freeboard_ft;
  if (inputs.max_outlet_velocity_fps !== undefined) out.max_outlet_velocity_fps = inputs.max_outlet_velocity_fps;
  if (mark !== undefined && mark.trim().length > 0) out.mark = mark.trim();
  return out;
}

/** Parse flat sheet block options into the culvert calc input shape. Refuses unknown options cleanly. */
export function culvertHydraulicsInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN_SHEET_OPTION_KEYS.has(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The culvert hydraulics block does not take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(opts)) {
    if (k === "mark" || k === "useBuiltinFallback" || v === undefined) continue;
    inputs[k] = v;
  }
  return { inputs };
}

export function culvertHydraulicsSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = culvertHydraulicsInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = culvertHydraulicsInput.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The culvert hydraulics block options are not valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const d = solveCulvertHydraulics(parsed.data);
  const rawMark = request.options?.mark;
  const markSuffix = typeof rawMark === "string" && rawMark.trim().length > 0 ? ` - ${sanitize(rawMark)}` : "";
  const barrelSummary =
    d.shape === "circular"
      ? `${d.barrels}x ${fmt(d.diameterIn ?? 0, 0)} in circular, L=${fmt(d.lengthFt, 1)} ft`
      : `${d.barrels}x ${fmt(d.spanFt ?? 0, 1)} ft x ${fmt(d.riseFt, 1)} ft box, L=${fmt(d.lengthFt, 1)} ft`;

  const inputs: CalcSheetInput[] = [
    typed("flow_cfs", "Total design discharge Q", "cfs", d.totalFlowCfs, `${d.barrels} barrel(s), Q_b = ${fmt(d.barrelFlowCfs, 2)} cfs`, 2),
    typed("rise_ft", "Barrel rise / diameter D", "ft", d.riseFt, barrelSummary, 2),
    typed("slope_pct", "Barrel slope S0", "%", d.barrelSlopeFtPerFt * 100, `Inv ${fmt(d.inletInvertFt, 2)} to ${fmt(d.outletInvertFt, 2)} ft (${d.slopeKind})`, 3),
    typed("manning_n", "Manning roughness n", "1", d.manningN, d.manningNBasis, 4),
    typed("tailwater_depth_ft", "Tailwater depth TW", "ft", d.tailwaterDepthFt, `TW Elev ${fmt(d.tailwaterElevFt, 2)} ft`, 2),
    typed("roadway_crest_elev_ft", "Roadway crest elevation", "ft", d.roadwayCrestElevFt, `Min freeboard ${fmt(d.minFreeboardFt, 2)} ft`, 2),
    typed("hw_depth_ft", "Governing headwater HW", "ft", d.hwDepthFt, `${d.controlRegime.toUpperCase()} control (Elev ${fmt(d.hwElevFt, 2)} ft)`, 3),
    typed("hw_elev_ft", "Governing HW elevation", "ft", d.hwElevFt, `Inlet inv ${fmt(d.inletInvertFt, 2)} ft + HW`, 2),
  ];

  const steps: CalcSheetStep[] = [
    { key: "hw_to_d", label: "Governing HW/D ratio", formula: "{hw_depth_ft} / {rise_ft}", unit: "1" },
    { key: "freeboard_ft", label: "Roadway freeboard", formula: "{roadway_crest_elev_ft} - {hw_elev_ft}", unit: "ft" },
  ];

  const regimeStatus = d.controlRegime === "inlet" ? "INLET GOVERNS" : "OUTLET GOVERNS";
  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Inlet vs. Outlet Control Summary (FHWA HDS-5)",
      headers: ["Control", "HW (ft)", "HW Elev (ft)", "HW/D", "Basis"],
      rows: [
        [
          "Inlet control",
          fmt(d.inletHwDepthFt, 3),
          fmt(d.inletHwElevFt, 2),
          fmt(d.inletHwToD, 3),
          sanitize(`${d.inletFlowState}, X=${fmt(d.dischargeFactor, 2)}, dc=${fmt(d.criticalDepthFt, 2)} ft`),
        ],
        [
          "Outlet control",
          fmt(d.outletHwDepthFt, 3),
          fmt(d.outletHwElevFt, 2),
          fmt(d.outletHwToD, 3),
          sanitize(`ho=${fmt(d.outletControlDepthHoFt, 2)} ft, H=${fmt(d.totalHeadLossHFt, 2)} ft (ke=${d.entranceCoeffs.ke})`),
        ],
        [
          "Governing",
          fmt(d.hwDepthFt, 3),
          fmt(d.hwElevFt, 2),
          fmt(d.hwToD, 3),
          regimeStatus,
        ],
      ],
    },
    {
      title: "Design Checks & Outlet Velocity",
      headers: ["Check", "Computed", "Limit", "Status"],
      rows: [
        ["HW/D ratio", fmt(d.hwToD, 3), `<= ${fmt(d.maxHwToD, 2)}`, d.hwToDPass ? "PASS" : "FAIL"],
        [
          "Roadway overtopping",
          `${fmt(d.hwElevFt, 2)} ft`,
          `Crest ${fmt(d.roadwayCrestElevFt, 2)} ft`,
          d.overtopped ? "OVERTOPPED" : "CLEAR",
        ],
        [
          "Roadway freeboard",
          `${fmt(d.freeboardFt, 2)} ft`,
          `>= ${fmt(d.minFreeboardFt, 2)} ft`,
          d.freeboardPass ? "PASS" : "FAIL",
        ],
        [
          `Outlet velocity (d_out=${fmt(d.outletDepthFt, 2)} ft)`,
          `${fmt(d.outletVelocityFps, 2)} ft/s`,
          `<= ${fmt(d.maxOutletVelocityFps, 1)} ft/s`,
          d.scourWarning ? "SCOUR WARN" : "OK",
        ],
      ],
    },
  ];

  const overallWord = d.passes
    ? d.scourWarning
      ? "PASS (hydraulic limits met; provide outlet scour protection per FHWA HEC-14)"
      : "PASS (meets HW/D, overtopping, freeboard, and outlet velocity limits)"
    : d.overtopped
      ? "FAIL (roadway overtopped and/or HW/D limit exceeded)"
      : "FAIL (exceeds HW/D and/or minimum roadway freeboard)";

  return {
    template: CULVERT_HYDRAULICS_SHEET_ID,
    title: sanitize(`Culvert Hydraulics (FHWA HDS-5)${markSuffix}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      {
        section: "FHWA HDS-5 Appendix A, Table A.1 & Eqs. A.1-A.3",
        edition: "3rd Ed. (2012)",
        note: sanitize(`${d.entranceLabel}; Form ${d.entranceCoeffs.form}, K=${d.entranceCoeffs.K}, M=${d.entranceCoeffs.M}, c=${d.entranceCoeffs.c}, Y=${d.entranceCoeffs.Y}`),
      },
      {
        section: "FHWA HDS-5 Chapter 3, Eq. 3.4b & Table C.2",
        edition: "3rd Ed. (2012)",
        note: sanitize(`He=${fmt(d.entranceLossHeFt, 3)} ft, Hf=${fmt(d.frictionLossHfFt, 3)} ft, Ho=${fmt(d.exitLossHoFt, 3)} ft, V_full=${fmt(d.fullVelocityFps, 2)} ft/s`),
      },
      {
        section: "Overall Result",
        note: sanitize(overallWord),
      },
    ],
    result: { key: "hw_to_d", label: "Governing HW/D ratio" },
  };
}

export const CULVERT_HYDRAULICS_SHEET: CalcSheetTemplateRow = {
  id: CULVERT_HYDRAULICS_SHEET_ID,
  label: "Culvert hydraulics (FHWA HDS-5)",
  discipline: "civil",
  build: (_model, request) => culvertHydraulicsSheetSpec(request),
  // All inputs live in the block's options; model edits do not alter it.
  additionalReads: () => () => false,
};

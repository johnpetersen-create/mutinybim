// SPDX-License-Identifier: Apache-2.0
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { WEIR_ORIFICE_SPILLWAY_SHEET_ID } from "./weir-orifice-spillway-id";
import {
  solveWeirOrificeSpillway,
  weirOrificeSpillwayInputSchema,
  type WeirOrificeSpillwayInput,
} from "./weir-orifice-spillway";

/**
 * Live calculation sheet block for `civil.weir_orifice_spillway` (USBR Design
 * of Small Dams / FHWA HDS-4 / HEC-22 hydraulic weir, orifice, and multi-stage
 * outlet spillway rating curve), contributed to `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry design inflow, dam
 * crest, freeboard, optional tailwater, and `stages_json` (or chunked
 * `stages_json_0`, ... via kernel `optionPieces`). Validates and solves through
 * the exact same schema and solver as `CALC_POINT` so script and sheet outputs
 * cannot diverge.
 */

export const WEIR_ORIFICE_SPILLWAY_SCALAR_KEYS = [
  "structure_name",
  "basis",
  "design_inflow_cfs",
  "top_of_dam_el_ft",
  "min_freeboard_ft",
  "design_wse_ft",
  "tailwater_el_ft",
  "rating_steps",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...WEIR_ORIFICE_SPILLWAY_SCALAR_KEYS,
  "stages_json",
  "mark",
  "useBuiltinFallback",
]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 2): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/**
 * Build flat `CalcBlockSpec` options for `civil.weir_orifice_spillway`,
 * chunking `stages_json` when longer than `CALC_OPTION_LENGTH`.
 */
export function weirOrificeSpillwaySheetOptions(
  inputs: WeirOrificeSpillwayInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    design_inflow_cfs: inputs.design_inflow_cfs,
    top_of_dam_el_ft: inputs.top_of_dam_el_ft,
    ...(inputs.structure_name !== undefined ? { structure_name: inputs.structure_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.min_freeboard_ft !== undefined ? { min_freeboard_ft: inputs.min_freeboard_ft } : {}),
    ...(inputs.design_wse_ft !== undefined ? { design_wse_ft: inputs.design_wse_ft } : {}),
    ...(inputs.tailwater_el_ft !== undefined ? { tailwater_el_ft: inputs.tailwater_el_ft } : {}),
    ...(inputs.rating_steps !== undefined ? { rating_steps: inputs.rating_steps } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.stages);
  if (encoded.length <= CALC_OPTION_LENGTH) out.stages_json = encoded;
  else Object.assign(out, optionPieces("stages_json_", encoded));
  return out;
}

/**
 * Parse flat sheet options back into the `civil.weir_orifice_spillway` input
 * shape. Unknown or conflicting options are refused, never silently dropped.
 */
export function weirOrificeSpillwayInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k) && !/^stages_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The weir/orifice spillway block doesn't take ${unknown.join(", ")}: give design_inflow_cfs, top_of_dam_el_ft, optional freeboard/tailwater/rating_steps fields, and stages_json (or stages_json_0, ...).`,
    };
  }
  const pieces = readOptionPieces(opts, "stages_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.stages_json !== undefined) {
    return { refused: "Provide either stages_json or its numbered pieces (stages_json_0, ...), not both." };
  }
  const rawStages = pieces ?? (typeof opts.stages_json === "string" ? opts.stages_json : null);
  if (rawStages === null) {
    return { refused: "The weir/orifice spillway block requires stages_json (or stages_json_0, ...)." };
  }
  let stages: unknown;
  try {
    stages = JSON.parse(rawStages);
  } catch {
    return { refused: "The weir/orifice spillway block's stages_json is not valid JSON." };
  }
  const inputs: Record<string, unknown> = { stages };
  for (const key of WEIR_ORIFICE_SPILLWAY_SCALAR_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 3,
): CalcSheetInput {
  return {
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  };
}

function shortStageType(type: string): string {
  switch (type) {
    case "sharp_crested_rect":
      return "Sharp Weir";
    case "broad_crested":
      return "Broad Weir";
    case "v_notch":
      return "V-Notch";
    case "cipolletti":
      return "Cipolletti";
    case "ogee_spillway":
      return "Ogee Weir";
    case "orifice_circular":
      return "Circ Orifice";
    case "orifice_rect":
      return "Rect Orifice";
    default:
      return type;
  }
}

export function weirOrificeSpillwaySheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = weirOrificeSpillwayInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = weirOrificeSpillwayInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The weir/orifice spillway block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveWeirOrificeSpillway(parsed.data).detail;
  const unresolved = parsed.data.design_wse_ft === undefined && !r.designWseSolved;
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : null;
  const titleSuffix = mark ?? r.structureName;

  const inputs: CalcSheetInput[] = [
    typed("q_design", "Design peak inflow Q_design", "cfs", r.designInflowCfs, r.basis ?? "Design storm peak discharge", 2),
    typed("top_dam", "Top of dam / berm elevation", "ft", r.topOfDamElFt, `Min freeboard ${fmt(r.minFreeboardFt, 2)} ft -> max allowable WSE ${fmt(r.allowableWseFt, 2)} ft`, 2),
    typed("design_wse", unresolved ? "Unresolved trial WSE" : r.designWseSolved ? "Solved design WSE (bisection)" : "Specified design WSE", "ft", r.designWseFt, `Total discharge ${fmt(r.totalDischargeAtDesignWseCfs, 2)} cfs; regime: ${r.controllingRegime}`, 3),
    typed("max_cap", "Allowable spillway capacity (with freeboard)", "cfs", r.maxCapacityCfs, `At WSE ${fmt(r.allowableWseFt, 2)} ft; top-of-dam capacity ${fmt(r.topOfDamCapacityCfs, 2)} cfs`, 2),
    ...(r.tailwaterElFt !== null
      ? [typed("tailwater", "Downstream tailwater elevation TW", "ft", r.tailwaterElFt, "Tailwater applies only where downstream water reduces the head.", 2)]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "provided_fb", label: unresolved ? "Trial freeboard = Top of dam - Trial WSE" : "Provided freeboard = Top of dam - Design WSE", formula: "{top_dam} - {design_wse}", unit: "ft" },
    ...(r.maxCapacityCfs > 0
      ? [{ key: "util_pct", label: "Allowable capacity utilization = 100 * Q_design / Q_max", formula: "100 * {q_design} / {max_cap}", unit: "%" }]
      : []),
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: unresolved ? "Outlet Breakdown at Trial WSE" : "Multi-Stage Outlet Breakdown at Design WSE",
      headers: ["Stage", "Type", "Inv (ft)", "Head (ft)", "Ks", "Coeff", "Q (cfs)", "Vel (fps)"],
      rows: r.stages.map((s) => [
        cleanText(s.label),
        shortStageType(s.type),
        fmt(s.invertElFt, 2),
        fmt(s.effectiveHeadFt, 3),
        fmt(s.submergenceFactor, 3),
        fmt(s.effectiveCoeff, 3),
        fmt(s.dischargeCfs, 2),
        s.velocityFps !== null ? fmt(s.velocityFps, 2) : "-",
      ]),
    },
    {
      title: "Stage-Discharge Rating Curve (Lowest Invert to Top of Dam)",
      headers: ["WSE (ft)", "Freeboard (ft)", "Total Q (cfs)", ...r.stages.map((s) => `${cleanText(s.id)} (cfs)`)],
      rows: r.ratingCurve.map((pt) => [
        fmt(pt.wseFt, 2),
        fmt(pt.freeboardFt, 2),
        fmt(pt.totalQCfs, 2),
        ...r.stages.map((s) => fmt(pt.stageQCfs[s.id] ?? 0, 2)),
      ]),
    },
    {
      title: "Freeboard & Spillway Adequacy Verdict",
      headers: ["Check", "Result", "Basis"],
      rows: [
        ["Overall status", r.status.toUpperCase(), r.basis ? cleanText(r.basis) : "USBR Design of Small Dams / FHWA HDS-4 / HEC-22 rating check"],
        ["Freeboard check", unresolved ? "UNRESOLVED" : r.freeboardMet ? "PASS" : r.overtopping ? "OVERTOPPING" : "FAIL", unresolved ? "Resolve the outlet rating before checking freeboard." : `Provided ${fmt(r.providedFreeboardFt, 3)} ft vs required ${fmt(r.minFreeboardFt, 2)} ft (WSE ${fmt(r.designWseFt, 3)} ft vs allowable ${fmt(r.allowableWseFt, 2)} ft)`],
        ["Capacity utilization", r.utilization !== null ? `${fmt(r.utilization * 100, 1)}%` : "n/a", `Design inflow ${fmt(r.designInflowCfs, 2)} cfs vs allowable capacity ${fmt(r.maxCapacityCfs, 2)} cfs`],
        ["Controlling regime", r.controllingRegime, r.tailwaterElFt !== null ? `Tailwater EL ${fmt(r.tailwaterElFt, 2)} ft` : "Free outfall (unsubmerged tailwater)"],
      ],
    },
  ];

  return {
    template: WEIR_ORIFICE_SPILLWAY_SHEET_ID,
    title: cleanText(`Weir, Orifice & Spillway Rating Curve (USBR / FHWA HDS-4)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "USBR Design of Small Dams", edition: "3rd ed. (1987)", note: "Ch. 9 ogee crest discharge with head-ratio adjustment C = C0*(H/Hd)^0.12 and weir rating equations" },
      { section: "FHWA HDS-4", edition: "4th ed. (2008)", note: "Francis contracted rectangular weir L_eff = L - 0.1*n*H, broad-crested, V-notch, Cipolletti, and orifice equations" },
      { section: "FHWA HEC-22", edition: "4th ed.", note: "Ch. 8 multi-stage detention outlet rating curves, partial-flow orifice transition, and freeboard check" },
      { section: "Villemonte (1947)", note: "Submerged weir reduction factor Ks = (1 - (H2/H1)^n)^0.385 (n = 1.5 linear weirs, n = 2.5 V-notch)" },
    ],
    result: { key: "provided_fb", label: unresolved ? "Trial freeboard (ft) - UNRESOLVED" : `Provided freeboard (ft) - ${r.status.toUpperCase()}` },
  };
}

export const WEIR_ORIFICE_SPILLWAY_SHEET: CalcSheetTemplateRow = {
  id: WEIR_ORIFICE_SPILLWAY_SHEET_ID,
  label: "Weir, Orifice & Spillway Rating Curve (USBR / FHWA HDS-4)",
  discipline: "civil",
  build: (_model, request) => weirOrificeSpillwaySheetSpec(request),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};

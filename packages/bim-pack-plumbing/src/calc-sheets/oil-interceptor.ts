// SPDX-License-Identifier: Apache-2.0
import { optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  OIL_INTERCEPTOR_SHEET_ID,
  OilInterceptorInputError,
  oilInterceptorInputSchema,
  runOilInterceptor,
  type OilInterceptorInput,
} from "../calc/plumbing/oil-interceptor";

export { OIL_INTERCEPTOR_SHEET_ID };

const OPTION_PREFIX = "oi";
const KNOWN_EXTRA_KEYS = new Set(["mark", "useBuiltinFallback"]);

/**
 * Encodes a validated `OilInterceptorInput` into chunked flat calc-block options
 * (`oi0`, `oi1`, ..., each <= 400 chars per kernel `CALC_OPTION_LENGTH`) plus optional `mark`.
 */
export function oilInterceptorSheetOptions(
  input: OilInterceptorInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = oilInterceptorInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  if (extra.mark !== undefined && extra.mark.trim().length > 0) {
    out.mark = extra.mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `OilInterceptorInput`. Refuses unknown keys or corrupted JSON. */
export function oilInterceptorInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: OilInterceptorInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_KEYS.has(k) && !/^oi\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Sand & oil interceptor block does not accept option(s): ${unknown.join(", ")}. Build options with plumbing.oilInterceptorBlock or oilInterceptorSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused: "Sand & oil interceptor block has no input payload (oi0..). Place it with plumbing.oilInterceptorBlock or supply oilInterceptorSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Sand & oil interceptor block payload (oi0..) is not valid JSON." };
  }
  const parsed = oilInterceptorInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Sand & oil interceptor block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark = typeof opts.mark === "string" && opts.mark.trim().length > 0 ? opts.mark.trim() : undefined;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

const GOVERNING_LABELS = {
  ipc_area: "IPC 1003.4.2.2 floor area",
  retention_time: "Hydraulic retention time (HRT)",
  stokes_surface: "API 421 Stokes surface area",
  elevator_oil_reservoir: "Hydraulic elevator oil reservoir",
} as const;

/**
 * Builds the live `plumbing.oil_interceptor` calculation sheet block:
 * - Design Basis inputs (inflow, IPC floor-area volume, Stokes rise velocity,
 *   surface area, horizontal velocity, retention time, oil storage, geometry)
 * - Compliance Checklist table (single-line headers, pipe-free cell strings)
 * - Sizing Summary & Warnings
 */
export function oilInterceptorSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const decoded = oilInterceptorInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runOilInterceptor>["detail"];
  try {
    detail = runOilInterceptor(decoded.input).detail;
  } catch (err) {
    if (err instanceof OilInterceptorInputError) return { refused: err.message };
    throw err;
  }

  const typed = (key: string, label: string, unit: string, value: number, basis: string, digits = 2): CalcSheetInput => ({
    key,
    label,
    unit,
    bind: { from: "typed", value },
    basis,
    maximumFractionDigits: digits,
  });

  const inputs: CalcSheetInput[] = [
    typed(
      "design_flow",
      "Peak design inflow",
      "gpm",
      detail.designFlowGpm,
      `${detail.serviceLabel}; ${detail.flowSource} flow (${fmt(detail.designFlowCfm, 3)} cfm)`,
      2,
    ),
    typed(
      "ipc_min_vol",
      "IPC static volume",
      "gal",
      detail.ipcMinVolumeGal,
      detail.drainedAreaSqft > 0
        ? `${fmt(detail.drainedAreaSqft, 0)} sq ft drained area; ${fmt(detail.ipcMinVolumeFt3, 1)} cu ft (IPC 1003.4.2.2)`
        : "No garage floor area entered",
      1,
    ),
    typed(
      "stokes_vt",
      "Stokes droplet rise velocity",
      "ft/min",
      detail.stokesRiseVelocityFpm,
      `API 421 at ${fmt(detail.waterTempF, 0)} F, SG ${fmt(detail.oilSg, 2)}, d=${fmt(detail.dropletDiameterMicrons, 0)} um`,
      4,
    ),
    typed(
      "req_area",
      "Required separation area",
      "ft2",
      detail.requiredSurfaceAreaFt2,
      detail.coalescingPlatePack
        ? `F=${fmt(detail.turbulenceFactor, 2)}, CPI ${fmt(detail.coalescingAreaFactor, 1)}x plate pack`
        : `F=${fmt(detail.turbulenceFactor, 2)}, gravity chamber`,
      2,
    ),
    typed(
      "prov_area",
      "Provided separation area",
      "ft2",
      detail.providedSurfaceAreaFt2,
      `Chamber ${fmt(detail.basinLengthFt, 2)} ft L x ${fmt(detail.basinWidthFt, 2)} ft W x ${fmt(detail.liquidDepthFt, 2)} ft D`,
      2,
    ),
    typed(
      "horiz_vel",
      "Horizontal flow velocity",
      "ft/min",
      detail.horizontalVelocityFpm,
      `Limit <= ${fmt(detail.maxHorizontalVelocityFpm, 3)} fpm (min of 15*vt and 3.0 fpm)`,
      3,
    ),
    typed(
      "hrt_actual",
      "Net retention time (HRT)",
      "min",
      detail.actualRetentionMin,
      `Min ${fmt(detail.minRetentionMin, 1)} min; net of ${fmt(detail.sedimentStoragePct, 0)}% sediment (${fmt(detail.effectiveLiquidVolumeGal, 1)} gal eff)`,
      2,
    ),
    typed(
      "req_vol",
      "Governing required volume",
      "gal",
      detail.requiredVolumeGal,
      `Governed by ${GOVERNING_LABELS[detail.governingVolumeBasis]}`,
      1,
    ),
    typed(
      "eval_vol",
      "Evaluated separator volume",
      "gal",
      detail.evaluatedVolumeGal,
      detail.volumeAutoSelected
        ? `Auto-selected standard unit (${fmt(detail.evaluatedVolumeFt3, 1)} cu ft)`
        : `Provided unit; recommended standard ${detail.recommendedStandardSizeGal} gal`,
      1,
    ),
    typed(
      "oil_cap",
      "Oil holding capacity",
      "gal",
      detail.providedOilStorageGal,
      `Required >= ${fmt(detail.requiredOilStorageGal, 1)} gal (${fmt(detail.minOilStoragePct, 0)}%${detail.elevatorOilReservoirGal > 0 ? `, elev ${fmt(detail.elevatorOilReservoirGal, 0)} gal` : ""})`,
      1,
    ),
  ];

  const complianceRows = detail.checkRows.map((row) => [
    row.label,
    row.provided,
    row.required,
    row.pass ? "PASS" : "FAIL",
    row.basis,
  ]);

  const summaryRows: readonly (readonly string[])[] = [
    ["Service Mode", detail.serviceLabel],
    ["Governing Volume Basis", GOVERNING_LABELS[detail.governingVolumeBasis]],
    ["Recommended Standard Size", `${detail.recommendedStandardSizeGal} gal`],
    ["Evaluated Separator Size", `${fmt(detail.evaluatedVolumeGal, 0)} gal (${fmt(detail.evaluatedVolumeFt3, 1)} cu ft)`],
    ["Liquid Depth / Water Seal / Vent", `${fmt(detail.liquidDepthIn, 1)} in depth, ${fmt(detail.waterSealIn, 1)} in seal, ${fmt(detail.ventDiameterIn, 2)} in vent`],
    ["Overall Compliance", detail.status],
  ];

  const sections = [
    {
      title: "IPC 1003.4 / API 421 Compliance Checks",
      headers: ["Check", "Provided", "Required", "Status", "Basis"],
      rows: complianceRows,
    },
    {
      title: "Separator Selection Summary",
      headers: ["Parameter", "Value"],
      rows: summaryRows,
    },
    ...(detail.warnings.length > 0
      ? [
          {
            title: "Findings",
            headers: ["No.", "Finding"],
            rows: detail.warnings.map((w, idx) => [String(idx + 1), w]),
          },
        ]
      : []),
  ];

  return {
    template: OIL_INTERCEPTOR_SHEET_ID,
    title: `Sand & Oil Interceptor Sizing${decoded.mark ? ` - ${decoded.mark}` : ""} (${detail.status})`,
    inputs,
    lookups: [],
    steps: [
      { key: "vol_margin", label: "Liquid volume margin (evaluated - required)", formula: "{eval_vol} - {req_vol}", unit: "gal" },
    ],
    checks: [],
    citations: [
      { section: "IPC 1003.4.2.1 & 1003.4.2.2", edition: "2021", note: "6 cu ft first 100 sq ft + 1 cu ft per add'l 100 sq ft; min 24 in liquid depth, 18 in water seal, 2 in vent." },
      { section: "API Publication 421", note: "Stokes' Law rise velocity v_t = g(rho_w - rho_o)d^2 / (18 mu), A_min = F*Q/v_t, v_h <= min(15*v_t, 3.0 fpm)." },
      { section: "ASPE PEDH Vol. 2 & ASME A17.1", note: "Retention time net of sediment storage allowance; oil holding >= 20% volume or hydraulic elevator reservoir." },
    ],
    sections,
    result: { key: "vol_margin", label: `Volume margin (${detail.status}) [gal]` },
  };
}

export const OIL_INTERCEPTOR_TEMPLATE: CalcSheetTemplateRow = {
  id: OIL_INTERCEPTOR_SHEET_ID,
  label: "Sand and oil interceptor sizing",
  discipline: "plumbing",
  build: (_model, request) => oilInterceptorSheetSpec(request),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};

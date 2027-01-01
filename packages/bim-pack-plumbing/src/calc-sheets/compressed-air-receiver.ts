// SPDX-License-Identifier: Apache-2.0
import {
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  COMPRESSED_AIR_INPUTS_NOTE,
  COMPRESSED_AIR_RECEIVER_SHEET_ID,
  COMPRESSED_AIR_SCOPE_NOTE,
  CompressedAirReceiverInputError,
  compressedAirReceiverInputSchema,
  runCompressedAirReceiver,
  type CompressedAirReceiverInput,
} from "../calc/plumbing/compressed-air-receiver";

export { COMPRESSED_AIR_RECEIVER_SHEET_ID };

const OPTION_PREFIX = "car";
const KNOWN_EXTRA_FIELDS = new Set(["mark", "useBuiltinFallback"]);

/** Clean sheet text: printable single-line glyphs and never a pipe character (`|`) in cell text. */
function cleanText(s: string): string {
  return s
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, ";")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/·/g, "x")
    .replace(/×/g, "x")
    .replace(/—/g, "-")
    .replace(/–/g, "-")
    .replace(/→/g, " to ")
    .replace(/°/g, " deg ")
    .replace(/§/g, "");
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/**
 * Encodes a validated `CompressedAirReceiverInput` into chunked flat calc-block
 * options (`car0`, `car1`, ..., each <= 400 chars per kernel limit) plus optional `mark`.
 */
export function compressedAirReceiverSheetOptions(
  input: CompressedAirReceiverInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = compressedAirReceiverInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  const mark = extra.mark ?? parsed.mark;
  if (mark !== undefined && mark.trim().length > 0) {
    out.mark = mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `CompressedAirReceiverInput`. */
export function compressedAirReceiverInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: CompressedAirReceiverInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((f) => !KNOWN_EXTRA_FIELDS.has(f) && !/^car\d+$/.test(f))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Compressed air receiver block does not accept option(s): ${unknown.join(", ")}. Build options with plumbing.compressedAirReceiverBlock or compressedAirReceiverSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused:
        "Compressed air receiver block has no input payload (car0..). Place it with plumbing.compressedAirReceiverBlock or supply compressedAirReceiverSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Compressed air receiver block payload (car0..) is not valid JSON." };
  }
  const parsed = compressedAirReceiverInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Compressed air receiver block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark =
    typeof opts.mark === "string" && opts.mark.trim().length > 0
      ? opts.mark.trim()
      : parsed.data.mark;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

/**
 * Builds the live `plumbing.compressed_air_receiver` calculation sheet block:
 * - Design Basis inputs (demand, dryer purge, compressor capacity, receiver volumes, header velocity/friction, BHP)
 * - Receiver, Compressor & Dryer Sizing Schedule
 * - Distribution Header Velocity & Harris Friction Summary
 */
export function compressedAirReceiverSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const decoded = compressedAirReceiverInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let r: ReturnType<typeof runCompressedAirReceiver>["detail"];
  try {
    r = runCompressedAirReceiver(decoded.input).detail;
  } catch (err) {
    if (err instanceof CompressedAirReceiverInputError) return { refused: err.message };
    throw err;
  }

  const mark = decoded.mark ?? r.mark ?? undefined;
  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    digits = 2,
  ): CalcSheetInput => ({
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits: digits,
  });

  const inputs: CalcSheetInput[] = [
    typed(
      "peak_scfm",
      "Design peak demand",
      "cfm",
      round(r.designPeakScfm, 2),
      `Base ${fmt(r.basePeakDemandScfm, 1)} SCFM x (1 + ${fmt(r.leakageAllowanceFraction, 2)} leak) x ${fmt(r.futureGrowthFactor, 2)} growth`,
      2,
    ),
    typed(
      "purge_scfm",
      "Dryer regeneration purge air",
      "cfm",
      round(r.dryerPurgeScfm, 2),
      `${r.dryerTypeLabel} (${fmt(r.dryerPurgeFraction * 100, 0)}% purge)`,
      2,
    ),
    typed(
      "comp_scfm",
      "Evaluated compressor capacity",
      "cfm",
      round(r.effectiveCompressorScfm, 2),
      `${r.compressorAutoSized ? "Auto-sized" : "Provided"}; net ${fmt(r.netCompressorScfm, 1)} SCFM; ${r.actualDutyCycleFraction !== null ? `duty ${fmt(r.actualDutyCycleFraction * 100, 1)}% (max ${fmt(r.maxDutyCycleFraction * 100, 0)}%)` : "peak-burst mode"}`,
      2,
    ),
    typed(
      "surge_gal",
      "Pump-down surge volume",
      "gal",
      round(r.surgeReceiverGal, 1),
      `t=${fmt(r.storageTimeMin, 1)} min, deficit ${fmt(r.surgeDeficitScfm, 1)} SCFM, P1=${fmt(r.receiverPressurePsig, 0)} to P2=${fmt(r.minSystemPressurePsig, 0)} psig, P0=${fmt(r.atmosphericPressurePsia, 1)} psia`,
      1,
    ),
    typed(
      "floor_gal",
      "Control cycling floor volume",
      "gal",
      round(r.controlFloorReceiverGal, 1),
      `${r.controlModeLabel} (${fmt(r.galPerScfmFactor, 1)} gal/SCFM x ${fmt(r.effectiveCompressorScfm, 1)} SCFM)`,
      1,
    ),
    typed(
      "req_gal",
      "Governing required receiver",
      "gal",
      round(r.requiredReceiverGal, 1),
      r.governingReceiverBasis === "surge_storage"
        ? "Pump-down surge storage governs"
        : "Compressor cycling floor governs",
      1,
    ),
    typed(
      "prov_gal",
      r.receiverAutoSelected ? "Selected ASME receiver" : "Provided ASME receiver",
      "gal",
      round(r.evaluatedReceiverGal, 1),
      r.recommendedReceiverGal !== null
        ? `Recommended standard ASME tank: ${r.recommendedReceiverGal} gal`
        : `Parallel ASME tanks recommended: ${r.parallelTanksRecommended}x 2100 gal`,
      1,
    ),
    typed(
      "hdr_vel",
      "Header flowing velocity",
      "ft/s",
      round(r.headerVelocityFps, 2),
      `Q_acfm=${fmt(r.headerAcfm, 2)} ACFM in ${fmt(r.distributionPipeIdIn, 3)} in ID at P2=${fmt(r.minSystemPressurePsig, 0)} psig, ${fmt(r.airTemperatureF, 0)} F (max ${fmt(r.maxVelocityFps, 0)} fps)`,
      2,
    ),
    typed(
      "hdr_loss",
      "Header Harris friction loss",
      "psi",
      round(r.headerFrictionPsi, 3),
      `L_eq=${fmt(r.equivalentLengthFt, 0)} ft, r_comp=${fmt(r.compressionRatio, 2)} (max ${fmt(r.maxFrictionLossPsi, 2)} psi)`,
      3,
    ),
    typed(
      "est_bhp",
      "Estimated compressor power",
      "hp",
      round(r.estimatedCompressorBhp, 2),
      `Specific delivery ${fmt(r.specificScfmPerBhp, 2)} SCFM/BHP at P1=${fmt(r.receiverPressurePsig, 0)} psig`,
      2,
    ),
  ];

  const plantRows: string[][] = [
    [
      "Compressor Duty Cycle",
      r.actualDutyCycleFraction !== null ? `${fmt(r.actualDutyCycleFraction * 100, 1)}%` : "Peak-burst only",
      `Max ${fmt(r.maxDutyCycleFraction * 100, 0)}% (${fmt(r.requiredCompressorScfm, 1)} SCFM req)`,
      `${fmt(r.effectiveCompressorScfm, 1)} SCFM / ${fmt(r.estimatedCompressorBhp, 1)} BHP`,
      r.checks.dutyCycleOk ? "PASS" : "FAIL",
    ],
    [
      "Air Dryer & Purge",
      r.dryerTypeLabel,
      r.dryerRatedScfm > 0 ? `Min rating ${fmt(r.dryerRatedScfm, 1)} SCFM` : "No dryer",
      `Purge ${fmt(r.dryerPurgeScfm, 1)} SCFM`,
      "INFO",
    ],
    [
      "ASME Air Receiver Tank",
      `${fmt(r.requiredReceiverGal, 1)} gal (${fmt(r.requiredReceiverCuft, 1)} ft3)`,
      `${fmt(r.evaluatedReceiverGal, 1)} gal ${r.receiverAutoSelected ? "selected" : "provided"}`,
      `Util ${fmt(r.receiverUtilization, 3)} (${r.recommendedReceiverGal !== null ? `Std ${r.recommendedReceiverGal} gal` : `${r.parallelTanksRecommended}x 2100 gal`})`,
      r.checks.receiverVolumeOk ? "PASS" : "FAIL",
    ],
  ];

  const headerRows: string[][] = [
    [
      "Distribution Header Velocity",
      `${fmt(r.headerVelocityFps, 2)} fps`,
      `Max ${fmt(r.maxVelocityFps, 1)} fps`,
      `${fmt(r.headerAcfm, 2)} ACFM in ${fmt(r.distributionPipeIdIn, 3)} in ID`,
      r.checks.headerVelocityOk ? "PASS" : "FAIL",
    ],
    [
      "Harris Header Friction Loss",
      `${fmt(r.headerFrictionPsi, 3)} psi`,
      `Max ${fmt(r.maxFrictionLossPsi, 2)} psi`,
      `L_eq ${fmt(r.equivalentLengthFt, 0)} ft; r_comp ${fmt(r.compressionRatio, 2)}`,
      r.checks.headerFrictionOk ? "PASS" : "FAIL",
    ],
    [
      "Governing Plant Status",
      cleanText(mark ?? "Compressed Air Plant"),
      r.failedChecks.length === 0 ? "All checks satisfied" : cleanText(`Failed: ${r.failedChecks.join(", ")}`),
      `P1=${fmt(r.receiverPressurePsig, 0)} / P2=${fmt(r.minSystemPressurePsig, 0)} psig`,
      r.status,
    ],
  ];

  const sections = [
    {
      title: "Compressor, Dryer & Receiver Sizing Schedule",
      headers: ["Component", "Computed", "Limit", "Selection", "Status"],
      rows: plantRows.map((row) => row.map(cleanText)),
    },
    {
      title: "Distribution Header Velocity & Friction Summary",
      headers: ["Check", "Computed", "Limit", "Basis", "Status"],
      rows: headerRows.map((row) => row.map(cleanText)),
    },
    ...(r.warnings.length > 0
      ? [
          {
            title: "Findings",
            headers: ["#", "Advisory"],
            rows: r.warnings.map((w, idx) => [String(idx + 1), cleanText(w)]),
          },
        ]
      : []),
  ];

  return {
    template: COMPRESSED_AIR_RECEIVER_SHEET_ID,
    title: cleanText(`ASPE / CAGI Compressed Air Receiver Sizing${mark ? ` - ${mark}` : ""} (${r.status})`),
    inputs,
    lookups: [],
    steps: [
      { key: "req_cuft", label: "Required receiver volume (ft3) = req_gal / 7.48052", formula: "{req_gal} / 7.48052", unit: "ft3" },
      { key: "recv_util", label: "Receiver utilization = req_gal / prov_gal", formula: "{req_gal} / {prov_gal}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "ASPE Plumbing Engineering Design Handbook", edition: "Vol. 3, Ch. 4", note: cleanText("Compressed air receiver sizing, demand factors, dryer purge allowance, and header velocity (20-30 fps)") },
      { section: "CAGI Compressed Air & Gas Handbook", edition: "6th ed.", note: cleanText("Pump-down storage V = t(Q-C)P0/(P1-P2), control cycling floor, and specific power scaling") },
      { section: "Harris Compressed Air Formula", edition: "ASPE Vol. 3", note: cleanText("Header friction loss dP = 0.1025 L_eq (Q_scfm/60)^2 / (r_comp d^5.31)") },
      { section: "Basis", note: cleanText(COMPRESSED_AIR_INPUTS_NOTE) },
      { section: "Not checked here", note: cleanText(COMPRESSED_AIR_SCOPE_NOTE) },
    ],
    sections,
    result: {
      key: "recv_util",
      label: cleanText(
        `Status: ${r.status} (Req ${fmt(r.requiredReceiverGal, 0)} gal, Rec ${r.recommendedReceiverGal !== null ? `${r.recommendedReceiverGal} gal` : `${r.parallelTanksRecommended}x2100 gal`}, V=${fmt(r.headerVelocityFps, 1)} fps, dP=${fmt(r.headerFrictionPsi, 2)} psi)`,
      ),
    },
  };
}

export const COMPRESSED_AIR_RECEIVER_TEMPLATE: CalcSheetTemplateRow = {
  id: COMPRESSED_AIR_RECEIVER_SHEET_ID,
  label: "Compressed air receiver & header sizing (ASPE / CAGI)",
  discipline: "plumbing",
  build: (_model, request) => compressedAirReceiverSheetSpec(request),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};

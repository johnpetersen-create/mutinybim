// SPDX-License-Identifier: Apache-2.0
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetCitation,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { ASHRAE621_VRP_CALC_ID } from "./ashrae621-vrp-id";
import {
  Ashrae621VrpRefusalError,
  ashrae621VrpInputSchema,
  runAshrae621Vrp,
  type Ashrae621VrpInput,
} from "./ashrae621-vrp";

/**
 * `mech.ashrae621_vrp` as a live calculation sheet block (`CALC_SHEET_POINT`).
 *
 * Uses the exact same schema (`ashrae621VrpInputSchema`) and pure solver
 * (`runAshrae621Vrp`) as `CALC_POINT` so script and sheet outputs cannot
 * diverge. Flat block options carry system fields plus `zones_json` (or
 * chunked `zones_json_0`, `zones_json_1`, ... via kernel `optionPieces`).
 */

export const ASHRAE621_VRP_SHEET_ID = ASHRAE621_VRP_CALC_ID;

const PLAIN_KEYS = [
  "system_type",
  "system_label",
  "ev_method",
  "system_population",
  "occupant_diversity_d",
  "system_primary_airflow_vps_cfm",
  "design_oa_intake_cfm",
] as const;

const KNOWN_OPTIONS = new Set<string>([...PLAIN_KEYS, "zones_json", "mark", "useBuiltinFallback"]);

/** Strip pipe characters and newlines so block table rows never split a cell. */
function cleanCell(text: string): string {
  return text.replace(/\|/g, "/").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

function fmt(value: number | null, places: number): string {
  if (value === null) return "-";
  return round(value, places).toLocaleString("en-US", {
    minimumFractionDigits: places === 0 ? 0 : Math.min(places, 2),
    maximumFractionDigits: places,
  });
}

function fmtRatio(value: number | null, places = 3): string {
  if (value === null) return "-";
  return round(value, places).toFixed(places);
}

/** Build flat `CalcBlockSpec` options for `mech.ashrae621_vrp`, chunking `zones_json` if longer than `CALC_OPTION_LENGTH`. */
export function ashrae621VrpSheetOptions(inputs: Ashrae621VrpInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    system_type: inputs.system_type,
    ...(inputs.system_label !== undefined ? { system_label: inputs.system_label } : {}),
    ...(inputs.ev_method !== undefined ? { ev_method: inputs.ev_method } : {}),
    ...(inputs.system_population !== undefined ? { system_population: inputs.system_population } : {}),
    ...(inputs.occupant_diversity_d !== undefined ? { occupant_diversity_d: inputs.occupant_diversity_d } : {}),
    ...(inputs.system_primary_airflow_vps_cfm !== undefined
      ? { system_primary_airflow_vps_cfm: inputs.system_primary_airflow_vps_cfm }
      : {}),
    ...(inputs.design_oa_intake_cfm !== undefined ? { design_oa_intake_cfm: inputs.design_oa_intake_cfm } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.zones);
  if (encoded.length <= CALC_OPTION_LENGTH) out.zones_json = encoded;
  else Object.assign(out, optionPieces("zones_json_", encoded));
  return out;
}

/** Parse flat sheet block options into `mech.ashrae621_vrp` calc inputs. Unknown keys are refused. */
export function ashrae621VrpInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k) && !/^zones_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The ASHRAE 62.1 VRP block doesn't take ${unknown.join(", ")}: give ${PLAIN_KEYS.join(", ")} and zones_json (or zones_json_0, ...).`,
    };
  }
  const pieces = readOptionPieces(opts, "zones_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.zones_json !== undefined) {
    return { refused: "Provide either zones_json or its numbered zones_json_0... pieces, not both." };
  }
  const rawZones = pieces ?? (typeof opts.zones_json === "string" ? opts.zones_json : null);
  if (rawZones === null) {
    return { refused: "The ASHRAE 62.1 VRP block requires zones_json (or zones_json_0, ...)." };
  }
  let zones: unknown;
  try {
    zones = JSON.parse(rawZones);
  } catch {
    return { refused: "The ASHRAE 62.1 VRP block's zones_json is not valid JSON." };
  }
  const inputs: Record<string, unknown> = { zones };
  for (const key of PLAIN_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function ashrae621VrpSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = ashrae621VrpInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = ashrae621VrpInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The ASHRAE 62.1 VRP block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }
  const input = parsed.data;
  let result: ReturnType<typeof runAshrae621Vrp>;
  try {
    result = runAshrae621Vrp(input);
  } catch (error) {
    if (error instanceof Ashrae621VrpRefusalError) return { refused: error.message };
    throw error;
  }

  const d = result.detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ? ` - ${mark}` : d.systemLabel ? ` - ${d.systemLabel}` : "";

  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    maximumFractionDigits = 3,
  ): CalcSheetInput => ({
    key,
    label: cleanCell(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanCell(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("sum_vbz", "Breathing zone OA (sum Vbz)", "cfm", d.sumVbzCfm, "ASHRAE 62.1-2022 Eq. 6-1 across served zones", 2),
    typed("sum_voz", "Zone outdoor airflow (sum Voz)", "cfm", d.sumVozCfm, "ASHRAE 62.1-2022 Eq. 6-2 (Vbz / Ez)", 2),
    ...(d.systemType === "multi_zone_recirculating"
      ? [
          typed("d_div", "Occupant diversity (D)", "1", d.occupantDiversityD, d.metrics.occupantDiversityD.basis, 4),
          typed("vou", "Uncorrected OA intake (Vou)", "cfm", d.vouCfm, d.metrics.vouCfm.basis, 2),
        ]
      : []),
    ...(d.vpsCfm !== null ? [typed("vps", "System primary airflow (Vps)", "cfm", d.vpsCfm, d.metrics.vpsCfm.basis, 2)] : []),
    ...(d.xs !== null && d.systemType === "multi_zone_recirculating"
      ? [typed("xs", "Average OA fraction (Xs)", "1", d.xs, d.metrics.xs.basis, 4)]
      : []),
    typed("ev", "System ventilation efficiency (Ev)", "1", d.ev, d.metrics.ev.basis, 4),
    ...(d.designOaIntakeCfm !== null
      ? [typed("design_oa", "Design OA intake", "cfm", d.designOaIntakeCfm, "Scheduled / design intake airflow", 2)]
      : []),
  ];

  const steps: CalcSheetStep[] = [];
  if (d.systemType === "multi_zone_recirculating") {
    steps.push({
      key: "vot_cfm",
      label: "Required OA intake Vot = Vou / Ev",
      formula: "{vou} / {ev}",
      unit: "cfm",
    });
  } else {
    steps.push({
      key: "vot_cfm",
      label: d.systemType === "single_zone" ? "Required OA intake Vot = Voz" : "Required OA intake Vot = sum(Voz)",
      formula: "{sum_voz}",
      unit: "cfm",
    });
  }
  if (d.vpsCfm !== null && d.vpsCfm > 0) {
    steps.push({
      key: "oa_pct",
      label: "System outdoor air percentage (%OA)",
      formula: "({vot_cfm} / {vps}) * 100",
      unit: "%",
    });
  }
  if (d.designOaIntakeCfm !== null) {
    steps.push({
      key: "margin_cfm",
      label: `Intake margin (${d.status})`,
      formula: "{design_oa} - {vot_cfm}",
      unit: "cfm",
    });
  }

  const systemSummaryRows: string[][] = [
    [
      cleanCell(d.systemLabel),
      cleanCell(d.systemType === "multi_zone_recirculating" ? (d.evMethod === "simplified" ? "Simplified" : d.evMethod === "simplified_table_6_5" ? "Legacy Ev" : "Multi-Zone (App A)") : d.systemType === "dedicated_100_oa" ? "100% OA" : "Single-Zone"),
      fmt(d.vouCfm, 1),
      fmt(d.vpsCfm, 1),
      fmtRatio(d.xs, 3),
      cleanCell(d.criticalZoneId ?? "-"),
      fmtRatio(d.ev, 3),
      fmt(d.votCfm, 1),
      d.oaPercent !== null ? `${fmt(d.oaPercent, 1)}%` : "-",
      d.status,
    ],
  ];

  const zoneScheduleRows: string[][] = d.zones.map((z) => [
    cleanCell(z.isCritical ? `${z.zoneId}*` : z.zoneId),
    cleanCell(z.categoryLabel.length > 22 ? `${z.categoryLabel.slice(0, 19)}...` : z.categoryLabel),
    fmt(z.areaFt2, 0),
    fmt(z.occupants, z.occupants % 1 === 0 ? 0 : 1),
    `${round(z.rpCfmPerPerson, 1)}/${round(z.raCfmPerSqft, 2)}`,
    fmt(z.vbzCfm, 1),
    fmtRatio(z.ez, 2),
    fmt(z.vozCfm, 1),
    fmt(z.primaryAirflowVpzCfm, 0),
    fmtRatio(z.zpz, 3),
    fmtRatio(z.evz, 3),
  ]);

  const citations: CalcSheetCitation[] = [
    { section: "ASHRAE 62.1 Table 6-1, Eq. 6-1, Table 6-4, Eq. 6-2", edition: "2022", note: "Breathing zone and zone outdoor airflow (Vbz, Ez, Voz)" },
    {
      section:
        d.systemType === "single_zone"
          ? "ASHRAE 62.1 Sec. 6.2.3, Eq. 6-3"
          : d.systemType === "dedicated_100_oa"
            ? "ASHRAE 62.1 Sec. 6.2.4, Eq. 6-4"
            : d.evMethod === "simplified"
              ? "ASHRAE 62.1 Sec. 6.2.5.3 (Vpz >= 1.5 Voz)"
              : d.evMethod === "simplified_table_6_5"
                ? "Legacy ASHRAE 62.1 Table 6.2.5.2"
                : "ASHRAE 62.1 Sec. 6.2.5 & Normative Appendix A",
      edition: d.evMethod === "simplified_table_6_5" ? "2016" : "2022",
      note: cleanCell(d.metrics.status.basis),
    },
  ];

  const customSources = new Set<string>();
  for (const z of input.zones) {
    if (z.custom_rates?.source) customSources.add(cleanCell(z.custom_rates.source));
  }
  for (const src of customSources) {
    citations.push({ section: "Custom rate source", note: src });
  }
  for (const issue of result.issues) {
    citations.push({
      section: issue.severity === "warning" ? "Warning" : "Note",
      note: cleanCell(issue.message),
    });
  }

  return {
    template: ASHRAE621_VRP_SHEET_ID,
    title: cleanCell(`ASHRAE 62.1-2022 VRP Ventilation Calculation${titleSuffix}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations,
    sections: [
      {
        title: "System Summary",
        headers: ["System", "Mode", "Vou (cfm)", "Vps (cfm)", "Xs", "Crit Zone", "Ev", "Vot (cfm)", "%OA", "Status"],
        rows: systemSummaryRows,
      },
      {
        title: "Zone Ventilation Schedule (* = Critical Zone)",
        headers: ["Zone", "Category", "Az (ft2)", "Pz", "Rp/Ra", "Vbz", "Ez", "Voz", "Vpz", "Zpz", "Evz"],
        rows: zoneScheduleRows,
      },
    ],
    result: { key: "vot_cfm", label: "Required outdoor air intake Vot (cfm)" },
  };
}

export const ASHRAE621_VRP_SHEET: CalcSheetTemplateRow = {
  id: ASHRAE621_VRP_SHEET_ID,
  label: "ASHRAE 62.1-2022 VRP ventilation calculation",
  discipline: "mechanical",
  build: (_model, request) => ashrae621VrpSheetSpec(request),
  additionalReads: () => () => false,
};

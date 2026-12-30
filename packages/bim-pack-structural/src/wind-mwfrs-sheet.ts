import { readOptionRecords, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import { ASCE7_22_WIND_EQ as EQ, WIND_MWFRS_CALC_ID, WIND_MWFRS_INPUTS_NOTE, WIND_MWFRS_SCOPE_NOTE, runWindMwfrsDirectional, windMwfrsInputSchema } from "./wind-mwfrs";

/**
 * `struct.asce7_wind_mwfrs_directional` as a live calculation block on a sheet
 * (#2318). Its options carry the flat sourced scalar coefficients (`v_mph` and
 * `v_mph_source`, `kd` and `kd_source`, ...) plus `surfaces` as a JSON string
 * matching the calc's `surfaces` array. Unknown options and missing sources are
 * refused, never silently dropped or defaulted.
 */

export const WIND_MWFRS_SHEET_ID = WIND_MWFRS_CALC_ID;

export const WIND_MWFRS_SOURCED_KEYS = ["v_mph", "kd", "kzt", "ke", "kh", "g", "gcpi"] as const;
const KNOWN = new Set<string>([...WIND_MWFRS_SOURCED_KEYS, ...WIND_MWFRS_SOURCED_KEYS.map((k) => `${k}_source`), "surfaces", "mark", "useBuiltinFallback"]);
const fmt = (v: number, places = 2) => roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/±/g, "+/-").replace(/§/g, "");

export function windMwfrsInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((key) => !KNOWN.has(key) && !key.startsWith("surface_"));
  if (unknown.length > 0) {
    unknown.sort();
    return {
      refused: `The wind MWFRS directional block doesn't take ${unknown.join(", ")}: give ${WIND_MWFRS_SOURCED_KEYS.join(", ")} each with a <key>_source, plus surfaces (JSON array) or surface_1..surface_30 (one JSON object each)`,
    };
  }
  const list = readOptionRecords(opts, "surfaces", "surface_", 30);
  if ("refused" in list) return list;
  const inputs: Record<string, unknown> = { surfaces: list.records };
  for (const key of WIND_MWFRS_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  return { inputs };
}

export function windMwfrsSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = windMwfrsInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = windMwfrsInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The wind MWFRS directional block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runWindMwfrsDirectional>["detail"];
  try {
    r = runWindMwfrsDirectional(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = request.options?.mark;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 20): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });
  const given = (key: string, label: string, unit: string, { value, source }: Sourced) =>
    typed(key, label, unit, value, roundTo(value, 3) === value ? source : `Given ${value} (${source})`);

  const inputs: CalcSheetInput[] = [
    given("v_mph", "Basic wind speed V", "mph", i.v_mph),
    given("kd", "Directionality factor Kd", "1", i.kd),
    given("kzt", "Topographic factor Kzt", "1", i.kzt),
    i.ke
      ? given("ke", "Ground elevation factor Ke", "1", i.ke)
      : typed("ke", "Ground elevation factor Ke", "1", 1.0, "Not checked: Ke omitted; conservative 1.0 per ASCE 7-22 26.9"),
    given("kh", "Exposure coeff. Kh (at roof h)", "1", i.kh),
    given("g", "Gust-effect factor G", "1", i.g),
    given("gcpi", "Internal pressure coeff. GCpi (magnitude)", "1", i.gcpi),
  ];

  const surfaceRows = r.surfaces.map((s) => {
    const zPart = s.zFt !== null ? ` (z=${s.zFt} ft)` : "";
    return [
      text(`${s.name}${zPart}`),
      `${s.pressureBasis} (K=${s.kzUsed})`,
      fmt(s.qPsf, 2),
      String(s.cp),
      fmt(s.pPosGcpiPsf, 2),
      fmt(s.pNegGcpiPsf, 2),
      `${fmt(s.pGoverningPsf, 2)} (${s.governingCase})`,
    ];
  });

  return {
    template: WIND_MWFRS_SHEET_ID,
    title: text(`Wind MWFRS directional pressures${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "qh", label: `Velocity pressure qh (Eq. ${EQ.velocityPressure})`, formula: "0.00256 * {kh} * {kzt} * {ke} * {v_mph} * {v_mph}", unit: "psf" },
      { key: "internal_p", label: "Internal pressure Kd x qh x GCpi", formula: "{kd} * {qh} * {gcpi}", unit: "psf" },
    ],
    checks: [],
    citations: [
      { section: `ASCE/SEI 7 26.10.2, Eq. ${EQ.velocityPressure}`, edition: "7-22", note: "Velocity pressure qz = 0.00256 Kz Kzt Ke V^2 (psf)" },
      { section: `ASCE/SEI 7 27.3.1, Eq. ${EQ.designPressure}`, edition: "7-22", note: "MWFRS directional design pressure p = Kd [q G Cp - qh (+/-GCpi)]" },
      ...i.surfaces.map((surface) => ({
        section: text(surface.name),
        note: text(`Cp: ${surface.cp.source}${surface.kz ? `, Kz: ${surface.kz.source}` : ""}`),
      })),
      { section: "Envelope", note: text(`Max inward +${fmt(r.maxPositivePsf, 2)} psf; max suction ${fmt(r.maxSuctionPsf, 2)} psf; governing ${fmt(r.governingPressurePsf, 2)} psf on ${r.governingSurface} (${r.governingCase})`) },
      { section: "Basis", note: text(WIND_MWFRS_INPUTS_NOTE) },
      { section: "Not checked here", note: text(WIND_MWFRS_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Surface design wind pressures (psf)",
        headers: ["Surface", "q basis", "q (psf)", "Cp", "p (+GCpi)", "p (-GCpi)", "Governing"],
        rows: surfaceRows,
      },
    ],
    result: { key: "qh", label: "Velocity pressure qh (psf)" },
  };
}

export const WIND_MWFRS_SHEET: CalcSheetTemplateRow = {
  id: WIND_MWFRS_SHEET_ID,
  label: "Wind MWFRS directional pressures (ASCE 7-22 Ch. 27)",
  discipline: "structure",
  build: (_model, request) => windMwfrsSheetSpec(request),
  additionalReads: () => () => false,
};

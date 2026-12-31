import { readOptionRecords, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import { SHEAR_WALL_INPUTS_NOTE, SHEAR_WALL_SCOPE_NOTE, SHEAR_WALL_UNIT_SHEAR_CALC_ID, runShearWallUnitShear, shearWallUnitShearInputSchema } from "./shear-wall-unit-shear";

/**
 * `struct.shear_wall_unit_shear` as a live calculation block on a sheet (#2318).
 * Flat options carry `story_shear_kip`, optional sourced `dead_load_factor`,
 * `unit_shear_cap_plf`, `hold_down_cap_kip` (each with `<key>_source`),
 * optional `load_basis` and `mark`, plus `segments` as a JSON array string.
 */

export const SHEAR_WALL_UNIT_SHEAR_SHEET_ID = SHEAR_WALL_UNIT_SHEAR_CALC_ID;

export const SHEAR_WALL_SOURCED_KEYS = ["dead_load_factor", "unit_shear_cap_plf", "hold_down_cap_kip"] as const;
const KNOWN = new Set<string>([
  "story_shear_kip",
  ...SHEAR_WALL_SOURCED_KEYS,
  ...SHEAR_WALL_SOURCED_KEYS.map((k) => `${k}_source`),
  "segments",
  "load_basis",
  "dead_load_justification",
  "mark",
  "useBuiltinFallback",
]);
const fmt = (v: number, places = 2) => roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/γ/g, "gamma_").replace(/§/g, "");

export function shearWallUnitShearInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((key) => !KNOWN.has(key) && !key.startsWith("segment_"));
  if (unknown.length > 0) {
    unknown.sort();
    return {
      refused: `The shear wall unit shear block doesn't take ${unknown.join(", ")}: give story_shear_kip, segments (JSON array) or segment_1..segment_30 (one JSON object each), and optional ${SHEAR_WALL_SOURCED_KEYS.join(", ")} each with <key>_source`,
    };
  }
  const list = readOptionRecords(opts, "segments", "segment_", 30);
  if ("refused" in list) return list;
  const inputs: Record<string, unknown> = { segments: list.records };
  if (opts.story_shear_kip !== undefined) inputs.story_shear_kip = opts.story_shear_kip;
  if (opts.load_basis !== undefined) inputs.load_basis = opts.load_basis;
  if (opts.dead_load_justification !== undefined) inputs.dead_load_justification = opts.dead_load_justification;
  for (const key of SHEAR_WALL_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  return { inputs };
}

export function shearWallUnitShearSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = shearWallUnitShearInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = shearWallUnitShearInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The shear wall unit shear block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runShearWallUnitShear>["detail"];
  try {
    r = runShearWallUnitShear(i).detail;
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
    typed("story_shear", "Wall-line lateral shear V", "kip", i.story_shear_kip, "Typed on the block"),
    typed("total_length", "Total shear wall length Sum(L)", "ft", r.totalLengthFt, `Sum of ${r.segments.length} segment(s)`),
    ...(i.dead_load_factor ? [given("dead_factor", "Dead load factor gamma_D", "1", i.dead_load_factor)] : []),
    ...(i.unit_shear_cap_plf ? [given("v_cap", "Unit shear capacity v_cap", "plf", i.unit_shear_cap_plf)] : []),
    ...(i.hold_down_cap_kip ? [given("hd_cap", "Hold-down capacity T_hd_cap", "kip", i.hold_down_cap_kip)] : []),
  ];

  const segRows = r.segments.map((s) => [
    text(s.id),
    fmt(s.lengthFt, 2),
    fmt(s.heightFt, 2),
    fmt(s.aspectRatio, 4),
    fmt(s.shearKip, 2),
    fmt(s.overturningMomentKipFt, 2),
    s.resistingMomentKipFt !== null ? fmt(s.resistingMomentKipFt, 2) : "not checked",
    fmt(s.holdDownTensionKip, 2),
    s.shearUtilization !== null ? fmt(s.shearUtilization, 3) : "not checked",
    s.holdDownUtilization !== null ? fmt(s.holdDownUtilization, 3) : "not checked",
  ]);

  return {
    template: SHEAR_WALL_UNIT_SHEAR_SHEET_ID,
    title: text(`Shear wall unit shear and hold-down tension${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "unit_shear", label: "Wall-line unit shear v = V x 1000 / Sum(L)", formula: "{story_shear} * 1000 / {total_length}", unit: "plf" },
    ],
    checks: [],
    citations: [
      ...(r.deadLoadReview ? [{ section: "Stability", note: text(r.deadLoadReview) }] : []),
      { section: "Segmented shear wall statics", note: "M_ot = V_i h_i. M_u = w_U L_i^2 / 2000. M_r = gamma_D w_D L_i^2 / 2000. T_hd = max(0, (M_ot + M_u - M_r) / a)." },
      ...(i.segments.some(seg => !seg.uplift_plf || !seg.hold_down_arm_ft) ? [{ section: "VERIFY TENSION", note: "Omitted uplift or an assumed full-length arm can understate hold-down demand." }] : []),
      ...i.segments.flatMap((segment) => [
        ...(segment.uplift_plf ? [{ section: text(segment.id), note: text(`Uplift ${segment.uplift_plf.value} plf from ${segment.uplift_plf.source}`) }] : []),
        ...(segment.hold_down_arm_ft ? [{ section: text(segment.id), note: text(`Arm ${segment.hold_down_arm_ft.value} ft from ${segment.hold_down_arm_ft.source}`) }] : []),
        ...(segment.unit_shear_cap_plf ? [{ section: text(segment.id), note: text(`Shear capacity ${segment.unit_shear_cap_plf.value} plf from ${segment.unit_shear_cap_plf.source}`) }] : []),
        ...(segment.hold_down_cap_kip ? [{ section: text(segment.id), note: text(`Hold-down capacity ${segment.hold_down_cap_kip.value} kip from ${segment.hold_down_cap_kip.source}`) }] : []),
      ]),
      { section: "Governing hold-down", note: text(`${r.governingSegment}: T_hd = ${fmt(r.maxHoldDownTensionKip, 2)} kip`) },
      ...(i.load_basis ? [{ section: "Load basis", note: `${i.load_basis} (no load-factor conversion applied)` }] : []),
      { section: "Basis", note: text(SHEAR_WALL_INPUTS_NOTE) },
      { section: "Not checked here", note: text(SHEAR_WALL_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Shear wall segment summary",
        headers: ["Segment", "L (ft)", "h (ft)", "h/L", "V (kip)", "M_ot (kip-ft)", "M_r (kip-ft)", "T_hd (kip)", "Shear D/C", "HD D/C"],
        rows: segRows,
      },
      {
        title: "Hold-down loads and toe-to-anchor arm",
        headers: ["Segment", "Dead (plf)", "Uplift (plf)", "M_u (kip-ft)", "Arm a (ft)"],
        rows: r.segments.map((s, j) => {
          const seg = i.segments[j];
          return [text(s.id), seg?.dead_load_plf === undefined ? "no credit" : fmt(seg.dead_load_plf),
            seg?.uplift_plf ? fmt(seg.uplift_plf.value) : "omitted",
            s.upliftMomentKipFt === null ? "omitted" : fmt(s.upliftMomentKipFt, 3),
            seg?.hold_down_arm_ft ? fmt(s.holdDownArmFt, 3) : `${fmt(s.lengthFt)} assumed`];
        }),
      },
    ],
    result: { key: "unit_shear", label: "Wall-line unit shear v (plf)" },
  };
}

export const SHEAR_WALL_UNIT_SHEAR_SHEET: CalcSheetTemplateRow = {
  id: SHEAR_WALL_UNIT_SHEAR_SHEET_ID,
  label: "Shear wall unit shear and hold-down tension",
  discipline: "structure",
  build: (_model, request) => shearWallUnitShearSheetSpec(request),
  additionalReads: () => () => false,
};

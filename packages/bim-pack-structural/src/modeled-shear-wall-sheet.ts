// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetStep, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  MODELED_SHEAR_WALL_CALC_ID,
  MODELED_SHEAR_WALL_INPUTS_NOTE,
  modeledShearWallInputSchema,
  runModeledShearWall,
  type ModeledShearWallInput,
} from "./modeled-shear-wall";

/**
 * `struct.shear_wall_from_model` as a live calculation block on a drawing sheet
 * (#2318). Reads modeled walls and their hosted openings live from the model
 * (selected by `wall_ids` or by `level` + `axis` + `axis_coord_ft`), runs the
 * exact same Zod schema and `runModeledShearWall` solver as `CALC_POINT`, and
 * prints modeled walls, derived solid piers, subtracted openings, unit shear,
 * overturning moments, dead-load counter-moments, hold-down tensions, and
 * utilization (or "Not checked" when capacity is omitted).
 */

export const MODELED_SHEAR_WALL_SHEET_ID = MODELED_SHEAR_WALL_CALC_ID;

export const MODELED_SHEAR_WALL_SOURCED_KEYS = [
  "line_shear_kip",
  "dead_load_plf",
  "dead_load_factor",
  "uplift_plf",
  "unit_shear_capacity_plf",
  "aspect_ratio_limit",
] as const;

export const MODELED_SHEAR_WALL_PLAIN_KEYS = [
  "level",
  "phase_id",
  "axis",
  "axis_coord_ft",
  "axis_tolerance_ft",
  "hold_down_offset_in",
  "load_basis",
  "dead_load_justification",
] as const;

const KNOWN = new Set<string>([
  ...MODELED_SHEAR_WALL_SOURCED_KEYS,
  ...MODELED_SHEAR_WALL_SOURCED_KEYS.map((k) => `${k}_source`),
  ...MODELED_SHEAR_WALL_PLAIN_KEYS,
  "wall_ids",
  "wall_ids_json",
  "walls_json",
  "mark",
  "useBuiltinFallback",
]);

const fmt = (v: number, places: number) => roundTo(v, places).toLocaleString("en-US", { maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "");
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

/** Build flat `CalcBlockSpec` options for `struct.shear_wall_from_model`, chunking long JSON lists when needed. */
export function modeledShearWallSheetOptions(inputs: ModeledShearWallInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    line_shear_kip: inputs.line_shear_kip.value,
    line_shear_kip_source: inputs.line_shear_kip.source,
    ...(inputs.dead_load_plf ? { dead_load_plf: inputs.dead_load_plf.value, dead_load_plf_source: inputs.dead_load_plf.source } : {}),
    ...(inputs.uplift_plf ? { uplift_plf: inputs.uplift_plf.value, uplift_plf_source: inputs.uplift_plf.source } : {}),
    ...(inputs.load_basis !== undefined ? { load_basis: inputs.load_basis } : {}),
    ...(inputs.dead_load_justification !== undefined ? { dead_load_justification: inputs.dead_load_justification } : {}),
    ...(inputs.dead_load_factor ? { dead_load_factor: inputs.dead_load_factor.value, dead_load_factor_source: inputs.dead_load_factor.source } : {}),
    ...(inputs.unit_shear_capacity_plf ? { unit_shear_capacity_plf: inputs.unit_shear_capacity_plf.value, unit_shear_capacity_plf_source: inputs.unit_shear_capacity_plf.source } : {}),
    ...(inputs.aspect_ratio_limit ? { aspect_ratio_limit: inputs.aspect_ratio_limit.value, aspect_ratio_limit_source: inputs.aspect_ratio_limit.source } : {}),
    ...(inputs.phase_id !== undefined ? { phase_id: inputs.phase_id } : {}),
    ...(inputs.level !== undefined ? { level: inputs.level } : {}),
    ...(inputs.axis !== undefined ? { axis: inputs.axis } : {}),
    ...(inputs.axis_coord_ft !== undefined ? { axis_coord_ft: inputs.axis_coord_ft } : {}),
    ...(inputs.axis_tolerance_ft !== undefined ? { axis_tolerance_ft: inputs.axis_tolerance_ft } : {}),
    ...(inputs.hold_down_offset_in !== undefined ? { hold_down_offset_in: inputs.hold_down_offset_in } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  if (inputs.wall_ids) {
    const csv = inputs.wall_ids.join(",");
    if (csv.length <= CALC_OPTION_LENGTH && !inputs.wall_ids.some((id) => id.includes(","))) {
      out.wall_ids = csv;
    } else {
      const encoded = JSON.stringify(inputs.wall_ids);
      if (encoded.length <= CALC_OPTION_LENGTH) out.wall_ids_json = encoded;
      else Object.assign(out, optionPieces("wall_ids_json_", encoded));
    }
  }
  if (inputs.walls) {
    const encoded = JSON.stringify(inputs.walls);
    if (encoded.length <= CALC_OPTION_LENGTH) out.walls_json = encoded;
    else Object.assign(out, optionPieces("walls_json_", encoded));
  }
  return out;
}

export function modeledShearWallInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k) && !/^wall_ids_json_\d+$/.test(k) && !/^walls_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The modeled shear wall block doesn't take ${unknown.join(", ")}: give wall_ids (or level, axis, axis_coord_ft), sourced options (${MODELED_SHEAR_WALL_SOURCED_KEYS.join(", ")} each with <key>_source), and optional hold_down_offset_in.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of MODELED_SHEAR_WALL_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  for (const key of MODELED_SHEAR_WALL_PLAIN_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }

  // wall_ids from CSV string or JSON/chunked JSON
  const wallIdPieces = readOptionPieces(opts, "wall_ids_json_");
  if (wallIdPieces !== null && typeof wallIdPieces === "object" && "refused" in wallIdPieces) return wallIdPieces;
  const wallIdSources = [opts.wall_ids !== undefined, opts.wall_ids_json !== undefined, wallIdPieces !== null].filter(Boolean).length;
  if (wallIdSources > 1) return { refused: "Provide only one of wall_ids, wall_ids_json, or chunked wall_ids_json_* options." };
  if (typeof opts.wall_ids === "string") {
    const list = opts.wall_ids.split(",").map((s) => s.trim()).filter(Boolean);
    inputs.wall_ids = list;
  } else if (opts.wall_ids !== undefined) {
    return { refused: "Option wall_ids must be a comma-separated string of wall IDs." };
  } else {
    const rawWallIds = wallIdPieces ?? (typeof opts.wall_ids_json === "string" ? opts.wall_ids_json : null);
    if (rawWallIds !== null) {
      try {
        inputs.wall_ids = JSON.parse(rawWallIds);
      } catch {
        return { refused: "Option wall_ids_json is not valid JSON." };
      }
    }
  }

  // Optional explicit walls_json for standalone sheets
  const wallsPieces = readOptionPieces(opts, "walls_json_");
  if (wallsPieces !== null && typeof wallsPieces === "object" && "refused" in wallsPieces) return wallsPieces;
  if (wallsPieces !== null && opts.walls_json !== undefined) return { refused: "Provide either walls_json or its numbered pieces, not both." };
  const rawWalls = wallsPieces ?? (typeof opts.walls_json === "string" ? opts.walls_json : null);
  if (rawWalls !== null) {
    try {
      inputs.walls = JSON.parse(rawWalls);
    } catch {
      return { refused: "Option walls_json is not valid JSON." };
    }
  }

  return { inputs };
}

export function modeledShearWallSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = modeledShearWallInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = modeledShearWallInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The modeled shear wall block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let out: ReturnType<typeof runModeledShearWall>;
  try {
    out = runModeledShearWall(i, model);
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    return { refused: error instanceof Error ? error.message : String(error) };
  }

  const r = out.detail;
  const t = r.totals;
  const mark = request.options?.mark;

  const selectionBasis =
    r.selection.mode === "wall_ids"
      ? `Read from model wall(s): ${r.selection.wallIds.join(", ")}`
      : r.selection.mode === "level_axis"
        ? `Read from model: level ${r.selection.levelName}, ${r.selection.axis?.toUpperCase()}-axis at ${r.selection.axisCoordFt} ft (${r.selection.wallIds.join(", ")})`
        : `Explicit wall geometry (${r.selection.wallIds.join(", ")})`;

  const inputs: CalcSheetInput[] = [
    given("line_shear", "Line lateral shear V", "kip", i.line_shear_kip),
    ...(i.dead_load_plf ? [given("dead_load", "Resisting dead load w_D", "plf", i.dead_load_plf)] : []),
    ...(i.uplift_plf ? [given("uplift", "Factored uplift before dead load", "plf", i.uplift_plf)] : []),
    ...(i.dead_load_factor ? [given("dead_factor", "Dead load factor f_D", "1", i.dead_load_factor)] : []),
    ...(i.unit_shear_capacity_plf ? [given("v_cap", "Supplied unit shear capacity v_cap", "plf", i.unit_shear_capacity_plf)] : []),
    ...(i.aspect_ratio_limit ? [given("aspect_limit", "Max aspect ratio limit (h/L)_max", "1", i.aspect_ratio_limit)] : []),
    ...(i.hold_down_offset_in > 0 ? [typed("hd_offset", "Hold-down offset from segment end", "in", i.hold_down_offset_in, "Typed on the block", 2)] : []),
    typed("gross_l", "Modeled gross wall length", "ft", t.grossLengthFt, selectionBasis, 3),
    typed(
      "sum_l",
      "Counted solid shear wall length sum(L)",
      "ft",
      t.effectiveLengthFt,
      `${t.countedSegmentCount} of ${t.segmentCount} solid pier(s) counted (${t.openingCount} opening(s) subtracted)`,
      3,
    ),
    ...(t.maxHoldDownTensionKip !== null
      ? [
          typed(
            "t_max",
            t.provisional ? "Provisional T_max (verify dead load)" : "Governing net hold-down tension T_max",
            "kip",
            t.maxHoldDownTensionKip,
            `Max across counted segments (M_ot max = ${fmt(t.maxOverturningKipFt ?? 0, 2)} kip-ft)`,
            2,
          ),
        ]
      : []),
  ];

  const steps: CalcSheetStep[] = [];
  if (t.effectiveLengthFt > 0) {
    steps.push({
      key: "unit_shear",
      label: "Unit shear v = (V x 1000) / sum(L)",
      formula: "{line_shear} * 1000 / {sum_l}",
      unit: "plf",
    });
    if (i.unit_shear_capacity_plf) {
      steps.push({
        key: "utilization",
        label: "Unit shear utilization v / v_cap",
        formula: "{unit_shear} / {v_cap}",
        unit: "1",
      });
    }
  } else {
    steps.push({
      key: "counted_length_check",
      label: "Counted solid shear wall length sum(L)",
      formula: "{sum_l}",
      unit: "ft",
    });
  }

  const warnings = out.issues.filter((issue) => issue.severity === "warning");
  const allOpenings = r.walls.flatMap((w) => w.openings.map((op) => ({ wallMark: w.mark, op })));
  const sections: NonNullable<CalcSheetSpec["sections"]> = [
    {
      title: "Modeled walls",
      headers: ["Wall", "Gross L (ft)", "Height h (ft)", "Thick (in)", "Openings", "Solid L (ft)", "Counted L (ft)"],
      rows: r.walls.map((w) => [
        text(w.mark),
        fmt(w.lengthFt, 2),
        w.heightVaries ? `${fmt(w.minHeightFt, 2)}-${fmt(w.maxHeightFt, 2)}` : fmt(w.heightFt, 2),
        w.thicknessIn !== null ? fmt(w.thicknessIn, 2) : "unknown",
        String(w.openingCount),
        fmt(w.solidLengthFt, 2),
        fmt(w.countedLengthFt, 2),
      ]),
    },
    {
      title: "Derived solid shear wall segments",
      headers: ["Segment", "L (ft)", "h (ft)", "h/L", "Status", "V_i (kip)", "v (plf)", "M_ot (kip-ft)", "M_r (kip-ft)", "T (kip)"],
      rows: r.segments.map((seg) => [
        text(seg.id),
        fmt(seg.lengthFt, 2),
        fmt(seg.heightFt, 2),
        fmt(seg.aspectRatio, 2),
        seg.counted ? "COUNTED" : "EXCLUDED",
        seg.counted ? fmt(seg.shearKip, 2) : "-",
        seg.unitShearPlf !== null ? fmt(seg.unitShearPlf, 1) : "-",
        seg.counted ? fmt(seg.overturningKipFt, 2) : "-",
        seg.counted ? fmt(seg.counterMomentKipFt, 2) : "-",
        seg.holdDownTensionKip !== null ? fmt(seg.holdDownTensionKip, 2) : "-",
      ]),
    },
    ...(t.countedSegmentCount > 0 ? [{
      title: t.provisional ? "PROVISIONAL chord forces - verify dead load" : "Chord forces for this load case",
      headers: ["Segment", "Arm (ft)", "D (kip)", "U (kip)", "M_U (kip-ft)", "T (kip)", "C (kip)"],
      rows: r.segments.filter((seg) => seg.counted).map((seg) => [
        text(seg.id),
        seg.leverArmFt !== null ? fmt(seg.leverArmFt, 2) : "-",
        i.dead_load_plf ? fmt(seg.deadLoadKip, 2) : "-",
        seg.upliftKip !== null ? fmt(seg.upliftKip, 2) : "-",
        seg.upliftMomentKipFt !== null ? fmt(seg.upliftMomentKipFt, 2) : "-",
        seg.holdDownTensionKip !== null ? fmt(seg.holdDownTensionKip, 2) : "-",
        seg.chordCompressionKip !== null ? fmt(seg.chordCompressionKip, 2) : "-",
      ]),
    }] : []),
    ...(allOpenings.length > 0
      ? [
          {
            title: "Subtracted hosted openings",
            headers: ["Wall", "Opening", "Type", "Offset (ft)", "Width (ft)", "Height (ft)", "Sill (ft)"],
            rows: allOpenings.map(({ wallMark, op }) => [
              text(wallMark),
              text(op.mark || op.id),
              text(op.type),
              fmt(op.offsetFt, 2),
              fmt(op.widthFt, 2),
              op.heightFt !== null ? fmt(op.heightFt, 2) : "-",
              op.sillFt !== null ? fmt(op.sillFt, 2) : "-",
            ]),
          },
        ]
      : []),
    ...(warnings.length > 0
      ? [
          {
            title: "Notes and warnings",
            headers: ["Notice"],
            rows: warnings.map((w) => [text(w.message)]),
          },
        ]
      : []),
  ];

  return {
    template: MODELED_SHEAR_WALL_SHEET_ID,
    title: text(`Modeled shear wall check${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "Selection", note: text(r.selection.phaseName ? selectionBasis + " in phase " + r.selection.phaseName : selectionBasis) },
      { section: "Distribution", note: "Length-proportional shear distribution across counted full-height solid segments (uniform unit shear v = V / sum(L))" },
      {
        section: "Dead load",
        note: i.dead_load_plf
          ? text(`Resisting dead load ${i.dead_load_plf.value} plf x factor ${t.deadLoadFactor} (${i.dead_load_plf.source})`)
          : "Omitted: resisting dead load counter-moment taken as 0",
      },
      {
        section: "Capacity",
        note: i.unit_shear_capacity_plf
          ? text(`Supplied capacity ${i.unit_shear_capacity_plf.value} plf (${i.unit_shear_capacity_plf.source})`)
          : "Not checked: unit_shear_capacity_plf not given",
      },
      {
        section: "Aspect ratio",
        note: i.aspect_ratio_limit
          ? text(`Screened against h/L <= ${i.aspect_ratio_limit.value} (${i.aspect_ratio_limit.source})`)
          : "Not checked: aspect_ratio_limit not given (all solid segments counted)",
      },
      { section: "Hold-downs", note: text(`${i.load_basis ?? "Basis unspecified"}. d = L - 2e. T = max(0, M_ot/d + (U-D)/2). Compression for this case only. U is uniform and factored before crediting D.`) },
      { section: "Basis", note: text(MODELED_SHEAR_WALL_INPUTS_NOTE) },
    ],
    sections,
    result:
      t.effectiveLengthFt > 0
        ? { key: "unit_shear", label: "Shear wall unit shear v" }
        : { key: "counted_length_check", label: "No qualifying shear wall segments (sum(L) = 0)" },
  };
}

export const MODELED_SHEAR_WALL_SHEET: CalcSheetTemplateRow = {
  id: MODELED_SHEAR_WALL_SHEET_ID,
  label: "Modeled shear wall check (from modeled walls)",
  discipline: "structure",
  build: (model, request) => modeledShearWallSheetSpec(model, request),
  // Re-evaluate live whenever a wall, hosted opening, level, or wall/opening type changes.
  additionalReads: () => (el) => el.kind === "wall" || el.kind === "opening" || el.kind === "level" || el.kind === "element_type" || el.kind === "organization",
};

// SPDX-License-Identifier: Apache-2.0
/**
 * Modeled shear wall check (`struct.shear_wall_from_model`) fed directly from
 * modeled `wall` elements and their hosted `opening` elements, then placed as
 * a live calculation sheet block on a new sheet.
 *
 * Builds a level with two walls along Grid Line A (y = 0): a 24 ft wall with a
 * hosted 3 ft door and 4 ft window (deriving 8 ft, 5 ft, and 4 ft solid piers)
 * plus a 12 ft solid wall. Runs `ctx.calc({ calc: "struct.shear_wall_from_model" })`
 * by `wall_ids` and by `level` + `axis` + `axis_coord_ft`, shows `"Not checked"`
 * when capacity is omitted, and places a live block on a new sheet.
 *
 * Run it: `npm run example -- modeled-shear-wall`
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const DEMAND_SRC = "Synthetic diaphragm reaction for example (use project lateral analysis)";
const DEAD_SRC = "Synthetic roof and wall dead load per foot of solid pier";
const FACTOR_SRC = "ASCE 7-22 2.4.1 ASD wind stability example";
const UPLIFT_SRC = "Synthetic factored roof uplift per foot of solid pier";
const CAP_SRC = "SDPWS 2021 Table 4.3A, wood structural panel shear wall (example value)";
const ASPECT_SRC = "SDPWS 2021 Table 4.3.4, unreduced aspect ratio limit (example value)";

export default defineScript({
  kind: "layout",
  reads: { calc: ["struct.shear_wall_from_model"] },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-792", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Modeled shear wall check on a new sheet");
    ctx.note({
      publicNote:
        "Model a two-wall shear line with a hosted door and window, run struct.shear_wall_from_model from the modeled walls, and place the live calc block on a new sheet.",
    });

    const level = building.level(ctx, { name: "Shear Wall Study L1", elevation: ft(0), buildingStory: true });
    // Wall 1: 24 ft x 10 ft along X (y = 0) with a 3 ft door at 9.5 ft and a 4 ft window at 18 ft.
    // Subtracting openings yields 8 ft, 5 ft, and 4 ft piers; 4 ft (h/L = 2.5) is excluded when limit = 2.0.
    const w1 = building.walls(ctx, {
      level,
      height: ft(10),
      thickness: units.in(5.5),
      points: [{ x: ft(0), y: ft(0) }, { x: ft(24), y: ft(0) }],
      label: "SW-A1",
      values: { mark: "SW-A1" },
    }).element(1);
    building.door(ctx, { wall: w1, along: ft(9.5), width: ft(3), height: ft(7), mark: "D1" });
    building.window(ctx, { wall: w1, along: ft(18), width: ft(4), height: ft(4), sill: ft(3), mark: "W1" });

    // Wall 2: 12 ft x 10 ft solid wall along the same X line (y = 0), from x = 30 ft to 42 ft.
    const w2 = building.walls(ctx, {
      level,
      height: ft(10),
      thickness: units.in(5.5),
      points: [{ x: ft(30), y: ft(0) }, { x: ft(42), y: ft(0) }],
      label: "SW-A2",
      values: { mark: "SW-A2" },
    }).element(1);

    const shown = (values: readonly { key: string; value: number | string | boolean | null; unit: string | null }[], key: string) => {
      const v = values.find((x) => x.key === key);
      if (!v) return "missing";
      if (v.value === null) return "not checked";
      return `${v.value}${v.unit && v.unit !== "ratio" && v.unit !== "ea" ? ` ${v.unit}` : ""}`;
    };

    // 1. Check by explicit wall_ids (single wall with door + window openings)
    const byIds = ctx.calc({
      calc: "struct.shear_wall_from_model",
      inputs: {
        wall_ids: [w1],
        line_shear_kip: { value: 13, source: DEMAND_SRC },
        dead_load_plf: { value: 200, source: DEAD_SRC },
        dead_load_factor: { value: 0.6, source: FACTOR_SRC },
        load_basis: "ASD",
        uplift_plf: { value: 100, source: UPLIFT_SRC },
        hold_down_offset_in: 6,
        unit_shear_capacity_plf: { value: 1200, source: CAP_SRC },
        aspect_ratio_limit: { value: 2.0, source: ASPECT_SRC },
      },
    });
    if (!byIds.ok) throw new Error(byIds.reason);

    // 2. Check the full shear line by level + axis + axis_coord_ft (picks up both SW-A1 and SW-A2)
    const byAxis = ctx.calc({
      calc: "struct.shear_wall_from_model",
      inputs: {
        level,
        axis: "x",
        axis_coord_ft: 0,
        line_shear_kip: { value: 25, source: DEMAND_SRC },
        dead_load_plf: { value: 200, source: DEAD_SRC },
        dead_load_factor: { value: 0.6, source: FACTOR_SRC },
        load_basis: "ASD",
        uplift_plf: { value: 100, source: UPLIFT_SRC },
        hold_down_offset_in: 6,
        unit_shear_capacity_plf: { value: 1250, source: CAP_SRC },
        aspect_ratio_limit: { value: 2.0, source: ASPECT_SRC },
      },
    });
    if (!byAxis.ok) throw new Error(byAxis.reason);

    // 3. Omit unit_shear_capacity_plf -> utilization is null ("not checked") with warning
    const noCap = ctx.calc({
      calc: "struct.shear_wall_from_model",
      inputs: {
        wall_ids: [w2],
        line_shear_kip: { value: 6, source: DEMAND_SRC },
      },
    });
    if (!noCap.ok) throw new Error(noCap.reason);

    const refCount = ctx.calcs().find((c) => c.id === "struct.shear_wall_from_model")?.references.count ?? 0;

    ctx.report("Single modeled wall with openings (SW-A1)", {
      openings: shown(byIds.run.values, "opening_count"),
      segments: shown(byIds.run.values, "segment_count"),
      counted_segments: shown(byIds.run.values, "counted_segment_count"),
      effective_shear_length: shown(byIds.run.values, "effective_shear_length"),
      unit_shear: shown(byIds.run.values, "unit_shear"),
      max_hold_down_tension: shown(byIds.run.values, "max_hold_down_tension"),
      utilization: shown(byIds.run.values, "utilization"),
      reference_cases: refCount,
    });

    ctx.report("Full shear line by level + axis (SW-A1 + SW-A2)", {
      walls: shown(byAxis.run.values, "wall_count"),
      counted_segments: shown(byAxis.run.values, "counted_segment_count"),
      effective_shear_length: shown(byAxis.run.values, "effective_shear_length"),
      unit_shear: shown(byAxis.run.values, "unit_shear"),
      max_overturning_moment: shown(byAxis.run.values, "max_overturning_moment"),
      utilization: shown(byAxis.run.values, "utilization"),
    });

    ctx.report("Omitted capacity (SW-A2)", {
      unit_shear: shown(noCap.run.values, "unit_shear"),
      utilization: shown(noCap.run.values, "utilization"),
      warnings: noCap.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
    });

    // Place a live modeled shear wall calc block reading the full line on a new sheet
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "MODELED SHEAR WALL CHECK (LINE A)" });
    documents.placeCalcBlock(
      ctx,
      sheet,
      "struct.shear_wall_from_model",
      { x: mm(25), y: mm(25) },
      {
        title: "MODELED SHEAR WALL CHECK — LINE A",
        options: {
          mark: "Line A (SW-A1 + SW-A2)",
          wall_ids: `${w1},${w2}`,
          line_shear_kip: 25,
          line_shear_kip_source: DEMAND_SRC,
          dead_load_plf: 200,
          dead_load_plf_source: DEAD_SRC,
          dead_load_factor: 0.6,
          dead_load_factor_source: FACTOR_SRC,
          load_basis: "ASD",
          uplift_plf: 100,
          uplift_plf_source: UPLIFT_SRC,
          hold_down_offset_in: 6,
          unit_shear_capacity_plf: 1250,
          unit_shear_capacity_plf_source: CAP_SRC,
          aspect_ratio_limit: 2.0,
          aspect_ratio_limit_source: ASPECT_SRC,
        },
      },
    );
  },
});

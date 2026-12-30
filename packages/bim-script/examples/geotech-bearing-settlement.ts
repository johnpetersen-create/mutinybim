// SPDX-License-Identifier: Apache-2.0
/**
 * Geotechnical shallow-foundation calculations via `ctx.calc` (read-only):
 * 1. `struct.geo_bearing_capacity_general` — Vesic / Meyerhof general bearing capacity with groundwater adjustment
 * 2. `struct.geo_consolidation_settlement` — 1D Terzaghi primary consolidation across layered OC/NC clay
 * 3. `struct.geo_immediate_settlement` — elastic half-space immediate settlement (Timoshenko & Goodier / Steinbrenner)
 *
 * Every soil parameter, groundwater depth and factor of safety goes in as
 * `{ value, source }`; none are built in. Omitting an optional demand or limit
 * returns `null` with a "Not checked" warning, never a silent zero.
 *
 * Run it: `npm run example -- geotech-bearing-settlement`
 */
import { defineScript } from "@permitzip/bim-script";

const REPORT = "Synthetic geotechnical report for the example (use the project's soil report)";
const soil = (value: number, note?: string) => ({ value, source: note ? `${REPORT}: ${note}` : REPORT });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.label("Geotechnical bearing capacity and settlement checks (read-only)");
    ctx.note({ publicNote: "Evaluate general bearing capacity, 1D layered clay primary consolidation settlement and elastic immediate settlement on synthetic soil inputs without modifying the model." });

    const valueOf = (values: readonly { key: string; value: number | string | boolean | null; unit: string | null }[], key: string) => {
      const v = values.find((x) => x.key === key);
      if (!v) return "missing";
      if (v.value === null) return "not checked";
      return `${v.value}${v.unit && v.unit !== "ratio" ? ` ${v.unit}` : ""}`;
    };

    // 1. General bearing capacity: 6 ft x 10 ft sand footing (phi = 30 deg) with water table at zw = 6 ft.
    const bearing = ctx.calc({
      calc: "struct.geo_bearing_capacity_general",
      inputs: {
        b_ft: 6,
        l_ft: 10,
        df_ft: 3,
        c_psf: soil(0, "cohesionless sand"),
        phi_deg: soil(30, "medium-dense sand"),
        gamma_above_pcf: soil(120, "moist unit weight"),
        gamma_below_pcf: soil(120, "saturated unit weight"),
        zw_ft: soil(6, "boring B-1 groundwater"),
        fs: soil(3.0, "project foundation criteria"),
        q_applied_psf: 3500,
        method: "vesic",
      },
    });
    if (!bearing.ok) throw new Error(bearing.reason);

    // 2. Primary consolidation settlement: 8 ft x 12 ft footing over Upper OC clay (crossing pc') + Lower NC clay.
    const consolidation = ctx.calc({
      calc: "struct.geo_consolidation_settlement",
      inputs: {
        b_ft: 8,
        l_ft: 12,
        df_ft: 4,
        delta_q_psf: 2500,
        stress_method: "two_to_one",
        s_allow_in: 4.0,
        layers: [
          {
            name: "Upper OC clay",
            top_depth_ft: 6,
            thickness_ft: 8,
            e0: soil(0.9, "lab oedometer"),
            cc: soil(0.3, "lab oedometer"),
            cr: soil(0.06, "lab oedometer"),
            sigma_v0_psf: soil(1000, "effective stress profile"),
            pc_psf: soil(1500, "Casagrande construction"),
          },
          {
            name: "Lower NC clay",
            top_depth_ft: 14,
            thickness_ft: 10,
            e0: soil(0.8, "lab oedometer"),
            cc: soil(0.25, "lab oedometer"),
            sigma_v0_psf: soil(1600, "effective stress profile"),
            ocr: soil(1.0, "normally consolidated"),
          },
        ],
      },
    });
    if (!consolidation.ok) throw new Error(consolidation.reason);

    // 3. Immediate elastic settlement: 6 ft x 12 ft flexible footing (center) on sand.
    const immediate = ctx.calc({
      calc: "struct.geo_immediate_settlement",
      inputs: {
        b_ft: 6,
        l_ft: 12,
        delta_q_psf: 3000,
        es_ksf: soil(300, "plate load correlation"),
        nu: soil(0.3, "drained sand"),
        footing_rigidity: "flexible_center",
        s_allow_in: 1.25,
      },
    });
    if (!immediate.ok) throw new Error(immediate.reason);

    // Show "Not checked" behavior when optional applied pressure is omitted.
    const bearingNoDemand = ctx.calc({
      calc: "struct.geo_bearing_capacity_general",
      inputs: {
        b_ft: 6,
        l_ft: 10,
        df_ft: 3,
        c_psf: soil(0),
        phi_deg: soil(30),
        gamma_above_pcf: soil(120),
        gamma_below_pcf: soil(120),
        zw_ft: soil(6),
        fs: soil(3.0),
      },
    });
    if (!bearingNoDemand.ok) throw new Error(bearingNoDemand.reason);

    const refCounts = Object.fromEntries(
      ["struct.geo_bearing_capacity_general", "struct.geo_consolidation_settlement", "struct.geo_immediate_settlement"].map((id) => [
        id,
        ctx.calcs().find((c) => c.id === id)?.references.count ?? 0,
      ]),
    );

    ctx.report("General bearing capacity (Vesic)", {
      gamma_eff: valueOf(bearing.run.values, "gamma_eff"),
      q_ult: valueOf(bearing.run.values, "q_ult"),
      q_allow: valueOf(bearing.run.values, "q_allow"),
      q_net_allow: valueOf(bearing.run.values, "q_net_allow"),
      utilization: valueOf(bearing.run.values, "utilization"),
    });
    ctx.report("Primary consolidation settlement (1D Terzaghi)", {
      layer_1_settlement: valueOf(consolidation.run.values, "layer_1_settlement"),
      layer_2_settlement: valueOf(consolidation.run.values, "layer_2_settlement"),
      total_settlement: valueOf(consolidation.run.values, "total_settlement"),
      utilization: valueOf(consolidation.run.values, "utilization"),
    });
    ctx.report("Immediate elastic settlement", {
      is_factor: valueOf(immediate.run.values, "is_factor"),
      immediate_settlement: valueOf(immediate.run.values, "immediate_settlement"),
      utilization: valueOf(immediate.run.values, "utilization"),
    });
    ctx.report("Omitted q_applied_psf", {
      utilization: valueOf(bearingNoDemand.run.values, "utilization"),
      warnings: bearingNoDemand.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
    });
    ctx.report("Reference cases", refCounts);
  },
});

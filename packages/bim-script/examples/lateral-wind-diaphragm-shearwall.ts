// SPDX-License-Identifier: Apache-2.0
/**
 * Lateral wind, diaphragm, and shear wall calculations (#2318) with `ctx.calc`,
 * plus live calculation blocks on a new sheet:
 *   1. `struct.asce7_wind_mwfrs_directional` (ASCE 7-22 Ch. 27 directional pressures)
 *   2. `struct.diaphragm_shear` (simple-span diaphragm unit shear and chord force)
 *   3. `struct.shear_wall_unit_shear` (segmented shear wall unit shear and hold-down tension)
 *
 * Every site wind speed, code coefficient, dead-load factor, and capacity goes
 * in with its source (`{ value, source }`). Missing optional inputs produce
 * `null` with a "Not checked" warning, never a silent zero.
 *
 * Run it: `npm run example -- lateral-wind-diaphragm-shearwall`.
 */
import { defineScript, documents, units } from "@permitzip/bim-script";

const SITE = "Synthetic site value (use the project's hazard report)";
const site = (value: number) => ({ value, source: SITE });
const table = (value: number, where: string) => ({ value, source: `${where} (example value)` });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-792", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Lateral wind, diaphragm and shear wall calcs");
    ctx.note({ publicNote: "Run ASCE 7-22 Ch. 27 wind MWFRS directional pressures, diaphragm shear, and shear wall unit shear for a synthetic building and place live blocks on a new sheet." });

    const windSurfaces = [
      { name: "Windward wall", kind: "windward_wall", z_ft: 30, kz: table(0.7, "ASCE 7-22 Table 26.10-1, Exp. B at 30 ft"), cp: table(0.8, "ASCE 7-22 Fig. 27.3-1, windward wall") },
      { name: "Leeward wall", kind: "leeward_wall", cp: table(-0.5, "ASCE 7-22 Fig. 27.3-1, leeward wall") },
      { name: "Side wall", kind: "side_wall", cp: table(-0.7, "ASCE 7-22 Fig. 27.3-1, side wall") },
      { name: "Roof", kind: "roof", cp: table(-0.9, "ASCE 7-22 Fig. 27.3-1, flat roof 0 to h/2") },
    ];
    const windInputs = {
      v_mph: site(115),
      kd: table(0.85, "ASCE 7-22 Table 26.6-1, Buildings MWFRS"),
      kzt: table(1.0, "ASCE 7-22 §26.8.2, flat terrain"),
      ke: table(1.0, "ASCE 7-22 Table 26.9-1, sea level"),
      kh: table(0.7, "ASCE 7-22 Table 26.10-1, Exp. B at h = 30 ft"),
      g: table(0.85, "ASCE 7-22 §26.11.1, rigid structure"),
      gcpi: table(0.18, "ASCE 7-22 Table 26.13-1, enclosed"),
      surfaces: windSurfaces,
    };
    const windRes = ctx.calc({ calc: "struct.asce7_wind_mwfrs_directional", inputs: windInputs });
    if (!windRes.ok) throw new Error(windRes.reason);
    const readVal = (run: typeof windRes.run, key: string) => run.values.find((v) => v.key === key)?.value ?? null;

    ctx.report("Wind MWFRS directional (ASCE 7-22 Ch. 27)", {
      qh_psf: readVal(windRes.run, "qh"),
      internal_pressure_psf: readVal(windRes.run, "internal_pressure"),
      max_positive_psf: readVal(windRes.run, "max_positive_pressure"),
      max_suction_psf: readVal(windRes.run, "max_suction_pressure"),
      governing_surface: readVal(windRes.run, "governing_surface"),
    });

    const diagInputs = {
      w_plf: 400,
      span_ft: 60,
      depth_ft: 30,
      v_cap_plf: table(500, "AWC SDPWS Table 4.2A, blocked diaphragm"),
      load_basis: "ASD" as const,
    };
    const diagRes = ctx.calc({ calc: "struct.diaphragm_shear", inputs: diagInputs });
    if (!diagRes.ok) throw new Error(diagRes.reason);
    ctx.report("Diaphragm shear", {
      end_reaction_kip: readVal(diagRes.run, "end_reaction"),
      unit_shear_plf: readVal(diagRes.run, "unit_shear"),
      max_moment_kip_ft: readVal(diagRes.run, "max_moment"),
      chord_force_kip: readVal(diagRes.run, "chord_force"),
      shear_utilization: readVal(diagRes.run, "shear_utilization"),
      chord_utilization: readVal(diagRes.run, "chord_utilization"),
      warnings: diagRes.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
    });

    const swSegments = [
      { id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 },
      { id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500 },
    ];
    const swInputs = {
      story_shear_kip: 12,
      dead_load_factor: table(0.6, "ASCE 7-22 §2.4.1, 0.6D + 0.6W"),
      unit_shear_cap_plf: table(600, "AWC SDPWS Table 4.3A, WSP shear wall"),
      hold_down_cap_kip: table(5.0, "Hold-down catalog allowable tension"),
      load_basis: "ASD" as const,
      segments: swSegments,
    };
    const swRes = ctx.calc({ calc: "struct.shear_wall_unit_shear", inputs: swInputs });
    if (!swRes.ok) throw new Error(swRes.reason);
    ctx.report("Shear wall unit shear", {
      total_length_ft: readVal(swRes.run, "total_length"),
      unit_shear_plf: readVal(swRes.run, "unit_shear"),
      max_hold_down_tension_kip: readVal(swRes.run, "max_hold_down_tension"),
      governing_segment: readVal(swRes.run, "governing_segment"),
      max_shear_utilization: readVal(swRes.run, "max_shear_utilization"),
      max_hold_down_utilization: readVal(swRes.run, "max_hold_down_utilization"),
    });

    // Place live blocks on a new sheet.
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "LATERAL WIND, DIAPHRAGM & SHEAR WALL" });
    documents.placeCalcBlock(ctx, sheet, "struct.asce7_wind_mwfrs_directional", { x: units.mm(20), y: units.mm(20) }, {
      title: "WIND MWFRS PRESSURES (SYNTHETIC)",
      textSize: units.mm(1.6),
      options: {
        mark: "Synthetic 30 ft building",
        v_mph: windInputs.v_mph.value, v_mph_source: windInputs.v_mph.source,
        kd: windInputs.kd.value, kd_source: windInputs.kd.source,
        kzt: windInputs.kzt.value, kzt_source: windInputs.kzt.source,
        ke: windInputs.ke.value, ke_source: windInputs.ke.source,
        kh: windInputs.kh.value, kh_source: windInputs.kh.source,
        g: windInputs.g.value, g_source: windInputs.g.source,
        gcpi: windInputs.gcpi.value, gcpi_source: windInputs.gcpi.source,
        ...Object.fromEntries(windSurfaces.map((s, idx) => [`surface_${idx + 1}`, JSON.stringify(s)])),
      },
    });
    documents.placeCalcBlock(ctx, sheet, "struct.diaphragm_shear", { x: units.mm(20), y: units.mm(155) }, {
      title: "DIAPHRAGM SHEAR (SYNTHETIC)",
      textSize: units.mm(1.6),
      options: {
        mark: "Synthetic 60x30 ft diaphragm",
        w_plf: diagInputs.w_plf, span_ft: diagInputs.span_ft, depth_ft: diagInputs.depth_ft,
        v_cap_plf: diagInputs.v_cap_plf.value, v_cap_plf_source: diagInputs.v_cap_plf.source,
        load_basis: diagInputs.load_basis,
      },
    });
    documents.placeCalcBlock(ctx, sheet, "struct.shear_wall_unit_shear", { x: units.mm(195), y: units.mm(155) }, {
      title: "SHEAR WALL UNIT SHEAR (SYNTHETIC)",
      textSize: units.mm(1.6),
      options: {
        mark: "Synthetic Grid Line A",
        story_shear_kip: swInputs.story_shear_kip,
        dead_load_factor: swInputs.dead_load_factor.value, dead_load_factor_source: swInputs.dead_load_factor.source,
        unit_shear_cap_plf: swInputs.unit_shear_cap_plf.value, unit_shear_cap_plf_source: swInputs.unit_shear_cap_plf.source,
        hold_down_cap_kip: swInputs.hold_down_cap_kip.value, hold_down_cap_kip_source: swInputs.hold_down_cap_kip.source,
        load_basis: swInputs.load_basis,
        ...Object.fromEntries(swSegments.map((s, idx) => [`segment_${idx + 1}`, JSON.stringify(s)])),
      },
    });
  },
});

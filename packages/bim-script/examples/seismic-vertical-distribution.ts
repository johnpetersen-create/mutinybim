// SPDX-License-Identifier: Apache-2.0
/**
 * Seismic vertical force distribution, cumulative story shear, overturning
 * moment and diaphragm design force F_px per ASCE 7-22 §12.8.3, §12.8.4,
 * §12.8.5 and §12.10.1.1 with `ctx.calc`, plus a live calculation sheet block
 * on a new sheet.
 *
 * Every seismic parameter (V, T, optional S_DS and I_e) and every story weight
 * w_x goes in with its explicit `{ value, source }`; none are built in. When
 * S_DS and I_e are omitted, `f_px_kip` is returned as `null` with an explicit
 * "Not checked" warning, never fabricated.
 *
 * Run it: `npm run example -- seismic-vertical-distribution`
 */
import { defineScript, documents, units } from "@permitzip/bim-script";

const BASIS = "Synthetic frame basis (use project ELF calc & gravity takeoff)";
const s = (value: number, note?: string) => ({ value, source: note ? `${BASIS}: ${note}` : BASIS });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-792", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Seismic vertical distribution and overturning on a new sheet");
    ctx.note({
      publicNote:
        "Run ASCE 7-22 §12.8.3 vertical force distribution, §12.8.4 story shear, §12.8.5 overturning moment and §12.10.1.1 diaphragm F_px on synthetic story inputs, and place the live calculation block on a new sheet.",
    });

    const levels = [
      { name: "Level 2", height_ft: 16, weight_kip: s(500, "Level 2 seismic weight") },
      { name: "Level 3", height_ft: 36, weight_kip: s(500, "Level 3 seismic weight") },
      { name: "Roof", height_ft: 64, weight_kip: s(500, "Roof seismic weight") },
    ];
    const inputs = {
      base_shear_kip: s(396, "ASCE 7-22 §12.8.1 base shear V"),
      period_s: s(1.5, "ASCE 7-22 §12.8.2 period T"),
      sds_g: s(0.8, "site hazard report S_DS"),
      ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2, Risk Category II (example value)" },
      levels,
    };

    const res = ctx.calc({ calc: "struct.asce7_seismic_vertical_distribution", inputs });
    if (!res.ok) throw new Error(res.reason);

    const shown = (values: readonly { key: string; value: number | string | boolean | null; unit: string | null }[], key: string) => {
      const v = values.find((x) => x.key === key);
      if (!v) return "missing";
      return v.value === null ? "not checked" : `${v.value}${v.unit && v.unit !== "ratio" ? ` ${v.unit}` : ""}`;
    };

    const checked = ctx.calcs().find((c) => c.id === "struct.asce7_seismic_vertical_distribution")?.references.count ?? 0;
    ctx.report("Seismic vertical distribution (ASCE 7-22 §12.8.3)", {
      k: shown(res.run.values, "k"),
      total_weight: shown(res.run.values, "total_weight"),
      base_shear: shown(res.run.values, "base_shear"),
      story_forces: [shown(res.run.values, "level_1_fx"), shown(res.run.values, "level_2_fx"), shown(res.run.values, "level_3_fx")],
      story_shears: [shown(res.run.values, "level_1_vx"), shown(res.run.values, "level_2_vx"), shown(res.run.values, "level_3_vx")],
      overturning_moments: [shown(res.run.values, "level_1_mx"), shown(res.run.values, "level_2_mx"), shown(res.run.values, "level_3_mx")],
      base_overturning_moment: shown(res.run.values, "base_overturning_moment"),
      diaphragm_f_px: [shown(res.run.values, "level_1_f_px_kip"), shown(res.run.values, "level_2_f_px_kip"), shown(res.run.values, "level_3_f_px_kip")],
      peak_f_px: shown(res.run.values, "f_px_kip"),
      reference_cases: checked,
    });

    // Omit sds_g and ie: diaphragm design forces F_px are returned as null with a "Not checked" warning.
    const { sds_g: _sds, ie: _ie, ...withoutDiaphragm } = inputs;
    const noFpx = ctx.calc({ calc: "struct.asce7_seismic_vertical_distribution", inputs: withoutDiaphragm });
    if (!noFpx.ok) throw new Error(noFpx.reason);
    ctx.report("Without SDS and Ie", {
      f_px_kip: shown(noFpx.run.values, "f_px_kip"),
      warnings: noFpx.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
    });

    // Place the same calc as a live block on a new sheet (chunking levels_json if > 400 chars).
    const flat: Record<string, string | number> = {
      mark: "Synthetic 3-story frame",
      base_shear_kip: inputs.base_shear_kip.value,
      base_shear_kip_source: inputs.base_shear_kip.source,
      period_s: inputs.period_s.value,
      period_s_source: inputs.period_s.source,
      sds_g: inputs.sds_g.value,
      sds_g_source: inputs.sds_g.source,
      ie: inputs.ie.value,
      ie_source: inputs.ie.source,
    };
    const encoded = JSON.stringify(levels);
    if (encoded.length <= 400) {
      flat.levels_json = encoded;
    } else {
      for (let i = 0, p = 0; i < encoded.length; i += 400, p++) {
        flat[`levels_json_${p}`] = encoded.slice(i, i + 400);
      }
    }

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "SEISMIC VERTICAL DISTRIBUTION (SYNTHETIC CASE)" });
    documents.placeCalcBlock(ctx, sheet, "struct.asce7_seismic_vertical_distribution", { x: units.mm(25), y: units.mm(20) }, {
      title: "SEISMIC VERTICAL DISTRIBUTION & OVERTURNING (SYNTHETIC CASE)",
      options: flat,
    });
  },
});

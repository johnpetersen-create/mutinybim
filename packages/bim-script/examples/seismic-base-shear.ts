// SPDX-License-Identifier: Apache-2.0
/**
 * Seismic base shear by the equivalent lateral force procedure of ASCE 7-22
 * §12.8, with `ctx.calc`, then the same calc as a live block on a new sheet.
 *
 * Every number from a hazard report or a code table goes in with its source
 * (`{ value, source }`); the calc builds none in and refuses a value without
 * one. These values are synthetic: put in the project's own, and compare the
 * result with a hand calculation from the same inputs. The calc carries three
 * hand-worked reference cases (`ctx.calcs()` counts them). Without S1 the S1
 * floor (Eq. 12.8-7) reads "not checked", never zero.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- seismic-base-shear`.
 */
import { defineScript, documents, units } from "@permitzip/bim-script";

const SITE = "Synthetic site value (use the project's hazard report)";
const site = (value: number) => ({ value, source: SITE });
const table = (value: number, where: string) => ({ value, source: `${where} (example value)` });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "S-791", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Seismic base shear on a new sheet");
    ctx.note({ publicNote: "Work the ASCE 7-22 equivalent lateral force base shear for a synthetic frame and print it on a new sheet as a live block." });
    // A 100 ft steel moment frame, W = 6,000 kip. Ta = Ct·hn^x.
    const inputs = {
      sds_g: site(1.0), sd1_g: site(0.6), s1_g: site(0.5), tl_s: site(8),
      r: table(8, "ASCE 7-22 Table 12.2-1, steel special moment frame"),
      ie: table(1.0, "ASCE 7-22 Table 1.5-2, Risk Category II"),
      ct: table(0.028, "ASCE 7-22 Table 12.8-2, steel moment-resisting frame"),
      x: table(0.8, "ASCE 7-22 Table 12.8-2, steel moment-resisting frame"),
      hn_ft: 100,
      w_kip: 6000,
    };
    const res = ctx.calc({ calc: "struct.asce7_seismic_base_shear", inputs });
    if (!res.ok) throw new Error(res.reason);
    const shown = (key: string) => {
      const v = res.run.values.find((x) => x.key === key);
      if (!v) return "missing";
      return v.value === null ? "not checked" : `${v.value}${v.unit && v.unit !== "ratio" ? ` ${v.unit}` : ""}`;
    };
    const checked = ctx.calcs().find((c) => c.id === "struct.asce7_seismic_base_shear")?.references.count ?? 0;
    ctx.report("Seismic base shear (ASCE 7-22 §12.8)", {
      ta: shown("ta"),
      t: shown("t"),
      cs: shown("cs"),
      cs_governs: shown("cs_governs"),
      base_shear: shown("base_shear"),
      s1_floor: shown("cs_min_s1"),
      method: res.run.issues.find((i) => i.message.startsWith("Method 2"))?.message ?? "missing",
      reference_cases: checked,
      warnings: res.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
    });

    // Leave S1 out: its floor is not checked, and the run says so.
    const { s1_g: _s1, ...withoutS1 } = inputs;
    const noS1 = ctx.calc({ calc: "struct.asce7_seismic_base_shear", inputs: withoutS1 });
    if (!noS1.ok) throw new Error(noS1.reason);
    ctx.report("Without S1", noS1.run.issues.filter((i) => i.severity === "warning").map((i) => i.message));

    // The same inputs as a live block: flat options, each value's source beside it as <key>_source.
    const flat: Record<string, string | number> = { mark: "Synthetic 100 ft frame", hn_ft: inputs.hn_ft, w_kip: inputs.w_kip };
    for (const key of ["sds_g", "sd1_g", "s1_g", "tl_s", "r", "ie", "ct", "x"] as const) {
      flat[key] = inputs[key].value;
      flat[`${key}_source`] = inputs[key].source;
    }
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "SEISMIC BASE SHEAR (SYNTHETIC CASE)" });
    documents.placeCalcBlock(ctx, sheet, "struct.asce7_seismic_base_shear", { x: units.mm(40), y: units.mm(30) }, { title: "SEISMIC BASE SHEAR (SYNTHETIC CASE)", options: flat });
  },
});

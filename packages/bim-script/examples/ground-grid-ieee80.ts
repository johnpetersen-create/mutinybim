/**
 * IEEE Std 80-2013 substation & commercial grounding grid safety study.
 *
 * Evaluates a synthetic 20 m x 15 m commercial unit-substation grounding mat
 * with eight 3.0 m perimeter rods and 0.15 m crushed-rock surfacing via
 * `electrical.groundGridIeee80`, and places a live `electrical.ground_grid_ieee80`
 * calculation block onto sheet E-705 via `electrical.groundGridIeee80Block` and
 * `documents.placeCalcBlock`.
 *
 * Synthetic demonstration inputs only; verify field soil resistivity (IEEE Std 81)
 * and utility fault studies before issue.
 *
 * Run it: `npm run example -- ground-grid-ieee80`.
 */
import { defineScript, documents, electrical, units, type GroundGridIeee80Spec } from "@permitzip/bim-script";

const GRID_SPEC: GroundGridIeee80Spec = {
  mark: "SUB-MAT-1",
  lx_m: 20,
  ly_m: 15,
  d_m: 2.5,
  h_m: 0.6,
  n_rods: 8,
  lr_m: 3.0,
  rho_ohm_m: 100,
  rho_s_ohm_m: 3000,
  hs_m: 0.15,
  if_a: 2500,
  sf: 0.7,
  xr_ratio: 15,
  freq_hz: 60,
  tf_s: 0.5,
  cp: 1.0,
  body_weight: "50kg",
  conductor_material: "copper_annealed",
  cond_area_mm2: 107.2,
  d_cond_mm: 13.4,
  ta_c: 40,
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "viewport"] },
  parameters: {},
  notes: { publicNote: "Place live IEEE Std 80-2013 grounding grid calculation block on sheet E-705." },
  run(ctx) {
    const check = electrical.groundGridIeee80(ctx, GRID_SPEC);
    const d = check.detail;
    ctx.report("IEEE Std 80-2013 grounding grid", {
      mark: d.mark,
      status: check.status,
      rgOhm: Number(d.rgOhm.toFixed(4)),
      gprV: Number(d.gprV.toFixed(1)),
      emV: Number(d.emV.toFixed(1)),
      etouchV: Number(d.etouchV.toFixed(1)),
      touchUtilization: Number(d.touchUtilization.toFixed(3)),
      esV: Number(d.esV.toFixed(1)),
      estepV: Number(d.estepV.toFixed(1)),
      stepUtilization: Number(d.stepUtilization.toFixed(3)),
      amm2Min: Number(d.amm2Min.toFixed(2)),
      condAreaMm2: d.condAreaMm2,
      conductorOk: d.conductorOk,
      advisories: d.advisories,
    });

    const sheet = documents.sheet(ctx, {
      number: "E-705",
      name: "GROUNDING GRID CALCULATION (IEEE 80)",
      discipline: "electrical",
    });
    const block = electrical.groundGridIeee80Block(GRID_SPEC);
    const blockId = documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      {
        title: "SUB-MAT-1 GROUNDING GRID SAFETY (IEEE STD 80-2013)",
        caption: "Live IEEE 80-2013 Sverak Rg, GPR, mesh & step voltage check",
        options: block.options,
      },
    );
    ctx.report("Sheet block", { sheetNumber: "E-705", blockId, template: block.template });
    ctx.label(`Place IEEE 80-2013 grounding grid calc block on E-705 (${check.status})`);
  },
});

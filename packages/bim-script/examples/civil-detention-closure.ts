// SPDX-License-Identifier: Apache-2.0
// Compare synthetic detention routing inputs through the registered calculation.
// No modeled water, construction, or site design changes.
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["civil.detention_routing"] },
  parameters: {},
  run(ctx) {
    ctx.label("Detention storm timing, volume closure and unsupported storage range");
    const common = { area: 2.5, rainfallIn: 4.5, curveNumber: 86, tcMin: 15 };
    const bounded = civil.detentionRouting(ctx, {
      ...common,
      basin: { kind: "pond", stages: [{ stage_ft: 90, area_ft2: 4000 }, { stage_ft: 92, area_ft2: 6500 }, { stage_ft: 94, area_ft2: 9500 }, { stage_ft: 96, area_ft2: 13000 }] },
      outlets: [{ kind: "orifice_circular", invert_ft: 90, diameter_ft: 0.75 }, { kind: "weir_rectangular", crest_ft: 94.5, length_ft: 6 }],
    });
    // The same pond when a storm falls over a day, not in one burst. Don't compare the two peaks as before and after.
    const timed = civil.detentionRouting(ctx, {
      area: common.area, curveNumber: common.curveNumber, tcMin: common.tcMin,
      storm: { durationMin: 24 * 60, returnPeriodYr: 10 },
      basin: { kind: "pond", stages: [{ stage_ft: 90, area_ft2: 4000 }, { stage_ft: 92, area_ft2: 6500 }, { stage_ft: 94, area_ft2: 9500 }, { stage_ft: 96, area_ft2: 13000 }] },
      outlets: [{ kind: "orifice_circular", invert_ft: 90, diameter_ft: 0.75 }, { kind: "weir_rectangular", crest_ft: 94.5, length_ft: 6 }],
    });
    const unsupported = civil.detentionRouting(ctx, {
      ...common,
      basin: { kind: "pond", stages: [{ stage_ft: 0, area_ft2: 1 }, { stage_ft: 1, area_ft2: 1 }] },
      outlets: [{ kind: "weir_rectangular", crest_ft: 2, length_ft: 1 }],
    });
    // A shifted chamber with a synthetic near-zero positive stone void ratio
    // exposes cancellation at its nearly dry circular segment.
    const shiftedChamber = civil.detentionRouting(ctx, {
      ...common, area: 0.001, dtMin: 1,
      basin: { kind: "underground_chambers", invert_ft: 0.15, count: 1, diameter_ft: 1, length_ft: 100, stone_void_ratio: 1e-15 },
      outlets: [{ kind: "orifice_circular", invert_ft: 0.15, diameter_ft: 0.01 }],
    });
    ctx.report("Modeled storage range", bounded.ok
      ? { ok: true, values: bounded.run.values, steps: bounded.run.steps }
      : { ok: false, reason: bounded.reason });
    ctx.report("Insufficient modeled storage", unsupported.ok
      ? { ok: true, values: unsupported.run.values }
      : { ok: false, reason: unsupported.reason });
    ctx.report("Shifted chamber numerical control", shiftedChamber.ok
      ? { ok: true, values: shiftedChamber.run.values }
      : { ok: false, reason: shiftedChamber.reason });
    ctx.report("Storm that falls over a day", timed.ok
      ? { ok: true, values: timed.run.values.map(({ key, value, unit }) => ({ key, value, unit })), steps: timed.run.steps.map((step) => step.detail) }
      : { ok: false, reason: timed.reason });
  },
});

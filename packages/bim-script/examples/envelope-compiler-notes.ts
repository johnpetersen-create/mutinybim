// SPDX-License-Identifier: Apache-2.0
/**
 * Where the Showcase's EnergyPlus input rests on defaults.
 *
 * When a wall, roof or floor has no usable layer set, material or R or U value,
 * the EnergyPlus compiler gives it a category default construction. When a door
 * or window has no usable U-factor or SHGC, it uses a default value. The input
 * file is still valid, so nothing else says so.
 * `mechanical.envelopeSchedule(ctx).compilerWarnings` lists those choices: one
 * line per reason, with a count and at most five element ids, so the list stays
 * short however big the model is. Pass `spaceIds` to look at some rooms only.
 *
 * Sheet M-303 prints how many notes there are under the envelope schedule.
 * The script reads only: it runs no solver and changes nothing.
 *
 * Run it: `npm run example -- envelope-compiler-notes`.
 */
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["space", "zone", "wall", "opening", "slab", "architecture.roof", "load_point"],
    calc: ["mech.building_envelope_summary"],
  },
  parameters: {},
  run(ctx) {
    const envelope = mechanical.envelopeSchedule(ctx);
    ctx.report("EnergyPlus compiler notes on default values", {
      ok: envelope.ok,
      epJsonDigest: envelope.simulationBasis?.epJsonDigest ?? null,
      notes: envelope.compilerWarnings.length,
      compilerWarnings: envelope.compilerWarnings,
    });
  },
});

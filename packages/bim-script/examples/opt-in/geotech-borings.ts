// SPDX-License-Identifier: Apache-2.0
// Run on a model that pins @permitzip/bim-pack-geotech (MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-geotech).
// Places one made-up boring 3 m from the first Showcase hole, corrects a layer in its log, then reads every boring back.
import { civil, defineScript, units, type SoilBoringLog } from "@permitzip/bim-script";

interface Borings {
  readonly borings: readonly { readonly name: string; readonly contacts: readonly { readonly depth: number; readonly above: string; readonly below: string; readonly coverMm: number | null }[] }[];
  readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["geotech.boring", "civil.grading_surface", "slab", "site"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0];
    if (!level) throw new Error("This example needs a level.");
    ctx.note({ publicNote: "Add boring B-3 as logged, then correct where its clay starts." });
    // Synthetic values. Copy a real log as written: its own units, its own datum and every water reading.
    const log: SoilBoringLog = {
      name: "B-3", tiltDeg: 0, collar: { elevation: -0.2, unit: "m", datum: "project" }, depthUnit: "m", totalDepth: 9,
      layers: [
        { top: 0, bottom: 2.4, description: "Made ground, loose silty sand" },
        { top: 2.4, bottom: 9, description: "Firm grey clay", code: "CL" },
      ],
      samples: [{ id: "S1", type: "split spoon", top: 1.5, bottom: 1.95, result: "3-5-7" }],
      water: [{ depth: null, date: "2026-03-05", method: "Open hole, during drilling" }],
      stopped: { reason: "target_depth" },
      source: { document: "Synthetic log B-3, made up for this example" },
    };
    const boring = civil.soilBoring(ctx, { level: level.name, at: { x: units.m(3), y: units.m(-220) }, log });
    civil.reviseSoilBoring(ctx, { boring, log: { ...log, layers: [
      { top: 0, bottom: 2.7, description: "Made ground, loose silty sand" },
      { top: 2.7, bottom: 9, description: "Firm grey clay", code: "CL" },
    ] } });
    const { borings, unreadable } = ctx.read<Borings>("geotech.borings", {});
    ctx.report("Contacts", borings.map((b) => ({ boring: b.name, contacts: b.contacts.map((c) => `${c.above} to ${c.below} at ${c.depth}`) })));
    ctx.report("Borings that can't be read", unreadable);
  },
});

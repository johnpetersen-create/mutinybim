// SPDX-License-Identifier: Apache-2.0
/**
 * A step in a continuous footing, built the way the typical footing step is drawn, and the same change drawn abruptly.
 *
 * WF1 to WF3 come from `building.footingStep`, built as the typical footing step is drawn: the top of footing
 * steps down 16 in. in two risers of 8 in. (a whole 8 in. masonry course each). The higher footing's bottom drops 8 in.
 * twice, the two drops 16 in. apart (twice a drop) and the last 8 in. back from the first riser. The footing between the
 * risers is thicker than T by the 8 in. still to drop, and the lowest is T again with its bottom level with the deepest
 * drop. WF4 and WF5 are two plain footings at the same two tops with no stepped bottom: the higher one's bottom drops
 * 16 in. right at the riser. The `struct.footing_step` check holds both to the same limits and says what is short on
 * the second.
 *
 * The limits are the owner's typical footing step: at most 24 in. a drop, a run of twice the drop, 8 in. back from
 * the riser and a rise of whole 8 in. courses. They are a drafting standard, set for a project in the rule's
 * settings. Nothing here checks bearing, frost depth, reinforcement or the lap of the bars.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server ("run this script"), or
 * `npm run example -- footing-step`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

// Keep this example clear of the Showcase building.
const at = (x: number, y: number) => ({ x: units.ft(1000 + x), y: units.ft(900 + y) });
const inches = (mm: number) => Math.round((mm / 25.4) * 100) / 100;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "A footing step built to the typical footing step, and the same rise drawn abruptly, on a sample away from the building." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });

    // The step: 24 in. strip, 12 in. thick, top of footing 12 in. below the level, stepping down 16 in. in two risers.
    const step = building.footingStep(ctx, {
      level,
      at: at(20, 0),
      towardLowDeg: 0,
      width: units.ft(2),
      thickness: units.in(12),
      highTop: units.in(-12),
      rise: units.in(16),
      mark: "WF1",
      lowMark: "WF3",
    });
    ctx.report("Footing step", { high: step.highId, middle: step.midIds, low: step.lowId, dropsIn: step.dropsMm.map(inches), backFromRiserIn: step.stationsMm.map(inches) });

    // The same rise drawn abruptly: two plain footings at the same two tops.
    building.footing(ctx, { level, at: at(10, 20), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-12), mark: "WF4" });
    building.footing(ctx, { level, at: at(30, 20), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-28), mark: "WF5" });

    const findings = checks.clashes(ctx, { onlyRules: ["struct.footing_step"], scope: "touched" });
    ctx.report("Footing step check", findings.map((f) => ({ footings: f.elementIds, message: f.message })));
    ctx.label("WF1 to WF3 follow the typical footing step; WF4 to WF5 step abruptly and the check says what is short.");
  },
});

// SPDX-License-Identifier: Apache-2.0
/** Separate synthetic support-transfer study shown as recorded reports on G-478.
 * It does not derive equipment ratings or capacity from the visual dock asset. */
import { checks, defineScript, type DockLevellerFixture } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Compare declared dock leveller support transfers." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const fixture: DockLevellerFixture = {
      liftDeg: 12, springNmRad: [1100, 1130], pivotMu: [.1, .2], lipWeightN: [400, 404],
      camThroughDeg: 16, anchorChartEnd: 2, footLimitN: 700, deckSeatLimitN: 910,
      lipSeatLimitN: 230, camLimitN: 550, depth: 6,
    };
    const good = await checks.dockLeveller(fixture);
    const replay = await checks.dockLeveller(fixture, { receipt: good.receipt });
    const short = await checks.dockLeveller({ ...fixture, lipSeatLimitN: 155 });
    const unknown = await checks.dockLeveller({ ...fixture, camThroughDeg: 8 });
    ctx.report("Both seats", { verdict: replay.verdict, reason: replay.reason });
    ctx.report("Lip limit", { verdict: short.verdict, reason: short.reason });
    ctx.report("Cam ends", { verdict: unknown.verdict, reason: unknown.reason });
  },
});

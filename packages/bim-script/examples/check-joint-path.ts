// SPDX-License-Identifier: Apache-2.0
/** Run with npm run example -- check-joint-path --showcase on Showcase sheet G-451.
 * At half travel the boom has turned 45 degrees. The opposite stick turn
 * keeps it facing east, with its far end inside PEG-A. Changes nothing. */
import { checks, defineScript, units } from "@permitzip/bim-script";

const angle = (deg: number) => units.of("angle", deg, "deg");
export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked the jointed arm beside the door on G-451." },
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const arm = parts.find(p => p.mark === "ARM-A");
    if (!arm) {
      ctx.report("Open Showcase", "Use ARM-A beside the door on G-451.");
      return;
    }
    const answer = await checks.move(ctx, {
      kind: "joint-path", partId: arm.id,
      frames: [
        { boom_turn: angle(0), stick_turn: angle(0) },
        { boom_turn: angle(90), stick_turn: angle(-90) },
      ],
    });
    const hit = answer.contacts[0];
    ctx.report("ARM-A", {
      state: answer.state,
      link: hit?.bodyId ?? null,
      meets: parts.find(p => p.id === hit?.obstacleId)?.mark ?? hit?.obstacleId ?? null,
      // One proven overlap. An earlier obstacle may be unreadable.
      atS: hit?.atS ?? null,
      gapAtLeastMm: answer.minimumClearance?.lowerMm ?? null,
      unresolvedCount: answer.unresolved.length,
      firstUnresolved: answer.unresolvedEvidence.slice(0, 3),
    });
  },
});

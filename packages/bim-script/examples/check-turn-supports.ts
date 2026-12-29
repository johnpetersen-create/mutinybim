// SPDX-License-Identifier: Apache-2.0
/**
 * On G-451, the feet of STAND-A run on supports at 100 and 135 mm.
 * The short turn misses POST-A. The long turn reaches it. Unread parts
 * elsewhere in the Showcase can still keep the short turn unproven.
 *
 * Run with `npm run example -- check-turn-supports --showcase`.
 */
import { checks, defineScript, units } from "@permitzip/bim-script";

const angle = (deg: number) => units.of("angle", deg, "deg");

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked the two-height turning stand on G-451." },
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const [stand, low, high] = ["STAND-A", "LOW-A", "HIGH-A"].map((mark) => parts.find((part) => part.mark === mark));
    if (!stand || !low || !high) {
      ctx.report("Open Showcase", "Use STAND-A and its two supports beside DOOR-A on G-451.");
      return;
    }
    const named = (id: string | undefined) => parts.find((part) => part.id === id)?.mark ?? id ?? "Nothing found in the way.";
    const restsOn = [low.id, high.id];
    for (const degrees of [40, 60]) {
      const answer = await checks.move(ctx, {
        kind: "turn", partId: stand.id, localAxis: [0, 0, 1], from: angle(0), to: angle(degrees), restsOn,
      });
      ctx.report(`STAND-A turns ${degrees} degrees on two supports`, {
        state: answer.state, meets: named(answer.contacts[0]?.obstacleId),
        supportsExcused: restsOn.filter(id => answer.coverage.some(row => row.id === id && row.reason.endsWith("; stood-on-and-excused"))).map(named),
        touchingByDeg: answer.contacts[0]?.hiDeg ?? null, unresolvedCount: answer.unresolved.length,
      });
    }
  },
});

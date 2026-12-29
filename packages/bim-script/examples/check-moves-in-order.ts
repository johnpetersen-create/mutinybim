// SPDX-License-Identifier: Apache-2.0
/**
 * A door, a trolley and the door again, in order, on Showcase sheet G-451.
 *
 * DOOR-A opens 50 degrees, TROLLEY-A rolls 2,100 mm through and DOOR-A shuts
 * behind it. Each step sees the parts moved before it where they were left.
 * Then the trolley goes first, and meets the shut door after 760 mm.
 *
 * It changes nothing. The Showcase holds things a check can't read yet, so
 * the good order reads "not-proven" there with no contact found. In a model
 * it can read all of, it reads "clear".
 *
 * Run it: `npm run example -- check-moves-in-order`.
 */
import { checks, defineScript, units, type MoveStepSpec } from "@permitzip/bim-script";

const angle = (deg: number) => units.of("angle", deg, "deg");

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked the door and the trolley on Showcase sheet G-451, in both orders." },
  // A check that hasn't read everything can't say what is in the way.
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const [door, trolley] = ["DOOR-A", "TROLLEY-A"].map((mark) => parts.find((part) => part.mark === mark));
    if (!door || !trolley) {
      ctx.report("Open Showcase", "Use the door and the trolley on G-451 for this check.");
      return;
    }
    const restsOn = ["showcase-moves-floor"];
    const swing = (deg: number): MoveStepSpec => ({ kind: "turn", partId: door.id, localAxis: [0, 0, 1], by: angle(deg), restsOn });
    const roll: MoveStepSpec = { kind: "slide", partId: trolley.id, localAxis: [0, 1, 0], by: units.mm(2100), restsOn };
    const orders: readonly (readonly [string, readonly MoveStepSpec[]])[] = [
      ["Open the door, roll through, shut the door", [swing(50), roll, swing(-50)]],
      ["Roll first", [roll, swing(50)]],
    ];
    for (const [name, steps] of orders) {
      const answer = await checks.move(ctx, { kind: "sequence", steps });
      ctx.report(name, {
        state: answer.state, blockedAt: answer.blockedAt, firstNotClear: answer.firstNotClear,
        steps: answer.steps.map((step) => {
          const hit = step?.contacts[0];
          return step && {
            state: step.state, meets: hit ? parts.find((part) => part.id === hit.obstacleId)?.mark ?? hit.obstacleId : null,
            afterMm: hit && "enterMm" in hit ? hit.enterMm : null, unresolvedCount: step.unresolved.length,
          };
        }),
      });
    }
  },
});

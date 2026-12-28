// SPDX-License-Identifier: Apache-2.0
/** The declared G-451 arm and peg. Only the named boxes are checked.
 * The two rotations cancel, so the stick points east throughout the turn. */
import { checks, defineScript, type TierFixture } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked the declared G-451 arm against its peg." },
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const arm = parts.find(p => p.mark === "ARM-A");
    const peg = parts.find(p => p.mark === "PEG-A");
    if (!arm || !peg) {
      ctx.report("Open Showcase", "Use ARM-A and PEG-A beside the door on G-451.");
      return;
    }
    const x = (peg.position.x - arm.position.x) / 1000;
    const y = (peg.position.y - arm.position.y) / 1000;
    // Dimensions and axes are the G-451 example's. Only the two plan positions are read from the model.
    const fixture: TierFixture = {
      drivers: [{ id: "boom", unit: "deg", range: [0, 90] }],
      joints: [
        { id: "base", parent: -1, kind: "R", axis: 2, at: [0, 0, 0], offset: 0, terms: [{ kind: "direct", driver: 0, factor: 1 }] },
        { id: "elbow", parent: 0, kind: "R", axis: 2, at: [0.48, 0, 0], offset: 0, terms: [{ kind: "direct", driver: 0, factor: -1 }] },
      ],
      // The peg crosses only the end. Split the 240 mm stick so the end box's
      // centre can witness an overlap while the two boxes still cover the link.
      bodies: [
        { id: "stick", frame: 1, center: [0.11, 0, 0.77], half: [0.11, 0.02, 0.05] },
        { id: "stick-tip", frame: 1, center: [0.23, 0, 0.77], half: [0.01, 0.02, 0.05] },
      ],
      obstacles: [{ id: "PEG-A", min: [x - 0.02, y - 0.02, 0], max: [x + 0.02, y + 0.02, 0.96] }],
      requirements: [], maxDepth: 8, maxLeaves: 128,
    };
    const { witness } = await checks.drivenMotion(fixture);
    const { check } = await checks.drivenMotion(fixture, { witness });
    if (check.status === "rejected") {
      ctx.report("Receipt rejected", check.reason);
      return;
    }
    const { verdict, contact } = check.summary;
    ctx.report("Declared stick and peg", {
      verdict, body: contact?.body ?? null, obstacle: contact?.obstacle ?? null, boomRangeDegrees: contact?.at[0] ?? null,
    });
  },
});

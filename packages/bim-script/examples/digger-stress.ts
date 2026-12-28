// SPDX-License-Identifier: Apache-2.0
/**
 * How hard the arm of the digger on Showcase sheet G-453 works: as it stands,
 * with the load far out, and with it held close.
 *
 * The digger's type says how its arm is built (its struct.arm behavior: pins,
 * rams and steel boxes). struct.arm_stress turns that and three angles into the
 * push or pull in each ram and the largest stress in the boom and the stick.
 * The same numbers color the arm when you drive it in a walk.
 *
 * It reads the Showcase and changes nothing. Beam stress, held still, with the
 * load hanging free. Not a rating.
 *
 * Run it: `npm run example -- digger-stress --showcase`.
 */
import { defineScript } from "@permitzip/bim-script";

/** The arm's joints, foot to tip, as the digger names them. */
const JOINTS = ["boom", "stick", "bucket"] as const;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Worked out the stress in DIGGER-1's arm. Changed nothing." },
  reads: { kinds: ["part", "part_type"], calc: ["struct.arm_stress"] },
  parameters: {},
  run(ctx) {
    const digger = ctx.model.ofKind("part").find((part) => part.mark === "DIGGER-1");
    const type = digger && ctx.model.ofKind("part_type").find((candidate) => candidate.id === digger.typeId)?.definition;
    const arm = type?.behaviors?.find((behavior) => behavior.kind === "struct.arm");
    if (!digger || !type || !arm) {
      ctx.report("Open Showcase", "This reads the digger on sheet G-453.");
      return;
    }
    const asPlaced = JOINTS.map((joint) => Number(digger.values?.[joint] ?? type.instanceParams.find((param) => param.name === joint)?.default));
    for (const [name, turns_deg] of [["as placed", asPlaced], ["load far out", [30, -40, -60]], ["load held close", [45, -135, -95]]] as const) {
      const answer = ctx.calc({ calc: "struct.arm_stress", inputs: { arm, turns_deg: [...turns_deg] } });
      if (!answer.ok) throw new Error(answer.reason);
      const value = (key: string) => answer.run.values.find((item) => item.key === key)?.value ?? null;
      const boomShare = value("box_1_share_of_yield");
      const stickShare = value("box_2_share_of_yield");
      const notes = answer.run.issues.map(({ message }) => message).join(" ");
      if (boomShare === null || stickShare === null) {
        ctx.report(`DIGGER-1, ${name}`, { anglesDeg: turns_deg.join(" / "), noReading: notes || "Missing boom or stick stress." });
        continue;
      }
      ctx.report(`DIGGER-1, ${name}`, {
        anglesDeg: turns_deg.join(" / "),
        boomMpa: value("box_1_peak"), stickMpa: value("box_2_peak"), shareOfYield: Math.max(Number(boomShare), Number(stickShare)),
        // Plus pushes, minus pulls.
        liftRamsKn: value("ram_1_push"), stickRamKn: value("ram_2_push"), bucketRamKn: value("ram_3_push"),
        leavesOut: notes,
      });
    }
  },
});

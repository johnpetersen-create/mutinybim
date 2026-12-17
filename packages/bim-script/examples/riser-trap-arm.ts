// SPDX-License-Identifier: Apache-2.0
/**
 * A lavatory's 1¼ in. trap arm as a side branch off a vertical 2 in. riser.
 *
 * A vertical riser has no one height of its own, so a side branch off it
 * that ends on a connector takes that connector's height when the script
 * gives none. The drain then falls at the system's slope back to the riser,
 * and the sanitary tee lands on the riser below the lavatory's waste by that
 * fall. Give no `height` here: a height off the waste's is refused ("route at
 * that height to meet it"), and the refusal says to leave it out.
 *
 * A side branch off a riser that ends on nothing still needs a `height`.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- riser-trap-arm`.
 */
import { building, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
// Clear of the building in the Showcase demo, beside the aav-trap-arm example.
const at = (x: number, y: number) => ({ x: ft(600 + x), y: ft(615 + y) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Route a lavatory's sloped trap arm off a vertical riser without giving it a height." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const sanitary = { id: "riser-trap-arm-san", kind: "sanitary", name: "Sanitary (riser trap arm)" } as const;

    // A wall lavatory; its 1¼ in. p-trap waste faces +y.
    const lav = equipment.place(ctx, { level, type: "builtin:lavatory-wall@1", at: at(0, 0), mark: "LAV-R" });
    // A 2 in. PVC riser 4 ft in front of it, from the floor to 8 ft.
    const riser = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(2), "pvc"), system: sanitary, height: ft(0), points: [at(0, 4), { ...at(0, 4), height: ft(8) }] });

    // The trap arm: off the riser's side, ending on the waste. No height: it takes the waste's,
    // and falls 1/4 in. per ft back to the riser, where the kernel puts the sanitary tee.
    const arm = routes.branch(ctx, {
      trunk: riser.segment(1),
      level,
      domain: "pipe",
      size: routes.pipe(units.in(1.25), "pvc"),
      system: sanitary,
      slope: { rise: units.in(0.25), per: ft(1) },
      points: [at(0, 4), at(0, 0)],
      to: lav.connector("waste"),
    });

    const pipe = ctx.model.find(arm.segment(1));
    if (pipe?.kind !== "run_segment") throw new Error("The trap arm was not made.");
    const z = (p: unknown) => (p as { z: number }).z;
    const [low, high] = [Math.min(z(pipe.start), z(pipe.end)), Math.max(z(pipe.start), z(pipe.end))];
    const tee = ctx.model.ofKind("run_fitting").find((f) => f.host?.segmentId === riser.segment(1));
    ctx.report("riser-trap-arm", {
      riser: riser.segment(1),
      trapArm: arm.segment(1),
      tee: tee ? { id: tee.id, label: tee.label } : null,
      wasteHeightMm: Math.round(high * 10) / 10,
      teeHeightMm: Math.round(low * 10) / 10,
      fallIn: Math.round(((high - low) / 25.4) * 100) / 100,
    });
    ctx.label("LAV-R's trap arm off the 2 in. riser at the waste's height, falling 1/4 in. per ft to the tee");
  },
});

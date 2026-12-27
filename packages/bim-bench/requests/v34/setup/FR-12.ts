import { defineScript, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    equipment.place(ctx, { level: "Level 2", type: "builtin:plumbing-lavatory@1", at: { x: units.ft(10), y: units.ft(4) }, mark: "L-2C" });
    ctx.label("Setup: an unconnected lavatory L-2C on Level 2");
  },
});

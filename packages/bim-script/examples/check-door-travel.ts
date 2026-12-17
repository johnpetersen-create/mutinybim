import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Checked the Showcase hinge door against stationary native solids." },
  run(ctx) {
    ctx.report("HD-1 swing", ctx.partTravelContact("showcase-hinge-door", "swing", 1));
  },
});

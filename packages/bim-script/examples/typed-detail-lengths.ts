/** Match the 1:1 line lengths on Showcase G-024. */
import { defineScript, drafting, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Draw the 150 mm and 204 mm reference lines at full scale." });
    const view = drafting.view(ctx, { name: "Typed detail lengths", scale: 1 });
    drafting.line(ctx, { id: "length-150", view, from: point(0, 0), to: point(150, 0) });
    drafting.line(ctx, { id: "length-204", view, from: point(0, 23), to: point(204, 23) });
    drafting.fitCrop(ctx, view);
  },
});

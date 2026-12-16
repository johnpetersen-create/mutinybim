/** Review a synthetic handling route in the Showcase without editing the model. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["sp-103", "sp-104"], levels: true },
  parameters: {},
  run(ctx) {
    const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    ctx.report("Handling layout", building.materialFlow(ctx, {
      zones: [
        { id: "receive", role: "receiving", spaceId: "sp-103", label: "Receiving example" },
        { id: "process", role: "processing", spaceId: "sp-104", label: "Processing example" },
      ],
      routes: [{ id: "route-01", from: "receive", to: "process", requiresSharedBoundary: true, path: [at(20, 10), at(50, 10)] }],
      equipment: [],
    }));
  },
});

/** Run with npm run example -- storm-layout. All dimensions in mm. */
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Station 0 storm network");
    ctx.note({ publicNote: "Keep both surveyed pipe grades at 0.5% with a 35 mm drop at Station 0." });
    // A clear staging area east of the Showcase buildings.
    const station = 150000;
    civil.layoutStorm(ctx, {
      name: "Station 0",
      structures: [
        { name: "CB1", kind: "catchBasin", x: station - 12000, y: 5000, width: 1200, rim: 1800, sump: 500, orificeDiameter: 150 },
        { name: "MH0", kind: "manhole", x: station, y: 0, width: 1500, rim: 1800 },
        { name: "OF1", kind: "outfall", x: station + 8000, y: 0, width: 1200, rim: 1600 },
      ],
      pipes: [
        { name: "P1", from: "CB1", to: "MH0", diameter: 300, startInvert: 1000, endInvert: 935 },
        { name: "P2", from: "MH0", to: "OF1", diameter: 400, startInvert: 900, endInvert: 860 },
      ],
    });
  },
});

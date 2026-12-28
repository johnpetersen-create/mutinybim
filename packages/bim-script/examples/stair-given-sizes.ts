/**
 * Draws a made-up existing stair at its measured sizes: 9 + 15 risers, 10 in.
 * treads, 4'-0" flights, a 4'-0" landing and 8'-4" between the walls. The gap
 * between the flights is what the walls leave: 8'-4" less two 4'-0" flights.
 * Nothing is stretched to a code minimum; the stair checks report the treads.
 *
 * Run locally with `npm run example -- stair-given-sizes`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true, levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Draw a sample existing stair at the sizes measured on site, and list what the current code would ask for." });
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // 24 risers of 6 in. A trial floor of its own, so the sample never moves a floor the model has.
    const topLevel = building.level(ctx, { name: "Existing stair head", elevation: ft(12), buildingStory: false });

    // Inches, as measured.
    const betweenWalls = 100;
    const width = 48;
    const stairId = building.stair(ctx, {
      id: "existing-stair", level, topLevel,
      form: "u_shape", turn: "left",
      flightRisers: [9, 15], tread: inch(10),
      width: inch(width), landingDepth: ft(4), wellGap: inch(betweenWalls - 2 * width),
      // With `tread` given, `to` only says which way the first flight climbs.
      from: { x: ft(-80), y: ft(-80) }, to: { x: ft(-79), y: ft(-80) },
    });

    const review = checks.buildingCode(ctx, { ids: [stairId] });
    ctx.report("Flights as drawn", review.items.filter((i) => i.values?.tread_in !== undefined).map((i) => ({ flight: i.subject, ...i.values })));
    ctx.report("Under today's code", review.items.filter((i) => i.status === "fail").map((i) => i.message));
    ctx.label("Existing stair at its measured sizes");
  },
});

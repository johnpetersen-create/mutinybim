/** Run locally with `npm run example -- roof-drains`. */
import { building, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(140000 + x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.roof"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Check that four roof planes fall to a common drain and meet at the same perimeter height." });
    const roofLevel = building.level(ctx, { name: "Drainage example roof", elevation: mm(4000), buildingStory: false });

    // A 12 m by 12 m low-slope roof with one drain in the middle. Four slope zones, one per edge,
    // each rising 2 percent away from the drain, so the drain is the low point of every zone.
    const drain = at(6000, 6000);
    const corner = [at(0, 0), at(12000, 0), at(12000, 12000), at(0, 12000)];
    const roofId = building.roof(ctx, {
      id: "roof-to-drain", level: roofLevel, points: corner, thickness: mm(200),
      zones: [
        { points: [corner[0]!, corner[1]!, drain], slopeRise: 0.02, slopeDirectionDeg: 270 },
        { points: [corner[1]!, corner[2]!, drain], slopeRise: 0.02, slopeDirectionDeg: 0 },
        { points: [corner[2]!, corner[3]!, drain], slopeRise: 0.02, slopeDirectionDeg: 90 },
        { points: [corner[3]!, corner[0]!, drain], slopeRise: 0.02, slopeDirectionDeg: 180 },
      ],
    });

    // Read the roof's underside back from just under it (100 mm below the drain), at the drain and 1 m in from the
    // middle of each edge (5 m from the drain).
    const undersideAt = (x: number, y: number) => {
      const { roof } = building.surfacesAt(ctx, { at: at(x, y), level: roofLevel, elevation: mm(3900) });
      return roof?.source.kind === "element" && roof.source.id === roofId ? Math.round(roof.elevationMm) : null;
    };
    ctx.report("Roof underside (mm)", {
      drain: undersideAt(6000, 6000),
      south: undersideAt(6000, 1000), east: undersideAt(11000, 6000), north: undersideAt(6000, 11000), west: undersideAt(1000, 6000),
    });
    ctx.label("Roof with four slope zones falling 2 percent to one drain");
  },
});

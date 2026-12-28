/** Run locally with `npm run example -- roof-opening`. */
import { building, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x + 80000), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.roof", "element_type"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Cut a curb opening and an L-shaped chase, close a wrong cut, and keep the rest open as the roof changes from assembly R1 to R2." });
    const level = building.level(ctx, { name: "Courtyard roof", elevation: mm(5000), buildingStory: false });
    const r1 = building.roofType(ctx, { id: "courtyard-r1", name: "R1", thickness: mm(180) });
    const r2 = building.roofType(ctx, { id: "courtyard-r2", name: "R2", thickness: mm(240), values: { "architecture.assembly_name": "R2 insulated deck" } });
    const roof = building.roof(ctx, {
      id: "courtyard-roof", level, typeId: r1, slopeRise: 0.02, slopeDirectionDeg: 90,
      points: [at(0, 0), at(10000, 0), at(10000, 8000), at(0, 8000)],
      holes: [[at(4000, 3000), at(6000, 3000), at(6000, 5000), at(4000, 5000)]],
    });
    // An opening for a rooftop curb, 1 in clear all round. Its sides are plumb and its size is level, as the curb is.
    building.roofOpening(ctx, { roof, center: at(8000, 1500), width: units.in(50), depth: units.in(38) });
    // Any other shape goes in by its corners: an L-shaped chase for two risers.
    building.roofOpening(ctx, { roof, points: [at(1000, 5000), at(2500, 5000), at(2500, 5600), at(1600, 5600), at(1600, 6500), at(1000, 6500)] });
    // One cut in the wrong place closes by a point in it. The others stay.
    building.roofOpening(ctx, { roof, center: at(8000, 6500), diameter: units.in(14) });
    building.removeOpening(ctx, { host: roof, at: at(8000, 6500) });
    building.setType(ctx, roof, r2);
    const covered = (x: number) => building.surfacesAt(ctx, { level, at: at(x, 4000) }).roof !== null;
    ctx.report("Roof coverage", { courtyardOpen: !covered(5000), deckPresent: covered(2000), openings: building.planArea(ctx, roof).holes.length });
  },
});

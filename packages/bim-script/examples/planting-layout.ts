/**
 * Fill one planting bed at a set spacing, look at the places first, then plant them.
 *
 * `civil.plantingLayout` works on one bed the script names: a landscape bed zone or a slab, here a
 * `civil.groundcover` area with a hole in it. The spacing, the edge setback and the pattern are the script's own;
 * the helper knows no planting rule. Without `create: true` it changes nothing and returns every place.
 *
 * With `create: true` the plants are ordinary `civil.plant` parts carrying the plant schedule's values, so they
 * appear in the schedule. Each id comes from the bed, the plant, the row and the column. Running it again places
 * nothing twice: a place with a plant closer than one spacing reports as taken.
 *
 * Run it: `npm run example -- planting-layout`.
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    plant: { type: "boolean", default: true, label: "Place the plants (off: preview only)" },
  },
  run(ctx, p) {
    ctx.note({ publicNote: "Lay out ornamental grass in an entry bed around a tree and a path." });
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // An L-shaped bed with a hole for a utility box.
    const bed = civil.groundcover(ctx, {
      level, id: "entry-bed", species: "Asiatic jasmine",
      points: [at(0, 0), at(30, 0), at(30, 10), at(12, 10), at(12, 24), at(0, 24)],
      holes: [[at(4, 14), at(8, 14), at(8, 18), at(4, 18)]],
    });
    // One tree already stands in the bed, and a 4 ft path crosses its east end.
    civil.plant(ctx, { species: "foxtail_palm", level, at: at(6, 6), onSlab: bed, id: "entry-palm", mark: "FP-1" });
    const layout = {
      bed,
      plant: { species: "ornamental_grass", plantHeight: ft(3), mark: "MC" },
      spacing: ft(3),
      edgeSetback: ft(1.5),
      pattern: "triangular",
      exclusions: [[at(22, -1), at(26, -1), at(26, 11), at(22, 11)]],
      maxPlants: 100,
      schedule: { container: "#3 Cont." },
    } as const;

    const preview = civil.plantingLayout(ctx, layout);
    ctx.report("Preview", { fits: preview.count, open: preview.open, taken: preview.places.filter((q) => q.status === "taken").map((q) => ({ place: q.id, takenBy: q.takenBy })) });
    if (!p.plant) return;

    const planted = civil.plantingLayout(ctx, { ...layout, create: true });
    const again = civil.plantingLayout(ctx, { ...layout, create: true });
    ctx.report("Planted", { placed: planted.created.length, placedByASecondRun: again.created.length, open: again.open });
  },
});

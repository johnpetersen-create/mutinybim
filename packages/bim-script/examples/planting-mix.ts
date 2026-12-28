/**
 * Fill one bed with three plants by weight, in groups of three, and list them in a plant schedule.
 *
 * `civil.plantingLayout` works out the places for the whole bed at one spacing, then shares them out: each plant gets
 * the whole number nearest its weight. The weights, spacing and group size are the script's own. Nothing here knows
 * which plants grow well together. `scatter` moves each plant up to 6 in. off the grid; the same seed always gives
 * the same places.
 *
 * Run it: `npm run example -- planting-mix`.
 */
import { civil, defineScript, building, units, type CivilPlantingLayoutSpec } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    plant: { type: "boolean", default: true, label: "Place the plants (off: preview only)" },
  },
  run(ctx, p) {
    ctx.note({ publicNote: "Lay out a mixed bed of three plants by weight." });
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const bed = civil.groundcover(ctx, { level, id: "mixed-bed", species: "Mulch", points: [at(0, 0), at(30, 0), at(30, 9), at(0, 9)] });
    const layout: CivilPlantingLayoutSpec = {
      bed,
      mix: [
        { plant: { species: "ornamental_grass", plantHeight: ft(3), mark: "MC" }, weight: 50, schedule: { container: "#3 Cont." } },
        { plant: { species: "tropical_shrub", plantHeight: ft(4), mark: "TS" }, weight: 30, schedule: { container: "#7 Cont." } },
        { plant: { species: "ornamental_grass", plantHeight: ft(1.5), mark: "LG" }, weight: 20, schedule: { botanicalName: "Liriope muscari", commonName: "Lilyturf", container: "#1 Cont." } },
      ],
      groupSize: 3,
      spacing: ft(3),
      edgeSetback: ft(1.5),
      pattern: "square",
      scatter: { distance: ft(0.5), seed: 7 },
    };
    const preview = civil.plantingLayout(ctx, layout);
    ctx.report("Preview", { places: preview.count, mix: preview.mix });
    if (!p.plant) return;
    const planted = civil.plantingLayout(ctx, { ...layout, create: true });
    const again = civil.plantingLayout(ctx, { ...layout, create: true });
    ctx.report("Planted", { placed: planted.created.length, mix: planted.mix, placedByASecondRun: again.created.length });
  },
});

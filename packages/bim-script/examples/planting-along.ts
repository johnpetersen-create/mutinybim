// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- planting-along
 * Plants a row on each side of a bent path, on ground that slopes, then works out the mulch for a bed beside it.
 * The spacing, offsets, mix and depth are the script's own. Nothing here knows which plants suit a site.
 */
import { building, civil, defineScript, units, type CivilPlantingAlongSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Plant both sides of a sample path on sloping ground, and measure the mulch for one bed." });
    const level = building.level(ctx, { name: "Path planting level", elevation: ft(0), buildingStory: false });
    // Ground that rises 4 ft from west to east. It stops at x = 90 ft, short of the path's end.
    const spots = [[-10, -30, 0], [90, -30, 4], [90, 50, 4], [-10, 50, 0]].map(([x = 0, y = 0, z = 0], i) =>
      civil.spotElevation(ctx, { id: ctx.id(`spot-${i}`), role: "grade", basis: "design", level, x: ft(x), y: ft(y), elevation: ft(z) }));
    const ground = civil.buildGradingSurface(ctx, { name: "Path ground", role: "proposed", level, featureLineIds: [], spotElevationIds: spots });

    const row: CivilPlantingAlongSpec = {
      name: "path-row", level, path: [at(0, 0), at(60, 0), at(100, 30)], side: "both", offset: ft(5), spacing: ft(10), endSetback: ft(5), ground: { surface: ground },
      mix: [
        { plant: { species: "ornamental_grass", plantHeight: ft(3), mark: "PG" }, weight: 2 },
        { plant: { species: "tropical_shrub", plantHeight: ft(4), mark: "PS" }, weight: 1 },
      ],
      // A bench stands here.
      exclusions: [[at(22, -8), at(30, -8), at(30, -2), at(22, -2)]],
    };
    const preview = civil.plantingAlong(ctx, row);
    ctx.report("Places left empty", preview.places.filter((p) => p.status !== "open").map((p) => `${p.id}: ${p.status}`));
    const planted = civil.plantingAlong(ctx, { ...row, create: true });
    const again = civil.plantingAlong(ctx, { ...row, create: true });
    ctx.report("Planted", { placed: planted.created.length, mix: planted.mix?.map((m) => `${m.count} ${m.plant}`), placedByASecondRun: again.created.length });

    const bed = civil.groundcover(ctx, { level, id: ctx.id("bed"), species: "Mulch", points: [at(0, 10), at(20, 10), at(20, 19), at(0, 19)] });
    const mulch = civil.mulch(ctx, { beds: [bed], depth: inch(3), extra: 0.1 });
    ctx.report("Mulch", { cubicYards: Number((mulch.volumeM3 / 0.764554857984).toFixed(2)), toOrder: Number((mulch.withExtraM3 / 0.764554857984).toFixed(2)) });
    ctx.label("Path planted on both sides");
  },
});

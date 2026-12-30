/**
 * Whether the walls and floor of a shower carry a membrane in the model, before and after one is added to a wall.
 *
 * Draw a zone on the faces of the shower's walls and say how high the membrane must reach. The read measures what is
 * covered and lists the joints, open edges and pipes for you to look at. Tile is never taken as waterproofing, and
 * covered doesn't mean a product suits, was installed or holds water.
 *
 * Run it: `npm run example -- wet-areas`.
 */
import { building, defineScript, documents, rendering, units } from "@permitzip/bim-script";

const { mm, ft } = units;
const HEIGHT_MM = 2000;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "A-1184", maxLength: 20 },
    source: { type: "text", label: "Where the membrane height comes from", default: "Sample brief: replace with your detail", maxLength: 120 },
  },
  run(ctx, params) {
    ctx.note({ publicNote: "Build a sample shower and list where its walls and floor have no membrane." });
    const level = building.level(ctx, { name: "Wet area sample level", elevation: ft(600) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

    const tile = rendering.defineMaterial(ctx, { id: "project.wet_tile", name: "Sample tile", color: "#c8d4d8" });
    const board = rendering.defineMaterial(ctx, { id: "project.wet_board", name: "Sample board", color: "#dddddd" });
    const membrane = rendering.defineMaterial(ctx, { id: "project.wet_sheet", name: "Sample membrane", color: "#4f8fc0" });
    const studs = rendering.defineMaterial(ctx, { id: "project.wet_studs", name: "Sample studs", category: "framing", color: "#ead9a8" });
    const deck = rendering.defineMaterial(ctx, { id: "project.wet_deck", name: "Sample deck", color: "#bbbbbb" });
    const outside = [{ material: board, thickness: mm(12), function: "substrate" }, { material: studs, thickness: mm(90), function: "structure" }, { material: board, thickness: mm(12), function: "substrate" }];
    const wet = rendering.defineLayerSet(ctx, { id: "project.wet_wall", name: "Sample wall with a membrane", layers: [...outside, { material: membrane, thickness: mm(1), function: "membrane" }, { material: tile, thickness: mm(10), function: "finish" }] });
    const dry = rendering.defineLayerSet(ctx, { id: "project.dry_wall", name: "Sample tiled wall, no membrane", layers: [...outside, { material: tile, thickness: mm(11), function: "finish" }] });
    const base = rendering.defineLayerSet(ctx, { id: "project.wet_floor", name: "Sample floor with a membrane", layers: [{ material: tile, thickness: mm(10), function: "finish" }, { material: membrane, thickness: mm(1), function: "membrane" }, { material: deck, thickness: mm(90), function: "structure" }] });

    // The shower's corner is at 0, 0. Both walls have it on their right, so their exterior is their left.
    const north = building.wall(ctx, { id: "wet-north", level, from: at(-125, 1062.5), to: at(3000, 1062.5), height: mm(2700), thickness: mm(125), label: "North" });
    const west = building.wall(ctx, { id: "wet-west", level, from: at(-62.5, -2000), to: at(-62.5, 1000), height: mm(2700), thickness: mm(125), label: "West" });
    rendering.setFaceMaterials(ctx, [north, west], { exteriorSide: "left" });
    rendering.setLayerSet(ctx, north, dry);
    rendering.setLayerSet(ctx, west, wet);
    const floor = "wet-floor";
    ctx.edit({ type: "create_element", kind: "slab", elementId: floor, levelId: level, size: { thicknessMm: 101 }, placement: { kind: "area", outline: [{ x: 0, y: -2000 }, { x: 3000, y: -2000 }, { x: 3000, y: 1000 }, { x: 0, y: 1000 }] } });
    rendering.setLayerSet(ctx, floor, base);
    ctx.edit({ type: "create_zone", zoneId: "wet-shower", name: "Sample shower", purpose: "code_clearance", outline: { levelId: level, outline: [{ x: 0, y: 0 }, { x: 1500, y: 0 }, { x: 1500, y: 1000 }, { x: 0, y: 1000 }] } });
    // The pipe to the shower head.
    ctx.edit({
      type: "route_run", idPrefix: "wet-arm", levelId: level, domain: "pipe", size: { shape: "pipe", nominalMm: 12.7, material: "copper" }, elevationMm: 1900,
      system: { id: "wet-water", kind: "domestic_cold_water", name: "Sample water" }, points: [{ x: 750, y: 700 }, { x: 750, y: 1062.5 }],
    });

    const tell = (title: string) => {
      for (const a of building.wetAreas(ctx, { areas: [{ id: "wet-shower", height: mm(HEIGHT_MM), source: params.source }] }).areas) {
        ctx.report(title, [...a.walls.map((w) => ({ surface: w.wallId, status: w.status, uncoveredM2: w.uncoveredM2 })), { surface: "floor", status: a.floor.status, uncoveredM2: a.floor.uncoveredM2 }]);
        ctx.report(`${title}: look at`, a.review.map((r) => ({ what: r.kind, ids: r.ids.join(", "), note: r.note })));
      }
    };
    tell("Tile alone on the north wall");
    rendering.setLayerSet(ctx, north, wet);
    tell("With a membrane");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "WET AREAS", discipline: "architecture" });
    documents.placeCalcBlock(ctx, sheet, "architecture.wet_areas", { x: mm(20), y: mm(20) }, { title: "SAMPLE SHOWER", options: { areas: "wet-shower", heightMm: HEIGHT_MM, source: params.source } });
  },
});

/**
 * Crop a saved 3D view in model coordinates.
 *
 * `cropBox: { min, max }` is exact: millimetres or feet from the project's zero, heights included.
 * `fitElements` and `fitRegion` grow the box out to the nearby levels and grid lines instead.
 * The crop leaves the camera alone, so aim it at the new box afterwards.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "A room, and a 3D view of it cropped to the bottom 1.2 m of its south-west corner." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
    building.walls(ctx, { level, points: [at(200, 200), at(210, 200), at(210, 206), at(200, 206)], closed: true, thickness: units.mm(200), height: units.m(3) });
    const view = documents.view3d(ctx, { name: "Room corner", lookFrom: "south_west" });
    documents.setCrop3d(ctx, view, {
      cropBox: { min: { ...at(199.5, 199.5), z: units.m(0) }, max: { ...at(204, 203), z: units.m(1.2) } },
    });
    documents.setCamera3d(ctx, view, { lookFrom: "south_west" });
    ctx.report("Cropped view", { view });
  },
});

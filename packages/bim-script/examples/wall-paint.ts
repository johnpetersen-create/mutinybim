// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- wall-paint
 * With --showcase and showcase set to true, measures office 219 on Showcase A-1116 instead.
 * Coverage, waste and container size below are example inputs. Take the real ones from the product's data sheet.
 */
import { building, cost, defineScript, rendering, units, type FinishRecipe, type FinishRecipeProduct, type WallPaintTakeoff } from "@permitzip/bim-script";

const { m, mm } = units;
const m2 = (value: number) => units.of("area", value, "m2");
const litres = (value: number) => units.of("volume", value, "L");

const primer: FinishRecipeProduct = { product: "Wall primer", coats: 1, coverage: { area: m2(12), volume: litres(1) }, waste: units.of("ratio", 5, "%"), containerVolume: litres(5) };
const topcoat = (product: string): FinishRecipeProduct =>
  ({ product, coats: 2, coverage: { area: m2(10), volume: litres(1) }, waste: units.of("ratio", 10, "%"), containerVolume: litres(5) });
/** The primer is one product in every recipe, so its cans are rounded once. */
const recipe = (id: string, name: string, materialId?: string): FinishRecipe =>
  ({ id, revision: "1", source: "Example inputs, not product data", ...(materialId ? { materialId } : {}), products: [primer, topcoat(name)] });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", default: false, label: "Measure office 219 on Showcase A-1116" } },
  run(ctx, params) {
    const tell = (title: string, takeoff: WallPaintTakeoff) => ctx.report(title, {
      complete: takeoff.complete,
      faces: takeoff.rows.map((r) => ({ room: r.roomNumber, wall: r.wallId, side: r.side, recipe: r.recipeId, gap: r.gap, netM2: r.netArea ? units.in_(r.netArea, "m2") : null })),
      products: takeoff.products.map((p) => ({
        product: p.product, requiredL: p.requiredVolume ? units.in_(p.requiredVolume, "L") : null, containers: p.containers?.count,
        for: p.uses.map((u) => ({ recipe: u.recipeId, netM2: units.in_(u.netArea, "m2") })),
      })),
    });

    if (params.showcase) {
      // 219A and 219B are the two parts of 219. Reading all three would count each wall twice.
      const rooms = ["sp-219a", "sp-219b"];
      const materials = new Set(cost.roomWallFinishes(ctx, { spaceIds: rooms }).rooms.flatMap((r) => r.byMaterial.flatMap((t) => (t.materialId ? [t.materialId] : []))));
      tell("Office 219", cost.wallPaint(ctx, { spaceIds: rooms, recipes: [...materials].map((id) => recipe(id, "Office wall paint", id)) }));
      return;
    }

    ctx.note({ publicNote: "Build two rooms that share a wall to work out the paint each one needs." });
    const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
    const level = building.level(ctx, { name: "Paint level", elevation: m(100) });
    const white = rendering.defineMaterial(ctx, { id: "project.paint_white", name: "Paint, white", category: "finish", color: "#f4f1ea" });
    const green = rendering.defineMaterial(ctx, { id: "project.paint_green", name: "Paint, green", category: "finish", color: "#8fae93" });
    const size = { level, height: mm(3000), thickness: mm(200) };
    const shell = building.walls(ctx, { ...size, closed: true, points: [at(0, 0), at(7, 0), at(7, 4), at(0, 4)] });
    rendering.setMaterial(ctx, [1, 2, 3, 4].map((n) => shell.element(n)), white);
    // Drawn south to north, so the washroom is on its left.
    const shared = building.wall(ctx, { ...size, from: at(3, 0), to: at(3, 4) });
    rendering.setFaceMaterials(ctx, shared, { exterior: green, interior: white, exteriorSide: "left" });
    building.door(ctx, { wall: shared, along: m(1), width: mm(900), height: mm(2100) });
    const washroom = building.spaceInWalls(ctx, { level, inside: at(1, 2), number: "101", name: "Washroom" });
    const office = building.spaceInWalls(ctx, { level, inside: at(5, 2), number: "102", name: "Office" });

    const options = {
      spaceIds: [washroom, office],
      recipes: [recipe("white", "Eggshell, white", "project.paint_white"), recipe("green", "Eggshell, green", "project.paint_green"), recipe("accent", "Eggshell, dark blue")],
    };
    const first = cost.wallPaint(ctx, options);
    tell("Every wall face", first);
    // One face of one room, in a color the model doesn't show yet.
    tell("The office's east wall in the accent color", cost.wallPaint(ctx, { ...options, faces: [{ wallId: shell.element(2), spaceId: office, recipeId: "accent" }] }));

    building.window(ctx, { wall: shell.element(2), along: m(2), width: mm(1500), height: mm(1200), sill: mm(900) });
    const review = cost.wallPaintReview(first, cost.wallPaint(ctx, options));
    ctx.report("After a window is added to the east wall", { status: review.status, faces: review.rows.map((r) => ({ wall: r.wallId, side: r.side, change: r.change })) });
  },
});

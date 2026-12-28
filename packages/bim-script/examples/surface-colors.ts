/**
 * A 3D view in color and in gray, side by side on a sheet.
 *
 * One red wall and one blue wall stand on a floor. A shaded 3D view prints
 * them in the colors the 3D editor shows. The second view asks for gray
 * instead (`surfaceColors: "gray"`): each wall is as light or dark as its own
 * color, so the two still differ. A black and white print does the same to the
 * first view.
 *
 * Run it: `npm run example -- surface-colors`, or paste it to an assistant
 * connected to the MutinyBIM tool server ("run this script").
 */
import { building, defineScript, documents, rendering, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Clear of the Showcase campus.
const at = (x: number, y: number) => ({ x: ft(1900 + x), y: ft(2200 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const floor = building.floor(ctx, { level, points: [at(0, 0), at(16, 0), at(16, 10), at(0, 10)], thickness: inch(6), id: "color-floor" });
    const walls = ([["red", "#c03020", 3, 4], ["blue", "#2050c0", 7, 8]] as const).map(([name, color, y, height]) => {
      const material = rendering.defineMaterial(ctx, { id: `project.sample_${name}`, name: `Sample paint, ${name}`, color, category: "wall" });
      const wall = building.wall(ctx, { id: `wall-${name}`, level, from: at(2, y), to: at(14, y), thickness: inch(8), height: ft(height) });
      rendering.setMaterial(ctx, [wall], material);
      return wall;
    });

    const sheet = documents.sheet(ctx, { number: "A-954", name: "Surface colors", discipline: "architecture" });
    const views = (["material", "gray"] as const).map((surfaceColors, i) => {
      const view = documents.view3d(ctx, { name: `Walls, ${surfaceColors}`, lookFrom: "south_west", projection: "orthographic", showCropBox: false, fitElements: [floor, ...walls] });
      documents.setView(ctx, view, { visualStyle: "shaded_edges", surfaceColors, discipline: "architecture" });
      documents.place(ctx, sheet, view, { x: units.mm(230 + 330 * i), y: units.mm(300) }, 24);
      return view;
    });
    documents.renderSheet(ctx, sheet, { label: "Walls in color and in gray", maxPx: 1400 });
    ctx.report("Surface colors", { views, walls });
    ctx.note({ publicNote: "A red wall and a blue wall in two shaded 3D views, one in color and one in gray." });
    ctx.label("Shaded 3D views in color and in gray");
  },
});

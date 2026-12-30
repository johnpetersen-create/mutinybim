// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- finish-assembly
 * Works out a wall finish and a tiled floor from two recipes, then adds a window and changes a recipe.
 * Every coverage, waste and package here is made up. Use your product's data sheet and name it as the source.
 */
import { building, cost, defineScript, units, type FinishAssemblyLine } from "@permitzip/bim-script";

const { m, mm } = units;
const percent = (v: number) => units.of("ratio", v, "%");
const squareMetres = (v: number) => units.of("area", v, "m2");

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Work out a sample wall finish and tiled floor from two recipes with made-up coverage." });
    const level = building.level(ctx, { name: "Finish recipe level", elevation: m(200) });
    const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(5, 0), thickness: mm(120), height: m(3) });
    building.door(ctx, { wall, along: m(1), width: m(1), height: m(2) });
    const floor = building.floor(ctx, { level, points: [at(0, 0), at(5, 0), at(5, 4), at(0, 4)], thickness: mm(150) });

    const source = "Made up for this example";
    const wallLines: FinishAssemblyLine[] = [
      { component: "board", name: "Wall board", driver: { kind: "face", faces: 2 }, covers: squareMetres(3), package: "sheet", waste: percent(10), source },
      { component: "bead", name: "Corner bead at openings", driver: { kind: "opening_edges", edges: ["head", "jambs", "sill"] }, times: 2, covers: m(2.5), package: "length", waste: percent(5), source },
      // Nobody has said what a pail covers, so no count is given.
      { component: "primer", name: "Primer", driver: { kind: "face", faces: 2 }, waste: percent(0), source },
    ];
    const tell = (title: string, revision: string, lines: readonly FinishAssemblyLine[]) => {
      const got = cost.finishAssembly(ctx, { recipes: [
        { id: "wall-finish", revision, lines, elementIds: [wall] },
        { id: "tiled-floor", revision: "A", elementIds: [floor], lines: [
          { component: "tile", name: "Floor tile", driver: { kind: "face" }, covers: squareMetres(1.2), package: "box", waste: percent(10), source },
          { component: "mortar", name: "Thin-set mortar", driver: { kind: "face" }, covers: squareMetres(6), package: "bag", waste: percent(5), source },
          { component: "edge-joint", name: "Joint at the edges", driver: { kind: "outline" }, covers: m(9), package: "tube", waste: percent(5), source },
        ] },
      ] });
      ctx.report(title, got.purchases.map((p) => `${p.name} (${p.recipes.map((r) => `${r.id} ${r.revision}`).join(", ")}): ${p.installed.toFixed(2)} ${p.unit} installed, ${p.packages === null ? "no coverage stated" : `${p.packages} ${p.packageName}`}`));
    };
    tell("With one door", "A", wallLines);
    building.window(ctx, { wall, along: m(3.5), width: m(1), height: m(1), sill: m(1) });
    tell("With a window added", "A", wallLines);
    tell("With a second coat of primer", "B", wallLines.map((l) => (l.component === "primer" ? { ...l, times: 2 } : l)));
    ctx.label("Finish recipes worked out on a wall and a floor");
  },
});

// SPDX-License-Identifier: Apache-2.0
/**
 * Experimental shop files for a steel beam with a single plate at each end. NOT FOR FABRICATION.
 *
 * The beam and columns come from the model. The plate, bolts and weld do not, so the script states them all with where
 * they came from. The sizes below are made up to show the files. Nobody designed them, and no strength is checked.
 *
 * Run it: `npm run example -- shear-plate-fabrication`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "column", "element_type"] },
  parameters: {},
  run(ctx) {
    const { ft, in: inch } = units;
    ctx.note({ publicNote: "Synthetic beam, columns and connection. Not designed and not for fabrication." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const at = (x: number) => ({ x: ft(1900 + x), y: ft(700) });

    // 1. The steel, as any script models it. The columns are turned so their flanges face the beam.
    const column = (x: number, mark: string) => building.column(ctx, { level, at: at(x), section: "W10X33", grade: "A992", height: ft(14), rotationDeg: 90, mark });
    const [startColumn, endColumn] = [column(0, "C1"), column(20, "C2")];
    const beam = building.beam(ctx, { level, from: at(0), to: at(20), section: "W18X35", grade: "A992", baseOffset: ft(12), mark: "B1" });

    // 2. The connection, every size stated. A missing or contradictory one is refused and no file is written.
    const report = structural.exportShearPlateFabrication(ctx, {
      beam, startColumn, endColumn,
      source: "Synthetic example. No engineer, calculation or standard supports it.",
      columnFace: "flange",
      plateSide: { x: 0, y: 1 },
      plate: { thickness: inch(7 / 16), width: inch(5), height: inch(9), grade: "A36", topBelowBeamTop: inch(3) },
      bolts: { diameter: inch(3 / 4), hole: inch(13 / 16), grade: "A325", length: inch(2), rows: 3, pitch: inch(3), verticalEdge: inch(1.5), lineFromColumn: inch(3), firstBelowBeamTop: inch(4.5) },
      weld: { type: "fillet_both_sides", size: inch(5 / 16) },
      beamEndGap: inch(0.5),
      drawingUnits: "feet_inches",
      paper: "ANSI-B",
    });

    // 3. What was made, what was checked and what wasn't.
    ctx.report("Status", `${report.status}. ${report.note}`);
    ctx.report("Pieces", report.pieces);
    ctx.report("Checks", report.checks.map((c) => c.check));
    ctx.report("Warnings", report.warnings);
    ctx.report("Not covered", report.notCovered);
    ctx.label("B1: shear plate files, NOT FOR FABRICATION");
  },
});

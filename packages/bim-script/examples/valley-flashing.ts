// SPDX-License-Identifier: Apache-2.0
/**
 * A flashing woven into a roof's finish isn't a clash with the roof.
 *
 * Two roofs meet in a valley. A bent sheet, VF-1, runs up it inside the
 * roofs' thickness, on both of them. The clash check reads a part against
 * the roof's underside where each piece of it is, so VF-1 clears both roofs
 * though its low end is far below its middle. ST-9, a square tube on the
 * same line, starts in the roofs' thickness too, but falls a little more
 * than the valley: only its low end comes out of the underside, and that is
 * a hard clash with both.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- valley-flashing`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { mm } = units;
// Far from the Showcase campus and the other examples.
const X0 = 958_000;
const Y0 = 646_000;
const SIDE = 6000;
/** Rise per run of each roof: 6 in 12. */
const RISE = 0.5;
const THICK = 200;
const at = (x: number, y: number) => ({ x: mm(X0 + x), y: mm(Y0 + y) });
type Section = readonly (readonly [number, number])[];
/** A solid up the valley line (x = y) from the part's point, `run` mm along each axis, falling `extra` mm more than the valley. */
const upValley = (run: number, section: Section, extra = 0) =>
  parts.pieceAlong({ x: mm(0), y: mm(0), z: mm(0) }, { x: mm(run), y: mm(run), z: mm(run * RISE + extra) }, section.map(([u, v]) => [mm(u), mm(v)] as const));

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.roof", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "valley-flashing-level", name: "Valley flashing example level", elevation: mm(4000), buildingStory: false });
    const corner = { low: at(0, 0), high: at(SIDE, SIDE) };
    building.roof(ctx, { id: "valley-north", level, form: "shed", thickness: mm(THICK), slopeRise: RISE, slopeDirectionDeg: 90, points: [corner.low, corner.high, at(0, SIDE)] });
    building.roof(ctx, { id: "valley-east", level, form: "shed", thickness: mm(THICK), slopeRise: RISE, slopeDirectionDeg: 0, points: [corner.low, at(SIDE, 0), corner.high] });

    // Each wing leans with its roof: this much up, square to the valley line, for each mm out from it.
    const lean = (RISE / Math.SQRT2) * Math.cos(Math.atan(RISE / Math.SQRT2));
    const wing = (out: number): Section => out < 0 ? [[out, -out * lean], [0, 0], [0, 1], [out, -out * lean + 1]] : [[0, 0], [out, out * lean], [out, out * lean + 1], [0, 1]];
    const tube: Section = [[-25, -25], [25, -25], [25, 25], [-25, 25]];
    const type = (typeId: string, familyName: string, typeName: string, geometry: readonly ReturnType<typeof upValley>[]) => ({
      typeId,
      definition: {
        familyName, typeName, category: "generic" as const, typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [...geometry],
        symbol: [{ kind: "line" as const, from: [0, 0] as [number, number], to: [3000, 3000] as [number, number] }], tagFields: ["mark"], source: { kind: "script" as const, key: "valley-flashing" },
      },
    });
    ctx.edit({
      type: "save_part_types", label: "A valley flashing and a tube that dips below the roof",
      types: [
        type("example.valley-flashing", "Valley flashing", "24 in, 1 mm sheet", [upValley(5000, wing(-300)), upValley(5000, wing(300))]),
        type("example.valley-tube", "Square tube", "50 mm", [upValley(4000, tube, 100)]),
      ],
    });
    // Heights are above the level. The roofs' underside at (500, 500) is 250 mm up, and at (1000, 1000) it is 500.
    const flashing = equipment.place(ctx, { level, type: "example.valley-flashing", at: at(500, 500), height: mm(250 + 170), mark: "VF-1" });
    equipment.setClass(ctx, { parts: flashing, classId: "arch.roof_part" });
    const dips = equipment.place(ctx, { level, type: "example.valley-tube", at: at(1000, 1000), height: mm(500 - 30), mark: "ST-9" });

    const hits = (id: string) => checks.clashes(ctx, { ids: [id], types: ["hard"], involving: true }).flatMap((f) => f.elementIds.filter((e) => e !== id)).sort();
    ctx.report("Hard clashes", { "VF-1 in the roofs' thickness": hits(flashing.id), "ST-9 out of the underside at its low end": hits(dips.id) });
    ctx.note({ publicNote: "Lay a valley flashing in the thickness of two sloped roofs, beside a tube whose low end comes out under them, and check both." });
    ctx.label("A valley flashing that clears both roofs, and a tube that doesn't");
  },
});

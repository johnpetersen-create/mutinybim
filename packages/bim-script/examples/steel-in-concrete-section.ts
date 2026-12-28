// SPDX-License-Identifier: Apache-2.0
/**
 * Show the steel cast in a footing in a 3/4 in. section.
 *
 * A section fills the concrete it cuts in one gray. Steel cast in it draws
 * over that fill when the model knows it is embedded: bars
 * (`building.rebarMat`), base plates with anchor rods (`anchorage.assembly`)
 * and parts classed `struct.cast_in_part` with `equipment.setClass` (a tie, a
 * hairpin, an embedded plate, wire mesh).
 *
 * - What the cut goes through draws solid, with nothing to turn on.
 * - `documents.setView(ctx, section, { embeddedBeyond: true })` also outlines
 *   what runs on past the cut inside the concrete, as far as the section looks.
 *
 * Both draw at medium or fine detail and 1:32 (3/8" = 1'-0") or larger, so a
 * 1/4 in. building section isn't filled with bar ends. Hiding the class,
 * the Structure category or the element in a view hides it there too.
 *
 * The same cut prints three times: at 3/4 in. with the outlines, at 3/4 in.
 * without them, and at 1/4 in. Every size is typed here. Nothing is designed
 * or checked against a load or a code.
 *
 * Run it: `npm run example -- steel-in-concrete-section`.
 */
import { anchorage, building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;
/** Far from anything else in the model. */
const at = (xIn: number, yIn: number) => ({ x: ft(-700 + xIn / 12), y: ft(-300 + yIn / 12) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: {},
  notes: { publicNote: "One footing with bars, a tie and anchor rods in it, cut at 3/4 in. and at 1/4 in." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const footing = building.footing(ctx, { level, at: at(0, 0), width: inch(36), depth: inch(36), thickness: inch(24), mark: "F1" });
    const bars = building.rebarMat(ctx, { level, at: at(0, 0), xLength: inch(30), yLength: inch(30), xCount: 3, yCount: 3, spacing: inch(12), diameter: inch(0.5), lower: "y", bottomCenter: inch(-21), clearGap: inch(0), mark: "FB" });
    const plate = anchorage.assembly(ctx, {
      level, at: at(0, 0), support: footing,
      plate: { width: inch(16), depth: inch(12), thickness: inch(1), holeDiameter: inch(1), mark: "BP1" },
      rods: { diameter: inch(0.75), length: inch(18), embedment: inch(12), mark: "AR1", pattern: { nx: 2, ny: 2, spacingX: inch(10), spacingY: inch(6) } },
    });

    // A tie drawn as a part. Its class says it is cast in the concrete; without it the footing's fill covers it.
    const tie = parts.part("Tie", { type: "12 x 14 in.", category: "generic", hosting: "free" });
    for (const y of [-5.75, 5.75]) tie.box({ length: inch(0.5), width: inch(0.5), height: inch(14) }, { y: inch(y) });
    for (const base of [0, 13.5]) tie.box({ length: inch(0.5), width: inch(11), height: inch(0.5) }, { base: inch(base) });
    ctx.edit({ type: "save_part_types", label: "Tie", types: [{ typeId: "example.tie", definition: tie.build() }] });
    const placed = equipment.place(ctx, { level, type: "example.tie", at: at(0, 0), height: inch(-17), mark: "T1" });
    equipment.setClass(ctx, { parts: placed, classId: "struct.cast_in_part" });

    // South to north through the plate's east rods, looking west past the tie and one set of bars.
    const sheet = documents.sheet(ctx, { number: "S-953", name: "Steel cast in a footing" });
    const section = (name: string, scale: number, embeddedBeyond: boolean, x: number) => {
      const view = documents.sectionView(ctx, {
        name, from: at(5, -30), to: at(5, 36), direction: 1, depth: ft(1.5), scale, discipline: "structure",
        crop: { from: { x: ft(0), y: ft(-2.5) }, to: { x: ft(5.5), y: ft(1) } },
      });
      documents.setView(ctx, view, { detailLevel: "medium", embeddedBeyond, categoryOverrides: { "struct.cast_in_part": { halftone: false } } });
      documents.place(ctx, sheet, view, { x: mm(x), y: mm(300) });
      return view;
    };
    const detail = section("Footing detail, steel past the cut outlined", 16, true, 150);
    section("Footing detail, cut steel only", 16, false, 380);
    section("The same cut in a building section", 48, true, 560);

    // Leaders end on the steel itself, cut or past the cut.
    const label = (element: string, x: number, y: number) => documents.tag(ctx, { view: detail, element, template: "mark", at: { x: ft(x), y: ft(y) } });
    label(plate, 4.4, 0.6);
    label(placed.id, 4.6, -0.8);
    const cutBar = bars[2];
    if (cutBar) label(cutBar, 4.6, -1.5);

    ctx.report("Steel in the section", { embeddedBeyond: documents.viewSettings(ctx, detail).embeddedBeyond, bars: bars.length, plate: plate, tie: placed.id });
    ctx.label("One footing cut at 3/4 in. with its steel, and at 1/4 in.");
  },
});

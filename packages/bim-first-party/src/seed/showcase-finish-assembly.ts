// SPDX-License-Identifier: Apache-2.0
import { areaText, finishAssemblyTakeoff, measuredRuns, unitSystemOf, type Command, type FinishAssemblyTakeoff, type FinishBuildUp, type FinishRecipeLine, type ModelState } from "@permitzip/bim-kernel";
import { PAVILION_GROUP, placed } from "./showcase-project-materials";

/** A-1176 (#215): a finish recipe on the south wall with door D107 in it, and one on the A-501 pavilion's terrace, as `cost.finishAssembly` reads them. */
export const FINISH_ASSEMBLY_SHEET = "sheet-a1176";
const PLAN = "view-a1176-plan", SOURCE = "Made up for this sheet";
const M2_PER_FT2 = 0.3048 ** 2;
const line = (component: string, name: string, driver: FinishRecipeLine["driver"], covers: number | null, packageName: string, wasteRatio: number): FinishRecipeLine =>
  ({ component, name, driver, wasteRatio, source: SOURCE, packageName, ...(covers === null ? {} : { coversPerPackage: covers }) });

const WALLS: FinishBuildUp = {
  id: "Wall finish, one face", revision: "A",
  lines: [
    line("board", "Board", { kind: "face" }, 32 * M2_PER_FT2, "sheets", 0.1),
    line("bead", "Bead round the door", { kind: "opening_edges", edges: ["head", "jambs"] }, 8 * 0.3048, "lengths", 0.05),
    line("primer", "Primer", { kind: "face" }, null, "pails", 0),
  ],
};
const TERRACE: FinishBuildUp = {
  id: "Terrace tile", revision: "B",
  lines: [
    line("tile", "Tile", { kind: "face" }, 10 * M2_PER_FT2, "boxes", 0.1),
    line("mortar", "Mortar", { kind: "face" }, 60 * M2_PER_FT2, "bags", 0.05),
    line("joint", "Joint at the edges", { kind: "outline" }, 30 * 0.3048, "tubes", 0.05),
  ],
};

export function readShowcaseFinishes(model: ModelState): FinishAssemblyTakeoff {
  return finishAssemblyTakeoff(model.elements, [
    { recipe: WALLS, elementIds: ["w-l1-s-main"] },
    { recipe: TERRACE, elementIds: ["a501-terrace"] },
  ]);
}

export function showcaseFinishAssembly(model: ModelState): readonly Command[] {
  const got = readShowcaseFinishes(model), units = unitSystemOf(model);
  if (got.notMeasured.length) throw new Error(`Showcase: ${JSON.stringify(got.notMeasured)}`);
  const row = (p: FinishAssemblyTakeoff["purchases"][number]) => ({ runs: [
    { text: `${p.name}: `, bold: true },
    ...(p.unit === "m2" ? [{ text: areaText(p.installed * 1e6, units) }] : measuredRuns`${p.installed * 1000}`),
    { text: ` installed. ${p.packages === null ? "Nobody has said what a package covers, so none are counted." : `${p.packages} ${p.packageName} with waste.`}` },
  ] });
  return [
    {
      type: "create_view", viewId: PLAN, name: "Terrace finish recipe plan", viewType: "floor_plan", crop: { min: placed(-1.5, -3), max: placed(17, 7.5) },
      props: { level: "Level 1", discipline: "architecture", scale: 128, detailLevel: "fine", groupDisplay: { [PAVILION_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: FINISH_ASSEMBLY_SHEET, number: "A-1176", name: "FINISH RECIPES", discipline: "architecture", group: "Architectural", sortOrder: 1176, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1176-plan", sheetId: FINISH_ASSEMBLY_SHEET, viewId: PLAN, center: { x: 98, y: 75 }, scale: 128 },
    {
      type: "create_text_note", itemId: "note-a1176", ownerId: FINISH_ASSEMBLY_SHEET, at: { x: 22, y: 150 }, width: 300, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "TWO FINISH RECIPES", bold: true }] },
        ...[WALLS, TERRACE].flatMap((r) => [
          { runs: [{ text: `${r.id}, revision ${r.revision}`, bold: true }, { text: r === WALLS ? " (the south wall with door D107, sheet A-101)" : " (the terrace above)" }] },
          ...got.purchases.filter((p) => p.recipes.some((x) => x.id === r.id)).map(row),
        ]),
        { runs: [{ text: "Coverage, waste and packages are made up. Joints, laps and patterns aren't laid out." }] },
        { runs: [{ text: "cost.finishAssembly worked this out when the Showcase was built. Run it again after an edit." }] },
      ],
    } as Command,
  ];
}

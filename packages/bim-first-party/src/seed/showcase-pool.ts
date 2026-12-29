// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { POOL_SHEET_ID } from "@permitzip/bim-pack-civil";

/** C-136: a pool with a sloping floor, steps, a bench and a ledge, in its own hidden group south-east of the campus. Every size is made up. */
const FT = 304.8, IN = 25.4;
// Leave the entire cut east of C-126’s slope plan so its section title points back to the pool plan.
const EAST = 3600, NORTH = 1450;
const ft = (n: number) => n * FT;
const at = (x: number, y: number) => ({ x: ft(EAST + x), y: ft(NORTH + y) });
const TILE = "architecture.ceramic_tile";

export const POOL_SHOWCASE = { sheet: "sheet-c136-pool", pool: "c136-pool" } as const;
const { sheet, pool } = POOL_SHOWCASE;
const PLAN = "view-c136-plan", SECTION = "view-c136-section", GROUP = "group-c136";

export function showcasePool(): readonly Command[] {
  return [
    { type: "create_group", groupId: GROUP, name: "C-136 Pool", defaultVisibility: "hide" },
    commandSchema.parse({
      type: "civil.layout_pool", poolId: pool, name: "Terrace pool", levelId: "L1", copingTopMm: 0, waterBelowMm: 5 * IN,
      outline: [at(0, 0), { ...at(40, 0), radiusMm: ft(5) }, { ...at(40, 20), radiusMm: ft(5) }, at(0, 20)],
      depthLine: { from: at(0, 0), to: at(1, 0) },
      depths: [{ alongMm: 0, depthMm: ft(3.5) }, { alongMm: ft(14), depthMm: ft(3.5) }, { alongMm: ft(28), depthMm: ft(8) }, { alongMm: ft(40), depthMm: ft(8) }],
      features: [
        { kind: "steps", name: "Entry steps", side: 3, fromMm: ft(6), lengthMm: ft(8), treads: [{ runMm: ft(1), depthMm: 9 * IN }, { runMm: ft(1), depthMm: 18 * IN }, { runMm: ft(1), depthMm: 27 * IN }], materialId: TILE },
        { kind: "bench", name: "Bench", side: 0, fromMm: ft(16), lengthMm: ft(12), treads: [{ runMm: 18 * IN, depthMm: 20 * IN }], materialId: TILE },
        { kind: "ledge", name: "Sun ledge", side: 2, fromMm: ft(25), lengthMm: ft(9), treads: [{ runMm: ft(5), depthMm: 10 * IN }], materialId: TILE },
      ],
      finishMm: 0.5 * IN, floorMaterialId: TILE, wallMaterialId: TILE,
      coping: { widthMm: ft(1), thicknessMm: 2 * IN, overhangMm: 1.5 * IN, materialId: "architecture.limestone" },
      deck: { widthMm: ft(5), thicknessMm: 4 * IN, materialId: "civil.concrete_sidewalk" },
    }),
    { type: "assign_elements_to_group", ids: [pool, ...["floor", "walls", "f1", "f2", "f3", "coping", "deck"].map((part) => `${pool}-${part}`)], groupId: GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Terrace pool plan", viewType: "floor_plan", crop: { min: at(-8, -8), max: at(48, 28) },
      props: { level: "Level 1", discipline: "civil", scale: 120, groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["grids"] },
    },
    {
      type: "create_view", viewId: SECTION, name: "Terrace pool section", viewType: "section", crop: { min: { x: 0, y: ft(-9.5) }, max: { x: ft(56), y: ft(1.5) } },
      props: { scale: 120, detailLevel: "fine", cutFill: "material", discipline: "civil", groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["grids"], section: { start: at(-8, 8), end: at(48, 8), direction: 1, depthMm: ft(12) } },
    },
    { type: "create_sheet", sheetId: sheet, number: "C-136", name: "POOL LAYOUT", discipline: "civil", group: "Civil", sortOrder: 136, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c136-plan", sheetId: sheet, viewId: PLAN, center: { x: 98, y: 66 } },
    { type: "place_viewport", viewportId: "vp-c136-section", sheetId: sheet, viewId: SECTION, center: { x: 98, y: 152 } },
    {
      type: "create_text_note", itemId: "note-c136", ownerId: sheet, at: { x: 24, y: 192 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "ONE POOL, EIGHT ELEMENTS", bold: true }] },
        { runs: [{ text: "The pool keeps its outline and depths and is the water. Its floor and wall finish, steps, bench, ledge, coping and deck are elements of their own, each worked out from the pool. Change the pool and the drawings and table follow." }] },
        { runs: [{ text: "Every size is made up. The shell, the ground, the water systems and pool codes aren't covered. Run the example pool, or call civil.pool(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-c136-pool", sheetId: sheet, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Pool quantities", subjectId: pool, title: "TERRACE POOL QUANTITIES (LIVE)", calc: { template: POOL_SHEET_ID } },
    },
  ];
}

// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * S-544 (#386): the structural part check. A post-tensioning tendon, PT-1,
 * runs past two tie rods. It goes through TR-1 and runs 6 in. on center from
 * TR-2. A reinforcing cage, CG-2, stands inside the pier it names as its host.
 *
 * A clash check limited to `structural_parts` finds one thing: PT-1 and TR-1.
 * The ordinary clash check starts from services and equipment, so it lists
 * neither. That is why the check is asked for by name.
 *
 * Synthetic, in its own group, shown only on S-544.
 */

const FT = 304.8;
const IN = 25.4;
const SPACING = 6 * IN;
const X0 = 700_000;
const Y0 = 600_000;
const at = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Y0 + y * FT });

export const STRUCTURAL_PART_CLASH_IDS = { tendon: "s544-tendon", through: "s544-rod-1", clear: "s544-rod-2", pier: "s544-pier", cage: "s544-cage" } as const;
export const STRUCTURAL_PART_CLASH_SHEET = "sheet-s544-structural-parts";
export const STRUCTURAL_PART_CLASH_GROUP = "group-s544-structural-parts";
const PLAN = "view-s544-plan";
const SECTION = "view-s544-section";

type Solid = PartTypeDefinition["geometry"][number];
const rod = (axis: "x" | "z", length: number, x = 0, y = 0): Solid => ({ kind: "cylinder", center: [x, y, axis === "z" ? length / 2 : 0], radius: IN / 2, height: length, axis });

export function showcaseStructuralPartClashes(): readonly Command[] {
  const ids = STRUCTURAL_PART_CLASH_IDS;
  const show = { [STRUCTURAL_PART_CLASH_GROUP]: "show" as const };
  const place = (partId: string, mark: string, familyName: string, geometry: Solid[], half: readonly [number, number], x: number, y: number, offsetMm: number): Command => ({
    type: "place_part", partId, typeId: `type-${partId}`, levelId: "L1", mark, position: at(x, y), offsetMm: Math.round(offsetMm), rotationDeg: 0,
    partType: {
      familyName, typeName: mark, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry,
      symbol: [{ kind: "rect", center: [0, 0], size: [half[0] * 2, half[1] * 2] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase" },
    },
  });
  const tag = (view: string, elementId: string, x: number, y: number): Command => ({
    type: "add_drawing_item", itemId: `tag-${view}-${elementId}`, ownerId: view, shape: "tag", points: [{ x: Math.round(x), y: Math.round(y) }], tag: { elementId, template: "mark", leader: false, mask: true },
  });
  const planTag = (id: string, x: number, y: number) => { const p = at(x, y); return tag(PLAN, id, p.x, p.y); };
  const all = Object.values(ids);
  return [
    { type: "create_group", groupId: STRUCTURAL_PART_CLASH_GROUP, name: "S-544 Structural Parts", description: "A tendon through a tie rod, and a cage in its pier, shown only on S-544.", defaultVisibility: "hide" },
    place(ids.pier, "PR-2", "Concrete pier", [{ kind: "box", center: [0, 0, 2 * FT], size: [2 * FT, 2 * FT, 4 * FT] }], [FT, FT], 0, 0, 0),
    place(ids.cage, "CG-2", "Pier cage", ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([x, y]) => rod("z", 42 * IN, x * 9 * IN, y * 9 * IN)), [9.5 * IN, 9.5 * IN], 0, 0, 3 * IN),
    place(ids.tendon, "PT-1", "Tendon", [rod("x", 10 * FT)], [5 * FT, IN / 2], 8, 0, 3 * FT),
    place(ids.through, "TR-1", "Tie rod", [rod("z", 8 * FT)], [IN / 2, IN / 2], 6, 0, 0),
    place(ids.clear, "TR-2", "Tie rod", [rod("z", 8 * FT)], [IN / 2, IN / 2], 10, SPACING / FT, 0),
    { type: "set_element_class", elementIds: all, classId: "struct.framing_part" },
    { type: "set_cast_in", partIds: [ids.cage], hostId: ids.pier },
    { type: "assign_elements_to_group", groupId: STRUCTURAL_PART_CLASH_GROUP, ids: all },
    {
      type: "create_view", viewId: PLAN, name: "Structural Parts Plan", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(15, 3) },
      props: { level: "Level 1", scale: 24, discipline: "structure", groupDisplay: show },
    },
    {
      type: "create_view", viewId: SECTION, name: "Section Along PT-1", viewType: "section", crop: { min: { x: 0, y: -FT }, max: { x: 18 * FT, y: 10 * FT } },
      props: {
        scale: 24, discipline: "structure", groupDisplay: show,
        section: { start: at(-3, -1.5), end: at(15, -1.5), depthMm: Math.round(4 * FT), direction: 1, referencingViewId: PLAN, showInDisciplines: ["structure"] },
      },
    },
    planTag(ids.pier, 0, 1.4), planTag(ids.tendon, 8, 0.5), planTag(ids.through, 6, -0.6), planTag(ids.clear, 10, 1.1),
    tag(SECTION, ids.through, 9.9 * FT, 7 * FT), tag(SECTION, ids.clear, 13.9 * FT, 7 * FT), tag(SECTION, ids.tendon, 11 * FT, 3.5 * FT), tag(SECTION, ids.pier, 3 * FT, 4.6 * FT),
    { type: "create_sheet", sheetId: STRUCTURAL_PART_CLASH_SHEET, number: "S-544", name: "STRUCTURAL PART CLASHES", discipline: "structure", group: "Structural", sortOrder: 399.544 },
    { type: "place_viewport", viewportId: "vp-s544-plan", sheetId: STRUCTURAL_PART_CLASH_SHEET, viewId: PLAN, center: { x: 190, y: 330 } },
    { type: "place_viewport", viewportId: "vp-s544-section", sheetId: STRUCTURAL_PART_CLASH_SHEET, viewId: SECTION, center: { x: 190, y: 160 } },
    {
      type: "create_text_note", itemId: "note-s544", ownerId: STRUCTURAL_PART_CLASH_SHEET, at: { x: 400, y: 110 }, width: 300, textSize: 3,
      paragraphs: [
        { runs: [{ text: "STRUCTURAL PART CHECK (structural_parts)", bold: true }] },
        { runs: [{ text: "1. TENDON PT-1 RUNS THROUGH TIE ROD TR-1. THE CHECK NAMES THE PAIR ONCE, WITH HOW FAR THEY OVERLAP." }] },
        { runs: measuredRuns`2. PT-1 PASSES TR-2 ${{ sizeMm: SPACING }} ON CENTER. THE TWO SOLIDS DO NOT TOUCH.` },
        { runs: [{ text: "3. CAGE CG-2 NAMES PIER PR-2 AS THE CONCRETE IT IS CAST INTO AND STAYS INSIDE IT, SO THEY MAY OVERLAP. A CAGE THAT COMES OUT IS REPORTED." }] },
        { runs: [{ text: "4. THE CHECK RUNS WHEN IT IS ASKED FOR. AN ORDINARY CLASH CHECK STARTS FROM SERVICES AND EQUIPMENT AND LISTS NONE OF THESE." }] },
        { runs: [{ text: "5. IT FINDS OVERLAPS ONLY. IT DOES NOT CHECK CONCRETE COVER, BAR SPACING OR STRENGTH. SYNTHETIC, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}

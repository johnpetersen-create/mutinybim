// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, planAutoTags, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * E-106 separates two drafting questions. The power detail shows an
 * isolated panel with its working space. Mechanical and structural plans
 * show the same pair of campus girders. Reuse the actual girders so the
 * comparison adds no structural loads, unsupported ends or steel to IFC.
 */
const FT = 304.8;
const X0 = 520_000;
const Y0 = -520_000;
const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

export const DISCIPLINE_LABELS_GROUP = "group-e106-discipline-labels";
export const DISCIPLINE_LABELS_SHEET = "sheet-e106-discipline-labels";
export const DISCIPLINE_LABELS_PANEL = "e106-lp";
export const DISCIPLINE_LABELS_VIEWS = { power: "view-e106-power", mechanical: "view-e106-mechanical", framing: "view-e106-framing", every: "view-e106-every", everyLabeled: "view-e106-every-labeled" } as const;
const PANEL_TYPE = "builtin:panelboard-125-208-1ph@3";
const WALLS = ["e106-w-s", "e106-w-e", "e106-w-n", "e106-w-w"] as const;

/** The test panel and three discipline views. */
export function showcaseDisciplineLabelsRoom(): readonly Command[] {
  const panelType = builtinPartType(PANEL_TYPE)?.definition as PartTypeDefinition | undefined;
  if (!panelType) throw new Error(`showcase: E-106 needs the Electrical add-on's ${PANEL_TYPE}`);
  const [south, east, north, west] = WALLS;
  const sw = at(0, 0), se = at(14, 0), ne = at(14, 10), nw = at(0, 10);
  const walls = [[south, sw, se], [east, se, ne], [north, ne, nw], [west, nw, sw]] as const;
  // G2-B2 and G2-B3 run along grid B on Level 2, from x=18 ft to x=34 ft.
  const bay = { min: { x: 14 * FT, y: 8 * FT }, max: { x: 38 * FT, y: 20 * FT } };
  const referencePlan = (viewId: string, name: string, discipline: string, reference: { showReferenceDisciplines: string[]; referenceLabels?: string[] } = { showReferenceDisciplines: [] }): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: bay,
    props: {
      level: "Level 2", scale: 32, discipline, ...reference,
      hiddenCategories: ["rooms", "grids", "doors_windows", "opening_tags", "run_labels", "space_labels", "part_marks",
        "duct", "duct_fitting", "pipe", "air_terminal", "equipment", "insulation", "electrical_devices", "lighting_fixtures", "electrical_equipment"],
    },
  });
  return [
    { type: "create_group", groupId: DISCIPLINE_LABELS_GROUP, name: "E-106 Electrical room", description: "A working-space detail shown only on E-106.", defaultVisibility: "hide" },
    ...walls.map(([id, start, end]): Command => ({
      type: "create_element", elementId: id, kind: "wall", levelId: "L2",
      placement: { kind: "line", start, end },
      size: { thicknessMm: Math.round(6 * 25.4), heightMm: Math.round(9 * FT) },
    })),
    // On the north wall's inside face, door facing south into the room: its working space is in front of it.
    {
      type: "place_part", partId: DISCIPLINE_LABELS_PANEL, typeId: PANEL_TYPE, partType: panelType, levelId: "L2",
      position: { x: at(4, 0).x, y: at(0, 10).y - Math.round(3 * 25.4) }, offsetMm: Math.round(48 * 25.4), rotationDeg: 180, mark: "LP-E106",
      host: { kind: "wall_face", elementId: "e106-w-n", stationMm: Math.round(10 * FT), side: 1 },
    },
    { type: "assign_elements_to_group", groupId: DISCIPLINE_LABELS_GROUP, ids: [...WALLS, DISCIPLINE_LABELS_PANEL] },
    {
      type: "create_view", viewId: DISCIPLINE_LABELS_VIEWS.power, name: "E-106 Power", viewType: "floor_plan",
      crop: { min: at(-18, -13), max: at(32, 23) },
      props: { level: "Level 2", scale: 96, discipline: "electrical", groupDisplay: { [DISCIPLINE_LABELS_GROUP]: "show" } },
    },
    referencePlan(DISCIPLINE_LABELS_VIEWS.mechanical, "E-106 Mechanical", "mechanical"),
    referencePlan(DISCIPLINE_LABELS_VIEWS.framing, "E-106 Framing", "structure"),
    // Every trade for reference (#408): its geometry alone, then with the structure's sizes asked for.
    referencePlan(DISCIPLINE_LABELS_VIEWS.every, "E-106 Mechanical, all trades for reference", "mechanical", { showReferenceDisciplines: ["all"] }),
    referencePlan(DISCIPLINE_LABELS_VIEWS.everyLabeled, "E-106 Same, with structure's labels", "mechanical", { showReferenceDisciplines: ["all"], referenceLabels: ["structure"] }),
  ];
}

/** The panel's tag on the power plan, by the placement documents.autoTag uses; the sheet with the three plans. */
export function showcaseDisciplineLabelsSheet(model: ModelState): readonly Command[] {
  const view = DISCIPLINE_LABELS_VIEWS.power;
  const plan = planAutoTags(model, view, { categories: ["equipment"], idPrefix: "tag-e106", onlyElementIds: new Set([DISCIPLINE_LABELS_PANEL]), leader: "always" });
  if (plan.items.length !== 1) throw new Error(`showcase: E-106 panel left untagged: ${plan.skipped.map((s) => `${s.elementId} (${s.reason})`).join("; ")}`);
  const crossing = plan.items.flatMap((i) => i.crosses === undefined ? [] : [i.crosses]);
  if (crossing.length > 0) throw new Error(`showcase: E-106 panel tag sits on ${crossing.flat().join(", ")}`);
  return [
    { type: "batch_documents", label: "Tag E-106 panel", commands: plan.items.map((item) => ({ type: "add_drawing_item", itemId: item.itemId, ownerId: view, shape: "tag", points: [item.at], tag: item.tag })) },
    { type: "create_sheet", sheetId: DISCIPLINE_LABELS_SHEET, number: "E-106", name: "TAGS AND REFERENCE LABELS", discipline: "electrical", group: "Electrical", sortOrder: 507 },
    { type: "place_viewport", viewportId: "vp-e106-power", sheetId: DISCIPLINE_LABELS_SHEET, viewId: DISCIPLINE_LABELS_VIEWS.power, center: { x: 118, y: 230 } },
    { type: "place_viewport", viewportId: "vp-e106-mechanical", sheetId: DISCIPLINE_LABELS_SHEET, viewId: DISCIPLINE_LABELS_VIEWS.mechanical, center: { x: 355, y: 230 } },
    { type: "place_viewport", viewportId: "vp-e106-framing", sheetId: DISCIPLINE_LABELS_SHEET, viewId: DISCIPLINE_LABELS_VIEWS.framing, center: { x: 625, y: 230 } },
    { type: "place_viewport", viewportId: "vp-e106-every", sheetId: DISCIPLINE_LABELS_SHEET, viewId: DISCIPLINE_LABELS_VIEWS.every, center: { x: 355, y: 90 } },
    { type: "place_viewport", viewportId: "vp-e106-every-labeled", sheetId: DISCIPLINE_LABELS_SHEET, viewId: DISCIPLINE_LABELS_VIEWS.everyLabeled, center: { x: 625, y: 90 } },
    {
      type: "create_text_note", itemId: "note-e106", ownerId: DISCIPLINE_LABELS_SHEET, at: { x: 60, y: 340 }, width: 600, textSize: 3.5,
      paragraphs: [
        { runs: [{ text: "TAGS AND REFERENCE LABELS ON DISCIPLINE PLANS", bold: true }] },
        { runs: [{ text: "POWER     THE PANEL TAG SITS CLEAR OF THE NEC 110.26 WORKING SPACE LABEL." }] },
        { runs: [{ text: "MECHANICAL AND FRAMING     BOTH PLANS SHOW CAMPUS GIRDERS G2-B2 AND G2-B3. ONLY THE FRAMING PLAN PRINTS THEIR SIZES." }] },
        { runs: [{ text: "ALL TRADES FOR REFERENCE     showReferenceDisciplines: all BRINGS IN THE OTHER TRADES WITHOUT THEIR SIZES. referenceLabels: structure PRINTS THEM." }] },
      ],
    },
  ];
}

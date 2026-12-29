// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, fillPoints, mixPoints, type Command, type Vec2 } from "@permitzip/bim-kernel";
import { LANDSCAPE_PART_TYPE_ID, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, SITE_PLANT_SCHEDULE } from "@permitzip/bim-pack-civil";

/** C-128: one bed planted with three plants by weight, as `civil.plantingLayout` places a mix. */
const FT = 304.8;
const at = (x: number, y: number): Vec2 => ({ x: (1000 + x) * FT, y: (-2200 + y) * FT });
export const PLANTING_MIX_SHEET = "sheet-c128-mix";
export const PLANTING_MIX_BED = "c128-bed";
const PLAN = "view-c128-plan", LIST = "view-c128-plants";
const OUTLINE = [at(0, 0), at(28, 0), at(28, 8), at(12, 8), at(12, 16), at(0, 16)];
const SPACING_FT = 4, SETBACK_FT = 2, GROUP = 3;
const SCATTER_FT = 0.75, SEED = 7;
/** Weights and sizes are made up for the drawing. */
const MIX = [
  { key: "MX-1", weight: 50, typeId: LANDSCAPE_PART_TYPE_ID.ornamentalGrass, heightFt: 3, botanical: "Muhlenbergia capillaris", common: "Pink Muhly Grass", container: "#3 Cont." },
  { key: "MX-2", weight: 30, typeId: LANDSCAPE_PART_TYPE_ID.tropicalShrub, heightFt: 4, botanical: "Philodendron bipinnatifidum", common: "Split-Leaf Philodendron", container: "#7 Cont." },
  { key: "MX-3", weight: 20, typeId: LANDSCAPE_PART_TYPE_ID.ornamentalGrass, heightFt: 1.5, botanical: "Liriope muscari", common: "Lilyturf", container: "#1 Cont." },
] as const;

export function showcasePlantingMix(): readonly Command[] {
  const fill = fillPoints({ outline: OUTLINE, spacingMm: SPACING_FT * FT, setbackMm: SETBACK_FT * FT, pattern: "square", scatter: { distanceMm: SCATTER_FT * FT, seed: SEED }, maxPoints: 120 });
  if (!fill.ok) throw new Error(`Showcase: ${fill.problem}`);
  const mixed = mixPoints(fill.points, MIX, GROUP);
  if (!mixed.ok) throw new Error(`Showcase: ${mixed.problem}`);
  const plants = fill.points.map((p, i) => ({ id: `${PLANTING_MIX_BED}-mix-r${p.row + 1}c${p.column + 1}`, at: p.at, key: mixed.keys[i] }));
  const groupId = "c128-mixed-planting";
  return [
    {
      type: "create_element", kind: "slab", elementId: PLANTING_MIX_BED, levelId: "L1", classId: "civil.site_surface", size: { thicknessMm: 150 },
      placement: { kind: "area", outline: OUTLINE }, values: { mark: "MIXED BED", "material.id": "civil.groundcover" },
    },
    ...MIX.flatMap((kind): Command[] => {
      const its = plants.filter((p) => p.key === kind.key);
      const ids = its.map((p) => p.id);
      const partType = builtinPartType(kind.typeId)?.definition;
      if (!partType) throw new Error(`Showcase: the type ${kind.typeId} is missing.`);
      return [
        ...its.map((p): Command => ({ type: "place_part", partId: p.id, typeId: kind.typeId, partType, levelId: "L1", discipline: "civil", position: p.at, offsetMm: 0, rotationDeg: 0, mark: kind.key, values: { plant_height: kind.heightFt * FT } })),
        { type: "set_element_class", elementIds: ids, classId: SITE_LAYOUT_CLASS.plant },
        {
          type: "set_element_values", elementIds: ids,
          values: {
            [SITE_LAYOUT_PARAM.botanicalName]: kind.botanical, [SITE_LAYOUT_PARAM.commonName]: kind.common, [SITE_LAYOUT_PARAM.plantCategory]: "shrub",
            [SITE_LAYOUT_PARAM.plantHeightFt]: kind.heightFt, [SITE_LAYOUT_PARAM.plantQuantity]: 1, [SITE_LAYOUT_PARAM.plantContainer]: kind.container,
          },
        },
      ];
    }),
    // Keep membership independent of editable marks. The project schedule on C-104 still includes these plants.
    { type: "create_group", groupId, name: "C-128 Mixed bed plants" },
    { type: "assign_elements_to_group", ids: plants.map((plant) => plant.id), groupId },
    {
      type: "create_view", viewId: PLAN, name: "Mixed planting plan", viewType: "floor_plan", crop: { min: at(-2, -2), max: at(30, 18) },
      props: { level: "Level 1", scale: 64, discipline: "civil", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "run_labels"] },
    },
    {
      type: "create_view", viewId: LIST, name: "Mixed bed plant schedule", viewType: "schedule",
      props: {
        discipline: "civil",
        scheduleV2: {
          ...SITE_PLANT_SCHEDULE, name: "MIXED BED PLANT SCHEDULE", itemize: false, filters: [...SITE_PLANT_SCHEDULE.filters, { path: "group_id", op: "equals", value: groupId }],
          columns: SITE_PLANT_SCHEDULE.columns.filter((c) => !("path" in c) || ![SITE_LAYOUT_PARAM.plantQuantity, SITE_LAYOUT_PARAM.landscapeRole, SITE_LAYOUT_PARAM.plantCategory].some((path) => path === c.path)),
        },
      },
    },
    { type: "create_sheet", sheetId: PLANTING_MIX_SHEET, number: "C-128", name: "MIXED PLANTING BED", discipline: "civil", group: "Civil", sortOrder: 128, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c128-plan", sheetId: PLANTING_MIX_SHEET, viewId: PLAN, center: { x: 98, y: 75 } },
    { type: "place_viewport", viewportId: "vp-c128-plants", sheetId: PLANTING_MIX_SHEET, viewId: LIST, center: { x: 230, y: 190 } },
    {
      type: "create_text_note", itemId: "note-c128", ownerId: PLANTING_MIX_SHEET, at: { x: 22, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "ONE BED, THREE PLANTS BY WEIGHT", bold: true }] },
        { runs: [{ text: `${plants.length} places are shared ${MIX.map((k) => k.weight).join(" / ")}: ${MIX.map((k, i) => `${mixed.counts[i] ?? 0} of ${k.key}`).join(", ")}. Plants of one kind stand in groups of up to ${GROUP}.` }] },
        { runs: [{ text: `Each plant stands up to ${SCATTER_FT * 12} in. off the ${SPACING_FT} ft grid, set by seed ${SEED}: the same seed gives the same places.` }] },
        { runs: [{ text: "Each plant is its own element. The schedule counts the ones placed." }] },
        { runs: [{ text: "The plants, weights and spacing are made up. Nothing here checks that they grow well together. Run the example planting-mix, or call civil.plantingLayout(ctx, spec)." }] },
      ],
    },
  ];
}

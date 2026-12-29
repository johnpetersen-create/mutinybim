// SPDX-License-Identifier: Apache-2.0
import { insetPlanOutline, type Command, type ModelState } from "@permitzip/bim-kernel";
import { MASSING_COMPARE_SHEET_ID, MASSING_FIT_SHEET_ID, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, evaluateMassingComparison, evaluateMassingFit, massingCompareSheetOptions, massingFitSheetOptions, type MassingCompareInput, type MassingFitInput } from "@permitzip/bim-pack-civil";

/**
 * C-121: three massing options on one lot, each a stack of ordinary slabs in a
 * group of its own (what `building.stackFloors` writes): a bar, an L and a
 * podium with a tower. Each option has a live massing fit block
 * (`civil.massing_fit`): every time the sheet draws or prints it checks the
 * option's slabs against the lot's zoning envelope again, so moving, adding or
 * deleting a floor, or editing the lot or its setback zone, shows on the
 * sheet. The tower breaks the height cap; the sheet says by how much and the
 * slabs are drawn as asked, not trimmed. The lot sits far from the campus and
 * its zoning figures are made up.
 */
export const MASSING_SHEET = "sheet-c121";
export const MASSING_LOT = "massing-lot";
export const MASSING_LOT_SETBACK = "massing-lot-setback";
export const MASSING_OPTIONS = ["massing-opt-bar", "massing-opt-l", "massing-opt-tower"] as const;

const FT = 304.8;
const X0 = 1_400_000;
const Y0 = -1_000_000;
const THICK = 300;
const P = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const TABLE = "Synthetic zoning table for the Showcase massing lot (made-up figures)";

interface Band { readonly storeys: number; readonly use: string; readonly floorToFloorFt: number; readonly insetFt?: number }
interface Option { readonly id: (typeof MASSING_OPTIONS)[number]; readonly name: string; readonly outline: readonly { x: number; y: number }[]; readonly bands: readonly Band[] }

/** The same three options as the massing-bar, massing-l and massing-podium-tower examples. */
const OPTIONS: readonly Option[] = [
  { id: "massing-opt-bar", name: "Option A: bar", outline: rect(20, 30, 180, 90), bands: [{ storeys: 1, use: "retail", floorToFloorFt: 16 }, { storeys: 3, use: "residential", floorToFloorFt: 11 }] },
  {
    id: "massing-opt-l", name: "Option B: L",
    outline: [P(15, 20), P(175, 20), P(175, 95), P(115, 95), P(115, 60), P(15, 60)],
    bands: [{ storeys: 1, use: "retail", floorToFloorFt: 15 }, { storeys: 4, use: "residential", floorToFloorFt: 11 }],
  },
  {
    id: "massing-opt-tower", name: "Option C: podium and tower", outline: rect(15, 18, 185, 98),
    bands: [{ storeys: 2, use: "retail", floorToFloorFt: 16 }, { storeys: 5, use: "residential", floorToFloorFt: 11, insetFt: 25 }],
  },
];

/** The controls every option is checked against: height 75 ft, coverage 60%, FAR as stored on the lot (2.0). */
export function massingFitInput(groupId: string): MassingFitInput {
  return {
    parcelId: MASSING_LOT, groupId, display: "imperial",
    controls: {
      maxHeightMm: { value: 75 * FT, source: TABLE + ", maximum height", verified: true },
      maxFar: { fromParcel: true, verified: true },
      maxCoveragePct: { value: 60, source: TABLE + ", maximum lot coverage", verified: true },
    },
    targetGrossMm2: 40_000 * FT * FT,
  };
}

/** The lot (200 × 120 ft, FAR 2.0 stored on it), its setback zone and the three options' slabs, each option in a group hidden by default. */
export function showcaseMassingOptions(): readonly Command[] {
  const commands: Command[] = [
    { type: "create_zone", zoneId: MASSING_LOT, name: "Massing lot M-1", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "L1", outline: rect(0, 0, 200, 120), topMm: 75 * FT } },
    { type: "set_element_values", elementIds: [MASSING_LOT], values: { [SITE_LAYOUT_PARAM.parcelNumber]: "LOT-M1", [SITE_LAYOUT_PARAM.maxFar]: 2 } },
    { type: "create_zone", zoneId: MASSING_LOT_SETBACK, name: "Massing lot M-1 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "L1", outline: rect(10, 15, 190, 100), topMm: 75 * FT } },
    { type: "set_element_values", elementIds: [MASSING_LOT, MASSING_LOT_SETBACK], values: { [SITE_LAYOUT_PARAM.massingStudy]: MASSING_LOT } },
  ];
  for (const option of OPTIONS) {
    commands.push({ type: "create_group", groupId: option.id, name: option.name, defaultVisibility: "hide" });
    const ids: string[] = [];
    let atMm = 0;
    let storey = 0;
    let top: readonly { x: number; y: number }[] = option.outline;
    for (const band of option.bands) {
      const inset = insetPlanOutline(option.outline, (band.insetFt ?? 0) * FT);
      if (!inset.ok) throw new Error(`Showcase C-121 ${option.name}: ${inset.message}`);
      top = inset.points;
      for (let s = 0; s < band.storeys; s++) {
        storey++;
        const id = `${option.id}-s${storey}`;
        ids.push(id);
        commands.push({
          type: "create_element", elementId: id, levelId: "L1", kind: "slab", placement: { kind: "area", outline: inset.points.map((p) => ({ ...p })) },
          baseOffsetMm: Math.round(atMm), size: { thicknessMm: THICK }, values: { [SITE_LAYOUT_PARAM.massingStudy]: MASSING_LOT, "struct.occupancy": band.use }, label: `${option.name}: storey ${storey} (${band.use})`,
        });
        atMm += band.floorToFloorFt * FT;
      }
    }
    const roof = `${option.id}-roof`;
    ids.push(roof);
    commands.push(
      { type: "create_element", elementId: roof, levelId: "L1", kind: "slab", placement: { kind: "area", outline: top.map((p) => ({ ...p })) }, baseOffsetMm: Math.round(atMm), size: { thicknessMm: THICK }, values: { [SITE_LAYOUT_PARAM.massingStudy]: MASSING_LOT, "struct.occupancy": "struct.roof_ordinary" }, label: `${option.name}: roof` },
      { type: "assign_elements_to_group", groupId: option.id, ids },
    );
  }
  return commands;
}

/** What each option is expected to show, so a seed change that moves an option across the envelope fails here, not on the sheet. */
const EXPECTED: Readonly<Record<(typeof MASSING_OPTIONS)[number], "inside" | "outside">> = { "massing-opt-bar": "inside", "massing-opt-l": "inside", "massing-opt-tower": "outside" };

/** The sheet: a 3D view of each option over its live massing fit block. */
export function showcaseMassingOptionsSheet(model: ModelState): readonly Command[] {
  for (const id of MASSING_OPTIONS) {
    const fit = evaluateMassingFit(model, massingFitInput(id), { complete: true, holdsAll: () => true });
    if ("refused" in fit) throw new Error(`Showcase C-121: ${fit.refused}`);
    if (fit.envelope !== EXPECTED[id]) throw new Error(`Showcase C-121 ${id}: expected ${EXPECTED[id]}, read ${fit.envelope}: ${[...fit.reasons, ...fit.breaches.map((b) => b.message)].join(" ")}`);
  }
  const sheetId = MASSING_SHEET;
  const note = (id: string, x: number, y: number, width: number, size: number, text: string, bold = false): Command => ({
    type: "create_text_note", itemId: "c121-" + id, ownerId: sheetId, at: { x, y }, width, textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  const commands: Command[] = [
    { type: "create_sheet", sheetId, number: "C-121", name: "MASSING OPTIONS IN THE ZONING ENVELOPE", discipline: "civil", group: "Civil", sortOrder: 61 },
    note("title", 45, 42, 760, 6, "LOT M-1   /   Three massing options, each checked against the zoning envelope", true),
    note("scope", 45, 60, 760, 3.2, "Each option is ordinary floor slabs, tagged with their use, in a group of its own, written by building.stackFloors. The blocks below check each option again every time the sheet draws or prints: setbacks, height, lot coverage and FAR, against a 40,000 sf target. An option that breaks the envelope is drawn as asked and the block says by how much."),
  ];
  OPTIONS.forEach((option, i) => {
    const viewId = `view-c121-${i + 1}`;
    const x = 45 + i * 255;
    commands.push(
      {
        type: "create_view", viewId, name: `${option.name}, 3D`, viewType: "three_d", crop: { min: P(-10, -10), max: P(210, 130) },
        props: { scale: 400, discipline: "architecture", groupDisplay: { [option.id]: "show" } },
      },
      { type: "set_3d_crop_box", viewId, box: { center: { ...P(100, 60), z: 45 * FT }, halfSize: { x: 105 * FT, y: 65 * FT, z: 50 * FT }, rotationDeg: 0 } },
      { type: "place_viewport", viewportId: `vp-c121-${i + 1}`, sheetId, viewId, center: { x: x + 115, y: 150 }, scale: 400, title: "none" },
      note(`label-${i + 1}`, x, 215, 230, 3.5, option.name.toUpperCase(), true),
      {
        type: "add_field_block", itemId: `c121-fit-${i + 1}`, sheetId, at: { x, y: 228 }, textSize: 1.8,
        block: { template: "Massing fit", title: `${option.name.toUpperCase()} (LIVE FROM ITS SLABS)`, subjectId: option.id, calc: { template: MASSING_FIT_SHEET_ID, options: { ...massingFitSheetOptions(massingFitInput(option.id)).options, display: "model" } } },
      },
    );
  });
  commands.push(note("replay", 45, 560, 760, 3.2, "Made-up zoning figures for the Showcase. Run the massing-bar, massing-l and massing-podium-tower examples to write the same options from a script, each on its own branch."));
  return commands;
}

/** C-138: the same three options in one live table (`civil.massing_compare`). */
export const MASSING_COMPARE_SHEET = "sheet-c138";

/** The comparison every row is worked from: the three options, the same controls and target as C-121. */
export function massingCompareInput(): MassingCompareInput {
  const { parcelId, display, controls, targetGrossMm2 } = massingFitInput(MASSING_OPTIONS[0]);
  return { parcelId, groupIds: [...MASSING_OPTIONS], display, ...(controls !== undefined ? { controls } : {}), ...(targetGrossMm2 !== undefined ? { targetGrossMm2 } : {}) };
}

/** The sheet: one live table comparing the three C-121 options, read again from their slabs every time it draws. */
export function showcaseMassingComparisonSheet(model: ModelState): readonly Command[] {
  const cmp = evaluateMassingComparison(model, massingCompareInput(), { complete: true, holdsAll: () => true });
  if ("refused" in cmp) throw new Error(`Showcase C-138: ${cmp.refused}`);
  for (const row of cmp.rows) {
    const id = row.groupId as (typeof MASSING_OPTIONS)[number];
    if (row.envelope !== EXPECTED[id]) throw new Error(`Showcase C-138 ${id}: expected ${EXPECTED[id]}, read ${row.envelope}.`);
  }
  const sheetId = MASSING_COMPARE_SHEET;
  const note = (id: string, x: number, y: number, width: number, size: number, text: string, bold = false): Command => ({
    type: "create_text_note", itemId: "c138-" + id, ownerId: sheetId, at: { x, y }, width, textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  return [
    { type: "create_sheet", sheetId, number: "C-138", name: "MASSING OPTIONS COMPARED", discipline: "civil", group: "Civil", sortOrder: 138 },
    note("title", 45, 42, 760, 6, "LOT M-1   /   The three massing options of C-121, side by side", true),
    note("scope", 45, 60, 760, 3.2, "One live table, one row per option, read again from each option's slabs every time the sheet draws or prints (civil.compareMassing in a script). Every row is that option's own massing fit against the same lot, setback zone and controls: gross floor area, storeys, height, lot coverage, pass or fail, and the breach furthest over its limit. Units and cost read not available here, with the reason. Nothing is ranked."),
    {
      type: "add_field_block", itemId: "c138-compare", sheetId, at: { x: 45, y: 90 }, textSize: 2,
      block: { template: "Massing options compared", title: "MASSING OPTIONS COMPARED (LIVE FROM THEIR SLABS)", subjectId: MASSING_LOT, calc: { template: MASSING_COMPARE_SHEET_ID, options: { ...massingCompareSheetOptions(massingCompareInput()).options, display: "model" } } },
    },
    // The same three options in 3D beside the table, each in its own view (the groups are hidden everywhere else).
    ...OPTIONS.flatMap((option, i): Command[] => {
      const viewId = `view-c138-${i + 1}`;
      const x = 215 + i * 195;
      return [
        {
          type: "create_view", viewId, name: `${option.name}, 3D (compared)`, viewType: "three_d", crop: { min: P(-10, -10), max: P(210, 130) },
          props: { scale: 400, discipline: "architecture", groupDisplay: { [option.id]: "show" } },
        },
        { type: "set_3d_crop_box", viewId, box: { center: { ...P(100, 60), z: 45 * FT }, halfSize: { x: 105 * FT, y: 65 * FT, z: 50 * FT }, rotationDeg: 0 } },
        { type: "place_viewport", viewportId: `vp-c138-${i + 1}`, sheetId, viewId, center: { x: x + 90, y: 160 }, scale: 400, title: "none" },
        note(`label-${i + 1}`, x, 235, 180, 3.5, option.name.toUpperCase(), true),
      ];
    }),
    note("replay", 45, 560, 760, 3.2, "Made-up zoning figures for the Showcase. Each option is drawn in 3D with its own fit on C-121. Run the massing-compare example to read the same table from a script, with units and cost from your own pro forma assumptions."),
  ];
}

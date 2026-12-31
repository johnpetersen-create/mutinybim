// SPDX-License-Identifier: Apache-2.0
import { assetRegisterScheduleDefinition, withAssetCare, WARRANTY_START_PARAM, type AssetCareInput, type Command, type ModelState, type PartCategory } from "@permitzip/bim-kernel";

export const ASSET_REGISTER_SHEET = "sheet-g970-asset-register";
export const ASSET_REGISTER_VIEW = "view-g970-asset-register";
/** Building A's Level 1 MEP / electrical room: the plant room the sheet registers. */
export const ASSET_REGISTER_SPACE = "sp-101";
/** Equipment-like part categories: the register leaves devices, fixtures and lights out. */
export const ASSET_REGISTER_CATEGORIES: readonly PartCategory[] = ["mechanical_equipment", "electrical_equipment", "plumbing_fixture"];

/**
 * Illustrative care stored on three of the room's equipment types, with the
 * same definitions `parts.setAssetCare` saves (`withAssetCare`). None is any
 * manufacturer's data. The transformer's warranty starts per unit: T-1 gets
 * its own start date. The other types in the room keep none, and the register
 * says so.
 */
export const ASSET_REGISTER_CARE: readonly { readonly typeId: string; readonly care: AssetCareInput }[] = [
  {
    typeId: "builtin:switchboard-800-480@3",
    care: {
      warrantyStart: "2027-09-01", warrantyYears: 1, expectedLifeYears: 30,
      maintenance: [
        { task: "Infrared scan of connections", intervalMonths: 12, reference: "O&M manual (illustrative)" },
        { task: "Exercise main breaker", intervalMonths: 12 },
      ],
    },
  },
  {
    typeId: "builtin:transformer-75kva@1",
    care: { warrantyStartPerUnit: true, warrantyYears: 2, expectedLifeYears: 25, maintenance: [{ task: "Clean enclosure vents", intervalMonths: 6 }] },
  },
  { typeId: "builtin:panelboard-225@1", care: { expectedLifeYears: 30 } },
];
/** T-1's own warranty start: an instance value. */
export const ASSET_REGISTER_UNIT_START = { partId: "T-1", date: "2027-08-15" } as const;

/**
 * G-970: the asset register for room 101. The care above is stored on the
 * types, T-1 gets its own warranty start, then a live asset register schedule
 * (the template `documents.assetRegisterSchedule` creates) lists the room's
 * equipment. Every cell is read from the model each time the sheet draws (a
 * unit's system from its joined runs and its served-from feeder chain): a
 * value the model doesn't hold prints MISSING, the last columns list what each
 * unit lacks and the grand total counts the gaps. Run after Building A's
 * plant room is placed.
 */
export function showcaseAssetRegister(model: ModelState): readonly Command[] {
  const types = ASSET_REGISTER_CARE.map(({ typeId, care }) => {
    const type = model.elements[typeId];
    if (type?.kind !== "part_type") throw new Error(`showcase: G-970 needs part type ${typeId}`);
    return { typeId, definition: withAssetCare(type.definition, care) };
  });
  const unit = Object.values(model.elements).find((e) => e.kind === "part" && e.mark === ASSET_REGISTER_UNIT_START.partId);
  if (!unit) throw new Error(`showcase: G-970 needs part ${ASSET_REGISTER_UNIT_START.partId}`);
  const definition = assetRegisterScheduleDefinition({
    name: "ROOM 101 MEP / ELECTRICAL — ASSET REGISTER",
    categories: ASSET_REGISTER_CATEGORIES,
    spaces: [ASSET_REGISTER_SPACE],
  });
  const SHEET = ASSET_REGISTER_SHEET;
  return [
    { type: "save_part_types", label: "Illustrative warranty and maintenance for room 101 equipment (G-970 demo)", preserveInstanceParams: true, types },
    { type: "set_parameters", id: unit.id, scope: "instance", values: { [WARRANTY_START_PARAM]: ASSET_REGISTER_UNIT_START.date } },
    { type: "create_view", viewId: ASSET_REGISTER_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "general", scheduleV2: definition } },
    { type: "create_sheet", sheetId: SHEET, number: "G-970", name: "ASSET REGISTER FOR HANDOVER", discipline: "general", group: "General", sortOrder: 970, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g970-asset-register", ownerId: SHEET, at: { x: 19, y: 21 }, width: 318, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "ASSET REGISTER FOR HANDOVER: THE EQUIPMENT IN ROOM 101, READ FROM THE MODEL.", bold: true }] },
        { runs: [{ text: "One row per placed piece of equipment. Make, model, warranty, life and maintenance come from the part type, or from the unit itself (T-1's warranty start). The space is found by location. SYSTEM lists connected runs and traces each electrical supply from the source to the equipment. Read each chain from left to right. Numbers after a source mark identify the breaker positions. A value the model does not hold prints MISSING, never a blank: NOT RECORDED lists what each unit lacks and GAPS counts it, totalled at the foot. The asset register example reads the same rows with each value's basis and the missing count per field." } ] },
        { runs: [{ text: "HANDOVER WORKBOOK: ", bold: true }, { text: "mutiny export asset-register writes these same rows as a spreadsheet with COBie-style sheets: Type, Component, System and Job, then Gaps, which lists each MISSING value with its unit." }] },
        { runs: [{ text: "Warranty, life and maintenance values are illustrative only, not manufacturer data." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g970-asset-register", sheetId: SHEET, viewId: ASSET_REGISTER_VIEW, center: { x: 178, y: 158 }, title: "none" },
  ];
}

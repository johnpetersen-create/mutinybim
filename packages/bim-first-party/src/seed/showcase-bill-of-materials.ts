// SPDX-License-Identifier: Apache-2.0
import { billOfMaterials, billOfMaterialsScheduleDefinition, withLeadTime, type Command, type LeadTimeInput, type ModelState } from "@permitzip/bim-kernel";
import { DC_CRAH_UNIT, DC_SWITCHBOARD_4000A, DC_UPS_1000KVA } from "./showcase-data-hall-parts";

export const BILL_OF_MATERIALS_SHEET = "sheet-e153";
export const BILL_OF_MATERIALS_VIEW = "view-e153-bill-of-materials";
/** LONG LEAD marks a stored lead time over this many weeks. */
export const BILL_OF_MATERIALS_LONG_LEAD_WEEKS = 12;
/** The Building B equipment the sheet lists. The rack transformer has no manufacturer yet. */
export const BILL_OF_MATERIALS_FAMILIES = [
  "Main distribution switchboard",
  "Uninterruptible power supply (UPS)",
  "Rack distribution transformer",
  "Computer room air handler (CRAH)",
] as const;

/**
 * Lead times a person entered, with where each figure came from. All three
 * sources are synthetic demo references. The UPS is under the threshold, so
 * only the switchboards and the CRAH units read LONG LEAD.
 */
export const BILL_OF_MATERIALS_LEAD_TIMES: readonly { readonly typeId: string; readonly lead: LeadTimeInput }[] = [
  { typeId: DC_SWITCHBOARD_4000A.id, lead: { weeks: 40, source: "Synthetic quote SQ-2285-01 (demo)", basis: "selected" } },
  { typeId: DC_CRAH_UNIT.id, lead: { weeks: 26, source: "Synthetic quote SQ-2285-02 (demo)" } },
  { typeId: DC_UPS_1000KVA.id, lead: { weeks: 10, source: "Synthetic quote SQ-2285-03 (demo)", basis: "selected" } },
];

/**
 * E-153: the Building B bill of materials. Each lead time is stored on its
 * part type with the same definition `parts.setLeadTime` saves
 * (`withLeadTime`), then a live bill of materials schedule (the template
 * `documents.billOfMaterialsSchedule` creates) lists the four families with
 * counts, products, linked cut sheets and LONG LEAD over 12 weeks. Run after
 * the data hall is placed.
 */
export function showcaseBillOfMaterials(model: ModelState): readonly Command[] {
  const types = BILL_OF_MATERIALS_LEAD_TIMES.map(({ typeId, lead }) => {
    const type = model.elements[typeId];
    if (type?.kind !== "part_type") throw new Error(`showcase: E-153 needs part type ${typeId}`);
    return { typeId, definition: withLeadTime(type.definition, lead) };
  });
  const definition = billOfMaterialsScheduleDefinition({
    name: "BUILDING B — BILL OF MATERIALS BY PRODUCT TYPE",
    longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS,
    families: BILL_OF_MATERIALS_FAMILIES,
  });
  // The note counts the long-lead types from the same read a script gets (schedule.billOfMaterials).
  const after = { ...model.elements };
  for (const t of types) {
    const was = after[t.typeId];
    if (was?.kind === "part_type") after[t.typeId] = { ...was, definition: t.definition };
  }
  const bill = billOfMaterials(after, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS, families: BILL_OF_MATERIALS_FAMILIES });
  const longLead = bill.rows.filter((r) => r.longLead).map((r) => r.family);
  if (longLead.length !== 2) throw new Error(`showcase: E-153 expects two long-lead types, read ${longLead.length}`);
  return [
    { type: "save_part_types", label: "Lead times for Building B equipment (E-153 demo)", preserveInstanceParams: true, types },
    { type: "create_view", viewId: BILL_OF_MATERIALS_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "electrical", scheduleV2: definition } },
    { type: "create_sheet", sheetId: BILL_OF_MATERIALS_SHEET, number: "E-153", name: "BUILDING B — BILL OF MATERIALS & LONG-LEAD ITEMS", discipline: "electrical", group: "Electrical", sortOrder: 353 },
    { type: "place_viewport", viewportId: "vp-e153-bill-of-materials", sheetId: BILL_OF_MATERIALS_SHEET, viewId: BILL_OF_MATERIALS_VIEW, center: { x: 405, y: 260 } },
    {
      type: "create_text_note",
      itemId: "note-e153-bill-of-materials",
      ownerId: BILL_OF_MATERIALS_SHEET,
      at: { x: 41, y: 58 },
      width: 680,
      paragraphs: [
        { runs: [{ text: "BUILDING B — BILL OF MATERIALS BY PRODUCT TYPE", bold: true }] },
        { runs: [{ text: "One row per equipment type with its count, product and cut sheet. Lead times are entered on each type with their source; none is guessed." }] },
        { runs: [{ text: `LONG LEAD: over ${BILL_OF_MATERIALS_LONG_LEAD_WEEKS} weeks (${longLead.join(", ")}). A type with no manufacturer reads "Generic, not selected". Quotes are synthetic demo references.` }] },
      ],
    },
  ];
}

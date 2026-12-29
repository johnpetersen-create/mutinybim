// SPDX-License-Identifier: Apache-2.0
import { billOfMaterials, runBillOfMaterialsScheduleDefinition, runProductValues, type Command, type ModelState, type ParamValue, type RunProductInput } from "@permitzip/bim-kernel";
import { BILL_OF_MATERIALS_LONG_LEAD_WEEKS } from "./showcase-bill-of-materials";

export const RUN_BILL_OF_MATERIALS_SHEET = "sheet-e155";
export const RUN_BILL_OF_MATERIALS_VIEW = "view-e155-run-bill-of-materials";
/** The Building B runs the sheet lists: the 2N busways and the data cable trays. */
export const RUN_BILL_OF_MATERIALS_KINDS = ["electrical.busway_path", "electrical.data_tray"] as const;

const BUSWAY: RunProductInput = {
  manufacturer: "Demo Busway Co",
  model: "DB-4000 Cu",
  cutSheet: "cut-sheet:SUB-26-01-busway-4000A",
  leadTime: { weeks: 28, source: "Synthetic quote SQ-2285-04 (demo)", basis: "submitted" },
};

/**
 * Products a person entered on the Building B run systems, with where each
 * lead time came from. All are synthetic demo references. Both busways are
 * the same product, over the threshold; the Data Hall 01 tray is under it;
 * the Data Hall 02 tray has no product yet.
 */
export const RUN_BILL_OF_MATERIALS_PRODUCTS: readonly { readonly systemId: string; readonly product: RunProductInput }[] = [
  { systemId: "show-hall-busway", product: BUSWAY },
  { systemId: "show-hall-busway-b", product: BUSWAY },
  { systemId: "show-hall-tray", product: { manufacturer: "Demo Tray Co", model: "WB-18x4", leadTime: { weeks: 6, source: "Synthetic quote SQ-2285-05 (demo)" } } },
];

/**
 * E-155: the Building B bill of materials by length (#2285, third step).
 * Busway and tray are runs, not part types, so their product is stored on
 * their system with the same values `routes.setSystemProduct` writes, then a
 * live schedule (the template `documents.runBillOfMaterialsSchedule`
 * creates) lists each system with its sizes, product, cut sheet, lead time,
 * LONG LEAD over the same threshold as E-153 and its centreline length. Run
 * after the data hall runs are routed.
 */
export function showcaseRunBillOfMaterials(model: ModelState): readonly Command[] {
  const edits: Command[] = RUN_BILL_OF_MATERIALS_PRODUCTS.map(({ systemId, product }) => {
    if (model.elements[systemId]?.kind !== "mep_system") throw new Error(`showcase: E-155 needs system ${systemId}`);
    return { type: "set_element_values", elementIds: [systemId], values: runProductValues(product) };
  });
  // The note counts the long-lead systems from the same read a script gets (schedule.billOfMaterials with runs).
  const after = { ...model.elements };
  for (const { systemId, product } of RUN_BILL_OF_MATERIALS_PRODUCTS) {
    const was = after[systemId];
    if (was?.kind !== "mep_system") continue;
    const values: Record<string, ParamValue> = { ...(was.values ?? {}) };
    for (const [k, v] of Object.entries(runProductValues(product))) {
      if (v === null) delete values[k];
      else values[k] = v;
    }
    after[systemId] = { ...was, values };
  }
  const bill = billOfMaterials(after, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS, runs: { systemKinds: RUN_BILL_OF_MATERIALS_KINDS } });
  const longLead = bill.runs.filter((r) => r.longLead).map((r) => r.label);
  if (longLead.length !== 2) throw new Error(`showcase: E-155 expects two long-lead busways, read ${longLead.length}`);
  if (!bill.runs.some((r) => !r.selected)) throw new Error("showcase: E-155 expects a tray with no product yet");
  const definition = runBillOfMaterialsScheduleDefinition({
    name: "BUILDING B — BILL OF MATERIALS BY LENGTH (BUSWAY & TRAY)",
    longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS,
    systemKinds: RUN_BILL_OF_MATERIALS_KINDS,
  });
  return [
    ...edits,
    { type: "create_view", viewId: RUN_BILL_OF_MATERIALS_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "electrical", scheduleV2: definition } },
    { type: "create_sheet", sheetId: RUN_BILL_OF_MATERIALS_SHEET, number: "E-155", name: "BUILDING B — BILL OF MATERIALS BY LENGTH", discipline: "electrical", group: "Electrical", sortOrder: 355 },
    { type: "place_viewport", viewportId: "vp-e155-run-bill-of-materials", sheetId: RUN_BILL_OF_MATERIALS_SHEET, viewId: RUN_BILL_OF_MATERIALS_VIEW, center: { x: 405, y: 260 } },
    {
      type: "create_text_note",
      itemId: "note-e155-run-bill-of-materials",
      ownerId: RUN_BILL_OF_MATERIALS_SHEET,
      at: { x: 41, y: 58 },
      width: 680,
      paragraphs: [
        { runs: [{ text: "BUILDING B — BUSWAY AND CABLE TRAY BY LENGTH", bold: true }] },
        { runs: [{ text: "Busway and tray are bought by length. One row per system with its sizes and centreline length. The product and lead time are entered on each system with their source; none is guessed." }] },
        { runs: [{ text: `LONG LEAD: over ${BILL_OF_MATERIALS_LONG_LEAD_WEEKS} weeks, as on E-153 (${longLead.join(", ")}). A system with no manufacturer reads "Generic, not selected". Quotes are synthetic demo references.` }] },
      ],
    },
  ];
}

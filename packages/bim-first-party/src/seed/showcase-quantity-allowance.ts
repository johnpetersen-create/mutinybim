// SPDX-License-Identifier: Apache-2.0
import { handoffAreaBases, quantityAllowance, quantityHandoff, type Command, type ModelState } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";

/**
 * G-931: waste and full boards on the Showcase's acoustic gypsum partitions, read from the model's own gross and net
 * face areas (the same walls in both). 10 % waste, boards of 1.2 x 2.4 m (2.88 m²). A script asks the same with
 * `cost.areaAllowance(ctx, { waste, packageArea })`; the editor's quantity handoff previews it. Nothing here changes
 * the model's quantities.
 */
const SHEET = "sheet-g931-quantity-allowance";
const TABLE = "view-g931-quantity-allowance";
export const QUANTITY_ALLOWANCE_SHOWCASE_SHEET = SHEET;
/** The wall type whose face area the sheet plans. */
export const QUANTITY_ALLOWANCE_WALL_TYPE = "type-wall-interior";
export const QUANTITY_ALLOWANCE_WASTE_PCT = 10;
export const QUANTITY_ALLOWANCE_BOARD_M2 = 2.88;

const m2 = (value: number) => `${value.toFixed(2)} m²`;

/** Sheet G-931: the partitions' gross, deducted and net face area, the waste, and the boards it takes. */
export function showcaseQuantityAllowanceSheet(model: ModelState): Command[] {
  const basis = handoffAreaBases(quantityHandoff(model).modelQuantities)
    .find((row) => row.typeId === QUANTITY_ALLOWANCE_WALL_TYPE && row.stageId === null);
  if (!basis) throw new Error(`showcase: no gross/net face-area pair for ${QUANTITY_ALLOWANCE_WALL_TYPE}`);
  const plan = quantityAllowance(basis, {
    modelKey: basis.modelKey, expectedGross: basis.gross, expectedNet: basis.net, expectedContributors: basis.contributors,
    waste: measure("ratio", QUANTITY_ALLOWANCE_WASTE_PCT, "%"), packageArea: measure("area", QUANTITY_ALLOWANCE_BOARD_M2, "m2"),
  });
  if (plan.status !== "planned" || !plan.packaging) throw new Error("showcase: the G-931 allowance did not plan");
  const rows = [
    { item: "Contributing walls", value: String(basis.contributors.length) },
    { item: "Gross face area", value: m2(basis.gross.value) },
    { item: "Openings deducted", value: m2(basis.openingsDeduction.value) },
    { item: "Net face area", value: m2(basis.net.value) },
    { item: `Waste allowance (${QUANTITY_ALLOWANCE_WASTE_PCT} %)`, value: m2(plan.wasteArea.value) },
    { item: "Required after waste", value: m2(plan.requiredArea.value) },
    { item: `Full boards (${QUANTITY_ALLOWANCE_BOARD_M2} m² each)`, value: String(plan.packaging.packageCount) },
    { item: "Area in full boards", value: m2(plan.packaging.orderArea.value) },
    { item: "Board rounding added", value: m2(plan.packaging.packRounding.value) },
  ];
  const columns = [{ key: "item", label: "ITEM" }, { key: "value", label: "VALUE" }];
  return [
    {
      type: "create_view", viewId: TABLE, name: "Acoustic partition boards", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "Acoustic partition boards",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: ["Read from the takeoff's gross and net face area of the acoustic partitions. cost.areaAllowance in a script."],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-931", name: "WASTE AND FULL BOARDS", discipline: "general", group: "General", sortOrder: 931, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g931-quantity-allowance", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "PLAN WASTE AND FULL BOARDS ON THE MODEL'S OWN NET FACE AREA.", bold: true }] },
        { runs: [{ text: "Gross and net come from the same walls, so the opening deduction is exact. Waste and board size are assumptions for this plan only: model quantities don't change and nothing is ordered." }] },
        { runs: [{ text: "A script: cost.areaAllowance(ctx, { waste: units.of(\"ratio\", 10, \"%\"), packageArea: units.of(\"area\", 2.88, \"m2\") }). In the editor: Quantity handoff, Plan an allowance for wall face area." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g931-quantity-allowance", sheetId: SHEET, viewId: TABLE, center: { x: 160, y: 130 }, title: "none" },
  ];
}

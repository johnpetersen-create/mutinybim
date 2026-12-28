// SPDX-License-Identifier: Apache-2.0
import { type Command, type ModelState, type QuantityDeltaEvidence } from "@permitzip/bim-kernel";
import { QUANTITY_CHANGE_SHEET_ID, quantityChangeOf, quantityChangeSheetOptions, type QuantityChangeInput } from "@permitzip/bim-kernel/calc-sheets";

/**
 * G-935: what changed, in quantities, between two issues of the set (#2274).
 * Issue 2 added the C-101 storm network; Issue 1 is the site before it.
 *
 * A live calculation block (`kernel.quantity_change`): it stores only the two
 * issue names and the storm elements Issue 2 added, and works the lines again
 * each time the sheet draws or prints, with the kernel measure
 * `cost.versionDelta` runs between saved versions. Issue 1 is this model
 * without those elements, so an edit to one of them (or its undo) changes the
 * printed lines. Beside the lines it counts the elements per kind, added,
 * modified and removed, from the kernel model diff of the same two sides
 * (`elements.byKind` on `cost.versionDelta`). Saved versions live in a model server's history, which a
 * sheet can't read while it draws; the sheet says so, and the version-delta
 * example reads them. Quantities only: no amounts print, money stays in each
 * party's own book.
 */
export const VERSION_DELTA_SHEET = "sheet-g935-version-change";
export const VERSION_DELTA_BLOCK = "block-g935-version-change";
export const VERSION_DELTA_ISSUES = { from: "Issue 1 (site, before storm)", to: "Issue 2 (storm network)" } as const;
/** The storm structures and pipes Issue 2 adds (C-101). */
export const VERSION_DELTA_STORM = ["ci-1", "ci-2", "smh-1", "of-1", "st-101-s1", "st-102-s1", "st-103-s1"] as const;

/** What the G-935 block compares. */
export const VERSION_DELTA_INPUT: QuantityChangeInput = { ...VERSION_DELTA_ISSUES, added: VERSION_DELTA_STORM };

/** The quantity lines between the two issues on `model` as it stands, with the elements behind each: what G-935 prints. */
export function showcaseVersionDelta(model: ModelState): readonly QuantityDeltaEvidence[] {
  return quantityChangeOf(model, VERSION_DELTA_STORM).lines;
}

/** Sheet G-935: what the table compares, and the live quantity change block. */
export function showcaseVersionDeltaSheet(): Command[] {
  return [
    { type: "create_sheet", sheetId: VERSION_DELTA_SHEET, number: "G-935", name: "QUANTITY CHANGE BETWEEN ISSUES", discipline: "general", group: "General", sortOrder: 935, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g935-version-change", ownerId: VERSION_DELTA_SHEET, at: { x: 19, y: 21 }, width: 300, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `QUANTITY CHANGE FROM ${VERSION_DELTA_ISSUES.from.toUpperCase()} TO ${VERSION_DELTA_ISSUES.to.toUpperCase()}`, bold: true }] },
        { runs: [{ text: "Issue 2 added the C-101 storm network: inlets CI-1 and CI-2, manhole SMH-1, outfall OF-1 and three storm pipes. Issue 1 is this model without those seven elements. The table is worked again from them each time the sheet draws or prints, so an edit to one of them, or its undo, changes the lines." }] },
        { runs: [{ text: "Each line is one measure of one group, with the elements behind it. Below the lines, the same elements are counted per kind as added, modified or removed, from the model diff of the two sides. Quantities only: no amounts are printed, and no price is stored in the model." }] },
        { runs: [{ text: "It is not read from saved versions: those are kept in a model server's history, which a sheet can't read while it draws. A script reads the change between two saved versions with cost.versionDelta (the version-delta example) and can price its lines with cost.priceDelta and your own book." }] },
      ],
    },
    {
      // Live: the block stores the two issue names and the elements Issue 2 added, nothing it measured.
      type: "add_field_block", itemId: VERSION_DELTA_BLOCK, sheetId: VERSION_DELTA_SHEET, at: { x: 19, y: 82 }, textSize: 2.6,
      block: {
        template: "Quantity change between issues", title: "QUANTITY CHANGE SUMMARY (LIVE FROM THE MODEL)",
        calc: { template: QUANTITY_CHANGE_SHEET_ID, options: { ...quantityChangeSheetOptions(VERSION_DELTA_INPUT) } },
      },
    },
  ];
}

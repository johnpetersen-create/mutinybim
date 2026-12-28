// SPDX-License-Identifier: Apache-2.0
import { recordSetDraft, recordSetPlan, type Command, type ModelState } from "@permitzip/bim-kernel";

export const SHOWCASE_RECORD_SET_SHEET_ID = "sheet-g985-record-set";
export const SHOWCASE_RECORD_SET_BLOCK_ID = "note-g985-record-set";

/**
 * Sheet G-985 (#2294): a record set check. It plans an as-built record set
 * of A-101 and A-106 from the model as seeded (each page's sha384
 * fingerprint, `documents.recordSetPlan`) and places the live check
 * (`documents.recordSetCheck` makes the same block). Each time G-985 prints
 * it draws A-101 and A-106 again and compares: change either and it says
 * CHANGED SINCE RECORD for that sheet. The set is planned, not issued: a
 * person's host signs an issued set with ML-DSA-87, and
 * `documents.verifyRecordSet` checks it.
 */
export function showcaseRecordSet(model: ModelState): readonly Command[] {
  const plan = recordSetPlan(model, { from: "as_built", projectName: "Showcase", sheets: ["A-101", "A-106"] });
  if (!plan.ready) throw new Error(`showcase: the G-985 record set can't be planned: ${plan.problems.join(" ")}`);
  return [
    { type: "create_sheet", sheetId: SHOWCASE_RECORD_SET_SHEET_ID, number: "G-985", name: "RECORD SET CHECK", discipline: "general", group: "General", sortOrder: 985 },
    {
      type: "add_field_block",
      itemId: SHOWCASE_RECORD_SET_BLOCK_ID,
      sheetId: SHOWCASE_RECORD_SET_SHEET_ID,
      at: { x: 45, y: 75 },
      textSize: 2.4,
      block: { title: "RECORD SET CHECK — AS-BUILT A-101 AND A-106", template: "Record set check", table: { kind: "record_set", record: recordSetDraft(plan) } },
    },
  ];
}

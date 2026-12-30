// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { dispositionRecordId } from "@permitzip/bim-kernel/findings";

/**
 * G-962: a feedback log for one duct and one beam (#2261). A supply duct runs
 * through a steel beam between two columns, far outside the campus. Someone
 * asked about it (an RFI on the duct and the beam), an engineer answered with
 * a determination ("drop the duct under the beam"), and a person accepted the
 * clash as known, with a reason that cites the RFI by its number.
 *
 * The sheet prints the three as live field blocks, one per record: each reads
 * its record from the model every time it is drawn (`record.*` field paths),
 * so answering the RFI again, or taking the decision back, changes the sheet.
 * `checks.findingLedger` reads the clash with its standing and the RFI and
 * determination it links to; `documents.decisionReach` from the RFI finds the
 * clash, both elements and this sheet.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_060_000;
const Y0 = -760_000;
const mm = (ft: number) => Math.round(ft * FT);
const at = (xFt: number, yFt: number) => ({ x: X0 + mm(xFt), y: Y0 + mm(yFt) });

export const FEEDBACK_LOG_SHEET = "sheet-g962-feedback-log";
export const FEEDBACK_LOG_PLAN = "view-g962-plan";
export const FEEDBACK_LOG_LEVEL = "L1";
export const FEEDBACK_LOG_BEAM = "g962-beam-b1";
export const FEEDBACK_LOG_COLUMNS = ["g962-col-c1", "g962-col-c2"] as const;
/** The supply duct's one straight piece (`route_run` names it `<idPrefix>-s1`). */
export const FEEDBACK_LOG_DUCT = "g962-sa-s1";
export const FEEDBACK_LOG_SYSTEM = "sys-g962-supply";
export const FEEDBACK_LOG_RFI = "g962-rfi-duct-beam";
export const FEEDBACK_LOG_RFI_NUMBER = "G962-RFI-1";
export const FEEDBACK_LOG_DETERMINATION = "g962-det-duct-under-beam";
/** The clash check's id for the duct in the beam (`clash-hard`, its ids sorted), as the ledger names it. */
export const FEEDBACK_LOG_FINDING = `lint_rule:clash-hard:${FEEDBACK_LOG_BEAM}|${FEEDBACK_LOG_DUCT}`;
/** Pin the version the example engineer reviewed. A future rule change must reopen this decision. */
export const FEEDBACK_LOG_FINDING_VERSION = "15";
/** The stored decision on the clash (its id is derived from the finding, the version and the copy). */
export const FEEDBACK_LOG_DECISION: string = dispositionRecordId(FEEDBACK_LOG_FINDING, FEEDBACK_LOG_FINDING_VERSION);
export const FEEDBACK_LOG_BLOCKS = { rfi: "blk-g962-rfi", decision: "blk-g962-clash-decision", determination: "blk-g962-determination" } as const;
export const FEEDBACK_LOG_GROUP = "group-g962-feedback-log";

/** The beam, its columns, the duct through it, the RFI, the determination that answers it, and the decision on the clash. */
export function showcaseFindingTrace(): readonly Command[] {
  const column = (id: string, y: number): Command => ({
    type: "create_element", elementId: id, levelId: FEEDBACK_LOG_LEVEL, kind: "column", classId: "struct.column_steel", material: "steel",
    placement: { kind: "point", position: at(0, y) }, size: { widthMm: Math.round(8 * IN), depthMm: Math.round(8 * IN), heightMm: mm(10) },
    values: { mark: id.endsWith("c1") ? "C-1" : "C-2", "struct.section": "W8X31", "struct.grade": "A992" },
  });
  return [
    { type: "create_group", groupId: FEEDBACK_LOG_GROUP, name: "G-962 Feedback Log", description: "A duct through a beam, its RFI, determination and clash decision; shown only on G-962.", defaultVisibility: "hide" },
    column(FEEDBACK_LOG_COLUMNS[0], -10),
    column(FEEDBACK_LOG_COLUMNS[1], 10),
    {
      type: "create_element", elementId: FEEDBACK_LOG_BEAM, levelId: FEEDBACK_LOG_LEVEL, kind: "beam", classId: "struct.beam", material: "steel",
      // A plain 8 x 18 in. member: the clash check reads a W shape's crossing as a clearance (soft) clash, this one as hard.
      placement: { kind: "line", start: at(0, -10), end: at(0, 10) }, size: { widthMm: Math.round(8 * IN), depthMm: Math.round(18 * IN) }, baseOffsetMm: mm(10), values: { mark: "B-1" },
    },
    {
      type: "route_run", idPrefix: "g962-sa", levelId: FEEDBACK_LOG_LEVEL, domain: "duct", size: { shape: "rect", width: Math.round(12 * IN), height: Math.round(8 * IN) }, elevationMm: mm(9),
      system: { id: FEEDBACK_LOG_SYSTEM, kind: "supply_air", name: "G-962 supply" },
      points: [at(-10, 0), at(10, 0)],
    },
    // Grouped before the determination: from then on it governs the duct, and strict provenance refuses edits to it.
    { type: "assign_elements_to_group", ids: [...FEEDBACK_LOG_COLUMNS, FEEDBACK_LOG_BEAM, FEEDBACK_LOG_DUCT], groupId: FEEDBACK_LOG_GROUP },
    {
      type: "add_question",
      questions: [{
        questionId: FEEDBACK_LOG_RFI, number: FEEDBACK_LOG_RFI_NUMBER, askOf: "Structural",
        text: "The supply duct runs through beam B-1 at grid C. Can it pass under the beam?",
        anchor: { elementIds: [FEEDBACK_LOG_DUCT, FEEDBACK_LOG_BEAM] },
      }],
    },
    {
      type: "record_determination", determinationId: FEEDBACK_LOG_DETERMINATION,
      subject: { kind: "element", id: FEEDBACK_LOG_DUCT }, key: "routing.duct_under_beam", value: "300 mm below the beam",
      title: "Duct drops 300 mm under beam B-1",
      reasoning: "Beam B-1 can't take a hole that size near its support. The ceiling has room for the duct 300 mm lower.",
      decidedBy: "R. Example", decidedAt: "2026-11-03T10:00:00.000Z", confidence: "high",
    },
    { type: "link_records", recordId: FEEDBACK_LOG_DETERMINATION, link: { target: { kind: "question", id: FEEDBACK_LOG_RFI }, relation: "decided_from", note: "Answers the RFI." } },
    {
      type: "answer_question", questionId: FEEDBACK_LOG_RFI, at: "2026-11-03T11:00:00.000Z",
      answer: "Yes. Drop the duct 300 mm under the beam; see the determination.",
      outcome: "judgment_recorded", links: [{ kind: "determination", ref: FEEDBACK_LOG_DETERMINATION }],
    },
    {
      type: "record_finding_disposition", findingId: FEEDBACK_LOG_FINDING, sourceVersion: FEEDBACK_LOG_FINDING_VERSION, action: "accepted_known",
      reason: `Known clash: the duct goes 300 mm under the beam on site, as answered in RFI ${FEEDBACK_LOG_RFI_NUMBER}. The model keeps the drawn route until the as-built is recorded.`,
      at: "2026-11-04T15:00:00.000Z",
    },
  ];
}

const block = (itemId: string, subjectId: string, title: string, y: number, template: readonly string[]): Command => ({
  type: "add_field_block", itemId, sheetId: FEEDBACK_LOG_SHEET, at: { x: 150, y }, textSize: 2.5,
  block: { title, subjectId, template: template.join("\n"), graphics: { maxWidthMm: 180 } },
});

/** G-962's plan, the three live log blocks, the note and the sheet. Run after `showcaseFindingTrace`. */
export function showcaseFindingTraceSheet(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: FEEDBACK_LOG_PLAN, name: "Duct D-1 and beam B-1", viewType: "floor_plan",
      crop: { min: at(-14, -14), max: at(14, 14) },
      props: { level: "Level 1", discipline: "mechanical", scale: 96, showLineCodes: false, groupDisplay: { [FEEDBACK_LOG_GROUP]: "show" }, hiddenCategories: ["run_labels"], showReferenceDisciplines: ["all"] },
    },
    { type: "create_sheet", sheetId: FEEDBACK_LOG_SHEET, number: "G-962", name: "FEEDBACK LOG", discipline: "general", group: "General", sortOrder: 962, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g962-plan", sheetId: FEEDBACK_LOG_SHEET, viewId: FEEDBACK_LOG_PLAN, center: { x: 80, y: 140 } },
    block(FEEDBACK_LOG_BLOCKS.rfi, FEEDBACK_LOG_RFI, "RFI", 40, [
      "{record.label}: {record.status}",
      "{record.text}",
      "Answered {record.date}: {record.answer}",
    ]),
    block(FEEDBACK_LOG_BLOCKS.determination, FEEDBACK_LOG_DETERMINATION, "DETERMINATION", 95, [
      "{record.label}: {record.status} {record.date} by {record.by}",
      "{record.text}",
    ]),
    block(FEEDBACK_LOG_BLOCKS.decision, FEEDBACK_LOG_DECISION, "CLASH DECISION", 140, [
      "{record.label}, duct D-1 in beam B-1: {record.status} {record.date} by {record.by}",
      "{record.text}",
    ]),
    {
      type: "create_text_note", itemId: "note-g962-feedback-log", ownerId: FEEDBACK_LOG_SHEET, at: { x: 150, y: 190 }, width: 180, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WHY IS THIS DUCT HERE?", bold: true }] },
        { runs: [{ text: "The three blocks above read their records from the model each time the sheet is drawn: the RFI on the duct and the beam, the determination that answers it, and the decision on the clash between them. Answer the RFI again or take the decision back and the sheet changes." }] },
        { runs: [{ text: "Run it: checks.findingLedger(ctx, { elementIds: [duct, beam] }) lists the clash, where it stands, who decided, when and why, and the RFI its reason cites. documents.decisionReach(ctx, { questionId: \"G962-RFI-1\" }) lists every element, finding and sheet that RFI reached. The finding-trace example runs both." }] },
      ],
    },
  ];
}

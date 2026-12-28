// SPDX-License-Identifier: Apache-2.0
import { submittalCoverage, type Command, type ModelState, type SubmittalCoverage, type SubmittalCoverageScope } from "@permitzip/bim-kernel";
import { DC_CDU_LIQUID, DC_CHILLER_AIR, DC_CRAH_UNIT } from "./showcase-data-hall-parts";

export const SUBMITTAL_COVERAGE_SHEET = "sheet-m154";
export const SUBMITTAL_COVERAGE_NOTE = "note-m154-submittal-coverage";
export const SUBMITTAL_COVERAGE_REV0 = "sub-campus-26-02-r0";
export const SUBMITTAL_COVERAGE_REV1 = "sub-campus-26-02-r1";
/** A fan type a revision offers for, then removed from the design: the item names nothing in the model. */
export const SUBMITTAL_COVERAGE_RETIRED_TYPE = "showcase-m154-retired-exhaust-fan";
/** What should be submitted: the data hall's mechanical equipment types and the CRAH specification section. */
export const SUBMITTAL_COVERAGE_SCOPE: SubmittalCoverageScope = {
  typeIds: [DC_CRAH_UNIT.id, DC_CDU_LIQUID.id, DC_CHILLER_AIR.id],
  requirementRefs: ["CSI 23 64 26"],
};

const CHILLERS = ["dc-ch-1", "dc-ch-2"];

/**
 * The records M-154 reads, beside SUB-26-01 (already in the data hall). SUB-26-02
 * revision 0 offers the chillers and an alternate coil for CRAH-3; the
 * chillers go back for revision and the coil is rejected. Revision 1
 * supersedes it, resends the chillers (pending again) and leaves the coil out.
 * It also offers an exhaust fan whose type is then removed from the design.
 * The cooling distribution units have no submittal on purpose. Products,
 * reviews and dates are illustrative.
 */
export function showcaseSubmittalCoverageRecords(): readonly Command[] {
  return [
    { type: "create_element_type", typeId: SUBMITTAL_COVERAGE_RETIRED_TYPE, name: "Roof exhaust fan (removed from design)", forKinds: ["component"] },
    {
      type: "add_submittal", submittalId: SUBMITTAL_COVERAGE_REV0, title: "SUB-26-02 — Air-cooled chillers and CRAH-3 coil option", revision: "Rev 0",
      offeredFor: { typeIds: [DC_CHILLER_AIR.id], requirementRefs: ["CSI 23 64 23"] },
      items: [
        { id: "item-chillers", label: "Air-cooled chillers CH-1 and CH-2", offeredFor: { elementIds: CHILLERS, typeIds: [DC_CHILLER_AIR.id] } },
        { id: "item-crah3-coil", label: "CRAH-3 alternate coil", offeredFor: { elementIds: ["dc-crah-3"] } },
      ],
    },
    { type: "review_submittal", submittalId: SUBMITTAL_COVERAGE_REV0, itemId: "item-chillers", state: "revise_and_resubmit", notes: "Sound data missing at the property line.", at: "2026-10-02T15:00:00Z" },
    { type: "review_submittal", submittalId: SUBMITTAL_COVERAGE_REV0, itemId: "item-crah3-coil", state: "rejected", notes: "Coil face velocity over the basis of design.", at: "2026-10-02T15:05:00Z" },
    {
      type: "add_submittal", submittalId: SUBMITTAL_COVERAGE_REV1, title: "SUB-26-02 — Air-cooled chillers and CRAH-3 coil option", revision: "Rev 1",
      offeredFor: { typeIds: [DC_CHILLER_AIR.id], requirementRefs: ["CSI 23 64 23"] },
      items: [
        { id: "item-chillers", label: "Air-cooled chillers CH-1 and CH-2, with sound data", offeredFor: { elementIds: CHILLERS, typeIds: [DC_CHILLER_AIR.id] } },
        { id: "item-exhaust-fan", label: "Roof exhaust fan EF-9", offeredFor: { typeIds: [SUBMITTAL_COVERAGE_RETIRED_TYPE] } },
      ],
    },
    { type: "link_records", recordId: SUBMITTAL_COVERAGE_REV1, link: { target: { kind: "submittal", id: SUBMITTAL_COVERAGE_REV0 }, relation: "supersedes", note: "Revision 1 of SUB-26-02" } },
    { type: "delete_elements", ids: [SUBMITTAL_COVERAGE_RETIRED_TYPE], policy: "disconnect" },
  ] as readonly Command[];
}

const STATE_WORDS: Readonly<Record<string, string>> = {
  pending: "waiting for review",
  approved: "approved",
  approved_as_noted: "approved as noted",
  revise_and_resubmit: "revise and resubmit",
  rejected: "rejected",
};
const words = (state: string) => STATE_WORDS[state] ?? state;

/** The table text, one line per row, from the read a script gets (documents.submittalCoverage). */
export function submittalCoverageLines(cov: SubmittalCoverage): { readonly totals: string; readonly rows: readonly string[]; readonly open: readonly string[] } {
  const t = cov.totals;
  const rows = cov.entries.map((e) => {
    const states = [...new Set(e.submittals.map((n) => `${n.title.split(" — ")[0]} ${n.revision}: ${words(n.state)}`))];
    const status = e.covered === null ? "NOT SUBMITTED" : e.approved ? "Submitted, approved" : "Submitted, open";
    return `${e.label}: ${status}${states.length > 0 ? ` (${states.join("; ")})` : ""}${e.divergenceIds.length > 0 ? "; approved substitution on file" : ""}`;
  });
  const open = [
    ...cov.notReviewed.map((n) => `Waiting for review: ${n.label} (${n.title.split(" — ")[0]} ${n.revision})`),
    ...cov.droppedOnResubmittal.map((d) => `Dropped on resubmittal: ${d.label}, ${words(d.lastState)} on ${d.fromRevision}, not in ${d.toRevision}`),
    ...cov.notInDesign.map((n) => `Not in the design: ${n.label} (${n.why === "not_in_model" ? "names a type the model no longer has" : "names nothing in scope"})`),
  ];
  return { totals: `${t.inScope} in scope · ${t.submitted} submitted · ${t.approved} approved · ${t.open} open · ${t.notSubmitted} not submitted`, rows, open };
}

/** M-154: the coverage read for the data hall's mechanical equipment, as a note. Run after the records above. */
export function showcaseSubmittalCoverageSheet(model: ModelState): readonly Command[] {
  const cov = submittalCoverage(model.elements, SUBMITTAL_COVERAGE_SCOPE);
  if (cov.notSubmitted.length !== 1 || cov.droppedOnResubmittal.length !== 1 || cov.notInDesign.length !== 1) {
    throw new Error(`showcase: M-154 expects one type not submitted, one dropped item and one item not in the design; read ${cov.notSubmitted.length}, ${cov.droppedOnResubmittal.length}, ${cov.notInDesign.length}`);
  }
  const lines = submittalCoverageLines(cov);
  return [
    { type: "create_sheet", sheetId: SUBMITTAL_COVERAGE_SHEET, number: "M-154", name: "BLDG B MECHANICAL SUBMITTALS", discipline: "mechanical", group: "Mechanical", sortOrder: 454 },
    {
      type: "create_text_note",
      itemId: SUBMITTAL_COVERAGE_NOTE,
      ownerId: SUBMITTAL_COVERAGE_SHEET,
      at: { x: 41, y: 58 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "DATA HALL MECHANICAL EQUIPMENT — SUBMITTAL COVERAGE", bold: true }] },
        { runs: [{ text: "In scope: the CRAH, cooling distribution unit and air-cooled chiller types, and specification section CSI 23 64 26. Covered means a current submittal names it, whatever its review says; the review is listed beside it. Nothing here sets or suggests a review state." }] },
        { runs: [{ text: lines.totals, bold: true }] },
        ...lines.rows.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "STILL OPEN", bold: true }] },
        ...lines.open.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "SUB-26-02 Rev 1 supersedes Rev 0. Products, reviews and dates are illustrative. Run the example submittal-coverage, or call documents.submittalCoverage(ctx, { scope })." }] },
      ],
    },
  ] as readonly Command[];
}

// SPDX-License-Identifier: Apache-2.0
import { submittalCoverage, submittalCoverageScheduleDefinition, withLeadTime, type Command, type LeadTimeInput, type ModelState, type SubmittalCoverage, type SubmittalCoverageScope } from "@permitzip/bim-kernel";
import { BILL_OF_MATERIALS_LONG_LEAD_WEEKS } from "./showcase-bill-of-materials";
import { DC_CDU_LIQUID, DC_CHILLER_AIR, DC_CRAH_UNIT } from "./showcase-data-hall-parts";

export const SUBMITTAL_COVERAGE_SHEET = "sheet-m154";
export const SUBMITTAL_COVERAGE_VIEW = "view-m154-submittal-coverage";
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
/** Synthetic demo lead times for the cooling distribution units and chillers (CRAH already has 26 wk from E-153). */
export const SUBMITTAL_COVERAGE_LEAD_TIMES: readonly { readonly typeId: string; readonly lead: LeadTimeInput }[] = [
  { typeId: DC_CDU_LIQUID.id, lead: { weeks: 20, source: "Synthetic quote SQ-2303-01 (demo)" } },
  { typeId: DC_CHILLER_AIR.id, lead: { weeks: 32, source: "Synthetic quote SQ-2303-02 (demo)" } },
];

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

/** The summary text, one line per row, from the read a script gets (documents.submittalCoverage). */
export function submittalCoverageLines(cov: SubmittalCoverage): { readonly totals: string; readonly rows: readonly string[]; readonly open: readonly string[] } {
  const t = cov.totals;
  const rows = cov.entries.map((e) => {
    const states = [...new Set(e.submittals.map((n) => `${n.title.split(" — ")[0]} ${n.revision}: ${words(n.state)}`))];
    const status = e.covered === null ? "NOT SUBMITTED" : e.approved ? "Submitted, approved" : "Submitted, open";
    const lead = e.longLead && e.leadTime ? ` [LONG LEAD ${e.leadTime.weeks} wk]` : "";
    return `${e.label}: ${status}${lead}${states.length > 0 ? ` (${states.join("; ")})` : ""}${e.divergenceIds.length > 0 ? "; approved substitution on file" : ""}`;
  });
  const open = [
    ...cov.notReviewed.map((n) => `Waiting for review: ${n.label} (${n.title.split(" — ")[0]} ${n.revision})`),
    ...cov.droppedOnResubmittal.map((d) => `Dropped on resubmittal: ${d.label}, ${words(d.lastState)} on ${d.fromRevision}, not in ${d.toRevision}`),
    ...cov.notInDesign.map((n) => `Not in the design: ${n.label} (${n.why === "not_in_model" ? "names a type the model no longer has" : "names nothing in scope"})`),
  ];
  return { totals: `${t.inScope} in scope · ${t.submitted} submitted · ${t.approved} approved · ${t.open} open · ${t.notSubmitted} not submitted`, rows, open };
}

/**
 * M-154: live submittal coverage schedule for the data hall's mechanical
 * equipment types (with long-lead urgency over 12 weeks) beside a companion
 * summary note for totals, CSI 23 64 26 and still-open items. Run after the
 * records above.
 */
export function showcaseSubmittalCoverageSheet(model: ModelState): readonly Command[] {
  const leadTypes = SUBMITTAL_COVERAGE_LEAD_TIMES.map(({ typeId, lead }) => {
    const type = model.elements[typeId];
    if (type?.kind !== "part_type") throw new Error(`showcase: M-154 needs part type ${typeId}`);
    return { typeId, definition: withLeadTime(type.definition, lead) };
  });
  const after = { ...model.elements };
  for (const t of leadTypes) {
    const was = after[t.typeId];
    if (was?.kind === "part_type") after[t.typeId] = { ...was, definition: t.definition };
  }
  const cov = submittalCoverage(after, SUBMITTAL_COVERAGE_SCOPE, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS });
  if (cov.notSubmitted.length !== 1 || cov.droppedOnResubmittal.length !== 1 || cov.notInDesign.length !== 1) {
    throw new Error(`showcase: M-154 expects one type not submitted, one dropped item and one item not in the design; read ${cov.notSubmitted.length}, ${cov.droppedOnResubmittal.length}, ${cov.notInDesign.length}`);
  }
  if (cov.longLeadWithoutSubmittal.length !== 1 || cov.longLeadOpen.length !== 1) {
    throw new Error(`showcase: M-154 expects one long-lead type without submittal and one long-lead open; read ${cov.longLeadWithoutSubmittal.length}, ${cov.longLeadOpen.length}`);
  }
  const definition = submittalCoverageScheduleDefinition({
    name: "DATA HALL MECHANICAL EQUIPMENT — SUBMITTAL COVERAGE",
    typeIds: SUBMITTAL_COVERAGE_SCOPE.typeIds,
    longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS,
  });
  const lines = submittalCoverageLines(cov);
  const reqRows = lines.rows.filter((_, i) => "requirementRef" in (cov.entries[i]?.ref ?? {}));
  return [
    { type: "save_part_types", label: "Lead times for data hall CDU and chiller types (M-154 demo)", preserveInstanceParams: true, types: leadTypes },
    { type: "create_view", viewId: SUBMITTAL_COVERAGE_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "mechanical", scheduleV2: definition } },
    { type: "create_sheet", sheetId: SUBMITTAL_COVERAGE_SHEET, number: "M-154", name: "BLDG B MECHANICAL SUBMITTALS", discipline: "mechanical", group: "Mechanical", sortOrder: 454 },
    { type: "place_viewport", viewportId: "vp-m154-submittal-coverage", sheetId: SUBMITTAL_COVERAGE_SHEET, viewId: SUBMITTAL_COVERAGE_VIEW, center: { x: 260, y: 270 } },
    {
      type: "create_text_note",
      itemId: SUBMITTAL_COVERAGE_NOTE,
      ownerId: SUBMITTAL_COVERAGE_SHEET,
      at: { x: 41, y: 58 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "DATA HALL MECHANICAL EQUIPMENT — SUBMITTAL COVERAGE", bold: true }] },
        { runs: [{ text: "Live schedule below reads the CRAH, cooling distribution unit and air-cooled chiller types directly from the model, linked with stored bill-of-materials lead times (long-lead over 12 weeks). Covered means a current submittal names it, whatever its review says; nothing here sets or suggests a review state." }] },
        { runs: [{ text: `${lines.totals} · ${cov.longLeadWithoutSubmittal.length} long-lead without submittal · ${cov.longLeadOpen.length} long-lead open`, bold: true }] },
        ...reqRows.map((text) => ({ runs: [{ text: `Specification section — ${text}` }] })),
        { runs: [{ text: "STILL OPEN", bold: true }] },
        ...lines.open.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "SUB-26-02 Rev 1 supersedes Rev 0. Products, lead times, reviews and dates are illustrative. Run the example submittal-coverage, call documents.submittalCoverage(ctx, { scope, longLeadOver }), create the live schedule with documents.submittalCoverageSchedule, or enable lint rule submittal-missing." }] },
      ],
    },
  ] as readonly Command[];
}

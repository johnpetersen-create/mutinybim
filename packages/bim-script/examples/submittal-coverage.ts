// SPDX-License-Identifier: Apache-2.0
/**
 * Check a submittal log against the design: which products have a
 * submittal, which don't, which long-lead items are uncovered, and which
 * items are still open.
 *
 * The script places two fan coil units, a pump and an exhaust fan, each of
 * its own type, and stores sourced bill-of-materials lead times on the fan
 * coil (18 wk) and the exhaust fan (20 wk). A contractor's first submittal
 * (revision 1) offers both fan coils and the pump. The reviewer approves fan
 * coil 1 and the pump as noted, and sends fan coil 2 back. Revision 2
 * supersedes it but resends only fan coil 1, so fan coil 2 is dropped.
 * Revision 2 also offers a duct heater whose type is then deleted, so that
 * item names nothing in the model.
 *
 * documents.submittalCoverage reads it from a stated scope with longLeadOver
 * (12 weeks): the exhaust fan has no submittal and stands out in
 * longLeadWithoutSubmittal, fan coil 1 is pending again on revision 2
 * (longLeadOpen), the pump keeps its approval because nobody resent it, and
 * fan coil 2 shows up as dropped. documents.submittalCoverageSchedule creates
 * a live schedule view printing those rows directly from the model, and the
 * opt-in lint rule submittal-missing (off by default) flags the uncovered
 * long-lead exhaust fan when requested. Sheet M-154 shows the live schedule
 * for the data hall's mechanical equipment.
 *
 * Products, lead times, revisions and reviews are illustrative only.
 *
 * Run: npm run example -- submittal-coverage
 */
import { building, checks, defineScript, documents, equipment, parts, units, type SubmittalCoverage } from "@permitzip/bim-script";

// Clear of anything else in the model.
const at = (x: number, y: number) => ({ x: units.mm(760_000 + x), y: units.mm(640_000 + y) });
const brief = (c: SubmittalCoverage) => ({
  totals: c.totals,
  notSubmitted: c.notSubmitted.map((e) => e.label),
  longLeadWithoutSubmittal: c.longLeadWithoutSubmittal.map((e) => `${e.label} (${e.leadTime?.weeks} wk)`),
  longLeadOpen: c.longLeadOpen.map((e) => `${e.label} (${e.leadTime?.weeks} wk)`),
  notInDesign: c.notInDesign.map((n) => n.words),
  notReviewed: c.notReviewed.map((n) => `${n.label} (revision ${n.revision})`),
  droppedOnResubmittal: c.droppedOnResubmittal.map((d) => `${d.label}: ${d.lastState} on revision ${d.fromRevision}, missing from revision ${d.toRevision}`),
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: submittal coverage with BOM long-lead linkage, live schedule view, and opt-in submittal-missing lint check." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const box = (name: string, type: string) => {
      const p = parts.part(name, { category: "mechanical_equipment", type });
      p.box({ length: units.mm(900), width: units.mm(600), height: units.mm(500) });
      return p.build();
    };
    const fcuType = ctx.id("example-fan-coil");
    const pumpType = ctx.id("example-pump");
    const fanType = ctx.id("example-exhaust-fan");
    const heaterType = ctx.id("example-duct-heater");
    ctx.edit({ type: "save_part_types", types: [
      { typeId: fcuType, definition: box("Fan coil unit", "Horizontal, illustrative") },
      { typeId: pumpType, definition: box("Circulating pump", "Inline, illustrative") },
      { typeId: fanType, definition: box("Exhaust fan", "Roof, illustrative") },
      { typeId: heaterType, definition: box("Duct heater", "Electric, illustrative") },
    ] });
    const fcu1 = equipment.place(ctx, { level, type: fcuType, at: at(0, 0), mark: "FCU-1" });
    const fcu2 = equipment.place(ctx, { level, type: fcuType, at: at(3000, 0), mark: "FCU-2" });
    equipment.place(ctx, { level, type: pumpType, at: at(6000, 0), mark: "P-1" });
    equipment.place(ctx, { level, type: fanType, at: at(9000, 0), mark: "EF-1" });

    // Stored BOM lead times (with required sources): fan coil and exhaust fan exceed 12 weeks.
    parts.setLeadTime(ctx, fcuType, { weeks: 18, source: "Synthetic quote Q-2303-1 (example)" });
    parts.setLeadTime(ctx, fanType, { weeks: 20, source: "Synthetic quote Q-2303-2 (example)" });
    parts.setLeadTime(ctx, pumpType, { weeks: 6, source: "Synthetic quote Q-2303-3 (example)" });

    // Revision 1: both fan coils and the pump.
    const rev1 = documents.addSubmittal(ctx, {
      id: ctx.id("sub-23-01-r1"), title: "SUB 23-01 Fan coils and pump", revision: "1", typeIds: [fcuType, pumpType], requirementRefs: ["CSI 23 82 19"],
      items: [
        { id: "fcu-1", label: "Fan coil FCU-1", offeredFor: { elementIds: [fcu1.id] } },
        { id: "fcu-2", label: "Fan coil FCU-2", offeredFor: { elementIds: [fcu2.id] } },
        { id: "pump", label: "Pump P-1", offeredFor: { typeIds: [pumpType] } },
      ],
    });
    ctx.edit({ type: "review_submittal", submittalId: rev1, itemId: "fcu-1", state: "approved" });
    ctx.edit({ type: "review_submittal", submittalId: rev1, itemId: "fcu-2", state: "revise_and_resubmit", notes: "Coil rows don't match the schedule." });
    ctx.edit({ type: "review_submittal", submittalId: rev1, itemId: "pump", state: "approved_as_noted" });

    // Revision 2 resends fan coil 1 only, and adds a duct heater.
    const rev2 = documents.addSubmittal(ctx, {
      id: ctx.id("sub-23-01-r2"), title: "SUB 23-01 Fan coils and pump", revision: "2", typeIds: [fcuType], requirementRefs: ["CSI 23 82 19"],
      items: [
        { id: "fcu-1", label: "Fan coil FCU-1, new coil", offeredFor: { elementIds: [fcu1.id] } },
        { id: "heater", label: "Duct heater DH-1", offeredFor: { typeIds: [heaterType] } },
      ],
    });
    documents.linkRecords(ctx, rev2, { target: { kind: "submittal", id: rev1 }, relation: "supersedes", note: "Revision 2 of SUB 23-01" });
    // The duct heater leaves the design; the submittal item still names it.
    ctx.edit({ type: "delete_elements", ids: [heaterType], policy: "disconnect" });

    const coverage = documents.submittalCoverage(ctx, {
      scope: { typeIds: [fcuType, pumpType, fanType], requirementRefs: ["CSI 23 82 19"] },
      longLeadOver: { weeks: 12 },
    });
    const scheduleView = documents.submittalCoverageSchedule(ctx, {
      typeIds: [fcuType, pumpType, fanType],
      longLeadOver: { weeks: 12 },
      name: "Example submittal coverage",
    });
    // Opt-in lint rule (off by default): flags in-scope types with no submittal and highlights long-lead urgency.
    const missingFindings = checks.clashes(ctx, {
      onlyRules: ["submittal-missing"],
      ruleParams: { "submittal-missing": { typeIds: [fcuType, pumpType, fanType], longLeadOverWeeks: 12 } },
      scope: "all",
      includeLinked: false,
    });

    ctx.report("Submittal coverage", brief(coverage));
    ctx.report("Rows", coverage.entries.map((e) => ({ item: e.label, covered: e.covered, approved: e.approved, leadTimeWeeks: e.leadTime?.weeks ?? null, longLead: e.longLead, states: e.submittals.map((n) => `${n.state} (rev ${n.revision})`) })));
    ctx.report("Live schedule view", scheduleView);
    ctx.report("Opt-in lint findings", missingFindings.map((f) => ({ rule: f.rule, elementIds: f.elementIds, message: f.message })));
  },
});

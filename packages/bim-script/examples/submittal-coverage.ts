// SPDX-License-Identifier: Apache-2.0
/**
 * Check a submittal log against the design: which products have a
 * submittal, which don't, and which items are still open.
 *
 * The script places two fan coil units, a pump and an exhaust fan, each of
 * its own type. A contractor's first submittal (revision 1) offers both fan
 * coils and the pump. The reviewer approves fan coil 1 and the pump as noted,
 * and sends fan coil 2 back. Revision 2 supersedes it but resends only fan
 * coil 1, so fan coil 2 is dropped. Revision 2 also offers a duct heater
 * whose type is then deleted, so that item names nothing in the model.
 *
 * documents.submittalCoverage reads it from a stated scope (the three
 * equipment types and one requirement key): the exhaust fan has no submittal,
 * fan coil 1 is pending again on revision 2 (it never inherits the earlier
 * approval), the pump keeps its approval because nobody resent it, and fan
 * coil 2 shows up as dropped. It reads only and never sets a review state.
 * Sheet M-154 shows the same read for the data hall's mechanical equipment.
 *
 * Products, revisions and reviews are illustrative only.
 *
 * Run: npm run example -- submittal-coverage
 */
import { building, defineScript, documents, equipment, parts, units, type SubmittalCoverage } from "@permitzip/bim-script";

// Clear of anything else in the model.
const at = (x: number, y: number) => ({ x: units.mm(760_000 + x), y: units.mm(640_000 + y) });
const brief = (c: SubmittalCoverage) => ({
  totals: c.totals,
  notSubmitted: c.notSubmitted.map((e) => e.label),
  notInDesign: c.notInDesign.map((n) => n.words),
  notReviewed: c.notReviewed.map((n) => `${n.label} (revision ${n.revision})`),
  droppedOnResubmittal: c.droppedOnResubmittal.map((d) => `${d.label}: ${d.lastState} on revision ${d.fromRevision}, missing from revision ${d.toRevision}`),
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: which equipment has a submittal, which doesn't, and which items are open or dropped on a resubmittal." },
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

    const coverage = documents.submittalCoverage(ctx, { scope: { typeIds: [fcuType, pumpType, fanType], requirementRefs: ["CSI 23 82 19"] } });
    ctx.report("Submittal coverage", brief(coverage));
    ctx.report("Rows", coverage.entries.map((e) => ({ item: e.label, covered: e.covered, approved: e.approved, states: e.submittals.map((n) => `${n.state} (rev ${n.revision})`) })));
  },
});

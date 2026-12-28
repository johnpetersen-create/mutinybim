// SPDX-License-Identifier: Apache-2.0
/**
 * Send the 4D schedule out with the model: an IFC 4.3 file with the
 * construction stages as a work schedule.
 *
 * With `include4d: true` the export writes one IfcWorkSchedule, an IfcTask
 * per stage (a milestone is a task with IsMilestone true, on its start date)
 * with its planned start, finish and duration, each stage link as an
 * IfcRelSequence (FS, SS, FF or SF, with its lag in calendar days) and the
 * elements built in each stage through IfcRelAssignsToProcess. A contractor's
 * 4D tool, or anyone who opens the file, gets the sequence with the building.
 *
 * The answer's `exported_files[0].metadata.counts` adds `tasks`,
 * `milestones`, `taskSequences` and `taskAssignments`; `by_entity` counts the
 * same IFC entities, so a reader can check the file. A stage with no planned
 * dates is still a task, with no task time, and `warnings` names it. Baseline
 * dates, progress and split segments are not written yet.
 *
 * This script only reads: it lists the stages, then exports the saved
 * revision. On Showcase, sheet C-116 shows what the export wrote.
 * Run it: `npm run example -- ifc-work-schedule --showcase`.
 */
import { defineScript, documents, schedule } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const stages = schedule.stages(ctx);
    if (stages.length === 0) {
      ctx.report("IFC work schedule", "Add a construction stage with schedule.addStage to try this example.");
      return;
    }
    const undated = stages.filter((s) => !s.plannedStart || (s.kind !== "milestone" && !s.plannedFinish));
    ctx.report("IFC work schedule", {
      stages: stages.length,
      milestones: stages.filter((s) => s.kind === "milestone").length,
      links: stages.reduce((n, s) => n + s.dependencies.length, 0),
      assignedElements: stages.reduce((n, s) => n + s.elementCount, 0),
      // Written as tasks with no task time; the export's warnings name them too.
      undated: undated.map((s) => s.id),
    });
    documents.exportModel(ctx, { format: "ifc", include4d: true, fileName: "model-4d.ifc" });
  },
});

// SPDX-License-Identifier: Apache-2.0
/**
 * Send the 4D schedule out with the model: an IFC 4.3 or IFC4 Reference-View
 * file with the construction stages as IFC work schedules (also supported on
 * scoped IFC exports and in `ifc.exportReport(ctx, { include4d: true })`).
 *
 * With `include4d: true` the export writes:
 * - A `.PLANNED.` `IfcWorkSchedule` with one top-level `IfcTask` per stage
 *   (a milestone is a task with `IsMilestone` true, on its start date) carrying
 *   planned dates, duration, and recorded progress (`IfcTaskTime.Completion`),
 *   each stage link as an `IfcRelSequence` (FS, SS, FF or SF, with calendar-day
 *   lag), split work `segments` as nested child `IfcTask`s via `IfcRelNests`,
 *   and assigned elements through `IfcRelAssignsToProcess`.
 * - A second `.BASELINE.` `IfcWorkSchedule` (`Purpose = 'baseline'`) whenever
 *   any stage carries baseline dates, paired by task `Identification`.
 *
 * The answer's `exported_files[0].metadata.counts` adds `workSchedules`,
 * `tasks`, `milestones`, `nestedTasks`, `baselineTasks`, `taskSequences` and
 * `taskAssignments`; `by_entity` counts the same IFC entities, so a reader can
 * check the file. A stage with no planned dates is still a task, with no
 * planned task time, and `warnings` names it. Importing an IFC file containing
 * `IfcWorkSchedule` and `IfcTask` restores construction stages, planned and
 * baseline dates, completion, split segments, links, and element assignments.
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

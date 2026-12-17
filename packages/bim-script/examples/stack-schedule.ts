// SPDX-License-Identifier: Apache-2.0
/**
 * A stack schedule that reads what the sheet prints (#1289, #1290, #1291).
 *
 * Lists every drainage stack and water riser with the stories it spans, its
 * floor count and its fixture units, combined by system and level range, with
 * a DFU total.
 *
 * - Every piece of a stack carries the stack's own DFU, so a combined row and
 *   the total count each stack once: a stack drawn in 5 pieces reads 21 DFU,
 *   not 105.
 * - Floors and level ranges count building stories only: a datum level the
 *   stack passes ("U.S. 4TH FLOOR BEAM", "L1 Ceiling") is not a floor.
 * - `documents.scheduleRows` reads the schedule through the same engine the
 *   sheet prints with. It needs every kind the stack fields walk (pipes,
 *   fittings, fixtures, load points, levels…), so this script reads the whole
 *   model; a narrower `reads` is refused with the kinds to add, never answered
 *   with a smaller number than the sheet's.
 *
 * On Showcase it lists the G-026 stacks; on a new model the schedule is empty.
 * Run it: `npm run example -- stack-schedule --showcase`.
 */
import { building, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Add a stack DFU schedule that totals each stack once over building stories." });
    const schedule = documents.schedule(ctx, {
      id: "sched-stack-dfu",
      name: "Stack DFU Schedule",
      classes: ["mep.pipe"],
      columns: ["system", "stack.level_range", "stack.floors", "stack.dfu", "stack.wsfu"],
      filters: [
        { path: "stack.level_range", op: "present" },
        // Match G-026. The three stacks on P-111 are a separate worked example.
        { path: "group_id", op: "not_equals", value: "group-p109-vent-header" },
      ],
      sort: ["system", "stack.level_range"],
      groups: [
        { path: "system", header: false, footer: false },
        { path: "stack.level_range", header: false, footer: false },
      ],
      itemize: false,
      // A total on every column that adds: DFU and WSFU, once per stack.
      totals: true,
    });
    const read = documents.scheduleRows(ctx, schedule, { units: "display" });
    ctx.report("Stacks", read.rows.map((r) => ({
      system: r.display.system,
      levels: r.display.stack_level_range,
      floors: r.display.stack_floors,
      dfu: r.display.stack_dfu,
      pieces: r.cells.count,
    })));
    ctx.report("DFU total, each stack once", read.displayTotals.stack_dfu ?? "");
    // Which levels count as floors: a datum reads from its name, or from building.setBuildingStory.
    ctx.report("Datum levels (not floors)", ctx.model.ofKind("level")
      .filter((level) => !building.isBuildingStory(ctx, level.id))
      .map((level) => level.name));
    ctx.label("Stack DFU schedule: each stack once, building stories only");
  },
});

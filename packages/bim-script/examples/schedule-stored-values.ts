// SPDX-License-Identifier: Apache-2.0
/**
 * A schedule of values a script stored on its own elements.
 *
 * Give an element `values` under a name of your own (`<your word>.<name>`) and
 * name it in a schedule's `columns`, `filters`, `sort`, `groups` or a formula.
 * The schedule reads the elements, so it follows them when a value changes;
 * a typed table (`documents.staticTable`) doesn't.
 *
 * - Text, numbers and true/false keep their type: numbers sort and compare as
 *   numbers. A number has no unit on record, so put the unit in the heading.
 * - A name no listed element stores is refused, so a misspelling is caught.
 * - A name of your own is one no class or add-on uses: `struct.` and `mep.`
 *   are taken. A cell under your own name can be typed over in the grid.
 * - `documents.scheduleFields(ctx, "struct.beam")` lists the names in use.
 * - Walls, openings, slabs, beams and columns take such values. A placed part
 *   takes its own through its type: declare one with `b.instanceParam`.
 *
 * Adds three beams, 12 ft up, and a schedule of them.
 * Run it: `npm run example -- schedule-stored-values`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const BEAMS = [
  { mark: "SB-1", values: { "demo.source": "Shop", "demo.lead_weeks": 10, "demo.released": true } },
  { mark: "SB-2", values: { "demo.source": "Field", "demo.lead_weeks": 2.5, "demo.released": false } },
  { mark: "SB-3", values: { "demo.source": "Shop", "demo.lead_weeks": 8, "demo.released": false } },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Add three beams with a source, a lead time and a release flag, and a schedule that reads them." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const ids = BEAMS.map((b, i) =>
      building.beam(ctx, { level, from: { x: units.ft(-40), y: units.ft(-20 - 5 * i) }, to: { x: units.ft(-20), y: units.ft(-20 - 5 * i) }, width: units.in(6), depth: units.in(12), baseOffset: units.ft(12), values: { mark: b.mark, ...b.values } }),
    );
    const schedule = documents.schedule(ctx, {
      id: "sched-stored-values",
      name: "Beam Release Schedule",
      classes: ["struct.beam"],
      columns: ["mark", "demo.source", { id: "lead", kind: "field", path: "demo.lead_weeks", heading: "LEAD (WEEKS)" }, "demo.released"],
      filters: [{ path: "demo.source", op: "present" }],
      sort: [{ path: "demo.lead_weeks", direction: "desc" }],
    });
    const read = () => documents.scheduleRows(ctx, schedule).rows.map((r) => Object.values(r.cells));
    ctx.report("As stored", read());
    // Change the element, not the schedule: the row follows.
    ctx.edit({ type: "set_element_values", elementIds: [ids[1]!], values: { "demo.lead_weeks": 12, "demo.released": true } });
    ctx.report("After SB-2 changed", read());
    ctx.label("Beams with stored values and a schedule of them");
  },
});

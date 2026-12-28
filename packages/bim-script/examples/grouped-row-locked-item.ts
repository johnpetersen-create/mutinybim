// SPDX-License-Identifier: Apache-2.0
/**
 * Edit a grouped schedule row when one of its items is locked (#2317).
 *
 * A schedule with `itemize: false` lists several elements on one row, and an
 * edit to that row changes every item on it. A locked item used to make the
 * whole edit fail when it was saved. Now `documents.editScheduleCells` leaves
 * the locked items out before anything is sent:
 *
 * - `affectedElementIds` lists only the items it changes.
 * - `confirm` says what the editor asks first: "Changes 2 of 3 items on this
 *   row. 1 is locked and stays as it is."
 * - If every item on the row is locked, it refuses with "Unlock them first."
 * - A one-item row keeps the usual lock refusal.
 *
 * On Showcase it edits the ZONE cell of sheet G-466's one-row schedule, where
 * ZM-2 is locked. On a new model it first places three markers, locks the
 * second, and lists them on one row.
 * Run it: `npm run example -- grouped-row-locked-item --showcase`.
 */
import { building, defineScript, documents, parts, units } from "@permitzip/bim-script";

const SHOWCASE_SCHEDULE = "view-sched-g466-zone-markers";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Set the zone note on a grouped schedule row; locked markers stay as they are." });
    let schedule = SHOWCASE_SCHEDULE;
    if (!ctx.model.find(SHOWCASE_SCHEDULE)) {
      // A new model: three proof markers with a zone note, the second one locked.
      const marker = parts.part("Grouped row lock marker", { type: "Zone marker", category: "generic" });
      marker.box({ length: units.mm(600), width: units.mm(600), height: units.mm(200) });
      marker.instanceParam("zone_note", { label: "Zone note", kind: "text", default: "Open office" });
      const typeId = "example.grouped-row.zone-marker";
      ctx.edit({ type: "save_part_types", label: "Zone marker", types: [{ typeId, definition: marker.build() }] });
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const ids = ["zm-1", "zm-2", "zm-3"];
      ids.forEach((partId, i) => ctx.edit({
        type: "place_part", partId, typeId, levelId: level,
        // Kernel commands take plain millimetres.
        position: { x: 3_000 + i * 3_000, y: 3_000 }, mark: partId.toUpperCase(),
        values: { zone_note: ["North", "South", "East"][i] ?? "" },
      }));
      ctx.edit({ type: "set_element_locks", ids: ["zm-2"], locked: true });
      schedule = documents.schedule(ctx, {
        id: "sched-grouped-row-zone-markers", name: "Zone Markers (One Row)",
        classes: ["gen.generic_model"], columns: ["type_name", "count", "zone_note"],
        filters: [{ path: "type_name", op: "equals", value: "Zone marker" }],
        groups: [{ path: "type_name", header: false, footer: false }], itemize: false,
      });
    }
    const row = documents.scheduleRows(ctx, schedule).rows[0];
    if (!row) throw new Error("The zone marker schedule has no row.");
    const result = documents.editScheduleCells(ctx, schedule, [{ row: row.key, column: "zone_note", value: "West" }]);
    ctx.report("Changed", result.affectedElementIds);
    ctx.report("Asks first", result.confirm);
    ctx.label("Zone note West on the unlocked markers of the grouped row");
  },
});

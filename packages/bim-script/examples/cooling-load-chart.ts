// SPDX-License-Identifier: Apache-2.0
/**
 * The cooling load through a design day, for the rooms on one unit: added at
 * the same hour, and each room on its own line.
 *
 * Both charts read the source `mech.cooling_hours`, which works the load out
 * from the walls, windows, people, lights and schedules each time the sheet is
 * drawn. It is the built-in quick estimate, without outdoor air or fan heat,
 * and the chart prints that. Give `rooms` a list of room ids instead of `unit`
 * for any other set of rooms.
 *
 * Run it: `npm run example -- cooling-load-chart --showcase`.
 */
import { charts, defineScript, documents, units } from "@permitzip/bim-script";

const SOURCE = "mech.cooling_hours";

export default defineScript({
  kind: "layout",
  // The estimate reads walls, windows, roofs, rooms, zones and schedules, so it needs the whole model.
  reads: { all: true },
  notes: { publicNote: "Added two charts of the cooling load by hour for the rooms on one unit, live from the model." },
  parameters: {},
  run(ctx) {
    const unit = charts.sources(ctx).find((s) => s.id === SOURCE)?.choices.find((c) => c.group === "Units");
    if (!unit) return ctx.report("charts", "No unit serves a thermal zone with rooms in it. Set what a unit serves first.");
    const axes = { x: { unit: "h", min: 0, max: 24, step: 4 } };

    const together = charts.create(ctx, {
      name: `${unit.label}, together`,
      data: { source: SOURCE, params: unit.params },
      layers: [
        { mark: "area", stacked: true, fields: { x: "hour", y: "sensible" } },
        { mark: "area", stacked: true, fields: { x: "hour", y: "latent" } },
      ],
      ...axes,
      y: { label: "Cooling load" },
      references: [{ axis: "y", at: { source: "data", field: "total", aggregate: "max" }, label: "PEAK" }],
    });
    const rooms = charts.create(ctx, {
      name: `${unit.label}, one by one`,
      data: { source: SOURCE, params: { ...unit.params, by: "room" } },
      layers: [{ mark: "line", fields: { x: "hour", y: "total", series: "room" } }],
      ...axes,
    });

    const sheet = documents.sheet(ctx, { number: "M-602", name: "Cooling load by hour" });
    documents.place(ctx, sheet, together, { x: units.mm(180), y: units.mm(330) });
    documents.place(ctx, sheet, rooms, { x: units.mm(420), y: units.mm(330) });

    const drawn = charts.values(ctx, together);
    ctx.report("Peak together", { at: drawn.references[0]?.at, unit: drawn.y.unit });
    ctx.report("Rooms", charts.values(ctx, rooms).series.map((s) => ({ room: s.label, peak: Math.max(...s.points.map((p) => p?.y ?? 0)) })));
    ctx.report("What prints under it", [...drawn.statuses, ...drawn.notes]);
    ctx.label("Two charts of the cooling load by hour on M-602");
  },
});

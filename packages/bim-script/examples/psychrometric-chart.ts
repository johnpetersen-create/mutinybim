// SPDX-License-Identifier: Apache-2.0
/**
 * A psychrometric chart: an air handler's process and a day of room and supply
 * air, with the room humidity limit as a curve.
 *
 * The add-on's axis system places a state from dry bulb and one of humidity
 * ratio, wet bulb, relative humidity or dew point, at the site's barometric
 * pressure. The states here are made up and typed, so both charts print TYPED
 * VALUES. For a unit whose design load is saved on it, use the live source
 * instead: `data: { source: "mech.unit_air_states", params: { unit: id } }`.
 *
 * Run it: `npm run example -- psychrometric-chart`.
 */
import { charts, defineScript, documents, units } from "@permitzip/bim-script";

/** Point, dry bulb °F, wet bulb °F, in the order the air goes. */
const PROCESS = [["Return", 76, 63.5], ["Outdoor", 95, 78], ["Mixed", 80, 67.3], ["Off the coil", 54, 53.2], ["Supply", 56, 54]] as const;
/** Hour, room dry bulb °F and relative humidity %, supply dry bulb and dew point °F. */
const DAY = [[2, 78, 62, 60, 55], [6, 77, 66, 59, 56], [10, 75, 57, 56, 53], [14, 75, 54, 55, 52], [18, 75.5, 56, 56, 53], [22, 77, 60, 59, 55]] as const;
const LIMIT = { axis: "relative_humidity", at: { value: 60, unit: "%" }, label: "60% RH LIMIT" };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "sheet", "viewport"] },
  notes: { publicNote: "Added two psychrometric charts from typed states: an air handler's process, and room and supply air through a day." },
  parameters: {},
  run(ctx) {
    const space = charts.spaces(ctx).find((s) => s.id === "mech.psychrometric");
    if (!space) return ctx.report("charts", "This model doesn't use the mechanical add-on, which brings the psychrometric chart.");
    const axes = { x: { unit: "degF", min: 40, max: 110 }, y: { unit: "gr/lb", min: 0, max: 160 } };

    const process = charts.create(ctx, {
      name: "AHU-1 air states",
      space: space.id,
      data: charts.table({ columns: [{ id: "point", label: "Point" }, { id: "db", label: "Dry bulb", unit: "degF" }, { id: "wb", label: "Wet bulb", unit: "degF" }], rows: PROCESS }),
      // The line needs no legend entry: the named points say what it is.
      layers: [
        { mark: "line", fields: { dry_bulb: "db", wet_bulb: "wb" }, label: "Process", named: "none" },
        { mark: "scatter", fields: { dry_bulb: "db", wet_bulb: "wb", label: "point" }, label: "AHU-1 air", named: "none" },
      ],
      ...axes,
      references: [LIMIT],
    });
    const day = charts.create(ctx, {
      name: "A day of room and supply air",
      space: space.id,
      data: charts.table({
        columns: [{ id: "hour", label: "Hour" }, { id: "room", label: "Room dry bulb", unit: "degF" }, { id: "rh", label: "Room humidity", unit: "%" }, { id: "supply", label: "Supply dry bulb", unit: "degF" }, { id: "dew", label: "Supply dew point", unit: "degF" }],
        rows: DAY,
      }),
      layers: [
        { mark: "scatter", fields: { dry_bulb: "room", relative_humidity: "rh" }, label: "Room" },
        { mark: "scatter", fields: { dry_bulb: "supply", dew_point: "dew" }, label: "Supply air" },
      ],
      ...axes,
      references: [LIMIT],
    });

    const sheet = documents.sheet(ctx, { number: "M-601", name: "Psychrometric charts" });
    documents.place(ctx, sheet, process, { x: units.mm(180), y: units.mm(330) });
    documents.place(ctx, sheet, day, { x: units.mm(420), y: units.mm(330) });

    const drawn = charts.values(ctx, process);
    ctx.report("AHU-1 air", drawn.series.filter((s) => s.mark === "scatter").flatMap((s) => s.points.map((p) => p && { point: p.label, dryBulbF: Math.round(p.x * 10) / 10, grainsPerLb: Math.round(p.y * 10) / 10 })));
    ctx.report("What prints under it", [...drawn.statuses, ...drawn.notes]);
    ctx.label("Two psychrometric charts on M-601");
  },
});

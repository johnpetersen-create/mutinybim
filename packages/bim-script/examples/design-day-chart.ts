// SPDX-License-Identifier: Apache-2.0
/** Run npm run example -- design-day-chart. Synthetic data for testing the import only. */
import { building, charts, defineScript, documents, equipment, parts, sequence, thermal, units } from "@permitzip/bim-script";

// In use, copy one day's Date/Time and one variable column from eplusout.csv.
function extract(power: number): string {
  const rows = ["Date/Time,DEMO FAN:Fan Electricity Rate [W](TimeStep)"];
  const pad = (n: number) => String(n).padStart(2, "0");
  for (let minute = 15; minute <= 1440; minute += 15) {
    const time = pad(Math.floor(minute / 60)) + ":" + pad(minute % 60) + ":00";
    rows.push(" 08/08  " + time + "," + (minute > 480 && minute <= 1080 ? power : 0));
  }
  return rows.join("\n");
}

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Added a synthetic fan design-day example to M-791. No building simulation was run." });
    const level = building.level(ctx, { name: "Example plant", elevation: units.ft(0) });
    const typeId = "example.day.fan";
    const part = parts.part("Demo fan", { type: "Example", category: "mechanical_equipment",
      assembly: { sections: [{ id: "fan", name: "Fan", role: "fan" }] } });
    part.box({ length: units.in(24), width: units.in(24), height: units.in(24) });
    ctx.edit({ type: "save_part_types", label: "Demo fan", types: [{ typeId, definition: part.build() }] });
    const fan = equipment.place(ctx, { level, type: typeId, at: { x: units.ft(4), y: units.ft(4) }, height: units.ft(8), mark: "EF-DEMO" });
    const sequenceId = sequence.addStep(ctx, { unit: fan, title: "Enable", text: "Run 08:00 to 18:00." });
    const link = { equipmentId: fan.id, sequenceId, seriesId: "summer-power", engineVersion: "26.1" };
    const data = thermal.importDesignDay(ctx, { ...link, runId: "demo-1", ranAt: "2026-08-01T12:00:00Z", csv: extract(500) });
    const view = charts.create(ctx, {
      name: "Example fan power (synthetic)", title: "EF-DEMO · Synthetic data for import testing only", data,
      layers: [{ mark: "line", fields: { x: "hour", y: "value" } }],
      x: { label: "Hour ending", unit: "h", min: 0, max: 24, step: 3 },
      y: { label: "Fan power", unit: "kW", min: 0 },
    });
    const sheet = documents.sheet(ctx, { number: "M-791", name: "Design day example" });
    documents.place(ctx, sheet, view, { x: units.mm(180), y: units.mm(240) });
    const before = charts.values(ctx, view);
    // Only this call is needed on a later run. The sheet, placement and chart keep their ids.
    thermal.importDesignDay(ctx, { ...link, runId: "demo-2", ranAt: "2026-08-02T12:00:00Z", csv: extract(400) });
    const after = charts.values(ctx, view);
    ctx.report("Synthetic design-day refresh", { view, data, points: after.series[0]?.points.length,
      beforeKw: before.series[0]?.points[39]?.y, afterKw: after.series[0]?.points[39]?.y, status: after.statuses });
    ctx.label("Refresh design day on M-791");
  },
});

// SPDX-License-Identifier: Apache-2.0
/**
 * Live charts on a sheet: room area by level from a room schedule, and a
 * cooling load profile typed as a table.
 *
 * The first chart reads the schedule's rows, so it redraws when a room moves,
 * grows or is added. The second has nothing in the model to read, so its
 * numbers are typed and it prints TYPED VALUES. Neither stores a line.
 * The rooms and loads here are made up.
 *
 * Run it: `npm run example -- live-charts`.
 */
import { building, charts, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const ROOMS = [
  { floor: "Level 1", number: "101", name: "LOBBY", width: 40 },
  { floor: "Level 1", number: "102", name: "CAFE", width: 30 },
  { floor: "Level 2", number: "201", name: "OPEN OFFICE", width: 60 },
  { floor: "Level 2", number: "202", name: "CONFERENCE", width: 20 },
] as const;
/** Hour of day, cooling load in MBH. */
const PROFILE = [[0, 30], [3, 28], [6, 34], [9, 72], [12, 110], [15, 138], [18, 96], [21, 48], [24, 30]] as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "sheet", "viewport", "space", "room"] },
  notes: { publicNote: "Added two charts: room area by level from the room schedule, and a typed cooling profile." },
  parameters: {},
  run(ctx) {
    const level = (name: string, elevation: number) =>
      ctx.model.levels().find((l) => l.kind === "level" && l.name === name)?.id ?? building.level(ctx, { name, elevation: ft(elevation) });
    const levels = { "Level 1": level("Level 1", 0), "Level 2": level("Level 2", 14) };
    const start = { "Level 1": 0, "Level 2": 0 };
    for (const { floor, number, name, width } of ROOMS) {
      const x = start[floor];
      start[floor] += width + 1;
      building.space(ctx, { level: levels[floor], number, name, outline: [[x, 0], [x + width, 0], [x + width, 25], [x, 25]].map(([px = 0, py = 0]) => ({ x: ft(px), y: ft(py) })) });
    }
    const rooms = documents.schedule(ctx, { id: "sched-chart-rooms", name: "Room schedule", classes: ["gen.space"], columns: ["number", "name", "level", "area"], sort: ["number"], totals: true });

    // 1. Live: one bar per level, one shade per room.
    const area = charts.create(ctx, {
      name: "Room area by level",
      data: charts.schedule(rooms),
      layers: [{ mark: "bar", fields: { x: "level", y: "area", series: "name" }, aggregate: "sum", stacked: true }],
      x: { label: "Level" },
      y: { label: "Area", unit: "ft2" },
    });

    // 2. Typed: the chart says so on the sheet.
    const load = charts.create(ctx, {
      name: "Cooling load, design day",
      data: charts.table({
        columns: [{ id: "hour", label: "Hour", unit: "h" }, { id: "load", label: "Cooling load", unit: "MBH" }],
        rows: PROFILE,
      }),
      layers: [{ mark: "line", fields: { x: "hour", y: "load" } }],
      x: { label: "Hour of day", scale: "time" },
      y: { label: "Cooling load", unit: "MBH", min: 0 },
      references: [{ axis: "y", at: { value: 150, unit: "MBH" }, label: "UNIT CAPACITY 150 MBH" }],
    });

    const sheet = documents.sheet(ctx, { number: "G-101", name: "Load and area charts" });
    documents.place(ctx, sheet, area, { x: units.mm(180), y: units.mm(330) });
    documents.place(ctx, sheet, load, { x: units.mm(420), y: units.mm(330) });
    documents.place(ctx, sheet, rooms, { x: units.mm(180), y: units.mm(150) });

    const drawn = charts.values(ctx, area);
    ctx.report("Room area by level", drawn.series.map((s) => ({ room: s.label, areaSqFt: s.points.map((p) => Math.round((p?.y ?? 0) - (p?.from ?? 0))) })));
    ctx.report("What prints under each chart", { area: charts.values(ctx, area).statuses, load: charts.values(ctx, load).statuses });
    ctx.label("Two charts on G-101");
  },
});

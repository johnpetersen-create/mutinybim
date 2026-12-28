// SPDX-License-Identifier: Apache-2.0
/**
 * Share of a year above 76°F in two rooms. Run on a blank model or in Showcase.
 * After placing the chart, request a full year with thermal.runEnergyPlus in a
 * separate script and set writeback to true. The graph reads the saved results.
 */
import { building, charts, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Placed an annual room temperature chart." },
  run(ctx) {
    const spaces = ctx.model.ofKind("space").slice(0, 2);
    const level = spaces[0]?.levelId ?? ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const rooms = spaces.length
      ? spaces.map(s => ({ id: s.id, label: s.number + " " + s.name }))
      : ["Studio", "Office"].map((label, i) => ({
          label,
          id: building.space(ctx, { level, number: String(101 + i), name: label,
            outline: [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x = 0, y = 0]) => ({ x: units.ft(i * 22 + x), y: units.ft(y) })),
          }),
        }));
    const view = charts.create(ctx, {
      name: "Time above 76°F",
      // Illustrative percentages only. Supply measured or prior results for a real sheet.
      data: { source: "thermal.annual_comfort", params: {
        rooms: rooms.map((r, i) => ({ ...r, initialPercent: i === 0 ? 12 : 7 })), limitF: 76,
      } },
      layers: [{ mark: "bar", fields: { x: "room", y: "time" }, values: true }],
      y: { label: "Year", unit: "%", min: 0, max: 100 },
    });
    const sheet = documents.sheet(ctx, { number: "AN-901", name: "Annual temperatures" });
    documents.place(ctx, sheet, view, { x: units.mm(200), y: units.mm(160) });
    ctx.report("Annual comfort", charts.values(ctx, view));
  },
});

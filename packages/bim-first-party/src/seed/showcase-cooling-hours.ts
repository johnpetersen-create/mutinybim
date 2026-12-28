// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

export const COOLING_HOURS_SHEET = "sheet-m322";
export const COOLING_HOURS_CHARTS = { together: "view-m322-together", rooms: "view-m322-rooms" } as const;
const UNIT = "rtu-1";

/**
 * M-322: the cooling load of the rooms on RTU-1 by hour, worked out from the
 * model for each drawing: added at the same hour, then room by room. M-301
 * prints the same estimate's peaks.
 */
export function showcaseCoolingHours(): readonly Command[] {
  const size = { x: 370, y: 230 };
  const axes = { x: { unit: "h", min: 0, max: 24, step: 4 } };
  return [
    { type: "create_sheet", sheetId: COOLING_HOURS_SHEET, number: "M-322", name: "COOLING LOAD BY HOUR", discipline: "mechanical", group: "Mechanical", sortOrder: 422 },
    {
      type: "create_view", viewId: COOLING_HOURS_CHARTS.together, name: "RTU-1 rooms together", viewType: "chart",
      props: { discipline: "mechanical", chart: {
        v: 1, space: "xy", size, axes: { ...axes, y: { label: "Cooling load" } },
        sources: [{ id: "load", source: "mech.cooling_hours", params: { unit: UNIT } }],
        layers: [
          { id: "sensible", source: "load", mark: "area", stacked: true, fields: { x: "hour", y: "sensible" } },
          { id: "latent", source: "load", mark: "area", stacked: true, fields: { x: "hour", y: "latent" } },
        ],
        references: [{ id: "peak", axis: "y", at: { source: "load", field: "total", aggregate: "max" }, label: "PEAK" }],
      } },
    },
    {
      type: "create_view", viewId: COOLING_HOURS_CHARTS.rooms, name: "RTU-1 rooms, each on its own", viewType: "chart",
      props: { discipline: "mechanical", chart: {
        v: 1, space: "xy", size, axes,
        sources: [{ id: "load", source: "mech.cooling_hours", params: { unit: UNIT, by: "room" } }],
        layers: [{ id: "rooms", source: "load", mark: "line", fields: { x: "hour", y: "total", series: "room" } }],
      } },
    },
    {
      type: "create_view", viewId: "view-m322-annual", name: "Year above 76°F", viewType: "chart",
      props: { discipline: "mechanical", chart: {
        v: 1, space: "xy", size: { x: 340, y: 160 }, axes: { y: { unit: "%", min: 0, max: 100 } },
        sources: [{ id: "annual", source: "thermal.annual_comfort", params: { limitF: 76, rooms: [
          { id: "sp-103", label: "Reception", initialPercent: 12 },
          { id: "sp-104", label: "Design studio", initialPercent: 7 },
        ] } }],
        layers: [{ id: "warm", source: "annual", mark: "bar", fields: { x: "room", y: "time" }, values: true }],
      } },
    },
    { type: "place_viewport", viewportId: "vp-m322-annual", sheetId: COOLING_HOURS_SHEET, viewId: "view-m322-annual", center: { x: 600, y: 430 } },
    { type: "place_viewport", viewportId: "vp-m322-together", sheetId: COOLING_HOURS_SHEET, viewId: COOLING_HOURS_CHARTS.together, center: { x: 210, y: 180 } },
    { type: "place_viewport", viewportId: "vp-m322-rooms", sheetId: COOLING_HOURS_SHEET, viewId: COOLING_HOURS_CHARTS.rooms, center: { x: 605, y: 180 } },
    {
      type: "create_text_note", itemId: "note-m322", ownerId: COOLING_HOURS_SHEET, at: { x: 25, y: 335 }, width: 380,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: THE COOLING LOAD THROUGH A DESIGN DAY", bold: true }] },
        { runs: [{ text: "The two hourly charts are worked out from the model each time they are drawn. Move a wall, change a window or edit a schedule and they follow." }] },
        { runs: [{ text: "The annual chart starts with illustrative percentages. Save a full year of EnergyPlus results to replace them. See the annual-comfort-chart example." }] },
        { runs: [{ text: "Rooms peak at different hours, so the peak they reach together is lower than their own peaks added up." }] },
        { runs: [{ text: "This is the quick estimate behind M-301, without outdoor air or fan heat. Scripts make these with charts.create; see the cooling-load-chart example." }] },
      ],
    },
  ];
}

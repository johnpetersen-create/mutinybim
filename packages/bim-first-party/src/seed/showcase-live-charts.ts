// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

export const LIVE_CHARTS_SHEET = "sheet-g032-charts";
/** A second sheet that shows one of the same charts again. */
export const REPEATED_CHART_SHEET = "sheet-g033-chart-again";
export const LIVE_CHARTS = { area: "view-g032-area", people: "view-g032-people", density: "view-g032-density", profile: "view-g032-profile" } as const;
/** Hour of day, sensible and latent cooling, MBH. Made up. */
const PROFILE = [[0, 30, 8], [3, 28, 8], [6, 34, 10], [9, 72, 24], [12, 110, 36], [15, 138, 40], [18, 96, 30], [21, 48, 14], [24, 30, 8]];

/**
 * G-032: charts as views. Three read the campus room schedule, so they follow the
 * rooms; the fourth is typed and says so. Run after the Room Schedule exists.
 */
export function showcaseLiveCharts(): readonly Command[] {
  const rooms = { id: "rooms", source: "schedule", params: { viewId: "view-sched-rooms" } };
  const size = { x: 370, y: 240 };
  return [
    { type: "create_sheet", sheetId: LIVE_CHARTS_SHEET, number: "G-032", name: "LIVE CHARTS", discipline: "general", group: "Coordination", sortOrder: 816 },
    {
      type: "create_view", viewId: LIVE_CHARTS.area, name: "Room area by use", viewType: "chart",
      props: { discipline: "general", chart: { v: 1, space: "xy", size, sources: [rooms], axes: { x: { label: "Area" }, y: { label: "Use" } }, layers: [{ id: "area", source: "rooms", mark: "bar", fields: { y: "space_use", x: "area" }, aggregate: "sum" }] } },
    },
    {
      type: "create_view", viewId: LIVE_CHARTS.people, name: "People by room use", viewType: "chart",
      props: { discipline: "general", chart: { v: 1, space: "xy", size, sources: [rooms], axes: { x: { label: "People" }, y: { label: "Use" } }, layers: [{ id: "people", source: "rooms", mark: "bar", fields: { y: "space_use", x: "occupants" }, aggregate: "sum" }] } },
    },
    {
      type: "create_view", viewId: LIVE_CHARTS.density, name: "People and room area", viewType: "chart",
      props: { discipline: "general", chart: { v: 1, space: "xy", size, sources: [rooms], axes: { x: { label: "Room area" }, y: { label: "People" } }, layers: [{ id: "rooms", source: "rooms", mark: "scatter", fields: { x: "area", y: "occupants", series: "space_use" } }] } },
    },
    {
      type: "create_view", viewId: LIVE_CHARTS.profile, name: "Cooling load, design day", viewType: "chart",
      props: { discipline: "general", chart: {
        v: 1, space: "xy", size,
        sources: [{ id: "typed", source: "table", params: { columns: [{ id: "hour", label: "Hour", unit: "h" }, { id: "sensible", label: "Sensible", unit: "MBH" }, { id: "latent", label: "Latent", unit: "MBH" }], rows: PROFILE } }],
        axes: { x: { label: "Hour of day", scale: "time" }, y: { label: "Cooling load", unit: "MBH", min: 0 } },
        layers: [
          { id: "sensible", source: "typed", mark: "line", fields: { x: "hour", y: "sensible" } },
          { id: "latent", source: "typed", mark: "line", fields: { x: "hour", y: "latent" } },
        ],
        references: [{ id: "capacity", axis: "y", at: { value: 150, unit: "MBH" }, label: "UNIT CAPACITY 150 MBH" }],
      } },
    },
    { type: "place_viewport", viewportId: "vp-g032-area", sheetId: LIVE_CHARTS_SHEET, viewId: LIVE_CHARTS.area, center: { x: 210, y: 145 } },
    { type: "place_viewport", viewportId: "vp-g032-people", sheetId: LIVE_CHARTS_SHEET, viewId: LIVE_CHARTS.people, center: { x: 605, y: 145 } },
    { type: "place_viewport", viewportId: "vp-g032-profile", sheetId: LIVE_CHARTS_SHEET, viewId: LIVE_CHARTS.profile, center: { x: 210, y: 420 } },
    { type: "place_viewport", viewportId: "vp-g032-density", sheetId: LIVE_CHARTS_SHEET, viewId: LIVE_CHARTS.density, center: { x: 605, y: 420 } },
    {
      type: "create_text_note", itemId: "note-g032-charts", ownerId: LIVE_CHARTS_SHEET, at: { x: 25, y: 570 }, width: 380,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: CHARTS THAT FOLLOW THE MODEL", bold: true }] },
        { runs: [{ text: "Three of these read the Room Schedule. Change a room and they redraw, on screen and in the PDF." }] },
        { runs: [{ text: "The cooling profile was typed into the chart, so it prints TYPED VALUES. Its numbers are made up." }] },
        { runs: [{ text: "Scripts make the same charts with charts.create; see the live-charts example." }] },
      ],
    },
    { type: "create_sheet", sheetId: REPEATED_CHART_SHEET, number: "G-033", name: "ONE CHART ON TWO SHEETS", discipline: "general", group: "Coordination", sortOrder: 817 },
    { type: "place_viewport", viewportId: "vp-g033-area", sheetId: REPEATED_CHART_SHEET, viewId: LIVE_CHARTS.area, center: { x: 210, y: 145 } },
    {
      type: "create_text_note", itemId: "note-g033-charts", ownerId: REPEATED_CHART_SHEET, at: { x: 25, y: 300 }, width: 380,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: ONE CHART ON TWO SHEETS", bold: true }] },
        { runs: [{ text: "This is the Room area by use chart from G-032, not a copy. Change it once and both sheets change." }] },
      ],
    },
  ];
}

// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { UNIT_SCHEMATIC_UNIT } from "./showcase-unit-schematic";

export const PSYCHROMETRIC_SHEET = "sheet-m320";
export const PSYCHROMETRIC_CHARTS = { unit: "view-m320-unit", day: "view-m320-day" } as const;
/** Hour of day, room dry bulb and humidity, supply dry bulb and dew point: °F and %. Made up. */
const DAY = [[2, 78, 62, 60, 55], [6, 77, 66, 59, 56], [10, 75, 57, 56, 53], [14, 75, 54, 55, 52], [18, 75.5, 56, 56, 53], [22, 77, 60, 59, 55]];
const LIMIT = { id: "limit", axis: "relative_humidity", at: { value: 60, unit: "%" }, label: "60% RH LIMIT" };

/**
 * M-320: psychrometric charts. The first is live: it solves M-312's unit for
 * each drawing. The second holds typed hours and says so. Run after M-312.
 */
export function showcasePsychrometric(): readonly Command[] {
  const size = { x: 370, y: 300 };
  return [
    { type: "create_sheet", sheetId: PSYCHROMETRIC_SHEET, number: "M-320", name: "PSYCHROMETRIC CHARTS", discipline: "mechanical", group: "Mechanical", sortOrder: 420 },
    {
      type: "create_view", viewId: PSYCHROMETRIC_CHARTS.unit, name: "RTU-5R air states, cooling design hour", viewType: "chart",
      props: { discipline: "mechanical", chart: {
        v: 1, space: "mech.psychrometric", size,
        sources: [{ id: "unit", source: "mech.unit_air_states", params: { unit: UNIT_SCHEMATIC_UNIT } }],
        axes: { x: { unit: "degF", min: 40, max: 110 }, y: { unit: "gr/lb", min: 0, max: 160 } },
        layers: [
          { id: "process", source: "unit", mark: "line", fields: { dry_bulb: "dry_bulb", humidity_ratio: "humidity_ratio", series: "group" }, named: "none" },
          { id: "states", source: "unit", mark: "scatter", fields: { dry_bulb: "dry_bulb", humidity_ratio: "humidity_ratio", label: "point" }, named: "none" },
        ],
        references: [LIMIT],
      } },
    },
    {
      type: "create_view", viewId: PSYCHROMETRIC_CHARTS.day, name: "Room and supply air through a day", viewType: "chart",
      props: { discipline: "mechanical", chart: {
        v: 1, space: "mech.psychrometric", size,
        sources: [{ id: "day", source: "table", params: { columns: [{ id: "hour", label: "Hour" }, { id: "room", label: "Room dry bulb", unit: "degF" }, { id: "rh", label: "Room humidity", unit: "%" }, { id: "supply", label: "Supply dry bulb", unit: "degF" }, { id: "dew", label: "Supply dew point", unit: "degF" }], rows: DAY } }],
        axes: { x: { unit: "degF", min: 40, max: 100 }, y: { unit: "gr/lb", min: 0, max: 140 } },
        layers: [
          { id: "room", source: "day", mark: "scatter", fields: { dry_bulb: "room", relative_humidity: "rh" }, label: "Room" },
          { id: "supply", source: "day", mark: "scatter", fields: { dry_bulb: "supply", dew_point: "dew" }, label: "Supply air" },
        ],
        references: [LIMIT],
      } },
    },
    { type: "place_viewport", viewportId: "vp-m320-unit", sheetId: PSYCHROMETRIC_SHEET, viewId: PSYCHROMETRIC_CHARTS.unit, center: { x: 210, y: 180 } },
    { type: "place_viewport", viewportId: "vp-m320-day", sheetId: PSYCHROMETRIC_SHEET, viewId: PSYCHROMETRIC_CHARTS.day, center: { x: 605, y: 180 } },
    {
      type: "create_text_note", itemId: "note-m320", ownerId: PSYCHROMETRIC_SHEET, at: { x: 25, y: 370 }, width: 380,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A UNIT'S AIR ON A PSYCHROMETRIC CHART", bold: true }] },
        { runs: [{ text: "The first chart reads the design load and capacity tables on RTU-5R, as M-312 does. Change either and both sheets follow." }] },
        { runs: [{ text: "The second was typed, so it prints TYPED VALUES. Its hours are made up." }] },
        { runs: [{ text: "The curves are worked out at the site's elevation. Scripts make these with charts.create; see the psychrometric-chart example." }] },
      ],
    },
  ];
}

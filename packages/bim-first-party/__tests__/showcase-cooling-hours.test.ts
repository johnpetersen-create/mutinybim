// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * M-322 (#2505): the cooling load of the rooms on RTU-1 by hour, live, added
 * at the same hour and room by room.
 */
import { buildSheetSceneFor, commandSchema, evaluateChart, executeCommand, findImpactedSheets, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { COOLING_HOURS_CHARTS, COOLING_HOURS_SHEET } from "../src/seed/showcase-cooling-hours";

installFirstPartyAddOns();

function run(model: ModelState, command: unknown): ModelState {
  const done = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}
function chartOf(model: ModelState, id: string) {
  const view = model.elements[id];
  if (view?.kind !== "view" || !view.props?.chart) throw new Error(`${id} is not a chart`);
  const result = evaluateChart(model, view.props.chart);
  if ("refused" in result) throw new Error(result.refused);
  return result.drawing;
}

describe("Showcase M-322 cooling load by hour", () => {
  const model = createShowcaseDemoModel();
  const rooms = (m: ModelState) => chartOf(m, COOLING_HOURS_CHARTS.rooms).series;

  it("draws one line per room, and a peak together that is lower than their own peaks added up", () => {
    const tops = rooms(model).map((s) => Math.max(...s.points.map((p) => p?.y ?? 0)));
    expect(tops.length).toBeGreaterThan(3);
    const together = chartOf(model, COOLING_HOURS_CHARTS.together);
    expect(together.statuses).toEqual([]);
    const peak = together.references[0]?.at ?? 0;
    expect(peak).toBeGreaterThan(Math.max(...tops));
    expect(peak).toBeLessThan(tops.reduce((sum, t) => sum + t, 0));
  });

  it("moves when a room does, and marks the sheet changed", () => {
    const warmer = run(model, { type: "set_element_values", elementIds: ["sp-201"], values: { "mechanical.cooling_setpoint_c": 26.5 } });
    expect(rooms(warmer).map((s) => s.points)).not.toEqual(rooms(model).map((s) => s.points));
    expect(findImpactedSheets(model, warmer).map((s) => s.sheetId)).toContain(COOLING_HOURS_SHEET);
  });

  it("prints what the numbers rest on", () => {
    const text = buildSheetSceneFor(model, COOLING_HOURS_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
    expect(text.match(/Quick estimate, not EnergyPlus/g)).toHaveLength(2);
    expect(text).not.toMatch(/CAN'T BE DRAWN|labels don't fit/);
  });
});

// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The cooling load by hour as chart rows: the quick estimate's own hours, the
 * rooms added at the same hour, and what the chart says about them.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { chartDefinitionSchema, commandSchema, evaluateChart, executeCommand, siteOf, withUpgradePolicy, type ChartRows, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { evaluateAnalyticalDesignDaySpaces, unitCoolingPeak } from "@permitzip/bim-pack-thermal";
import { COOLING_HOURS_SOURCE } from "../src/charts/cooling-hours";
import { MECHANICAL_PACK } from "../src/pack";

const ROOMS = ["sp-201", "sp-203"];
const model = createShowcaseDemoModel();
const spaces = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set(ROOMS) }).spaces;

function read(m: ModelState, params: object): ChartRows {
  const result = COOLING_HOURS_SOURCE.read(m, params);
  if ("refused" in result) throw new Error(result.refused);
  return result;
}
function refusal(m: ModelState, params: object): string | null {
  const result = COOLING_HOURS_SOURCE.read(m, params);
  return "refused" in result ? result.refused : null;
}
function numbers(rows: ChartRows, id: string): readonly number[] {
  const values = rows.columns.find((c) => c.id === id)?.values;
  if (values?.type !== "quantity") throw new Error(`No numbers in ${id}`);
  return [...values.values];
}
function texts(rows: ChartRows, id: string): readonly (string | null)[] {
  const values = rows.columns.find((c) => c.id === id)?.values;
  if (values?.type !== "text") throw new Error(`No text in ${id}`);
  return values.values;
}
function run(m: ModelState, command: object): ModelState {
  const done = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command) as Command));
  if (!done.ok) throw new Error(done.error.message);
  return done.model;
}

describe("the cooling load by hour", () => {
  it("adds the rooms at the same hour, so its top is the load they reach together", () => {
    const rows = read(model, { rooms: ROOMS });
    const total = numbers(rows, "total");
    const peak = unitCoolingPeak({ rooms: spaces, outdoorAirM3PerS: 0, fanHeatW: 0 });
    if (!peak) throw new Error("The rooms have no peak");
    const at = total.indexOf(Math.max(...total));
    expect(total[at]).toBeCloseTo(peak.totalW, 6);
    expect((numbers(rows, "hour")[at] ?? 0) / 3600).toBe(peak.hour);
    expect(numbers(rows, "sensible")[at]).toBeCloseTo(peak.roomSensibleW, 6);
    expect(numbers(rows, "latent")[at]).toBeCloseTo(peak.roomLatentW, 6);
    // One day: the one they peak on.
    const name = siteOf(model).designConditions?.find((c) => c.id === peak.conditionId)?.label;
    expect([...new Set(texts(rows, "day"))]).toEqual([name]);
    expect(rows.notes?.[0]).toBe(`Design day: ${name}, when these rooms peak together`);
  });

  it("gives each room its own hours, named, with the room behind each row", () => {
    const rows = read(model, { rooms: ROOMS, by: "room", day: "all" });
    expect(new Set(rows.elementIds)).toEqual(new Set(ROOMS));
    expect(new Set(texts(rows, "room")).size).toBe(2);
    for (const id of ROOMS) {
      const hours = spaces.find((s) => s.spaceId === id)?.coolingHours ?? [];
      expect(hours.length).toBeGreaterThan(0);
      expect(numbers(rows, "sensible").filter((_, i) => rows.elementIds?.[i] === id)).toEqual(hours.map((h) => h.roomSensibleW));
    }
  });

  it("follows the rooms a unit serves, and names the design day", () => {
    const rows = read(model, { unit: "rtu-1", day: "all" });
    expect(rows.notes?.[0]).toMatch(/^Quick estimate, not EnergyPlus\. \d+ rooms, without outdoor air or fan heat$/);
    const summer = (siteOf(model).designConditions ?? []).filter((c) => c.season === "summer").map((c) => c.label);
    expect([...new Set(texts(rows, "day"))]).toEqual(summer);
    expect(COOLING_HOURS_SOURCE.choices(model)).toContainEqual(expect.objectContaining({ params: { unit: "rtu-1" } }));
  });

  it("changes with the model: a warmer room needs less cooling", () => {
    const warmer = run(model, { type: "set_element_values", elementIds: ["sp-201"], values: { "mechanical.cooling_setpoint_c": 26.5 } });
    const top = (m: ModelState) => Math.max(...numbers(read(m, { rooms: ["sp-201"] }), "total"));
    expect(top(warmer)).toBeLessThan(top(model));
  });

  it("says what to do when it has no rooms, no unit or no summer design day", () => {
    expect(refusal(model, { rooms: ["gone"] })).toContain("Pick its rooms again");
    expect(refusal(model, { unit: "gone" })).toContain("Pick another");
    expect(refusal(model, { rooms: ROOMS, unit: "rtu-1" })).toContain("not both");
    expect(refusal(model, { rooms: ROOMS, day: "gone" })).toContain("Pick another");
    const winterOnly = (siteOf(model).designConditions ?? []).filter((c) => c.season !== "summer");
    expect(winterOnly.length).toBeGreaterThan(0);
    const site = model.elements.site;
    const cold = { ...model, elements: { ...model.elements, site: { ...site, designConditions: winterOnly } } } as unknown as ModelState;
    expect(refusal(cold, { rooms: ROOMS })).toContain("no summer design day");
  });

  it("draws separate lines for two rooms with the same label without changing the sum", () => {
    const elements = { ...model.elements };
    for (const id of ROOMS) {
      const room = elements[id];
      if (room?.kind !== "space") throw new Error(id);
      elements[id] = { ...room, name: "Office", number: "" };
    }
    const renamed = { ...model, elements };
    const def = chartDefinitionSchema.parse({
      v: 1, space: "xy",
      sources: [{ id: "load", source: "mech.cooling_hours", params: { rooms: ROOMS, by: "room" } }],
      layers: [{ id: "total", source: "load", mark: "line", fields: { x: "hour", y: "total", series: "room" } }],
    });
    const result = withPackSet(PackSet.create([MECHANICAL_PACK]), () => evaluateChart(renamed, def));
    if ("refused" in result) throw new Error(result.refused);
    expect(result.drawing.series.map((s) => s.label).sort()).toEqual(["Office (1)", "Office (2)"]);
    expect(numbers(read(renamed, { rooms: ROOMS }), "total")).toEqual(numbers(read(model, { rooms: ROOMS }), "total"));
  });

  it("prints on a chart with what the numbers rest on", () => {
    const def = chartDefinitionSchema.parse({
      v: 1, space: "xy",
      sources: [{ id: "load", source: "mech.cooling_hours", params: { rooms: ROOMS } }],
      axes: { x: { unit: "h", min: 0, max: 24, step: 4 } },
      layers: [{ id: "sensible", source: "load", mark: "line", fields: { x: "hour", y: "sensible" } }, { id: "latent", source: "load", mark: "line", fields: { x: "hour", y: "latent" } }],
    });
    const result = withPackSet(PackSet.create([MECHANICAL_PACK]), () => evaluateChart(model, def));
    if ("refused" in result) throw new Error(result.refused);
    expect(result.drawing.series.map((s) => s.label)).toEqual(["Sensible load", "Latent load"]);
    expect(result.drawing.notes).toContain("Quick estimate, not EnergyPlus. 2 rooms, without outdoor air or fan heat");
    expect(result.drawing.statuses).toEqual([]);
  });
});

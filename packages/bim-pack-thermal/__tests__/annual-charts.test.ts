// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import {
  ANNUAL_SERIES_SOURCE, annualChartCommands, annualChartOutputs, annualChartPlan, readAnnualCharts,
} from "../src";

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const input = (key: string) => ({ op: "energy", inputs: [[key, "Zone Air System Sensible Heating Energy"]] });
const scope = { version: 1, zones: 1, digits: 3 };
function fixture(settings: object, unit = "kWh", comments = months.map(() => 0)): ModelState {
  const params = {
    annualStudy: { ...scope, ...settings },
    columns: [{ id: "period", label: "Month" }, { id: "one", label: "First", unit }, { id: "two", label: "Second", unit }],
    rows: months.map((m, i) => [m, comments[i], 2]),
  };
  return { revision: 1, modelId: "test", settings: {}, connections: [], elements: {
    v: { id: "v", kind: "view", viewType: "chart", version: 1, authoredRev: {}, name: "Annual", props: {
      scale: 1, chart: { v: 1, space: "xy", axes: { y: { min: 0, max: 5 } }, sources: [{ id: "data", source: "table", params }],
        layers: [{ id: "a", mark: "bar", source: "data", fields: { x: "period", y: "one" } }] },
    } },
  } } as unknown as ModelState;
}
const twelve = (n: number) => months.map(() => n);

it("preserves the view and replaces the seed once, then updates only its saved analysis", () => {
  let model = fixture({ profiles: [input("a"), input("b")], share: 0.25 });
  for (const annual of [24, 0]) {
    const plan = annualChartPlan(model, ["a"], []);
    expect(plan.profiles).toHaveLength(2);
    const outputs = annualChartOutputs(plan, { "Output:Variable": { existing: { key_value: "existing" } } });
    expect(Object.keys(outputs["Output:Variable"])).toHaveLength(3);
    const annualCharts = readAnnualCharts(plan, [twelve(annual), twelve(12)], []);
    const solved = { annualCharts, status: "succeeded", watchedElementIds: [], engineVersion: "26.1" };
    const run = { ranAt: "2026-01-01T00:00:00.000Z" };
    expect(annualChartCommands(model, { ...solved, status: "failed" }, run)).toEqual([]);
    const commands = annualChartCommands(model, solved, run);
    expect(commands.length).toBe(annual ? 2 : 1);
    for (const cmd of commands) {
      const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
      if (!r.ok) throw Error(r.error.message);
      model = r.model;
    }
    const view = model.elements["v"];
    const source = view?.kind === "view" && view.props?.chart?.sources[0];
    if (!source) throw Error("No chart");
    expect(view?.kind === "view" && view.props?.chart?.axes?.y?.max).toBeUndefined();
    expect(source.source).toBe("thermal.annual_series");
    const result = ANNUAL_SERIES_SOURCE.read(model, source.params);
    if ("refused" in result) throw Error(result.refused);
    expect(result.status.kind).toBe("saved");
    expect(result.columns[1]?.values.values[0]).toBe(annual * 0.25 * 3600000);
  }
});

it("computes area charges separately in each COP scenario and allocates the fee once", () => {
  const areas = [0.25, 0.75].map((share, i) => ({ direct: input("d" + i), ideal: input("i" + i), share }));
  const rows = [0, 1].map(area => {
    const cost = { areas, area, shared: input("unit"), rate: 0.1, fixed: 20, cop: 3 };
    const plan = annualChartPlan(fixture({ cost }, "USD"), ["a"], []);
    const read = readAnnualCharts(plan, [40, 90, 60, 70, 0].map(twelve), []);
    return read[0]?.rows[0];
  });
  // 100 + 100 kWh, then 120 + 100 kWh. The combined fee stays $20.
  expect(rows).toEqual([["Jan", 20, 22.909], ["Jan", 20, 19.091]]);
});

it("keeps the metered series, refuses mismatched scopes, wrong periods and partial outputs", () => {
  const observed = twelve(300);
  const dates = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2024, i - 1, 10)).toISOString().slice(0, 10));
  const spec = { profiles: [{ op: "billEnergy", dates, inputs: [["", "Electricity:Facility"]] }], observed, zoneNames: ["clinic"] };
  const model = fixture(spec, "kWh", observed);
  expect(annualChartPlan(model, ["expanded"], []).profiles).toEqual([]);
  expect(annualChartPlan(fixture(spec, "kWh", twelve(3)), ["clinic"], []).profiles).toEqual([]);
  const plan = annualChartPlan(model, ["clinic"], []);
  expect(readAnnualCharts(plan, [twelve(290)], [])[0]?.rows[0]).toEqual(["Jan", 300, 290]);
  const read = readAnnualCharts(plan, [twelve(290)], []);
  const [record] = annualChartCommands(model, { annualCharts: read, status: "succeeded", watchedElementIds: [], engineVersion: "26.1" }, { ranAt: "2026-01-01T00:00:00.000Z" });
  if (record?.type !== "save_analysis_result") throw Error("No billing result");
  for (const first of [300, 900]) {
    const values = record.values.map((v, i) => i ? v : { ...v, value: first }).reverse();
    const saved = withUpgradePolicy(() => true, () => executeCommand(model, { ...record, values }));
    if (!saved.ok) throw Error(saved.error.message);
    const reading = ANNUAL_SERIES_SOURCE.read(saved.model, { ...plan.charts[0]?.binding, viewId: "v" });
    if (first === 300) expect(reading).toHaveProperty("status");
    else expect(reading).toHaveProperty("refused");
  }
  for (const bad of [undefined, [null], [[12]], [twelve(NaN)], [twelve(12), twelve(13)]]) {
    expect(readAnnualCharts(plan, bad, [])).toEqual([]);
  }
});

function savedEnergy() {
  let model = fixture({ profiles: [input("a"), input("b")] });
  const plan = annualChartPlan(model, ["a"], []);
  const annualCharts = readAnnualCharts(plan, [twelve(2), twelve(1)], []);
  const result = { annualCharts, status: "succeeded", watchedElementIds: [], engineVersion: "26.1" };
  const run = { ranAt: "2026-01-01T00:00:00.000Z" };
  const commands = annualChartCommands(model, result, run);
  for (const cmd of commands) {
    const applied = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!applied.ok) throw Error(applied.error.message);
    model = applied.model;
  }
  const record = commands[0], view = model.elements.v;
  if (record?.type !== "save_analysis_result" || view?.kind !== "view" || !view.props?.chart) throw Error("No result");
  const params = plan.charts[0]?.binding;
  if (!params) throw Error("Missing binding");
  return { model, view, chart: view.props.chart, record, result, run, params };
}

it("validates the annual chart, units and each saved cell before drawing", () => {
  const { model, params, record } = savedEnergy();
  const linked = { ...params, viewId: "v" };
  expect(ANNUAL_SERIES_SOURCE.read(model, linked)).toMatchObject({ status: { kind: "saved" } });
  const columns = params.columns.map((c, i) => i ? { ...c, unit: "J" } : c);
  const rows = [...params.rows].reverse();
  for (const bad of [{ ...linked, columns }, { ...linked, rows }]) {
    expect(ANNUAL_SERIES_SOURCE.read(model, bad)).toHaveProperty("refused");
  }
  for (const change of [{ key: "99" }, { quantity: "other" }, { unit: "J" }, { mode: "designDay" }]) {
    const values = record.values.map((v, i) => i ? v : { ...v, ...change });
    const applied = withUpgradePolicy(() => true, () => executeCommand(model, { ...record, values }));
    if (!applied.ok) throw Error(applied.error.message);
    expect(ANNUAL_SERIES_SOURCE.read(applied.model, linked)).toHaveProperty("refused");
  }
});

it("checks fixed annual chart ranges in the axis unit and retains those that still fit", () => {
  const { model, view, chart, result, run } = savedEnergy();
  for (const max of [5000, 7200]) {
    const updated = { ...chart, axes: { y: { min: 0, max, unit: "kJ" } } };
    const state = { ...model, elements: { ...model.elements, v: { ...view, props: { ...view.props, chart: updated } } } };
    const link = annualChartCommands(state, result, run).find(c => c.type === "set_view_properties");
    if (max === 7200) expect(link).toBeUndefined();
    else {
      expect(link?.props.chart?.axes?.y?.unit).toBe("kJ");
      expect(link?.props.chart?.axes?.y?.max).toBeUndefined();
    }
  }
});

it("isolates malformed humidity profiles so a valid energy request still runs", () => {
  const good = fixture({ profiles: [input("a"), input("b")] });
  for (const [op, unit] of [["hoursAbove", "h"], ["netDrying", "kg"]] as const) {
    const profile = { op, inputs: [["a", "Humidity"], ["b", "Humidity"]], ...(op === "hoursAbove" ? { limit: 50 } : {}) };
    const bad = fixture({ profiles: [profile, profile] }, unit).elements.v;
    if (bad?.kind !== "view") throw Error("Missing fixture");
    const warnings: string[] = [];
    const plan = annualChartPlan({ ...good, elements: { ...good.elements, bad: { ...bad, id: asElementId("bad") } } }, ["a"], warnings);
    expect(plan.profiles).toEqual([input("a"), input("b")]);
    expect(warnings).toHaveLength(1);
  }
});

it("releases the axis for a stack of seven, retaining it for two separate bars of three and four", () => {
  const { model, view, chart, result, run } = savedEnergy();
  for (const stacked of [false, true]) {
    const layers = ["one", "two"].map(y => ({ id: y, source: "data", mark: "bar" as const, fields: { x: "period", y }, stacked }));
    const state = { ...model, elements: { ...model.elements, v: { ...view, props: { ...view.props, chart: { ...chart, layers } } } } };
    const plan = annualChartPlan(state, ["a"], []);
    for (const [one, two] of [[1, 1], [3, 4]] as const) {
      const annualCharts = readAnnualCharts(plan, [twelve(one), twelve(two)], []);
      const link = annualChartCommands(state, { ...result, annualCharts }, run).find(c => c.type === "set_view_properties");
      if (stacked && one + two > 5) {
        expect(link).toBeDefined();
        expect(link?.props.chart?.axes?.y?.max).toBeUndefined();
      } else expect(link).toBeUndefined();
    }
  }
});

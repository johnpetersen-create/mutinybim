// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { ANNUAL_COMFORT_SOURCE, comfortCommands, comfortRequests, compileModelToEpJson, parseEnergyPlusSummaryOutput, readComfort } from "../src";

const id = asElementId("r1");
const core = { version: 1, authoredRev: {} };
const params = { rooms: [{ id, label: "Studio" }], limitF: 76 };
const typed = { id: "annualComfort", source: "table", params: {
  columns: [{ id: "room", label: "Room" }, { id: "time", label: "Year", unit: "%" }, { id: "spaceId", label: "Space" }, { id: "limitF", label: "Threshold", unit: "degF" }],
  rows: [["Studio", 25, id, 76]],
} };
function fixture(source: object): ModelState {
  const outline = [{ x: 0, y: 0 }, { x: 7600, y: 0 }, { x: 7600, y: 6000 }, { x: 0, y: 6000 }];
  return { modelId: "test", revision: 1, connections: [], settings: {}, elements: {
    level: { ...core, id: "level", kind: "level", name: "Level 1", elevationMm: 0, buildingStory: true },
    r1: { ...core, id, kind: "space", number: "1", name: "Studio", levelId: "level", bounds: { kind: "outline", outline }, origin: { kind: "drawn" }, ceilingHeightMm: 2700 },
    v: { ...core, id: "v", kind: "view", viewType: "chart", name: "Annual comfort", props: { scale: 1, chart: {
      v: 1, space: "xy", sources: [source], layers: [{ id: "warm", source: "annualComfort", mark: "bar", fields: { x: "room", y: "time" } }],
    } } },
  } } as unknown as ModelState;
}

// EnergyPlus 26.1 Output:Table:TimeBins, hours at zone timestep resolution.
function csv(zone: string, hours: number, year = 8760) {
  return ["REPORT:,ZONE MEAN AIR TEMPERATURE [C]", "FOR:," + zone.toUpperCase(), "Values in table are in hours.", "Time Bin Results",
    ",Interval Start,less than,24.4444<=,equal to or more than,Row", ",Interval End,24.4444,24.9444>,24.9444,Total",
    ",January,600,100,44,744", [",Total", year - hours, hours / 4, hours * 0.75, year].join(",")].join("\n");
}

it("refreshes one explicitly linked chart on successive annual writes, including a real zero", () => {
  let model = fixture(typed);
  for (const hours of [2190, 0]) {
    const compiled = compileModelToEpJson(model, { annual: {} });
    const zone = compiled.comfortRequests?.[0]?.zone;
    if (!zone) throw new Error("Missing annual report");
    expect(compiled.epJson["Output:Table:TimeBins"]).toMatchObject({ "Comfort 0": { key_value: zone, interval_count: 1 } });
    expect(compiled.epJson["Output:Variable"]).toMatchObject({
      "Comfort room 0": { key_value: zone, variable_name: "Zone Mean Air Temperature", reporting_frequency: "RunPeriod" },
    });
    const { annualComfort } = parseEnergyPlusSummaryOutput(compiled, {}, csv(zone, hours));
    const result = { status: "succeeded", engineVersion: "26.1", annualComfort, watchedElementIds: compiled.watchedElementIds } as const;
    const run = { ranAt: "2026-01-01T00:00:00.000Z" };
    expect(comfortCommands(model, { ...result, status: "failed" }, run)).toEqual([]);
    const commands = comfortCommands(model, result, run);
    expect(commands.map(c => c.type)).toEqual(hours ? ["save_analysis_result", "set_view_properties"] : ["save_analysis_result"]);
    for (const command of commands) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!applied.ok) throw new Error(applied.error.message);
      model = applied.model;
    }
    const view = model.elements["v"];
    expect(view?.kind === "view" && view.props?.chart?.sources[0]?.source).toBe("thermal.annual_comfort");
    const chart = ANNUAL_COMFORT_SOURCE.read(model, params);
    expect(chart).toMatchObject({ status: { kind: "saved" }, elementIds: [id] });
    if ("refused" in chart) throw new Error(chart.refused);
    expect(chart.columns[1]?.values.values[0]).toBe(hours / 8760);
  }
  const edited = { ...model, elements: { ...model.elements, [id]: { ...model.elements[id], name: "Office" } } } as ModelState;
  expect(ANNUAL_COMFORT_SOURCE.read(edited, params)).toMatchObject({ status: { kind: "out_of_date" } });
});

it("leaves design days, partial periods and ordinary tables alone", () => {
  const model = fixture(typed);
  expect(compileModelToEpJson(model).comfortRequests).toBeUndefined();
  expect(compileModelToEpJson(model, { annual: { endMonth: 6 } }).comfortRequests).toBeUndefined();
  expect(compileModelToEpJson(fixture({ ...typed, id: "data" }), { annual: {} }).comfortRequests).toBeUndefined();
});

it("uses the reported year length and refuses missing, truncated, duplicate and inconsistent tables", () => {
  const request = [{ spaceId: id, zone: "Studio", limitF: 76 }];
  const annual = csv("Studio", 900);
  for (const bad of [undefined, csv("Other", 900), csv("Studio", 90, 744), annual + "\n" + annual,
    annual.replace("24.4444<=", "26.67<="), annual.replace(",225,", ",,"), annual.replace(",225,", ",12,")]) {
    const warnings: string[] = [];
    expect(readComfort(request, bad, warnings)).toEqual([]);
    expect(warnings).toHaveLength(1);
  }
  expect(readComfort(request, csv("Studio", 8784, 8784), [])).toMatchObject([{ totalHours: 8784, aboveHours: 8784 }]);
});

it("distinguishes starting percentages from simulation results and skips missing rooms", () => {
  const rooms = [{ id, label: "Studio", initialPercent: 12 }];
  const linked = { ...typed, source: "thermal.annual_comfort", params: { rooms, limitF: 76 } };
  const model = fixture(linked);
  expect(ANNUAL_COMFORT_SOURCE.read(model, linked.params)).toMatchObject({ status: { kind: "typed" } });
  expect(ANNUAL_COMFORT_SOURCE.read(model, params)).toHaveProperty("refused");
  const compiled = compileModelToEpJson(model, { annual: {} });
  expect(compiled.epJson["Output:Table:TimeBins"]).toMatchObject({
    "Comfort 0": { interval_size: 0.5, interval_start: expect.closeTo(24.444444445, 8) },
  });
  const missing = fixture({ ...linked, params: { ...params, rooms: [...rooms, { id: "missing", label: "Other" }] } });
  const skipped = compileModelToEpJson(missing, { annual: {} });
  expect(skipped.comfortRequests).toBeUndefined();
  expect(skipped.warnings).toContain("Select rooms with one thermal zone each to refresh Annual comfort.");
});

it("does not request or relink deleted charts or save to a deleted space", () => {
  const m = fixture(typed);
  const without = (key: string) => ({ ...m, elements: { ...m.elements, [key]: { ...m.elements[key], deleted: true } } }) as ModelState;
  const result = { status: "succeeded", engineVersion: "26.1", watchedElementIds: [id],
    annualComfort: [{ spaceId: id, zone: "Studio", limitF: 76, aboveHours: 450, totalHours: 8760 }] } as const;
  const run = { ranAt: "2026-01-01T00:00:00.000Z" };
  expect(compileModelToEpJson(without("v"), { annual: {} }).comfortRequests).toBeUndefined();
  expect(comfortCommands(without("v"), result, run).some(c => c.type === "set_view_properties")).toBe(false);
  expect(comfortCommands(without(id), result, run)).toEqual([]);
});

it("never mixes incompatible year lengths in the same chart", () => {
  const requests = [{ spaceId: id, zone: "Studio", limitF: 76 }, { spaceId: asElementId("r2"), zone: "Office", limitF: 76 }];
  const warnings: string[] = [];
  expect(readComfort(requests, csv("Studio", 250) + "\n" + csv("Office", 300, 8784), warnings)).toEqual([]);
  expect(warnings).toHaveLength(1);
});

it("preserves a shared two-room chart when a run includes only its first room", () => {
  const second = asElementId("r2");
  const both = { rooms: [...params.rooms, { id: second, label: "Office" }], limitF: 76 };
  const m = fixture({ ...typed, source: "thermal.annual_comfort", params: both });
  const solo = fixture({ ...typed, source: "thermal.annual_comfort", params });
  const room = m.elements.r1;
  const view = solo.elements.v;
  if (room?.kind !== "space" || view?.kind !== "view") throw new Error("Missing room or solo chart");
  let model: ModelState = { ...m, elements: {
    ...m.elements,
    r2: { ...room, id: second, name: "Office", number: "2" },
    solo: { ...view, id: asElementId("solo"), name: "Solo" },
  } };
  const warnings: string[] = [];
  expect(comfortRequests(model, new Map([["Studio", id]]), warnings)).toEqual([]);
  expect(warnings).toContainEqual(expect.stringContaining("Shared rooms"));
  expect(comfortRequests(model, new Map([["Studio", id], ["Office", second]]), [])).toHaveLength(2);
  function save(rooms: typeof both.rooms, day: string) {
    const annualComfort = rooms.map(r => ({ spaceId: asElementId(r.id), zone: r.label, limitF: 76, totalHours: 8760, aboveHours: 500 }));
    const result = { status: "succeeded", engineVersion: "26.1", annualComfort, watchedElementIds: [id, second] } as const;
    for (const command of comfortCommands(model, result, { ranAt: day + "T00:00:00.000Z" })) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!applied.ok) throw new Error(applied.error.message);
      model = applied.model;
    }
  }
  save(both.rooms, "2026-01-01");
  const complete = ANNUAL_COMFORT_SOURCE.read(model, both);
  expect(complete).toMatchObject({ status: { kind: "saved" } });
  save(params.rooms, "2026-01-02");
  expect(ANNUAL_COMFORT_SOURCE.read(model, both)).toEqual(complete);
});

it("keeps unrelated thresholds available across chains of overlapping room charts", () => {
  const base = fixture(typed);
  const view = base.elements.v;
  if (view?.kind !== "view" || !view.props?.chart) throw new Error("Missing chart");
  const chart = view.props.chart;
  function linked(key: string, ids: string[], limitF = 76) {
    const rooms = ids.map(room => ({ id: room, label: room }));
    const sources = [{ id: typed.id, source: "thermal.annual_comfort", params: { rooms, limitF } }];
    return { ...view, id: asElementId(key), props: { chart: { ...chart, sources } } };
  }
  const model = { ...base, elements: {
    ...base.elements, v: linked("v", ["a", "b"]), w: linked("w", ["b", "c"]), x: linked("x", ["a"], 72), y: linked("y", ["d"]),
  } } as ModelState;
  const requests = comfortRequests(model, new Map(["a", "b", "d"].map(r => [r, asElementId(r)])), []);
  expect(requests).toEqual([{ spaceId: "a", zone: "a", limitF: 72 }, { spaceId: "d", zone: "d", limitF: 76 }]);
});

it("keeps a typed table when a series still needs one of its extra columns", () => {
  const model = fixture(typed);
  const view = model.elements.v;
  if (view?.kind !== "view" || !view.props?.chart) throw new Error("Missing chart");
  const chart = view.props.chart;
  const layers = chart.layers.map(l => ({ ...l, fields: { ...l.fields, series: "spaceId" } }));
  const changed = { ...model, elements: { ...model.elements, v: { ...view, props: { chart: { ...chart, layers } } } } };
  expect(comfortRequests(changed, new Map([["Studio", id]]), [])).toEqual([]);
});

it("does not label a generic record, damaged hours or an untracked result as saved EnergyPlus comfort", () => {
  const model = fixture({ ...typed, source: "thermal.annual_comfort", params });
  const annualComfort = [{ spaceId: id, zone: "Studio", limitF: 76, aboveHours: 2190, totalHours: 8760 }];
  const [save] = comfortCommands(model, { status: "succeeded", annualComfort, engineVersion: "26.1", watchedElementIds: [id] },
    { ranAt: "2026-01-01T00:00:00.000Z" });
  if (save?.type !== "save_analysis_result") throw Error("No annual save");
  const changed = (name: string, value: number | null) => save.values.map(v => v.quantity === name ? { ...v, value, ...(value === null ? { reason: "No reading" } : {}) } : v);
  for (const variant of [
    { source: "calculation" as const, engine: "Spreadsheet", watchedIds: [], watchedKinds: [],
      values: [{ key: "room", mode: "designDay", quantity: "share", unit: "%", value: 42 }] },
    { source: "calculation" as const }, { engine: "Spreadsheet" }, { watchedIds: [], watchedKinds: [] },
    { values: changed("above", null) }, { values: changed("above", -1) }, { values: changed("duration", 8784) },
    { values: changed("threshold", 77) }, { values: changed("share", 42) },
    { values: save.values.map(v => ({ ...v, mode: "designDay" })) },
  ]) {
    const { ranOnInputs: _digest, ...command } = save;
    const r = withUpgradePolicy(() => true, () => executeCommand(model, { ...command, ...variant }));
    if (!r.ok) throw Error(r.error.message);
    expect(ANNUAL_COMFORT_SOURCE.read(r.model, params)).toHaveProperty("refused");
  }
});

it("protects overlapping rooms in every named source and keeps an independent threshold available", () => {
  const second = asElementId("r2");
  const source = { id: "annualComfort", source: "thermal.annual_comfort", params };
  const model = fixture(source);
  const view = model.elements.v, room = model.elements.r1;
  if (view?.kind !== "view" || !view.props?.chart || room?.kind !== "space") throw Error("No fixture");
  const both = { ...params, rooms: [...params.rooms, { id: second, label: "Office" }] };
  const sources = [{ ...source, id: "other", params: { ...params, limitF: 80 } }, { ...source, params: both }];
  const chart = { ...view.props.chart, sources, layers: [...view.props.chart.layers,
    { id: "other", source: "other", mark: "bar", fields: { x: "room", y: "time" } }] };
  const state = { ...model, elements: { ...model.elements, r2: { ...room, id: second, number: "2", name: "Office" },
    multi: { ...view, id: asElementId("multi"), props: { chart } } } } as ModelState;
  const partial = new Map([["Studio", id]]);
  const complete = new Map([...partial, ["Office", second] as const]);
  expect(comfortRequests(state, complete, [])).toHaveLength(3);
  expect(comfortRequests(state, partial, []).map(r => r.limitF)).toEqual([80]);
  const apply = (selected: ModelState, requests: ReturnType<typeof comfortRequests>, day: number) => {
    const annualComfort = requests.map(r => ({ ...r, aboveHours: day * 1000, totalHours: 8760 }));
    const edits = comfortCommands(selected, { status: "succeeded", annualComfort, watchedElementIds: [id, second], engineVersion: "26.1" },
      { ranAt: "2026-01-0" + day + "T00:00:00.000Z" });
    for (const cmd of edits) {
      const r = withUpgradePolicy(() => true, () => executeCommand(selected, cmd));
      if (!r.ok) throw Error(r.error.message);
      selected = r.model;
    }
    return selected;
  };
  const saved = apply(state, comfortRequests(state, complete, []), 1);
  const updated = apply(saved, [76, 80].map(limitF => ({ zone: "Studio", spaceId: id, limitF })), 2);
  const read = ANNUAL_COMFORT_SOURCE.read(saved, both);
  expect(read).toMatchObject({ status: { kind: "saved" } });
  expect(ANNUAL_COMFORT_SOURCE.read(updated, both)).toEqual(read);
  const other = { ...params, limitF: 80 };
  expect(ANNUAL_COMFORT_SOURCE.read(updated, other)).not.toEqual(ANNUAL_COMFORT_SOURCE.read(saved, other));
});

// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Published capacity tables: stored as given, read at real conditions, never
 * filled in or extrapolated, and fitted to EnergyPlus with the error stated.
 */
import { evaluatePerformanceCurve } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { airflowPastTable, buildCoolingCapacityTables, coolingCapacityAt, coolingTableCautions, stageCapacityGrid, TABLE_AIRFLOW_TOLERANCE, coolingCapacityCurveKey, fitCoolingStage, readCoolingCapacityTables, type CoilFitStage, type CoolingCapacityTableSpec } from "../src";
import { NOMINAL, partTypeWith, syntheticRows, syntheticShr, syntheticSpec, syntheticTotal, tablesOf } from "./synthetic-unit-table";

const fit = (tables: ReturnType<typeof tablesOf>, i = 1): CoilFitStage => {
  const f = fitCoolingStage(tables.stages[i]!);
  if (typeof f === "string") throw new Error(f);
  return f;
};
const withRows = (rows: CoolingCapacityTableSpec["stages"][number]["rows"], over: Partial<CoolingCapacityTableSpec> = {}): CoolingCapacityTableSpec => ({ basis: "gross", source: "Synthetic", stages: [{ airflowCfm: 2000, rows }], ...over });

describe("reading a published table", () => {
  it("gives the published value at a published point and interpolates between them", () => {
    const top = tablesOf(syntheticSpec()).stages[1]!;
    expect(coolingCapacityAt(top, { airflowCfm: 2000, ewbF: 67, edbF: 80, odbF: 95 })).toMatchObject({ ok: true, grossTotalBtuh: 60_000, grossSensibleBtuh: 43_200, grossLatentBtuh: 16_800, compressorKw: null });
    const between = coolingCapacityAt(top, { airflowCfm: 2000, ewbF: 64.5, edbF: 80, odbF: 90 });
    expect(between.ok && between.grossTotalBtuh).toBeCloseTo(syntheticTotal(2, 64.5, 90), 6);
  });

  it("refuses a condition outside the table and names every axis that is out", () => {
    const got = coolingCapacityAt(tablesOf(syntheticSpec()).stages[1]!, { airflowCfm: 2000, ewbF: 74, edbF: 80, odbF: 115 });
    expect(got).toEqual({ ok: false, reason: "stage 2: entering wet bulb 74 °F is outside the published 57 to 72 °F; outdoor temperature 115 °F is outside the published 75 to 105 °F" });
  });

  it("adds a net table's deducted fan heat back to total and sensible, and leaves latent alone", () => {
    const fanBtuh = convert(700, "W", "Btu/h");
    const net = tablesOf(withRows(syntheticRows(2).map((r) => ({ ...r, totalBtuh: r.totalBtuh - fanBtuh, sensibleBtuh: r.sensibleBtuh - fanBtuh })), { basis: "net", stages: [{ airflowCfm: 2000, rows: syntheticRows(2).map((r) => ({ ...r, totalBtuh: r.totalBtuh - fanBtuh, sensibleBtuh: r.sensibleBtuh - fanBtuh })), indoorFanW: 700 }] }));
    const got = coolingCapacityAt(net.stages[0]!, { airflowCfm: 2000, ewbF: 67, edbF: 80, odbF: 95 });
    expect(got.ok && [got.grossTotalBtuh, got.grossSensibleBtuh, got.grossLatentBtuh].map((v) => Math.round(v))).toEqual([60_000, 43_200, 16_800]);
  });

  it("keeps the reheat modes apart, with sensible below zero where the unit heats the air", () => {
    const top = tablesOf(syntheticSpec(true)).stages[1]!;
    const at = { airflowCfm: 2000, ewbF: 67, edbF: 80, odbF: 95 };
    // Hand check: evaporator 1.04 × 60,000 less 0.7 × 60,000 put back; sensible 43,200 less 42,000.
    expect(coolingCapacityAt(top.modes.hot_gas_reheat!, at)).toMatchObject({ ok: true, grossTotalBtuh: 20_400, grossSensibleBtuh: 1_200, grossLatentBtuh: 19_200 });
    const humid = coolingCapacityAt(top.modes.hot_gas_reheat!, { ...at, ewbF: 72, edbF: 75 });
    expect(humid.ok && humid.grossSensibleBtuh).toBeCloseTo(63_600 * (0.42 - 0.7), 6);
    expect(tablesOf(syntheticSpec()).stages[1]!.modes).toEqual({});
  });
});

describe("a stage airflow just outside its table", () => {
  const at = { ewbF: 67, edbF: 80, odbF: 95 };
  const running = (airflowCfm: number, over: Partial<CoolingCapacityTableSpec["stages"][number]> = {}) => tablesOf({ basis: "gross", source: "Synthetic", stages: [{ airflowCfm, rows: syntheticRows(2), ...over }] }).stages[0]!;

  it("is held at the table's nearest airflow up to the rating test's 3%, never extrapolated, and never read as published", () => {
    expect(TABLE_AIRFLOW_TOLERANCE).toBe(0.03);
    const edge = coolingCapacityAt(running(1600), { airflowCfm: 1600, ...at });
    const got = coolingCapacityAt(running(1580), { airflowCfm: 1580, ...at });
    if (!edge.ok || got.ok) throw new Error("the wrong one is published");
    expect(got.reason).toBe("stage 1: airflow 1,580 cfm is outside the published 1,600 to 2,400 cfm, 1.3% under the lowest");
    expect(got.held).toEqual({ grossTotalBtuh: edge.grossTotalBtuh, grossSensibleBtuh: edge.grossSensibleBtuh, grossLatentBtuh: edge.grossLatentBtuh, compressorKw: null });
    // 3% of 1,600 is 48 and of 2,400 is 72.
    expect([1552, 1551, 2472, 2473].map((cfm) => { const r = coolingCapacityAt(running(cfm), { airflowCfm: cfm, ...at }); return !r.ok && r.held !== undefined; })).toEqual([true, false, true, false]);
    // A temperature outside as well leaves nothing to hold.
    expect(coolingCapacityAt(running(1580), { airflowCfm: 1580, ...at, odbF: 112 })).toEqual({ ok: false, reason: `${got.reason}; outdoor temperature 112 °F is outside the published 75 to 105 °F` });
  });

  it("says how far out it is and how much capacity changes with airflow there", () => {
    // Total goes by 0.8 + 0.2 × cfm / 2,000: from 0.96 to 1 over 400 cfm, so 20 cfm is 0.04 / 0.96 / 20 = 0.21%.
    const words = "cooling stage 1: it runs at 1,580 cfm, 1.3% under the lowest airflow in its table. Its capacity is held at the table's 1,600 cfm. That isn't published for its airflow, so it isn't verified. At the change the table prints from there to 2,000 cfm, total would differ by up to 0.2% and sensible by up to 0.2% of total";
    expect(airflowPastTable(running(1580))).toBe(words);
    expect(coolingTableCautions(running(1580))).toEqual([words]);
    expect(airflowPastTable(running(1580), true)).toContain("746 L/s, 1.3% under");
    expect(airflowPastTable(running(1580, { rows: syntheticRows(2).filter((r) => r.airflowCfm === 1600) }))).toMatch(/The table has one airflow, so it doesn't show how much capacity changes with airflow$/);
    for (const cfm of [1600, 2000, 2400, 1500]) expect(airflowPastTable(running(cfm))).toBeNull();
  });

  it("gives EnergyPlus the held table, and refuses one farther out with both ways to fix it", () => {
    expect(stageCapacityGrid(running(1580))).toEqual(stageCapacityGrid(running(1600)));
    const f = fitCoolingStage(running(1580)) as CoilFitStage;
    expect([f.airflowCfm, f.referenceGrossTotalBtuh]).toEqual([1580, syntheticTotal(2, 67, 95, 1600)]);
    expect(evaluatePerformanceCurve(f.curves.capacityOfFlow, 1)).toBeCloseTo(1, 12);
    for (const got of [stageCapacityGrid(running(1500)), fitCoolingStage(running(1500))]) {
      expect(got).toMatch(/airflow 1,500 cfm is outside the published 1,600 to 2,400 cfm, 6\.3% under the lowest\. A table is held at its edge up to 3%, the airflow tolerance of the federal rating test \(10 CFR 431 .*\)\. Correct the stage's airflow, or add the maker's rows for it$/);
    }
  });
});

describe("refusing a table that is not whole", () => {
  const issues = (spec: CoolingCapacityTableSpec) => buildCoolingCapacityTables(spec).issues.join("\n");
  const rows = syntheticRows(2);
  it("names a missing cell instead of filling it", () => {
    expect(issues(withRows(rows.slice(1)))).toMatch(/missing 1 of 144 combinations \(1600 cfm, 57 °F wb, 75 °F db, 75 °F outdoors\)/);
  });
  it("counts sparse combinations without materializing missing rows", () => {
    const sparse = Array.from({ length: 100 }, (_, i) => ({ ...rows[0]!, airflowCfm: 1600 + i, ewbF: 57 + i / 10, edbF: 75 + i / 10, odbF: 95 + i / 10 }));
    expect(issues(withRows(sparse))).toMatch(/missing 99999900 of 100000000 combinations/);
  });
  it("refuses impossible rows", () => {
    expect(issues(withRows([{ ...rows[0]!, sensibleBtuh: rows[0]!.totalBtuh + 1 }, ...rows.slice(1)]))).toMatch(/sensible capacity .* is more than total/);
    expect(issues(withRows([{ ...rows[0]!, ewbF: 90 }, ...rows.slice(1)]))).toMatch(/wet bulb \(90 °F\) is above dry bulb/);
    expect(issues(withRows([rows[0]!, ...rows]))).toMatch(/two rows at 1600 cfm/);
    expect(issues(withRows([{ ...rows[0]!, sensibleBtuh: -10 }, ...rows.slice(1)]))).toMatch(/row 1 needs positive/);
  });
  it("wants the source, and the fan power behind a net rating", () => {
    expect(issues(withRows(rows, { source: " " }))).toMatch(/source is required/);
    expect(issues(withRows(rows, { basis: "net" }))).toMatch(/net table needs indoorFanW/);
  });
  it("names the mode a bad reheat row is in", () => {
    const spec = syntheticSpec(true);
    expect(issues({ ...spec, stages: [{ ...spec.stages[0]!, hotGasReheat: { rows: syntheticRows(1, 0.7).slice(3) } }] })).toMatch(/stage 1, hot gas reheat: the table is missing 3 of 144/);
  });
  it("requires the published source on stored tables too", () => {
    const built = buildCoolingCapacityTables(syntheticSpec());
    const def = partTypeWith(built.curves, built.stageAirflowCfm);
    const read = readCoolingCapacityTables({ def: { ...def, typeValues: { ...def.typeValues, cooling_capacity_source: " " } } });
    expect(read.tables).toBeNull();
    expect(read.issues.join()).toMatch(/source/);
  });

  it("rejects a damaged saved fan deduction rather than clamping or treating kW as W", () => {
    const built = buildCoolingCapacityTables({ basis: "net", source: "Synthetic", stages: [{ airflowCfm: 2000, rows, indoorFanW: 700 }] });
    const key = coolingCapacityCurveKey(1, "fan_power");
    const fan = built.curves[key];
    if (fan?.kind !== "table_lookup") throw new Error("Missing fan fixture");
    for (const change of [{ dependentUnit: "kW" }, { points: fan.points.slice(1) }, { points: fan.points.map(p => ({ ...p, y: -1 })) }]) {
      const bad = { ...built.curves, [key]: { ...fan, ...change } };
      const read = readCoolingCapacityTables({ def: partTypeWith(bad, built.stageAirflowCfm) });
      expect(read.tables).toBeNull();
      expect(read.issues.join()).toMatch(/fan/);
    }
  });

  it("reads nothing from a type with a damaged or half-stored table, and says which", () => {
    const built = buildCoolingCapacityTables(syntheticSpec());
    const { [coolingCapacityCurveKey(2, "sensible_capacity")]: _gone, ...rest } = built.curves;
    expect(readCoolingCapacityTables({ def: partTypeWith(rest, built.stageAirflowCfm) })).toEqual({ tables: null, issues: ["cooling_sensible_capacity_stage_2 is missing."] });
    expect(readCoolingCapacityTables({ def: partTypeWith(built.curves, [1400]) }).issues).toEqual(["cooling_stage_2_airflow_cfm is missing: the supply airflow while stage 2 runs."]);
    expect(readCoolingCapacityTables({ def: partTypeWith({}, built.stageAirflowCfm) }).issues.join()).toMatch(/curves are missing/);
    expect(readCoolingCapacityTables({ def: partTypeWith({}, []) })).toEqual({ tables: null, issues: [] });
  });
});

describe("the EnergyPlus fit", () => {
  it("follows a table that is a product of its axes exactly, and is 1 at the rating point", () => {
    const f = fit(tablesOf(syntheticSpec()));
    expect(f).toMatchObject({ stage: 2, mode: "cooling", airflowCfm: 2000, referenceAt: { edbF: 80, ewbF: 67, odbF: 95 }, pointsBelowZeroSensible: 0 });
    expect(f.referenceGrossTotalBtuh).toBeCloseTo(NOMINAL[1].btuh, 6);
    expect(f.referenceSensibleHeatRatio).toBeCloseTo(syntheticShr(67, 80), 9);
    expect(f.residual).toMatchObject({ points: 144, totalMaxPct: 0, sensibleMaxPct: 0 });
    expect(evaluatePerformanceCurve(f.curves.capacityOfTemperature, [convert(67, "degF", "degC"), 35])).toBeCloseTo(1, 9);
  });

  it("reports the error, and where it is, for a point the four modifiers can't reproduce", () => {
    const rows = syntheticRows(2).map((r) => (r.airflowCfm === 1600 && r.ewbF === 72 && r.edbF === 85 && r.odbF === 105 ? { ...r, totalBtuh: r.totalBtuh * 1.05 } : r));
    const f = fit(tablesOf(withRows(rows)), 0);
    expect(f.residual.totalMaxPct).toBeCloseTo((0.05 / 1.05) * 100, 2);
    expect(f.residual.worstAt).toEqual({ airflowCfm: 1600, ewbF: 72, edbF: 85, odbF: 105 });
  });

  it("normalises at the nearest published condition when the table stops short of the rating point", () => {
    const f = fit(tablesOf(withRows(syntheticRows(2, 0.25).filter((r) => r.odbF <= 85 && r.edbF <= 75))), 0);
    expect(f.referenceAt).toEqual({ edbF: 75, ewbF: 67, odbF: 85 });
    // EnergyPlus checks the curve at 19.44 °C wet bulb and 35 °C outdoors: held at the edge, it is still 1.
    expect(evaluatePerformanceCurve(f.curves.capacityOfTemperature, [convert(67, "degF", "degC"), 35])).toBeCloseTo(1, 9);
  });

  it("carries hot gas reheat, where the sensible heat ratio passes through zero, and counts what EnergyPlus can't hold", () => {
    const f = fitCoolingStage(tablesOf(syntheticSpec(true)).stages[1]!.modes.hot_gas_reheat!) as CoilFitStage;
    expect(f.referenceSensibleHeatRatio).toBeCloseTo(1200 / 20_400, 6);
    // EnergyPlus takes a rated ratio of 0.1 or more, so the curve carries the ratio itself.
    expect(f.ratedSensibleHeatRatio).toBe(1);
    expect(evaluatePerformanceCurve(f.curves.shrOfTemperature, [convert(67, "degF", "degC"), convert(80, "degF", "degC")])).toBeCloseTo(1200 / 20_400, 6);
    expect(evaluatePerformanceCurve(f.curves.shrOfTemperature, [convert(72, "degF", "degC"), convert(75, "degF", "degC")])).toBe(0);
    // Below zero where the ratio of evaporator sensible to total is under 0.7: at 67 °F wet bulb and 75 °F, and at 72 °F under 85 °F; 3 airflows × 4 outdoor temperatures each.
    expect(f.pointsBelowZeroSensible).toBe(3 * 3 * 4);
    expect(f.residual.totalMaxPct).toBe(0);
  });
});

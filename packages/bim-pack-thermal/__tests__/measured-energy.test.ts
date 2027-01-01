/** @jest-environment node */
import { COMMAND_POINT, DEFAULT_SETTINGS, ELEMENT_KIND_POINT, asElementId, asRevision, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { PACK_CONTRACT_VERSION, contribute, definePack } from "@permitzip/bim-pack/runtime";

const createEmptyModel = (): ModelState => ({ modelId: "measured-energy", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
import {
  MEASURED_ENERGY_RECORD_KIND,
  MEASURED_ENERGY_RECORD_KIND_ROW,
  MEASURED_ENERGY_UNIT_KWH,
  SAVE_MEASURED_ENERGY_COMMAND,
  SAVE_MEASURED_ENERGY_COMMAND_TYPE,
  compareMeasuredEnergy,
  compareMeasuredEnergyInModel,
  compareScenarios,
  decodeMeasuredEnergyBlockOptions,
  measuredEnergyBlockOptions,
  measuredEnergyRecordBlockOptions,
  measuredEnergyRecordById,
  measuredEnergyRecordsOf,
  measuredEnergySheetSpec,
  readMeasuredEnergyBlockOptions,
  type MeasuredSeries,
  type PredictedRun,
  type WeatherNormalizationInput,
} from "../src";

const TEST_PACK_SET = PackSet.create([
  definePack(
    { id: "mechanical", name: "Test Mechanical", version: "0.0.1", kernel: `^${PACK_CONTRACT_VERSION}`, description: "Measured energy test pack" },
    [contribute(ELEMENT_KIND_POINT, [MEASURED_ENERGY_RECORD_KIND_ROW]), contribute(COMMAND_POINT, [SAVE_MEASURED_ENERGY_COMMAND])],
  ),
]);
const runSave = (model: ModelState, cmd: object) => withUpgradePolicy(() => true, () => withPackSet(TEST_PACK_SET, () => executeCommand(model, cmd as never)));

const D384 = `sha384:${"a".repeat(96)}`;
const flat = (v: number): number[] => Array.from({ length: 12 }, () => v);
const run = (over: Partial<PredictedRun> = {}): PredictedRun => ({
  run: "eplus-run-2026-08",
  weatherFile: "USA_CO_Denver.TMY3.epw",
  weatherYear: "typical",
  fuels: [
    { fuel: "electricity", unit: "kWh", months: flat(1000) },
    { fuel: "natural_gas", unit: "therm", months: flat(100) },
  ],
  ...over,
});
const year = (value: (m: number) => number | null, y = 2026): Record<string, number | null> =>
  Object.fromEntries(Array.from({ length: 12 }, (_, m) => [`${y}-${String(m + 1).padStart(2, "0")}`, value(m)]));
const elec = (over: Partial<MeasuredSeries> = {}): MeasuredSeries => ({ meter: "EM-1", fuel: "electricity", unit: "kWh", source: "bills-2026.pdf", months: year(() => 1100), ...over });

describe("compareMeasuredEnergy", () => {
  it("lines up each month: predicted, measured, difference and percent, with the source of every reading", () => {
    const cmp = compareMeasuredEnergy({ predicted: run(), measured: [elec()] });
    expect(cmp.measuredYear).toBe(2026);
    expect(cmp.months).toHaveLength(12);
    expect(cmp.months[0]).toEqual({ month: "2026-01", fuel: "electricity", predictedKwh: 1000, measuredKwh: 1100, differenceKwh: 100, percent: 10, sources: [{ meter: "EM-1", ref: "bills-2026.pdf" }] });
    expect(cmp.annual).toEqual([{ fuel: "electricity", predictedKwh: 12000, measuredKwh: 13200, differenceKwh: 1200, percent: 10, monthsCompared: 12, fullYear: true }]);
    expect(cmp.skippedMonths).toEqual([]);
    expect(cmp.withheld).toEqual([]);
  });

  it("skips and names a missing month, never counting it as zero, and totals only the months compared", () => {
    const months: Record<string, number | null> = year((m) => (m === 1 ? null : 1100));
    delete months["2026-03"];
    const cmp = compareMeasuredEnergy({ predicted: run(), measured: [elec({ months })] });
    expect(cmp.months.map((m) => m.month)).not.toContain("2026-02");
    expect(cmp.months.map((m) => m.month)).not.toContain("2026-03");
    expect(cmp.skippedMonths).toEqual([
      { month: "2026-02", fuel: "electricity", meter: "EM-1", reason: "no reading (null)" },
      { month: "2026-03", fuel: "electricity", meter: "EM-1", reason: "no reading" },
    ]);
    expect(cmp.annual[0]).toMatchObject({ predictedKwh: 10000, measuredKwh: 11000, monthsCompared: 10, fullYear: false });
  });

  it("converts kWh, MWh, therms, GJ, MJ, kBtu and MMBtu to kWh", () => {
    expect(MEASURED_ENERGY_UNIT_KWH.therm).toBeCloseTo(29.300111, 6);
    expect(MEASURED_ENERGY_UNIT_KWH.GJ).toBeCloseTo(277.7778, 4);
    const gas = (unit: MeasuredSeries["unit"], v: number): MeasuredSeries => ({ meter: "GM-1", fuel: "natural_gas", unit, source: "gas-bill", months: { "2026-01": v } });
    const kwh = (unit: MeasuredSeries["unit"], v: number) => compareMeasuredEnergy({ predicted: run(), measured: [gas(unit, v)] }).months[0]?.measuredKwh;
    expect(kwh("therm", 100)).toBeCloseTo(2930.01, 2);
    expect(kwh("GJ", 10)).toBeCloseTo(2777.78, 2);
    expect(kwh("MJ", 3600)).toBe(1000);
    expect(kwh("MWh", 2.5)).toBe(2500);
    expect(kwh("kBtu", 3412.141633127942)).toBeCloseTo(1000, 6);
    expect(kwh("MMBtu", 1)).toBeCloseTo(293.07, 2);
    // The prediction's own unit is converted too: 100 therm a month.
    expect(compareMeasuredEnergy({ predicted: run(), measured: [gas("therm", 100)] }).months[0]).toMatchObject({ predictedKwh: 2930.01, differenceKwh: 0, percent: 0 });
  });

  it("flags a typical-year or other-year prediction against an actual year, and not the same year", () => {
    expect(compareMeasuredEnergy({ predicted: run(), measured: [elec()] }).weatherMismatch?.reason).toBe(
      "The prediction uses typical-year weather (USA_CO_Denver.TMY3.epw); the readings are from 2026. Differences include that year's weather.",
    );
    expect(compareMeasuredEnergy({ predicted: run({ weatherYear: 2025, weatherFile: "denver-2025.epw" }), measured: [elec()] }).weatherMismatch?.reason).toBe(
      "The prediction uses 2025 weather (denver-2025.epw); the readings are from 2026.",
    );
    expect(compareMeasuredEnergy({ predicted: run({ weatherYear: 2026, weatherFile: "denver-2026.epw" }), measured: [elec()] }).weatherMismatch).toBeNull();
  });

  it("withholds a fuel whose meter measures something other than what the prediction covers", () => {
    const cmp = compareMeasuredEnergy({ predicted: run(), measured: [elec({ scope: "Level 2 sub-meter" })] });
    expect(cmp.months).toEqual([]);
    expect(cmp.annual).toEqual([]);
    expect(cmp.withheld).toEqual([{ fuel: "electricity", reason: 'EM-1 measures "Level 2 sub-meter", but the prediction covers "whole building". Compare like with like.' }]);
    // Same scope, spelled with other case and spacing, is compared.
    expect(compareMeasuredEnergy({ predicted: run({ scope: "Building B" }), measured: [elec({ scope: " building  b " })] }).months).toHaveLength(12);
  });

  it("withholds a fuel the prediction has no series for", () => {
    const cmp = compareMeasuredEnergy({ predicted: run(), measured: [{ meter: "DH-1", fuel: "district_heating", unit: "GJ", source: "dh", months: { "2026-01": 3 } }] });
    expect(cmp.withheld).toEqual([{ fuel: "district_heating", reason: 'The prediction "eplus-run-2026-08" has no district_heating series, so DH-1 can\'t be compared.' }]);
  });

  it("never counts a sourced reading twice by ID, alias or label, but accepts distinct meters and split bills", () => {
    const meter = (element: string, months: MeasuredSeries["months"] = { "2026-01": 100 }) => elec({ meter: { element }, months });
    const compare = (...measured: MeasuredSeries[]) => compareMeasuredEnergy({ predicted: run(), measured }, {
      meterElement: (ref) => ({ id: ref === "EM-1" ? "m1" : ref, label: "EM-1" }),
    });
    for (const other of ["m1", "EM-1"]) {
      expect(() => compare(meter("m1"), meter(other))).toThrow(/Duplicate reading.*2026-01/);
    }
    expect(() => compare(elec(), elec())).toThrow(/Duplicate reading/);
    expect(compare(meter("m1"), meter("m2")).months[0]?.measuredKwh).toBe(200);
    expect(compare(meter("m1"), meter("EM-1", { "2026-02": 50 })).months.map((m) => m.measuredKwh)).toEqual([100, 50]);
    expect(compare(meter("m1"), { ...meter("EM-1"), source: undefined }).months[0]?.measuredKwh).toBe(100);
    expect(compare(meter("m1"), { ...meter("EM-1"), fuel: "natural_gas" }).months).toHaveLength(2);
  });

  it("keeps the calendar year of an entirely missing series through a live sheet block", () => {
    const block = measuredEnergyBlockOptions(elec({ months: year(() => null) }));
    const report = compareMeasuredEnergy({ predicted: run(), measured: [readMeasuredEnergyBlockOptions(block)] });
    expect(report.measuredYear).toBe(2026);
    expect(report.skippedMonths).toHaveLength(12);
    expect(report.months).toHaveLength(0);
    expect(() => measuredEnergyBlockOptions(elec({ months: { "2026-01": 90, "2025-03": null } }))).toThrow("one calendar year");
  });

  it("adds two meters of one fuel only in months both read, naming the one that didn't", () => {
    const cmp = compareMeasuredEnergy({ predicted: run(), measured: [elec(), elec({ meter: "EM-2", months: year((m) => (m === 0 ? null : 50)) })] });
    expect(cmp.months).toHaveLength(11);
    expect(cmp.months[0]).toMatchObject({ month: "2026-02", measuredKwh: 1150 });
    expect(cmp.months[0]?.sources.map((s) => s.meter)).toEqual(["EM-1", "EM-2"]);
    expect(cmp.skippedMonths).toEqual([{ month: "2026-01", fuel: "electricity", meter: "EM-2", reason: "no reading (null)" }]);
  });

  it("names a reading without a source, a negative reading and a month the prediction lacks", () => {
    const predicted = run({ fuels: [{ fuel: "electricity", unit: "kWh", months: [null, ...flat(1000).slice(1)] }] });
    const cmp = compareMeasuredEnergy({
      predicted,
      measured: [{ meter: "EM-1", fuel: "electricity", unit: "kWh", months: { "2026-01": { value: 900, source: "b1" }, "2026-02": 900, "2026-03": { value: -40, source: "b3" }, "2026-04": { value: 0, source: { ref: "b4", digest: D384 } } } }],
    });
    expect(cmp.skippedMonths.slice(0, 3)).toEqual([
      { month: "2026-01", fuel: "electricity", reason: "the prediction has no usable value for January (none (null))" },
      { month: "2026-02", fuel: "electricity", meter: "EM-1", reason: "no source for the reading" },
      { month: "2026-03", fuel: "electricity", meter: "EM-1", reason: "negative reading (-40), such as net export or a correction; not compared" },
    ]);
    // Zero is a reading, compared as zero, with its digest.
    expect(cmp.months).toEqual([{ month: "2026-04", fuel: "electricity", predictedKwh: 1000, measuredKwh: 0, differenceKwh: -1000, percent: -100, sources: [{ meter: "EM-1", ref: "b4", digest: D384 }] }]);
  });

  it("gives no percent against a zero prediction", () => {
    const cmp = compareMeasuredEnergy({ predicted: run({ fuels: [{ fuel: "electricity", unit: "kWh", months: flat(0) }] }), measured: [elec({ months: { "2026-01": 5 } })] });
    expect(cmp.months[0]).toMatchObject({ predictedKwh: 0, measuredKwh: 5, differenceKwh: 5, percent: null });
    expect(cmp.annual[0]?.percent).toBeNull();
  });

  it("tells empty from omitted, and refuses what it can't read", () => {
    const go = (input: unknown) => () => compareMeasuredEnergy(input as never);
    expect(go({ predicted: run() })).toThrow("measured is required");
    expect(go({ predicted: run(), measured: [] })).toThrow("measured is empty");
    // An empty months object is a meter with no readings: every month is named.
    const none = compareMeasuredEnergy({ predicted: run(), measured: [elec(), elec({ meter: "EM-2", months: {} })] });
    expect(none.months).toEqual([]);
    expect(none.skippedMonths.filter((s) => s.meter === "EM-2")).toHaveLength(12);
    expect(go({ predicted: run(), measured: [elec({ months: {} })] })).toThrow("No measured month is given");
    expect(go({ predicted: run(), measured: [elec({ months: { "2026-1": 3 } })] })).toThrow('month "2026-1" is not a calendar month');
    expect(go({ predicted: run(), measured: [elec({ months: { "2026-13": 3 } })] })).toThrow("not a calendar month");
    expect(go({ predicted: run(), measured: [elec({ months: { "2025-12": 3, "2026-01": 4 } })] })).toThrow("months in 2025 and 2026");
    expect(go({ predicted: run(), measured: [elec(), elec({ months: { "2025-01": 1 } })] })).toThrow("cover 2025 and 2026");
    expect(go({ predicted: run(), measured: [elec({ unit: "kwh" as never })] })).toThrow('unit "kwh" is not one this reads');
    expect(go({ predicted: run(), measured: [elec({ fuel: "gas" as never })] })).toThrow('fuel "gas" is not one this reads');
    expect(go({ predicted: run(), measured: [{ ...elec(), meterId: "x" }] })).toThrow('"meterId", which it doesn\'t read');
    expect(go({ predicted: run(), measured: [elec({ source: { ref: "b", digest: `md5:${"a".repeat(32)}` } })] })).toThrow("md5 and sha1 are not accepted");
    expect(go({ predicted: run(), measured: [elec({ source: "  " })] })).toThrow("source must be non-empty text");
    expect(go({ predicted: run({ fuels: [] }), measured: [elec()] })).toThrow("predicted fuels lists at least one");
    expect(go({ predicted: run({ fuels: [{ fuel: "electricity", unit: "kWh", months: flat(1).slice(1) }] }), measured: [elec()] })).toThrow("twelve values");
    expect(go({ predicted: run({ fuels: [{ fuel: "electricity", unit: "kWh", months: flat(1) }, { fuel: "electricity", unit: "kWh", months: flat(1) }] }), measured: [elec()] })).toThrow("electricity twice");
    expect(go({ predicted: run({ weatherYear: 26 as never }), measured: [elec()] })).toThrow("weatherYear");
  });
});

describe("compareMeasuredEnergyInModel", () => {
  it("names a meter element the model doesn't have, and still compares its readings", () => {
    const model = createEmptyModel();
    const cmp = compareMeasuredEnergyInModel(model, { predicted: run(), measured: [elec({ meter: { element: "em-gone" } })] });
    expect(cmp.meters[0]?.element).toEqual({ id: "em-gone", missing: true });
    expect(cmp.months).toHaveLength(12);
    expect(cmp.notes[0]).toBe('The model has no meter element "em-gone". Its readings are still compared under that name.');
    expect(cmp.reads).toEqual(["em-gone"]);
  });

  it("refuses an omitted prediction, and reads the model's own estimate when asked", () => {
    const model = createEmptyModel();
    expect(() => compareMeasuredEnergyInModel(model, { measured: [elec()] } as never)).toThrow("predicted is required");
    const cmp = compareMeasuredEnergyInModel(model, { predicted: "model_estimate", measured: [elec()] });
    const split = compareScenarios(model, []).baseline.annualEnergy.monthlyByFuelKwh;
    expect(cmp.predicted).toMatchObject({ from: "model_estimate", weatherYear: "typical", scope: "whole building" });
    expect(cmp.months.map((m) => m.predictedKwh)).toEqual(split?.electricity.map((v) => Math.round(v * 100) / 100));
    expect(cmp.weatherMismatch).not.toBeNull();
  });
});

describe("the analytical estimate by fuel", () => {
  it("splits its months into electricity and fuel that add up to the total", () => {
    const e = compareScenarios(createEmptyModel(), []).baseline.annualEnergy;
    const split = e.monthlyByFuelKwh;
    if (!split) throw new Error("no split");
    split.electricity.forEach((v, i) => expect(v + (split.fuel[i] ?? 0)).toBeCloseTo(e.monthlyKwh[i] ?? 0, 1));
  });
});

describe("block options", () => {
  it("round-trips a series through block options, leaving null months out", () => {
    const series: MeasuredSeries = {
      meter: { element: "gm-1" },
      fuel: "natural_gas",
      unit: "therm",
      source: { ref: "gas-2026.csv", digest: D384 },
      months: { "2026-01": 120, "2026-02": { value: 110, source: "bill-02#p2" }, "2026-03": null },
    };
    const options = measuredEnergyBlockOptions(series);
    expect(options).toEqual({ meterElement: "gm-1", fuel: "natural_gas", unit: "therm", source: "gas-2026.csv", digest: D384, "2026-01": 120, "2026-02": 110, "2026-02 source": "bill-02#p2" });
    expect(readMeasuredEnergyBlockOptions(options)).toEqual({ ...series, months: { "2026-01": 120, "2026-02": { value: 110, source: "bill-02#p2" } } });
  });

  it("refuses invalid meter and reading options before storing a block", () => {
    const block = (input: unknown) => () => measuredEnergyBlockOptions(input as MeasuredSeries);
    expect(block({ ...elec(), unit: "toString" })).toThrow(/unit/);
    expect(block(elec({ meter: " " }))).toThrow(/meter.*non-empty/);
    expect(block(elec({ months: {} }))).toThrow(/No measured month/);
    expect(block({ ...elec(), months: { "2026-01": { vaue: 100 } } })).toThrow(/vaue/);
    expect(block({ ...elec(), months: { "2026-01": { source: "bill" } } })).toThrow(/number or null/);
  });

  it("refuses an unknown option, both or neither meter, and a month source without its reading", () => {
    expect(() => readMeasuredEnergyBlockOptions({ meter: "a", fuel: "electricity", unit: "kWh", colour: "red" })).toThrow("Not options of this block: colour");
    expect(() => readMeasuredEnergyBlockOptions({ meter: "a", meterElement: "b", fuel: "electricity", unit: "kWh" })).toThrow("Give one of meter");
    expect(() => readMeasuredEnergyBlockOptions({ fuel: "electricity", unit: "kWh" })).toThrow("Give one of meter");
    expect(() => readMeasuredEnergyBlockOptions({ meter: "a", fuel: "electricity", unit: "kWh", "2026-01 source": "x" })).toThrow('"2026-01 source" has no reading');
  });

  it("round-trips recordId and weatherNormalization block options", () => {
    const wn: WeatherNormalizationInput = {
      baseTemp: { value: 65, unit: "degF_day" },
      source: "NOAA JFK 2026",
      target: "predicted_weather",
      predictedHdd: [1000, 900, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
      actualHdd: [1100, 950, 750, 420, 160, 20, 0, 0, 45, 300, 600, 960],
      fuels: { natural_gas: { mode: "heating", baseloadFraction: 0.2, heatingFraction: 0.8 } },
    };
    const opts = measuredEnergyRecordBlockOptions("me-gas-2026", wn);
    const decoded = decodeMeasuredEnergyBlockOptions(opts);
    expect(decoded).toEqual({ kind: "record", recordId: "me-gas-2026", weatherNormalization: wn });
    expect(() => decodeMeasuredEnergyBlockOptions({ recordId: "me-1", meter: "EM-1", fuel: "electricity", unit: "kWh" })).toThrow(/either recordId or inline/);
  });
});

function modelWithMetersAndSystems(): ModelState {
  const sysGas = {
    id: asElementId("sys-gas"),
    kind: "mep_system",
    version: 0,
    authoredRev: {},
    name: "Natural Gas Main",
    systemKind: "natural_gas",
    domain: "pipe",
  };
  const sysHvac = {
    id: asElementId("sys-hvac-1"),
    kind: "mep_system",
    version: 0,
    authoredRev: {},
    name: "Supply Air 1",
    systemKind: "supply_air",
    domain: "duct",
  };
  const sysHvac2 = {
    id: asElementId("sys-hvac-2"),
    kind: "mep_system",
    version: 0,
    authoredRev: {},
    name: "Hydronic Heating 1",
    systemKind: "heating_water_supply",
    domain: "pipe",
  };
  const gasSeg = {
    id: asElementId("seg-gas-1"),
    kind: "run_segment",
    version: 0,
    authoredRev: {},
    domain: "pipe",
    systemId: asElementId("sys-gas"),
    levelId: asElementId("L1"),
    start: { x: 0, y: 0, z: 500 },
    end: { x: 1000, y: 0, z: 500 },
    size: { shape: "pipe", nominalMm: 31.75, material: "black_steel" },
    links: { start: { elementId: asElementId("gm-1"), port: "out" } },
    branches: [],
    flow: 0,
  };
  const gm1 = {
    id: asElementId("gm-1"),
    kind: "part",
    version: 0,
    authoredRev: {},
    typeId: asElementId("pt-gm"),
    levelId: asElementId("L1"),
    position: { x: 0, y: 0 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "GM-1",
    values: {},
    links: { out: { elementId: asElementId("seg-gas-1"), port: "start" } },
  };
  const emSub = {
    id: asElementId("em-hvac-1"),
    kind: "part",
    version: 0,
    authoredRev: {},
    typeId: asElementId("pt-em"),
    levelId: asElementId("L1"),
    position: { x: 500, y: 0 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "EM-HVAC-1",
    values: { mep_system: "sys-hvac-1" },
  };
  const emShared = {
    id: asElementId("em-shared"),
    kind: "part",
    version: 0,
    authoredRev: {},
    typeId: asElementId("pt-em"),
    levelId: asElementId("L1"),
    position: { x: 1000, y: 0 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "EM-SHARED",
    values: { mep_systems: "sys-hvac-1, sys-hvac-2" },
  };
  const emUnlinked = {
    id: asElementId("em-unlinked"),
    kind: "part",
    version: 0,
    authoredRev: {},
    typeId: asElementId("pt-em"),
    levelId: asElementId("L1"),
    position: { x: 1500, y: 0 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "EM-UNLINKED",
    values: {},
  };
  return {
    ...createEmptyModel(),
    elements: {
      "sys-gas": sysGas as unknown as BimElement,
      "sys-hvac-1": sysHvac as unknown as BimElement,
      "sys-hvac-2": sysHvac2 as unknown as BimElement,
      "seg-gas-1": gasSeg as unknown as BimElement,
      "gm-1": gm1 as unknown as BimElement,
      "em-hvac-1": emSub as unknown as BimElement,
      "em-shared": emShared as unknown as BimElement,
      "em-unlinked": emUnlinked as unknown as BimElement,
    },
  };
}

describe("Later Step 1: versioned measured energy model records", () => {
  it("saves, versions, reads back with null missing months preserved, enforces optimistic concurrency, and supports inline overrides", () => {
    let model = modelWithMetersAndSystems();
    const v1Cmd = {
      type: SAVE_MEASURED_ENERGY_COMMAND_TYPE,
      id: "me-gas-2026",
      expectedVersion: null,
      note: "Initial 2026 gas import (July bill missing)",
      recordedAt: "2026-12-15",
      series: {
        meter: { element: "GM-1" },
        fuel: "natural_gas",
        unit: "therm",
        source: { ref: "gas-2026.csv", digest: D384 },
        months: {
          ...year((m) => (m === 6 ? null : 100)),
          "2026-02": { value: 110, source: "gas-bill-02.pdf#p1" },
        },
      },
    };
    const r1 = runSave(model, v1Cmd);
    expect(r1.ok).toBe(true);
    if (!r1.ok) throw new Error(r1.error.message);
    model = r1.model;

    const rec1 = measuredEnergyRecordById(model.elements, "me-gas-2026");
    expect(rec1).not.toBeNull();
    expect(rec1?.recordVersion).toBe(1);
    // Mark "GM-1" resolved to canonical element ID "gm-1".
    expect(rec1?.series.meter).toEqual({ element: "gm-1" });
    // Explicit null missing month MUST stay null, never 0.
    expect(rec1?.series.months["2026-07"]).toBeNull();
    expect(rec1?.series.months["2026-02"]).toEqual({ value: 110, source: "gas-bill-02.pdf#p1" });
    expect(rec1?.revisionHistory).toHaveLength(1);
    expect(rec1?.revisionHistory[0]).toMatchObject({ recordVersion: 1, readingsCount: 11, missingCount: 1 });
    expect(MEASURED_ENERGY_RECORD_KIND_ROW.describes?.(model.elements["me-gas-2026"] as BimElement)).toEqual(["gm-1"]);
    expect(MEASURED_ENERGY_RECORD_KIND_ROW.validateValues?.(model.elements["me-gas-2026"] as BimElement, {}, model.elements)).toMatch(/save_measured_energy/);

    // Duplicate create with expectedVersion: null is refused cleanly.
    const dup = runSave(model, v1Cmd);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.message).toMatch(/already exists/);

    // Update to v2 with correct expectedVersion preserves history and increments recordVersion.
    const v2Cmd = {
      ...v1Cmd,
      expectedVersion: rec1?.version,
      note: "Added July bill from late invoice",
      series: {
        ...v1Cmd.series,
        months: { ...v1Cmd.series.months, "2026-07": { value: 25, source: "gas-bill-07-late.pdf#p1" } },
      },
    };
    const r2 = runSave(model, v2Cmd);
    expect(r2.ok).toBe(true);
    if (!r2.ok) throw new Error(r2.error.message);
    model = r2.model;

    const rec2 = measuredEnergyRecordById(model.elements, "me-gas-2026");
    expect(rec2?.recordVersion).toBe(2);
    expect(rec2?.revisionHistory).toHaveLength(2);
    expect(rec2?.digest).not.toBe(rec1?.digest);
    expect(measuredEnergyRecordsOf(model.elements).map((r) => r.id)).toEqual(["me-gas-2026"]);
    expect(model.elements["me-gas-2026"]?.kind).toBe(MEASURED_ENERGY_RECORD_KIND);

    // Compare directly from stored record + inline per-month override (including overriding to null!).
    const cmp = compareMeasuredEnergyInModel(model, {
      predicted: run(),
      recordIds: ["me-gas-2026"],
      measured: [
        {
          meter: { element: "gm-1" },
          fuel: "natural_gas",
          unit: "therm",
          source: "gas-audit-override.pdf",
          months: { "2026-01": 150, "2026-07": null },
        },
      ],
    });
    expect(cmp.records).toHaveLength(1);
    expect(cmp.records[0]).toMatchObject({ id: "me-gas-2026", recordVersion: 2, overriddenMonths: ["2026-01", "2026-07"] });
    expect(cmp.months.find((m) => m.month === "2026-01")?.measuredKwh).toBeCloseTo(150 * MEASURED_ENERGY_UNIT_KWH.therm, 1);
    expect(cmp.months.find((m) => m.month === "2026-07")).toBeUndefined();
    expect(cmp.skippedMonths.find((s) => s.month === "2026-07")?.reason).toBe("no reading (null)");
    expect(cmp.notes.some((n) => n.includes('Inline series overrode stored record "me-gas-2026" (v2)'))).toBe(true);
    expect(cmp.reads).toContain("me-gas-2026");
  });

  it("refuses saving a record against a nonexistent meter element or invalid systemId", () => {
    const model = modelWithMetersAndSystems();
    const badMeter = runSave(model, { type: SAVE_MEASURED_ENERGY_COMMAND_TYPE, id: "me-bad", series: elec({ meter: { element: "does-not-exist" } }) });
    expect(badMeter.ok).toBe(false);
    if (!badMeter.ok) expect(badMeter.error.message).toMatch(/not in the model/);

    const badSys = runSave(model, { type: SAVE_MEASURED_ENERGY_COMMAND_TYPE, id: "me-bad-sys", series: elec({ systemIds: ["no-such-sys"] }) });
    expect(badSys.ok).toBe(false);
    if (!badSys.ok) expect(badSys.error.message).toMatch(/not a live mep_system/);
  });
});

describe("Later Step 2: opt-in degree-day weather normalization", () => {
  const baseWn = (over: Partial<WeatherNormalizationInput> = {}): WeatherNormalizationInput => ({
    baseTemp: { value: 65, unit: "degF_day" },
    source: "NOAA NCEI KDEN 2026 vs TMY3",
    target: "predicted_weather",
    predictedHdd: [1000, 900, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
    actualHdd: [1250, 900, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
    predictedCdd: [0, 0, 0, 10, 60, 200, 400, 350, 150, 20, 0, 0],
    actualCdd: [0, 0, 0, 10, 60, 200, 500, 350, 150, 20, 0, 0],
    fuels: {
      natural_gas: { mode: "heating", baseloadFraction: 0.2, heatingFraction: 0.8 },
      electricity: { mode: "cooling", baseloadFraction: 0.6, coolingFraction: 0.4 },
    },
    ...over,
  });

  it("reports BOTH raw and weather-normalized values, exact ratios, formula, and handles 0/0 off-season months without NaN", () => {
    const gas = { meter: "GM-1", fuel: "natural_gas" as const, unit: "kWh" as const, source: "gas.csv", months: year(() => 1000) };
    const cmp = compareMeasuredEnergy({
      predicted: run({ fuels: [{ fuel: "electricity", unit: "kWh", months: flat(1000) }, { fuel: "natural_gas", unit: "kWh", months: flat(1000) }] }),
      measured: [elec({ months: year(() => 1000) }), gas],
      weatherNormalization: baseWn(),
    });
    expect(cmp.weatherNormalization).not.toBeNull();
    const wn = cmp.weatherNormalization!;
    expect(wn.method).toBe("degree_day_ratio");
    expect(wn.basis).toBe("caller_supplied_degree_days");
    expect(wn.status).toBe("screening_estimate");
    expect(wn.assumptions.length).toBeGreaterThanOrEqual(3);

    // January gas: actualHdd=1250, predictedHdd=1000 -> hddRatio = 0.8; factor = 0.2 + 0.8 * 0.8 = 0.84 -> normMeas = 840.
    const janGas = wn.months.find((m) => m.fuel === "natural_gas" && m.month === "2026-01");
    expect(janGas).toMatchObject({
      rawMeasuredKwh: 1000,
      hddRatio: 0.8,
      factor: 0.84,
      normalizedPredictedKwh: 1000,
      normalizedMeasuredKwh: 840,
      normalizedDifferenceKwh: -160,
      normalizedPercent: -16,
    });
    // July gas: predictedHdd=0, actualHdd=0 -> hddRatio=null, factor=1.0 (never NaN!), raw and normalized both 1000.
    const julGas = wn.months.find((m) => m.fuel === "natural_gas" && m.month === "2026-07");
    expect(julGas).toMatchObject({ hddRatio: null, factor: 1, normalizedMeasuredKwh: 1000 });
    expect(julGas?.note).toMatch(/0 HDD in both years/);

    // July electricity: actualCdd=500, predictedCdd=400 -> cddRatio = 0.8; factor = 0.6 + 0.4 * 0.8 = 0.92 -> normMeas = 920.
    const julElec = wn.months.find((m) => m.fuel === "electricity" && m.month === "2026-07");
    expect(julElec).toMatchObject({ cddRatio: 0.8, factor: 0.92, normalizedMeasuredKwh: 920 });

    // Raw comparison remains untouched alongside normalized results.
    expect(cmp.months.find((m) => m.fuel === "natural_gas" && m.month === "2026-01")?.measuredKwh).toBe(1000);
    expect(wn.annual.find((a) => a.fuel === "natural_gas")?.formula).toBe("normalizedMeasured = measured * (0.20 + 0.80 * (predictedHdd / actualHdd))");
  });

  it("supports actual_weather target, dual heating_and_cooling mode, and leaves null degree-day months unnormalized", () => {
    const wn = baseWn({
      target: "actual_weather",
      predictedHdd: [1000, null, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
      fuels: { electricity: { mode: "heating_and_cooling", baseloadFraction: 0.5, heatingFraction: 0.25, coolingFraction: 0.25 } },
    });
    const cmp = compareMeasuredEnergy({ predicted: run(), measured: [elec({ months: year(() => 1000) })], weatherNormalization: wn });
    // Jan: actHdd/predHdd = 1.25, CDD=0/0 -> factor = 0.5 + 0.25*1.25 + 0.25*1 = 1.0625 -> normPred = 1062.5
    const jan = cmp.weatherNormalization?.months.find((m) => m.month === "2026-01");
    expect(jan).toMatchObject({ factor: 1.0625, normalizedPredictedKwh: 1062.5, normalizedMeasuredKwh: 1000 });
    // Feb: predictedHdd is null -> factor null, excluded from monthsNormalized.
    const feb = cmp.weatherNormalization?.months.find((m) => m.month === "2026-02");
    expect(feb).toMatchObject({ factor: null, normalizedPredictedKwh: null, normalizedMeasuredKwh: null });
    expect(cmp.weatherNormalization?.annual[0]).toMatchObject({ monthsNormalized: 11, fullYear: false });
  });

  it("refuses zero-denominator, negative, wrong-length, or unbalanced-fraction degree-day inputs cleanly", () => {
    const go = (wn: WeatherNormalizationInput) => () => compareMeasuredEnergy({ predicted: run(), measured: [elec()], weatherNormalization: wn });
    // Zero denominator in a month where numerator > 0 (July actualCdd=0 while predictedCdd=400).
    expect(
      go(baseWn({ actualCdd: [0, 0, 0, 10, 60, 200, 0, 350, 150, 20, 0, 0] })),
    ).toThrow(/zero denominator/i);
    // All-zero denominator array.
    expect(go(baseWn({ actualCdd: flat(0) }))).toThrow(/sums to 0/);
    // Negative degree days.
    expect(go(baseWn({ actualCdd: [-5, 0, 0, 10, 60, 200, 400, 350, 150, 20, 0, 0] }))).toThrow(/non-negative finite/);
    // Wrong array length.
    expect(go(baseWn({ actualCdd: [0, 0] }))).toThrow(/12 monthly values/);
    // Missing required CDD array.
    expect(go(baseWn({ actualCdd: undefined }))).toThrow(/requires both predictedCdd and actualCdd/);
    // Fractions not summing to 1.
    expect(go(baseWn({ fuels: { electricity: { mode: "cooling", baseloadFraction: 0.7, coolingFraction: 0.5 } } }))).toThrow(/sum to 1/);
  });
});

describe("Later Step 3: per-meter and per-mep_system breakdowns", () => {
  it("resolves route links, parameter links, explicit systemIds, flags shared multi-system without splitting, and flags unlinked meters", () => {
    const model = modelWithMetersAndSystems();
    const cmp = compareMeasuredEnergyInModel(model, {
      predicted: run(),
      measured: [
        // Linked via part.links -> seg-gas-1 -> sys-gas (whole building)
        { meter: { element: "gm-1" }, fuel: "natural_gas", unit: "therm", source: "gas.csv", months: year((m) => (m === 0 ? 100 : null)) },
        // Sub-meter linked via parameter mep_system="sys-hvac-1" (withheld from whole-building elec, still broken down!)
        { meter: { element: "em-hvac-1" }, fuel: "electricity", unit: "kWh", scope: "RTU-1 sub-meter", source: "sub1.csv", months: { "2026-01": 450, "2026-02": null } },
        // Shared multi-system meter (mep_systems="sys-hvac-1, sys-hvac-2") -> MUST NOT split!
        { meter: { element: "em-shared" }, fuel: "electricity", unit: "kWh", scope: "RTU-1 sub-meter", source: "shared.csv", months: { "2026-01": 300 } },
        // Unlinked model element
        { meter: { element: "em-unlinked" }, fuel: "electricity", unit: "kWh", scope: "RTU-1 sub-meter", source: "unlinked.csv", months: { "2026-01": 120 } },
        // Explicit series systemIds on a non-element meter
        { meter: "DH-SUB", fuel: "district_heating", unit: "kWh", scope: "Plant sub-meter", systemIds: ["sys-hvac-2"], source: "dh.csv", months: { "2026-01": 800 } },
      ],
    });

    // Gas meter resolved via route_link to sys-gas
    expect(cmp.bySystem.map((s) => `${s.system.id}:${s.fuel}`)).toEqual(["sys-gas:natural_gas", "sys-hvac-1:electricity", "sys-hvac-2:district_heating"]);
    const gasSys = cmp.bySystem.find((s) => s.system.id === "sys-gas");
    expect(gasSys).toMatchObject({ meters: ["GM-1"], monthsWithReadings: 1 });
    expect(gasSys?.measuredKwh).toBeCloseTo(100 * MEASURED_ENERGY_UNIT_KWH.therm, 1);

    // Sub-meter on sys-hvac-1 appears in bySystem even though electricity was withheld from whole-building comparison
    expect(cmp.withheld.some((w) => w.fuel === "electricity")).toBe(true);
    const hvac1 = cmp.bySystem.find((s) => s.system.id === "sys-hvac-1");
    expect(hvac1).toMatchObject({ meters: ["EM-HVAC-1"], measuredKwh: 450, monthsWithReadings: 1 });
    // Shared meter is NOT split into sys-hvac-1 or sys-hvac-2!
    expect(cmp.sharedMeters).toHaveLength(1);
    expect(cmp.sharedMeters[0]).toMatchObject({ label: "EM-SHARED", measuredKwh: 300 });
    expect(cmp.sharedMeters[0]?.systems.map((s) => s.id)).toEqual(["sys-hvac-1", "sys-hvac-2"]);
    expect(cmp.sharedMeters[0]?.reason).toMatch(/not split/);

    // Unlinked meter flagged honestly
    expect(cmp.unlinkedMeters).toHaveLength(1);
    expect(cmp.unlinkedMeters[0]).toMatchObject({ label: "EM-UNLINKED", measuredKwh: 120 });
    expect(cmp.unlinkedMeters[0]?.reason).toMatch(/not linked to any mep_system/);
  });

  describe("weather-adjusted meter and system totals", () => {
    const flatHdd = flat(500);
    const heating = (over: Partial<WeatherNormalizationInput> = {}): WeatherNormalizationInput => ({
      baseTemp: { value: 65, unit: "degF_day" },
      source: "synthetic degree days",
      predictedHdd: flatHdd,
      actualHdd: flat(1000), // factor 0.2 + 0.8 * 0.5 = 0.6
      fuels: { natural_gas: { mode: "heating", baseloadFraction: 0.2, heatingFraction: 0.8 } },
      ...over,
    });
    const missingFeb = [1000, null, ...flat(1000).slice(2)];
    const gas = (meter: string, months: MeasuredSeries["months"]): MeasuredSeries => ({ meter, fuel: "natural_gas", unit: "kWh", source: "gas.csv", systemIds: ["sys-gas"], months });
    const compare = (measured: readonly MeasuredSeries[], weatherNormalization?: WeatherNormalizationInput) =>
      compareMeasuredEnergyInModel(modelWithMetersAndSystems(), { predicted: run(), measured, ...(weatherNormalization ? { weatherNormalization } : {}) });

    it("rounds only after adding the meters and the months of a system", () => {
      const cmp = compare([gas("GM-A", { "2026-01": 10.01, "2026-02": 10.01 }), gas("GM-B", { "2026-01": 10.01 })], heating());
      // 10.01 × 0.6 = 6.006. Adding displayed per-meter values would give 18.03.
      expect(cmp.byMeter[0]?.monthly[0]?.normalizedMeasuredKwh).toBe(6.01);
      expect(cmp.byMeter[0]?.normalizedMeasuredKwh).toBe(12.01);
      expect(cmp.bySystem[0]?.monthly[0]?.normalizedMeasuredKwh).toBe(12.01);
      expect(cmp.bySystem[0]).toMatchObject({ normalizedMeasuredKwh: 18.02, monthsNormalized: 2 });
    });

    it("gives no adjusted total when a month with readings couldn't be adjusted, and counts the months that were", () => {
      const cmp = compare([gas("GM-A", { "2026-01": 100, "2026-02": 100 })], heating({ actualHdd: missingFeb }));
      const partial = { measuredKwh: 200, normalizedMeasuredKwh: null, monthsNormalized: 1, monthsWithReadings: 2 };
      expect(cmp.byMeter[0]).toMatchObject(partial);
      expect(cmp.bySystem[0]).toMatchObject(partial);
      // The months themselves still say which one was adjusted.
      expect(cmp.byMeter[0]?.monthly.map((m) => m.normalizedMeasuredKwh)).toEqual([60, null]);
      expect(cmp.bySystem[0]?.monthly.map((m) => m.normalizedMeasuredKwh)).toEqual([60, null]);
    });

    it("gives no system total when only one of its meters read in the month that couldn't be adjusted", () => {
      const cmp = compare([gas("GM-A", { "2026-01": 100 }), gas("GM-B", { "2026-01": 50, "2026-02": 50 })], heating({ actualHdd: missingFeb }));
      expect(cmp.byMeter.map((m) => [m.label, m.normalizedMeasuredKwh, m.monthsNormalized])).toEqual([["GM-A", 60, 1], ["GM-B", null, 1]]);
      expect(cmp.bySystem).toHaveLength(1);
      expect(cmp.bySystem[0]).toMatchObject({ meters: ["GM-A", "GM-B"], measuredKwh: 200, normalizedMeasuredKwh: null, monthsNormalized: 1, monthsWithReadings: 2 });
    });

    it("keeps the adjusted total when every month with readings was adjusted, even in a part year", () => {
      // February has no degree days, but no reading either. A zero reading is a reading.
      const cmp = compare([gas("GM-A", { "2026-01": 100, "2026-02": null, "2026-03": 0 })], heating({ actualHdd: missingFeb }));
      const whole = { measuredKwh: 100, normalizedMeasuredKwh: 60, monthsNormalized: 2, monthsWithReadings: 2 };
      expect(cmp.byMeter[0]).toMatchObject(whole);
      expect(cmp.bySystem[0]).toMatchObject(whole);
      const full = compare([gas("GM-A", year(() => 100))], heating());
      expect(full.byMeter[0]).toMatchObject({ measuredKwh: 1200, normalizedMeasuredKwh: 720, monthsNormalized: 12 });
      expect(full.bySystem[0]).toMatchObject({ measuredKwh: 1200, normalizedMeasuredKwh: 720, monthsNormalized: 12 });
    });

    it("counts zero months when none could be adjusted or none has a reading", () => {
      const febOnly = compare([gas("GM-A", { "2026-02": 100 })], heating({ actualHdd: missingFeb }));
      expect(febOnly.byMeter[0]).toMatchObject({ normalizedMeasuredKwh: null, monthsNormalized: 0, monthsWithReadings: 1 });
      expect(febOnly.bySystem[0]).toMatchObject({ normalizedMeasuredKwh: null, monthsNormalized: 0, monthsWithReadings: 1 });
      expect(compare([gas("GM-A", { "2026-01": null })], heating()).byMeter[0]).toMatchObject({ normalizedMeasuredKwh: null, monthsNormalized: 0, monthsWithReadings: 0 });
    });

    it("adds neither field when the measured side isn't adjusted", () => {
      const months = { "2026-01": 100, "2026-02": 100 };
      const electricityOnly = heating({ predictedCdd: flatHdd, actualCdd: flatHdd, fuels: { electricity: { mode: "cooling", baseloadFraction: 0.5, coolingFraction: 0.5 } } });
      for (const wn of [undefined, heating({ target: "actual_weather" }), electricityOnly]) {
        const cmp = compare([gas("GM-A", months)], wn);
        for (const row of [cmp.byMeter[0], cmp.bySystem[0]]) {
          expect(row).toMatchObject({ measuredKwh: 200, monthsWithReadings: 2 });
          expect(row).not.toHaveProperty("normalizedMeasuredKwh");
          expect(row).not.toHaveProperty("monthsNormalized");
        }
      }
    });
  });

  it("renders stored recordId, weather normalization, and MEP system link in measuredEnergySheetSpec", () => {
    let model = modelWithMetersAndSystems();
    const res = runSave(model, {
      type: SAVE_MEASURED_ENERGY_COMMAND_TYPE,
      id: "me-sheet-gas",
      series: { meter: { element: "gm-1" }, fuel: "natural_gas", unit: "therm", source: "gas-2026.pdf", months: year((m) => (m === 6 ? null : 50)) },
    });
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;

    const wn: WeatherNormalizationInput = {
      baseTemp: { value: 65, unit: "degF_day" },
      source: "NOAA 2026",
      predictedHdd: [1000, 900, 700, 400, 150, 20, 0, 0, 40, 280, 550, 900],
      actualHdd: [1100, 950, 750, 420, 160, 20, 0, 0, 45, 300, 600, 960],
      fuels: { natural_gas: { mode: "heating", baseloadFraction: 0.2, heatingFraction: 0.8 } },
    };
    const spec = measuredEnergySheetSpec(model, {
      options: measuredEnergyRecordBlockOptions("me-sheet-gas", wn),
    });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    const sections = spec.sections ?? [];
    expect(sections.some((s) => s.title.includes("Weather-normalized natural gas"))).toBe(true);
    expect(sections.some((s) => s.title.includes("Measured energy by MEP system"))).toBe(true);
    const basis = sections.find((s) => s.title === "Basis");
    expect(basis?.rows.some(([k, v]) => k === "Stored record" && v?.includes("me-sheet-gas"))).toBe(true);
    expect(basis?.rows.some(([k, v]) => k === "MEP system" && v?.includes("Natural Gas Main"))).toBe(true);
    expect(spec.reads).toContain("me-sheet-gas");
    expect(spec.reads).toContain("sys-gas");
  });
});

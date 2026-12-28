/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";

const createEmptyModel = (): ModelState => ({ modelId: "measured-energy", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
import {
  MEASURED_ENERGY_UNIT_KWH,
  compareMeasuredEnergy,
  compareMeasuredEnergyInModel,
  compareScenarios,
  measuredEnergyBlockOptions,
  readMeasuredEnergyBlockOptions,
  type MeasuredSeries,
  type PredictedRun,
} from "../src";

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
});

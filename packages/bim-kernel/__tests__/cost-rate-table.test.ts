/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  canReadCostSource,
  costSourceFromTable,
  CostRateTableError,
  measureDefs,
  priceTakeoff,
  type CostRateTableSpec,
} from "../src";
import { commit, levelRecord, modelOf, wallRecord } from "./q7-fixtures";

const measures = new Map([
  ["qto.length", { kind: "length" }],
  ["qto.area", { kind: "area" }],
  ["qto.count", { kind: "count" }],
]);

const spec: CostRateTableSpec = {
  id: "gc-unit-rates",
  party: { kind: "gc", id: "gc-1", label: "Example GC" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2027-03-01",
  visibility: { kind: "party_only" },
  columns: { code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate" },
  target: { system: "firm:csi_2018" },
};

const read = (rows: readonly string[], extra: Partial<CostRateTableSpec> = {}) =>
  costSourceFromTable(["Code,Item,Measure,Unit,Rate", ...rows].join("\n"), { ...spec, ...extra }, measures);

describe("costSourceFromTable", () => {
  it("reads quoted spreadsheet cells in a tab paste and preserves the rate unit", () => {
    const table = 'Code\tItem\tMeasure\tUnit\tRate\nA\t"Steel\tplate"\tqto.area\tSF\t1,250.00';
    const { source } = costSourceFromTable(table, { ...spec, unitSpellings: { SF: "ft2" } }, measures);
    expect(source.rates()).toMatchObject([{ description: "Steel\tplate", per: "ft2", unitRate: { minor: 125000 } }]);
    expect(() => costSourceFromTable(table.replace('plate"', 'plate'), spec, measures)).toThrow(/never closed/);
  });

  it("refuses ambiguous unit mappings instead of changing scale silently", () => {
    const row = ["A,a,qto.length,ft,12"];
    expect(() => read(row, { unitSpellings: { ft: "m" } })).toThrow(/unitSpellings/);
    expect(() => read(row, { unitSpellings: { LF: "ft", " LF ": "m" } })).toThrow(/unitSpellings/);
  });

  it("detects conflicting prices before rounding and bounds long conflict reports", () => {
    const rows = Array.from({ length: 100 }, (_, i) => "A,a,qto.length,ft," + (i ? "1.001" : "1.002"));
    const { source, report } = read([...rows, "B,b,qto.length,ft,01.0010", "B,b,qto.length,ft,1.001"]);
    expect(source.rates().map((r) => r.classification?.code)).toEqual(["B"]);
    expect(report.repeated).toEqual([{ row: 103, sameAs: 102 }]);
    expect(report.rejected).toHaveLength(100);
    expect(report.rejected[0]?.why.length).toBeLessThan(200);
  });

  it("uses the same owner and currency for validation, pricing and access", () => {
    let currencies = 0;
    let owners = 0;
    const { source } = costSourceFromTable("Code,Item,Measure,Unit,Rate\nA,a,qto.count,ea,1500.5", {
      ...spec,
      get currency() { return ++currencies === 1 ? "JPY" : "USD"; },
      party: { ...spec.party, get id() { return ++owners === 1 ? "gc-1" : "other"; } },
    }, measures);
    expect(source.rates()[0]).toMatchObject({ unitRate: { minor: 1501, currency: "JPY" }, provenance: { ownedBy: { party: "gc-1" } } });
    expect(canReadCostSource(source, "gc-1")).toBe(true);
    expect(canReadCostSource(source, "other")).toBe(false);
    expect([currencies, owners]).toEqual([1, 1]);
  });

  it("refuses blank party ids and non-text selectors", () => {
    expect(() => read([], { party: { ...spec.party, id: " " } })).toThrow(/party/);
    expect(() => read([], { visibility: { kind: "shared_with", parties: [" "] } })).toThrow(/party id/);
    expect(() => read([], { target: { selector: ["classId"] } as never })).toThrow(/selector/);
  });

  it("does not take a numeric classification code as its own price", () => {
    expect(() => read(["1234,a,qto.count,ea,350"], { columns: { ...spec.columns, rate: "Code" } })).toThrow(/column/);
  });

  it("reads each row into a classified rate in whole minor units, with provenance", () => {
    const { source, report } = read(["05 12 00,Steel columns,qto.length,ft,145.00", "23 64 26,CRAH unit,qto.count,ea,\"68,000\""]);
    expect(report).toMatchObject({ rows: 2, accepted: 2, rounded: 0, rejected: [], repeated: [], delimiter: "comma" });
    expect(source.rates()).toEqual([
      { classification: { system: "firm:csi_2018", code: "05 12 00" }, unitRate: { minor: 14_500, currency: "USD" }, description: "Steel columns",
        measure: "qto.length", per: "ft", provenance: { ownedBy: { party: "gc-1" }, source: "gc-unit-rates", date: "2027-03-01" } },
      { classification: { system: "firm:csi_2018", code: "23 64 26" }, unitRate: { minor: 6_800_000, currency: "USD" }, description: "CRAH unit",
        measure: "qto.count", per: "ea", provenance: { ownedBy: { party: "gc-1" }, source: "gc-unit-rates", date: "2027-03-01" } },
    ]);
    expect(source).toMatchObject({ id: "gc-unit-rates", currency: "USD", basis: "estimate", visibility: { kind: "party_only" } });
  });

  it("lists each rejected row with its row number and why", () => {
    const { source, report } = read([
      "09 29 00,Gypsum board,qto.area,SY,4.10",
      "26 05 19,Wire,qto.length,ft,",
      "26 05 20,Wire,qto.length,ft,abc",
      "26 05 21,Wire,qto.length,ft,-3",
      "26 05 22,Wire,qto.length,ft2,3",
      ",Nothing,qto.length,ft,3",
      "26 05 23,Wire,qto.mass_of_wire,ft,3",
      "26 05 24,Wire,qto.length,,3",
    ]);
    expect(source.rates()).toEqual([]);
    expect(report.rejected).toEqual([
      { row: 2, code: "09 29 00", why: 'unit "SY" isn\'t a bim-units code and isn\'t in unitSpellings' },
      { row: 3, code: "26 05 19", why: "rate is blank" },
      { row: 4, code: "26 05 20", why: expect.stringContaining('rate "abc" isn\'t a number') },
      { row: 5, code: "26 05 21", why: expect.stringContaining('rate "-3" isn\'t a number') },
      { row: 6, code: "26 05 22", why: 'unit "ft2" isn\'t a length, which qto.length is' },
      { row: 7, code: "", why: "code is blank" },
      { row: 8, code: "26 05 23", why: expect.stringContaining('measure "qto.mass_of_wire" isn\'t one the model measures') },
      { row: 9, code: "26 05 24", why: "unit is blank" },
    ]);
    expect(report).toMatchObject({ rows: 8, accepted: 0 });
  });

  it("never prices a split thousands separator at its leading digits", () => {
    const { source, report } = read(["A,Panel,qto.count,ea,68,000", 'B,Panel,qto.count,ea,"68,000"']);
    expect(report.rejected).toEqual([{ row: 2, code: "A", why: expect.stringMatching(/6 cells.*5/) }]);
    expect(source.rates().map((r) => r.unitRate.minor)).toEqual([6_800_000]);
  });

  it("rejects an out-of-range decimal without losing other usable prices", () => {
    const { report } = read([`A,Large,qto.count,ea,${"9".repeat(401)}`, "B,Bolt,qto.count,ea,1"]);
    expect(report).toMatchObject({ accepted: 1, rejected: [{ row: 2, code: "A" }] });
  });

  it("captures the sharing decision and checks the actual effective day", () => {
    const parties = ["shared"];
    const { source } = read(["A,Bolt,qto.count,ea,1"], { visibility: { kind: "shared_with", parties }, effectiveDate: "2028-02-29T03:00:00Z" });
    parties.push("new");
    expect(canReadCostSource(source, "shared")).toBe(true);
    expect(canReadCostSource(source, "new")).toBe(false);
    expect(() => read([], { effectiveDate: "2027-02-29" })).toThrow(/effectiveDate/);
    expect(() => read([], { effectiveDate: "2028-02-29T99:99" })).toThrow(/effectiveDate/);
  });

  it("keeps conflict reports bounded for every rejected line", () => {
    const { report } = read(Array.from({ length: 500 }, (_, i) => `A,Bolt,qto.count,ea,${i}`));
    expect(report.rejected).toHaveLength(500);
    expect(report.rejected[0]?.why.length).toBeLessThan(160);
  });

  it("maps a unit only through the caller's spellings, and reports the rows each spelling was read on", () => {
    const { source, report } = read(["05 12 00,Steel,qto.length,LF,145", "09 29 00,Board,qto.area,SF,2.5", "09 29 01,Board,qto.length,SF,2.5"],
      { unitSpellings: { LF: "ft", SF: "ft2" } });
    expect(source.rates().map((r) => r.per)).toEqual(["ft", "ft2"]);
    expect(report.rejected).toEqual([{ row: 4, code: "09 29 01", why: 'unit "SF" (ft2) isn\'t a length, which qto.length is' }]);
    expect(report.spellings).toEqual([{ from: "LF", to: "ft", rows: [2] }, { from: "SF", to: "ft2", rows: [3] }]);
    // A lower-case "lf" isn't the caller's spelling and isn't a unit code: it is never guessed.
    expect(read(["05 12 00,Steel,qto.length,lf,145"], { unitSpellings: { LF: "ft" } }).report.rejected).toHaveLength(1);
  });

  it("refuses a spelling map whose target isn't a unit code", () => {
    expect(() => read([], { unitSpellings: { SY: "square yards" } })).toThrow(CostRateTableError);
  });

  it("keeps the first of rows that repeat a rate exactly, and leaves out every row when the rates differ", () => {
    const { source, report } = read([
      "05 12 00,Steel,qto.length,ft,145",
      "05 12 00,Steel again,qto.length,ft,145.00",
      "26 25 00,Busway,qto.length,ft,420",
      "26 25 00,Busway,qto.length,ft,405",
      "26 25 00,Busway,qto.count,ea,1000",
    ]);
    expect(source.rates().map((r) => `${r.classification?.code} ${r.measure}`)).toEqual(["05 12 00 qto.length", "26 25 00 qto.count"]);
    expect(report.repeated).toEqual([{ row: 3, sameAs: 2 }]);
    expect(report.rejected).toEqual([
      { row: 4, code: "26 25 00", why: "qto.length for this code has different rates on rows 4, 5" },
      { row: 5, code: "26 25 00", why: "qto.length for this code has different rates on rows 4, 5" },
    ]);
  });

  it("rounds rates to the currency's minor unit, half away from zero, and counts them", () => {
    const usd = read(["A,a,qto.length,ft,1.005", "B,b,qto.length,ft,1.004", "C,c,qto.length,ft,2.10"]);
    expect(usd.source.rates().map((r) => r.unitRate.minor)).toEqual([101, 100, 210]);
    expect(usd.report.rounded).toBe(2);
    const yen = read(["A,a,qto.length,ft,1500.5"], { currency: "JPY" });
    expect(yen.source.rates()[0]?.unitRate).toEqual({ minor: 1501, currency: "JPY" });
    expect(yen.report.rounded).toBe(1);
  });

  it("rejects a row in another currency and accepts a blank currency cell as the source's", () => {
    const { source, report } = costSourceFromTable("Code,Measure,Unit,Rate,Cur\nA,qto.count,ea,10,EUR\nB,qto.count,ea,10,\nC,qto.count,ea,10,USD",
      { ...spec, columns: { code: "Code", measure: "Measure", per: "Unit", rate: "Rate", currency: "Cur" } }, measures);
    expect(source.rates().map((r) => r.classification?.code)).toEqual(["B", "C"]);
    expect(report.rejected).toEqual([{ row: 2, code: "A", why: "currency EUR isn't the source's USD" }]);
  });

  it("reads tab-separated text and native selector codes", () => {
    const { source, report } = costSourceFromTable("Class\tMeasure\tUnit\tRate\r\nmep.pipe\tqto.length\tft\t34\r\n",
      { ...spec, columns: { code: "Class", measure: "Measure", per: "Unit", rate: "Rate" }, target: { selector: "classId" } }, measures);
    expect(report.delimiter).toBe("tab");
    expect(source.rates()).toEqual([expect.objectContaining({ classId: "mep.pipe", measure: "qto.length", per: "ft", unitRate: { minor: 3400, currency: "USD" } })]);
    expect(source.rates()[0]).not.toHaveProperty("classification");
  });

  it("pins the table with a sha384 digest that ignores line endings, and refuses a changed table", () => {
    const a = read(["05 12 00,Steel,qto.length,ft,145"]);
    const crlf = costSourceFromTable("\uFEFFCode,Item,Measure,Unit,Rate\r\n05 12 00,Steel,qto.length,ft,145\r\n\r\n", spec, measures);
    expect(a.report.digest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(crlf.report.digest).toBe(a.report.digest);
    expect(read(["05 12 00,Steel,qto.length,ft,146"]).report.digest).not.toBe(a.report.digest);
    expect(read(["05 12 00,Steel,qto.length,ft,145"], { digest: a.report.digest }).report.accepted).toBe(1);
    expect(() => read(["05 12 00,Steel,qto.length,ft,146"], { digest: a.report.digest })).toThrow(/the table has changed/);
    expect(() => read([], { digest: "sha256:" + "0".repeat(64) })).toThrow(/sha384: or sha512:/);
  });

  it("refuses a table it can't read at all, in words", () => {
    expect(() => costSourceFromTable("Code,Measure,Rate\nA,qto.count,1", spec, measures)).toThrow(/columns.description names "Item"|columns.per names "Unit"/);
    expect(() => read([], { currency: "usd" })).toThrow(/currency code/);
    expect(() => read([], { effectiveDate: "March 2027" })).toThrow(/effectiveDate/);
    expect(() => read([], { target: {} as never })).toThrow(/what the code column holds/);
    expect(() => costSourceFromTable("", spec, measures)).toThrow(/no header row/);
    expect(() => costSourceFromTable('Code,Item\n"open', spec, measures)).toThrow(/never closed/);
  });

  it("checks rows against the measures the kernel's rules take", () => {
    const { report } = costSourceFromTable("Code,Item,Measure,Unit,Rate\nA,a,qto.length,ft,1\nB,b,qto.volume,yd3,1\nC,c,qto.volume,ft,1", spec, measureDefs());
    expect(report.accepted).toBe(2);
    expect(report.rejected).toEqual([{ row: 4, code: "C", why: 'unit "ft" isn\'t a volume, which qto.volume is' }]);
  });
});

describe("costSourceFromTable: breakdown columns and breakdownGaps", () => {
  const bCols = {
    code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate",
    breakdown: {
      material: "Mat", laborHours: "LabHrs", laborRate: "LabRate", crew: "Crew",
      equipment: "Equip", subcontract: "Sub", indirectPct: "IndPct", markupPct: "MarkupPct",
    },
  };
  const bSpec: CostRateTableSpec = { ...spec, columns: bCols };
  const header = "Code,Item,Measure,Unit,Rate,Mat,LabHrs,LabRate,Crew,Equip,Sub,IndPct,MarkupPct";

  it("parses exact minor-unit breakdown components, tracks breakdown rounding, and leaves flat rows without breakdown", () => {
    const table = [
      header,
      "03 30 00,Wall,qto.length,ft,242.00,100.00,0.5,120.00,C-1,20.00,20.00,10,10",
      "05 12 00,Beam,qto.length,ft,145.00,82.125,0.5,100.00,,12.875,,,",
      "09 29 00,Flat,qto.area,ft2,4.50,,,,,,,,",
    ].join("\n");
    const { source, report } = costSourceFromTable(table, bSpec, measures);
    expect(report.accepted).toBe(3);
    expect(report.rejected).toEqual([]);
    // 05 12 00 has fractional cents on material (82.125 -> 8213) and equipment (12.875 -> 1288).
    expect(report.rounded).toBe(1);
    expect(report.breakdownGaps).toBeUndefined();
    const rates = source.rates();
    expect(rates[0]?.breakdown).toEqual({
      material: { minor: 10_000, currency: "USD" },
      labor: { hoursPerUnit: 0.5, ratePerHour: { minor: 12_000, currency: "USD" }, crew: "C-1" },
      equipment: { minor: 2_000, currency: "USD" },
      subcontract: { minor: 2_000, currency: "USD" },
      indirectPct: 10,
      markupPct: 10,
    });
    expect(rates[1]?.breakdown).toEqual({
      material: { minor: 8_213, currency: "USD" },
      labor: { hoursPerUnit: 0.5, ratePerHour: { minor: 10_000, currency: "USD" } },
      equipment: { minor: 1_288, currency: "USD" },
    });
    expect(rates[2]?.breakdown).toBeUndefined();
  });

  it("reports breakdownGaps on the import report and during priceTakeoff", () => {
    const model = modelOf([
      levelRecord(),
      wallRecord("w1", { x: 0, y: 0 }, { x: 3048, y: 0 }, { classification: [{ system: "firm:csi_2018", code: "03 30 00" }] }),
    ]);
    const table = [
      "Code,Item,Measure,Unit,Rate,Mat,LabHrs,LabRate,Equip",
      "03 30 00,Wall,qto.length,ft,150.00,80.00,0.5,100.00,10.00",
    ].join("\n");
    const imported = costSourceFromTable(table, {
      ...spec,
      columns: {
        code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate",
        breakdown: { material: "Mat", laborHours: "LabHrs", laborRate: "LabRate", equipment: "Equip" },
      },
    }, measureDefs());
    // Parts sum to $80 + 0.5*$100 + $10 = $140 vs $150 unitRate -> $10 (1000 minor) gap.
    expect(imported.report.breakdownGaps).toHaveLength(1);
    expect(imported.report.breakdownGaps?.[0]).toMatchObject({
      code: "03 30 00",
      measure: "qto.length",
      unitRate: { minor: 15_000, currency: "USD" },
      builtUp: { minor: 14_000, currency: "USD" },
      gapMinor: 1_000,
    });
    const priced = priceTakeoff(model, imported.source.id, "gc-1", { sources: [imported.source] });
    expect(priced.breakdownGaps).toHaveLength(1);
    expect(priced.breakdownGaps?.[0]).toMatchObject({ code: "03 30 00", gapMinor: 1_000 });
    expect(priced.breakdownTotals).toBeDefined();
    expect(priced.breakdownTotals?.laborHours).toBeCloseTo(5, 2);
    expect(priced.total).toEqual({ minor: 150_000, currency: "USD" });
  });

  it("rejects malformed breakdown cells with clear per-row reasons", () => {
    const table = [
      header,
      "A,a,qto.length,ft,100,abc,,,,,,,",
      "B,b,qto.length,ft,100,,1.5,,,,,,",
      "C,c,qto.length,ft,100,,,90,,,,,",
      "D,d,qto.length,ft,100,,,,C-1,,,,",
      "E,e,qto.length,ft,100,,-1,90,,,,,",
      "F,f,qto.length,ft,100,50,,,,,,105,",
      "G,g,qto.length,ft,100,50,,,,,,,10%",
      "H,h,qto.length,ft,100,,,,,,,10,",
    ].join("\n");
    const { source, report } = costSourceFromTable(table, bSpec, measures);
    expect(source.rates()).toEqual([]);
    expect(report.rejected).toEqual([
      { row: 2, code: "A", why: expect.stringContaining('breakdown material "abc"') },
      { row: 3, code: "B", why: "breakdown laborHours and laborRate must both be given or both left blank" },
      { row: 4, code: "C", why: "breakdown laborHours and laborRate must both be given or both left blank" },
      { row: 5, code: "D", why: "breakdown crew needs laborHours and laborRate" },
      { row: 6, code: "E", why: 'breakdown laborHours "-1" isn\'t a non-negative number' },
      { row: 7, code: "F", why: expect.stringContaining('breakdown indirectPct "105"') },
      { row: 8, code: "G", why: expect.stringContaining('breakdown markupPct "10%"') },
      { row: 9, code: "H", why: "breakdown indirectPct or markupPct needs at least one direct cost column (material, labor, equipment or subcontract)" },
    ]);
  });

  it("treats duplicate rows with identical rate but different breakdown as conflicting, and identical breakdowns as repeated", () => {
    const table = [
      "Code,Item,Measure,Unit,Rate,Mat,Equip",
      "A,a,qto.length,ft,100,60,40",
      "A,a,qto.length,ft,100,70,30",
      "B,b,qto.length,ft,100,60,40",
      "B,b,qto.length,ft,100,60.00,40.00",
    ].join("\n");
    const { source, report } = costSourceFromTable(table, {
      ...spec,
      columns: { code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate", breakdown: { material: "Mat", equipment: "Equip" } },
    }, measures);
    expect(source.rates().map((r) => r.classification?.code)).toEqual(["B"]);
    expect(report.repeated).toEqual([{ row: 5, sameAs: 4 }]);
    expect(report.rejected).toEqual([
      { row: 2, code: "A", why: "qto.length for this code has different rates on rows 2, 3" },
      { row: 3, code: "A", why: "qto.length for this code has different rates on rows 2, 3" },
    ]);
  });

  it("refuses invalid breakdown column specs upfront", () => {
    expect(() => costSourceFromTable("Code,Measure,Unit,Rate,LabHrs\nA,qto.length,ft,10,1", {
      ...spec,
      columns: { code: "Code", measure: "Measure", per: "Unit", rate: "Rate", breakdown: { laborHours: "LabHrs" } },
    }, measures)).toThrow(/laborHours and laborRate/);
    expect(() => costSourceFromTable("Code,Measure,Unit,Rate,Crew\nA,qto.length,ft,10,C-1", {
      ...spec,
      columns: { code: "Code", measure: "Measure", per: "Unit", rate: "Rate", breakdown: { crew: "Crew" } },
    }, measures)).toThrow(/crew needs laborHours and laborRate/);
    expect(() => costSourceFromTable("Code,Measure,Unit,Rate\nA,qto.length,ft,10", {
      ...spec,
      columns: { code: "Code", measure: "Measure", per: "Unit", rate: "Rate", breakdown: { material: "Rate" } },
    }, measures)).toThrow(/distinct column/);
  });
});

describe("costSourceFromTable: model coverage summary", () => {
  const sampleModel = () => modelOf([
    levelRecord(),
    wallRecord("w-coded-1", { x: 0, y: 0 }, { x: 5000, y: 0 }, { classification: [{ system: "firm:csi_2018", code: "03 30 00" }] }),
    wallRecord("w-coded-2", { x: 0, y: 4000 }, { x: 5000, y: 4000 }, { classification: [{ system: "firm:csi_2018", code: "05 12 00" }] }),
    wallRecord("w-coded-wrong-measure", { x: 0, y: 8000 }, { x: 5000, y: 8000 }, { classification: [{ system: "firm:csi_2018", code: "09 29 00" }] }),
    wallRecord("w-uncoded", { x: 0, y: 12000 }, { x: 5000, y: 12000 }),
  ]);

  it("reports unmatchedModelKeys, unusedTableRows and untargetedElementCount for classification tables", () => {
    const model = sampleModel();
    const table = [
      "Code,Item,Measure,Unit,Rate",
      "03 30 00,Wall A,qto.length,ft,100",
      "09 29 00,Board by mass,qto.mass,kg,5",
      "99 99 99,Unused item,qto.count,ea,250",
    ].join("\n");
    const { report } = costSourceFromTable(table, { ...spec, coverage: true }, measureDefs(), model);
    expect(report.coverage).toEqual({
      modelKeys: 3,
      matchedModelKeys: 1,
      unmatchedModelKeys: [
        { key: "05 12 00", groupLabel: "05 12 00", measures: expect.arrayContaining(["qto.length"]), elementCount: 1 },
        { key: "09 29 00", groupLabel: "09 29 00", measures: expect.arrayContaining(["qto.length"]), elementCount: 1, tableMeasures: ["qto.mass"] },
      ],
      unusedTableRows: [
        { row: 3, code: "09 29 00", measure: "qto.mass", per: "kg", description: "Board by mass" },
        { row: 4, code: "99 99 99", measure: "qto.count", per: "ea", description: "Unused item" },
      ],
      untargetedElementCount: 1,
    });
    // Coverage never carries money amounts.
    expect(JSON.stringify(report.coverage)).not.toContain("minor");
  });

  it("still lists all model keys when every table row is rejected", () => {
    const model = sampleModel();
    const { report } = costSourceFromTable("Code,Item,Measure,Unit,Rate\n03 30 00,Wall,qto.length,ft,", { ...spec, coverage: true }, measureDefs(), model);
    expect(report.accepted).toBe(0);
    expect(report.coverage?.modelKeys).toBe(3);
    expect(report.coverage?.matchedModelKeys).toBe(0);
    expect(report.coverage?.unmatchedModelKeys.map((k) => k.key)).toEqual(["03 30 00", "05 12 00", "09 29 00"]);
    expect(report.coverage?.unusedTableRows).toEqual([]);
  });

  it("supports native selector coverage (classId) and refuses coverage without a model", () => {
    const model = sampleModel();
    const table = [
      "Class,Measure,Unit,Rate",
      "arch.wall,qto.length,ft,120",
      "arch.slab,qto.area,ft2,45",
    ].join("\n");
    const { report } = costSourceFromTable(table, {
      ...spec,
      columns: { code: "Class", measure: "Measure", per: "Unit", rate: "Rate" },
      target: { selector: "classId" },
      coverage: true,
    }, measureDefs(), model);
    expect(report.coverage).toEqual({
      modelKeys: 1,
      matchedModelKeys: 1,
      unmatchedModelKeys: [],
      unusedTableRows: [{ row: 3, code: "arch.slab", measure: "qto.area", per: "ft2" }],
      untargetedElementCount: 0,
    });
    expect(() => costSourceFromTable(table, { ...spec, columns: { code: "Class", measure: "Measure", per: "Unit", rate: "Rate" }, target: { selector: "classId" }, coverage: true }, measureDefs())).toThrow(/coverage needs a model/);
  });

  it("scopes coverage by phaseId and ignores Existing elements that stay", () => {
    let model = modelOf([
      levelRecord(),
      wallRecord("w-exist", { x: 0, y: 0 }, { x: 5000, y: 0 }, { classification: [{ system: "firm:csi_2018", code: "01 00 00" }] }),
      wallRecord("w-new", { x: 0, y: 4000 }, { x: 5000, y: 4000 }, { classification: [{ system: "firm:csi_2018", code: "03 30 00" }] }),
    ]);
    model = commit(model, { type: "set_element_phases", ids: ["w-exist"], phaseCreated: "phase-existing" });
    const { report } = costSourceFromTable(
      "Code,Item,Measure,Unit,Rate\n03 30 00,New wall,qto.length,ft,100",
      { ...spec, coverage: { phaseId: "phase-new" } },
      measureDefs(),
      model,
    );
    expect(report.coverage).toEqual({
      phaseId: "phase-new",
      modelKeys: 1,
      matchedModelKeys: 1,
      unmatchedModelKeys: [],
      unusedTableRows: [],
      untargetedElementCount: 0,
    });
  });
});

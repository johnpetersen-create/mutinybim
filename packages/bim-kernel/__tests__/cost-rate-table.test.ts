/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { canReadCostSource, costSourceFromTable, CostRateTableError, measureDefs, type CostRateTableSpec } from "../src";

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

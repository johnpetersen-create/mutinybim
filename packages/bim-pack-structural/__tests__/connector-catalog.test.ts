/**
 * @jest-environment node
 *
 * A connector maker's records: read from a table, kept, compared with a later
 * revision, and matched to loads and wood. Every value is made up.
 */
import {
  adoptedProduct, capacityFor, catalogChanges, connectorCatalogValues, connectorChecks, connectorRecordsFromCsv, connectorRecordsToCsv, connectorSettingValues, memberRecordsFromCsv, memberRecordsToCsv, recordDigest,
  type ConnectionPoint, type ConnectorCatalog, type ConnectorDemand, type ConnectorProduct,
} from "../src";

const HEAD = "model,use,basis,direction,capacity_lb,duration,sg,width_min_in,width_max_in,skew_max_deg,fasteners,restrictions,page";
const NAILS = "8 x 10d common into header; 4 x 10d x 1-1/2 into joist";
const read = (...rows: string[]) => {
  const r = connectorRecordsFromCsv([HEAD, ...rows].join("\n"));
  if ("refusedFile" in r) throw new Error(r.refusedFile);
  return r;
};
const source = { maker: "Made Up Co.", document: "Report 0000", revision: "Rev A", obtained: { how: "typed_from_document" as const, statement: "made up for this test" } };
const load = (lb: number, o: Partial<ConnectorDemand> = {}): ConnectorDemand => ({ name: "D + L", direction: "down", lb, basis: "asd", duration: 1, source: "t", combination: "D + L", ...o });

describe("a table of records", () => {
  it("puts a model's rows together, wherever they stand", () => {
    const { records, refused } = read(`A1,joist_hanger,asd,down,640,1,0.42,1.5,1.6,0,${NAILS},,p. 1`, `B1,hold_down; strap,asd,up,4000,1.6,,,,,14 x 1/4 screw into post,"Post at least 3-1/2 in. ""net"", dry",`, "A1,,,up,310,1.6,0.42,,,,,,");
    expect(refused).toEqual([]);
    expect(records.A1).toEqual({
      use: ["joist_hanger"], basis: "asd", fasteners: [{ count: 8, type: "10d common", into: "header" }, { count: 4, type: "10d x 1-1/2", into: "joist" }],
      capacities: [{ direction: "down", lb: 640, duration: 1, sg: 0.42 }, { direction: "up", lb: 310, duration: 1.6, sg: 0.42 }], fits: { width: [1.5, 1.6] }, limits: { skewDeg: 0 }, page: "p. 1", verification: { status: "not_compared" },
    });
    expect(records.B1).toMatchObject({ use: ["hold_down", "strap"], restrictions: ['Post at least 3-1/2 in. "net", dry'] });
  });
  it("leaves a record with anything wrong out whole, with its row and why", () => {
    const { records, refused } = read(
      `OK,joist_hanger,asd,down,640,1,,,,,${NAILS},,`, `N1,joist_hanger,asd,down,"1,640",1,,,,,${NAILS},,`, `N2,joist_hanger,asd,down,640,,,,,,${NAILS},,`, `N3,joist_hanger,asd,down,640,1,,1.5,,,${NAILS},,`,
      `N4,joist_hanger,asd,down,640,1,,,,,nails,,`, `N5,joist_hanger,asd,down,640,1,,,,,${NAILS},,`, `N5,strap,asd,up,640,1.6,,,,,,,`, `N6,bracket,asd,down,640,1,,,,,${NAILS},,`, `N7,joist_hanger,asd,down,640,1,,,,,${NAILS},,,9`, `,joist_hanger,asd,down,640,1,,,,,${NAILS},,`,
      `N8,joist_hanger,asd,down,640,1,,,,,${NAILS},,`, "N8,,,down,700,1,,,,,,,",
    );
    expect(Object.keys(records)).toEqual(["OK"]);
    expect(refused.map((r) => [r.row, r.model, r.why])).toEqual([
      [3, "N1", 'capacity_lb is "1,640", not a plain number'], [4, "N2", "is ASD: state the load duration factor each capacity is published at"], [5, "N3", "width needs both width_min_in and width_max_in, the lesser first"],
      [6, "N4", expect.stringContaining('write each as "14 x 16d common into header"')], [8, "N5", 'use is "strap" here and "joist_hanger" in an earlier row'], [9, "N6", expect.stringContaining("use.0")],
      [10, "N7", "has more cells than the header"], [11, "", "names no model"], [12, "N8", "states two capacities for the same direction and load duration"],
    ]);
  });
  it("refuses a file with a column it doesn't read, a missing one or an open quote", () => {
    expect(connectorRecordsFromCsv(`${HEAD},capacity_kn\n`)).toEqual({ refusedFile: expect.stringContaining('"capacity_kn"') });
    expect(connectorRecordsFromCsv("model,use\nA,strap")).toEqual({ refusedFile: expect.stringContaining("no basis, direction, capacity_lb, fasteners column") });
    expect(connectorRecordsFromCsv(`${HEAD}\nA,"strap,asd`)).toEqual({ refusedFile: "row 2 opens a quote that is never closed." });
    const rated = (lb: string) => connectorRecordsFromCsv(`${HEAD}\nA1,joist_hanger,asd,down,${lb},1,,,,,${NAILS},,`);
    expect(rated('"640"0')).toEqual({ refusedFile: "row 2 has text after a closing quote." });
    expect(rated('"640"')).toMatchObject({ records: { A1: { capacities: [{ lb: 640 }] } }, refused: [] });
    expect(connectorRecordsFromCsv(`${HEAD},sg\n`)).toEqual({ refusedFile: "its header names a column twice." });
  });
  it("reads a spreadsheet's own line ends and byte order mark", () => {
    const r = connectorRecordsFromCsv(`\uFEFF${HEAD}\r\nA1,joist_hanger,ASD,Down,640,1,,,,,${NAILS},,\r\n\r\n`);
    expect("records" in r && Object.keys(r.records)).toEqual(["A1"]);
  });
});

describe("records written out as a table", () => {
  const back = (csv: string) => { const r = connectorRecordsFromCsv(csv); if ("refusedFile" in r) throw new Error(r.refusedFile); expect(r.refused).toEqual([]); return r.records; };
  it("read back the same: capacities by direction, sizes, limits, conditions and the day they were compared", () => {
    const r = connectorRecordsFromCsv([`${HEAD},compared_on,interaction,service`,
      `A1,joist_hanger,asd,down,640,1,0.42,1.5,1.6,45,${NAILS},"Header at least 3 in. ""net"", dry; No treated wood",p. 1,2026-01-15,Report 0000 note 3,dry; interior`, "A1,,,up,310,1.6,0.42,,,,,,,,,",
      `B1,hold_down; strap,lrfd,up,4000,,,,,,14 x 1/4 screw into post,,,,,`].join("\n").replace(",lrfd,up,4000,,", ",asd,up,4000,1.6,"));
    if ("refusedFile" in r) throw new Error(r.refusedFile);
    expect(r.refused).toEqual([]);
    expect(r.records.A1?.verification).toEqual({ status: "compared_with_document", on: "2026-01-15" });
    const out = connectorRecordsToCsv(r.records);
    expect(out.leftOut).toEqual([]);
    expect(back(out.csv)).toEqual(r.records);
  });
  it("keeps installation targets containing the word into with their fasteners", () => {
    const { records } = read(`A1,joist_hanger,asd,down,640,1,,,,,${NAILS},,`);
    const fasteners = [
      { count: 8, type: "10d common", into: "blocking into header" },
      { count: 4, type: "structural screw", into: "joist" },
    ];
    const before = { A1: { ...records.A1!, fasteners } };
    const out = connectorRecordsToCsv(before);
    expect(out.leftOut).toEqual([]);
    expect(back(out.csv)).toEqual(before);
    expect(connectorRecordsFromCsv(out.csv.replace("json-fasteners:", "json-fasteners:!"))).toMatchObject({ records: {}, refused: [{ model: "A1" }] });
  });
  it("keeps omitted, empty and explicitly allowed services distinct, including embedded semicolons", () => {
    const { records } = read(`A1,joist_hanger,asd,down,640,1,,,,,${NAILS},,`);
    const single = { ...records.A1!, limits: { service: ["dry; interior only"] }, restrictions: ["dry; interior only"] };
    const multiple = { ...records.A1!, limits: { service: ["dry", "interior only"] } };
    const absent = records.A1;
    if (!absent) throw new Error("Missing test record");
    const empty = { ...absent, limits: { service: [] }, restrictions: [] };
    const before = { A: single, B: multiple, C: absent, D: empty };
    // The service column must remain even if every allow-list is empty.
    const onlyEmpty = connectorRecordsToCsv({ D: empty });
    expect(onlyEmpty.csv).toContain("json-list:[]");
    expect(back(onlyEmpty.csv)).toEqual({ D: empty });
    const out = connectorRecordsToCsv(before);
    expect(out.leftOut).toEqual([]);
    const after = back(out.csv);
    const pt: ConnectionPoint = { id: "p", kind: "member_end", label: "J1 a", widthIn: 1.5, depthIn: 9.25, to: { kind: "member", id: "H", widthIn: 3 }, hung: true, skewDeg: 0, slopeDeg: 0, demands: [load(500)], noDemand: null };
    const issues = (rows: ConnectorCatalog["records"]) => ["A", "B", "C", "D"].map((key) => {
      const product = adoptedProduct("cat", { source, records: rows }, key)!;
      return connectorChecks(product, { service: "dry" }, pt).issues.map((i) => i.code).filter((code) => code === "installation");
    });
    expect(issues(before)).toEqual([["installation"], [], [], ["installation"]]);
    expect(issues(after)).toEqual(issues(before));
    const noService = adoptedProduct("cat", { source, records: after }, "D");
    if (!noService) throw new Error("Missing imported product");
    expect(connectorChecks(noService, {}, pt).issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: "installation", severity: "error" })]));
    expect(after).toEqual(before);
  });
  it("say what a table has no column for", () => {
    const { records } = read(`A1,joist_hanger,asd,down,640,1,,,,,${NAILS},,`);
    const out = connectorRecordsToCsv({ A1: { ...records.A1!, drawn: [2, 2, 8], verification: { status: "compared_with_document", on: "2026-01-15", note: "against page 4" } } });
    expect(out.leftOut).toEqual([{ model: "A1", what: "drawn size" }, { model: "A1", what: "the note on its comparison" }]);
  });
  it("never start a cell a spreadsheet would run, and read it back as it was", () => {
    const { records } = read(`"=1+1",joist_hanger,asd,down,640,1,,,,,${NAILS},,`);
    const { csv } = connectorRecordsToCsv(records);
    expect(csv).toContain("\n'=1+1,");
    expect(Object.keys(back(csv))).toEqual(["=1+1"]);
  });
  it("refuse a day that isn't one", () => {
    const r = connectorRecordsFromCsv(`${HEAD},compared_on\nA1,joist_hanger,asd,down,640,1,,,,,${NAILS},,,2026-02-30`);
    expect("refused" in r && r.refused[0]?.why).toContain("is not a day in the calendar");
  });
  it("do the same for lumber and engineered wood, and name a hole table as left out", () => {
    const table = ["record,family,table,compared_on,limitations,species,grade,grading_rules,size_factors,fb_psi,fv_psi,fc_psi,fc_perp_psi,e_psi,emin_psi",
      "MADE UP No. 2,sawn_lumber,Table 1,2026-01-15,Dry service only,Made up,No. 2,Made up rules,2x10 fb 1.1 fc 1; 2x8 fb 1.2 fc 1.05,800,130,1300,400,1300000,470000"].join("\n");
    const r = memberRecordsFromCsv(table);
    if ("refusedFile" in r) throw new Error(r.refusedFile);
    expect(r.refused).toEqual([]);
    const out = memberRecordsToCsv(r.records);
    expect(out.leftOut).toEqual([]);
    const again = memberRecordsFromCsv(out.csv);
    expect("records" in again && again.records).toEqual(r.records);
    const wood = r.records["MADE UP No. 2"];
    if (!wood) throw new Error("Missing wood record");
    const noLimits = { X: { ...wood, limitations: [] } };
    const restored = memberRecordsFromCsv(memberRecordsToCsv(noLimits).csv);
    expect("records" in restored && restored.records).toEqual(noLimits);
    const held = memberRecordsToCsv({ X: { ...r.records["MADE UP No. 2"]!, holes: {} as never } });
    expect(held.leftOut).toEqual([{ record: "X", what: "its hole table" }]);
  });
});

describe("a catalog", () => {
  const { records } = read(`A1,joist_hanger,asd,down,640,1,,,,,${NAILS},,`, `B1,joist_hanger,asd,down,900,1,,,,,${NAILS},,`);
  const catalog: ConnectorCatalog = { source, records };
  it("needs its document, revision and terms of use, and a capacity for each record", () => {
    expect(connectorCatalogValues(catalog)).toHaveProperty("values");
    expect(connectorCatalogValues({ ...catalog, source: { ...source, obtained: undefined } } as never)).toEqual({ refused: expect.stringContaining("obtained") });
    expect(connectorCatalogValues({ source, records: { X: { ...records.A1!, capacities: [] } } })).toEqual({ refused: "record X states no capacity." });
  });
  it("says to split one that is too long", () => {
    const many = Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`M${i}`, records.A1!]));
    expect(connectorCatalogValues({ source, records: many })).toEqual({ refused: expect.stringMatching(/at most 12000\. Keep the products this project may use/) });
  });
  it("tells what a revision changes, and each capacity that goes down", () => {
    const next = { source: { ...source, revision: "Rev B" }, records: { A1: { ...records.A1!, capacities: [{ direction: "down" as const, lb: 600, duration: 1 }] }, C1: records.B1! } };
    expect(catalogChanges(catalog, next)).toEqual([
      { model: "A1", change: "changed", fields: ["capacities"], lower: ["down at 1: 640 to 600 lb"] }, { model: "B1", change: "removed", fields: [], lower: [] }, { model: "C1", change: "added", fields: [], lower: [] },
    ]);
    // The same record with its keys in another order is no change.
    expect(catalogChanges(catalog, { source, records: { ...records, A1: Object.fromEntries(Object.entries(records.A1!).reverse()) as never } })).toEqual([]);
  });
  it("changes no design when its values are compared with the document", () => {
    const compared: ConnectorCatalog = { source, records: { ...records, A1: { ...records.A1!, verification: { status: "compared_with_document", on: "2026-01-15" } } } };
    expect(recordDigest(compared, "A1")).toBe(recordDigest(catalog, "A1"));
    expect(catalogChanges(catalog, compared)).toEqual([]);
    expect(adoptedProduct("cat", compared, "A1")).toEqual(adoptedProduct("cat", catalog, "A1"));
  });
  it("makes a manufacturer's product that a set's library takes", () => {
    const p = adoptedProduct("cat", catalog, "A1")!;
    expect(p).toMatchObject({ origin: "manufacturer", maker: "Made Up Co.", model: "A1", source: "Report 0000", revision: "Rev A", from: { catalog: "cat", model: "A1" } });
    expect(connectorSettingValues({ library: { A1: p }, connections: [], scope: {} })).toHaveProperty("values");
    expect(adoptedProduct("cat", catalog, "Z")).toBeNull();
  });
});

describe("values by wood and by condition", () => {
  const p: ConnectorProduct = {
    origin: "engineer", model: "T", source: "test", use: ["joist_hanger"], basis: "asd", fasteners: [{ into: "header", type: "10d", count: 8 }],
    capacities: [{ direction: "down", lb: 1000, duration: 1, sg: 0.5 }, { direction: "down", lb: 860, duration: 1, sg: 0.42 }],
  };
  it("uses the value for wood no denser than the connection's", () => {
    expect(capacityFor(p, load(900), 0.5)).toMatchObject({ capacity: 1000, status: "ok" });
    // 0.46 lies between the two groups: the lower one's value, never one in between.
    expect(capacityFor(p, load(900), 0.46)).toMatchObject({ capacity: 860, status: "over" });
    expect(capacityFor(p, load(100), 0.36)).toMatchObject({ capacity: null, status: "not_stated", how: expect.stringContaining("the least it covers is 0.42") });
  });
  it("checks nothing where the wood isn't stated", () => {
    expect(capacityFor(p, load(1))).toMatchObject({ status: "not_stated", how: expect.stringContaining("the connection doesn't state it") });
    // A product whose source tells no species apart is unchanged.
    expect(capacityFor({ ...p, capacities: [{ direction: "down", lb: 860, duration: 1 }] }, load(800))).toMatchObject({ capacity: 860, status: "ok" });
  });
  it("holds a source's own condition open until someone answers for it", () => {
    const pt: ConnectionPoint = { id: "p", kind: "member_end", label: "J1 a", widthIn: 1.5, depthIn: 9.25, to: { kind: "member", id: "H", widthIn: 3 }, hung: true, skewDeg: 0, slopeDeg: 0, demands: [load(500)], noDemand: null };
    const held: ConnectorProduct = { ...p, restrictions: ["Header at least 3 in. thick"] };
    const sg = { value: 0.5, source: "NDS" };
    expect(connectorChecks(held, { sg }, pt).issues.map((i) => i.code)).toEqual(["restriction-open"]);
    expect(connectorChecks(held, { sg, restrictionsMet: { product: "T", source: "detail 3/S-501" } }, pt).issues).toEqual([]);
  });
});

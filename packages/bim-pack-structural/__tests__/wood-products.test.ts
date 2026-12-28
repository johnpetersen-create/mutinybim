/**
 * The wood member catalog: what a record may hold, a table read into records,
 * a copy that goes stale when its record changes, and the maker's hole rows.
 * In a model: packages/bim-first-party/__tests__/wood-products-model.test.ts.
 */
import type { BimElement } from "@permitzip/bim-kernel";
import {
  adoptedValues, holeRowsFromCatalog, holeRulesOf, judgeEngineered, memberCatalogChanges, memberCatalogValues, memberRecordsFromCsv, memberValuesIssue, readMemberCatalog,
  type HoleTable, type MemberCatalog, type MemberRecord,
} from "../src";

const compared = { status: "compared_with_document" as const, on: "2026-12-01" };
const LUMBER: MemberRecord = {
  values: { family: "sawn_lumber", species: "TEST species", grade: "No. 2", fb_psi: 900, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000, size_factors: { "2x6": { fb: 1.3, fc: 1.1 }, "2x8": { fb: 1.2, fc: 1.05 }, "2x10": { fb: 1.1, fc: 1 } } },
  table: "Table 1", verification: compared,
};
const HOLES: HoleTable = {
  source: "Table 9", measuredFrom: "support_face", measuredTo: "hole_edge", minSpacing: { inches: 12, timesLarger: 2 }, minEdgeIn: 0.25,
  rows: [{ shape: "round", maxHeightIn: 4, minFromSupportIn: 12 }, { shape: "round", maxHeightIn: 8, minFromSupportIn: 48, maxSpanFt: 18 }, { shape: "rectangular", maxHeightIn: 6, maxWidthIn: 12, minFromSupportIn: 60, maxSpanFt: 18, zone: "middle third" }],
};
const JOIST: MemberRecord = {
  values: { family: "i_joist", product: "TJ", depth_in: 11.875, flange_width_in: 2.5, moment_ftlb: 4000, shear_lb: 1500, end_reactions: [{ bearing_in: 1.75, web_stiffeners: false, lb: 1000 }, { bearing_in: 3.5, web_stiffeners: true, lb: 1300 }], ei_lb_in2: 3e8, shear_stiffness_lb: 6e6 },
  table: "Table 3", verification: { status: "not_compared" }, limitations: ["Dry service only"], holes: HOLES,
};
const LVL: MemberRecord = {
  values: { family: "lvl", product: "2.0E", fb_psi: 2600, fv_psi: 285, fc_psi: 2500, fc_perp_psi: 750, e_psi: 2_000_000, emin_psi: 1_016_000, thicknesses_in: [1.75], volume_factors: { "9.25": 1.04, "11.875": 1 } },
  table: "Table 2", verification: compared,
};
const CATALOG: MemberCatalog = {
  source: { maker: "Test Wood Co. (made up)", document: "TEST-1", revision: "Rev A", obtained: { how: "typed_from_document", statement: "Made up for this test." } },
  records: { "No. 2": LUMBER, "TJ 11-7/8": JOIST, "LVL 2.0E": LVL },
};
const element = (c: MemberCatalog): BimElement => {
  const r = memberCatalogValues(c);
  if ("refused" in r) throw new Error(r.refused);
  return { id: "cat", kind: "component", category: "wood_member_catalog", classId: "struct.wood_member_catalog", placement: { kind: "point", levelId: "l", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as unknown as BimElement;
};
const only = (c: MemberCatalog) => ({ cat: element(c) });
const refusal = (r: MemberRecord) => { const x = memberCatalogValues({ ...CATALOG, records: { R: r } }); return "refused" in x ? x.refused : "stored"; };

describe("a wood member record", () => {
  it("reads back what was stored, and gives a design its values with where they came from", () => {
    const { catalog, problems } = readMemberCatalog(element(CATALOG));
    expect(problems).toEqual([]);
    expect(catalog).toEqual(CATALOG);
    expect(adoptedValues("cat", CATALOG, "LVL 2.0E")).toMatchObject({ id: "LVL 2.0E", family: "lvl", manufacturer: "Test Wood Co. (made up)", fb_psi: 2600, source: { document: "TEST-1", edition: "Rev A", table: "Table 2" }, from: { catalog: "cat", record: "LVL 2.0E" } });
    expect(adoptedValues("cat", CATALOG, "none such")).toBeNull();
  });

  it("refuses a missing or misspelt value, what the catalog already states, and a day that isn't one", () => {
    expect(refusal({ ...LUMBER, values: { ...LUMBER.values, fv_psi: undefined } })).toContain("State Fv");
    expect(refusal({ ...LUMBER, values: { ...LUMBER.values, fb_ps: 900 } })).toContain("has fb_ps, which a sawn lumber value set doesn't");
    expect(refusal({ ...LVL, values: { ...LVL.values, manufacturer: "Another" } })).toContain("gives manufacturer in its values: the catalog states it");
    expect(refusal({ ...LUMBER, verification: { ...compared, on: "2026-02-30" } })).toContain("not a day in the calendar");
    expect(refusal(LUMBER)).toBe("stored");
  });

  it("refuses a hole table that leaves something to guess, or on lumber", () => {
    const joist = (t: Partial<HoleTable>) => refusal({ ...JOIST, holes: { ...HOLES, ...t } });
    expect(joist({ rows: [{ shape: "rectangular", maxHeightIn: 6, minFromSupportIn: 60 }] })).toContain("no maxWidthIn");
    expect(joist({ rows: [{ shape: "round", maxHeightIn: 11.5, minFromSupportIn: 60 }] })).toContain("allows a hole 11.5 in. high in a 11.875 in. deep member");
    expect(joist({ rows: [{ shape: "round", maxHeightIn: 4, minFromSupportIn: 60, depthIn: 14 }] })).toContain("which the product is not made in");
    expect(joist({ minSpacing: {} })).toContain("neither inches nor timesLarger");
    // Made in two depths: a row must say which.
    expect(refusal({ ...LVL, holes: { ...HOLES, rows: [{ shape: "round", maxHeightIn: 2, minFromSupportIn: 24 }] } })).toContain("names no depthIn");
    expect(refusal({ ...LUMBER, holes: HOLES })).toContain("for I-joists and composite lumber");
  });
});

describe("a table of records", () => {
  const HEAD = "record,family,table,compared_on,species,grade,product,fb_psi,fv_psi,fc_psi,fc_perp_psi,e_psi,emin_psi,size_factors,thicknesses_in,volume_factors,limitations";
  const read = (...rows: string[]) => { const r = memberRecordsFromCsv([HEAD, ...rows].join("\n")); if ("refusedFile" in r) throw new Error(r.refusedFile); return r; };
  it("reads each family's own columns", () => {
    const r = read('No. 2,sawn_lumber,Table 1,2026-12-01,TEST species,No. 2,,900,150,1300,500,1500000,550000,2x6 fb 1.3 fc 1.1; 2x8 fb 1.2 fc 1.05; 2x10 fb 1.1 fc 1,,,', 'LVL,lvl,Table 2,,,,2.0E,2600,285,2500,750,2000000,1016000,,1.75; 3.5,9.25: 1.04; 11.875: 1,"Dry service only; ""Beams"" only"');
    expect(r.refused).toEqual([]);
    expect(r.records["No. 2"]).toEqual(LUMBER);
    expect(r.records.LVL).toMatchObject({ values: { thicknesses_in: [1.75, 3.5], volume_factors: { "9.25": 1.04, "11.875": 1 } }, verification: { status: "not_compared" }, limitations: ["Dry service only", '"Beams" only'] });
  });
  it("leaves out a wrong row with its reason, and never half reads one", () => {
    const row = (name: string, fv: string, cf: string) => `${name},sawn_lumber,Table 1,,TEST,No. 2,,900,${fv},1300,500,1500000,550000,${cf},,,`;
    const r = read(row("a", "150", "2x6 fb 1.3"), row("b", "1.5e2", "2x6 fb 1.3"), row("c", "150", "2x6 = 1.3"), row("d", "", "2x6 fb 1.3"), row("e", "150", "2x6 fb 1.3"), row("e", "140", "2x6 fb 1.3"));
    expect(Object.keys(r.records)).toEqual(["a"]);
    expect(r.refused.map((x) => [x.row, x.record])).toEqual([[3, "b"], [4, "c"], [5, "d"], [6, "e"], [7, "e"]]);
    expect(r.refused.map((x) => x.why).join("\n")).toMatch(/not a plain number\n.*write it as "2x10 fb 1\.1 fc 1; 2x8 fb 1\.2"\n.*State Fv.*\nis named by more than one row/);
  });
  it("refuses a whole file with a column it doesn't know, a repeat, or an open quote", () => {
    expect(memberRecordsFromCsv("record,family,table,fb_mpa\n")).toMatchObject({ refusedFile: expect.stringContaining('"fb_mpa"') });
    expect(memberRecordsFromCsv("record,family,table,table\n")).toMatchObject({ refusedFile: expect.stringContaining("twice") });
    expect(memberRecordsFromCsv("record,family\n")).toMatchObject({ refusedFile: expect.stringContaining("no table column") });
    expect(memberRecordsFromCsv('record,family,table\n"a,lvl,T\n')).toMatchObject({ refusedFile: expect.stringContaining("row 2 opens a quote") });
  });
});

describe("a revised record", () => {
  const values = adoptedValues("cat", CATALOG, "No. 2")!;
  const revised = (patch: Partial<MemberRecord>, revision = "Rev A"): MemberCatalog => ({ source: { ...CATALOG.source, revision }, records: { ...CATALOG.records, "No. 2": { ...LUMBER, ...patch } } });
  const code = (c: MemberCatalog | null, set: unknown = values) => { const i = memberValuesIssue(c ? only(c) : {}, set); return i ? `${i.code}${i.stale ? " stale" : ""}` : null; };
  it("makes the copy stale; comparing the same values with their document does not", () => {
    expect(code(CATALOG)).toBeNull();
    expect(code(revised({}, "Rev B"))).toBe("catalog-revised stale");
    expect(code(revised({ values: { ...LUMBER.values, fb_psi: 850 } }))).toBe("catalog-revised stale");
    expect(code(revised({ verification: { status: "not_compared" } }))).toBe("catalog-not-compared");
    expect(code({ ...CATALOG, records: {} })).toBe("catalog-dropped stale");
    expect(code(null)).toBe("catalog-lost stale");
    expect(code(CATALOG, { ...values, fb_psi: 1000 })).toBe("catalog-edited stale");
    expect(code({ ...CATALOG, source: { ...CATALOG.source, supersededBy: "TEST-2" } })).toBe("catalog-superseded");
    // Values stated by hand have no catalog to compare with; a mangled origin is not read as none.
    expect(code(null, { ...values, from: undefined })).toBeNull();
    expect(code(CATALOG, { ...values, from: { catalog: 4 } })).toBe("catalog-lost stale");
  });
  it("says which values go down", () => {
    const next: MemberCatalog = { ...CATALOG, records: { "No. 2": { ...LUMBER, values: { ...LUMBER.values, fb_psi: 850, fv_psi: 160 } }, "TJ 11-7/8": { ...JOIST, values: { ...JOIST.values, end_reactions: [{ bearing_in: 1.75, web_stiffeners: false, lb: 950 }] } }, New: LVL } };
    expect(memberCatalogChanges(CATALOG, next)).toEqual([
      { record: "LVL 2.0E", change: "removed", fields: [], lower: [] }, { record: "New", change: "added", fields: [], lower: [] },
      { record: "No. 2", change: "changed", fields: ["fb_psi", "fv_psi"], lower: ["fb_psi: 900 to 850"] },
      { record: "TJ 11-7/8", change: "changed", fields: ["end_reactions"], lower: ["end_reactions at 1.75 in.: 1000 to 950", "end_reactions at 3.5 in. with stiffeners: 1300, no longer given"] },
    ]);
  });
});

describe("the maker's hole rules", () => {
  const joist = adoptedValues("cat", CATALOG, "TJ 11-7/8");
  const at = (spanFt?: number, depthIn = 11.875, set: unknown = joist, c = CATALOG) => holeRulesOf(only(c), set, { depthIn, ...(spanFt === undefined ? {} : { spanFt }) });
  it("gives the rows that hold for the member's span, and says what was left out", () => {
    const r = at(18);
    expect(r).toMatchObject({ state: "stated", rules: { product: "Test Wood Co. (made up) TJ", source: "TEST-1, Rev A, Table 9", compared: false, notes: [], limitations: ["Dry service only"] } });
    expect(r.state === "stated" && r.rules.rows).toEqual(HOLES.rows);
    const long = at(18.1);
    expect(long.state === "stated" && [long.rules.rows.length, long.rules.notes]).toEqual([1, ["2 rows hold only up to a shorter span."]]);
    const unknown = at();
    expect(unknown.state === "stated" && unknown.rules.notes[0]).toContain("span isn't given");
  });
  it("gives none, stale or unsupported in words, never an empty table", () => {
    expect(at(16, 14)).toEqual({ state: "none", why: "TJ 11-7/8 is not made 14 in. deep." });
    expect(at(16, 9.25, adoptedValues("cat", CATALOG, "LVL 2.0E"))).toMatchObject({ state: "none", why: expect.stringContaining("no hole table") });
    expect(at(16, 9.25, adoptedValues("cat", CATALOG, "No. 2"))).toMatchObject({ state: "unsupported" });
    expect(at(16, 11.875, { family: "i_joist" })).toMatchObject({ state: "none", why: expect.stringContaining("stated by hand") });
    expect(at(16, 11.875, joist, { ...CATALOG, source: { ...CATALOG.source, revision: "Rev B" } })).toMatchObject({ state: "stale" });
  });
});

describe("the maker's hole rules, as the service check reads them", () => {
  const values = adoptedValues("cat", CATALOG, "TJ 11-7/8");
  const rules = (holes: Partial<HoleTable> = {}, spanFt = 18) => {
    const c: MemberCatalog = { ...CATALOG, records: { ...CATALOG.records, "TJ 11-7/8": { ...JOIST, holes: { ...HOLES, ...holes } } } };
    const r = holeRulesOf(only(c), adoptedValues("cat", c, "TJ 11-7/8") ?? values, { depthIn: 11.875, spanFt });
    if (r.state !== "stated") throw new Error(r.why);
    return r.rules;
  };
  const made = (holes: Partial<HoleTable> = {}, flange: number | undefined = 1.5) => { const r = holeRowsFromCatalog(rules(holes), ["TJ"], flange); if ("refused" in r) throw new Error(r.refused); return r; };
  it("keeps each limit, and names the row it can't measure", () => {
    const r = made();
    expect(r.rows).toHaveLength(2);
    // Twice the largest hole any row allows (12 in. long): 24 in., over the 12 in. stated.
    expect(r.rows[0]).toMatchObject({ members: ["TJ"], shape: "round", max_mm: 101.6, from_support_mm: 304.8, spacing_mm: 609.6, flange_mm: 38.1, source: "Test Wood Co. (made up) TJ: TEST-1, Table 9", revision: "Rev A" });
    // 1.5 in. of flange and 0.25 in. of web stay whole above and below.
    expect(r.rows[0]?.zone?.depth_from).toBeCloseTo(1.75 / 11.875, 9);
    expect(r.notes.join("\n")).toMatch(/"middle third".*left out/);
    expect(made({ minSpacing: { inches: 12 } }).rows[0]?.spacing_mm).toBeCloseTo(304.8, 6);
    expect(made({ measuredFrom: "support_center", measuredTo: "hole_center" }).notes.join("\n")).toMatch(/center of a support[\s\S]*center of a hole/);
  });
  it("refuses an I-joist with no flange depth, and a table with nothing to measure", () => {
    expect(holeRowsFromCatalog(rules(), ["TJ"])).toMatchObject({ refused: expect.stringContaining("flange depth") });
    expect(holeRowsFromCatalog(rules({ rows: HOLES.rows.slice(2) }), ["TJ"], 1.5)).toMatchObject({ refused: expect.stringContaining("middle third") });
  });
  it("judges a hole by them, and none in a joist that runs past a support", () => {
    const joist = { label: "TJ", product: "i_joist", maker: "Test", depthMm: 11.875 * 25.4, lengthMm: 216 * 25.4, bearingMm: [88.9, 88.9] as const };
    const hole = (at: number, d = 4) => ({ shape: "bore" as const, round: true, from: 11.875 / 2 - d / 2, to: 11.875 / 2 + d / 2, alongFrom: at, alongTo: at + d });
    const judge = (at: number, d?: number, o = {}) => judgeEngineered({ ...joist, ...o }, hole(at, d), [], made().rows, (mm) => `${mm / 25.4} in`);
    // Support face 3.5 in. in: 4 in. needs 12 in. more, 8 in. needs 48 in. more.
    expect(judge(15.6).status).toBe("ok");
    expect(judge(15.4).status).toBe("over");
    expect(judge(51.6, 8).status).toBe("ok");
    expect(judge(51.4, 8).status).toBe("over");
    expect(judge(100, 4, { pastSupport: true })).toMatchObject({ status: "insufficient", missing: expect.stringContaining("continuous or cantilevered") });
  });
});

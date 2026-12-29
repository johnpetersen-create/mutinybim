// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { catalogLayerMaterials, matchCatalogs, procurementPlanDigest, type CatalogPick, type ProductCatalog } from "../src";

const BOARD = "architecture.gypsum_partition", WOOL = "project.wool";
const LIST: ProductCatalog = {
  id: "sample-list", revision: "2026-A", source: "sample list supplied by the project",
  records: [{ id: "GB-16", name: "Board 16", fits: [BOARD] }, { id: "GB-16X", fits: [BOARD] }, { id: "WB-100", fits: [WOOL] }],
};
const pick = (over: Partial<CatalogPick> = {}): CatalogPick => ({ component: BOARD, catalog: "sample-list", record: "GB-16", revision: "2026-A", ...over });
const status = (components: readonly string[], picks: readonly CatalogPick[], catalogs = [LIST]) => matchCatalogs(components, catalogs, picks).matches.map((m) => [m.status, m.candidates.length]);

describe("matchCatalogs", () => {
  it("counts only solid area when the same product appears in framed and solid layers", () => {
    const base = { materialId: BOARD, material: "Board", areaM2: 15 };
    const solid = { ...base, space: "solid" as const };
    const frame = { ...base, space: "framed" as const };
    const gap = { ...base, materialId: "gap", space: "cavity" as const };
    for (const lines of [[frame, solid, gap, solid], [solid, solid, frame, gap]]) {
      expect([...catalogLayerMaterials(lines)]).toEqual([[BOARD, { name: "Board", areaM2: 30 }]]);
    }
  });

  it("keeps the picked record's number, revision and source", () => {
    const report = matchCatalogs([BOARD], [LIST], [pick()]);
    expect(report).toMatchObject({ complete: true, unusedPicks: [], matches: [{ status: "chosen", record: { name: "Board 16", from: LIST.source, citation: { id: "sample-list", revision: "2026-A", sourceLine: "GB-16" } } }] });
  });

  it("never picks for a person, not even a lone candidate", () => {
    expect(status([BOARD, WOOL, "project.paint"], [])).toEqual([["to_choose", 2], ["to_choose", 1], ["missing", 0]]);
    expect(matchCatalogs([WOOL], [LIST], []).complete).toBe(false);
  });

  it("says what is wrong with a pick", () => {
    expect(status([BOARD], [pick({ revision: "2025-B" })])).toEqual([["revision_changed", 2]]);
    expect(status([BOARD], [pick({ record: "WB-100" })])).toEqual([["doesnt_fit", 2]]);
    expect(status([BOARD], [pick({ record: "gone" })])).toEqual([["not_found", 2]]);
    expect(status([BOARD], [pick({ catalog: "other" })])).toEqual([["not_found", 2]]);
    expect(matchCatalogs([WOOL], [LIST], [pick()]).unusedPicks).toEqual([pick()]);
  });

  it("changes the citation when the catalog's contents change under the same revision", () => {
    const digest = (c: ProductCatalog) => matchCatalogs([BOARD], [c], [pick()]).matches[0]?.record?.citation.digest;
    expect(digest({ ...LIST, records: LIST.records.map((r) => (r.id === "GB-16" ? { ...r, name: "Board 15" } : r)) })).not.toBe(digest(LIST));
  });

  it("gives a citation a procurement plan takes", () => {
    const source = matchCatalogs([BOARD], [LIST], [pick()]).matches[0]?.record?.citation;
    if (!source) throw new Error("not matched");
    expect(source.digest).toMatch(/^sha384:[a-f0-9]{96}$/);
    const plan = { format: "mutiny-procurement-plan/v1" as const, id: "p", revision: "1", priorReceiptId: null, budgetDigest: source.digest, estimateDigest: source.digest, schedule: { id: "s", revision: "1", digest: source.digest },
      entries: [{ itemKey: "k", name: "n", category: "c", budgetLine: "b", estimateLine: "e", source, exclusionReason: "r", plannedEvent: { eventId: "e", sourceLine: "s", description: "d", date: { timing: "not_scheduled" as const } } }] };
    expect(procurementPlanDigest(plan)).toBeTruthy();
  });

  it("keeps the catalog citation independent of the picks a sheet stores alongside it", () => {
    const sheet = { ...LIST, picks: [pick()] };
    const source = (book: ProductCatalog) => matchCatalogs([BOARD], [book], [pick()]).matches[0]?.record?.citation;
    expect(source(sheet)).toEqual(source(LIST));
  });

  it("cannot mark a blank line number chosen or cite an empty component", () => {
    expect(() => matchCatalogs([BOARD], [{ ...LIST, records: [{ id: " ", fits: [BOARD] }] }], [pick({ record: " " })])).toThrow(/blank/);
    expect(() => matchCatalogs([BOARD], [{ ...LIST, records: [{ id: "B", fits: [" "] }] }], [])).toThrow(/blank/);
    expect(() => matchCatalogs([BOARD], [LIST], [pick({ revision: "" })])).toThrow(/blank/);
  });

  it.each([" GB-16", "GB-16 ", "GB\t16", "GB\u007f16", "x".repeat(241)])("refuses an unusable procurement label %j without rewriting the catalog", (bad) => {
    const invalid = { ...LIST, records: [{ id: bad, fits: [BOARD] }] };
    expect(() => matchCatalogs([BOARD], [invalid], [pick({ record: bad })])).toThrow(/record/i);
    expect(invalid.records[0]?.id).toBe(bad);
    expect(() => matchCatalogs([BOARD], [{ ...LIST, id: bad }], [pick({ catalog: bad })])).toThrow(/catalog/i);
    expect(() => matchCatalogs([BOARD], [{ ...LIST, revision: bad }], [pick({ revision: bad })])).toThrow(/revision/i);
  });

  it("refuses an id, revision or record a procurement plan could not cite, and says which was given", () => {
    const run = (catalog: ProductCatalog, record = "GB-16") => () => matchCatalogs([BOARD], [catalog], [pick({ record, revision: catalog.revision })]);
    expect(run({ ...LIST, records: [{ id: "GB-16 ", fits: [BOARD] }] }, "GB-16 ")).toThrow('sample-list: the record id "GB-16 " can\'t be cited');
    expect(run({ ...LIST, records: [{ id: "GB\n16", fits: [BOARD] }] })).toThrow(/record id "GB\\n16"/);
    expect(run({ ...LIST, records: [{ id: "G".repeat(241), fits: [BOARD] }] })).toThrow(/can't be cited/);
    expect(run({ ...LIST, id: " sample-list" })).toThrow('The catalog id " sample-list" can\'t be cited');
    expect(run({ ...LIST, revision: "2026-A\t" })).toThrow(/the revision "2026-A\\t" can't be cited/);
    expect(run({ ...LIST, records: [{ id: "G".repeat(240), fits: [BOARD] }] }, "G".repeat(240))()).toMatchObject({ complete: true });
  });

  it("refuses unclear input", () => {
    expect(() => matchCatalogs([], [LIST, LIST], [])).toThrow("sample-list is given as a catalog twice.");
    expect(() => matchCatalogs([], [], [pick(), pick()])).toThrow(`${BOARD} is picked for twice.`);
    expect(() => matchCatalogs([], [{ ...LIST, revision: " " }], [])).toThrow("sample-list: the revision is blank.");
    expect(() => matchCatalogs([], [{ ...LIST, records: [...LIST.records, { id: "GB-16", fits: [] }] }], [])).toThrow("GB-16 is in sample-list twice.");
  });
});

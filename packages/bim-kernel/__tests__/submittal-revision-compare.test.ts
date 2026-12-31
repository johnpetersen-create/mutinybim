/**
 * @jest-environment node
 *
 * #2346 second slice: two revisions of one supplier submittal, line by line,
 * read against one selection and one catalog, with document dates at the
 * review date. It reads only.
 */
import { commandSchema, compareSubmittalRevisions, componentCatalogDigest, executeCommand, withUpgradePolicy, type Actor, type BimElement, type Command, type ComponentCatalog, type ModelState, type SubmittalRevisionCompareInput } from "../src";
import { floor } from "./g7-fixtures";

const GC: Actor = { id: "user-gc", name: "Contractor PM", kind: "human" };

function run(m: ModelState, command: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command as Command), { actorId: GC.id, actor: GC, at: "2026-12-29T12:00:00.000Z" }));
  if (!r.ok) throw new Error(`${String(command.type)}: ${r.error.message}`);
  return r.model;
}

/** W-12 and W-13 are of type AH-1, W-14 of type PU-1. SUB-1 rev 0 is offered for W-12 and W-13; SUB-2 is rev 1 and supersedes it. SUB-9 is unrelated. */
function model(): ModelState {
  const m = floor("revision-compare");
  const elements: Record<string, BimElement> = { ...m.elements };
  const type = (id: string, name: string) => ({ id, kind: "element_type", version: 1, authoredRev: {}, name }) as unknown as BimElement;
  elements["AH-1"] = type("AH-1", "Air handler");
  elements["PU-1"] = type("PU-1", "Pump");
  for (const [wall, typeId] of [["W-12", "AH-1"], ["W-13", "AH-1"], ["W-14", "PU-1"]] as const) {
    const el = elements[wall];
    if (!el) throw new Error(`fixture ${wall} missing`);
    elements[wall] = { ...el, typeId } as unknown as BimElement;
  }
  let out = run({ ...m, elements }, {
    type: "add_submittal", submittalId: "SUB-1", title: "SUB-1 Air handlers", revision: "0",
    offeredFor: { elementIds: ["W-12", "W-13"] }, items: [{ id: "ahu", label: "Air handlers" }],
  });
  out = run(out, {
    type: "add_submittal", submittalId: "SUB-2", title: "SUB-1 Air handlers", revision: "1",
    offeredFor: { elementIds: ["W-12", "W-13"] }, items: [{ id: "ahu", label: "Air handlers" }],
  });
  out = run(out, { type: "link_records", recordId: "SUB-2", link: { target: { kind: "submittal", id: "SUB-1" }, relation: "supersedes" } });
  out = run(out, {
    type: "add_submittal", submittalId: "SUB-9", title: "SUB-9 Pumps", revision: "0",
    offeredFor: { elementIds: ["W-14"] }, items: [{ id: "p", label: "Pump" }],
  });
  return out;
}

const source = { id: "sheet", revision: "01", digest: "sha384:" + "1".repeat(96) };
const design = { mode: "heating", ambient: { value: -7, unit: "degC" }, inletTemperature: null, pressure: null } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "cat", revision: "01", variants: [
  { id: "std", componentId: "c", modelVariant: "standard", family: "air_treatment", ratings: [
    { id: "std-h", source: { ...source, sourceLine: "T2" }, metric: "heating_output", basis: "test", conditions: design, range: { unit: "kW", minimum: 24, typical: 25, maximum: 26 } },
  ] },
  { id: "compact", componentId: "c", modelVariant: "compact", family: "air_treatment", ratings: [
    { id: "cmp-h", source: { ...source, sourceLine: "T3" }, metric: "heating_output", basis: "test", conditions: { ...design, ambient: { value: 2, unit: "degC" } },
      range: { unit: "kW", minimum: 21, typical: 22, maximum: 23 }, testedExtent: { ambient: { lower: { value: -2, unit: "degC" }, upper: { value: 7, unit: "degC" } } } },
  ] },
] };
const pinned = { catalog, digest: componentCatalogDigest(catalog) };
const need = { metric: "heating_output", atLeast: { value: 22, unit: "kW" } } as const;

const compare = (m: ModelState, input: Omit<SubmittalRevisionCompareInput, "catalog" | "condition" | "reviewDate"> & { reviewDate?: string }) =>
  compareSubmittalRevisions(m.elements, { reviewDate: "2027-02-01", catalog: pinned, condition: design, ...input });

describe("submittal revision comparison (#2346)", () => {
  const m = model();
  const rev0 = {
    submittalId: "SUB-1",
    lines: [
      { id: "1", partIds: ["W-12"], typeId: "AH-1", variantId: "std", quantity: 1, need },
      { id: "2", partIds: ["W-13"], typeId: "AH-1", variantId: "std", quantity: 1, need },
      { id: "3", typeId: "PU-1", quantity: 1 },
    ],
  };

  it("lists added, removed and changed lines and what each change means against the selection and the rating", () => {
    const r = compare(m, {
      previous: rev0,
      current: { submittalId: "SUB-2", lines: [
        { id: "1", partIds: ["W-12"], typeId: "AH-1", variantId: "std", quantity: 1, need: { metric: "heating_output", atLeast: { value: 22_000, unit: "W" } } },
        { id: "2", partIds: ["W-13"], typeId: "AH-1", variantId: "compact", quantity: 1, need },
        { id: "4", partIds: ["W-14"], typeId: "PU-1", quantity: 1 },
      ] },
    });
    expect(r.link).toBe("supersedes");
    expect(r.previous).toEqual({ submittalId: "SUB-1", revision: "0" });
    expect(r.current).toEqual({ submittalId: "SUB-2", revision: "1" });
    expect(r.lines.map((l) => [l.id, l.change, l.effect])).toEqual([
      // The need is the same in another unit, so line 1 is unchanged.
      ["1", "unchanged", "neutral"],
      ["2", "changed", "worsens"],
      ["4", "added", "worsens"],
      ["3", "removed", "improves"],
    ]);
    const two = r.lines[1];
    expect(two?.fields).toEqual([{ field: "variantId", previous: "std", current: "compact" }]);
    expect(two?.previous).toMatchObject({ selection: "matches_selection", rating: "meets" });
    expect(two?.current).toMatchObject({ selection: "matches_selection", rating: "outside_tested_range" });
    expect(two?.meaning).toEqual(["Rating met its need before, now is outside its tested range", "Variant std → compact"]);
    expect(r.lines[2]?.meaning).toEqual(["Added: it is not in the selection and is not checked"]);
    expect(r.totals).toMatchObject({ added: 1, removed: 1, changed: 1, unchanged: 1, improves: 1, worsens: 2, nowBilled: 0, noLongerBilled: 0 });
  });

  it("reads both revisions against the current record's selection and says which selected parts are now billed or no longer billed", () => {
    const r = compare(m, {
      previous: { submittalId: "SUB-1", lines: [{ id: "1", partIds: ["W-12"], typeId: "AH-1", variantId: "std", quantity: 1, need }] },
      current: { submittalId: "SUB-2", lines: [{ id: "2", partIds: ["W-13"], typeId: "AH-1", variantId: "std", quantity: 1, need }] },
    });
    expect(r.selection).toMatchObject({ partIds: ["W-12", "W-13"], from: "submittal" });
    expect(r.nowBilled.map((s) => s.ref)).toEqual([{ partId: "W-13" }]);
    expect(r.noLongerBilled.map((s) => s.ref)).toEqual([{ partId: "W-12" }]);
    expect(r.reviews.previous.selection.from).toBe("script");
  });

  it("compares two bills of the same record when each side gives its revision label, and reads document dates at the review date", () => {
    const r = compare(m, {
      previous: { ...rev0, revision: "0", documents: [
        { id: "datasheet", label: "Datasheet", validUntil: "2026-12-31" },
        { id: "test-report", validFrom: "2026-01-01", validUntil: "2027-12-31" },
      ] },
      current: { ...rev0, revision: "0A", cover: { lines: [{ lineId: "2", variantId: "compact" }] }, documents: [
        { id: "datasheet", label: "Datasheet", validUntil: "2027-06-30" },
        { id: "certificate", validFrom: "2027-03-01" },
        { id: "letter" },
      ] },
    });
    expect(r.link).toBe("same_record");
    expect(r.current.revision).toBe("0A");
    expect(r.totals).toMatchObject({ added: 0, removed: 0, changed: 0, unchanged: 3 });
    expect(r.coverDisagrees).toEqual({ previous: 0, current: 1 });
    expect(r.documents.map((d) => [d.id, d.change, d.validityTransition, d.previous?.atReviewDate ?? null, d.current?.atReviewDate ?? null])).toEqual([
      ["datasheet", "changed", "renewed", "expired", "valid"],
      ["certificate", "added", "added", null, "not_yet_valid"],
      ["letter", "added", "added", null, "no_dates"],
      ["test-report", "removed", "removed", "valid", null],
    ]);
    expect(r.totals.documentsNotValid).toBe(1);
    expect(r.pageDigests).toBeUndefined();
  });

  it("flags every document validity transition at the review date, including when a previously valid document expires", () => {
    const r = compare(m, {
      reviewDate: "2027-02-01",
      previous: {
        ...rev0,
        revision: "0",
        documents: [
          { id: "expired-now", validFrom: "2026-01-01", validUntil: "2027-06-30" },
          { id: "deferred-now", validFrom: "2026-01-01", validUntil: "2027-06-30" },
          { id: "renewed-now", validFrom: "2026-01-01", validUntil: "2026-12-31" },
          { id: "dated-now" },
          { id: "cleared-now", validUntil: "2027-12-31" },
          { id: "still-valid", validFrom: "2027-02-01", validUntil: "2027-02-01" },
        ],
      },
      current: {
        ...rev0,
        revision: "1",
        documents: [
          { id: "expired-now", validFrom: "2026-01-01", validUntil: "2027-01-31" },
          { id: "deferred-now", validFrom: "2027-02-02", validUntil: "2027-12-31" },
          { id: "renewed-now", validFrom: "2026-01-01", validUntil: "2027-12-31" },
          { id: "dated-now", validUntil: "2027-12-31" },
          { id: "cleared-now" },
          { id: "still-valid", validFrom: "2027-02-01", validUntil: "2027-02-01" },
        ],
      },
    });
    expect(r.documents.map((d) => [d.id, d.validityTransition, d.previous?.atReviewDate, d.current?.atReviewDate])).toEqual([
      ["expired-now", "expired", "valid", "expired"],
      ["deferred-now", "became_not_yet_valid", "valid", "not_yet_valid"],
      ["renewed-now", "renewed", "expired", "valid"],
      ["dated-now", "dates_added", "no_dates", "valid"],
      ["cleared-now", "dates_cleared", "valid", "no_dates"],
      ["still-valid", "unchanged", "valid", "valid"],
    ]);
    expect(r.totals.documentsNotValid).toBe(2);
  });

  it("pins optional page digests, compares page slots across revisions and groups byte-identical pages", () => {
    const dCover0 = "sha384:" + "1".repeat(96);
    const dCover1 = "sha384:" + "2".repeat(96);
    const dSheet1 = "sha384:" + "3".repeat(96);
    const dMoved = "sha512:" + "4".repeat(128);
    const dRemoved = "sha384:" + "5".repeat(96);
    const dDupOnlyCur = "sha256:" + "6".repeat(64);
    const r = compare(m, {
      previous: {
        ...rev0,
        pages: [
          { documentId: "cover", page: 1, role: "cover", label: "Cover Rev 0", digest: dCover0 },
          { documentId: "datasheet", page: 1, role: "datasheet", label: "Performance table", digest: dSheet1 },
          { documentId: "datasheet", page: 2, role: "datasheet", label: "Wiring diagram", digest: dMoved },
          { documentId: "pump-cut", page: 1, role: "datasheet", label: "Pump page", digest: dRemoved },
        ],
      },
      current: {
        submittalId: "SUB-2",
        lines: rev0.lines,
        pages: [
          { documentId: "cover", page: 1, role: "cover", label: "Cover Rev 1", digest: dCover1 },
          { documentId: "datasheet", page: 1, role: "datasheet", label: "Performance table", digest: dSheet1 },
          { documentId: "datasheet", page: 3, role: "datasheet", label: "Wiring diagram moved", digest: dMoved },
          { documentId: "appendix", page: 1, role: "datasheet", label: "Copied performance table", digest: dSheet1 },
          { documentId: "cert", page: 1, role: "certificate", digest: dDupOnlyCur },
          { documentId: "cert", page: 2, role: "certificate", digest: dDupOnlyCur },
        ],
      },
    });
    expect(r.pageDigests).toBeDefined();
    expect(r.pageDigests?.totals).toEqual({
      previousPages: 4,
      currentPages: 6,
      added: 4,
      removed: 2,
      changed: 1,
      unchanged: 1,
      reusedFromPrevious: 3,
      uniqueDigestsPrevious: 4,
      uniqueDigestsCurrent: 4,
      duplicatePagesWithinPrevious: 0,
      duplicatePagesWithinCurrent: 2,
      identicalGroups: 3,
    });
    expect(r.pageDigests?.pages.map((p) => [p.documentId, p.page, p.change, p.reusedFromPrevious])).toEqual([
      ["cover", 1, "changed", false],
      ["datasheet", 1, "unchanged", true],
      ["datasheet", 3, "added", true],
      ["appendix", 1, "added", true],
      ["cert", 1, "added", false],
      ["cert", 2, "added", false],
      ["datasheet", 2, "removed", false],
      ["pump-cut", 1, "removed", false],
    ]);
    expect(r.pageDigests?.identicalGroups).toEqual([
      {
        digest: dSheet1,
        count: 3,
        spansRevisions: true,
        duplicatedWithinRevision: true,
        pages: [
          { side: "previous", documentId: "datasheet", page: 1, label: "Performance table", role: "datasheet" },
          { side: "current", documentId: "datasheet", page: 1, label: "Performance table", role: "datasheet" },
          { side: "current", documentId: "appendix", page: 1, label: "Copied performance table", role: "datasheet" },
        ],
      },
      {
        digest: dMoved,
        count: 2,
        spansRevisions: true,
        duplicatedWithinRevision: false,
        pages: [
          { side: "previous", documentId: "datasheet", page: 2, label: "Wiring diagram", role: "datasheet" },
          { side: "current", documentId: "datasheet", page: 3, label: "Wiring diagram moved", role: "datasheet" },
        ],
      },
      {
        digest: dDupOnlyCur,
        count: 2,
        spansRevisions: false,
        duplicatedWithinRevision: true,
        pages: [
          { side: "current", documentId: "cert", page: 1, label: null, role: "certificate" },
          { side: "current", documentId: "cert", page: 2, label: null, role: "certificate" },
        ],
      },
    ]);
    expect(r.reviews.current.pageDigests?.totals).toEqual({ pages: 6, uniqueDigests: 4, duplicatePages: 2, identicalGroups: 2 });
    expect(r.limits.some((l) => l.includes("sha384 or sha512"))).toBe(true);
  });

  it("handles one-sided pages, empty pages and delimiter-safe documentId slots without collisions", () => {
    const d1 = "sha384:" + "a".repeat(96);
    const d2 = "sha384:" + "b".repeat(96);
    const oneSided = compare(m, {
      previous: rev0,
      current: {
        submittalId: "SUB-2",
        lines: rev0.lines,
        pages: [
          { page: 1, digest: d1 },
          { documentId: "0:1", page: 1, digest: d2 },
          { documentId: "a:1", page: 2, digest: d1 },
          { documentId: "a", page: 12, digest: d2 },
        ],
      },
    });
    expect(oneSided.pageDigests?.totals).toMatchObject({ previousPages: 0, currentPages: 4, added: 4, removed: 0, identicalGroups: 2 });
    const empty = compare(m, { previous: { ...rev0, pages: [] }, current: { submittalId: "SUB-2", lines: rev0.lines, pages: [] } });
    expect(empty.pageDigests?.totals).toMatchObject({ previousPages: 0, currentPages: 0, identicalGroups: 0 });
  });

  it("refuses weak or malformed page digests, duplicate page slots, bad page numbers and unknown roles", () => {
    const good = "sha384:" + "f".repeat(96);
    const withPages = (pages: unknown) => () => compare(m, {
      previous: rev0,
      current: { submittalId: "SUB-2", lines: rev0.lines, pages: pages as SubmittalRevisionCompareInput["current"]["pages"] },
    });
    expect(withPages([{ page: 1, digest: "md5:" + "a".repeat(32) }])).toThrow(/sha384, sha512 or sha256/);
    expect(withPages([{ page: 1, digest: "sha1:" + "a".repeat(40) }])).toThrow(/sha384, sha512 or sha256/);
    expect(withPages([{ page: 1, digest: "a".repeat(96) }])).toThrow(/sha384, sha512 or sha256/);
    expect(withPages([{ page: 1, digest: "sha384:" + "A".repeat(96) }])).toThrow(/sha384, sha512 or sha256/);
    expect(withPages([{ page: 1, digest: "sha384:abcd" }])).toThrow(/sha384, sha512 or sha256/);
    expect(withPages([{ documentId: "doc", page: 1, digest: good }, { documentId: "doc", page: 1, digest: good }])).toThrow(/Two pages.*doc page 1/);
    expect(withPages([{ page: 0, digest: good }])).toThrow(/positive whole page number/);
    expect(withPages([{ page: 1.5, digest: good }])).toThrow(/positive whole page number/);
    expect(withPages([{ page: 1, documentId: " doc ", digest: good }])).toThrow(/without surrounding whitespace/);
    expect(withPages([{ page: 1, label: "  ", digest: good }])).toThrow(/label must be non-empty/);
    expect(withPages([{ page: 1, role: "invoice", digest: good }])).toThrow(/role must be one of/);
  });

  it("refuses records that are not revisions of each other, one revision read twice, and a date that is not a date", () => {
    expect(() => compare(m, { previous: rev0, current: { ...rev0, submittalId: "SUB-9" } })).toThrow(/SUB-9 does not supersede SUB-1/);
    // A supersedes link points one way only.
    expect(() => compare(m, { previous: { ...rev0, submittalId: "SUB-2" }, current: rev0 })).toThrow(/SUB-1 does not supersede SUB-2/);
    expect(() => compare(m, { previous: rev0, current: rev0 })).toThrow(/give each side's revision label/);
    expect(() => compare(m, { previous: rev0, current: { ...rev0, submittalId: "SUB-2" }, reviewDate: "2027-02-30" })).toThrow(/not a real date/);
    expect(() => compare(m, { previous: rev0, current: { ...rev0, submittalId: "SUB-2", documents: [{ id: "d", validFrom: "2027-02-01", validUntil: "2027-01-01" }] } })).toThrow(/valid until before/);
  });

  it("follows a chain of supersedes links and changes nothing in the model", () => {
    const later = run(run(m, {
      type: "add_submittal", submittalId: "SUB-3", title: "SUB-1 Air handlers", revision: "2",
      offeredFor: { elementIds: ["W-12", "W-13"] }, items: [{ id: "ahu", label: "Air handlers" }],
    }), { type: "link_records", recordId: "SUB-3", link: { target: { kind: "submittal", id: "SUB-2" }, relation: "supersedes" } });
    const before = later.elements;
    const r = compare(later, { previous: rev0, current: { ...rev0, submittalId: "SUB-3" } });
    expect(r.link).toBe("supersedes");
    expect(r.current.revision).toBe("2");
    expect(later.elements).toBe(before);
  });

  it("compares the review's set of parts without mistaking display text for an id", () => {
    const r = compare(m, {
      previous: { submittalId: "SUB-1", lines: [
        { id: "1", partIds: ["W-12", "W-13"] },
        { id: "2", partIds: ["W-12", "W-13"] },
        { id: "3", partIds: ["W-12"] },
      ] },
      current: { submittalId: "SUB-2", lines: [
        { id: "1", partIds: ["W-13", "W-12", "W-13"] },
        { id: "2", partIds: ["W-12, W-13"] },
        { id: "3", partIds: ["W-12"], typeId: "none", variantId: "not stated" },
      ] },
    });
    expect(r.lines.map((l) => [l.id, l.change, l.effect])).toEqual([
      ["1", "unchanged", "neutral"],
      ["2", "changed", "worsens"],
      ["3", "changed", "worsens"],
    ]);
    expect(r.lines[2]?.fields.map((f) => f.field)).toEqual(["typeId", "variantId"]);
    for (const f of r.lines.flatMap((l) => l.fields)) expect(f.previous).not.toBe(f.current);
  });

  it("follows an indirect supersedes link but rejects conflicting revision order", () => {
    const chain = run(m, { type: "link_records", recordId: "SUB-9", link: { target: { kind: "submittal", id: "SUB-2" }, relation: "supersedes" } });
    const input = { previous: rev0, current: { ...rev0, submittalId: "SUB-9" } };
    expect(compare(chain, input).link).toBe("supersedes");
    const cycle = run(chain, { type: "link_records", recordId: "SUB-1", link: { target: { kind: "submittal", id: "SUB-9" }, relation: "supersedes" } });
    expect(() => compare(cycle, input)).toThrow(/cycle/i);
  });
});

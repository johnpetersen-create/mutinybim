/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  censusSpecReferences,
  normalizeSpecSectionCode,
  type SpecSourceMeta,
  type SpecTableOfContents,
  type SpecSheetTableSpec,
} from "../src";
import { specSheetTableInputSchema } from "../src/blocks/table-spec";

const DIGEST_V2 = `sha512:${"a".repeat(128)}`;
const DIGEST_V1 = `sha512:${"b".repeat(128)}`;
const SPEC_DIGEST = `sha384:${"c".repeat(96)}`;

/** Synthetic specification reusing the existing `spec_sheet` table contract (#835.3). */
function syntheticSpec(): SpecSheetTableSpec {
  return {
    kind: "spec_sheet",
    title: "Synthetic Handoff Specification Extract",
    columns: 2,
    widthMm: 420,
    sections: [
      {
        code: "08 71 00",
        heading: "Door Hardware",
        paragraphs: [
          "Coordinate keying and closers with Section 087100 and preserve finish tags.",
          "Submit paint sample schedule per 09 91 00 prior to room turnover.",
        ],
      },
      {
        code: "087100",
        heading: "Door Hardware Coordination",
        paragraphs: [
          "Cross-check 08-71-00 and 08\u00a071\u00a000. Do not confuse with color #087100, ref 1087100, or date 2026-12-23.",
        ],
      },
    ],
  };
}

const specSource: SpecSourceMeta = {
  id: "synth-spec-extract",
  revision: "R2",
  digest: SPEC_DIGEST,
};

function completeToc(overrides: Partial<SpecTableOfContents> = {}): SpecTableOfContents {
  return {
    id: "synth-toc",
    revision: "R2",
    digest: DIGEST_V2,
    coverage: "complete",
    coverageNote: "Complete synthetic table of contents manifest.",
    entries: [
      { code: "08 71 00", title: "Door Hardware", anchor: "toc:p1:r1" },
      { code: "01 10 00", title: "Summary", anchor: "toc:p1:r0" },
    ],
    ...overrides,
  };
}

describe("specification reference census (#2404)", () => {
  it("normalizes section codes without collapsing distinct subsections or leading zeros", () => {
    expect(normalizeSpecSectionCode("08 71 00")).toBe("087100");
    expect(normalizeSpecSectionCode("087100")).toBe("087100");
    expect(normalizeSpecSectionCode("08-71-00")).toBe("087100");
    expect(normalizeSpecSectionCode("08\u00a071\u201300")).toBe("087100");
    expect(normalizeSpecSectionCode("08 71 00.13")).toBe("087100.13");
    expect(normalizeSpecSectionCode("087100.13")).toBe("087100.13");
    expect(normalizeSpecSectionCode("08 71 00.13")).not.toBe(normalizeSpecSectionCode("08 71 00"));
    expect(normalizeSpecSectionCode("08 71 00")).not.toBe("87100");
    expect(normalizeSpecSectionCode(" part  1 ")).toBe("PART1");
  });

  it("matches a complete fresh TOC, flags absent sections missing, and preserves duplicate variants and anchors", () => {
    const spec = syntheticSpec();
    expect(specSheetTableInputSchema.safeParse(spec).success).toBe(true);

    const report = censusSpecReferences(spec, completeToc(), specSource);
    expect(report).toMatchObject({
      status: "missing_sections",
      spec: {
        title: "Synthetic Handoff Specification Extract",
        source: specSource,
        sectionCount: 2,
      },
      reference: {
        id: "synth-toc",
        revision: "R2",
        digest: DIGEST_V2,
        declaredCoverage: "complete",
        effectiveCoverage: "complete",
        staleReason: null,
        entryCount: 2,
      },
      summary: {
        uniqueCitedCount: 2,
        totalCitationOccurrences: 6,
        foundCount: 1,
        missingCount: 1,
        notAssessedCount: 0,
        duplicateVariantCount: 1,
        duplicateTocCount: 0,
      },
    });

    const hardware = report.rows.find((r) => r.normalizedCode === "087100");
    expect(hardware).toMatchObject({
      normalizedCode: "087100",
      status: "found",
      rawCodes: ["08 71 00", "087100", "08-71-00", "08\u00a071\u00a000"],
      duplicateVariants: true,
      duplicateTocEntries: false,
      matchedTocEntries: [{ raw: "08 71 00", normalizedCode: "087100", title: "Door Hardware", anchor: "toc:p1:r1" }],
    });
    expect(hardware?.citations.map((c) => [c.raw, c.anchor, c.source])).toEqual([
      ["08 71 00", "section:0:code", "section_code"],
      ["087100", "section:0:paragraph:0@43", "paragraph"],
      ["087100", "section:1:code", "section_code"],
      ["08-71-00", "section:1:paragraph:0@12", "paragraph"],
      ["08\u00a071\u00a000", "section:1:paragraph:0@25", "paragraph"],
    ]);

    const paint = report.rows.find((r) => r.normalizedCode === "099100");
    expect(paint).toMatchObject({
      normalizedCode: "099100",
      status: "missing",
      rawCodes: ["09 91 00"],
      duplicateVariants: false,
      matchedTocEntries: [],
    });
    expect(paint?.citations.map((c) => [c.raw, c.anchor])).toEqual([["09 91 00", "section:0:paragraph:1@33"]]);
    expect(paint?.reason).toContain("R2");
  });

  it("reports absence as not_assessed (never missing) when TOC coverage is partial", () => {
    const partial = completeToc({
      coverage: "partial",
      coverageNote: "Division 09 pages were omitted from the export.",
    });
    const report = censusSpecReferences(syntheticSpec(), partial, specSource);
    expect(report.status).toBe("not_assessed");
    expect(report.reference.effectiveCoverage).toBe("partial");
    expect(report.summary).toMatchObject({
      foundCount: 1,
      missingCount: 0,
      notAssessedCount: 1,
    });
    expect(report.rows.find((r) => r.normalizedCode === "087100")?.status).toBe("found");
    expect(report.rows.find((r) => r.normalizedCode === "099100")).toMatchObject({
      status: "not_assessed",
      reason: expect.stringMatching(/partial/i),
    });
    expect(report.reasons.join(" ")).toMatch(/Division 09 pages/i);
  });

  it.each([
    {
      label: "explicit stale coverage",
      override: { coverage: "stale" as const, coverageNote: "Superseded by addendum 2." },
      reasonMatch: /stale/i,
    },
    {
      label: "complete claim with mismatched expectedRevision",
      override: { coverage: "complete" as const, revision: "R1", expectedRevision: "R2" },
      reasonMatch: /R1.*R2/,
    },
    {
      label: "complete claim with mismatched expectedDigest",
      override: { coverage: "complete" as const, digest: DIGEST_V1, expectedDigest: DIGEST_V2 },
      reasonMatch: /digest/i,
    },
    {
      label: "complete claim with missing digest when expectedDigest is required",
      override: { coverage: "complete" as const, digest: undefined, expectedDigest: DIGEST_V2 },
      reasonMatch: /digest/i,
    },
  ])("downgrades absence to not_assessed for $label", ({ override, reasonMatch }) => {
    const report = censusSpecReferences(syntheticSpec(), completeToc(override), specSource);
    expect(report.status).toBe("not_assessed");
    expect(report.reference.effectiveCoverage).toBe("stale");
    expect(report.reference.staleReason).toMatch(reasonMatch);
    expect(report.summary).toMatchObject({ foundCount: 1, missingCount: 0, notAssessedCount: 1 });
    expect(report.rows.find((r) => r.normalizedCode === "099100")).toMatchObject({
      status: "not_assessed",
      reason: expect.stringMatching(/stale/i),
    });
    expect(report.rows.find((r) => r.normalizedCode === "087100")).toMatchObject({
      status: "found",
      reason: expect.stringMatching(/stale/i),
    });
  });

  it("preserves duplicate normalized entries in the TOC with their original anchors", () => {
    const toc = completeToc({
      entries: [
        { code: "08 71 00", title: "Door Hardware", anchor: "toc:p1:r1" },
        { code: "087100", title: "Door Hardware (Index)", anchor: "toc:p4:r9" },
      ],
    });
    const report = censusSpecReferences(syntheticSpec(), toc, specSource);
    const hardware = report.rows.find((r) => r.normalizedCode === "087100");
    expect(hardware?.duplicateTocEntries).toBe(true);
    expect(hardware?.matchedTocEntries).toEqual([
      { raw: "08 71 00", normalizedCode: "087100", title: "Door Hardware", anchor: "toc:p1:r1" },
      { raw: "087100", normalizedCode: "087100", title: "Door Hardware (Index)", anchor: "toc:p4:r9" },
    ]);
    expect(report.summary.duplicateTocCount).toBe(1);
  });

  it("keeps distinct subsections separate and ignores trailing sentence punctuation and non-codes", () => {
    const spec: SpecSheetTableSpec = {
      kind: "spec_sheet",
      title: "Subsection and Negative Controls",
      columns: 2,
      sections: [
        {
          code: "08 71 00.13",
          heading: "Hardware for Aluminum Doors (08 71 00)",
          paragraphs: [
            "Match 087100.13 and base 08 71 00. Ignore #087100, $100000, 1087100, 087100A, 555-123-4567, 12:30:00, and 12/23/26.",
            "Also note repeated 08 71 00 and 08 71 00 in one paragraph.",
          ],
        },
        {
          code: "PART 1",
          heading: "General",
          paragraphs: ["No section codes here."],
        },
      ],
    };
    const toc = completeToc({
      entries: [
        { code: "087100.13", title: "Aluminum Door Hardware" },
        { code: "08 71 00", title: "Door Hardware" },
        { code: "PART 1", title: "Part 1 General" },
      ],
    });
    const report = censusSpecReferences(spec, toc);
    expect(report.status).toBe("complete");
    expect(report.rows.map((r) => [r.normalizedCode, r.citations.length, r.status])).toEqual([
      ["087100", 4, "found"],
      ["087100.13", 2, "found"],
      ["PART1", 1, "found"],
    ]);
    expect(report.rows.find((r) => r.normalizedCode === "087100.13")?.matchedTocEntries[0]?.anchor).toBe("toc:0");
    // Duplicate identical citations in one paragraph keep separate offsets.
    const dupAnchors = report.rows.find((r) => r.normalizedCode === "087100")?.citations
      .filter((c) => c.anchor.startsWith("section:0:paragraph:1@"))
      .map((c) => c.anchor);
    expect(dupAnchors).toHaveLength(2);
    expect(new Set(dupAnchors).size).toBe(2);
  });

  it("handles an empty TOC safely under partial and complete coverage", () => {
    const partialEmpty = censusSpecReferences(syntheticSpec(), completeToc({ coverage: "partial", entries: [] }));
    expect(partialEmpty.status).toBe("not_assessed");
    expect(partialEmpty.summary).toMatchObject({ foundCount: 0, missingCount: 0, notAssessedCount: 2 });

    const completeEmpty = censusSpecReferences(syntheticSpec(), completeToc({ coverage: "complete", entries: [] }));
    expect(completeEmpty.status).toBe("missing_sections");
    expect(completeEmpty.summary).toMatchObject({ foundCount: 0, missingCount: 2, notAssessedCount: 0 });
  });

  it("handles JavaScript Object.prototype property names safely as section codes", () => {
    const spec: SpecSheetTableSpec = {
      kind: "spec_sheet",
      title: "Prototype Key Control",
      columns: 2,
      sections: [{ code: "constructor", heading: "Edge", paragraphs: ["Verify safe Map lookups."] }],
    };
    const report = censusSpecReferences(spec, completeToc({ entries: [] }));
    expect(report.rows).toEqual([
      expect.objectContaining({ normalizedCode: "CONSTRUCTOR", status: "missing" }),
    ]);
  });

  it("rejects invalid coverage declarations, empty specs, and weak digests", () => {
    const spec = syntheticSpec();
    const missingCoverage: Record<string, unknown> = { ...completeToc() };
    delete missingCoverage.coverage;
    const unknownCoverage: Record<string, unknown> = { ...completeToc(), coverage: "unknown" };
    expect(() => censusSpecReferences({ ...spec, sections: [] }, completeToc())).toThrow();
    expect(() =>
      Reflect.apply(censusSpecReferences, undefined, [spec, missingCoverage]),
    ).toThrow();
    expect(() =>
      Reflect.apply(censusSpecReferences, undefined, [spec, unknownCoverage]),
    ).toThrow();
    expect(() =>
      censusSpecReferences(spec, completeToc({ digest: `sha1:${"a".repeat(40)}` })),
    ).toThrow();
    expect(() =>
      censusSpecReferences(spec, completeToc({ digest: `md5:${"a".repeat(32)}` })),
    ).toThrow();
    expect(() =>
      censusSpecReferences(spec, completeToc({ revision: "R2\n" })),
    ).toThrow();
    expect(() => normalizeSpecSectionCode(" - - ")).toThrow();
  });
});

describe("handoff manifest", () => {
  const spec: SpecSheetTableSpec = {
    kind: "spec_sheet", title: "Handoff", columns: 2,
    sections: [{ code: " 08 71 00 ", heading: "Hardware", paragraphs: ["  Sections 087100,099100."] }],
  };
  const toc: SpecTableOfContents = {
    id: "index", revision: "2", coverage: "complete",
    entries: [{ code: " 087100 ", title: "Hardware", anchor: "page:1" }],
  };
  const stale = 'TOC revision "2" is marked stale.';
  const variants = "Grouped citation variants for 1 section(s). All original anchors are preserved.";
  it.each([
    {
      coverage: "complete", status: "missing_sections", absent: "missing", missing: 1, unassessed: 0,
      foundReason: 'Found in complete TOC revision "2".',
      absentReason: 'Absent from complete TOC revision "2".', staleReason: null, reasons: [variants],
    },
    {
      coverage: "partial", status: "not_assessed", absent: "not_assessed", missing: 0, unassessed: 1,
      foundReason: 'Found in partial TOC revision "2" (partial coverage does not verify other sections).',
      absentReason: 'Not assessed: TOC revision "2" has partial coverage, so absence does not establish a missing section.',
      staleReason: null, reasons: ['TOC revision "2" has partial coverage; absent references are reported as not_assessed.', variants],
    },
    {
      coverage: "stale", status: "not_assessed", absent: "not_assessed", missing: 0, unassessed: 1,
      foundReason: 'Matched in stale TOC revision "2". TOC revision "2" is marked stale. Re-verify against the current revision.',
      absentReason: 'Not assessed: TOC revision "2" is stale. TOC revision "2" is marked stale. Absence does not establish a missing section.',
      staleReason: stale, reasons: [stale, variants],
    },
  ] as const)("returns the exact $coverage report", (expected) => {
    const { coverage, status, absent, missing, unassessed, foundReason, absentReason, staleReason, reasons } = expected;
    expect(censusSpecReferences(spec, { ...toc, coverage }, { id: "spec", revision: "A" })).toStrictEqual({
      status, reasons,
      spec: { title: "Handoff", sectionCount: 1, source: { id: "spec", revision: "A" } },
      reference: { id: "index", revision: "2", digest: null, declaredCoverage: coverage, effectiveCoverage: coverage,
        staleReason, coverageNote: null, entryCount: 1 },
      summary: { uniqueCitedCount: 2, totalCitationOccurrences: 3, foundCount: 1, missingCount: missing,
        notAssessedCount: unassessed, duplicateVariantCount: 1, duplicateTocCount: 0 },
      rows: [
        {
          normalizedCode: "087100", status: "found", rawCodes: [" 08 71 00 ", "087100"],
          citations: [
            { raw: " 08 71 00 ", normalizedCode: "087100", anchor: "section:0:code", source: "section_code", sectionIndex: 0 },
            { raw: "087100", normalizedCode: "087100", anchor: "section:0:paragraph:0@11", source: "paragraph", sectionIndex: 0, paragraphIndex: 0 },
          ],
          matchedTocEntries: [{ raw: " 087100 ", normalizedCode: "087100", title: "Hardware", anchor: "page:1" }],
          duplicateVariants: true, duplicateTocEntries: false,
          reason: foundReason + ' Normalized 2 citation variants to "087100".',
        },
        {
          normalizedCode: "099100", status: absent, rawCodes: ["099100"],
          citations: [{ raw: "099100", normalizedCode: "099100", anchor: "section:0:paragraph:0@18", source: "paragraph", sectionIndex: 0, paragraphIndex: 0 }],
          matchedTocEntries: [], duplicateVariants: false, duplicateTocEntries: false, reason: absentReason,
        },
      ],
    });
  });

  function prose(text: string, reference = toc) {
    return censusSpecReferences({ ...spec, sections: [{ heading: "  🛠 08 71 00", paragraphs: [text] }] }, reference);
  }

  it("keeps UTF-16 positions and explicit lists without scanning quantities or identifiers", () => {
    const text = "  Provide 100000 cycles at 123456.78 Pa. Á087100 087100β 08 71\n00\nSection 087100/099100.";
    const report = prose(text);
    expect(report.rows.flatMap(row => row.citations.map(c => c.anchor))).toEqual([
      "section:0:heading@5", "section:0:paragraph:0@" + text.lastIndexOf("087100"),
      "section:0:paragraph:0@" + text.indexOf("099100"),
    ]);
    expect(normalizeSpecSectionCode("⁰⁸⁷¹⁰⁰")).not.toBe("087100");
    expect(normalizeSpecSectionCode("ß")).not.toBe("SS");
  });

  it("keeps the final compact citation after a serial comma and conjunction", () => {
    const entries = [...toc.entries, { code: "099100", title: "Painting" }];
    for (const coverage of ["complete", "partial", "stale"] as const) {
      const report = prose("Sections 087100, 099100, and 260500.", { ...toc, entries, coverage });
      expect(report.status).toBe(coverage === "complete" ? "missing_sections" : "not_assessed");
      expect(report.rows.find(row => row.normalizedCode === "260500")).toMatchObject({
        status: coverage === "complete" ? "missing" : "not_assessed",
        citations: [{ raw: "260500", anchor: "section:0:paragraph:0@29" }],
      });
    }
    expect(prose("Sections 087100, 099100, or 260500.").summary.uniqueCitedCount).toBe(3);
    expect(prose("See Section 087100, and 100000 cycles.").summary.uniqueCitedCount).toBe(1);
  });

  it("keeps all-found incomplete sources unassessed and compares legacy pins", () => {
    const digest = "sha256:" + "a".repeat(64);
    expect(prose("Hardware", { ...toc, digest, expectedDigest: digest }).status).toBe("complete");
    const report = prose("Hardware", { ...toc, coverage: "partial", expectedRevision: "3", expectedDigest: digest });
    expect(report.status).toBe("not_assessed");
    expect(report.reference.effectiveCoverage).toBe("stale");
    expect(report.reference.staleReason).toMatch(/revision.*digest is missing/);
    expect(report.summary.foundCount).toBe(1);
    expect(prose("Hardware", { ...toc, coverage: "partial" }).status).toBe("not_assessed");
  });

  it("retains conflicting titles and repeated TOC entries up to the entry limit", () => {
    const entry = { code: "087100", title: "Hardware" };
    const entries = [{ code: "08-71-00", title: "Conflicting title" }, ...Array<SpecTableOfContents["entries"][number]>(4999).fill(entry)];
    const report = prose("Hardware", { ...toc, entries });
    expect(report.summary.duplicateTocCount).toBe(1);
    const matches = report.rows[0]?.matchedTocEntries;
    expect(matches).toHaveLength(5000);
    expect(matches?.[0]).toMatchObject({ title: "Conflicting title", anchor: "toc:0" });
    expect(matches?.[4999]).toMatchObject({ title: "Hardware", anchor: "toc:4999" });
    expect(() => prose("Hardware", { ...toc, entries: [...entries, entry] })).toThrow();
  });

  it("does not imply a TOC match for absent variants or invent citations in prose", () => {
    const report = censusSpecReferences(spec, { ...toc, entries: [] });
    expect(report.summary.missingCount).toBe(2);
    expect(report.reasons).toEqual([variants]);
    const empty = censusSpecReferences({ ...spec, sections: [{ heading: "General", paragraphs: ["Test 100000 cycles in 2026."] }] }, toc);
    expect(empty.rows).toEqual([]);
    expect(empty.summary.totalCitationOccurrences).toBe(0);
  });

  it("refuses oversized censuses instead of emitting truncated reports", () => {
    const paragraphs = Array<string>(25).fill("08 71 00 ".repeat(400));
    expect(() => censusSpecReferences({ ...spec, sections: [{ code: "087100", heading: "H", paragraphs }] }, toc)).toThrow(/10000/);
  });
});

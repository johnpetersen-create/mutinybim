// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CONTENT_DIGEST_RE } from "../authorship/canonical";
import { specSheetTableInputSchema, type SpecSheetTableSpec } from "../blocks/table-spec";

export const SPEC_REFERENCE_COVERAGES = ["complete", "partial", "stale"] as const;
export type SpecReferenceCoverage = (typeof SPEC_REFERENCE_COVERAGES)[number];
export type SpecReferenceStatus = "found" | "missing" | "not_assessed";
export type SpecCensusOverallStatus = "complete" | "missing_sections" | "not_assessed";

const label = z
  .string()
  .min(1)
  .max(240)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value), "Use trimmed text without control characters.");
const digest = z.string().regex(CONTENT_DIGEST_RE, "Use a lowercase sha256, sha384 or sha512 content digest.");

export const specSourceMetaSchema = z.strictObject({
  id: label,
  revision: label,
  digest: digest.optional(),
});
export type SpecSourceMeta = z.infer<typeof specSourceMetaSchema>;

export const specTocEntrySchema = z.strictObject({
  code: z.string().min(1).max(40).refine((value) => !/\p{Cc}/u.test(value), "Section code cannot hold control characters."),
  title: label,
  anchor: label.optional(),
});
export type SpecTocEntry = z.infer<typeof specTocEntrySchema>;

export const specTableOfContentsSchema = z.strictObject({
  id: label,
  revision: label,
  digest: digest.optional(),
  coverage: z.enum(SPEC_REFERENCE_COVERAGES),
  coverageNote: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((value) => !/\p{Cc}/u.test(value), "Coverage note cannot hold control characters.")
    .optional(),
  expectedRevision: label.optional(),
  expectedDigest: digest.optional(),
  entries: z.array(specTocEntrySchema).max(5000).readonly(),
});
export type SpecTableOfContents = z.infer<typeof specTableOfContentsSchema>;

export interface SpecCitationOccurrence {
  readonly raw: string;
  readonly normalizedCode: string;
  readonly anchor: string;
  readonly source: "section_code" | "heading" | "paragraph";
  readonly sectionIndex: number;
  readonly paragraphIndex?: number;
}

export interface SpecTocOccurrence {
  readonly raw: string;
  readonly normalizedCode: string;
  readonly title: string;
  readonly anchor: string;
}

export interface SpecCensusRow {
  readonly normalizedCode: string;
  readonly status: SpecReferenceStatus;
  readonly rawCodes: readonly string[];
  readonly citations: readonly SpecCitationOccurrence[];
  readonly matchedTocEntries: readonly SpecTocOccurrence[];
  readonly duplicateVariants: boolean;
  readonly duplicateTocEntries: boolean;
  readonly reason: string;
}

export interface SpecReferenceCensusReport {
  readonly status: SpecCensusOverallStatus;
  readonly spec: {
    readonly title: string;
    readonly source: SpecSourceMeta | null;
    readonly sectionCount: number;
  };
  readonly reference: {
    readonly id: string;
    readonly revision: string;
    readonly digest: string | null;
    readonly declaredCoverage: SpecReferenceCoverage;
    readonly effectiveCoverage: SpecReferenceCoverage;
    readonly staleReason: string | null;
    readonly coverageNote: string | null;
    readonly entryCount: number;
  };
  readonly summary: {
    readonly uniqueCitedCount: number;
    readonly totalCitationOccurrences: number;
    readonly foundCount: number;
    readonly missingCount: number;
    readonly notAssessedCount: number;
    readonly duplicateVariantCount: number;
    readonly duplicateTocCount: number;
  };
  readonly rows: readonly SpecCensusRow[];
  readonly reasons: readonly string[];
}

const CODE_STRIP_RE = /[\s\u002d\u2010-\u2015]+/gu;
const MAX_CITATIONS = 10_000;
// A compact number in prose needs a citation cue or a preceding list member.
// Match on original text so anchors remain UTF-16 offsets into the supplied string.
const INLINE_SECTION_CODE_RE =
  /(?<![\p{L}\p{M}\p{N}_#$.+\u002d])(?:\d{2}[\t\p{Zs}\u002d\u2010-\u2015]+\d{2}[\t\p{Zs}\u002d\u2010-\u2015]+\d{2}|\d{6})(?:\.\d{1,4}){0,2}(?![\p{L}\p{M}\p{N}_-]|\.\d)/gu;

function addCitation(out: SpecCitationOccurrence[], citation: SpecCitationOccurrence): void {
  if (out.length >= MAX_CITATIONS) throw new Error(`Specification exceeds ${MAX_CITATIONS} citations. Split the sheet before running the census.`);
  out.push(citation);
}

/** Normalize a specification section code for comparison while callers retain raw occurrences and anchors. */
export function normalizeSpecSectionCode(raw: string): string {
  const normalized = raw.replace(/[a-z]/g, letter => letter.toUpperCase()).replace(CODE_STRIP_RE, "");
  if (!normalized) throw new Error("Section code must contain visible characters after removing spaces and dashes.");
  return normalized;
}

function collectInlineCitations(
  text: string,
  anchorPrefix: string,
  source: "heading" | "paragraph",
  sectionIndex: number,
  out: SpecCitationOccurrence[],
  paragraphIndex?: number,
): void {
  let lastEnd = -1;
  let listLength = 0;
  INLINE_SECTION_CODE_RE.lastIndex = 0;
  for (let match = INLINE_SECTION_CODE_RE.exec(text); match !== null; match = INLINE_SECTION_CODE_RE.exec(text)) {
    const raw = match[0];
    const prefix = text.slice(Math.max(0, match.index - 64), match.index);
    const separator = lastEnd < 0 ? "" : text.slice(lastEnd, match.index);
    // A serial comma needs a list already in progress. A lone citation can
    // be followed by an unrelated quantity ("Section 087100, and 100000 cycles").
    const inList = /^[\t\p{Zs}]*(?:[,;/]|and|or)[\t\p{Zs}]*$/iu.test(separator)
      || (listLength >= 2 && /^[\t\p{Zs}]*,[\t\p{Zs}]*(?:and|or)[\t\p{Zs}]*$/iu.test(separator));
    const explicit = /(?:\b(?:sections?|sec\.?|per|see|match)|§)[\t\p{Zs}:]*(?:\()?[\t\p{Zs}]*$/iu.test(prefix);
    if (!inList && /[,/]$/.test(prefix)) continue;
    if (!inList && !explicit && /^\d{6}/.test(raw) && text.trim() !== raw) continue;
    listLength = inList ? listLength + 1 : 1;
    lastEnd = match.index + raw.length;
    const normalizedCode = normalizeSpecSectionCode(raw);
    addCitation(out, {
      raw,
      normalizedCode,
      anchor: `${anchorPrefix}@${match.index}`,
      source,
      sectionIndex,
      ...(paragraphIndex === undefined ? {} : { paragraphIndex }),
    });
  }
}

function resolveStaleReason(toc: SpecTableOfContents): string | null {
  const problems: string[] = [];
  if (toc.expectedRevision !== undefined && toc.revision !== toc.expectedRevision) {
    problems.push(`TOC revision "${toc.revision}" does not match expected revision "${toc.expectedRevision}".`);
  }
  if (toc.expectedDigest !== undefined) {
    if (toc.digest === undefined) {
      problems.push(`TOC digest is missing while expected digest "${toc.expectedDigest}" was required.`);
    } else if (toc.digest !== toc.expectedDigest) {
      problems.push(`TOC digest "${toc.digest}" does not match expected digest "${toc.expectedDigest}".`);
    }
  }
  if (problems.length > 0) return problems.join(" ");
  if (toc.coverage === "stale") {
    return toc.coverageNote === undefined
      ? `TOC revision "${toc.revision}" is marked stale.`
      : `TOC revision "${toc.revision}" is marked stale: ${toc.coverageNote}`;
  }
  return null;
}

/**
 * Census specification section references in a `SpecSheetTableSpec` against a
 * table of contents with explicit coverage and freshness metadata.
 *
 * Normalizes codes (e.g. `08 71 00` and `087100`) for comparison while keeping
 * every raw citation, TOC entry, and original anchor. Absence is reported as
 * `missing` only when the TOC is declared `complete` and is not stale; under
 * `partial` or `stale` coverage, absence is always `not_assessed`.
 */
export function censusSpecReferences(
  spec: SpecSheetTableSpec,
  toc: SpecTableOfContents,
  specSource?: SpecSourceMeta,
): SpecReferenceCensusReport {
  const validSpec = specSheetTableInputSchema.parse(spec);
  const validToc = specTableOfContentsSchema.parse(toc);
  const validSpecSource = specSource === undefined ? null : specSourceMetaSchema.parse(specSource);

  const staleReason = resolveStaleReason(validToc);
  const effectiveCoverage: SpecReferenceCoverage = staleReason !== null ? "stale" : validToc.coverage;

  const tocByCode = new Map<string, SpecTocOccurrence[]>();
  for (const [i, entry] of validToc.entries.entries()) {
    const normalizedCode = normalizeSpecSectionCode(entry.code);
    const list = tocByCode.get(normalizedCode) ?? [];
    list.push({
      raw: entry.code,
      normalizedCode,
      title: entry.title,
      anchor: entry.anchor ?? `toc:${i}`,
    });
    tocByCode.set(normalizedCode, list);
  }

  const citations: SpecCitationOccurrence[] = [];
  // The shared input schema trims text for layout. Audit the original strings after validation.
  for (const [sIdx, section] of spec.sections.entries()) {
    if (section.code !== undefined) {
      addCitation(citations, {
        raw: section.code,
        normalizedCode: normalizeSpecSectionCode(section.code),
        anchor: `section:${sIdx}:code`,
        source: "section_code",
        sectionIndex: sIdx,
      });
    }
    collectInlineCitations(section.heading, `section:${sIdx}:heading`, "heading", sIdx, citations);
    for (const [pIdx, paragraph] of section.paragraphs.entries()) {
      collectInlineCitations(paragraph, `section:${sIdx}:paragraph:${pIdx}`, "paragraph", sIdx, citations, pIdx);
    }
  }

  const grouped = new Map<string, SpecCitationOccurrence[]>();
  for (const citation of citations) {
    const list = grouped.get(citation.normalizedCode) ?? [];
    list.push(citation);
    grouped.set(citation.normalizedCode, list);
  }

  const sortedCodes = [...grouped.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let foundCount = 0;
  let missingCount = 0;
  let notAssessedCount = 0;
  let duplicateVariantCount = 0;
  let duplicateTocCount = 0;

  const rows: SpecCensusRow[] = sortedCodes.map((normalizedCode) => {
    const groupCitations = grouped.get(normalizedCode) ?? [];
    const rawCodes: string[] = [];
    const seenRaw = new Set<string>();
    for (const item of groupCitations) {
      if (!seenRaw.has(item.raw)) {
        seenRaw.add(item.raw);
        rawCodes.push(item.raw);
      }
    }
    const matchedTocEntries = tocByCode.get(normalizedCode) ?? [];
    const duplicateVariants = rawCodes.length > 1;
    const duplicateTocEntries = matchedTocEntries.length > 1;
    if (duplicateVariants) duplicateVariantCount++;
    if (duplicateTocEntries) duplicateTocCount++;

    let status: SpecReferenceStatus;
    let reason: string;
    if (matchedTocEntries.length > 0) {
      status = "found";
      foundCount++;
      if (effectiveCoverage === "stale") {
        reason = `Matched in stale TOC revision "${validToc.revision}". ${staleReason} Re-verify against the current revision.`;
      } else if (effectiveCoverage === "partial") {
        reason = `Found in partial TOC revision "${validToc.revision}" (partial coverage does not verify other sections).`;
      } else {
        reason = `Found in complete TOC revision "${validToc.revision}".`;
      }
      if (duplicateVariants) reason += ` Normalized ${rawCodes.length} citation variants to "${normalizedCode}".`;
      if (duplicateTocEntries) reason += ` Matched ${matchedTocEntries.length} TOC entries.`;
    } else if (effectiveCoverage === "complete") {
      status = "missing";
      missingCount++;
      reason = `Absent from complete TOC revision "${validToc.revision}".`;
    } else if (effectiveCoverage === "partial") {
      status = "not_assessed";
      notAssessedCount++;
      reason = `Not assessed: TOC revision "${validToc.revision}" has partial coverage, so absence does not establish a missing section.`;
    } else {
      status = "not_assessed";
      notAssessedCount++;
      reason = `Not assessed: TOC revision "${validToc.revision}" is stale. ${staleReason} Absence does not establish a missing section.`;
    }

    return {
      normalizedCode,
      status,
      rawCodes,
      citations: groupCitations,
      matchedTocEntries,
      duplicateVariants,
      duplicateTocEntries,
      reason,
    };
  });

  const reasons: string[] = [];
  if (staleReason !== null) reasons.push(staleReason);
  if (validToc.coverage === "partial") {
    reasons.push(validToc.coverageNote ?? `TOC revision "${validToc.revision}" has partial coverage; absent references are reported as not_assessed.`);
  } else if (validToc.coverage === "stale" && validToc.coverageNote !== undefined && staleReason !== null && !staleReason.includes(validToc.coverageNote)) {
    reasons.push(validToc.coverageNote);
  }
  if (validToc.coverage === "complete" && effectiveCoverage === "complete" && validToc.coverageNote !== undefined) {
    reasons.push(validToc.coverageNote);
  }
  if (duplicateVariantCount > 0) {
    reasons.push(`Grouped citation variants for ${duplicateVariantCount} section(s). All original anchors are preserved.`);
  }
  if (duplicateTocCount > 0) {
    reasons.push(`${duplicateTocCount} cited section(s) matched multiple TOC entries; all original TOC anchors are preserved.`);
  }

  const status: SpecCensusOverallStatus =
    effectiveCoverage !== "complete" ? "not_assessed" : missingCount > 0 ? "missing_sections" : "complete";

  return {
    status,
    spec: {
      title: validSpec.title,
      source: validSpecSource,
      sectionCount: validSpec.sections.length,
    },
    reference: {
      id: validToc.id,
      revision: validToc.revision,
      digest: validToc.digest ?? null,
      declaredCoverage: validToc.coverage,
      effectiveCoverage,
      staleReason,
      coverageNote: validToc.coverageNote ?? null,
      entryCount: validToc.entries.length,
    },
    summary: {
      uniqueCitedCount: rows.length,
      totalCitationOccurrences: citations.length,
      foundCount,
      missingCount,
      notAssessedCount,
      duplicateVariantCount,
      duplicateTocCount,
    },
    rows,
    reasons,
  };
}

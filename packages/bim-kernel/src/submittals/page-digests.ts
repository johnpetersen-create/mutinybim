// SPDX-License-Identifier: Apache-2.0
import { CONTENT_DIGEST_RE } from "../authorship/canonical";
import { isReadonlyArray } from "../is-readonly-array";

/**
 * Optional document page digests for submittal packages (#2346): pin each
 * page by its content digest, group byte-identical pages within a package or
 * across two revisions, and classify each page slot as added, removed,
 * changed or unchanged.
 *
 * - **Digests are caller-supplied pins.** Nothing reads or extracts bytes
 *   from PDFs here. Digests must use lowercase `<alg>:<hex>` format matching
 *   `CONTENT_DIGEST_RE` (prefer `sha384` or `sha512`; legacy `sha256` is also
 *   accepted). Weak algorithms (`md5`, `sha1`) and unprefixed hashes are
 *   refused.
 * - **Slots are keyed by `(documentId, page)`** without delimiter collisions;
 *   duplicate slots within one package are refused rather than silently
 *   overwritten.
 * - **Byte-identical groups** collect every digest that appears on two or
 *   more pages (within one package, or across and within two revisions).
 *
 * Reads only. Never approves a package or verifies external files.
 */

export const SUBMITTAL_PAGE_ROLES = ["cover", "bill", "datasheet", "certificate", "drawing", "other"] as const;
export type SubmittalPageRole = (typeof SUBMITTAL_PAGE_ROLES)[number];
const ROLE_SET: ReadonlySet<string> = new Set(SUBMITTAL_PAGE_ROLES);

export type SubmittalPageChange = "added" | "removed" | "changed" | "unchanged";

/** One page of a submittal package, pinned by its content digest (prefer sha384 or sha512). */
export interface SubmittalPagePin {
  /** 1-based page number within the document (or package when documentId is omitted). */
  readonly page: number;
  /** Lowercase content digest of the exact page bytes (`sha384:<96 hex>`, `sha512:<128 hex>`, or legacy `sha256:<64 hex>`). */
  readonly digest: string;
  /** Document id this page belongs to (optional; may match a document id when documents are listed). */
  readonly documentId?: string;
  /** Short human label for the page. */
  readonly label?: string;
  /** Page role when known. */
  readonly role?: SubmittalPageRole;
}

/** A validated, normalized pinned page. */
export interface SubmittalPinnedPage {
  readonly documentId: string | null;
  readonly page: number;
  readonly digest: string;
  readonly label: string | null;
  readonly role: SubmittalPageRole | null;
}

/** Where a pinned page sits inside a single package. */
export interface SubmittalPageLocation {
  readonly documentId: string | null;
  readonly page: number;
  readonly label: string | null;
  readonly role: SubmittalPageRole | null;
}

/** Two or more pages within one package that share the exact same content digest. */
export interface SubmittalIdenticalPageGroup {
  readonly digest: string;
  readonly count: number;
  readonly pages: readonly SubmittalPageLocation[];
}

/** Indexed page digests and byte-identical page groups for one submittal package. */
export interface SubmittalPageIndex {
  readonly pages: readonly SubmittalPinnedPage[];
  /** Digests shared by two or more pages within this package. */
  readonly identicalGroups: readonly SubmittalIdenticalPageGroup[];
  readonly totals: {
    readonly pages: number;
    readonly uniqueDigests: number;
    readonly duplicatePages: number;
    readonly identicalGroups: number;
  };
}

/** Where a pinned page sits across two revisions of a submittal. */
export interface SubmittalRevisionPageLocation extends SubmittalPageLocation {
  readonly side: "previous" | "current";
}

/** Two or more pages across or within two revisions that share the exact same content digest. */
export interface SubmittalRevisionIdenticalPageGroup {
  readonly digest: string;
  readonly count: number;
  /** True when the digest appears in both the previous and current revisions. */
  readonly spansRevisions: boolean;
  /** True when the digest appears two or more times within the same revision. */
  readonly duplicatedWithinRevision: boolean;
  readonly pages: readonly SubmittalRevisionPageLocation[];
}

/** One page slot compared between the previous and current revisions. */
export interface SubmittalPageDelta {
  readonly documentId: string | null;
  readonly page: number;
  readonly label: string | null;
  readonly role: SubmittalPageRole | null;
  readonly change: SubmittalPageChange;
  readonly previousDigest: string | null;
  readonly currentDigest: string | null;
  /** True when this current page's exact digest also appeared anywhere in the previous revision (even at another page slot). */
  readonly reusedFromPrevious: boolean;
}

/** Cross-revision page comparison and byte-identical page grouping. */
export interface SubmittalPageComparison {
  readonly pages: readonly SubmittalPageDelta[];
  /** Digests shared by two or more pages across or within the two revisions. */
  readonly identicalGroups: readonly SubmittalRevisionIdenticalPageGroup[];
  readonly totals: {
    readonly previousPages: number;
    readonly currentPages: number;
    readonly added: number;
    readonly removed: number;
    readonly changed: number;
    readonly unchanged: number;
    /** Current pages whose exact digest matches any page in the previous revision (including unchanged, moved or copied pages). */
    readonly reusedFromPrevious: number;
    readonly uniqueDigestsPrevious: number;
    readonly uniqueDigestsCurrent: number;
    readonly duplicatePagesWithinPrevious: number;
    readonly duplicatePagesWithinCurrent: number;
    readonly identicalGroups: number;
  };
}

/** Collision-free key for `(documentId, page)` using length-prefixed encoding. */
function slotKey(documentId: string | null, page: number): string {
  return documentId === null ? `0:${page}` : `1:${documentId.length}:${documentId}:${page}`;
}

function slotLabel(documentId: string | null, page: number): string {
  return documentId === null ? `page ${page}` : `${documentId} page ${page}`;
}

function slotHeading(documentId: string | null, page: number): string {
  return documentId === null ? `Page ${page}` : `${documentId} page ${page}`;
}

/** Validate, pin and deduplicate one submittal package's optional page digests in O(P) time. */
export function indexSubmittalPages(pages: readonly SubmittalPagePin[], where = "the submittal"): SubmittalPageIndex {
  if (!isReadonlyArray(pages)) throw new Error(`Pages for ${where} must be a list`);
  const seenSlots = new Set<string>();
  const pinned: SubmittalPinnedPage[] = [];
  const byDigest = new Map<string, SubmittalPageLocation[]>();

  for (const raw of pages) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`Each page in ${where} must be an object`);
    }
    if (!Number.isSafeInteger(raw.page) || raw.page < 1) {
      throw new Error(`Each page in ${where} needs a positive whole page number`);
    }
    let documentId: string | null = null;
    if (raw.documentId !== undefined) {
      if (typeof raw.documentId !== "string" || !raw.documentId.trim() || raw.documentId !== raw.documentId.trim()) {
        throw new Error(`Page ${raw.page} in ${where}: documentId must be non-empty text without surrounding whitespace`);
      }
      documentId = raw.documentId;
    }
    const name = slotLabel(documentId, raw.page);
    const heading = slotHeading(documentId, raw.page);
    const key = slotKey(documentId, raw.page);
    if (seenSlots.has(key)) throw new Error(`Two pages in ${where} are both ${name}`);
    seenSlots.add(key);

    if (typeof raw.digest !== "string" || !CONTENT_DIGEST_RE.test(raw.digest)) {
      throw new Error(`${heading} in ${where}: digest must be a lowercase sha384, sha512 or sha256 content digest (<alg>:<hex>)`);
    }
    let label: string | null = null;
    if (raw.label !== undefined) {
      if (typeof raw.label !== "string" || !raw.label.trim()) {
        throw new Error(`${heading} in ${where}: label must be non-empty text`);
      }
      label = raw.label.trim();
    }
    let role: SubmittalPageRole | null = null;
    if (raw.role !== undefined) {
      if (typeof raw.role !== "string" || !ROLE_SET.has(raw.role)) {
        throw new Error(`${heading} in ${where}: role must be one of ${SUBMITTAL_PAGE_ROLES.join(", ")}`);
      }
      role = raw.role;
    }

    pinned.push({ documentId, page: raw.page, digest: raw.digest, label, role });
    const loc: SubmittalPageLocation = { documentId, page: raw.page, label, role };
    const bucket = byDigest.get(raw.digest);
    if (bucket) bucket.push(loc);
    else byDigest.set(raw.digest, [loc]);
  }

  const identicalGroups: SubmittalIdenticalPageGroup[] = [];
  for (const [digest, group] of byDigest) {
    if (group.length >= 2) identicalGroups.push({ digest, count: group.length, pages: group });
  }

  const uniqueDigests = byDigest.size;
  return {
    pages: pinned,
    identicalGroups,
    totals: {
      pages: pinned.length,
      uniqueDigests,
      duplicatePages: pinned.length - uniqueDigests,
      identicalGroups: identicalGroups.length,
    },
  };
}

/** Compare two indexed submittal revisions' pages and group byte-identical pages in O(P_prev + P_cur) time. */
export function compareSubmittalPages(previous: SubmittalPageIndex, current: SubmittalPageIndex): SubmittalPageComparison {
  const prevBySlot = new Map<string, SubmittalPinnedPage>();
  const curBySlot = new Map<string, SubmittalPinnedPage>();
  const prevDigests = new Set<string>();

  const digestBuckets = new Map<string, { previousCount: number; currentCount: number; pages: SubmittalRevisionPageLocation[] }>();
  const recordDigest = (side: "previous" | "current", p: SubmittalPinnedPage) => {
    const loc: SubmittalRevisionPageLocation = { side, documentId: p.documentId, page: p.page, label: p.label, role: p.role };
    const bucket = digestBuckets.get(p.digest);
    if (bucket) {
      if (side === "previous") bucket.previousCount++;
      else bucket.currentCount++;
      bucket.pages.push(loc);
    } else {
      digestBuckets.set(p.digest, {
        previousCount: side === "previous" ? 1 : 0,
        currentCount: side === "current" ? 1 : 0,
        pages: [loc],
      });
    }
  };

  for (const p of previous.pages) {
    prevBySlot.set(slotKey(p.documentId, p.page), p);
    prevDigests.add(p.digest);
    recordDigest("previous", p);
  }
  for (const p of current.pages) {
    curBySlot.set(slotKey(p.documentId, p.page), p);
    recordDigest("current", p);
  }

  const deltas: SubmittalPageDelta[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;
  let reusedFromPrevious = 0;

  for (const [key, cur] of curBySlot) {
    const prev = prevBySlot.get(key);
    const reused = prevDigests.has(cur.digest);
    if (reused) reusedFromPrevious++;
    if (!prev) {
      added++;
      deltas.push({
        documentId: cur.documentId,
        page: cur.page,
        label: cur.label,
        role: cur.role,
        change: "added",
        previousDigest: null,
        currentDigest: cur.digest,
        reusedFromPrevious: reused,
      });
    } else if (prev.digest === cur.digest) {
      unchanged++;
      deltas.push({
        documentId: cur.documentId,
        page: cur.page,
        label: cur.label ?? prev.label,
        role: cur.role ?? prev.role,
        change: "unchanged",
        previousDigest: prev.digest,
        currentDigest: cur.digest,
        reusedFromPrevious: true,
      });
    } else {
      changed++;
      deltas.push({
        documentId: cur.documentId,
        page: cur.page,
        label: cur.label ?? prev.label,
        role: cur.role ?? prev.role,
        change: "changed",
        previousDigest: prev.digest,
        currentDigest: cur.digest,
        reusedFromPrevious: reused,
      });
    }
  }

  for (const [key, prev] of prevBySlot) {
    if (curBySlot.has(key)) continue;
    removed++;
    deltas.push({
      documentId: prev.documentId,
      page: prev.page,
      label: prev.label,
      role: prev.role,
      change: "removed",
      previousDigest: prev.digest,
      currentDigest: null,
      reusedFromPrevious: false,
    });
  }

  const identicalGroups: SubmittalRevisionIdenticalPageGroup[] = [];
  for (const [digest, bucket] of digestBuckets) {
    if (bucket.pages.length >= 2) {
      identicalGroups.push({
        digest,
        count: bucket.pages.length,
        spansRevisions: bucket.previousCount > 0 && bucket.currentCount > 0,
        duplicatedWithinRevision: bucket.previousCount >= 2 || bucket.currentCount >= 2,
        pages: bucket.pages,
      });
    }
  }

  return {
    pages: deltas,
    identicalGroups,
    totals: {
      previousPages: previous.totals.pages,
      currentPages: current.totals.pages,
      added,
      removed,
      changed,
      unchanged,
      reusedFromPrevious,
      uniqueDigestsPrevious: previous.totals.uniqueDigests,
      uniqueDigestsCurrent: current.totals.uniqueDigests,
      duplicatePagesWithinPrevious: previous.totals.duplicatePages,
      duplicatePagesWithinCurrent: current.totals.duplicatePages,
      identicalGroups: identicalGroups.length,
    },
  };
}

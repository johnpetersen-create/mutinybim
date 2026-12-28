// SPDX-License-Identifier: Apache-2.0
import { assessAudienceIssue, canonicalBytes, payloadDigest,
  type AudienceEvidence, type AudienceRule, type IssueAudience } from "@permitzip/bim-kernel/audience";
import { inspectAudiencePdfSurfaces } from "@permitzip/bim-sheets/audience-pdf-surfaces";
import { MAX_CUT_SHEET_PAGES, pdfLines } from "../support/cut-sheet/pdf-lines";
import { inspectAudienceWorkbook } from "./audience-workbook";

export const MAX_AUDIENCE_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const MAX_LINE_TEXT = 10_000;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const sha = /^sha256:[a-f0-9]{64}$/;
const idOf = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

export const AUDIENCE_FILE_TYPES = ["pdf", "xlsx", "txt"] as const;
export type AudienceIssueFile = {
  readonly id: string;
  readonly kind: typeof AUDIENCE_FILE_TYPES[number];
  readonly sha256: string;
  /** Null represents a declared artifact whose original is unavailable, rather than skipping it. */
  readonly bytes: Uint8Array | null;
};

async function observe(file: AudienceIssueFile, bytes: Uint8Array): Promise<AudienceEvidence[]> {
  const artifactId = file.id;
  if (file.kind === "xlsx") return inspectAudienceWorkbook(bytes, artifactId);
  if (file.kind === "txt") {
    const lines = utf8.decode(bytes).split(/\r?\n/);
    if (lines.length > 10_000) return [{ artifactId, at: "Line 10001 and later", observation: "unsupported_surface" }];
    return lines.map((text, i): AudienceEvidence => text.length > MAX_LINE_TEXT
      ? { artifactId, at: `Line ${i + 1}`, observation: "unsupported_surface" }
      : { artifactId, at: `Line ${i + 1}`, text });
  }
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") return [{ artifactId, at: "PDF header", observation: "unreadable" }];
  const info = await inspectAudiencePdfSurfaces(bytes, artifactId);
  const { pages, lines } = await pdfLines(bytes);
  const pageLines = new Map<number, number>();
  for (const { page, text } of lines) {
    const n = (pageLines.get(page) ?? 0) + 1;
    pageLines.set(page, n);
    const at = `PDF page ${page}, text line ${n}`;
    info.push(text.length > MAX_LINE_TEXT ? { artifactId, at, observation: "unsupported_surface" } : { artifactId, at, text });
  }
  for (let page = 1; page <= Math.min(pages, MAX_CUT_SHEET_PAGES); page++) {
    if (!pageLines.has(page)) info.push({ artifactId, at: `PDF page ${page}, searchable text`, observation: "unsupported_surface" });
  }
  if (pages > MAX_CUT_SHEET_PAGES) info.push({ artifactId, at: `PDF page ${MAX_CUT_SHEET_PAGES + 1} and later`, observation: "unsupported_surface" });
  return info;
}

/** Scope-limited local preflight of exact projected output files, never a permission grant or publish action. */
export async function preflightAudiencePackage({ audience, rules, files }: {
  readonly audience: IssueAudience; readonly rules: readonly AudienceRule[]; readonly files: readonly AudienceIssueFile[];
}) {
  if (!files.length || files.length > 24) throw new Error("Inventory one to twenty-four exact output files before preflight.");
  if (files.reduce((sum, f) => sum + (f.bytes?.byteLength ?? 0), 0) > MAX_TOTAL_BYTES) throw new Error("Review a package under 60 MB.");
  const ids = new Set<string>();
  const evidence: AudienceEvidence[] = [];
  const pins: Array<{ id: string; kind: AudienceIssueFile["kind"]; sha256: string; observed: string | null }> = [];
  for (const file of files) {
    if (!idOf.test(file.id) || !sha.test(file.sha256) || ids.has(file.id.toLowerCase())) throw new Error("Give each item a unique opaque id and exact SHA-256.");
    ids.add(file.id.toLowerCase());
    // Retain a same-call immutable copy so asynchronous parser reads cannot mix two revisions.
    const bytes = file.bytes === null ? null : new Uint8Array(file.bytes);
    const observed = bytes ? payloadDigest(bytes) : null;
    pins.push({ id: file.id, kind: file.kind, sha256: file.sha256, observed });
    const artifactId = file.id, at = "Original artifact bytes";
    if (!bytes) { evidence.push({ artifactId, at, observation: "source_missing" }); continue; }
    if (observed !== file.sha256) { evidence.push({ artifactId, at, observation: "source_changed" }); continue; }
    if (!AUDIENCE_FILE_TYPES.includes(file.kind) || !bytes.length || bytes.length > MAX_AUDIENCE_FILE_BYTES) {
      evidence.push({ artifactId, at, observation: "unsupported_surface" }); continue;
    }
    try {
      const observedFile = await observe(file, bytes);
      if (evidence.length + observedFile.length > 50_000) evidence.push({ artifactId, at, observation: "unsupported_surface" });
      else evidence.push(...observedFile);
    } catch { evidence.push({ artifactId, at, observation: "unreadable" }); }
  }
  const assessment = assessAudienceIssue(audience, rules, evidence);
  const receipt = { schema: "audience-issue-preflight/v1" as const, scope: "observed_supported_surfaces" as const,
    policyDigest: payloadDigest(canonicalBytes(rules)), files: pins, ...assessment };
  return { ...receipt, digest: payloadDigest(canonicalBytes(receipt)) };
}

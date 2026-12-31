/**
 * Read-only grounding source trace schema, ladder validation, run summary
 * aggregation, and untrusted OCR observation wrapper for desktop computer-use.
 *
 * Designed to live cleanly in `tools/ui/` for the first slice of #3528 and move
 * into `packages/bim-computer-use` when that package is introduced.
 */

import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Closed grounding ladder in strict priority order:
 * 1. `uia` — default UI Automation control view
 * 2. `uia_raw` — bounded UI Automation raw view walk
 * 3. `ocr` — local targeted OCR on a window crop
 * 4. `screenshot_point` — visual/pixel point fallback from a screenshot
 */
export const GROUNDING_SOURCES = [
  "uia",
  "uia_raw",
  "ocr",
  "screenshot_point",
] as const;

export type GroundingSource = (typeof GROUNDING_SOURCES)[number];

/** Semantic grounding rungs (everything above visual pixel guessing). */
export const SEMANTIC_GROUNDING_SOURCES = [
  "uia",
  "uia_raw",
  "ocr",
] as const;

export type SemanticGroundingSource = (typeof SEMANTIC_GROUNDING_SOURCES)[number];

const GROUNDING_SOURCE_RANK: Readonly<Record<GroundingSource, number>> = {
  uia: 0,
  uia_raw: 1,
  ocr: 2,
  screenshot_point: 3,
};

const SEMANTIC_SOURCE_SET: ReadonlySet<GroundingSource> = new Set(SEMANTIC_GROUNDING_SOURCES);

/** Closed reason codes for dropping from a higher grounding rung to a lower rung. */
export const FALLBACK_REASONS = [
  "no_actionable_children",
  "control_view_empty",
  "pane_only_host",
  "uia_timeout",
  "uia_depth_limit",
  "raw_view_no_match",
  "custom_drawn_control",
  "ocr_pack_unavailable",
  "ocr_no_match",
  "ocr_ambiguous",
] as const;

export type FallbackReason = (typeof FALLBACK_REASONS)[number];

/** Outcomes recorded on optional per-rung attempt diagnostics. */
export const RUNG_ATTEMPT_OUTCOMES = [
  "matched",
  "skipped",
  "missed",
  "error",
  "timeout",
  "unavailable",
] as const;

export type RungAttemptOutcome = (typeof RUNG_ATTEMPT_OUTCOMES)[number];

/**
 * CNSA 2.0 content digest format (`sha384:<96 hex>` or `sha512:<128 hex>`).
 * Refuses `md5`, `sha1`, `sha256`, and unprefixed bare hashes for new records.
 */
export const OCR_UNTRUSTED_TEXT_DIGEST_RE = /^(?:sha384:[0-9a-f]{96}|sha512:[0-9a-f]{128})$/;

export const UNTRUSTED_OCR_START_MARK = "<<<UNTRUSTED_OCR_TEXT_START>>>";
export const UNTRUSTED_OCR_END_MARK = "<<<UNTRUSTED_OCR_TEXT_END>>>";
const ESCAPED_START_MARK = "[ESCAPED_UNTRUSTED_OCR_TEXT_START]";
const ESCAPED_END_MARK = "[ESCAPED_UNTRUSTED_OCR_TEXT_END]";

export const groundingSourceSchema: z.ZodType<GroundingSource> = z.enum(GROUNDING_SOURCES);
export const fallbackReasonSchema: z.ZodType<FallbackReason> = z.enum(FALLBACK_REASONS);
export const rungAttemptOutcomeSchema: z.ZodType<RungAttemptOutcome> = z.enum(RUNG_ATTEMPT_OUTCOMES);
export const ocrUntrustedTextDigestSchema: z.ZodType<string> = z
  .string()
  .regex(
    OCR_UNTRUSTED_TEXT_DIGEST_RE,
    "OCR text digest must be an algorithm-prefixed sha384 or sha512 lowercase hex digest",
  );

/** Returns the 0-based rank of a grounding source in the ladder (`uia` = 0 .. `screenshot_point` = 3). */
export function groundingSourceRank(source: GroundingSource): number {
  return GROUNDING_SOURCE_RANK[source];
}

/** Compares two grounding sources by ladder rank (negative if `a` precedes `b`). */
export function compareGroundingSources(a: GroundingSource, b: GroundingSource): number {
  return GROUNDING_SOURCE_RANK[a] - GROUNDING_SOURCE_RANK[b];
}

/** Returns true when `source` is a semantic rung (`uia`, `uia_raw`, or `ocr`). */
export function isSemanticGroundingSource(source: GroundingSource): source is SemanticGroundingSource {
  return SEMANTIC_SOURCE_SET.has(source);
}

export interface RungAttempt {
  readonly source: GroundingSource;
  readonly outcome: RungAttemptOutcome;
  readonly reason?: FallbackReason | undefined;
  readonly durationMs?: number | undefined;
  readonly nodesVisited?: number | undefined;
  readonly maxDepthReached?: number | undefined;
}

export const rungAttemptSchema: z.ZodType<RungAttempt> = z.looseObject({
  source: groundingSourceSchema,
  outcome: rungAttemptOutcomeSchema,
  reason: fallbackReasonSchema.optional(),
  durationMs: z.number().finite().nonnegative().optional(),
  nodesVisited: z.number().int().nonnegative().optional(),
  maxDepthReached: z.number().int().nonnegative().optional(),
});

/**
 * Metadata from probing `"What is at this point?"` (`AutomationElement.FromPoint`
 * plus local crop OCR digest) before clicking a raw screenshot coordinate.
 * Never carries raw untrusted OCR text outside explicit data marks.
 */
export interface ProbeElementAtPoint {
  readonly x: number;
  readonly y: number;
  readonly controlType?: string | undefined;
  readonly automationId?: string | undefined;
  readonly ocrUntrustedTextDigest?: string | undefined;
  readonly isProofOfAction?: false | undefined;
}

export const probeElementAtPointSchema: z.ZodType<ProbeElementAtPoint> = z.looseObject({
  x: z.number().finite(),
  y: z.number().finite(),
  controlType: z.string().min(1).optional(),
  automationId: z.string().min(1).optional(),
  ocrUntrustedTextDigest: ocrUntrustedTextDigestSchema.optional(),
  isProofOfAction: z.literal(false).optional(),
});

export interface ActionGroundingRecord {
  readonly source: GroundingSource;
  readonly fallback_from?: GroundingSource | undefined;
  readonly fallback_reason?: FallbackReason | undefined;
  readonly rungAttempts?: readonly RungAttempt[] | undefined;
  readonly probeElementAtPoint?: ProbeElementAtPoint | undefined;
  readonly ocrUntrustedTextDigest?: string | undefined;
}

export type GroundingTransitionIssueCode =
  | "missing_fallback_from"
  | "missing_fallback_reason"
  | "unexpected_fallback_from"
  | "unexpected_fallback_reason"
  | "invalid_fallback_order";

export interface GroundingTransitionIssue {
  readonly field: "source" | "fallback_from" | "fallback_reason";
  readonly code: GroundingTransitionIssueCode;
  readonly message: string;
}

export type GroundingTransitionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly GroundingTransitionIssue[] };

/**
 * Validates ladder transition invariants for a grounding record (fail-closed):
 * - At primary rung `"uia"`, `fallback_from` and `fallback_reason` must be omitted.
 * - Below `"uia"`, both `fallback_from` and `fallback_reason` are required, and
 *   `fallback_from` must strictly precede `source` in `uia < uia_raw < ocr < screenshot_point`.
 */
export function validateGroundingTransition(
  record: Pick<ActionGroundingRecord, "source" | "fallback_from" | "fallback_reason">,
): GroundingTransitionResult {
  const issues: GroundingTransitionIssue[] = [];
  const { source, fallback_from: fallbackFrom, fallback_reason: fallbackReason } = record;

  if (source === "uia") {
    if (fallbackFrom !== undefined) {
      issues.push({
        field: "fallback_from",
        code: "unexpected_fallback_from",
        message: `Primary grounding source "uia" must not set fallback_from (received "${fallbackFrom}").`,
      });
    }
    if (fallbackReason !== undefined) {
      issues.push({
        field: "fallback_reason",
        code: "unexpected_fallback_reason",
        message: `Primary grounding source "uia" must not set fallback_reason (received "${fallbackReason}").`,
      });
    }
  } else {
    if (fallbackFrom === undefined) {
      issues.push({
        field: "fallback_from",
        code: "missing_fallback_from",
        message: `Dropping to "${source}" requires fallback_from naming an earlier rung in the ladder.`,
      });
    } else if (groundingSourceRank(fallbackFrom) >= groundingSourceRank(source)) {
      issues.push({
        field: "fallback_from",
        code: "invalid_fallback_order",
        message: `fallback_from ("${fallbackFrom}") must strictly precede source ("${source}") in uia < uia_raw < ocr < screenshot_point.`,
      });
    }

    if (fallbackReason === undefined) {
      issues.push({
        field: "fallback_reason",
        code: "missing_fallback_reason",
        message: `Dropping to "${source}" without a recorded fallback_reason is refused.`,
      });
    }
  }

  return issues.length === 0 ? { ok: true } : { ok: false, issues };
}

function addTransitionIssuesToZod(
  record: Pick<ActionGroundingRecord, "source" | "fallback_from" | "fallback_reason">,
  ctx: z.RefinementCtx,
): void {
  const result = validateGroundingTransition(record);
  if (!result.ok) {
    for (const issue of result.issues) {
      ctx.addIssue({
        code: "custom",
        path: [issue.field],
        message: issue.message,
      });
    }
  }
}

const actionGroundingBaseFields = {
  source: groundingSourceSchema,
  fallback_from: groundingSourceSchema.optional(),
  fallback_reason: fallbackReasonSchema.optional(),
  rungAttempts: z.array(rungAttemptSchema).optional(),
  probeElementAtPoint: probeElementAtPointSchema.optional(),
  ocrUntrustedTextDigest: ocrUntrustedTextDigestSchema.optional(),
};

export const actionGroundingRecordSchema: z.ZodType<ActionGroundingRecord> = z
  .looseObject(actionGroundingBaseFields)
  .superRefine((record, ctx) => {
    addTransitionIssuesToZod(record, ctx);
  });

export interface GroundingTraceEntry extends ActionGroundingRecord {
  readonly step: number;
  readonly action: string;
  readonly timestamp?: string | undefined;
  readonly targetLabel?: string | undefined;
}

export const groundingTraceEntrySchema: z.ZodType<GroundingTraceEntry> = z
  .looseObject({
    step: z.number().int().nonnegative(),
    action: z.string().trim().min(1),
    ...actionGroundingBaseFields,
    timestamp: z.string().min(1).optional(),
    targetLabel: z.string().optional(),
  })
  .superRefine((entry, ctx) => {
    addTransitionIssuesToZod(entry, ctx);
  });

export interface GroundingTraceParseError {
  readonly line: number;
  readonly kind: "invalid_json" | "invalid_entry";
  readonly message: string;
  readonly issues?: readonly string[] | undefined;
}

export interface GroundingTraceParseResult {
  readonly ok: boolean;
  readonly entries: readonly GroundingTraceEntry[];
  readonly errors: readonly GroundingTraceParseError[];
}

/**
 * Read-only JSONL parser for grounding traces.
 * Blank lines are ignored; every non-empty line is strictly validated and
 * malformed JSON or invalid grounding invariants are always reported (never silently skipped).
 */
export function parseGroundingTraceJsonl(text: string): GroundingTraceParseResult {
  const entries: GroundingTraceEntry[] = [];
  const errors: GroundingTraceParseError[] = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const lineNumber = i + 1;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      errors.push({
        line: lineNumber,
        kind: "invalid_json",
        message: `Line ${lineNumber} is not valid JSON: ${detail}`,
      });
      continue;
    }

    const parsedEntry = groundingTraceEntrySchema.safeParse(parsedJson);
    if (!parsedEntry.success) {
      const formattedIssues = parsedEntry.error.issues.map((issue) => {
        const pathLabel = issue.path.length > 0 ? issue.path.join(".") : "<root>";
        return `${pathLabel}: ${issue.message}`;
      });
      errors.push({
        line: lineNumber,
        kind: "invalid_entry",
        message: `Line ${lineNumber} failed grounding trace validation (${formattedIssues.join("; ")})`,
        issues: formattedIssues,
      });
      continue;
    }

    entries.push(parsedEntry.data);
  }

  return {
    ok: errors.length === 0,
    entries,
    errors,
  };
}

export interface FallbackTransitionCount {
  readonly fallback_from: GroundingSource;
  readonly source: GroundingSource;
  readonly fallback_reason: FallbackReason;
  readonly count: number;
}

export interface SummarizeGroundingOptions {
  /**
   * Optional MutinyBench regression threshold in `[0, 1]`.
   * When omitted, `semanticShareBelowThreshold` is left unset (`undefined`).
   */
  readonly minSemanticShare?: number | undefined;
}

export interface GroundingSourceSummary {
  readonly totalActions: number;
  readonly countsBySource: Readonly<Record<GroundingSource, number>>;
  readonly fallbackCounts: readonly FallbackTransitionCount[];
  readonly totalFallbacks: number;
  readonly semanticActionCount: number;
  readonly visualFallbackCount: number;
  /** Share of actions grounded by a semantic rung (`uia`, `uia_raw`, `ocr`), or `null` when `totalActions === 0`. */
  readonly semanticShare: number | null;
  /** Echoed when caller supplies `options.minSemanticShare`. */
  readonly minSemanticShare?: number | undefined;
  /**
   * Unset (`undefined`) unless `options.minSemanticShare` is supplied.
   * When a threshold is supplied and `totalActions === 0`, evaluates to `null` (indeterminate, never fabricated).
   */
  readonly semanticShareBelowThreshold?: boolean | null | undefined;
}

/**
 * Aggregates per-source counts, fallback transition counts, semantic grounding share,
 * and optional MutinyBench regression flag from validated grounding records.
 * Fails closed if any input record violates the grounding schema or ladder transition rules.
 */
export function summarizeGroundingSources(
  entries: readonly ActionGroundingRecord[],
  options?: SummarizeGroundingOptions,
): GroundingSourceSummary {
  const minSemanticShare = options?.minSemanticShare;
  if (minSemanticShare !== undefined) {
    if (typeof minSemanticShare !== "number" || !Number.isFinite(minSemanticShare) || minSemanticShare < 0 || minSemanticShare > 1) {
      throw new RangeError(
        `options.minSemanticShare must be a finite number in [0, 1] (received ${String(minSemanticShare)}).`,
      );
    }
  }

  const countsBySource: Record<GroundingSource, number> = {
    uia: 0,
    uia_raw: 0,
    ocr: 0,
    screenshot_point: 0,
  };

  const fallbackMap = new Map<
    string,
    { fallback_from: GroundingSource; source: GroundingSource; fallback_reason: FallbackReason; count: number }
  >();
  let totalFallbacks = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const parsed = actionGroundingRecordSchema.safeParse(entries[i]);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid grounding record at index ${i}: ${detail}`);
    }

    const record = parsed.data;
    countsBySource[record.source] += 1;

    if (record.source !== "uia" && record.fallback_from !== undefined && record.fallback_reason !== undefined) {
      totalFallbacks += 1;
      const key = `${record.fallback_from}->${record.source}:${record.fallback_reason}`;
      const existing = fallbackMap.get(key);
      if (existing !== undefined) {
        existing.count += 1;
      } else {
        fallbackMap.set(key, {
          fallback_from: record.fallback_from,
          source: record.source,
          fallback_reason: record.fallback_reason,
          count: 1,
        });
      }
    }
  }

  const fallbackCounts: FallbackTransitionCount[] = [...fallbackMap.values()].sort((a, b) => {
    const fromDiff = compareGroundingSources(a.fallback_from, b.fallback_from);
    if (fromDiff !== 0) return fromDiff;
    const toDiff = compareGroundingSources(a.source, b.source);
    if (toDiff !== 0) return toDiff;
    return a.fallback_reason.localeCompare(b.fallback_reason);
  });

  const totalActions = entries.length;
  const semanticActionCount = countsBySource.uia + countsBySource.uia_raw + countsBySource.ocr;
  const visualFallbackCount = countsBySource.screenshot_point;
  const semanticShare = totalActions === 0 ? null : semanticActionCount / totalActions;

  if (minSemanticShare === undefined) {
    return {
      totalActions,
      countsBySource,
      fallbackCounts,
      totalFallbacks,
      semanticActionCount,
      visualFallbackCount,
      semanticShare,
    };
  }

  return {
    totalActions,
    countsBySource,
    fallbackCounts,
    totalFallbacks,
    semanticActionCount,
    visualFallbackCount,
    semanticShare,
    minSemanticShare,
    semanticShareBelowThreshold: semanticShare === null ? null : semanticShare < minSemanticShare,
  };
}

/** Computes a CNSA 2.0 `sha384:<hex>` digest over raw untrusted OCR text bytes. */
export function digestUntrustedOcrText(text: string): string {
  const hex = createHash("sha384").update(text, "utf8").digest("hex");
  return `sha384:${hex}`;
}

export interface WrapUntrustedOcrTextOptions {
  readonly languageTag?: string | undefined;
  readonly cropLabel?: string | undefined;
}

export interface UntrustedOcrObservation {
  readonly kind: "untrusted_ocr_observation";
  readonly trusted: false;
  readonly isProofOfAction: false;
  readonly localOnly: true;
  readonly markedText: string;
  readonly digest: string;
  readonly charLength: number;
  readonly languageTag?: string | undefined;
  readonly cropLabel?: string | undefined;
}

export const untrustedOcrObservationSchema: z.ZodType<UntrustedOcrObservation> = z.looseObject({
  kind: z.literal("untrusted_ocr_observation"),
  trusted: z.literal(false),
  isProofOfAction: z.literal(false),
  localOnly: z.literal(true),
  markedText: z.string().min(1),
  digest: ocrUntrustedTextDigestSchema,
  charLength: z.number().int().nonnegative(),
  languageTag: z.string().min(1).optional(),
  cropLabel: z.string().min(1).optional(),
});

/**
 * Wraps local OCR output inside explicit untrusted-data marks so external app text
 * cannot escape into prompt instructions and is never treated as proof of action completion.
 */
export function wrapUntrustedOcrText(
  text: string,
  options?: WrapUntrustedOcrTextOptions,
): UntrustedOcrObservation {
  const sanitized = text
    .replaceAll(UNTRUSTED_OCR_START_MARK, ESCAPED_START_MARK)
    .replaceAll(UNTRUSTED_OCR_END_MARK, ESCAPED_END_MARK);

  const markedText = `${UNTRUSTED_OCR_START_MARK}\n${sanitized}\n${UNTRUSTED_OCR_END_MARK}`;
  const digest = digestUntrustedOcrText(text);

  const observation: UntrustedOcrObservation = {
    kind: "untrusted_ocr_observation",
    trusted: false,
    isProofOfAction: false,
    localOnly: true,
    markedText,
    digest,
    charLength: text.length,
    ...(options?.languageTag !== undefined ? { languageTag: options.languageTag } : {}),
    ...(options?.cropLabel !== undefined ? { cropLabel: options.cropLabel } : {}),
  };

  return Object.freeze(observation);
}

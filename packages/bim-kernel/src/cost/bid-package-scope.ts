// SPDX-License-Identifier: Apache-2.0
import { readSheetsShowingElements } from "../drawing/sheet-lookup";
import type { SheetMatchReason } from "../drawing/sheets-showing";
import { modelPackSet, withPackSet } from "../packs/scope";
import { questionsWithStatus } from "../questions/question-index";
import type { QuestionType } from "../questions/types";
import type { Money } from "../qto/types";
import type { ModelState } from "../types";
import {
  bidPackageSplit,
  extractBidPackageDef,
  singleBidPackageProblems,
  type BidPackageDef,
  type BidPackageNamedProblem,
  type BidPackageResult,
} from "./bid-packages";
import { evaluatePriceTakeoff, scopedPricingTakeoff, type PriceTakeoffOptions, type PricingCoverage } from "./price";
import type { ReaderParty } from "./sources";

/**
 * Bid package scope bundle (#2284, step 2): for one bid package, collects its
 * matched elements and takeoff quantities, the drawing sheets showing those
 * elements (`sheetsShowingElements`), elements not shown on any drawing sheet,
 * open questions referencing those elements, sheets or discipline, and an
 * optional in-memory private pricing summary. Nothing is stored in the model.
 */

export interface BidPackageScopePriceSpec {
  /** Private cost source id (`COST_SOURCE_POINT` or one in `sources`). */
  readonly sourceId: string;
  /** Party reading the cost source (checked for visibility). */
  readonly reader: ReaderParty;
  /** Optional in-process private cost sources; never written to the model. */
  readonly sources?: PriceTakeoffOptions["sources"];
}

export interface BidPackageScopeOptions {
  /** Group lines by this code system. Absent: the package's own `system`, else each element's first code. */
  readonly system?: string;
  /** Scope to this phase's work alone. Absent: every phase after Existing. */
  readonly phaseId?: string;
  /**
   * Optional discipline id to also include unanchored open questions whose partition discipline or
   * addressee matches this discipline. Questions anchored exclusively to elements outside this
   * package are not pulled in by discipline alone.
   */
  readonly discipline?: string;
  /** Optional private pricing summary evaluated in memory only; never stored in the model. */
  readonly price?: BidPackageScopePriceSpec;
}

export interface BidPackageDrawingRef {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly sheetTitle: string;
  readonly viewIds: readonly string[];
  /** Package element ids shown on this sheet, sorted. */
  readonly matchedElementIds: readonly string[];
  readonly reasons: readonly SheetMatchReason[];
}

export type BidPackageQuestionMatch = "element" | "sheet" | "discipline";

export interface BidPackageOpenQuestion {
  readonly questionId: string;
  readonly number: string;
  readonly type: QuestionType;
  readonly text: string;
  readonly askOf: string;
  readonly blocksIssue: boolean;
  readonly closeBy?: string;
  /** How this open question relates to the package. */
  readonly matchedBy: readonly BidPackageQuestionMatch[];
  /** Package element ids this question is pinned to, sorted. */
  readonly matchedElementIds: readonly string[];
  /** Package sheet ids this question references, sorted. */
  readonly matchedSheetIds: readonly string[];
}

export interface BidPackagePricingSummary {
  readonly sourceId: string;
  readonly partyLabel: string;
  readonly basis: string;
  readonly currency: string;
  readonly effectiveDate: string;
  readonly total: Money;
  readonly pricedLineCount: number;
  readonly unpricedLineCount: number;
  readonly noRateCount: number;
  readonly coverage: PricingCoverage;
}

export interface BidPackageScope {
  /** The resolved package on this revision (lines, elementIds, splitRole, allowSharedWith, unmatchedCodes). */
  readonly package: BidPackageResult;
  /** Code system used to group the package's lines, or null. */
  readonly groupedBy: string | null;
  /** Phase id when scoped to one phase, or null for all work after Existing. */
  readonly phaseId: string | null;
  /** Discipline filter applied to open questions, or null when unset. */
  readonly discipline: string | null;
  /** Drawing sheets showing one or more elements of this package, in sheet order. */
  readonly sheets: readonly BidPackageDrawingRef[];
  /** Package elements not shown by any drawing sheet in the model, sorted. */
  readonly unshownElementIds: readonly string[];
  /** Open questions referencing this package's elements, sheets, or (when unanchored) discipline. */
  readonly openQuestions: readonly BidPackageOpenQuestion[];
  /** Count of open questions with `blocksIssue === true`. */
  readonly blockingQuestionCount: number;
  /** Any named include/exclude problems on this package. */
  readonly namedProblems: readonly BidPackageNamedProblem[];
  /** Present only when `options.price` was supplied; computed in memory only, never stored. */
  readonly pricing?: BidPackagePricingSummary;
}

const SCOPE_OPTION_KEYS = new Set(["system", "phaseId", "discipline", "price"]);
const PRICE_KEYS = new Set(["sourceId", "reader", "sources"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Problems with a single bid package and scope options, in words. Empty when valid. */
export function bidPackageScopeProblems(pkg: unknown, options: unknown = {}): string[] {
  const out: string[] = [];
  let baseOpts: Record<string, unknown> = {};
  if (!isRecord(options)) {
    out.push("options must be an object");
  } else {
    for (const k of Object.keys(options)) {
      if (!SCOPE_OPTION_KEYS.has(k)) out.push(`unknown option ${k} (known: ${[...SCOPE_OPTION_KEYS].join(", ")})`);
    }
    if (options.discipline !== undefined && (typeof options.discipline !== "string" || options.discipline.trim() === "")) {
      out.push("option discipline must be a non-empty string");
    }
    if (options.price !== undefined) {
      if (!isRecord(options.price)) {
        out.push("option price must be { sourceId, reader, sources? }");
      } else {
        for (const k of Object.keys(options.price)) {
          if (!PRICE_KEYS.has(k)) out.push(`option price: unknown key ${k} (known: ${[...PRICE_KEYS].join(", ")})`);
        }
        if (typeof options.price.sourceId !== "string" || options.price.sourceId.trim() === "") {
          out.push("option price.sourceId must be a non-empty string");
        }
        if (typeof options.price.reader !== "string" || options.price.reader.trim() === "") {
          out.push("option price.reader must be a non-empty string");
        }
        if (options.price.sources !== undefined && !Array.isArray(options.price.sources)) {
          out.push("option price.sources must be a list of cost sources");
        }
      }
    }
    baseOpts = {
      ...(options.system !== undefined ? { system: options.system } : {}),
      ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
    };
  }
  out.push(...singleBidPackageProblems(pkg, baseOpts));
  return out;
}

/**
 * Read one bid package's complete scope bundle: quantities, matching drawing sheets,
 * unshown elements, open questions, and optional in-memory pricing summary.
 */
export function bidPackageScope(
  model: ModelState,
  pkg: BidPackageDef | BidPackageResult,
  options: BidPackageScopeOptions = {},
): BidPackageScope {
  const problems = bidPackageScopeProblems(pkg, options);
  if (problems.length > 0) throw new Error(`Bid package scope: ${problems.join("; ")}.`);

  const originalShared = [...new Set(pkg.allowSharedWith ?? [])].sort();
  const def = extractBidPackageDef(pkg, false);
  const splitOptions = {
    ...(options.system !== undefined ? { system: options.system } : {}),
    ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
  };
  const split = withPackSet(modelPackSet(model.modelId), () => bidPackageSplit(model, [def], splitOptions));
  const [rawResult] = split.packages;
  if (!rawResult) throw new Error("Bid package scope: package was not split.");
  const resolved: BidPackageResult = originalShared.length > 0 ? { ...rawResult, allowSharedWith: originalShared } : rawResult;

  const sheets: BidPackageDrawingRef[] = resolved.elementIds.length > 0
    ? readSheetsShowingElements(model, resolved.elementIds).map((m) => ({
        sheetId: m.sheetId,
        sheetNumber: m.sheetNumber,
        sheetTitle: m.sheetTitle,
        viewIds: [...m.viewIds],
        matchedElementIds: [...m.matchedElementIds].sort(),
        reasons: [...m.reasons],
      }))
    : [];

  const shownIds = new Set<string>();
  const sheetIds = new Set<string>();
  const sheetsByViewId = new Map<string, string[]>();
  for (const s of sheets) {
    sheetIds.add(s.sheetId);
    for (const id of s.matchedElementIds) shownIds.add(id);
    for (const vid of s.viewIds) {
      const list = sheetsByViewId.get(vid);
      if (list) list.push(s.sheetId);
      else sheetsByViewId.set(vid, [s.sheetId]);
    }
  }
  const unshownElementIds = resolved.elementIds.filter((id) => !shownIds.has(id));

  const pkgElementSet = new Set(resolved.elementIds);
  const normDiscipline = options.discipline !== undefined ? options.discipline.trim().toLowerCase() : null;
  const openQuestions: BidPackageOpenQuestion[] = [];
  for (const q of questionsWithStatus(model.elements, "open")) {
    const matchedElementIds = [...new Set(q.anchor.elementIds.filter((id) => pkgElementSet.has(id)))].sort();
    const matchedSheetSet = new Set<string>();
    for (const id of q.anchor.elementIds) {
      if (sheetIds.has(id)) matchedSheetSet.add(id);
    }
    for (const ref of q.anchor.documentRefs ?? []) {
      if (sheetIds.has(ref.id)) matchedSheetSet.add(ref.id);
      const viaView = sheetsByViewId.get(ref.id);
      if (viaView) for (const sid of viaView) matchedSheetSet.add(sid);
    }
    const matchedSheetIds = [...matchedSheetSet].sort();
    const qDisc = q.partition?.discipline?.trim().toLowerCase();
    const qAskOf = q.askOf.trim().toLowerCase();
    const matchesDiscipline =
      normDiscipline !== null &&
      q.anchor.elementIds.length === 0 &&
      (qDisc === normDiscipline || qAskOf === normDiscipline);

    const matchedBy: BidPackageQuestionMatch[] = [];
    if (matchedElementIds.length > 0) matchedBy.push("element");
    if (matchedSheetIds.length > 0) matchedBy.push("sheet");
    if (matchesDiscipline) matchedBy.push("discipline");
    if (matchedBy.length === 0) continue;

    openQuestions.push({
      questionId: q.id,
      number: q.number,
      type: q.type,
      text: q.text,
      askOf: q.askOf,
      blocksIssue: q.blocksIssue === true,
      ...(q.closeBy !== undefined ? { closeBy: q.closeBy } : {}),
      matchedBy,
      matchedElementIds,
      matchedSheetIds,
    });
  }

  let pricing: BidPackagePricingSummary | undefined;
  if (options.price !== undefined) {
    const priceOpts: PriceTakeoffOptions = {
      ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
      ...(options.price.sources !== undefined ? { sources: options.price.sources } : {}),
    };
    const takeoff = scopedPricingTakeoff(model, priceOpts, pkgElementSet);
    const { priced } = evaluatePriceTakeoff(model, options.price.sourceId, options.price.reader, priceOpts, undefined, takeoff);
    pricing = {
      sourceId: priced.source.id,
      partyLabel: priced.source.party.label,
      basis: priced.source.basis,
      currency: priced.source.currency,
      effectiveDate: priced.source.effectiveDate,
      total: priced.total,
      pricedLineCount: priced.lines.length,
      unpricedLineCount: priced.unpriced.length,
      noRateCount: priced.noRate.length,
      coverage: priced.coverage,
    };
  }

  return {
    package: resolved,
    groupedBy: split.groupedBy,
    phaseId: options.phaseId ?? null,
    discipline: options.discipline?.trim() ?? null,
    sheets,
    unshownElementIds,
    openQuestions,
    blockingQuestionCount: openQuestions.filter((q) => q.blocksIssue).length,
    namedProblems: split.namedProblems,
    ...(pricing !== undefined ? { pricing } : {}),
  };
}

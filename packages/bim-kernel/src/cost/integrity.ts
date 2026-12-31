// SPDX-License-Identifier: Apache-2.0
import { convert, money, unitCandidates, type UnitCode } from "@permitzip/bim-units";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { constructionStageIdOf, qtoGroupOf } from "../qto/group";
import { measureClassOf, measureElement } from "../qto/measure";
import { takeoffElementLines, takeoffTotals, type TakeoffTotal } from "../qto/takeoff";
import type { CostBasisLevel, Money } from "../qto/types";
import { elementValues } from "../store";
import type { ModelState } from "../types";
import { phaseWorkReader } from "./phase-work";
import { modelPackSet, withPackSet } from "../packs/scope";
import { bidPackageSplit, extractBidPackageDef, singleBidPackageProblems, type BidPackageDef, type BidPackageResult } from "./bid-packages";
import { codeAndStage, coveredBy, elementsOfWork, evaluatePriceTakeoff, nativeLineIdentity, leftOutOf, priceTakeoff, pricingTakeoff, scopedPricingTakeoff, type PricedBreakdownTotals, type PricedTakeoff, type CoveredWork, type PriceTakeoffOptions } from "./price";
import type { ReaderParty } from "./sources";
import { convertPinnedMajorQuote } from "./currency-evidence";

// ── 1. Multi-Contractor Bid Hot-Swap & Leveling ────────────────────────────

export interface BidLevelingSourceColumn {
  readonly sourceId: string;
  readonly partyLabel: string;
  readonly basis: string;
  readonly basisLevel?: CostBasisLevel;
  readonly currency: string;
  readonly effectiveDate: string;
  readonly total: Money;
  readonly breakdownTotals?: PricedBreakdownTotals;
  readonly pricedLineCount: number;
  readonly missingScopeCodes: readonly string[];
  /** Codes this source priced for some of the model's elements but not all of them (a type, size or system it has no rate for). */
  readonly partialScopeCodes: readonly string[];
  /** Difference against the reference source (first source or `referenceSourceId`), when currencies match. */
  readonly varianceVsReference: Money | null;
}

export interface BidLevelingSourceCell {
  /** Exact rate when all lines for this source shared one rate, or blended average (`amount / quantity`) when rates differed. */
  readonly unitRate: Money;
  readonly amount: Money;
  /** Total quantity priced by this source for this row (in the row's `per` unit). */
  readonly quantity: number;
  /** True when `unitRate` is a blended average across multiple lines with different rates or converted units. */
  readonly isBlendedRate?: boolean;
  readonly laborHours?: number;
}

export interface BidLevelingLine {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly stageId: string | null;
  readonly measure: string;
  readonly per: string;
  /** The model's whole quantity for this row. A cell with less priced only part of it. */
  readonly quantity: number;
  /** Keyed by `sourceId`. Missing entry means that contractor excluded / did not price this scope line! */
  readonly bySource: Readonly<Record<string, BidLevelingSourceCell | null>>;
  /** `sourceId` of the lowest bidder for this line (when 2+ sources priced its whole quantity in the same currency). */
  readonly lowestSourceId: string | null;
  /** Spread between highest and lowest bid for this line, among the sources that priced its whole quantity. */
  readonly spread: Money | null;
  /** Sources that left this contract-drawing scope line unpriced. */
  readonly missingInSources: readonly string[];
}

export interface BidScopeGap {
  /** "demolition": taking it out, at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly stageId: string | null;
  /** Sources that priced none of this scope. */
  readonly missingInSources: readonly string[];
  /** Sources that priced some of this scope and left the rest unpriced. Present only when there is one. */
  readonly partialInSources?: readonly string[];
}

export interface BidLevelingComparison {
  readonly modelId: string;
  readonly revision: number;
  readonly referenceSourceId: string;
  readonly sources: readonly BidLevelingSourceColumn[];
  readonly lines: readonly BidLevelingLine[];
  /** Union of scope codes present in the model that at least one source failed to price, in whole (`missingInSources`) or in part (`partialInSources`). */
  readonly scopeGaps: readonly BidScopeGap[];
  /** The bid package the bids were leveled within (`options.scope`). Absent: the whole job, or the phase. */
  readonly scope?: BidLevelingScope;
}

/** The bid package a comparison was leveled within, as the split found it on this revision. */
export interface BidLevelingScope {
  readonly packageId: string;
  readonly label: string;
  /** Role this package carries in a deliberate scope split (e.g. `"furnish"`, `"install"`). Absent when unset. */
  readonly splitRole?: string;
  /** The package's elements with work in the split, sorted: the only ones the bids are priced and checked on. */
  readonly elementIds: readonly string[];
  /** The package's code prefixes no measured element's code starts with (a typo shows up here). */
  readonly unmatchedCodes: readonly string[];
}

export interface CompareCostSourcesOptions extends PriceTakeoffOptions {
  /** Which source acts as the baseline for variance calculations (defaults to `sourceIds[0]`). */
  readonly referenceSourceId?: string;
  /**
   * Level the bids within one bid package (#2284): a package as `cost.bidPackages` takes it, or one of the packages
   * it returned. The package is split again on this revision (same phase), and only its elements are priced and
   * checked for gaps, so a bid that leaves out another trade's work shows no gap for it. Needs the whole model.
   */
  readonly scope?: BidPackageDef | BidPackageResult;
}

/** The package's elements on this revision, with what the comparison reports about it. */
function packageScope(model: ModelState, p: BidPackageDef | BidPackageResult, phaseId: string | undefined): BidLevelingScope {
  if (p === null || typeof p !== "object" || Array.isArray(p)) throw new Error("Bid leveling: scope must be one bid package, { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }.");
  const splitOpts = phaseId !== undefined ? { phaseId } : {};
  const problems = singleBidPackageProblems(p, splitOpts);
  if (problems.length > 0) throw new Error(`Bid packages: ${problems.join("; ")}.`);
  const def = extractBidPackageDef(p, false);
  const split = withPackSet(modelPackSet(model.modelId), () => bidPackageSplit(model, [def], splitOpts));
  const [only] = split.packages;
  if (!only) throw new Error("Bid leveling: the scope's package was not split.");
  return {
    packageId: only.id,
    label: only.label,
    ...(only.splitRole !== null ? { splitRole: only.splitRole } : {}),
    elementIds: only.elementIds,
    unmatchedCodes: only.unmatchedCodes,
  };
}

type ScopeLine = Pick<BidLevelingLine, "system" | "code" | "stageId" | "work">;

function scopeKey({ system, code, stageId, work }: ScopeLine): string {
  return codeAndStage(system, code, stageId, work);
}

function rowKey(line: ScopeLine, measure: string): string {
  return `${scopeKey(line)}\u0000${measure}`;
}

/** Quantities are sums of measured floats, added in different orders on each side. */
function coversWhole(quantity: number, whole: number): boolean {
  return whole - quantity <= Math.max(1e-9, Math.abs(whole) * 1e-9);
}

/**
 * Hot-swap and level 2+ contractor bids, engineer estimates, or schematic pro formas
 * directly against the live 3D model without mutating the model. Flags code and
 * stage pairs in a bidder's classification scope that the bidder did not price,
 * or priced only in part. A bid for part of a row is never ranked against a bid
 * for all of it.
 */
export function compareCostSources(
  model: ModelState,
  sourceIds: readonly string[],
  reader: ReaderParty,
  options: CompareCostSourcesOptions = {},
): BidLevelingComparison {
  const uniqueIds = [...new Set(sourceIds)];
  const [firstId] = uniqueIds;
  if (firstId === undefined) throw new Error("Name at least one price book to compare.");
  const scope = options.scope === undefined ? undefined : packageScope(model, options.scope, options.phaseId);
  const takeoff = scope ? scopedPricingTakeoff(model, options, new Set(scope.elementIds)) : pricingTakeoff(model, options);
  const books = uniqueIds.map((id) => ({ id, ...evaluatePriceTakeoff(model, id, reader, options, undefined, scope ? takeoff : undefined) }));

  const referenceSourceId = options.referenceSourceId ?? firstId;
  const refPriced = books.find((book) => book.id === referenceSourceId)?.priced;
  if (!refPriced) throw new Error(`Reference source "${referenceSourceId}" is not in the comparison list.`);

  // The model's own quantity per row, so a bid for part of a row can be told from a bid for all of it.
  const modelled = new Map<string, { value: number; readonly unit: string }>();
  const addModelled = (line: ScopeLine, { measure, value }: TakeoffTotal) => {
    const key = rowKey(line, measure.key);
    const seen = modelled.get(key);
    if (seen) seen.value += value;
    else modelled.set(key, { value, unit: measure.unit });
  };

  const scopeBySystem = new Map<string, Map<string, ScopeLine>>();
  const works = [["new", {}], ["demolition", { work: "demolition" }]] as const;
  for (const [work, tag] of works) {
    for (const [system, totals] of takeoff.bySystem[work]) {
      const scope = scopeBySystem.get(system) ?? new Map<string, ScopeLine>();
      for (const total of totals) {
        if (!total.group.classification) continue;
        const line: ScopeLine = { ...tag, system, code: total.group.classification.code, stageId: total.stageId };
        scope.set(scopeKey(line), line);
        addModelled(line, total);
      }
      scopeBySystem.set(system, scope);
    }
  }
  const anyNativeScope = books.some((r) => r.usesNativeScope);
  const nativeScope = new Map<string, ScopeLine>();
  if (anyNativeScope) {
    for (const [work, tag] of works) {
      const only = elementsOfWork(takeoff.scope, work);
      for (const row of takeoffTotals(model.elements, only ? { only } : {})) {
        if (row.group.classification && scopeBySystem.has(row.group.classification.system)) continue;
        const id = nativeLineIdentity(row);
        const line: ScopeLine = { ...tag, system: id.system, code: id.code, stageId: row.stageId };
        nativeScope.set(scopeKey(line), line);
        addModelled(line, row);
      }
    }
  }
  const gapMap = new Map<string, ScopeLine & { missingInSources: string[]; partialInSources: string[] }>();
  const sources: BidLevelingSourceColumn[] = books.map(({ id, priced: p, systems, usesNativeScope, pricedElsewhere }) => {
    // A book without rates can borrow the comparison's scope only when all
    // classified rates in the comparison point to the same system.
    const scopeSystems = systems.size === 0 && scopeBySystem.size === 1 ? scopeBySystem.keys() : systems;
    const pricedKeys = new Set(p.lines.map(scopeKey));
    const unpricedKeys = new Set<string>();
    for (const u of p.unpriced) if (u.system !== undefined && u.code !== undefined) unpricedKeys.add(scopeKey({ work: u.work, system: u.system, code: u.code, stageId: u.stageId ?? null }));
    for (const u of p.unpriced) for (const c of u.alsoCoded ?? []) unpricedKeys.add(scopeKey({ ...c, work: u.work, stageId: u.stageId ?? null }));
    for (const n of p.noRate) unpricedKeys.add(scopeKey(n));
    const missingCodes = new Set<string>();
    const partialCodes = new Set<string>();
    const recordGap = (key: string, line: ScopeLine) => {
      const partial = pricedKeys.has(key);
      if (partial && !unpricedKeys.has(key)) return;
      // Everything under this code was priced through its code in another of the book's systems.
      if (!partial && !unpricedKeys.has(key) && pricedElsewhere.has(key)) return;
      (partial ? partialCodes : missingCodes).add(`${line.system}:${line.code}${line.work ? ` (${line.work})` : ""}`);
      let gap = gapMap.get(key);
      if (!gap) gapMap.set(key, (gap = { ...line, missingInSources: [], partialInSources: [] }));
      (partial ? gap.partialInSources : gap.missingInSources).push(id);
    };
    for (const system of scopeSystems) {
      const scope = scopeBySystem.get(system);
      if (!scope) throw new Error(`Price book ${id} rates code system ${system}, which was never measured.`);
      for (const [key, line] of scope) recordGap(key, line);
    }
    if (usesNativeScope || (systems.size === 0 && scopeBySystem.size === 0 && anyNativeScope)) {
      for (const [key, line] of nativeScope) recordGap(key, line);
    }
    // An element with no quantity adds no scope line of its own, so a code that has only such elements would go unmentioned.
    const inScope = new Set([...scopeSystems].flatMap((system) => [...(scopeBySystem.get(system)?.keys() ?? [])]));
    const added = new Set<string>();
    for (const u of p.unpriced) {
      if (!u.unmeasured || u.system === undefined || u.code === undefined) continue;
      const line: ScopeLine = { ...(u.work ? { work: u.work } : {}), system: u.system, code: u.code, stageId: u.stageId ?? null };
      const key = scopeKey(line);
      if (inScope.has(key) || (usesNativeScope && nativeScope.has(key)) || added.has(key)) continue;
      added.add(key);
      recordGap(key, line);
    }
    const sameCurrency = p.total.currency === refPriced.total.currency;
    const variance = sameCurrency ? { minor: p.total.minor - refPriced.total.minor, currency: p.total.currency } : null;
    return {
      sourceId: id,
      partyLabel: p.source.party.label,
      basis: p.source.basis,
      ...(p.source.basisLevel ? { basisLevel: p.source.basisLevel } : {}),
      currency: p.source.currency,
      effectiveDate: p.source.effectiveDate,
      total: p.total,
      ...(p.breakdownTotals ? { breakdownTotals: p.breakdownTotals } : {}),
      pricedLineCount: p.lines.length,
      missingScopeCodes: [...missingCodes].sort(),
      partialScopeCodes: [...partialCodes].sort(),
      varianceVsReference: variance ? { minor: variance.minor, currency: variance.currency } : null,
    };
  });

  // Align priced lines by (system, code, stageId, measure) across all sources,
  // summing per-source quantities and computing blended unit rates when lines differ.
  type SourceAccumulator = {
    quantity: number;
    amountMinor: number;
    currency: string;
    laborHours: number;
    firstUnitRate: Money;
    distinctRateMinors: Set<number>;
    unitConverted: boolean;
  };
  type Bucket = {
    work?: "demolition";
    system: string;
    code: string;
    stageId: string | null;
    measure: string;
    per: string;
    bySource: Record<string, SourceAccumulator | null>;
  };
  const asUnit = (code: string): UnitCode | null => unitCandidates(code).find((c) => c === code) ?? null;
  // Visit the reference source first so each bucket's canonical `per` unit follows the baseline when available.
  const referenceFirst = [...books.filter(({ id }) => id === referenceSourceId), ...books.filter(({ id }) => id !== referenceSourceId)];
  const buckets = new Map<string, Bucket>();
  for (const { id, priced: p } of referenceFirst) {
    for (const line of p.lines) {
      const key = rowKey(line, line.measure);
      let b = buckets.get(key);
      if (!b) {
        b = {
          ...(line.work ? { work: line.work } : {}),
          system: line.system,
          code: line.code,
          stageId: line.stageId,
          measure: line.measure,
          per: line.per,
          bySource: Object.fromEntries(uniqueIds.map((sid) => [sid, null])),
        };
        buckets.set(key, b);
      }
      let qtyInBucketUnit = line.quantity;
      let convertedUnit = false;
      if (line.per !== b.per) {
        const fromUnit = asUnit(line.per);
        const toUnit = asUnit(b.per);
        if (fromUnit && toUnit) {
          try {
            qtyInBucketUnit = convert(line.quantity, fromUnit, toUnit);
            convertedUnit = true;
          } catch {
            // Incompatible unit families; fall back to raw quantity.
          }
        }
      }
      const prev = b.bySource[id];
      if (!prev) {
        b.bySource[id] = {
          quantity: qtyInBucketUnit,
          amountMinor: line.amount.minor,
          currency: line.amount.currency,
          laborHours: line.breakdown?.laborHours ?? 0,
          firstUnitRate: line.unitRate,
          distinctRateMinors: new Set([line.unitRate.minor]),
          unitConverted: convertedUnit,
        };
      } else {
        prev.quantity += qtyInBucketUnit;
        prev.amountMinor += line.amount.minor;
        prev.laborHours += line.breakdown?.laborHours ?? 0;
        prev.distinctRateMinors.add(line.unitRate.minor);
        if (convertedUnit) prev.unitConverted = true;
      }
    }
  }

  const modelledQuantity = (b: Bucket): number => {
    const m = modelled.get(rowKey(b, b.measure));
    const from = m ? asUnit(m.unit) : null;
    const to = asUnit(b.per);
    // A row exists only because a rate's `per` converted from this measure's unit.
    return m && from && to ? convert(m.value, from, to) : 0;
  };

  const lines: BidLevelingLine[] = [...buckets.values()]
    .sort((a, b) => a.code.localeCompare(b.code) || (a.stageId ?? "").localeCompare(b.stageId ?? "") || a.measure.localeCompare(b.measure) || (a.work ?? "").localeCompare(b.work ?? ""))
    .map((b) => {
      const finalized: Record<string, BidLevelingSourceCell | null> = {};
      for (const id of uniqueIds) {
        const acc = b.bySource[id];
        if (!acc) {
          finalized[id] = null;
          continue;
        }
        const isBlended = acc.distinctRateMinors.size > 1 || acc.unitConverted;
        const unitRate: Money =
          isBlended && Math.abs(acc.quantity) > 1e-12
            ? { minor: Math.round(acc.amountMinor / acc.quantity), currency: acc.currency }
            : acc.firstUnitRate;
        finalized[id] = {
          unitRate,
          amount: { minor: acc.amountMinor, currency: acc.currency },
          quantity: acc.quantity,
          ...(isBlended ? { isBlendedRate: true } : {}),
          ...(acc.laborHours > 0 ? { laborHours: Math.round(acc.laborHours * 100) / 100 } : {}),
        };
      }
      const present = uniqueIds.map((id) => ({ id, val: finalized[id] })).filter((x): x is { id: string; val: BidLevelingSourceCell } => x.val !== null);
      const missingInSources = uniqueIds.filter((id) => finalized[id] === null);
      const rowQuantity = present.reduce((max, x) => Math.max(max, x.val.quantity), modelledQuantity(b));
      // Only bids for the whole row compare: a dearer bid for three of five walls would otherwise read as the low one.
      const whole = present.filter((x) => coversWhole(x.val.quantity, rowQuantity));
      const [firstWhole, ...otherWhole] = whole;
      const sameCurrency = firstWhole !== undefined && otherWhole.length > 0 && otherWhole.every((x) => x.val.amount.currency === firstWhole.val.amount.currency);
      let lowestSourceId: string | null = null;
      let spread: Money | null = null;
      if (sameCurrency) {
        const sorted = [...whole].sort((a, c) => a.val.amount.minor - c.val.amount.minor);
        const lowest = sorted[0], highest = sorted[sorted.length - 1];
        if (lowest && highest) {
          lowestSourceId = lowest.id;
          spread = { minor: highest.val.amount.minor - lowest.val.amount.minor, currency: lowest.val.amount.currency };
        }
      }
      return {
        ...(b.work ? { work: b.work } : {}),
        system: b.system,
        code: b.code,
        stageId: b.stageId,
        measure: b.measure,
        per: b.per,
        quantity: rowQuantity,
        bySource: finalized,
        lowestSourceId,
        spread,
        missingInSources,
      };
    });

  const scopeGaps = [...gapMap.values()]
    .map(({ partialInSources, missingInSources, ...scope }) => ({
      ...scope,
      missingInSources: missingInSources.sort(),
      ...(partialInSources.length > 0 ? { partialInSources: partialInSources.sort() } : {}),
    }))
    .sort((a, b) => a.code.localeCompare(b.code) || (a.stageId ?? "").localeCompare(b.stageId ?? "") || (a.work ?? "").localeCompare(b.work ?? ""));

  return {
    modelId: model.modelId,
    revision: Number(model.revision),
    referenceSourceId,
    sources,
    lines,
    scopeGaps,
    ...(scope ? { scope } : {}),
  };
}

// ── 2. Pricing Integrity Linting (Reliance-based Stale-After-Edit Audit) ───

export interface PricedElementSnapshot {
  readonly elementId: string;
  readonly kind: string;
  readonly classificationKey: string | null;
  readonly stageId: string | null;
  /** What its phases make of it in a price ("demolished"). Absent: plain new work. */
  readonly phaseWork?: string;
  readonly measures: Readonly<Record<string, number>>;
  readonly digest: string;
}

/**
 * Estimator/GC/Owner-owned pricing baseline stored OUTSIDE the shared BIM model.
 * Records the exact model revision and per-element measurement/classification digests
 * that a priced estimate, contractor bid, or Schedule of Values relied on.
 */
export interface PricingBaseline {
  /** Absent on whole-job estimates, including older baselines. */
  readonly phaseId?: string;
  readonly schema: "mutiny.pricing-baseline/1";
  readonly modelId: string;
  readonly capturedRevision: number;
  readonly sourceId: string;
  readonly sourceParty: string;
  readonly currency: string;
  readonly pricedTotal: Money;
  readonly systems: readonly string[];
  readonly elements: Readonly<Record<string, PricedElementSnapshot>>;
  /** Work the price left out for want of a rate. Absent on older baselines: not recorded, not "none". */
  readonly unpriced?: readonly UnpricedScope[];
  /** What the price did cover, by measure. Recorded with `unpriced`. */
  readonly pricedBy?: readonly PricedScope[];
  /** The same, by the elements themselves, whatever code they were priced under. Recorded with `unpriced`. */
  readonly covered?: readonly CoveredWork[];
  readonly baselineDigest: string;
}

/** Work in one code and stage that a price list left out. */
export interface UnpricedScope {
  readonly work?: "demolition";
  readonly system: string | null;
  readonly code: string;
  readonly stageId: string | null;
  /** Covers which elements it is and how much each one measures. */
  readonly digest: string;
}

/** The measures one group of priced work was priced by. */
export interface PricedScope {
  readonly work?: "demolition";
  readonly system: string;
  readonly code: string;
  readonly stageId: string | null;
  /** Its type, class, size and system. */
  readonly group: string;
  readonly measures: readonly string[];
}

/** Work the two totals don't both cover, so the difference between them isn't a change in cost. */
export interface PriceNotCompared extends Omit<UnpricedScope, "digest"> {
  /** "no_price_either": it has no price then or now, and the work itself has changed. */
  readonly reason: "no_price_now" | "no_price_then" | "no_price_either";
}

export type PricingChangeKind = "added" | "modified" | "deleted" | "reclassified" | "restaged";

export interface PricingIntegrityFinding {
  /** Stable finding ID compatible with `@permitzip/bim-lint` (`subject:pricing_baseline:<hash>`). */
  readonly id: string;
  readonly rule: "cost.pricing_baseline_drift";
  readonly severity: "warning" | "error";
  readonly changeKind: PricingChangeKind;
  readonly elementId: string;
  /** Reviewed baseline identity so an acceptance never hides drift against a newer baseline. */
  readonly subject: string;
  readonly message: string;
  readonly before: PricedElementSnapshot | null;
  readonly after: PricedElementSnapshot | null;
  /** Changed native quantity values (key -> { before, after, delta }). */
  readonly measureDeltas: Readonly<Record<string, { readonly before: number; readonly after: number; readonly delta: number }>>;
}

export interface PricingIntegrityAudit {
  readonly modelId: string;
  readonly baselineRevision: number;
  readonly currentRevision: number;
  readonly baselineDigest: string;
  readonly status: "clean" | "stale";
  readonly counts: {
    readonly added: number;
    readonly modified: number;
    readonly deleted: number;
    readonly reclassified: number;
    readonly restaged: number;
    readonly total: number;
  };
  /** Element IDs grouped for direct 3D / 2D visual diff highlighting. */
  readonly visualDiff: {
    readonly addedIds: readonly string[];
    readonly modifiedIds: readonly string[];
    readonly deletedIds: readonly string[];
  };
  readonly findings: readonly PricingIntegrityFinding[];
  /** Present when `options.sourceId` + `options.reader` are supplied to live-reprice the current model. */
  readonly repriced?: {
    readonly previousTotal: Money;
    readonly currentTotal: Money;
    /** Absent when `notCompared` or `notRecorded` says why it can't be given. */
    readonly costDelta?: Money;
    readonly notCompared?: readonly PriceNotCompared[];
    /** The baseline is from before baselines recorded what their price left out. Capture a new one. */
    readonly notRecorded?: true;
  };
}

const unpricedScopeKey = (s: { readonly work?: "demolition"; readonly system?: string | null; readonly code: string; readonly stageId?: string | null }): string =>
  JSON.stringify([s.work ?? null, s.system ?? null, s.code, s.stageId ?? null]);

/**
 * The work a price left out, one row per code and stage. The digest is over the
 * very elements left out and their quantities, not a count or a code: one wall
 * in and one out is a change. Undefined for a copy of a price, which can't say.
 */
function unpricedScopes(model: ModelState, priced: PricedTakeoff): UnpricedScope[] | undefined {
  const leftOut = leftOutOf(priced);
  if (!leftOut) return undefined;
  const scopes = new Map<string, { readonly row: Omit<UnpricedScope, "digest">; readonly items: Map<string, readonly [string, string | null]> }>();
  for (const { elementIds, measure = null, ...row } of leftOut) {
    const key = unpricedScopeKey(row);
    let scope = scopes.get(key);
    if (!scope) scopes.set(key, (scope = { row, items: new Map() }));
    for (const id of elementIds) scope.items.set(JSON.stringify([id, measure]), [id, measure]);
  }
  const quantities = ([id, measure]: readonly [string, string | null]) => [id, measure, takeoffElementLines(model.elements, id).map((l) => [l.key, Math.round(l.value * 1e6) / 1e6])];
  return [...scopes].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, { row, items }]) => ({
    ...row,
    digest: payloadDigest(canonicalBytes([...items].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, item]) => quantities(item)))),
  }));
}

/** What each priced group was priced by, such as its length and its count. */
function pricedScopes(priced: PricedTakeoff): PricedScope[] {
  const groups = new Map<string, { readonly row: Omit<PricedScope, "measures">; readonly measures: Set<string> }>();
  for (const l of priced.lines) {
    const group = JSON.stringify([l.typeId ?? null, l.classId ?? null, l.sizeGroup ?? null, l.systemId ?? null]);
    const row = { ...(l.work ? { work: l.work } : {}), system: l.system, code: l.code, stageId: l.stageId, group };
    const key = JSON.stringify([unpricedScopeKey(row), group]);
    const seen = groups.get(key);
    if (seen) seen.measures.add(l.measure);
    else groups.set(key, { row, measures: new Set([l.measure]) });
  }
  return [...groups].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, { row, measures }]) => ({ ...row, measures: [...measures].sort() }));
}

/** The measures of `a` that `b` doesn't have, counting one priced twice as two. */
function measuresLost(a: readonly string[], b: readonly string[]): string[] {
  const left = [...b];
  return a.filter((m) => { const at = left.indexOf(m); if (at >= 0) left.splice(at, 1); return at < 0; });
}

/**
 * Why work priced by these measures then and those now can't be compared: a pipe lost its rate per foot and kept its
 * rate each. Null when it can. One measure in place of one other still covers the work. Anything more can't be told
 * apart from work that fell out of the price.
 */
function coverageChange(then: readonly string[], now: readonly string[]): "no_price_now" | "no_price_then" | null {
  const lost = measuresLost(then, now).length, gained = measuresLost(now, then).length;
  if (lost === gained && lost <= 1) return null;
  return lost >= gained ? "no_price_now" : "no_price_then";
}

const notComparedKey = (row: PriceNotCompared): string => JSON.stringify([unpricedScopeKey(row), row.reason]);

/** Elements priced both times, but not by the same measures, whatever code or system priced them each time. */
function elementsNotCompared(then: readonly CoveredWork[], now: readonly CoveredWork[]): PriceNotCompared[] {
  type Cover = { readonly scope: Omit<UnpricedScope, "digest">; readonly measures: string[] };
  const byElement = (rows: readonly CoveredWork[]): Map<string, Cover> => {
    const out = new Map<string, Cover>();
    for (const { measures, elementIds, ...scope } of rows) for (const id of elementIds) {
      const key = JSON.stringify([scope.work ?? null, id]), seen = out.get(key);
      if (seen) seen.measures.push(...measures);
      else out.set(key, { scope, measures: [...measures] });
    }
    return out;
  };
  const before = byElement(then);
  const found = new Map<string, PriceNotCompared>();
  for (const [key, is] of byElement(now)) {
    const was = before.get(key);
    const reason = was ? coverageChange(was.measures, is.measures) : null;
    if (!was || !reason) continue;
    const row = { ...(reason === "no_price_now" ? was : is).scope, reason };
    found.set(notComparedKey(row), row);
  }
  return [...found.values()];
}

/** Groups priced both times, but not by the same measures: covers elements that weren't in the model the first time. */
function measuresNotCompared(then: readonly PricedScope[], now: readonly PricedScope[]): PriceNotCompared[] {
  const keyOf = (s: PricedScope): string => JSON.stringify([unpricedScopeKey(s), s.group]);
  const before = new Map(then.map((s) => [keyOf(s), s]));
  const found = new Map<string, PriceNotCompared>();
  for (const s of now) {
    const was = before.get(keyOf(s));
    if (!was) continue;
    const reason = coverageChange(was.measures, s.measures);
    if (!reason) continue;
    const { group: _group, measures: _measures, ...scope } = s;
    const row: PriceNotCompared = { ...scope, reason };
    found.set(notComparedKey(row), row);
  }
  return [...found.values()];
}

/**
 * Left-out work that isn't the same then and now. A total that lost a rate is
 * smaller without anything costing less, so no change in cost is given.
 */
function pricesNotCompared(then: readonly UnpricedScope[], now: readonly UnpricedScope[]): PriceNotCompared[] {
  const before = new Map(then.map((s) => [unpricedScopeKey(s), s]));
  const after = new Map(now.map((s) => [unpricedScopeKey(s), s]));
  const row = ({ digest: _digest, ...scope }: UnpricedScope, reason: PriceNotCompared["reason"]): PriceNotCompared => ({ ...scope, reason });
  return [
    ...now.flatMap((s) => {
      const was = before.get(unpricedScopeKey(s));
      return was?.digest === s.digest ? [] : [row(s, was ? "no_price_either" : "no_price_now")];
    }),
    ...then.filter((s) => !after.has(unpricedScopeKey(s))).map((s) => row(s, "no_price_then")),
  ];
}

function elementSnapshot(model: ModelState, el: ReturnType<typeof elementValues>[number], systems: ReadonlySet<string>, phaseWorkOf: ReturnType<typeof phaseWorkReader>): PricedElementSnapshot | null {
  if ("deleted" in el && el.deleted) return null;
  const measured = measureElement(model.elements, el);
  if (!measured) return null;
  const group = qtoGroupOf(model.elements, el);
  const c = group.classification;
  let classificationKey: string | null = c && (systems.size === 0 || systems.has(c.system)) ? `${c.system}:${c.code}` : null;
  if (classificationKey === null && (systems.has("class") || systems.has("type") || systems.has("kind"))) {
    const cls = measureClassOf(model.elements, el);
    const typeId = "typeId" in el && typeof el.typeId === "string" && el.typeId !== "" ? el.typeId : null;
    if (systems.has("class") && cls) classificationKey = `class:${cls}`;
    else if (systems.has("type") && typeId) classificationKey = `type:${typeId}`;
    else if (systems.has("kind")) classificationKey = `kind:${el.kind}`;
  }
  if (systems.size > 0 && classificationKey === null) return null;
  const stageId = constructionStageIdOf(el);
  const measures: Record<string, number> = {};
  for (const [k, v] of Object.entries(measured.values).sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof v === "number" && Number.isFinite(v)) measures[k] = Math.round(v * 1e6) / 1e6;
  }
  const phaseWork = phaseWorkOf(el);
  const core = { elementId: el.id, kind: el.kind, classificationKey, stageId, ...(phaseWork ? { phaseWork } : {}), measures };
  return { ...core, digest: payloadDigest(canonicalBytes(core)) };
}

/**
 * Capture an immutable pricing baseline from the current model and a `PricedTakeoff`.
 * Stored outside the model so the Designer of Record's model stays clean of pricing data.
 */
export function capturePricingBaseline(model: ModelState, priced: PricedTakeoff): PricingBaseline {
  const systems = [...new Set(priced.lines.map((l) => l.system))].sort();
  const sysSet = new Set(systems);
  const elements: Record<string, PricedElementSnapshot> = {};
  const phaseWorkOf = phaseWorkReader(model, priced.phaseId);
  for (const el of elementValues(model.elements)) {
    const snap = elementSnapshot(model, el, sysSet, phaseWorkOf);
    if (snap) elements[el.id] = snap;
  }
  const unpriced = unpricedScopes(model, priced);
  const body = {
    schema: "mutiny.pricing-baseline/1" as const,
    modelId: model.modelId,
    capturedRevision: Number(model.revision),
    ...(priced.phaseId !== undefined ? { phaseId: priced.phaseId } : {}),
    sourceId: priced.source.id,
    sourceParty: priced.source.party.id,
    currency: priced.total.currency,
    pricedTotal: priced.total,
    systems,
    elements,
    ...(unpriced ? { unpriced, pricedBy: pricedScopes(priced), covered: coveredBy(priced) ?? [] } : {}),
  };
  return { ...body, baselineDigest: payloadDigest(canonicalBytes(body)) };
}

export interface AuditPricingIntegrityOptions extends PriceTakeoffOptions {
  /** Optional price source & reader to compute live cost impact alongside element drift. */
  readonly reader?: ReaderParty;
  readonly sourceId?: string;
}

/**
 * Pricing Integrity Lint: compare the live model against a previously captured `PricingBaseline`.
 * Flags every priced element that was added, modified, deleted, reclassified, or restaged since
 * pricing — returning both lint-compatible findings (`subject: pricing_baseline:<hash>`) and
 * `visualDiff` ID sets (`addedIds`, `modifiedIds`, `deletedIds`) for 3D & 2D highlighting.
 */
export function auditPricingIntegrity(
  model: ModelState,
  baseline: PricingBaseline,
  options: AuditPricingIntegrityOptions = {},
): PricingIntegrityAudit {
  const sysSet = new Set(baseline.systems);
  const currentMap = new Map<string, PricedElementSnapshot>();
  // A wall can move between phases with no change in whole-job cost.
  // Compare both its standing and the price against the pinned scope.
  if (options.phaseId !== undefined && options.phaseId !== baseline.phaseId) {
    throw new Error("A pricing audit must cover the same phase as its baseline. Omit phaseId to use the pinned scope.");
  }
  const phaseWorkOf = phaseWorkReader(model, baseline.phaseId);
  for (const el of elementValues(model.elements)) {
    const snap = elementSnapshot(model, el, sysSet, phaseWorkOf);
    if (snap) currentMap.set(el.id, snap);
  }

  const allIds = [...new Set([...Object.keys(baseline.elements), ...currentMap.keys()])].sort(); // full-scan-ok: baseline.elements is a PricingBaseline snapshot record, not a model element store
  const subject = `pricing_baseline:${baseline.baselineDigest.slice(0, 20)}`;
  const findings: PricingIntegrityFinding[] = [];
  const addedIds: string[] = [];
  const modifiedIds: string[] = [];
  const deletedIds: string[] = [];
  const counts = { added: 0, modified: 0, deleted: 0, reclassified: 0, restaged: 0, total: 0 };

  for (const id of allIds) {
    const before = baseline.elements[id] ?? null;
    const after = currentMap.get(id) ?? null;
    if (before && after && before.digest === after.digest) continue;

    let changeKind: PricingChangeKind;
    let message: string;
    const measureDeltas: Record<string, { readonly before: number; readonly after: number; readonly delta: number }> = {};

    if (!before) {
      if (!after) throw new Error(`The pricing baseline has no readable record for ${id}.`);
      changeKind = "added";
      counts.added++;
      addedIds.push(id);
      for (const [k, v] of Object.entries(after.measures)) measureDeltas[k] = { before: 0, after: v, delta: v };
      message = `${after.kind} ${id} (${after.classificationKey ?? "unclassified"}) was added after Rev ${baseline.capturedRevision} pricing.`;
    } else if (!after) {
      changeKind = "deleted";
      counts.deleted++;
      deletedIds.push(id);
      for (const [k, v] of Object.entries(before.measures)) measureDeltas[k] = { before: v, after: 0, delta: -v };
      message = `${before.kind} ${id} (${before.classificationKey ?? "unclassified"}) was removed or uncoded after Rev ${baseline.capturedRevision} pricing.`;
    } else {
      const b = before;
      const a = after;
      const keys = [...new Set([...Object.keys(b.measures), ...Object.keys(a.measures)])].sort();
      for (const k of keys) {
        const bv = b.measures[k] ?? 0;
        const av = a.measures[k] ?? 0;
        if (Math.abs(av - bv) > 1e-6) measureDeltas[k] = { before: bv, after: av, delta: Math.round((av - bv) * 1e6) / 1e6 };
      }
      if (b.classificationKey !== a.classificationKey) {
        changeKind = "reclassified";
        counts.reclassified++;
        modifiedIds.push(id);
        message = `${a.kind} ${id} cost code changed (${b.classificationKey ?? "none"} -> ${a.classificationKey ?? "none"}) since Rev ${baseline.capturedRevision}.`;
      } else if (b.stageId !== a.stageId && Object.keys(measureDeltas).length === 0) {
        changeKind = "restaged";
        counts.restaged++;
        modifiedIds.push(id);
        message = `${a.kind} ${id} construction stage changed (${b.stageId ?? "none"} -> ${a.stageId ?? "none"}) since Rev ${baseline.capturedRevision}.`;
      } else {
        changeKind = "modified";
        counts.modified++;
        modifiedIds.push(id);
        const rephased = b.phaseWork === a.phaseWork ? [] : [`${b.phaseWork ?? "new work"} -> ${a.phaseWork ?? "new work"}`];
        const summary = [...rephased, ...Object.entries(measureDeltas)
          .map(([k, d]) => `${k}: ${d.delta >= 0 ? "+" : ""}${d.delta}`)]
          .join(", ");
        message = `${a.kind} ${id} ${rephased.length > 0 && Object.keys(measureDeltas).length === 0 ? "phase" : "geometry/quantities"} changed (${summary || "properties updated"}) since Rev ${baseline.capturedRevision}.`;
      }
    }

    counts.total++;
    findings.push({
      id: `cost.pricing_baseline_drift:${id}|subject:${subject}`,
      rule: "cost.pricing_baseline_drift",
      severity: changeKind === "deleted" || changeKind === "reclassified" ? "error" : "warning",
      changeKind,
      elementId: id,
      subject,
      message,
      before,
      after,
      measureDeltas,
    });
  }

  let repriced: PricingIntegrityAudit["repriced"];
  if (options.reader) {
    const currentPriced = priceTakeoff(model, options.sourceId ?? baseline.sourceId, options.reader, { ...options, phaseId: baseline.phaseId });
    if (currentPriced.total.currency === baseline.pricedTotal.currency) {
      const recorded = baseline.unpriced !== undefined && baseline.covered !== undefined && baseline.pricedBy !== undefined;
      const rows = recorded
        ? [
            ...pricesNotCompared(baseline.unpriced, unpricedScopes(model, currentPriced) ?? []),
            ...measuresNotCompared(baseline.pricedBy, pricedScopes(currentPriced)),
            ...elementsNotCompared(baseline.covered, coveredBy(currentPriced) ?? []),
          ]
        : [];
      const notCompared = [...new Map(rows.map((row) => [notComparedKey(row), row])).values()];
      repriced = {
        previousTotal: baseline.pricedTotal,
        currentTotal: currentPriced.total,
        ...(!recorded
          ? { notRecorded: true as const }
          : notCompared.length > 0
            ? { notCompared }
            : { costDelta: { minor: currentPriced.total.minor - baseline.pricedTotal.minor, currency: currentPriced.total.currency } }),
      };
    }
  }

  return {
    modelId: model.modelId,
    baselineRevision: baseline.capturedRevision,
    currentRevision: Number(model.revision),
    baselineDigest: baseline.baselineDigest,
    status: findings.length === 0 ? "clean" : "stale",
    counts,
    visualDiff: { addedIds, modifiedIds, deletedIds },
    findings,
    ...(repriced ? { repriced } : {}),
  };
}

// ── 3. Pinned Currency Views (unified from #481) ───────────────────────────

export interface PinnedCurrencyRate {
  readonly fromCurrency: string;
  readonly toCurrency: string;
  /** Exchange rate multiplier (1 `fromCurrency` = `rate` `toCurrency`). */
  readonly rate: number;
  readonly asOfDate: string;
  readonly sourceRef: string;
  readonly sourceDigest: string;
}

export interface PinnedCurrencyView {
  /** The approved native currency amount — never mutated or overwritten. */
  readonly approvedNative: Money;
  /** Derived display amount computed from the pinned FX rate. */
  readonly converted: Money;
  readonly fx: PinnedCurrencyRate;
  readonly viewDigest: string;
}

/**
 * Preserve an approved native currency amount alongside an explicitly pinned
 * FX display view (`#481` unification). Never mutates the approved amount.
 */
export function convertPinnedAmount(approvedNative: Money, fx: PinnedCurrencyRate): PinnedCurrencyView {
  if (approvedNative.currency !== fx.fromCurrency) {
    throw new Error(`FX rate converts from ${fx.fromCurrency}, not ${approvedNative.currency}.`);
  }
  if (!Number.isFinite(fx.rate) || fx.rate <= 0) {
    throw new Error("FX exchange rate must be a positive finite number.");
  }
  const date = new Date(`${fx.asOfDate}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fx.asOfDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== fx.asOfDate) {
    throw new Error("Pin the FX rate to a real as-of date.");
  }
  if (typeof fx.sourceRef !== "string" || !fx.sourceRef.trim() || !/^sha256:[a-f0-9]{64}$/.test(fx.sourceDigest)) {
    throw new Error("Pin the FX rate to a named source and exact SHA-256 digest.");
  }
  const original = money(approvedNative.minor, approvedNative.currency);
  const converted = convertPinnedMajorQuote(original, fx.toCurrency, fx.rate);
  const pinned = { fromCurrency: fx.fromCurrency, toCurrency: fx.toCurrency, rate: fx.rate,
    asOfDate: fx.asOfDate, sourceRef: fx.sourceRef, sourceDigest: fx.sourceDigest };
  const payload = { approvedNative: original, converted, fx: pinned };
  return { ...payload, viewDigest: payloadDigest(canonicalBytes(payload)) };
}

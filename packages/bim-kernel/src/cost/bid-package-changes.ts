// SPDX-License-Identifier: Apache-2.0
import { addMoney, convert, unitCandidates, zeroMoney, type UnitCode } from "@permitzip/bim-units";
import { compareGateRecords, gateIntact, gateSummary, type GateSummary } from "../lifecycle/gate-compare";
import { GATE_KIND, isGateRecord, type GateElement, type GateQuantityLine } from "../lifecycle/records";
import { activePackSet, modelPackSet, withPackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { QuantityDeltaEvidence } from "../qto/delta";
import { priceQuantityDeltas } from "../qto/delta-price";
import type { Money } from "../qto/types";
import { isLiveElement } from "../store";
import type { BimElement, ModelState } from "../types";
import {
  bidPackageSplit,
  extractBidPackageDef,
  singleBidPackageProblems,
  type BidPackageDef,
  type BidPackageLine,
  type BidPackageResult,
  type BidPackageWork,
} from "./bid-packages";
import { pricingCoverage, type PriceTakeoffOptions, type PricingCoverage } from "./price";
import { costSourceFor, type ReaderParty } from "./sources";

/**
 * Bid package award & change-order tracking (#2284, step 3):
 * tracks awarded package baselines, change orders (gate-backed or explicit
 * quantity deltas), revised contract quantities, pending exposure, live-model
 * scope drift (`unaccountedModelDelta`), and optional private in-memory
 * pricing.
 *
 * Commercial boundary: award and change-order inputs carry quantities, dates,
 * statuses, and traceability references only — never prices or money. Private
 * pricing (`options.pricing`) is evaluated strictly in the reader's process
 * and never persisted in the model.
 */

export type BidPackageAwardStatus = "bidding" | "awarded" | "closed";
export type BidPackageChangeOrderStatus = "proposed" | "approved" | "rejected" | "void";

export interface BidPackageBaselineLine {
  readonly code: string;
  readonly measure: string;
  readonly quantity: number;
  readonly unit: string;
  readonly work?: BidPackageWork;
  readonly label?: string;
  readonly system?: string;
}

export interface BidPackageDeltaLineInput {
  readonly code: string;
  readonly measure: string;
  readonly deltaQuantity: number;
  readonly unit: string;
  readonly work?: BidPackageWork;
  readonly label?: string;
  readonly system?: string;
}

export interface BidPackageChangeOrderInput {
  /** Unique id within the package ("co-001"). */
  readonly id: string;
  /** Human-readable change order number ("CO-001"), unique case-insensitively within the package. */
  readonly number: string;
  readonly title: string;
  readonly status: BidPackageChangeOrderStatus;
  /** ISO calendar date YYYY-MM-DD. */
  readonly date: string;
  readonly reason: string;
  /** Frozen earlier gate id (`cost.gates`) for a gate-backed change order. */
  readonly fromGate?: string;
  /** Frozen later gate id (`cost.gates`) for a gate-backed change order. */
  readonly toGate?: string;
  /** Explicit quantity/scope delta lines when not derived from two frozen gates. */
  readonly lines?: readonly BidPackageDeltaLineInput[];
  /** Optional question record ids linked to this change order. */
  readonly questionIds?: readonly string[];
  /** Optional determination record ids linked to this change order. */
  readonly determinationIds?: readonly string[];
  /** Optional model element ids linked to this change order. */
  readonly elementIds?: readonly string[];
}

export interface BidPackageAwardInput {
  /** Bid package definition (or a package result returned by `bidPackageSplit`). */
  readonly package: BidPackageDef | BidPackageResult;
  readonly status: BidPackageAwardStatus;
  /** Awarded party label. Required when status is `"awarded"` or `"closed"`. */
  readonly awardedTo?: string;
  /** Award date (ISO YYYY-MM-DD). Required when status is `"awarded"` or `"closed"`. */
  readonly awardDate?: string;
  /** Frozen gate record id capturing the award baseline quantities. Mutually exclusive with `baselineLines`. */
  readonly baselineGateId?: string;
  /** Optional baseline revision number for traceability. */
  readonly baselineRevision?: number;
  /** Explicit baseline quantity snapshot. Mutually exclusive with `baselineGateId`. */
  readonly baselineLines?: readonly BidPackageBaselineLine[];
  /** Change orders tracked against this package (quantities & metadata only; never money). */
  readonly changeOrders?: readonly BidPackageChangeOrderInput[];
}

export interface BidPackageLedgerPricingSpec {
  /** Private cost source id (`COST_SOURCE_POINT` or one in `sources` / `extra`). */
  readonly sourceId?: string;
  /** Party reading the cost source (checked for visibility). Required when `sourceId` is set. */
  readonly reader?: ReaderParty;
  /** Optional in-process private cost sources; never stored in the model. */
  readonly sources?: PriceTakeoffOptions["sources"];
  /** Alias for `sources` (matches `GatePricing.extra`). */
  readonly extra?: PriceTakeoffOptions["sources"];
  /** Currency code (e.g. `"USD"`) when supplying explicit contract lump-sum amounts without a rate source. */
  readonly currency?: string;
  /** Optional private lump-sum award amount in minor units when evaluating a single package. */
  readonly awardAmountMinor?: number;
  /** Optional private lump-sum award amounts in minor units, keyed by package id. */
  readonly awardAmountsMinor?: Readonly<Record<string, number>>;
  /** Optional private lump-sum change-order amounts in minor units, keyed by change order id (or `${packageId}:${coId}`). */
  readonly changeOrderAmountsMinor?: Readonly<Record<string, number>>;
}

export interface BidPackageLedgerOptions {
  /** Group live lines by this code system. Absent: inferred from packages, else each element's first code. */
  readonly system?: string;
  /** Scope live model reads to one phase alone. Absent: every phase after Existing. */
  readonly phaseId?: string;
  /** Optional in-memory private pricing configuration; never written to the model. */
  readonly pricing?: BidPackageLedgerPricingSpec;
}

export interface BidPackageQuantityLine {
  readonly key: string;
  readonly work: BidPackageWork;
  readonly system: string | null;
  readonly code: string | null;
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly measure: string;
  readonly unit: string;
  readonly quantity: number;
}

export interface BidPackageDriftLine {
  readonly key: string;
  readonly work: BidPackageWork;
  readonly system: string | null;
  readonly code: string | null;
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly measure: string;
  readonly unit: string;
  readonly revisedQuantity: number;
  readonly liveQuantity: number;
  readonly deltaQuantity: number;
  /** True when pending (proposed) change orders on this line account for `deltaQuantity`. */
  readonly coveredByPending: boolean;
}

export interface BidPackageChangeOrderReferences {
  readonly questionIds: readonly string[];
  readonly determinationIds: readonly string[];
  readonly elementIds: readonly string[];
  /** Referenced ids not found as live records in the current model revision. */
  readonly missingIds: readonly string[];
}

export interface BidPackageUnpricedLine {
  readonly work?: "demolition";
  readonly group: string;
  readonly label: string;
}

export interface BidPackagePricedSection {
  /** Priced total, or `null` when lines exist and none could be priced (never fabricated as $0). */
  readonly total: Money | null;
  readonly pricedLineCount: number;
  readonly unpricedLineCount: number;
  readonly unpricedLines: readonly BidPackageUnpricedLine[];
  readonly coverage: PricingCoverage;
}

export interface BidPackageChangeOrderPricing {
  readonly currency: string;
  readonly ratePriced?: BidPackagePricedSection;
  readonly contractAmount?: Money;
}

export interface BidPackageChangeOrderRecord {
  readonly id: string;
  readonly number: string;
  readonly title: string;
  readonly status: BidPackageChangeOrderStatus;
  readonly date: string;
  readonly reason: string;
  readonly source: "gate_comparison" | "explicit_lines";
  readonly fromGate?: { readonly id: string; readonly label: string; readonly revision: number };
  readonly toGate?: { readonly id: string; readonly label: string; readonly revision: number };
  readonly lines: readonly BidPackageQuantityLine[];
  readonly references: BidPackageChangeOrderReferences;
  readonly pricing?: BidPackageChangeOrderPricing;
}

export interface BidPackageContractPricing {
  readonly currency: string;
  /** Supplied award lump-sum amount, or `null` when not provided for this package. */
  readonly awardAmount: Money | null;
  /** Sum of approved CO lump-sum amounts when all approved COs have amounts, else `null`. */
  readonly approvedChangeOrdersAmount: Money | null;
  /** `awardAmount + approvedChangeOrdersAmount` when both are known, else `null`. */
  readonly revisedContractAmount: Money | null;
  /** Sum of proposed CO lump-sum amounts when all proposed COs have amounts, else `null`. */
  readonly pendingExposureAmount: Money | null;
  readonly unpricedApprovedChangeOrderIds: readonly string[];
  readonly unpricedPendingChangeOrderIds: readonly string[];
}

export interface BidPackageLedgerPricing {
  readonly currency: string;
  readonly source?: {
    readonly id: string;
    readonly partyLabel: string;
    readonly basis: string;
    readonly effectiveDate: string;
  };
  readonly baseline?: BidPackagePricedSection;
  readonly approvedChangeOrders?: BidPackagePricedSection;
  readonly revisedContract?: BidPackagePricedSection;
  readonly pendingChangeOrders?: BidPackagePricedSection;
  readonly unaccountedModelDrift?: BidPackagePricedSection;
  readonly contract?: BidPackageContractPricing;
}

export interface BidPackageLedgerEntry {
  readonly package: BidPackageResult;
  readonly status: BidPackageAwardStatus;
  readonly awardedTo: string | null;
  readonly awardDate: string | null;
  readonly baselineSource: "gate" | "explicit_lines" | "live_model";
  readonly baselineGate?: GateSummary;
  readonly baselineRevision: number | null;
  readonly baselineLines: readonly BidPackageQuantityLine[];
  readonly approvedDeltaLines: readonly BidPackageQuantityLine[];
  readonly revisedLines: readonly BidPackageQuantityLine[];
  readonly pendingDeltaLines: readonly BidPackageQuantityLine[];
  readonly liveModelLines: readonly BidPackageQuantityLine[];
  /** Quantities in the live model differing from `baseline + approved change orders`. */
  readonly unaccountedModelDelta: readonly BidPackageDriftLine[];
  readonly hasScopeDrift: boolean;
  readonly changeOrders: readonly BidPackageChangeOrderRecord[];
  readonly approvedChangeOrders: readonly BidPackageChangeOrderRecord[];
  readonly pendingChangeOrders: readonly BidPackageChangeOrderRecord[];
  readonly rejectedChangeOrders: readonly BidPackageChangeOrderRecord[];
  readonly voidChangeOrders: readonly BidPackageChangeOrderRecord[];
  readonly pricing?: BidPackageLedgerPricing;
}

export interface BidPackageLedgerSummary {
  readonly packageCount: number;
  readonly awardedCount: number;
  readonly biddingCount: number;
  readonly closedCount: number;
  readonly approvedChangeOrderCount: number;
  readonly pendingChangeOrderCount: number;
  readonly rejectedChangeOrderCount: number;
  readonly voidChangeOrderCount: number;
  readonly packagesWithScopeDrift: readonly string[];
}

export interface BidPackageLedgerRollupPricing {
  readonly currency: string;
  readonly sourceId?: string;
  readonly baselineTotal: Money | null;
  readonly approvedChangeOrdersTotal: Money | null;
  readonly revisedContractTotal: Money | null;
  readonly pendingExposureTotal: Money | null;
  readonly unaccountedDriftTotal: Money | null;
  readonly unpricedPackageIds: readonly string[];
  readonly contractAwardTotal?: Money | null;
  readonly contractApprovedChangeOrdersTotal?: Money | null;
  readonly contractRevisedTotal?: Money | null;
  readonly contractPendingExposureTotal?: Money | null;
}

export interface BidPackageLedger {
  readonly packages: readonly BidPackageLedgerEntry[];
  readonly groupedBy: string | null;
  readonly phaseId: string | null;
  readonly modelRevision: number;
  readonly summary: BidPackageLedgerSummary;
  readonly pricing?: BidPackageLedgerRollupPricing;
}

const AWARD_STATUSES = new Set<BidPackageAwardStatus>(["bidding", "awarded", "closed"]);
const CO_STATUSES = new Set<BidPackageChangeOrderStatus>(["proposed", "approved", "rejected", "void"]);
const WORK_KINDS = new Set<BidPackageWork>(["new", "demolition"]);

const LEDGER_OPTION_KEYS = new Set(["system", "phaseId", "pricing"]);
const PRICING_KEYS = new Set([
  "sourceId",
  "reader",
  "sources",
  "extra",
  "currency",
  "awardAmountMinor",
  "awardAmountsMinor",
  "changeOrderAmountsMinor",
]);
const AWARD_KEYS = new Set([
  "package",
  "status",
  "awardedTo",
  "awardDate",
  "baselineGateId",
  "baselineRevision",
  "baselineLines",
  "changeOrders",
]);
const CO_KEYS = new Set([
  "id",
  "number",
  "title",
  "status",
  "date",
  "reason",
  "fromGate",
  "toGate",
  "lines",
  "questionIds",
  "determinationIds",
  "elementIds",
]);
const BASELINE_LINE_KEYS = new Set(["code", "measure", "quantity", "unit", "work", "label", "system"]);
const DELTA_LINE_KEYS = new Set(["code", "measure", "deltaQuantity", "unit", "work", "label", "system"]);

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const QUANTITY_EPS = 1e-9;
const PENDING_COVER_EPS = 1e-6;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyTrimmed(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "" && v.trim() === v;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

/** True only for a real calendar ISO date YYYY-MM-DD (rejects e.g. 2026-02-30 or 2025-02-29). */
export function isCalendarIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function asUnit(code: string): UnitCode | null {
  return unitCandidates(code).find((c) => c === code) ?? null;
}

function validateIdList(value: unknown, where: string, out: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((item) => !isNonEmptyString(item))) {
    out.push(`${where} must be a list of non-empty string ids`);
  }
}

function validateQuantityLine(
  line: unknown,
  where: string,
  kind: "baseline" | "delta",
  out: string[],
): void {
  if (!isRecord(line)) {
    out.push(`${where} must be an object`);
    return;
  }
  const allowed = kind === "baseline" ? BASELINE_LINE_KEYS : DELTA_LINE_KEYS;
  for (const k of Object.keys(line)) {
    if (!allowed.has(k)) out.push(`${where}: unknown key ${k} (known: ${[...allowed].join(", ")})`);
  }
  if (!isNonEmptyString(line.code)) out.push(`${where}: code must be a non-empty string`);
  if (!isNonEmptyString(line.measure)) out.push(`${where}: measure must be a non-empty string`);
  if (kind === "baseline") {
    if (typeof line.quantity !== "number" || !Number.isFinite(line.quantity) || line.quantity < 0) {
      out.push(`${where}: quantity must be a finite number >= 0`);
    }
  } else {
    if (typeof line.deltaQuantity !== "number" || !Number.isFinite(line.deltaQuantity)) {
      out.push(`${where}: deltaQuantity must be a finite number`);
    }
  }
  if (!isNonEmptyString(line.unit) || asUnit(line.unit) === null) {
    out.push(`${where}: unit must be a recognized unit code (such as "m", "m2", "m3", "ea", "ft")`);
  }
  if (line.work !== undefined && (typeof line.work !== "string" || !WORK_KINDS.has(line.work as BidPackageWork))) {
    out.push(`${where}: work must be "new" or "demolition"`);
  }
  if (line.label !== undefined && typeof line.label !== "string") {
    out.push(`${where}: label must be a string`);
  }
  if (line.system !== undefined && !isNonEmptyString(line.system)) {
    out.push(`${where}: system must be a non-empty string`);
  }
}

/** Validate bid package award records, change orders, and options. Empty list means valid. */
export function bidPackageLedgerProblems(awards: unknown, options: unknown = {}): string[] {
  const out: string[] = [];

  if (!isRecord(options)) {
    out.push("options must be an object");
  } else {
    for (const k of Object.keys(options)) {
      if (!LEDGER_OPTION_KEYS.has(k)) {
        out.push(`unknown option ${k} (known: ${[...LEDGER_OPTION_KEYS].join(", ")})`);
      }
    }
    if (options.system !== undefined && !isNonEmptyString(options.system)) {
      out.push("option system must be a non-empty string");
    }
    if (options.phaseId !== undefined && !isNonEmptyString(options.phaseId)) {
      out.push("option phaseId must be a non-empty string");
    }
  }

  if (!Array.isArray(awards)) {
    out.push("awards must be a list of { package, status, awardedTo?, awardDate?, baselineGateId?, baselineLines?, changeOrders? }");
    return out;
  }

  const seenPkgIds = new Set<string>();
  const coIdsByPkg = new Map<string, Set<string>>();
  const coIdOwners = new Map<string, string[]>();

  for (let i = 0; i < awards.length; i++) {
    const entry: unknown = awards[i];
    const where = `award ${i + 1}`;
    if (!isRecord(entry)) {
      out.push(`${where} must be an object`);
      continue;
    }
    for (const k of Object.keys(entry)) {
      if (!AWARD_KEYS.has(k)) {
        out.push(`${where}: unknown key ${k} (known: ${[...AWARD_KEYS].join(", ")})`);
      }
    }

    const pkgProblems = singleBidPackageProblems(entry.package, {});
    for (const p of pkgProblems) out.push(`${where}: ${p}`);

    const pkgId = isRecord(entry.package) && typeof entry.package.id === "string" && entry.package.id.trim() !== ""
      ? entry.package.id
      : null;
    const pkgLabel = pkgId !== null ? `package ${pkgId}` : where;
    if (pkgId !== null) {
      if (seenPkgIds.has(pkgId)) out.push(`${pkgLabel}: duplicate package id ${pkgId}`);
      else seenPkgIds.add(pkgId);
    }

    const status = entry.status;
    if (typeof status !== "string" || !AWARD_STATUSES.has(status as BidPackageAwardStatus)) {
      out.push(`${pkgLabel}: status must be "bidding", "awarded", or "closed"`);
    }
    if (entry.awardedTo !== undefined && !isNonEmptyString(entry.awardedTo)) {
      out.push(`${pkgLabel}: awardedTo must be a non-empty string`);
    }
    if (entry.awardDate !== undefined && !isCalendarIsoDate(entry.awardDate)) {
      out.push(`${pkgLabel}: awardDate must be a valid ISO calendar date YYYY-MM-DD`);
    }
    if (status === "awarded" || status === "closed") {
      if (!isNonEmptyString(entry.awardedTo)) {
        out.push(`${pkgLabel}: awardedTo is required when status is "${status}"`);
      }
      if (!isCalendarIsoDate(entry.awardDate)) {
        out.push(`${pkgLabel}: awardDate (valid YYYY-MM-DD) is required when status is "${status}"`);
      }
    }

    if (entry.baselineGateId !== undefined && !isNonEmptyTrimmed(entry.baselineGateId)) {
      out.push(`${pkgLabel}: baselineGateId must be a non-empty string without surrounding spaces`);
    }
    if (entry.baselineRevision !== undefined && (typeof entry.baselineRevision !== "number" || !Number.isSafeInteger(entry.baselineRevision) || entry.baselineRevision < 0)) {
      out.push(`${pkgLabel}: baselineRevision must be a non-negative integer`);
    }
    if (entry.baselineGateId !== undefined && entry.baselineLines !== undefined) {
      out.push(`${pkgLabel}: pass either baselineGateId or baselineLines, not both`);
    }
    if (entry.baselineLines !== undefined) {
      if (!Array.isArray(entry.baselineLines)) {
        out.push(`${pkgLabel}: baselineLines must be a list of { code, measure, quantity, unit, work?, label?, system? }`);
      } else {
        for (let b = 0; b < entry.baselineLines.length; b++) {
          validateQuantityLine(entry.baselineLines[b], `${pkgLabel} baselineLines[${b}]`, "baseline", out);
        }
      }
    }

    const coIdSet = new Set<string>();
    const coNumberSet = new Set<string>();
    if (pkgId !== null) coIdsByPkg.set(pkgId, coIdSet);

    if (entry.changeOrders !== undefined) {
      if (!Array.isArray(entry.changeOrders)) {
        out.push(`${pkgLabel}: changeOrders must be a list of change order objects`);
      } else {
        for (let c = 0; c < entry.changeOrders.length; c++) {
          const co: unknown = entry.changeOrders[c];
          const coWhere = `${pkgLabel} changeOrder ${c + 1}`;
          if (!isRecord(co)) {
            out.push(`${coWhere} must be an object`);
            continue;
          }
          for (const k of Object.keys(co)) {
            if (!CO_KEYS.has(k)) {
              out.push(`${coWhere}: unknown key ${k} (known: ${[...CO_KEYS].join(", ")})`);
            }
          }
          const coId = co.id;
          if (!isNonEmptyTrimmed(coId)) {
            out.push(`${coWhere}: id must be a non-empty string without surrounding spaces`);
          } else if (coIdSet.has(coId)) {
            out.push(`${pkgLabel}: duplicate change order id "${coId}"`);
          } else {
            coIdSet.add(coId);
            if (pkgId !== null) {
              const owners = coIdOwners.get(coId);
              if (owners) owners.push(pkgId);
              else coIdOwners.set(coId, [pkgId]);
            }
          }

          const coNum = co.number;
          if (!isNonEmptyTrimmed(coNum)) {
            out.push(`${coWhere}: number must be a non-empty string without surrounding spaces`);
          } else {
            const norm = coNum.toLowerCase();
            if (coNumberSet.has(norm)) {
              out.push(`${pkgLabel}: duplicate change order number "${coNum}"`);
            } else {
              coNumberSet.add(norm);
            }
          }

          const coLabel = isNonEmptyTrimmed(coId) ? `${pkgLabel} changeOrder ${coId}` : coWhere;
          if (!isNonEmptyString(co.title)) out.push(`${coLabel}: title must be a non-empty string`);
          if (typeof co.status !== "string" || !CO_STATUSES.has(co.status as BidPackageChangeOrderStatus)) {
            out.push(`${coLabel}: status must be "proposed", "approved", "rejected", or "void"`);
          }
          if (!isCalendarIsoDate(co.date)) {
            out.push(`${coLabel}: date must be a valid ISO calendar date YYYY-MM-DD`);
          }
          if (!isNonEmptyString(co.reason)) out.push(`${coLabel}: reason must be a non-empty string`);

          const hasFrom = co.fromGate !== undefined;
          const hasTo = co.toGate !== undefined;
          const hasLines = co.lines !== undefined;
          if (hasFrom || hasTo) {
            if (!isNonEmptyTrimmed(co.fromGate) || !isNonEmptyTrimmed(co.toGate)) {
              out.push(`${coLabel}: gate-backed change orders need both fromGate and toGate as non-empty gate ids`);
            } else if (co.fromGate === co.toGate) {
              out.push(`${coLabel}: fromGate and toGate must name two different gates (both are "${co.fromGate}")`);
            }
            if (hasLines) {
              out.push(`${coLabel}: provide either fromGate/toGate or explicit lines, not both`);
            }
          } else if (!hasLines) {
            out.push(`${coLabel}: provide either fromGate/toGate or explicit lines`);
          } else if (!Array.isArray(co.lines)) {
            out.push(`${coLabel}: lines must be a list of { code, measure, deltaQuantity, unit, work?, label?, system? }`);
          } else {
            for (let l = 0; l < co.lines.length; l++) {
              validateQuantityLine(co.lines[l], `${coLabel} lines[${l}]`, "delta", out);
            }
          }

          validateIdList(co.questionIds, `${coLabel}: questionIds`, out);
          validateIdList(co.determinationIds, `${coLabel}: determinationIds`, out);
          validateIdList(co.elementIds, `${coLabel}: elementIds`, out);
        }
      }
    }
  }

  if (isRecord(options) && options.pricing !== undefined) {
    const p = options.pricing;
    if (!isRecord(p)) {
      out.push("option pricing must be an object { sourceId?, reader?, sources?, extra?, currency?, awardAmountMinor?, awardAmountsMinor?, changeOrderAmountsMinor? }");
    } else {
      for (const k of Object.keys(p)) {
        if (!PRICING_KEYS.has(k)) {
          out.push(`option pricing: unknown key ${k} (known: ${[...PRICING_KEYS].join(", ")})`);
        }
      }
      const hasRateSource = p.sourceId !== undefined || p.reader !== undefined;
      if (hasRateSource) {
        if (!isNonEmptyTrimmed(p.sourceId)) out.push("option pricing.sourceId must be a non-empty string");
        if (!isNonEmptyTrimmed(p.reader)) out.push("option pricing.reader must be a non-empty string");
      }
      if (p.sources !== undefined && p.extra !== undefined) {
        out.push("option pricing: pass sources or extra, not both");
      }
      if (p.sources !== undefined && !Array.isArray(p.sources)) {
        out.push("option pricing.sources must be a list of cost sources");
      }
      if (p.extra !== undefined && !Array.isArray(p.extra)) {
        out.push("option pricing.extra must be a list of cost sources");
      }
      if (p.currency !== undefined && !isNonEmptyTrimmed(p.currency)) {
        out.push("option pricing.currency must be a non-empty currency code string (such as \"USD\")");
      }

      const hasContractAmounts =
        p.awardAmountMinor !== undefined ||
        p.awardAmountsMinor !== undefined ||
        p.changeOrderAmountsMinor !== undefined;

      if (!hasRateSource && !hasContractAmounts) {
        out.push("option pricing must supply sourceId + reader and/or private contract amounts (awardAmountMinor, awardAmountsMinor, or changeOrderAmountsMinor)");
      }
      if (hasContractAmounts && !hasRateSource && !isNonEmptyTrimmed(p.currency)) {
        out.push("option pricing.currency is required when supplying contract amounts without sourceId");
      }
      if (p.awardAmountMinor !== undefined) {
        if (typeof p.awardAmountMinor !== "number" || !Number.isSafeInteger(p.awardAmountMinor)) {
          out.push("option pricing.awardAmountMinor must be a finite safe integer in minor units");
        }
        if (p.awardAmountsMinor !== undefined) {
          out.push("option pricing: pass awardAmountMinor or awardAmountsMinor, not both");
        }
        if (awards.length !== 1) {
          out.push("option pricing.awardAmountMinor can only be used with a single package; use awardAmountsMinor keyed by package id");
        }
      }
      if (p.awardAmountsMinor !== undefined) {
        if (!isRecord(p.awardAmountsMinor)) {
          out.push("option pricing.awardAmountsMinor must be an object mapping package ids to integer minor units");
        } else {
          for (const [pkgId, amount] of Object.entries(p.awardAmountsMinor)) {
            if (!seenPkgIds.has(pkgId)) {
              out.push(`option pricing.awardAmountsMinor references unknown package id "${pkgId}"`);
            }
            if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
              out.push(`option pricing.awardAmountsMinor["${pkgId}"] must be a finite safe integer in minor units`);
            }
          }
        }
      }
      if (p.changeOrderAmountsMinor !== undefined) {
        if (!isRecord(p.changeOrderAmountsMinor)) {
          out.push("option pricing.changeOrderAmountsMinor must be an object mapping change order ids to integer minor units");
        } else {
          for (const [coKey, amount] of Object.entries(p.changeOrderAmountsMinor)) {
            if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
              out.push(`option pricing.changeOrderAmountsMinor["${coKey}"] must be a finite safe integer in minor units`);
            }
            const owners = coIdOwners.get(coKey);
            if (owners && owners.length === 1) continue;
            if (owners && owners.length > 1) {
              out.push(`option pricing.changeOrderAmountsMinor["${coKey}"] is ambiguous across packages ${owners.join(", ")}; key by "<packageId>:${coKey}" instead`);
              continue;
            }
            const sep = coKey.indexOf(":");
            if (sep > 0) {
              const pId = coKey.slice(0, sep);
              const cId = coKey.slice(sep + 1);
              if (coIdsByPkg.get(pId)?.has(cId)) continue;
            }
            out.push(`option pricing.changeOrderAmountsMinor references unknown change order id "${coKey}"`);
          }
        }
      }
    }
  }

  return out;
}

function lineKey(work: BidPackageWork, groupKey: string, measure: string): string {
  return `${work}\u0000${groupKey}\u0000${measure}`;
}

function parseGroupCode(groupKey: string, preferredSystem: string | null): { readonly system: string | null; readonly code: string | null } {
  if (!groupKey.startsWith("code:")) return { system: null, code: null };
  const rest = groupKey.slice("code:".length);
  if (preferredSystem !== null && rest.startsWith(`${preferredSystem}:`)) {
    return { system: preferredSystem, code: rest.slice(preferredSystem.length + 1) };
  }
  const lastColon = rest.lastIndexOf(":");
  if (lastColon <= 0) return { system: null, code: null };
  return { system: rest.slice(0, lastColon), code: rest.slice(lastColon + 1) };
}

function convertQuantity(value: number, fromUnit: string, toUnit: string, context: string): number {
  if (fromUnit === toUnit) return value;
  const from = asUnit(fromUnit);
  const to = asUnit(toUnit);
  if (!from || !to) {
    throw new Error(`${context}: cannot convert from unit "${fromUnit}" to "${toUnit}".`);
  }
  try {
    return convert(value, from, to);
  } catch {
    throw new Error(`${context}: incompatible units "${fromUnit}" and "${toUnit}".`);
  }
}

class QuantityAccumulator {
  private readonly rows = new Map<string, {
    readonly key: string;
    readonly work: BidPackageWork;
    readonly system: string | null;
    readonly code: string | null;
    readonly groupKey: string;
    readonly groupLabel: string;
    readonly measure: string;
    readonly unit: string;
    quantity: number;
  }>();

  add(line: Omit<BidPackageQuantityLine, "key">, context: string): void {
    const key = lineKey(line.work, line.groupKey, line.measure);
    const existing = this.rows.get(key);
    if (!existing) {
      this.rows.set(key, { ...line, key });
      return;
    }
    const delta = convertQuantity(line.quantity, line.unit, existing.unit, context);
    existing.quantity += delta;
  }

  lines(dropZero = false): BidPackageQuantityLine[] {
    return [...this.rows.values()]
      .filter((r) => !dropZero || Math.abs(r.quantity) > QUANTITY_EPS)
      .map((r) => ({ ...r, quantity: Math.abs(r.quantity) <= QUANTITY_EPS ? 0 : r.quantity }))
      .sort(
        (a, b) =>
          a.groupLabel.localeCompare(b.groupLabel) ||
          a.measure.localeCompare(b.measure) ||
          (a.work === b.work ? 0 : a.work === "new" ? -1 : 1) ||
          a.key.localeCompare(b.key),
      );
  }
}

function collapseSplitLines(lines: readonly BidPackageLine[], preferredSystem: string | null): BidPackageQuantityLine[] {
  const acc = new QuantityAccumulator();
  for (const l of lines) {
    const parsed = parseGroupCode(l.groupKey, preferredSystem);
    acc.add(
      {
        work: l.work,
        system: parsed.system,
        code: parsed.code,
        groupKey: l.groupKey,
        groupLabel: l.groupLabel,
        measure: l.measure,
        unit: l.unit,
        quantity: l.value,
      },
      `live line ${l.groupLabel} (${l.measure})`,
    );
  }
  return acc.lines();
}

function gateById(elements: Readonly<Record<string, BimElement>>, id: string): GateElement {
  const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
  if (!isLiveElement(el)) throw new Error(`Bid package ledger: there is no gate "${id}" in this model.`);
  if (el.id !== id || !isGateRecord(el)) {
    throw new Error(
      el.kind === GATE_KIND
        ? `Bid package ledger: gate "${id}" is damaged.`
        : `Bid package ledger: "${id}" is a ${el.kind} record, not a gate.`,
    );
  }
  if (!gateIntact(el)) {
    throw new Error(`Bid package ledger: gate "${id}" no longer matches the digest it was frozen with, so its totals cannot be trusted.`);
  }
  return el;
}

function matchesPackageCode(groupKey: string, pkg: BidPackageResult): { readonly matched: boolean; readonly code: string | null } {
  if (pkg.system === null || pkg.codes.length === 0) return { matched: false, code: null };
  const prefix = `code:${pkg.system}:`;
  if (!groupKey.startsWith(prefix)) return { matched: false, code: null };
  const code = groupKey.slice(prefix.length);
  return { matched: pkg.codes.some((p) => code.startsWith(p)), code };
}

function requirePackageCodesForGate(pkg: BidPackageResult, what: string): void {
  if (pkg.system === null || pkg.codes.length === 0) {
    throw new Error(
      `Bid package ledger: package ${pkg.id} uses ${what}, which requires classification system and codes on the package to filter frozen gate totals.`,
    );
  }
}

function gateLinesForPackage(lines: readonly GateQuantityLine[], pkg: BidPackageResult): BidPackageQuantityLine[] {
  const acc = new QuantityAccumulator();
  for (const l of lines) {
    const m = matchesPackageCode(l.group, pkg);
    if (!m.matched) continue;
    acc.add(
      {
        work: "new",
        system: pkg.system,
        code: m.code,
        groupKey: l.group,
        groupLabel: l.label,
        measure: l.measure,
        unit: l.unit,
        quantity: l.total,
      },
      `package ${pkg.id} gate baseline ${l.label} (${l.measure})`,
    );
  }
  return acc.lines();
}

function explicitLinesToQuantityLines(
  lines: readonly (BidPackageBaselineLine | BidPackageDeltaLineInput)[],
  pkg: BidPackageResult,
  fallbackSystem: string | null,
  kind: "baseline" | "delta",
  context: string,
): BidPackageQuantityLine[] {
  const acc = new QuantityAccumulator();
  for (const l of lines) {
    const sys = l.system ?? pkg.system ?? fallbackSystem;
    const code = l.code.trim();
    const groupKey = sys !== null ? `code:${sys}:${code}` : code;
    const groupLabel = l.label !== undefined && l.label.trim() !== "" ? l.label.trim() : code;
    const quantity = kind === "baseline" ? (l as BidPackageBaselineLine).quantity : (l as BidPackageDeltaLineInput).deltaQuantity;
    acc.add(
      {
        work: l.work ?? "new",
        system: sys,
        code,
        groupKey,
        groupLabel,
        measure: l.measure,
        unit: l.unit,
        quantity,
      },
      `${context} ${groupLabel} (${l.measure})`,
    );
  }
  return acc.lines();
}

function checkReferences(
  elements: Readonly<Record<string, BimElement>>,
  co: BidPackageChangeOrderInput,
): BidPackageChangeOrderReferences {
  const questionIds = [...new Set(co.questionIds ?? [])].sort();
  const determinationIds = [...new Set(co.determinationIds ?? [])].sort();
  const elementIds = [...new Set(co.elementIds ?? [])].sort();
  const missing = new Set<string>();
  for (const id of [...questionIds, ...determinationIds, ...elementIds]) {
    const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
    if (!isLiveElement(el)) missing.add(id);
  }
  return { questionIds, determinationIds, elementIds, missingIds: [...missing].sort() };
}

function priceQuantitySection(
  lines: readonly BidPackageQuantityLine[],
  set: PackSet,
  sourceId: string,
  reader: ReaderParty,
  extra: PriceTakeoffOptions["sources"],
  currency: string,
): BidPackagePricedSection {
  if (lines.length === 0) {
    return {
      total: zeroMoney(currency),
      pricedLineCount: 0,
      unpricedLineCount: 0,
      unpricedLines: [],
      coverage: pricingCoverage(0, 0),
    };
  }

  // Group sibling measures per (work, groupKey) so an element priced by one measure
  // (e.g. length) does not falsely flag its other measures (area/volume) as unpriced.
  const measuresByGroup = new Map<string, Set<string>>();
  for (const l of lines) {
    const gk = `${l.work}\u0000${l.groupKey}`;
    let mset = measuresByGroup.get(gk);
    if (!mset) measuresByGroup.set(gk, (mset = new Set()));
    mset.add(l.measure);
  }

  const deltas: QuantityDeltaEvidence[] = lines.map((l) => {
    const gk = `${l.work}\u0000${l.groupKey}`;
    const others = [...(measuresByGroup.get(gk) ?? [])].filter((m) => m !== l.measure);
    return {
      ...(l.work === "demolition" ? { work: "demolition" as const } : {}),
      group: l.groupKey,
      measure: l.measure,
      delta: l.quantity,
      unit: l.unit,
      label: l.groupLabel,
      classId: null,
      ...(l.system !== null && l.code !== null ? { classification: { system: l.system, code: l.code } } : {}),
      ...(others.length > 0 ? { alsoMeasured: others } : {}),
    };
  });

  const priced = priceQuantityDeltas(deltas, set, sourceId, reader, extra ?? []);
  const seenUnpriced = new Set<string>();
  const unpricedLines: BidPackageUnpricedLine[] = [];
  for (const u of priced.noRate) {
    const k = `${u.work ?? "new"}\u0000${u.group}`;
    if (seenUnpriced.has(k)) continue;
    seenUnpriced.add(k);
    unpricedLines.push(u);
  }
  const coverage = pricingCoverage(priced.lines.length, unpricedLines.length);
  return {
    total: priced.lines.length === 0 && unpricedLines.length > 0 ? null : priced.total,
    pricedLineCount: priced.lines.length,
    unpricedLineCount: unpricedLines.length,
    unpricedLines,
    coverage,
  };
}

function sumNullableMoney(values: readonly (Money | null | undefined)[], currency: string): Money | null {
  let acc = zeroMoney(currency);
  let sawAny = false;
  for (const v of values) {
    if (v === undefined) continue;
    if (v === null) return null;
    acc = addMoney(acc, v);
    sawAny = true;
  }
  return sawAny ? acc : zeroMoney(currency);
}

/**
 * Evaluate award baselines, change orders (approved, pending, rejected, void),
 * revised contract quantities, live-model scope drift (`unaccountedModelDelta`),
 * and optional private in-memory pricing across one or more bid packages.
 *
 * Pure read: never mutates the model and never stores money.
 */
export function bidPackageLedger(
  model: ModelState,
  awards: readonly BidPackageAwardInput[],
  options: BidPackageLedgerOptions = {},
): BidPackageLedger {
  const problems = bidPackageLedgerProblems(awards, options);
  if (problems.length > 0) throw new Error(`Bid package ledger: ${problems.join("; ")}.`);

  return withPackSet(modelPackSet(model.modelId), () => {
    const set = activePackSet();
    const defs = awards.map((a) => extractBidPackageDef(a.package, false));
    const splitOptions = {
      ...(options.system !== undefined ? { system: options.system } : {}),
      ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
    };
    const split = bidPackageSplit(model, defs, splitOptions);

    // Resolve and authorize private pricing up front (fail-closed before iterating packages).
    const pricingSpec = options.pricing;
    const rateSources = pricingSpec?.sources ?? pricingSpec?.extra ?? [];
    const rateSource =
      pricingSpec?.sourceId !== undefined && pricingSpec.reader !== undefined
        ? costSourceFor(set, pricingSpec.sourceId, pricingSpec.reader, rateSources)
        : null;
    if (rateSource !== null && pricingSpec?.currency !== undefined && pricingSpec.currency !== rateSource.currency) {
      throw new Error(
        `Bid package ledger: pricing.currency (${pricingSpec.currency}) disagrees with price list "${rateSource.id}" currency (${rateSource.currency}).`,
      );
    }
    const currency = rateSource?.currency ?? pricingSpec?.currency ?? null;
    const hasContractAmounts =
      pricingSpec !== undefined &&
      (pricingSpec.awardAmountMinor !== undefined ||
        pricingSpec.awardAmountsMinor !== undefined ||
        pricingSpec.changeOrderAmountsMinor !== undefined);

    const resolveCoContractMinor = (pkgId: string, coId: string): number | undefined => {
      const map = pricingSpec?.changeOrderAmountsMinor;
      if (!map) return undefined;
      const scoped = `${pkgId}:${coId}`;
      if (Object.hasOwn(map, scoped)) return map[scoped];
      if (Object.hasOwn(map, coId)) return map[coId];
      return undefined;
    };

    const entries: BidPackageLedgerEntry[] = [];
    for (let i = 0; i < awards.length; i++) {
      const award = awards[i] as BidPackageAwardInput;
      const rawPkg = split.packages[i];
      if (!rawPkg) throw new Error(`Bid package ledger: package ${i + 1} was not split.`);
      const origShared = [...new Set(award.package.allowSharedWith ?? [])].sort();
      const pkg: BidPackageResult = origShared.length > 0 ? { ...rawPkg, allowSharedWith: origShared } : rawPkg;
      const preferredSystem = pkg.system ?? split.groupedBy;

      const liveModelLines = collapseSplitLines(pkg.lines, preferredSystem);

      // 1. Baseline quantities (frozen gate, explicit snapshot, or live model split).
      let baselineSource: "gate" | "explicit_lines" | "live_model";
      let baselineGate: GateSummary | undefined;
      let baselineRevision: number | null = award.baselineRevision ?? null;
      let baselineLines: BidPackageQuantityLine[];

      if (award.baselineGateId !== undefined) {
        requirePackageCodesForGate(pkg, `baselineGateId "${award.baselineGateId}"`);
        const gateEl = gateById(model.elements, award.baselineGateId);
        baselineSource = "gate";
        baselineGate = gateSummary(gateEl);
        baselineRevision = baselineRevision ?? gateEl.gate.revision;
        baselineLines = gateLinesForPackage(gateEl.gate.totals.quantities.lines, pkg);
      } else if (award.baselineLines !== undefined) {
        baselineSource = "explicit_lines";
        baselineLines = explicitLinesToQuantityLines(
          award.baselineLines,
          pkg,
          split.groupedBy,
          "baseline",
          `package ${pkg.id} baseline`,
        );
      } else {
        baselineSource = "live_model";
        baselineRevision = baselineRevision ?? model.revision;
        baselineLines = liveModelLines;
      }

      // 2. Resolve change orders (reusing compareGateRecords for gate-backed COs).
      const approvedAcc = new QuantityAccumulator();
      const pendingAcc = new QuantityAccumulator();
      const changeOrders: BidPackageChangeOrderRecord[] = [];

      for (const co of award.changeOrders ?? []) {
        let coLines: BidPackageQuantityLine[];
        let source: "gate_comparison" | "explicit_lines";
        let fromGateSummary: { readonly id: string; readonly label: string; readonly revision: number } | undefined;
        let toGateSummary: { readonly id: string; readonly label: string; readonly revision: number } | undefined;

        if (co.fromGate !== undefined && co.toGate !== undefined) {
          requirePackageCodesForGate(pkg, `gate-backed change order "${co.id}"`);
          const cmp = compareGateRecords(model.elements, co.fromGate, co.toGate, undefined, set);
          if ("refused" in cmp) {
            throw new Error(`Bid package ledger: package ${pkg.id} change order ${co.id}: ${cmp.refused}.`);
          }
          source = "gate_comparison";
          fromGateSummary = { id: cmp.from.id, label: cmp.from.label, revision: cmp.from.revision };
          toGateSummary = { id: cmp.to.id, label: cmp.to.label, revision: cmp.to.revision };
          const coAcc = new QuantityAccumulator();
          for (const ch of cmp.lines) {
            const m = matchesPackageCode(ch.group, pkg);
            if (!m.matched) continue;
            coAcc.add(
              {
                work: "new",
                system: pkg.system,
                code: m.code,
                groupKey: ch.group,
                groupLabel: ch.label,
                measure: ch.measure,
                unit: ch.unit,
                quantity: ch.delta,
              },
              `package ${pkg.id} change order ${co.id} ${ch.label} (${ch.measure})`,
            );
          }
          coLines = coAcc.lines(true);
        } else {
          source = "explicit_lines";
          coLines = explicitLinesToQuantityLines(
            co.lines ?? [],
            pkg,
            split.groupedBy,
            "delta",
            `package ${pkg.id} change order ${co.id}`,
          );
        }

        if (co.status === "approved") {
          for (const l of coLines) approvedAcc.add(l, `package ${pkg.id} approved CO ${co.id}`);
        } else if (co.status === "proposed") {
          for (const l of coLines) pendingAcc.add(l, `package ${pkg.id} proposed CO ${co.id}`);
        }
        // Rejected and void COs are tracked separately and NEVER added to approved or pending totals!

        let coPricing: BidPackageChangeOrderPricing | undefined;
        if (pricingSpec !== undefined && currency !== null) {
          const ratePriced =
            rateSource !== null
              ? priceQuantitySection(coLines, set, rateSource.id, pricingSpec.reader as ReaderParty, rateSources, currency)
              : undefined;
          const minor = resolveCoContractMinor(pkg.id, co.id);
          const contractAmount = minor !== undefined ? { minor, currency } : undefined;
          coPricing = {
            currency,
            ...(ratePriced !== undefined ? { ratePriced } : {}),
            ...(contractAmount !== undefined ? { contractAmount } : {}),
          };
        }

        changeOrders.push({
          id: co.id,
          number: co.number,
          title: co.title,
          status: co.status,
          date: co.date,
          reason: co.reason,
          source,
          ...(fromGateSummary !== undefined ? { fromGate: fromGateSummary } : {}),
          ...(toGateSummary !== undefined ? { toGate: toGateSummary } : {}),
          lines: coLines,
          references: checkReferences(model.elements, co),
          ...(coPricing !== undefined ? { pricing: coPricing } : {}),
        });
      }

      const approvedDeltaLines = approvedAcc.lines(true);
      const pendingDeltaLines = pendingAcc.lines(true);

      // 3. Revised contract quantities = baseline + approved COs ONLY.
      const revisedAcc = new QuantityAccumulator();
      for (const l of baselineLines) revisedAcc.add(l, `package ${pkg.id} baseline`);
      for (const l of approvedDeltaLines) revisedAcc.add(l, `package ${pkg.id} approved delta`);
      const revisedLines = revisedAcc.lines();

      // 4. Live model drift check: liveModelLines - revisedLines.
      const liveByKey = new Map(liveModelLines.map((l) => [l.key, l] as const));
      const revisedByKey = new Map(revisedLines.map((l) => [l.key, l] as const));
      const pendingByKey = new Map(pendingDeltaLines.map((l) => [l.key, l] as const));
      const unaccountedModelDelta: BidPackageDriftLine[] = [];

      for (const key of new Set([...liveByKey.keys(), ...revisedByKey.keys()])) {
        const live = liveByKey.get(key);
        const rev = revisedByKey.get(key);
        const ref = live ?? rev;
        if (!ref) continue;
        const unit = ref.unit;
        const liveQty = live ? live.quantity : 0;
        const revQty = rev ? convertQuantity(rev.quantity, rev.unit, unit, `package ${pkg.id} drift check ${ref.groupLabel} (${ref.measure})`) : 0;
        const delta = liveQty - revQty;
        if (Math.abs(delta) <= QUANTITY_EPS) continue;

        const pend = pendingByKey.get(key);
        let coveredByPending = false;
        if (pend !== undefined) {
          const pendQty = convertQuantity(pend.quantity, pend.unit, unit, `package ${pkg.id} pending check ${ref.groupLabel} (${ref.measure})`);
          coveredByPending = Math.abs(pendQty - delta) <= PENDING_COVER_EPS;
        }
        unaccountedModelDelta.push({
          key: ref.key,
          work: ref.work,
          system: ref.system,
          code: ref.code,
          groupKey: ref.groupKey,
          groupLabel: ref.groupLabel,
          measure: ref.measure,
          unit,
          revisedQuantity: revQty,
          liveQuantity: liveQty,
          deltaQuantity: delta,
          coveredByPending,
        });
      }
      unaccountedModelDelta.sort(
        (a, b) =>
          a.groupLabel.localeCompare(b.groupLabel) ||
          a.measure.localeCompare(b.measure) ||
          (a.work === b.work ? 0 : a.work === "new" ? -1 : 1) ||
          a.key.localeCompare(b.key),
      );

      const approvedChangeOrders = changeOrders.filter((c) => c.status === "approved");
      const pendingChangeOrders = changeOrders.filter((c) => c.status === "proposed");
      const rejectedChangeOrders = changeOrders.filter((c) => c.status === "rejected");
      const voidChangeOrders = changeOrders.filter((c) => c.status === "void");

      // 5. Optional in-memory private pricing per package.
      let entryPricing: BidPackageLedgerPricing | undefined;
      if (pricingSpec !== undefined && currency !== null) {
        let rateSections:
          | {
              readonly source: NonNullable<BidPackageLedgerPricing["source"]>;
              readonly baseline: BidPackagePricedSection;
              readonly approvedChangeOrders: BidPackagePricedSection;
              readonly revisedContract: BidPackagePricedSection;
              readonly pendingChangeOrders: BidPackagePricedSection;
              readonly unaccountedModelDrift: BidPackagePricedSection;
            }
          | undefined;

        if (rateSource !== null) {
          const reader = pricingSpec.reader as ReaderParty;
          const driftAsQtyLines: BidPackageQuantityLine[] = unaccountedModelDelta.map((d) => ({
            key: d.key,
            work: d.work,
            system: d.system,
            code: d.code,
            groupKey: d.groupKey,
            groupLabel: d.groupLabel,
            measure: d.measure,
            unit: d.unit,
            quantity: d.deltaQuantity,
          }));
          rateSections = {
            source: {
              id: rateSource.id,
              partyLabel: rateSource.party.label,
              basis: rateSource.basis,
              effectiveDate: rateSource.effectiveDate,
            },
            baseline: priceQuantitySection(baselineLines, set, rateSource.id, reader, rateSources, currency),
            approvedChangeOrders: priceQuantitySection(approvedDeltaLines, set, rateSource.id, reader, rateSources, currency),
            revisedContract: priceQuantitySection(revisedLines, set, rateSource.id, reader, rateSources, currency),
            pendingChangeOrders: priceQuantitySection(pendingDeltaLines, set, rateSource.id, reader, rateSources, currency),
            unaccountedModelDrift: priceQuantitySection(driftAsQtyLines, set, rateSource.id, reader, rateSources, currency),
          };
        }

        let contract: BidPackageContractPricing | undefined;
        if (hasContractAmounts) {
          const awardMinor =
            pricingSpec.awardAmountMinor !== undefined
              ? pricingSpec.awardAmountMinor
              : pricingSpec.awardAmountsMinor !== undefined && Object.hasOwn(pricingSpec.awardAmountsMinor, pkg.id)
                ? pricingSpec.awardAmountsMinor[pkg.id]
                : undefined;
          const awardAmount: Money | null = awardMinor !== undefined ? { minor: awardMinor, currency } : null;

          const unpricedApproved: string[] = [];
          let approvedSum = zeroMoney(currency);
          for (const co of approvedChangeOrders) {
            const m = resolveCoContractMinor(pkg.id, co.id);
            if (m === undefined) unpricedApproved.push(co.id);
            else approvedSum = addMoney(approvedSum, { minor: m, currency });
          }
          const approvedChangeOrdersAmount: Money | null = unpricedApproved.length === 0 ? approvedSum : null;
          const revisedContractAmount: Money | null =
            awardAmount !== null && approvedChangeOrdersAmount !== null
              ? addMoney(awardAmount, approvedChangeOrdersAmount)
              : null;

          const unpricedPending: string[] = [];
          let pendingSum = zeroMoney(currency);
          for (const co of pendingChangeOrders) {
            const m = resolveCoContractMinor(pkg.id, co.id);
            if (m === undefined) unpricedPending.push(co.id);
            else pendingSum = addMoney(pendingSum, { minor: m, currency });
          }
          const pendingExposureAmount: Money | null = unpricedPending.length === 0 ? pendingSum : null;

          contract = {
            currency,
            awardAmount,
            approvedChangeOrdersAmount,
            revisedContractAmount,
            pendingExposureAmount,
            unpricedApprovedChangeOrderIds: unpricedApproved,
            unpricedPendingChangeOrderIds: unpricedPending,
          };
        }

        entryPricing = {
          currency,
          ...(rateSections !== undefined ? rateSections : {}),
          ...(contract !== undefined ? { contract } : {}),
        };
      }

      entries.push({
        package: pkg,
        status: award.status,
        awardedTo: award.awardedTo !== undefined ? award.awardedTo.trim() : null,
        awardDate: award.awardDate ?? null,
        baselineSource,
        ...(baselineGate !== undefined ? { baselineGate } : {}),
        baselineRevision,
        baselineLines,
        approvedDeltaLines,
        revisedLines,
        pendingDeltaLines,
        liveModelLines,
        unaccountedModelDelta,
        hasScopeDrift: unaccountedModelDelta.length > 0,
        changeOrders,
        approvedChangeOrders,
        pendingChangeOrders,
        rejectedChangeOrders,
        voidChangeOrders,
        ...(entryPricing !== undefined ? { pricing: entryPricing } : {}),
      });
    }

    const summary: BidPackageLedgerSummary = {
      packageCount: entries.length,
      awardedCount: entries.filter((e) => e.status === "awarded").length,
      biddingCount: entries.filter((e) => e.status === "bidding").length,
      closedCount: entries.filter((e) => e.status === "closed").length,
      approvedChangeOrderCount: entries.reduce((n, e) => n + e.approvedChangeOrders.length, 0),
      pendingChangeOrderCount: entries.reduce((n, e) => n + e.pendingChangeOrders.length, 0),
      rejectedChangeOrderCount: entries.reduce((n, e) => n + e.rejectedChangeOrders.length, 0),
      voidChangeOrderCount: entries.reduce((n, e) => n + e.voidChangeOrders.length, 0),
      packagesWithScopeDrift: entries.filter((e) => e.hasScopeDrift).map((e) => e.package.id),
    };

    let rollupPricing: BidPackageLedgerRollupPricing | undefined;
    if (pricingSpec !== undefined && currency !== null) {
      const unpricedPackageIds = entries
        .filter((e) => {
          const p = e.pricing;
          if (!p) return false;
          const rateUnpriced =
            (p.baseline?.unpricedLineCount ?? 0) > 0 ||
            (p.approvedChangeOrders?.unpricedLineCount ?? 0) > 0 ||
            (p.revisedContract?.unpricedLineCount ?? 0) > 0 ||
            (p.pendingChangeOrders?.unpricedLineCount ?? 0) > 0;
          const contractUnpriced =
            p.contract !== undefined &&
            (p.contract.awardAmount === null ||
              p.contract.unpricedApprovedChangeOrderIds.length > 0 ||
              p.contract.unpricedPendingChangeOrderIds.length > 0);
          return rateUnpriced || contractUnpriced;
        })
        .map((e) => e.package.id);

      rollupPricing = {
        currency,
        ...(rateSource !== null ? { sourceId: rateSource.id } : {}),
        baselineTotal: rateSource !== null ? sumNullableMoney(entries.map((e) => e.pricing?.baseline?.total), currency) : null,
        approvedChangeOrdersTotal: rateSource !== null ? sumNullableMoney(entries.map((e) => e.pricing?.approvedChangeOrders?.total), currency) : null,
        revisedContractTotal: rateSource !== null ? sumNullableMoney(entries.map((e) => e.pricing?.revisedContract?.total), currency) : null,
        pendingExposureTotal: rateSource !== null ? sumNullableMoney(entries.map((e) => e.pricing?.pendingChangeOrders?.total), currency) : null,
        unaccountedDriftTotal: rateSource !== null ? sumNullableMoney(entries.map((e) => e.pricing?.unaccountedModelDrift?.total), currency) : null,
        unpricedPackageIds,
        ...(hasContractAmounts
          ? {
              contractAwardTotal: sumNullableMoney(entries.map((e) => e.pricing?.contract?.awardAmount), currency),
              contractApprovedChangeOrdersTotal: sumNullableMoney(entries.map((e) => e.pricing?.contract?.approvedChangeOrdersAmount), currency),
              contractRevisedTotal: sumNullableMoney(entries.map((e) => e.pricing?.contract?.revisedContractAmount), currency),
              contractPendingExposureTotal: sumNullableMoney(entries.map((e) => e.pricing?.contract?.pendingExposureAmount), currency),
            }
          : {}),
      };
    }

    return {
      packages: entries,
      groupedBy: split.groupedBy,
      phaseId: options.phaseId ?? null,
      modelRevision: model.revision,
      summary,
      ...(rollupPricing !== undefined ? { pricing: rollupPricing } : {}),
    };
  });
}

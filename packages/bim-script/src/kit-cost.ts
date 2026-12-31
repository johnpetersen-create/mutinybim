// SPDX-License-Identifier: Apache-2.0
import { readRunInsulation, type RunInsulationSpec, type RunInsulationTakeoff } from "./kit-run-insulation";
import {
  auditPricingIntegrity,
  constructionCostSummary,
  constructionEstimate,
  type ConstructionEstimate,
  constructionAllowances,
  bidPackageLedger,
  bidPackageLedgerProblems,
  bidPackageProblems,
  bidPackageScope,
  bidPackageScopeProblems,
  bidPackageSplit,
  type BidPackageAwardInput,
  type BidPackageDef,
  type BidPackageLedger,
  type BidPackageLedgerOptions,
  type BidPackageOptions,
  type BidPackageResult,
  type BidPackageScope,
  type BidPackageScopeOptions,
  type BidPackageSplit,
  capturePricingBaseline,
  checkCostReport,
  coatingQuantities,
  compareCostSources,
  convertPinnedAmount,
  costReportDigest,
  fundingMapDigest,
  reviewFundingScope,
  pricedDeltaToCostReport,
  pricedTakeoffToCostReport,
  prepareCurrencyEvidence,
  reopenCurrencyEvidence,
  priceQuantityDeltas,
  carbonQuantityDeltas,
  priceTakeoff,
  earnedValue,
  earnedValueOptionsProblem,
  type EarnedValueOptions,
  type EarnedValueReport,
  reconcileCheckedCostReports,
  procurementPlanDigest,
  reviewProcurementLedger,
  reviewProcurementScopeSet,
  reviewContractMilestones,
  type MilestoneObservedDocument,
  type MilestonePlan,
  type MilestoneRegister,
  type MilestoneReview,
  type CostReport,
  type CostReportCheck,
  type CostReportCheckOptions,
  type PinnedCostReport,
  type PinnedProcurementPlan,
  type ProcurementLedger,
  takeoffTotals,
  handoffAreaBases,
  quantityAllowance,
  quantityHandoff,
  type HandoffAreaBasis,
  repeatingAssemblyTakeoff,
  caseworkRuns,
  type CaseworkRuns,
  layerPackageTakeoff,
  type LayerPackageTakeoff,
  type FinishAssemblyTakeoff,
  layerTakeoff,
  isMaterialLayerFunction,
  type LayerTakeoff,
  type LayerTakeoffOptions,
  tileFaceOf,
  tileLayout,
  type TileLayout,
  roomTrimTakeoff,
  type RoomTrimOptions,
  type RoomTrimTakeoff,
  trimStockTakeoff,
  type TrimStockTakeoff,
  type AssemblyPattern,
  type AssemblyTakeoff,
  type AuditPricingIntegrityOptions,
  type CoatingProduct,
  type CoatingQuantity,
  type BidLevelingComparison,
  type CompareCostSourcesOptions,
  type PricedDelta,
  type CarbonDelta,
  type DeltaCarbonFactorSourceDef,
  type PricedTakeoff,
  type PriceTakeoffOptions,
  type PinnedFundingMap,
  type PricingBaseline,
  type PricingIntegrityAudit,
  type QuantityDelta,
  type QuantityDeltaEvidence,
  deltaDigest,
  modelDiffElementCounts,
  roomWallFinishes,
  wallFinishBands,
  type WallBandFace,
  type WallCoverRequirement,
  type WallFinishBand,
  type WallFinishBandOptions,
  type WallFinishBandTakeoff,
  type ReaderParty,
  type RoomWallFinishTakeoff,
  type TakeoffTotal,
  wallPaintReview,
  wallPaintTakeoff,
  type FinishRecipe,
  type FinishRecipeProduct,
  type WallPaintFace,
  type WallPaintOptions,
  type WallPaintReview,
  type WallPaintTakeoff,
  costSourceFromTable,
  measureDefs,
  type CostRateTableBreakdownColumns,
  type CostRateTableCoverageSpec,
  type CostRateTableImport,
  type CostRateTableSpec,
} from "@permitzip/bim-kernel";
import { activePackSet, modelPackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import {
  BID_PACKAGE_SCOPE_SHEET_ID,
  BID_PACKAGES_SHEET_ID,
  bidPackageScopeSheetOptions,
  bidPackagesSheetOptions,
  GATE_COMPARISON_SHEET_ID,
  gateComparisonInputFromOptions,
  gateComparisonSheetOptions,
  QUANTITY_CHANGE_SHEET_ID,
  quantityChangeInputFromOptions,
  quantityChangeOf,
  quantityChangeSheetOptions,
  type BidPackageScopeBlockOptions,
} from "@permitzip/bim-kernel/calc-sheets";
import { compareGateRecords, gateSummaries, type GateRecordComparison, type GateSummary } from "@permitzip/bim-kernel/lifecycle";
import { roofEdgeTakeoff, type RoofEdgeTakeoff } from "@permitzip/bim-pack-architecture";
import {
  developmentCashFlow,
  schematicProForma,
  type CashFlowInput,
  type CashFlowLoanInput,
  type CashFlowReport,
  type CashFlowStageDateOverride,
  type CashFlowTimingInput,
  type ProFormaInput,
  type ProFormaReport,
} from "@permitzip/bim-pack-development";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { readCatalogMatch, type CatalogComponentReport, type CatalogMatchSpec } from "./kit-catalog-match";
import { onCompleteWorking, onWorking, onWorkingWithTouched, sliceOf, workingSlice } from "./working";
import type { ScriptVersionDelta, ScriptVersionElementCounts } from "./slice";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { finishAssembly as finishAssemblyRead, type FinishAssemblySpec } from "./kit-finish-assembly";

export type { RoofEdge, RoofEdgeKind, RoofEdgeSet, RoofEdgeTakeoff, RoofEdgeUnclassifiedReason, RoofNotMeasuredReason } from "@permitzip/bim-pack-architecture";
export type {
  BidPackageAwardInput,
  BidPackageAwardStatus,
  BidPackageBaselineLine,
  BidPackageChangeOrderInput,
  BidPackageChangeOrderPricing,
  BidPackageChangeOrderRecord,
  BidPackageChangeOrderReferences,
  BidPackageChangeOrderStatus,
  BidPackageContractPricing,
  BidPackageDef,
  BidPackageDeliberateSplit,
  BidPackageDeltaLineInput,
  BidPackageDoubleAssignment,
  BidPackageDrawingRef,
  BidPackageDriftLine,
  BidPackageLedger,
  BidPackageLedgerEntry,
  BidPackageLedgerOptions,
  BidPackageLedgerPricing,
  BidPackageLedgerPricingSpec,
  BidPackageLedgerRollupPricing,
  BidPackageLedgerSummary,
  BidPackageLine,
  BidPackageNamedProblem,
  BidPackageOpenQuestion,
  BidPackageOptions,
  BidPackagePricedSection,
  BidPackagePricingSummary,
  BidPackageQuantityLine,
  BidPackageQuestionMatch,
  BidPackageResult,
  BidPackageScope,
  BidPackageScopeOptions,
  BidPackageScopePriceSpec,
  BidPackageSplit,
  BidPackageSplitAssignment,
  BidPackageUnpricedLine,
  BidPackageWork,
  CaseworkGap,
  CaseworkJoint,
  CaseworkJointKind,
  CaseworkNotMeasured,
  CaseworkRun,
  CaseworkRuns,
  LayerNotMeasuredReason,
  LayerSpace,
  LayerTakeoff,
  LayerTakeoffLine,
  LayerPackages,
  LayerPackageTakeoff,
  LayerTakeoffOptions,
  LayerThicknessMismatch,
  TileCut,
  TileLayout,
  RoomNotMeasuredReason,
  RoomTrim,
  RoomTrimTakeoff,
  TrimBand,
  TrimCut,
  TrimIssue,
  TrimOpening,
  TrimPiece,
  TrimProblem,
  TrimRun,
  TrimStockLine,
  TrimStockTakeoff,
  AssemblyPattern,
  AssemblyTakeoff,
  AuditPricingIntegrityOptions,
  BidLevelingComparison,
  BidLevelingLine,
  BidLevelingScope,
  BidLevelingSourceCell,
  BidLevelingSourceColumn,
  CoatingArea,
  CoatingProduct,
  CoatingQuantity,
  CoatingVolumes,
  CompareCostSourcesOptions,
  CostBasisLevel,
  CostComparisonStatus,
  CostLineComparison,
  CostRate,
  CostRateBreakdown,
  CheckedCostReconciliation,
  CheckedCostSubtotal,
  CostReconcileOptions,
  CostReconcileReportCheck,
  CostReconciliation,
  CostReport,
  CostReportCheck,
  CostReportCheckOptions,
  CostReportClassificationCheckOptions,
  CostReportClassificationMismatch,
  CostReportClassificationTable,
  CostReportFinding,
  CostReportFindingKind,
  CostReportLine,
  PrintedCostSubtotal,
  CostReportScope,
  CostRollup,
  CostSourceDef,
  CurrencyEvidenceReceipt,
  FundingMap,
  FundingReview,
  PinnedFundingMap,
  PinnedProcurementPlan,
  ProcurementLedger,
  ProcurementPlan,
  ProcurementScopeSet,
  MilestoneObservedDocument,
  MilestonePlan,
  MilestoneRegister,
  MilestoneReview,
  MilestoneRow,
  MilestoneSlotRow,
  MilestoneSlotStatus,
  MilestoneStatus,
  MilestoneTrigger,
  LaborRateComponent,
  PinnedCostReport,
  PinnedCurrencyRate,
  PinnedCurrencyView,
  PricedBreakdownTotals,
  PricedDelta,
  PricedDeltaLine,
  PricedDeltaLineLeftOut,
  PricedDeltaReport,
  PricedDeltaReportInput,
  CarbonCoverage,
  CarbonCoverageStatus,
  CarbonDelta,
  CarbonDeltaLine,
  DeltaCarbonFactor,
  DeltaCarbonFactorSourceDef,
  DeltaCarbonModule,
  UnfactoredCarbonLine,
  PricedTakeoff,
  PricedTakeoffLineMapping,
  PricedTakeoffReportInput,
  EarnedValueOptions,
  EarnedValueReport,
  EarnedValueTotals,
  StageEarnedValue,
  PricingBaseline,
  PricingChangeKind,
  PricingCoverage,
  PricingCoverageStatus,
  PricingIntegrityAudit,
  PricingIntegrityFinding,
  QuantityDelta,
  QuantityDeltaEvidence,
  QuantityContributor,
  FaceMaterialSource,
  RoomFaceHeightSource,
  RoomFaceMaterial,
  RoomFaceMaterialProblem,
  RoomFaceNotMeasured,
  RoomFaceOpening,
  RoomFinishTotal,
  RoomNotRead,
  RoomWallFace,
  RoomWallFinishes,
  WallBandFace,
  WallBandPlace,
  WallBandRemainder,
  WallBandRow,
  WallCoverRequirement,
  WallCoverRow,
  WallCoverStatus,
  WallFinishBand,
  WallFinishBandOptions,
  WallFinishBandTakeoff,
  WallFinishBandTotal,
  WallUncovered,
  RoomWallFinishTakeoff,
  TakeoffTotal,
  FinishRecipe,
  FinishRecipeProduct,
  PaintProductLine,
  PaintProductUse,
  RecipeField,
  WallPaintFace,
  WallPaintGap,
  WallPaintOptions,
  WallPaintReview,
  WallPaintRow,
  WallPaintRowChange,
  WallPaintTakeoff,
} from "@permitzip/bim-kernel";
export type { MoneyAmount } from "@permitzip/bim-units";
export type {
  CostRateTableBreakdownColumns,
  CostRateTableColumns,
  CostRateTableCoverage,
  CostRateTableCoverageSpec,
  CostRateTableImport,
  CostRateTableRejection,
  CostRateTableReport,
  CostRateTableSpec,
  CostRateTableTarget,
  CostRateTableUnmatchedKey,
  CostRateTableUnusedRow,
} from "@permitzip/bim-kernel";
export type {
  CashFlowInput,
  CashFlowLoanAssumptions,
  CashFlowLoanInput,
  CashFlowLoanSummary,
  CashFlowMonthLoan,
  CashFlowMonthRow,
  CashFlowReport,
  CashFlowStageDateOverride,
  CashFlowStageSchedule,
  CashFlowStatus,
  CashFlowSummary,
  CashFlowTimingInput,
  CashFlowUnscheduledStage,
  CashFlowWarning,
  IrrSolution,
  ProFormaAreaRow,
  ProFormaColumn,
  ProFormaColumnBy,
  ProFormaCountInput,
  ProFormaExisting,
  ProFormaFigures,
  ProFormaIncomeRate,
  ProFormaInput,
  ProFormaOpex,
  ProFormaRate,
  ProFormaReport,
  ProFormaSource,
  ProFormaSourceKind,
  ProFormaUseInput,
  ProFormaUseLine,
  ProFormaWarning,
  SoftCostSpreadMode,
} from "@permitzip/bim-pack-development";
export type { UnscheduledStageReason } from "@permitzip/bim-kernel";

/** What `cost.quantityChange` measures and a quantity change block (`cost.quantityChangeBlock`) prints. */
export interface QuantityChangeSpec {
  /** The elements the later issue added (ids). The earlier issue is the model without them. */
  readonly added: readonly string[];
}

/** The quantity change some elements make to the model as it stands (`cost.quantityChange`). */
export interface QuantityChangeRead {
  /** Named elements in the model now, in the order named. */
  readonly present: readonly string[];
  /** Named elements that aren't in the model any more. */
  readonly missing: readonly string[];
  /** One line per measure and group: `measure`, `group`, `delta`, `unit`, `label` and the `contributors` behind it. */
  readonly lines: readonly QuantityDeltaEvidence[];
  /** The present elements counted per kind (`byKind`), all `added`: what the block prints beside the lines. */
  readonly elements: ScriptVersionElementCounts;
  /** `sha256:<hex>` of the lines without contributors, as a change order signs them. */
  readonly digest: string;
}

/** The two issue names a quantity change block prints, and the elements the later one added. */
export interface QuantityChangeBlockSpec extends QuantityChangeSpec {
  /** The earlier issue's name, as printed ("Issue 1"). */
  readonly from: string;
  /** The later issue's name, as printed ("Issue 2"). */
  readonly to: string;
}

/** What `documents.placeCalcBlock` takes to place a live quantity change block. */
export interface QuantityChangeBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

/** What `documents.placeCalcBlock` takes to place a live bid package coverage block (`cost.bidPackagesBlock`). */
export interface BidPackagesBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

export type { BidPackageScopeBlockOptions } from "@permitzip/bim-kernel/calc-sheets";

/** What `documents.placeCalcBlock` takes to place a live bid package cover-sheet scope block (`cost.bidPackageScopeBlock`). */
export interface BidPackageScopeBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

const RATE_TABLE_OPTIONS = knownOptionKeys<CostRateTableSpec>({
  id: true, party: true, basis: true, basisLevel: true, currency: true, effectiveDate: true, visibility: true,
  columns: true, target: true, unitSpellings: true, delimiter: true, digest: true, coverage: true,
});
const RATE_TABLE_COLUMNS = knownOptionKeys<CostRateTableSpec["columns"]>({ code: true, measure: true, per: true, rate: true, description: true, currency: true, breakdown: true });
const RATE_TABLE_BREAKDOWN_COLUMNS = knownOptionKeys<CostRateTableBreakdownColumns>({
  material: true, laborHours: true, laborRate: true, crew: true, equipment: true, subcontract: true, indirectPct: true, markupPct: true,
});
const RATE_TABLE_COVERAGE_OPTIONS = knownOptionKeys<CostRateTableCoverageSpec>({ phaseId: true });
const QUANTITY_CHANGE_OPTIONS =knownOptionKeys<QuantityChangeSpec>({ added: true });
const QUANTITY_CHANGE_BLOCK_OPTIONS = knownOptionKeys<QuantityChangeBlockSpec>({ added: true, from: true, to: true });

function addedIds(helper: string, spec: unknown): readonly string[] {
  const added = (spec as { added?: unknown } | null)?.added;
  if (!Array.isArray(added) || added.length === 0 || !added.every((id) => typeof id === "string" && id.trim() !== "" && !id.includes(","))) {
    throw new ScriptRunError(`${helper}: added must be a list of element ids (the elements the later issue added).`);
  }
  return added as readonly string[];
}

export type { GateCostChange, GateLineChange, GateRecordComparison, GateSummary } from "@permitzip/bim-kernel/lifecycle";

/** Your own price list for `cost.compareGates`: priced in your process only, nothing is stored. */
export interface GatePriceSpec {
  /** The price list (`COST_SOURCE_POINT` id). */
  readonly sourceId: string;
  /** Who reads it: a party that may not read the list is refused. */
  readonly reader: ReaderParty;
  /** Price lists held only in your process. */
  readonly sources?: PriceTakeoffOptions["sources"];
}

/** The two gates `cost.compareGates` compares, by record id (as `cost.gates` lists them), and an optional price list. */
export interface CompareGatesSpec {
  /** The earlier gate: the design record. */
  readonly from: string;
  /** The later gate: the as-built. */
  readonly to: string;
  readonly price?: GatePriceSpec;
}

/** The two gates a gate comparison block compares. */
export interface GateComparisonBlockSpec {
  readonly from: string;
  readonly to: string;
}

/** What `documents.placeCalcBlock` takes to place a live gate comparison block (`cost.gateComparisonBlock`). */
export interface GateComparisonBlock {
  readonly template: string;
  readonly options: Readonly<Record<string, string>>;
}

const COMPARE_GATES_OPTIONS = knownOptionKeys<CompareGatesSpec>({ from: true, to: true, price: true });
const GATE_PRICE_OPTIONS = knownOptionKeys<GatePriceSpec>({ sourceId: true, reader: true, sources: true });
const GATE_BLOCK_OPTIONS = knownOptionKeys<GateComparisonBlockSpec>({ from: true, to: true });

function gateIdsOf(helper: string, spec: unknown, usage: string): { readonly from: string; readonly to: string } {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}(${usage}) takes the two gates' record ids, as cost.gates lists them.`);
  const { from, to } = spec as { from?: unknown; to?: unknown };
  for (const [key, value] of [["from", from], ["to", to]] as const) {
    if (typeof value !== "string" || value.trim() === "") throw new ScriptRunError(`${helper}: ${key} must be a gate's record id, as cost.gates lists it.`);
  }
  return { from: (from as string).trim(), to: (to as string).trim() };
}

/** The two saved versions `cost.versionDelta` compares: each a version id or exact name, earlier first. */
export interface VersionDeltaSpec {
  readonly from?: string;
  readonly to?: string;
}

export type { RunInsulationLine, RunInsulationSpec, RunInsulationTakeoff } from "./kit-run-insulation";

/** The quantity change between two saved versions (`cost.versionDelta`). */
export interface VersionDelta {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly fromName: string;
  readonly toName: string;
  readonly fromRevision: number;
  readonly toRevision: number;
  /** Elements that changed between the two revisions. */
  readonly changedCount: number;
  /**
   * Those elements counted as `added`, `modified` and `removed`, in all and per kind (`byKind`), from the model
   * diff of the same records. An element edited and then put back as it was, and the record an IFC import leaves,
   * count in `changedCount` only.
   */
  readonly elements: ScriptVersionElementCounts;
  /** One line per measure and group: `measure`, `group`, `delta`, `unit`, `label` and the `contributors` behind it. */
  readonly lines: readonly QuantityDeltaEvidence[];
  /** `sha256:<hex>` of the lines without contributors, as a change order signs them. */
  readonly digest: string;
}
/** Which rooms `cost.roomWallFinishes` measures. */
export interface RoomWallFinishesSpec {
  /** Space ids. Default: every room in the model. */
  readonly spaceIds?: readonly string[];
}
/** A board, box or roll a layer is bought in. What one covers and the waste are yours. */
export interface LayerProductSpec {
  readonly materialId: string;
  /** Only layers this thick. Needed when one material comes in two thicknesses. */
  readonly thickness?: Measure;
  /** The area one covers, or its width and length. */
  readonly covers: Measure | { readonly width: Measure; readonly length: Measure };
  /** Added to the measured area, such as units.of("ratio", 10, "%"). */
  readonly waste: Measure;
}
export interface LayerPackagesSpec {
  readonly products: readonly LayerProductSpec[];
  /** Only these elements. Left out: every wall, slab and roof. */
  readonly elementIds?: readonly string[];
}
const LAYER_PACKAGES_OPTIONS = knownOptionKeys<LayerPackagesSpec>({ products: true, elementIds: true });
const LAYER_PRODUCT_OPTIONS = knownOptionKeys<LayerProductSpec>({ materialId: true, thickness: true, covers: true, waste: true });
/** A tile laid in rows. Every size is yours. */
export interface TileLayoutSpec {
  /** A slab, a room, or a floor finish drawn as an area. */
  readonly target: string;
  /** `length` runs along the rows. */
  readonly tile: { readonly length: Measure; readonly width: Measure; readonly joint: Measure };
  /** A corner of one tile, in plan. */
  readonly start: { readonly x: Measure; readonly y: Measure };
  /** Direction of the rows, counter-clockwise from +X, in degrees. Left out: 0. */
  readonly angle?: number;
  /** How far each row steps along from the last, as a ratio of a tile and its joint: units.of("ratio", 50, "%"). Left out: 0. */
  readonly rowOffset?: Measure;
  /** Extra tiles, such as units.of("ratio", 10, "%"). */
  readonly waste: Measure;
  readonly perBox?: number;
  /** Count the cuts with a side shorter than this. */
  readonly minCut?: Measure;
}
const TILE_LAYOUT_OPTIONS = knownOptionKeys<TileLayoutSpec>({ target: true, tile: true, start: true, angle: true, rowOffset: true, waste: true, perBox: true, minCut: true });
const TILE_OPTIONS = knownOptionKeys<TileLayoutSpec["tile"]>({ length: true, width: true, joint: true });
const LAYER_OPTIONS = knownOptionKeys<LayerTakeoffOptions>({ elementIds: true, functions: true });
const VERSION_DELTA_OPTIONS = knownOptionKeys<VersionDeltaSpec>({ from: true, to: true });
const ROOF_EDGE_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof cost.roofEdges>[1]>>({ roofIds: true });
const TRIM_STOCK_OPTIONS = knownOptionKeys<TrimStockSpec>({ spaceIds: true, baseboardHeight: true, crown: true, stockLengths: true, kerf: true, allowance: true, shortestJoined: true });
const ROOM_TRIM_OPTIONS = knownOptionKeys<RoomTrimSpec>({ spaceIds: true, baseboardHeight: true, crown: true });
const CROWN_OPTIONS = knownOptionKeys<NonNullable<RoomTrimSpec["crown"]>>({ top: true, height: true });
const AREA_ALLOWANCE_OPTIONS = knownOptionKeys<Parameters<typeof cost.areaAllowance>[1]>({ waste: true, packageArea: true, rows: true });
const CASH_FLOW_INPUT_OPTIONS = knownOptionKeys<CashFlowInput>({
  currency: true, uses: true, capRate: true, vacancy: true, opex: true, softCostShare: true,
  land: true, targetProfit: true, ignore: true, groups: true, areaUnit: true,
  occupancyKey: true, unitTypeKey: true, stallCountKeys: true, timing: true, loan: true,
});
const CASH_FLOW_TIMING_OPTIONS = knownOptionKeys<CashFlowTimingInput>({
  landMonth: true, softCostSpread: true, leaseUpMonths: true, existingIncomeShare: true, holdMonthsAfterBuild: true,
  saleMonth: true, sellingCostShare: true, exitCapRate: true, stageDates: true,
});
const CASH_FLOW_STAGE_DATE_OPTIONS = knownOptionKeys<CashFlowStageDateOverride>({ start: true, finish: true });
const CASH_FLOW_LOAN_OPTIONS = knownOptionKeys<CashFlowLoanInput>({
  maxLtc: true, annualInterestRate: true, originationFeeShare: true, originationFee: true,
});

const CASEWORK_RUN_OPTIONS = knownOptionKeys<CaseworkRunsSpec>({ elementIds: true, gapsUpTo: true });
/** The list given, or an empty one for anything else: the takeoff itself refuses what isn't a list. */
const givenList = <T>(value: readonly T[] | undefined): readonly T[] => (Array.isArray(value as unknown) ? (value ?? []) : []);
const WALL_FINISH_BANDS_OPTIONS = knownOptionKeys<WallFinishBandOptions>({ bands: true, required: true });
const WALL_FINISH_BAND = knownOptionKeys<WallFinishBand>({ id: true, materialId: true, from: true, to: true, spaceIds: true, faces: true });
const WALL_COVER_REQUIREMENT = knownOptionKeys<WallCoverRequirement>({ id: true, source: true, from: true, to: true, materialIds: true, spaceIds: true, faces: true });
const WALL_BAND_FACE = knownOptionKeys<WallBandFace>({ wallId: true, side: true, spaceId: true });
const WALL_PAINT_OPTIONS = knownOptionKeys<WallPaintOptions>({ recipes: true, spaceIds: true, faces: true });
const WALL_PAINT_FACE = knownOptionKeys<WallPaintFace>({ wallId: true, side: true, spaceId: true, recipeId: true });
const FINISH_RECIPE = knownOptionKeys<FinishRecipe>({ id: true, revision: true, source: true, materialId: true, products: true });
const FINISH_RECIPE_PRODUCT = knownOptionKeys<FinishRecipeProduct>({ product: true, coats: true, coverage: true, waste: true, containerVolume: true });
const ROOM_WALL_FINISHES_OPTIONS = knownOptionKeys<RoomWallFinishesSpec>({ spaceIds: true });

/**
 * Unified 5D cost, bid-leveling & pricing-integrity kit for scripts and agents.
 * Every model-reading helper accepts `ctx` directly (via `onWorking`), so scripts
 * can inspect live quantities, price with private `CostSourceDef`s, level contractor
 * bids, capture baselines, make edits, and audit pricing drift in one run without
 * ever storing money in the shared BIM model.
 */
/** What `cost.trimStock` buys and cuts: the trim `cost.roomTrim` measures, and the lengths on offer. */
export interface TrimStockSpec extends RoomTrimSpec {
  /** The lengths that can be bought. */
  readonly stockLengths: readonly Measure[];
  /** The width one saw cut takes out. */
  readonly kerf: Measure;
  /** Added to every piece for mitres and trimming to fit. Default 0. */
  readonly allowance?: Measure;
  /** Join a stretch longer than every stock length, from pieces at least this long. Left out, it is reported instead. */
  readonly shortestJoined?: Measure;
}
/** Checked trim heights in mm, for `helper`. */
function trimOptions(helper: string, spec: RoomTrimSpec): { readonly options: RoomTrimOptions; readonly lengthMm: (m: Measure, what: string) => number } {
  if (spec.spaceIds !== undefined && !Array.isArray(spec.spaceIds)) throw new ScriptRunError(`${helper}: spaceIds must be a list of space ids.`);
  if (spec.crown) assertKnownOptions(spec.crown, CROWN_OPTIONS, `${helper}.crown`);
  const lengthMm = (m: Measure, what: string): number => {
    try {
      return measureIn(m, "mm");
    } catch {
      throw new ScriptRunError(`${helper}: ${what} must be a length, like units.mm(100).`);
    }
  };
  return {
    lengthMm,
    options: {
      ...(spec.spaceIds ? { spaceIds: spec.spaceIds } : {}),
      ...(spec.baseboardHeight ? { baseboardHeightMm: lengthMm(spec.baseboardHeight, "baseboardHeight") } : {}),
      ...(spec.crown ? { crown: { topMm: lengthMm(spec.crown.top, "crown.top"), ...(spec.crown.height ? { heightMm: lengthMm(spec.crown.height, "crown.height") } : {}) } } : {}),
    },
  };
}
/** What `cost.roomTrim` measures. Heights are above the room's level. Give a baseboard, a crown, or both. */
export interface RoomTrimSpec {
  /** Space ids. Default: every space in the model. */
  readonly spaceIds?: readonly string[];
  /** Height of the baseboard. An opening lower than it breaks the run. */
  readonly baseboardHeight?: Measure;
  /** Top of the crown, and how far it comes down the wall (default 0). An opening that reaches it breaks the run. */
  readonly crown?: { readonly top: Measure; readonly height?: Measure };
}

/** One gross/net face-area pair with a waste allowance and, when a package area is given, full packages. */
export interface AreaAllowance {
  readonly basis: HandoffAreaBasis;
  readonly waste: Measure;
  readonly wasteArea: Measure;
  readonly requiredArea: Measure;
  readonly packaging?: { readonly areaPerPackage: Measure; readonly packageCount: number; readonly orderArea: Measure; readonly packRounding: Measure };
}

/** What `cost.caseworkRuns` measures. */
export interface CaseworkRunsSpec {
  /** Only these pieces. Default: every piece of casework in the model. */
  readonly elementIds?: readonly string[];
  /** Report a break between two neighbours on one line up to this wide. Default 1 m. A wider one is just two places. */
  readonly gapsUpTo?: Measure;
}

/** Only an omitted selection means all records. A malformed selection must never widen a takeoff. */
function checkElementIds(ids: readonly string[] | undefined, helper: string): void {
  if (ids !== undefined && (!Array.isArray(ids) || !Array.from(ids).every((id) => typeof id === "string" && id.trim() !== ""))) {
    throw new ScriptRunError(`${helper}: elementIds must be a list of element ids.`);
  }
}

export const cost = {
  /** Read-only construction discussion, grouped from the caller's priced takeoff. */
  constructionSummary: constructionCostSummary,
  /** Private time and materials by 4D stage, with the same total as the discussion summary. */
  constructionEstimate(ctx: ScriptContext, priced: PricedTakeoff): ConstructionEstimate {
    return onWorking(ctx, "cost.constructionEstimate", (model) => constructionEstimate(model, priced));
  },
  constructionAllowances,
  /** Apply a declared repeating pattern to one face, separately from model totals. */
  repeatingAssembly(ctx: ScriptContext, faceId: string, pattern: AssemblyPattern): AssemblyTakeoff {
    return onWorking(ctx, "cost.repeatingAssembly", (model) => repeatingAssemblyTakeoff(model.elements, faceId, pattern));
  },
  /**
   * The finish each wall shows to a room, with its area before and after openings, in m². The side comes from where the
   * room is, the material from the wall's own assignments, and the height from the wall, cut at a ceiling only where the
   * model states one. Whatever can't be told is named, never assumed. Reads only. Needs the complete model.
   */
  roomWallFinishes(ctx: ScriptContext, spec: RoomWallFinishesSpec = {}): RoomWallFinishTakeoff {
    assertKnownOptions(spec, ROOM_WALL_FINISHES_OPTIONS, "cost.roomWallFinishes");
    if (spec.spaceIds !== undefined && !Array.isArray(spec.spaceIds)) throw new ScriptRunError("cost.roomWallFinishes: spaceIds must be a list of space ids.");
    return onCompleteWorking(ctx, "cost.roomWallFinishes", (model) => roomWallFinishes(model, spec));
  },
  /**
   * Lay a tile pattern over a slab, a room or a floor finish: whole tiles, cut tiles by size, the smallest cut, and how
   * many tiles and boxes to order. Each cut takes a new tile. Areas are m², sizes mm. Reads only, no prices.
   */
  tileLayout(ctx: ScriptContext, spec: TileLayoutSpec): TileLayout {
    const helper = "cost.tileLayout";
    if (spec) assertKnownOptions(spec, TILE_LAYOUT_OPTIONS, helper);
    if (!spec?.tile || !spec.start || !spec.waste || typeof spec.target !== "string") throw new ScriptRunError(`${helper} needs target, tile, start and waste.`);
    assertKnownOptions(spec.tile, TILE_OPTIONS, `${helper}.tile`);
    const inUnit = (m: Measure, unit: "mm" | "1", what: string): number => {
      try {
        return measureIn(m, unit);
      } catch {
        throw new ScriptRunError(`${helper}: ${what}.`);
      }
    };
    const long = (m: Measure, what: string): number => inUnit(m, "mm", `${what} must be a length`);
    const ratio = (m: Measure, what: string): number => inUnit(m, "1", `give ${what} as a ratio, such as units.of("ratio", 10, "%")`);
    const pattern = {
      lengthMm: long(spec.tile.length, "tile.length"), widthMm: long(spec.tile.width, "tile.width"), jointMm: long(spec.tile.joint, "tile.joint"),
      start: { x: long(spec.start.x, "start.x"), y: long(spec.start.y, "start.y") }, wasteRatio: ratio(spec.waste, "waste"),
      ...(spec.angle === undefined ? {} : { angleDeg: spec.angle }), ...(spec.rowOffset ? { rowOffset: ratio(spec.rowOffset, "rowOffset") } : {}),
      ...(spec.perBox === undefined ? {} : { perBox: spec.perBox }), ...(spec.minCut ? { minCutMm: long(spec.minCut, "minCut") } : {}),
    };
    return onCompleteWorking(ctx, helper, (model) => {
      const face = tileFaceOf(model.elements, spec.target);
      if ("refused" in face) throw new ScriptRunError(`${helper}: ${face.refused}`);
      try {
        return tileLayout(face, pattern);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Finishes that cover only some heights of a wall face, such as tile to 1.2 m: each band's area, what it leaves to the
   * wall's own finish, and whether a height you require is covered. The required heights are yours, each with its source.
   * No code height is built in. Reads only. Needs the complete model.
   */
  wallFinishBands(ctx: ScriptContext, spec: WallFinishBandOptions): WallFinishBandTakeoff {
    const helper = "cost.wallFinishBands";
    if (spec === null || typeof spec !== "object") throw new ScriptRunError(`${helper}(ctx, { bands }) takes the bands of finish to measure.`);
    assertKnownOptions(spec, WALL_FINISH_BANDS_OPTIONS, helper);
    // A misspelt height or place must not read as one left out.
    const check = (item: WallFinishBand | WallCoverRequirement | null, keys: ReadonlySet<string>, what: string): void => {
      if (!item || typeof item !== "object") return;
      assertKnownOptions(item, keys, `${helper} ${what}`);
      for (const face of givenList(item.faces)) if (face && typeof face === "object") assertKnownOptions(face, WALL_BAND_FACE, `${helper} faces`);
    };
    for (const band of givenList(spec.bands)) check(band, WALL_FINISH_BAND, "bands");
    for (const rule of givenList(spec.required)) check(rule, WALL_COVER_REQUIREMENT, "required");
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return wallFinishBands(model, spec);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Paint for the wall faces rooms show: each face's net area, the recipe it takes, and the volume and whole containers
   * of every product, rounded once over all the faces that use it. Choose rooms, single faces, or neither for all. A face
   * nothing covers, or that can't be measured, is a row with a `gap` and is left out of the paint. Reads only. Needs the
   * complete model.
   */
  wallPaint(ctx: ScriptContext, spec: WallPaintOptions): WallPaintTakeoff {
    const helper = "cost.wallPaint";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec as unknown)) throw new ScriptRunError(`${helper}(ctx, { recipes }) takes the finish recipes to paint with.`);
    assertKnownOptions(spec, WALL_PAINT_OPTIONS, helper);
    if (spec.spaceIds !== undefined && !Array.isArray(spec.spaceIds)) throw new ScriptRunError(`${helper}: spaceIds must be a list of space ids.`);
    for (const face of givenList(spec.faces)) if (face && typeof face === "object") assertKnownOptions(face, WALL_PAINT_FACE, `${helper} faces`);
    for (const recipe of givenList(spec.recipes)) {
      if (!recipe || typeof recipe !== "object") continue;
      assertKnownOptions(recipe, FINISH_RECIPE, `${helper} recipes`);
      // A misspelt figure must not read as one the recipe leaves out.
      for (const product of givenList(recipe.products)) if (product && typeof product === "object") assertKnownOptions(product, FINISH_RECIPE_PRODUCT, `${helper} products`);
    }
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return wallPaintTakeoff(model, spec);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /** Whether a saved `cost.wallPaint` result still holds against one worked now, and which faces and recipes changed. Needs no model. */
  wallPaintReview(saved: WallPaintTakeoff, now: WallPaintTakeoff): WallPaintReview {
    try {
      return wallPaintReview(saved, now);
    } catch (error) {
      throw new ScriptRunError(`cost.wallPaintReview: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
  /** Compute native QTO rollups on the working model (quantities only; never writes money). */
  takeoff(ctx: ScriptContext, options?: Parameters<typeof takeoffTotals>[1]): readonly TakeoffTotal[] {
    return onWorking(ctx, "cost.takeoff", (model) => takeoffTotals(model.elements, options));
  },
  /**
   * Each material layer of the walls, slabs and roofs: area and volume by material, function, thickness and kind,
   * with the elements behind each line. Reads only. Needs the complete model, or a wall whose door was not read
   * would measure too large. It overlaps `takeoff`: never add the two.
   */
  layerTakeoff(ctx: ScriptContext, options?: LayerTakeoffOptions): LayerTakeoff {
    if (options !== undefined) assertKnownOptions(options, LAYER_OPTIONS, "cost.layerTakeoff");
    checkElementIds(options?.elementIds, "cost.layerTakeoff");
    if (options?.functions !== undefined && (!Array.isArray(options.functions) || !Array.from(options.functions).every((f) => typeof f === "string" && isMaterialLayerFunction(f)))) {
      throw new ScriptRunError("cost.layerTakeoff: functions must be a list of material layer functions, such as insulation or an add-on's <pack>.<word>.");
    }
    return onCompleteWorking(ctx, "cost.layerTakeoff", (model) => layerTakeoff(model.elements, options));
  },
  /**
   * Ridge, hip, valley, eave and rake lengths of the given roofs (default: every roof), along the slope, in mm, less
   * their openings. Reads only. Each roof is measured alone: no valley is made up between two of them. Needs the complete model.
   */
  roofEdges(ctx: ScriptContext, spec: { readonly roofIds?: readonly string[] } = {}): RoofEdgeTakeoff {
    assertKnownOptions(spec, ROOF_EDGE_OPTIONS, "cost.roofEdges");
    if (spec.roofIds !== undefined && !Array.isArray(spec.roofIds)) throw new ScriptRunError("cost.roofEdges: roofIds must be a list of roof ids.");
    return onCompleteWorking(ctx, "cost.roofEdges", (model) => roofEdgeTakeoff(model.elements, spec.roofIds));
  },
  /**
   * Baseboard and crown lengths by room, along the inside wall faces: gross, openings taken out and net, in mm,
   * with the walls and openings behind them. Reads only: it draws no trim. Needs the complete model.
   */
  roomTrim(ctx: ScriptContext, spec: RoomTrimSpec): RoomTrimTakeoff {
    if (!spec) throw new ScriptRunError("cost.roomTrim needs a baseboard height, a crown, or both.");
    assertKnownOptions(spec, ROOM_TRIM_OPTIONS, "cost.roomTrim");
    const { options } = trimOptions("cost.roomTrim", spec);
    return onCompleteWorking(ctx, "cost.roomTrim", (model) => {
      try {
        return roomTrimTakeoff(model.elements, options);
      } catch (error) {
        throw new ScriptRunError(`cost.roomTrim: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Baseboard and crown to buy and how to cut them: the unbroken stretches of `cost.roomTrim`, each cut whole from the
   * lengths you can buy. The least total length applies to the chosen cuts and joint positions. Lengths are mm. A stretch no length covers is in `tooLong` unless
   * `shortestJoined` lets it be joined. Reads only, no prices. Needs the complete model.
   */
  trimStock(ctx: ScriptContext, spec: TrimStockSpec): TrimStockTakeoff {
    const helper = "cost.trimStock";
    if (!spec) throw new ScriptRunError(`${helper} needs a baseboard height, a crown, or both, with stockLengths and kerf.`);
    assertKnownOptions(spec, TRIM_STOCK_OPTIONS, helper);
    if (!Array.isArray(spec.stockLengths as unknown)) throw new ScriptRunError(`${helper}: stockLengths must be a list of lengths, like [units.m(2.4), units.m(4.8)].`);
    if (!spec.kerf) throw new ScriptRunError(`${helper}: give kerf, the width one saw cut takes out.`);
    const { options, lengthMm } = trimOptions(helper, spec);
    const cutting = {
      ...options, stockMm: spec.stockLengths.map((m) => lengthMm(m, "each stock length")), kerfMm: lengthMm(spec.kerf, "kerf"),
      ...(spec.allowance ? { allowanceMm: lengthMm(spec.allowance, "allowance") } : {}),
      ...(spec.shortestJoined ? { shortestJoinedMm: lengthMm(spec.shortestJoined, "shortestJoined") } : {}),
    };
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return trimStockTakeoff(model.elements, cutting);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Waste and full packages on the model's native face areas, gross and net from the same walls. One row per
   * gross/net pair (or only the `rows` keys named): the basis with its contributors and opening deduction, the waste
   * area, the area required, and with `packageArea` the full package count and the rounding it adds. Never changes
   * model quantities and never writes money. Read the whole model so a missing door cannot inflate net area.
   */
  areaAllowance(ctx: ScriptContext, spec: { readonly waste: Measure; readonly packageArea?: Measure; readonly rows?: readonly string[] }): readonly AreaAllowance[] {
    if (spec) assertKnownOptions(spec, AREA_ALLOWANCE_OPTIONS, "cost.areaAllowance");
    if (spec?.waste?.kind !== "ratio") throw new ScriptRunError('cost.areaAllowance needs waste as a ratio, e.g. units.of("ratio", 10, "%").');
    if (spec.packageArea !== undefined && spec.packageArea?.kind !== "area") throw new ScriptRunError('cost.areaAllowance needs packageArea as an area, e.g. units.of("area", 2.88, "m2").');
    return onCompleteWorking(ctx, "cost.areaAllowance", (model) => {
      const bases = handoffAreaBases(quantityHandoff(model).modelQuantities);
      const missing = (spec.rows ?? []).filter((key) => !bases.some((b) => b.modelKey === key));
      if (missing.length) throw new ScriptRunError(`No native gross/net face-area pair has the key ${missing.join(", ")}. Leave rows out to see every pair.`);
      return bases.filter((b) => !spec.rows || spec.rows.includes(b.modelKey)).map((basis) => {
        const plan = quantityAllowance(basis, {
          modelKey: basis.modelKey, expectedGross: basis.gross, expectedNet: basis.net, expectedContributors: basis.contributors,
          waste: spec.waste, ...(spec.packageArea ? { packageArea: spec.packageArea } : {}),
        });
        if (plan.status !== "planned") throw new ScriptRunError("cost.areaAllowance: waste must be 0 to 1000 % and a package area above zero.");
        const { status: _status, ...row } = plan;
        return row;
      });
    });
  },
  /**
   * Which record of the catalogs you supply was picked for each material in the model's layers, with the record's number,
   * revision and source kept. It never picks for you and has no prices. Reads only.
   */
  catalogMatch(ctx: ScriptContext, spec: CatalogMatchSpec): CatalogComponentReport {
    return readCatalogMatch(ctx, spec);
  },
  /**
   * Whole boards, boxes or rolls for the material layers of walls, slabs and roofs: the net area of each layer, your
   * waste, and the count, rounded up once for the lot. Areas are m². Layers no product covers are in `unordered`.
   * Reads only, no prices. Needs the complete model, so a missing door can't inflate an area.
   */
  layerPackages(ctx: ScriptContext, spec: LayerPackagesSpec): LayerPackageTakeoff {
    const helper = "cost.layerPackages";
    if (spec) assertKnownOptions(spec, LAYER_PACKAGES_OPTIONS, helper);
    if (!Array.isArray(spec?.products as unknown)) throw new ScriptRunError(`${helper} needs products, a list like [{ materialId, covers, waste }].`);
    checkElementIds(spec.elementIds, helper);
    const inUnit = (m: Measure, unit: "mm" | "m2" | "1", what: string): number => {
      try {
        return measureIn(m, unit);
      } catch {
        throw new ScriptRunError(`${helper}: ${what}.`);
      }
    };
    const products = spec.products.map((p) => {
      assertKnownOptions(p, LAYER_PRODUCT_OPTIONS, `${helper}.products`);
      const side = (m: Measure): number => inUnit(m, "mm", `${p.materialId}: covers must be an area, or a width and length`);
      const covers = p.covers && "width" in p.covers ? (side(p.covers.width) * side(p.covers.length)) / 1e6 : inUnit(p.covers, "m2", `${p.materialId}: covers must be an area, or a width and length`);
      return {
        materialId: p.materialId, coversM2: covers, wasteRatio: inUnit(p.waste, "1", `${p.materialId}: give waste as a ratio, such as units.of("ratio", 10, "%")`),
        ...(p.thickness ? { thicknessMm: inUnit(p.thickness, "mm", `${p.materialId}: thickness must be a length`) } : {}),
      };
    });
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return layerPackageTakeoff(model.elements, { products, ...(spec.elementIds ? { elementIds: spec.elementIds } : {}) });
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * Finish recipes on the walls, floors and ceilings you name. Each line says what drives it, what a package covers and
   * the waste, with a source and a revision. Installed quantity, waste and packages come back apart, and one component
   * used by several recipes is rounded up once. What can't be measured is listed. No prices. Needs the complete model.
   */
  finishAssembly(ctx: ScriptContext, spec: FinishAssemblySpec): FinishAssemblyTakeoff {
    return finishAssemblyRead(ctx, spec);
  },
  /**
   * The insulation the model's duct and pipe runs carry: length and the area of both faces, by system, kind, thickness
   * and size, with your waste if you give one. Bare runs are listed, and insulated fittings are counted but not
   * measured. Reads only, no prices. Needs the complete model.
   */
  runInsulation(ctx: ScriptContext, spec: RunInsulationSpec = {}): RunInsulationTakeoff {
    return readRunInsulation(ctx, spec);
  },
  /**
   * Straight runs of casework: pieces end to end on one line with the same depth, height and base, their ids in
   * order and their length, in mm. Bases and uppers are separate runs. Gaps, corners and pieces that meet but
   * don't match are listed, never bridged. Reads only: no product, price or countertop. Needs the complete model.
   */
  caseworkRuns(ctx: ScriptContext, spec: CaseworkRunsSpec = {}): CaseworkRuns {
    assertKnownOptions(spec, CASEWORK_RUN_OPTIONS, "cost.caseworkRuns");
    const { elementIds } = spec;
    checkElementIds(elementIds, "cost.caseworkRuns");
    let gapsUpToMm: number | undefined;
    try {
      if (spec.gapsUpTo !== undefined) gapsUpToMm = measureIn(spec.gapsUpTo, "mm");
    } catch {
      throw new ScriptRunError("cost.caseworkRuns: gapsUpTo must be a length, like units.mm(300).");
    }
    return onCompleteWorking(ctx, "cost.caseworkRuns", (model) => {
      try {
        return caseworkRuns(model.elements, { ...(elementIds !== undefined ? { elementIds } : {}), ...(gapsUpToMm !== undefined ? { gapsUpToMm } : {}) });
      } catch (error) {
        throw new ScriptRunError(`cost.caseworkRuns: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
  /**
   * A private price list from a pasted table of unit rates (#2305): CSV or tab-separated text with a header row, and
   * a map from the table's column names to code, measure, per, rate and optional description, currency and breakdown
   * (`material`, `laborHours`, `laborRate`, `crew`, `equipment`, `subcontract`, `indirectPct`, `markupPct`). Every
   * unit is checked against the measure it prices (bim-units codes, or the caller's own `unitSpellings`); a blank or
   * non-numeric rate, an unknown or wrong-kind unit, another currency, a malformed breakdown, or one code and measure
   * with two different rates is listed in `report.rejected` by row and left out. Rates are read to whole minor units
   * (half away from zero; `report.rounded` counts them), breakdowns that disagree with their unit rate are listed in
   * `report.breakdownGaps`, and the table is pinned by `report.digest` (sha384). Pass `coverage: true` (or
   * `{ phaseId }`, needs `reads: { all: true }`) to include `report.coverage` with `unmatchedModelKeys` and
   * `unusedTableRows`. Nothing is stored in the model: price with `cost.price(ctx, source.id, reader, { sources: [source] })`.
   */
  sourceFromTable(ctx: ScriptContext, text: string, spec: CostRateTableSpec): CostRateTableImport {
    if (spec === null || typeof spec !== "object") throw new ScriptRunError("cost.sourceFromTable(ctx, text, spec) expects a spec object with id, party, basis, currency, effectiveDate, visibility, columns and target.");
    assertKnownOptions(spec, RATE_TABLE_OPTIONS, "cost.sourceFromTable");
    if (spec.columns && typeof spec.columns === "object") {
      assertKnownOptions(spec.columns, RATE_TABLE_COLUMNS, "cost.sourceFromTable columns");
      if (spec.columns.breakdown && typeof spec.columns.breakdown === "object" && !Array.isArray(spec.columns.breakdown)) {
        assertKnownOptions(spec.columns.breakdown, RATE_TABLE_BREAKDOWN_COLUMNS, "cost.sourceFromTable columns.breakdown");
      }
    }
    const wantsCoverage = spec.coverage !== undefined && spec.coverage !== false;
    if (wantsCoverage && typeof spec.coverage === "object" && spec.coverage !== null && !Array.isArray(spec.coverage)) {
      assertKnownOptions(spec.coverage, RATE_TABLE_COVERAGE_OPTIONS, "cost.sourceFromTable coverage");
    }
    try {
      if (wantsCoverage) {
        return onCompleteWorking(
          ctx,
          "cost.sourceFromTable",
          (model) => withPackSet(modelPackSet(model.modelId), () => costSourceFromTable(text, structuredClone(spec), measureDefs(activePackSet()), model)),
          "cost.sourceFromTable with coverage checks every measured element in the model: set reads: { all: true } and run the script again.",
        );
      }
      return onWorking(ctx, "cost.sourceFromTable", (model) =>
        withPackSet(modelPackSet(model.modelId), () => costSourceFromTable(text, structuredClone(spec), measureDefs(activePackSet()))),
      );
    } catch (err) {
      throw new ScriptRunError(`cost.sourceFromTable: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
  /** Price the working model's QTO in-memory with one party's private `CostSourceDef`. */
  price(ctx: ScriptContext, sourceId: string, reader: ReaderParty, options?: PriceTakeoffOptions): PricedTakeoff {
    try {
      return onWorking(ctx, "cost.price", (model) => priceTakeoff(model, sourceId, reader, options));
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * Earned value from priced installed quantity on a day (#2291): computes planned value (PV), earned value (EV from
   * elements recorded installed or inspected by `on`), schedule variance (SV = EV − PV), and schedule performance
   * index (SPI = EV / PV) per construction stage and overall using one party's private price book in memory (never
   * storing money in the model). Unpriced elements are reported transparently rather than fabricated as $0.
   * Needs the whole model (`reads: { all: true }`).
   */
  earnedValue(
    ctx: ScriptContext,
    sourceId: string,
    reader: ReaderParty,
    options: Omit<EarnedValueOptions, "stageIds"> & { readonly stages?: readonly string[]; readonly stageIds?: readonly string[] },
  ): EarnedValueReport {
    const helper = "cost.earnedValue";
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new ScriptRunError(`${helper}(ctx, sourceId, reader, { on, sources }) takes an options object with \`on\` (YYYY-MM-DD).`);
    }
    assertKnownOptions(
      options,
      knownOptionKeys<{ on: string; stages?: readonly string[]; stageIds?: readonly string[]; sources?: PriceTakeoffOptions["sources"]; phaseId?: string }>({
        on: true,
        stages: true,
        stageIds: true,
        sources: true,
        phaseId: true,
      }),
      helper,
    );
    if (options.stages !== undefined && options.stageIds !== undefined) {
      throw new ScriptRunError(`${helper}: pass \`stages\` or \`stageIds\`, not both.`);
    }
    const stageIds = options.stages ?? options.stageIds;
    const kernelOptions: EarnedValueOptions = {
      on: options.on,
      ...(stageIds !== undefined ? { stageIds } : {}),
      ...(options.sources !== undefined ? { sources: options.sources } : {}),
      ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
    };
    try {
      return onCompleteWorking(
        ctx,
        helper,
        (model) => {
          const problem = earnedValueOptionsProblem(model, kernelOptions);
          if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
          return earnedValue(model, sourceId, reader, kernelOptions);
        },
        `${helper} prices every element of every scoped construction stage: set reads: { all: true } and run the script again.`,
      );
    } catch (err) {
      if (err instanceof ScriptRunError) throw err;
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * Price a change order's quantity lines with one party's private `CostSourceDef`, in memory.
   * A line the book has no general rate for is listed in `noRate`, never priced at $0.
   * A line marked `work: "demolition"` takes the book's demolition rates only.
   */
  priceDelta(ctx: ScriptContext, deltas: readonly QuantityDelta[], sourceId: string, reader: ReaderParty, options?: PriceTakeoffOptions): PricedDelta {
    if (!Array.isArray(deltas)) {
      throw new ScriptRunError("cost.priceDelta(ctx, deltas, sourceId, reader, options) expects deltas as a list of { group, measure, unit, delta, label }.");
    }
    try {
      return onWorking(ctx, "cost.priceDelta", (model) =>
        withPackSet(modelPackSet(model.modelId), () => priceQuantityDeltas(deltas, activePackSet(), sourceId, reader, options?.sources ?? [])),
      );
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * Embodied carbon A1-A3 deltas over quantity delta lines (`cost.versionDelta(ctx).lines` or
   * `cost.quantityChange(ctx, { added }).lines`), evaluated in memory against a caller-supplied
   * `DeltaCarbonFactorSourceDef` (#2274, #2147). Ships no default factors and stores none in the model.
   * Each factored line reports its `kgCO2e` delta, declared unit, and factor attribution; unfactored
   * lines and unit mismatches are listed explicitly in `unfactored` (never silently zeroed).
   * `totalKgCO2e` is `null` whenever no lines were factored. Scope is cradle-to-gate A1-A3; Module D
   * and biogenic carbon are never netted into A1-A3 totals.
   */
  carbonDelta(deltas: readonly (QuantityDelta | QuantityDeltaEvidence)[], source: DeltaCarbonFactorSourceDef): CarbonDelta {
    if (!Array.isArray(deltas)) {
      throw new ScriptRunError(
        "cost.carbonDelta(deltas, source) expects deltas as a list of quantity delta lines (such as change.lines from cost.versionDelta or cost.quantityChange) and a DeltaCarbonFactorSourceDef ({ id, source, version, factors }).",
      );
    }
    try {
      return carbonQuantityDeltas(deltas, source);
    } catch (err) {
      throw new ScriptRunError(`cost.carbonDelta: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
  /**
   * The quantity change between two saved versions of this model (#2274), read by the host before the
   * script runs: declare `reads: { versionDelta: { from, to } }` with each version's id or exact name from
   * the Versions panel, earlier first. Returns the versions it resolved, how many elements changed (and
   * `elements`: how many of each kind were added, modified and removed), one line per measure and group (`"+98 ft of 15\" reinforced concrete pipe"`, with the elements that account
   * for it) and the lines' digest. Quantities only: pass `lines` to `cost.priceDelta` with your own book.
   * A version of another model, a backwards pair or more changed elements than one comparison reads
   * (20,000) is refused in words.
   */
  versionDelta(ctx: ScriptContext, spec?: VersionDeltaSpec): VersionDelta {
    const helper = "cost.versionDelta";
    if (spec !== undefined && (spec === null || typeof spec !== "object" || Array.isArray(spec))) {
      throw new ScriptRunError(`${helper}(ctx, { from, to }) takes the two saved versions your script declares in reads.versionDelta.`);
    }
    if (spec !== undefined) assertKnownOptions(spec, VERSION_DELTA_OPTIONS, helper);
    const slice = workingSlice(ctx, helper);
    const declared = slice?.reads.versionDelta;
    const asked = spec && (spec.from !== undefined || spec.to !== undefined) ? spec : declared;
    const declare = (from: string, to: string) => `declare reads: { versionDelta: { from: ${JSON.stringify(from)}, to: ${JSON.stringify(to)} } } so the host reads the change between those saved versions before the script runs.`;
    if (!declared) throw new ScriptRunError(`${helper}: ${declare(asked?.from ?? "<earlier version>", asked?.to ?? "<later version>")}`);
    if (asked && (asked.from !== declared.from || asked.to !== declared.to)) {
      throw new ScriptRunError(`${helper}: this script reads ${JSON.stringify(declared.from)} to ${JSON.stringify(declared.to)}. To compare other versions, ${declare(asked.from ?? declared.from, asked.to ?? declared.to)}`);
    }
    const read: ScriptVersionDelta | undefined = slice?.versionDelta;
    if (!read) throw new ScriptRunError(`${helper}: this host didn't read saved versions. Run the script through a model server that keeps saved versions (the Versions panel).`);
    if ("refused" in read) throw new ScriptRunError(`${helper}: ${read.refused}`);
    return {
      fromVersion: read.from.versionId,
      toVersion: read.to.versionId,
      fromName: read.from.name,
      toName: read.to.name,
      fromRevision: read.from.revision,
      toRevision: read.to.revision,
      changedCount: read.changedCount,
      elements: read.elements,
      lines: read.lines,
      digest: read.digest,
    };
  },
  /**
   * The quantity change some elements make to the model as it stands: the model without them against the model with
   * them, measured with the model's add-ons in force (#2274). The same lines a live quantity change block prints on a
   * sheet (`cost.quantityChangeBlock`), worked from the elements' current records, so they follow every edit. Not a
   * comparison of saved versions: that is `cost.versionDelta`. Quantities only. Needs the complete model
   * (reads: { all: true }), so a host's openings are measured with it.
   */
  quantityChange(ctx: ScriptContext, spec: QuantityChangeSpec): QuantityChangeRead {
    const helper = "cost.quantityChange";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}(ctx, { added }) takes the elements the later issue added.`);
    assertKnownOptions(spec, QUANTITY_CHANGE_OPTIONS, helper);
    const added = addedIds(helper, spec);
    return onCompleteWorking(ctx, helper, (model) =>
      withPackSet(modelPackSet(model.modelId), () => {
        const change = quantityChangeOf(model, added);
        return { present: change.present, missing: change.missing, lines: change.lines, elements: modelDiffElementCounts(change.elementCounts), digest: deltaDigest(change.lines) };
      }),
    );
  },
  /**
   * The model's gates (#2261): each frozen stage, oldest revision first, with its stage, label, purpose, the
   * recorded lineage label, the revision, who froze it and when, its digest, whether the record still matches that digest
   * (`intact`) and how many quantity lines it holds. A gate is written when a person freezes a stage
   * (`freeze_stage`); this only reads them. Needs the complete model (reads: { all: true }).
   */
  gates(ctx: ScriptContext): readonly GateSummary[] {
    return onCompleteWorking(ctx, "cost.gates", (model) => gateSummaries(model.elements));
  },
  /**
   * Two frozen gates compared, quantity by quantity (#2261): the design record against the as-built, or any two
   * gates of the model, by their record ids (`cost.gates`). Each line that differs has the group, measure, unit,
   * total before and after, the change and the same split by basis (measured, assumed, not recorded...), largest
   * change first. `sameLineage` says whether the recorded lineage IDs match. With `price: { sourceId, reader }` both
   * gates' quantities are priced with your own list in your process (`cost`, by basis, in minor units; groups the
   * list has no price for are in `unpriced`); nothing is stored. A gate that isn't in the model, the same gate twice,
   * or a gate whose record no longer matches the digest it was frozen with is refused in words. Read only. Needs the
   * complete model (reads: { all: true }).
   */
  compareGates(ctx: ScriptContext, spec: CompareGatesSpec): GateRecordComparison {
    const helper = "cost.compareGates";
    if (spec && typeof spec === "object") assertKnownOptions(spec, COMPARE_GATES_OPTIONS, helper);
    const { from, to } = gateIdsOf(helper, spec, "ctx, { from, to, price? }");
    const price = spec.price;
    if (price !== undefined) {
      if (price === null || typeof price !== "object" || Array.isArray(price)) throw new ScriptRunError(`${helper}: price is { sourceId, reader, sources? }, your own price list and who reads it.`);
      assertKnownOptions(price, GATE_PRICE_OPTIONS, `${helper} price`);
      if (typeof price.sourceId !== "string" || price.sourceId.trim() === "" || typeof price.reader !== "string" || price.reader.trim() === "") {
        throw new ScriptRunError(`${helper}: price needs sourceId (your price list) and reader (the party reading it).`);
      }
      if (price.sources !== undefined && !Array.isArray(price.sources)) throw new ScriptRunError(`${helper}: price.sources is a list of price lists held in your process.`);
    }
    return onCompleteWorking(ctx, helper, (model) =>
      withPackSet(modelPackSet(model.modelId), () => {
        let out: ReturnType<typeof compareGateRecords>;
        try {
          out = compareGateRecords(model.elements, from, to, price ? { sourceId: price.sourceId, reader: price.reader, ...(price.sources ? { extra: price.sources } : {}) } : undefined, activePackSet());
        } catch (err) {
          throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
        }
        if ("refused" in out) throw new ScriptRunError(`${helper}: ${out.refused}.`);
        return out;
      }),
    );
  },
  /**
   * A live gate comparison block for a sheet: pass `template` and `options` to `documents.placeCalcBlock`. The block
   * stores only the two gate ids; each time the sheet draws or prints it reads both gates again and prints the
   * lines `cost.compareGates` returns (quantities only, no money). A gate removed or undone, or one whose record no
   * longer matches its digest, prints why it can't compare.
   */
  gateComparisonBlock(spec: GateComparisonBlockSpec): GateComparisonBlock {
    const helper = "cost.gateComparisonBlock";
    if (spec && typeof spec === "object") assertKnownOptions(spec, GATE_BLOCK_OPTIONS, helper);
    const ids = gateIdsOf(helper, spec, "{ from, to }");
    const options = gateComparisonSheetOptions(ids);
    const checked = gateComparisonInputFromOptions(options);
    if ("refused" in checked) throw new ScriptRunError(`${helper}: ${checked.refused}`);
    return { template: GATE_COMPARISON_SHEET_ID, options };
  },
  /**
   * A live quantity change block for a sheet: pass `template` and `options` to `documents.placeCalcBlock`. The block
   * stores only the two issue names and the elements the later issue added; each time the sheet draws or prints it
   * measures them again (`cost.quantityChange`), so an edit to one of them, or its undo, changes the printed lines.
   * The block says in its own rows that the earlier issue is the model without those elements, not a saved copy.
   */
  quantityChangeBlock(spec: QuantityChangeBlockSpec): QuantityChangeBlock {
    const helper = "cost.quantityChangeBlock";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${helper}({ from, to, added }) takes the two issue names and the elements the later one added.`);
    assertKnownOptions(spec, QUANTITY_CHANGE_BLOCK_OPTIONS, helper);
    const added = addedIds(helper, spec);
    if (typeof spec.from !== "string" || typeof spec.to !== "string") throw new ScriptRunError(`${helper}: from and to are the two issue names the block prints.`);
    const options = quantityChangeSheetOptions({ from: spec.from, to: spec.to, added });
    const checked = quantityChangeInputFromOptions(options);
    if ("refused" in checked) throw new ScriptRunError(`${helper}: ${checked.refused}`);
    return { template: QUANTITY_CHANGE_SHEET_ID, options };
  },
  /**
   * Split the model's work into bid packages by trade (#2284). A package is `{ id, label?, system?, codes?, exclude?,
   * include?, splitRole?, allowSharedWith? }`: code prefixes in one code system ("03" takes "03 30 00"), elements
   * taken out by id, elements put in by id, and optional deliberate split markings (`splitRole: "furnish" | "install"`
   * or mutual `allowSharedWith`). Returns each package's takeoff lines with their quantities and elements, then the
   * lines in no package (`unassigned`: coded, so a gap; `uncoded`: no code in any package's system), intentional
   * splits (`deliberateSplits`), unacknowledged overlaps (`doubleAssigned`), the packages with no lines (`empty`),
   * ids named that couldn't be used, and code prefixes no element matched. Work is what pricing counts (`phaseId`:
   * one phase alone); rooms and spaces are left out and counted. Packages are inputs: nothing is stored and no money
   * is read. An empty list puts every line in no package. Needs the complete model (reads: { all: true }).
   */
  bidPackages(ctx: ScriptContext, packages: readonly BidPackageDef[], options: BidPackageOptions = {}): BidPackageSplit {
    const helper = "cost.bidPackages";
    if (packages === undefined) throw new ScriptRunError(`${helper}(ctx, packages) takes a list of packages: { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }.`);
    const problems = bidPackageProblems(packages, options);
    if (problems.length > 0) throw new ScriptRunError(`${helper}: ${problems.join("; ")}.`);
    return onCompleteWorking(ctx, helper, (model) =>
      withPackSet(modelPackSet(model.modelId), () => {
        try {
          return bidPackageSplit(model, packages, options);
        } catch (err) {
          throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
  },
  /**
   * A live bid package coverage block for a sheet: pass `template` and `options` to `documents.placeCalcBlock`. The
   * block stores only the packages and the options; each time the sheet draws or prints it splits the model again
   * (`cost.bidPackages`), including any `deliberateSplits` marked with `splitRole` / `allowSharedWith`, so a new
   * element, a changed code or a deleted element changes the printed lines. It prints quantities and element counts,
   * never amounts. At most 40 packages, and each package's codes or ids must fit in one block option (400 characters).
   */
  bidPackagesBlock(packages: readonly BidPackageDef[], options: BidPackageOptions = {}): BidPackagesBlock {
    const helper = "cost.bidPackagesBlock";
    if (packages === undefined) throw new ScriptRunError(`${helper}(packages) takes a list of packages: { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }.`);
    const flat = bidPackagesSheetOptions({ packages, options });
    if ("refused" in flat) throw new ScriptRunError(`${helper}: ${flat.refused}`);
    return { template: BID_PACKAGES_SHEET_ID, options: flat };
  },
  /**
   * Read one bid package's complete scope bundle (#2284, step 2): its matched elements and takeoff quantities, the
   * drawing sheets showing those elements (`sheets`), any package elements not shown on any drawing sheet
   * (`unshownElementIds`), any open questions referencing those elements, sheets, or (when unanchored) `discipline`,
   * and an optional in-memory private pricing summary when `options.price` is given (never stored in the model).
   * Accepts a `BidPackageDef` or one of the packages returned by `cost.bidPackages`. Needs `reads: { all: true }`.
   */
  bidPackageScope(ctx: ScriptContext, pkg: BidPackageDef | BidPackageResult, options: BidPackageScopeOptions = {}): BidPackageScope {
    const helper = "cost.bidPackageScope";
    if (pkg === undefined) throw new ScriptRunError(`${helper}(ctx, pkg, options?) takes a bid package: { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }.`);
    const problems = bidPackageScopeProblems(pkg, options);
    if (problems.length > 0) throw new ScriptRunError(`${helper}: ${problems.join("; ")}.`);
    return onCompleteWorking(ctx, helper, (model) =>
      withPackSet(modelPackSet(model.modelId), () => {
        try {
          return bidPackageScope(model, pkg, options);
        } catch (err) {
          throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
  },
  /**
   * A live bid package cover-sheet scope block for a sheet: pass `template` and `options` to `documents.placeCalcBlock`.
   * Stores only the package definition and scope options (never money); each time the sheet draws or prints it reads
   * `cost.bidPackageScope` again and prints the package's scope summary, quantities, drawings index, unshown elements,
   * and open questions. Updates automatically when elements, sheets, viewports, or questions change.
   */
  bidPackageScopeBlock(pkg: BidPackageDef | BidPackageResult, options: BidPackageScopeBlockOptions = {}): BidPackageScopeBlock {
    const helper = "cost.bidPackageScopeBlock";
    if (pkg === undefined) throw new ScriptRunError(`${helper}(pkg, options?) takes a bid package: { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }.`);
    const flat = bidPackageScopeSheetOptions(pkg, options);
    if ("refused" in flat) throw new ScriptRunError(`${helper}: ${flat.refused}`);
    return { template: BID_PACKAGE_SCOPE_SHEET_ID, options: flat };
  },
  /**
   * Track bid package awards and change orders (#2284, step 3): computes per-package award baseline quantities (from
   * a frozen baseline gate, explicit baseline snapshot, or live `cost.bidPackages`), approved change-order deltas,
   * revised contract quantities (`baseline + approved COs`), pending (proposed) change-order deltas, rejected and void
   * change orders kept strictly separate, and live-model scope drift (`unaccountedModelDelta`: quantities in the live
   * model differing from `baseline + approved COs`, flagging whether a pending CO covers each delta). Change orders
   * can be gate-backed (`fromGate`/`toGate`, reusing `cost.compareGates`) or explicit quantity delta lines. Optional
   * private pricing (`options.pricing`: rate source via `sourceId`/`reader`/`sources` or `extra`, and/or private
   * lump-sum contract amounts) is evaluated strictly in memory in the reader's process — never stored in the model,
   * and unpriced lines are reported honestly rather than counted as $0. Needs `reads: { all: true }`.
   */
  bidPackageLedger(ctx: ScriptContext, awards: readonly BidPackageAwardInput[], options: BidPackageLedgerOptions = {}): BidPackageLedger {
    const helper = "cost.bidPackageLedger";
    if (awards === undefined) {
      throw new ScriptRunError(`${helper}(ctx, awards, options?) takes a list of package awards: [{ package, status, awardedTo?, awardDate?, baselineGateId?, baselineLines?, changeOrders? }].`);
    }
    const problems = bidPackageLedgerProblems(awards, options);
    if (problems.length > 0) throw new ScriptRunError(`${helper}: ${problems.join("; ")}.`);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return bidPackageLedger(model, awards, options);
      } catch (err) {
        throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  },
  /**
   * Hot-swap and level 2+ contractor bids or engineer estimates directly against the working model. With
   * `scope: <bid package>` (#2284) the bids are leveled within that package alone: a package as `cost.bidPackages`
   * takes it, or one it returned. The package is split again on this revision, only its elements are priced and
   * checked for gaps, and the answer's `scope` names the package, its optional `splitRole`, and its elements.
   * A scope needs reads: { all: true }.
   */
  compareBids(ctx: ScriptContext, sourceIds: readonly string[], reader: ReaderParty, options?: CompareCostSourcesOptions): BidLevelingComparison {
    const helper = "cost.compareBids";
    if (options?.scope !== undefined) {
      const scope = options.scope;
      if (scope === null || typeof scope !== "object" || Array.isArray(scope)) throw new ScriptRunError(`${helper}: scope must be one bid package, { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }, or one of the packages cost.bidPackages returned.`);
      return onCompleteWorking(ctx, helper, (model) => {
        try {
          return compareCostSources(model, sourceIds, reader, options);
        } catch (err) {
          throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }, `${helper} with a scope splits the whole model into the package. Set reads: { all: true } and run the script again.`);
    }
    try {
      return onWorking(ctx, helper, (model) => compareCostSources(model, sourceIds, reader, options));
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * A schematic development pro forma of the working model, per design phase, construction stage or building:
   * gross floor area by use from the floors' use tags (the takeoff's own floor areas), dwelling units and parking
   * stalls from the model when modelled (else from `input`), then hard and soft cost, land, total development cost,
   * rent, vacancy, NOI, yield on cost, value at the cap rate, profit and residual land value. What was there before the
   * job counts toward area and rent and adds no hard cost (`existing`). The assumptions are the script's own and are
   * never written to the model; `sources` says where each count came from. Reads the whole model.
   */
  proForma(ctx: ScriptContext, input: ProFormaInput): ProFormaReport {
    if (Array.isArray(ctx) || !input || typeof input !== "object") {
      throw new ScriptRunError("cost.proForma(ctx, input) takes your script's ctx, then the assumptions: { currency, uses, capRate, … }.");
    }
    return onCompleteWorking(
      ctx,
      "cost.proForma",
      (model) => {
        try {
          return schematicProForma(model, input);
        } catch (err) {
          throw new ScriptRunError(err instanceof Error ? err.message : String(err));
        }
      },
      "cost.proForma counts every floor, unit and stall in the model: set reads: { all: true } and run the script again.",
    );
  },
  /**
   * Monthly development cash flow, optional construction loan, and unlevered / levered IRR of the working model:
   * takes the same pro forma assumptions as `cost.proForma` plus `timing` (land month, soft-cost spread, lease-up
   * months, the share of existing floors' income kept until the build ends, hold period or sale month, selling cost share, optional exit cap rate and stage date overrides) and an
   * optional `loan` (`maxLtc`, `annualInterestRate`, optional `originationFeeShare` or flat `originationFee`).
   * Spreads each construction stage's hard cost evenly in whole cents across its planned calendar months so monthly
   * totals reconcile exactly to the pro forma. When `loan` is supplied, equity funds project costs first up to
   * `totalCost - loanCommitment`, then the loan draws up to `maxLtc * totalCost`, monthly interest at
   * `annualInterestRate / 12` on the beginning-of-month balance is capitalized into the loan balance, and operating
   * income and net sale proceeds repay the loan before equity distributions. Stages with cost but no planned dates
   * are named in `unscheduledStages` instead of guessed; an IRR that does not exist or has multiple roots returns
   * `null` with its plain-language reason. Nothing about money is stored in the model. Needs `reads: { all: true }`.
   */
  cashFlow(ctx: ScriptContext, input: CashFlowInput): CashFlowReport {
    const helper = "cost.cashFlow";
    if (Array.isArray(ctx) || !input || typeof input !== "object" || Array.isArray(input)) {
      throw new ScriptRunError(`${helper}(ctx, input) takes your script's ctx, then pro forma assumptions plus timing: { currency, uses, capRate, timing: { leaseUpMonths, holdMonthsAfterBuild | saleMonth, … }, loan? }.`);
    }
    assertKnownOptions(input, CASH_FLOW_INPUT_OPTIONS, helper);
    if (input.timing && typeof input.timing === "object" && !Array.isArray(input.timing)) {
      assertKnownOptions(input.timing, CASH_FLOW_TIMING_OPTIONS, `${helper} timing`);
      if (input.timing.stageDates && typeof input.timing.stageDates === "object" && !Array.isArray(input.timing.stageDates)) {
        for (const [stageId, win] of Object.entries(input.timing.stageDates)) {
          if (win && typeof win === "object" && !Array.isArray(win)) {
            assertKnownOptions(win, CASH_FLOW_STAGE_DATE_OPTIONS, `${helper} timing.stageDates["${stageId}"]`);
          }
        }
      }
    }
    if (input.loan && typeof input.loan === "object" && !Array.isArray(input.loan)) {
      assertKnownOptions(input.loan, CASH_FLOW_LOAN_OPTIONS, `${helper} loan`);
    }
    return onCompleteWorking(
      ctx,
      helper,
      (model) => {
        try {
          return developmentCashFlow(model, input);
        } catch (err) {
          throw new ScriptRunError(err instanceof Error ? err.message : String(err));
        }
      },
      "cost.cashFlow counts every floor, unit, stall and construction stage in the model: set reads: { all: true } and run the script again.",
    );
  },
  /** Capture an immutable estimator-owned `PricingBaseline` from the working model and a `PricedTakeoff`. */
  captureBaseline(ctx: ScriptContext, priced: PricedTakeoff): PricingBaseline {
    if (!priced || typeof priced !== "object" || !("source" in priced) || !priced.source) {
      throw new ScriptRunError("cost.captureBaseline(ctx, priced) expects a PricedTakeoff returned by cost.price(ctx, sourceId, reader, options).");
    }
    return onWorking(ctx, "cost.captureBaseline", (model) => capturePricingBaseline(model, priced));
  },
  /** Audit the working model against a captured `PricingBaseline`, returning drift findings, cost delta & `visualDiff` IDs. */
  auditIntegrity(ctx: ScriptContext, baseline: PricingBaseline, options?: AuditPricingIntegrityOptions): PricingIntegrityAudit {
    try {
      return onWorking(ctx, "cost.auditIntegrity", (model) => auditPricingIntegrity(model, baseline, options));
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * How much of each paint or coating covers a set of measured areas: area × coats ÷ coverage, plus waste, unrounded,
   * and the whole containers that takes, rounded once for each product. Every assumption is the caller's; there are no
   * defaults. Give areas before waste. Needs no model.
   */
  coatingQuantities(products: readonly CoatingProduct[]): readonly CoatingQuantity[] {
    try {
      return coatingQuantities(products);
    } catch (err) {
      throw new ScriptRunError(`cost.coatingQuantities: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
  /** Preserve an approved native currency amount beside an explicitly pinned FX conversion view. */
  convertCurrency: convertPinnedAmount,
  /** Save a derived scenario receipt without rewriting its approved source amounts. */
  prepareCurrencyEvidence,
  /** Replay one receipt using its original quote rather than applying a newer one. */
  reopenCurrencyEvidence,
  /** Bridge a live `PricedTakeoff` into a digest-pinned `detail_estimate` report for `cost.reconcile()`. */
  fromPricedTakeoff: pricedTakeoffToCostReport,
  /**
   * Turn the change order lines `cost.priceDelta` priced into a digest-pinned report for `cost.checkReport` and
   * `cost.reconcile`, each row with its quantity, unit, unit rate and classification code when present. Credits are
   * marked as deductions. Lines with no amount are left out of the report and named in `notPriced`, never priced at zero.
   */
  fromPricedDelta: pricedDeltaToCostReport,
  /** Canonical SHA-256 digest for pinning a structured `CostReport`. */
  reportDigest: costReportDigest,
  /**
   * Reconcile an approved budget against a detailed estimate with exact line/category rollups. With `checkReport`,
   * also check each report's own arithmetic and classification codes (as `cost.checkReport` does, with the same
   * tolerance) and surface matched-line `classificationMismatches` in `reportChecks` beside the standings. The
   * standings are the same either way.
   */
  reconcile: reconcileCheckedCostReports,
  /**
   * Check a supplied report's own arithmetic and classification codes before it is pinned: quantity × unit rate
   * against the amount, units, unmarked negative rows, rows that look like subtotals, the sheet's printed subtotals,
   * and line classification well-formedness, presence, single-system consistency and table membership. Reports only.
   */
  checkReport(report: CostReport, options: CostReportCheckOptions): CostReportCheck {
    try {
      return checkCostReport(structuredClone(report), structuredClone(options));
    } catch (err) {
      throw new ScriptRunError(`cost.checkReport: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
  /** Pin a retained classification map. A digest neither verifies the cited source nor grants eligibility. */
  fundingMapDigest,
  /** Read the saved model ID and revision to retain alongside exact quantity evidence. */
  fundingBasis(ctx: ScriptContext) {
    return onWorkingWithTouched(ctx, "cost.fundingBasis", (model, touched) => {
      if (touched.length) throw new ScriptRunError("Review funding against a saved revision before proposing any model edits.");
      return { id: model.modelId, revision: model.revision };
    });
  },
  /** Review declared estimate classifications and optionally compare the retained approved budget. */
  reviewFunding(ctx: ScriptContext, estimate: PinnedCostReport, input: PinnedFundingMap, approvedBudget?: PinnedCostReport) {
    return onWorkingWithTouched(ctx, "cost.reviewFunding", (model, touched) => {
      if (touched.length) throw new ScriptRunError("Review funding against a saved revision before proposing any model edits.");
      if (input.map.assignments.some((row) => row.basis.kind === "model") && sliceOf(ctx)?.complete !== true) {
        throw new ScriptRunError("Include all model kinds (set reads: { all: true }) before reviewing native quantity and boundary evidence.");
      }
      return reviewFundingScope(model, structuredClone(estimate), structuredClone(input), approvedBudget === undefined ? undefined : structuredClone(approvedBudget));
    });
  },
  procurementPlanDigest,
  /** Review the exact sourced phase window and purchase quantity as non-geometric planning evidence. */
  reviewProcurement(budget: PinnedCostReport, estimate: PinnedCostReport, map: PinnedProcurementPlan, previous?: ProcurementLedger) {
    return reviewProcurementLedger(structuredClone(budget), structuredClone(estimate), structuredClone(map), previous === undefined ? undefined : structuredClone(previous));
  },
  /** Read retained scopes side by side without coalescing local IDs, costs or quantities. */
  reviewProcurementScopeSet(ledgers: readonly ProcurementLedger[]) {
    return reviewProcurementScopeSet(structuredClone(ledgers));
  },
  /**
   * Which contract milestones have their documents and an accepted review on record (#2347). `plan` names the scope,
   * the contract and, per milestone, its trigger (advance, delivery, commissioning, acceptance), its share in basis
   * points of the same scope, the cited decision and the document slots it needs. `register` lists the documents
   * received per slot, pinned by digest, with an optional cited accept or reject review. One row per milestone:
   * `evidence_changed` (a supplied `observed` digest differs from the pinned one), `rejected`, `documents_missing`,
   * `awaiting_decision` or `accepted_evidence_recorded`. `shares` says whether the shares exceed the whole scope.
   * A document check, not a payment tool: every row says no invoice was created, no milestone was marked complete
   * and no amount was worked out. Reads no model.
   */
  reviewMilestones(plan: MilestonePlan, register: MilestoneRegister, opts?: { readonly observed?: readonly MilestoneObservedDocument[] }): MilestoneReview {
    try {
      return reviewContractMilestones(structuredClone(plan), structuredClone(register), opts);
    } catch (error) {
      throw new ScriptRunError(`cost.reviewMilestones: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

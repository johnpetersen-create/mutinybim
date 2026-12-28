// SPDX-License-Identifier: Apache-2.0
import {
  auditPricingIntegrity,
  capturePricingBaseline,
  coatingQuantities,
  compareCostSources,
  convertPinnedAmount,
  costReportDigest,
  fundingMapDigest,
  reviewFundingScope,
  pricedTakeoffToCostReport,
  prepareCurrencyEvidence,
  reopenCurrencyEvidence,
  priceQuantityDeltas,
  priceTakeoff,
  reconcileCostReports,
  procurementPlanDigest,
  reviewProcurementLedger,
  reviewProcurementScopeSet,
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
  layerTakeoff,
  isMaterialLayerFunction,
  type LayerTakeoff,
  type LayerTakeoffOptions,
  roomTrimTakeoff,
  type RoomTrimTakeoff,
  type AssemblyPattern,
  type AssemblyTakeoff,
  type AuditPricingIntegrityOptions,
  type CoatingProduct,
  type CoatingQuantity,
  type BidLevelingComparison,
  type CompareCostSourcesOptions,
  type PricedDelta,
  type PricedTakeoff,
  type PriceTakeoffOptions,
  type PinnedFundingMap,
  type PricingBaseline,
  type PricingIntegrityAudit,
  type QuantityDelta,
  type QuantityDeltaEvidence,
  deltaDigest,
  roomWallFinishes,
  type ReaderParty,
  type RoomWallFinishTakeoff,
  type TakeoffTotal,
} from "@permitzip/bim-kernel";
import { activePackSet, modelPackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { QUANTITY_CHANGE_SHEET_ID, quantityChangeInputFromOptions, quantityChangeOf, quantityChangeSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { roofEdgeTakeoff, type RoofEdgeTakeoff } from "@permitzip/bim-pack-architecture";
import { schematicProForma, type ProFormaInput, type ProFormaReport } from "@permitzip/bim-pack-development";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { onCompleteWorking, onWorking, onWorkingWithTouched, sliceOf, workingSlice } from "./working";
import type { ScriptVersionDelta } from "./slice";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type { RoofEdge, RoofEdgeKind, RoofEdgeSet, RoofEdgeTakeoff, RoofEdgeUnclassifiedReason, RoofNotMeasuredReason } from "@permitzip/bim-pack-architecture";
export type {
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
  LayerTakeoffOptions,
  LayerThicknessMismatch,
  RoomNotMeasuredReason,
  RoomTrim,
  RoomTrimTakeoff,
  TrimBand,
  TrimIssue,
  TrimOpening,
  TrimProblem,
  TrimRun,
  AssemblyPattern,
  AssemblyTakeoff,
  AuditPricingIntegrityOptions,
  BidLevelingComparison,
  BidLevelingLine,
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
  CostReconciliation,
  CostReport,
  CostReportLine,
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
  LaborRateComponent,
  PinnedCostReport,
  PinnedCurrencyRate,
  PinnedCurrencyView,
  PricedBreakdownTotals,
  PricedDelta,
  PricedDeltaLine,
  PricedTakeoff,
  PricedTakeoffLineMapping,
  PricedTakeoffReportInput,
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
  RoomWallFinishTakeoff,
  TakeoffTotal,
} from "@permitzip/bim-kernel";
export type { MoneyAmount } from "@permitzip/bim-units";
export type {
  ProFormaAreaRow,
  ProFormaColumn,
  ProFormaColumnBy,
  ProFormaCountInput,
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
} from "@permitzip/bim-pack-development";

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

const QUANTITY_CHANGE_OPTIONS = knownOptionKeys<QuantityChangeSpec>({ added: true });
const QUANTITY_CHANGE_BLOCK_OPTIONS = knownOptionKeys<QuantityChangeBlockSpec>({ added: true, from: true, to: true });

function addedIds(helper: string, spec: unknown): readonly string[] {
  const added = (spec as { added?: unknown } | null)?.added;
  if (!Array.isArray(added) || added.length === 0 || !added.every((id) => typeof id === "string" && id.trim() !== "" && !id.includes(","))) {
    throw new ScriptRunError(`${helper}: added must be a list of element ids (the elements the later issue added).`);
  }
  return added as readonly string[];
}

/** The two saved versions `cost.versionDelta` compares: each a version id or exact name, earlier first. */
export interface VersionDeltaSpec {
  readonly from?: string;
  readonly to?: string;
}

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
const LAYER_OPTIONS = knownOptionKeys<LayerTakeoffOptions>({ elementIds: true, functions: true });
const VERSION_DELTA_OPTIONS = knownOptionKeys<VersionDeltaSpec>({ from: true, to: true });
const ROOF_EDGE_OPTIONS = knownOptionKeys<NonNullable<Parameters<typeof cost.roofEdges>[1]>>({ roofIds: true });
const ROOM_TRIM_OPTIONS = knownOptionKeys<RoomTrimSpec>({ spaceIds: true, baseboardHeight: true, crown: true });
const CROWN_OPTIONS = knownOptionKeys<NonNullable<RoomTrimSpec["crown"]>>({ top: true, height: true });
const AREA_ALLOWANCE_OPTIONS = knownOptionKeys<Parameters<typeof cost.areaAllowance>[1]>({ waste: true, packageArea: true, rows: true });

const CASEWORK_RUN_OPTIONS = knownOptionKeys<CaseworkRunsSpec>({ elementIds: true, gapsUpTo: true });
const ROOM_WALL_FINISHES_OPTIONS = knownOptionKeys<RoomWallFinishesSpec>({ spaceIds: true });

/**
 * Unified 5D cost, bid-leveling & pricing-integrity kit for scripts and agents.
 * Every model-reading helper accepts `ctx` directly (via `onWorking`), so scripts
 * can inspect live quantities, price with private `CostSourceDef`s, level contractor
 * bids, capture baselines, make edits, and audit pricing drift in one run without
 * ever storing money in the shared BIM model.
 */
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
    if (spec.spaceIds !== undefined && !Array.isArray(spec.spaceIds)) throw new ScriptRunError("cost.roomTrim: spaceIds must be a list of space ids.");
    assertKnownOptions(spec, ROOM_TRIM_OPTIONS, "cost.roomTrim");
    if (spec.crown) assertKnownOptions(spec.crown, CROWN_OPTIONS, "cost.roomTrim.crown");
    const lengthMm = (m: Measure, what: string): number => {
      try {
        return measureIn(m, "mm");
      } catch {
        throw new ScriptRunError(`cost.roomTrim: ${what} must be a length, like units.mm(100).`);
      }
    };
    const options = {
      ...(spec.spaceIds ? { spaceIds: spec.spaceIds } : {}),
      ...(spec.baseboardHeight ? { baseboardHeightMm: lengthMm(spec.baseboardHeight, "baseboardHeight") } : {}),
      ...(spec.crown ? { crown: { topMm: lengthMm(spec.crown.top, "crown.top"), ...(spec.crown.height ? { heightMm: lengthMm(spec.crown.height, "crown.height") } : {}) } } : {}),
    };
    return onCompleteWorking(ctx, "cost.roomTrim", (model) => {
      try {
        return roomTrimTakeoff(model.elements, options);
      } catch (error) {
        throw new ScriptRunError(`cost.roomTrim: ${error instanceof Error ? error.message : String(error)}`);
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
  /** Price the working model's QTO in-memory with one party's private `CostSourceDef`. */
  price(ctx: ScriptContext, sourceId: string, reader: ReaderParty, options?: PriceTakeoffOptions): PricedTakeoff {
    try {
      return onWorking(ctx, "cost.price", (model) => priceTakeoff(model, sourceId, reader, options));
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * Price a change order's quantity lines with one party's private `CostSourceDef`, in memory.
   * A line the book has no general rate for is listed in `noRate`, never priced at $0.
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
   * The quantity change between two saved versions of this model (#2274), read by the host before the
   * script runs: declare `reads: { versionDelta: { from, to } }` with each version's id or exact name from
   * the Versions panel, earlier first. Returns the versions it resolved, how many elements changed, one
   * line per measure and group (`"+98 ft of 15\" reinforced concrete pipe"`, with the elements that account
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
        return { present: change.present, missing: change.missing, lines: change.lines, digest: deltaDigest(change.lines) };
      }),
    );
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
  /** Hot-swap and level 2+ contractor bids or engineer estimates directly against the working model. */
  compareBids(ctx: ScriptContext, sourceIds: readonly string[], reader: ReaderParty, options?: CompareCostSourcesOptions): BidLevelingComparison {
    try {
      return onWorking(ctx, "cost.compareBids", (model) => compareCostSources(model, sourceIds, reader, options));
    } catch (err) {
      throw new ScriptRunError(err instanceof Error ? err.message : String(err));
    }
  },
  /**
   * A schematic development pro forma of the working model, per design phase, construction stage or building:
   * gross floor area by use from the floors' use tags (the takeoff's own floor areas), dwelling units and parking
   * stalls from the model when modelled (else from `input`), then hard and soft cost, land, total development cost,
   * rent, vacancy, NOI, yield on cost, value at the cap rate, profit and residual land value. The assumptions are the
   * script's own and are never written to the model; `sources` says where each count came from. Reads the whole model.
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
  /** Canonical SHA-256 digest for pinning a structured `CostReport`. */
  reportDigest: costReportDigest,
  /** Reconcile an approved budget against a detailed estimate with exact line/category rollups. */
  reconcile: reconcileCostReports,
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
};

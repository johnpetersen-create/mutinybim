import { organizationLocksForWrite, organizationOf } from "@permitzip/bim-kernel";
import { supplyStandardRecordId } from "@permitzip/bim-pack-electrical";
import { isUntouchedModelFoundationType } from "@permitzip/bim-pack-structural";
import { asStair, STAIR_KIND } from "@permitzip/bim-pack-architecture";
import { scriptAddOnsSchema } from "./script-add-ons";
import { stairArrivalDependencies } from "./stair-reads";
import { z } from "zod";
import { scriptPullRequestSchema, type ScriptPullRequest } from "./pull-requests";
import { sliceBranchQuestionsSchema, type SliceBranchQuestions } from "./branch-questions";
import { sliceCoordinationSchema, type SliceCoordination } from "./branch-coordination";
import { builtinCalcRegistry, type CalcInfo } from "@permitzip/bim-calc";
import {
  branchRevisionStatusSchema, type BranchRevisionStatus,
  COMPARE_TO_BASE_CATEGORIES,
  metricsPackageSeriesIntact,
  modelDiffElementCounts, type ModelDiffElementCounts, type ModelDiffKindCounts,
  type AsBuiltDifferencesReport,
  type MetricsPackageSeries,
  VERSION_DELTA_MAX_KINDS, VERSION_DELTA_MAX_KIND_LENGTH,
  type CompareToBaseReview,
  type ElementId,
  isProjectAssetRecord,
  audienceWithheld as withheldFor,
  DEFAULT_PHASE_ID,
  documentIndex,
  elementLevel,
  elementsOfKind,
  recordsOfKinds,
  isRegisteredDiscipline,
  linkedDisciplinesAndSystems,
  listDisciplines,
  mayBeDisciplines,
  extractLinkedOpenings,
  extractLinkedSpaces,
  extractLinkedWalls,
  HOST_VOID_POINT,
  hostedIds,
  hasKeptSets,
  hostedOpenings,
  sharedKeptSetIds,
  floorPlanRemoved,
  isLiveElement,
  modelLevels,
  parseContentDigest,
  LINT_SETTINGS_FIRM_ID,
  LINT_SETTINGS_PROJECT_ID,
  matchesLinkedSource,
  MAX_PROTOCOL_FEATURES,
  ORGANIZATION_ROUTING_ZONES_ID,
  relianceOfRecord,
  serviceLinksByRun,
  sheetReferenceKey,
  slabCutKinds,
  snapToLinkedWallFace,
  summarizeLinkedModels,
  surfaceBoundPlacement,
  withoutInternalNotesOnWire,
  withoutPrivateNote,
  type AudienceWithheld,
  type BimElement,
  type Changeset,
  type QuantityDeltaEvidence,
  type Connection,
  type Level,
  type LinkedModelSummary,
  type LinkedOpening,
  type LinkedOpeningKind,
  type LinkedSpace,
  type LinkedSurfaceElement,
  type LinkedSystem,
  type LinkedSurfaceSource,
  type LinkedWallSegment,
  type LinkedWallSnap,
  type ModelSettings,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type Revision,
  meshFileIdsOf,
  underlayVectorsIdOf,
  elementCount,
  timedWork,
} from "@permitzip/bim-kernel";
import { activePackSet, installedFirstPartyPacks, modelPackSet, modelStatePackSet, withModelStatePacks, withPackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import { policyContextSchema, policyForModel, type PolicyContext } from "@permitzip/bim-kernel/policy";
import { scriptReadsSchema, type ScriptReads } from "@permitzip/bim-library";
import type { ScanCloud } from "@permitzip/bim-kernel";
import type { MergeProposalChecks, RiskTrendReport } from "@permitzip/bim-lint";

/**
 * The slice of a model a script reads (SCRIPTING-PROPOSAL §5.1): only what
 * its `reads` names, so a host serialises little and a script can't wander.
 * Reading beyond it is a plain error naming what to add.
 */

export const SLICE_FORMAT = "mutinybim-slice";

const variantReviewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("verified_prefix"), purpose: z.literal("review_only") }).strict(),
  z.object({ state: z.literal("not_reviewed"), reason: z.enum(["selection", "unavailable", "saved_head", "lineage"]) }).strict(),
]);
export type SliceVariantReview = z.infer<typeof variantReviewSchema>;

const comparePin = z.object({ lineageId: z.string().max(64), versionId: z.string().max(64), revision: z.number().int().min(0) }).strict();
const compareIds = z.array(z.string().max(200)).max(500);
const compareToBaseSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_reviewed"), reason: z.enum(["selection", "base", "unavailable"]), problem: z.string().max(400).optional() }).strict(),
  z.object({
    state: z.literal("compared"), purpose: z.literal("review_only"), base: comparePin,
    options: z.array(z.discriminatedUnion("state", [
      z.object({ id: z.string().max(64), state: z.literal("not_comparable"), reason: z.enum(["unavailable", "saved_head", "lineage"]) }).strict(),
      z.object({
        id: z.string().max(64), state: z.literal("compared"), saved: comparePin,
        added: compareIds, removed: compareIds, unchanged: compareIds,
        changed: z.array(z.object({ id: z.string().max(200), kind: z.string().max(120), categories: z.array(z.enum(COMPARE_TO_BASE_CATEGORIES)).max(COMPARE_TO_BASE_CATEGORIES.length) }).strict()).max(500),
        unresolved: z.array(z.object({ id: z.string().max(200), reason: z.enum(["unread", "absent_both", "kind_changed"]) }).strict()).max(500),
        interfaces: z.array(z.object({ id: z.string().max(64), label: z.string().max(120), state: z.enum(["changed", "unchanged", "unresolved"]),
          changedIds: compareIds, unresolvedIds: compareIds }).strict()).max(12),
      }).strict(),
    ])).max(6),
  }).strict(),
]);
/** `reads.compareToBase` as the host read it (#2353): element ids and changed field groups only, never values. */
export type SliceCompareToBase = CompareToBaseReview;

/** Sanitized full-model snapshot for one comparable option branch (`reads.compareToBase.metrics: true`, #2353 / #2262). */
export interface SliceCompareToBaseOptionSnapshot {
  readonly id: string;
  readonly saved: { readonly lineageId: string; readonly versionId: string; readonly revision: number };
  readonly lineageRole?: string;
  readonly model: ModelState;
  readonly changedIds: readonly ElementId[];
}

export type SliceOptionCopyRefusalReason =
  | "not_found"
  | "ambiguous"
  | "role_not_option"
  | "wrong_parent"
  | "stale_base"
  | "closed"
  | "unavailable"
  | "snapshot_limit";

export interface SliceOptionCopyRefusal {
  readonly requested: string;
  readonly lineageId?: string;
  readonly name?: string;
  readonly role?: string;
  readonly reason: SliceOptionCopyRefusalReason;
  readonly message: string;
}

/** Sanitized full-model snapshot for one verified `option` lineage copy (`reads.optionCopies`, #2262). */
export interface SliceOptionCopySnapshot {
  readonly lineageId: string;
  readonly modelId: string;
  readonly label: string;
  readonly lineageRole: "option";
  readonly state: "open" | "frozen";
  readonly parentModelId: string;
  readonly parentLineageId: string;
  readonly baseRevision: number;
  readonly headRevision: number;
  readonly model: ModelState;
  readonly changedIds: readonly ElementId[];
}

export type SliceOptionCopies =
  | {
      readonly available: true;
      readonly parentModelId: string;
      readonly parentLineageId: string;
      readonly baseRevision: number;
      readonly copies: readonly SliceOptionCopySnapshot[];
      readonly refused: readonly SliceOptionCopyRefusal[];
    }
  | {
      readonly available: false;
      readonly reason: string;
    };

export type SliceCompareToBaseSnapshots =
  | {
      readonly available: true;
      readonly base: ModelState;
      readonly options: readonly SliceCompareToBaseOptionSnapshot[];
    }
  | {
      readonly available: false;
      readonly reason: string;
    };

export type SliceSavedVersionGuardReason =
  | "not_a_branch"
  | "unknown_version"
  | "ambiguous_version"
  | "other_model"
  | "not_saved"
  | "not_at_saved_head"
  | "backwards_versions"
  | "unavailable"
  | "invalid_range"
  | "missing_actor"
  | "boundary_actor_mismatch"
  | "history_incomplete"
  | "intervening_edits";

export type SliceSavedVersionGuard =
  | {
      readonly status: "clean";
      readonly branchId: string;
      readonly branchName: string;
      readonly revision: number;
      readonly versionId: string;
      readonly versionName: string;
      readonly fromRevision: number;
      readonly previousVersionId?: string;
      readonly previousVersionName?: string;
      readonly checkedRevisions: number;
    }
  | {
      readonly status: "refused";
      readonly reason: SliceSavedVersionGuardReason;
      readonly message: string;
      readonly branchId?: string;
      readonly branchName?: string;
      readonly revision?: number;
      readonly versionId?: string;
      readonly versionName?: string;
      readonly fromRevision?: number;
      readonly previousVersionId?: string;
      readonly previousVersionName?: string;
      readonly checkedRevisions?: number;
      readonly missingRevisionCount?: number;
      readonly interveningRevisions?: readonly number[];
      readonly interveningActorCount?: number;
    };

const compareToBaseSnapshotsSchema: z.ZodType<SliceCompareToBaseSnapshots> = z.discriminatedUnion("available", [
  z.object({
    available: z.literal(true),
    base: z.custom<ModelState>((v) => typeof v === "object" && v !== null && typeof (v as { modelId?: unknown }).modelId === "string" && typeof (v as { elements?: unknown }).elements === "object" && (v as { elements?: unknown }).elements !== null),
    options: z.array(z.object({
      id: z.string().max(64),
      saved: comparePin,
      lineageRole: z.string().max(120).optional(),
      model: z.custom<ModelState>((v) => typeof v === "object" && v !== null && typeof (v as { modelId?: unknown }).modelId === "string" && typeof (v as { elements?: unknown }).elements === "object" && (v as { elements?: unknown }).elements !== null),
      changedIds: z.array(z.custom<ElementId>((v) => typeof v === "string" && v.length <= 200)).max(25_000),
    }).strict()).max(6),
  }).strict(),
  z.object({
    available: z.literal(false),
    reason: z.string().min(1).max(1000),
  }).strict(),
]);

const optionCopyRefusalReasonSchema = z.enum([
  "not_found",
  "ambiguous",
  "role_not_option",
  "wrong_parent",
  "stale_base",
  "closed",
  "unavailable",
  "snapshot_limit",
]);

const optionCopiesSchema: z.ZodType<SliceOptionCopies> = z.discriminatedUnion("available", [
  z.object({
    available: z.literal(true),
    parentModelId: z.string().min(1).max(200),
    parentLineageId: z.string().min(1).max(64),
    baseRevision: z.number().int().min(0),
    copies: z.array(z.object({
      lineageId: z.string().min(1).max(64),
      modelId: z.string().min(1).max(200),
      label: z.string().min(1).max(200),
      lineageRole: z.literal("option"),
      state: z.enum(["open", "frozen"]),
      parentModelId: z.string().min(1).max(200),
      parentLineageId: z.string().min(1).max(64),
      baseRevision: z.number().int().min(0),
      headRevision: z.number().int().min(0),
      model: z.custom<ModelState>((v) => typeof v === "object" && v !== null && typeof (v as { modelId?: unknown }).modelId === "string" && typeof (v as { elements?: unknown }).elements === "object" && (v as { elements?: unknown }).elements !== null),
      changedIds: z.array(z.custom<ElementId>((v) => typeof v === "string" && v.length <= 200)).max(25_000),
    }).strict()).max(4),
    refused: z.array(z.object({
      requested: z.string().min(1).max(120),
      lineageId: z.string().min(1).max(64).optional(),
      name: z.string().min(1).max(200).optional(),
      role: z.string().min(1).max(120).optional(),
      reason: optionCopyRefusalReasonSchema,
      message: z.string().min(1).max(1000),
    }).strict()).max(50),
  }).strict(),
  z.object({
    available: z.literal(false),
    reason: z.string().min(1).max(1000),
  }).strict(),
]);

const savedVersionGuardReasonSchema = z.enum([
  "not_a_branch",
  "unknown_version",
  "ambiguous_version",
  "other_model",
  "not_saved",
  "not_at_saved_head",
  "backwards_versions",
  "unavailable",
  "invalid_range",
  "missing_actor",
  "boundary_actor_mismatch",
  "history_incomplete",
  "intervening_edits",
]);

const savedVersionGuardSchema: z.ZodType<SliceSavedVersionGuard> = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("clean"),
    branchId: z.string().min(1).max(64),
    branchName: z.string().max(200),
    revision: z.number().int().min(0),
    versionId: z.string().min(1).max(200),
    versionName: z.string().max(200),
    fromRevision: z.number().int().min(0),
    previousVersionId: z.string().min(1).max(200).optional(),
    previousVersionName: z.string().max(200).optional(),
    checkedRevisions: z.number().int().min(0),
  }).strict(),
  z.object({
    status: z.literal("refused"),
    reason: savedVersionGuardReasonSchema,
    message: z.string().min(1).max(1000),
    branchId: z.string().min(1).max(64).optional(),
    branchName: z.string().max(200).optional(),
    revision: z.number().int().min(0).optional(),
    versionId: z.string().min(1).max(200).optional(),
    versionName: z.string().max(200).optional(),
    fromRevision: z.number().int().min(0).optional(),
    previousVersionId: z.string().min(1).max(200).optional(),
    previousVersionName: z.string().max(200).optional(),
    checkedRevisions: z.number().int().min(0).optional(),
    missingRevisionCount: z.number().int().min(0).optional(),
    interveningRevisions: z.array(z.number().int().min(0)).max(300).optional(),
    interveningActorCount: z.number().int().min(0).optional(),
  }).strict(),
]);

/** Hosted branch metadata carried on a script slice when the model server supports branches. */
export interface SliceBranchInfo {
  /** Started by the viewer or their assistant. Absent when the host cannot say. */
  readonly mine?: boolean;
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly baseRevision: number;
  /** #1339: the branch this one was started from; null (or absent, on an older host) when it was started from Main. */
  readonly parentId?: string | null;
  /** Waiting proposal with any automated checks. Null if none, absent when the host cannot tell. */
  readonly proposal?: SliceBranchProposal | null;
}

/**
 * The open merge proposal into the parent of a branch, with the automated checks
 * the host ran over what the branch changed when it was proposed (like CI on
 * a pull request). Read on `branches.list` / `branches.current`.
 */
export interface SliceBranchProposal {
  readonly id: string;
  /** A host can confirm a waiting status without publishing check details. */
  readonly state: string;
  readonly summary?: string;
  /** Who proposed it (the host's id for the person or agent). */
  readonly proposedBy?: string;
  readonly proposedAt?: string;
  /** The branch revision proposed (and checked). */
  readonly branchHead?: number;
  /** The parent revision when the merge was proposed. Absent when the host couldn't preview the merge. */
  readonly mainHead?: number;
  /** Clash, validation and Print Proof findings over what the branch changed. The target branch may require passing checks. */
  readonly checks?: MergeProposalChecks;
}

/** One later issue and the sheets it issued next. No storage keys, download links or actor details. */
const issuedAgainRowSchema = z.object({
  id: z.string().min(1), name: z.string(), every: z.boolean(),
  nextId: z.string().min(1), nextName: z.string(), issuedAt: z.string(),
  sheets: z.array(z.string().min(1).max(60)).min(1).max(500),
});
export type IssuedAgainRow = z.infer<typeof issuedAgainRowSchema>;

export interface ModelSlice {
  readonly format: typeof SLICE_FORMAT;
  readonly version: 1;
  readonly modelId: string;
  readonly revision: number;
  readonly reads: ScriptReads;
  /** The person's selection when the run started (`reads.ids: "selection"`). */
  readonly selection: readonly string[];
  readonly elements: Readonly<Record<string, BimElement>>;
  /** Lock status of disclosed records only. Never copy a private group or its name. */
  readonly scheduleLockedIds?: readonly string[];
  /** Connections with both ends in the slice. */
  readonly connections: readonly Connection[];
  readonly settings: ModelSettings;
  /**
   * Features the model server holding this model advertises: edits the
   * script makes are decided under them, as the server will decide them, so
   * a newer shape the server can't store is refused in the run, not at apply.
   */
  readonly features: readonly string[];
  /** A partial read may contain every sheet, or certify only the included
   * lookup keys with no competing omitted ID or number. No omitted names travel. */
  readonly sheetReads?: "all" | readonly string[];
  /**
   * The add-ons the model uses, as the host resolved them: the first-party
   * trades it installed and the model's own (its pins and add-on switches).
   * A sealed runner starts with none and installs exactly these, so the
   * kernel decides the script's edits as the model server will. Absent: the
   * run uses whatever the running process installed (a laptop, a test).
   */
  readonly addOns?: readonly ScriptAddOn[];
  /**
   * Part types the host's library offers this run, by the type id a placement
   * uses (a firm's parts): only ids the script's `reads.partTypes` name and
   * the model doesn't have yet. `equipment.place` sends one's definition, as
   * it does a built-in's. The open kit ships none; a host fills it from its
   * own library. Absent: built-in and model part types only.
   */
  readonly partLibrary?: Readonly<Record<string, PartTypeDefinition>>;
  /**
   * The calculations of `reads.calc` that read the model and that this slice
   * holds everything for: every element of the kinds the calc declares, or the
   * whole model when it declares none. `ctx.calc` refuses a model-reading calc
   * that isn't here (unless the script's own `reads.kinds` cover the calc's
   * kinds), so a calc never answers from part of a model. Absent: none.
   */
  readonly calcs?: readonly string[];
  /** Every element and connection of this snapshot was sent. Older slices omit this proof. */
  readonly complete?: true;
  /** Levels whose floor plan (`documents.floorPlans`, or the import's) someone deleted. Deleted records don't travel, so a whole read names them. */
  readonly removedFloorPlans?: readonly string[];
  /** The host exporter's project for generated product identities. Absent for a standalone run. */
  readonly exportProjectId?: string;
  /** The runner cannot fit the model's complete solid geometry in its input. */
  readonly exportMeshLimit?: true;
  /** Digests already in the model whose surface files the host has but the isolated runner cannot receive. */
  readonly exportUnavailableSurfaces?: readonly string[];
  /** The host loaded one level or zone of the model, so what lies outside it is missing whatever the reads name. */
  readonly areaOnly?: true;
  /** Stair reads include registered slab cutters. Record confirmed absences and implicit story coverage. */
  readonly arrivalReads?: { readonly missingSlabs: readonly string[]; readonly stories: boolean };
  /**
   * Host-controlled opt-in: true only when the host verified that the caller
   * (and agent acting on their behalf) is authorized to read org/team-scoped
   * `privateNote` fields. Absent/false (default, fail-closed) strips `privateNote`.
   */
  readonly includePrivateNotes?: boolean;
  /** Count-only summary of private notes withheld when this slice was stripped (`includePrivateNotes` false). Never carries note text. */
  readonly audienceWithheld?: {
    readonly outside: AudienceWithheld;
    readonly byParty?: Readonly<Record<string, AudienceWithheld>>;
  };
  /** Current hosted branch this slice was read from (null when on Main; undefined when server does not support branches). */
  readonly branch?: SliceBranchInfo | null;
  /** Hosted branches known on this model slice (undefined when server does not support branches). */
  readonly branches?: readonly SliceBranchInfo[];
  /** Authoritative branch heads on a bounded, report-only read. */
  readonly branchStatus?: readonly BranchRevisionStatus[];
  /** Authorized model review rows, only when explicitly requested and supported by the host. */
  readonly pullRequests?: readonly ScriptPullRequest[];
  /** `reads.branchQuestions`, as far as the caller may read. Absent on a host without branches or without this read. */
  readonly branchQuestions?: SliceBranchQuestions;
  /** `reads.coordination`, filtered by the caller's branch and restricted-source access (#2793). */
  readonly coordination?: SliceCoordination;
  /** Only the verdict crosses the sandbox. The caller supplied the pins. */
  readonly orderedVariants?: SliceVariantReview;
  /** `reads.compareToBase`: ids and changed field groups per option, as far as the caller may read each branch. */
  readonly compareToBase?: SliceCompareToBase;
  /** `reads.compareToBase.metrics`: sanitized full-model snapshots for base and comparable options only (private notes stripped). */
  readonly compareToBaseSnapshots?: SliceCompareToBaseSnapshots;
  /** `reads.optionCopies`: authorized sanitized full-model snapshots of child `option` lineage copies (private notes stripped, #2262). */
  readonly optionCopies?: SliceOptionCopies;
  /** `reads.savedVersionGuard`: intervening-editor guard verdict on the current option branch (#2353 / #3485). */
  readonly savedVersionGuard?: SliceSavedVersionGuard;
  /**
   * Optional revision used to seed deterministic `ctx.id(...)` / `ctx.random()` values.
   * When rebasing a previewed script onto a newer disjoint HEAD, passing the preview's
   * `base_revision` keeps newly created element IDs identical to the approved preview.
   */
  readonly seedRevision?: number;
  /** Linked IFC/architectural reference sources attached by the host for read-only geometric queries and wall-face snapping. */
  /** Only a host with a complete, untruncated inventory may attest this. */
  readonly moveLinkInventoryComplete?: true;
  readonly linkedSources?: readonly LinkedSurfaceSource[];
  /** The model has linked models the host couldn't read, or `linkedSources` holds only part of them. */
  readonly linkedIncomplete?: true;
  /** Names of the linked models the host couldn't read. They are not in `linkedSources`. */
  readonly linkedUnread?: readonly string[];
  readonly linkedSamples?: readonly LinkedPointSample[];
  /**
   * `reads.pointClouds`: the linked point clouds the host read for this run, each a bounded sample in model mm with
   * the unit and placement the person stated when linking it (`building.scanSlice`, `fitWalls`, `scanDeviation`).
   * The host checks each file against its digest first. Absent: the host links none or reads none.
   */
  readonly pointClouds?: readonly ScanCloud[];
  /** `reads.undo`: the history an undo step is decided on, read by the host on this slice's branch, or why it couldn't be read. */
  readonly undo?: ScriptUndoHistory;
  /** `reads.versionDelta`: the quantity change between two saved versions, read by the host, or why it couldn't be read (#2274). */
  readonly versionDelta?: ScriptVersionDelta;
  /** `reads.asBuiltDifferences`: element-level as-built differences with recorded reasons between two saved versions, read by the host (#2261). */
  readonly asBuiltDifferences?: ScriptAsBuiltDifferences;
  readonly issuedAgain?: IssuedAgainRow[];
  /** `reads.stageAt`: the construction stage of the named elements at saved revisions, read by the host, or why it couldn't be read (#2350). */
  readonly stageAt?: ScriptStageAt;
  /** `reads.metricsSeries`: a metrics milestone series across saved versions, read by the host, or why it couldn't be read (#2298). */
  readonly metricsSeries?: ScriptMetricsSeries;
  /** `reads.riskTrend`: the risk report trend across saved versions, read by the host, or why it couldn't be read (#2282). */
  readonly riskTrend?: ScriptRiskTrend;
  /** Project/model-scoped read-only firm & project policy snapshot (lookup tables, design limits, lifecycle stage) attached by the host. */
  readonly policy?: PolicyContext;
}

/** What `reads.metricsSeries` gives a run: an intact `MetricsPackageSeries`, or the host's refusal in words. */
export type ScriptMetricsSeries = MetricsPackageSeries | { readonly refused: string };

/** One element's construction stage at one saved revision (`schedule.stageAt`). */
export type ScriptStageAtRow =
  | { readonly id: string; readonly state: "absent" | "unread" }
  | { readonly id: string; readonly state: "unassigned"; readonly kind: string }
  | {
      readonly id: string; readonly state: "assigned"; readonly kind: string; readonly stageId: string;
      readonly stage: { readonly id: string; readonly name: string; readonly order: number; readonly start?: string; readonly finish?: string } | null;
    };

/**
 * What `reads.stageAt` gives a run: per revision asked, the revision it
 * resolved to (and the saved version, when one names it) and one row per
 * assessed element; the ids past the 40-element limit; or the host's reason,
 * in words, that it couldn't read them.
 */
export type ScriptStageAt =
  | {
      readonly modelId: string;
      readonly head: number;
      readonly revisions: readonly {
        readonly at: string | number; readonly revision: number; readonly versionId?: string; readonly name?: string;
        readonly rows: readonly ScriptStageAtRow[];
      }[];
      readonly notAssessed: readonly string[];
    }
  | { readonly refused: string };

/** One end of `reads.versionDelta`: the saved version it resolved to. */
export interface ScriptSavedVersion {
  readonly versionId: string;
  readonly name: string;
  readonly revision: number;
}

/** Elements of one kind added, modified and removed between two saved versions. */
export type ScriptVersionKindCounts = ModelDiffKindCounts;
export type ScriptVersionElementCounts = ModelDiffElementCounts;

/**
 * What `reads.versionDelta` gives a run: the saved versions it resolved, how
 * many elements changed between them, one quantity line per measure and group
 * (with the elements that account for it) and the lines' digest; or the
 * host's reason, in words, that it couldn't read them.
 */
export type ScriptVersionDelta =
  | {
      readonly modelId: string;
      readonly from: ScriptSavedVersion;
      readonly to: ScriptSavedVersion;
      readonly changedCount: number;
      readonly elements: ScriptVersionElementCounts;
      readonly lines: readonly QuantityDeltaEvidence[];
      readonly digest: string;
    }
  | { readonly refused: string };

/** What `reads.riskTrend` gives a run: the computed `RiskTrendReport` across saved versions, or the host's reason in words that it couldn't be read (#2282). */
export type ScriptRiskTrend =
  | { readonly modelId: string; readonly trend: RiskTrendReport }
  | { readonly refused: string };

/** What `reads.asBuiltDifferences` gives a run: the two resolved versions and the kernel's `asBuiltDifferences` report, or why it couldn't be read (#2261). */
export type ScriptAsBuiltDifferences =
  | {
      readonly modelId: string;
      readonly from: ScriptSavedVersion;
      readonly to: ScriptSavedVersion;
      readonly report: AsBuiltDifferencesReport;
    }
  | { readonly refused: string };

/** Most changesets a slice carries for `reads.undo` (the model server's own `undo_history` limit). */
export const MAX_SLICE_UNDO_CHANGESETS = 300;
/** How many recent saves `reads: { undo: true }` reads. */
export const RECENT_UNDO_CHANGESETS = 100;

/**
 * What `reads.undo` gives a run: the committed changesets on the script's
 * branch from the declared revision to the slice's revision (oldest first)
 * and the actor the host runs the script as (an undo may only take back that
 * actor's own revisions), or the host's reason it couldn't read them.
 */
export type ScriptUndoHistory =
  | { readonly actorId: string; readonly history: readonly Changeset[] }
  | { readonly refused: string };

/** Options controlling how `sliceModel` builds a script's model slice. */
export interface SliceModelOptions {
  /** A checks script editing only levels may affect stairs on other storeys. */
  readonly arrivalLevelReaders?: boolean;
  /** The model given is one level or zone of a larger one. */
  readonly areaOnly?: boolean;
  /**
   * Host-controlled opt-in to keep org/team-scoped `privateNote` fields in the
   * slice for authorized internal users and agents acting on their behalf
   * (default `false`, fail-closed).
   */
  readonly includePrivateNotes?: boolean;
  /** Current hosted branch metadata when read from a branch-capable model server (null on Main). */
  readonly branch?: SliceBranchInfo | null;
  /** Hosted branches known on the model when read from a branch-capable model server. */
  readonly branches?: readonly SliceBranchInfo[];
  /** Authoritative branch heads on a bounded, report-only read. */
  readonly branchStatus?: readonly BranchRevisionStatus[];
  /** Authorized model review rows, only when explicitly requested and supported by the host. */
  readonly pullRequests?: readonly ScriptPullRequest[];
  /** `reads.branchQuestions`: the elements its questions are pinned to that this model has join the slice, so a reply can be pinned to them. */
  readonly branchQuestions?: SliceBranchQuestions;
  /** `reads.coordination`: cross-branch assignments, dependencies, notices, and question resolution proposals/decisions. */
  readonly coordination?: SliceCoordination;
  /** Only the verdict crosses the sandbox. The caller supplied the pins. */
  readonly orderedVariants?: SliceVariantReview;
  /** `reads.compareToBase`: ids and changed field groups per option, as far as the caller may read each branch. */
  readonly compareToBase?: SliceCompareToBase;
  /** `reads.compareToBase.metrics`: sanitized full-model snapshots for base and comparable options only (private notes stripped). */
  readonly compareToBaseSnapshots?: SliceCompareToBaseSnapshots;
  /** `reads.optionCopies`: authorized sanitized full-model snapshots of child `option` lineage copies (private notes stripped, #2262). */
  readonly optionCopies?: SliceOptionCopies;
  /** `reads.savedVersionGuard`: intervening-editor guard verdict on the current option branch (#2353 / #3485). */
  readonly savedVersionGuard?: SliceSavedVersionGuard;
  /** Optional revision used to seed deterministic IDs during disjoint HEAD rebase. */
  readonly seedRevision?: number;
  /** Linked architectural/IFC surface sources to expose via `ctx.model.linked*` and `ctx.model.snapToLinkedWall`. */
  /** Only a host with a complete, untruncated inventory may attest this. */
  readonly moveLinkInventoryComplete?: true;
  readonly linkedSources?: readonly LinkedSurfaceSource[];
  /** The model has linked models the host couldn't read, or `linkedSources` holds only part of them. */
  readonly linkedIncomplete?: true;
  /** Names of the linked models the host couldn't read. They are not in `linkedSources`. */
  readonly linkedUnread?: readonly string[];
  readonly linkedSamples?: readonly LinkedPointSample[];
  /** `reads.pointClouds`: the linked point clouds the host read, with their samples. */
  readonly pointClouds?: readonly ScanCloud[];
  /**
   * `reads.undo`: the history the host read on this branch (or why it couldn't). Every element the
   * changesets touched joins the slice, so the undo restores and removes against what stands now.
   */
  readonly undo?: ScriptUndoHistory;
  /** `reads.versionDelta`: what the host read between the two saved versions (or why it couldn't). */
  readonly versionDelta?: ScriptVersionDelta;
  /** `reads.asBuiltDifferences`: what the host read of as-built differences between two saved versions (or why it couldn't). */
  readonly asBuiltDifferences?: ScriptAsBuiltDifferences;
  readonly issuedAgain?: IssuedAgainRow[];
  /** `reads.stageAt`: what the host read of the named elements' stages at saved revisions (or why it couldn't). */
  readonly stageAt?: ScriptStageAt;
  /** `reads.metricsSeries`: the metrics milestone series read across saved versions (or why it couldn't). */
  readonly metricsSeries?: ScriptMetricsSeries;
  /** `reads.riskTrend`: what the host read across saved versions for `checks.riskTrend` (or why it couldn't). */
  readonly riskTrend?: ScriptRiskTrend;
  /** Project/model-scoped read-only firm & project policy snapshot attached by the host. */
  readonly policy?: PolicyContext;
}

/** The calculation registry scripts run (pure: no files, no network). */
export const scriptCalcs = builtinCalcRegistry();

/** At most this many library part types ride in one slice. */
export const MAX_SLICE_LIBRARY_PARTS = 500;

/** One add-on a slice names: its id, version, and optional pin digest/tier the model uses. */
export interface ScriptAddOn {
  readonly id: string;
  readonly version: string;
  readonly digest?: string;
  readonly tier?: string;
}

/**
 * The add-ons `model` uses in this process: the installed first-party packs,
 * then the model's own set (resolved from its state, else what the host bound
 * to its id), each once, in that order.
 */
export function modelAddOns(model: ModelState): ScriptAddOn[] {
  const own = (modelStatePackSet(model) ?? modelPackSet(model.modelId))?.packs ?? [];
  const base = installedFirstPartyPacks().filter((p) => !own.some((o) => o.manifest.id === p.manifest.id));
  const pins = model.settings.packs ?? [];
  return [...base, ...own].map((p) => {
    const pin = pins.find((x) => x.id === p.manifest.id && x.version === p.manifest.version);
    return {
      id: p.manifest.id,
      version: p.manifest.version,
      ...(pin?.digest !== undefined ? { digest: pin.digest } : {}),
      ...(pin?.tier !== undefined ? { tier: pin.tier } : {}),
    };
  });
}

const sliceBranchInfoSchema = z.object({
  mine: z.boolean().optional(),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  state: z.string().min(1).max(40),
  baseRevision: z.number().int().min(0),
  parentId: z.string().min(1).max(64).nullable().optional(),
  proposal: z.object({
    id: z.string().min(1).max(200),
    state: z.string().min(1).max(40),
    summary: z.string().max(400).optional(),
    proposedBy: z.string().max(300).optional(),
    proposedAt: z.string().max(64).optional(),
    branchHead: z.number().int().min(0).optional(),
    mainHead: z.number().int().min(0).optional(),
    checks: z.custom<MergeProposalChecks>((v) => typeof v === "object" && v !== null && (v as { version?: unknown }).version === 1).optional(),
  }).nullable().optional(),
});

/** Only host-sampled intersections are carried. Box heights never populate this field. */
const linkedPointSampleSchema = z.object({
  xMm: z.number().finite(), yMm: z.number().finite(),
  status: z.enum(["hit", "ambiguous", "no_hit", "partial", "unavailable"]),
  hits: z.array(z.object({
    modelId: z.string().min(1).max(200), revision: z.string().min(1).max(200),
    globalId: z.string().min(1).max(200), ifcClass: z.string().min(1).max(120),
    zMm: z.array(z.number().finite()).min(1).max(8),
  })).max(16),
});
export type LinkedPointSample = z.infer<typeof linkedPointSampleSchema>;

/** The systems a linked object is in, as its file calls them. */
const linkedSystemsSchema = z.array(z.object({ name: z.string().min(1).max(200).optional(), predefinedType: z.string().min(1).max(200).optional(), objectType: z.string().min(1).max(200).optional() })).max(16).optional();

/** Most corners one ring of a linked room's outline carries into a script. A host simplifies to fit. */
export const MAX_LINKED_FOOTPRINT_POINTS = 64;

const linkedSurfaceElementSchema = z.object({
  globalId: z.string().min(1).max(200),
  name: z.string().max(400),
  ifcClass: z.string().min(1).max(120),
  kind: z.string().max(120),
  storey: z.string().max(200).nullable().optional(),
  box: z.tuple([
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
  ]),
  hull: z.array(z.number().finite()).max(512).optional(),
  trianglesMm: z.array(z.number().finite()).min(9).max(2048 * 9).refine(v => v.length % 9 === 0).optional(),
  straight: z.object({
    from: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]), to: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    shape: z.enum(["round", "rect"]), widthMm: z.number().finite().positive(), heightMm: z.number().finite().positive(),
    side: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  }).optional(),
  wallCuts: z.array(z.object({ zMm: z.number().finite(), segments: z.array(z.number().finite()).max(8192) })).max(64).optional(),
  // What the linked file states, as the host read it. Absent from indexes built before a host read them.
  number: z.string().max(200).optional(),
  typeName: z.string().max(400).optional(),
  typeClass: z.string().min(1).max(120).optional(),
  predefinedType: z.string().min(1).max(120).optional(),
  systems: linkedSystemsSchema,
  revitSystems: linkedSystemsSchema,
  isExternal: z.boolean().optional(),
  uValueWPerM2K: z.number().finite().positive().optional(),
  shgc: z.number().min(0).max(1).optional(),
  hostGlobalId: z.string().min(1).max(200).optional(),
  occupancyType: z.string().max(200).optional(),
  occupants: z.number().finite().min(0).optional(),
  footprint: z.array(z.number().finite()).min(6).max(MAX_LINKED_FOOTPRINT_POINTS * 2).refine(v => v.length % 2 === 0).optional(),
  footprintHoles: z.array(z.array(z.number().finite()).min(6).max(MAX_LINKED_FOOTPRINT_POINTS * 2).refine(v => v.length % 2 === 0)).max(8).optional(),
  footprintSource: z.string().min(1).max(40).optional(),
});

/** A complete native read can still omit linked placements or some of a placement's elements. */
export function linkedGeometryIncomplete(slice: ModelSlice | undefined, sources = slice?.linkedSources): boolean {
  return !!(slice?.linkedIncomplete || sources?.some(s => s.partlyRead));
}

export function linkedGeometryWarning(slice: ModelSlice | undefined, sources = slice?.linkedSources): string | undefined {
  return linkedGeometryIncomplete(slice, sources)
    ? "Only the linked geometry supplied by the host was checked. Its coverage is incomplete."
    : undefined;
}

/** The most unread linked models a slice names. */
export const MAX_SLICE_UNREAD_LINKS = 32;
/** What a check says of linked models the host couldn't read, or undefined when it read them all. */
export function unreadLinksWords(labels: readonly string[] | undefined): string | undefined {
  if (!labels?.length) return undefined;
  const more = labels.length > 4 ? ` and ${labels.length - 4} more` : "";
  return `Linked models not read: ${labels.slice(0, 4).map((label) => `"${label}"`).join(", ")}${more}. Nothing was checked against ${labels.length === 1 ? "it" : "them"}.`;
}
const linkedSurfaceSourceSchema = z.object({
  verifiedEmpty: z.literal(true).optional(),
  partlyRead: z.literal(true).optional(),
  linkId: z.string().min(1).max(200).optional(),
  versionId: z.string().min(1).max(200).optional(),
  modelId: z.string().min(1).max(200),
  label: z.string().max(400),
  elements: z.array(linkedSurfaceElementSchema).max(50_000),
  revision: z.string().max(200).optional(),
  discipline: z.enum(["architecture", "structure", "mep", "other"]).optional(),
  storeys: z.array(z.object({ name: z.string().max(200), elevationMm: z.number().finite() })).max(500).optional(),
});

/** Most kinds a slice counts for `reads.versionDelta`: more kinds than a model has. */
export const MAX_SLICE_VERSION_DELTA_KINDS = VERSION_DELTA_MAX_KINDS;

/** Most quantity lines a slice carries for `reads.versionDelta`; the host refuses more in words before it builds the slice. */
export const MAX_SLICE_VERSION_DELTA_LINES = 5000;
/** Most as-built difference rows a slice carries for `reads.asBuiltDifferences`. */
export const MAX_SLICE_AS_BUILT_DIFFERENCES = 2000;
const stageAtStageSchema = z.object({
  id: z.string().min(1).max(200), name: z.string().min(1).max(400), order: z.number().int().min(0),
  start: z.string().max(40).optional(), finish: z.string().max(40).optional(),
});
const stageAtRowSchema = z.union([
  z.object({ id: z.string().min(1).max(200), state: z.enum(["absent", "unread"]) }),
  z.object({ id: z.string().min(1).max(200), state: z.literal("unassigned"), kind: z.string().min(1).max(200) }),
  z.object({ id: z.string().min(1).max(200), state: z.literal("assigned"), kind: z.string().min(1).max(200), stageId: z.string().min(1).max(200), stage: stageAtStageSchema.nullable() }),
]);
const savedVersionSchema = z.object({ versionId: z.string().min(1).max(200), name: z.string().max(200), revision: z.number().int().min(0) });
const scanTriple = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
/** A linked point cloud's sample as a host sends it (`ScanCloud` in the kernel). */
const scanCloudSchema = z.looseObject({
  linkId: z.string().min(1).max(64),
  label: z.string().max(200),
  digest: z.string().regex(/^sha384:[0-9a-f]{96}$/),
  format: z.literal("las"),
  version: z.string().max(10),
  pointFormat: z.number().int().min(0).max(10),
  units: z.enum(["m", "mm", "ft", "us_ft"]),
  basis: z.union([
    z.looseObject({ kind: z.literal("file_origin") }),
    z.looseObject({ kind: z.literal("stated"), translationMm: z.looseObject({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }), rotationDeg: z.number().finite() }),
  ]),
  synthetic: z.boolean(),
  crs: z.looseObject({
    records: z.array(z.looseObject({ where: z.enum(["vlr", "evlr"]), recordId: z.number().int(), bytes: z.number().int().min(0) })).max(32),
    wkt: z.string().max(400).nullable(),
    interpreted: z.literal(false),
  }),
  pointCount: z.number().int().min(1),
  headerBounds: z.looseObject({ min: scanTriple, max: scanTriple }),
  voxelMm: z.number().positive(),
  boundsMm: z.looseObject({ min: scanTriple, max: scanTriple }),
  points: z.array(z.number().finite()).max(3 * 60_000).refine((p) => p.length % 3 === 0, "three numbers a point"),
});

/** For reading a slice a host sent (the runner's input). Elements and settings stay the kernel's to check when commands run. */
export const modelSliceSchema = z.object({
  format: z.literal(SLICE_FORMAT),
  version: z.literal(1),
  modelId: z.string().min(1).max(200),
  revision: z.number().int().min(0),
  reads: scriptReadsSchema,
  selection: z.array(z.string().max(200)).max(5000),
  elements: z.record(z.string(), z.custom<BimElement>((v) => typeof v === "object" && v !== null && typeof (v as { kind?: unknown }).kind === "string")),
  connections: z.array(z.custom<Connection>((v) => typeof v === "object" && v !== null)),
  settings: z.custom<ModelSettings>((v) => typeof v === "object" && v !== null),
  features: z.array(z.string().max(120)).max(MAX_PROTOCOL_FEATURES),
  sheetReads: z.union([z.literal("all"), z.array(z.string())]).optional(),
  addOns: scriptAddOnsSchema.optional(),
  partLibrary: z
    .record(z.string().min(1).max(200), z.custom<PartTypeDefinition>((v) => typeof v === "object" && v !== null && typeof (v as { typeName?: unknown }).typeName === "string"))
    .refine((r) => Object.keys(r).length <= MAX_SLICE_LIBRARY_PARTS, `A slice carries at most ${MAX_SLICE_LIBRARY_PARTS} library part types`)
    .optional(),
  calcs: z.array(z.string().min(1).max(120)).max(50).optional(),
  complete: z.literal(true).optional(),
  removedFloorPlans: z.array(z.string().min(1).max(200)).optional(),
  exportProjectId: z.string().min(1).optional(),
  exportMeshLimit: z.literal(true).optional(),
  exportUnavailableSurfaces: z.array(z.string().refine((digest) => !!parseContentDigest(digest))).optional(),
  areaOnly: z.literal(true).optional(),
  scheduleLockedIds: z.array(z.string()).optional(),
  arrivalReads: z.object({ missingSlabs: z.array(z.string()), stories: z.boolean() }).optional(),
  includePrivateNotes: z.boolean().optional(),
  audienceWithheld: z.object({
    outside: z.object({ records: z.number().int().min(0), notes: z.number().int().min(0) }),
    byParty: z.record(z.string().min(1).max(120), z.object({ records: z.number().int().min(0), notes: z.number().int().min(0) })).optional(),
  }).optional(),
  branch: sliceBranchInfoSchema.nullable().optional(),
  branchStatus: z.array(branchRevisionStatusSchema).max(16).optional(),
  branches: z.array(sliceBranchInfoSchema).max(500).optional(),
  pullRequests: z.array(scriptPullRequestSchema).optional(),
  branchQuestions: sliceBranchQuestionsSchema.optional(),
  coordination: sliceCoordinationSchema.optional(),
  orderedVariants: variantReviewSchema.optional(),
  compareToBase: compareToBaseSchema.optional(),
  compareToBaseSnapshots: compareToBaseSnapshotsSchema.optional(),
  optionCopies: optionCopiesSchema.optional(),
  savedVersionGuard: savedVersionGuardSchema.optional(),
  seedRevision: z.number().int().min(0).optional(),
  moveLinkInventoryComplete: z.literal(true).optional(),
  linkedSources: z.array(linkedSurfaceSourceSchema).max(32).optional(),
  linkedIncomplete: z.literal(true).optional(),
  linkedUnread: z.array(z.string().max(400)).max(MAX_SLICE_UNREAD_LINKS).optional(),
  linkedSamples: z.array(linkedPointSampleSchema).max(32).optional(),
  pointClouds: z.array(scanCloudSchema).max(8).optional(),
  undo: z.union([
    z.object({
      actorId: z.string().min(1).max(300),
      history: z.array(z.custom<Changeset>((v) => typeof v === "object" && v !== null && typeof (v as { revision?: unknown }).revision === "number")).max(MAX_SLICE_UNDO_CHANGESETS),
    }),
    z.object({ refused: z.string().min(1).max(2000) }),
  ]).optional(),
  issuedAgain: z.array(issuedAgainRowSchema).max(5000).optional(),
  versionDelta: z.union([
    z.object({
      modelId: z.string().min(1).max(200),
      from: savedVersionSchema,
      to: savedVersionSchema,
      changedCount: z.number().int().min(0),
      elements: z.looseObject({
        added: z.number().int().min(0),
        modified: z.number().int().min(0),
        removed: z.number().int().min(0),
        byKind: z.array(z.looseObject({
          kind: z.string().min(1).max(VERSION_DELTA_MAX_KIND_LENGTH),
          added: z.number().int().min(0),
          modified: z.number().int().min(0),
          removed: z.number().int().min(0),
        })).max(MAX_SLICE_VERSION_DELTA_KINDS),
      }),
      lines: z.array(z.custom<QuantityDeltaEvidence>((v) => typeof v === "object" && v !== null && typeof (v as { measure?: unknown }).measure === "string" && typeof (v as { delta?: unknown }).delta === "number")).max(MAX_SLICE_VERSION_DELTA_LINES),
      digest: z.string().min(1).max(200),
    }).refine(({ elements, changedCount }) => {
      const { added, modified, removed } = modelDiffElementCounts(elements.byKind);
      return added === elements.added && modified === elements.modified && removed === elements.removed
        && added + modified + removed <= changedCount
        && new Set(elements.byKind.map(row => row.kind)).size === elements.byKind.length;
    }, "Inconsistent saved-version element counts"),
    z.object({ refused: z.string().min(1).max(2000) }),
  ]).optional(),
  asBuiltDifferences: z.union([
    z.object({
      modelId: z.string().min(1).max(200),
      from: savedVersionSchema,
      to: savedVersionSchema,
      report: z.custom<AsBuiltDifferencesReport>(
        (v) =>
          typeof v === "object" && v !== null &&
          Array.isArray((v as { differences?: unknown }).differences) &&
          (v as { differences: unknown[] }).differences.length <= MAX_SLICE_AS_BUILT_DIFFERENCES &&
          typeof (v as { counts?: unknown }).counts === "object" && (v as { counts?: unknown }).counts !== null,
      ),
    }),
    z.object({ refused: z.string().min(1).max(2000) }),
  ]).optional(),
  stageAt: z.union([
    z.object({
      modelId: z.string().min(1).max(200),
      head: z.number().int().min(0),
      revisions: z.array(z.object({
        at: z.union([z.string().min(1).max(100), z.number().int().min(0)]),
        revision: z.number().int().min(0),
        versionId: z.string().min(1).max(200).optional(),
        name: z.string().max(200).optional(),
        rows: z.array(stageAtRowSchema).max(40),
      })).max(10),
      notAssessed: z.array(z.string().min(1).max(200)).max(1000),
    }),
    z.object({ refused: z.string().min(1).max(2000) }),
  ]).optional(),
  metricsSeries: z.union([
    z.custom<MetricsPackageSeries>((v) => typeof v === "object" && v !== null && metricsPackageSeriesIntact(v as MetricsPackageSeries), "Invalid or tampered metrics milestone series"),
    z.object({ refused: z.string().min(1).max(2000) }),
  ]).optional(),
  riskTrend: z.union([
    z.object({
      modelId: z.string().min(1).max(200),
      trend: z.custom<RiskTrendReport>((v) =>
        typeof v === "object" && v !== null
        && Array.isArray((v as { milestones?: unknown }).milestones)
        && Array.isArray((v as { buckets?: unknown }).buckets)
        && Array.isArray((v as { levels?: unknown }).levels)),
    }),
    z.object({ refused: z.string().min(1).max(2000) }),
  ]).optional(),
  policy: policyContextSchema.optional(),
});

export class ScriptReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptReadError";
  }
}

/** `*` matches any run of characters; everything else literally. */
export function globMatch(pattern: string, text: string): boolean {
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(text);
}

function inReads(el: BimElement, reads: ScriptReads, ids: ReadonlySet<string>): boolean {
  if (reads.all) return true;
  if (ids.has(el.id)) return true;
  if (reads.levels && el.kind === "level") return true;
  if (reads.kinds?.includes(el.kind)) return true;
  if (el.kind === "part_type" && reads.partTypes?.some((p) => globMatch(p, el.id))) return true;
  return false;
}

const isTextStyleRecord = (el: BimElement): boolean => el.kind === "organization" && el.entry.type === "text_style";

/** The calcs `reads.calc` names that read the model, each once, under the model's add-ons (an id no calc has, or a calc that reads no model, asks nothing of the slice). */
function modelCalcs(model: ModelState, reads: ScriptReads): CalcInfo[] {
  const ids = [...new Set(reads.calc ?? [])];
  if (ids.length === 0) return [];
  return withPackSet(modelStatePackSet(model), () =>
    ids.flatMap((id) => {
      const info = scriptCalcs.get(id)?.info;
      return info?.needsModel || info?.readsGivenModel ? [info] : [];
    }),
  );
}

/**
 * Why `calc` (one that reads the model) can't run on this slice, in words
 * that name what to add to `reads`; null when the slice holds all the calc
 * reads: it was made for the calc (`slice.calcs`), or the script reads every
 * kind the calc declares.
 */
/**
 * Whether this slice holds every element (of `kind`, if supplied) in the model, so a missing one is really absent: the whole model
 * was sent, the script reads everything, or its `reads.kinds` (or `reads.levels`, for levels) names the kind. An
 * element pulled in by id alone doesn't make its kind whole. What a pack read gets as its scope.
 */
export function sliceHoldsAll(slice: Pick<ModelSlice, "complete" | "areaOnly" | "reads">, kind?: string): boolean {
  // Even an all-records request can only return the host's loaded area.
  if (slice.areaOnly) return false;
  if (slice.complete || slice.reads.all) return true;
  if (kind === undefined) return false;
  if (kind === "level" && slice.reads.levels) return true;
  return slice.reads.kinds?.includes(kind) ?? false;
}

export function calcReadIssue(slice: ModelSlice, calc: Pick<CalcInfo, "id" | "modelKinds">): string | null {
  if (slice.complete || slice.calcs?.includes(calc.id)) return null;
  const reads = slice.reads;
  const missing = calc.modelKinds?.filter((kind) => !reads.kinds?.includes(kind) && !(kind === "level" && reads.levels));
  if (missing?.length === 0) return null;
  const name = `The calculation ${calc.id}`;
  if (reads.calc?.includes(calc.id)) return `${name} reads the model, but the slice sent for this run doesn't confirm it has what the calculation needs. Build the slice again with a current host and run the script again.`;
  if (missing) return `${name} reads the model's ${calc.modelKinds?.join(", ")} elements, and this script's reads don't bring them all. Add "${calc.id}" to reads.calc, or ${missing.map((kind) => `"${kind}"`).join(", ")} to reads.kinds.`;
  return `${name} reads the model, and this script's reads bring only part of it. Add "${calc.id}" to reads.calc.`;
}

/**
 * The slice of `model` that `reads` names (one pass over the elements). A
 * model-reading calc in `reads.calc` adds every element of the kinds it
 * declares, or the whole model when it declares none.
 *
 * By default (`options.includePrivateNotes` omitted or `false`, fail-closed),
 * org/team-scoped `privateNote` fields are stripped from determinations, rules,
 * and requirement states. Pass `{ includePrivateNotes: true }` only when the
 * host has verified the caller (and agent acting on their behalf) is authorized
 * to read internal notes. A shared-only read always narrows that grant, including undo history.
 */
export function sliceModel(
  model: ModelState,
  reads: ScriptReads,
  selection: readonly string[] = [],
  features: readonly string[] = [],
  library: Readonly<Record<string, PartTypeDefinition>> = {},
  options: SliceModelOptions = {},
): ModelSlice {
  return timedWork("pick a script's records", elementCount(model.elements), () => sliceNow(model, reads, selection, features, library, options));
}

function sliceNow(
  model: ModelState,
  reads: ScriptReads,
  selection: readonly string[],
  features: readonly string[],
  library: Readonly<Record<string, PartTypeDefinition>>,
  options: SliceModelOptions,
): ModelSlice {
  const includePrivateNotes = reads.sharedOnly !== true && options.includePrivateNotes === true;
  const ids = new Set<string>(reads.ids === "selection" ? selection : (reads.ids ?? []));
  const undo = options.undo;
  if (undo && "history" in undo) for (const cs of undo.history) for (const id of undoTouched(cs)) ids.add(id);
  for (const q of options.branchQuestions?.questions ?? []) {
    for (const id of q.elementIds) ids.add(id);
    if (q.point) ids.add(q.point.levelId);
  }
  const calcs = modelCalcs(model, reads);
  const whole = reads.all === true || calcs.some((c) => c.modelKinds === undefined);
  const calcKinds = new Set(calcs.flatMap((c) => c.modelKinds ?? []));
  const elements: Record<string, BimElement> = {};
  let modelElementCount = 0;
  for (const id in model.elements) {
    const el = model.elements[id];
    if (!isLiveElement(el)) continue;
    modelElementCount++;
    // The model's own materials and layer sets always come along (a few records), so a script that names
    // `project.…` in a layer, a face or a part body resolves it whatever its reads name. So do its text styles:
    // without them a script would measure and arrange view titles in the standard lettering.
    if (whole || calcKinds.has(el.kind) || inReads(el, reads, ids) || isProjectAssetRecord(el) || isTextStyleRecord(el)) {
      elements[id] = el;
      // Editing even one row validates the live list against its sheet. Carry
      // the owner through the normal sheet pass, including markup read guards.
      if (!whole && el.kind === "drawing_item" && el.block?.table?.kind === "keynotes" && el.block.table.sheetId === el.ownerId) {
        const sheet = model.elements[el.ownerId];
        if (isLiveElement(sheet) && sheet.kind === "sheet") elements[sheet.id] = sheet;
      }
    }
  }
  let wallVoidKinds: ReadonlySet<string> | undefined;
  const cutsWall = (kind: string) => {
    wallVoidKinds ??= withModelStatePacks(model, () => new Set(
      activePackSet().items(HOST_VOID_POINT).filter(row => row.hostKinds.includes("wall")).map(row => row.kind),
    ));
    return wallVoidKinds.has(kind);
  };
  // Auto-hydrate referenced `part` instances, `part_type` definitions, and `service_link`s whenever
  // parts or run elements are in the slice, so kernel edits (`resize_stretch`, `set_pipe_sizes`,
  // `set_run_insulation`, `place_run_accessory`, etc.) never fail with missing part/type/link errors
  // just because the caller omitted `"part"` or `"part_type"`.
  const hydratePartTypes =
    reads.kinds?.includes("part") ||
    reads.kinds?.includes("run_segment") ||
    reads.kinds?.includes("run_fitting") ||
    Object.values(elements).some((e) => e.kind === "part" || e.kind === "run_segment" || e.kind === "run_fitting");
  const wallHosts = new Set<string>();
  if (hydratePartTypes) {
    const addPartAndDeps = (part: PartInstance) => {
      elements[part.id] = part;
      const pt = model.elements[part.typeId];
      if (pt?.kind === "part_type" && !elements[pt.id]) elements[pt.id] = pt;
      if (!whole && part.host?.kind === "wall_face") wallHosts.add(part.host.elementId);
      for (const linkId of Object.values(part.served ?? {})) {
        const link = model.elements[linkId];
        if (link?.kind === "service_link" && !elements[link.id]) elements[link.id] = link;
      }
    };
    const addNeighbor = (id: string) => {
      if (elements[id]) return;
      const linked = model.elements[id];
      if (!isLiveElement(linked)) return;
      if (linked.kind === "part") addPartAndDeps(linked);
      else if (linked.kind === "run_segment" || linked.kind === "run_fitting") elements[id] = linked;
    };
    for (const el of Object.values(elements)) {
      if (el.kind === "part") {
        addPartAndDeps(el);
        // Moving a part can also edit its attached run. Include it before the
        // one-hop pass below so validation can see the run's far connection.
        for (const link of Object.values(el.links ?? {})) addNeighbor(link.elementId);
      }
    }
    // Snapshot the runs after adding the selected parts' connections. Their
    // immediate neighbors can be parts, fittings or segments. Stop there.
    for (const el of Object.values(elements)) {
      if (el.kind === "run_segment") {
        if (el.links.start) addNeighbor(el.links.start.elementId);
        if (el.links.end) addNeighbor(el.links.end.elementId);
        // And the branch fittings it hosts: without them an edit on the run is refused for an open
        // "lists a branch into-…-f2 that isn't on it" issue (MutinyBench RJ-03: a script that read the
        // Level 2 branch by id to tie a lavatory into it).
        for (const id of el.branches) addNeighbor(id);
      } else if (el.kind === "run_fitting") {
        for (const p of el.ports) if (p.link) addNeighbor(p.link.elementId);
      }
    }
  }
  // A wall may already be selected by id or kind without its cuts. Resolve each
  // host once, including hosts of parts discovered through run connections.
  for (const wallId of wallHosts) {
    const wall = model.elements[wallId];
    if (!isLiveElement(wall) || wall.kind !== "wall") continue;
    elements[wallId] = wall;
    // An implicit host needs its type for inherited properties, just as a hosted
    // opening does. Carry that one live definition without loading a catalogue.
    const type = wall.typeId ? model.elements[wall.typeId] : undefined;
    if (isLiveElement(type) && type.kind === "element_type") elements[type.id] ??= type;
    for (const id of hostedIds(model.elements, wallId)) {
      const cut = model.elements[id];
      if (isLiveElement(cut) && cutsWall(cut.kind)) elements[id] = cut;
    }
  }
  // Every run and every part, but not the loads on them, reads as if those loads were gone: bring the load
  // points, and the connection types and templates that say what each carries.
  if (!whole && RUN_FLOW_KINDS.every((kind) => reads.kinds?.includes(kind))) {
    for (const el of elementsOfKind(model.elements, "load_point")) elements[el.id] = el;
    for (const el of elementsOfKind(model.elements, "service_catalog")) {
      if (el.entry.type === "connection_type" || el.entry.type === "load_template") elements[el.id] = el;
    }
  }
  // Walk explicit references even across storeys. A levels catalogue alone
  // must not pull in every stair in an unrelated script.
  if (!whole) {
    // A fitting or a service link can bring a segment into the slice even
    // when the script never named the segment. Its owners still guard deletion.
    let owners: ReturnType<typeof serviceLinksByRun> | undefined;
    const addRunOwners = (span: Extract<BimElement, { kind: "run_segment" }>) => {
      owners ??= serviceLinksByRun(model.elements);
      for (const link of owners.get(span.id) ?? []) elements[link.id] = link;
    };
    for (const span of Object.values(elements)) if (span.kind === "run_segment") addRunOwners(span);
    const selected = Object.values(elements).filter(el => el.kind !== "level" || ids.has(el.id) || options.arrivalLevelReaders);
    // An ordinary service edit revalidates its existing assignments. Keep just those
    // segments in scope, even when the script only asked for parts and service links.
    for (const link of selected) {
      if (link.kind !== "service_link") continue;
      for (const id of link.realizedBy ?? []) {
        const span = model.elements[id];
        if (span?.kind === "run_segment" && !elements[id]) {
          elements[id] = span;
          addRunOwners(span);
        }
      }
    }
    for (const dep of stairArrivalDependencies(model, selected)) elements[dep.id] = dep;
  }
  const missingArrivalSlabs = new Set<string>();
  let hasStairs = false;
  let implicitTop = false;
  // Named surface bindings need the line's own levels as well as each target and its level.
  // Even a missing target's plan marker is located on the line's level (#434).
  let slabCuts: readonly string[] | undefined;
  const subjects = Object.values(elements);
  for (const el of subjects) {
    // A part type shaped by a mesh file brings the file's record: its digest, counts and measures (`ifc.mesh`).
    if (el.kind === "part_type") {
      for (const id of meshFileIdsOf(el.definition)) {
        const file = model.elements[id];
        if (file) elements[id] ??= file;
      }
    }
    // A linked drawing referencing a separate `underlay_vectors` record brings that record automatically.
    if (el.kind === "drawing_underlay") {
      const vecId = underlayVectorsIdOf(el);
      if (vecId) {
        const vec = model.elements[vecId];
        if (vec) elements[vecId] ??= vec;
      }
    }
    // An element that kept its IFC file's sets brings the records of the sets it shares with others, and the openings in it:
    // whether its kept quantities still describe it counts them (`ifc.keptSets`).
    if (hasKeptSets(el)) {
      for (const id of sharedKeptSetIds(el)) {
        const shared = model.elements[id];
        if (shared) elements[id] ??= shared;
      }
      for (const o of hostedOpenings(model.elements, el.id)) {
        elements[o.id] ??= o;
        // Its type can give its sill or shape.
        const type = "typeId" in o && typeof o.typeId === "string" ? model.elements[o.typeId] : undefined;
        if (type) elements[type.id] ??= type;
      }
    }
    // A foundation drawn with only its size carries a type the model made for it. Bring that one, so a join can tell it
    // from a type an engineer chose; every other type still has to be named in the script's reads.
    if (el.kind === "component" && el.typeId !== undefined && !elements[el.typeId]) {
      const type = model.elements[el.typeId];
      if (type?.kind === "element_type" && isUntouchedModelFoundationType(type)) elements[type.id] = type;
    }
    // A window can take its sill from its type. Bring only the types used by the wall openings in this slice.
    if ("hostId" in el && "typeId" in el && typeof el.typeId === "string" && !elements[el.typeId]) {
      const type = model.elements[el.typeId];
      if (type?.kind === "element_type" && cutsWall(el.kind)) elements[type.id] = type;
    }
    if (String(el.kind) === STAIR_KIND) {
      const stair = asStair(el);
      hasStairs = true;
      if (!stair?.topLevelId) implicitTop = true;
      if (stair?.arrivalSlabId && !model.elements[stair.arrivalSlabId]) missingArrivalSlabs.add(stair.arrivalSlabId);
      if (stair?.entrySlabId && !model.elements[stair.entrySlabId]) missingArrivalSlabs.add(stair.entrySlabId);
    }
    // A selected wall needs its own elevation even when the comparison
    // part is free or mounted on a linked face with no native host.
    if (!whole && el.kind === "wall") {
      const level = elementLevel(model.elements, el);
      if (level && isLiveElement(level)) elements[level.id] = level;
    }
    if (el.kind === "wall" && el.endAttachments) {
      for (const attachment of [el.endAttachments.start, el.endAttachments.end]) {
        if (!attachment) continue;
        const target = model.elements[attachment.wallId];
        if (target?.kind !== "wall") continue;
        // A newly included wall can have bindings of its own. Visit it once, even in a cycle.
        if (!elements[target.id]) {
          elements[target.id] = target;
          subjects.push(target);
        }
        const targetLevel = elementLevel(model.elements, target);
        if (targetLevel) elements[targetLevel.id] = targetLevel;
      }
    }
    const bound = surfaceBoundPlacement(el);
    if (!bound || (bound.topSurface?.elementId === undefined && bound.baseSurface?.elementId === undefined)) continue;
    for (const id of [bound.levelId, bound.topLevelId]) {
      if (id === undefined || elements[id]) continue;
      const level = model.elements[id];
      if (level?.kind === "level") elements[id] = level;
    }
    for (const [binding, slabRole] of [[bound.topSurface, "structure"], [bound.baseSurface, "floor"]] as const) {
      if (binding?.elementId === undefined) continue;
      const id = binding.elementId;
      const target = model.elements[id];
      if (!target) continue;
      if (!elements[target.id]) elements[target.id] = target;
      const level = elementLevel(model.elements, target);
      if (level && !elements[level.id]) elements[level.id] = level;
      if (target.kind === "slab" && binding.to === slabRole) {
        const cutKinds = slabCuts ??= withModelStatePacks(model, slabCutKinds);
        if (cutKinds.length === 0) continue;
        for (const hostedId of hostedIds(model.elements, id)) {
          const hosted = model.elements[hostedId];
          if (hosted && cutKinds.includes(hosted.kind)) elements[hostedId] ??= hosted;
        }
      }
    }
  }
  // A part in the slice brings its level (and the level it is planned for), so an edit on it isn't
  // refused for an open "is hosted on level L1, which does not exist" issue the slice made up
  // (MutinyBench v3.3 LT-01, DL-02: the scripts read parts but not levels).
  for (const el of Object.values(elements)) {
    if (el.kind !== "part") continue;
    for (const levelId of [el.levelId, el.planned?.levelHint]) {
      if (levelId === undefined || elements[levelId]) continue;
      const level = model.elements[levelId];
      if (level?.kind === "level") elements[level.id] = level;
    }
  }
  // A run in the slice brings its system, so a kernel edit on it never reads the run as having
  // "no system" just because the caller omitted `"mep_system"` (MutinyBench trace review, #256).
  for (const el of Object.values(elements)) {
    if (!("systemId" in el) || typeof el.systemId !== "string" || elements[el.systemId]) continue;
    const system = model.elements[el.systemId];
    if (system?.kind === "mep_system") elements[system.id] = system;
  }
  // Runs and linked parts in the slice bring their level too, so an edit on them isn't refused for
  // an open "on level L1, which does not exist" issue the slice made up (MutinyBench ED-13: the
  // script read only mep_system, run_segment and run_fitting).
  for (const el of Object.values(elements)) {
    if ((el.kind !== "run_segment" && el.kind !== "run_fitting" && el.kind !== "part") || !("levelId" in el) || typeof el.levelId !== "string" || elements[el.levelId]) continue;
    const level = model.elements[el.levelId];
    if (level?.kind === "level") elements[level.id] = level;
  }
  // Editing a sheet validates every set that contains it. Discover those
  // sets before loading their members, using only the original sheets and
  // explicitly requested sets as roots. Overlapping sets must not recursively
  // pull the whole drawing register into a single-sheet read.
  if (!whole && !reads.kinds?.includes("sheet_set")) {
    const roots = new Set<string>();
    for (const el of Object.values(elements)) {
      if (el.kind === "sheet" && !el.deleted) roots.add(el.id);
      if (el.kind === "sheet_set" && !el.deleted) {
        for (const id of el.sheetIds) roots.add(id);
      }
    }
    if (roots.size) {
      // Use the same live membership index as sheet edits and undo. Discover
      // only one hop, even when a sibling is part of another set.
      const { sheetSetsBySheet } = documentIndex(model);
      for (const id of roots) {
        for (const set of sheetSetsBySheet.get(id) ?? []) elements[set.id] ??= set;
      }
    }
  }
  // Both requested and containing sets need their live members. Resolve these
  // before calculating unambiguous sheet references and loading review markups.
  for (const el of Object.values(elements)) {
    if (el.kind !== "sheet_set" || el.deleted) continue;
    for (const memberId of el.sheetIds) {
      if (elements[memberId]) continue;
      const sheet = model.elements[memberId];
      if (sheet?.kind === "sheet" && !sheet.deleted) elements[sheet.id] = sheet;
    }
  }
  const sheetIds = new Set<string>();
  const keys = whole || reads.kinds?.includes("sheet") ? undefined : new Set<string>();
  for (const el of Object.values(elements)) {
    if (el.kind !== "sheet" || el.deleted) continue;
    sheetIds.add(el.id);
    keys?.add(sheetReferenceKey(el.id));
    keys?.add(sheetReferenceKey(el.number));
  }
  let sheetReads: ModelSlice["sheetReads"];
  if (!whole && sheetIds.size > 0) {
    const docs = documentIndex(model);
    if (keys) {
      let omitted = false;
      for (const sheet of docs.sheets) {
        if (sheetIds.has(sheet.id)) continue;
        omitted = true;
        keys.delete(sheetReferenceKey(sheet.id));
        keys.delete(sheetReferenceKey(sheet.number));
      }
      sheetReads = omitted ? [...keys] : "all";
    }
    for (const id of sheetIds) {
      for (const item of docs.markupsBySheet.get(id) ?? []) elements[item.id] ??= item;
    }
    // A callout between two views here puts a number bubble on the title it points at, so titles measure as they print.
    for (const view of Object.values(elements)) {
      if (view.kind !== "view") continue;
      for (const item of docs.itemsByOwner.get(view.id) ?? []) {
        if (item.shape === "callout" && item.callout?.viewId && elements[item.callout.viewId]?.kind === "view") {
          elements[item.id] ??= item;
        }
      }
    }
  }
  // Always hydrate the model's singleton `site` element (true north, shared coordinates,
  // geographic location, climate/design-day conditions) so `building.siteLocation`,
  // partial `building.setSiteLocation` updates, and altitude/solar calcs never silently
  // read sea-level defaults just because a script omitted `"site"` from `reads.kinds`.
  const siteEl = model.elements["site"];
  if (siteEl?.kind === "site" && !elements[siteEl.id]) elements[siteEl.id] = siteEl;
  // Hydrate persisted project routing-zone policy rules so `checks.routingZones(ctx)` evaluates them
  // automatically without forcing scripts to include `"organization"` in `reads.kinds`.
  const routingZonesEl = model.elements[ORGANIZATION_ROUTING_ZONES_ID];
  if (routingZonesEl?.kind === "organization" && !routingZonesEl.deleted && !elements[routingZonesEl.id]) {
    elements[routingZonesEl.id] = routingZonesEl;
  }
  // The model's stored check rule settings (firm, project) come along by id, so `checks.clashes`,
  // `checks.rules` and `checks.configureRules` see the same rules whatever the script's reads name.
  // A narrow read of electrical equipment still needs the project's voltage standard.
  for (const settingsId of [LINT_SETTINGS_FIRM_ID, LINT_SETTINGS_PROJECT_ID, supplyStandardRecordId()]) {
    if (!settingsId) continue;
    const settingsEl = model.elements[settingsId];
    if (settingsEl?.kind === "service_catalog" && !elements[settingsEl.id]) elements[settingsEl.id] = settingsEl;
  }
  // Always hydrate model-level Code Study / jurisdiction / occupancy determinations (so calcs honor adopted
  // editions automatically) plus active determinations anchored to elements or systems already
  // present in the slice (so strict provenance, storybook(), why(), and dependsOn() stay complete
  // without forcing callers to dump every determination in large models).
  const sliceAnchors = new Set<string>(Object.keys(elements));
  for (const el of Object.values(elements)) {
    if ("systemId" in el && typeof el.systemId === "string" && el.systemId) sliceAnchors.add(el.systemId);
  }
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "determination") continue;
    const det = el.determination;
    if (!det || det.status === "superseded" || det.status === "rejected") continue;
    // The building's own occupancy group sets code limits as its codes of record do. A room's comes with the room.
    const isModelCode = typeof det.key === "string" && (det.key === "jurisdiction" || det.key.startsWith("code_of_record.") || (det.key === "occupancy" && det.subject?.kind === "model"));
    const subjectId = det.subject?.id;
    const touchesSlice = typeof subjectId === "string" && sliceAnchors.has(subjectId);
    if (isModelCode || touchesSlice) {
      elements[el.id] = el;
    }
  }
  // Never mistake a custom phase for New construction in a partial read.
  // Use the existing dependency walk to carry the selected elements' phase
  // records (and any reordered default), without unrelated organization data.
  const addPhase = (id: string) => {
    const phase = model.elements[id];
    if (phase?.kind === "organization" && !phase.deleted && phase.entry.type === "phase") elements[id] = phase;
  };
  const addPhases = (el: BimElement) => {
    if (whole) return;
    // The schedule names a design phase independently of a member's own life.
    if (el.kind === "construction_stage" && el.stage.phaseId !== undefined) addPhase(el.stage.phaseId);
    if (el.phaseCreated === undefined && el.phaseDemolished === undefined) return;
    if (el.phaseCreated !== undefined) addPhase(el.phaseCreated);
    if (el.phaseDemolished !== undefined) addPhase(el.phaseDemolished);
    addPhase(DEFAULT_PHASE_ID);
  };
  // Hydrate elements referenced by `Reliance` on any governed record already in the slice so
  // `documents.recordValidity()` and `documents.unifiedStorybook()` never report false "was removed"
  // staleness merely because a script omitted `"slab"` or `"part"` from `reads.kinds`.
  const MAX_RELIANCE_HYDRATE = 250;
  let hydratedReliance = 0;
  for (const el of Object.values(elements)) {
    addPhases(el);
    const rel = relianceOfRecord(el);
    if (!rel) continue;
    for (const fact of rel.facts) {
      if (hydratedReliance >= MAX_RELIANCE_HYDRATE) break;
      if (elements[fact.id]) continue;
      const target = model.elements[fact.id];
      // A saved fact can outlive its subject. Reintroducing a deleted record
      // would count it as live and could even mask an omitted element.
      if (isLiveElement(target)) {
        elements[target.id] = target;
        addPhases(target);
        hydratedReliance += 1;
      }
    }
  }
  // Strip org/team-scoped `privateNote` by default (fail-closed) unless the host explicitly
  // authorized internal notes for this caller/agent via `options.includePrivateNotes: true` (#275).
  // Capture count-only withholding metadata before stripping so `documents.audienceWithheld`
  // reports true counts without ever exposing a byte of private note text.
  let sliceWithheld: ModelSlice["audienceWithheld"];
  if (!includePrivateNotes) {
    const slicedState: ModelState = { ...model, elements };
    const outside = withheldFor(slicedState, { readerPartyId: null });
    if (outside.notes > 0) {
      const partyIds = new Set<string>();
      for (const el of Object.values(elements)) {
        JSON.stringify(el, (key, value: unknown) => {
          if (key === "privateNotes" && Array.isArray(value)) {
            for (const pn of value) {
              if (pn && typeof pn === "object" && typeof (pn as { partyId?: unknown }).partyId === "string") {
                const id = (pn as { partyId: string }).partyId.trim();
                if (id) partyIds.add(id);
              }
            }
          }
          return value;
        });
      }
      const byParty: Record<string, AudienceWithheld> = {};
      for (const partyId of [...partyIds].sort()) {
        byParty[partyId] = withheldFor(slicedState, { readerPartyId: partyId });
      }
      sliceWithheld = { outside, ...(Object.keys(byParty).length > 0 ? { byParty } : {}) };
    }
    for (const id in elements) {
      const el = elements[id];
      if (el) elements[id] = withoutPrivateNote(el);
    }
  }
  const connections = whole ? [...model.connections] : model.connections.filter((c) => elements[c.a.elementId] !== undefined && elements[c.b.elementId] !== undefined);
  const removedFloorPlans = whole ? modelLevels(model).filter((level) => floorPlanRemoved(model, level)).map((level) => level.id) : [];
  const partLibrary: Record<string, PartTypeDefinition> = {};
  for (const [typeId, definition] of Object.entries(library)) {
    if (model.elements[typeId] || !reads.partTypes?.some((p) => globMatch(p, typeId))) continue;
    if (Object.keys(partLibrary).length >= MAX_SLICE_LIBRARY_PARTS) break;
    partLibrary[typeId] = definition;
  }
  // Partial reads may lack the organization records that hold the rows.
  let scheduleLockedIds: string[] = [];
  if (!whole && (reads.kinds?.includes("view") || ids.size > 0)) {
    const org = organizationOf(model);
    if (org.lockedElementIds.size || org.lockedCategories.size || org.groups.some((g) => g.entry.locked)) {
      scheduleLockedIds = organizationLocksForWrite(model.elements, Object.values(elements).map((el) => el.id)).map((lock) => lock.elementId);
    }
  }
  return {
    ...(scheduleLockedIds.length ? { scheduleLockedIds } : {}),
    format: SLICE_FORMAT,
    version: 1,
    modelId: model.modelId,
    revision: Number(model.revision),
    reads,
    selection: [...selection],
    elements,
    connections,
    settings: model.settings,
    features: [...features],
    ...(sheetReads ? { sheetReads } : {}),
    addOns: modelAddOns(model),
    // reads.all can cover a level or zone. Keep the stair evidence even when
    // the host cannot certify that this snapshot covers the entire model.
    ...(hasStairs ? { arrivalReads: { missingSlabs: [...missingArrivalSlabs], stories: implicitTop } } : {}),
    ...(Object.keys(partLibrary).length > 0 ? { partLibrary } : {}),
    ...(calcs.length > 0 ? { calcs: calcs.map((c) => c.id) } : {}),
    ...(Object.keys(elements).length === modelElementCount && connections.length === model.connections.length ? { complete: true } : {}),
    ...(removedFloorPlans.length > 0 ? { removedFloorPlans } : {}),
    // `complete` compares with the model given, which may itself be one area of a larger one.
    ...(options.areaOnly || model.partialRead ? { areaOnly: true as const } : {}),
    ...(includePrivateNotes ? { includePrivateNotes: true } : {}),
    ...(sliceWithheld ? { audienceWithheld: sliceWithheld } : {}),
    ...(options.branch !== undefined ? { branch: options.branch } : {}),
    ...(options.pullRequests !== undefined ? { pullRequests: options.pullRequests } : {}),
    ...(options.orderedVariants ? { orderedVariants: options.orderedVariants } : {}),
    ...(options.compareToBase ? { compareToBase: options.compareToBase } : {}),
    ...(reads.compareToBase?.metrics && options.compareToBaseSnapshots ? { compareToBaseSnapshots: options.compareToBaseSnapshots } : {}),
    ...(reads.optionCopies && options.optionCopies ? { optionCopies: options.optionCopies } : {}),
    ...(reads.savedVersionGuard && options.savedVersionGuard ? { savedVersionGuard: options.savedVersionGuard } : {}),
    ...(options.branchStatus !== undefined ? { branchStatus: options.branchStatus } : {}),
    ...(options.branchQuestions !== undefined ? { branchQuestions: options.branchQuestions } : {}),
    ...(options.coordination !== undefined ? { coordination: options.coordination } : {}),
    ...(options.branches !== undefined ? { branches: [...options.branches] } : {}),
    ...(options.seedRevision !== undefined ? { seedRevision: options.seedRevision } : {}),
    ...(options.moveLinkInventoryComplete ? { moveLinkInventoryComplete: true as const } : {}),
    ...(options.linkedSources && options.linkedSources.length > 0 ? { linkedSources: options.linkedSources } : {}),
    ...(options.linkedIncomplete ? { linkedIncomplete: true as const } : {}),
    ...(options.linkedUnread && options.linkedUnread.length > 0 ? { linkedUnread: options.linkedUnread } : {}),
    ...(reads.linkedPoints && options.linkedSamples ? { linkedSamples: options.linkedSamples } : {}),
    ...(reads.pointClouds && options.pointClouds ? { pointClouds: options.pointClouds } : {}),
    ...(undo ? { undo: "history" in undo ? { actorId: undo.actorId, history: undo.history.map((cs) => historyForSlice(cs, includePrivateNotes)) } : undo } : {}),
    ...(reads.issuedAgain && options.issuedAgain ? { issuedAgain: options.issuedAgain } : {}),
    ...(reads.versionDelta && options.versionDelta ? { versionDelta: options.versionDelta } : {}),
    ...(reads.asBuiltDifferences && options.asBuiltDifferences ? { asBuiltDifferences: options.asBuiltDifferences } : {}),
    ...(reads.stageAt && options.stageAt ? { stageAt: options.stageAt } : {}),
    ...(reads.metricsSeries && options.metricsSeries ? { metricsSeries: options.metricsSeries } : {}),
    ...(reads.riskTrend && options.riskTrend ? { riskTrend: options.riskTrend } : {}),
    ...(options.policy ? { policy: policyForModel(options.policy, model.modelId) } : {}),
  };
}

/** Every element id a changeset wrote, removed or holds a before-image of. */
function undoTouched(cs: Changeset): string[] {
  return [...cs.elements.map((el) => el.id), ...(cs.removedIds ?? []), ...Object.keys(cs.before ?? {})];
}

/** The same changeset with its notes taken out: only that it is still an object with its element list. */
const projectedChangeset = z.custom<Changeset>((v) => typeof v === "object" && v !== null && "elements" in v && Array.isArray(v.elements));

/** Project one revision at a time so a long history never needs a single large JSON string. */
function historyForSlice(cs: Changeset, includePrivateNotes: boolean): Changeset {
  if (includePrivateNotes && !cs.privateNoteOrigin) return cs;
  const frame = JSON.stringify(cs);
  const visible = withoutInternalNotesOnWire(frame, includePrivateNotes);
  return visible === frame ? cs : projectedChangeset.parse(JSON.parse(visible));
}

/**
 * The kinds a script reads to have every run's flow worked out again after an edit: the runs and what they
 * serve. `sliceModel` adds the rest itself (systems, part types, and the loads and connection types below).
 */
const RUN_FLOW_KINDS = ["run_segment", "run_fitting", "part"] as const;

/** The kinds of `RUN_FLOW_KINDS` this slice doesn't hold in full. */
const flowKindsNotRead = (slice: Pick<ModelSlice, "complete" | "reads">): string[] => RUN_FLOW_KINDS.filter((kind) => !sliceHoldsAll(slice, kind));

/**
 * Why `helper` can't pick a size (or do what `doing` says) for something on a system the model already
 * has: the script wasn't given all of the system, so what it carries after the
 * script's edits isn't known. Null when it was. The same rule as `calcReadIssue`,
 * for a helper that reads a run's flow without a calc.
 */
export function runFlowReadIssue(slice: Pick<ModelSlice, "complete" | "areaOnly" | "reads">, helper: string, system: string, doing = "size"): string | null {
  const why = `${helper} can't ${doing} ${system}: this script read only part of the model, so what the system carries isn't known`;
  if (slice.areaOnly) return `${why}. Run it again without a level or zone.`;
  const missing = flowKindsNotRead(slice);
  return missing.length === 0 ? null : `${why}. Add ${missing.map((kind) => `"${kind}"`).join(", ")} to reads.kinds and run the script again.`;
}

/**
 * The slice as a model the kernel's commands run on. A slice without
 * everything flows are worked out from keeps the flows its runs came with:
 * summing only the diffusers a script happened to read would understate them.
 */
export function sliceAsModel(slice: ModelSlice): ModelState {
  const partFlows = slice.areaOnly === true || flowKindsNotRead(slice).length > 0;
  const runs = partFlows ? Object.values(slice.elements).filter((el) => el.kind === "run_segment") : [];
  return {
    modelId: slice.modelId,
    revision: slice.revision as Revision,
    elements: slice.elements,
    connections: slice.connections,
    settings: slice.settings,
    ...(slice.complete !== true || slice.areaOnly ? { partialRead: true as const } : {}),
    ...(runs.length > 0 ? { storedFlows: new Set<string>(runs.map((run) => run.id)) } : {}),
  };
}

/** One raw element from a linked architectural/IFC model, enriched with its linked model id and label. */
export interface LinkedModelElement extends Omit<LinkedSurfaceElement, "revitSystems"> {
  /**
   * The disciplines it belongs to, by its class, its type's class, its subtype and its systems; `["all"]` when the file
   * doesn't tell. An object may be several disciplines' (a floor is the architect's and the engineer's). With `systems`,
   * a pipe of two disciplines is in both; without, or with only wiring, the file doesn't say which.
   */
  readonly disciplines: readonly string[];
  readonly linkedModelId: string;
  /** Stable placement identifier when it differs from the source model id. */
  readonly linkedPlacementId?: string;
  readonly linkedModelLabel: string;
}

export type { LinkedModelSummary } from "@permitzip/bim-kernel";

export interface LinkedWallsFilter {
  readonly cutZMm?: number;
  readonly levelId?: string;
  readonly elevationMm?: number;
  readonly toleranceMm?: number;
  readonly modelId?: string;
}

export interface LinkedOpeningsFilter {
  readonly levelId?: string;
  readonly elevationMm?: number;
  readonly toleranceMm?: number;
  readonly kind?: LinkedOpeningKind;
  readonly modelId?: string;
}

export interface LinkedSpacesFilter {
  readonly levelId?: string;
  readonly elevationMm?: number;
  readonly toleranceMm?: number;
  readonly modelId?: string;
}

export interface LinkedElementsFilter {
  readonly ifcClass?: string;
  /** Only objects that may be this discipline's. One that is part of another (`fire_alarm`) also takes in what the file says only the other of, and the other way round. An object the file doesn't tell of belongs to every one. */
  readonly discipline?: string;
  readonly kind?: string;
  readonly levelId?: string;
  readonly elevationMm?: number;
  readonly toleranceMm?: number;
  readonly modelId?: string;
}

export interface LinkedWallSnapScriptOptions {
  readonly cutZMm?: number;
  readonly levelId?: string;
  readonly elevationMm?: number;
  readonly toleranceMm?: number;
  readonly maxDistanceMm?: number;
  readonly preferRoomSidePoint?: { readonly x: number; readonly y: number };
  readonly modelId?: string;
}

/** What a script reads the model through. Beyond its reads: `ScriptReadError`. Elements its own edits made are always readable. */
export interface SliceReader {
  /** The element, or a plain error: what to add to `reads`, or, for a script that read the whole model, that there is no such element. */
  get(id: string): BimElement;
  /** The element when present in the slice, else undefined (no error: for "is it there yet?"). */
  find(id: string): BimElement | undefined;
  /** Every element of a kind the reads name. */
  ofKind<K extends BimElement["kind"]>(kind: K): Extract<BimElement, { kind: K }>[];
  ofKind(kind: string): BimElement[];
  /** Every live level in the slice, sorted ascending by `elevationMm`. */
  levels(): Level[];
  /** The selection's elements (`reads.ids: "selection"`). */
  selection(): BimElement[];
  partTypes(pattern?: string): BimElement[];
  /** A part type the host's library supplied for this run (`ModelSlice.partLibrary`), by type id; undefined when it supplied none. */
  libraryPart(typeId: string): PartTypeDefinition | undefined;
  /** Compact summary of linked IFC/architectural reference models attached to this run or referenced by the model. */
  linkedModels(): readonly LinkedModelSummary[];
  /** Vertical intersections with linked fragment meshes in reads.linkedPoints order, in world mm. */
  linkedPointSamples(): readonly LinkedPointSample[];
  /** Wall segments extracted from linked IFC/architectural models attached to this run. */
  linkedWalls(filter?: LinkedWallsFilter): readonly LinkedWallSegment[];
  /** Doors, windows, and openings extracted from linked IFC/architectural models attached to this run. */
  linkedOpenings(filter?: LinkedOpeningsFilter): readonly LinkedOpening[];
  /** Rooms/spaces extracted from linked IFC/architectural models attached to this run. */
  linkedSpaces(filter?: LinkedSpacesFilter): readonly LinkedSpace[];
  /** Raw linked elements filtered by IFC class, kind, level/elevation, or linked model id. */
  linkedElements(filter?: LinkedElementsFilter): readonly LinkedModelElement[];
  /** Snap a plan point (mm) to the nearest finish face of a linked wall, returning flush point, outward normal, and rotationDeg (+Y into room). */
  snapToLinkedWall(point: { readonly x: number; readonly y: number }, opts?: LinkedWallSnapScriptOptions): LinkedWallSnap | null;
  readonly revision: number;
}

function resolveLinkedElevation(
  elements: Readonly<Record<string, BimElement>>,
  levelId: string | undefined,
  elevationMm: number | undefined,
): number | undefined {
  if (elevationMm !== undefined) return elevationMm;
  if (!levelId) return undefined;
  const direct = elements[levelId];
  if (direct?.kind === "level") return direct.elevationMm;
  const target = levelId.trim().toLowerCase();
  for (const el of Object.values(elements)) {
    if (el.kind === "level" && el.name.trim().toLowerCase() === target) {
      return el.elevationMm;
    }
  }
  return undefined;
}

function resolveLinkedStoreyUpperMm(
  elements: Readonly<Record<string, BimElement>>,
  baseElevationMm: number,
): number | undefined {
  let next: number | undefined;
  for (const el of Object.values(elements)) {
    if (el.kind === "level" && el.elevationMm > baseElevationMm + 1) {
      if (next === undefined || el.elevationMm < next) next = el.elevationMm;
    }
  }
  return next;
}

/**
 * Why `get` has nothing for `id`. Only a script that asked for everything, and whose slice proves it was sent
 * everything, hears that the model has no such element. With narrower reads the words are the same whether the model
 * has the id or not, even where those reads happen to cover it all: that would tell the script nothing else exists.
 */
function absentWords(slice: ModelSlice, id: string, hadIt: boolean): string {
  if (hadIt) return `"${id}" was removed earlier in this script. Read it before that edit, or use ctx.model.find to allow for it being gone.`;
  if (!slice.reads.all) return `This script read ${id}, which isn't in what it reads. Add "${id}" to reads.ids, or its kind to reads.kinds.`;
  if (slice.areaOnly) return `"${id}" isn't in what this run read. It read one level or zone, and the rest of the model may have it. Run again without that filter.`;
  if (!slice.complete) return `"${id}" isn't in what this run was sent. It asked for the whole model, but nothing confirms it was all sent, so this run can't tell whether the model has it. Run the script again on a current server.`;
  return `There is no element "${id}" in the model this script read (revision ${slice.revision}). Check the id: it may be mistyped, or the element deleted. Where an element may be missing, use ctx.model.find, which returns undefined.`;
}

/**
 * A reader over the working copy, which holds only the slice plus what the
 * script's own edits made. An id that isn't there gets `absentWords`.
 */
export function sliceReader(slice: ModelSlice, current: () => ModelState, packs?: PackSet): SliceReader {
  const reads = slice.reads;
  const sources = (): readonly LinkedSurfaceSource[] => slice.linkedSources ?? [];
  // Ids this reader has handed out. Only the script's own edits change the working copy, so one that goes was removed by them.
  const handedOut = new Set<string>();
  const live = (id: string): BimElement | undefined => {
    const elements = current().elements;
    if (!Object.hasOwn(elements, id)) return undefined;
    const el = elements[id];
    if (!isLiveElement(el)) return undefined;
    handedOut.add(id);
    return el;
  };
  function ofKind<K extends BimElement["kind"]>(kind: K): Extract<BimElement, { kind: K }>[];
  function ofKind(kind: string): BimElement[];
  function ofKind(kind: string): BimElement[] {
    if (!reads.all && !reads.kinds?.includes(kind) && !(kind === "level" && reads.levels)) throw new ScriptReadError(`This script lists every ${kind}, which its reads don't name. Add "${kind}" to reads.kinds.`);
    return recordsOfKinds(current().elements, [kind]).filter(isLiveElement);
  }
  return {
    revision: slice.revision,
    get(id) {
      const el = live(id);
      if (el) return el;
      throw new ScriptReadError(absentWords(slice, id, handedOut.has(id) || isLiveElement(Object.hasOwn(slice.elements, id) ? slice.elements[id] : undefined)));
    },
    find: live,
    ofKind,
    levels() {
      if (!reads.all && !reads.levels && !reads.kinds?.includes("level")) {
        throw new ScriptReadError('This script reads the levels, which its reads don\'t name. Set reads.levels to true (or include "level" in reads.kinds).');
      }
      return elementsOfKind(current().elements, "level")
        .filter(isLiveElement)
        .map((level) => {
          const rawElevation: unknown = (level as { elevationMm?: unknown }).elevationMm;
          if (typeof rawElevation !== "number" || !Number.isFinite(rawElevation)) {
            throw new ScriptReadError(`Level "${level.id}" (${level.name}) has a non-finite elevationMm (${String(rawElevation)}).`);
          }
          return Object.is(rawElevation, -0) ? { ...level, elevationMm: 0 } : level;
        })
        .sort((a, b) => a.elevationMm - b.elevationMm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },
    selection() {
      if (reads.ids !== "selection") throw new ScriptReadError(`This script reads the selection, which its reads don't name. Set reads.ids to "selection".`);
      const els = current().elements;
      return slice.selection.flatMap((id) => {
        const el = els[id];
        return isLiveElement(el) ? [el] : [];
      });
    },
    libraryPart(typeId) {
      return slice.partLibrary?.[typeId];
    },
    partTypes(pattern = "*") {
      if (!reads.partTypes?.length) throw new ScriptReadError(`This script reads part types, which its reads don't name. Add a pattern such as "${pattern}" to reads.partTypes.`);
      return elementsOfKind(current().elements, "part_type").filter((e) => isLiveElement(e) && globMatch(pattern, e.id) && (reads.partTypes ?? []).some((p) => globMatch(p, e.id)));
    },
    linkedModels() {
      return summarizeLinkedModels(sources(), current().elements);
    },
    linkedPointSamples() {
      if (!reads.linkedPoints) throw new ScriptReadError("Declare up to 32 world XY points in reads.linkedPoints as { xMm, yMm }.");
      return reads.linkedPoints.map(({ xMm, yMm }, i) => {
        const sample = slice.linkedSamples?.[i];
        return sample && sample.xMm === xMm && sample.yMm === yMm
          ? sample : { xMm, yMm, status: "unavailable" as const, hits: [] };
      });
    },
    linkedWalls(filter = {}) {
      const elevationMm = resolveLinkedElevation(current().elements, filter.levelId, filter.elevationMm);
      return extractLinkedWalls(sources(), {
        cutZMm: filter.cutZMm,
        ...(elevationMm !== undefined ? { elevationMm } : {}),
        ...(filter.toleranceMm !== undefined ? { toleranceMm: filter.toleranceMm } : {}),
        ...(filter.modelId !== undefined ? { modelId: filter.modelId } : {}),
      });
    },
    linkedOpenings(filter = {}) {
      const elevationMm = resolveLinkedElevation(current().elements, filter.levelId, filter.elevationMm);
      return extractLinkedOpenings(sources(), {
        ...(elevationMm !== undefined ? { elevationMm } : {}),
        ...(filter.toleranceMm !== undefined ? { toleranceMm: filter.toleranceMm } : {}),
        ...(filter.kind !== undefined ? { kind: filter.kind } : {}),
        ...(filter.modelId !== undefined ? { modelId: filter.modelId } : {}),
      });
    },
    linkedSpaces(filter = {}) {
      const elevationMm = resolveLinkedElevation(current().elements, filter.levelId, filter.elevationMm);
      return extractLinkedSpaces(sources(), {
        ...(elevationMm !== undefined ? { elevationMm } : {}),
        ...(filter.toleranceMm !== undefined ? { toleranceMm: filter.toleranceMm } : {}),
        ...(filter.modelId !== undefined ? { modelId: filter.modelId } : {}),
      });
    },
    linkedElements(filter = {}) {
      const elements = current().elements;
      const elevationMm = resolveLinkedElevation(elements, filter.levelId, filter.elevationMm);
      const storeyUpperMm =
        filter.elevationMm === undefined && elevationMm !== undefined
          ? resolveLinkedStoreyUpperMm(elements, elevationMm)
          : undefined;
      const wanted = filter.discipline?.trim();
      // Whose a system is depends on the model's add-ons. Thousands of pipes say the same few things: each is worked out once a read.
      const worked = new Map<string, { readonly disciplines: readonly string[]; readonly wanted: boolean; readonly systems: readonly LinkedSystem[] | undefined }>();
      const workOf = (el: LinkedSurfaceElement) => {
        const said = JSON.stringify([el.ifcClass, el.typeClass, el.predefinedType, el.systems, el.revitSystems]);
        const held = worked.get(said);
        if (held) return held;
        const { disciplines, systems } = linkedDisciplinesAndSystems(el);
        const work = {
          disciplines,
          wanted: wanted === undefined || mayBeDisciplines(wanted, disciplines),
          systems: systems ?? undefined,
        };
        worked.set(said, work);
        return work;
      };
      if (wanted !== undefined && !withPackSet(packs, () => isRegisteredDiscipline(wanted))) throw new ScriptReadError(`linkedElements was asked for the discipline "${wanted}", which this project doesn't have. Use one of: ${withPackSet(packs, () => listDisciplines()).map((d) => d.id).join(", ")}.`);
      const clsFilter = filter.ifcClass?.trim().toUpperCase();
      const kindFilter = filter.kind?.trim().toLowerCase();
      const out: LinkedModelElement[] = [];
      for (const source of sources()) {
        if (!matchesLinkedSource(source, filter.modelId)) continue;
        for (const el of source.elements) {
          if (clsFilter && el.ifcClass.toUpperCase() !== clsFilter) continue;
          if (kindFilter && el.kind.toLowerCase() !== kindFilter) continue;
          if (elevationMm !== undefined) {
            const z0 = el.box[2];
            const z1 = el.box[5];
            const tol = filter.toleranceMm ?? 150;
            if (filter.elevationMm !== undefined) {
              if (elevationMm < z0 - tol || elevationMm > z1 + tol) continue;
            } else {
              // Level filter matches the storey band [elevationMm, nextLevelElevationMm):
              // includes walls/doors/floors at floor level as well as elevated windows/ceilings/beams.
              if (z1 - z0 <= tol) {
                if (z0 < elevationMm - tol) continue;
                if (storeyUpperMm !== undefined && z0 >= storeyUpperMm - tol) continue;
              } else {
                if (z1 <= elevationMm + 1) continue;
                if (storeyUpperMm !== undefined && z0 >= storeyUpperMm - tol) continue;
              }
            }
          }
          const work = withPackSet(packs, () => workOf(el));
          if (!work.wanted) continue;
          const { systems: _systems, revitSystems: _revit, ...stated } = el;
          out.push({
            linkedModelId: source.modelId,
            ...(source.linkId && source.linkId !== source.modelId ? { linkedPlacementId: source.linkId } : {}),
            linkedModelLabel: source.label,
            ...stated,
            ...(work.systems ? { systems: work.systems } : {}),
            disciplines: work.disciplines,
          });
        }
      }
      return out;
    },
    snapToLinkedWall(point, opts = {}) {
      const elevationMm = resolveLinkedElevation(current().elements, opts.levelId, opts.elevationMm);
      const walls = extractLinkedWalls(sources(), {
        cutZMm: opts.cutZMm,
        ...(elevationMm !== undefined ? { elevationMm } : {}),
        ...(opts.toleranceMm !== undefined ? { toleranceMm: opts.toleranceMm } : {}),
        ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
      });
      return snapToLinkedWallFace(point, walls, {
        ...(opts.maxDistanceMm !== undefined ? { maxDistanceMm: opts.maxDistanceMm } : {}),
        ...(opts.preferRoomSidePoint !== undefined ? { preferRoomSidePoint: opts.preferRoomSidePoint } : {}),
      });
    },
  };
}

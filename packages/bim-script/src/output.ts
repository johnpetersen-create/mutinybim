import { z } from "zod";
import { jsonBytes } from "./json-bytes";
import { scriptPullCommentSchema, type ScriptPullComment } from "./pull-requests";
import { COORDINATION_ASSIGNMENT_ROLES, COORDINATION_ASSIGNMENT_STATUSES, coordinationScopeSchema, coordinationSourceCitationSchema, MAX_COORDINATION_SOURCES, type CoordinationAssignmentRole, type CoordinationAssignmentStatus, type CoordinationScope, type CoordinationSourceCitation, type SiteZoneFeature, SITE_ZONE_KINDS, MAX_SITE_ZONE_FEATURES, MAX_SITE_ZONE_VERTICES, MAX_BCF_TOPICS, bcfFindingInputsSchema, type BcfFindingInput, MAX_METRICS, MAX_METRIC_SECTIONS, type MetricSet, type MetricsSectionRequest, MAX_EDIT_BATCH_STEPS, mergeResolutionInputSchema, mergeIncludeIdsSchema, mergeIntoResolutionsInputSchema, mergeResolutionsInputSchema, MAX_ELEMENT_IDS_PER_EDIT, INSERT_LIBRARY_VIEW_NOT_BUILT, type BranchBase, type Changeset, type Command, type CommandContext, commandIssueMessage, commandSchema, isEditBatchCommand, isServerOnlyCommand, localRuleElementId, partTypeDefinitionSchema, surfaceCoverageConfirmationSchema, type EditBatchCommand, type ParamValue, type PartTypeDefinition, type SurfaceCoverageConfirmation, metricsPackageSeriesIntact, type MetricsPackageSeries } from "@permitzip/bim-kernel";
import { withPackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import { presentationRenderSchema, renderExportIssue, type PresentationRenderJob } from "./render-job";
import { bomWorkbookOptionsProblem, MAX_EXPORT_RECORD_EVIDENCE_IDS } from "@permitzip/bim-kernel/formats";

/**
 * What a script produces (SCRIPTING-PROPOSAL §5.1): ordinary `batch_edits`
 * (at most 500 steps each, one approval for the series) or ordinary part
 * types. Never a server-only command, never a nested batch. The server
 * re-parses every batch with the kernel's own schema and re-runs it
 * (`planCommit`), so nothing a script writes is trusted as written.
 */

/** `run` records through the context and returns nothing. */
export type ScriptResult = void;

/** One `batch_edits` as the kernel types it, always labelled. */
export type EditBatch = EditBatchCommand & { readonly label: string };
/** One step of a batch. */
export type EditStep = EditBatchCommand["commands"][number];

/** One value a script reported with `ctx.report`: what the agent sees beside the preview. */
export interface ScriptReport {
  readonly label: string;
  readonly value: unknown;
}

/** One sheet or view image a script asks the host to render (`ctx.render` / `markups.renderSheet` / `documents.renderSheet`). */
export interface ScriptRenderRequest {
  readonly kind: "sheet" | "view";
  readonly targetId: string;
  readonly label: string;
  /**
   * Optional crop of the image in PAPER millimetres from the top-left corner of
   * the printed page (a sheet) or of the view's own frame (a view) — not model
   * millimetres. A first render answers with its `region_mm` (the whole page).
   */
  readonly regionMm?: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
  /** View renders: a crop in model millimetres (plan x/y, optional z), placed on the view's paper by the host. */
  readonly modelRegionMm?: { readonly min: { readonly x: number; readonly y: number; readonly z?: number }; readonly max: { readonly x: number; readonly y: number; readonly z?: number } };
  /** View renders: crop to these elements' boxes, grown by `aroundPadMm` (default 1000). */
  readonly aroundIds?: readonly string[];
  readonly aroundPadMm?: number;
  readonly markupCrop?: { readonly ids: readonly string[]; readonly padMm: number };
  /** Draw sheet review markups on top of the sheet (default true for sheet renders). */
  readonly includeMarkups?: boolean;
  /** Include resolved review markups when `includeMarkups` is true (default false). */
  readonly includeResolvedMarkups?: boolean;
  /** Print underlying sheet linework black-only while keeping review markups vivid colour (default false). */
  readonly monochromeSheet?: boolean;
  /** Element or markup ids to outline with a focus frame on the rendered image. */
  readonly highlightIds?: readonly string[];
  /** Draw the linked models (an architect's IFC) as halftone context in saved 3D views, as each view's linked-model display allows (default true; the host must hold the linked models). */
  readonly linkedModels?: boolean;
  /** Dots per paper inch (default 150). */
  readonly dpi?: number;
  /** The most pixels on the longest side (default 1800). A ceiling: it lowers the dpi and never enlarges a picture. */
  readonly maxPx?: number;
  /** Pixels wanted on the longest side, instead of `dpi`: enlarges a small region up to 400 dpi, and stays under `maxPx` when both are given. */
  readonly longEdgePx?: number;
}

/** One point of a layout point file: a name, a code (`grid`, `wall`, `sleeve`, `anchor`...), model position in mm, and optional anchor metadata. */
export interface ScriptLayoutPoint {
  readonly name: string;
  readonly code: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly anchorType?: string;
  readonly embedmentMm?: number;
}

const metricSetShape = z.looseObject({ id: z.string().min(1).max(64), metrics: z.array(z.looseObject({ id: z.string(), read: z.string() })).min(1).max(MAX_METRICS) });
const metricSectionShape = z.strictObject({ kind: z.string().min(1).max(80), options: z.record(z.string(), z.unknown()) });

/** At most this many topics in one BCF file (the kernel's `MAX_BCF_TOPICS`). */
export const MAX_SCRIPT_BCF_TOPICS = MAX_BCF_TOPICS;

/** At most this many points in one layout point file. */
export const MAX_SCRIPT_LAYOUT_POINTS = 5000;

/** One site safety zone of a `site-zones-geojson` or `kml-zones` file (`civil.safetyZones`): closed outlines (`polygons`) or open polylines (`lines`) in model millimetres, floor range as project elevations in mm. */
export type ScriptSiteZone = SiteZoneFeature;

/** At most this many zones in one site zone file. */
export const MAX_SCRIPT_SITE_ZONES = MAX_SITE_ZONE_FEATURES;

/** A plain copy of a zone with only the fields a zone file reads. */
export function scriptSiteZoneCopy(z: ScriptSiteZone): ScriptSiteZone {
  return {
    id: z.id, name: z.name, kind: z.kind, levelId: z.levelId, levelName: z.levelName,
    polygons: z.polygons.map((ring) => ring.map((p) => ({ x: p.x, y: p.y }))),
    ...(z.lines !== undefined ? { lines: z.lines.map((line) => line.map((p) => ({ x: p.x, y: p.y }))) } : {}),
    bottomMm: z.bottomMm, topMm: z.topMm,
    ...(z.window ? { window: { ...(z.window.from !== undefined ? { from: z.window.from } : {}), ...(z.window.to !== undefined ? { to: z.window.to } : {}) } } : {}),
    ...(z.stage ? { stage: { id: z.stage.id, name: z.stage.name } } : {}),
    sourceIds: [...z.sourceIds],
  };
}

/** Raster options for a saved sheet or view PNG export (`target: "png"`). */
export type ScriptPngExportOptions = Omit<ScriptRenderRequest, "kind" | "targetId" | "label">;

/** Extract the raster options of a `ScriptRenderRequest` for a paired saved PNG export. */
export function pngExportOptionsOf(req: ScriptRenderRequest): ScriptPngExportOptions {
  const { kind: _k, targetId: _t, label: _l, ...rest } = req;
  return rest;
}

/** One 3D, CAD, or file export a script asks the host to run through `EXPORT_TARGET_POINT` (`ctx.export` / `documents.exportModel`). */
export interface ScriptExportRequest {
  /** Registered export target id (for example `"glb"`, `"obj"`, `"stl"`, `"ifc"`, `"dwg"`, `"dxf"`, or `"<pack>.<name>"`). */
  readonly target: string;
  readonly scope:
    | { readonly kind: "model" }
    | { readonly kind: "level"; readonly levelId: string }
    | { readonly kind: "elements"; readonly ids: readonly string[] }
    | { readonly kind: "view"; readonly viewId: string }
    | { readonly kind: "sheet"; readonly sheetId: string }
    | { readonly kind: "sheets"; readonly sheetIds: readonly string[] };
  readonly label: string;
  readonly fileName?: string;
  /** For full saved IFC exports, ask for exact native-record emission by ID. */
  readonly recordEvidenceIds?: readonly string[];
  /** IFC only. IFC4 requires the whole model or one level (`scope: { level }`) and a supported coordination profile. Defaults to IFC4X3_ADD2. */
  readonly schema?: "IFC4" | "IFC4X3_ADD2";
  /** IFC only, the whole model in IFC4X3_ADD2: also write the construction stages as a work schedule (tasks, dates, links and assigned elements). `metadata.counts` gains `tasks`, `milestones`, `taskSequences` and `taskAssignments`. */
  readonly include4d?: boolean;
  /** Geometry detail level for 3D mesh/CAD exports (default `"fine"` for mesh, `"medium"` for CAD). */
  readonly detail?: "fine" | "medium" | "coarse";
  /** Center horizontal bounds at `(0, 0)` with base at `z = 0` (defaults to true for single-element/part-type exports). */
  readonly centerAtOrigin?: boolean;
  /** Linear unit for OBJ/STL/DWG/DXF exports (`"m"` | `"mm"` | `"in"` | `"ft"`). GLB is always metres per glTF 2.0. */
  readonly unit?: "m" | "mm" | "in" | "ft";
  /** Up-axis for OBJ exports (`"y"` default, or `"z"`). */
  readonly upAxis?: "y" | "z";
  /** File version for DWG/DXF exports (`"AC1015"` R2000 | `"AC1018"` R2004 default | `"AC1024"` R2010 | `"AC1032"` R2018). */
  readonly version?: "AC1015" | "AC1018" | "AC1024" | "AC1032";
  /** CAD export mode for model/level/elements scopes: `"3d"` (default) or `"2d"` (flat XY plan projection). */
  readonly mode?: "3d" | "2d";
  /** Package a DWG or DXF sheet or view with its embedded pictures and PDF pages. Defaults to R2018. Extract together before opening. */
  readonly zip?: boolean;
  /** Fraction used for ideal-loads dehumidification in an epJSON export. */
  readonly indoorRelativeHumidity?: number;
  /** The points of a `layout-points-csv`, `layout-points-dxf`, `layout-points-landxml`, `layout-points-geojson`, or `layout-points-gsi` file, model millimetres (`documents.layoutPoints`). */
  readonly points?: readonly ScriptLayoutPoint[];
  /** Coordinate column order of a `layout-points-csv` file (default `"northing_easting"`). */
  readonly columns?: "northing_easting" | "easting_northing";
  /** The zones of a `site-zones-geojson` or `kml-zones` file (`civil.safetyZones`). */
  readonly zones?: readonly ScriptSiteZone[];
  /** The questions a `bcf` file writes as topics, by id or number (`documents.exportModel` format `"bcf"`). Absent: every question. */
  readonly questions?: readonly string[];
  /** Check findings a `bcf` file writes as topics instead of questions, model millimetres (`documents.exportModel` format `"bcf"` with `findings`). */
  readonly findings?: readonly BcfFindingInput[];
  /** The metric set a `metrics-json` file computes on the saved revision (`documents.exportModel` format `"metrics-json"`, `documents.metricsPackage`). */
  readonly metrics?: MetricSet;
  /** The intact milestone series a `metrics-series-json` file writes (`documents.exportModel` format `"metrics-series-json"`, `documents.metricsSeries`). */
  readonly metricsSeries?: MetricsPackageSeries;
  /** Optional registered `METRICS_SECTION_POINT` sections (such as the design value ledger) attached to a `metrics-json` file. */
  readonly metricSections?: readonly MetricsSectionRequest[];
  /** Optional format-specific settings passed to `EXPORT_TARGET_POINT` writers (for example LandXML unit/surface flags or Radiance sky/grid settings). */
  readonly options?: Readonly<Record<string, unknown>>;
  /**
   * A presentation render instead of a model file (`target` `"still"` or `"flythrough"`):
   * the host path traces the saved revision in a render job (`rendering.renderStill`,
   * `rendering.renderFlythrough`). Scope is the model or a saved 3D view.
   */
  readonly render?: PresentationRenderJob;
  /** Raster options for a saved sheet or view PNG export (`target: "png"`). */
  readonly image?: ScriptPngExportOptions;
}

/** At most this many reports per run. */
export const MAX_SCRIPT_REPORTS = 50;
/** At most this much report JSON per run (labels and values together). */
export const MAX_SCRIPT_REPORT_BYTES = 16 * 1024;
/** At most this many rendered images requested per run. */
export const MAX_SCRIPT_RENDERS = 6;
/** Bound optional framing hints to the same number of IDs as a script selection. */
export const MAX_MARKUP_CROP_IDS = 5000;
/** At most this many file exports requested per run. */
export const MAX_SCRIPT_EXPORTS = 6;
/** Bound the combined page work across all PDF files in a run. */
export const MAX_SCRIPT_PDF_SHEETS = 32;

/** A ZIP can include original images. Only an explicit boolean may opt in. */
export function cadZipIssue({ zip, target, scope, render }: Pick<ScriptExportRequest, "target" | "scope" | "render"> & { readonly zip?: unknown }) {
  if (zip === undefined || zip === false) return null;
  if (zip !== true) return { kind: "invalid_zip_flag", message: "Use true or false for zip." } as const;
  if (render || (target !== "dwg" && target !== "dxf") || (scope.kind !== "sheet" && scope.kind !== "view")) {
    return { kind: "unsupported_zip_scope", message: "Use zip with a DWG or DXF sheet or view." } as const;
  }
  return null;
}

/** Ordinary sheets and the PDF pages of CAD drawings share the same printer. */
export function printLimitIssue(pages: number) {
  return pages > MAX_SCRIPT_PDF_SHEETS
    ? { kind: "pdf_page_limit", pages, limit: MAX_SCRIPT_PDF_SHEETS, message: `Print at most ${MAX_SCRIPT_PDF_SHEETS} PDF sheets per run, including CAD references. Split the set across runs.` } as const
    : null;
}

export function pdfExportIssue(requests: readonly Pick<ScriptExportRequest, "target" | "scope">[], companionPages = 0): string | null {
  let total = companionPages;
  for (const { target, scope } of requests) {
    if (scope.kind === "sheets") {
      if (target !== "pdf") return "A sheet set requires PDF format.";
      const ids = scope.sheetIds;
      if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id.trim())) {
        return "Choose at least one sheet and remove blank sheet references.";
      }
      if (new Set(ids).size !== ids.length) return "Choose each sheet only once in a PDF set.";
      total += ids.length;
    } else if (target === "pdf" && (scope.kind === "sheet" || scope.kind === "view")) total++;
  }
  return printLimitIssue(total)?.message ?? null;
}

/** At most this many host-executed external simulation / analysis requests in one script output. */
export const MAX_SCRIPT_ANALYSES = 8;

/**
 * An external simulation / analysis run requested by a script (e.g. `engine: "energyplus_native"`).
 * Executed asynchronously by the host after the script returns (and after any edits in the same
 * script are committed or previewed), keeping the script sandbox deterministic and network-free.
 */
export interface ScriptAnalysisRequest {
  /** Extensible analysis engine id (e.g. `"energyplus_native"`). */
  readonly engine: string;
  /** Optional human-readable label for the analysis run. */
  readonly label?: string;
  /** Engine-specific JSON-serializable options (e.g. `weatherId`, `designDayOnly`, `timeoutMs`). */
  readonly options?: Readonly<Record<string, unknown>>;
  /** When `true`, the host writes verified results back to the model via engine-specific commands. */
  readonly writeback?: boolean;
}

/** Low-token notice of an active decision, local rule, or review record impacted by a script's edits. Never includes `privateNote`. */
export interface ScriptDecisionImpact {
  readonly id: string;
  readonly kind: "determination" | "rule" | "requirement_state";
  readonly subjectId: string;
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly publicNote?: string;
  /** True when the script explicitly superseded this determination in the same run. */
  readonly superseded: boolean;
  /** The new determination id when superseded in the same run. */
  readonly supersededBy?: string;
}

/** Low-token staleness alert for a drafting/detail view linked to modified or deleted model elements/systems. */
export interface ScriptDetailImpact {
  readonly viewId: string;
  readonly viewName: string;
  readonly matchedElementIds: readonly string[];
  readonly matchedSystemIds: readonly string[];
  readonly deletedElementIds: readonly string[];
  readonly notice: string;
}

/** Explicit per-element or per-field conflict resolution for `branches.rebaseFromMain` (`ours` = Main, `theirs` = branch). */
export interface ScriptBranchRebaseResolution {
  readonly elementId: string;
  readonly field?: string;
  readonly choose: "ours" | "theirs" | "custom";
  readonly value?: unknown;
}

export type ScriptBranchMergeIntoResolution = ScriptBranchRebaseResolution | { readonly choose: "ours"; readonly elementIds: readonly string[] };

/** A hosted branch lifecycle action requested by a script (`branches.create`, `branches.checkout`, `branches.proposeMerge`, `branches.approveMerge`, `branches.rebaseFromMain`, `branches.close`, `branches.reopen`). */
export type ScriptBranchAction =
  | ScriptPullComment
  /** `from` (#1339): the branch to start from (id or exact name), or "main"; absent: the thread's current branch (Main when on Main). */
  | { readonly action: "create"; readonly name: string; readonly fromRevision?: number; readonly from?: string }
  | { readonly action: "checkout"; readonly target: string }
  | { readonly action: "propose_merge"; readonly target?: string; readonly summary?: string; readonly confirm?: boolean }
  /** #850: approval-gated hosted branch merge execution into Main or the branch's parent. Always requires explicit human approval and respects project merge policy. */
  | { readonly action: "approve_merge"; readonly branch?: string; readonly proposalId?: string; readonly note?: string }
  | { readonly action: "rebase_from_main"; readonly summary?: string; readonly resolutions?: readonly ScriptBranchRebaseResolution[] }
  | { readonly action: "reopen"; readonly target: string }
  /** Close a branch (by id, composite `<model>~<id>` or exact name): it keeps its history and becomes read-only. Never a delete. */
  | { readonly action: "close"; readonly target: string; readonly reason?: string }
  /** #1339: pull the parent's (or Main's) latest changes into the current branch. `onto` absent: the parent. */
  | { readonly action: "rebase"; readonly onto?: "parent" | "main"; readonly summary?: string; readonly resolutions?: readonly ScriptBranchRebaseResolution[] }
  /**
   * #1339: merge branch `source` (absent: the current branch) into branch `target` (ids or exact names). Never Main:
   * Main only changes through `branches.proposeMerge`. `ours` = target, `theirs` = source. Approval is required unless Main's owner allows unattended work on development branches.
   */
  | {
      readonly action: "merge_into";
      readonly source?: string;
      readonly target: string;
      readonly summary?: string;
      readonly resolutions?: readonly ScriptBranchMergeIntoResolution[];
      readonly includeIds?: readonly string[];
      readonly closeSource?: boolean;
    }
  /** #1488: preview or start a reviewed reversal branch for a specific historical merge revision on Main. */
  | {
      readonly action: "reverse_merge";
      readonly revision: number;
      readonly name?: string;
      readonly summary?: string;
    };

/** A request to the authenticated host. No scene data or authority comes from the script. */
export const showcaseRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    presentation: z.strictObject({ model: z.enum(["none", "wireframe", "tour"]), album: z.uuid().optional() }).optional(),
    action: z.literal("meetingLink"), requestId: z.uuid(), organization: z.uuid().optional(),
    title: z.string().trim().min(1).max(90).regex(/^[^\p{Cc}]+$/u), preview: z.boolean(),
    duration: z.number().int().min(5).max(240).optional(),
  }),
  z.strictObject({ action: z.literal("revokeMeetingLink"), id: z.uuid() }),
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({
    action: z.literal("save"),
    requestId: z.uuid(),
    title: z.string().trim().min(1).max(100),
    description: z.string().trim().max(400).optional(),
    organization: z.uuid().optional(),
    slug: z.string().max(120).regex(/^[a-z0-9-]*$/).optional(),
    file: z.string().min(1).max(200).optional(),
  }),
  z.strictObject({
    action: z.literal("publish"),
    id: z.uuid(),
    listed: z.boolean(),
    portfolio: z.boolean(),
    consent: z.literal(true),
  }),
  z.strictObject({
    action: z.literal("cover"),
    id: z.uuid(),
    link: z.uuid().nullable(),
    coverVersion: z.union([z.literal("original"), z.uuid()]),
    source: z.enum(["auto", "render", "upload"]),
    file: z.string().trim().min(1).max(200).optional(),
    consent: z.literal(true).optional(),
  }).refine(r => (r.source !== "auto") === (r.file !== undefined), {
    path: ["file"], message: "Pass a saved PNG id for render, a staged UUID for upload or no file for auto.",
  }).refine(r => r.source !== "upload" || z.uuid().safeParse(r.file).success, {
    path: ["file"], message: "Use the file UUID returned by host.cover-upload.",
  }).refine(r => r.link === null || r.consent === true, {
    path: ["consent"], message: "Confirm permission to change the public cover.",
  }),
  z.strictObject({ action: z.literal("withdraw"), id: z.uuid(), link: z.uuid() }),
]);

export type ShowcaseRequest = z.infer<typeof showcaseRequestSchema>;
export const SHOWCASE_ALONE = "Use rendering.showcaseRelease once, in a separate layout script without edits, renders, exports, analyses or branch actions.";

export const MAX_SCRIPT_COORDINATION_ACTIONS = 32;

/** Model-level cross-branch coordination actions emitted by `branches.claimWork`, `branches.dependOn`, etc. (#2793). */
export type ScriptCoordinationAction =
  | {
      readonly action: "claim_work";
      readonly assignmentId?: string;
      readonly summary: string;
      readonly scope: CoordinationScope;
      readonly role?: CoordinationAssignmentRole;
      readonly status?: CoordinationAssignmentStatus;
    }
  | {
      readonly action: "release_work";
      readonly assignmentId: string;
      readonly status?: "paused" | "completed" | "released";
    }
  | {
      readonly action: "record_dependency";
      readonly dependencyId?: string;
      readonly assignmentId?: string;
      readonly elementId: string;
      readonly fields?: readonly string[];
      readonly sourceBranchId?: string;
      readonly dependentElementIds?: readonly string[];
      readonly assumption: string;
    }
  | {
      readonly action: "remove_dependency";
      readonly dependencyId: string;
    }
  | {
      readonly action: "acknowledge_notices";
      readonly upToSeq: number;
      readonly branchId?: string;
    }
  | {
      readonly action: "propose_question_resolution";
      readonly questionId: string;
      readonly questionNumber?: string;
      readonly questionBranchId?: string;
      readonly proposedAnswer: string;
      readonly sources: readonly CoordinationSourceCitation[];
    }
  | {
      readonly action: "confirm_question_resolution";
      readonly proposalId: string;
      readonly decision: "confirm" | "reject";
      readonly note?: string;
    };

export type ScriptOutput =
  | {
      readonly kind: "edits";
      readonly label: string;
      readonly steps: number;
      readonly batches: readonly EditBatch[];
      readonly report?: readonly ScriptReport[];
      readonly renders?: readonly ScriptRenderRequest[];
      readonly exports?: readonly ScriptExportRequest[];
      readonly analyses?: readonly ScriptAnalysisRequest[];
      readonly decisionImpacts?: readonly ScriptDecisionImpact[];
      readonly detailImpacts?: readonly ScriptDetailImpact[];
      readonly coordinationActions?: readonly ScriptCoordinationAction[];
      readonly publicNote?: string;
      /** Stage model edits with an exact reviewed-input receipt, without persisting any requested files. */
      readonly reviewActions?: true;
      /** One host operation on a saved Main revision. The model itself stays unchanged. */
      readonly showcase?: ShowcaseRequest;
    }
  | {
      readonly kind: "part_types";
      readonly types: readonly { readonly typeId: string; readonly definition: PartTypeDefinition }[];
      readonly report?: readonly ScriptReport[];
      readonly renders?: readonly ScriptRenderRequest[];
      readonly exports?: readonly ScriptExportRequest[];
      readonly analyses?: readonly ScriptAnalysisRequest[];
      readonly publicNote?: string;
    }
  | {
      readonly kind: "branch_action";
      readonly label: string;
      readonly branchAction: ScriptBranchAction;
      readonly report?: readonly ScriptReport[];
      readonly publicNote?: string;
    };

const reportSchema = z.array(z.object({ label: z.string().min(1).max(120), value: z.unknown() })).max(MAX_SCRIPT_REPORTS).optional();
const ptSchema = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();
const pt3Schema = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite().optional() }).strict();
/** The largest dpi and longest side a script picture is drawn at. */
export const RENDER_DPI_LIMIT = 400;
export const RENDER_MAX_LONG_EDGE_PX = 2400;
export const RENDER_ONE_SIZE = "Give dpi or longEdgePx, not both: longEdgePx works the dpi out.";

const renderImageFieldsSchema = z
  .object({
    regionMm: z.object({ min: ptSchema, max: ptSchema }).strict().optional(),
    modelRegionMm: z.object({ min: pt3Schema, max: pt3Schema }).strict().optional(),
    aroundIds: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),
    aroundPadMm: z.number().finite().min(0).max(100000).optional(),
    markupCrop: z.object({
      ids: z.array(z.string().min(1).max(200)).min(1).max(MAX_MARKUP_CROP_IDS),
      padMm: z.number().finite().min(5),
    }).strict().optional(),
    includeMarkups: z.boolean().optional(),
    includeResolvedMarkups: z.boolean().optional(),
    monochromeSheet: z.boolean().optional(),
    highlightIds: z.array(z.string().min(1).max(200)).max(50).optional(),
    linkedModels: z.boolean().optional(),
    dpi: z.number().min(20).max(RENDER_DPI_LIMIT).optional(),
    maxPx: z.number().int().min(200).max(RENDER_MAX_LONG_EDGE_PX).optional(),
    longEdgePx: z.number().int().min(200).max(RENDER_MAX_LONG_EDGE_PX).optional(),
  })
  .strict();

export const pngExportOptionsSchema = renderImageFieldsSchema.refine(
  (r) => r.dpi === undefined || r.longEdgePx === undefined,
  { message: RENDER_ONE_SIZE },
);

const renderRequestSchema = renderImageFieldsSchema
  .extend({
    kind: z.enum(["sheet", "view"]),
    targetId: z.string().min(1).max(200),
    label: z.string().trim().min(1).max(160),
  })
  .strict()
  .refine((r) => r.dpi === undefined || r.longEdgePx === undefined, { message: RENDER_ONE_SIZE });
const rendersSchema = z.array(renderRequestSchema).max(MAX_SCRIPT_RENDERS).optional();

const exportScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sheets"), sheetIds: z.array(z.string().min(1).max(200).refine(id => id.trim().length > 0)).min(1).max(MAX_SCRIPT_PDF_SHEETS) }).strict(),
  z.object({ kind: z.literal("model") }).strict(),
  z.object({ kind: z.literal("level"), levelId: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("elements"), ids: z.array(z.string().min(1).max(200)).min(1).max(500) }).strict(),
  z.object({ kind: z.literal("view"), viewId: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("sheet"), sheetId: z.string().min(1).max(200) }).strict(),
]);
export const RECORD_EVIDENCE_SCOPE_ERROR = "Record evidence applies only to a full IFC export or an IFC element selection.";
export function acceptsRecordEvidence(target: string, scope: string): boolean {
  return target === "ifc" && (scope === "model" || scope === "elements");
}
export const WORK_SCHEDULE_SCOPE_ERROR = "include4d writes the construction stages into an IFC export only (model, level, view, or elements for IFC4X3_ADD2; model or level for IFC4).";
/** The construction stages go out as an IFC work schedule in any valid IFC export (#2306). */
export function acceptsWorkSchedule(target: string, scope: string, schema?: string): boolean {
  if (target !== "ifc") return false;
  if (schema === "IFC4") return scope === "model" || scope === "level";
  return scope === "model" || scope === "level" || scope === "view" || scope === "elements";
}

const exportOptionPrimitiveSchema = z.union([
  z.string().max(200),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const exportOptionValueSchema = z.union([
  exportOptionPrimitiveSchema,
  z.array(exportOptionPrimitiveSchema).max(100),
]);
export const exportOptionsSchema = z
  .record(z.string().min(1).max(80), exportOptionValueSchema)
  .refine((obj) => Object.keys(obj).length <= 32, { message: "At most 32 format options are allowed per export request." });

const exportRequestSchema = z
  .object({
    target: z.string().trim().min(1).max(80),
    scope: exportScopeSchema,
    label: z.string().trim().min(1).max(160),
    fileName: z.string().trim().min(1).max(160).optional(),
    schema: z.enum(["IFC4", "IFC4X3_ADD2"]).optional(),
    include4d: z.boolean().optional(),
    recordEvidenceIds: z.array(z.string().min(1).max(200).refine((id) => id.trim() === id)).min(1).max(MAX_EXPORT_RECORD_EVIDENCE_IDS).optional(),
    detail: z.enum(["fine", "medium", "coarse"]).optional(),
    centerAtOrigin: z.boolean().optional(),
    unit: z.enum(["m", "mm", "in", "ft"]).optional(),
    upAxis: z.enum(["y", "z"]).optional(),
    version: z.enum(["AC1015", "AC1018", "AC1024", "AC1032"]).optional(),
    mode: z.enum(["3d", "2d"]).optional(),
    zip: z.boolean().optional(),
    indoorRelativeHumidity: z.number().gt(0).lt(1).optional(),
    points: z.array(z.object({
      name: z.string().min(1).max(40),
      code: z.string().min(1).max(16),
      x: z.number().finite(),
      y: z.number().finite(),
      z: z.number().finite(),
      anchorType: z.string().trim().min(1).max(80).refine((v) => !/[\r\n]/.test(v), "must not contain line breaks").optional(),
      embedmentMm: z.number().finite().positive().optional(),
    }).strict()).min(1).max(MAX_SCRIPT_LAYOUT_POINTS).optional(),
    columns: z.enum(["northing_easting", "easting_northing"]).optional(),
    zones: z.array(z.object({
      id: z.string().min(1).max(200),
      name: z.string().min(1).max(120),
      kind: z.enum(SITE_ZONE_KINDS),
      levelId: z.string().min(1).max(200),
      levelName: z.string().max(200),
      polygons: z.array(z.array(z.object({ x: z.number().finite(), y: z.number().finite() }).strict()).min(3).max(MAX_SITE_ZONE_VERTICES)).max(500),
      lines: z.array(z.array(z.object({ x: z.number().finite(), y: z.number().finite() }).strict()).min(2).max(MAX_SITE_ZONE_VERTICES)).max(500).optional(),
      bottomMm: z.number().finite(),
      topMm: z.number().finite().nullable(),
      window: z.object({ from: z.string().max(40).optional(), to: z.string().max(40).optional() }).strict().optional(),
      stage: z.object({ id: z.string().min(1).max(200), name: z.string().max(200) }).strict().optional(),
      sourceIds: z.array(z.string().min(1).max(200)).min(1).max(500),
    }).strict().refine((z) => (z.polygons.length > 0) !== ((z.lines?.length ?? 0) > 0), {
      message: "Each zone must carry either polygons or lines, not both and not neither.",
    })).min(1).max(MAX_SCRIPT_SITE_ZONES).optional(),
    questions: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_SCRIPT_BCF_TOPICS).optional(),
    findings: bcfFindingInputsSchema.optional(),
    // Checked in full by metricSetProblem where the add-ons are in force; here only its outer shape and size.
    metrics: z.custom<MetricSet>((v) => metricSetShape.safeParse(v).success, "Give the metric set as { id, metrics: [{ id, read, ... }] }").optional(),
    metricsSeries: z.custom<MetricsPackageSeries>((v) => typeof v === "object" && v !== null && metricsPackageSeriesIntact(v as MetricsPackageSeries), "Give an intact MetricsPackageSeries from documents.metricsSeries").optional(),
    metricSections: z.custom<readonly MetricsSectionRequest[]>((v) => Array.isArray(v) && v.length >= 1 && v.length <= MAX_METRIC_SECTIONS && v.every((s) => metricSectionShape.safeParse(s).success), "Give metricSections as a list of { kind, options }").optional(),
    options: exportOptionsSchema.optional(),
    render: presentationRenderSchema.optional(),
    image: pngExportOptionsSchema.optional(),
  })
  .strict()
  .refine((r) => r.schema === undefined || (r.target === "ifc" && (r.schema !== "IFC4" || r.scope.kind === "model" || r.scope.kind === "level")), {
    message: "schema is for IFC exports only. IFC4 requires the whole model or one level.", path: ["schema"],
  })
  .refine((r) => r.recordEvidenceIds === undefined || acceptsRecordEvidence(r.target, r.scope.kind), {
    message: RECORD_EVIDENCE_SCOPE_ERROR, path: ["recordEvidenceIds"],
  })
  .refine((r) => r.include4d !== true || acceptsWorkSchedule(r.target, r.scope.kind, r.schema), {
    message: WORK_SCHEDULE_SCOPE_ERROR, path: ["include4d"],
  })
  .refine((r) => r.image === undefined || (r.target === "png" && !r.render && (r.scope.kind === "sheet" || r.scope.kind === "view")), {
    message: 'image options are for target "png" with a sheet or view scope only.', path: ["image"],
  })
  .superRefine((r, ctx) => {
    if (r.target !== "bom-xlsx") return;
    if (r.scope.kind !== "model") {
      ctx.addIssue({
        code: "custom",
        path: ["scope"],
        message: 'A bill of materials workbook is computed on the whole saved model: use scope: { kind: "model" }.',
      });
    }
    const problem = bomWorkbookOptionsProblem(r.options);
    if (problem) {
      ctx.addIssue({ code: "custom", path: ["options"], message: `Invalid bom-xlsx options: ${problem}.` });
    }
  });
const exportsSchema = z.array(exportRequestSchema).max(MAX_SCRIPT_EXPORTS).superRefine((requests, ctx) => {
  const issue = pdfExportIssue(requests);
  if (issue) ctx.addIssue({ code: "custom", message: issue });
  let count = 0;
  requests.forEach((request, index) => {
    const zipIssue = cadZipIssue(request);
    if (zipIssue) ctx.addIssue({ code: "custom", path: [index, "zip"], message: zipIssue.message });
    const message = renderExportIssue(request, count);
    if (message) ctx.addIssue({ code: "custom", path: [index, "render"], message });
    if (request.render) count++;
  });
}).optional();

const impactFields = z
  .object({
    subjectId: z.string().min(1).max(200),
    key: z.string().min(1).max(200),
    title: z.string().min(1).max(160),
    status: z.string().min(1).max(80),
    publicNote: z.string().min(1).max(1000).optional(),
    superseded: z.boolean(),
    supersededBy: z.string().min(1).max(200).optional(),
  })
  .strict();

// A local rule key fits the 200-character limit but its stored id adds "rule:".
// Only that exact derived id can exceed the normal decision id limit.
const decisionId = z.string().min(1).max(200);
const decisionImpactSchema = z.discriminatedUnion("kind", [
  impactFields.extend({ kind: z.enum(["determination", "requirement_state"]), id: decisionId }),
  impactFields.extend({ kind: z.literal("rule"), id: z.string().min(1).max(200 + localRuleElementId("").length) }),
]).refine((d) => d.id.length <= 200 || d.id === localRuleElementId(d.key), {
  path: ["id"], message: "A rule id longer than 200 characters must be the stored id of its rule key.",
});

const detailImpactSchema = z
  .object({
    viewId: z.string().min(1).max(200),
    viewName: z.string().min(1).max(200),
    matchedElementIds: z.array(z.string().min(1).max(200)).max(500),
    matchedSystemIds: z.array(z.string().min(1).max(200)).max(200),
    deletedElementIds: z.array(z.string().min(1).max(200)).max(500),
    notice: z.string().min(1).max(400),
  })
  .strict();

const decisionImpactsSchema = z.array(decisionImpactSchema).max(200).optional();
const detailImpactsSchema = z.array(detailImpactSchema).max(200).optional();
const publicNoteSchema = z.string().trim().min(1).max(1000).optional();

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const branchLabelText = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((v) => !hasControlChars(v), "must not contain control characters");

const branchSummaryText = z
  .string()
  .trim()
  .min(1)
  .max(400)
  .refine((v) => !hasControlChars(v), "must not contain control characters")
  .optional();

export const scriptBranchRebaseResolutionSchema = mergeResolutionInputSchema;

export const scriptBranchActionSchema = z.discriminatedUnion("action", [
  scriptPullCommentSchema,
  z.object({ action: z.literal("create"), name: branchLabelText, fromRevision: z.number().int().min(0).optional(), from: branchLabelText.optional() }).strict(),
  z.object({ action: z.literal("checkout"), target: branchLabelText }).strict(),
  z.object({ action: z.literal("propose_merge"), target: branchLabelText.optional(), summary: branchSummaryText, confirm: z.boolean().optional() }).strict(),
  z
    .object({
      action: z.literal("approve_merge"),
      branch: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine((v) => !hasControlChars(v), "must not contain control characters")
        .refine((v) => v.toLowerCase() !== "main", "Main can't be merged into Main; name a branch")
        .optional(),
      proposalId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine((v) => !hasControlChars(v), "must not contain control characters")
        .optional(),
      note: branchSummaryText,
    })
    .strict(),
  z
    .object({
      action: z.literal("rebase_from_main"),
      summary: branchSummaryText,
      resolutions: mergeResolutionsInputSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("rebase"),
      onto: z.enum(["parent", "main"]).optional(),
      summary: branchSummaryText,
      resolutions: mergeResolutionsInputSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("merge_into"),
      source: branchLabelText.optional(),
      target: branchLabelText.refine((v) => v.toLowerCase() !== "main", "Main only changes through branches.proposeMerge; name a branch"),
      summary: branchSummaryText,
      resolutions: mergeIntoResolutionsInputSchema.optional(),
      includeIds: mergeIncludeIdsSchema.optional(),
      closeSource: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("reverse_merge"),
      revision: z.number().int().min(1),
      name: branchLabelText.optional(),
      summary: branchSummaryText,
    })
    .strict(),
  z
    .object({
      action: z.literal("reopen"),
      target: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).refine((v) => v.toLowerCase() !== "main", "Use a closed branch id from branches.list"),
    })
    .strict(),
  z
    .object({
      action: z.literal("close"),
      target: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine((v) => !hasControlChars(v), "must not contain control characters")
        .refine((v) => v.toLowerCase() !== "main", "Main can't be closed; name a branch"),
      reason: branchSummaryText,
    })
    .strict(),
]);

export const scriptAnalysisRequestSchema = z
  .object({
    engine: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(160).optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    writeback: z.boolean().optional(),
  })
  .strict();

export const scriptCoordinationActionSchema: z.ZodType<ScriptCoordinationAction> = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("claim_work"),
    assignmentId: z.string().trim().min(1).max(80).optional(),
    summary: z.string().trim().min(1).max(300),
    scope: coordinationScopeSchema,
    role: z.enum(COORDINATION_ASSIGNMENT_ROLES).optional(),
    status: z.enum(COORDINATION_ASSIGNMENT_STATUSES).optional(),
  }).strict(),
  z.object({
    action: z.literal("release_work"),
    assignmentId: z.string().trim().min(1).max(80),
    status: z.enum(["paused", "completed", "released"]).optional(),
  }).strict(),
  z.object({
    action: z.literal("record_dependency"),
    dependencyId: z.string().trim().min(1).max(80).optional(),
    assignmentId: z.string().trim().min(1).max(80).optional(),
    elementId: z.string().trim().min(1).max(200),
    fields: z.array(z.string().trim().min(1).max(120)).max(32).optional(),
    sourceBranchId: z.string().trim().min(1).max(64).optional(),
    dependentElementIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
    assumption: z.string().trim().min(1).max(400),
  }).strict(),
  z.object({
    action: z.literal("remove_dependency"),
    dependencyId: z.string().trim().min(1).max(80),
  }).strict(),
  z.object({
    action: z.literal("acknowledge_notices"),
    upToSeq: z.number().int().min(0),
    branchId: z.string().trim().min(1).max(64).optional(),
  }).strict(),
  z.object({
    action: z.literal("propose_question_resolution"),
    questionId: z.string().trim().min(1).max(200),
    questionNumber: z.string().trim().min(1).max(60).optional(),
    questionBranchId: z.string().trim().min(1).max(64).optional(),
    proposedAnswer: z.string().trim().min(1).max(1000),
    sources: z.array(coordinationSourceCitationSchema).min(1).max(MAX_COORDINATION_SOURCES),
  }).strict(),
  z.object({
    action: z.literal("confirm_question_resolution"),
    proposalId: z.string().trim().min(1).max(80),
    decision: z.enum(["confirm", "reject"]),
    note: z.string().trim().min(1).max(400).optional(),
  }).strict(),
]);

const coordinationActionsSchema = z.array(scriptCoordinationActionSchema).max(MAX_SCRIPT_COORDINATION_ACTIONS).optional();

const analysesSchema = z.array(scriptAnalysisRequestSchema).max(MAX_SCRIPT_ANALYSES).optional();

/** The envelope as JSON (what a runner returns); batches and definitions are re-parsed by `parseScriptOutput`. */
export const scriptOutputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("edits"),
    label: z.string().trim().min(1).max(160),
    steps: z.number().int().min(0),
    batches: z.array(z.object({
      type: z.literal("batch_edits"),
      label: z.string().trim().min(1).max(160),
      commands: z.array(z.record(z.string(), z.unknown())).min(1).max(MAX_EDIT_BATCH_STEPS),
      coverageConfirmations: z.array(surfaceCoverageConfirmationSchema).max(64).optional(),
    })).max(200),
    report: reportSchema,
    renders: rendersSchema,
    exports: exportsSchema,
    analyses: analysesSchema,
    decisionImpacts: decisionImpactsSchema,
    detailImpacts: detailImpactsSchema,
    coordinationActions: coordinationActionsSchema,
    publicNote: publicNoteSchema,
    reviewActions: z.literal(true).optional(),
    showcase: showcaseRequestSchema.optional(),
  }).refine(o => !o.showcase || (o.steps === 0 && !o.batches.length && !o.renders?.length &&
    !o.exports?.length && !o.analyses?.length && !o.reviewActions && !o.decisionImpacts?.length &&
    !o.detailImpacts?.length), SHOWCASE_ALONE),
  z.object({
    kind: z.literal("part_types"),
    showcase: z.never().optional(),
    types: z.array(z.object({ typeId: z.string().min(1).max(200), definition: z.unknown() })).min(1).max(200),
    report: reportSchema,
    renders: rendersSchema,
    exports: exportsSchema,
    analyses: analysesSchema,
    publicNote: publicNoteSchema,
  }),
  z.object({
    kind: z.literal("branch_action"),
    showcase: z.never().optional(),
    label: z.string().trim().min(1).max(160),
    branchAction: scriptBranchActionSchema,
    report: reportSchema,
    publicNote: publicNoteSchema,
  }),
]);

export class ScriptOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptOutputError";
  }
}

const NESTED = new Set(["batch_edits", "batch_documents", "batch_service_links"]);

/** Why a step can't be in a script's output, or null. */
export function stepRefusal(step: { readonly type: string }): string | null {
  if (isServerOnlyCommand(step)) return `"${step.type}" is a command only the model server makes (a merge, an import or publishing a private note); a script can't produce it.`;
  if (NESTED.has(step.type)) return `"${step.type}" is a batch; a script's steps are single edits, and the kit makes the batches.`;
  return null;
}

/** Why the kit doesn't offer a command, or null: a script can't hold it, or it is planned and the kernel refuses it until it is built. */
export function notOffered(step: { readonly type: string }): string | null {
  if (step.type === "insert_library_view") return `${INSERT_LIBRARY_VIEW_NOT_BUILT}, so a script can't make one. Make a view with documents.detailView and draw the detail on it with documents.placeDetailAssembly.`;
  return stepRefusal(step);
}

/** The kernel's bare `undo` a script's one-step undo batch lands as, or null for any other batch (#1335). */
export function undoOfBatch(batch: { readonly commands: readonly { readonly type: string }[] }): { readonly type: "undo"; readonly revision: number; readonly wholeImport?: true } | null {
  const [only] = batch.commands;
  if (batch.commands.length !== 1 || only?.type !== "undo") return null;
  const { revision, wholeImport } = only as { readonly revision?: unknown; readonly wholeImport?: unknown };
  return typeof revision === "number" ? { type: "undo", revision, ...(wholeImport === true ? { wholeImport } : {}) } : null;
}

/** The kernel's bare `discard_branch_changes` a script's one-step discard batch lands as, or null for any other batch (#1335). */
export function discardOfBatch(batch: { readonly commands: readonly { readonly type: string }[] }): { readonly type: "discard_branch_changes"; readonly ids: readonly string[]; readonly reason?: string } | null {
  const [only] = batch.commands;
  if (batch.commands.length !== 1 || only?.type !== "discard_branch_changes") return null;
  const { ids, reason } = only as { readonly ids?: unknown; readonly reason?: unknown };
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return null;
  return { type: "discard_branch_changes", ids: ids as string[], ...(typeof reason === "string" ? { reason } : {}) };
}

/** The bare command a script's one-step undo or discard batch lands as (the kernel batches neither), or null. */
export function bareOfBatch(batch: { readonly commands: readonly { readonly type: string }[] }): Command | null {
  return (undoOfBatch(batch) ?? discardOfBatch(batch)) as Command | null;
}

/** What the host read for a batch that lands bare: the history an undo is decided on, Main's base a discard is decided on. */
export interface LandingReads {
  readonly undo?: { readonly actorId: string; readonly history: readonly Changeset[] } | { readonly refused: string };
  readonly branchBase?: BranchBase;
}

/**
 * The command a script batch is decided and landed as, and its context: a
 * one-step undo or discard batch is the kernel's bare command (the kernel
 * never batches either), decided on what the host read for it (`reads`);
 * every other batch as it is, in `base`. The server decides it again on its own reads.
 */
export function landingOf<C extends CommandContext>(batch: EditBatch, base: C, reads: LandingReads = {}): { readonly command: Command; readonly context: CommandContext } {
  const undo = undoOfBatch(batch);
  if (undo) return { command: undo, context: reads.undo && "history" in reads.undo ? { ...base, history: reads.undo.history, actorId: reads.undo.actorId } : base };
  const discard = discardOfBatch(batch);
  if (discard) return { command: discard as Command, context: reads.branchBase ? { ...base, branchBase: reads.branchBase } : base };
  return { command: batch, context: base };
}

/** Steps as `batch_edits` of at most 500 (the kernel's limit), labelled "label (part i of n)" when there are several. */
export function chunkEdits(label: string, steps: readonly EditStep[], coverageConfirmations?: readonly SurfaceCoverageConfirmation[]): EditBatch[] {
  const n = Math.ceil(steps.length / MAX_EDIT_BATCH_STEPS);
  const out: EditBatch[] = [];
  const confPart = coverageConfirmations && coverageConfirmations.length > 0 ? { coverageConfirmations: [...coverageConfirmations] } : {};
  for (let i = 0; i < n; i++) {
    const commands = steps.slice(i * MAX_EDIT_BATCH_STEPS, (i + 1) * MAX_EDIT_BATCH_STEPS);
    const part = n > 1 ? ` (part ${i + 1} of ${n})` : "";
    out.push({ type: "batch_edits", label: `${label.slice(0, 160 - part.length)}${part}`, commands, ...(i === n - 1 ? confPart : {}) });
  }
  return out;
}

/** Element ids in runs of at most `MAX_ELEMENT_IDS_PER_EDIT` (the kernel's limit on one element edit), in order. */
export function chunkElementIds<T>(ids: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += MAX_ELEMENT_IDS_PER_EDIT) out.push(ids.slice(i, i + MAX_ELEMENT_IDS_PER_EDIT));
  return out;
}

/** One `set_element_values` per run of `chunkElementIds`, so a kit helper takes any number of ids; the output batches them under one approval. */
export function editElementValues(ctx: { edit(command: Command): void }, elementIds: readonly string[], values: Readonly<Record<string, ParamValue | null>>): void {
  // Send an empty selection through the normal kernel check too. Silently
  // skipping it would let the script's other edits through on their own.
  const chunks = elementIds.length === 0 ? [[]] : chunkElementIds(elementIds);
  for (const chunk of chunks) ctx.edit({ type: "set_element_values", elementIds: chunk, values: { ...values } } as Command);
}

/**
 * A runner's output, checked as the server checks it: the envelope, then
 * every batch through the kernel's `commandSchema` (with the add-ons in
 * force) and every part type through the part-type schema. Refuses a
 * server-only or nested command by name, before the schema says less.
 */
export function parseScriptOutput(raw: unknown, packs?: PackSet | null): ScriptOutput {
  return withPackSet(packs, () => parseScriptOutputInScope(raw));
}

function parseScriptOutputInScope(raw: unknown): ScriptOutput {
  const env = scriptOutputSchema.safeParse(raw);
  if (!env.success) throw new ScriptOutputError(`The script's output isn't in the kit's shape: ${env.error.issues.map((i) => `${i.path.join(".") || "(top)"} ${i.message}`).join("; ")}.`);
  const out = env.data;
  const report = out.report ? { report: checkedReport(out.report) } : {};
  const publicNote = out.publicNote ? { publicNote: out.publicNote } : {};
  if (out.kind === "branch_action") {
    return {
      kind: "branch_action",
      label: out.label,
      branchAction: out.branchAction,
      ...report,
      ...publicNote,
    };
  }
  const renders = out.renders && out.renders.length > 0 ? { renders: out.renders } : {};
  const exportsPart = out.exports && out.exports.length > 0 ? { exports: out.exports } : {};
  const analysesPart = out.analyses && out.analyses.length > 0 ? { analyses: out.analyses } : {};
  if (out.kind === "part_types") {
    return {
      kind: "part_types",
      types: out.types.map((t) => {
        const def = partTypeDefinitionSchema.safeParse(t.definition);
        if (!def.success) throw new ScriptOutputError(`Part type ${t.typeId} isn't a part-type definition: ${def.error.issues.map((i) => `${i.path.join(".") || "(top)"} ${i.message}`).join("; ")}.`);
        return { typeId: t.typeId, definition: def.data };
      }),
      ...report,
      ...renders,
      ...exportsPart,
      ...analysesPart,
      ...publicNote,
    };
  }
  const decisionImpacts = out.decisionImpacts && out.decisionImpacts.length > 0 ? { decisionImpacts: out.decisionImpacts } : {};
  const detailImpacts = out.detailImpacts && out.detailImpacts.length > 0 ? { detailImpacts: out.detailImpacts } : {};
  const coordinationActions = out.coordinationActions && out.coordinationActions.length > 0 ? { coordinationActions: out.coordinationActions } : {};
  const releasePart = out.showcase ? { showcase: out.showcase } : {};
  const actionPart = out.reviewActions ? { reviewActions: true as const } : {};
  let steps = 0;
  const batches = out.batches.map((b, bi): EditBatch => {
    b.commands.forEach((step, si) => {
      const why = typeof step.type === "string" ? stepRefusal({ type: step.type }) : null;
      if (why) throw new ScriptOutputError(`Batch ${bi + 1}, step ${si + 1}: ${why}`);
    });
    const parsed = commandSchema.safeParse(b);
    if (!parsed.success) throw new ScriptOutputError(`Batch ${bi + 1} isn't a valid batch_edits: ${commandIssueMessage(parsed.error, b)}`);
    steps += b.commands.length;
    if (!isEditBatchCommand(parsed.data)) throw new ScriptOutputError(`Batch ${bi + 1} parsed as "${parsed.data.type}", not batch_edits.`);
    return {
      type: "batch_edits",
      label: b.label,
      commands: parsed.data.commands,
      ...(parsed.data.coverageConfirmations ? { coverageConfirmations: parsed.data.coverageConfirmations } : {}),
    };
  });
  if (steps !== out.steps) throw new ScriptOutputError(`The output says ${out.steps} steps but its batches hold ${steps}.`);
  return { kind: "edits", label: out.label, steps, batches, ...report, ...renders, ...exportsPart, ...analysesPart, ...decisionImpacts, ...detailImpacts, ...coordinationActions, ...publicNote, ...actionPart, ...releasePart };
}

/** A runner's reports, held to the same size the kit keeps them to. */
function checkedReport(report: readonly { readonly label: string; readonly value?: unknown }[]): ScriptReport[] {
  const out = report.map((r) => ({ label: r.label, value: r.value ?? null }));
  if (jsonBytes(out) > MAX_SCRIPT_REPORT_BYTES) throw new ScriptOutputError(`The script's reports are over ${MAX_SCRIPT_REPORT_BYTES / 1024} KB.`);
  return out;
}

export { jsonBytes };

import { layoutBrief } from "../layout-review";
import { discoveryGuide, grepDeclarations, programmableDiscovery, scriptExport } from "./discovery";
import { compactReferenceHints, exampleIndex, examplePage, fitReferenceIndex, REFERENCE_INDEX_LIMIT } from "./example-index";
import { cappedElementIds, stringifyToolJson } from "../answers";
import { createHash, hash, randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { asRevision, withTypeInstances, DEFAULT_COORDINATION_POLICY, DEFAULT_SETTINGS, DISCARD_ON_MAIN, branchApprovalsOf, MAX_EDIT_BATCH_STEPS, assistantSelectionContextSchema, branchAcceptsEdits, commandSchema, parseBranchModelId, modelSetupHostPacks, canonicalJson, checkAssistantSelection, draftElements, elementCount, elementLevel, elementValues, executeCommand, gatedRecordFeatures, HOST_VOID_POINT, hostedIds, inInterest, isDeterminationRecord, orphanedMarkups, markupOwnerWarning, elementsOfKind, partitionOf, recordsOfKinds, renameLevelReferences, slabCutKinds, summarizeMergeConflicts, surfaceBoundPlacement, withUpgradePolicy, type AssistantSelectionContext, type BimElement, type BranchBase, type BranchRef, type Command, type LinkedSurfaceSource, type MergeConflict, type ModelState, type ScanCloud, MAIN_LINE_ID, partWithoutPictures, picturesLeftWords, timedWork, branchModelId, branchNameMatchesReviewRules, branchReviewRulesOf } from "@permitzip/bim-kernel";
import { renderNeedsLinked3d } from "./render-images";
import { contentHashOf, makeItem, MAX_SCRIPT_SOURCE_CHARS, scriptItemSchema, scriptReadsSchema, type PartTypeItem, type ScriptItem, type ScriptReads } from "@permitzip/bim-library";
import { installedFirstPartyPacks, activePackSet, PackSet, withModelStatePacks, withPackSet } from "@permitzip/bim-kernel/packs";
import {
  CHECK_STAGES,
  CLASH_DETAIL_LEVELS,
  CLASH_SCOPES,
  CLASH_SEVERITIES,
  CLASH_TYPES,
  clashOptionsIssue,
  NEXT_STEP,
  declaredReadsNext,
  kernelRefusalNext,
  scriptLinesNext,
  splitRunNext,
  RUNNER_CONTRACT,
  SLICE_FORMAT,
  ScriptOutputError,
  KIT_EXAMPLES,
  RECIPE_PACKS,
  RECIPE_STAGES,
  allKitRecipes,
  kitExample,
  analyzeScriptOutputImpacts,
  checkScriptOutput,
  checkScriptSource,
  clashLevelName,
  commandFields,
  commandNamed,
  clashReportSteps,
  inTurns,
  previewPlacementSteps,
  selfClashStepsOnModel,
  formatKitNamespaceLine,
  jsonBytes,
  junctionInputFilter,
  junctionInputRules,
  kitNamespaceCatalog,
  kitUseWarnings,
  lintScript,
  nativeFirstOutputWarnings,
  nativeFirstSourceWarnings,
  nearCommandNames,
  nearNamespaceNames,
  nearTopicNames,
  parseScriptOutput,
  partTypeItemsFromRun,
  queryKitNamespace,
  RECENT_UNDO_CHANGESETS,
  REFERENCE_TOPIC_LIMIT,
  bareOfBatch,
  discardOfBatch,
  undoOfBatch,
  readsWarnings,
  recipesForStage,
  notOffered,
  DISCOVERY_LIMIT,
  INLINE_SCRIPT_HELP,
  SCRIPT_RULES,
  SENDING_SCRIPTS,
  kitTopic,
  consequencePreview,
  discoveryTopic,
  hitTypes,
  searchHits,
  runFailureWords,
  scriptAddOnReads,
  scriptPreflight,
  searchReference,
  sheetValueWarnings,
  sliceAsModel,
  sliceModel,
  stairArrivalDependencies,
  landedDiff,
  landingOf,
  landedNeedsClashCheck,
  LANDED_FINDINGS_MS,
  verifyLandedInTurns,
  type ClashReport,
  type PlacementReport,
  type ModelSlice,
  type OutputCheck,
  type RawClashReportOptions,
  type RecipeStage,
  type ScriptAnalysisRequest,
  type ScriptBranchAction,
  type ScriptCoordinationAction,
  type ScriptImpactReport,
  type ScriptExportRequest,
  type ScriptRenderRequest,
  type ScriptOutput,
  type ScriptRunResult,
  type ShowcaseRequest,
  type SliceCoordination,
  type ScriptUndoHistory,
  type ScriptVersionDelta,
  type ScriptAsBuiltDifferences,
  type ScriptStageAt,
  type ScriptMetricsSeries,
  type SliceSavedVersionGuard,
  type ScriptRiskTrend,
  type SelfClashReport,
  MAX_SLICE_UNREAD_LINKS,
  MAX_SLICE_VERSION_DELTA_LINES,
  MAX_SLICE_AS_BUILT_DIFFERENCES,
} from "@permitzip/bim-script";
import { keepingShapes, KeptShapes, type Steps } from "@permitzip/bim-lint";
import { PROTOCOL_FEATURES, readSavedAsBuiltDifferences, readSavedMetricsSeries, readSavedStageAt, readSavedVersionDelta, readSavedVersionEditGuard, type AgentSession } from "@permitzip/bim-sync";
import { readSavedRiskTrend } from "./saved-risk-trend";
import { CHANGING_TOOL, READ_ONLY_TOOL } from "../annotations";
import { interestOf, NO_AREA, withoutElements } from "../area";
import { BRANCH_REVIEW_RULE_NOTE, BRANCH_RULE_NOTE, MAX_TOUCHED_IDS, approvalAsks, approvalIoFromRequest, APPROVAL_ANSWER_MS, APPROVAL_IN_CALL_MS, boxAnswer, gateFor, type ApprovalIo, type ApprovalProposal, type BranchReviewRuleGrant, type BranchRuleGrant } from "../approvals";
import {
  MERGE_EXECUTION_UNAVAILABLE_MESSAGE,
  MERGE_REVIEWS_UNAVAILABLE_MESSAGE,
  NO_BRANCHES_MESSAGE,
  REVERSE_MERGE_UNAVAILABLE_WORDS,
  closeBranchSession,
  reopenBranchSession,
  resolveReopenTarget,
  listSessionBranches,
  mergeIntoBranchSession,
  reverseMergeBranchSession,
  resolveApproveMergeTarget,
  resolveMergeIntoTargets,
  REBASE_ONTO_MAIN_NESTED_WORDS,
  parentLineMergedIntoMain,
  rebaseChildRefusal,
  type AgentBranchResult,
  type BranchMergePlan,
  type BranchMergePlanResult,
  type BranchProposalPlan,
  type BranchProposalPlanResult,
  validateBranchModelArgs,
  rebaseBranchSession,
  resolveBranchSource,
  resolveBranchTarget,
  resolveCloseTarget,
  BRANCH_REBASED,
  branchStartAtRead,
  branchStartOf,
  sessionBranchActions,
  sessionBranchStart,
  sliceBranchContext,
  withBranchRouting,
} from "../branches";
import type { Extra } from "../caller";
import { libraryPartTypesFor } from "./library-parts";
import type { EditorProposalQueueInput, EditorProposalQueueResult, LibrarySaveResult, ModelAccess, ModelArgs, ScriptAnalysisResult, ScriptExportedFile, ScriptLibrary, ScriptRenderedImage, ScriptToolHost, ToolResult } from "../host";
import { confirmedExportModel, exportProjectIdFor, exportSourceArgs, describeScriptExports, exportedFileFields, exportsAfterSave, partLibraryExportModel, rebasedWhileWriting, scriptExportManifest, writeScriptExports } from "./deferred-export";
import { exportScopeIssue, stillPreviewOf } from "./export-files";
import { acceptingText } from "./apply-args";
import { actionReceipt, reviewInput, withActionResult } from "./action-receipt";
import { replayedResult, type ReplayAllowed } from "./apply-ledger";
import { BRANCH_ARG, PROJECT_SCHEMAS, resumeRender, type CoreSchemas } from "../schemas";
import { BRANCH_APPROVE_MERGE_APPROVAL_REASON, BRANCH_CLOSE_APPROVAL_REASON, BRANCH_REOPEN_APPROVAL_REASON, BRANCH_MERGE_INTO_APPROVAL_REASON, BRANCH_PROPOSAL_APPROVAL_REASON, BRANCH_REVERSE_MERGE_APPROVAL_REASON, branchActionChange, editsChange, outputHash, partTypesChange, type ScriptChangeRefusal, type ScriptChangeReport, type ScriptEditChangeReport } from "./change-summary";
import { SCRIPT_EXPIRED_WORDS, applyReplacements, keepScript, keptScriptId, notePreview, previewLinesOf, previewOf, readKeptScript, type KeptPreview, type KeptScript, type ScriptPreviewStore } from "./previews";
import { compactGovernance, fullGovernance } from "./governance-summary";
import { buildLineExcerpt, buildReplaceFailedExcerpt, extractErrorLineNumber, grepScriptSource, sliceScriptSource, type ScriptSourceRange } from "./source-inspect";
import { confirmSave, savedEarlier } from "./saved-earlier";
import { withNextAfterBranchSave } from "./model-pull-nudge";
import { SCRIPT_APPLY_TOOL, SCRIPT_SAVE_PART_TYPE_TOOL, scriptRunAllowed, type ScriptApprovalPolicy } from "./tier";
import { LINKED_READS_BUSY } from "../linked-ifc/busy";
import { readOrderedVariants } from "../ordered-variants";
import { readCompareToBaseForScript, readCompareToBaseWithSnapshotsForScript, readOptionCopiesForScript } from "../compare-to-base";
import { canStillReadLines, quotedLines, readBranchQuestions, SCRIPT_BRANCH_QUESTION_LIMITS } from "../branch-questions";
import {
  branchDependencies,
  changedAssumptions,
  evaluateCoordinationApproval,
  executeCoordinationActions,
  previewCoordinationActions,
  previewCoordinationForEdits,
  readCoordinationForSession,
} from "../branch-coordination";
import { abandonedRunSignal, applyApprovalHooks, noteApplySaved, applySaveKey, createApplyLedger, duringAnalyses, duringBranchChecks, markShowcase, pinApplyAccess, pinApplyLines, pinnedApplyLines, pinRunFreshness, refusedReplay, setApplyPhase, type ApplyAccess } from "./apply-ledger";
import { APPROVAL_STAGE, noteScriptMs, stage, withStages } from "./stages";

/** The script tools' host (kept under its first name for the hosts that already build one). */
export type ScriptToolHelpers = ScriptToolHost;

/**
 * The script tools: the primary job of the MutinyBIM tool server. The agent
 * writes a script with the open-source kit; the host runs it on a machine
 * other than this process (a hosted product: the thread's own sealed
 * machine; a local server: a fresh capped process); the kit checks its
 * output; a person approves the result before anything lands.
 *
 * - bim_script_reference: the generated kit reference (topic search, one
 *   command's fields, saved scripts), and whether a script machine exists
 *   here, so an agent learns that before it writes a script.
 * - bim_check_output: lint and syntax with line numbers, the slice the reads
 *   would send, and the kernel's checks on an output. Runs nothing.
 * - bim_run_script previews: it runs, checks and says what would change.
 *   An editing preview saves no changes or files. A read-only script can
 *   export the saved revision. A saved library script runs here only for its
 *   author or when a person approved that version.
 * - bim_apply_output (a model edit: pauses for approval, durable action row,
 *   preflight) and bim_save_part_type (the firm library: pauses for approval,
 *   never for the session) re-run the same script on approval and land the
 *   result only when it is exactly what was previewed (same output hash, same
 *   counts, same risk tier). Runs are deterministic, so a moved model is the
 *   only thing that changes the answer, and then nothing lands. An outside
 *   client may send bim_apply_output the output it made itself; the kernel
 *   checks it again and it always asks. A saved script edit carries
 *   `verification` (bim-script's verifyLanded): what landed against the
 *   preview, the findings it introduced, and one verdict.
 * - Approving a script for other agents, and installing packages, are a
 *   person's (the library screen); no tool here does either.
 * - Every landing asks the host's approval gate first, after the re-run
 *   matched the preview (approvals.ts).
 * - A script is sent once (previews.ts): on a host that keeps scripts, every
 *   answer about an inline script carries its `script_id`; later calls name
 *   the id (with exact replacements to change it), and apply_with.args lands
 *   a preview by the id, bound to what the preview ran with.
 * - Answers stay short: long lists and messages are capped and say so.
 */

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: stringifyToolJson(value) }] });

/**
 * A command's fields for bim_script_reference. The one-line fields say everything for most commands;
 * when a nested shape had to be shortened, the concise TypeScript type comes too, not a raw JSON Schema tree.
 */
function commandAnswer(found: NonNullable<ReturnType<typeof commandFields>>): Record<string, unknown> {
  const cut = found.fields.some((f) => f.includes("{…}") || /: unknown\b/.test(f));
  return { command: found.type, from: found.from, fields: found.fields, ...(cut ? { type_shape: found.typeShape } : {}) };
}

const failure = (message: string): ToolResult => ({ content: [{ type: "text", text: message }], isError: true });

const FIRM_SCOPE = "firm";
/** Part pictures (SVG text) in one preview answer: all of them together stay within this. */
const MAX_PICTURE_CHARS = 8_000;
/** The first picture alone may be this long, so one part's picture is never lost to the budget. */
const MAX_FIRST_PICTURE_CHARS = 20_000;
/** Part types listed in one preview answer (the call that saves them still names every one). */
const MAX_PART_LINES = 40;
/** Lint findings, warnings and part problems listed in one answer. */
const MAX_FINDINGS = 30;
/** A failure message an agent reads (a script's own error can be very long). */
const MAX_MESSAGE_CHARS = 1_500;
const SEED_PREFIX = "sha256:";

const MODEL_ID = z.string().min(1).max(200);
const area = { level: z.string().min(1).max(40).optional(), zone: z.string().min(1).max(40).optional() };
const readsArg = z.record(z.string(), z.unknown());
const replaceArg = z.array(z.object({ old: z.string().min(1).max(20_000), new: z.string().max(50_000), all: z.boolean().optional() })).min(1).max(40);
// Zod's string max counts code points. Match the library's UTF-16 source.length check.
const inlineSource = z.string().min(1)
  .refine((source) => source.length <= MAX_SCRIPT_SOURCE_CHARS, INLINE_SCRIPT_HELP)
  .meta({ maxLength: MAX_SCRIPT_SOURCE_CHARS });
const scriptForms = z.union([
  z.object({ source: inlineSource, reads: readsArg.optional() }),
  z.object({ key: z.string().min(1).max(120), version: z.string().min(1).max(40) }),
  z.object({ id: z.string().min(1).max(80), replace: replaceArg.optional(), reads: readsArg.optional() }),
]);
// An explicit source selects the inline form. Otherwise a failed inline parse can
// fall through to another union member and silently run a different script.
const scriptArg = z.preprocess((raw, ctx) => {
  if (!isPlainRecord(raw) || !("source" in raw)) return raw;
  const inline = { source: raw.source, ...("reads" in raw ? { reads: raw.reads } : {}) };
  const checked = validateScriptArg(inline);
  if (!checked.ok) {
    ctx.addIssue({ code: "custom", message: checked.message });
    return z.NEVER;
  }
  return inline;
}, scriptForms);
const valuesArg = z.record(z.string(), z.union([z.string().max(400), z.number(), z.boolean()])).optional().describe("Use SI units (m for length).");
const selectionArg = z.array(z.string().min(1).max(200)).max(5000).optional();
const selectionContextArg = z.record(z.string(), z.unknown()).optional().describe("Copy the editor's attached selection JSON unchanged.");
const hashArg = z.string().regex(/^sha256:[a-f0-9]{64}$/);

function parseSelectionContext(raw: Record<string, unknown> | undefined): { readonly ok: true; readonly context: AssistantSelectionContext | undefined } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) return { ok: true, context: undefined };
  const parsed = assistantSelectionContextSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: `Invalid selection_context: ${parsed.error.issues.map((i) => `${i.path.join(".") || "selection_context"}: ${i.message}`).join("; ")}` };
  }
  return { ok: true, context: parsed.data };
}

/** Bind the original approved evidence, even when the host does not keep scripts by id. */
const STOREY_PIN_REQUIRED = "The server cannot pin the reviewed rise between storeys. Upgrade the model server and preview again. Nothing changed.";

function pinnedOutputHash(hash: string, context: AssistantSelectionContext | undefined): string {
  if (!context) return hash;
  return `sha256:${createHash("sha256").update(canonicalJson({ outputHash: hash, selectionContext: context })).digest("hex")}`;
}

// Identical edits can be previewed on two copies at the same revision.
// Bind the routed branch even if the caller resends the source with no kept
// preview. Main keeps its original hash. Selection evidence already pins a line.
// A copy that read its first copy's linked models binds their revisions too:
// the same edit previewed against another registration is another preview.
function scriptPreviewHash(hash: string, context: AssistantSelectionContext | undefined, modelId: string, linkedRevisions?: readonly string[]): string {
  const bound = linkedRevisions?.length ? hashApprovalPreview({ outputHash: hash, linkedRevisions }) : hash;
  if (context || !parseBranchModelId(modelId)) return pinnedOutputHash(bound, context);
  return hashApprovalPreview({ outputHash: bound, modelId });
}

/** Applying it writes model values, by its own steps or by an analysis it runs. */
function savesValues(output: Checked["output"]): boolean {
  return output.kind === "edits" && (output.steps > 0 || output.analyses?.some(a => a.writeback === true) === true);
}

// Without an edit batch these use separate approval and save paths. Neither can stand in for the other.
function mixesStandaloneWrites(output: Checked["output"]): boolean {
  return output.kind === "edits" && output.steps === 0 && !!output.coordinationActions?.length && savesValues(output);
}

const SEPARATE_WRITES = "Run the coordination update and the analysis that saves results in separate scripts. Preview each before applying it.";

/** What the coordination board says about these changes, for a preview that writes model values. */
function previewBoard(run: RunOnModel, after: ModelState, changedIds: readonly string[]): { readonly coordination?: Record<string, unknown> } {
  if (run.coordinationUnread) return { coordination: { unchecked: true } };
  const line = { id: run.branchRef?.branchId ?? run.branch ?? MAIN_LINE_ID, name: run.branchRef?.name ?? "Main" };
  const coordination = previewCoordinationForEdits(run.coordinationState ?? null, line, run.head, after, changedIds);
  return coordination ? { coordination } : {};
}

/** Null while the watched values are still the ones this run read. An approval can outlive them. */
async function changedSinceRun(helpers: ScriptToolHost, extra: unknown, args: ModelArgs, run: RunOnModel) {
  if (!run.coordinationState) return null;
  const line = run.branch ?? MAIN_LINE_ID;
  const expected = branchDependencies(run.coordinationState, line);
  const current = await helpers.withModel(extra, withoutElements(onLine(args, run.head.modelId)),
    session => readCoordinationForSession(session).catch(() => null));
  if (current && !expected.some(d => d.unchecked) && canonicalJson(branchDependencies(current, line)) === canonicalJson(expected)) return null;
  return {
    status: "stale_preview" as const, nothing_changed: true,
    message: "A watched assumption changed or could not be checked. Review the dependencies and preview again.",
    next: RERUN_PREVIEW,
  };
}

// Bind the same evidence that the agent reviewed, including differences found without a notice.
function editEvidence(got: Checked, run: RunOnModel): string {
  if (!savesValues(got.output)) return got.hash;
  const dependencies = branchDependencies(run.coordinationState, run.branch ?? MAIN_LINE_ID);
  return dependencies.length ? hashApprovalPreview({ outputHash: got.hash, dependencies }) : got.hash;
}

type ScriptArg = z.infer<typeof scriptForms>;

interface ResolvedScript {
  readonly source: string;
  readonly reads: ScriptReads;
  /** Seeds ids and randomness: the library item's content hash, or the inline source's. */
  readonly seed: string;
  readonly saved: ScriptItem | null;
  /** The record the script is kept under, on a host that keeps scripts (never a saved library script). */
  readonly kept: KeptScript | null;
  /** "kept": named by id as it was sent, so a landing runs with what its preview ran with. "changed": an id with replacements or new reads. */
  readonly from: "inline" | "saved" | "kept" | "changed";
}

type Resolved = { readonly ok: true; readonly script: ResolvedScript } | { readonly ok: false; readonly message: string; readonly scriptId?: string; readonly excerpt?: string; readonly next?: string };

const FIX_WITH = "To fix it send script: { id: <script_id>, replace: [{ old, new }] } with only the text that changes, not the whole script.";
const NO_KEPT_SCRIPTS = "This server keeps no scripts between calls, so it has no script ids: send the whole script as { source, reads }.";

function inspectHint(scriptId: string): string {
  return `Inspect the kept script with bim_script_reference({ script_id: "${scriptId}", lines: { start, end } }) or bim_script_reference({ script_id: "${scriptId}", grep: "<pattern>" }), then patch with script: { id: "${scriptId}", replace: [{ old, new }] }.`;
}

/** Linked revisions as a refusal names them: whole, so the next preview can pin exactly these. */
function revisionWords(revisions: readonly string[]): string {
  return `${revisions.length === 1 ? "revision" : "revisions"} ${revisions.join(", ")}`;
}

function clip(text: string, max = MAX_MESSAGE_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}… (${text.length - max} more characters cut)`;
}

/** The first `max` of a list, and how many were left out. */
function capped<T>(items: readonly T[], max: number): { readonly shown: readonly T[]; readonly more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** Report source and output diagnostics together. One long list must not silently hide later warnings. */
function warningFields(warnings: readonly { readonly line: number }[]) {
  if (!warnings.length) return {};
  const listed = capped([...warnings].sort((a, b) => a.line - b.line), MAX_FINDINGS);
  return { warnings: listed.shown, ...(listed.more ? { more_warnings: listed.more } : {}) };
}

/**
 * The `next` of a check that found problems (the kit's `next` convention): the
 * first finding's fixed step, else the fallback (a kernel refusal's or the
 * kept script's lines). Nothing when no single step fixes it.
 */
function issueNext(body: Record<string, unknown>, fallback?: string): { next?: string } {
  const findings = Array.isArray(body.findings) ? (body.findings as { next?: unknown }[]) : [];
  const first = findings.find((f) => typeof f.next === "string")?.next;
  const next = typeof first === "string" ? first : fallback;
  return next ? { next } : {};
}

/** `next` from the first step that is known (the kit's `next` convention), or nothing. */
function nextField(...steps: readonly (string | undefined)[]): { next?: string } {
  const next = steps.find((step): step is string => typeof step === "string" && step.length > 0);
  return next ? { next } : {};
}

/** `script_id` on an answer about a kept script; `fix_with` when the script needs changing. */
function idPart(id: string | undefined, needsFix: boolean): { script_id?: string; fix_with?: string } {
  return id ? { script_id: id, ...(needsFix ? { fix_with: FIX_WITH } : {}) } : {};
}

function nowMs(helpers: ScriptToolHost): number {
  return (helpers.now?.() ?? new Date()).getTime();
}

type ReadsIssue = { readonly path: PropertyKey[]; readonly message: string };

/** One reads problem by entry: `reads.partTypes[1] "bad id" isn't a part type id …`, with the value when it is a plain one. */
function readsIssueWords(value: unknown, issue: ReadsIssue): string {
  const where = `reads${issue.path.map((k) => (typeof k === "number" ? `[${k}]` : `.${String(k)}`)).join("")}`;
  let at: unknown = issue.path.length > 0 ? value : undefined;
  for (const k of issue.path) at = at !== null && typeof at === "object" ? (at as Record<PropertyKey, unknown>)[k] : undefined;
  const shown = typeof at === "string" ? ` ${JSON.stringify(at.length > 60 ? `${at.slice(0, 60)}…` : at)}` : typeof at === "number" || typeof at === "boolean" ? ` ${String(at)}` : "";
  return `${where}${shown}${/^[a-z]/.test(issue.message) ? " " : ": "}${issue.message}`;
}

function readsProblemWords(value: unknown, issues: readonly ReadsIssue[]): string {
  return `reads isn't a script's reads: ${issues.map((i) => readsIssueWords(value, i)).join("; ")}.`;
}

type DeclaredReads = { readonly reads: ScriptReads; readonly problem: null } | { readonly reads: null; readonly problem: string };

function describeInputType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Runtime guard for `args.script` across `bim_check_output`, `bim_run_script`,
 * `bim_apply_output`, and `bim_save_part_type`. Refuses non-string fields
 * (`script.source`, `script.id`, `script.replace[i].old`, `script.replace[i].new`,
 * `script.key`, `script.version`) with a clear field-named message before any
 * string method (such as `.replace(...)`) can throw `TypeError`.
 */
export function validateScriptArg(raw: unknown): { readonly ok: true; readonly script: ScriptArg } | { readonly ok: false; readonly message: string } {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      message: `script must be an object ({ source, reads? }, { id, replace? }, or { key, version }); got ${describeInputType(raw)}.`,
    };
  }
  if ("source" in raw && raw.source !== undefined) {
    if (typeof raw.source !== "string" || raw.source.length === 0) {
      return {
        ok: false,
        message: `script.source must be a non-empty string (got ${describeInputType(raw.source)}).`,
      };
    }
    if (raw.reads !== undefined && !isPlainRecord(raw.reads)) {
      return {
        ok: false,
        message: `script.reads must be an object when provided (got ${describeInputType(raw.reads)}).`,
      };
    }
    return { ok: true, script: raw as ScriptArg };
  }
  if (("key" in raw && raw.key !== undefined) || ("version" in raw && raw.version !== undefined)) {
    if (typeof raw.key !== "string" || raw.key.length === 0) {
      return {
        ok: false,
        message: `script.key must be a non-empty string (got ${describeInputType(raw.key)}).`,
      };
    }
    if (typeof raw.version !== "string" || raw.version.length === 0) {
      return {
        ok: false,
        message: `script.version must be a non-empty string (got ${describeInputType(raw.version)}).`,
      };
    }
    return { ok: true, script: raw as ScriptArg };
  }
  if ("id" in raw && raw.id !== undefined) {
    if (typeof raw.id !== "string" || raw.id.length === 0) {
      return {
        ok: false,
        message: `script.id must be a non-empty string (got ${describeInputType(raw.id)}).`,
      };
    }
    if (raw.replace !== undefined) {
      if (!Array.isArray(raw.replace) || raw.replace.length === 0) {
        return {
          ok: false,
          message: `script.replace must be a non-empty array of { old, new } string replacements (got ${describeInputType(raw.replace)}).`,
        };
      }
      for (let i = 0; i < raw.replace.length; i++) {
        const entry: unknown = raw.replace[i];
        if (!isPlainRecord(entry)) {
          return {
            ok: false,
            message: `script.replace[${i}] must be an object with string "old" and "new" fields (got ${describeInputType(entry)}).`,
          };
        }
        if (typeof entry.old !== "string" || entry.old.length === 0) {
          return {
            ok: false,
            message: `script.replace[${i}].old must be a non-empty string (got ${describeInputType(entry.old)}).`,
          };
        }
        if (typeof entry.new !== "string") {
          return {
            ok: false,
            message: `script.replace[${i}].new must be a string (got ${describeInputType(entry.new)}).`,
          };
        }
        if (entry.all !== undefined && typeof entry.all !== "boolean") {
          return {
            ok: false,
            message: `script.replace[${i}].all must be a boolean when provided (got ${describeInputType(entry.all)}).`,
          };
        }
      }
    }
    if (raw.reads !== undefined && !isPlainRecord(raw.reads)) {
      return {
        ok: false,
        message: `script.reads must be an object when provided (got ${describeInputType(raw.reads)}).`,
      };
    }
    return { ok: true, script: raw as ScriptArg };
  }
  return {
    ok: false,
    message: `script must specify a non-empty string "source", a kept script "id", or a saved "key" and "version".`,
  };
}

/** The reads a script's text declares as plain values: valid, or what is wrong with them; null when they aren't plain values. */
function readDeclaredReads(source: string): DeclaredReads | null {
  if (typeof source !== "string") return null;
  // A saved variant pin is four objects deep. Scan a bounded literal in one
  // pass, then parse as data only. A brace in a quoted id cannot close a read.
  const opening = /\breads\s*:\s*\{/.exec(source);
  if (!opening) return null;
  const start = opening.index + opening[0].length - 1;
  let end = start + 1;
  let depth = 1;
  let quote = "";
  for (; depth && end < source.length; end++) {
    const c = source[end];
    if (quote) {
      if (c === "\\") end++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "{") {
      depth++;
      if (depth > 4) return null;
    } else if (c === "}") depth--;
  }
  if (depth !== 0) return null;
  const literal = source.slice(start, end);
  const asJson = literal
    .replace(/'/g, '"')
    .replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":')
    .replace(/,\s*([}\]])/g, "$1");
  let value: unknown;
  try {
    value = JSON.parse(asJson);
  } catch {
    // Not plain values (a variable, a spread): the caller asks for reads instead.
    return null;
  }
  const parsed = scriptReadsSchema.safeParse(value);
  if (parsed.success) return { reads: parsed.data, problem: null };
  return { reads: null, problem: `The reads this script declares aren't valid: ${parsed.error.issues.map((i) => readsIssueWords(value, i)).join("; ")}. Fix it in the script's reads.` };
}

/**
 * The reads a script declares, read from its source when they are written as
 * plain values (`reads: { levels: true, kinds: ["wall"] }`); null when they
 * aren't, or aren't valid (`declaredReadsProblem` says why). The run still
 * checks them against what the script really declares.
 */
export function declaredReadsOf(source: string): ScriptReads | null {
  return readDeclaredReads(source)?.reads ?? null;
}

/** What is wrong with the plain-value reads a script declares, entry by entry; null when they are valid or aren't plain values. */
export function declaredReadsProblem(source: string): string | null {
  return readDeclaredReads(source)?.problem ?? null;
}

type ScriptText =
  | { readonly ok: true; readonly source: string; readonly reads: ScriptReads | null; readonly readsProblem: string | null; readonly base: KeptScript | null; readonly changed: boolean }
  | { readonly ok: false; readonly message: string; readonly scriptId?: string; readonly excerpt?: string };

/** The text and reads of a script sent inline or named by id (with its replacements made). */
async function scriptText(store: ScriptPreviewStore | null, ownerId: string, arg: Exclude<ScriptArg, { key: string }>, now: number): Promise<ScriptText> {
  const checked = validateScriptArg(arg);
  if (!checked.ok) return { ok: false, message: checked.message };
  if ("key" in checked.script) {
    return { ok: false, message: `script must specify inline "source" or a kept script "id", not a saved "key".` };
  }
  const safeArg = checked.script;
  if ("source" in safeArg) {
    if (safeArg.reads === undefined) {
      const declared = readDeclaredReads(safeArg.source);
      if (declared) return { ok: true, source: safeArg.source, reads: declared.reads, readsProblem: declared.problem, base: null, changed: false };
      return { ok: true, source: safeArg.source, reads: null, readsProblem: "Give reads beside source: this script's reads couldn't be read from its text (they are plain values when they can be: reads: { levels: true }).", base: null, changed: false };
    }
    const reads = scriptReadsSchema.safeParse(safeArg.reads);
    return { ok: true, source: safeArg.source, reads: reads.success ? reads.data : null, readsProblem: reads.success ? null : readsProblemWords(safeArg.reads, reads.error.issues), base: null, changed: false };
  }
  if (!store) return { ok: false, message: NO_KEPT_SCRIPTS };
  const base = await readKeptScript(store, ownerId, safeArg.id, now);
  if (!base) return { ok: false, message: SCRIPT_EXPIRED_WORDS };
  if (!safeArg.replace && safeArg.reads === undefined) return { ok: true, source: base.source, reads: base.reads, readsProblem: null, base, changed: false };
  const replaced = safeArg.replace ? applyReplacements(base.source, safeArg.replace) : { ok: true as const, source: base.source };
  if (!replaced.ok) {
    const excerpt = replaced.failedOld
      ? buildReplaceFailedExcerpt(replaced.sourceAfterPrior ?? base.source, replaced.failedOld, replaced.matchedLines)
      : undefined;
    return { ok: false, message: replaced.message, scriptId: base.id, ...(excerpt ? { excerpt } : {}) };
  }
  if (safeArg.reads !== undefined) {
    const reads = scriptReadsSchema.safeParse(safeArg.reads);
    return { ok: true, source: replaced.source, reads: reads.success ? reads.data : null, readsProblem: reads.success ? null : readsProblemWords(safeArg.reads, reads.error.issues), base, changed: true };
  }
  // A replacement that changes the reads the script declares changes the reads it runs with, when the kept reads were the declared ones.
  const before = declaredReadsOf(base.source);
  const follows = before !== null && canonicalJson(before) === canonicalJson(base.reads);
  return { ok: true, source: replaced.source, reads: (follows ? declaredReadsOf(replaced.source) : null) ?? base.reads, readsProblem: null, base, changed: true };
}

/** Keeps a script on a host that keeps them; a store that fails is logged and the answer goes on without an id. */
async function keepQuietly(...input: Parameters<typeof keepScriptNow>): ReturnType<typeof keepScriptNow> {
  return stage("read or keep the script", () => keepScriptNow(...input));
}

async function keepScriptNow(store: ScriptPreviewStore | null, ownerId: string, source: string, reads: ScriptReads, now: number): Promise<KeptScript | null> {
  if (!store) return null;
  try {
    return await keepScript(store, ownerId, source, reads, now);
  } catch (err) {
    console.error("[mcp:bim-scripts] the script couldn't be kept; the answer carries no script id", err);
    return null;
  }
}

/** Runs that stopped on a cap, per thread: the same script, values and model revision is answered, not run again. */
const STOPPED = new Map<string, Map<string, Extract<ScriptRunResult, { ok: false }>>>();

function stoppedKey(seed: string, values: unknown, revision: number): string {
  return `${seed}\u0000${canonicalJson(values ?? {})}\u0000${revision}`;
}

function inlineSeed(source: string, reads: ScriptReads): string {
  return `${SEED_PREFIX}${createHash("sha256").update(canonicalJson({ source, reads })).digest("hex")}`;
}

function authoredBy(item: ScriptItem, callerId: string): boolean {
  return item.authors.some((a) => a.subject === callerId || a.onBehalfOf?.subject === callerId);
}

async function resolveScript(...input: Parameters<typeof findScriptNow>): ReturnType<typeof findScriptNow> {
  return stage("read or keep the script", () => findScriptNow(...input));
}

async function findScriptNow(helpers: ScriptToolHost, extra: unknown, lib: ScriptLibrary, arg: ScriptArg): Promise<Resolved> {
  const checked = validateScriptArg(arg);
  if (!checked.ok) return { ok: false, message: checked.message };
  const safeArg = checked.script;
  if ("key" in safeArg) {
    const item = (await lib.scripts()).map((s) => s.body).find((s) => s.key === safeArg.key && s.version === safeArg.version);
    if (!item) return { ok: false, message: `No script ${safeArg.key} ${safeArg.version} in a library you can read. bim_script_reference({ library: "list" }) lists them.`, next: NEXT_STEP.listLibrary };
    const seed = item.contentHash ?? contentHashOf(makeItem("script", item));
    const allowed = await scriptRunAllowed(lib.approvals, { key: item.key, version: item.version, hash: seed, authoredByCaller: authoredBy(item, lib.callerId) });
    if (!allowed.ok) return { ok: false, message: allowed.message };
    return { ok: true, script: { source: item.source, reads: item.manifest.reads, seed, saved: item, kept: null, from: "saved" } };
  }
  const store = helpers.previews?.(extra) ?? null;
  const now = nowMs(helpers);
  const text = await scriptText(store, lib.callerId, safeArg, now);
  if (!text.ok) return text;
  if (!text.reads) return { ok: false, message: text.readsProblem ?? "Give the script's reads." };
  // Kept before it is checked, so a script that can't run yet is fixed by id, not sent again.
  const kept = !text.changed && text.base ? text.base : await keepQuietly(store, lib.callerId, text.source, text.reads, now);
  const issues = checkScriptSource(text.source);
  if (issues.length > 0) {
    const message = `The script can't run: it ${issues.join(" It ")}`;
    const errLine = extractErrorLineNumber(message);
    const excerpt = errLine !== null ? buildLineExcerpt(text.source, errLine) : null;
    return { ok: false, message, ...(kept ? { scriptId: kept.id } : {}), ...(excerpt ? { excerpt } : {}), ...(kept && excerpt && errLine !== null ? { next: scriptLinesNext(kept.id, errLine) } : {}) };
  }
  return { ok: true, script: { source: text.source, reads: text.reads, seed: inlineSeed(text.source, text.reads), saved: null, kept, from: "source" in safeArg ? "inline" : text.changed ? "changed" : "kept" } };
}

/** What a failed resolve answers: the words, and the script's id when it was kept (so the fix is a replacement). */
function unresolved(resolved: Extract<Resolved, { ok: false }>): ToolResult {
  return json({
    status: "refused",
    message: resolved.message,
    ...(resolved.excerpt ? { excerpt: resolved.excerpt } : {}),
    ...idPart(resolved.scriptId, true),
    ...(resolved.excerpt && resolved.scriptId ? { fix_hint: inspectHint(resolved.scriptId) } : {}),
    ...(resolved.next ? { next: resolved.next } : {}),
    nothing_changed: true,
  });
}

type RunValues = Record<string, string | number | boolean>;

/**
 * What a landing runs with. A script named by id runs with exactly what its
 * preview ran with (the preview noted on the kept script for this project,
 * model and output); a call that names other values, another selection or
 * another area is refused, so nothing can change between the preview the
 * person saw and the run that lands. Other script forms run with the call's
 * own arguments, as they always have.
 */
function landingRun(script: ResolvedScript, call: { project_id: string; model_id?: string | undefined; branch?: string | undefined; level?: string | undefined; zone?: string | undefined; values?: RunValues | undefined; selection?: string[] | undefined; selection_context?: AssistantSelectionContext | undefined; output_hash: string; action_receipt_id?: string }, checks: { readonly area: boolean } = { area: true }): { readonly ok: true; readonly values: RunValues; readonly selection: string[] | undefined } | { readonly ok: false; readonly message: string } {
  if (script.from === "changed") return { ok: false, message: "This script was changed after its preview. Preview it with bim_run_script first, then land that preview's apply_with.args." };
  if (script.from !== "kept" || !script.kept) return { ok: true, values: valuesOf(call.values), selection: call.selection };
  const preview = previewOf(script.kept, { projectId: call.project_id, modelId: call.model_id ?? null, outputHash: call.output_hash, actionReceipt: call.action_receipt_id });
  if (!preview) return { ok: false, message: "No preview of this script on this model made that output: it was previewed on another model, changed since, or the preview has expired. Run bim_run_script again and use its apply_with.args unchanged." };
  const differs = (given: unknown, previewed: unknown) => given !== undefined && canonicalJson(given) !== canonicalJson(previewed);
  if (preview.branch !== undefined && (call.branch ?? null) !== preview.branch) return { ok: false, message: "The branch in this call isn't the one the preview ran on. Use apply_with.args unchanged." };
  if (checks.area && ((call.level ?? null) !== preview.level || (call.zone ?? null) !== preview.zone)) return { ok: false, message: "The level or zone in this call isn't the one the preview ran on. Use apply_with.args unchanged." };
  if (differs(call.values, preview.values)) return { ok: false, message: "The values in this call aren't the ones the preview ran with. Leave values out (the preview's are used), or preview again with the new values." };
  if (differs(call.selection, preview.selection ?? [])) return { ok: false, message: "The selection in this call isn't the one the preview ran with. Leave selection out (the preview's is used), or preview again." };
  if (canonicalJson(call.selection_context ?? null) !== canonicalJson(preview.selectionContext ?? null)) return { ok: false, message: "The attached selection in this call isn't the preview's. Use apply_with.args unchanged." };
  return { ok: true, values: { ...preview.values }, selection: preview.selection ? [...preview.selection] : undefined };
}

/** The one command an approval of this output saves. None for an output that saves something else, or in several steps. */
function landingCommand(output: ScriptOutput): Command | undefined {
  const [batch, more] = output.kind === "edits" ? output.batches : [];
  return batch && !more ? landingOf(batch, {}).command : undefined;
}

const NO_EDITOR_QUEUE_WORDS = "This host is not connected to an editor review queue. Use bim_apply_output with apply_with.args to request approval in your MCP client.";

function editorProposalId(modelId: string, baseRevision: number, boundHash: string): string {
  const digest = createHash("sha384")
    .update(canonicalJson({ modelId, baseRevision, outputHash: boundHash }))
    .digest("hex")
    .slice(0, 16);
  return `mcp-${digest}`;
}

function editorProposalSummary(
  label: string,
  steps: number,
  counts: { readonly creates: number; readonly edits: number; readonly deletes: number },
  publicNote?: string,
): string {
  const parts = [
    counts.creates > 0 ? `${counts.creates} created` : null,
    counts.edits > 0 ? `${counts.edits} modified` : null,
    counts.deletes > 0 ? `${counts.deletes} removed` : null,
  ].filter((p): p is string => p !== null);
  const diffLine = `${parts.length > 0 ? parts.join(", ") : "0 changes"} (${steps} step${steps === 1 ? "" : "s"}).`;
  const note = publicNote?.trim();
  return (note ? `${note} — ${diffLine}` : `${label}: ${diffLine}`).slice(0, 1000);
}

type EditorQueueResponse =
  | {
      readonly status: "queued";
      readonly proposal_id: string;
      readonly review_version: string;
      readonly model_id: string;
      readonly base_revision: number;
      readonly deduplicated: boolean;
      readonly review_url?: string;
    }
  | {
      readonly status: "skipped" | "unsupported" | "unavailable" | "refused" | "conflict" | "failed";
      readonly reason: string;
    };

function formatEditorQueueResult(result: EditorProposalQueueResult): EditorQueueResponse {
  if (result.status !== "queued") return { status: result.status, reason: result.reason };
  return {
    status: "queued",
    proposal_id: result.proposalId,
    review_version: result.reviewVersion,
    model_id: result.modelId,
    base_revision: result.baseRevision,
    deduplicated: result.deduplicated,
    ...(result.reviewUrl ? { review_url: result.reviewUrl } : {}),
  };
}

async function queuePreviewInEditor(
  helpers: Pick<ScriptToolHost, "queueEditorProposal">,
  extra: unknown,
  input: EditorProposalQueueInput,
): Promise<EditorQueueResponse> {
  if (!helpers.queueEditorProposal) {
    return { status: "unavailable", reason: NO_EDITOR_QUEUE_WORDS };
  }
  try {
    return formatEditorQueueResult(await helpers.queueEditorProposal(extra, input));
  } catch (err) {
    return {
      status: "failed",
      reason: `Could not queue preview in the editor: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Tell the meeting that what somebody asked for is ready. The preview is good either way, so a problem here is only reported. */
async function tellMeeting(helpers: Pick<ScriptToolHost, "withModel">, extra: unknown, model: Parameters<ScriptToolHost["withModel"]>[1], id: string, label: string, result: string, command: Command | undefined): Promise<{ readonly open: boolean; readonly words: string }> {
  try {
    const open = await helpers.withModel(extra, withoutElements(model), (session) => session.reportAsk(id, { state: "ready", change: label, result, ...(command ? { command } : {}) })) === true;
    return { open, words: open ? "The meeting was told it is ready. They still approve it the usual way." : "They no longer want this: they took it back or asked for something else. Listen again before going on." };
  } catch (err) {
    console.error("[mcp:bim-scripts] the meeting couldn't be told a request is ready", err);
    return { open: false, words: "The meeting couldn't be told. The preview is fine: show it to them yourself." };
  }
}

/** The app waits for the person to approve this result. If they asked for it in a meeting, show them there. It decides nothing. */
function showApprovalInMeeting(helpers: Pick<ScriptToolHost, "withModel">, extra: unknown, model: Parameters<ScriptToolHost["withModel"]>[1], result: string): (at: string) => void {
  return (at) => {
    void helpers.withModel(extra, withoutElements(model), (session) => session.reportApproval({ result, at }))
      .catch((err: unknown) => console.error("[mcp:bim-scripts] the meeting couldn't be shown where a change is approved", err));
  };
}

/** They said no to this result. If they asked for it in a meeting, it stops standing in the building there now, not when the assistant next listens. */
async function tellMeetingNo(helpers: Pick<ScriptToolHost, "withModel">, extra: unknown, model: ModelArgs, result: string): Promise<void> {
  try {
    await helpers.withModel(extra, withoutElements(model), (session) => session.reportAsk(null, { state: "stopped", result }));
  } catch (err) {
    console.error("[mcp:bim-scripts] the meeting couldn't be told that a change was declined", err);
  }
}

/** Notes a successful preview on its kept script; false (logged) when the host's store failed, and the answer then carries the whole script. */
async function notePreviewQuietly(...input: Parameters<typeof notePreviewNow>): ReturnType<typeof notePreviewNow> {
  return stage("read or keep the script", () => notePreviewNow(...input));
}

async function notePreviewNow(store: ScriptPreviewStore | null, script: KeptScript | null, preview: KeptPreview): Promise<boolean> {
  if (!store || !script) return false;
  try {
    await notePreview(store, script, preview);
    return true;
  } catch (err) {
    console.error("[mcp:bim-scripts] the preview couldn't be kept; apply_with.args carries the whole script", err);
    return false;
  }
}

/** The script as apply_with.args carries it when it isn't kept by id: a saved script by key, an inline one whole. */
function scriptEcho(script: ResolvedScript): { key: string; version: string } | { source: string; reads: ScriptReads } {
  return script.saved ? { key: script.saved.key, version: script.saved.version } : { source: script.source, reads: script.reads };
}

/**
 * A showcase has one host action and zero model edits. Keep the existing
 * connector form (source or library key and a positive step count). Require
 * the caller's stored preview even for inline source. A client-provided hash
 * alone cannot prove that the caller previewed this release on this Main.
 */
async function showcaseResult(
  helpers: ScriptToolHost, extra: unknown, callerId: string, script: ResolvedScript,
  args: { project_id: string; model_id?: string; level?: string; zone?: string; selection_context?: unknown },
  values: RunValues, selection: string[] | undefined, run: RunOnModel, request: ShowcaseRequest, hash: string,
  apply?: ApplyArgs,
): Promise<ToolResult> {
  const { modelId, revision } = run.head;
  const { action } = request;
  const callId = markShowcase(action);
  const meta = { kind: "showcase", action, model_id: modelId, revision, ...(apply && callId ? { apply_id: callId } : {}) };
  const refuse = (message: string) => json({ ...meta, status: "refused", message, nothing_changed: true });
  if (!helpers.showcase) {
    const message = "This server does not host showcase releases. Connect to the model owner's hosted server.";
    if (action === "status" && !apply) return json({
      ...meta, status: "reported", nothing_changed: true, showcase: { action, available: false },
      report: [{ label: "Showcase releases", value: message }],
    });
    return refuse(message);
  }
  if (!args.model_id || modelId !== args.model_id || run.branch || parseBranchModelId(modelId) || args.selection_context) {
    return refuse("Give the model ID and run the showcase request on Main without an attached selection.");
  }
  const label = `Showcase: ${action}`;
  const changes = { creates: 0, edits: 0, deletes: 0 };
  const area = { ...(args.level ? { level: args.level } : {}), ...(args.zone ? { zone: args.zone } : {}) };
  const inputs = { ...area, values, ...(selection ? { selection } : {}) };
  const outputHash = hashApprovalPreview({ modelId, revision, seed: script.seed, inputs, hash });
  const store = helpers.previews?.(extra) ?? null;
  const now = nowMs(helpers);
  if (apply) {
    if (action === "status") return refuse("Status is read-only. Run it with bim_run_script.");
    if (apply.base_revision !== revision || apply.output_hash !== outputHash) {
      return json({ ...meta, status: "stale_preview", message: "Main or this showcase request changed. Preview again.", nothing_changed: true });
    }
    if (apply.approval !== "ask_every_time" || differingFields(apply, label, 1, changes).length) {
      return refuse("A showcase requires the exact approval request. Send apply_with.args unchanged.");
    }
    const record = script.kept ?? (store && await readKeptScript(store, callerId, keptScriptId(callerId, script.source, script.reads), now));
    if (!record || !previewOf(record, { projectId: args.project_id, modelId, outputHash })) {
      return refuse("No matching showcase preview remains. Preview this release again.");
    }
  }
  let showcase: Record<string, unknown>;
  try {
    const hooks = apply && applyApprovalHooks();
    const io = {
      ...approvalIoFromRequest(extra),
      ...(hooks && { answeredPending: hooks.answeredPending, waiting: (where: Parameters<typeof hooks.waiting>[0]) => {
        setApplyPhase("approval");
        hooks.waiting(where);
      } }),
    };
    showcase = await helpers.showcase(extra, modelId, revision, request, !!apply, io);
  } catch (err) {
    const message = err instanceof Error ? clip(err.message) : "This showcase is unavailable.";
    // The host may have committed before losing the reply.
    return apply ? json({ ...meta, status: "refused", message, next: "Check release status before retrying." }) : refuse(message);
  }
  if (apply) return json({
    ...meta, status: "saved", showcase,
    ...(action === "withdraw" ? { next: "Check status for the new private release ID. The previous public link is retired." } : {}),
  });
  if (action === "status") return json({ ...meta, status: "reported", showcase, nothing_changed: true });
  const record = script.kept ?? await keepQuietly(store, callerId, script.source, script.reads, now);
  if (!await notePreviewQuietly(store, record, {
    projectId: args.project_id, modelId, line: modelId, level: args.level ?? null, zone: args.zone ?? null,
    values, selection: selection ?? null, outputHash, at: now,
  })) return refuse("This server could not keep the showcase preview. No release was changed.");
  return json({
    ...meta, status: "previewed", showcase, nothing_changed: true,
    apply_with: { tool: SCRIPT_APPLY_TOOL, args: {
      project_id: args.project_id, model_id: modelId, base_revision: revision, script: scriptEcho(script),
      ...inputs, output_hash: outputHash, label, steps: 1, changes, approval: "ask_every_time",
    } },
    next: showcase.standingApproval === true
      ? "This connection has standing approval. Send apply_with.args unchanged to apply without asking again. The host rechecks permission."
      : "Show the owner the release and destinations. Send apply_with.args unchanged to request approval.",
  });
}

/**
 * The features a script's slice carries: what the model server advertises out
 * of the protocol's features and the kernel's gated record shapes (ceilings,
 * quantities, …). The server advertises both (`serverProtocol`), so a slice
 * built from the protocol list alone refuses shapes the server stores.
 */
export function sliceFeatures(policy: (feature: string) => boolean): string[] {
  return [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])].filter((f) => policy(f));
}

const EMPTY_SLICE: ModelSlice = { format: SLICE_FORMAT, version: 1, modelId: "none", revision: 0, reads: {}, selection: [], elements: {}, connections: [], settings: DEFAULT_SETTINGS, features: [], complete: true };

interface ScriptInput {
  readonly slice: ModelSlice;
  readonly head: ModelState;
  readonly readSurfaces?: ReadBoundSurfaces;
  readonly branch?: string;
  readonly branchRef?: BranchRef | null;
  /** Where the branch's revision numbers start (`branchStartOf`): a rebase reuses the numbers. */
  readonly branchStart?: string | null;
  readonly branches?: readonly BranchRef[];
  readonly branchesAvailable?: boolean;
  /** The model server previews and lands merges (`branches:merge`): a merge proposal has somewhere to go. */
  readonly mergeAvailable?: boolean;
  readonly mergeIntoAvailable?: boolean;
  readonly reverseMergeAvailable?: boolean;
  readonly branchReopenAvailable?: boolean;
  /** #2793: model-level cross-branch coordination snapshot read for this run (advisory, read-only). */
  readonly coordinationState?: SliceCoordination | null;
  /** The host has a coordination board, but this run couldn't read it. Nothing may save on that. */
  readonly coordinationUnread?: true;
  /** The host's recheck of access and the linked registration this run read (a working copy reading its first copy's links). */
  readonly verifyLinks?: () => Promise<boolean>;
  /** True when the host admitted Main IFC reads on this branch strictly for report-only clash/point scripts without branch writes. */
  readonly linkedReportOnly?: true;
  /** The revisions that guarded read saw, in the host's order. The preview is bound to them and the apply checks them again. */
  readonly linkedRevisions?: readonly string[];
  /** Uncapped host-provided linked sources when already fetched for this run. */
  readonly hostLinkedSources?: readonly LinkedSurfaceSource[];
  /** Diagnostic note when linked surfaces were requested (`reads.linked` / linked queries) but unavailable or failed to load. */
  readonly linkedNote?: string;
  /** Element IDs modified on the model server between `baseRevision` and `head.revision` when `head.revision > baseRevision`. */
  readonly interveningChangedIds?: readonly string[];
  /** Reads Main at this branch's start for a discard's ids, on the script's own branch (#1335). */
  readonly readBranchBase?: (ids: readonly string[]) => Promise<{ readonly ok: true; readonly base: BranchBase } | { readonly ok: false; readonly reason: string }>;
}

interface RunOnModel extends ScriptInput {
  readonly result: ScriptRunResult;
  /** A discard's base, read after the run for exactly the ids its output names; or why it couldn't be. */
  readonly branchBase?: { readonly ok: true; readonly base: BranchBase } | { readonly ok: false; readonly reason: string };
}

/** `skip`: answers instead of running (a run already stopped on a cap with this script, values and revision). */
type Skip = (slice: ModelSlice) => ScriptRunResult | null;

interface SurfaceReadScope {
  readonly includeSlabSubjects?: boolean;
  readonly touchedIds?: readonly string[];
  /** A checks script can request the readers of a slab or a specific level. */
  readonly selectedIds?: readonly string[];
  /** The storey a clash report names, and the ids that report is limited to. */
  readonly reportLevel?: string;
  readonly reportIds?: ReadonlySet<string>;
}
type ReadBoundSurfaces = (model: ModelState, subjects: Iterable<BimElement>, options: SurfaceReadScope) =>
  Promise<{ model: ModelState; snapshot?: ModelState; before?: ModelState }>;

/**
 * A beam in the edit area can be named by a contact on the storey below.
 * Only a report explicitly requesting another storey may look up those contacts.
 * The runner's input slice and the saved-revision cache stay scoped as before.
 */
function reportLevelContacts(
  args: ModelArgs, base: ModelState, model: ModelState, rules: ReturnType<typeof junctionInputRules>, options: SurfaceReadScope,
) {
  if (!args.level || !options.reportLevel || options.reportLevel === args.level || !rules.length) return;
  const level = clashLevelName(model, options.reportLevel);
  if (!level || level === args.level) return;
  const area = interestOf(level, args.zone);
  const touched = options.reportIds;
  const changed = options.touchedIds ?? [];
  const kinds = touched && new Set<string | undefined>([...touched].map(id => (model.elements[id] ?? base.elements[id])?.kind));
  const relevant = rules.filter(({ reads }) => !kinds || !reads || reads.some(kind => kinds.has(kind)));
  if (!relevant.length) return;

  return (full: ModelState, dependencies: Record<string, BimElement>) => withModelStatePacks(model, () => {
    // Resolve indirect inputs (e.g. a new hosted cut) against the preview.
    const elements = draftElements(full.elements);
    const renamed = new Map<string, string>();
    for (const id of changed) {
      const edited = model.elements[id];
      const saved = full.elements[id];
      if (edited?.kind === "level" && saved?.kind === "level" && edited.name !== saved.name) {
        renamed.set(saved.name, edited.name);
      }
      if (edited) elements[id] = edited;
      else if (base.elements[id]) delete elements[id];
    }
    // The edit ran in the script's area. Apply the same level rename to
    // off-area records used by the report, without changing the saved snapshot.
    const forReport = (el: BimElement) => {
      const from = el.partition?.level;
      const to = from && renamed.get(from);
      return from && to ? renameLevelReferences(el, from, to) ?? el : el;
    };
    const after = { ...full, elements };
    const selected = touched && junctionInputFilter(after, touched, full);
    for (const rule of relevant) {
      for (const saved of recordsOfKinds(full.elements, rule.kinds)) {
        if (model.elements[saved.id] || base.elements[saved.id]) continue;
        const subject = forReport(saved);
        if (!inInterest(partitionOf(subject), area)) continue;
        const ids = rule.dependencyIds(after, subject);
        if (selected && !selected(subject, rule.dependencyIds, ids)) continue;
        dependencies[subject.id] = subject;
        for (const id of ids) {
          const input = elements[id];
          if (input && !model.elements[id] && !base.elements[id]) dependencies[id] = forReport(input);
        }
      }
    }
  });
}

/** A scoped session cannot tell whether an absent surface was deleted or is on another storey. */
function scopedSurfaceReader(helpers: ScriptToolHelpers, extra: unknown, args: ModelArgs, base: ModelState): ReadBoundSurfaces | undefined {
  // Match interestOf: a zone only limits the read within a named level.
  if (!args.level) return undefined;
  const cutKinds = withModelStatePacks(base, slabCutKinds);
  const junctions = withModelStatePacks(base, junctionInputRules);
  const junctionKinds = new Set<string>(junctions.flatMap(rule => rule.kinds));
  // An unbound stair can still have off-area inputs for another pack's junction rule.
  const otherJunctionKinds = new Set<string>(junctions.flatMap(rule => rule.requiresArrivalSlab ? [] : rule.kinds));
  // A junction of these kinds reads what `dependencyIds` names and nothing else. A stair arrival also looks up its readers.
  const arrivalKinds = new Set<string>(junctions.flatMap(rule => rule.requiresArrivalSlab ? rule.kinds : []));
  const namedInputKinds = new Set<string>([...otherJunctionKinds].filter(kind => !arrivalKinds.has(kind)));
  // A registered cut can be hosted on these kinds from outside the area.
  const cutHostKinds = withModelStatePacks(base, () => new Set<string>(activePackSet().items(HOST_VOID_POINT).flatMap(row => row.hostKinds)));
  // The slice and the host preview share one immutable snapshot. Cache the
  // resolved inputs per subject until the preview changes its references.
  let snapshot: ModelState | undefined;
  const read = new Map<string, readonly BimElement[] | null>();
  const resolvedJunctions = new Map<string, BimElement>();
  return async (model, subjects, options) => {
    const needed = new Set<string>();
    const candidates = new Set<string>();
    const collect = (element: BimElement) => {
      if (element.kind === "wall" && element.endAttachments) {
        for (const attachment of [element.endAttachments.start, element.endAttachments.end]) {
          if (!attachment) continue;
          const id = attachment.wallId;
          if (model.elements[id]?.kind === "wall" || (!model.elements[id] && !base.elements[id])) needed.add(id);
        }
      }
      // The slab can be the sole edited element when a bound wall keeps its saved body.
      if (options.includeSlabSubjects && cutKinds.length > 0 && element.kind === "slab" && base.elements[element.id]?.kind === "slab") {
        needed.add(element.id);
      }
      const bound = surfaceBoundPlacement(element);
      if (!bound) return;
      for (const [binding, slabRole] of [[bound.topSurface, "structure"], [bound.baseSurface, "floor"]] as const) {
        // Keep deletions made by a preview, even while the stored revision still contains the surface.
        if (binding?.elementId === undefined) continue;
        const id = binding.elementId;
        const target = model.elements[id];
        if (!target && !base.elements[id]) needed.add(id);
        // A slab within the area may still have a cut hosted outside it.
        if (cutKinds.length > 0 && target?.kind === "slab" && base.elements[id] && binding.to === slabRole) needed.add(id);
      }
    };
    // A landing slab and the stair arriving there can be in different areas. A
    // floor-only edit needs the reverse lookup even if the stair is off screen.
    const arrivalSubjects: BimElement[] = [];
    const touched = new Set(options.touchedIds);
    const levelIds = options.selectedIds ? new Set(options.selectedIds) : touched;
    const reverse = !!(options.touchedIds || options.selectedIds);
    for (const element of subjects) {
      collect(element);
      const stair = String(element.kind) === "architecture.stair";
      const stairValues = stair ? (element as { values?: Readonly<Record<string, unknown>> }).values : undefined;
      const arrivalId = stairValues?.["architecture.arrival_slab"];
      const entryId = stairValues?.["architecture.entry_slab"];
      const bound = (typeof arrivalId === "string" && arrivalId.length > 0) || (typeof entryId === "string" && entryId.length > 0);
      if (bound || otherJunctionKinds.has(element.kind)) needed.add(element.id);
      if (bound || (reverse && (
        element.kind === "slab" || element.kind === "element_type" || cutKinds.includes(element.kind) || (element.kind === "level" && levelIds.has(element.id))
      ))) arrivalSubjects.push(element);
    }
    // Keep the old dependency as a lookup key, never as the new geometry.
    for (const id of touched) {
      const old = base.elements[id];
      if (old && (cutKinds.includes(old.kind) || (!model.elements[id] && (old.kind === "slab" || old.kind === "level")))) arrivalSubjects.push(old);
    }
    // A wall, its level or an opening type can be edited without editing the saved junction.
    if (options.touchedIds && junctions.length) withModelStatePacks(model, () => {
      const selected = junctionInputFilter(model, touched, base);
      // An off-area opening can be the only link to an edited type. Likewise
      // an off-area wall can be the only link to its level.
      const sharedEdit = [...touched].some(id => {
        const kind = (model.elements[id] ?? base.elements[id])?.kind;
        return kind === "element_type" || kind === "level";
      });
      for (const rule of junctions) {
        for (const subject of recordsOfKinds(model.elements, rule.kinds)) {
          if (needed.has(subject.id) && !candidates.has(subject.id)) continue;
          if (selected(subject, rule.dependencyIds)) {
            needed.add(subject.id);
            candidates.delete(subject.id);
          } else if (sharedEdit) {
            needed.add(subject.id);
            candidates.add(subject.id);
          }
        }
      }
    });
    const readContacts = reportLevelContacts(args, base, model, junctions, options);
    if (!needed.size && !arrivalSubjects.length && !readContacts) return { model };
    const dependencies: Record<string, BimElement> = {};
    const add = (dep: BimElement) => {
      if (!model.elements[dep.id] && !base.elements[dep.id]) dependencies[dep.id] = dep;
    };
    // A level or slab can require a reverse lookup even without a visible stair.
    for (const subject of arrivalSubjects) needed.add(subject.id);
    // A chain of attachments may cross the area boundary in either direction.
    // Always use the preview's version of a wall that is already here.
    for (const id of needed) {
      const target = model.elements[id] ?? read.get(id)?.[0];
      // The script may have changed a contact since its input slice was read.
      if (resolvedJunctions.has(id) && resolvedJunctions.get(id) !== target) read.delete(id);
      if (target?.kind === "wall") collect(target);
    }
    const resolveInputs = (full: ModelState) => {
      if (readContacts) {
        readContacts(full, dependencies);
        // A newly loaded contact wall can itself name an off-storey roof, slab or wall.
        for (const element of Object.values(dependencies)) if (element.kind === "wall") collect(element);
      }
      if (arrivalSubjects.length) {
        // Overlay only preview writes. Deleted elements stay deleted even when
        // a stair on a different storey still names them.
        const elements = draftElements(full.elements);
        for (const id of touched) {
          const edited = model.elements[id];
          if (edited) elements[id] = edited;
          else delete elements[id];
        }
        for (const dep of stairArrivalDependencies({ ...full, elements }, arrivalSubjects)) {
          add(dep);
          if (junctionKinds.has(dep.kind)) needed.add(dep.id);
        }
      }
      for (const id of needed) {
        const known = model.elements[id] ?? dependencies[id];
        if (known?.kind === "wall") {
          collect(known);
          continue;
        }
        if (read.has(id)) continue;
        // Resolve the preview's references at the same revision, including hosted
        // openings outside the area. Only missing records are added below.
        if (known && junctionKinds.has(known.kind)) {
          const ids = withModelStatePacks(model, () => new Set(junctions.flatMap(rule =>
            rule.kinds.includes(known.kind) ? rule.dependencyIds(full, known) : [])));
          const related: BimElement[] = [];
          for (const key of ids) {
            const input = full.elements[key];
            if (input) related.push(input);
          }
          read.set(id, related);
          resolvedJunctions.set(id, known);
          continue;
        }
        const target = full.elements[id];
        if (!target) { read.set(id, null); continue; }
        if (target.kind === "wall") collect(target);
        const related = [target];
        const level = elementLevel(full.elements, target);
        if (level) related.push(level);
        if (target.kind === "slab" && cutKinds.length > 0) {
          for (const hostedId of hostedIds(full.elements, id)) {
            const hosted = full.elements[hostedId];
            if (hosted && cutKinds.includes(hosted.kind)) related.push(hosted);
          }
        }
        read.set(id, related);
      }
    };
    if (snapshot) resolveInputs(snapshot);
    // A junction whose named inputs are all in this slice has nothing to read outside the area.
    const here = new Set<string>();
    if (!snapshot && !arrivalSubjects.length) withModelStatePacks(model, () => {
      for (const id of needed) {
        const known = model.elements[id];
        if (!known || read.has(id) || !namedInputKinds.has(known.kind)) continue;
        const ids = junctions.flatMap(rule => rule.kinds.includes(known.kind) ? rule.dependencyIds(model, known) : []);
        if (ids.every(key => {
          const input = model.elements[key];
          return input !== undefined && !cutHostKinds.has(input.kind);
        })) here.add(id);
      }
    });
    if ((readContacts && !snapshot) || [...needed].some(id => model.elements[id]?.kind !== "wall" && !read.has(id) && !here.has(id))) {
      // Name the branch this run is on. Without it the host opens the thread's active branch.
      const whole = { project_id: args.project_id, model_id: args.model_id, ...(args.branch !== undefined ? { branch: args.branch } : {}) };
      await helpers.withModel(extra, whole, async (session) => {
        const full = session.model();
        if (full.modelId !== base.modelId || full.revision !== base.revision) {
          throw new ScriptToolRefusal("The model changed while checking a bound surface outside this area. Run the check again.");
        }
        snapshot = full;
        resolveInputs(full);
      });
    }
    for (const id of needed) {
      const related = read.get(id) ?? [];
      if (candidates.has(id) && !related.some(input => touched?.has(input.id))) continue;
      for (const element of related) add(element);
    }
    const resolved = Object.keys(dependencies).length ? { ...model, elements: { ...model.elements, ...dependencies } } : model;
    // Carry only the saved versions of the off-area inputs already selected
    // for this report. A level rename can remove a legacy name match.
    if (snapshot && resolved !== model && options.touchedIds?.some(id => {
      const old = base.elements[id], next = model.elements[id];
      return old?.kind === "level" && (next?.kind !== "level" || old.name !== next.name);
    })) {
      const elements = draftElements(base.elements);
      for (const id of Object.keys(dependencies)) {
        const saved = snapshot.elements[id];
        if (saved) elements[id] = saved;
      }
      return { model: resolved, snapshot, before: { ...base, elements } };
    }
    return { model: resolved, snapshot };
  };
}

async function scriptReadSlice(
  head: ModelState,
  build: (model: ModelState, arrivalLevelReaders: boolean) => ModelSlice,
  readSurfaces: ReadBoundSurfaces | undefined,
  script: Pick<ResolvedScript, "source" | "reads">,
): Promise<ModelSlice> {
  const { reads } = script;
  const usesChecks = /\bchecks\b/.test(script.source);
  // A level catalogue alongside a selection is often just a name lookup.
  // Include readers for level checks and edits even alongside other reads.
  const onlyLevels = !reads.ids?.length && !reads.kinds?.some(kind => kind !== "level");
  const editsLevels = /\b(?:create_level|update_level|sync_levels|delete_elements)\b|\.\s*(?:level|syncLevels)\s*\(/.test(script.source);
  const levelReaders = usesChecks && (onlyLevels || editsLevels) && !!(reads.all || reads.levels || reads.kinds?.includes("level"));
  const slice = build(head, levelReaders);
  if (!readSurfaces) return slice;
  const subjects = Object.values(slice.elements);
  const selectedIds = levelReaders ? subjects.filter(el => el.kind === "level").map(el => el.id)
    : reads.ids === "selection" ? slice.selection : reads.ids ?? [];
  // A newly created stair can bind a slab before the model has any reverse
  // references. Its material still depends on cutters outside this area.
  const { model, snapshot } = await readSurfaces(head, subjects, usesChecks ? { selectedIds, includeSlabSubjects: true } : {});
  const scoped = model === head ? slice : build(model, levelReaders);
  // A level or zone may contain every record we sent without covering the model.
  // Only certify coverage against an already fetched snapshot at the same revision.
  if (!scoped.complete || (snapshot && elementCount(scoped.elements) === elementCount(snapshot.elements)
    && scoped.connections.length === snapshot.connections.length)) return scoped;
  const { complete: _complete, ...partial } = scoped;
  return partial;
}

const MAX_SLICE_LINKED_SOURCES = 32;
const labelsOf = (unread: readonly { readonly label: string }[] = []): readonly string[] => unread.map((link) => link.label);
const MAX_SLICE_LINKED_ELEMENTS = 20_000;
// A render option such as { linkedModels: false } does not read ctx.model.linkedModels().
const LINKED_SCRIPT_USAGE_RE = /\b(?:linkedModels(?!\s*:)|linkedWalls|linkedOpenings|linkedSpaces|linkedElements|snapToLinkedWall|surfacesAt|thermalShellFromLink)\b|\bchecks\s*\.\s*(?:clashes|clashReport|doorClearance|buildingCode)\b/;
const NO_POINT_CLOUDS = "This host links no point clouds to scripts: building.scanLinks saw none.";
const NO_LINKED_GEOMETRY = "This host does not provide linked geometry to scripts. Linked objects were not checked. Verify references in the editor.";
/** A script that reads `branches.list` / `branches.current` (or a `proposal`) sees each branch's open merge proposal and its checks. */
const PROPOSALS_SCRIPT_USAGE_RE = /\b(?:branches|proposal)\b/;
const PRIORITY_LINKED_KINDS: ReadonlySet<string> = new Set([
  "wall",
  "curtain_wall",
  "column",
  "beam",
  "slab",
  "roof",
  "stair",
  "mep",
  "covering",
  "space",
  "door",
  "window",
  "opening",
]);

/** Few, and a check that says they weren't checked has to see them, so they are never cut for walls. */
const LINKED_STAIR_RE = /^IFCSTAIR(?:FLIGHT)?$/i;

export function boundLinkedSources(sources: readonly LinkedSurfaceSource[]): readonly LinkedSurfaceSource[] {
  const limited = sources.slice(0, MAX_SLICE_LINKED_SOURCES);
  let total = 0;
  for (const s of limited) total += s.elements.length;
  if (total <= MAX_SLICE_LINKED_ELEMENTS) return limited;
  // Partition in one scan. Allocate priority obstacles before low-priority elements.
  const buckets = limited.map((s) => {
    const stairs: LinkedSurfaceSource["elements"][number][] = [];
    const primary: LinkedSurfaceSource["elements"][number][] = [];
    const rest: LinkedSurfaceSource["elements"][number][] = [];
    for (const e of s.elements) {
      if (LINKED_STAIR_RE.test(e.ifcClass)) stairs.push(e);
      else if (PRIORITY_LINKED_KINDS.has(e.kind.trim().toLowerCase())) primary.push(e);
      else rest.push(e);
    }
    return { source: s, stairs, primary, rest, kept: [] as LinkedSurfaceSource["elements"][number][] };
  });
  let remaining = MAX_SLICE_LINKED_ELEMENTS;
  for (const tier of ["stairs", "primary", "rest"] as const) {
    if (remaining <= 0) break;
    // Assign smaller models first so their unused shares are redistributed.
    // Sort a copy of at most 32 buckets, keeping the output in source order.
    const ordered = [...buckets].sort((a, b) => a[tier].length - b[tier].length);
    for (const [i, bucket] of ordered.entries()) {
      const share = Math.ceil(remaining / (ordered.length - i));
      const take = bucket[tier].slice(0, share);
      bucket.kept.push(...take);
      remaining -= take.length;
    }
  }
  const out: LinkedSurfaceSource[] = [];
  for (const b of buckets) {
    if (b.kept.length === 0) continue;
    // A copy absent only from this slice hasn't necessarily been deleted in the linked file.
    out.push({
      ...b.source, elements: b.kept,
      ...(b.kept.length < b.source.elements.length ? { partlyRead: true as const } : {}),
    });
  }
  return out;
}

/** The host clash report can use all sources even when the in-script slice cannot. */
function linkedSliceCoverage(available: readonly LinkedSurfaceSource[] | undefined, used: readonly LinkedSurfaceSource[] = []) {
  if (!available?.length) return undefined;
  const elementsAvailable = available.reduce((sum, source) => sum + source.elements.length, 0);
  const elementsUsed = used.reduce((sum, source) => sum + source.elements.length, 0);
  if (used.length === available.length && elementsUsed === elementsAvailable) return undefined;
  return {
    partial: true, models_used: used.length, models_available: available.length,
    elements_used: elementsUsed, elements_available: elementsAvailable,
  };
}

/** A missing review store leaves waiting status unknown. The branch list and access checks stay authoritative. */
async function waitingProposals(helpers: ScriptToolHelpers, extra: unknown, projectId: string, session: AgentSession, branches: readonly BranchRef[]) {
  const actions = await helpers.branches?.(extra as Extra, projectId);
  try {
    return await actions?.proposals?.({ session, branches });
  } catch {
    console.warn("[bim-mcp] Merge proposal lookup failed. Branches have no waiting status for this read.");
    return undefined;
  }
}

/** Zero cursors ask for current heads without transferring commit summaries. */
async function readBranchStatus(session: AgentSession, visible: readonly BranchRef[], selection: NonNullable<ScriptReads["branchStatus"]>) {
  const lanes = visible.filter(b => selection === true || selection.includes(b.branchId))
    .slice(0, 16).map(b => ({ branchId: b.branchId, before: 0 }));
  const result = await session.request({ type: "history_log", mainBefore: 0, limit: 1, lanes, includeStatus: true });
  if (result.type === "request_refused") throw new ScriptToolRefusal(result.reason);
  return result.type === "history_log_result" ? result.branchStatus : undefined;
}

/** Use the caller's existing session. A missing or truncated history cannot establish disjoint work. */
async function changesSince(session: AgentSession, from: number | undefined, to: number): Promise<readonly string[] | undefined> {
  if (from === undefined || to <= from || typeof session.request !== "function") return undefined;
  try {
    const ans = await session.request({ type: "changed_between", from, to });
    if (ans.type === "changed_between_result" && !ans.truncated) return ans.ids;
  } catch {
    // Older authorities may not support history:revision_reads.
  }
  return undefined;
}

/** Linked models come from other hosts, each with its own time limit. */
function readLinked(helpers: Pick<ScriptToolHelpers, "linkedSurfaces">, ...input: Parameters<NonNullable<ScriptToolHelpers["linkedSurfaces"]>>): ReturnType<NonNullable<ScriptToolHelpers["linkedSurfaces"]>> {
  return stage("read linked models", () => {
    if (!helpers.linkedSurfaces) throw new Error(NO_LINKED_GEOMETRY);
    return helpers.linkedSurfaces(...input);
  });
}

/** Read the identical allowed slice for a preview, re-run and a post-approval freshness check. */
async function scriptInputFor(helpers: ScriptToolHelpers, extra: unknown, args: { project_id: string; model_id?: string; branch?: string; level?: string; zone?: string; selection?: string[]; selection_context?: AssistantSelectionContext; seedRevision?: number; baseRevision?: number; private_notes?: boolean | undefined }, script: ResolvedScript): Promise<ScriptInput> {
  const pin = args.selection_context;
  if (pin && (args.project_id !== pin.project_id || args.model_id !== pin.model_id ||
      (args.selection !== undefined && canonicalJson(args.selection) !== canonicalJson(pin.element_ids)))) {
    throw new ScriptToolRefusal("Use the attached selection's exact project, model and element IDs. Nothing was retargeted.", "selection_context_mismatch");
  }
  if (!args.model_id) {
    if (Object.keys(script.reads).length > 0) throw new ScriptToolRefusal("This script reads the model; give model_id.");
    const empty = sliceAsModel(EMPTY_SLICE);
    return { slice: sliceModel(empty, {}, [], []), head: empty };
  }
  const modelArgs = validateBranchModelArgs({
    project_id: args.project_id,
    model_id: args.model_id,
    ...(args.branch !== undefined ? { branch: args.branch } : {}),
    level: args.level,
    zone: args.zone,
  });
  return helpers.withModel(extra, modelArgs, async (session) => {
    const head = session.model();
    const branchAtRead = session.branch?.() ?? null;
    const refused = pin && checkAssistantSelection(pin, args.project_id, head);
    if (refused) throw new ScriptToolRefusal(refused.message, refused.code);
    const policy = session.upgradePolicy();
    const features = sliceFeatures(policy);
    // Parts the script names from the host's library ride in the slice, so the sealed runner can place them (the open server holds none of its own).
    const patterns = script.reads.partTypes ?? [];
    const own = patterns.length > 0 ? libraryPartTypesFor(await (await helpers.library(extra)).partTypes(), patterns) : {};
    const offered = patterns.length > 0 ? await helpers.offeredPartTypes?.(extra, patterns, (id) => head.elements[id] !== undefined || own[id] !== undefined) : undefined;
    if (offered && "refused" in offered) throw new ScriptToolRefusal(offered.refused);
    const library = { ...offered?.partTypes, ...own };
    // A shared-only script asks for less: the host never builds its slice with private notes, whoever runs it.
    // An apply reads the notes exactly when its preview did, so its arguments say what its saved answer needs (`needsPrivateNotes`).
    const includePrivateNotes = args.private_notes !== false && script.reads.sharedOnly !== true && (await helpers.includePrivateNotes?.(extra, args.project_id, head.modelId)) === true;
    if (args.private_notes === true && !includePrivateNotes) {
      throw new ScriptToolRefusal("The preview read this model's internal notes, and you can't read them now. Run bim_run_script again with your current access.");
    }
    const branchesAvailable = typeof session.branchesAvailable === "function" && session.branchesAvailable();
    const branchRef = branchesAvailable ? branchAtRead : null;
    const liveBranches = branchesAvailable ? await listSessionBranches(session) : [];
    const branchStart = branchStartAtRead(branchAtRead, liveBranches, session.branch?.() ?? null);
    if (branchStart === undefined) throw new ScriptToolRefusal(BRANCH_REBASED, "branch_rebased");
    pinApplyAccess({ modelId: head.modelId, branch: branchRef?.branchId ?? null, branchStart, script: true, privateNotes: includePrivateNotes });
    const mergeAvailable = branchesAvailable && typeof session.mergeAvailable === "function" && session.mergeAvailable();
    let linkedSources: readonly LinkedSurfaceSource[] | undefined;
    let hostLinkedSources: readonly LinkedSurfaceSource[] | undefined;
    let linkedNote: string | undefined;
    let linkedIncomplete = false;
    let linkedUnread: readonly string[] = [];
    let linkedSamples: ModelSlice["linkedSamples"];
    let verifyLinks: (() => Promise<boolean>) | undefined;
    let linkedReportOnly = false;
    let noLinks = false;
    let linkedRevisions: readonly string[] | undefined;
    let currentRevisions: readonly string[] | undefined;
    const pins = script.reads.linkedRevisions;
    if (pins && !parseBranchModelId(head.modelId)) throw new ScriptToolRefusal("Use reads.linkedRevisions only on a working copy. Main reads its own linked models with reads.linked.");
    const usesLinked = !!pins || !!script.reads.linkedPoints || script.reads.linked === true || LINKED_SCRIPT_USAGE_RE.test(script.source);
    if (usesLinked || script.reads.all === true) {
      if (!helpers.linkedSurfaces) {
        if (usesLinked) linkedNote = NO_LINKED_GEOMETRY;
      } else {
        try {
          const fetched = pins
            ? await readLinked(helpers, extra, args.project_id, head.modelId, script.reads.linkedPoints, pins)
            : script.reads.linkedPoints
            ? await readLinked(helpers, extra, args.project_id, head.modelId, script.reads.linkedPoints)
            : await readLinked(helpers, extra, args.project_id, head.modelId);
          linkedSamples = fetched.samples;
          hostLinkedSources = fetched.sources;
          currentRevisions = fetched.currentRevisions;
          linkedUnread = labelsOf(fetched.unread);
          if (fetched.reportOnly === true) {
            linkedReportOnly = true;
            if (!pins || !fetched.verify) {
              hostLinkedSources = [];
              linkedSamples = undefined;
            }
          }
          noLinks = fetched.registrationEmpty === true && fetched.sources.length === 0 && fetched.note === null;
          if (noLinks && !pins && !linkedReportOnly) verifyLinks = fetched.verify;
          if (fetched.sources.length > 0 && !(linkedReportOnly && (!pins || !fetched.verify))) {
            linkedSources = boundLinkedSources(fetched.sources);
            // Explicit pins name the whole registration, read whole. Without pins a copy
            // reads the registration as it stands, under the same recheck, like Main.
            if (fetched.verify && (!pins || (linkedSources.length === pins.length && new Set(pins).size === pins.length &&
                pins.every(rev => linkedSources?.some(s => s.revision === rev)) &&
                fetched.sources.every((s, i) => s.elements.length && s.elements.length === linkedSources?.[i]?.elements.length)))) {
              verifyLinks = fetched.verify;
              linkedRevisions = fetched.sources.flatMap(s => s.revision ? [s.revision] : []);
            }
          }
          if (fetched.note) {
            linkedNote = fetched.note;
          }
          // Nothing read and a note why, or more read than a script can hold.
          linkedIncomplete = fetched.sources.length === 0 ? fetched.note !== null && fetched.registrationEmpty !== true
            : linkedUnread.length > 0 || linkedSliceCoverage(fetched.sources, linkedSources) !== undefined;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          linkedNote = `Linked surface loading failed (${reason}); ctx.model.linked* queries saw 0 linked elements.`;
          linkedIncomplete = true;
        }
      }
    }
    // `reads.pointClouds` (#2272): the host checks each linked file against its digest and sends a bounded sample.
    let pointClouds: readonly ScanCloud[] | undefined;
    const wantedClouds = script.reads.pointClouds;
    if (wantedClouds) {
      const say = (words: string) => { linkedNote = [linkedNote, words].filter(Boolean).join(" "); };
      if (!helpers.pointClouds) say(NO_POINT_CLOUDS);
      else {
        try {
          const got = await helpers.pointClouds(extra, args.project_id, head.modelId, wantedClouds);
          pointClouds = got.clouds;
          if (got.note) say(got.note);
        } catch {
          // Host errors can include a private filesystem path.
          say("Linked point clouds could not be read. Check access and the linked files. building.scanLinks saw none.");
        }
      }
    }
    if (pins && !verifyLinks) {
      // Only a host that admitted the caller says what the registration is now.
      if (!currentRevisions) throw new ScriptToolRefusal(`Unable to verify all linked revisions on this copy. ${linkedUnread.length ? `${linkedNote} Pins need every linked model read.` : linkedNote === LINKED_READS_BUSY ? linkedNote : "Check access and read the current host revisions on Main."}`, "linked_revisions_unverified");
      throw new ScriptToolRefusal(currentRevisions.length
        ? `The linked models changed since reads.linkedRevisions was read. Main now registers ${revisionWords(currentRevisions)}. Preview again with reads.linkedRevisions set to exactly that, or with reads: { linked: true } to read what is current.`
        : "Main registers no linked model now. Remove reads.linkedRevisions and preview again.", "stale_linked_revisions");
    }
    const interveningChangedIds = await changesSince(session, args.baseRevision, head.revision);
    const pullRequests = script.reads.pullRequests !== undefined && helpers.pullRequests
      ? await readPullRequests(helpers, head.modelId, script.reads.pullRequests)
      : undefined;
    const orderedVariants = script.reads.orderedVariants && branchesAvailable
      ? await readOrderedVariants(helpers, extra, args.project_id, head.modelId, script.reads.orderedVariants)
      : undefined;
    const compareToBaseRead = script.reads.compareToBase && branchesAvailable
      ? (script.reads.compareToBase.metrics
        ? await readCompareToBaseWithSnapshotsForScript(helpers, extra, args.project_id, head.modelId, script.reads.compareToBase)
        : { review: await readCompareToBaseForScript(helpers, extra, args.project_id, head.modelId, script.reads.compareToBase) })
      : undefined;
    const compareToBase = compareToBaseRead?.review;
    const compareToBaseSnapshots = compareToBaseRead?.snapshots;
    const optionCopies = script.reads.optionCopies
      ? (branchesAvailable
        ? await readOptionCopiesForScript(helpers, extra, args.project_id, head.modelId, Number(head.revision), script.reads.optionCopies)
        : { available: false as const, reason: "This host does not support lineage copies." })
      : undefined;
    const branchStatus = script.reads.branchStatus && branchesAvailable
      ? await readBranchStatus(session, liveBranches, script.reads.branchStatus)
      : undefined;
    const asked = script.reads.branchQuestions !== undefined && branchesAvailable
      ? await readBranchQuestions(helpers, extra, args, session, liveBranches, script.reads.branchQuestions, SCRIPT_BRANCH_QUESTION_LIMITS)
      : undefined;
    if (asked?.ok === false) throw new ScriptToolRefusal(asked.message);
    if (asked) pinApplyLines(quotedLines(asked.read.questions, session.branch?.()?.branchId ?? MAIN_LINE_ID));
    const board = branchesAvailable ? await readCoordinationForSession(session).catch(() => "unread" as const) : null;
    const coordinationState = board === "unread" ? null : board;
    if (coordinationState) {
      const sources = branchDependencies(coordinationState, session.branch?.()?.branchId ?? MAIN_LINE_ID).flatMap(d => d.differences ?? []);
      pinApplyLines(sources.map(d => d.sourceBranchId));
    }
    if (board === "unread" && script.reads.coordination === true) throw new ScriptToolRefusal(`${COORDINATION_UNREAD} ${RERUN_PREVIEW}`);
    const issuedAgain = script.reads.issuedAgain && helpers.issuedAgain
      ? await helpers.issuedAgain(head.modelId) : undefined;
    const undo = script.reads.undo !== undefined ? await readUndoHistory(session, script.reads.undo, head.revision, branchRef?.baseRevision) : undefined;
    const versionDelta = script.reads.versionDelta ? await readVersionDelta(session, script.reads.versionDelta, branchesAvailable) : undefined;
    const asBuiltDifferences = script.reads.asBuiltDifferences ? await readAsBuiltDifferences(session, script.reads.asBuiltDifferences, branchesAvailable) : undefined;
    const stageAt = script.reads.stageAt ? await readStageAt(session, script.reads.stageAt, branchesAvailable) : undefined;
    const metricsSeries = script.reads.metricsSeries ? await readMetricsSeries(session, script.reads.metricsSeries, branchesAvailable) : undefined;
    const savedVersionGuard = script.reads.savedVersionGuard
      ? await readSavedVersionGuard(session, script.reads.savedVersionGuard, branchRef ?? session.branch?.() ?? null, branchesAvailable)
      : undefined;
    const riskTrend = script.reads.riskTrend ? await readRiskTrend(session, script.reads.riskTrend, branchesAvailable) : undefined;
    // A branch's open merge proposal and its automated checks ride on `branches.list` / `branches.current`.
    const proposals = branchesAvailable && PROPOSALS_SCRIPT_USAGE_RE.test(script.source)
      ? await waitingProposals(helpers, extra, args.project_id, session, liveBranches)
      : undefined;
    const readSurfaces = scopedSurfaceReader(helpers, extra, modelArgs, head);
    const policyContext = helpers.policyContext
      ? await helpers.policyContext(extra, { projectId: args.project_id ?? head.modelId, modelId: head.modelId })
      : undefined;
    const slice = await scriptReadSlice(head, (model, arrivalLevelReaders) =>
      sliceModel(model, script.reads, pin?.element_ids ?? args.selection ?? [], features, library, {
        includePrivateNotes, arrivalLevelReaders, areaOnly: args.level !== undefined || args.zone !== undefined,
        ...(policyContext ? { policy: policyContext } : {}),
        ...(issuedAgain ? { issuedAgain } : {}),
        ...(undo ? { undo } : {}),
        ...(versionDelta ? { versionDelta } : {}),
        ...(asBuiltDifferences ? { asBuiltDifferences } : {}),
        ...(stageAt ? { stageAt } : {}),
        ...(metricsSeries ? { metricsSeries } : {}),
        ...(savedVersionGuard ? { savedVersionGuard } : {}),
        ...(riskTrend ? { riskTrend } : {}),
        ...(pullRequests ? { pullRequests } : {}),
        ...(orderedVariants ? { orderedVariants } : {}),
        ...(compareToBase ? { compareToBase } : {}),
        ...(compareToBaseSnapshots ? { compareToBaseSnapshots } : {}),
        ...(optionCopies ? { optionCopies } : {}),
        ...(branchStatus && { branchStatus }),
        ...(asked ? { branchQuestions: asked.read } : {}),
        ...(script.reads.coordination === true && coordinationState ? { coordination: coordinationState } : {}),
        ...(branchesAvailable ? sliceBranchContext(branchRef, liveBranches, proposals, session.actorId?.()) : {}),
        ...(args.seedRevision !== undefined ? { seedRevision: args.seedRevision } : {}),
        ...(linkedSources ? { linkedSources } : {}),
        ...(linkedIncomplete ? { linkedIncomplete: true as const } : {}),
        ...(linkedUnread.length ? { linkedUnread: linkedUnread.slice(0, MAX_SLICE_UNREAD_LINKS) } : {}),
        ...(noLinks ? { moveLinkInventoryComplete: true as const } : {}),
        ...(linkedSamples ? { linkedSamples } : {}),
        ...(pointClouds ? { pointClouds } : {}),
      }), readSurfaces, script);
    return {
      // The same trusted destination used for file preflight and approved writes. Whole-model reports
      // need it because an imported product may own another product's project-derived GlobalId.
      slice: slice.complete ? { ...slice, exportProjectId: exportProjectIdFor(helpers, args, head) } : slice,
      head,
      readSurfaces,
      branch: branchAtRead?.branchId,
      branchRef,
      branchStart,
      branches: liveBranches,
      branchesAvailable,
      mergeAvailable,
      branchReopenAvailable: branchesAvailable && session.branchReopenAvailable?.() === true,
      mergeIntoAvailable: branchesAvailable && session.mergeIntoAvailable?.() === true,
      ...(coordinationState !== null ? { coordinationState } : {}),
      ...(board === "unread" ? { coordinationUnread: true as const } : {}),
      reverseMergeAvailable: branchesAvailable && session.reverseMergeAvailable?.() === true,
      ...(verifyLinks ? { verifyLinks } : {}),
      ...(linkedReportOnly ? { linkedReportOnly: true as const } : {}),
      ...(linkedRevisions?.length ? { linkedRevisions } : {}),
      ...(hostLinkedSources !== undefined ? { hostLinkedSources } : {}),
      ...(linkedNote ? { linkedNote } : {}),
      ...(interveningChangedIds ? { interveningChangedIds } : {}),
      readBranchBase: (ids: readonly string[]) => helpers.withModel(extra, withoutElements(modelArgs), async (s) =>
        typeof s.branchBase === "function" ? s.branchBase(ids) : { ok: false as const, reason: DISCARD_ON_MAIN }),
    };
  });
}

/**
 * `reads.undo` (#1335): this session's branch history from that revision to
 * the head the slice was read at, and the actor the run edits as, or the
 * server's reason in words. The server decides the undo again on apply.
 */
async function readUndoHistory(session: AgentSession, declared: number | true, head: number, branchBase: number | undefined): Promise<ScriptUndoHistory> {
  if (typeof session.undoHistory !== "function" || typeof session.actorId !== "function") {
    return { refused: "This host can't read the model's history for an undo yet." };
  }
  // `true`: the branch's recent saves, as many as the server keeps (never Main's from before the branch started).
  const recent = declared === true;
  const from = recent ? Math.max(1, head - RECENT_UNDO_CHANGESETS + 1, (branchBase ?? 0) + 1) : declared;
  if (recent && from > head) return { actorId: session.actorId(), history: [] };
  if (from > head) return { refused: `Revision ${from} isn't saved on this model yet (it is at Rev ${head}).` };
  try {
    const read = await session.undoHistory(from, recent ? { recent: true } : {});
    if (!read.ok) return { refused: read.reason };
    return { actorId: session.actorId(), history: read.changesets.filter((cs) => cs.revision <= head) };
  } catch (err) {
    return { refused: `The model server didn't answer the history read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}

/**
 * `reads.versionDelta` (#2274): the quantity change between two saved versions of
 * this session's model, read through its `version_list`, `changed_between` and
 * `state_at` reads, or the server's reason in words. Quantities only.
 */
async function readVersionDelta(session: AgentSession, spec: NonNullable<ScriptReads["versionDelta"]>, branchesAvailable: boolean): Promise<ScriptVersionDelta> {
  if (!branchesAvailable || typeof session.request !== "function") return { refused: "This model server doesn't keep saved versions, so there is nothing to compare. Save versions on a model server with the Versions panel." };
  try {
    // The lines ride in the runner's slice, so never more than it carries.
    return await readSavedVersionDelta(session, spec, { maxLines: MAX_SLICE_VERSION_DELTA_LINES });
  } catch (err) {
    return { refused: `The model server didn't answer the saved-version read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}

/**
 * `reads.asBuiltDifferences` (#2261): element-level as-built differences with
 * recorded reasons between two saved versions (or frozen gates) of this
 * session's model, read through `version_list`, `changed_between`, and `state_at`.
 */
async function readAsBuiltDifferences(session: AgentSession, spec: NonNullable<ScriptReads["asBuiltDifferences"]>, branchesAvailable: boolean): Promise<ScriptAsBuiltDifferences> {
  if (!branchesAvailable || typeof session.request !== "function") return { refused: "This model server doesn't keep saved versions, so there is no earlier revision to compare. Save versions on a model server with the Versions panel, or pass baseline/compareEdits in the script." };
  try {
    return await readSavedAsBuiltDifferences(session, spec, { maxDifferences: MAX_SLICE_AS_BUILT_DIFFERENCES });
  } catch (err) {
    return { refused: `The model server didn't answer the as-built comparison read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}

/**
 * `reads.stageAt` (#2350): the construction stage of the named elements at saved
 * revisions of this session's model, read through its `version_list` and
 * `state_at` reads, or the server's reason in words. Never restores a version.
 */
async function readStageAt(session: AgentSession, spec: NonNullable<ScriptReads["stageAt"]>, branchesAvailable: boolean): Promise<ScriptStageAt> {
  if (!branchesAvailable || typeof session.request !== "function") return { refused: "This model server doesn't keep saved versions, so there is no earlier revision to read. Save versions on a model server with the Versions panel." };
  try {
    return await readSavedStageAt(session, spec);
  } catch (err) {
    return { refused: `The model server didn't answer the saved-revision read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}

/**
 * `reads.metricsSeries` (#2298): evaluate an agreed metric set across ordered
 * saved versions of this session's model through `version_list`,
 * `changed_between`, and `state_at`, or return the server's refusal in words.
 */
async function readMetricsSeries(
  session: AgentSession,
  spec: NonNullable<ScriptReads["metricsSeries"]>,
  branchesAvailable: boolean,
): Promise<ScriptMetricsSeries> {
  if (!branchesAvailable || typeof session.request !== "function") {
    return { refused: "This model server doesn't keep saved versions, so a saved-version metrics milestone series can't be read. Save versions on a model server with the Versions panel." };
  }
  try {
    return await readSavedMetricsSeries(session, spec as Parameters<typeof readSavedMetricsSeries>[1]);
  } catch (err) {
    return { refused: `The model server didn't answer the saved-version metrics read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}

/**
 * `reads.savedVersionGuard` (#2353 / #3485): verifies on the current option
 * branch that no other actor committed edits between the previous saved
 * version (or fork base) and the declared saved version.
 */
async function readSavedVersionGuard(
  session: AgentSession,
  spec: NonNullable<ScriptReads["savedVersionGuard"]>,
  branch: { readonly branchId: string; readonly name: string; readonly baseRevision: number } | null,
  branchesAvailable: boolean,
): Promise<SliceSavedVersionGuard> {
  if (!branchesAvailable || typeof session.request !== "function") {
    return {
      status: "refused",
      reason: "unavailable",
      message: "This model server doesn't keep saved versions or branch history, so intervening edits cannot be checked.",
    };
  }
  try {
    return await readSavedVersionEditGuard({
      request: (msg) => session.request(msg),
      model: () => session.model(),
      branch: () => branch,
    }, spec);
  } catch (err) {
    return {
      status: "refused",
      reason: "unavailable",
      message: `The model server didn't answer the saved-version edit guard read (${err instanceof Error ? err.message : String(err)}). Try again.`,
    };
  }
}

/**
 * `reads.riskTrend` (#2282): the risk report trend across 2..10 saved versions of
 * this session's model, evaluated with `evaluateRiskReport` and `evaluateRiskTrend`
 * over snapshots reconstructed through `version_list`, `changed_between`, and `state_at`.
 */
async function readRiskTrend(session: AgentSession, spec: NonNullable<ScriptReads["riskTrend"]>, branchesAvailable: boolean): Promise<ScriptRiskTrend> {
  if (!branchesAvailable || typeof session.request !== "function") return { refused: "This model server doesn't keep saved versions, so there is no trend to read. Save versions on a model server with the Versions panel, or pass explicit { snapshots }." };
  try {
    return await readSavedRiskTrend(session, spec);
  } catch (err) {
    return { refused: `The model server didn't answer the saved-version risk trend read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}

/** The discard a raw runner output is, when it is exactly one discard step (#1335). */
function discardOfRawOutput(raw: unknown): ReturnType<typeof discardOfBatch> {
  const batches = (raw as { readonly kind?: unknown; readonly batches?: unknown } | null)?.batches;
  if ((raw as { kind?: unknown } | null)?.kind !== "edits" || !Array.isArray(batches) || batches.length !== 1) return null;
  const batch = batches[0] as { readonly commands?: unknown };
  return Array.isArray(batch?.commands) ? discardOfBatch({ commands: batch.commands as { type: string }[] }) : null;
}

/** The discard's preview names what it restores, edits back and removes, by id, beside the counts. */
function withDiscardReport(output: Extract<ScriptOutput, { kind: "edits" }>, head: ModelState, after: ModelState, changedIds: readonly string[], base: BranchBase | undefined): ScriptOutput {
  const ids = [...new Set(changedIds)].sort();
  const value = {
    ...(base?.parentBranchId ? { parentBranchId: base.parentBranchId, parentRevision: base.revision } : base ? { mainRevision: base.revision } : {}),
    restored: ids.filter((id) => !head.elements[id] && after.elements[id]),
    edited: ids.filter((id) => head.elements[id] && after.elements[id]),
    removed: ids.filter((id) => head.elements[id] && !after.elements[id]),
  };
  return { ...output, report: [...(output.report ?? []), { label: "Discard branch changes", value }] };
}

/** Runs against the model (or, with no model, an empty slice: part scripts read nothing). */
async function runScriptFor(helpers: ScriptToolHelpers, extra: unknown, args: { project_id: string; model_id?: string; branch?: string; level?: string; zone?: string; selection?: string[]; selection_context?: AssistantSelectionContext; seedRevision?: number; baseRevision?: number; private_notes?: boolean | undefined }, script: ResolvedScript, values: RunValues, skip?: Skip): Promise<RunOnModel> {
  const input = await stage("read the model", () => scriptInputFor(helpers, extra, args, script));
  const skipped = skip?.(input.slice);
  if (skipped) return { ...input, result: skipped };
  return runScriptInput(helpers, extra, args, script, values, input);
}

async function readPullRequests(host: ScriptToolHost, modelId: string, selection: true | string) {
  try {
    const { pullRequests } = host;
    // One request is read with the checks of its latest revisions. A list only carries the checks it has.
    if (pullRequests) return await (selection === true ? pullRequests.read(modelId, selection) : duringBranchChecks(() => pullRequests.read(modelId, selection)));
  } catch {
    // A missing request and one outside the caller's current scope are indistinguishable.
  }
  throw new ScriptToolRefusal("This model review is unavailable. Check the model and your current access.");
}

async function runScriptInput(helpers: ScriptToolHelpers, extra: unknown, args: { project_id: string }, script: ResolvedScript, values: RunValues, input: ScriptInput): Promise<RunOnModel> {
  const allowed = await helpers.authorize(extra, { action: "script.run", projectId: args.project_id });
  if (!allowed.ok) throw new ScriptToolRefusal(`The script wasn't run: ${allowed.reason}`);
  const result = await stage("wait for a script turn", () => helpers.runner(extra).run({ source: script.source, scriptHash: script.seed, values, slice: input.slice }, helpers.scope(extra, args.project_id)));
  noteScriptMs(result.ms);
  if (script.reads.branchStatus || script.reads.orderedVariants) {
    if (result.ok) {
      const output = withModelStatePacks(input.head, () => parseScriptOutput(result.output));
      if (output.kind !== "edits" || output.steps || output.batches.length || output.showcase || output.reviewActions ||
          output.renders?.length || output.exports?.length || output.analyses?.length) {
        throw new ScriptToolRefusal(script.reads.branchStatus
          ? "Branch status supports reports only. Run other work separately."
          : "Saved variant review supports reports only. Run other work separately.");
      }
    }
  }
  const statusSelection = script.reads.branchStatus;
  if (statusSelection && input.slice.branchStatus) {
    const target = { project_id: args.project_id, model_id: input.head.modelId, level: NO_AREA, ...(!input.branchRef ? { branch: "main" } : {}) };
    const unchanged = await helpers.withModel(extra, target, async session => {
      if (session.model().modelId !== input.head.modelId) return false;
      const now = await readBranchStatus(session, await listSessionBranches(session), statusSelection);
      return !!now && canonicalJson(now) === canonicalJson(input.slice.branchStatus);
    });
    if (unchanged !== true) throw new ScriptToolRefusal("Branch revisions or your access changed. Run the status read again.");
  }
  if (script.reads.orderedVariants) {
    // A changed head or revoked permission must not leave a successful receipt in the result.
    if (input.slice.orderedVariants) {
      const current = await readOrderedVariants(helpers, extra, args.project_id, input.head.modelId, script.reads.orderedVariants);
      if (canonicalJson(current) !== canonicalJson(input.slice.orderedVariants)) {
        throw new ScriptToolRefusal("The saved choices or your access changed. Read the options again.");
      }
    }
  }
  if (script.reads.compareToBase) {
    if (result.ok) {
      const output = withModelStatePacks(input.head, () => parseScriptOutput(result.output));
      if (output.kind !== "edits" || output.steps || output.batches.length || output.showcase || output.reviewActions ||
          output.renders?.length || output.exports?.length || output.analyses?.length) {
        throw new ScriptToolRefusal("Comparing options with their base supports reports only. Run other work separately.");
      }
    }
    // A save on an option or revoked access since the read must not leave a stale comparison in the result.
    if (input.slice.compareToBase) {
      const current = await readCompareToBaseForScript(helpers, extra, args.project_id, input.head.modelId, script.reads.compareToBase);
      if (canonicalJson(current) !== canonicalJson(input.slice.compareToBase)) {
        throw new ScriptToolRefusal("An option, its base or your access changed during the run. Compare the options again.");
      }
    }
  }
  if (script.reads.optionCopies && input.slice.optionCopies?.available) {
    const current = await readOptionCopiesForScript(
      helpers,
      extra,
      args.project_id,
      input.head.modelId,
      Number(input.head.revision),
      script.reads.optionCopies,
    );
    const fingerprint = (r: NonNullable<ModelSlice["optionCopies"]>) =>
      r.available
        ? {
            available: true,
            parentModelId: r.parentModelId,
            baseRevision: r.baseRevision,
            copies: r.copies.map((c) => ({ lineageId: c.lineageId, headRevision: c.headRevision, baseRevision: c.baseRevision, state: c.state })),
            refused: r.refused.map((x) => ({ requested: x.requested, reason: x.reason })),
          }
        : { available: false, reason: r.reason };
    if (canonicalJson(fingerprint(current)) !== canonicalJson(fingerprint(input.slice.optionCopies))) {
      throw new ScriptToolRefusal("An option copy, its base or your access changed during the run. Compare the options again.");
    }
  }
  if (input.verifyLinks) {
    if (!await input.verifyLinks()) throw new ScriptToolRefusal("IFC access or registration changed during the run. Read Main again.");
    if (result.ok && input.linkedReportOnly) {
      const output = withModelStatePacks(input.head, () => parseScriptOutput(result.output));
      const hasEdits = output.kind !== "edits" || output.steps > 0 || output.batches.length > 0;
      const hasSideEffects = output.kind === "edits" && (
        Boolean(output.coordinationActions?.length) ||
        Boolean(output.showcase) ||
        Boolean(output.analyses?.length) ||
        Boolean(output.reviewActions) ||
        Boolean(output.renders?.length) ||
        Boolean(output.exports?.length)
      );
      if (hasEdits || hasSideEffects) {
        throw new ScriptToolRefusal(
          "Branch Main IFC access without branch write permission is limited to report-only scripts and native clash/point reads. Safe branch edits against Main IFC links require branch edit access and atomic Main-IFC comparison. Run a report-only script without edits, renders, exports, analyses or review actions.",
          "branch_linked_report_only",
        );
      }
    }
    // Pinned sheet output is cut from Main's linked plans at exactly these revisions. An edit is
    // bound to them by its preview and checked again on apply; other output has no pinned source.
    if (result.ok && script.reads.linkedRevisions && !input.linkedReportOnly) {
      const output = withModelStatePacks(input.head, () => parseScriptOutput(result.output));
      const edits = output.kind === "edits" && (output.steps > 0 || output.batches.length > 0);
      if (output.kind !== "edits" || output.showcase || output.analyses?.length || output.reviewActions ||
          output.renders?.some(r => r.kind !== "sheet" && r.kind !== "view") ||
          output.exports?.some(r => edits || (r.target !== "pdf" && r.target !== "png") || (r.scope.kind !== "sheet" && r.scope.kind !== "sheets" && r.scope.kind !== "view"))) {
        throw new ScriptToolRefusal("reads.linkedRevisions supports model edits and reports, including sheet/view proofs, PDFs, and saved PNGs. Run other exports, analyses and review actions separately, and export after the edit is saved.");
      }
    }
  }
  if (input.slice.includePrivateNotes && (await helpers.includePrivateNotes?.(extra, args.project_id, input.head.modelId)) !== true) {
    throw new ScriptToolRefusal("Access to this model's internal notes changed while the script ran. Run it again with current access.");
  }
  // A grant or access to either copy can change while the isolated runner works.
  if (input.slice.pullRequests && input.slice.reads.pullRequests !== undefined) {
    const { modelId } = input.head;
    const selection = input.slice.reads.pullRequests;
    const snapshot = canonicalJson(input.slice.pullRequests);
    const unchanged = async () => canonicalJson(await readPullRequests(helpers, modelId, selection)) === snapshot;
    if (!await unchanged()) {
      throw new ScriptToolRefusal("The model review or your access changed. Read it again.");
    }
    if (selection !== true) pinRunFreshness(unchanged);
  }
  const lines = quotedLines(input.slice.branchQuestions?.questions ?? [], parseBranchModelId(input.head.modelId)?.branchId ?? MAIN_LINE_ID);
  if (lines.length > 0 && !await canStillReadLines(helpers, extra, args, input.head.modelId, lines)) {
    throw new ScriptToolRefusal("Access to another branch changed while the script ran. Read the questions again.");
  }
  // Findings can name records on other copies. The runner is asynchronous,
  // so check access to those copies again before releasing derived output.
  const proposed = input.slice.branches?.filter((branch) => branch.proposal) ?? [];
  if (proposed.length) {
    const permission = await helpers.authorize(extra, { action: "script.run", projectId: args.project_id });
    const target = { project_id: args.project_id, model_id: input.head.modelId, level: NO_AREA, ...(!input.branchRef ? { branch: "main" } : {}) };
    const stillVisible = permission.ok && await helpers.withModel(extra, target, async (session) => {
      const visible = new Set((await listSessionBranches(session)).filter((b) => branchAcceptsEdits(b.state)).map((b) => b.branchId));
      return session.model().modelId === input.head.modelId && proposed.every((b) => visible.has(b.id));
    });
    if (stillVisible !== true) throw new ScriptToolRefusal("Access to merge proposals changed while the script ran. Read the branch list again.");
  }
  const discard = result.ok ? discardOfRawOutput(result.output) : null;
  if (discard) {
    let branchBase: NonNullable<RunOnModel["branchBase"]>;
    try {
      branchBase = input.readBranchBase ? await input.readBranchBase(discard.ids) : { ok: false, reason: DISCARD_ON_MAIN };
    } catch (err) {
      branchBase = { ok: false, reason: `The model server didn't answer the branch base read (${err instanceof Error ? err.message : String(err)}). Try again.` };
    }
    return { ...input, result, branchBase };
  }
  return { ...input, result };
}

class ScriptToolRefusal extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "ScriptToolRefusal";
  }
}

interface Checked {
  readonly createSource?: ReturnType<typeof resolveBranchSource>;
  readonly reopenTarget?: ReturnType<typeof resolveReopenTarget>;
  readonly closeTarget?: ReturnType<typeof resolveCloseTarget>;
  readonly approveMergeTarget?: ReturnType<typeof resolveApproveMergeTarget>;
  readonly output: ScriptOutput;
  readonly check: OutputCheck;
  readonly change: ScriptChangeReport | ScriptEditChangeReport;
  readonly hash: string;
  readonly clashes?: ClashReport;
  readonly placement?: PlacementReport;
  readonly linkedNote?: string;
  readonly selfClashes?: SelfClashReport;
  readonly governance?: ScriptImpactReport;
}

const DEFAULT_RUN_CLASH_TYPES = ["hard", "self", "clearance", "dedicated_space", "ceiling", "junctions", "door_clearance"] as const;

type RunClashesInput =
  | boolean
  | {
      readonly enabled?: boolean;
      readonly compare?: boolean;
      readonly scope?: (typeof CLASH_SCOPES)[number];
      readonly ruleset?: "default" | "coordination" | "documents" | "issue" | "constructability";
      readonly stage?: (typeof CHECK_STAGES)[number];
      readonly types?: readonly (typeof CLASH_TYPES)[number][];
      readonly min_severity?: (typeof CLASH_SEVERITIES)[number];
      readonly detail?: (typeof CLASH_DETAIL_LEVELS)[number];
      readonly level?: string;
      readonly ids?: readonly string[];
      readonly involving?: boolean;
      readonly id_prefix?: string;
      readonly offset?: number;
      readonly include_linked?: boolean;
      readonly tolerance_in?: number;
      readonly soft_clearance_in?: number;
      readonly structure_clearance_in?: number;
      readonly max_findings?: number;
      readonly skip_rules?: readonly string[];
      readonly only_rules?: readonly string[];
    };

function resolveRunClashOptions(raw: RunClashesInput | undefined, defaultLevel?: string): RawClashReportOptions | null {
  if (!raw) return null;
  if (raw === true) {
    return {
      scope: "touched",
      ruleset: "coordination",
      types: DEFAULT_RUN_CLASH_TYPES,
      detail: "compact",
      ...(defaultLevel ? { level: defaultLevel } : {}),
    };
  }
  if (raw.enabled === false) return null;
  return {
    // Named elements are looked for in the whole model, whether or not this script touched them.
    scope: raw.scope ?? (raw.ids || raw.id_prefix !== undefined ? "all" : "touched"),
    ...(raw.compare ? { compare: true } : {}),
    // Named rules are looked for in every rule set unless the caller names one (as checks.clashes does).
    ruleset: raw.ruleset ?? (raw.only_rules ? "issue" : "coordination"),
    ...(raw.stage ? { stage: raw.stage } : {}),
    ...(raw.types ? { types: raw.types } : {}),
    ...(raw.min_severity ? { minSeverity: raw.min_severity } : {}),
    detail: raw.detail ?? "compact",
    ...(raw.level ?? defaultLevel ? { level: raw.level ?? defaultLevel } : {}),
    ...(raw.ids ? { ids: raw.ids } : {}),
    ...(raw.involving !== undefined ? { involving: raw.involving } : {}),
    ...(raw.id_prefix !== undefined ? { idPrefix: raw.id_prefix } : {}),
    ...(raw.offset !== undefined ? { offset: raw.offset } : {}),
    ...(raw.include_linked !== undefined ? { includeLinked: raw.include_linked } : {}),
    ...(raw.tolerance_in !== undefined ? { toleranceIn: raw.tolerance_in } : {}),
    ...(raw.soft_clearance_in !== undefined ? { softClearanceIn: raw.soft_clearance_in } : {}),
    ...(raw.structure_clearance_in !== undefined ? { structureClearanceIn: raw.structure_clearance_in } : {}),
    ...(raw.max_findings !== undefined ? { maxFindings: raw.max_findings } : {}),
    ...(raw.skip_rules ? { skipRules: raw.skip_rules } : {}),
    ...(raw.only_rules ? { onlyRules: raw.only_rules } : {}),
  };
}

function refusedBatch(check: OutputCheck) {
  return check.kind === "edits" ? check.batches.find((batch) => batch.status === "refused") : undefined;
}

/** The run's output, checked and summarised. */
async function checked(...input: Parameters<typeof checkRun>): ReturnType<typeof checkRun> {
  return stage("check the output", () => checkRun(...input));
}

async function checkRun(
  helpers: ScriptToolHost,
  run: RunOnModel,
  clashOptions?: RawClashReportOptions | null,
  clashContext?: { readonly extra: unknown; readonly projectId: string },
): Promise<Checked | { readonly stopped: Extract<ScriptRunResult, { ok: false }> } | ScriptChangeRefusal> {
  const result = run.result;
  if (!result.ok) return { stopped: result };
  const signal = abandonedRunSignal();
  // Named dependencies can fill out a slice without proving that the host
  // has every cutter or neighbour. Trust only a certified complete read of
  // the same records.
  if (clashOptions && run.readSurfaces && (!run.slice.complete ||
      elementCount(run.head.elements) !== elementCount(run.slice.elements) ||
      run.head.connections.length !== run.slice.connections.length)) {
    clashOptions = { ...clashOptions, partialModel: true };
  }
  const output = withModelStatePacks(run.head, () => parseScriptOutput(result.output));
  // Before anything is checked, and for the run's pictures and files after it: without the engine a modeled part is its feature boxes, so the first check after a start would answer differently from the next.
  await drawingEngine(helpers);
  let placement: PlacementReport | undefined;
  let clashLinkedSources: readonly LinkedSurfaceSource[] | undefined;
  let clashLinkedNote: string | undefined;
  let clashUnread = run.slice.linkedUnread;
  const resolveClashLinkedSources = async (): Promise<readonly LinkedSurfaceSource[]> => {
    if (!clashOptions || clashOptions.includeLinked === false) return [];
    if (clashLinkedSources !== undefined) return clashLinkedSources;
    if (run.hostLinkedSources !== undefined) {
      clashLinkedSources = run.hostLinkedSources;
      return clashLinkedSources;
    }
    if (!helpers.linkedSurfaces || !clashContext) {
      clashLinkedNote = NO_LINKED_GEOMETRY;
      clashLinkedSources = [];
      return clashLinkedSources;
    }
    try {
      const fetched = await readLinked(helpers, clashContext.extra, clashContext.projectId, run.head.modelId);
      clashLinkedSources = fetched.sources;
      clashUnread = labelsOf(fetched.unread);
      if (fetched.note) {
        clashLinkedNote = fetched.note;
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      clashLinkedNote = `Linked surface loading for clash check failed (${reason}); clash report checked native elements only.`;
      clashLinkedSources = [];
    }
    return clashLinkedSources;
  };
  let reportPlacement: (() => Promise<typeof placement>) | undefined;
  let reportClashes: (() => Promise<ClashReport>) | undefined;
  const [onlyBatch] = output.kind === "edits" && output.batches.length === 1 ? output.batches : [];
  const discardStep = onlyBatch ? discardOfBatch(onlyBatch) : null;
  if (discardStep && run.branchBase && !run.branchBase.ok) return { refused: run.branchBase.reason, kernel_code: "invalid_value", element_ids: [...discardStep.ids] };
  const branchBase = run.branchBase?.ok ? run.branchBase.base : undefined;
  const check = timedWork("apply a script's edits", elementCount(run.head.elements), () => checkScriptOutput(run.head, output, {
    features: run.slice.features,
    slice: run.slice,
    ...(branchBase ? { branchBase } : {}),
    ...(clashOptions !== undefined && output.kind === "edits" && output.steps > 0
      ? {
          onAfterEdits: (after, touchedIds) => {
            reportPlacement = () => oneClashCheckAtATime(() => inTurns(withKept(run.head, previewPlacementSteps(run.head, after, touchedIds)), signal));
            if (!clashOptions) return;
            reportClashes = async () => {
              let model = after;
              let before = run.head;
              if (run.readSurfaces && (!clashOptions.types?.length || clashOptions.types.includes("junctions"))) {
                // An edited type touches its placed instances; read their surfaces like the check reads them.
                const ids = clashOptions.scope === "touched" ? (clashOptions.ids?.length ? clashOptions.ids : withTypeInstances(after.elements, touchedIds).ids) : undefined;
                const subjects = ids ? ids.flatMap(id => after.elements[id] ?? []) : elementValues(after.elements);
                const surfaces = await run.readSurfaces(after, subjects, {
                  includeSlabSubjects: ids !== undefined, touchedIds, reportLevel: clashOptions.level, reportIds: ids && new Set(ids),
                });
                model = surfaces.model;
                before = surfaces.before ?? before;
              }
              const linkedForClashes = await resolveClashLinkedSources();
              return oneClashCheckAtATime(() => inTurns(withKept(run.head, clashReportSteps(model, { ...clashOptions, linkedUnread: clashUnread }, touchedIds, before, linkedForClashes)), signal));
            };
          },
        }
      : {}),
  }));
  if (output.kind === "part_types") return { output, check, change: partTypesChange(output), hash: outputHash(output) };
  if (output.kind === "branch_action") {
    const change = branchActionChange(output);
    if (output.branchAction.action === "create" && output.branchAction.from !== undefined) {
      const createSource = resolveBranchSource(run.branches ?? [], output.branchAction.from, run.branchRef ?? null, !!run.mergeIntoAvailable);
      // A closed source's name can be reused between preview and approval.
      const hash = createSource.ok && createSource.branch
        ? hashApprovalPreview({ output, createSource: createSource.branch.modelId })
        : outputHash(output);
      return { output, check, change, hash, createSource };
    }
    if (output.branchAction.action === "approve_merge") {
      // A merged or closed branch's name can be reused while the preview is open.
      // Bind the exact composite branch model id to the preview and keep it through approval.
      const model = run.slice.modelId;
      const approveMergeTarget = run.branchesAvailable
        ? resolveApproveMergeTarget(run.branches ?? [], run.branchRef ?? null, output.branchAction.branch, parseBranchModelId(model)?.baseModelId ?? model)
        : { ok: false as const, message: NO_BRANCHES_MESSAGE };
      const hash = approveMergeTarget.ok
        ? hashApprovalPreview({ output, approveMergeTarget: approveMergeTarget.branch.modelId })
        : outputHash(output);
      return { output, check, change, hash, approveMergeTarget };
    }
    if (output.branchAction.action === "reopen") {
      const reopenTarget = resolveReopenTarget(run.branches ?? [], output.branchAction.target, run.slice.modelId);
      const hash = reopenTarget.ok ? hashApprovalPreview({ output, reopenTarget: reopenTarget.branch }) : outputHash(output);
      return { output, check, change, hash, reopenTarget };
    }
    if (output.branchAction.action !== "close") return { output, check, change, hash: outputHash(output) };
    // A closed branch's name can be reused while the preview is open. Bind the exact
    // model and branch to the preview and keep that identity through the approval prompt.
    const model = run.slice.modelId;
    const closeTarget = run.branchesAvailable
      ? resolveCloseTarget(run.branches ?? [], output.branchAction.target, parseBranchModelId(model)?.baseModelId ?? model)
      : { ok: false as const, message: NO_BRANCHES_MESSAGE };
    const hash = closeTarget.ok ? hashApprovalPreview({ output, closeTarget: closeTarget.branch.modelId }) : outputHash(output);
    return { output, check, change, hash, closeTarget };
  }
  const refused = refusedBatch(check);
  if (refused) return { refused: refused.message, next: refused.next, kernel_code: refused.kernel_code, element_ids: refused.element_ids };
  placement = await reportPlacement?.();
  let clashes = await reportClashes?.();
  if (!clashes && clashOptions && output.kind === "edits" && output.steps === 0 && (clashOptions.scope === "all" || clashOptions.scope === "level")) {
    let model = run.head;
    if (run.readSurfaces && (!clashOptions.types?.length || clashOptions.types.includes("junctions"))) {
      model = (await run.readSurfaces(run.head, elementValues(run.head.elements), { includeSlabSubjects: false, reportLevel: clashOptions.level })).model;
    }
    const linkedForClashes = await resolveClashLinkedSources();
    clashes = await oneClashCheckAtATime(() => inTurns(withKept(run.head, clashReportSteps(model, { ...clashOptions, linkedUnread: clashUnread }, [], run.head, linkedForClashes)), signal));
  }
  let approvalPolicy: ScriptApprovalPolicy | undefined;
  if (clashContext && helpers.approvalPolicy) {
    try {
      approvalPolicy = await helpers.approvalPolicy(clashContext.extra, clashContext.projectId, run.head.modelId);
    } catch (err) {
      // Fail closed: keep the default thresholds if reading host policy fails.
      console.error("[bim-mcp] reading the approval policy failed; using default thresholds", { modelId: run.head.modelId, err });
    }
  }
  const change = timedWork("describe a script's edits", undefined, () => withModelStatePacks(run.head, () => editsChange(run.head, output, run.slice, branchBase, undefined, approvalPolicy)));
  if ("refused" in change) return change;
  // What the discard puts back, by id (#1335): restored elements keep their original ids.
  const reported = discardStep && "after" in change ? withDiscardReport(output, run.head, change.after, change.changedIds, branchBase) : output;
  // Apply rechecks every edit and verifies the saved revision independently.
  // Only preview displays the optional reports. Replaying them on apply would
  // re-run the commands and check the simulated model again, then discard both.
  const checkedEdits = {
    output: reported,
    check,
    change,
    // The commands can stay identical while the storey they reach changes.
    hash: outputHash(reported, change.resolvedStoreys),
  };
  if (clashOptions === undefined) return checkedEdits;
  // WS-5 automatic self-clash guard: when the script creates/edits runs or parts, surface any hard self-clashes automatically.
  let selfClashes: SelfClashReport | undefined;
  try {
    const sc = await oneClashCheckAtATime(() => inTurns(withKept(run.head, selfClashStepsOnModel(change.after, change.changedIds)), signal));
    if (sc.scopeWarning || (sc.evaluated && sc.total > 0)) selfClashes = sc;
  } catch {
    signal?.throwIfAborted();
    // Non-fatal preview enrichment; core checkScriptOutput already validated the edits.
  }
  // WS-6 low-token governance impacts: surface impacted prior decisions & linked detail views on preview.
  let governance: ScriptImpactReport | undefined;
  try {
    const gov = timedWork("find what a script's edits affect", undefined, () => analyzeScriptOutputImpacts(run.head, output, run.slice.features));
    if (gov.decisionImpacts.length > 0 || gov.detailImpacts.length > 0) governance = gov;
  } catch {
    // Non-fatal preview enrichment.
  }
  return {
    ...checkedEdits,
    ...(clashes ? { clashes } : {}),
    ...(placement ? { placement } : {}),
    ...(clashLinkedNote ? { linkedNote: clashLinkedNote } : {}),
    ...(selfClashes ? { selfClashes } : {}),
    ...(governance ? { governance } : {}),
  };
}

/** Loads the part geometry engine for pictures and checks (once per process); without it the checks still run, say there is no picture and mark findings on modeled parts approximate. */
async function drawingEngine(helpers: ScriptToolHost): Promise<void> {
  try {
    if (helpers.drawingEngine) await helpers.drawingEngine();
    else await (await import("@permitzip/bim-editor/contracts/bim/part-geometry")).initPartGeometry();
  } catch (err) {
    console.error("[mcp:bim-scripts] the part geometry engine didn't load; checks run without part pictures and read modeled parts as their feature boxes", err);
  }
}

/**
 * A stopped run as an agent reads it. The script's id rides along: a mistake
 * in the script is fixed by a replacement, and a fault of the script machine
 * (not the script's) is run once more by the id, never rewritten.
 */
function blockingDecisionsFromRefusal(message: string, head?: ModelState, includePrivateNotes = false) {
  if (!head || !/Strict provenance enforcement refused/i.test(message)) return undefined;
  const ids = [...message.matchAll(/"([a-zA-Z0-9._:-]+)"/g)].map((m) => m[1]).filter((id): id is string => Boolean(id));
  const seen = new Set<string>();
  const out: Array<{
    readonly id: string;
    readonly subjectId: string;
    readonly key: string;
    readonly title: string;
    readonly decidedBy: string;
    readonly publicNote?: string;
    readonly privateNote?: string;
  }> = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const el = head.elements[id];
    if (!el || !isDeterminationRecord(el)) continue;
    seen.add(id);
    const body = el.determination;
    const note = body.publicNote?.trim();
    const privNote = includePrivateNotes ? body.privateNote?.trim() : undefined;
    out.push({
      id: el.id,
      subjectId: body.subject.kind === "model" || !body.subject.id ? "model" : body.subject.id,
      key: body.key,
      title: body.title?.trim() || `${body.key}: ${String(body.value)}`,
      decidedBy: body.decidedBy,
      ...(note ? { publicNote: note.length > 220 ? `${note.slice(0, 219)}…` : note } : {}),
      ...(privNote ? { privateNote: privNote.length > 220 ? `${privNote.slice(0, 219)}…` : privNote } : {}),
    });
    if (out.length >= 3) break;
  }
  return out.length > 0 ? out : undefined;
}

function blockingDecisionFields(message: string, head?: ModelState, includePrivateNotes = false) {
  const blocking = blockingDecisionsFromRefusal(message, head, includePrivateNotes);
  return blocking
    ? {
        blocking_decisions: blocking,
        guidance: "Review publicNote and confirm with the engineer before changing a locked design basis, or call ctx.decisions.supersede({ determinationId, value, reasoning, publicNote, decidedBy }) in the script.",
      }
    : {};
}

function stoppedBody(
  stopped: Extract<ScriptRunResult, { ok: false }>,
  repeated: boolean,
  scriptId?: string,
  head?: ModelState,
  includePrivateNotes = false,
  source?: string,
) {
  const cap = stopped.code.startsWith("cap_");
  const machine = stopped.code === "runner_error";
  const words = runFailureWords(stopped, RUNNER_CONTRACT);
  const errLine = !machine && source ? (extractErrorLineNumber(words) ?? extractErrorLineNumber(stopped.message)) : null;
  const excerpt = errLine !== null && source ? buildLineExcerpt(source, errLine) : null;
  return {
    status: "stopped",
    code: stopped.code,
    message: clip(words),
    ...(excerpt ? { excerpt } : {}),
    ...(stopped.code === "step_refused" ? { kernel_code: stopped.kernel_code, ...cappedElementIds(stopped.element_ids) } : {}),
    ...blockingDecisionFields(words, head, includePrivateNotes),
    ...(cap ? { retry: "Change the script or its values first; this exact run will stop the same way and is not run again in this thread." } : {}),
    ...(repeated ? { not_run: true } : {}),
    ...(scriptId && machine ? { script_id: scriptId, retry_with: `script: { id: "${scriptId}" }` } : idPart(scriptId, true)),
    ...(!machine && scriptId && excerpt ? { fix_hint: inspectHint(scriptId) } : {}),
    ...nextField(stopped.code === "step_refused" ? kernelRefusalNext(stopped.kernel_code, stopped.element_ids, stopped.repair) : undefined, !machine && scriptId && excerpt && errLine !== null ? scriptLinesNext(scriptId, errLine) : undefined),
    nothing_changed: true,
  };
}

/** A preview is advisory. Compare only explicit Main tombstones, since a
 * sheet absent on Main can legitimately have been created on this branch. */
async function rebaseMarkupWarning(helpers: ScriptToolHelpers, extra: unknown, projectId: string, run: RunOnModel): Promise<string | undefined> {
  const branch = run.branchRef;
  if (!branch) return undefined;
  const existing = orphanedMarkups(run.head, "whole-model");
  const previous = markupOwnerWarning(existing);
  const excluded = new Set(existing.map(finding => finding.markupId));
  const combine = (warning: string) => previous ? previous + " " + warning : warning;
  const marks = elementsOfKind(run.head.elements, "drawing_item").filter(item => !item.deleted && item.shape === "markup" && !excluded.has(item.id));
  if (!marks.length) return previous || undefined;
  const unknown = "Could not compare markup owners with Main. Run markups.orphaned(ctx) after rebasing.";
  try {
    return await helpers.withModel(extra, { project_id: projectId, model_id: branch.baseModelId, branch: "main" }, async session => {
      const main = session.model();
      if (main.modelId !== branch.baseModelId) return combine(unknown);
      const affected = marks.filter(item => {
        const owner = main.elements[item.ownerId];
        return owner?.kind === "sheet" && owner.deleted;
      });
      const first = affected[0];
      if (!first) return previous || undefined;
      return combine(`Main Rev ${main.revision} retired sheet ${first.ownerId}. Check ${first.id} (${first.markup?.status ?? "open"}) before rebasing. Markups at risk of being omitted: ${affected.length}.`);
    });
  } catch {
    return combine(unknown);
  }
}

function validateBranchActionLive(action: ScriptBranchAction, run: RunOnModel, { closeTarget, reopenTarget, createSource, approveMergeTarget }: Checked, host: ScriptToolHelpers): string | null {
  if (host.branchWriteRefusal && action.action !== "checkout") return host.branchWriteRefusal;
  if (action.action === "pull_comment") {
    const pull = run.slice.pullRequests?.find(p => p.id === action.id);
    if (!host.pullRequests || run.slice.reads.pullRequests !== action.id || !pull?.canComment) return "Open an accessible pull request before commenting.";
    if (pull.version !== action.version) return "The discussion changed. Preview your comment again.";
    if (action.purpose === "request_review" && pull.status !== "open") return "Choose a pull request ready for review.";
    if (action.purpose === "finding" && !action.anchor) return "Anchor the finding to the reviewed revision.";
    if (action.threadId && (action.purpose || action.anchor || !pull.threads.some(t => t.id === action.threadId && !t.resolved))) return "Reply to one open thread without changing its anchor.";
    if (action.anchor && action.anchor.revision !== pull.branchHead) return "The anchor must name the reviewed branch revision.";
    return null;
  }
  if (!run.branchesAvailable) return NO_BRANCHES_MESSAGE;
  const known = run.branches ?? [];
  if (action.action === "create") {
    const duplicate = known.find((b) => branchAcceptsEdits(b.state) && b.name.toLowerCase() === action.name.toLowerCase());
    if (duplicate) {
      return `A branch named "${duplicate.name}" (${duplicate.branchId}) is already open. Choose another name or check it out with branches.checkout(ctx, { target: "${duplicate.branchId}" }).`;
    }
    if (createSource) {
      if (!createSource.ok) return createSource.message;
      // Only the model server knows another branch's head and available history.
      if (createSource.branchId !== (run.branchRef?.branchId ?? null)) return null;
    }
    if (action.fromRevision !== undefined && action.fromRevision > run.slice.revision) {
      return `fromRevision (${action.fromRevision}) is newer than the current revision (${run.slice.revision}).`;
    }
    return null;
  }
  if (action.action === "checkout") {
    const resolved = resolveBranchTarget(known, action.target);
    if (!resolved.ok) return resolved.message;
    if (resolved.branch && !branchAcceptsEdits(resolved.branch.state)) {
      return `Branch "${resolved.branch.name}" (${resolved.branch.branchId}) is ${resolved.branch.state} and cannot be checked out for edits.`;
    }
    return null;
  }
  if (action.action === "reopen") {
    if (!run.branchReopenAvailable) return "This model server does not support reopening closed branches.";
    if (run.branchRef || run.branch) return "Run branches.reopen on Main.";
    return reopenTarget?.ok ? null : reopenTarget?.message ?? NO_BRANCHES_MESSAGE;
  }
  if (action.action === "close") return closeTarget?.ok ? null : closeTarget?.message ?? NO_BRANCHES_MESSAGE;
  if (action.action === "approve_merge") {
    return approveMergeTarget?.ok ? null : approveMergeTarget?.message ?? NO_BRANCHES_MESSAGE;
  }
  if (action.action === "merge_into") {
    const resolved = resolveMergeIntoTargets(known, run.branchRef ?? null, action.source, action.target);
    return resolved.ok ? null : resolved.message;
  }
  if (action.action === "reverse_merge") {
    if (run.reverseMergeAvailable === false) return REVERSE_MERGE_UNAVAILABLE_WORDS;
    return null;
  }
  if (action.action === "rebase") {
    const current = run.branchRef ?? null;
    if (!current) return "Main has no parent to rebase onto. Create or switch to an open hosted branch first.";
    if (!branchAcceptsEdits(current.state)) return `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be rebased.`;
    const listed = known.find((b) => b.baseModelId === current.baseModelId && b.branchId === current.branchId) ?? current;
    if (action.onto === "main" && !parentLineMergedIntoMain(listed, known)) return REBASE_ONTO_MAIN_NESTED_WORDS;
    return rebaseChildRefusal(current, known);
  }
  if (action.action === "rebase_from_main") {
    const current = run.branchRef ?? null;
    if (!current) {
      return "Cannot rebase Main onto Main. Create or switch to an open hosted branch first.";
    }
    if (!branchAcceptsEdits(current.state)) {
      return `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be rebased.`;
    }
    return rebaseChildRefusal(current, known);
  }
  const current = run.branchRef ?? null;
  if (!current) {
    return "Cannot propose a merge from Main. Create or switch to a hosted branch first.";
  }
  // The editor's check: a branch session without merge reviews can't take a proposal, so none is claimed.
  if (run.mergeAvailable === false) return MERGE_REVIEWS_UNAVAILABLE_MESSAGE;
  if (!branchAcceptsEdits(current.state)) {
    return `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be proposed for merge.`;
  }
  if (!host.branchProposalRefusal) return null;
  const branch = known.find((b) => b.modelId === current.modelId);
  return host.branchProposalRefusal(branch?.name ?? current.name, proposalParentName(branch, known));
}

// A directly shared copy may be absent from the list. The welcome ref alone cannot establish its parent.
function proposalParentName(source: BranchRef | undefined, visible: readonly BranchRef[]): string | undefined {
  if (!source) return undefined;
  return source.parentBranchId ? visible.find(b => b.branchId === source.parentBranchId)?.name : "Main";
}

function branchActionApprovalSummary(modelId: string, action: ScriptBranchAction, run: RunOnModel, closing?: BranchRef, extra?: string, destination?: string): string {
  const current = run.branchRef;
  if (action.action === "pull_comment") {
    const target = action.purpose === "request_review" ? "request review from the assigned reviewers"
      : action.purpose === "finding" ? "record a finding on " + canonicalJson(action.anchor)
      : action.threadId ? "reply to thread " + action.threadId
      : action.anchor ? "comment on " + canonicalJson(action.anchor) : "start a thread";
    const attachment = action.image ? " with one attached picture" : "";
    return `${target} on model pull request ${action.id} (version ${action.version}) as the assistant${attachment} with this text: ${JSON.stringify(action.body)}`;
  }
  if (action.action === "merge_into") {
    const group = action.resolutions?.find(r => "elementIds" in r);
    const count = group?.elementIds.length ?? 0;
    const keep = group ? `. Keep ${count} listed target ${count === 1 ? "record" : "records"} and accept the whole source revision. Omitted changes will not return in the next merge` : "";
    const ids = action.includeIds;
    const selection = ids ? `${ids.length} selected ${ids.length === 1 ? "element" : "elements"} (${ids.slice(0, 5).map(id => JSON.stringify(id)).join(", ")}${ids.length > 5 ? ", …" : ""}) from ` : "";
    return `merge ${selection}branch ${action.source ? `"${action.source}"` : current ? `"${current.name}" (${current.branchId})` : "(current)"} into branch "${action.target}" on model ${modelId} as one revision on that branch${action.closeSource ? " and close the source branch, keeping its history" : ""} (Main is not changed)${keep}${extra ? `: ${extra}` : ""}${action.summary ? `. Note: ${action.summary}` : ""}`;
  }
  if (action.action === "create") {
    return `create hosted branch "${action.name}" on model ${modelId}${action.from !== undefined ? ` from ${action.from.toLowerCase() === "main" ? "Main" : `branch "${action.from}"`}` : ""}${action.fromRevision !== undefined ? ` at Rev ${action.fromRevision}` : ""}`;
  }
  if (action.action === "rebase") {
    const resCount = action.resolutions?.length ?? 0;
    const name = current ? `"${current.name}" (${current.branchId})` : "current branch";
    return `pull the ${action.onto === "main" ? "Main" : "parent's"} latest changes into branch ${name} on model ${modelId}${resCount > 0 ? ` with ${resCount} conflict resolution${resCount === 1 ? "" : "s"}` : ""}${action.summary ? `: ${action.summary}` : ""}`;
  }
  if (action.action === "checkout") {
    return action.target.toLowerCase() === "main"
      ? `switch active branch to Main on model ${modelId}`
      : `switch active branch to "${action.target}" on model ${modelId}`;
  }
  if (action.action === "reopen") {
    return `reopen branch "${closing?.name ?? action.target}" (${action.target}) on model ${modelId} with its saved history and restore edit access`;
  }
  if (action.action === "close") {
    return `close hosted branch "${closing?.name ?? action.target}" (${action.target}) on model ${modelId} (it keeps its history and becomes read-only; nothing is deleted)${action.reason ? `: ${action.reason}` : ""}`;
  }
  if (action.action === "approve_merge") {
    const targetName = closing ? `"${closing.name}" (${closing.branchId})` : action.branch ? `"${action.branch}"` : current ? `"${current.name}" (${current.branchId})` : "current branch";
    const into = destination ? ` into ${destination === "Main" ? "Main" : `"${destination}"`}` : "";
    return `approve and merge hosted branch ${targetName}${into} on model ${modelId}${extra ? ` (${extra})` : ""}${action.note ? `. Note: ${action.note}` : ""}`;
  }
  if (action.action === "reverse_merge") {
    return `start a proposed reversal branch for merge Rev ${action.revision} on model ${modelId}${action.name ? ` named "${action.name}"` : ""}${extra ? ` (${extra})` : ""} (Main stays unchanged until reviewed and approved)${action.summary ? `. Note: ${action.summary}` : ""}`;
  }
  const name = current ? `"${current.name}" (${current.branchId})` : "current branch";
  if (action.action === "rebase_from_main") {
    const resCount = action.resolutions?.length ?? 0;
    const resNote = resCount > 0 ? ` with ${resCount} conflict resolution${resCount === 1 ? "" : "s"}` : "";
    return `pull/rebase latest Main updates into branch ${name} on model ${modelId}${resNote}${action.summary ? `: ${action.summary}` : ""}`;
  }
  const visible = run.branches ?? [];
  const parent = proposalParentName(visible.find(b => b.modelId === current?.modelId), visible);
  const dest = destination
    ? (destination === "Main" ? "Main" : `"${destination}"`)
    : action.target
      ? (action.target.toLowerCase() === "main" ? "Main" : `"${action.target}"`)
      : (parent ?? "its parent");
  return `save a proposal to merge branch ${name} into ${dest} on model ${modelId}${extra ? ` (${extra})` : ""}${action.summary ? `: ${action.summary}` : ""}`;
}

/** The script names branches. Only the model server's preview knows which copies and revisions it would merge. */
function mergePreviewHash(outputHash: string, merge: Extract<AgentBranchResult, { status: "merge_into" }>["result"]): string {
  return hashApprovalPreview({
    outputHash,
    source: merge.source.modelId, sourceHead: merge.sourceHead, sourceStart: branchStartOf(merge.source, [merge.source]),
    target: merge.target.modelId, targetHead: merge.targetHead, targetStart: merge.targetStart ?? branchStartOf(merge.target, [merge.target]),
  });
}

function reverseMergePreviewHash(outputHash: string, rev: Extract<AgentBranchResult, { status: "reverse_merge" }>["result"]): string {
  return hashApprovalPreview({
    outputHash,
    revision: rev.target.revision,
    mainHead: rev.mainHead,
    creates: rev.creates,
    edits: rev.edits,
    deletes: rev.deletes,
    settings: rev.changedSettingsKeys ?? [],
  });
}

function reverseMergeWords(r: Extract<AgentBranchResult, { status: "reverse_merge" }>["result"]): string {
  const src = r.sourceBranchName ? `"${r.sourceBranchName}" ` : "";
  const kept = r.keptLaterRevisions.length > 0 ? `, keeping ${r.keptLaterRevisions.length} later revision${r.keptLaterRevisions.length === 1 ? "" : "s"}` : "";
  return `${src}merge Rev ${r.target.revision} at Main Rev ${r.mainHead}: ${r.deletes.length} removed, ${r.edits.length} reverted, ${r.creates.length} restored${kept}`;
}

export function reverseMergeFields(r: Extract<AgentBranchResult, { status: "reverse_merge" }>["result"]) {
  const cut = <T>(name: string, list: readonly T[], shown: number): Record<string, unknown> =>
    list.length <= shown ? { [name]: list } : { [name]: list.slice(0, shown), [`${name}_count`]: list.length };
  return {
    reverse_merge: {
      status: r.status,
      target: {
        revision: r.target.revision,
        ...(r.target.sourceBranchId ? { source_branch_id: r.target.sourceBranchId } : {}),
        ...(r.sourceBranchName ? { source_branch_name: r.sourceBranchName } : {}),
        ...(r.target.sourceRevision !== undefined ? { source_revision: r.target.sourceRevision } : {}),
        label: r.target.label,
        actor_name: r.target.actorName,
        committed_at: r.target.committedAt,
      },
      main_head: r.mainHead,
      ...(r.branch ? { branch: { id: r.branch.branchId, name: r.branch.name, model_id: r.branch.modelId, state: r.branch.state, base_revision: r.branch.baseRevision } } : {}),
      ...(r.branchHead !== undefined ? { branch_head: r.branchHead } : {}),
      ...cut("creates", r.creates, MERGE_INTO_IDS_SHOWN),
      ...cut("edits", r.edits, MERGE_INTO_IDS_SHOWN),
      ...cut("deletes", r.deletes, MERGE_INTO_IDS_SHOWN),
      ...cut("auto_merged_ids", r.autoMergedIds, MERGE_INTO_IDS_SHOWN),
      ...(r.connectionCounts ? { connection_counts: r.connectionCounts } : {}),
      ...(r.changedSettingsKeys?.length ? { changed_settings_keys: r.changedSettingsKeys } : {}),
      ...mergeConflictFields(r.conflicts),
      kept_later_revisions: r.keptLaterRevisions.slice(0, MERGE_INTO_IDS_SHOWN).map((k) => ({
        revision: k.revision,
        actor_name: k.actorName,
        committed_at: k.committedAt,
        summary: k.summary,
        element_count: k.elementCount,
        changed_ids: k.changedIds,
      })),
      ...(r.keptLaterRevisions.length > MERGE_INTO_IDS_SHOWN ? { kept_later_revisions_count: r.keptLaterRevisions.length } : {}),
    },
  };
}

/** Plain words for a branch-to-branch merge preview: what lands and what stops it. */
function mergeIntoWords(r: Extract<AgentBranchResult, { status: "merge_into" }>["result"]): string {
  const connections = r.connectionCounts ? `, connections added ${r.connectionCounts.added}, connections removed ${r.connectionCounts.removed}` : "";
  return `${r.creates.length} new, ${r.edits.length} changed, ${r.deletes.length} removed${connections}${r.conflicts.length > 0 ? `, ${r.conflicts.length} conflict${r.conflicts.length === 1 ? "" : "s"}` : ""}${r.notDeleted?.length ? `, ${r.notDeleted.length} deleted on the source but left on the target` : ""} (from ${r.base.kind === "fork" ? "the fork point" : "the last merge"}, source Rev ${r.sourceHead}, target Rev ${r.targetHead})`;
}

/** Ids a merge answer lists per list (creates, edits, deletes, auto-merged) before it counts the rest (#1402). */
export const MERGE_INTO_IDS_SHOWN = 50;
/** Conflicts a merge answer lists before it counts the rest; each keeps its ids, fields and words. */
export const MERGE_INTO_CONFLICTS_SHOWN = 25;

/**
 * The merge preview body fields an agent and a person read. A merge of a
 * whole building names thousands of ids: each list keeps its first
 * MERGE_INTO_IDS_SHOWN and adds `<list>_count` with the total, so the answer
 * stays a few KB. A small merge answers exactly as before.
 */
/**
 * Conflicts as a merge or rebase answer lists them: the first
 * MERGE_INTO_CONFLICTS_SHOWN, each summarized by the kernel (ids, kind, name
 * and field paths; a long value as counts and a few ids, never in full).
 */
export function mergeConflictFields(all: readonly MergeConflict[]) {
  const conflicts = summarizeMergeConflicts(all.slice(0, MERGE_INTO_CONFLICTS_SHOWN));
  if (all.length <= conflicts.length) return { conflicts };

  // Multiple conflicts can name one element. A connection may need a model
  // edit, so neither count is the number of resolution entries to submit.
  const ids = new Set<string>();
  const kinds = new Map<string, number>();
  for (const conflict of all) {
    ids.add(conflict.elementId);
    const kind = conflict.kind ?? "unspecified";
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  return {
    conflicts, conflicts_count: all.length, conflict_element_id_count: ids.size,
    conflicts_by_kind: Object.fromEntries(kinds),
  };
}

export function mergeIntoFields(r: Extract<AgentBranchResult, { status: "merge_into" }>["result"]) {
  const cut = <T>(name: string, list: readonly T[], shown: number): Record<string, unknown> =>
    list.length <= shown ? { [name]: list } : { [name]: list.slice(0, shown), [`${name}_count`]: list.length };
  const conflicts = r.conflicts.slice(0, MERGE_INTO_CONFLICTS_SHOWN);
  const hint = conflicts.length < r.conflicts.length
    ? "Counts cover all conflicts. Review the records on both branches and preview again after resolving the conflicts shown."
    : "Inspect the affected records on the source and target branches.";
  const truncated = r.creates.length > MERGE_INTO_IDS_SHOWN || r.edits.length > MERGE_INTO_IDS_SHOWN ||
    r.deletes.length > MERGE_INTO_IDS_SHOWN || r.autoMergedIds.length > MERGE_INTO_IDS_SHOWN || (r.resolutions?.length ?? 0) > MERGE_INTO_IDS_SHOWN ||
    (r.notDeleted?.length ?? 0) > MERGE_INTO_IDS_SHOWN ||
    conflicts.length < r.conflicts.length || conflicts.some((c) => (c.dependentIds?.length ?? 0) > MERGE_INTO_IDS_SHOWN);
  return {
    merge_into: {
      status: r.status,
      source: { id: r.source.branchId, name: r.source.name, state: r.source.state },
      target: { id: r.target.branchId, name: r.target.name, state: r.target.state },
      base: r.base,
      source_head: r.sourceHead,
      target_head: r.targetHead,
      ...cut("creates", r.creates, MERGE_INTO_IDS_SHOWN),
      ...cut("edits", r.edits, MERGE_INTO_IDS_SHOWN),
      ...cut("deletes", r.deletes, MERGE_INTO_IDS_SHOWN),
      ...cut("auto_merged_ids", r.autoMergedIds, MERGE_INTO_IDS_SHOWN),
      ...(r.connectionCounts ? { connection_counts: r.connectionCounts } : {}),
      ...mergeConflictFields(r.conflicts),
      // Records the source deleted that the target keeps, because its history can't show where it got them.
      ...(r.notDeleted?.length ? cut("not_deleted", r.notDeleted, MERGE_INTO_IDS_SHOWN) : {}),
      ...(r.checkCutShort ? { check_cut_short: true } : {}),
      // What each supplied resolution did: applied, not_applied (words say why) or unmatched (no such id in this merge).
      ...(r.resolutions && r.resolutions.length > 0 ? cut("resolutions", r.resolutions, MERGE_INTO_IDS_SHOWN) : {}),
      ...(truncated ? { ids_truncated: true, ids_hint: `Showing up to ${MERGE_INTO_IDS_SHOWN} ids per list and ${MERGE_INTO_CONFLICTS_SHOWN} conflicts. See <list>_count or dependentIdCount for totals. ${hint}` } : {}),
      ...(r.revision !== undefined ? { revision: r.revision } : {}),
      ...(r.sourceClosed ? { source_closed: true } : {}),
    },
  };
}

/** Branches whose work a branch carries (merged into it, recorded on its own history), for the proposeMerge approval. */
async function carriedBranchNames(session: { request: AgentSession["request"]; branch(): BranchRef | null; branchesAvailable(): boolean }): Promise<string[]> {
  const current = session.branch();
  if (!current || !session.branchesAvailable()) return [];
  try {
    const [log, list] = await Promise.all([session.request({ type: "history_log", limit: 200, includeBranches: true }), listSessionBranches(session)]);
    if (log.type !== "history_log_result") return [];
    const ids = new Set((log.branchCommits[current.branchId] ?? []).map((c) => c.mergedFromBranchId).filter((id): id is string => id !== undefined && id !== current.branchId));
    return [...ids].map((id) => list.find((b) => b.branchId === id)?.name ?? id);
  } catch {
    return [];
  }
}

/** The script names a branch. Only the host's merge planner knows the exact revisions, digests, and open review pinned for approval. */
function approveMergePreviewHash(outputHash: string, plan: BranchMergePlan): string {
  return hashApprovalPreview({
    outputHash,
    branchId: plan.branchId,
    targetId: plan.targetId ?? null,
    baseRevision: plan.baseRevision,
    branchHead: plan.branchHead,
    targetHead: plan.targetHead,
    digests: plan.parts.map((p) => p.deltaDigest),
    ...(plan.proposalId ? { proposalId: plan.proposalId } : {}),
    ...(plan.pull ? { pull: plan.pull } : {}),
  });
}

/** Plain words for a planned approval-gated branch merge: both heads, parts, and whether approval is recorded on apply. */
function approveMergePlanWords(p: BranchMergePlan): string {
  const parts = p.parts.map((x) => `${x.discipline}: ${plural(x.elementIds.length, "element")}`).join(", ");
  return `“${p.branchName}” at Rev ${p.branchHead} into ${p.targetName} at Rev ${p.targetHead}: ${plural(p.parts.length, "part")} (${parts})` +
    (p.proposalId ? `; proposal ${p.proposalId}` : "") +
    (p.pull ? ` at discussion version ${p.pull.version}` : "") +
    (p.recordsApproval ? "; records your approval and lands the merge" : "; lands the approved merge");
}

type PlannedBranchMerge = Extract<BranchMergePlanResult, { status: "planned" }>;

function approveMergePlanFields({ plan: p, checkResults, left }: PlannedBranchMerge) {
  return {
    merge: {
      branch: { id: p.branchId, name: p.branchName },
      target: { id: p.targetId ?? null, name: p.targetName },
      base_revision: p.baseRevision,
      branch_head: p.branchHead,
      target_head: p.targetHead,
      parts: p.parts.slice(0, PROPOSAL_ITEMS_SHOWN).map((x) => ({ discipline: x.discipline, element_count: x.elementIds.length, delta_digest: x.deltaDigest })),
      ...(p.parts.length > PROPOSAL_ITEMS_SHOWN ? { parts_count: p.parts.length } : {}),
      conflicts: p.conflicts.slice(0, PROPOSAL_ITEMS_SHOWN),
      ...(p.conflicts.length > PROPOSAL_ITEMS_SHOWN ? { conflicts_count: p.conflicts.length } : {}),
      ...(left?.notDeleted?.length ? { not_deleted: left.notDeleted, ...(left.notDeletedCount ? { not_deleted_count: left.notDeletedCount } : {}) } : {}),
      ...(left?.checkCutShort ? { check_cut_short: true } : {}),
      ...(p.proposalId ? { proposal_id: p.proposalId } : {}),
      ...(p.pull ? { pull_version: p.pull.version } : {}),
      ...(p.recordsApproval !== undefined ? { records_approval: p.recordsApproval } : {}),
      ...(p.checksWords ? { checks: p.checksWords } : {}),
      ...(checkResults !== undefined ? { check_results: checkResults } : {}),
    },
  };
}

/** The host's read-only plan for `branches.approveMerge` (never mutates Main, the branch, or approval records). */
async function planBranchMerge(
  helpers: ScriptToolHelpers,
  extra: unknown,
  projectId: string,
  branchModelIdTarget: string,
  branchId: string,
  userId: string,
  proposalId?: string,
): Promise<BranchMergePlanResult> {
  const actions = await helpers.branches?.(extra as Extra, projectId);
  const plan = actions?.planMerge?.bind(actions);
  if (!plan) return { status: "refused", message: MERGE_EXECUTION_UNAVAILABLE_MESSAGE };
  return duringBranchChecks(() =>
    helpers.withModel(extra, { project_id: projectId, model_id: branchModelIdTarget }, async (session) => {
      if (!session.branchesAvailable()) return { status: "refused" as const, message: NO_BRANCHES_MESSAGE };
      if (!session.mergeAvailable()) return { status: "refused" as const, message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
      return plan({ session, branchId, userId, ...(proposalId ? { proposalId } : {}) });
    }),
  );
}

/** The host's plan for a proposal from the target's branch (nothing saved), or null for a host that plans none. */
async function planBranchProposal(helpers: ScriptToolHelpers, extra: unknown, projectId: string, target: ModelArgs, pinSessionRevision = true, destination?: string): Promise<BranchProposalPlanResult | null> {
  const actions = await helpers.branches?.(extra as Extra, projectId);
  const plan = actions?.planProposal?.bind(actions);
  if (!plan) return null;
  const planned = await duringBranchChecks(() => helpers.withModel(extra, target, (session) => plan({ session, ...(destination !== undefined ? { target: destination } : {}) })));
  if (pinSessionRevision && planned.status === "planned") {
    const { branchHead } = planned.plan;
    pinRunFreshness((reader) => helpers.withModel(reader, target, async (session) => session.model().revision === branchHead), "revision");
  }
  return planned;
}

// A reconnect can read the render receipt. Keep the script's report, images and preview local to the caller.
const renderReceipt = Symbol("render receipt");
type RenderReceipt = { files: readonly ScriptExportedFile[]; note?: string };

/** The caller has resolved the script and its target again. Share only matching presentation or sheet PDF receipts. */
async function checkedRender(
  helpers: ScriptToolHelpers, extra: unknown, target: ModelArgs, run: RunOnModel, callerId: string,
  retry: { args: unknown; requests: readonly ScriptExportRequest[]; startedAt: number; poll?: z.infer<typeof resumeRender> } | null,
  write: () => Promise<readonly ScriptExportedFile[]>,
): Promise<{ receipt: RenderReceipt; runId?: string } | { answer: ToolResult }> {
  const resume = helpers.applyResume;
  if (!retry || !resume?.scopeId || !resume.renders) return { receipt: { files: await write() } };
  const access = scriptLandingAccess(run, callerId);
  // Rebuild the complete original identity. A named poll only reads a retained
  // receipt. It cannot use a revision supplied by the caller to start a render.
  const revision = retry.poll?.revision ?? run.head.revision;
  const key = createHash("sha384").update(canonicalJson({
    kind: "render", grant: resume.scopeId, access, args: retry.args, requests: retry.requests,
    revision, linked: run.linkedRevisions ?? [],
  })).digest("hex");
  const answer = await resume.renders.answer({
    ...(retry.poll ? { pendingRenderId: retry.poll.run_id } : {}),
    key, callerId, extra, modelId: target.model_id, left: callerLeft(helpers, extra), elapsedMs: Date.now() - retry.startedAt,
    stillAllowed: async original => !!original && await canReplayLanding(helpers, extra, target, original) === true,
    work: async () => {
      pinApplyAccess(access);
      // The shared ledger has its own call context. Preserve the original question sources even
      // when a later poll can only read a partial list and asks for the same picture.
      if (run.slice.branchQuestions) pinApplyLines(quotedLines(run.slice.branchQuestions.questions, run.branch ?? MAIN_LINE_ID));
      let receipt: RenderReceipt;
      try {
        receipt = { files: await write() };
      } catch (err) {
        receipt = { files: [], note: `File export failed: ${err instanceof Error ? err.message : String(err)}` };
      }
      return { ...json({ status: "reported" }), [renderReceipt]: receipt };
    },
  });
  const first = answer.content[0];
  const body = first?.type === "text" ? answerFields(first.text) : null;
  const runId = body?.run_id;
  if (!(renderReceipt in answer)) {
    if (body?.status !== "pending" || typeof runId !== "string") return { answer };
    return { answer: json({
      ...body, resume_render: { run_id: runId, revision },
      next: "To collect this export once, repeat the same bim_run_script arguments and add the returned resume_render object. This also works after a save if the export requests still match. Without it, a changed revision starts a new export.",
    }) };
  }
  return { receipt: answer[renderReceipt] as RenderReceipt, ...(typeof runId === "string" ? { runId } : {}) };
}

// Only the ledger sees this value. A pending reply sent over the transport carries no comparison.
const comparison = Symbol("branch comparison");

/** A grant may reconnect for the comparison of a concrete branch. Keep the script, its report, images and
 * apply instructions on the calling session. Every poll ran the script and resolved its branch again. */
async function checkedBranchPreview(
  helpers: ScriptToolHelpers, extra: unknown, target: ModelArgs, run: RunOnModel, callerId: string,
  retry: { args: unknown; hash: string; startedAt: number } | null,
  destination?: string,
): Promise<{ planned: BranchProposalPlanResult | null; runId?: string } | { answer: ToolResult }> {
  const resume = helpers.applyResume;
  if (!retry || !resume?.scopeId || !resume.proposals) {
    return { planned: await planBranchProposal(helpers, extra, target.project_id, target, true, destination) };
  }
  const access = scriptLandingAccess(run, callerId);
  const key = createHash("sha384").update(canonicalJson({
    kind: "proposal", grant: resume.scopeId, access, args: retry.args, output: retry.hash,
    revision: run.slice.revision, branchName: run.branchRef?.name, baseRevision: run.branchRef?.baseRevision,
    ...(destination !== undefined ? { destination } : {}),
  })).digest("hex");
  const answer = await resume.proposals.ledger.answer({
    key, callerId, extra, modelId: target.model_id, left: callerLeft(helpers, extra), elapsedMs: Date.now() - retry.startedAt,
    stillAllowed: async original => !!original && await canReplayLanding(helpers, extra, target, original) === true,
    work: async () => {
      pinApplyAccess(access);
      const planned = await planBranchProposal(helpers, extra, target.project_id, target, false, destination);
      return { ...json({ status: "checked" }), [comparison]: planned };
    },
  });
  if (!(comparison in answer)) return { answer };
  const planned = answer[comparison] as BranchProposalPlanResult | null;
  const first = answer.content[0];
  const runId = first?.type === "text" && answerFields(first.text)?.run_id;
  if (typeof runId !== "string") return { planned };
  // The caller may have lost edit access, or the destination or discussion moved after the checks ended.
  if (planned?.status !== "planned" || !await resume.proposals.current(access.modelId, planned.plan).catch(() => false)) {
    return { runId, planned: { status: "refused", message: "The comparison could not be verified. Check branch access and preview the proposal again." } };
  }
  return { planned, runId };
}

/** Parts and conflicts a proposal preview lists before it counts the rest. */
export const PROPOSAL_ITEMS_SHOWN = 25;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Plain words for a planned proposal: both heads, what each part changes and what still blocks the merge. */
function proposalPlanWords(p: BranchProposalPlan): string {
  const parts = p.parts.map((x) => `${x.discipline}: ${plural(x.elementIds.length, "element")}`).join(", ");
  return `“${p.branchName}” at Rev ${p.branchHead} into ${p.targetName} at Rev ${p.targetHead}: ${plural(p.parts.length, "part")} (${parts})` +
    (p.conflicts.length ? `, ${plural(p.conflicts.length, "conflict")} to resolve on the branch before it can merge` : "") +
    (p.pull ? `; refresh pull request ${p.pull.id} at discussion version ${p.pull.version}, keeping its title, body and threads` :
      p.refreshes ? `; it replaces your open proposal ${p.refreshes}` : "");
}

type PlannedProposal = Extract<BranchProposalPlanResult, { status: "planned" }>;

function proposalPlanFields({ plan: p, checkResults, left }: PlannedProposal) {
  return {
    proposal: {
      branch: { id: p.branchId, name: p.branchName },
      target: p.targetName,
      base_revision: p.baseRevision,
      branch_head: p.branchHead,
      target_head: p.targetHead,
      parts: p.parts.slice(0, PROPOSAL_ITEMS_SHOWN).map((x) => ({ discipline: x.discipline, element_count: x.elementIds.length, delta_digest: x.deltaDigest })),
      ...(p.parts.length > PROPOSAL_ITEMS_SHOWN ? { parts_count: p.parts.length } : {}),
      conflicts: p.conflicts.slice(0, PROPOSAL_ITEMS_SHOWN),
      ...(p.conflicts.length > PROPOSAL_ITEMS_SHOWN ? { conflicts_count: p.conflicts.length } : {}),
      // Records the branch deleted that merging leaves, because the history can't show where the target got them.
      ...(left?.notDeleted?.length ? { not_deleted: left.notDeleted, ...(left.notDeletedCount ? { not_deleted_count: left.notDeletedCount } : {}) } : {}),
      ...(left?.checkCutShort ? { check_cut_short: true } : {}),
      ...(p.refreshes ? { refreshes: p.refreshes } : {}),
      ...(p.pull ? { pull_version: p.pull.version } : {}),
      ...(p.checksWords ? { checks: p.checksWords } : {}),
      check_results: checkResults ?? null,
    },
  };
}

const STALE_BASE_GUIDANCE =
  "Use branches.create(name) and then pass that branch to bim_run_script to isolate concurrent edits on a branch, or refresh the preview with bim_run_script before retrying.";

/** Only shorten the response. The stale-preview decision sees every conflicting id. */
function conflictFields(ids: readonly string[]) {
  const { element_ids, ...count } = cappedElementIds(ids);
  return { conflicting_element_ids: element_ids, ...count };
}

function staleBaseToolResult(
  expectedRevision: number,
  currentRevision: number,
  modelChanged: boolean,
  extraFields: Record<string, unknown> = {},
): ToolResult {
  const message = modelChanged
    ? `The target model changed after Rev ${expectedRevision} (now Rev ${currentRevision}). ${STALE_BASE_GUIDANCE}`
    : `The target model or revision changed after Rev ${expectedRevision} (now Rev ${currentRevision}). ${STALE_BASE_GUIDANCE}`;
  return json({
    status: "refused",
    code: "stale_base",
    expected_revision: expectedRevision,
    current_revision: currentRevision,
    message,
    next: STALE_BASE_GUIDANCE,
    nothing_changed: true,
    ...extraFields,
  });
}

/** A saved result with the branch rule's note when it landed without asking. */
function withRuleNote(result: ToolResult, approved: { by?: string }): ToolResult {
  if (approved.by === "branch_rule") return withSavedFields(result, { approved_by: "branch_rule", approval_note: BRANCH_RULE_NOTE });
  if (approved.by === "branch_review_rule") return withSavedFields(result, { approved_by: "branch_review_rule", approval_note: BRANCH_REVIEW_RULE_NOTE });
  return result;
}

function withRebasedField(result: ToolResult, rebasedFrom: number | undefined): ToolResult {
  return rebasedFrom === undefined ? result : withSavedFields(result, { rebased_from_revision: rebasedFrom });
}

/** The JSON object a tool answered with, or null when its text isn't one. */
function answerFields(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : null;
  } catch {
    return null;
  }
}

function withSavedFields(result: ToolResult, fields: Record<string, unknown>): ToolResult {
  if (result.isError) return result;
  const first = result.content[0];
  if (!first || first.type !== "text") return result;
  const parsed = answerFields(first.text);
  if (parsed?.status !== "saved") return result;
  return {
    ...result,
    content: [{ type: "text", text: stringifyToolJson({ ...parsed, ...fields }) }, ...result.content.slice(1)],
  };
}

function checkLines(check: OutputCheck, liveProblem?: string | null) {
  if (check.kind === "branch_action") {
    const problems = liveProblem ? [...check.problems, liveProblem] : check.problems;
    return [
      {
        action: check.action.action,
        status: check.ok && !liveProblem ? "checked" : "refused",
        ...(problems.length > 0 ? { problems } : {}),
      },
    ];
  }
  if (check.kind === "part_types") {
    // Types with blocking problems first, then advisory warnings, so a cap never hides one.
    const types = [...check.types].sort(
      (a, b) =>
        Number(b.problems.length > 0) - Number(a.problems.length > 0) ||
        Number(b.warnings.length > 0) - Number(a.warnings.length > 0),
    );
    const { shown, more } = capped(types, MAX_PART_LINES);
    return [
      ...shown.map((t) => {
        const problems = capped(t.problems, MAX_FINDINGS);
        const warnings = capped(t.warnings, MAX_FINDINGS);
        return {
          type_id: t.typeId,
          problems: problems.shown,
          ...(problems.more > 0 ? { more_problems: problems.more } : {}),
          ...(warnings.shown.length > 0 ? { warnings: warnings.shown } : {}),
          ...(warnings.more > 0 ? { more_warnings: warnings.more } : {}),
          ...(t.notes.length ? { notes: t.notes.slice(0, 5) } : {}),
        };
      }),
      ...(more > 0 ? [{ more_types: more, message: `${more} more part types aren't listed here; define fewer types in one run to see each one's checks.` }] : []),
    ];
  }
  return check.batches.map((b) => ({ label: b.label, steps: b.steps, status: b.status, ...(b.status === "refused" ? { message: clip(b.message), kernel_code: b.kernel_code, ...cappedElementIds(b.element_ids) } : {}), reopens: b.reopens.slice(0, 5), quantity_changes: b.quantityChanges.slice(0, 8) }));
}

/** Every part type a part script makes, as the call that saves them names it. */
function partRows(output: Extract<ScriptOutput, { kind: "part_types" }>) {
  return output.types.map((t) => ({ type_id: t.typeId, name: `${t.definition.familyName} ${t.definition.typeName}`, connectors: t.definition.connectors.length }));
}

/**
 * The part types a preview shows: the first MAX_PART_LINES, each with its
 * connectors, and plan pictures while they fit MAX_PICTURE_CHARS together
 * (a picture is SVG text; ten of them used to be most of an answer).
 */
function partLines(output: Extract<ScriptOutput, { kind: "part_types" }>, check: OutputCheck) {
  let pictureChars = 0;
  let withoutPicture = 0;
  const { shown, more } = capped(output.types, MAX_PART_LINES);
  const types = shown.map((t) => {
    const plan = check.kind === "part_types" ? check.types.find((c) => c.typeId === t.typeId)?.pictures.plan : undefined;
    const fits = plan !== undefined && (pictureChars === 0 ? plan.length <= MAX_FIRST_PICTURE_CHARS : pictureChars + plan.length <= MAX_PICTURE_CHARS);
    if (plan !== undefined && fits) pictureChars += plan.length;
    if (plan !== undefined && !fits) withoutPicture += 1;
    return {
      type_id: t.typeId,
      name: `${t.definition.familyName} ${t.definition.typeName}`,
      connectors: t.definition.connectors.map((c) => `${c.label} (${c.domain}, ${c.shape})`),
      ...(plan !== undefined && fits ? { plan_svg: plan } : {}),
    };
  });
  const notes = [
    ...(more > 0 ? [`${more} more part types aren't listed (${output.types.length} in all); the call that saves them names every one.`] : []),
    ...(withoutPicture > 0 ? [`${withoutPicture} plan pictures were left out to keep this answer short. To see one, preview a script that defines only that type.`] : []),
  ];
  return { types, notes };
}

function valuesOf(v: Record<string, string | number | boolean> | undefined): Record<string, string | number | boolean> {
  return v ?? {};
}

/** The script machine is missing: said before the agent writes a script, and again by any tool that would run one. */
async function machineWords(helpers: ScriptToolHelpers, extra: unknown): Promise<string | null> {
  const ready = await stage("check script runner readiness", () => helpers.runner(extra).availability());
  return ready.ok ? null : `Scripts can't run here: ${ready.reason}. Use the other MutinyBIM tools instead.`;
}

/** Plain TypeScript syntax errors with their line (type stripping parses the source; nothing runs). */
async function syntaxFindings(source: string): Promise<{ line: number; rule: "syntax"; message: string }[]> {
  try {
    const mod: { stripTypeScriptTypes?: (code: string, options: { mode: "strip" }) => string } = await import("node:module");
    if (typeof mod.stripTypeScriptTypes !== "function") return [];
    stripTypes = mod.stripTypeScriptTypes;
    stripTypes(source, { mode: "strip" });
    return [];
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return [{ line: syntaxErrorLine(source, message), rule: "syntax", message: `It isn't valid TypeScript: ${message.split("\n")[0]?.slice(0, 300) ?? "it doesn't parse"}.` }];
  }
}

/** The parser names no line: the first line whose prefix of the source fails with the same words is where it is (0: not found). */
function syntaxErrorLine(source: string, message: string): number {
  const lines = source.split("\n");
  if (lines.length > SYNTAX_SEARCH_MAX_LINES) return 0;
  for (let n = 1; n <= lines.length; n++) {
    try {
      stripTypes?.(lines.slice(0, n).join("\n"), { mode: "strip" });
    } catch (err) {
      if ((err instanceof Error ? err.message : String(err)) === message) return n;
    }
  }
  return 0;
}

const SYNTAX_SEARCH_MAX_LINES = 2000;
let stripTypes: ((code: string, options: { mode: "strip" }) => string) | undefined;

/** What a script's reads would send, counted (the read slice an agent checks before running). */
function sliceSummary(slice: ModelSlice) {
  const kinds: Record<string, number> = {};
  for (const el of elementValues(slice.elements)) kinds[el.kind] = (kinds[el.kind] ?? 0) + 1;
  return { revision: slice.revision, elements: elementCount(slice.elements), kinds, selection: slice.selection.length, add_ons: (slice.addOns ?? []).map((a) => a.id) };
}

const indexRules = (compact: boolean) => compact
  ? { provenance: SCRIPT_RULES.rules.provenance, native_first: "Search native features first. Explain gaps before fallback.", topic: SCRIPT_RULES.name }
  : SCRIPT_RULES.rules;

type ReferenceLookup = Partial<Record<"example" | "command" | "topic" | "search" | "namespace", string | undefined>> & { offset?: number | undefined };

/** Detailed answers run synchronously inside the model's pack scope. */
function referenceDetail(args: ReferenceLookup, programmable: boolean, note?: string): ToolResult | null {
  if (args.example) {
    const x = kitExample(args.example);
    if (!x) return examplePageAnswer(0, {
      found: false, example: args.example,
      message: 'No such example. Use {examples:"list"} and offset set to next_offset for more names.',
      ...(note ? { note } : {}),
    });
    return json({ example: x.name, title: x.title, builds: x.builds, run: "Send source as script.source to bim_run_script with the reads it declares; check, then apply.", source: x.source, ...(note ? { note } : {}) });
  }
  const found = referenceDetailBody(args, programmable, note ? jsonBytes({ note }) : 0);
  if (found === null) return null;
  const body = note ? { ...found, note } : found;
  if (programmable && "hits" in found) return { content: [{ type: "text", text: JSON.stringify(body) }] };
  return json(body);
}

const INSPECT_READS = "lines, grep and context read one script's text";

/** `lines`, `grep` or `context` with nothing to read: say what they read, and what searches the reference instead. */
function inspectNeedsScript(grep: string | undefined): string {
  const instead = grep !== undefined ? ` To search the kit reference for ${JSON.stringify(grep)} pass { search: ${JSON.stringify(grep)} }, or { namespace, search } to search one namespace.` : " To search the kit reference pass { search }, or { namespace, search } to search one namespace.";
  return `${INSPECT_READS}: name the script with script_id (a kept script, from an earlier answer) or library: "read" with key (a saved script).${instead}`;
}

/** `lines`, `grep` or `context` sent with a reference lookup: the lookup answers, and the note says they were not used. */
function inspectIgnoredNote(args: { grep?: string | undefined; namespace?: string | undefined; search?: string | undefined }, programmable: boolean): string {
  const scope = args.namespace ? `namespace: ${JSON.stringify(args.namespace)}, ` : "";
  const narrow = args.grep !== undefined && !args.search ? ` To narrow this answer pass { ${scope}search: ${JSON.stringify(args.grep)} }.` : "";
  const target = programmable
    ? 'lines, grep and context read one script\'s text (script_id, or library: "read" with key), or pass grep alone (with optional context) for kit declarations'
    : `${INSPECT_READS} (script_id, or library: "read" with key)`;
  return `${target}; they were not used for this lookup.${narrow}`;
}

/** Compact wire format even for many short names below the usual pretty-print threshold. */
function examplePageAnswer(offset = 0, extra?: Parameters<typeof examplePage>[2]): ToolResult {
  if (offset && offset >= KIT_EXAMPLES.length) return failure("Use next_offset from the previous example page.");
  const page = examplePage(KIT_EXAMPLES, offset, extra);
  return { content: [{ type: "text", text: JSON.stringify(page) }] };
}

/** Why a script can't send a command that exists, its name typed as loosely as `commandNamed` reads one, or null. */
function commandRefusal(name: string): string | null {
  return notOffered({ type: name.trim().toLowerCase().replace(/[\s-]+/g, "_") });
}

function referenceDetailBody(args: ReferenceLookup, programmable: boolean, reservedBytes: number): object | null {
  if (typeof args.command === "string" && args.command) {
    const found = commandFields(commandNamed(args.command) ?? args.command);
    const why = found ? null : commandRefusal(args.command);
    if (why) return { found: false, command: args.command, message: why };
    if (!found) {
      const query = args.command.replace(/_/g, " ");
      const nearCommands = [...nearCommandNames(args.command, 6)];
      const nearTopics = searchReference(query, 6)
        .filter((h) => h.kind === "function" || h.kind === "recipe")
        .slice(0, 4)
        .map((h) => h.name);
      const hints = [
        nearCommands.length ? `Did you mean ${nearCommands.join(", ")}?` : "",
        nearTopics.length ? `Related kit functions/recipes: ${nearTopics.join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return {
        found: false,
        command: args.command,
        message: `ctx.edit has no command "${args.command}".${hints ? ` ${hints}` : ""} Search with bim_script_reference({ search }).`,
        ...(nearCommands.length ? { did_you_mean: nearCommands, near_commands: nearCommands } : {}),
        ...(nearTopics.length ? { near_topics: nearTopics } : {}),
      };
    }
    return commandAnswer(found);
  }
  if (args.topic) {
    const found = discoveryTopic(args.topic);
    // A command's own name sent as a topic (`lock_elements`) is that command: answer it, not its near spellings.
    const asCommand = found ? null : commandFields(commandNamed(args.topic) ?? "");
    if (asCommand) {
      return { topic: args.topic, message: `"${args.topic}" is a ctx.edit command, not a kit function. Its fields follow.`, ...commandAnswer(asCommand) };
    }
    const why = found ? null : commandRefusal(args.topic);
    if (why) return { found: false, topic: args.topic, message: why };
    if (!found) {
      const near = searchReference(args.topic, 5).map((h) => h.name);
      const meant = nearTopicNames(args.topic, 5);
      // A snake_case guess (`rotate_part`) is a command name sent as a topic: name the commands it meant first.
      const commands = args.topic.includes("_") ? nearCommandNames(args.topic, 3) : [];
      const didYouMean = [...new Set([...commands, ...meant])].slice(0, 6);
      return {
        found: false,
        topic: args.topic,
        message: `No function or recipe named "${args.topic}".${didYouMean.length ? ` Did you mean ${didYouMean.join(", ")}?` : ""}${near.length ? ` Near: ${near.join(", ")}.` : ""} Search with bim_script_reference({ search }).`,
        ...(didYouMean.length ? { did_you_mean: didYouMean } : {}),
        ...(near.length ? { near } : {}),
      };
    }
    return found;
  }
  if (args.namespace) {
    const result = queryKitNamespace(args.namespace, args.search, { offset: args.offset ?? 0, reservedBytes });
    if (!result) {
      const namespaces = kitNamespaceCatalog().filter((n) => n.namespace).map((n) => n.namespace);
      const didYouMean = nearNamespaceNames(args.namespace, 5);
      const hint = didYouMean.length ? ` Did you mean ${didYouMean.join(", ")}?` : "";
      return {
        found: false,
        namespace: args.namespace,
        namespaces,
        ...(didYouMean.length ? { did_you_mean: didYouMean } : {}),
        message: `No kit namespace "${args.namespace}".${hint} Available namespaces: ${namespaces.join(", ")}.`,
      };
    }
    const nothing = result.matched === 0 && !result.recipes?.length
      ? { message: `Nothing in ${result.namespace} matches ${JSON.stringify(args.search)}. Try a shorter word, list the namespace with bim_script_reference({ namespace: "${result.namespace}" }), or search the whole kit with bim_script_reference({ search: ${JSON.stringify(args.search)} }).` }
      : {};
    return { ...result, ...nothing };
  }
  if (args.search) {
    const hits = searchHits(args.search, programmable, reservedBytes);
    return { search: args.search, hits, ...(programmable ? {} : hitTypes(hits)), ...(hits.length === 0 ? { message: "Nothing on that topic. Try a shorter word (wall, run, part, sheet) or ask for the index (no arguments)." } : {}) };
  }
  return null;
}

/**
 * The set a model that pins `names` opens with on this server: the first-party trades, plus each named opt-in add-on
 * from the host's own list (#447). Listing reads this way switches nothing on; a script still needs a model that pins
 * the add-on, and an unpinned model refuses its reads when the script runs.
 */
function targetAddOnSet(names: readonly string[]): { readonly set: PackSet } | { readonly refused: string } {
  const host = modelSetupHostPacks() ?? [];
  const firstParty = (name: string) => RECIPE_PACKS.some((known) => known === name);
  const unknown = names.filter((name) => !firstParty(name) && !host.some((p) => p.manifest.id === name));
  if (unknown.length > 0 || new Set(names).size !== names.length) {
    const has = host.map((p) => p.manifest.id);
    return { refused: `This server has no opt-in add-on ${unknown.map((n) => `"${n}"`).join(", ") || "listed twice"}. ${has.length ? `It has: ${has.join(", ")}.` : "It lists no opt-in add-ons."} List each at most once.` };
  }
  return { set: PackSet.create(host.filter((p) => names.includes(p.manifest.id))) };
}

/** The index an agent reads once per thread: short, with where each longer answer is. `keepsScripts`: this host names scripts by id. */
function stageAnswer(stage: RecipeStage, search: string | undefined, targetPacks: readonly string[] | undefined, blocked: string | null) {
  const words = search?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const supplied = targetPacks === undefined ? undefined : new Set(targetPacks);
  const recipes = recipesForStage(stage).flatMap(({ recipe, planning }) => {
    const text = [recipe.name, recipe.task, recipe.summary, ...recipe.topics].join(" ").toLowerCase();
    if (!words.every((word) => text.includes(word))) return [];
    const packs = planning.packs ?? [];
    const missing = supplied ? packs.filter((pack) => !supplied.has(pack)) : [];
    const capability = planning.access === "app"
      ? { status: "app_step", reason: "A person completes this in the app." }
      : blocked
        ? { status: "script_unavailable", reason: blocked }
        : missing.length > 0
          ? { status: "missing_from_target", reason: "The declared target does not include every listed add-on.", missing }
          : planning.access === "app_and_script"
            ? { status: "app_and_script", reason: "Some steps are manual in the app. Check the worked example before scripting." }
            : recipe.needsModelContent
              ? { status: "needs_model_content", reason: "Check for the native records named in the worked example." }
              : { status: "runner_ready", reason: "The runner can load. Project permissions, add-ons and model content are not verified here." };
    const revision = createHash("sha256").update(canonicalJson({ recipe, planning })).digest("hex");
    return [{ name: recipe.name, task: recipe.task, summary: recipe.summary, required_add_ons: packs, revision: `sha256:${revision}`, capability }];
  });
  return {
    stage, recipes, declared_target_add_ons: targetPacks ?? null,
    read_more: 'Use bim_script_reference({ topic: "<recipe name>" }) for the full worked example. This catalog does not enable add-ons or grant permissions.',
  };
}

/** On a server that lists opt-in add-ons, how to see their reads (only a model that pins one runs them). */
function optInHint(): { readonly opt_in_add_ons?: string; readonly carried_add_ons?: readonly { readonly id: string; readonly version: string }[] } {
  const hostPacks = (modelSetupHostPacks() ?? []).filter((p) => !RECIPE_PACKS.some((known) => known === p.manifest.id));
  if (hostPacks.length === 0) return {};
  return {
    opt_in_add_ons: `${hostPacks.map((p) => p.manifest.id).join(", ")}: target_add_ons:[id] lists its reads; a model must pin it to run them`,
    carried_add_ons: hostPacks.map((p) => ({ id: p.manifest.id, version: p.manifest.version })),
  };
}

/** Page the host inventory separately from reads exposed by a selected pack.
 * Keep the compact kit guide on the first inventory page. */
function indexAnswer(index: ReturnType<typeof optInHint> & {
  script_machine: { ready: boolean };
  addon_reads?: ReturnType<typeof scriptAddOnReads>;
}, offset?: number): ToolResult {
  const text = stringifyToolJson(index);
  const over_by = text.length - (REFERENCE_INDEX_LIMIT - 1);
  if (over_by <= 0) {
    if (offset !== undefined) return failure("Use offset only when the add-on index returns next_offset.");
    return { content: [{ type: "text", text }] };
  }
  const rows = index.addon_reads ?? index.carried_add_ons;
  const excess = `The full index exceeds the budget by ${over_by} character${over_by === 1 ? "" : "s"}.`;
  if (!rows?.length) return failure(`${excess} Check the script runner status.`);
  const start = offset ?? 0;
  if (start >= rows.length) return failure("Use the next_offset from the previous add-on page.");
  const entries: (string | { id: string; version: string })[] = [];
  const page = {
    ...(index.addon_reads ? {
      script_machine: index.script_machine, addon_read_names: entries,
      message: `${excess} Keep target_add_ons and pass topic with a name for details, or offset with next_offset for more names. Omit all arguments for the kit guide.`,
    } : {
      ...(start === 0 ? index : { script_machine: index.script_machine }),
      carried_add_ons: entries,
      opt_in_add_ons: `${excess} Pass target_add_ons:[] and offset set to next_offset for more add-ons. Pass target_add_ons:[id] for reads. A model must pin the add-on to run them.`,
    }),
    over_by, next_offset: null as number | null,
  };
  // Reserve space for either null or the widest possible offset.
  let space = REFERENCE_INDEX_LIMIT - 1 - JSON.stringify(page).length - Math.max(0, String(rows.length).length - 4);
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    if (!row) throw new Error("The script reference index is missing an entry.");
    const entry = "name" in row ? row.name : row;
    space -= JSON.stringify(entry).length + (i > start ? 1 : 0);
    if (space < 0) {
      if (i === start) return failure(`${excess} Check the script runner status and add-on metadata.`);
      page.next_offset = i;
      break;
    }
    entries.push(entry);
  }
  return { content: [{ type: "text", text: JSON.stringify(page) }] };
}

const referenceIndex = (keepsScripts: boolean, kit: string[], recipes: ReturnType<typeof allKitRecipes>, reads = scriptAddOnReads()) => ({
  start_here: '{example:"<name>"}',
  examples: exampleIndex(KIT_EXAMPLES),
  workflow: "bim_check_output->bim_run_script->bim_apply_output. Model branch work finished: stop, run branches.proposeMerge so the person can review it; don't keep adding to the branch",
  ...(keepsScripts ? { send_once: `script_id:{id}|{id,replace:[{old,new}]}; topic:"${SENDING_SCRIPTS.name}"` } : {}),
  read_more: "stage|namespace(+search)|search|topic|command",
  module: `@permitzip/bim-script: ${scriptExport}`,
  kit,
  ...(reads.length ? { addon_reads: reads } : optInHint()),
  tasks: Object.fromEntries(recipes.map((r) => [r.task, r.name])),
  rules: indexRules(false),
  limits: "500 steps,1GB,30s,2MB",
});

/** How a gated tool reaches the person through the client (MCP elicitation), when the client can. The box closes after `answerMs`. */
export function approvalIo(server: McpServer, answerMs = APPROVAL_IN_CALL_MS): ApprovalIo {
  return {
    answerMs,
    async confirm(message) {
      const low = (server as Partial<McpServer>).server;
      if (!low?.getClientCapabilities()?.elicitation) return "unsupported";
      return boxAnswer(low.elicitInput({
        message,
        requestedSchema: { type: "object", properties: { approve: { type: "boolean", title: "Approve", description: "Land this change" } }, required: ["approve"] },
      }, { timeout: answerMs }));
    },
  };
}

/** Reopen the same branch and area under the caller's permissions after a decline. */
interface GateFreshness {
  readonly base: ModelState;
  readonly target: ModelArgs;
}

function freshness(base: ModelState, args: ModelArgs): GateFreshness {
  const { project_id, model_id, branch, level, zone } = onLine(args, base.modelId);
  return { base, target: { project_id, model_id, branch, level, zone } };
}

/** As in the hosted approval page, even a change undone while waiting touches that id.
 * Return only ids in the reviewed proposal. Empty means disjoint, null means an exact or unverifiable base. */
async function staleIdsSince(session: AgentSession, proposal: ApprovalProposal, base: ModelState, now: ModelState, pinned: boolean): Promise<readonly string[] | null> {
  if (now.modelId !== base.modelId || now.revision < base.revision) return null;
  if (now.revision === base.revision) return [];
  if (!proposal.touchedIds?.length) return null;
  const ids = await changesSince(session, base.revision, now.revision);
  if (ids) return conflictingElementsSinceBase(now, base.revision, proposal.touchedIds, ids);
  if (pinned) return null;
  // A local host without revision history can still identify a changed or removed record.
  const changed = (a: unknown, b: unknown) => a !== b && canonicalJson(a ?? null) !== canonicalJson(b ?? null);
  return proposal.touchedIds.filter((id) => changed(base.elements[id], now.elements[id]));
}

/**
 * Lands only on the host gate's yes; the refusal when it says no. When the
 * model moved past the preview while the person was asked, and the move
 * leaves the preview unapprovable (another model, a change to what it
 * touches, or no touched ids to tell), a "no" is that staleness, never a
 * decline: a hosted approval page offers only Decline on such a proposal,
 * and an answer to an outdated preview decides nothing. It says
 * `stale_preview` with both revisions, so the agent previews again instead
 * of telling the person they declined. A disjoint move stays approvable on
 * the page, so a "no" then is the person's decline. A host that stops waiting
 * because its request went stale (`outdated`) gets the same answer.
 */
async function gate(helpers: ScriptToolHost, server: McpServer, extra: unknown, proposal: ApprovalProposal, deniedBody = {}, fresh?: GateFreshness, approved?: { by?: string }, onPage?: (url: string) => void): Promise<ToolResult | null> {
  const approvals = gateFor(helpers.approvals, { exportsFiles: Boolean(proposal.exportDetails?.length), changesBranchApprovals: Boolean(proposal.changesBranchApprovals), changesBranchReviewRules: Boolean(proposal.changesBranchReviewRules), approvesBranchMerge: Boolean(proposal.approvesBranchMerge), confirmsQuestionDecision: Boolean(proposal.confirmsQuestionDecision) });
  setApplyPhase("approval");
  const hooks = applyApprovalHooks();
  // An apply answers pending while the person decides. Any other call lasts only as long as its client waits.
  const io = { ...approvalIo(server, hooks?.canAnswerPending ? APPROVAL_ANSWER_MS : APPROVAL_IN_CALL_MS), ...hooks, ...(hooks && onPage ? { waiting: (where: Parameters<typeof hooks.waiting>[0]) => {
    hooks.waiting(where);
    if (where.url) onPage(where.url);
  } } : {}) };
  const decision = await stage(APPROVAL_STAGE, () => approvals.decide(extra, proposal, io));
  if (decision.approved) {
    setApplyPhase("saving");
    if (approved) approved.by = decision.by;
    return null;
  }
  if (fresh && decision.declined && !decision.reviewFeedback && proposal.outputEvidence) await tellMeetingNo(helpers, extra, fresh.target, proposal.outputEvidence.outputHash);
  if (fresh && (decision.declined || decision.outdated) && !decision.reviewFeedback) {
    const { base, target } = fresh;
    try {
      const { now, hit } = await helpers.withModel(extra, target, async (session) => {
        const now = session.model();
        return { now, hit: await staleIdsSince(session, proposal, base, now, !!approvals.pinBaseRevision) };
      });
      if (hit?.length !== 0) {
        const moved = now.modelId !== base.modelId
          ? `The target model changed while this waited for approval (previewed on Rev ${base.revision})`
          : `The model moved from Rev ${base.revision} to Rev ${now.revision} while this waited for approval`;
        return json({
          status: "stale_preview",
          code: "stale_base",
          expected_revision: base.revision,
          current_revision: now.revision,
          message: `${moved}, so the preview the approval was for is out of date and nothing was applied. Run bim_run_script again and show the person the new preview.`,
          next: STALE_BASE_GUIDANCE,
          ...(hit?.length ? conflictFields(hit) : {}),
          nothing_changed: true,
          ...deniedBody,
        });
      }
    } catch {
      // Access may have ended. Keep the original decision and reveal no information about the model.
    }
  }
  return json({ status: decision.reviewFeedback ? "revision_requested" : decision.outdated ? "stale_preview" : "not_approved", message: decision.message, nothing_changed: true, ...(decision.reviewFeedback ? { review_feedback: decision.reviewFeedback } : {}), ...deniedBody });
}

const NO_ANALYSIS_RUNNER_WORDS = "This host does not configure external simulation workers (`runAnalyses` is unavailable).";

function formatAnalysisResult(r: ScriptAnalysisResult): Record<string, unknown> {
  const previewCount =
    typeof r.summary?.writebackPreviewCount === "number"
      ? r.summary.writebackPreviewCount
      : undefined;
  return {
    engine: r.engine,
    ...(r.label ? { label: r.label } : {}),
    status: r.status,
    ...(r.summary ? { summary: r.summary } : {}),
    ...(r.writebackCommands && r.writebackCommands.length > 0 ? { writeback_command_count: r.writebackCommands.length } : {}),
    ...(previewCount !== undefined ? { writebackPreviewCount: previewCount } : {}),
    ...(r.writtenBackCount !== undefined ? { written_back_count: r.writtenBackCount } : {}),
    ...(r.writtenBackRevision !== undefined ? { written_back_revision: r.writtenBackRevision } : {}),
    ...(r.warnings && r.warnings.length > 0 ? { warnings: capped(r.warnings, MAX_FINDINGS).shown } : {}),
    ...(r.error ? { error: clip(r.error) } : {}),
  };
}

function skippedAnalysisResults(requests: readonly ScriptAnalysisRequest[], reason: string): readonly ScriptAnalysisResult[] {
  return requests.map((req) => ({
    engine: req.engine,
    ...(req.label ? { label: req.label } : {}),
    status: "skipped",
    error: reason,
  }));
}

function parseSavedEditResult(result: ToolResult): { readonly saved: true; readonly revision?: number } | { readonly saved: false; readonly reason: string } {
  const first = result.content[0];
  const rawText = first?.type === "text" ? first.text : "";
  if (result.isError) {
    return { saved: false, reason: rawText || "Writeback edit returned an error." };
  }
  const parsed = answerFields(rawText);
  if (!parsed) return { saved: false, reason: rawText || "Writeback edit returned a non-JSON response." };
  if (parsed.status === "saved") {
    return {
      saved: true,
      ...(typeof parsed.revision === "number" ? { revision: parsed.revision } : {}),
    };
  }
  const said = parsed.status ?? "unknown";
  const status = typeof said === "object" ? "unreadable" : String(said);
  const msg = typeof parsed.message === "string" ? parsed.message : `Writeback edit returned status "${status}".`;
  return { saved: false, reason: msg };
}

function extractDeclinedMessage(declined: ToolResult): string | undefined {
  const first = declined.content[0];
  if (!first || first.type !== "text") return undefined;
  const parsed = answerFields(first.text);
  if (!parsed) return first.text;
  return typeof parsed.message === "string" ? parsed.message : undefined;
}

async function applyAnalysisWritebacks(args: {
  readonly helpers: ScriptToolHost;
  readonly server: McpServer;
  readonly extra: unknown;
  readonly modelArgs: ModelArgs;
  readonly model: ModelState;
  /** Where the branch's numbers started when `model` was read: nothing is written back once a rebase moved it. */
  readonly branchStart: string | null;
  readonly requests: readonly ScriptAnalysisRequest[];
  readonly results: readonly ScriptAnalysisResult[];
  readonly requireGate: boolean;
}): Promise<{ readonly results: readonly ScriptAnalysisResult[]; readonly anyWritebackSaved: boolean }> {
  const { helpers, server, extra, modelArgs, model, branchStart, requests, results, requireGate } = args;
  let currentRevision = model.revision;
  let anyWritebackSaved = false;
  const out: ScriptAnalysisResult[] = [];

  for (const [i, res] of results.entries()) {
    const req = requests[i];
    const commands = res.writebackCommands;
    if (
      res.status !== "completed" ||
      req?.writeback !== true ||
      !commands ||
      commands.length === 0 ||
      res.writtenBackRevision !== undefined
    ) {
      out.push(res);
      continue;
    }

    const chunks: Command[][] = [];
    // Link charts only after their saved records. Older servers can still accept the loads first.
    const savesResult = (c: Command) => c.type === "save_analysis_result" || (c.type === "set_view_properties" && !!c.props.chart);
    for (const group of [commands.filter(c => !savesResult(c)), commands.filter(savesResult)]) {
      for (let offset = 0; offset < group.length; offset += MAX_EDIT_BATCH_STEPS) chunks.push(group.slice(offset, offset + MAX_EDIT_BATCH_STEPS) as Command[]);
    }

    const parsedBatches: { readonly command: Command; readonly size: number }[] = [];
    let schemaValid = true;
    for (const [chunkIdx, chunk] of chunks.entries()) {
      const suffix = chunks.length > 1 ? ` (${chunkIdx + 1}/${chunks.length})` : "";
      const batchCandidate = {
        type: "batch_edits",
        label: `Analysis writeback (${res.engine})${suffix}`.slice(0, 160),
        commands: chunk,
      };
      const parsedBatch = withModelStatePacks(model, () => commandSchema.safeParse(batchCandidate));
      if (!parsedBatch.success) {
        schemaValid = false;
        break;
      }
      parsedBatches.push({ command: parsedBatch.data, size: chunk.length });
    }
    if (!schemaValid) {
      out.push({
        ...res,
        warnings: [...(res.warnings ?? []), `Writeback commands failed kernel schema validation and were not applied.`],
      });
      continue;
    }

    const exactCommands: readonly Command[] = chunks.flat();

    if (requireGate) {
      const proposal: ApprovalProposal = {
        tool: SCRIPT_APPLY_TOOL,
        projectId: modelArgs.project_id,
        modelId: modelArgs.model_id,
        summary: `write back ${exactCommands.length} external analysis writeback command${exactCommands.length === 1 ? "" : "s"} from "${res.engine}" to model ${modelArgs.model_id}`,
        tier: "ask_every_time",
        reasons: [
          `External analysis writeback from "${res.engine}" applies ${exactCommands.length} external analysis writeback command${exactCommands.length === 1 ? "" : "s"} to the model and requires approval.`,
        ],
        outputEvidence: {
          baseRevision: currentRevision,
          previewHash: hashApprovalPreview({
            kind: "analysis-writeback",
            engine: res.engine,
            modelId: modelArgs.model_id,
            baseRevision: currentRevision,
            commands: exactCommands,
          }),
          outputHash: `sha256:${createHash("sha256").update(canonicalJson(exactCommands)).digest("hex")}`,
        },
      };
      const declined = await gate(helpers, server, extra, proposal);
      if (declined) {
        const why = extractDeclinedMessage(declined);
        out.push({
          ...res,
          warnings: [
            ...(res.warnings ?? []),
            why
              ? `Writeback was not applied: ${why}`
              : "External analysis completed, but model writeback was not approved. Nothing in the model changed.",
          ],
        });
        continue;
      }
    }

    let committedCount = 0;
    let lastSavedRevision: number | undefined;
    const chunkWarnings: string[] = [];

    for (const [chunkIdx, { command: batchCommand, size: chunkLen }] of parsedBatches.entries()) {
      const expectedRev = currentRevision;
      const editTarget: ModelArgs = {
        project_id: modelArgs.project_id,
        model_id: modelArgs.model_id,
        ...(modelArgs.branch !== undefined ? { branch: modelArgs.branch } : {}),
        base_revision: expectedRev,
        ...(branchStart ? { branch_start: branchStart } : {}),
      };
      const editResult = await helpers.edit(
        SCRIPT_APPLY_TOOL,
        extra,
        editTarget,
        { analysis_writeback: res.engine, index: i, chunk: chunkIdx, base_revision: expectedRev },
        (live) =>
          live.revision === expectedRev && live.modelId === model.modelId
            ? { ok: true, command: batchCommand }
            : {
                ok: false,
                code: "stale_base",
                message: `The target model or revision changed after Rev ${expectedRev} (now Rev ${live.revision}) while the analysis ran. ${STALE_BASE_GUIDANCE}`,
              },
      );
      const outcome = parseSavedEditResult(editResult);
      if (outcome.saved) {
        anyWritebackSaved = true;
        committedCount += chunkLen;
        const nextRev = outcome.revision ?? Number(expectedRev) + 1;
        lastSavedRevision = outcome.revision ?? nextRev;
        currentRevision = asRevision(nextRev);
      } else {
        chunkWarnings.push(
          chunks.length > 1
            ? `Writeback chunk ${chunkIdx + 1}/${chunks.length} did not save (${committedCount}/${exactCommands.length} command(s) committed): ${outcome.reason}`
            : `Writeback edit did not save: ${outcome.reason}`,
        );
        break;
      }
    }

    if (committedCount > 0) {
      out.push({
        ...res,
        writtenBackCount: committedCount,
        ...(lastSavedRevision !== undefined ? { writtenBackRevision: lastSavedRevision } : {}),
        ...(chunkWarnings.length > 0 ? { warnings: [...(res.warnings ?? []), ...chunkWarnings] } : {}),
      });
    } else {
      out.push({
        ...res,
        warnings: [...(res.warnings ?? []), ...chunkWarnings],
      });
    }
  }

  return { results: out, anyWritebackSaved };
}

function analysesAfterSave(
  helpers: ScriptToolHost,
  server: McpServer,
  extra: unknown,
  args: ModelArgs,
  basis: Pick<ModelState, "modelId" | "revision">,
  branchStart: string | null,
  requests: readonly ScriptAnalysisRequest[],
): Parameters<ModelAccess["edit"]>[5] {
  if (requests.length === 0) return undefined;
  return async (saved) => {
    if (!helpers.runAnalyses) {
      return { analyses: skippedAnalysisResults(requests, NO_ANALYSIS_RUNNER_WORDS).map(formatAnalysisResult) };
    }
    if (saved.rebased || saved.revision !== basis.revision + 1) {
      return {
        analyses: skippedAnalysisResults(
          requests,
          "The edit was saved on a different revision. Run a read-only analysis script on the saved model.",
        ).map(formatAnalysisResult),
      };
    }
    try {
      const savedModel = await confirmedExportModel(helpers, extra, args, { modelId: basis.modelId, revision: saved.revision, branchStart });
      const { runAnalyses } = helpers;
      const rawResults = await duringAnalyses(() => runAnalyses({
        extra,
        projectId: args.project_id,
        modelId: args.model_id,
        model: savedModel,
        requests,
        dryRun: false,
      }));
      const { results } = await applyAnalysisWritebacks({
        helpers,
        server,
        extra,
        modelArgs: args,
        model: savedModel,
        branchStart,
        requests,
        results: rawResults,
        requireGate: false,
      });
      return { analyses: results.map(formatAnalysisResult) };
    } catch (err) {
      return {
        analyses: requests.map((req) =>
          formatAnalysisResult({
            engine: req.engine,
            ...(req.label ? { label: req.label } : {}),
            status: "failed",
            error: `Post-commit analysis failed: ${err instanceof Error ? err.message : String(err)}`,
          }),
        ),
      };
    }
  };
}

function composeAfterSave(
  ...callbacks: readonly (Parameters<ModelAccess["edit"]>[5] | undefined)[]
): Parameters<ModelAccess["edit"]>[5] {
  const active = callbacks.filter((cb): cb is NonNullable<Parameters<ModelAccess["edit"]>[5]> => cb !== undefined);
  if (active.length === 0) return undefined;
  return async (saved, readFile) => {
    // The work below can outlast the answer. A pending answer then says the save is confirmed, and as which revision.
    noteApplySaved(saved.revision);
    const merged: Record<string, unknown> = {};
    for (const cb of active) {
      Object.assign(merged, await cb(saved, readFile));
    }
    return merged;
  };
}

/** Aborts when the client cancelled this call or, where the host can tell, hung up. */
function callerLeft(helpers: ScriptToolHost, extra: unknown): AbortSignal | undefined {
  const cancelled = typeof extra === "object" && extra !== null && "signal" in extra && extra.signal instanceof AbortSignal ? extra.signal : undefined;
  const hungUp = helpers.callerLeft?.(extra);
  return cancelled && hungUp ? AbortSignal.any([cancelled, hungUp]) : cancelled ?? hungUp;
}

/** What the clash checks of one call can use again in the next one on the same model or branch. */
const keptShapes = new KeptShapes((text) => hash("sha512", text, "base64"));
const withKept = <T>({ modelId }: Pick<ModelState, "modelId">, steps: Steps<T>): Steps<T> =>
  keepingShapes(keptShapes.of(modelId), steps);

/** A preview and a check after a save both index the whole model. Hold only one such index at a time in this process. */
let lastClashCheck: Promise<unknown> = Promise.resolve();
export function oneClashCheckAtATime<T>(work: () => Promise<T>): Promise<T> {
  const ahead = lastClashCheck;
  const mine = stage("wait for another clash check", () => ahead).then(() => stage("check clashes", work));
  lastClashCheck = mine.catch(() => undefined);
  return mine;
}

/**
 * Checks after a save index the whole model, so this process runs one at a
 * time, whoever saved. Waiting counts toward a check's time limit: in a rush
 * of saves the later ones still compare what landed, and say what they left out.
 */
export function oneLandedCheckAtATime<T>(check: (endsAt: number) => Promise<T>, findingsMs = LANDED_FINDINGS_MS): Promise<T> {
  const endsAt = performance.now() + findingsMs;
  return oneClashCheckAtATime(() => check(endsAt));
}

/**
 * After a script's edit is saved: what landed against what the preview said,
 * and the findings the save introduced (`verifyLanded`). Reopen a single-model file or
 * ask the authority through a fresh session with the caller's access. It
 * never turns a saved answer into a failure: a check that can't finish says so.
 */
function verificationAfterSave(
  helpers: ScriptToolHost,
  extra: unknown,
  args: ModelArgs,
  access: ApplyAccess,
  preview: { readonly base: ModelState; readonly after: ModelState; readonly changedIds: readonly string[]; readonly alternate?: () => ModelState | undefined },
): Parameters<ModelAccess["edit"]>[5] {
  return (saved, readFile) => stage("compare the save with its preview", async () => {
    try {
      const unavailable = (why: string) => ({
        verification_note: "Saved Rev " + saved.revision + " could not be verified. " + why + " Read the saved model before reporting changes.",
      });
      if (args.level !== undefined || args.zone !== undefined) return unavailable("A partial preview cannot establish whole-model preservation.");
      if (saved.revision !== preview.base.revision + 1) return unavailable("The applied revision does not immediately follow the checked base.");
      const readback = readFile
        ? { model: await readFile(), source: "saved_file" }
        : await helpers.withModel(extra, args, async session => ({
            model: session.model(), source: "fresh_session", durable: session.savedThrough(), branch: session.branch?.()?.branchId ?? null,
          }));
      const after = readback.model;
      if (after.modelId !== preview.base.modelId || ("branch" in readback && readback.branch !== access.branch)) return unavailable("The read returned another model or branch.");
      if (after.revision !== saved.revision) return unavailable("The read returned Rev " + after.revision + ".");
      if ("durable" in readback && !(readback.durable >= saved.revision)) return unavailable("The read has not confirmed that revision durable.");
      // Linked models are outside the save: one read serves the before and after clash checks.
      // An edit no clash rule reads (a sheet title, a note) needs neither them nor a clash check.
      const diff = timedWork("compare a save with its preview", undefined, () => landedDiff(preview.base, after));
      let linked: readonly LinkedSurfaceSource[] | undefined;
      let linkedNote: string | undefined;
      if (helpers.linkedSurfaces && landedNeedsClashCheck(preview.base, after, diff)) {
        try {
          const fetched = await readLinked(helpers, extra, args.project_id, after.modelId);
          linked = fetched.sources;
          linkedNote = fetched.note ?? undefined;
        } catch {
          linkedNote = "Clashes with linked models were not checked: the linked models could not be read.";
        }
      }
      const { findingsMs, clashStepMs } = helpers.landedCheckLimits ?? {};
      const verified = await oneLandedCheckAtATime((endsAt) => verifyLandedInTurns(
        { before: preview.base, after, preview, diff, rebased: saved.rebased, ...(linked ? { linked } : {}), ...(linkedNote ? { linkedNote } : {}) }, { endsAt, keptShapes: keptShapes.of(after.modelId), ...(clashStepMs === undefined ? {} : { clashStepMs }) }), findingsMs);
      // Others were answered meanwhile, so access can have changed since the save.
      if (!await canReadLanding(helpers, extra, args, access)) return unavailable("Access changed during the save.");
      return { verification: { ...verified, evidence: {
        source: readback.source, model_id: after.modelId, base_revision: preview.base.revision, saved_revision: saved.revision,
        read_revision: after.revision, ...("durable" in readback ? { durable_through: readback.durable } : {}),
      } } };
    } catch {
      return { verification_note: "The edit was saved, but independent readback or comparison failed. Read the saved model before reporting changes." };
    }
  });
}

/** Where a hosted product runs scripts, as bim_run_script says it. */
export const SEALED_MACHINE_WORDS = "on this thread's sealed machine (no network, 1 GB memory, 30 s, 2 MB output)";

export interface ScriptToolOptions {
  readonly schemas?: CoreSchemas;
  /** Where this host runs scripts, in bim_run_script's description (default: a sealed machine per thread). */
  readonly runsWhere?: string;
}

const MAX_LANDED_PREVIEWS = 256;

interface LandingAccess extends ApplyAccess {
  readonly callerId: string;
}

interface AnalysisBase {
  readonly scope: string;
  readonly revision: number;
}

interface LandedPreviewLedger {
  get(key: string): { result: ToolResult; access: LandingAccess } | undefined;
  record(key: string, result: ToolResult, access: LandingAccess, analysis?: AnalysisBase): void;
  readonly analysisOverflow: symbol | undefined;
  needsAnalysisPreview(key: string, base: AnalysisBase, advanced: boolean, overflowAtStart: symbol | undefined): boolean;
}

function scriptLandingAccess(run: RunOnModel, callerId: string): LandingAccess {
  return { modelId: run.head.modelId, branch: run.branch ?? null, branchStart: run.branchStart ?? null, callerId, script: true, privateNotes: run.slice.includePrivateNotes === true };
}

// A fresh read and a cached receipt carry the same derived details. Recheck
// access after the asynchronous save, including the linked-model lookup.
async function canReadLanding(helpers: ScriptToolHost, extra: unknown, args: ModelArgs, access: ApplyAccess): Promise<boolean> {
  if (access.script && !(await helpers.authorize(extra, { action: "script.run", projectId: args.project_id })).ok) return false;
  if (access.lines?.length && !await canStillReadLines(helpers, extra, args, access.modelId, access.lines)) return false;
  return !access.privateNotes || (await helpers.includePrivateNotes?.(extra, args.project_id, access.modelId)) === true;
}

// Pending polls and landed-preview retries share the same read boundary.
async function canReplayLanding(helpers: ScriptToolHost, extra: unknown, args: ModelArgs, access?: ApplyAccess): Promise<ReplayAllowed> {
  const allowed = await helpers.withModel(extra, withoutElements(args), async (session): Promise<ReplayAllowed> => {
    if (!access) return true; // Still checking, before reading a model or creating an approval.
    if (session.model().modelId !== access.modelId || (session.branch?.()?.branchId ?? null) !== access.branch) return false;
    if (!await canReadLanding(helpers, extra, args, access)) return false;
    return await sessionBranchStart(session) === access.branchStart || "renumbered";
  });
  return allowed !== false && (!helpers.canReadApplyResult || await helpers.canReadApplyResult(extra)) ? allowed : false;
}

// A hit prevents a second write. Only return the saved details after checking current read access.
async function replayLanding(helpers: ScriptToolHost, extra: unknown, args: ModelArgs, callerId: string,
  saved: { result: ToolResult; access: LandingAccess }): Promise<ToolResult> {
  const { access } = saved;
  if (callerId !== access.callerId) return refusedReplay("ended");
  try {
    pinApplyAccess(access);
    return replayedResult(saved.result, await canReplayLanding(helpers, extra, args, access));
  } catch {
    return refusedReplay("ended");
  }
}

function toolResultStatus(result: ToolResult): unknown {
  const first = result.content[0];
  if (!first || first.type !== "text") return undefined;
  return answerFields(first.text)?.status;
}

function isSavedToolResult(result: ToolResult): boolean {
  return !result.isError && toolResultStatus(result) === "saved";
}

/** A person said no, or the permission ended while they were asked. The answer is final, and the model isn't read again for it. */
function wasDeclined(result: ToolResult): boolean {
  const status = toolResultStatus(result);
  return status === "not_approved" || status === "revision_requested";
}

function createLandedPreviewLedger(): LandedPreviewLedger {
  const landed = new Map<string, { result: ToolResult; access: LandingAccess; analysis?: AnalysisBase }>();
  // Zero-step analyses have no edit targets to detect their own previous saves.
  // Keep their digests, then compact older bases by project, model and branch.
  // An old analysis in one model must not prevent fresh rebases in another.
  const evictedAnalyses = new Map<string, AnalysisBase>();
  const forgottenThrough = new Map<string, number>();
  let fallbackThrough = -1;
  let overflow: symbol | undefined;
  return {
    get analysisOverflow() { return overflow; },
    needsAnalysisPreview(key, base, advanced, overflowAtStart) {
      if (evictedAnalyses.has(key)) return true;
      // A receipt may have been compacted while this caller checked the script.
      const through = Math.max(fallbackThrough, forgottenThrough.get(base.scope) ?? -1);
      return base.revision <= through && (advanced || overflow !== overflowAtStart);
    },
    get(key) {
      const hit = landed.get(key);
      if (!hit) return undefined;
      landed.delete(key);
      landed.set(key, hit);
      return hit;
    },
    record(key, result, access, analysis) {
      if (!isSavedToolResult(result)) return;
      landed.delete(key);
      landed.set(key, { result, access: { ...access, lines: pinnedApplyLines() }, analysis });
      if (landed.size <= MAX_LANDED_PREVIEWS) return;
      const oldest = landed.keys().next().value;
      if (oldest === undefined) return;
      const evicted = landed.get(oldest)?.analysis;
      landed.delete(oldest);
      if (!evicted) return;
      evictedAnalyses.set(oldest, evicted);
      if (evictedAnalyses.size <= MAX_LANDED_PREVIEWS) return;
      const firstEvicted = evictedAnalyses.entries().next();
      if (firstEvicted.done) return;
      const [digest, base] = firstEvicted.value;
      evictedAnalyses.delete(digest);
      overflow = Symbol();
      forgottenThrough.set(base.scope, Math.max(base.revision, forgottenThrough.get(base.scope) ?? -1));
      if (forgottenThrough.size > MAX_LANDED_PREVIEWS) {
        // Bound even the number of distinct scopes. Keep a conservative floor
        // for discarded scopes rather than ever guessing a retry is safe.
        const firstForgotten = forgottenThrough.entries().next();
        if (firstForgotten.done) return;
        const [scope, through] = firstForgotten.value;
        forgottenThrough.delete(scope);
        fallbackThrough = Math.max(fallbackThrough, through);
      }
    },
  };
}

function elementChangedAfter(el: BimElement | undefined, baseRevision: number): boolean {
  if (!el?.authoredRev) return false;
  for (const rev of Object.values(el.authoredRev)) {
    if (typeof rev === "number" && rev > baseRevision) return true;
  }
  return false;
}

/**
 * Elements in `targetIds` (touched or explicitly read by a preview) that changed
 * between `baseRevision` and `head.revision`, determined from the server's
 * `changed_between` list (when available) and each element's `authoredRev`.
 */
function conflictingElementsSinceBase(
  head: ModelState,
  baseRevision: number,
  targetIds: Iterable<string>,
  interveningChangedIds?: readonly string[],
): string[] {
  if (head.revision <= baseRevision) return [];
  const changedSet = interveningChangedIds ? new Set(interveningChangedIds) : null;
  const conflicts: string[] = [];
  const seen = new Set<string>();
  for (const id of targetIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if ((changedSet && changedSet.has(id)) || elementChangedAfter(head.elements[id], baseRevision)) {
      conflicts.push(id);
    }
  }
  return conflicts;
}

/** Only edits sent under the durable history key can be confirmed this way. */
interface SaveAttempt {
  line?: Pick<ApplyAccess, "modelId" | "branchStart"> | undefined;
}

/** The arguments of an apply that say which save it is and what its script may read. */
interface RetriedApply {
  readonly project_id: string;
  readonly model_id: string;
  readonly branch?: string;
  readonly base_revision: number;
  readonly script?: ScriptArg | undefined;
  /** An outside client's output: the call runs no script, even when it names one. */
  readonly output?: Readonly<Record<string, unknown>> | undefined;
  readonly private_notes?: boolean | undefined;
}

export function registerBimScriptTools(server: McpServer, rawHelpers: ScriptToolHelpers, options: ScriptToolOptions = {}): void {
  const routed = withBranchRouting(rawHelpers);
  // Keep default proposal storage local to this host, never at module scope.
  const helpers = { ...routed, branches: routed.branches ?? sessionBranchActions() };
  const landedPreviews = createLandedPreviewLedger();
  const applies = helpers.applyResume?.ledger ?? createApplyLedger({
    ...(helpers.applyAnswerMs !== undefined ? { answerMs: helpers.applyAnswerMs } : {}),
    ...(helpers.applyEnded ? { ended: helpers.applyEnded } : {}),
  });
  // A read-only run that renders on the server shares the apply's answer: pending once the render starts, read back by the same call.
  const runs = createApplyLedger({
    tool: "bim_run_script",
    ...(helpers.applyAnswerMs !== undefined ? { answerMs: helpers.applyAnswerMs } : {}),
  });
  /** One call per retry scope (the conversation, or a host's reconnect scope for an apply), caller and exact arguments: answers in time (pending if need be) and never runs twice at once. */
  async function onceThrough(kind: "apply" | "run", args: { project_id: string; model_id?: string; branch?: string; branch_creation_id?: string }, extra: unknown, work: () => Promise<ToolResult>): Promise<ToolResult> {
    let callerId: string;
    let conversationId: string;
    try {
      callerId = (await helpers.library(extra)).callerId;
      conversationId = helpers.scope(extra, args.project_id).conversationId;
    } catch {
      // The call itself says why it cannot go on.
      return work();
    }
    // An unqualified model can follow the current checkout. Only share
    // concrete apply targets across sessions, never their active branch state.
    const resume = kind === "apply" ? helpers.applyResume : undefined;
    const identity = resume?.scopeId && (args.branch || (args.model_id !== undefined && parseBranchModelId(args.model_id)))
      ? { grant: resume.scopeId } : { conversationId };
    const key = createHash("sha256").update(canonicalJson({ kind, ...identity, callerId, args })).digest("hex");
    const modelId = args.model_id;
    return (kind === "apply" ? applies : runs).answer({
      key,
      callerId,
      extra,
      left: callerLeft(helpers, extra),
      modelId,
      work: () => withStages(kind === "apply" ? "bim_apply_output" : "bim_run_script", work),
      distinctCreation: Boolean(resume && args.branch_creation_id),
      stillAllowed: async access => modelId === undefined
        ? !helpers.canReadApplyResult || await helpers.canReadApplyResult(extra)
        : canReplayLanding(helpers, extra, validateBranchModelArgs({ ...args, model_id: modelId }), access),
    });
  }
  /**
   * What an earlier try of the apply now running saved, read from the model's own history. It holds that change alone: its
   * revision, ids, settings and connection counts. Nothing the script read is in it: no report, other line or linked model. No records are sent for it,
   * so it is cheap on a large model. Its answer is bound to the same line and permissions as a run's, and read under the same check.
   */
  async function savedByEarlierTry(args: RetriedApply, extra: unknown, expected?: SaveAttempt["line"]): Promise<ToolResult | null> {
    const saveKey = applySaveKey();
    if (saveKey === undefined) return null;
    let found: { readonly model: ModelArgs; readonly result: ToolResult; readonly line: Pick<ApplyAccess, "modelId" | "branch" | "branchStart"> } | null;
    try {
      const model: ModelArgs = validateBranchModelArgs(args);
      found = await helpers.withModel(extra, withoutElements(model), async (session) => {
        const earlier = await savedEarlier(session, saveKey, args.base_revision);
        return earlier && {
          model,
          result: withLandedOn(earlier.result, { head: session.model(), branchRef: session.branch?.() ?? null }),
          line: { modelId: session.model().modelId, branch: session.branch?.()?.branchId ?? null, branchStart: earlier.branchStart },
        };
      });
    } catch (err) {
      console.warn("[mcp:bim_apply_output] looking for an earlier save of this apply failed", err);
      return null;
    }
    if (!found) return null;
    // A checkout or rebase during a delayed read must not confirm a save on a different line.
    if (expected && (expected.modelId !== found.line.modelId || expected.branchStart !== found.line.branchStart)) return refusedReplay("unknown");
    // It saved: from here it answers or is withheld, and never runs again.
    try {
      const access = { ...found.line, script: args.output === undefined, privateNotes: await needsPrivateNotes(args, extra) };
      pinApplyAccess(access);
      const allowed = await canReplayLanding(helpers, extra, found.model, access);
      return allowed === false ? refusedReplay("unknown") : replayedResult(found.result, allowed);
    } catch (err) {
      console.warn("[mcp:bim_apply_output] checking who may read an earlier save failed", err);
      return refusedReplay("unknown");
    }
  }
  /**
   * Whether the saved apply read private notes. Its arguments say so (`private_notes`), and they are part of the key its
   * save was found by, so they are the ones it saved with. Never the caller's access now, which can have changed since.
   * An apply previewed before the arguments said it counts as one that did, unless its script reads shared notes only.
   */
  async function needsPrivateNotes(args: RetriedApply, extra: unknown): Promise<boolean> {
    if (args.output !== undefined || args.script === undefined || !helpers.includePrivateNotes) return false;
    if (args.private_notes !== undefined) return args.private_notes;
    const resolved = await resolveScript(helpers, extra, await helpers.library(extra), args.script);
    return !(resolved.ok && resolved.script.reads.sharedOnly === true);
  }
  const applyOnce = (args: RetriedApply, extra: unknown, work: (attempt: SaveAttempt) => Promise<ToolResult>) => onceThrough("apply", args, extra, async () => {
    // Look before running: after a restart, running and checking the script again would only find that it had saved.
    const before = await savedByEarlierTry(args, extra);
    if (before) return before;
    const attempt: SaveAttempt = {};
    const result = await work(attempt);
    if (isSavedToolResult(result) || wasDeclined(result)) return result;
    // The save can also land while this try runs, or just after the server ran out of time to confirm it.
    return confirmSave(result, () => savedByEarlierTry(args, extra, attempt.line), attempt.line ? undefined : []);
  });
  const pendingWritebacks = new Map<string, Promise<void>>();
  const target = { project_id: (options.schemas ?? PROJECT_SCHEMAS).scripts.project_id, model_id: MODEL_ID };
  const programmable = programmableDiscovery();
  server.registerTool(
    "bim_script_reference",
    {
      title: "Script kit reference",
      annotations: READ_ONLY_TOOL,
      description:
        (programmable
          ? "Start with no arguments for the discovery guide. To batch lookups, set discover to a synchronous JavaScript arrow function such as kit => kit.list('routes.').names.slice(0,5).map(n => [n,kit.signature(n)]). " +
            "kit.list(prefix,offset=0) returns {names,next}. Use kit.search(words), kit.topic(name) or kit.example(name). For TypeScript declarations, kit.lines(term) returns string[] and kit.declarations(term) returns text. kit has only these methods. Use grep alone to find literal text in declarations with 0 to 5 context lines on each side (default 0). " +
            "Without discover, pass "
          : "Start with no arguments for the kit index. Use ") +
        "search for keywords, topic for a name, example for runnable source or command for edit fields. " +
        "Filter recipes by stage or functions by namespace, optionally with search. Use script_id for recent scripts OR library (list, or read with key) for saved scripts.",
      inputSchema: {
        ...(programmable ? { discover: z.string().trim().min(1).max(3000).optional() } : {}),
        example: z.string().min(1).max(80).optional(),
        examples: z.literal("list").optional().describe("Page example names."),
        namespace: z.string().min(1).max(60).optional(),
        offset: z.number().int().min(0).optional().describe("Repeat the query with offset set to next_offset."),
        search: z.string().min(1).max(200).optional(),
        stage: z.enum(RECIPE_STAGES).optional(),
        target_add_ons: z.array(z.string()).optional().describe("Include reads from these add-ons."),
        topic: z.string().min(1).max(REFERENCE_TOPIC_LIMIT).optional(),
        command: z.string().min(1).max(80).optional(),
        library: z.enum(["list", "read"]).optional(),
        key: z.string().max(120).optional(),
        version: z.string().max(40).optional(),
        script_id: z.string().min(1).max(120).optional(),
        lines: z.object({ start: z.number().int().min(1), end: z.number().int().min(1).optional() }, { error: "Use lines with start and optional end for a script, or grep for text." }).optional(),
        grep: z.string().min(1).max(200).optional(),
        context: z.number().int().min(0).max(5).optional(),
      },
    },
    async (args, extra) => {
      try {
        if (programmable && args.discover !== undefined) {
          const extras = Object.keys(args).filter(key => key !== "discover" && key !== "offset" && key !== "target_add_ons");
          if (extras.length) return failure(`Remove ${extras.join(", ")}. Pass discover with optional offset and target_add_ons.`);
          const scope = args.target_add_ons && targetAddOnSet(args.target_add_ons);
          if (scope && "refused" in scope) return failure(scope.refused);
          const runner = helpers.runner(extra);
          const ready = await runner.availability();
          if (!ready.ok) return failure(ready.reason);
          if (!runner.discover) return failure("This script runner does not support discovery.");
          const addOns = [...installedFirstPartyPacks(), ...(scope?.set.packs ?? [])].map(({ manifest: { id, version } }) => ({ id, version }));
          const result = await runner.discover({ discover: args.discover, offset: args.offset ?? 0, addOns });
          if (!result.ok) {
            if (result.code === "cap_time") return failure(`Discovery ${result.message}. Narrow the search before processing results.`);
            if (result.code === "cap_memory") return failure(`Discovery hit the memory limit (${result.message}). Process fewer results at once.`);
            return failure(result.message);
          }
          if (typeof result.output !== "string" || result.output.length > DISCOVERY_LIMIT) return failure("Invalid discovery response.");
          return { content: [{ type: "text" as const, text: result.output }] };
        }
        if (args.examples) {
          if (Object.keys(args).some(key => key !== "examples" && key !== "offset" && key !== "target_add_ons")) {
            return failure('Pass examples: "list" with optional offset and target_add_ons only.');
          }
          const scope = args.target_add_ons && targetAddOnSet(args.target_add_ons);
          if (scope && "refused" in scope) return failure(scope.refused);
          return examplePageAnswer(args.offset);
        }
        const addOnPage = args.target_add_ons !== undefined && Object.keys(args).every(key => key === "target_add_ons" || key === "offset");
        if (args.offset !== undefined && !addOnPage && (!args.namespace || args.stage || args.example || args.command || args.topic || args.script_id || args.library)) {
          return failure(programmable ? "Repeat the discover, namespace, examples or add-on query with next_offset." : "Use offset only with a namespace, examples list or an add-on page. Repeat the same search and target_add_ons.");
        }
          if (args.stage) {
            if (args.example || args.namespace || args.command || args.topic || args.library || args.key || args.version || args.script_id || args.lines || args.grep || args.context !== undefined) {
              return failure("Use a stage with optional search and target_add_ons, without other reference selectors.");
            }
            const packs = args.target_add_ons;
            if (packs && (packs.length > RECIPE_PACKS.length || new Set(packs).size !== packs.length ||
              packs.some((pack) => !RECIPE_PACKS.some((known) => known === pack)))) {
              return failure("List each known target add-on at most once: " + RECIPE_PACKS.join(", ") + ".");
            }
            return json(stageAnswer(args.stage, args.search, args.target_add_ons, await machineWords(helpers, extra)));
          }
        if (args.script_id && args.library) {
          return failure("Pass either script_id or library, not both.");
        }
        if (args.target_add_ons && (args.script_id || args.library)) {
          return failure("target_add_ons lists add-on reads in the index and lookups; saved scripts don't take it.");
        }
        if (args.lines && args.lines.end !== undefined && args.lines.end < args.lines.start) {
          return failure("lines.end must be greater than or equal to lines.start.");
        }
        if (args.script_id) {
          return await keptScriptInspectAnswer(helpers, extra, args.script_id, { lines: args.lines, grep: args.grep, context: args.context });
        }
        const detail = args.example || args.command || args.topic || args.namespace || args.search;
        if (!detail && args.library) {
          return await libraryAnswer(helpers, extra, args.library, args.key, args.version, { lines: args.lines, grep: args.grep, context: args.context });
        }
        const grep = programmable && !detail && !args.lines ? args.grep : undefined;
        if (grep && !grep.trim()) return failure("Supply a nonempty declaration keyword for grep.");
        if (!detail && !grep && (args.lines !== undefined || args.grep !== undefined || args.context !== undefined)) {
          return failure(inspectNeedsScript(args.grep));
        }
        // The index already carries ready:false. Keep the runner's reason verbatim
        // and reserve the longer recovery instructions for actual run attempts.
        const machine = detail || grep ? null : await helpers.runner(extra).availability();
        const ignored = detail && (args.lines !== undefined || args.grep !== undefined || args.context !== undefined) ? inspectIgnoredNote(args, programmable) : undefined;
        const answer = () => {
          if (grep) return { content: [{ type: "text" as const, text: grepDeclarations(grep, args.context) }] };
          const lookup = referenceDetail(args, programmable, ignored);
          if (lookup) return lookup;
          const script_machine = machine && !machine.ok ? { ready: false, message: machine.reason } : { ready: true };
          if (programmable) {
            const reads = scriptAddOnReads();
            return indexAnswer({ script_machine, ...discoveryGuide, ...(reads.length ? { addon_reads: reads } : optInHint()) }, args.offset);
          }
          const catalog = kitNamespaceCatalog(1);
          const recipes = allKitRecipes();
          return indexAnswer(fitReferenceIndex({
            script_machine,
            ...referenceIndex(helpers.previews !== undefined, catalog.map(formatKitNamespaceLine), recipes),
          }, (index) => {
            const hints = {
              ...index,
              // Before dropping namespace hints, use an actual function when
              // its name costs less than the representative search topic.
              kit: index.kit.map((line, i) => {
                const entry = catalog[i];
                if (!entry?.namespace || !entry.names.length) return line;
                const name = entry.names.reduce((a, b) => a.length <= b.length ? a : b);
                const sample = formatKitNamespaceLine({ ...entry, topics: [name] });
                return JSON.stringify(sample).length < JSON.stringify(line).length ? sample : line;
              }),
              module: "@permitzip/bim-script: defineScript",
              ...(index.send_once ? { send_once: `script_id; topic:"${SENDING_SCRIPTS.name}"` } : {}),
            };
            const keys = catalog.map(({ namespace, count }) => namespace ? `${namespace} (${count})` : "");
            const resolve = (topic: string) => kitTopic(topic.toLowerCase())?.name;
            const compact = compactReferenceHints(hints, keys, resolve, REFERENCE_INDEX_LIMIT, recipes);
            if (compact.kit.every((line, i) => line !== keys[i]) && JSON.stringify(compact).length < REFERENCE_INDEX_LIMIT) return compact;
            // Keep every lookup, namespace count and the runner's reason.
            // Compact again from the original hints so freed space can go
            // back to whole namespace examples and recipe titles.
            return compactReferenceHints({
              ...hints,
              rules: indexRules(true),
            }, keys, resolve, REFERENCE_INDEX_LIMIT, recipes);
          }), args.offset);
        };
        if (!args.target_add_ons) return answer();
        const scope = targetAddOnSet(args.target_add_ons);
        return "refused" in scope ? failure(scope.refused) : withPackSet(scope.set, answer);
      } catch (err) {
        console.error("[mcp:bim_script_reference] failed", err);
        return failure(`The script reference couldn't be read: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "bim_check_output",
    {
      title: "Check a script",
      annotations: READ_ONLY_TOOL,
      description:
        "Check syntax, lint and unknown kit calls or commands by line without running or saving the script. " +
        "With project_id and model_id, preview reads and strict-provenance notes or check output in the kernel. Without a model, only parse output. Fix has_issues findings and reuse script_id.",
      inputSchema: { project_id: target.project_id.optional(), model_id: target.model_id.optional(), ...BRANCH_ARG, ...area, script: scriptArg.optional(), selection: selectionArg, output: z.record(z.string(), z.unknown()).optional() },
    },
    async (args, extra) => {
      try {
        const body: Record<string, unknown> = {};
        let ok = true;
        let checkedReads: ScriptReads | null = null;
        let checkedSource = "";
        let scriptId: string | undefined;
        let excerptNext: string | undefined;
        let kernelNext: string | undefined;
        if (args.script && !("key" in args.script)) {
          const store = helpers.previews?.(extra) ?? null;
          const now = nowMs(helpers);
          const ownerId = store ? (await helpers.library(extra)).callerId : "";
          const text = await scriptText(store, ownerId, args.script, now);
          if (!text.ok) {
            return json({
              status: "has_issues",
              message: text.message,
              ...(text.excerpt ? { excerpt: text.excerpt } : {}),
              ...idPart(text.scriptId, true),
              ...(text.excerpt && text.scriptId ? { fix_hint: inspectHint(text.scriptId) } : {}),
            });
          }
          // What the run refuses before its code matters, in the run's own words (scriptPreflight): the declared parameters here, and a strict-provenance model's Storybook note once the model is read below.
          const preflight = scriptPreflight(text.source);
          const findings: { line: number; rule: string; message: string; next?: string }[] = [...(await syntaxFindings(text.source)), ...lintScript(text.source), ...preflight.findings].sort((a, b) => a.line - b.line);
          if (!text.reads) findings.push({ line: 0, rule: "shape", message: text.readsProblem ?? "Give the script's reads." });
          const listed = capped(findings, MAX_FINDINGS);
          body.findings = listed.shown.map((f) => ({ line: f.line, rule: f.rule, message: f.message, ...(f.next ? { next: f.next } : {}) }));
          if (listed.more > 0) body.more_findings = listed.more;
          const firstLineFinding = findings.find((f) => f.line > 0);
          const excerptLine = firstLineFinding?.line ?? findings.map((f) => extractErrorLineNumber(f.message)).find((n): n is number => n !== null) ?? null;
          const excerpt = excerptLine !== null ? buildLineExcerpt(text.source, excerptLine) : null;
          if (excerpt) body.excerpt = excerpt;
          ok = findings.length === 0;
          checkedReads = text.reads;
          checkedSource = text.source;
          const warnings: { line: number; rule: string; message: string; code?: string; next?: string }[] = [
            ...(text.reads ? readsWarnings(text.source, text.reads) : []),
            ...kitUseWarnings(text.source),
            ...nativeFirstSourceWarnings(text.source),
            ...sheetValueWarnings(text.source),
            ...preflight.warnings,
          ];
          const declared = declaredReadsOf(text.source);
          if (text.reads && declared && canonicalJson(declared) !== canonicalJson(text.reads)) {
            warnings.push({ line: text.source.split("\n").findIndex((l) => /\breads\s*:/.test(l)) + 1, rule: "reads", message: `The script declares reads ${canonicalJson(declared)} but this call sends ${canonicalJson(text.reads)}. A run is refused unless they match: send the reads the script declares.`, next: declaredReadsNext(canonicalJson(declared)) });
          }
          if (warnings.length > 0) body.warnings = warnings.map((w) => ({ line: w.line, rule: w.rule, ...(w.code ? { code: w.code } : {}), message: w.message, ...(w.next ? { next: w.next } : {}) }));
          const kept = text.reads ? (!text.changed && text.base ? text.base : await keepQuietly(store, ownerId, text.source, text.reads, now)) : null;
          scriptId = kept?.id;
          if (excerpt && scriptId) body.fix_hint = inspectHint(scriptId);
          if (excerpt && scriptId && excerptLine !== null) excerptNext = scriptLinesNext(scriptId, excerptLine);
        }
        const mergeOutputWarnings = (outputWarnings: readonly { line: number; rule: string; code: string; message: string }[]) => {
          if (outputWarnings.length === 0) return;
          const existing = Array.isArray(body.warnings) ? (body.warnings as { line: number; rule: string; code?: string; message: string }[]) : [];
          const seen = new Set(existing.map((w) => (w.code ? `${w.rule}:${w.code}` : `${w.rule}:${w.line}:${w.message}`)));
          const merged = [...existing];
          for (const w of outputWarnings) {
            const key = `${w.rule}:${w.code}`;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push({ line: w.line, rule: w.rule, code: w.code, message: w.message });
          }
          body.warnings = merged;
        };
        if ((args.script || args.output) && args.model_id && args.project_id) {
          const modelArgs = validateBranchModelArgs({
            project_id: args.project_id,
            model_id: args.model_id,
            ...(args.branch !== undefined ? { branch: args.branch } : {}),
            level: args.level,
            zone: args.zone,
          });
          await helpers.withModel(extra, modelArgs, async (session) => {
            const policy = session.upgradePolicy();
            const features = sliceFeatures(policy);
            const head = session.model();
            if (checkedSource && head.settings.strictProvenance === true) {
              // The run stops an edit with no Storybook note on this model; say it now, in the run's words.
              const strict = scriptPreflight(checkedSource, { strictProvenance: true });
              const noteFindings = strict.findings.filter((f) => f.rule === "provenance");
              const [firstNote] = noteFindings;
              const noteWarnings = strict.warnings.filter((w) => w.rule === "provenance");
              if (firstNote) {
                const listed = Array.isArray(body.findings) ? (body.findings as { line: number; rule: string; message: string }[]) : [];
                body.findings = capped([...listed, ...noteFindings].sort((a, b) => a.line - b.line), MAX_FINDINGS).shown;
                if (!body.excerpt) {
                  const excerpt = buildLineExcerpt(checkedSource, firstNote.line);
                  if (excerpt) {
                    body.excerpt = excerpt;
                    if (scriptId) body.fix_hint = inspectHint(scriptId);
                  }
                }
                ok = false;
              }
              if (noteWarnings.length > 0) {
                const listed = Array.isArray(body.warnings) ? (body.warnings as { line: number; rule: string; message: string }[]) : [];
                body.warnings = [...listed, ...noteWarnings];
              }
            }
            let slice: ModelSlice | undefined;
            if (checkedReads) {
              const reads = checkedReads;
              slice = await scriptReadSlice(head, (model, arrivalLevelReaders) =>
                sliceModel(model, reads, args.selection ?? [], features, {}, { arrivalLevelReaders }),
                scopedSurfaceReader(helpers, extra, modelArgs, head), { source: checkedSource, reads });
              body.reads = sliceSummary(slice);
            }
            if (args.output) {
              const output = withModelStatePacks(head, () => parseScriptOutput(args.output));
              if (output.kind === "part_types") await drawingEngine(helpers);
              const check = withModelStatePacks(head, () => checkScriptOutput(head, output, { features, ...(slice ? { slice } : {}) }));
              const outWarnings = check.kind === "edits" && check.warnings ? check.warnings : [];
              body.output = {
                status: check.ok ? "ok" : "has_issues",
                revision: head.revision,
                checks: checkLines(check),
                ...(outWarnings.length > 0 ? { warnings: capped(outWarnings, MAX_FINDINGS).shown } : {}),
              };
              mergeOutputWarnings(outWarnings);
              const refused = refusedBatch(check);
              if (refused) {
                Object.assign(body, { kernel_code: refused.kernel_code, ...cappedElementIds(refused.element_ids) });
                kernelNext = refused.next ?? kernelRefusalNext(refused.kernel_code, refused.element_ids);
              }
              ok = ok && check.ok;
            }
          });
        } else if (args.output) {
          const output = parseScriptOutput(args.output);
          const outWarnings = nativeFirstOutputWarnings(output);
          body.output = {
            status: "parsed",
            kind: output.kind,
            message: "Give project_id and model_id to check it against the model.",
            ...(outWarnings.length > 0 ? { warnings: capped(outWarnings, MAX_FINDINGS).shown } : {}),
          };
          mergeOutputWarnings(outWarnings);
        }
        if (!args.script && !args.output) return failure("Give script (to lint it and see its reads) or output (to check a change set).");
        const next = !args.script ? issueNext(body, kernelNext) : ok ? { next: `Run it with bim_run_script${scriptId ? ` and script: { id: "${scriptId}" }` : ""} (a preview; nothing is saved).` } : issueNext(body, kernelNext ?? excerptNext);
        if (Array.isArray(body.warnings)) Object.assign(body, warningFields(body.warnings));
        return json({ status: ok ? "ok" : "has_issues", ...body, ...idPart(scriptId, !ok), ...next });
      } catch (err) {
        if (err instanceof ScriptOutputError) return json({ status: "has_issues", message: err.message });
        console.error("[mcp:bim_check_output] failed", err);
        return failure(`The script couldn't be checked: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  const clashesObjectSchema = z
    .object({
      enabled: z.boolean().optional(),
      compare: z.boolean().optional(),
      scope: z.enum(CLASH_SCOPES).optional(),
      ruleset: z.enum(["default", "coordination", "documents", "issue", "constructability"]).optional(),
      stage: z.enum(CHECK_STAGES).optional(),
      types: z.array(z.enum(CLASH_TYPES)).max(CLASH_TYPES.length).optional(),
      min_severity: z.enum(CLASH_SEVERITIES).optional(),
      detail: z.enum(CLASH_DETAIL_LEVELS).optional(),
      level: z.string().min(1).max(80).optional(),
      ids: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),
      involving: z.boolean().optional(),
      id_prefix: z.string().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
      include_linked: z.boolean().optional(),
      tolerance_in: z.number().min(0).max(12).optional(),
      soft_clearance_in: z.number().min(0).max(24).optional(),
      structure_clearance_in: z.number().min(0).max(24).optional(),
      max_findings: z.number().int().min(1).max(100, { error: "is at most 100. Read the rest with offset: each report gives the next_offset." }).optional(),
      skip_rules: z.array(z.string().min(1).max(60)).max(40).optional(),
      only_rules: z.array(z.string().min(1).max(60)).min(1).max(40).optional(),
    })
    .strict();

  const clashesArg = z
    .union([z.boolean(), z.record(z.string(), z.unknown())])
    .optional()
    .describe("Pass true or options: scope (touched|level|all), types (hard, self, soft, clearance), min_severity (error|warning|info; \"hard\" is a type, not a severity), detail, level, ids, involving, id_prefix, only_rules, include_linked, tolerance_in, max_findings (<=100). coverage.whole_model: false covers part of the model (use scope: \"all\" for all). Pass next_offset as offset; compare: true shows introduced/retained/resolved; page changes with changes.next_offset.");

  server.registerTool(
    "bim_run_script",
    {
      title: "Run a script (preview)",
      annotations: READ_ONLY_TOOL,
      description:
        `Preview ${options.runsWhere ?? SEALED_MACHINE_WORDS}. No saved edits. ` +
        "Review changes, clashes and exports. Keep script_id and apply_with. Adjust inputs after a limit.",
      inputSchema: { project_id: target.project_id, model_id: target.model_id.optional(), ...BRANCH_ARG, ...area, script: scriptArg, values: valuesArg, selection: selectionArg, selection_context: selectionContextArg, clashes: clashesArg,
        governance: z.enum(["compact", "full"]).optional(),
        resume_render: resumeRender.optional(),
        request: z.string().min(1).max(100).optional().describe("The id of the request this is for (wait_for_requests)."),
        queue_in_editor: z.boolean().optional().describe("Queue edits preview in editor.") },
    },
    async (args, extra) => onceThrough("run", args, extra, async () => {
      const startedAt = Date.now();
      try {
        const blocked = await machineWords(helpers, extra);
        if (blocked) return json({ status: "refused", message: blocked, nothing_changed: true });
        const lib = await helpers.library(extra);
        const resolved = await resolveScript(helpers, extra, lib, args.script);
        if (!resolved.ok) return unresolved(resolved);
        const store = helpers.previews?.(extra) ?? null;
        const kept = resolved.script.kept;
        const sid = kept?.id;
        const values = valuesOf(args.values);
        const parsedPin = parseSelectionContext(args.selection_context);
        if (!parsedPin.ok) return json({ status: "refused", message: parsedPin.message, nothing_changed: true });
        const pin = parsedPin.context;
        const normTarget = args.model_id && !pin ? validateBranchModelArgs({ model_id: args.model_id, ...(args.branch !== undefined ? { branch: args.branch } : {}) }) : null;
        const effectiveModelId = normTarget ? normTarget.model_id : args.model_id;
        const effectiveBranch = normTarget ? normTarget.branch : args.branch;
        let parsedClashes: RunClashesInput | undefined;
        if (typeof args.clashes === "boolean") {
          parsedClashes = args.clashes;
        } else if (args.clashes !== undefined) {
          // A value the check doesn't take is refused with the values it does take and the nearest one meant
          // ("hard" is a clash type, not a severity), the same words checks.clashes gives inside a script.
          const raw = args.clashes;
          const words = clashOptionsIssue({ scope: raw.scope, minSeverity: raw.min_severity, types: raw.types, detail: raw.detail, offset: raw.offset, idPrefix: raw.id_prefix, stage: raw.stage }, "tool");
          if (words) return json({ status: "refused", message: `Invalid clashes option: ${words}`, ...(sid ? { script_id: sid } : {}), nothing_changed: true });
          const parsed = clashesObjectSchema.safeParse(args.clashes);
          if (!parsed.success) {
            return json({ status: "refused", message: `Invalid clashes config: ${parsed.error.issues.map((i) => `${i.path.join(".") || "clashes"}: ${i.message}`).join("; ")}`, nothing_changed: true });
          }
          parsedClashes = parsed.data;
        }
        // An id and an explicit line allow the same grant to reconnect without carrying a selection or checkout across sessions.
        const explicit = args.model_id && (effectiveBranch || parseBranchModelId(args.model_id)) && !pin && !args.request && !args.selection && sid &&
          typeof args.script === "object" && args.script && "id" in args.script && args.script.id === sid && !("replace" in args.script);
        const runSeed = pinnedOutputHash(resolved.script.seed, pin);
        const conv = helpers.scope(extra, args.project_id).conversationId;
        const stopped = STOPPED.get(conv) ?? new Map<string, Extract<ScriptRunResult, { ok: false }>>();
        let repeated = false;
        const run = await runScriptFor(helpers, extra, { ...args, model_id: effectiveModelId, ...(effectiveBranch !== undefined ? { branch: effectiveBranch } : {}), selection_context: pin }, resolved.script, values, (slice) => {
          const before = stopped.get(stoppedKey(runSeed, values, slice.revision));
          repeated = before !== undefined;
          return before ?? null;
        });
        // The apply names the line the preview ran on: the connection's branch after branches.checkout,
        // even with no branch argument. Approvals and stale checks then compare
        // against that branch's head, never Main's (a Main edit can't grey out a branch approval).
        const landedModelId = landedModelIdOf(effectiveModelId, pin, run.head.modelId);
        // Main is also a concrete target. A bare id could follow a later checkout.
        const landedBranch = landedModelId !== effectiveModelId ? undefined
          : !pin && run.branchesAvailable && effectiveModelId && !parseBranchModelId(effectiveModelId) ? "main" : effectiveBranch;
        const clashOptions = resolveRunClashOptions(parsedClashes, args.level);
        const got = await checked(helpers, run, clashOptions, { extra, projectId: args.project_id });
        const allowPriv = run.slice.includePrivateNotes === true;
        if ("stopped" in got) {
          if (got.stopped.code.startsWith("cap_") && !repeated) {
            stopped.set(stoppedKey(runSeed, values, run.slice.revision), got.stopped);
            STOPPED.set(conv, stopped);
          }
          return json(stoppedBody(got.stopped, repeated, sid, run.head, allowPriv, resolved.script.source));
        }
        if ("refused" in got) {
          const errLine = extractErrorLineNumber(got.refused);
          const excerpt = errLine !== null ? buildLineExcerpt(resolved.script.source, errLine) : null;
          return json({
            status: "has_issues",
            message: clip(got.refused),
            ...(excerpt ? { excerpt } : {}),
            kernel_code: got.kernel_code,
            ...cappedElementIds(got.element_ids),
            ...blockingDecisionFields(got.refused, run.head, allowPriv),
            ...idPart(sid, true),
            ...(sid && excerpt ? { fix_hint: inspectHint(sid) } : {}),
            ...nextField(got.next ?? kernelRefusalNext(got.kernel_code, got.element_ids), sid && excerpt && errLine !== null ? scriptLinesNext(sid, errLine) : undefined),
            nothing_changed: true,
          });
        }
        if (pin && got.output.kind !== "edits") return json({ status: "refused", message: "An attached model selection is for model scripts, not a part-library save. Nothing changed.", nothing_changed: true });
        const manifest = run.result.ok ? run.result.manifest : undefined;
        if (!resolved.script.saved && manifest && canonicalJson(manifest.reads) !== canonicalJson(resolved.script.reads)) {
          // The same text kept with the reads it declares, so the next run names an id instead of sending the script again.
          const declared = await keepQuietly(store, lib.callerId, resolved.script.source, manifest.reads, nowMs(helpers));
          const how = declared ? `Run it again with script: { id: "${declared.id}" }: the same script, kept with the reads it declares.` : "Run it with the reads it declares.";
          return json({ status: "has_issues", message: `The script declares reads ${canonicalJson(manifest.reads)} but was run with ${canonicalJson(resolved.script.reads)}. ${how}`, ...(declared ? { script_id: declared.id } : {}), next: declared ? `script: { id: "${declared.id}" }` : declaredReadsNext(canonicalJson(manifest.reads)), nothing_changed: true });
        }
        if (got.output.kind === "edits" && got.output.showcase) {
          if (args.resume_render || args.request || args.queue_in_editor) throw new ScriptToolRefusal("Run a showcase request separately.");
          return await showcaseResult(helpers, extra, lib.callerId, resolved.script, args, values, args.selection, run, got.output.showcase, got.hash);
        }
        if (mixesStandaloneWrites(got.output)) {
          return json({ status: "refused", message: SEPARATE_WRITES, ...previewBoard(run, run.head, []), nothing_changed: true });
        }
        const report = got.output.report ? { report: got.output.report } : {};
        const renderRequests = got.output.kind === "branch_action" ? [] : (got.output.renders ?? []);
        const action = got.output.kind === "edits" && got.output.reviewActions === true;
        const exportRequests = action || got.output.kind === "branch_action" ? [] : (got.output.exports ?? []);
        const analysisRequests = action || got.output.kind === "branch_action" ? [] : (got.output.analyses ?? []);
        const readOnly = got.output.kind === "edits" && got.output.steps === 0;
        const { resume_render: poll, ...renderArgs } = args;
        // Resolve the actual export on every call, including inline sheet scripts.
        // A different checkout cannot match the receipt, even with a copied run id.
        const drawingExport = !pin && !args.request && !args.selection &&
          exportRequests.every(r => (r.target === "pdf" || r.target === "png") && !r.zip && !r.render && (r.scope.kind === "sheet" || r.scope.kind === "sheets" || r.scope.kind === "view"));
        const resumable = readOnly && args.model_id && exportRequests.length && !analysisRequests.length && !renderRequests.length &&
          (drawingExport || (explicit && exportRequests.every(r => r.render && !r.zip)));
        if (poll && (!resumable || !helpers.applyResume?.scopeId || !helpers.applyResume.renders)) {
          return json({ status: "refused", message: "This call cannot collect that render. Use the original read-only export arguments.", nothing_changed: true });
        }
        const branchMeta = run.branchesAvailable
          ? {
              branch: run.branchRef
                ? { id: run.branchRef.branchId, name: run.branchRef.name, base_revision: run.branchRef.baseRevision }
                : null,
            }
          : {};
        const exportTarget = exportRequests.length && args.model_id ? exportSourceArgs(args, run.head.modelId) : undefined;
        const exportIssue = got.output.kind === "edits" && !readOnly && exportRequests.length ? (helpers.exportDestinationIssue?.(exportTarget ?? args) ?? await exportScopeIssue("after" in got.change ? got.change.after : run.head, exportRequests, exportProjectIdFor(helpers, args, "after" in got.change ? got.change.after : run.head))) : undefined;
        const plannedExports = !readOnly && exportRequests.length > 0 && got.output.kind !== "branch_action"
          ? scriptExportManifest(exportTarget ?? args, got.output.kind, run.slice.revision, exportRequests) : undefined;
        // What this server does on apply (the gate the apply asks), beside `approval`, the result's risk tier.
        const approvalAsked = { approval_asks: approvalAsks(helpers.approvals, { exportsFiles: Boolean(plannedExports) }) };
        const plannedAnalyses = !readOnly && analysisRequests.length > 0
          ? {
              dry_run: true,
              requests: analysisRequests.map((req) => ({
                engine: req.engine,
                ...(req.label ? { label: req.label } : {}),
                writeback: req.writeback === true,
                ...(req.options ? { options: req.options } : {}),
              })),
            }
          : undefined;
        const pinnedSheet = run.verifyLinks && resolved.script.reads.linkedRevisions
          ? { modelId: run.head.modelId, revisions: resolved.script.reads.linkedRevisions, verify: run.verifyLinks } : undefined;
        let renderedImages: readonly ScriptRenderedImage[] = [];
        let renderNote: string | undefined;
        let exportedFiles: readonly ScriptExportedFile[] = [];
        let exportNote: string | undefined;
        let renderRunId: string | undefined;
        let analysisResults: readonly ScriptAnalysisResult[] = [];
        let writebackPreviewCount = 0;
        let hasPreviewWriteback = false;
        let analysisNote: string | undefined;
        if (plannedAnalyses && !helpers.runAnalyses) {
          analysisNote = "This host does not configure external simulation workers; queued analyses will be skipped after apply.";
        }
        let cachedPreviewModel: ModelState | undefined;
        const hasStagedEdits = (got.output.kind === "edits" && got.output.steps > 0) || (got.output.kind === "part_types" && got.output.types.length > 0);
        const previewModel = (): ModelState => {
          if (cachedPreviewModel) return cachedPreviewModel;
          if (got.output.kind === "edits" && "after" in got.change) {
            cachedPreviewModel = got.change.after;
            return cachedPreviewModel;
          }
          // Replay from `run.head` (the exact validated snapshot) under `run.slice.features`
          // so transient rendered previews match the reports/checks.
          const featureSet = new Set(run.slice.features);
          cachedPreviewModel = withModelStatePacks(run.head, () => withUpgradePolicy((f) => featureSet.has(f), () => {
            let m = run.head;
            const at = new Date().toISOString();
            if (got.output.kind === "edits" && got.output.steps > 0) {
              for (const batch of got.output.batches) {
                const res = executeCommand(m, batch, { actorId: "script-preview", at });
                if (!res.ok) {
                  throw new Error(`Preview replay refused: ${res.error.message}`);
                }
                m = res.model;
              }
            } else if (got.output.kind === "part_types" && got.output.types.length > 0) {
              const res = executeCommand(
                m,
                { type: "save_part_types", label: "Preview part types for export", types: [...got.output.types] },
                { actorId: "script-preview", at },
              );
              if (res.ok) m = res.model;
            }
            return m;
          }));
          return cachedPreviewModel;
        };
        const renderModelId = args.model_id ?? landedModelId;
        if (renderRequests.length > 0 && renderModelId) {
          if (helpers.renderImages) {
            try {
              // Modeled parts in 3D views and on sheets draw from their solids, as the exports below do: checked() loaded the engine.
              const rendered = previewModel();
              // A saved 3D view draws the linked models (the architect's IFC) as context: load them once for these renders.
              let linkedSources: readonly LinkedSurfaceSource[] | undefined;
              if (renderNeedsLinked3d(rendered, renderRequests)) {
                if (run.hostLinkedSources !== undefined) {
                  linkedSources = run.hostLinkedSources;
                } else if (!helpers.linkedSurfaces) {
                  renderNote = "This host provides no linked geometry. The 3D render shows the model only.";
                } else {
                  try {
                    const fetched = await readLinked(helpers, extra, args.project_id, run.head.modelId);
                    linkedSources = fetched.sources;
                    renderNote = fetched.note ?? undefined;
                  } catch (err) {
                    renderNote = `Linked models could not be loaded for the 3D render (${err instanceof Error ? err.message : String(err)}); it shows the model only.`;
                  }
                }
              }
              renderedImages = await helpers.renderImages(extra, { project_id: args.project_id, model_id: renderModelId }, rendered, renderRequests, {
                ...(linkedSources?.length ? { linkedSources } : {}),
                ...(pinnedSheet ? { pinnedSheet } : {}),
                signal: extra.signal,
                onNote: (words) => { renderNote = [renderNote, words].filter(Boolean).join(" "); },
              });
              if (renderedImages.some(im => im.pdfPlaceholderCount)) {
                renderNote = [renderNote, "PNGs with pdf_placeholder_count show placed PDF pages as labeled frames. Open the sheet in the editor or inspect the exported PDF to check the page content."].filter(Boolean).join(" ");
              }
            } catch (err) {
              renderNote = `Sheet/view image rendering failed: ${err instanceof Error ? err.message : String(err)}`;
            }
          } else {
            renderNote = "This host has no image renderer configured for ctx.render requests.";
          }
        }
        if (readOnly && exportRequests.length > 0) {
          try {
            if (!args.model_id) throw new Error("Give model_id to export a saved model.");
            const target = { project_id: args.project_id, model_id: args.model_id };
            const result = await checkedRender(helpers, extra, { ...target, ...(effectiveBranch ? { branch: effectiveBranch } : {}) }, run, lib.callerId,
              resumable ? { args: renderArgs, requests: exportRequests, startedAt, ...(poll ? { poll } : {}) } : null, async () => {
                const model = await confirmedExportModel(helpers, extra, target, { modelId: run.head.modelId, revision: run.head.revision, branchStart: run.branchStart });
                const pngRequests = exportRequests.flatMap((r): ScriptRenderRequest[] =>
                  r.target === "png" && (r.scope.kind === "sheet" || r.scope.kind === "view")
                    ? [{ kind: r.scope.kind, targetId: r.scope.kind === "sheet" ? r.scope.sheetId : r.scope.viewId, label: r.label, ...(r.image ?? {}) }]
                    : []);
                let linkedSources: readonly LinkedSurfaceSource[] | undefined;
                if (pngRequests.length > 0 && renderNeedsLinked3d(model, pngRequests)) {
                  if (run.hostLinkedSources !== undefined) {
                    linkedSources = run.hostLinkedSources;
                  } else if (helpers.linkedSurfaces) {
                    try {
                      const fetched = await readLinked(helpers, extra, args.project_id, model.modelId);
                      linkedSources = fetched.sources;
                    } catch {
                      // Non-fatal: 3D PNG renders native geometry without linked halftone context.
                    }
                  }
                }
                return writeScriptExports(helpers, extra, target, model, exportRequests, false, {
                  ...(pinnedSheet ? { pinnedSheet } : {}),
                  ...(linkedSources?.length ? { linkedSources } : {}),
                  // A presentation render lives beyond one call. Its presence
                  // must not make an unapproved PDF/PNG in the batch uncancellable.
                  ...(!exportRequests.some((r) => r.render) || exportRequests.some((r) => r.target === "pdf" || r.target === "png" || r.zip) ? { signal: extra.signal } : {}),
                });
              });
            if ("answer" in result) return result.answer;
            exportedFiles = result.receipt.files;
            const moved = exportedFiles?.length ? await rebasedWhileWriting(helpers, extra, target, { modelId: run.head.modelId, revision: run.head.revision, branchStart: run.branchStart }) : null;
            exportNote = [result.receipt.note, moved].filter(Boolean).join(" ") || undefined;
            renderRunId = result.runId;
          } catch (err) {
            exportNote = `File export failed: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        if (readOnly && analysisRequests.length > 0) {
          if (!helpers.runAnalyses) {
            analysisResults = skippedAnalysisResults(analysisRequests, NO_ANALYSIS_RUNNER_WORDS);
            analysisNote = NO_ANALYSIS_RUNNER_WORDS;
          } else if (!effectiveModelId) {
            analysisResults = analysisRequests.map((req) => ({
              engine: req.engine,
              ...(req.label ? { label: req.label } : {}),
              status: "failed",
              error: "Give model_id to run external analyses against a saved model.",
            }));
          } else {
            try {
              // bim_run_script is READ_ONLY_TOOL: always run external analyses in dryRun mode
              // and never mutate the saved model here. Writeback lands only via bim_apply_output.
              const { runAnalyses } = helpers;
              const rawResults = await duringAnalyses(() => runAnalyses({
                extra,
                projectId: args.project_id,
                modelId: effectiveModelId,
                model: run.head,
                requests: analysisRequests,
                dryRun: true,
              }));
              analysisResults = rawResults.map((res, idx) => {
                const req = analysisRequests[idx];
                if (res.status === "completed" && req?.writeback === true) {
                  const countFromCommands = res.writebackCommands?.length ?? 0;
                  const countFromSummary =
                    typeof res.summary?.proposedWritebackCommandCount === "number" &&
                    Number.isFinite(res.summary.proposedWritebackCommandCount)
                      ? Math.max(0, Math.trunc(res.summary.proposedWritebackCommandCount))
                      : 0;
                  const previewCount = countFromCommands > 0 ? countFromCommands : countFromSummary;
                  if (previewCount > 0) {
                    writebackPreviewCount += previewCount;
                    hasPreviewWriteback = true;
                  }
                  const { writebackCommands: _stripped, ...rest } = res;
                  return {
                    ...rest,
                    summary: {
                      ...(rest.summary ?? {}),
                      writebackPreviewCount: previewCount,
                    },
                  };
                }
                if (res.writebackCommands && res.writebackCommands.length > 0) {
                  const { writebackCommands: _stripped, ...rest } = res;
                  return rest;
                }
                return res;
              });
            } catch (err) {
              const message = `External analysis execution failed: ${err instanceof Error ? err.message : String(err)}`;
              analysisNote = message;
              analysisResults = analysisRequests.map((req) => ({
                engine: req.engine,
                ...(req.label ? { label: req.label } : {}),
                status: "failed",
                error: message,
              }));
            }
          }
        }
        if (run.verifyLinks && (run.linkedReportOnly || got.clashes !== undefined || (pinnedSheet && (renderRequests.length || exportRequests.length))) && !await run.verifyLinks()) {
          throw new ScriptToolRefusal(
            pinnedSheet && (renderRequests.length || exportRequests.length)
              ? "IFC access or registration changed during sheet output. Read Main again."
              : "IFC access or registration changed during the run. Read Main again.",
          );
        }
        // Every preview, including report-only scripts and part generators, shares these source warnings.
        const sheetWarnings = sheetValueWarnings(resolved.script.source);
        const withImages = (payload: Record<string, unknown> & { warnings?: readonly { line: number }[] }): ToolResult => {
          const coverage = linkedSliceCoverage(run.hostLinkedSources, run.slice.linkedSources);
          const linkedNote = [
            run.linkedNote ?? got.linkedNote,
            coverage ? "The in-script linked model slice is partial. Linked queries and in-script clash checks may miss obstacles, and building code checks may miss stairs." : undefined,
          ].filter(Boolean).join(" ");
          const still = stillPreviewOf(exportedFiles);
          const extraMeta: Record<string, unknown> = {
            ...(still ? { still_preview: { image_index: renderedImages.length + 1, file_index: still.fileIndex } } : {}),
            ...(renderedImages.length > 0
              ? {
                  rendered_images: renderedImages.map((im, i) => ({
                    index: i + 1,
                    label: im.label,
                    kind: im.kind,
                    target_id: im.targetId,
                    target_name: im.targetName,
                    revision: im.revision,
                    ...(hasStagedEdits ? { staged_preview: true } : {}),
                    width_px: im.widthPx,
                    height_px: im.heightPx,
                    dpi: im.dpi,
                    ...(im.sizedBy ? { sized_by: im.sizedBy } : {}),
                    region_mm: im.regionMm,
                    ...(im.pdfPlaceholderCount ? { pdf_placeholder_count: im.pdfPlaceholderCount } : {}),
                  })),
                }
              : {}),
            ...(renderNote ? { render_note: renderNote } : {}),
            ...(linkedNote ? { linked_note: linkedNote } : {}),
            ...(coverage ? { linked_slice_coverage: coverage } : {}),
            ...(run.linkedRevisions ? { linked_revisions: run.linkedRevisions } : {}),
            ...exportedFileFields(exportedFiles),
            ...(renderRunId ? { run_id: renderRunId } : {}),
            ...(plannedExports ? {
              export_manifest: { ...plannedExports, status: payload.apply_with ? "pending_approval" : "not_ready" },
              export_note: "No file was created during preview.",
            } : {}),
            ...(exportNote ? { export_note: exportNote } : {}),
            ...(analysisResults.length > 0 ? { analyses: analysisResults.map(formatAnalysisResult) } : {}),
            ...(plannedAnalyses ? {
              analyses: plannedAnalyses.requests.map((r) => ({
                engine: r.engine,
                ...(r.label ? { label: r.label } : {}),
                status: "queued",
                writeback: r.writeback,
              })),
              analysis_manifest: { ...plannedAnalyses, status: payload.apply_with ? "pending_approval" : "not_ready" },
            } : {}),
            ...(analysisNote ? { analysis_note: analysisNote } : {}),
          };
          const full = { ...payload, ...extraMeta, ...warningFields([...(payload.warnings ?? []), ...sheetWarnings]) };
          if (!still && renderedImages.length === 0) return json(full);
          return {
            content: [
              { type: "text", text: stringifyToolJson(full) },
              ...renderedImages.map((im) => ({ type: "image" as const, data: im.png.toString("base64"), mimeType: "image/png" })),
              ...(still ? [{ type: "image" as const, data: Buffer.from(still.png).toString("base64"), mimeType: "image/png" }] : []),
            ],
          };
        };
        // Never pair an old file with today's report or preview.
        if (poll && !renderRunId) return json({ status: "refused", message: "Could not collect this render. Check the model's files before starting a new render.", nothing_changed: true });
        if (poll && poll.revision !== run.head.revision) return withImages({
          status: "reported", ...branchMeta, revision: poll.revision, current_revision: run.head.revision,
          message: `File receipt for revision ${poll.revision}. The current revision is ${run.head.revision}.`, nothing_changed: true,
        });
        const changeCounts = got.change.summary;
        const noModelChanges = Boolean(pin) && changeCounts.creates + changeCounts.edits + changeCounts.deletes === 0;
        const selectionEvidence = pin ? {
          selection_evidence: { context: pin, changed_selected_ids: pin.element_ids.filter((id) => got.change.changedIds.includes(id)) },
          nothing_changed: true,
        } : {};
        const hasAnalysisWriteback = analysisRequests.some((r) => r.writeback === true);
        const effectiveSelection = pin?.element_ids ?? args.selection;
        // Library part types use their unmodified output hash for provenance.
        const boundHash = got.output.kind === "part_types" ? got.hash : scriptPreviewHash(editEvidence(got, run), pin, run.head.modelId, run.linkedRevisions);
        // What the approved call carries back, so a changed registration is named instead of a bare hash mismatch.
        // An edit or a merge proposal also carries where its branch's numbers start: after a rebase the same script can make
        // the same output on the same number again, and that preview is new work, never a retry of the one saved before.
        // Whether it read private notes too: the saved answer needs that access for as long as it can be read again.
        const proposes = got.output.kind === "branch_action" && got.output.branchAction.action === "propose_merge";
        const lineArgs = {
          ...(run.linkedRevisions ? { linked_revisions: run.linkedRevisions } : {}),
          ...((got.output.kind === "edits" || proposes) && run.branchStart ? { branch_start: run.branchStart } : {}),
          ...(got.output.kind === "edits" && helpers.includePrivateNotes ? { private_notes: run.slice.includePrivateNotes === true } : {}),
        };
        // A branch name or a thread bookmark can change between preview and approval,
        // even when both models have the same revision. Pin both the kept preview
        // and the generated call to the copy the export manifest names.
        const pinnedExport = plannedExports && !pin ? exportTarget : undefined;
        const previewModelId = pinnedExport?.model_id ?? landedModelId;
        const previewBranch = pinnedExport ? (run.branchesAvailable ? pinnedExport.branch : undefined) : landedBranch;
        const ran: KeptPreview = { projectId: args.project_id, modelId: previewModelId ?? null, ...(previewBranch !== undefined ? { branch: previewBranch } : {}), line: run.head.modelId, level: args.level ?? null, zone: args.zone ?? null, values, selection: effectiveSelection ?? null, ...(pin ? { selectionContext: pin } : {}), outputHash: boundHash, at: nowMs(helpers) };
        if (got.output.kind === "edits" && (got.output.steps === 0 || noModelChanges)) {
          const coordActions = got.output.coordinationActions ?? [];
          if (got.output.steps === 0 && !noModelChanges && coordActions.length > 0 && effectiveModelId && !action && !pin) {
            const coordState = run.coordinationState ?? null;
            const currentBranchId = run.branchRef?.branchId ?? run.branch ?? MAIN_LINE_ID;
            const policy = coordState?.policy ?? DEFAULT_COORDINATION_POLICY;
            const evalCoord = evaluateCoordinationApproval(coordActions, policy);
            const coordPreview = previewCoordinationActions(coordState, currentBranchId, coordActions);
            const byId = await notePreviewQuietly(store, kept, ran);
            const script = byId && kept ? { script: { id: kept.id } } : { script: scriptEcho(resolved.script), values, ...(effectiveSelection ? { selection: effectiveSelection } : {}) };
            const coordApproval = evalCoord.requiresApproval ? "ask_every_time" as const : "session_allowed" as const;
            const coordAsks = evalCoord.confirmsQuestionDecision
              ? approvalAsks(helpers.approvals, { exportsFiles: false, confirmsQuestionDecision: true })
              : evalCoord.requiresApproval
                ? approvalAsks(helpers.approvals, { exportsFiles: false })
                : "not_asked" as const;
            return withImages({
              status: "previewed",
              kind: "edits",
              label: got.output.label,
              ...branchMeta,
              steps: 0,
              changes: { creates: 0, edits: 0, deletes: 0 },
              coordination: run.coordinationUnread ? { ...coordPreview, unchecked: true } : coordPreview,
              ...report,
              approval: coordApproval,
              ...(evalCoord.reasons.length > 0 ? { approval_reasons: evalCoord.reasons } : {}),
              approval_asks: coordAsks,
              ...(!evalCoord.requiresApproval ? { lands_without_approval: true, coordination_policy_auto: true } : {}),
              apply_with: {
                tool: SCRIPT_APPLY_TOOL,
                args: {
                  project_id: args.project_id,
                  model_id: landedModelId,
                  ...(landedBranch ? { branch: landedBranch } : {}),
                  ...(args.level ? { level: args.level } : {}),
                  ...(args.zone ? { zone: args.zone } : {}),
                  base_revision: run.slice.revision,
                  ...script,
                  ...lineArgs,
                  output_hash: boundHash,
                  label: got.output.label,
                  steps: 0,
                  changes: { creates: 0, edits: 0, deletes: 0 },
                  approval: coordApproval,
                },
              },
              next: evalCoord.confirmsQuestionDecision
                ? "Show the person the proposed question resolution and cited sources. Call bim_apply_output with apply_with.args unchanged; a person must confirm before it becomes a project decision."
                : !evalCoord.requiresApproval
                  ? "Project coordination permissions allow routine coordination automatically. Call bim_apply_output with apply_with.args unchanged; no model revision is created."
                  : "Show the person the proposed coordination update and call bim_apply_output with apply_with.args unchanged to apply after approval.",
              ...idPart(sid, false),
              ...(args.queue_in_editor ? { editor_queue: { status: "unsupported" as const, reason: "The editor review queue only accepts model edit previews, not coordination-only actions." } } : {}),
              nothing_changed: true,
              ms: run.result.ok ? run.result.ms : 0,
            });
          }
          if (got.output.steps === 0 && !noModelChanges && hasPreviewWriteback && effectiveModelId && !action && !pin) {
            const byId = await notePreviewQuietly(store, kept, ran);
            const script = byId && kept ? { script: { id: kept.id } } : { script: scriptEcho(resolved.script), values, ...(effectiveSelection ? { selection: effectiveSelection } : {}) };
            const completed = analysisResults.filter((r) => r.status === "completed").length;
            const approvalReasons = ["Running external analysis writeback requires approval of this exact output."];
            return withImages({
              status: "previewed",
              kind: "edits",
              label: got.output.label,
              ...branchMeta,
              steps: 0,
              changes: { creates: 0, edits: 0, deletes: 0 },
              ...previewBoard(run, run.head, []),
              ...(got.clashes ? { clashes: got.clashes } : {}),
              ...report,
              writebackPreviewCount,
              approval: "ask_every_time",
              approval_reasons: approvalReasons,
              ...approvalAsked,
              message: `Dry-run completed ${completed}/${analysisResults.length} external analysis request${analysisResults.length === 1 ? "" : "s"} with ${writebackPreviewCount} proposed writeback command${writebackPreviewCount === 1 ? "" : "s"}. Nothing in the model changed.`,
              apply_with: {
                tool: SCRIPT_APPLY_TOOL,
                args: {
                  project_id: args.project_id,
                  model_id: landedModelId,
                  ...(landedBranch ? { branch: landedBranch } : {}),
                  ...(args.level ? { level: args.level } : {}),
                  ...(args.zone ? { zone: args.zone } : {}),
                  base_revision: run.slice.revision,
                  ...script,
                  ...lineArgs,
                  output_hash: boundHash,
                  label: got.output.label,
                  steps: 0,
                  changes: { creates: 0, edits: 0, deletes: 0 },
                  approval: "ask_every_time",
                },
              },
              next: `Show the person the dry-run analysis summary and ${writebackPreviewCount} proposed external analysis writeback command${writebackPreviewCount === 1 ? "" : "s"}. To write them back to the model, call bim_apply_output with apply_with.args unchanged; nothing changes until they approve.`,
              ...idPart(sid, false),
              ...(args.queue_in_editor ? { editor_queue: { status: "unsupported" as const, reason: "The editor review queue only accepts model edit previews, not external analysis writebacks." } } : {}),
              nothing_changed: true,
              ms: run.result.ok ? run.result.ms : 0,
            });
          }
          const parts: string[] = [];
          if (exportedFiles.length > 0) {
            const names = exportedFiles.map((f) => f.fileName).join(", ");
            parts.push(`Exported ${exportedFiles.length} file${exportedFiles.length === 1 ? "" : "s"} (${names}).`);
          }
          if (renderedImages.length > 0) {
            parts.push(`Rendered ${renderedImages.length} image${renderedImages.length === 1 ? "" : "s"} (attached below).`);
          }
          if (analysisResults.length > 0) {
            const completed = analysisResults.filter((r) => r.status === "completed").length;
            parts.push(
              `Processed ${analysisResults.length} external analysis request${analysisResults.length === 1 ? "" : "s"} (${completed} completed)${hasAnalysisWriteback ? " in dry-run preview (nothing written back)" : ""}.`,
            );
          }
          const msg = action && got.output.exports?.length ? "The reviewed action has no model edits and excludes the requested file writes."
            :
            parts.length > 0
              ? `${parts.join(" ")} The script made no edits, so there is nothing to apply.`
              : "The script made no edits, so there is nothing to apply. Its reports are in report.";
          const receipt = action ? actionReceipt(reviewInput(args, resolved.script.seed, values, run.slice, run.branch),
            got.output, got.hash, { ...got.change.summary, changedIds: got.change.changedIds }, "unattempted") : undefined;
          return withImages({ status: "reported", kind: "edits", ...branchMeta, ...(got.clashes ? { clashes: got.clashes } : {}), ...report, ...selectionEvidence, ...(hasAnalysisWriteback ? { writebackPreviewCount } : {}), message: msg, ...idPart(sid, false), ...(args.queue_in_editor ? { editor_queue: { status: "skipped" as const, reason: "The script made no model edits, so nothing was added to the editor review queue." } } : {}), nothing_changed: true, ...(receipt ? { action_receipt: receipt } : {}), ms: run.result.ok ? run.result.ms : 0 });
        }
        const tier = got.change.tier;
        const approval = plannedExports || hasAnalysisWriteback ? "ask_every_time" : tier.tier;
        if (got.output.kind === "branch_action") {
          const liveProblem = !effectiveModelId
            ? "Branch actions require model_id."
            : validateBranchActionLive(got.output.branchAction, run, got, helpers);
          // #1339: a branch-to-branch merge previews on the model server: what lands, and what conflicts.
          let mergePreview: Extract<AgentBranchResult, { status: "merge_into" }> | null = null;
          let reverseMergePreview: Extract<AgentBranchResult, { status: "reverse_merge" }> | null = null;
          let mergeProblem: string | null = null;
          if (got.check.ok && liveProblem === null && effectiveModelId && got.output.branchAction.action === "merge_into") {
            const act = got.output.branchAction;
            const previewed = await helpers.withModel(
              extra,
              { project_id: args.project_id, model_id: effectiveModelId, ...(effectiveBranch ? { branch: effectiveBranch } : {}) },
              async (session) => mergeIntoBranchSession({ ...act, session, preview: true }),
            );
            if (previewed.status === "merge_into") {
              mergePreview = previewed;
              if (previewed.result.status === "conflict" || previewed.result.status === "up_to_date") mergeProblem = previewed.message;
            } else mergeProblem = previewed.message;
          } else if (got.check.ok && liveProblem === null && effectiveModelId && got.output.branchAction.action === "reverse_merge") {
            const act = got.output.branchAction;
            const previewed = await helpers.withModel(
              extra,
              { project_id: args.project_id, model_id: effectiveModelId, ...(effectiveBranch ? { branch: effectiveBranch } : {}) },
              async (session) => reverseMergeBranchSession({ ...act, session, preview: true }),
            );
            if (previewed.status === "reverse_merge") {
              reverseMergePreview = previewed;
              if (previewed.result.status !== "preview") mergeProblem = previewed.message;
            } else mergeProblem = previewed.message;
          }
          // The proposal as the host's review store would save it. Nothing is submitted until the person approves.
          let proposalPlan: PlannedProposal | null = null;
          let checkRunId: string | undefined;
          let approveMergePlan: PlannedBranchMerge | null = null;
          let approveMergeRefusal: Extract<BranchMergePlanResult, { status: "refused" }> | null = null;
          if (got.check.ok && liveProblem === null && effectiveModelId && got.output.branchAction.action === "propose_merge") {
            const target = { project_id: args.project_id, model_id: effectiveModelId, ...(effectiveBranch ? { branch: effectiveBranch } : {}) };
            const result = await checkedBranchPreview(helpers, extra, target, run, lib.callerId,
              explicit ? { args, hash: boundHash, startedAt } : null, got.output.branchAction.target);
            if ("answer" in result) return result.answer;
            const { planned, runId } = result;
            checkRunId = runId;
            if (planned?.status === "planned") {
              if (planned.plan.branchId !== run.branchRef?.branchId || planned.plan.branchHead !== run.slice.revision) {
                mergeProblem = "The source branch changed while preparing the checks. Preview the proposal again.";
              } else proposalPlan = planned;
            } else if (planned) mergeProblem = planned.message;
          } else if (got.check.ok && liveProblem === null && effectiveModelId && got.output.branchAction.action === "approve_merge" && got.approveMergeTarget?.ok) {
            const planned = await planBranchMerge(
              helpers,
              extra,
              args.project_id,
              got.approveMergeTarget.branch.modelId,
              got.approveMergeTarget.branch.branchId,
              lib.callerId,
              got.output.branchAction.proposalId,
            );
            if (planned.status === "planned") {
              if (planned.plan.conflicts.length > 0) {
                mergeProblem = "Resolve merge conflicts on the branch before approving and merging.";
                approveMergeRefusal = { status: "refused", message: mergeProblem, conflicts: planned.plan.conflicts };
              } else {
                approveMergePlan = planned;
              }
            } else {
              mergeProblem = planned.message;
              approveMergeRefusal = planned;
            }
          }
          const ok = got.check.ok && liveProblem === null && mergeProblem === null;
          const previewAct = got.output.branchAction;
          const mainAction = plannedMainAction(previewAct, run.head.modelId, proposalPlan?.plan, approveMergePlan?.plan);
          const previewRule = ok && (mainAction || eligibleBranchAction(previewAct, run))
            ? await branchRuleFor(helpers, extra, args.project_id, run.head.modelId, mergePreview?.result, mainAction)
            : undefined;
          const previewProposalTargetId = previewAct.action === "propose_merge"
            ? proposalTargetBranchId(previewAct.target, proposalPlan?.plan.targetId, run.branches)
            : undefined;
          const previewReviewRule = ok && !previewRule && previewAct.action === "propose_merge" && previewAct.confirm !== true
            ? await branchReviewRuleFor(helpers, extra, args.project_id, run.head.modelId, previewProposalTargetId)
            : undefined;
          const ownerWarning = ok && !args.level && !args.zone && got.output.branchAction.action === "rebase_from_main"
            ? await rebaseMarkupWarning(helpers, extra, args.project_id, run)
            : undefined;
          // The approval tier stays bound to the apply request. A verified
          // branch grant can still let this merge land without a prompt.
          const mergeGrant = mergePreview && previewRule;
          const branchApprovalAsked = previewAct.action === "approve_merge"
            ? { approval_asks: approvalAsks(helpers.approvals, { exportsFiles: false, approvesBranchMerge: true }) }
            : approvalAsked;
          let branchMessage = liveProblem ?? mergeProblem ?? reverseMergePreview?.message;
          if (!branchMessage && mergePreview) {
            const result = mergePreview.result;
            branchMessage = `${mergePreview.message} Base: ${result.base.kind === "fork" ? "the fork point" : "the last merge"} (source Rev ${result.sourceHead}, target Rev ${result.targetHead}).`;
          } else if (!branchMessage && approveMergePlan) {
            const suffix = previewRule?.mainAction ? " under Main’s unattended merge rule."
              : `. Nothing changes on ${approveMergePlan.plan.targetName} until the person explicitly approves it.`;
            branchMessage = `Would approve and merge ${approveMergePlanWords(approveMergePlan.plan)}${suffix}`;
          } else if (!branchMessage && proposalPlan) {
            const confirmation = previewRule?.mainAction ? "Main's unattended merge rule allows submission without another confirmation."
              : previewReviewRule ? "Main's branch review rule allows submitting or updating this review without a separate confirmation."
              : "Nothing is submitted until the person approves it.";
            branchMessage = `Would propose merging ${proposalPlanWords(proposalPlan.plan)}. ${confirmation} Saving the proposal doesn't approve or apply the merge.`;
          } else if (!branchMessage && !got.check.ok && got.check.kind === "branch_action") {
            branchMessage = got.check.problems.join(" ");
          }
          const body = {
            status: ok ? "previewed" : "has_issues",
            kind: "branch_action" as const,
            label: got.output.label,
            branch_action: got.output.branchAction,
            ...(got.createSource?.ok && got.createSource.branch ? { create_source: { id: got.createSource.branch.branchId, name: got.createSource.branch.name, model_id: got.createSource.branch.modelId } } : {}),
            ...(got.reopenTarget?.ok ? { reopen_target: { id: got.reopenTarget.branch.branchId, name: got.reopenTarget.branch.name, model_id: got.reopenTarget.branch.modelId } } : {}),
            ...(got.closeTarget?.ok ? { close_target: { id: got.closeTarget.branch.branchId, name: got.closeTarget.branch.name, model_id: got.closeTarget.branch.modelId } } : {}),
            ...(got.approveMergeTarget?.ok ? { merge_target: { id: got.approveMergeTarget.branch.branchId, name: got.approveMergeTarget.branch.name, model_id: got.approveMergeTarget.branch.modelId } } : {}),
            ...(ownerWarning ? { markup_warning: ownerWarning } : {}),
            ...(mergePreview ? mergeIntoFields(mergePreview.result) : {}),
            ...(reverseMergePreview ? reverseMergeFields(reverseMergePreview.result) : {}),
            ...(checkRunId ? { run_id: checkRunId } : {}),
            ...(proposalPlan ? proposalPlanFields(proposalPlan) : {}),
            ...(approveMergePlan ? approveMergePlanFields(approveMergePlan) : {}),
            ...(approveMergeRefusal?.blockers?.length ? { blockers: approveMergeRefusal.blockers } : {}),
            ...(approveMergeRefusal?.conflicts?.length ? { conflicts: approveMergeRefusal.conflicts } : {}),
            ...branchMeta,
            checks: checkLines(got.check, liveProblem),
            ...report,
            approval,
            ...branchRuleFields(previewRule),
            ...branchReviewRuleFields(previewReviewRule),
            ...(approval === "ask_every_time" && tier.tier === "ask_every_time" ? {
              approval_reasons: previewRule?.mainAction
                ? ["The owner allows unattended proposals and merges into Main. Apply rechecks the rule and merge permissions."]
                : mergeGrant
                ? ["Merging branches requires approval unless the branch rule allows it when you apply."]
                : previewReviewRule
                  ? ["Submitting a merge review requires confirmation unless Main's branch review rule allows it when you apply. Approving or landing the merge still requires a separate decision."]
                  : tier.reasons,
            } : {}),
            ...branchApprovalAsked,
            ...(branchMessage ? { message: branchMessage } : {}),
            ...idPart(sid, !ok),
            ...(args.queue_in_editor ? { editor_queue: { status: "unsupported" as const, reason: "The editor review queue only accepts model edit previews, not branch actions." } } : {}),
            nothing_changed: true,
            ms: run.result.ok ? run.result.ms : 0,
          };
          if (!ok || !effectiveModelId) return withImages(body);
          const outputHash = mergePreview
            ? mergePreviewHash(boundHash, mergePreview.result)
            : reverseMergePreview
              ? reverseMergePreviewHash(boundHash, reverseMergePreview.result)
            : approveMergePlan
              ? approveMergePreviewHash(boundHash, approveMergePlan.plan)
              : boundHash;
          const byId = await notePreviewQuietly(store, kept, { ...ran, outputHash });
          const script = byId && kept ? { script: { id: kept.id } } : { script: scriptEcho(resolved.script), values };
          const forceConfirmProposal = previewAct.action === "propose_merge" && previewAct.confirm === true;
          return withImages({
            ...body,
            apply_with: {
              tool: SCRIPT_APPLY_TOOL,
              args: {
                project_id: args.project_id,
                model_id: landedModelId,
                ...(landedBranch ? { branch: landedBranch } : {}),
                // Creating a branch leaves the source revision unchanged. A reconnect
                // must read this creation again, but a new preview is a new request.
                ...(helpers.applyResume && got.output.branchAction.action === "create" ? { branch_creation_id: randomUUID() } : {}),
                base_revision: run.slice.revision,
                ...script,
                ...lineArgs,
                output_hash: outputHash,
                label: got.output.label,
                steps: 1,
                changes: mergePreview
                  ? { creates: mergePreview.result.creates.length, edits: mergePreview.result.edits.length, deletes: mergePreview.result.deletes.length }
                  : reverseMergePreview
                    ? { creates: reverseMergePreview.result.creates.length, edits: reverseMergePreview.result.edits.length, deletes: reverseMergePreview.result.deletes.length }
                    : { creates: 0, edits: 0, deletes: 0 },
                approval,
                ...(forceConfirmProposal ? { ask_first: true as const } : {}),
              },
            },
            next: previewRule
              ? "Show the person what it does. Once authorized, call bim_apply_output with apply_with.args unchanged. This branch action may save without another prompt."
              : previewReviewRule
                ? "Show the person what it does. Call bim_apply_output with apply_with.args unchanged. Main's branch review rule allows submitting or updating this review without another prompt; approving or landing the merge still requires a separate decision."
                : "Call bim_apply_output with apply_with.args unchanged to execute this branch action.",
          });
        }
        if (got.output.kind === "edits") {
          const one = got.output.batches.length === 1;
          const actionSupported = !action || (store !== null && run.slice.features.includes(PROTOCOL_FEATURES.scriptExactReview));
          const status = got.check.ok && one && !exportIssue && actionSupported ? "previewed" : "has_issues";
          const receipt = action ? actionReceipt(reviewInput(args, resolved.script.seed, values, run.slice, run.branch),
            got.output, got.hash, { ...got.change.summary, changedIds: got.change.changedIds }, status === "previewed" ? "staged" : "unattempted") : undefined;
          const previewWarnings = (() => {
            const raw = [
              ...(got.placement?.warnings ?? []),
              ...nativeFirstSourceWarnings(resolved.script.source),
              ...(got.check.kind === "edits" && got.check.warnings ? got.check.warnings : []),
            ];
            const seen = new Set<string>();
            return raw.filter((w) => {
              const key = `${w.rule}:${w.code}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
          })();
          const previewCoord = "after" in got.change ? previewBoard(run, got.change.after, got.change.changedIds) : {};
          const coordActions = got.output.coordinationActions ?? [];
          const previewCoordActions = coordActions.length > 0
            ? previewCoordinationActions(run.coordinationState ?? null, run.branchRef?.branchId ?? run.branch ?? MAIN_LINE_ID, coordActions)
            : undefined;
          const previewRule = status === "previewed" && branchRuleEligible(got.change, { exports: plannedExports ? 1 : 0, analyses: hasAnalysisWriteback ? 1 : 0, receipt: Boolean(receipt) })
            ? await branchRuleFor(helpers, extra, args.project_id, run.head.modelId)
            : null;
          const body = {
            status,
            kind: "edits",
            label: got.output.label,
            ...branchMeta,
            steps: got.output.steps,
            changes: { creates: got.change.summary.creates, edits: got.change.summary.edits, deletes: got.change.summary.deletes },
            ...previewCoord,
            ...(previewCoordActions ? { coordination_actions: previewCoordActions } : {}),
            // What applying it really does, by family, from the staged steps and the checked model diff (never the label).
            ...(got.change.consequences ? { consequences: consequencePreview(got.change.consequences) } : {}),
            checks: checkLines(got.check),
            ...(got.change.resolvedStoreys ? { resolved_storeys: capped(got.change.resolvedStoreys, MAX_FINDINGS).shown } : {}),
            ...(previewWarnings.length > 0 ? { warnings: previewWarnings } : {}),
            ...(got.change.unreadRecords ? { unread_records_about_deleted: capped(got.change.unreadRecords, MAX_FINDINGS).shown } : {}),
            ...(got.clashes ? { clashes: got.clashes } : {}),
            ...("after" in got.change ? { client_review: layoutBrief(got.change.after, args.level !== undefined || args.zone !== undefined, run.head) } : {}),
            ...(got.placement ? { duplicates: got.placement.duplicates } : {}),
            ...(got.selfClashes ? { self_clashes: got.selfClashes } : {}),
            ...(got.governance
              ? (() => {
                  // Impacted earlier decisions stay compact by default (#1117); full details on request (`governance: "full"`). Stale detail views stay whole.
                  const details = capped(got.governance.detailImpacts, MAX_FINDINGS);
                  return {
                    ...(args.governance === "full" ? fullGovernance(got.governance) : compactGovernance(got.governance)),
                    detail_impacts: details.shown,
                    ...(details.more > 0 ? { more_detail_impacts: details.more } : {}),
                  };
                })()
              : {}),
            ...report,
            ...selectionEvidence,
            approval,
            ...branchRuleFields(previewRule),
            ...(approval === "ask_every_time" ? { approval_reasons: [
              ...(tier.tier === "ask_every_time" ? tier.reasons : []),
              ...(plannedExports ? ["Saving the requested files requires approval of this exact output."] : []),
              ...(hasAnalysisWriteback ? ["Running external analysis writeback requires approval of this exact output."] : []),
            ] } : {}),
            ...approvalAsked,
            ...(got.change.branchApprovalChange || got.change.branchReviewRulesChange || got.change.coordinationPolicyChange ? { approval_asks: approvalAsks(helpers.approvals, { exportsFiles: Boolean(plannedExports), changesBranchApprovals: Boolean(got.change.branchApprovalChange || got.change.coordinationPolicyChange), changesBranchReviewRules: Boolean(got.change.branchReviewRulesChange) }) } : {}),
            ...(!one ? { message: `It makes ${got.output.steps} steps; one result lands as one undo step of at most ${MAX_EDIT_BATCH_STEPS}. ${SPLIT_WORDS}${previewRule ? " On this branch each part lands without a per-step approval." : ""}` } : {}),
            ...(exportIssue ? { message: exportIssue } : {}),
            ...(!actionSupported ? { message: "This host or model server cannot keep an exact action review. Nothing can be applied from this preview." } : {}),
            ...(receipt ? { action_receipt: receipt } : {}),
            ...idPart(sid, status !== "previewed"),
            ms: run.result.ok ? run.result.ms : 0,
          };
          if (body.status !== "previewed" || !effectiveModelId) {
            return withImages({
              ...body,
              ...(args.queue_in_editor
                ? {
                    editor_queue: {
                      status: "skipped" as const,
                      reason: body.status !== "previewed"
                        ? "Preview has issues; nothing was added to the editor review queue."
                        : "Provide model_id to queue an edits preview in the editor review queue.",
                    },
                  }
                : {}),
            });
          }
          if (got.change.resolvedStoreys && !run.slice.features.includes(PROTOCOL_FEATURES.scriptExactReview)) {
            return withImages({ ...body, message: STOREY_PIN_REQUIRED });
          }
          if (pin && !run.slice.features.includes(PROTOCOL_FEATURES.exactBatchRevision)) {
            return withImages({ ...body, message: "This model server can preview the attachment, but it cannot apply an edit pinned to this revision yet. Nothing changed." });
          }
          // Kept by id: the approved call names the id, and runs with what this preview ran with. Otherwise it carries the script itself.
          const reviewRecord = receipt && !kept ? await keepQuietly(store, lib.callerId, resolved.script.source, resolved.script.reads, nowMs(helpers)) : kept;
          const byId = await notePreviewQuietly(store, reviewRecord, { ...ran, ...(receipt ? { actionReceipt: receipt.id } : {}) });
          if (receipt && !byId) return withImages({
            ...body, status: "has_issues", message: "The host could not keep this exact action review. Nothing can be applied from it.",
            action_receipt: { ...receipt, status: "unattempted", actual: { ...receipt.actual, model: "unattempted" } },
          });
          const script = byId && reviewRecord ? { script: { id: reviewRecord.id } } : { script: scriptEcho(resolved.script), values, ...(effectiveSelection ? { selection: effectiveSelection } : {}) };
          const landing = landingCommand(got.output);
          const told = args.request && previewModelId ? await tellMeeting(helpers, extra, { project_id: args.project_id, model_id: previewModelId, ...(previewBranch ? { branch: previewBranch } : {}) }, args.request, got.output.label, boundHash, landing) : null;
          let editorQueue: EditorQueueResponse | null = null;
          if (args.queue_in_editor) {
            if (plannedExports || hasAnalysisWriteback || coordActions.length > 0 || receipt) {
              editorQueue = {
                status: "unsupported",
                reason: "This preview includes file exports, external analyses, coordination actions, or an exact action receipt that the editor review queue cannot run; approve it with bim_apply_output instead.",
              };
            } else if (got.change.changedIds.length === 0) {
              editorQueue = {
                status: "skipped",
                reason: "The preview produced no element changes to review in the editor queue.",
              };
            } else if (!landing) {
              editorQueue = {
                status: "unsupported",
                reason: "This preview could not be packaged as a single editor proposal command.",
              };
            } else {
              editorQueue = await queuePreviewInEditor(helpers, extra, {
                id: editorProposalId(run.head.modelId, run.slice.revision, boundHash),
                modelId: run.head.modelId,
                baseRevision: run.slice.revision,
                title: got.output.label.slice(0, 200),
                summary: editorProposalSummary(got.output.label, got.output.steps, body.changes, got.output.publicNote),
                agent: "MCP Client",
                commands: [landing],
                ...(got.output.publicNote ? { publicNote: got.output.publicNote } : {}),
              });
            }
          }
          // Sending it is safe before they have looked only where that is sure to ask them. `undefined`: the branch's rule couldn't be read.
          // They may be told to send it now, so the call carries that promise: a rule changed since then can't make it save unasked.
          const asksFirst = told?.open === true && one && !plannedExports && body.approval_asks === "every_time" && previewRule === null;
          return withImages({
            ...body,
            ...(told ? { request: told.words } : {}),
            ...(editorQueue ? { editor_queue: editorQueue } : {}),
            apply_with: { tool: SCRIPT_APPLY_TOOL, args: { project_id: args.project_id, model_id: previewModelId, ...(previewBranch ? { branch: previewBranch } : {}), ...(args.level ? { level: args.level } : {}), ...(args.zone ? { zone: args.zone } : {}), base_revision: run.slice.revision, ...script, ...(pin ? { selection_context: pin } : {}), ...lineArgs, output_hash: boundHash, label: got.output.label, steps: got.output.steps, changes: body.changes, approval, ...(receipt ? { action_receipt_id: receipt.id } : {}), ...(asksFirst ? { ask_first: true } : {}) } },
            next: editorQueue?.status === "queued"
              ? `Queued in the editor review queue as ${editorQueue.proposal_id} on Rev ${editorQueue.base_revision} (nothing saved yet). A person can step through the 2D/3D diff in the editor and Approve, Keep a subset, Return, or Decline. You can also call bim_apply_output with apply_with.args unchanged if they approve in this client.`
              : asksFirst
              ? "Show the person what it does, and call bim_apply_output with apply_with.args unchanged now. That only asks them: nothing is saved until they say yes, in the meeting or where they approve your other changes. One Undo removes it."
              : plannedExports
              ? "Show the person the proposed model changes and export manifest. Send apply_with.args unchanged. If approved, the files are exported from the revision that was actually saved."
              : previewRule
              ? "Show the person what it does. This branch allows unattended work. Once authorized, call bim_apply_output with apply_with.args unchanged. It may save without another prompt. One Undo removes it."
              : body.approval_asks === "every_time" && previewRule === null
              ? "This preview did not request approval or save changes. Show the person what it does. To request their decision, call bim_apply_output with apply_with.args and add ask_first: true. Keep all other arguments unchanged. Check the response before reporting a request or a save."
              : "Show the person what it does. To land it call bim_apply_output with apply_with.args unchanged. The server checks the approval rules when you apply. One Undo removes it.",
            ...(got.output.label === defaultLabel(got.output.steps) ? { label_hint: `The label is the kit's default "${got.output.label}". To name the change, call ctx.label("...") in the script and preview again; don't edit label in apply_with.args.` } : {}),
          });
        }
        const parts = partLines(got.output, got.check);
        const partExportIssue = await partExportScopeIssue(helpers, exportTarget ?? args, run.head, got.output);
        const warningCount = got.check.kind === "part_types" ? got.check.types.reduce((sum, t) => sum + t.warnings.length, 0) : 0;
        const notes = [
          ...parts.notes,
          ...(warningCount > 0 && got.check.ok ? [`${warningCount} advisory connector warning${warningCount === 1 ? "" : "s"} (listed in checks); saving is still allowed.`] : []),
        ];
        const ok = got.check.ok && partExportIssue === null;
        const body = { status: ok ? "previewed" : "has_issues", kind: "part_types", types: parts.types, ...(notes.length > 0 ? { notes } : {}), checks: checkLines(got.check), ...(partExportIssue ? { message: partExportIssue } : {}), ...report, approval, ...approvalAsked, ...idPart(sid, !ok), ...(args.queue_in_editor ? { editor_queue: { status: "unsupported" as const, reason: "The editor review queue only accepts model edit previews, not part-library saves." } } : {}), ms: run.result.ok ? run.result.ms : 0 };
        if (!ok) return withImages(body);
        const byId = await notePreviewQuietly(store, kept, ran);
        const script = byId && kept ? { script: { id: kept.id } } : { script: scriptEcho(resolved.script), values };
        return withImages({
          ...body,
          apply_with: {
            tool: SCRIPT_SAVE_PART_TYPE_TOOL,
            args: { project_id: args.project_id, ...(previewModelId ? { model_id: previewModelId } : {}), ...(previewBranch ? { branch: previewBranch } : {}), ...(plannedExports ? { base_revision: run.slice.revision } : {}), ...script, output_hash: got.hash, parts: partRows(got.output), ...(resolved.script.saved ? {} : { save_as: { key: "<firm>.<name>", name: "<name>", version: "1.0.0" } }) },
          },
          next: resolved.script.saved
            ? "To save these part types to the firm library call bim_save_part_type with apply_with.args; the person approves it first."
            : "To save, fill save_as (key like acme.rect_plenum, a name, a version) and call bim_save_part_type with apply_with.args otherwise unchanged; the person approves it first. The script version is saved with its parts; other agents run it only after a person approves that version.",
        });
      } catch (err) {
        if (err instanceof ScriptToolRefusal || err instanceof ScriptOutputError) return json({ status: "refused", message: err.message, ...(err instanceof ScriptToolRefusal && err.code ? { code: err.code } : {}), nothing_changed: true });
        // not skipped: a run nobody waits for was stopped on purpose, which is no fault to log
        if (!abandonedRunSignal()?.aborted) console.error("[mcp:bim_run_script] failed", err);
        return failure(`The script couldn't be run: ${err instanceof Error ? err.message : String(err)}. Nothing changed.`);
      }
    }),
  );

  server.registerTool(
    SCRIPT_APPLY_TOOL,
    {
      title: "Apply a script result",
      annotations: CHANGING_TOOL,
      description:
        "After human approval, pass apply_with.args unchanged. The server reruns to verify the preview, saves one undo step and exports the saved revision. Returns revision and fresh readback comparison. " +
        "On revision_requested, revise and preview again. On pending, poll with identical args. save_confirmed: true means saved. Check the model first after restart. " +
        "External clients must pass output and provenance and set approval to ask_every_time.",
      inputSchema: acceptingText({
        ...target,
        ...BRANCH_ARG,
        ...area,
        base_revision: z.number().int().min(0),
        script: scriptArg.optional(),
        output: z.record(z.string(), z.unknown()).optional(),
        provenance: z.object({ script_hash: hashArg, kit_version: z.string().max(40), client: z.string().max(120) }).optional(),
        values: valuesArg,
        selection: selectionArg,
        selection_context: selectionContextArg,
        output_hash: hashArg,
        action_receipt_id: hashArg.optional(),
        ask_first: z.literal(true).optional().describe("Ask the person, even where the branch lets work land without asking."),
        branch_creation_id: z.string().uuid().optional(),
        linked_revisions: z.array(z.string().max(160)).max(MAX_SLICE_LINKED_SOURCES).optional(),
        branch_start: z.string().max(100).optional(),
        private_notes: z.boolean().optional(),
        label: z.string().min(1).max(160),
        steps: z.number().int().min(0),
        changes: z.object({ creates: z.number().int().min(0), edits: z.number().int().min(0), deletes: z.number().int().min(0) }),
        approval: z.enum(["session_allowed", "ask_every_time"]),
      }),
    },
    async (args, extra) => applyOnce(args, extra, async (attempt) => {
      // The line the apply ran on, so a saved answer says where it landed (`landed_on`).
      let ranOn: LandingLine | undefined;
      let applyCallerId: string | undefined;
      return withNextAfterBranchSave(helpers, extra, args.project_id, withLandedOn(await (async (): Promise<ToolResult> => {
      const unattempted = args.action_receipt_id ? { action_receipt: { id: args.action_receipt_id, status: "unattempted", actual: { model: "unattempted", file_writes: [] } } } : {};
      let sendingReviewedAction = false;
      let finishWriteback: (() => void) | undefined;
      try {
        if (args.output && args.selection_context) return json({ status: "refused", message: "An attached selection must use the script preview's apply_with.args. Nothing changed.", nothing_changed: true });
        if (args.branch_creation_id && (!helpers.applyResume || args.output)) {
          return json({ status: "refused", message: "Use the original branch creation preview.", nothing_changed: true });
        }
        if (args.output && args.action_receipt_id) return json({
          status: "refused", message: "Use the action receipt with the kept script preview, not outside output.", nothing_changed: true, ...unattempted,
        });
        if (args.output) return await applyOutsideOutput(helpers, server, extra, validateBranchModelArgs(args), attempt, (proposal, fresh) => gate(helpers, server, extra, proposal, {}, fresh), landedPreviews);
        if (!args.script) return json({ status: "refused", message: "Give script (bim_run_script's apply_with.args) or, from an outside client, output with provenance.", next: NEXT_STEP.previewFirst, nothing_changed: true });
        const blocked = await machineWords(helpers, extra);
        if (blocked) return json({ status: "refused", message: blocked, nothing_changed: true });
        const lib = await helpers.library(extra);
        applyCallerId = lib.callerId;
        const resolved = await resolveScript(helpers, extra, lib, args.script);
        if (!resolved.ok) return unresolved(resolved);
        const parsedPin = parseSelectionContext(args.selection_context);
        if (!parsedPin.ok) return json({ status: "refused", message: parsedPin.message, nothing_changed: true, ...unattempted });
        const pin = parsedPin.context;
        const normArgs = pin ? args : validateBranchModelArgs(args);
        const pinnedArgs = { ...normArgs, selection_context: pin };
        const bound = landingRun(resolved.script, pinnedArgs);
        if (!bound.ok) return json({ status: "refused", message: bound.message, nothing_changed: true, ...unattempted });
        const scope = helpers.scope(extra, normArgs.project_id);
        const landingScope = {
          conversationId: scope.conversationId,
          projectId: normArgs.project_id,
          modelId: normArgs.model_id,
          branch: normArgs.branch ?? null,
          branchStart: args.branch_start ?? null,
        };
        const landingKey = createHash("sha256").update(canonicalJson({
          kind: "script",
          ...landingScope,
          level: normArgs.level ?? null,
          zone: normArgs.zone ?? null,
          scriptSeed: resolved.script.seed,
          scriptId: resolved.script.kept?.id ?? null,
          values: bound.values,
          selection: bound.selection ?? null,
          outputHash: args.output_hash,
          baseRevision: args.base_revision,
          actionReceipt: args.action_receipt_id ?? null,
        })).digest("hex");
        const strictRevision = Boolean(pin || args.action_receipt_id || (helpers.approvals.pinBaseRevision && !helpers.approvals.rebaseUnchangedOutput));
        // A host that pins approvals owns retries. Rebasing an edit does not
        // authorize sharing or replaying a previously approved response.
        const allowReplay = !strictRevision && !helpers.approvals.pinBaseRevision;
        const alreadyLanded = allowReplay ? landedPreviews.get(landingKey) : undefined;
        if (alreadyLanded) return await replayLanding(helpers, extra, normArgs, lib.callerId, alreadyLanded);
        const overflowAtStart = landedPreviews.analysisOverflow;
        // An action receipt already holds the whole allowed slice, private notes included, and says the preview is stale when it changes.
        const target = { ...pinnedArgs, ...(args.action_receipt_id ? { private_notes: undefined } : {}), selection: bound.selection, baseRevision: args.base_revision, ...(!strictRevision ? { seedRevision: args.base_revision } : {}) };
        const run = await runScriptFor(helpers, extra, target, resolved.script, bound.values);
        ranOn = run;
        if (run.linkedReportOnly) {
          return json({
            status: "refused",
            code: "branch_linked_report_only",
            message: "Branch Main IFC access without branch write permission is limited to report-only scripts and native clash/point reads. Safe branch edits against Main IFC links require branch edit access and atomic Main-IFC comparison.",
            nothing_changed: true,
            ...unattempted,
          });
        }
        const offLine = applyLineProblem(normArgs, pin, run, resolved.script.kept, args.output_hash);
        if (offLine) return json({ status: "refused", code: "branch_changed", message: offLine, nothing_changed: true, ...unattempted });
        if (pin && !run.slice.features.includes(PROTOCOL_FEATURES.exactBatchRevision))
          return json({ status: "refused", code: "selection_context_unsupported", message: "This model server cannot apply an edit pinned to a saved revision yet. Nothing changed.", nothing_changed: true, ...unattempted });
        const got = await checked(helpers, run, undefined, { extra, projectId: normArgs.project_id });
        const allowPriv = run.slice.includePrivateNotes === true;
        if ("stopped" in got) return json({ ...stoppedBody(got.stopped, false, undefined, run.head, allowPriv, resolved.script.source), ...unattempted });
        if ("refused" in got) return json({ status: "refused", message: clip(got.refused), kernel_code: got.kernel_code, ...cappedElementIds(got.element_ids), ...blockingDecisionFields(got.refused, run.head, allowPriv), ...nextField(got.next ?? kernelRefusalNext(got.kernel_code, got.element_ids)), nothing_changed: true, ...unattempted });
        if (got.output.kind === "edits" && got.output.showcase) {
          if (args.branch_creation_id || args.action_receipt_id) throw new ScriptToolRefusal("Run a showcase request separately.");
          return await showcaseResult(helpers, extra, lib.callerId, resolved.script, normArgs, bound.values, bound.selection, run, got.output.showcase, got.hash, args);
        }
        if (mixesStandaloneWrites(got.output)) throw new ScriptToolRefusal(SEPARATE_WRITES);
        if (got.change.resolvedStoreys && !run.slice.features.includes(PROTOCOL_FEATURES.scriptExactReview)) {
          return json({ status: "refused", message: STOREY_PIN_REQUIRED, nothing_changed: true, ...unattempted });
        }
        if (got.closeTarget && !got.closeTarget.ok) {
          return json({ status: "refused", kind: "branch_action", action: "close", message: got.closeTarget.message, nothing_changed: true });
        }
        if (got.approveMergeTarget && !got.approveMergeTarget.ok) {
          return json({ status: "refused", kind: "branch_action", action: "approve_merge", message: got.approveMergeTarget.message, nothing_changed: true });
        }
        // Only an ordinary edit with bounded evidence can survive a deferred
        // approval. Keep owner policy changes exact even when bundled with other edits.
        const touches = got.output.kind === "edits" && !got.change.branchApprovalChange && !got.change.branchReviewRulesChange && !got.output.reviewActions && !got.output.exports?.length && !got.output.analyses?.length
          ? touchedIdsOf(got.change.changedIds, resolved.script.reads, run.slice.selection) : null;
        const exact = strictRevision || Boolean(helpers.approvals.pinBaseRevision &&
          (!touches?.length || (run.slice.revision > args.base_revision && !run.interveningChangedIds)));
        if (args.branch_creation_id && (got.output.kind !== "branch_action" || got.output.branchAction.action !== "create")) {
          return json({ status: "refused", message: "Only a branch creation preview carries a branch creation ID.", nothing_changed: true });
        }
        const differs = mismatch(pinnedArgs, got, run, exact, resolved.script.reads);
        if (differs) return json({
          ...differs,
          ...(differs.conflicting_element_ids ? conflictFields(differs.conflicting_element_ids) : {}),
          nothing_changed: true, ...unattempted,
        });
        const rebasedFrom = !strictRevision && run.slice.revision > args.base_revision ? args.base_revision : undefined;
        if (got.output.kind === "branch_action") {
          const liveProblem = validateBranchActionLive(got.output.branchAction, run, got, helpers);
          // Dispatch by composite id even if the caller supplied a name. A host can
          // await a human decision here, during which that name can change hands.
          const branchAction = got.output.branchAction.action === "close" && got.closeTarget?.ok
            ? { ...got.output.branchAction, target: got.closeTarget.branch.modelId }
            : got.output.branchAction.action === "approve_merge" && got.approveMergeTarget?.ok
            ? { ...got.output.branchAction, branch: got.approveMergeTarget.branch.modelId }
            : got.output.branchAction.action === "create" && got.createSource?.ok && got.createSource.branch
            ? { ...got.output.branchAction, from: got.createSource.branch.modelId }
            : got.output.branchAction;
          if (liveProblem) {
            return json({ status: "refused", kind: "branch_action", action: branchAction.action, message: liveProblem, nothing_changed: true });
          }
          const sessionArgs = { project_id: normArgs.project_id, model_id: normArgs.model_id, ...(normArgs.branch !== undefined ? { branch: normArgs.branch } : {}) };
          // Recheck both copies before the gate, even for unattended work. The write still carries the checked heads.
          let approvedMerge: Extract<AgentBranchResult, { status: "merge_into" }>["result"] | null = null;
          let approvedReversal: Extract<AgentBranchResult, { status: "reverse_merge" }>["result"] | null = null;
          let approvalExtra: string | undefined;
          let approvedProposal: BranchProposalPlan | null = null;
          let approvedMergePlan: BranchMergePlan | null = null;
          if (branchAction.action === "merge_into") {
            const act = branchAction;
            const previewed = await helpers.withModel(extra, sessionArgs, async (session) =>
              mergeIntoBranchSession({ ...act, session, preview: true }),
            );
            if (previewed.status !== "merge_into") return json({ status: "refused", kind: "branch_action", action: "merge_into", message: previewed.message, nothing_changed: true });
            if (previewed.result.status !== "preview") {
              return json({ status: previewed.result.status === "conflict" ? "conflict" : "refused", kind: "branch_action", action: "merge_into", ...mergeIntoFields(previewed.result), message: previewed.message, nothing_changed: true });
            }
            const merge = previewed.result;
            const scriptHash = scriptPreviewHash(got.hash, pin, run.head.modelId, run.linkedRevisions);
            if (mergePreviewHash(scriptHash, merge) !== args.output_hash ||
                merge.creates.length !== args.changes.creates || merge.edits.length !== args.changes.edits || merge.deletes.length !== args.changes.deletes) {
              return json({ status: "stale_preview", kind: "branch_action", action: "merge_into", nothing_changed: true,
                message: "The merge no longer matches the preview. Check both branches and preview the merge again.", next: RERUN_PREVIEW });
            }
            approvedMerge = previewed.result;
            approvalExtra = mergeIntoWords(previewed.result);
          } else if (branchAction.action === "reverse_merge") {
            const act = branchAction;
            const previewed = await helpers.withModel(extra, sessionArgs, async (session) =>
              reverseMergeBranchSession({ ...act, session, preview: true }),
            );
            if (previewed.status !== "reverse_merge") {
              return json({ status: "refused", kind: "branch_action", action: "reverse_merge", message: previewed.message, nothing_changed: true });
            }
            if (previewed.result.status !== "preview") {
              return json({
                status: previewed.result.status === "conflict" ? "conflict" : "refused",
                kind: "branch_action",
                action: "reverse_merge",
                ...reverseMergeFields(previewed.result),
                message: previewed.message,
                nothing_changed: true,
              });
            }
            const rev = previewed.result;
            const scriptHash = scriptPreviewHash(got.hash, pin, run.head.modelId, run.linkedRevisions);
            if (
              reverseMergePreviewHash(scriptHash, rev) !== args.output_hash ||
              rev.creates.length !== args.changes.creates ||
              rev.edits.length !== args.changes.edits ||
              rev.deletes.length !== args.changes.deletes
            ) {
              return json({
                status: "stale_preview",
                kind: "branch_action",
                action: "reverse_merge",
                nothing_changed: true,
                message: "Main changed since this merge reversal was previewed. Preview the reversal again for fresh review.",
                next: RERUN_PREVIEW,
              });
            }
            approvedReversal = rev;
            approvalExtra = reverseMergeWords(rev);
          } else if (branchAction.action === "approve_merge") {
            if (!got.approveMergeTarget) {
              return json({ status: "refused", kind: "branch_action", action: "approve_merge", message: NO_BRANCHES_MESSAGE, nothing_changed: true });
            }
            const planned = await planBranchMerge(
              helpers,
              extra,
              normArgs.project_id,
              got.approveMergeTarget.branch.modelId,
              got.approveMergeTarget.branch.branchId,
              lib.callerId,
              branchAction.proposalId,
            );
            if (planned.status === "refused") {
              return json({
                status: "refused",
                kind: "branch_action",
                action: "approve_merge",
                message: planned.message,
                ...(planned.blockers?.length ? { blockers: planned.blockers } : {}),
                ...(planned.conflicts?.length ? { conflicts: planned.conflicts } : {}),
                nothing_changed: true,
              });
            }
            if (planned.plan.conflicts.length > 0) {
              return json({
                status: "conflict",
                kind: "branch_action",
                action: "approve_merge",
                conflicts: planned.plan.conflicts,
                message: "Resolve merge conflicts on the branch before approving and merging.",
                nothing_changed: true,
              });
            }
            const scriptHash = scriptPreviewHash(got.hash, pin, run.head.modelId, run.linkedRevisions);
            if (approveMergePreviewHash(scriptHash, planned.plan) !== args.output_hash) {
              return json({
                status: "stale_preview",
                kind: "branch_action",
                action: "approve_merge",
                nothing_changed: true,
                message: "The branch, its target, or its merge proposal changed since the preview. Preview the merge again.",
                next: RERUN_PREVIEW,
              });
            }
            approvedMergePlan = planned.plan;
            approvalExtra = approveMergePlanWords(planned.plan);
          } else if (branchAction.action === "propose_merge") {
            const carried = await helpers.withModel(extra, sessionArgs, async (session) => carriedBranchNames(session));
            // The person approves the proposal as it stands now; the host saves exactly it or refuses.
            const planned = await planBranchProposal(helpers, extra, normArgs.project_id, sessionArgs, true, branchAction.target);
            if (planned?.status === "refused") return json({ status: "refused", kind: "branch_action", action: "propose_merge", message: planned.message, nothing_changed: true });
            approvedProposal = planned?.plan ?? null;
            const words = [
              ...(approvedProposal ? [proposalPlanWords(approvedProposal)] : []),
              ...(carried.length > 0 ? [`it carries work merged from ${carried.map((n) => `"${n}"`).join(", ")}`] : []),
            ];
            if (words.length > 0) approvalExtra = words.join("; ");
          }
          const previewHash = hashApprovalPreview({
            kind: "verified-branch-action",
            scriptId: resolved.script.kept?.id ?? null,
            sourceHash: resolved.script.seed,
            action: branchAction,
            branch: normArgs.branch ?? null,
            ...(approvedProposal ? { proposal: approvedProposal } : {}),
            ...(approvedMergePlan ? { mergePlan: approvedMergePlan } : {}),
          });
          // #4417: independent rule on Main allowing matching open development branches to submit or update reviews without a separate confirmation.
          const reviewTargetId = branchAction.action === "propose_merge"
            ? proposalTargetBranchId(branchAction.target, approvedProposal?.targetId, run.branches)
            : undefined;
          const explicitConfirm = Boolean(args.ask_first || (branchAction.action === "propose_merge" && branchAction.confirm));
          const mainAction = plannedMainAction(branchAction, run.head.modelId, approvedProposal, approvedMergePlan);
          const branchRule = !explicitConfirm && (mainAction || eligibleBranchAction(branchAction, run))
            ? await branchRuleFor(helpers, extra, normArgs.project_id, run.head.modelId, approvedMerge, mainAction)
            : undefined;
          const branchReviewRule = !branchRule && !explicitConfirm && branchAction.action === "propose_merge"
            ? await branchReviewRuleFor(helpers, extra, normArgs.project_id, run.head.modelId, reviewTargetId)
            : undefined;
          const ruleApproved: { by?: string } = {};
          const declined = await gate(helpers, server, extra, {
            tool: SCRIPT_APPLY_TOOL,
            projectId: normArgs.project_id,
            modelId: onLine(normArgs, run.head.modelId).model_id,
            summary: branchActionApprovalSummary(onLine(normArgs, run.head.modelId).model_id, branchAction, run, got.closeTarget?.branch ?? (got.reopenTarget?.ok ? got.reopenTarget.branch : undefined) ?? got.approveMergeTarget?.branch, approvalExtra, approvedProposal?.targetName ?? approvedMergePlan?.targetName),
            ...(branchAction.action === "pull_comment" ? { pullComment: true as const } : {}),
            ...(branchAction.action === "pull_comment" && branchRule ? { pullSourceBranchId: commentSource(branchAction, run) } : {}),
            ...(branchAction.action === "pull_comment" && branchAction.image ? { pullPicture: branchAction.image } : {}),
            ...(branchAction.action === "propose_merge" ? { submitsBranchReview: true as const } : {}),
            ...(branchAction.action === "approve_merge" ? { approvesBranchMerge: true as const } : {}),
            tier: branchAction.action === "pull_comment" || branchAction.action === "propose_merge" || branchAction.action === "approve_merge" || branchAction.action === "reverse_merge" || branchAction.action === "close" || branchAction.action === "reopen" || branchAction.action === "merge_into" ? "ask_every_time" : "session_allowed",
            outputEvidence: { baseRevision: run.slice.revision, previewHash, outputHash: args.output_hash },
            ...(branchAction.action === "propose_merge" ? { reasons: [BRANCH_PROPOSAL_APPROVAL_REASON] } : {}),
            ...(branchAction.action === "approve_merge" ? { reasons: [BRANCH_APPROVE_MERGE_APPROVAL_REASON] } : {}),
            ...(branchAction.action === "reverse_merge" ? { reasons: [BRANCH_REVERSE_MERGE_APPROVAL_REASON] } : {}),
            ...(branchAction.action === "reopen" ? { reasons: [BRANCH_REOPEN_APPROVAL_REASON] } : {}),
            ...(branchAction.action === "close" ? { reasons: [BRANCH_CLOSE_APPROVAL_REASON] } : {}),
            ...(branchAction.action === "merge_into" ? { reasons: [BRANCH_MERGE_INTO_APPROVAL_REASON] } : {}),
            ...(branchRule ? { branchRule } : {}),
            ...(branchReviewRule ? { branchReviewRule } : {}),
          }, {}, undefined, ruleApproved);
          if (declined) return declined;
          if (ruleApproved.by === "branch_rule" && (branchAction.action === "approve_merge" || branchAction.action === "propose_merge") &&
              branchRule?.mainAction !== branchAction.action) {
            return json({ status: "not_approved", message: RULE_CHANGED, nothing_changed: true });
          }
          if (branchAction.action === "approve_merge" && (ruleApproved.by === "auto" || ruleApproved.by === "branch_review_rule")) {
            return json({
              status: "not_approved",
              kind: "branch_action",
              action: "approve_merge",
              message: "Not applied: approving and merging a hosted branch into Main (or its parent) requires explicit human approval. Nothing changed.",
              nothing_changed: true,
            });
          }
          return withRuleNote(await (async (): Promise<ToolResult> => {
          if (branchAction.action === "pull_comment") {
            if (!helpers.pullRequests) return json({ status: "refused", message: "Model reviews are unavailable here.", nothing_changed: true });
            // Comments go straight to the review store, outside the branch session below.
            if (ruleApproved.by === "branch_rule" && (!branchRule ||
                !(await branchRuleFor(helpers, extra, normArgs.project_id, run.head.modelId)))) {
              return json({ status: "refused", message: RULE_CHANGED, nothing_changed: true });
            }
            try {
              const saved = await helpers.pullRequests.comment(run.head.modelId, branchAction);
              return json({ status: "saved", kind: "branch_action", action: "pull_comment", pull_id: saved.id, version: saved.version });
            } catch {
              return json({ status: "refused", message: "Could not confirm publication. Read the review again before retrying." });
            }
          }
          const branchActions = await helpers.branches(extra as Extra, normArgs.project_id);
          const executeSessionArgs = branchAction.action === "approve_merge" && got.approveMergeTarget?.ok
            ? { project_id: normArgs.project_id, model_id: got.approveMergeTarget.branch.modelId }
            : { project_id: normArgs.project_id, model_id: normArgs.model_id, ...(normArgs.branch !== undefined ? { branch: normArgs.branch } : {}) };
          const branchResult = await helpers.withModel(
            extra,
            executeSessionArgs,
            async (session) => {
              if (branchRule && (session.model().modelId !== run.head.modelId ||
                  (mainAction && session.canWrite() === false) ||
                  !(await branchRuleFor(helpers, extra, normArgs.project_id, run.head.modelId, approvedMerge, mainAction)))) {
                return { status: "refused", message: RULE_CHANGED } as const;
              }
              if (ruleApproved.by === "branch_review_rule" && (session.model().modelId !== run.head.modelId ||
                  session.canWrite() === false ||
                  !(await branchReviewRuleFor(helpers, extra, normArgs.project_id, run.head.modelId, reviewTargetId)))) {
                return { status: "refused", message: RULE_CHANGED } as const;
              }
              if (branchAction.action === "approve_merge") {
                if (!branchActions.approveMerge || !approvedMergePlan) {
                  return { status: "refused", message: MERGE_EXECUTION_UNAVAILABLE_MESSAGE } as const;
                }
                const permission = await helpers.authorize(extra, { action: "script.run", projectId: normArgs.project_id });
                if (!permission.ok) {
                  return { status: "refused", message: permission.reason } as const;
                }
                return branchActions.approveMerge({
                  session,
                  plan: approvedMergePlan,
                  ...(ruleApproved.by === "branch_rule" ? { underBranchRule: true as const } : {}),
                  userId: lib.callerId,
                  ...(branchAction.note ? { note: branchAction.note } : {}),
                });
              }
              if (branchAction.action === "create") {
                return branchActions.start({
                  session,
                  name: branchAction.name,
                  ...(branchAction.fromRevision !== undefined ? { fromVersion: branchAction.fromRevision } : {}),
                  ...(branchAction.from !== undefined ? { from: branchAction.from } : {}),
                });
              }
              if (branchAction.action === "merge_into") {
                // A custom handler written for whole merges may ignore a new option.
                const mergeFn = branchActions.mergeInto ?? mergeIntoBranchSession;
                if (branchAction.includeIds && mergeFn !== mergeIntoBranchSession) {
                  return { status: "refused", message: "The configured branch handler cannot apply selections safely." } as const;
                }
                return mergeFn({
                  session,
                  target: approvedMerge?.target.branchId ?? branchAction.target,
                  source: approvedMerge?.source.branchId ?? branchAction.source,
                  preview: false,
                  ...(approvedMerge ? { expect: { sourceHead: approvedMerge.sourceHead, targetHead: approvedMerge.targetHead, sourceStart: approvedMerge.sourceStart, targetStart: approvedMerge.targetStart } } : {}),
                  ...(branchAction.summary ? { summary: branchAction.summary } : {}),
                  ...(branchAction.resolutions && branchAction.resolutions.length > 0 ? { resolutions: branchAction.resolutions } : {}),
                  ...(branchAction.includeIds ? { includeIds: branchAction.includeIds } : {}),
                  ...(branchAction.closeSource ? { closeSource: true } : {}),
                });
              }
              if (branchAction.action === "reverse_merge") {
                const reverseFn = branchActions.reverseMerge ?? reverseMergeBranchSession;
                return reverseFn({
                  session,
                  revision: branchAction.revision,
                  preview: false,
                  ...(approvedReversal ? { expectMainHead: approvedReversal.mainHead } : {}),
                  ...(branchAction.name ? { name: branchAction.name } : {}),
                  ...(branchAction.summary ? { summary: branchAction.summary } : {}),
                });
              }
              if (branchAction.action === "rebase") {
                const rebaseFn = branchActions.rebaseFromMain ?? rebaseBranchSession;
                return rebaseFn({
                  session,
                  ...(branchAction.onto !== undefined ? { onto: branchAction.onto } : {}),
                  ...(branchAction.summary ? { summary: branchAction.summary } : {}),
                  ...(branchAction.resolutions && branchAction.resolutions.length > 0 ? { resolutions: branchAction.resolutions } : {}),
                });
              }
              if (branchAction.action === "checkout") {
                return branchActions.checkout({ session, target: branchAction.target });
              }
              if (branchAction.action === "reopen") {
                return reopenBranchSession(session, branchAction.target);
              }
              if (branchAction.action === "close") {
                const closeFn = branchActions.close ?? closeBranchSession;
                return closeFn({
                  session,
                  target: branchAction.target,
                  ...(branchAction.reason ? { reason: branchAction.reason } : {}),
                });
              }
              if (branchAction.action === "rebase_from_main") {
                const rebaseFn = branchActions.rebaseFromMain ?? rebaseBranchSession;
                return rebaseFn({
                  session,
                  ...(branchAction.summary ? { summary: branchAction.summary } : {}),
                  ...(branchAction.resolutions && branchAction.resolutions.length > 0 ? { resolutions: branchAction.resolutions } : {}),
                });
              }
              // The approval may have taken time. Don't propose another branch or
              // include changes the person never reviewed.
              const permission = await helpers.authorize(extra, { action: "script.run", projectId: normArgs.project_id });
              const visible = permission.ok ? await listSessionBranches(session) : [];
              const source = visible.find(b => b.modelId === run.branchRef?.modelId && branchAcceptsEdits(b.state));
              if (!source || !run.branchRef || session.branch()?.modelId !== run.branchRef.modelId || session.revision() !== run.slice.revision ||
                  branchStartOf(source, visible) !== run.branchStart) {
                return { status: "refused", message: "The branch changed during approval. Preview the proposal again." } as const;
              }
              return branchActions.proposeMerge({
                session,
                parentName: proposalParentName(source, visible),
                userId: lib.callerId,
                ...(branchAction.target ? { target: branchAction.target } : {}),
                ...(branchAction.summary ? { summary: branchAction.summary } : {}),
                ...(approvedProposal ? { plan: approvedProposal } : {}),
              });
            },
          );
          if (branchResult.status === "refused") {
            return json({
              status: "refused",
              kind: "branch_action",
              action: branchAction.action,
              message: branchResult.message,
              ...(branchResult.blockers?.length ? { blockers: branchResult.blockers } : {}),
              ...(branchResult.conflicts?.length ? { conflicts: branchResult.conflicts } : {}),
              nothing_changed: true,
            });
          }
          if (branchResult.status === "merged") {
            const main = parseBranchModelId(run.head.modelId)?.baseModelId ?? run.head.modelId;
            const targetModelId = branchResult.target.id ? `${main}~${branchResult.target.id}` : main;
            ranOn = {
              head: { modelId: targetModelId },
              branchRef: branchResult.target.id ? (run.branches?.find((b) => b.branchId === branchResult.target.id) ?? null) : null,
            };
            return json({
              status: "saved",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: "merged",
              branch: branchResult.branch,
              target: branchResult.target,
              ...(branchResult.proposalId ? { proposal_id: branchResult.proposalId } : {}),
              all_landed: branchResult.allLanded,
              landed: branchResult.landed.map((l) => ({
                discipline: l.discipline,
                element_count: l.elementCount,
                revision: l.revision,
              })),
              waiting: branchResult.waiting,
              message: branchResult.message,
            });
          }
          // A branch action can write to a different copy from the one it ran on.
          const destination = branchResult.status === "merge_into" ? branchResult.result.target :
            branchResult.status === "reverse_merge" ? branchResult.result.branch :
            branchResult.status === "proposed" ? undefined : branchResult.branch;
          if (destination !== undefined) {
            const main = parseBranchModelId(run.head.modelId)?.baseModelId ?? run.head.modelId;
            ranOn = { head: { modelId: destination?.modelId ?? main }, branchRef: destination };
          }
          if (branchResult.status === "reverse_merge") {
            const r = branchResult.result;
            return json({
              status: r.status === "created" ? "saved" : r.status === "conflict" ? "conflict" : "refused",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: r.status,
              ...reverseMergeFields(r),
              message: branchResult.message,
              ...(r.status !== "created" ? { nothing_changed: true } : {}),
            });
          }
          if (branchResult.status === "merge_into") {
            const r = branchResult.result;
            return json({
              status: r.status === "merged" ? "saved" : r.status === "conflict" ? "conflict" : "refused",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: r.status,
              ...mergeIntoFields(r),
              message: branchResult.message,
              ...(r.status !== "merged" ? { nothing_changed: true } : {}),
            });
          }
          if (branchResult.status === "conflict") {
            return json({
              status: "conflict",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: "conflict",
              branch: {
                id: branchResult.branch.branchId,
                name: branchResult.branch.name,
                state: branchResult.branch.state,
                base_revision: branchResult.branch.baseRevision,
              },
              previous_base_revision: branchResult.previousBaseRevision,
              base_revision: branchResult.baseRevision,
              branch_head: branchResult.branchHead,
              main_head: branchResult.mainHead,
              auto_merged_ids: branchResult.autoMergedIds,
              ...mergeConflictFields(branchResult.conflicts),
              message: branchResult.message,
              nothing_changed: true,
            });
          }
          if (branchResult.status === "rebased" || branchResult.status === "up_to_date") {
            return json({
              status: "saved",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: branchResult.status,
              branch: {
                id: branchResult.branch.branchId,
                name: branchResult.branch.name,
                state: branchResult.branch.state,
                base_revision: branchResult.branch.baseRevision,
              },
              previous_base_revision: branchResult.previousBaseRevision,
              base_revision: branchResult.baseRevision,
              branch_head: branchResult.branchHead,
              main_head: branchResult.mainHead,
              auto_merged_ids: branchResult.autoMergedIds,
              ...(branchResult.warnings ? { warnings: branchResult.warnings.map((w) => ({ element_ids: w.elementIds, words: w.words })) } : {}),
              // Records this branch had deleted that the update brought back.
              ...(branchResult.notDeleted ? {
                not_deleted: branchResult.notDeleted.slice(0, MERGE_INTO_IDS_SHOWN),
                ...(branchResult.notDeleted.length > MERGE_INTO_IDS_SHOWN ? { not_deleted_count: branchResult.notDeleted.length } : {}),
              } : {}),
              ...(branchResult.checkCutShort ? { check_cut_short: true } : {}),
              message: branchResult.message,
              ...(rebasedFrom !== undefined ? { rebased_from_revision: rebasedFrom } : {}),
            });
          }
          if (branchResult.status === "closed" || branchResult.status === "reopened") {
            return json({
              status: "saved",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: branchResult.status,
              branch: {
                id: branchResult.branch.branchId,
                name: branchResult.branch.name,
                state: branchResult.branch.state,
                base_revision: branchResult.branch.baseRevision,
              },
              ...(branchResult.status === "closed" && branchResult.thread ? { thread: branchResult.thread } : {}),
              ...(branchAction.action === "close" && branchAction.reason ? { reason: branchAction.reason } : {}),
              history_kept: true,
              message: branchResult.message,
            });
          }
          if (branchResult.status === "proposed") {
            return json({
              status: "saved",
              kind: "branch_action",
              action: branchAction.action,
              branch_result: "proposed",
              proposal_id: branchResult.proposalId,
              ...(branchResult.refreshed !== undefined ? { refreshed: branchResult.refreshed } : {}),
              ...(branchResult.expiredDecisions ? { expired_decisions: branchResult.expiredDecisions } : {}),
              ...(branchResult.checks ? { checks: branchResult.checks } : {}),
              message: branchResult.message,
              ...(rebasedFrom !== undefined ? { rebased_from_revision: rebasedFrom } : {}),
            });
          }
          // A host can save a copy but ignore its requested source. Keep the saved
          // receipt for retries and never direct the caller to edit that copy.
          if (branchResult.status === "started" && branchAction.action === "create") {
            const branch = branchResult.branch;
            const known = run.branches ?? [];
            const target = branchAction.from === undefined
              ? { ok: true as const, branchId: run.branchRef?.branchId ?? null }
              : resolveBranchTarget(known, branchAction.from);
            const parent = branch.parentBranchId ?? null;
            const wrongRevision = branchAction.fromRevision !== undefined && branch.baseRevision !== branchAction.fromRevision;
            if (!target.ok || target.branchId !== parent || wrongRevision) {
              const visible = parent === null || parent === run.branchRef?.branchId || known.some(b => b.branchId === parent);
              const actual = parent === null ? "Main" : visible ? `branch ${parent}` : "another branch";
              const expected = target.ok ? target.branchId ?? "Main" : branchAction.from;
              return json({
                status: "saved", kind: "branch_action", action: "create",
                branch_result: target.ok ? "source_mismatch" : "source_unverified",
                branch: {
                  id: branch.branchId, name: branch.name, state: branch.state, base_revision: branch.baseRevision,
                  ...(visible ? { parent_id: parent } : {}),
                },
                ...(target.ok ? { expected_parent_id: target.branchId } : {}),
                ...(branchAction.fromRevision !== undefined ? { expected_base_revision: branchAction.fromRevision } : {}),
                thread: branchResult.thread,
                message: `The host created "${branch.name}" (${branch.branchId}) from ${actual} Rev ${branch.baseRevision}. ` +
                  `Could not confirm the requested source ${expected}${branchAction.fromRevision !== undefined ? ` Rev ${branchAction.fromRevision}` : ""}. ` +
                  "Check branches.list(ctx) and compare the copies before editing. Do not repeat the creation.",
              });
            }
          }
          return json({
            status: "saved",
            kind: "branch_action",
            action: branchAction.action,
            branch_result: branchResult.status,
            branch: branchResult.branch
              ? {
                  id: branchResult.branch.branchId,
                  name: branchResult.branch.name,
                  state: branchResult.branch.state,
                  base_revision: branchResult.branch.baseRevision,
                  ...(branchResult.status === "started" ? { parent_id: branchResult.branch.parentBranchId ?? null } : {}),
                }
              : null,
            ...("thread" in branchResult ? { thread: branchResult.thread } : {}),
            message: branchResult.message,
            ...(branchResult.branch && "thread" in branchResult && branchResult.thread === "switched" ? { routing_note: switchedThreadNote(normArgs.model_id, branchResult.branch.branchId, branchResult.branch.name) } : {}),
            ...(rebasedFrom !== undefined ? { rebased_from_revision: rebasedFrom } : {}),
          });
          })(), ruleApproved);
        }
        if (got.output.kind !== "edits") return json({ status: "refused", message: "This script makes part types; save them with bim_save_part_type.", next: NEXT_STEP.savePartTypes, nothing_changed: true });
        const revision = run.slice.revision;
        const action = got.output.reviewActions === true;
        if (action !== (args.action_receipt_id !== undefined)) {
          return json({ status: "refused", message: "Use the action receipt from bim_run_script's apply_with.args unchanged.", nothing_changed: true, ...unattempted });
        }
        const exports = action ? [] : (got.output.exports ?? []);
        const analyses = action ? [] : (got.output.analyses ?? []);
        const coordActions: readonly ScriptCoordinationAction[] = action ? [] : (got.output.coordinationActions ?? []);
        const hasAnalysisWriteback = analyses.some((a) => a.writeback === true);
        // Actions land in order. Don't save an edit or claim before discovering a misplaced update.
        const updates = coordActions.flatMap(a => a.action === "record_dependency" && a.dependencyId ? [a.dependencyId] : []);
        if (updates.length && (coordActions.length > 1 || got.output.steps > 0)) {
          const line = run.branch ?? MAIN_LINE_ID;
          const local = new Set(run.coordinationState?.dependencies.filter(d => d.branchId === line).map(d => d.id));
          if (updates.some(id => !local.has(id))) {
            return json({ status: "refused", message: "Run the dependency update separately on the branch that recorded it.", nothing_changed: true, ...unattempted });
          }
        }
        if (got.output.steps === 0 && coordActions.length > 0 && !action) {
          const policy = run.coordinationState?.policy ?? DEFAULT_COORDINATION_POLICY;
          const evalCoord = evaluateCoordinationApproval(coordActions, policy);
          const previewHash = hashApprovalPreview({
            kind: "verified-script-run", scriptId: resolved.script.kept?.id ?? null, sourceHash: resolved.script.seed,
            level: normArgs.level ?? null, zone: normArgs.zone ?? null, values: bound.values, selection: bound.selection ?? [],
            ...(run.branchStart ? { branchStart: run.branchStart } : {}),
          });
          const coordProposal: ApprovalProposal = {
            tool: SCRIPT_APPLY_TOOL,
            projectId: normArgs.project_id,
            modelId: run.head.modelId,
            summary: `${got.output.label} (cross-branch coordination on ${run.branchRef?.name ?? "Main"}; no model revision is created)`,
            tier: evalCoord.requiresApproval ? "ask_every_time" : "session_allowed",
            ...(evalCoord.reasons.length > 0 ? { reasons: evalCoord.reasons } : {}),
            outputEvidence: { baseRevision: revision, previewHash, outputHash: args.output_hash },
            verifiedScriptRun: true as const,
            ...(evalCoord.confirmsQuestionDecision ? { confirmsQuestionDecision: true as const } : {}),
            ...(!evalCoord.requiresApproval ? { coordinationAutoAllowed: true as const } : {}),
          };
          const coordApproved: { by?: string } = {};
          const declined = await gate(helpers, server, extra, coordProposal, unattempted, freshness(run.head, normArgs), coordApproved);
          if (declined) return declined;
          const executed = await helpers.withModel(
            extra,
            { project_id: normArgs.project_id, model_id: normArgs.model_id, ...(normArgs.branch !== undefined ? { branch: normArgs.branch } : {}) },
            async (session) => {
              if (await sessionBranchStart(session) !== (run.branchStart ?? null)) return { ok: false as const, message: BRANCH_REBASED };
              return executeCoordinationActions(session, coordActions, {
                humanConfirmed: coordApproved.by === "person" || coordApproved.by === "host",
              });
            },
          );
          if (!executed.ok) {
            return json({ status: "refused", kind: "coordination", message: executed.message, nothing_changed: true });
          }
          return withLandedOn(json({
            status: "saved",
            kind: "coordination",
            label: got.output.label,
            revision,
            model_revision_unchanged: true,
            ...(coordApproved.by ? { approved_by: coordApproved.by } : {}),
            coordination_results: executed.results,
            message: `Saved ${executed.results.length} cross-branch coordination update${executed.results.length === 1 ? "" : "s"} without changing the model revision.`,
          }), run);
        }
        if (got.output.steps === 0 && hasAnalysisWriteback && !action) {
          if (!helpers.runAnalyses) {
            return json({ status: "refused", message: NO_ANALYSIS_RUNNER_WORDS, nothing_changed: true, ...unattempted });
          }
          const analysisBase = {
            scope: createHash("sha256").update(canonicalJson(landingScope)).digest("hex"),
            revision: args.base_revision,
          };
          if (allowReplay) {
            // Another apply may have started or landed while we checked the script.
            // Wait for its receipt, never share the first caller's raw response.
            const pending = pendingWritebacks.get(landingKey);
            if (pending) await pending;
            const saved = landedPreviews.get(landingKey);
            if (saved) return await replayLanding(helpers, extra, normArgs, lib.callerId, saved);
            if (landedPreviews.needsAnalysisPreview(landingKey, analysisBase, revision > args.base_revision, overflowAtStart)) {
              return json({
                status: "stale_preview",
                message: "This analysis may already have been saved. Its original result is no longer available.",
                next: "Check the model. If another analysis is needed, run bim_run_script again and review the new preview.",
                nothing_changed: true,
              });
            }
            if (pending) return json({ status: "not_saved_yet", message: "No saved result was confirmed for the other analysis. Check the model before retrying." });
            if (pendingWritebacks.size >= MAX_LANDED_PREVIEWS) return json({ status: "refused", message: "Too many analysis writebacks in progress. Try again later.", nothing_changed: true });
            const { promise, resolve } = Promise.withResolvers<void>();
            pendingWritebacks.set(landingKey, promise);
            finishWriteback = () => {
              pendingWritebacks.delete(landingKey);
              resolve();
            };
          }
          const previewHash = hashApprovalPreview({
            kind: "verified-script-run", scriptId: resolved.script.kept?.id ?? null, sourceHash: resolved.script.seed,
            level: normArgs.level ?? null, zone: normArgs.zone ?? null, values: bound.values, selection: bound.selection ?? [],
            ...(run.branchStart ? { branchStart: run.branchStart } : {}),
          });
          const baseProposal = editsProposal(exports.length ? { ...normArgs, model_id: run.head.modelId } : onLine(normArgs, run.head.modelId), got.output.label, got.change, {
            baseRevision: revision, previewHash, outputHash: args.output_hash,
          }, exports, undefined, pin, args.output_hash, analyses);
          const declined = await gate(helpers, server, extra, baseProposal, unattempted, freshness(run.head, normArgs));
          if (declined) return declined;
          const changedNow = await changedSinceRun(helpers, extra, normArgs, run);
          if (changedNow) return json({ ...changedNow, ...unattempted });
          const { runAnalyses } = helpers;
          const rawResults = await duringAnalyses(() => runAnalyses({
            extra,
            projectId: normArgs.project_id,
            modelId: normArgs.model_id,
            model: run.head,
            requests: analyses,
            dryRun: false,
          }));
          const applied = await applyAnalysisWritebacks({
            helpers,
            server,
            extra,
            modelArgs: normArgs,
            model: run.head,
            branchStart: run.branchStart ?? null,
            requests: analyses,
            results: rawResults,
            requireGate: false,
          });
          const lastRev = [...applied.results].reverse().find((r) => r.writtenBackRevision !== undefined)?.writtenBackRevision;
          const totalWritten = applied.results.reduce((sum, r) => sum + (r.writtenBackCount ?? 0), 0);
          if (applied.anyWritebackSaved) {
            const result = withLandedOn(json({
              status: "saved",
              ...(lastRev !== undefined ? { revision: lastRev } : {}),
              written_back_count: totalWritten,
              analyses: applied.results.map(formatAnalysisResult),
              message: `Saved ${totalWritten} external analysis writeback command${totalWritten === 1 ? "" : "s"}${lastRev !== undefined ? ` at Rev ${lastRev}` : ""}.`,
              ...(rebasedFrom !== undefined ? { rebased_from_revision: rebasedFrom } : {}),
            }), run);
            if (allowReplay) landedPreviews.record(landingKey, result, scriptLandingAccess(run, lib.callerId), analysisBase);
            return result;
          }
          return json({
            status: "has_issues",
            analyses: applied.results.map(formatAnalysisResult),
            message: "External analysis completed, but no writeback commands were saved to the model.",
            nothing_changed: true,
          });
        }
        const [batch] = got.output.batches;
        if (!batch || got.output.batches.length !== 1) return json({ status: "refused", message: `One result lands as one undo step of at most ${MAX_EDIT_BATCH_STEPS} steps. ${SPLIT_WORDS}`, next: splitRunNext(MAX_EDIT_BATCH_STEPS), nothing_changed: true });
        const input = action ? reviewInput(normArgs, resolved.script.seed, bound.values, run.slice, run.branch) : undefined;
        const receipt = input ? actionReceipt(input, got.output, got.hash, { ...got.change.summary, changedIds: got.change.changedIds }, "staged") : undefined;
        if (receipt) {
          const store = helpers.previews?.(extra);
          const kept = store ? await readKeptScript(store, lib.callerId, keptScriptId(lib.callerId, resolved.script.source, resolved.script.reads), nowMs(helpers)) : null;
          if (!kept || !previewOf(kept, { projectId: normArgs.project_id, modelId: normArgs.model_id, outputHash: args.output_hash, actionReceipt: receipt.id })
            || receipt.id !== args.action_receipt_id || !run.slice.features.includes(PROTOCOL_FEATURES.scriptExactReview)) {
            return json({ status: "stale_preview", message: "The exact action inputs no longer match the recorded review. Preview again.", next: RERUN_PREVIEW, nothing_changed: true, ...unattempted });
          }
        }
        const exportIssue = exports.length ? (helpers.exportDestinationIssue?.(exportSourceArgs(normArgs, run.head.modelId)) ?? await exportScopeIssue("after" in got.change ? got.change.after : run.head, exports, exportProjectIdFor(helpers, normArgs, "after" in got.change ? got.change.after : run.head))) : undefined;
        if (exportIssue) return json({ status: "refused", message: exportIssue, nothing_changed: true, ...unattempted });
        const previewHash = hashApprovalPreview({
          kind: "verified-script-run", scriptId: resolved.script.kept?.id ?? null, sourceHash: resolved.script.seed,
          level: normArgs.level ?? null, zone: normArgs.zone ?? null, values: bound.values, selection: bound.selection ?? [],
          ...(run.branchStart ? { branchStart: run.branchStart } : {}),
        });
        const planReview = "after" in got.change ? helpers.reviewScriptPlan?.(run.head, got.change.after, got.change.changedIds) : undefined;
        const touched = exact ? null : touches;
        const branchRule = !args.ask_first && branchRuleEligible(got.change, { exports: exports.length, analyses: analyses.length, receipt: Boolean(receipt) })
          ? await branchRuleFor(helpers, extra, normArgs.project_id, run.head.modelId)
          : undefined;
        const baseProposal = {
          ...editsProposal(exports.length ? { ...normArgs, model_id: run.head.modelId } : onLine(normArgs, run.head.modelId), got.output.label, got.change, {
            // Bound to the revision the person previewed, also after a clean rebase (#1401), so a waiting approval still matches its retry.
            baseRevision: rebasedFrom ?? revision, previewHash, outputHash: args.output_hash,
          }, exports, planReview, pin, args.output_hash, analyses),
          verifiedScriptRun: true as const,
          ...(touched ? { touchedIds: touched } : {}),
          ...(rebasedFrom !== undefined ? { rebasedOnto: revision } : {}),
          ...(branchRule ? { branchRule } : {}),
        };
        const ruleApproved: { by?: string } = {};
        const declined = await gate(helpers, server, extra, receipt ? {
          ...baseProposal, reviewedActionReceipt: receipt.id, reasons: [
            ...(baseProposal.reasons ?? []), `Reviewed input receipt: ${receipt.id}.`,
            ...(receipt.proposed.files.length ? [`${receipt.proposed.files.length} file export requests are excluded and will not be written.`] : []),
          ],
        } : baseProposal, unattempted, freshness(run.head, normArgs), ruleApproved, showApprovalInMeeting(helpers, extra, normArgs, args.output_hash));
        if (declined) return declined;
        if (receipt) {
          const currentScript = await resolveScript(helpers, extra, await helpers.library(extra), args.script);
          const current = currentScript.ok ? await scriptInputFor(helpers, extra, target, currentScript.script) : null;
          if (!current || !currentScript.ok || canonicalJson(reviewInput(normArgs, currentScript.script.seed, bound.values, current.slice, current.branch)) !== canonicalJson(input)) {
            const revChanged = current !== null && current.slice.revision !== revision;
            return json({
              status: "stale_preview",
              ...(revChanged ? { code: "stale_base", expected_revision: revision, current_revision: current.slice.revision, next: STALE_BASE_GUIDANCE } : {}),
              message: revChanged
                ? `The reviewed inputs changed while waiting for approval (expected Rev ${revision}, now Rev ${current.slice.revision}). ${STALE_BASE_GUIDANCE}`
                : "The reviewed inputs changed while waiting for approval. Preview again.",
              nothing_changed: true,
              ...unattempted,
            });
          }
        }
        // The person may take a while to approve. A copy's linked read is only as good as
        // Main's registration and the caller's access at the moment the edit saves.
        if (run.verifyLinks && !await run.verifyLinks()) {
          return json({
            status: "stale_preview", code: "stale_linked_revisions",
            message: "IFC access or registration changed while this waited for approval. Nothing was saved.",
            next: "Run bim_run_script again and show the person the new preview.",
            nothing_changed: true, ...unattempted,
          });
        }
        let activeRun = run;
        let activeBatch = batch;
        let activeExports = exports;
        let activeAnalyses = analyses;
        let activeRevision = revision;
        let effectiveRebasedFrom = rebasedFrom;

        // Both arguments contribute to the authority's idempotency key. Only the
        // live model comparison below advances to the revalidated revision.
        const editModelArgs = { ...normArgs, base_revision: args.base_revision };
        const attemptEdit = async (
          runForAttempt: RunOnModel,
          batchForAttempt: typeof batch,
          revisionForAttempt: number,
          exportsForAttempt: readonly ScriptExportRequest[],
          analysesForAttempt: readonly ScriptAnalysisRequest[],
          verifyForAttempt: ReturnType<typeof verificationAfterSave> | undefined,
        ) => {
          // A script's undo (#1335) lands as the kernel's bare `undo`: the server decides it on its own history, one undo step.
          const undoStep = bareOfBatch(batchForAttempt);
          const attemptCommand = undoStep ?? {
            ...batchForAttempt,
            ...(pin ? { expectedRevision: pin.revision } : {}),
            ...(receipt || got.change.resolvedStoreys ? { expectedHeadRevision: revisionForAttempt } : {}),
          };
          let mismatchObserved: { readonly currentRevision: number; readonly modelChanged: boolean } | null = null;
          // A grant from a previous invocation or an earlier attempt cannot
          // authorize the write after an owner tightened the rule on Main.
          if (branchRule && !(await branchRuleFor(helpers, extra, normArgs.project_id, runForAttempt.head.modelId))) {
            return { editResult: json({ status: "refused", message: RULE_CHANGED, nothing_changed: true }), mismatchObserved: null };
          }
          const line = runForAttempt.branch ?? MAIN_LINE_ID;
          const expected = branchDependencies(runForAttempt.coordinationState, line);
          const changedNow = await changedSinceRun(helpers, extra, normArgs, runForAttempt);
          if (changedNow) return { editResult: json(changedNow), mismatchObserved: null };
          const key = keyForSave(args, { privateNotes: runForAttempt.slice.includePrivateNotes === true, files: exportsForAttempt.length + analysesForAttempt.length > 0 });
          if (!key.ok) return { editResult: key.answer, mismatchObserved: null };
          attempt.line = key.save_key ? { modelId: runForAttempt.head.modelId, branchStart: runForAttempt.branchStart ?? null } : undefined;
          const editResult = await stage("save", () => helpers.edit(
            SCRIPT_APPLY_TOOL,
            extra,
            // The person may have decided slowly: nothing saves if a rebase renumbered the branch meanwhile.
            { ...editModelArgs, ...(runForAttempt.branchStart ? { branch_start: runForAttempt.branchStart } : {}), save_key: key.save_key },
            editModelArgs,
            (model) => {
              const lostPin = pin && checkAssistantSelection(pin, normArgs.project_id, model);
              if (lostPin) return { ok: false, ...lostPin };
              if (model.revision === revisionForAttempt && model.modelId === runForAttempt.head.modelId) {
                return { ok: true, command: attemptCommand };
              }
              mismatchObserved = {
                currentRevision: model.revision,
                modelChanged: model.modelId !== runForAttempt.head.modelId,
              };
              return {
                ok: false,
                code: "stale_base",
                message: `The target model or revision changed after Rev ${revisionForAttempt} (now Rev ${model.revision}). ${STALE_BASE_GUIDANCE}`,
              };
            },
            composeAfterSave(
              verifyForAttempt,
              exportsAfterSave(helpers, extra, normArgs, runForAttempt.head, runForAttempt.branchStart ?? null, exportsForAttempt, () => drawingEngine(helpers)),
              analysesAfterSave(helpers, server, extra, normArgs, runForAttempt.head, runForAttempt.branchStart ?? null, analysesForAttempt),
              runForAttempt.branchesAvailable && (coordActions.length || expected.length)
                ? async () => {
                    const changed = changedAssumptions(runForAttempt.coordinationState, line);
                    const fields: Record<string, unknown> = changed.length ? { changed_assumptions: changed } : {};
                    if (coordActions.length) {
                      try {
                        const result = await helpers.withModel(extra, onLine(normArgs, runForAttempt.head.modelId),
                          async (session) => {
                            if (await sessionBranchStart(session) !== (runForAttempt.branchStart ?? null)) return { ok: false as const, message: BRANCH_REBASED };
                            return executeCoordinationActions(session, coordActions);
                          });
                        if (result.ok) fields.coordination_results = result.results;
                        else fields.coordination_note = result.message;
                      } catch {
                        fields.coordination_note = "The edit was saved. Check the coordination board before retrying the update.";
                      }
                    }
                    return fields;
                  }
                : undefined,
            ),
          ));
          return {
            editResult,
            mismatchObserved: mismatchObserved as { readonly currentRevision: number; readonly modelChanged: boolean } | null,
          };
        };

        sendingReviewedAction = receipt !== undefined;
        let { editResult: result, mismatchObserved } = await attemptEdit(
          activeRun,
          activeBatch,
          activeRevision,
          activeExports,
          activeAnalyses,
          "after" in got.change ? verificationAfterSave(helpers, extra, normArgs, scriptLandingAccess(run, lib.callerId), { base: run.head, after: got.change.after, changedIds: got.change.changedIds, alternate: got.change.alternate }) : undefined,
        );

        if (mismatchObserved) {
          if (exact || mismatchObserved.modelChanged || mismatchObserved.currentRevision <= activeRevision) {
            const stale = staleBaseToolResult(activeRevision, mismatchObserved.currentRevision, mismatchObserved.modelChanged);
            return receipt ? withActionResult(stale, receipt) : stale;
          }
          // Non-strict mode: perform at most 1 bounded safe re-run against the fresh head revision.
          const retryInput = await scriptInputFor(helpers, extra, target, resolved.script);
          if (retryInput.head.modelId !== run.head.modelId) {
            return staleBaseToolResult(activeRevision, retryInput.head.revision, true, { retry_attempted: true });
          }
          const retryRun = await runScriptInput(helpers, extra, target, resolved.script, bound.values, retryInput);
          const retryGot = await checked(helpers, retryRun, undefined, { extra, projectId: normArgs.project_id });
          if ("stopped" in retryGot || "refused" in retryGot || retryGot.output.kind !== "edits" || retryGot.output.reviewActions === true) {
            return staleBaseToolResult(activeRevision, retryRun.slice.revision, false, {
              retry_attempted: true,
              ...("refused" in retryGot ? { retry_refusal: clip(retryGot.refused) } : {}),
            });
          }
          const retryDiffers = mismatch(pinnedArgs, retryGot, retryRun,
            Boolean(helpers.approvals.pinBaseRevision && !retryRun.interveningChangedIds), resolved.script.reads);
          const [retryBatch] = retryGot.output.batches;
          if (retryDiffers || !retryBatch || retryGot.output.batches.length !== 1) {
            return staleBaseToolResult(activeRevision, retryRun.slice.revision, false, {
              retry_attempted: true,
              ...(retryDiffers ? { retry_reason: retryDiffers.message } : {}),
              ...(retryDiffers && retryDiffers.conflicting_element_ids ? conflictFields(retryDiffers.conflicting_element_ids) : {}),
            });
          }
          activeRun = retryRun;
          activeBatch = retryBatch;
          activeExports = retryGot.output.exports ?? [];
          activeAnalyses = retryGot.output.analyses ?? [];
          activeRevision = retryRun.slice.revision;
          effectiveRebasedFrom = args.base_revision;

          if (activeExports.length && "after" in retryGot.change) {
            const issue = await exportScopeIssue(retryGot.change.after, activeExports, exportProjectIdFor(helpers, normArgs, retryGot.change.after));
            if (issue) return json({ status: "refused", message: issue, nothing_changed: true });
          }
          const secondAttempt = await attemptEdit(
            activeRun,
            activeBatch,
            activeRevision,
            activeExports,
            activeAnalyses,
            "after" in retryGot.change ? verificationAfterSave(helpers, extra, normArgs, scriptLandingAccess(retryRun, lib.callerId), { base: retryRun.head, after: retryGot.change.after, changedIds: retryGot.change.changedIds, alternate: retryGot.change.alternate }) : undefined,
          );
          if (secondAttempt.mismatchObserved) {
            return staleBaseToolResult(
              activeRevision,
              secondAttempt.mismatchObserved.currentRevision,
              secondAttempt.mismatchObserved.modelChanged,
              { retry_attempted: true },
            );
          }
          result = secondAttempt.editResult;
        }

        const finalResult = withLandedOn(receipt ? withActionResult(result, receipt) : withRuleNote(withRebasedField(result, effectiveRebasedFrom), ruleApproved), activeRun);
        if (allowReplay && activeExports.length === 0) landedPreviews.record(landingKey, finalResult, scriptLandingAccess(activeRun, lib.callerId));
        return finalResult;
      } catch (err) {
        if (!sendingReviewedAction && (err instanceof ScriptToolRefusal || err instanceof ScriptOutputError)) {
          return json({ status: "refused", message: err.message, ...(err instanceof ScriptToolRefusal && err.code ? { code: err.code } : {}), nothing_changed: true, ...unattempted });
        }
        console.error("[mcp:bim_apply_output] failed", err);
        if (sendingReviewedAction) return json({ status: "not_saved_yet", message: "The model server has not confirmed whether this reviewed action saved.",
          action_receipt: { id: args.action_receipt_id, status: "unconfirmed", actual: { model: "unconfirmed", file_writes: [] } },
        });
        return failure(`Not applied: ${err instanceof Error ? err.message : String(err)}. Nothing changed.`);
      } finally {
        finishWriteback?.();
      }
      })(), ranOn), {
        askFirst: Boolean(args.ask_first),
        ...(applyCallerId ? { callerId: applyCallerId } : {}),
        checkReviewRule: (modelId) => branchReviewRuleFor(helpers, extra, args.project_id, modelId),
      });
    }),
  );

  server.registerTool(
    SCRIPT_SAVE_PART_TYPE_TOOL,
    {
      title: "Save a script's part types",
      annotations: CHANGING_TOOL,
      description:
        "After the person approves, pass apply_with.args from bim_run_script. For inline scripts, fill in save_as. " +
        "The server reruns the script and saves only the previewed part types and script version to the firm library. If status is partly_saved, check each part's result. On stale_preview, preview again.",
      inputSchema: acceptingText({
        project_id: target.project_id,
        model_id: target.model_id.optional(),
        ...BRANCH_ARG,
        base_revision: z.number().int().min(0).optional(),
        script: scriptArg,
        values: valuesArg,
        output_hash: hashArg,
        parts: z.array(z.object({ type_id: z.string().min(1).max(200), name: z.string().max(400), connectors: z.number().int().min(0) })).min(1).max(200),
        save_as: z.object({ key: z.string().min(1).max(120), name: z.string().min(1).max(120), version: z.string().min(1).max(40) }).optional(),
      }),
    },
    async (args, extra) => {
      try {
        const lib = await helpers.library(extra);
        if (!lib.firmWrite.allowed) return json({ status: "refused", message: `Not saved: ${lib.firmWrite.reason}`, nothing_changed: true });
        const blocked = await machineWords(helpers, extra);
        if (blocked) return json({ status: "refused", message: blocked, nothing_changed: true });
        const resolved = await resolveScript(helpers, extra, lib, args.script);
        if (!resolved.ok) return unresolved(resolved);
        // A library save loads no area of a model, so only the values are bound.
        const bound = landingRun(resolved.script, args, { area: false });
        if (!bound.ok) return json({ status: "refused", message: bound.message, nothing_changed: true });
        const values = bound.values;
        const run = await runScriptFor(helpers, extra, args, resolved.script, values);
        const got = await checked(helpers, run, undefined, { extra, projectId: args.project_id });
        const allowPriv = run.slice.includePrivateNotes === true;
        if ("stopped" in got) return json(stoppedBody(got.stopped, false, undefined, run.head, allowPriv, resolved.script.source));
        if ("refused" in got) return json({ status: "refused", message: clip(got.refused), kernel_code: got.kernel_code, ...cappedElementIds(got.element_ids), ...blockingDecisionFields(got.refused, run.head, allowPriv), ...nextField(got.next ?? kernelRefusalNext(got.kernel_code, got.element_ids)), nothing_changed: true });
        if (got.output.kind !== "part_types") return json({ status: "refused", message: "This script makes edits; land them with bim_apply_output.", next: NEXT_STEP.applyEdits, nothing_changed: true });
        if (got.hash !== args.output_hash) return json({ status: "stale_preview", message: "The script's output now differs from the preview, so nothing was saved.", next: RERUN_PREVIEW, nothing_changed: true });
        const parts = partRows(got.output);
        if (canonicalJson(parts) !== canonicalJson(args.parts)) return json({ status: "refused", message: `parts differs from the preview's ${clip(JSON.stringify(parts))}, so nothing was saved.`, nothing_changed: true, next: SEND_UNCHANGED });
        if (!got.check.ok) return json({ status: "refused", message: "The parts don't pass the kit's checks.", checks: checkLines(got.check), nothing_changed: true });
        const requestedExports = got.output.exports ?? [];
        const partTarget = requestedExports.length && args.model_id ? exportSourceArgs(args, run.head.modelId) : args;
        const partScopeIssue = await partExportScopeIssue(helpers, partTarget, run.head, got.output);
        if (partScopeIssue) return json({ status: "refused", message: partScopeIssue, nothing_changed: true });
        if (requestedExports.length > 0 && args.base_revision !== run.slice.revision) {
          return json({ status: "stale_preview", message: "The file destination or model revision differs from the part preview. Preview it again.", next: RERUN_PREVIEW, nothing_changed: true });
        }
        if (!resolved.script.saved && !args.save_as) return json({ status: "refused", message: "An inline script needs save_as (key, name, version) to be saved with its parts.", next: NEXT_STEP.savePartTypes, nothing_changed: true });
        const previewHash = hashApprovalPreview({
          kind: "verified-part-run", sourceHash: resolved.script.seed, scriptId: resolved.script.kept?.id ?? null,
          values, saveAs: resolved.script.saved ? null : args.save_as,
        });
        const advisoryWarnings = got.check.kind === "part_types" ? got.check.types.flatMap((t) => t.warnings.map((w) => `${t.typeId}: ${w}`)) : [];
        const picturesLeft = picturesLeftWords(got.output.types.reduce((n, t) => n + partWithoutPictures(t.definition).pictures, 0));
        const warningSuffix = advisoryWarnings.length > 0 ? ` (${advisoryWarnings.length} advisory connector warning${advisoryWarnings.length === 1 ? "" : "s"})` : "";
        const declined = await gate(helpers, server, extra, {
          tool: SCRIPT_SAVE_PART_TYPE_TOOL,
          projectId: args.project_id,
          ...(partTarget.model_id ? { modelId: partTarget.model_id } : {}),
          summary: `save ${parts.length} part type${parts.length === 1 ? "" : "s"} (${parts.map((p) => p.name).join(", ")}) and the script version to the library${warningSuffix}${requestedExports.length ? ` and export ${requestedExports.length} file(s)` : ""}${picturesLeft && `.${picturesLeft}`}`,
          outputEvidence: { baseRevision: run.slice.revision, previewHash, outputHash: got.hash },
          ...(requestedExports.length ? { exportDetails: describeScriptExports(requestedExports) } : {}),
          ...(advisoryWarnings.length > 0 ? { reasons: advisoryWarnings.slice(0, MAX_FINDINGS) } : {}),
          tier: "ask_every_time",
        });
        if (declined) return declined;
        const author = helpers.author(extra, lib.callerId);
        let script: ScriptItem;
        let scriptSave: LibrarySaveResult | null = null;
        if (resolved.script.saved) script = resolved.script.saved;
        else {
          const manifest = run.result.ok ? run.result.manifest : undefined;
          if (!args.save_as) return json({ status: "refused", message: "An inline script needs save_as (key, name, version) to be saved with its parts.", next: NEXT_STEP.savePartTypes, nothing_changed: true });
          if (!manifest) return json({ status: "refused", message: "The script machine didn't report the script's manifest; it needs the current development image.", nothing_changed: true });
          const item = scriptItemSchema.safeParse({ id: args.save_as.key, revision: 1, key: args.save_as.key, name: args.save_as.name, version: args.save_as.version, language: "typescript", kit: ">=0.1.0", manifest, source: resolved.script.source, license: "LicenseRef-Firm", authors: [author] });
          if (!item.success) return json({ status: "refused", message: `save_as doesn't make a library script: ${item.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}.`, nothing_changed: true });
          scriptSave = await lib.saveScript(FIRM_SCOPE, item.data);
          if (scriptSave.status === "refused") return json({ status: "refused", message: `The script wasn't saved: ${scriptSave.message}`, nothing_changed: true });
          script = { ...item.data, contentHash: contentHashOf(makeItem("script", item.data)) };
        }
        const items = partTypeItemsFromRun(got.output, { script: { ...script, contentHash: script.contentHash ?? contentHashOf(makeItem("script", script)) }, values, generatedBy: author, generatedAt: (helpers.now?.() ?? new Date()).toISOString() });
        const saved = await lib.savePartTypesFromRun(FIRM_SCOPE, items);
        const refused = saved.filter((s) => s.status === "refused");
        let files: Record<string, unknown> = {};
        if (requestedExports.length > 0) {
          if (saved.length !== items.length || refused.length > 0) {
            files = { export_note: "No file was created because the approved set of part types was not all saved." };
          } else {
            try {
              const stored = new Map((await lib.partTypes()).filter((row) => row.scope === FIRM_SCOPE).map((row) => [row.body.key, row.body.definition]));
              const definitions = items.map((item) => {
                const definition = stored.get(item.key);
                if (!definition || canonicalJson(definition) !== canonicalJson(item.definition)) throw new Error("An approved library definition is no longer the one stored.");
                return { typeId: item.key, definition };
              });
              await drawingEngine(helpers);
              const basis = args.model_id ? await confirmedExportModel(helpers, extra, { project_id: args.project_id, model_id: args.model_id }, { modelId: run.head.modelId, revision: run.head.revision, branchStart: run.branchStart }) : undefined;
              const compiled = compileLibraryExport(definitions, basis);
              if (!compiled.ok) throw new Error(compiled.error.message);
              const exported = await writeScriptExports(helpers, extra, args, compiled.model, requestedExports, true);
              files = {
                ...exportedFileFields(exported),
                export_source: {
                  kind: "saved_part_types",
                  parts: items.map((item, index) => {
                    const row = saved[index];
                    return { type_id: item.key, library_revision: row?.status === "saved" ? row.summary.revision : row?.status === "up_to_date" ? row.revision : null };
                  }),
                },
              };
            } catch (error) {
              files = { export_note: `The part types were saved, but file export did not finish: ${error instanceof Error ? error.message : String(error)}` };
            }
          }
        }
        return json({
          status: refused.length === 0 ? "saved" : "partly_saved",
          library: "firm",
          ...(scriptSave ? { script: { key: script.key, version: script.version, result: scriptSave.status, approved_for_agents: false } } : {}),
          parts: saved.map((s, i) => ({ type_id: items[i]?.key, result: s.status, ...(s.status === "saved" ? { revision: s.summary.revision, because: s.because } : s.status === "refused" ? { message: s.message } : { revision: s.revision }) })),
          ...(advisoryWarnings.length > 0 ? { warnings: advisoryWarnings.slice(0, MAX_FINDINGS) } : {}),
          ...files,
          message: `${saved.filter((s) => s.status === "saved").length} part type(s) saved to the firm library, ${saved.filter((s) => s.status === "up_to_date").length} already up to date.${scriptSave ? " Other agents can run the script only after a person approves this version." : ""}${picturesLeft}`,
        });
      } catch (err) {
        if (err instanceof ScriptToolRefusal || err instanceof ScriptOutputError) return json({ status: "refused", message: err.message, nothing_changed: true });
        console.error("[mcp:bim_save_part_type] failed", err);
        return failure(`Not saved: ${err instanceof Error ? err.message : String(err)}. Nothing changed.`);
      }
    },
  );
}

interface SourceInspectArgs {
  readonly lines?: ScriptSourceRange | undefined;
  readonly grep?: string | undefined;
  readonly context?: number | undefined;
}

/** `bim_script_reference({ script_id, lines | grep })`: inspect a kept script's numbered lines or grep matches. */
async function keptScriptInspectAnswer(
  helpers: ScriptToolHelpers,
  extra: unknown,
  scriptId: string,
  inspect: SourceInspectArgs,
): Promise<ToolResult> {
  const store = helpers.previews?.(extra) ?? null;
  if (!store) return json({ found: false, script_id: scriptId, message: NO_KEPT_SCRIPTS });
  const ownerId = (await helpers.library(extra)).callerId;
  const kept = await readKeptScript(store, ownerId, scriptId, nowMs(helpers));
  if (!kept) return json({ found: false, script_id: scriptId, message: SCRIPT_EXPIRED_WORDS });
  if (inspect.grep !== undefined) {
    return json({ script_id: kept.id, reads: kept.reads, ...grepScriptSource(kept.source, inspect.grep, inspect.context) });
  }
  return json({ script_id: kept.id, reads: kept.reads, ...sliceScriptSource(kept.source, inspect.lines ?? { start: 1 }) });
}

/** `bim_script_reference({ library })`: saved scripts (list), or one script's source and manifest (read, optional lines/grep). */
async function libraryAnswer(
  helpers: ScriptToolHelpers,
  extra: unknown,
  action: "list" | "read",
  key?: string,
  version?: string,
  inspect: SourceInspectArgs = {},
): Promise<ToolResult> {
  const lib = await helpers.library(extra);
  const scripts = (await lib.scripts()).map((s) => ({ scope: s.scope, item: s.body }));
  if (action === "list") {
    if (inspect.lines !== undefined || inspect.grep !== undefined || inspect.context !== undefined) {
      return failure('lines, grep, and context require script_id or library: "read" with key (not library: "list").');
    }
    const rows = await Promise.all(
      scripts.map(async ({ scope, item }) => {
        const hash = item.contentHash ?? contentHashOf(makeItem("script", item));
        const approval = await lib.approvals.approvalOf(item.key, hash);
        return { key: item.key, version: item.version, name: item.name, kind: item.manifest.kind, scope, yours: authoredBy(item, lib.callerId), approved_for_agents: approval !== null };
      }),
    );
    return json({ scripts: rows, ...(rows.length === 0 ? { message: "No scripts yet. Write one (bim_script_reference) and preview it with bim_run_script." } : {}) });
  }
  const item = scripts.find((s) => s.item.key === key && (version === undefined || s.item.version === version))?.item;
  if (!item) {
    return json({
      found: false,
      ...(key !== undefined ? { key } : {}),
      ...(version !== undefined ? { version } : {}),
      message: `No script ${key ?? "(key missing)"}${version ? ` ${version}` : ""}. List them first: bim_script_reference({ library: "list" }).`,
    });
  }
  if (inspect.grep !== undefined) {
    return json({ key: item.key, version: item.version, name: item.name, manifest: item.manifest, run_with: { key: item.key, version: item.version }, ...grepScriptSource(item.source, inspect.grep, inspect.context) });
  }
  if (inspect.lines !== undefined) {
    return json({ key: item.key, version: item.version, name: item.name, manifest: item.manifest, run_with: { key: item.key, version: item.version }, ...sliceScriptSource(item.source, inspect.lines) });
  }
  return json({ key: item.key, version: item.version, name: item.name, manifest: item.manifest, source: item.source, run_with: { key: item.key, version: item.version } });
}

type ApplyArgs = ModelArgs & { base_revision: number; output?: Record<string, unknown>; provenance?: { script_hash: string; kit_version: string; client: string }; output_hash: string; branch_start?: string | undefined; private_notes?: boolean | undefined; label: string; steps: number; changes: { creates: number; edits: number; deletes: number }; approval: "session_allowed" | "ask_every_time" };

/**
 * An outside client's change set (product decision, Nov 4, "one sealed script path",
 * item 4): it ran the open-source kit in its own sandbox. Nothing it says is
 * trusted: the output is parsed and checked by the kernel at the head, its
 * hash, label, step and change counts must match the call (what the card
 * showed), it always asks the person, and it lands as one undo step.
 */
async function applyOutsideOutput(helpers: ScriptToolHelpers, server: McpServer, extra: unknown, args: ApplyArgs, attempt: SaveAttempt, ask: (proposal: ApprovalProposal, fresh?: GateFreshness) => Promise<ToolResult | null>, landedPreviews?: LandedPreviewLedger): Promise<ToolResult> {
  if (!args.provenance) return json({ status: "refused", message: "An output from an outside client needs provenance (script_hash, kit_version, client).", next: NEXT_STEP.outsideProvenance, nothing_changed: true });
  if (args.approval !== "ask_every_time") return json({ status: "refused", message: "An outside client's output asks the person every time; call again with approval: ask_every_time.", next: NEXT_STEP.askEveryTime, nothing_changed: true });
  const scope = helpers.scope(extra, args.project_id);
  const outsideLandingKey = createHash("sha256").update(canonicalJson({
    kind: "outside",
    conversationId: scope.conversationId,
    projectId: args.project_id,
    modelId: args.model_id,
    branch: args.branch ?? null,
    level: args.level ?? null,
    zone: args.zone ?? null,
    scriptHash: args.provenance.script_hash,
    outputHash: args.output_hash,
    baseRevision: args.base_revision,
    branchStart: args.branch_start ?? null,
  })).digest("hex");
  const alreadyLanded = helpers.approvals.pinBaseRevision ? undefined : landedPreviews?.get(outsideLandingKey);
  const callerId = landedPreviews && !helpers.approvals.pinBaseRevision ? (await helpers.library(extra)).callerId : undefined;
  if (alreadyLanded && callerId !== undefined) return replayLanding(helpers, extra, args, callerId, alreadyLanded);
  const evaluateOutside = async (expectedModelId?: string) =>
    helpers.withModel(extra, args, async (session) => {
      const head = session.model();
      const branchStart = await sessionBranchStart(session);
      pinApplyAccess({ modelId: head.modelId, branch: session.branch?.()?.branchId ?? null, branchStart, script: false, privateNotes: false });
      if (expectedModelId !== undefined && head.modelId !== expectedModelId) {
        return { stale: "The approved target model changed.", currentRevision: head.revision, modelChanged: true } as const;
      }
      const unnamed = unnamedLineWords(args, head.modelId, session.branch?.() ?? null);
      if (unnamed) return { refuse: unnamed } as const;
      const output = withModelStatePacks(head, () => parseScriptOutput(args.output));
      if (output.kind !== "edits") return { refuse: "Only edits land here; part types are saved by running their script with bim_run_script and bim_save_part_type." } as const;
      if (output.showcase) return { refuse: "A showcase requires an authenticated script preview. Use bim_run_script." } as const;
      if (output.reviewActions) return { refuse: "An action review must go through its kept script preview, not outside output." } as const;
      if (outputHash(output) !== args.output_hash) return { refuse: "output_hash isn't this output's hash." } as const;
      const [batch] = output.batches;
      if (!batch || output.batches.length !== 1) return { refuse: "One result lands as one undo step of at most 500 steps; split the work." } as const;
      if (args.branch_start !== undefined && args.branch_start !== branchStart) return { stale: BRANCH_REBASED, currentRevision: head.revision } as const;
      if (head.revision < args.base_revision) return { stale: `The model is at Rev ${head.revision}; the output was made at Rev ${args.base_revision}.`, currentRevision: head.revision } as const;
      if (helpers.approvals.pinBaseRevision && head.revision !== args.base_revision) {
        return { stale: `The model is at Rev ${head.revision}; the output was made at Rev ${args.base_revision}. ${STALE_BASE_GUIDANCE}`, currentRevision: head.revision, strictPinned: true } as const;
      }
      const interveningChangedIds = await changesSince(session, args.base_revision, head.revision);
      const policy = session.upgradePolicy();
      const features = sliceFeatures(policy);
      // A raw undo output (#1335) is checked on the history of the session's branch, as its server will decide it.
      const undoStep = undoOfBatch(batch);
      const undo = undoStep ? await readUndoHistory(session, undoStep.revision, head.revision, session.branch?.()?.baseRevision) : undefined;
      // A raw discard output (#1335) is checked on Main at this branch's start, as its server will decide it.
      const discardStep = discardOfBatch(batch);
      const baseRead = discardStep ? (typeof session.branchBase === "function" ? await session.branchBase(discardStep.ids) : { ok: false as const, reason: DISCARD_ON_MAIN }) : null;
      if (baseRead && !baseRead.ok) return { refuse: baseRead.reason } as const;
      const branchBase = baseRead?.ok ? baseRead.base : undefined;
      const outputSlice = sliceModel(head, {}, [], features, {}, undo ? { undo } : {});
      const check = withModelStatePacks(head, () => checkScriptOutput(head, output, { features, ...(undo ? { slice: outputSlice } : {}), ...(branchBase ? { branchBase } : {}) }));
      const change = withModelStatePacks(head, () => editsChange(head, output, outputSlice, branchBase));
      if (!("refused" in change) && change.resolvedStoreys && !features.includes(PROTOCOL_FEATURES.scriptExactReview)) {
        return { refuse: STOREY_PIN_REQUIRED } as const;
      }
      if (head.revision > args.base_revision) {
        if (!check.ok || "refused" in change || differingFields(args, output.label, output.steps, change.summary).length > 0) {
          return { stale: `The model advanced from Rev ${args.base_revision} to Rev ${head.revision} and this output no longer applies cleanly with the same changes.`, currentRevision: head.revision } as const;
        }
        // External outputs have no preview binding for a resolved storey.
        if (change.resolvedStoreys) return { stale: "The output depends on the rise between storeys. Preview again on the current revision.", currentRevision: head.revision } as const;
        const conflicts = conflictingElementsSinceBase(head, args.base_revision, change.changedIds, interveningChangedIds);
        if (conflicts.length > 0) {
          return {
            stale: `The model advanced from Rev ${args.base_revision} to Rev ${head.revision} and elements touched by this output changed in between (${conflicts.slice(0, 8).join(", ")}${conflicts.length > 8 ? ", …" : ""}).`,
            conflicting_element_ids: conflicts,
            currentRevision: head.revision,
          } as const;
        }
      }
      return { head, output, batch, check, change, branch: session.branch?.()?.branchId ?? null, branchRef: session.branch?.() ?? null, branchStart } as const;
    });
  const verdict = await evaluateOutside();
  if ("refuse" in verdict) return json({ status: "refused", message: verdict.refuse, nothing_changed: true });
  if ("stale" in verdict) {
    return json({
      status: "stale_preview",
      ...("strictPinned" in verdict && verdict.strictPinned ? { code: "stale_base", expected_revision: args.base_revision, current_revision: verdict.currentRevision, next: STALE_BASE_GUIDANCE } : {}),
      message: verdict.stale,
      ...("conflicting_element_ids" in verdict && verdict.conflicting_element_ids ? conflictFields(verdict.conflicting_element_ids) : {}),
      nothing_changed: true,
    });
  }
  const { output, batch } = verdict;
  if (!verdict.check.ok) {
    const checks = checkLines(verdict.check);
    const refused = refusedBatch(verdict.check);
    const refusalText = checks.map((c) => ("message" in c && typeof c.message === "string" ? c.message : "")).join("\n");
    return json({ status: "refused", message: "The kernel refuses this output.", checks, ...(refused ? { kernel_code: refused.kernel_code, ...cappedElementIds(refused.element_ids), ...nextField(refused.next ?? kernelRefusalNext(refused.kernel_code, refused.element_ids)) } : {}), ...blockingDecisionFields(refusalText, verdict.head), nothing_changed: true });
  }
  if ("refused" in verdict.change) return json({ status: "refused", message: verdict.change.refused, kernel_code: verdict.change.kernel_code, ...cappedElementIds(verdict.change.element_ids), ...blockingDecisionFields(verdict.change.refused, verdict.head), ...nextField(verdict.change.next ?? kernelRefusalNext(verdict.change.kernel_code, verdict.change.element_ids)), nothing_changed: true });
  const pinStoreys = verdict.change.resolvedStoreys !== undefined;
  const s = verdict.change.summary;
  const differs = differingFields(args, output.label, output.steps, s);
  if (differs.length > 0) return json({ status: "refused", message: `What this call says it does isn't what the output does: ${differs.join("; ")}.`, nothing_changed: true });
  let activeHead = verdict.head;
  let activeBranch = verdict.branch;
  let activeBranchRef = verdict.branchRef;
  let activeBranchStart = verdict.branchStart;
  let activeRevision = verdict.head.revision;
  let effectiveRebasedFrom = activeRevision > args.base_revision ? args.base_revision : undefined;
  const previewHash = hashApprovalPreview({
    kind: "outside-output", provenance: args.provenance, level: args.level ?? null, zone: args.zone ?? null,
    // Outside clients may omit branch_start. Bind approval to the start read from the server.
    ...(verdict.branchStart ? { branchStart: verdict.branchStart } : {}),
  });
  const exports = output.exports ?? [];
  const analyses = output.analyses ?? [];
  const exportIssue = exports.length ? (helpers.exportDestinationIssue?.(exportSourceArgs(args, verdict.head.modelId)) ?? await exportScopeIssue(verdict.change.after, exports, exportProjectIdFor(helpers, args, verdict.change.after))) : undefined;
  if (exportIssue) return json({ status: "refused", message: exportIssue, nothing_changed: true });
  const plan = helpers.reviewScriptPlan?.(verdict.head, verdict.change.after, verdict.change.changedIds);
  const declined = await ask({ ...editsProposal(exports.length ? { ...args, model_id: verdict.head.modelId } : onLine(args, verdict.head.modelId), output.label, verdict.change, { baseRevision: activeRevision, previewHash, outputHash: args.output_hash }, exports, plan, undefined, undefined, analyses), tier: "ask_every_time" }, freshness(verdict.head, args));
  if (declined) return declined;
  const editArgs = { ...args, base_revision: args.base_revision };
  const outsideAccess = () => ({ modelId: activeHead.modelId, branch: activeBranch, branchStart: activeBranchStart, script: false, privateNotes: false });
  const attemptOutsideEdit = async (headForAttempt: typeof activeHead, revForAttempt: number, verifyForAttempt: ReturnType<typeof verificationAfterSave> | undefined) => {
    let mismatchObserved: { readonly currentRevision: number; readonly modelChanged: boolean } | null = null;
    // The server ran no script here, so it read no notes for this call.
    const key = keyForSave(args, { privateNotes: outsideAccess().privateNotes, files: exports.length + analyses.length > 0 });
    if (!key.ok) return { savedResult: key.answer, mismatchObserved: null };
    attempt.line = key.save_key ? { modelId: headForAttempt.modelId, branchStart: activeBranchStart ?? null } : undefined;
    const savedResult = await helpers.edit(
      SCRIPT_APPLY_TOOL,
      extra,
      { ...editArgs, ...(activeBranchStart ? { branch_start: activeBranchStart } : {}), save_key: key.save_key },
      editArgs,
      (model) => {
        if (model.revision === revForAttempt && model.modelId === headForAttempt.modelId) {
          return { ok: true, command: pinStoreys ? { ...batch, expectedHeadRevision: revForAttempt } : batch };
        }
        mismatchObserved = {
          currentRevision: model.revision,
          modelChanged: model.modelId !== headForAttempt.modelId,
        };
        return {
          ok: false,
          code: "stale_base",
          message: `The target model or revision changed after Rev ${revForAttempt} (now Rev ${model.revision}). ${STALE_BASE_GUIDANCE}`,
        };
      },
      composeAfterSave(
        verifyForAttempt,
        exportsAfterSave(helpers, extra, args, headForAttempt, activeBranchStart, exports, () => drawingEngine(helpers)),
        analysesAfterSave(helpers, server, extra, args, headForAttempt, activeBranchStart, analyses),
      ),
    );
    return {
      savedResult,
      mismatchObserved: mismatchObserved as { readonly currentRevision: number; readonly modelChanged: boolean } | null,
    };
  };
  let { savedResult: saved, mismatchObserved } = await attemptOutsideEdit(activeHead, activeRevision, verificationAfterSave(helpers, extra, args, outsideAccess(), { base: verdict.head, after: verdict.change.after, changedIds: verdict.change.changedIds, alternate: verdict.change.alternate }));
  if (mismatchObserved) {
    if (helpers.approvals.pinBaseRevision || mismatchObserved.modelChanged || mismatchObserved.currentRevision <= activeRevision) {
      return staleBaseToolResult(activeRevision, mismatchObserved.currentRevision, mismatchObserved.modelChanged);
    }
    const retryVerdict = await evaluateOutside(activeHead.modelId);
    if ("refuse" in retryVerdict || "stale" in retryVerdict || !retryVerdict.check.ok || "refused" in retryVerdict.change) {
      const currentRev = "stale" in retryVerdict ? (retryVerdict.currentRevision ?? mismatchObserved.currentRevision) : mismatchObserved.currentRevision;
      return staleBaseToolResult(activeRevision, currentRev, "modelChanged" in retryVerdict, {
        retry_attempted: true,
        ...("stale" in retryVerdict && "conflicting_element_ids" in retryVerdict && retryVerdict.conflicting_element_ids ? conflictFields(retryVerdict.conflicting_element_ids) : {}),
      });
    }
    if (exports.length) {
      const issue = await exportScopeIssue(retryVerdict.change.after, exports, exportProjectIdFor(helpers, args, retryVerdict.change.after));
      if (issue) return json({ status: "refused", message: issue, nothing_changed: true });
    }
    activeHead = retryVerdict.head;
    activeBranch = retryVerdict.branch;
    activeBranchRef = retryVerdict.branchRef;
    activeBranchStart = retryVerdict.branchStart;
    activeRevision = retryVerdict.head.revision;
    effectiveRebasedFrom = args.base_revision;
    const secondAttempt = await attemptOutsideEdit(activeHead, activeRevision, verificationAfterSave(helpers, extra, args, outsideAccess(), { base: retryVerdict.head, after: retryVerdict.change.after, changedIds: retryVerdict.change.changedIds, alternate: retryVerdict.change.alternate }));
    if (secondAttempt.mismatchObserved) {
      return staleBaseToolResult(activeRevision, secondAttempt.mismatchObserved.currentRevision, secondAttempt.mismatchObserved.modelChanged, {
        retry_attempted: true,
      });
    }
    saved = secondAttempt.savedResult;
  }
  const finalResult = withLandedOn(withRebasedField(saved, effectiveRebasedFrom), { head: activeHead, branchRef: activeBranchRef });
  if (callerId !== undefined && exports.length === 0) landedPreviews?.record(outsideLandingKey, finalResult, {
    ...outsideAccess(), callerId,
  });
  return finalResult;
}

/**
 * The model id an apply should name: the branch the preview actually ran on
 * when the host routed a base model id to the caller's current branch
 * (branches.checkout, or a branch argument), else the id
 * the call gave. Never another model, and never for a pinned selection
 * (its context already names the branch).
 */
export function landedModelIdOf<T extends string | undefined>(given: T, pin: unknown, ranOn: string | undefined): T | string {
  if (!given || pin || !ranOn || ranOn === given) return given;
  const ran = parseBranchModelId(ranOn);
  if (!ran) return given;
  const base = parseBranchModelId(given)?.baseModelId ?? given;
  return ran.baseModelId === base ? ranOn : given;
}

/** How a line reads to a person: Main, or the branch by name and id. */
function lineWords(modelId: string, ref?: { readonly branchId: string; readonly name: string } | null): string {
  const parsed = parseBranchModelId(modelId);
  if (!parsed) return "Main";
  return ref && ref.branchId === parsed.branchId ? `branch "${ref.name}" (${ref.branchId})` : `branch ${parsed.branchId}`;
}

/**
 * Why an apply that names no line (a base model_id and no branch) can't land: the host routed it to the
 * connection's current branch, which another agent on the same connection may have checked out after the
 * preview. apply_with always names the line its preview ran on, so this only stops a hand-built call.
 */
function unnamedLineWords(args: { readonly model_id: string; readonly branch?: string }, ranOn: string, ref: BranchRef | null): string | null {
  const ran = parseBranchModelId(ranOn);
  if (args.branch !== undefined || parseBranchModelId(args.model_id) || !ran || ran.baseModelId !== args.model_id) return null;
  const here = lineWords(ranOn, ref);
  return `This apply names no branch, so it would land on this connection's current branch, ${here}, which may have been checked out (by you or another agent on this connection) after the preview. Nothing changed. ` +
    `Use bim_run_script's apply_with.args unchanged: they name the line the preview ran on (branch: "main" for Main). To land on ${here}, preview there with branch: "${ran.branchId}".`;
}

/**
 * Why this apply can't land where it would run: it names no line and would follow the connection's current
 * branch, or its output was previewed on another line (a preview on branch X never lands on branch Y).
 * Null when it lands on the line its preview ran on, or there is no noted preview to compare with.
 */
function applyLineProblem(args: { readonly project_id: string; readonly model_id: string; readonly branch?: string }, pin: unknown, run: RunOnModel, kept: KeptScript | null, outputHash: string): string | null {
  if (pin || !run.branchesAvailable) return null;
  const unnamed = unnamedLineWords(args, run.head.modelId, run.branchRef ?? null);
  if (unnamed) return unnamed;
  const lines = kept ? previewLinesOf(kept, args.project_id, outputHash) : null;
  if (!lines || lines.includes(run.head.modelId)) return null;
  return `This output was previewed on another branch, but this apply would land on ${lineWords(run.head.modelId, run.branchRef)}. Nothing changed. ` +
    "A preview lands only on the line it ran on: use its apply_with.args unchanged, or preview again on the branch you want.";
}

type LandingLine = { readonly head: { readonly modelId: string }; readonly branchRef?: BranchRef | null };

/** A saved answer with the line it landed on: `{ model_id, branch: "main" | { id, name } }`. Other answers unchanged. */
function withLandedOn(result: ToolResult, ran: LandingLine | undefined): ToolResult {
  const first = result.content[0];
  if (!ran || result.isError || !first || first.type !== "text" || !first.text.trimStart().startsWith("{")) return result;
  const body = answerFields(first.text);
  if (body?.status !== "saved" || "landed_on" in body) return result;
  // A discussion has its own pull_id and version. Posting there edits neither model.
  if (body.kind === "branch_action" && body.action === "pull_comment") return result;
  const modelId = ran.head.modelId;
  const branchId = parseBranchModelId(modelId)?.branchId;
  const ref = ran.branchRef && ran.branchRef.branchId === branchId ? ran.branchRef : null;
  const landed_on = { model_id: modelId, branch: branchId ? { id: branchId, ...(ref ? { name: ref.name } : {}) } : "main" };
  return { ...result, content: [{ ...first, text: stringifyToolJson({ ...body, landed_on }) }, ...result.content.slice(1)] };
}

/** The call's arguments as an approval names them: on the line the preview ran on (see landedModelIdOf). */
function onLine<T extends { readonly model_id: string; readonly branch?: string }>(args: T, ranOn: string): T {
  const modelId = landedModelIdOf(args.model_id, undefined, ranOn);
  if (modelId === args.model_id) return args;
  const next = { ...args, model_id: modelId };
  delete (next as { branch?: string }).branch;
  return next;
}

/**
 * Said when branches.checkout moved this connection onto a branch (branches.create
 * never does): every later read or preview on the same connection without
 * `branch` goes there, including another agent's that shares it. Previews pin
 * the line they ran on into apply_with, and an apply that would land on another
 * line (or names none and would follow this switch) is refused.
 */
function switchedThreadNote(modelId: string, branchId: string, name: string): string {
  const base = parseBranchModelId(modelId)?.baseModelId ?? modelId;
  return `This connection now works on "${name}": later reads and previews without branch (from any agent sharing this connection) run there. To work elsewhere, pass branch ("main", a branch name or id) or model_id "${base}~${branchId}" explicitly. An apply lands only on the line its preview ran on: use apply_with.args unchanged; an apply that names no branch is refused rather than following this switch.`;
}

/** What a waiting approval compares with later changes: the ids it changes and the ids its script named to read (null past MAX_TOUCHED_IDS). */
function touchedIdsOf(changedIds: readonly string[], reads: ScriptReads | undefined, selection: readonly string[]): readonly string[] | null {
  const explicit = reads?.ids === "selection" ? selection : (reads?.ids ?? []);
  const all = [...new Set([...changedIds, ...explicit])];
  return all.length <= MAX_TOUCHED_IDS && all.every((id) => id.length > 0 && id.length <= 200) ? all : null;
}

/** How to run work too big for one undo step: in parts, each its own preview and apply. */
const SPLIT_WORDS = `Run it in parts: give the script start and count parameters (values: { start: 0, count: ${MAX_EDIT_BATCH_STEPS} }), make only items start to start + count - 1, and preview and apply each part.`;

/** A request for human review notifies other people and still asks. */
function commentSource(action: Extract<ScriptBranchAction, { action: "pull_comment" }>, run: RunOnModel): string | undefined {
  if (action.purpose === "request_review" || run.slice.reads.pullRequests !== action.id) return undefined;
  const pull = run.slice.pullRequests?.find(p => p.id === action.id);
  return pull?.canComment && pull.version === action.version && (pull.status === "draft" || pull.status === "open")
    ? pull.branchId : undefined;
}

/** Only a server plan for the exact source copy and Main can use the extended rule.
 * A nested destination (even one named Main) and targeting another copy always fall back. */
function plannedMainAction(action: ScriptBranchAction, ranOn: string | undefined,
  proposal?: BranchProposalPlan | null, merge?: BranchMergePlan | null): BranchRuleGrant["mainAction"] {
  if (!ranOn || (action.action !== "propose_merge" && action.action !== "approve_merge")) return undefined;
  if (action.action === "propose_merge" && (action.confirm || (action.target !== undefined && action.target.trim().toLowerCase() !== "main"))) return undefined;
  const plan = action.action === "approve_merge" ? merge : proposal;
  if (!plan || plan.targetId !== undefined || plan.targetName !== "Main" || plan.branchId !== parseBranchModelId(ranOn)?.branchId) return undefined;
  return action.action;
}

/** Ordinary branch work under either unattended rule. */
function eligibleBranchAction(action: ScriptBranchAction, run: RunOnModel): boolean {
  if (action.action === "pull_comment") {
    const source = commentSource(action, run);
    return !!source && source === parseBranchModelId(run.head.modelId)?.branchId;
  }
  return (action.action === "merge_into" && !action.closeSource) || action.action === "rebase" || action.action === "rebase_from_main";
}

const RULE_CHANGED = "The branch or its approval rule could not be verified again. Preview the work again. Nothing changed.";

/** Whether a result is ordinary branch work the branch rule may cover: model edits only, nothing outside the model, no sign-offs or locks. */
function branchRuleEligible(change: ScriptChangeReport, extras: { readonly exports: number; readonly analyses: number; readonly receipt: boolean }): boolean {
  return !change.summary.crossSystem && !change.summary.touchesSignoffs && extras.exports === 0 && extras.analyses === 0 && !extras.receipt;
}

/**
 * The branch rule for a result that lands on `ranOn` (#1402): set when
 * `ranOn` is a branch and Main's owner has explicitly allowed unattended work.
 * Read from Main's head at the time it's asked (one session on Main's
 * shared records), so the owner's change takes effect on the next apply.
 * Null: read, and it asks. Undefined: it couldn't be read, so nobody can say.
 */
async function branchRuleFor(...input: Parameters<typeof readBranchRule>): ReturnType<typeof readBranchRule> {
  return stage("read the branch's approval rule", () => readBranchRule(...input));
}

async function readBranchRule(helpers: ScriptToolHost, extra: unknown, projectId: string, ranOn: string | undefined,
  merge?: { readonly source: BranchRef; readonly target: BranchRef } | null,
  mainAction?: BranchRuleGrant["mainAction"]): Promise<BranchRuleGrant | null | undefined> {
  const on = ranOn ? parseBranchModelId(ranOn) : null;
  if (ranOn && !on) return null;
  if (!on || (merge && (merge.target.modelId !== ranOn || merge.source.baseModelId !== on.baseModelId))) return undefined;
  try {
    if (!(await helpers.authorize(extra, { action: "script.run", projectId })).ok) return undefined;
    const verified = await helpers.withModel(extra, { project_id: projectId, model_id: on.baseModelId, branch: "main", level: NO_AREA }, async (main) => {
      const approvals = branchApprovalsOf(main.model().settings);
      if (main.model().modelId !== on.baseModelId || main.branch() ||
          (approvals !== "none_including_merges" && (mainAction || approvals !== "none"))) return false;
      // An unsupported request or missing permission cannot prove the copy's
      // role. A merge also needs proof for the copy supplying the work.
      const answer = await main.lineageRequest({ type: "lineage_list" });
      if (answer.type !== "lineages") return undefined;
      const eligible = (id: string) => answer.lineages.some((line) =>
        line.id === id && Boolean(line.parent?.lineageId) && line.state === "open" && line.role === "proposal");
      if (!eligible(on.branchId) || (merge && !eligible(merge.source.branchId))) return false;
      return { projectId, baseModelId: on.baseModelId, branchId: on.branchId, approvals, ...(mainAction ? { mainAction } : {}) } satisfies BranchRuleGrant;
    });
    return verified === false ? null : verified;
  } catch (err) {
    // Unreadable rule: ask, as Main does.
    console.error("[bim-mcp] reading the branch approval rule failed; asking for approval", { modelId: on.baseModelId, err });
    return undefined;
  }
}

/** Fields a preview carries when its result would land under the branch rule. */
function branchRuleFields(rule: BranchRuleGrant | null | undefined): Record<string, unknown> {
  if (rule?.mainAction) return { lands_without_approval: true, approval_rule: "The owner enabled unattended proposals and merges into Main from eligible development branches. Apply rechecks permissions and the current rule." };
  return rule ? { lands_without_approval: true, approval_rule: "The owner enabled unattended work on eligible development branches with branches.setApprovals. bim_apply_output still re-runs and re-checks it." } : {};
}

/** Resolves an optional sibling target branch name/id to a branch id (or null for Main). */
function proposalTargetBranchId(
  rawTarget: string | undefined,
  plannedTargetId: string | undefined,
  knownBranches: readonly BranchRef[] | undefined,
): string | null | undefined {
  if (plannedTargetId !== undefined) return plannedTargetId;
  if (rawTarget === undefined) return undefined;
  if (rawTarget.trim().toLowerCase() === "main") return null;
  if (!knownBranches) return rawTarget.trim();
  const resolved = resolveBranchTarget(knownBranches, rawTarget);
  return resolved.ok ? resolved.branchId : rawTarget.trim();
}

/**
 * Independent branch review rule check (#4417): set when `ranOn` is a verified
 * open development branch (`role === "proposal"`, never private/shop/submittal)
 * whose name matches Main's `branchReviewRules.autoSubmitBranches`, and the
 * caller has verified access to both source and destination branches.
 */
async function branchReviewRuleFor(...input: Parameters<typeof readBranchReviewRule>): ReturnType<typeof readBranchReviewRule> {
  return stage("read the branch review submission rule", () => readBranchReviewRule(...input));
}

async function readBranchReviewRule(
  helpers: ScriptToolHost,
  extra: unknown,
  projectId: string,
  ranOn: string | undefined,
  requestedTargetId?: string | null,
): Promise<BranchReviewRuleGrant | null | undefined> {
  const on = ranOn ? parseBranchModelId(ranOn) : null;
  if (ranOn && !on) return null;
  if (!on) return undefined;
  try {
    if (!(await helpers.authorize(extra, { action: "script.run", projectId })).ok) return undefined;
    const outcome = await helpers.withModel(extra, { project_id: projectId, model_id: on.baseModelId, branch: "main", level: NO_AREA }, async (main) => {
      if (main.model().modelId !== on.baseModelId || main.branch()) return false as const;
      const rules = branchReviewRulesOf(main.model().settings);
      if (rules.autoSubmitBranches.length === 0) return false as const;
      const answer = await main.lineageRequest({ type: "lineage_list" });
      if (answer.type !== "lineages") return undefined;
      const byId = new Map(answer.lineages.map((l) => [l.id, l]));
      const source = byId.get(on.branchId);
      if (!source || !source.parent?.lineageId || source.state !== "open" || source.role !== "proposal") return false as const;
      if (!branchNameMatchesReviewRules(source.name, rules)) return false as const;
      let targetBranchId: string | null = null;
      if (requestedTargetId !== undefined) {
        if (requestedTargetId !== null) {
          const target = byId.get(requestedTargetId);
          if (!target || target.state !== "open" || target.role !== "proposal") return false as const;
          targetBranchId = target.id;
        }
      } else {
        // Walk merged ancestors to find the effective merge destination (Main or an open proposal parent).
        const seen = new Set<string>([source.id]);
        let parentId: string | undefined = source.parent.lineageId;
        while (parentId && parentId !== "main") {
          if (seen.has(parentId)) return false as const;
          seen.add(parentId);
          const parent = byId.get(parentId);
          if (!parent) return false as const;
          if (parent.state === "merged") {
            parentId = parent.parent?.lineageId;
            continue;
          }
          if (parent.state !== "open" || parent.role !== "proposal") return false as const;
          targetBranchId = parent.id;
          break;
        }
      }
      if (targetBranchId === null && main.canWrite() === false) return false as const;
      return {
        projectId,
        baseModelId: on.baseModelId,
        branchId: on.branchId,
        branchName: source.name,
        targetBranchId,
      } satisfies BranchReviewRuleGrant;
    });
    if (outcome === false) return null;
    if (!outcome) return undefined;
    if (outcome.targetBranchId !== null) {
      const targetModelId = branchModelId(on.baseModelId, outcome.targetBranchId);
      const targetWritable = await helpers.withModel(extra, { project_id: projectId, model_id: targetModelId, level: NO_AREA }, async (targetSession) => {
        const targetBranch = targetSession.branch();
        return Boolean(targetBranch && targetBranch.branchId === outcome.targetBranchId && branchAcceptsEdits(targetBranch.state) && targetSession.canWrite() !== false);
      });
      if (!targetWritable) return null;
    }
    return outcome;
  } catch (err) {
    console.error("[bim-mcp] reading the branch review submission rule failed; asking for confirmation", { modelId: on.baseModelId, err });
    return undefined;
  }
}

/** Fields a preview carries when its review submission would proceed under Main's independent branch review rule (#4417). */
function branchReviewRuleFields(rule: BranchReviewRuleGrant | null | undefined): Record<string, unknown> {
  return rule
    ? {
        lands_without_approval: true,
        submits_without_confirmation: true,
        approval_rule: "Main's independent branch review rule (branches.setReviewRules) allows submitting and updating reviews automatically for this branch. Approving or landing the merge still requires a separate decision.",
      }
    : {};
}

function hashApprovalPreview(fields: object): string {
  return `sha256:${createHash("sha256").update(canonicalJson(fields)).digest("hex")}`;
}

type PartOutput = Extract<ScriptOutput, { kind: "part_types" }>;

/** A library file contains only the proposed or re-read definitions. The
 * attached project supplies its destination and revision, never its elements. */
function compileLibraryExport(types: readonly { typeId: string; definition: PartTypeItem["definition"] }[], basis?: ModelState) {
  const source = partLibraryExportModel(basis);
  // This scratch scene has no older server peer.
  const result = withUpgradePolicy(() => true, () =>
    executeCommand(source, { type: "save_part_types", label: "Prepare library export", types: [...types] }, { actorId: "script-library-export" }),
  );
  if (!result.ok) return result;
  return { ok: true as const, model: { ...result.model, revision: source.revision } };
}

async function partExportScopeIssue(helpers: ScriptToolHost, target: { project_id: string; model_id?: string }, head: ModelState, output: PartOutput): Promise<string | null> {
  if (!output.exports?.length) return null;
  const destinationIssue = helpers.exportDestinationIssue?.(target);
  if (destinationIssue) return destinationIssue;
  const ids = new Set(output.types.map((row) => row.typeId));
  if (output.exports.some((r) => r.scope.kind !== "elements" || r.scope.ids.some((id) => !ids.has(id)))) {
    return "A library part export can only select the part-type IDs saved by this script. Choose those IDs, or use a saved-model export for a model scope.";
  }
  const compiled = compileLibraryExport(output.types, target.model_id ? head : undefined);
  if (!compiled.ok) return compiled.error.message;
  return exportScopeIssue(compiled.model, output.exports, exportProjectIdFor(helpers, target, compiled.model));
}

/** What the person is asked before a script result lands in the model. */
function editsProposal(
  args: ModelArgs,
  label: string,
  change: ScriptChangeReport,
  outputEvidence: NonNullable<ApprovalProposal["outputEvidence"]>,
  exports: readonly ScriptExportRequest[],
  planReview: ApprovalProposal["planReview"],
  pin?: AssistantSelectionContext,
  boundHash?: string,
  analyses: readonly ScriptAnalysisRequest[] = [],
): ApprovalProposal {
  const s = change.summary;
  const hasAnalysisWriteback = analyses.some((a) => a.writeback === true);
  const reasons = [
    ...(pin ? [`Selection attached at Rev ${pin.revision} on ${pin.branch_id ?? "Main"} (${pin.element_ids.length} selected). This is the preview, not a saved change.`] : []),
    ...(change.tier.tier === "ask_every_time" ? change.tier.reasons : []),
    ...(hasAnalysisWriteback ? [`Post-commit external analysis writeback (${analyses.filter((a) => a.writeback).map((a) => a.engine).join(", ")}) requires approval.`] : []),
  ];
  const postSteps: string[] = [];
  if (exports.length) postSteps.push(`export ${exports.length} file(s)`);
  if (analyses.length) postSteps.push(`run ${analyses.length} external analysis${analyses.length === 1 ? "" : "es"}${hasAnalysisWriteback ? " with writeback" : ""}`);
  return {
    tool: SCRIPT_APPLY_TOOL,
    projectId: args.project_id,
    modelId: args.model_id,
    ...(change.branchApprovalChange || change.coordinationPolicyChange ? { changesBranchApprovals: true as const } : {}),
    ...(change.branchReviewRulesChange ? { changesBranchReviewRules: true as const } : {}),
    summary: (change.branchApprovalChange === "none_including_merges"
      ? "Allow unattended development branch work, including permission for authorized agents to propose, approve and land merges into Main. Direct Main edits still require approval. "
      : change.branchApprovalChange === "none"
      ? "Allow unattended agent edits, deletes, merges and rebases on eligible development branches of this model, including comments and pictures on their own pull requests. Merges into Main still require approval. Review submission rules apply separately. "
      : change.branchApprovalChange === "each_step" ? "Require approval for every agent edit on this model’s branches. " : "") +
      (change.branchReviewRulesChange
        ? (change.branchReviewRulesChange.autoSubmitBranches.length > 0
          ? `Allow automatic review submissions and updates for open development branches matching ${change.branchReviewRulesChange.autoSubmitBranches.map((p) => `"${p}"`).join(", ")}. Unattended edits and approving or landing merges remain separate. `
          : "Require confirmation before submitting or updating any branch review. ")
        : "") +
      `land "${label}" (the agent's description) in model ${args.model_id} as one undo step: ${s.creates} new, ${s.edits} changed, ${s.deletes} deleted${postSteps.length ? `, then ${postSteps.join(" and ")}` : ""}`,
    tier: exports.length > 0 || hasAnalysisWriteback ? "ask_every_time" : change.tier.tier,
    outputEvidence,
    ...(planReview ? { planReview } : {}),
    ...(exports.length > 0 ? { exportDetails: describeScriptExports(exports) } : {}),
    ...(reasons.length > 0 ? { reasons } : {}),
    ...(pin && boundHash ? { previewBinding: boundHash } : {}),
    ...(change.consequences ? { consequences: change.consequences } : {}),
  };
}


/** The label the kit gives a result whose script never called ctx.label. */
function defaultLabel(steps: number): string {
  return `${steps} edit${steps === 1 ? "" : "s"} by script`;
}

const RERUN_PREVIEW = "Run bim_run_script again and show the person the new preview.";
const COORDINATION_UNREAD = "The branch coordination board could not be read, so watched assumptions were not checked. Nothing was saved.";
const SEND_UNCHANGED = "Send the preview's apply_with.args unchanged; there is no need to run the script again.";

/** Each field of the call that differs from what the result does, named with the preview's value. */
function differingFields(args: { label: string; steps: number; changes: { creates: number; edits: number; deletes: number } }, label: string, steps: number, s: { creates: number; edits: number; deletes: number }): string[] {
  const out: string[] = [];
  if (label !== args.label) out.push(`label differs from the preview's ${JSON.stringify(label)}`);
  if (steps !== args.steps) out.push(`steps differs from the preview's ${steps}`);
  for (const key of ["creates", "edits", "deletes"] as const) if (s[key] !== args.changes[key]) out.push(`changes.${key} differs from the preview's ${s[key]}`);
  return out;
}

/** Why a call can't save when it says something else about private notes than its run read. A call that doesn't say has nothing to check. */
function notesProblem(args: { readonly private_notes?: boolean | undefined }, readNotes: boolean) {
  if (args.private_notes === undefined || args.private_notes === readNotes) return null;
  return { status: "stale_preview" as const, message: `private_notes says the preview ${args.private_notes ? "read" : "didn't read"} this model's internal notes, and this run ${readNotes ? "read" : "didn't read"} them.`, next: RERUN_PREVIEW };
}

/**
 * The one place an edit gets the key its save is found by after a restart. The recovery knows only the call's arguments,
 * so the key is given only when they say what the run really read. `files`: an edit that also writes files or runs an
 * analysis has no key, because those aren't in the history.
 */
function keyForSave(args: { readonly private_notes?: boolean | undefined }, read: { readonly privateNotes: boolean; readonly files: boolean }) {
  const problem = notesProblem(args, read.privateNotes);
  return problem ? { ok: false as const, answer: json({ ...problem, nothing_changed: true }) } : { ok: true as const, save_key: read.files ? undefined : applySaveKey() };
}

/**
 * Why an approved call doesn't land, or null. When the model moved forward
 * cleanly (`HEAD > base_revision`) without `selection_context` or
 * `action_receipt_id` and the script's output hash, checks, and change counts
 * are identical at HEAD, the call rebases cleanly onto HEAD. If the intervening
 * revision changed what the script read or emitted, or if a strict revision pin
 * (`selection_context` / `action_receipt_id`) is active, it returns
 * `stale_preview`. A field of the call itself that differs from the preview
 * (label, steps, changes, approval) is refused and named: send apply_with.args
 * unchanged.
 */
function mismatch(args: { output_hash: string; label: string; steps: number; changes: { creates: number; edits: number; deletes: number }; approval: string; base_revision: number; selection_context?: AssistantSelectionContext | undefined; action_receipt_id?: string | undefined; linked_revisions?: readonly string[] | undefined; branch_start?: string | undefined; private_notes?: boolean | undefined }, got: Checked, run: RunOnModel, strictRevisionOverride = false, reads?: ScriptReads): { status: "stale_preview" | "refused"; code?: "stale_base" | "stale_linked_revisions" | "branch_rebased"; expected_revision?: number; current_revision?: number; current_linked_revisions?: readonly string[]; message: string; next: string; conflicting_element_ids?: readonly string[] } | null {
  const rerun = RERUN_PREVIEW;
  const strictRevision = strictRevisionOverride || args.selection_context !== undefined || args.action_receipt_id !== undefined;
  if (args.branch_start !== undefined && args.branch_start !== run.branchStart) {
    return { status: "stale_preview", code: "branch_rebased", current_revision: run.slice.revision, message: BRANCH_REBASED, next: rerun };
  }
  const notes = notesProblem(args, run.slice.includePrivateNotes === true);
  if (notes) return notes;
  if (run.slice.revision < args.base_revision || (strictRevision && run.slice.revision !== args.base_revision)) {
    return {
      status: "stale_preview",
      code: "stale_base",
      expected_revision: args.base_revision,
      current_revision: run.slice.revision,
      message: `The model is at Rev ${run.slice.revision}; the preview read Rev ${args.base_revision}.`,
      next: `${rerun} ${STALE_BASE_GUIDANCE}`,
    };
  }
  const advanced = run.slice.revision > args.base_revision;
  const linkedNow = run.linkedRevisions ?? [];
  if (args.linked_revisions !== undefined && canonicalJson(args.linked_revisions) !== canonicalJson(linkedNow)) {
    return {
      status: "stale_preview",
      code: "stale_linked_revisions",
      current_linked_revisions: linkedNow,
      message: linkedNow.length
        ? `The linked models changed since the preview: it read ${revisionWords(args.linked_revisions)}, and Main now registers ${revisionWords(linkedNow)}.`
        : `The preview read linked ${revisionWords(args.linked_revisions)}, which this copy can no longer read. Check the linked models and your access on Main.`,
      next: rerun,
    };
  }
  if (run.coordinationUnread && (savesValues(got.output) || (got.output.kind === "edits" && got.output.coordinationActions?.length))) {
    return { status: "stale_preview", message: COORDINATION_UNREAD, next: rerun };
  }
  // A merge verifies this hash together with both branch heads after the server returns its read-only plan.
  const needsMergePlan = got.output.kind === "branch_action" && (got.output.branchAction.action === "merge_into" || got.output.branchAction.action === "approve_merge" || got.output.branchAction.action === "reverse_merge");
  if (!needsMergePlan && scriptPreviewHash(editEvidence(got, run), args.selection_context, run.head.modelId, run.linkedRevisions) !== args.output_hash) {
    return {
      status: "stale_preview",
      message: branchDependencies(run.coordinationState, run.branch ?? MAIN_LINE_ID).length
        ? "The script output or a watched assumption changed. Check the dependencies and preview again."
        : advanced
        ? `The model advanced from Rev ${args.base_revision} to Rev ${run.slice.revision} and the script's output now differs from the preview.`
        : "The script's output now differs from the preview.",
      next: rerun,
    };
  }
  if (advanced && !got.check.ok) {
    return {
      status: "stale_preview",
      message: `The model advanced from Rev ${args.base_revision} to Rev ${run.slice.revision} and the script's output no longer passes checks at HEAD.`,
      next: rerun,
    };
  }
  if (got.output.kind === "branch_action") {
    if (got.output.label !== args.label) {
      return { status: "refused", message: `label differs from the preview's ${JSON.stringify(got.output.label)}; send apply_with.args unchanged.`, next: SEND_UNCHANGED };
    }
    if (args.approval === "session_allowed" && got.change.tier.tier !== "session_allowed") {
      return {
        status: "refused",
        message: `approval differs from the preview's "ask_every_time": this action needs the person's approval each time (${got.change.tier.tier === "ask_every_time" ? got.change.tier.reasons.join(" ") : ""}); call again with approval: ask_every_time.`,
        next: SEND_UNCHANGED,
      };
    }
    return null;
  }
  if (got.output.kind !== "edits") return null;
  if (advanced) {
    const explicitReads = reads?.ids === "selection" ? run.slice.selection : (reads?.ids ?? []);
    const conflicts = conflictingElementsSinceBase(
      run.head,
      args.base_revision,
      [...got.change.changedIds, ...explicitReads],
      run.interveningChangedIds,
    );
    if (conflicts.length > 0) {
      return {
        status: "stale_preview",
        message: `The model advanced from Rev ${args.base_revision} to Rev ${run.slice.revision} and elements touched by this preview changed in between (${conflicts.slice(0, 8).join(", ")}${conflicts.length > 8 ? ", …" : ""}).`,
        conflicting_element_ids: conflicts,
        next: rerun,
      };
    }
  }
  const differs = differingFields(args, got.output.label, got.output.steps, got.change.summary);
  if (differs.length > 0) {
    if (advanced && got.output.label === args.label && got.output.steps === args.steps) {
      return {
        status: "stale_preview",
        message: `The model advanced from Rev ${args.base_revision} to Rev ${run.slice.revision} and the resulting change counts now differ (${differs.join("; ")}).`,
        next: rerun,
      };
    }
    const orLabel = differs.some((d) => d.startsWith("label ")) ? ", or set the label in the script with ctx.label(...)" : "";
    return { status: "refused", message: `${differs.join("; ")}; send apply_with.args unchanged${orLabel}.`, next: SEND_UNCHANGED };
  }
  if (args.approval === "session_allowed" && !got.output.reviewActions && (got.output.exports?.length ?? 0) > 0) return { status: "refused", message: "Saving the requested files requires approval of this exact output every time.", next: SEND_UNCHANGED };
  if (args.approval === "session_allowed" && !got.output.reviewActions && (got.output.analyses?.some((a) => a.writeback === true) ?? false)) return { status: "refused", message: "Running external analysis writeback requires approval of this exact output every time.", next: SEND_UNCHANGED };
  if (args.approval === "session_allowed" && got.change.tier.tier !== "session_allowed") return { status: "refused", message: `approval differs from the preview's "ask_every_time": this result needs the person's approval each time (${got.change.tier.tier === "ask_every_time" ? got.change.tier.reasons.join(" ") : ""}); call again with approval: ask_every_time.`, next: SEND_UNCHANGED };
  return null;
}

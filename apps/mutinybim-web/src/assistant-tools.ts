/**
 * The tool server outside assistants reach over the internet: MCP
 * Streamable HTTP at /mcp (the core pack only, ten tools at most) and at
 * /packs/<family>/mcp (the core plus that family). Every other family is
 * on the server but off until the assistant turns it on in the session
 * (`bim_enable_pack`, which sends `notifications/tools/list_changed`).
 * The core, the families and the switch are `@permitzip/bim-mcp`'s; this
 * file only hosts them:
 *
 * - Identity: the person who signed the assistant in (assistant-auth.ts).
 *   Each session is one agent run acting for them.
 * - Authorization: the person's access to each model, checked before any
 *   model contact and again by the model server: someone else's model is
 *   out of reach, and a model shared view-only can be read but never
 *   changed.
 * - Approval: ask unless the connection has a matching permission (assistant-approvals.ts).
 * - Scripts: run in the sealed script box (script-sandbox.ts), one at a
 *   time per person; their output lands only through bim_apply_output,
 *   approved like any other change.
 * - Model server: this app's own, joined in-process through the same
 *   checks the editor's connections pass. The assistant's own name (as it
 *   registered) is on its changes and in the editor's list of who is here.
 * - Sessions and approvals are kept in the account database: after a
 *   restart an assistant carries on in the same session (with the families
 *   it turned on), and requests waiting for the person are still there.
 * - Scripts an assistant sent are kept there too (36 hours), so it sends a
 *   script once, fixes it by id and lands a preview by id, also after a
 *   restart.
 * - Linked models (linked-hosts.ts): a core tool call naming one is sent to
 *   the linked host's own tool server, which enforces its own permissions;
 *   a change asks the person here first, exactly as for their own models.
 *   Other families don't reach linked models.
 */
import { PlanCutFailure, scriptPlans, type HostedPlans } from "./ifc-plan-backgrounds";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ElicitResultSchema, isInitializeRequest, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { branchApprovalsOf, branchModelId, canonicalJson, baseModelOf, parseBranchModelId, type Command, type ReviewPicture, type ViewBackgrounds, type ViewElement } from "@permitzip/bim-kernel";
import { approvalIoFromRequest, proposalLines, branchReviewRuleApplies, branchRuleApplies, createActiveBranchStore, createApplyLedger, createBimToolServer, exportScriptRequests, familySlug, listSessionBranches, LOCAL_SCHEMAS, MERGE_REVIEWS_UNAVAILABLE_MESSAGE, PACK_CONTROL_TOOL, parseKeptScript, printPdfsApart, readKeptScript, renderViewsApart, sessionBranchActions, type ApprovalDecision, type BranchActions, type BranchProposalInfo, type ApprovalGate, type ApprovalIo, type CoreSchemas, type BimToolHost, type PinnedSheetAccess, type ResolveBimCaller, type ScriptAnalysisRunner, type ScriptPreviewStore, type ScriptRunnerHost, type ToolCallWrapper, type PresentationRenderer } from "@permitzip/bim-mcp";
import { localCaller, localModelAccess, MemoryScriptLibrary, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { localToolPacks } from "@permitzip/bim-mcp-packs";
import type { DrawingSetFilesFor } from "@permitzip/bim-mcp-packs/drawings/capabilities";
import { localDrawingSetToolsHost, localRenderToolsHost } from "@permitzip/bim-mcp-packs/drawings/local";
import type { StoredDrawingMeta } from "@permitzip/bim-mcp-packs/views/capabilities";
import { localViewToolsHost } from "@permitzip/bim-mcp-packs/views/local";
import type { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import { CONSEQUENCES_HEADING, consequenceLines, scriptPullRequestSchema, type MergeProposalChecks } from "@permitzip/bim-script";
import type { ModelStore } from "./models";
import type { AgentEditResult, AgentSocketFactory, WelcomeMessage } from "@permitzip/bim-sync";
import { agentActorId } from "@permitzip/bim-sync";
import { requestedPlanReview, type RequestedPlanReview } from "./approval-feedback";
import { buildScriptApprovalPlan } from "./approval-plan";
import { SessionProvenanceTracker, withApprovalProvenance, type ApprovalProvenance } from "./approval-provenance";
import { savedRevision } from "./approval-work";
import { APPROVAL_KEEP_MS, APPROVAL_WAIT_MS, type ApprovalBook, type LandingOutcome, type PendingApproval } from "./assistant-approvals";
import { withoutInternalNotesOnWire } from "./internal-note-wire";
import { keyedQueue } from "./keyed-queue";
import { permitsTool } from "./cli-grant";
import { bearerChallenge, exchangeToken, protectedResourceMetadata, authorizationServerMetadata, registerClient, toolPathOf, verifyAccessToken, type AssistantGrant, type AssistantAuthOptions } from "./assistant-auth";
import type { AssistantSessionRow, Db, ModelAccess, ModelRow, UserRow } from "./db";
import { isLinkedAlias, linkedRefusal, type LinkedHosts } from "./linked-hosts";
import { linkedScriptCheck } from "./linked-script-check";
import { startToolCall } from "./loop-delay";
import { OpenCalls } from "./open-calls";
import { callsIn, SessionWork } from "./session-work";
import { isBearerExport, laterIssues, modelExportKind } from "./model-files";
import type { SaveModelExportInput, SavedModelExport } from "./model-file-store";
import type { HostedScripts } from "./script-sandbox";
import { reconciliationScript, type ReconciliationHost } from "./reconciliation-script";
import { uploadFolderScript, uploadFolderHelp, type UploadFolderHost } from "./upload-folder-script";
import { coverUploadScript, coverHelp } from "./cover-upload-script";
import { privateEstimateHelp, privateEstimateScript } from "./private-estimate-script";
import { pdfUploads, pdfHelp, type PdfHost } from "./pdf-upload-script";
import { placementScript, placementHelp, type PlacementHost } from "./ifc-placement-script";
import { ifcLinks, ifcLinkHelp, type IfcLinkHost } from "./ifc-link-script";
import { ModelAccessRefusal, type modelAccessActions } from "./model-access-actions";
import { z } from "zod";
import type { PermissionProposals } from "./permission-proposals";
import { permissionReference, requiredPermissions, type StandingPermission } from "./assistant-permissions";
import { modelAccessHelp, modelAccessPreviews, modelAccessScript } from "./model-access-script";
import { ReleaseRefusal, type showcaseActions } from "./showcase-actions";
import { assistantTokenDigest, digest, digestSha512 } from "./secrets";
import { MergeRefusal, stale } from "./hosted-pull-access";

/** What a model connection can do to the side that opened it. */
export interface ModelEndpoint {
  send(data: string): void;
  /** Only from a side in this process: takes a whole model as records it can't change, not as text. */
  welcome?(welcome: WelcomeMessage): void;
  close(code: number, reason: string): void;
  /** Bytes sent that the network hasn't taken yet. */
  waitingBytes?(): number;
}

/** One connection's half of the model server: messages in, leave on close. */
export interface ModelAttachment {
  receive(raw: string): Promise<void>;
  leave(): Promise<void>;
}

/** Joins the app's model server as a person (app.ts: the same checks a browser's connection passes). */
export type AttachModel = (person: UserRow, actorId: string, modelFromUrl: string | null, endpoint: ModelEndpoint, savedSnapshotReceipts?: true) => ModelAttachment;

export interface AssistantToolsOptions {
  readonly auth: AssistantAuthOptions;
  readonly db: Db;
  readonly dataDir: string;
  readonly approvals: ApprovalBook;
  readonly landNotePublication?: (item: PendingApproval, person: UserRow) => Promise<LandingOutcome | null>;
  readonly attach: AttachModel;
  readonly mergesFor?: ModelStore["mergesFor"];
  /** Retain work that may outlive the HTTP response until app shutdown drains it. */
  readonly track?: (work: Promise<unknown>) => void;
  /** Does the verified person hold edit rights on this exact copy? Null when they cannot read it. */
  readonly canEditCopy?: (personId: string, modelId: string, base: ModelAccess) => Promise<{ readonly canWrite: boolean; readonly role: string; readonly name: string; readonly openProposalLine?: boolean; readonly openProposalWithMergedAncestor?: boolean } | null>;
  readonly keepCopyExportBasis?: (modelId: string, revision: number) => Promise<boolean>;
  readonly modelHead?: (modelId: string) => Promise<import("@permitzip/bim-kernel").ModelState | null>;
  /** Can this copy use the shared file destination? */
  readonly canPublishFilesFrom?: (modelId: string) => Promise<boolean>;
  /** Where scripts run (the sealed box on the hosted server). */
  readonly scripts: HostedScripts;
  readonly modelAccess?: ReturnType<typeof modelAccessActions>;
  readonly standingPermission?: StandingPermission;
  readonly permissionProposals?: Pick<PermissionProposals, "preview">;
  readonly stageCover?: ReturnType<typeof showcaseActions>["stageCover"];
  readonly showcase?: ReturnType<typeof showcaseActions>["run"];
  readonly ifcPlans?: HostedPlans;
  readonly ifcRegistrationEmpty?: (modelId: string) => Promise<boolean>;
  /** The revision of every linked file registered on a model. */
  readonly ifcRevisions?: (modelId: string) => Promise<readonly string[]>;
  readonly ifcPlacement?: PlacementHost;
  readonly ifcLink?: IfcLinkHost;
  readonly pdfUpload?: PdfHost;
  readonly uploadFolders?: UploadFolderHost;
  readonly reconciliation?: ReconciliationHost;
  readonly ifcSurfaces?: ReturnType<typeof import("@permitzip/bim-mcp/linked-ifc").hostedSurfaces>;
  /** How long a tool call waits for an answer on the approvals page before leaving it there (default 50 s). */
  readonly approvalWaitMs?: number;
  /** How long bim_apply_output works before it answers pending (default from bim-mcp, under an assistant's 60 s). */
  readonly applyAnswerMs?: number;
  /** On a restart, how long calls about to end may still answer for themselves (default 2 s). */
  readonly restartGraceMs?: number;
  /** Models on linked hosts (absent: none). */
  readonly linked?: LinkedHosts;
  /** Where a person's printed and issued sets go (absent: plain files under their folder, listed nowhere). */
  readonly describeFiles?: import("./model-file-store").ModelFileStore["describe"];
  readonly setFiles?: (personId: string) => DrawingSetFilesFor;
  /** Stores 3D/BIM script exports in the model's Files list and returns their authenticated download links. */
  readonly saveExport?: (input: SaveModelExportInput) => Promise<SavedModelExport>;
  /** Advertise the bearer header only when the file routes accept it. */
  readonly bearerExportDownloads?: boolean;
  /** Who makes presentation renders (the render machine's client); absent: a render job on this machine. */
  readonly renderer?: PresentationRenderer;
  /** Optional host-side executor for `ctx.analyze` / `thermal.runEnergyPlus` script requests. */
  readonly runAnalyses?: ScriptAnalysisRunner;
  /** People and other figures scripts may place by name. */
  readonly figures?: OfferedFigures;
  /** Client IP lookup (uses Fly-Client-IP behind a trusted proxy). */
  readonly clientIp?: (req: IncomingMessage) => string;
}

/** Core tools sent to a linked host as they are (they read, check or preview; nothing lands). */
const LINKED_FORWARDED = new Set(["bim_check_output", "bim_run_script", "bim_model_summary", "bim_query_elements", "bim_inspect_network", "bim_validation_issues"]);
/** Core tools that land a change: the person approves here first, then the host checks it again. */
const LINKED_GATED = new Set(["bim_apply_output", "bim_save_part_type"]);

/** What lands when the person approves a linked change after its tool call returned. */
interface ForwardLanding {
  readonly grantId: string;
  readonly forward: { readonly alias: string; readonly tool: string; readonly args: Record<string, unknown> };
}

function isForwardLanding(value: unknown): value is ForwardLanding {
  if (typeof value !== "object" || value === null || !("forward" in value)) return false;
  const f = (value as { forward: unknown }).forward;
  if (typeof f !== "object" || f === null) return false;
  const v = f as Record<string, unknown>;
  return typeof v.alias === "string" && typeof v.tool === "string" && typeof v.args === "object" && v.args !== null;
}

function linkedChangeSummary(tool: string, args: Record<string, unknown>): string {
  if (tool === "bim_save_part_type") return "Save the script's part types to the firm library";
  const label = typeof args.label === "string" ? args.label.slice(0, 120) : "the script's result";
  const steps = typeof args.steps === "number" ? ` (${args.steps} step${args.steps === 1 ? "" : "s"})` : "";
  return `Apply “${label}”${steps}`;
}

/** Name the destination wherever the person can decide, including the list and the assistant's box. */
function linkedEditContext(label: string, host: string, modelId: string, args: Record<string, unknown>) {
  const branch = parseBranchModelId(modelId);
  const copy = branch ? `working copy ${branch.branchId}` : "Main";
  const revision = typeof args.base_revision === "number" ? ` · preview revision ${args.base_revision}` : "";
  const modelName = `${label} · ${host} · ${copy}${revision}`;
  let scope = "The assistant did not provide change counts.";
  const counts = args.changes;
  if (counts && typeof counts === "object" && "creates" in counts && "edits" in counts && "deletes" in counts &&
      typeof counts.creates === "number" && typeof counts.edits === "number" && typeof counts.deletes === "number") {
    const proposed = [
      counts.creates && `${counts.creates} addition${counts.creates === 1 ? "" : "s"}`,
      counts.edits && `${counts.edits} edit${counts.edits === 1 ? "" : "s"}`,
      counts.deletes && `${counts.deletes} deletion${counts.deletes === 1 ? "" : "s"}`,
    ].filter(Boolean);
    scope = proposed.length ? `Assistant proposal · ${proposed.join(" · ")}` : "The assistant reports no changes.";
  }
  return { modelName, scope, instruction: `Approve to apply this change to ${copy}. Decline to leave it unchanged.` };
}

function linkedChangeDetails(args: Record<string, unknown>): string[] {
  const shown = Object.fromEntries(Object.entries(args).filter(([k]) => k !== "script" && k !== "output"));
  const text = canonicalJson(shown);
  return [text.length > 1500 ? `${text.slice(0, 1500)}…` : text];
}

const BODY_LIMIT = 4 * 1024 * 1024;
/** Shown beside an eligible export's `download_url`: the file route takes this server's own bearer token. */
const DOWNLOAD_AUTH = "Send this tool server's Authorization: Bearer header only to its own origin.";
/**
 * Sessions kept open in memory per person; the longest unused close and come back from the database when used. One with
 * a call running stays open, so a person can have more than this, up to `BUSY_SESSIONS_PER_PERSON`.
 */
const SESSIONS_PER_PERSON = 10;
const BUSY_SESSIONS_PER_PERSON = 30;
const SESSIONS_FULL = `${BUSY_SESSIONS_PER_PERSON} sessions have calls running. Wait for one to finish.`;
const SESSION_IDLE_MS = 60 * 60_000;
/** Sessions kept in the database per person, and for how long unused. */
const SESSIONS_KEPT_PER_PERSON = 30;
const SESSION_KEEP_MS = 30 * 24 * 60 * 60_000;
const SESSION_TOUCH_MS = 60_000;
/** Scripts kept per person so an assistant sends each one once (the oldest go first). */
const KEPT_SCRIPTS_PER_PERSON = 200;
const MEMORY_SYNC_URL = "memory://mutinybim-web/sync";
/** This app has no projects; tool families that ask for a project id take this one. */
/** An approval box answered "no" sooner than this was never shown to the person. */
const INSTANT_DECLINE_MS = 1_500;
const BOX_UNANSWERED = "[mutinybim-web] the assistant's approval box closed without an answer; the approvals page asks";
export const HOSTED_PROJECT_ID = "00000000-0000-4000-8000-000000000001";
/** Given as a read's model_id, it answers with the signed-in person's models instead of reading one. */
export const LIST_MODELS_WORD = "list";
const HOSTED_SCHEMAS: CoreSchemas = {
  reads: { ...LOCAL_SCHEMAS.reads, model_id: LOCAL_SCHEMAS.reads.model_id.describe(`Model id. Pass "${LIST_MODELS_WORD}" to see this person's models.`) },
  scripts: LOCAL_SCHEMAS.scripts,
};


/** Where a library save lands, as the approval names it. */
const LIBRARY_NAME = "your script library";

function hostedExportDestinationIssue(modelId: string | undefined): string | undefined {
  if (!modelId) return "Give a saved model to receive these hosted files.";
  if (modelId.includes("~") && !parseBranchModelId(modelId)) return "Give the exact copy to receive these hosted files.";
  return undefined;
}
const COPY_LINKS_UNVERIFIED = "Linked models are read on Main or on an open proposal you can edit, with every copy up to Main an open proposal. View-only open proposals require an explicit reads.linkedRevisions pin from Main for report-only clash/point reads. Linked clashes on this copy are unverified.";
const NOT_YOURS = "That model isn't in your account or shared with you. It may have been deleted, or its owner stopped sharing it.";
const viewOnlyWords = (name: string) => `You can only view “${name}”: its owner shared it with you as view-only, so nothing was changed. Ask the owner for edit access.`;

/** Checks the editor's store saved with a proposal, in the shape scripts read on `branch.proposal.checks`. */
function isMergeChecks(checks: unknown): checks is MergeProposalChecks {
  return typeof checks === "object" && checks !== null && "version" in checks && "checks" in checks && "words" in checks;
}

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version, www-authenticate",
  "access-control-max-age": "600",
};

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...CORS, ...headers });
  res.end(JSON.stringify(body));
}

interface McpCall {
  body: unknown;
  /** The tool server has the message, whatever it was, so it may have run: nobody may say that it didn't. */
  handedOver: boolean;
}

/** The id a `tools/call` waits for an answer under, or null for any other message. */
function toolCallId(body: unknown): string | number | null {
  if (typeof body !== "object" || body === null || !("method" in body) || body.method !== "tools/call" || !("id" in body)) return null;
  return typeof body.id === "string" || typeof body.id === "number" ? body.id : null;
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

function tooBusy(res: ServerResponse): void {
  rpcError(res, 429, -32000, SESSIONS_FULL, { "retry-after": "5" });
}

async function readRaw(req: IncomingMessage, limit: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > limit) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** What a tool call's request carries that approvals use (progress, the assistant's own requests). */
interface RequestExtra {
  readonly _meta?: { readonly progressToken?: string | number };
  readonly sendNotification?: (notification: { method: string; params: Record<string, unknown> }) => Promise<void>;
  readonly sendRequest?: (request: { method: string; params: Record<string, unknown> }, schema: typeof ElicitResultSchema) => Promise<unknown>;
}

function asExtra(value: unknown): RequestExtra {
  return typeof value === "object" && value !== null ? (value as RequestExtra) : {};
}

/** "create_level" named "Level 2" → "Create level “Level 2”": what the person reads first. */
function commandSummary(command: Command): string {
  const words = command.type.replace(/_/g, " ");
  const named = "name" in command && typeof command.name === "string" && command.name ? ` “${command.name.slice(0, 80)}”` : "";
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${named}`;
}

/** The command as the person reads it on the approvals page: its kind, and its fields, trimmed. */
function commandDetails(command: Command): string[] {
  const text = canonicalJson(command);
  return [text.length > 1500 ? `${text.slice(0, 1500)}…` : text];
}

/** Requests the person approved on the approvals page while the tool call now running waited; settled when that call ends. */
const approvedInCall = new AsyncLocalStorage<Set<string>>();

/** Aborts when the connection the tool calls now running answer on closes. */
const connectionClosed = new AsyncLocalStorage<AbortSignal>();

/** Calls that answered pending, by their request: how to settle what they approved once the apply ends. */
const settleWhenEnded = new WeakMap<object, (result: unknown) => Promise<void>>();
/** An apply that ended before its call's pending answer was handed back. */
const endedFirst = new WeakMap<object, unknown>();

async function settleApply(extra: unknown, result: unknown): Promise<void> {
  if (typeof extra !== "object" || extra === null) return;
  const settleIt = settleWhenEnded.get(extra);
  settleWhenEnded.delete(extra);
  if (settleIt) await settleIt(result);
  else endedFirst.set(extra, result);
}

function isPendingAnswer(result: unknown): boolean {
  if (typeof result !== "object" || result === null) return false;
  const first = (result as { readonly content?: readonly { type: string; text?: string }[] }).content?.[0];
  if (first?.type !== "text" || !first.text?.trimStart().startsWith("{")) return false;
  try {
    // Losing access hides the link, but the original request still needs to
    // settle against the actual outcome, not the refusal to show its status.
    const parsed: unknown = JSON.parse(first.text);
    if (typeof parsed !== "object" || parsed === null) return false;
    const body: { readonly status?: unknown; readonly apply_pending?: unknown } = parsed;
    return body.status === "pending" || (body.status === "refused" && body.apply_pending === true);
  } catch {
    return false;
  }
}

const DISCONNECTED = "This assistant was disconnected while awaiting approval.";
const NOT_APPLIED_STATUSES = new Set(["refused", "conflict", "not_approved", "stale_preview", "has_issues", "stopped", "not_saved_yet"]);

/** Why a tool call's answer says nothing landed, or null when it landed. */
function notApplied(result: unknown, linked = false): { readonly reason: string; readonly unconfirmed?: true } | null {
  if (typeof result !== "object" || result === null) return null;
  const answer = result as { readonly content?: readonly { type: string; text?: string }[]; readonly isError?: boolean };
  const text = (answer.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : "")).join(" ");
  let said: Record<string, unknown> | null = null;
  if (text.trimStart().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) said = parsed as Record<string, unknown>;
    } catch (err) {
      console.error("[mutinybim-web] a tool's answer looked like JSON but didn't parse; reading it as words", { err });
    }
  }
  const status = said?.status;
  const message = said?.message;
  const refused = answer.isError === true || said?.nothing_changed === true || (typeof status === "string" && NOT_APPLIED_STATUSES.has(status));
  // These two linked write tools return a status. A dropped reply or an
  // unfamiliar response cannot establish success, nor that a retry is safe.
  if (linked) {
    if (said?.code === "host_unavailable" || isPendingAnswer(result) || status === "partly_saved") {
      return { reason: "The host did not confirm the full change.", unconfirmed: true };
    }
    if (!refused && status !== "failed") {
      return status === "saved" || status === "ok" ? null : { reason: "No confirmation from the host.", unconfirmed: true };
    }
  } else if (!refused) return null;
  const why = typeof message === "string" ? message : text;
  return { reason: why.slice(0, 400) || "the model didn't take it", ...(status === "not_saved_yet" ? { unconfirmed: true } : {}) };
}

function editOutcome(result: AgentEditResult): LandingOutcome {
  return { applied: result.status === "saved", words: editWords(result), ...(result.status === "not_saved_yet" ? { unconfirmed: true } : {}) };
}

function editWords(result: AgentEditResult): string {
  if (result.status === "saved") return `Approved and applied (model revision ${result.revision}).`;
  if (result.status === "conflict") return `Approved, but someone changed the same part of the model first (${result.message}). Nothing changed; ask your assistant again.`;
  if (result.status === "not_saved_yet") return `Approved, but the model server hasn't confirmed it yet (${result.message}).`;
  return `Approved, but the model refused it: ${result.message}`;
}

interface Session {
  readonly transport: WebStandardStreamableHTTPServerTransport;
  readonly server: McpServer;
  readonly userId: string;
  readonly grantId: string;
  /** The stored record (null until the assistant's initialize is answered). */
  row: AssistantSessionRow | null;
  lastSeen: number;
  touched: number;
}

/** What lands when the person approves an edit after its tool call returned. */
interface Landing {
  readonly grantId: string;
  readonly command: Command;
  readonly idempotencyKey: string;
  readonly baseRevision?: number;
}

function isLanding(value: unknown): value is Landing {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.command === "object" && v.command !== null && typeof (v.command as Record<string, unknown>).type === "string" && typeof v.idempotencyKey === "string" && (v.baseRevision === undefined || typeof v.baseRevision === "number");
}

/** The node request as a web one (the transport speaks web requests). */
function webRequest(req: IncomingMessage, raw: string | undefined, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
  return new Request(url, { method: req.method ?? "GET", headers, signal, ...(raw !== undefined ? { body: raw } : {}) });
}

/** Writes the transport's web response (a JSON body or an event stream) to the node response. `finish` ends it, answering whatever it still owes. */
function sendWeb(res: ServerResponse, response: Response, abort: AbortController, finish: () => void): void {
  // A restart answered it while the tool server was still taking it.
  if (res.writableEnded || res.destroyed) {
    abort.abort();
    return void response.body?.cancel().catch(() => undefined);
  }
  // Set one by one, so whoever ends the response can read what kind it is (`OpenCalls.finish`).
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.writeHead(response.status);
  if (!response.body) return void res.end();
  const stream = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
  res.on("close", () => {
    abort.abort();
    stream.destroy();
  });
  stream.on("error", (err) => {
    if (!abort.signal.aborted) console.error("[mutinybim-web] an assistant's response stream failed", { err });
    finish();
  });
  stream.on("end", finish);
  stream.pipe(res, { end: false });
}

/** The family a tools/call turns on (bim_enable_pack with a family), if any, in one message or a batch. */
function familiesTurnedOn(body: unknown): string[] {
  const messages = Array.isArray(body) ? body : [body];
  const out: string[] = [];
  for (const m of messages) {
    if (typeof m !== "object" || m === null) continue;
    const msg = m as { method?: unknown; params?: { name?: unknown; arguments?: { family?: unknown } } };
    if (msg.method !== "tools/call" || msg.params?.name !== PACK_CONTROL_TOOL || typeof msg.params.arguments?.family !== "string") continue;
    const slug = familySlug(msg.params.arguments.family);
    if (slug) out.push(slug);
  }
  return out;
}

export interface AssistantTools {
  /** Answers the request if it is for the tool server or its sign-in addresses; false otherwise. */
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
  /** Ends a person's assistant sessions for one grant (they signed it out). */
  endGrant(grantId: string): void;
  /** Ends every assistant session for a person (password changed or reset). */
  endUser(userId: string): void;
  /** The server is stopping: refuses new requests, and answers in words every one still waiting. Bounded. */
  answerWaiting(): Promise<void>;
  close(): Promise<void>;
}

/** On a restart, how long calls about to end may still answer, and how long the words for the rest get to leave. Both well inside the host's stop limit. */
const RESTART_GRACE_MS = 2_000;
const RESTART_FLUSH_MS = 1_000;

export function createAssistantTools(options: AssistantToolsOptions): AssistantTools {
  const pdf = options.pdfUpload ? pdfUploads(options.pdfUpload) : undefined;
  const accessPreviews = modelAccessPreviews();
  const ifcLink = options.ifcLink ? ifcLinks(options.ifcLink, {
    ...(options.applyAnswerMs !== undefined ? { answerMs: options.applyAnswerMs } : {}),
    track: (p) => { options.track?.(p); },
    onSettled: settleApply,
  }) : undefined;
  const { auth, db, approvals } = options;
  const origin = auth.origin;
  const allowedHost = new URL(origin).host;
  const sessions = new Map<string, Session>();
  const work = new SessionWork();
  const openCalls = new OpenCalls();
  // A reconnect creates a fresh MCP server and run id, even when the grant
  // is unchanged. Keep only pending work and its bounded receipts here.
  const pendingApplies = createApplyLedger({
    ...(options.applyAnswerMs !== undefined ? { answerMs: options.applyAnswerMs } : {}),
    ended: settleApply,
  });
  const pendingRenders = createApplyLedger({
    tool: "bim_run_script",
    ...(options.applyAnswerMs !== undefined ? { answerMs: options.applyAnswerMs } : {}),
  });
  const pendingProposals = createApplyLedger({
    tool: "bim_run_script",
    ...(options.applyAnswerMs !== undefined ? { answerMs: options.applyAnswerMs } : {}),
  });
  const prepareSession = keyedQueue();
  /** One forwarded script run (or landing) at a time per person, like their runs here. */
  const inTurn = keyedQueue();
  const registrations = new Map<string, { count: number; until: number }>();
  let closing = false;

  function track<T>(work: Promise<T>): Promise<T> {
    options.track?.(work);
    return work;
  }

  async function accessToCopy(personId: string, modelId: string, proposalOnly = false): Promise<{ readonly model: ModelRow; readonly access: ModelAccess } | null> {
    const found = await db.accessTo(personId, baseModelOf(modelId));
    if (!found || !parseBranchModelId(modelId) || !options.canEditCopy) return proposalOnly ? null : found;
    const copy = await options.canEditCopy(personId, modelId, found.access);
    if (copy === null || (proposalOnly && copy.role !== "proposal" && copy.role !== "private_option")) return null;
    return { model: { ...found.model, name: `${found.model.name} · ${copy.name}` }, access: copy.canWrite ? "edit" : "view" };
  }

  const sweep = setInterval(() => {
    if (closing) return;
    void track((async () => {
      const cutoff = Date.now() - SESSION_IDLE_MS;
      for (const [id, s] of sessions) {
        if ((s.lastSeen < cutoff && !work.busy(s.server)) || !(await db.assistantGrantExists(s.grantId))) await closeSession(id);
      }
      await db.deleteAssistantSessionsBefore(Date.now() - SESSION_KEEP_MS);
    })().catch((err: unknown) => console.error("[mutinybim-web] assistant session sweep failed", { err })));
  }, 60_000);
  sweep.unref();

  async function closeSession(id: string): Promise<void> {
    const s = sessions.get(id);
    sessions.delete(id);
    if (!s) return;
    try {
      await s.transport.close();
      await s.server.close();
    } catch (err) {
      console.error("[mutinybim-web] closing an assistant session failed", { id, err });
    }
  }

  /** The app's own model server, joined in-process as one agent run for one person. */
  function personModelServer(person: UserRow, actorId: string, ownModelIds: readonly string[]): LocalModelServer {
    const socketFactory: AgentSocketFactory = (url, handlers) => {
      const modelId = new URL(url).searchParams.get("model");
      const onWelcome = handlers.onWelcome?.bind(handlers);
      let closed = false;
      let queue: Promise<void> = Promise.resolve();
      function leave(reason: string): void {
        if (closed) return;
        closed = true;
        queue = track(queue.then(() => attachment.leave()).catch((err: unknown) => console.error("[mutinybim-web] leaving a model failed", { err })));
        handlers.onClose(reason);
      }
      const attachment = options.attach(person, actorId, modelId, {
        // Delivered on a later turn, as a socket would: the session never receives inside its own send.
        send: (data) => void setTimeout(() => !closed && handlers.onMessage(data), 0),
        ...(onWelcome ? { welcome: (message: WelcomeMessage) => void setTimeout(() => !closed && onWelcome(message), 0) } : {}),
        close: (_code, reason) => leave(reason),
      });
      setTimeout(() => !closed && handlers.onOpen(), 0);
      return {
        send: (data) => {
          if (closed) return;
          queue = track(queue.then(() => attachment.receive(data)).catch((err: unknown) => console.error("[mutinybim-web] an assistant's model message failed", { err })));
        },
        close: () => leave("closed"),
      };
    };
    return {
      url: MEMORY_SYNC_URL,
      socketFactory,
      models: () => ownModelIds,
      async seed() {
        throw new Error("Make models from My models in the app.");
      },
      async head() {
        return null;
      },
      async close() {},
    };
  }

  async function modelsLine(person: UserRow, page = 1): Promise<string> {
    const [ownRows, sharedRows] = await Promise.all([db.modelsOf(person.id), db.sharedWith(person.id)]);
    const size = 40;
    const start = (page - 1) * size;
    const total = ownRows.length + sharedRows.length;
    if (start >= total) return page === 1 ? `${person.display_name} has no models yet; they make one under My models at ${origin}/models.` : "";
    // Owned models come first. A page can end partway through the shared list.
    const own = ownRows.slice(start, start + size).map((m) => `${m.name} (model_id ${m.id}, yours${m.is_template ? ", a template for new models" : ""})`);
    const sharedStart = Math.max(0, start - ownRows.length);
    const shared = sharedRows.slice(sharedStart, sharedStart + size - own.length).map((m) => {
      const via = m.team_names.length > 0 ? `, via ${m.team_names.join(", ")}` : "";
      return `${m.name} (model_id ${m.id}, ${m.role === "view" ? "view only" : "you can edit"}, shared by ${m.owner_name}${via})`;
    });
    const more = start + size < total ? ` For more owned or shared models, call bim_model_summary with model_id "list:${page + 1}".` : "";
    return `${person.display_name}'s models: ${[...own, ...shared].join("; ")}.${more}`;
  }

  /**
   * Asks the person: the approval box for text-only requests when available,
   * otherwise the approvals page (shown by the assistant as a link when it
   * can open links), waiting a little under a minute.
   */
  async function askPerson(server: McpServer, extraValue: unknown, person: UserRow, clientName: string, spec: { readonly modelId: string; readonly modelName: string; readonly summary: string; readonly details: readonly string[]; readonly elicitationDetails?: readonly string[]; readonly kind: PendingApproval["kind"]; readonly key: string | null; readonly landing?: Landing | ForwardLanding | { format: "cover-preview/v1"; file: string } | { format: "pull-picture/v1"; image: ReviewPicture }; readonly plan?: RequestedPlanReview; readonly provenance?: ApprovalProvenance; readonly includeDetailsInPrompt?: boolean; readonly browserOnly?: boolean; readonly waiting?: ApprovalIo["waiting"]; readonly answeredPending?: ApprovalIo["answeredPending"] }): Promise<{ readonly answer: "approved"; readonly item?: PendingApproval } | { readonly answer: "declined" } | { readonly answer: "waiting"; readonly item: PendingApproval; readonly outdated?: true; readonly saved?: true }> {
    const extra = asExtra(extraValue);
    const elicitation = server.server.getClientCapabilities()?.elicitation;
    const canForm = Boolean(elicitation) && (Boolean(elicitation?.form) || !elicitation?.url);
    const askInBox = canForm && !spec.plan && !spec.browserOnly;
    const boxQuestion = () => [`MutinyBIM: ${clientName} wants to make this change in “${spec.modelName}”: ${spec.summary}.`, ...(spec.includeDetailsInPrompt ? spec.details : (spec.elicitationDetails ?? [])), "Approve?"].join("\n");
    // A call that can answer pending (bim_apply_output) gets the approvals link at once and asks in the box beside it.
    if (askInBox && !spec.waiting) {
      try {
        const askedAt = Date.now();
        const said = await approvalIoFromRequest(extraValue).confirm(boxQuestion());
        if (said === "approved") return { answer: "approved" };
        // A "no" faster than anyone can read came from the assistant, not the person (some never show the box): ask on the approvals page.
        if (said === "declined" && Date.now() - askedAt >= INSTANT_DECLINE_MS) return { answer: "declined" };
        if (said === "declined") console.warn("[mutinybim-web] the assistant's approval box said no at once; asking on the approvals page", { userId: person.id, clientName });
        // Closed, dismissed or timed out: nobody answered, so the approvals page asks.
        if (said === "unanswered" || said === "timed_out") console.log(BOX_UNANSWERED, { userId: person.id, clientName });
      } catch (err) {
        console.error("[mutinybim-web] the assistant's approval box failed; asking on the approvals page", { userId: person.id, err });
      }
    }
    const pending = spec.key ? await approvals.waitingRetry(person.id, spec.key) : null;
    const recipient = pending ? requestedPlanReview(pending.landing)?.recipientGrant : undefined;
    if (pending && recipient && recipient !== spec.plan?.recipientGrant) return { answer: "waiting", item: pending };
    const item = pending ?? (await approvals.create({ userId: person.id, clientName, modelId: spec.modelId, modelName: spec.modelName, summary: spec.summary, details: spec.details, kind: spec.kind, key: spec.key, landing: withApprovalProvenance(spec.plan ?? spec.landing, spec.provenance) }));
    const link = `${origin}/approvals/${item.id}`;
    spec.waiting?.({ url: link, message: `Waiting for ${person.display_name} to approve it at ${link}` });
    if (askInBox && spec.waiting) {
      // The person may answer in the box or on the page: the box's answer is recorded on the page, so one answer decides.
      // A box that closed without an answer decides nothing: the page still asks.
      const askedAt = Date.now();
      work.start(server, item);
      void approvalIoFromRequest(extraValue).confirm(boxQuestion()).then(async (said) => {
        if (said === "approved") await approvals.answer(person.id, item.id, true);
        else if (said === "declined" && Date.now() - askedAt >= INSTANT_DECLINE_MS) await approvals.answer(person.id, item.id, false);
        else if (said === "unanswered" || said === "timed_out") console.log(BOX_UNANSWERED, { userId: person.id, clientName });
      }).catch((err: unknown) => console.error("[mutinybim-web] the assistant's approval box failed; the approvals page still asks", { userId: person.id, err }))
        .finally(() => work.end(server, item));
    } else if (elicitation?.url && extra.sendRequest) {
      extra
        .sendRequest({ method: "elicitation/create", params: { mode: "url", elicitationId: item.id, url: link, message: `Approve or decline ${clientName}'s change to “${spec.modelName}” in MutinyBIM.` } }, ElicitResultSchema)
        .catch((err: unknown) => console.error("[mutinybim-web] asking the assistant to open the approval link failed", { err }));
    }
    const progressToken = extra._meta?.progressToken;
    const waitMs = options.approvalWaitMs ?? APPROVAL_WAIT_MS;
    const tick = (waitedMs: number) => {
      if (progressToken === undefined || !extra.sendNotification) return;
      extra
        .sendNotification({ method: "notifications/progress", params: { progressToken, progress: Math.round(waitedMs / 1000), total: Math.round(waitMs / 1000), message: `Waiting for ${person.display_name} to approve at ${link}` } })
        .catch((err: unknown) => console.error("[mutinybim-web] sending approval progress failed", { err }));
    };
    let answer = await approvals.wait(item, waitMs, tick);
    // The tool already answered pending with the link: keep waiting while the page keeps the request, so an approval lands it.
    if (answer === "timeout" && spec.answeredPending?.()) answer = await approvals.wait(item, Math.max(0, item.createdAt + APPROVAL_KEEP_MS - Date.now()), () => {});
    if (elicitation?.url && extra.sendNotification && answer !== "timeout") {
      extra.sendNotification({ method: "notifications/elicitation/complete", params: { elicitationId: item.id } }).catch((err: unknown) => console.error("[mutinybim-web] closing the approval link failed", { err }));
    }
    if (answer === "timeout") return { answer: "waiting", item };
    if (answer === "outdated") return { answer: "waiting", item, outdated: true };
    // The row holds the words, with the revision.
    if (answer === "saved") return { answer: "waiting", item: await approvals.get(person.id, item.id) ?? item, saved: true };
    if (answer === "declined") return { answer: "declined" };
    const inCall = approvedInCall.getStore();
    if (inCall) inCall.add(item.id);
    else {
      console.warn("[mutinybim-web] a change was approved outside a tool call, so its end can't be followed", { userId: person.id });
      await approvals.settle(person.id, item.id, false, "Approved. The save could not be confirmed. Check the model before asking again.");
    }
    return { answer: "approved", item };
  }

  /** This edit has its own receipt. Do not overwrite it with the outer tool's
   * generic result if the database is still retrying the first write. */
  async function settleEdit(userId: string, id: string, ended: LandingOutcome): Promise<void> {
    approvedInCall.getStore()?.delete(id);
    await approvals.settle(userId, id, ended.applied, ended.words, ended.unconfirmed);
  }

  /** Scripts the assistant sent, kept in the account database: an id still works after a restart and in the person's other sessions. */
  function keptScriptsOf(person: UserRow): ScriptPreviewStore {
    return {
      async put(script) {
        await db.saveKeptScript({ id: script.id, userId: person.id, body: script, expiresAt: script.expiresAt, keep: KEPT_SCRIPTS_PER_PERSON });
      },
      async get(id) {
        return parseKeptScript(await db.keptScript(id, person.id));
      },
    };
  }

  /**
   * A call for a linked model that names a script this app kept (an id from a
   * check made here) is sent with the script's text: the linked host keeps
   * its own scripts under its own ids. An id this app doesn't have is the
   * linked host's, and goes as it is.
   */
  async function withScriptText(person: UserRow, given: Record<string, unknown>): Promise<Record<string, unknown>> {
    const script = given.script;
    if (typeof script !== "object" || script === null || !("id" in script) || typeof script.id !== "string" || "replace" in script) return given;
    const kept = await readKeptScript(keptScriptsOf(person), person.id, script.id, Date.now());
    if (!kept) return given;
    return { ...given, script: { source: kept.source, reads: "reads" in script && script.reads !== undefined ? script.reads : kept.reads } };
  }

  function makeHost(person: UserRow, grant: AssistantGrant, runId: string, ownModelIds: readonly string[], server: () => McpServer, sessionProvenance?: SessionProvenanceTracker): BimToolHost & { readonly caller: ResolveBimCaller; readonly runId: string; readonly person: string } {
    const actorId = agentActorId(person.id, runId);
    const modelServer = personModelServer(person, actorId, ownModelIds);
    const activeBranches = createActiveBranchStore();
    const access = { server: modelServer, person: person.id, runId, agentName: grant.clientName, activeBranches };
    const models = localModelAccess(access);
    const baseCaller = localCaller(access);
    const library = new MemoryScriptLibrary(person.id);
    const { cli } = grant;
    const accessTo = (modelId: string) => accessToCopy(person.id, modelId, cli?.kind === "branch");
    async function proposalLinkAdmission(modelId: string, baseModelId: string): Promise<"edit" | "read_only" | null> {
      const main = await db.accessTo(person.id, baseModelId);
      const copy = main && await options.canEditCopy?.(person.id, modelId, main.access);
      if (copy?.openProposalLine !== true || !await db.assistantGrantExists(grant.grantId)) return null;
      return copy.canWrite ? "edit" : "read_only";
    }
    async function canReadProposalLinks(modelId: string, baseModelId: string) {
      return (await proposalLinkAdmission(modelId, baseModelId)) === "edit";
    }
    /** Where a model's linked plans are cut from, and the check that its sheets still show what was read. */
    interface PlanSource { readonly read: HostedPlans; readonly verify?: () => Promise<boolean> }
    /**
     * Linked files are registered on Main. An open proposal cuts them from there, under the rule its
     * linked geometry follows. The first look pins the registration. Later looks must match it.
     */
    function proposalPlans(modelId: string, main: string, read: HostedPlans): PlanSource {
      const { ifcRegistrationEmpty: empty, ifcRevisions } = options;
      const admitted = () => canReadProposalLinks(modelId, main);
      const copyReadable = async () => !!await accessTo(modelId) && await db.assistantGrantExists(grant.grantId);
      /** Null: this person may not read them from this copy. */
      const registered = async (): Promise<readonly string[] | null> => {
        if (!empty || !ifcRevisions || !await copyReadable()) return null;
        // When Main has no linked IFC models at all, a private copy is not reading or withholding
        // any Main link, so it may still export its own drawings; verify() rechecks empty(main) before save.
        if (await empty(main)) return await copyReadable() ? [] : null;
        if (!await admitted()) return null;
        const revisions = await ifcRevisions(main);
        // A row that could not be read still counts as a link. Never print its sheet as if it had none.
        if (!revisions.length) throw new Error("Linked files unreadable.");
        return await admitted() ? revisions : null;
      };
      let first: ReturnType<typeof registered> | undefined;
      return {
        async read(copy, cut, allowed) {
          const revisions = await (first ??= registered());
          if (copy !== modelId || !revisions) throw new PlanCutFailure("copy");
          if (!revisions.length) return { backgrounds: [], skipped: [] };
          return read(main, cut, async () => await allowed() && await admitted(), revisions);
        },
        async verify() {
          try {
            const revisions = await (first ??= registered());
            return revisions !== null && canonicalJson(revisions) === canonicalJson(await registered());
          } catch { return false; }
        },
      };
    }
    // The script runner knows which copy was read. Only this host can open its parent's IFC.
    function planSource(modelId: string, pinned?: PinnedSheetAccess): PlanSource | undefined {
      const read = options.ifcPlans;
      const branch = parseBranchModelId(modelId);
      if (!pinned) return !read || cli ? undefined : branch ? proposalPlans(modelId, branch.baseModelId, read) : { read };
      if (!read || cli || !branch || modelId !== pinned.modelId) throw new Error("Pinned plan unavailable.");
      const fromMain: HostedPlans = async (copy, cut, allowed) => {
        if (copy !== modelId || !await pinned.verify()) throw new Error("Pinned plan unavailable.");
        return read(branch.baseModelId, cut, allowed, pinned.revisions);
      };
      return { read: fromMain, verify: pinned.verify };
    }
    async function includePrivateNotes(_extra: unknown, _projectId: string, modelId: string): Promise<boolean> {
      if (cli) return false;
      // A model's team/personal view or edit grant is not an internal-note grant.
      // Apply the same owner boundary as the browser's saved model and history,
      // and the live admission for this exact Main or working copy.
      const base = await db.accessTo(person.id, baseModelOf(modelId));
      if (base?.access !== "owner") return false;
      if (parseBranchModelId(modelId) && !(await options.canEditCopy?.(person.id, modelId, base.access))) return false;
      return db.assistantGrantExists(grant.grantId);
    }
    const refused = (message: string, modelId: string) => ({ content: [{ type: "text" as const, text: JSON.stringify({ status: "refused", code: "forbidden", message, element_ids: [], model_id: modelId }) }], isError: true });

    const caller: ResolveBimCaller = async (extra, projectId, write) => {
      const who = await baseCaller(extra, projectId, write);
      return {
        ...who,
        agentName: grant.clientName,
        async open(modelId, interest) {
          const found = await accessTo(modelId);
          if (!found) throw new Error(NOT_YOURS);
          if (write && found.access === "view") throw new Error(viewOnlyWords(found.model.name));
          const session = await who.open(modelId, interest);
          const send = session.edit.bind(session);
          // Every change, whichever tool sends it, asks the person first.
          session.edit = async (command, opts): Promise<AgentEditResult> => {
            const now = await accessTo(modelId);
            // The tools wrap a refusal as "Not saved: <message>. Nothing changed.", so the message carries neither.
            const no = (code: string, message: string): AgentEditResult => ({ status: "refused", code, message: message.replace(/,? so nothing was changed/, "").replace(/\.$/, ""), elementIds: [], latestRevision: session.revision() });
            if (!now) return no("forbidden", NOT_YOURS);
            if (now.access === "view") return no("forbidden", viewOnlyWords(now.model.name));
            const landing: Landing = { grantId: grant.grantId, command, idempotencyKey: opts.idempotencyKey, ...(opts.baseRevision !== undefined ? { baseRevision: opts.baseRevision } : {}) };
            const asked = await askPerson(server(), extra, person, grant.clientName, { modelId, modelName: now.model.name, summary: commandSummary(command), details: commandDetails(command), kind: "edit", key: null, landing });
            if (asked.answer === "approved") {
              const current = await accessTo(modelId);
              if (!current) return no("forbidden", NOT_YOURS);
              if (current.access === "view") return no("forbidden", viewOnlyWords(current.model.name));
              if (!await db.assistantGrantExists(grant.grantId)) return no("forbidden", DISCONNECTED);
              const result = await send(command, opts);
              if (asked.item) await settleEdit(person.id, asked.item.id, editOutcome(result));
              return result;
            }
            if (asked.answer === "declined") return no("not_approved", `${person.display_name} declined it`);
            return no("awaiting_approval", `waiting for ${person.display_name} to approve it at ${origin}/approvals/${asked.item.id}. Tell them to open that link: it lands the moment they press Approve (within 30 minutes), so don't send it again`);
          };
          return session;
        },
      };
    };

    // Only the hosted owner can release a saved Main. Leave linked models,
    // CLI grants and branch approval rules outside this publication boundary.
    const release = options.showcase;
    const showcase: BimToolHost["showcase"] = !release || cli ? undefined : async (extra, modelId, revision, request, apply, io) => {
      // The release authority checks the company permission and its public listing.
      // A delegate can only use the public link as the release id, never a private render.
      const publicCover = request.action === "cover" && request.id === request.link &&
        request.consent === true && (request.source === "auto" || request.source === "upload");
      const denied = new ReleaseRefusal(403, "Only the model owner can manage showcases on Main.");
      try {
        if (parseBranchModelId(modelId) || isLinkedAlias(modelId)) throw denied;
        const initial = await accessTo(modelId);
        if (!initial) throw denied;
        // Authority comes from the signed-in person's Connect page only.
        // Never infer it from an assistant name, a script flag or a branch rule.
        const delegated = initial.access !== "owner";
        if (delegated && request.action !== "status" && !publicCover) throw denied;
        const checkAccess = async () => {
          const current = await accessTo(modelId);
          if (!current || (current.access !== "owner") !== delegated) throw denied;
          if (!await db.assistantGrantExists(grant.grantId)) throw new ReleaseRefusal(403, DISCONNECTED);
        };
        await checkAccess();
        const preview = await release(person, modelId, revision, request, false, checkAccess, grant.grantId);
        if (delegated && (preview.delegated !== true || (publicCover &&
            (preview.action !== "cover" || preview.id !== request.id || preview.link !== request.link)))) throw denied;
        const required = requiredPermissions(request, preview);
        const standing = () => options.standingPermission?.(person.id, grant.grantId, required);
        const version = standing();
        const checkPermission = () => {
          if (version && standing() !== version) throw new ReleaseRefusal(409, "Assistant permissions changed. Preview again.");
        };
        const recheck = async () => {
          await checkAccess();
          checkPermission();
        };
        if (!apply || request.action === "status") return version ? { ...preview, standingApproval: true } : preview;
        // A matching save or publication already exists. Reading it again
        // after a lost response needs no second approval and cannot mutate.
        if ((request.action === "save" && preview.id) || (request.action === "publish" && preview.link)) return preview;
        const summary = request.action === "meetingLink" ? "Create a 90-day meeting booking link"
          : request.action === "revokeMeetingLink" ? "Close this meeting link and its appointment lobbies"
          : request.action === "cover" ? (request.link ? "Change a public showcase cover" : "Change a private snapshot cover")
          : request.action === "publish"
            ? (preview.fileName ? "Make this walk, cover and included drawings public" : "Make this saved walkthrough public, including its cover")
          : request.action === "withdraw" ? "Disable the public walk, drawings, embed and listings"
          : "Save a private showcase snapshot";
        const reasons = [
          `Main revision ${preview.revision} · ${JSON.stringify(preview.title)}`,
          `Company: ${JSON.stringify(preview.company || "None")} · Drawing set: ${JSON.stringify(preview.fileName || "None")}`,
          ...(preview.description ? ["Description: " + JSON.stringify(preview.description)] : []),
          ...(preview.slug ? ["Project slug: " + JSON.stringify(preview.slug)] : []),
        ];
        if (request.action === "meetingLink") reasons.unshift(
          "Anyone with the URL can see the project name and book a time on your calendar. Your assistant receives the URL.",
          request.preview ? "Share the full current guest view and future changes with everyone who has this link." : "No public 3D model.",
          ...(request.presentation?.model === "wireframe" ? ["Wireframe changes appearance only. The underlying guest data is shared."] : []),
          ...(request.presentation?.album ? ["Share staged project images from album " + request.presentation.album + ". Verify image rights and labels before approving."] : []),
          "Duration in minutes: " + (request.duration ?? "inherited"),
        );
        if (request.action === "revokeMeetingLink") reasons.unshift("Link: " + request.id);
        if (request.action === "save") reasons.unshift(
          "This snapshot stays private. Publishing it requires separate approval.",
        );
        if (request.action === "publish") reasons.unshift(
          "Anyone with the link can open or embed this release. Confirm you have permission to publish it.",
          `Mutiny BIM homepage: ${request.listed ? "Yes" : "No"} · Company portfolio: ${request.portfolio ? "Yes" : "No"}`,
          `Review the snapshot: ${preview.previewUrl}`,
        );
        if (request.action === "cover") reasons.unshift(
          request.link ? "The new image will be public immediately at " + String(preview.url) : "The snapshot stays private.",
          request.source === "upload" ? `Use the uploaded image. Review the exact 960 × 540 cover at ${preview.renderPreview}`
            : request.source === "render" ? `Use ${JSON.stringify(preview.renderName)}. Review the picture at ${preview.renderPreview}`
            : "Restore the automatic view of the pinned model. If unavailable, remove the custom cover.",
        );
        if (request.action === "withdraw") reasons.unshift("Retire this link permanently: " + String(preview.url));
        const binding = digestSha512(canonicalJson({ grant: grant.grantId, modelId, revision, request, preview }));
        // Only this verified preview gets a separate gate. No script-supplied
        // proposal can opt into the exception for a view-only model.
        const upload = request.action === "cover" && request.source === "upload" ? request.file : undefined;
        const gate = delegated || upload || version
          ? makeApprovalsGate(delegated ? binding : undefined, upload, version ? binding : undefined) : approvalsGate;
        const decision = await gate.decide(extra, {
          tool: "bim_apply_output", projectId: HOSTED_PROJECT_ID, modelId, summary, reasons,
          tier: "ask_every_time", previewBinding: binding,
          outputEvidence: { baseRevision: revision, previewHash: binding, outputHash: binding },
        }, io);
        if (!decision.approved) throw new ReleaseRefusal(403, decision.message);
        await recheck();
        const current = await release(person, modelId, revision, request, false, recheck, grant.grantId);
        if (canonicalJson(current) !== canonicalJson(preview)) throw new ReleaseRefusal(409, "The release changed. Review a new preview.");
        const result = await release(person, modelId, revision, request, true, recheck, grant.grantId, checkPermission);
        return version ? { ...result, standingApproval: true } : result;
      } catch (err) {
        if (err instanceof ReleaseRefusal) throw err;
        console.error("[mutinybim-web] showcase action failed", err);
        throw new Error("Could not confirm the release. Check showcase status before retrying.");
      }
    };
    const makeApprovalsGate = (companyCoverBinding?: string, coverFile?: string, standingBinding?: string): ApprovalGate => ({
      mode: "elicitation",
      pinBaseRevision: true,
      // #1401: a waiting approval survives disjoint work by others on the same model or branch; overlaps stay stale.
      rebaseUnchangedOutput: true,
      async decide(extra, proposal, io) {
        const modelId = proposal.modelId ?? "";
        if (!await db.assistantGrantExists(grant.grantId)) return { approved: false, message: "This assistant is no longer connected." };
        if (cli && (cli.kind === "read" || modelId !== cli.target || !proposal.outputEvidence || proposal.exportDetails)) {
          return { approved: false, message: "This grant cannot approve that output." };
        }
        // Library saves and new model requests have no existing model to check.
        const found = modelId ? await accessTo(modelId) : null;
        if (modelId && !found) return { approved: false, message: `Not applied: ${NOT_YOURS}` };
        const companyCover = companyCoverBinding !== undefined && companyCoverBinding === proposal.previewBinding;
        if (found?.access === "view" && !companyCover) return { approved: false, message: `Not applied: ${viewOnlyWords(found.model.name)}` };
        const where = found ? found.model.name : proposal.tool === "bim_apply_output" ? "My models" : LIBRARY_NAME;
        const displayed = { tool: proposal.tool, modelId, summary: proposal.summary, reasons: proposal.reasons ?? [], ...(proposal.previewBinding ? { previewBinding: proposal.previewBinding } : {}), ...(proposal.reviewedActionReceipt ? { reviewedActionReceipt: proposal.reviewedActionReceipt } : {}) };
        // Keep the checked identity in the retry key. Similar-looking actions
        // may queue different files, target a different branch or use a different revision.
        const binding = proposal.outputEvidence ? {
          version: "mutiny-hosted-output-approval/v1",
          userId: person.id,
          projectId: proposal.projectId,
          target: parseBranchModelId(modelId) ?? { baseModelId: modelId, branchId: null },
          ...displayed,
          ...proposal.outputEvidence,
        } : displayed;
        const key = createHash("sha256").update(canonicalJson(cli || proposal.pullComment ? { grantId: grant.grantId, binding } : binding)).digest("hex");
        async function reviewReturned(): Promise<ApprovalDecision | undefined> {
          if (!proposal.outputEvidence) return undefined;
          const returned = await approvals.returnedReview(person.id, key);
          if (!returned) return undefined;
          const message = "Not applied: the person returned this checked proposal for changes. Preview a revised script for a new approval.";
          if (returned.recipientGrant !== grant.grantId) return { approved: false, message };
          if (!await db.assistantGrantExists(grant.grantId) || (await options.modelHead?.(modelId))?.revision !== returned.feedback.base_revision) return { approved: false, message };
          const still = await accessTo(modelId);
          return still && still.access !== "view" ? { approved: false, message, reviewFeedback: returned.feedback } : { approved: false, message };
        }
        const prior = await reviewReturned();
        if (prior) return prior;
        if (standingBinding && proposal.previewBinding === standingBinding) return { approved: true, by: "connection" };
        // Enabling unattended work does not overturn an explicit return for changes.
        if (!companyCover && found && branchRuleApplies(proposal)) return { approved: true, by: "branch_rule" };
        if (!companyCover && found && branchReviewRuleApplies(proposal)) return { approved: true, by: "branch_review_rule" };
        const inCall = approvedInCall.getStore();
        const retry = await inTurn(person.id, () => approvals.takeApprovedRetry(person.id, key, inCall !== undefined));
        if (retry) {
          inCall?.add(retry.id);
          if (!await db.assistantGrantExists(grant.grantId)) return { approved: false, message: "This assistant is no longer connected." };
          return { approved: true, by: "person" };
        }
        const asked = await askPerson(server(), extra, person, grant.clientName, {
          // What it does is the tool's own reading of the staged steps and the model diff: the page lists it with samples, the box by family.
          modelId, modelName: where, summary: proposal.summary, details: proposalLines(proposal).slice(1),
          ...(proposal.consequences
            ? { elicitationDetails: [CONSEQUENCES_HEADING, ...consequenceLines(proposal.consequences, { sample: false }), ...(proposal.exportDetails ?? [])] }
            : proposal.exportDetails ? { elicitationDetails: proposal.exportDetails } : {}),
          kind: "retry", key,
          ...(proposal.planReview && proposal.outputEvidence ? { plan: {
            format: "script-plan/v1", baseRevision: proposal.outputEvidence.baseRevision, plan: proposal.planReview, recipientGrant: grant.grantId,
            ...(proposal.verifiedScriptRun ? { work: proposal.outputEvidence.previewHash } : {}),
            ...(proposal.touchedIds ? { touchedIds: proposal.touchedIds } : {}),
          } } : {}),
          ...(coverFile ? { landing: { format: "cover-preview/v1" as const, file: coverFile } } : {}),
          ...(proposal.pullComment && proposal.pullPicture ? { landing: { format: "pull-picture/v1" as const, image: proposal.pullPicture } } : {}),
          ...(() => {
            const prov = sessionProvenance?.snapshot(proposal.outputEvidence?.outputHash, extra, modelId);
            return prov ? { provenance: prov } : {};
          })(),
          includeDetailsInPrompt: Boolean(proposal.previewBinding), browserOnly: !!cli || proposal.pullComment,
          ...(io.waiting ? { waiting: io.waiting } : {}),
          ...(io.answeredPending ? { answeredPending: io.answeredPending } : {}),
        });
        // A pending apply can outlive its MCP session. A page approval cannot
        // restore a disconnected assistant's permission to change a model.
        if (!await db.assistantGrantExists(grant.grantId)) {
          return { approved: false, message: "This assistant was disconnected while awaiting approval." };
        }
        const returned = await reviewReturned();
        if (returned) return returned;
        if (asked.answer === "approved") return { approved: true, by: "person" };
        if (asked.answer === "declined") return { approved: false, declined: true, message: `Not applied: ${person.display_name} declined it. Nothing changed.` };
        if (asked.saved) return { approved: false, message: `Not applied a second time. ${asked.item.outcome ?? "A newer preview of the same script was already saved."} Nothing changed from this request. Read the model before previewing it again.` };
        if (asked.outdated) return { approved: false, outdated: true, message: "Not applied: the model changed while this waited for approval, so this preview can't be approved any more. Nothing changed. Run bim_run_script again and show the person the new preview." };
        return { approved: false, message: `Not applied yet: waiting for ${person.display_name} to approve it at ${origin}/approvals/${asked.item.id}. Tell them to open that link and press Approve, then send exactly the same request again. Nothing changed.` };
      },
    });
    const approvalsGate = makeApprovalsGate();

    // The signed-in grant supplies identity. The same service as the editor
    // authorizes both copies and serializes publication at the reviewed version.
    const review = async (modelId: string, request: unknown, mayComment: boolean) => {
      const base = baseModelOf(modelId);
      const current = async () => {
        if (cli || !await db.assistantGrantExists(grant.grantId)) return false;
        const target = await accessTo(modelId);
        return !!target && (!mayComment || target.access !== "view");
      };
      if (!await current()) throw new Error(NOT_YOURS);
      const merges = await options.mergesFor?.(base);
      if (!merges) throw new Error(NOT_YOURS);
      return merges.forAgent({ userId: person.id, actorId, actorName: grant.clientName, mayComment, current }, request);
    };

    // The editor's review store. An approved script saves the proposal the editor's
    // Propose merge would save for this person, with the assistant recorded as acting for them.
    async function proposalStore(modelId: string) {
      if (cli) return null;
      const merges = await options.mergesFor?.(baseModelOf(modelId));
      if (!merges) return null;
      const current = async () => {
        if (!await db.assistantGrantExists(grant.grantId)) return false;
        const found = await accessTo(modelId);
        return !!found && found.access !== "view";
      };
      return { merges, login: { userId: person.id, actorId, actorName: grant.clientName, mayComment: false, current } };
    }
    // A refusal names the parent only when this person can see it.
    const refusedBy = (branchName: string, parentName?: string) => (err: unknown) => {
      if (!(err instanceof MergeRefusal)) throw err;
      return { status: "refused" as const, message: err.status === 404 || err.status === 401
        ? `No proposal was made. Proposing “${branchName}” needs edit access to it and to ${parentName ?? "its parent"}. Ask the model's owner for access.`
        : err.message === stale().message ? "No proposal was made: the branch or its parent changed after the preview. Preview the proposal again."
        : `No proposal was made. ${err.message}` + (err.pullId
          ? ` A script reads its blockers and conflicts with reads: { pullRequests: "${err.pullId}" } and pullRequests.conflicts(ctx).` : "") };
    };
    const sessionBranches = sessionBranchActions(activeBranches);
    const branchActions: BranchActions = async (extra, projectId) => {
      const own = await sessionBranches(extra, projectId);
      if (cli) return own;
      return {
        ...own,
        async planProposal({ session, target }) {
          const branch = session.branch();
          if (!branch) return { status: "refused", message: "Cannot propose a merge from Main. Create or switch to a hosted branch first." };
          const store = await proposalStore(branch.modelId);
          if (!store) return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
          let requestedTargetId: string | null | undefined;
          let targetLabel: string | undefined;
          if (target !== undefined) {
            const trimmed = target.trim();
            if (trimmed.toLowerCase() === "main") {
              requestedTargetId = null;
              targetLabel = "Main";
            } else {
              const visible = await listSessionBranches(session);
              const byId = visible.find(b => b.branchId === trimmed);
              const byName = !byId ? visible.filter(b => b.name === trimmed) : [];
              const matched = byId ?? (byName.length === 1 ? byName[0] : undefined);
              if (!matched) {
                return { status: "refused", message: byName.length > 1
                  ? `Multiple branches are named “${trimmed}”. Pass the destination branch id from branches.list(ctx).`
                  : `No open sibling branch “${trimmed}” is available on this model. Check branches.list(ctx).` };
              }
              requestedTargetId = matched.branchId;
              targetLabel = `“${matched.name}”`;
            }
          }
          try {
            const { pin, targetName, parts, conflicts, checks, refreshes, left } = await store.merges.planForAgent(store.login, branch.branchId, requestedTargetId);
            return {
              status: "planned",
              // Expose the same bounded projection as pullRequests.get, without the full list of proofed sheets.
              checkResults: scriptPullRequestSchema.shape.checks.parse(checks),
              left,
              plan: {
                branchId: pin.branchId, branchName: pin.branchName, targetName, targetId: pin.targetId, baseRevision: pin.baseRevision,
                branchHead: pin.branchHead, targetHead: pin.mainHead, conflicts, checksWords: checks.words,
                parts: parts.map(p => ({ discipline: p.discipline, elementIds: p.elementIds, deltaDigest: p.deltaDigest })),
                ...(refreshes ? { refreshes } : {}),
                ...(pin.pull ? { pull: pin.pull } : {}),
              },
            };
          } catch (err) {
            if (targetLabel) return refusedBy(branch.name, targetLabel)(err);
            // The list carries each visible copy's parent. A directly shared copy may be absent from it.
            const visible = await listSessionBranches(session);
            const source = visible.find(b => b.modelId === branch.modelId);
            const parent = source?.parentBranchId ? visible.find(b => b.branchId === source.parentBranchId) : undefined;
            return refusedBy(branch.name, !source ? undefined : source.parentBranchId ? parent && `“${parent.name}”` : "Main")(err);
          }
        },
        async proposeMerge({ session, plan, summary }) {
          const branch = session.branch();
          // Only a plan the person approved is saved. The store refuses one that is no longer current.
          if (!branch || !plan || plan.branchId !== branch.branchId) return { status: "refused", message: "The branch changed during approval. Preview the proposal again." };
          const store = await proposalStore(branch.modelId);
          if (!store) return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
          try {
            const saved = await store.merges.proposeForAgent(store.login, {
              branchId: plan.branchId, branchName: plan.branchName, ...(plan.targetId ? { targetId: plan.targetId } : {}), baseRevision: plan.baseRevision,
              branchHead: plan.branchHead, mainHead: plan.targetHead, digests: plan.parts.map(p => p.deltaDigest),
              ...(plan.pull ? { pull: plan.pull } : {}),
            }, summary);
            const done = saved.refreshed ? `Updated the proposal to merge “${plan.branchName}” into ${plan.targetName}` : `Proposed merging “${plan.branchName}” into ${plan.targetName}`;
            return {
              status: "proposed", proposalId: saved.id, refreshed: saved.refreshed,
              message: `${done} for review (Rev ${plan.branchHead} against ${plan.targetName} Rev ${plan.targetHead}), as ${person.display_name} through ${grant.clientName}. ` +
                `Reviewers see it in the editor under Checklist › Merges waiting for you. Nothing was approved or applied: ${plan.targetName} changes only when the merge is reviewed and landed.` +
                (plan.checksWords ? ` Automated checks: ${plan.checksWords}` : ""),
            };
          } catch (err) { return refusedBy(plan.branchName)(err); }
        },
        async proposals({ session }) {
          const store = await proposalStore(session.model().modelId);
          if (!store) return { waiting: [], complete: false };
          try {
            const waiting = await store.merges.waitingForAgent(store.login);
            // Other proposals may sit on branches this person can't review, so a branch without one stays unknown.
            return { complete: false, waiting: waiting.map((p): BranchProposalInfo => ({
              branchId: p.branchId, id: p.id, state: p.state, proposedAt: p.proposedAt, branchHead: p.branchHead, mainHead: p.mainHead,
              ...(p.summary ? { summary: p.summary } : {}), ...(isMergeChecks(p.checks) ? { checks: p.checks } : {}),
            })) };
          } catch (err) {
            if (err instanceof MergeRefusal) return { waiting: [], complete: false };
            throw err;
          }
        },
        async submittedHead({ session }) {
          const branch = session.branch();
          const store = branch && await proposalStore(branch.modelId);
          return store ? store.merges.submittedHeadForAgent(store.login, branch.branchId) : undefined;
        },
        async planMerge({ session, branchId, proposalId }) {
          const branch = session.branch();
          if (!branch || branch.branchId !== branchId) {
            return { status: "refused", message: "The branch is unavailable on this session. Check branches.list(ctx) and preview again." };
          }
          const store = await proposalStore(branch.modelId);
          if (!store) return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
          try {
            const { pin, targetName, parts, conflicts, checks, left, recordsApproval } = await store.merges.planMergeForAgent(store.login, branch.branchId, proposalId);
            return {
              status: "planned",
              checkResults: scriptPullRequestSchema.shape.checks.parse(checks),
              left,
              plan: {
                branchId: pin.branchId,
                branchName: pin.branchName,
                ...(pin.targetId ? { targetId: pin.targetId } : {}),
                targetName,
                baseRevision: pin.baseRevision,
                branchHead: pin.branchHead,
                targetHead: pin.mainHead,
                parts: parts.map((p) => ({ discipline: p.discipline, elementIds: p.elementIds, deltaDigest: p.deltaDigest })),
                conflicts,
                ...(pin.proposalId ? { proposalId: pin.proposalId } : {}),
                ...(pin.pull ? { pull: pin.pull } : {}),
                recordsApproval,
                checksWords: checks.words,
              },
            };
          } catch (err) {
            if (!(err instanceof MergeRefusal)) throw err;
            const message = err.status === 404 || err.status === 401
              ? `Cannot merge “${branch.name}”. Approving and merging needs edit access to the branch and its target. Ask the model's owner for access.`
              : err.message;
            return { status: "refused", message };
          }
        },
        async approveMerge({ session, plan, note, underBranchRule }) {
          const branch = session.branch();
          if (!branch || plan.branchId !== branch.branchId) {
            return { status: "refused", message: "The branch changed during approval. Preview the merge again." };
          }
          const store = await proposalStore(branch.modelId);
          if (!store) return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
          try {
            const outcome = await store.merges.approveAndMergeForAgent(
              store.login,
              {
                branchId: plan.branchId,
                branchName: plan.branchName,
                ...(plan.targetId ? { targetId: plan.targetId } : {}),
                baseRevision: plan.baseRevision,
                branchHead: plan.branchHead,
                mainHead: plan.targetHead,
                digests: plan.parts.map((p) => p.deltaDigest),
                ...(plan.proposalId ? { proposalId: plan.proposalId } : {}),
                ...(plan.pull ? { pull: plan.pull } : {}),
              },
              note,
              underBranchRule,
            );
            const landedCount = outcome.landed.reduce((sum, part) => sum + part.elementCount, 0);
            return {
              status: "merged",
              branch: { id: outcome.branchId, name: outcome.branchName, state: outcome.branchState },
              target: { id: outcome.targetId, name: outcome.targetName, revision: outcome.targetRevision },
              proposalId: outcome.proposalId,
              allLanded: outcome.allLanded,
              landed: outcome.landed,
              waiting: outcome.waiting,
              message: `Approved and merged “${outcome.branchName}” (${outcome.branchId}) into ${outcome.targetName} at Rev ${outcome.targetRevision} (${landedCount} element${landedCount === 1 ? "" : "s"} landed), as ${person.display_name} through ${grant.clientName}.`,
            };
          } catch (err) {
            if (!(err instanceof MergeRefusal)) throw err;
            const message = err.status === 404 || err.status === 401
              ? `Merge was not applied. Approving and merging “${plan.branchName}” needs active edit access to the branch and its target.`
              : err.message;
            return { status: "refused", message };
          }
        },
      };
    };

    const keptScripts = keptScriptsOf(person);
    const { ifcSurfaces, saveExport } = options;

    const runner: ScriptRunnerHost = {
      ...(options.scripts.discover ? { discover: options.scripts.discover.bind(options.scripts, person.id) } : {}),
      async run(request) {
        const result = await options.scripts.run(person.id, request);
        if (result.ok && cli) {
          const output = result.output;
          if (!output || typeof output !== "object" || !("kind" in output) || output.kind !== "edits" ||
              ("reviewActions" in output && output.reviewActions) || ("exports" in output && output.exports) || ("analyses" in output && output.analyses)) {
            return { ok: false, code: "script_error", ms: result.ms, message: "Only ordinary model edits are allowed on this copy." };
          }
        }
        return result;
      },
      availability: () => options.scripts.availability(),
    };

    return {
      person: person.id,
      runId,
      caller,
      withModel: models.withModel,
      withArea: models.withArea,
      async edit(tool, extra, args, editArgs, build, afterSave) {
        const found = await accessTo(args.model_id);
        if (!found || !await db.assistantGrantExists(grant.grantId)) return refused(NOT_YOURS, args.model_id);
        if (found.access === "view") return refused(viewOnlyWords(found.model.name), args.model_id);
        return models.edit(tool, extra, args, editArgs, build, afterSave);
      },
      runner: () => runner,
      scope: (_extra, projectId) => ({ conversationId: runId, projectId }),
      library: async () => library.forCaller(true),
      offeredPartTypes: async (_extra, patterns, has) => options.figures ? options.figures.partTypes(patterns, has) : { partTypes: {} },
      author: (_extra, callerId) => ({ provider: "mutinybim-web", subject: `agent:${runId}`, kind: "agent", onBehalfOf: { provider: "mutinybim-web", subject: callerId, kind: "person" } }),
      async authorize() {
        const ready = await options.scripts.availability();
        return ready.ok ? { ok: true } : { ok: false, reason: ready.reason };
      },
      approvals: approvalsGate,
      ...(options.applyAnswerMs !== undefined ? { applyAnswerMs: options.applyAnswerMs } : {}),
      canReadApplyResult: () => db.assistantGrantExists(grant.grantId),
      applyEnded: settleApply,
      callerLeft: () => connectionClosed.getStore(),
      ...(!cli ? { applyResume: {
        ledger: pendingApplies, scopeId: grant.grantId, renders: pendingRenders,
        proposals: {
          ledger: pendingProposals,
          async current(modelId, plan) {
            const store = await proposalStore(modelId);
            return !!store && store.merges.planCurrentForAgent(store.login, plan);
          },
        },
      } } : {}),
      reviewScriptPlan: buildScriptApprovalPlan,
      includePrivateNotes,
      reads: { includePrivateNotes },
      ...(!cli && options.describeFiles ? {
        async issuedAgain(modelId: string) {
          const canRead = async () => !parseBranchModelId(modelId) && !!await accessTo(modelId) && await db.assistantGrantExists(grant.grantId);
          if (!options.describeFiles || !await canRead()) throw new Error(NOT_YOURS);
          const files = (await db.files.of(modelId)).filter(file => file.kind === "issued_set" && file.model_id === modelId);
          if (files.length > 500) throw new Error("Open Files to compare more than 500 issued sets.");
          const history = laterIssues(files, await options.describeFiles(files));
          if (!await canRead()) throw new Error(NOT_YOURS);
          const rows = files.flatMap(file => {
            const match = history.get(file.id);
            return match ? match.later.map(next => ({
              id: file.id, name: file.name, every: match.every, nextId: next.file.id,
              nextName: next.file.name, issuedAt: next.file.created_at, sheets: [...next.sheets],
            })) : [];
          });
          if (rows.length > 5000) throw new Error("Open Files to compare more than 5,000 reissue rows.");
          return rows;
        },
      } : {}),
      ...(ifcSurfaces && !cli ? {
        linkedSurfaces: async (_extra: unknown, _project: string, modelId?: string, points?: readonly { xMm: number; yMm: number }[], pins?: readonly string[]) => {
          const branch = modelId && parseBranchModelId(modelId);
          if (modelId && branch && options.canEditCopy) {
            // The linked models are registered on Main.
            // - An open proposal the caller can edit reads them pinned or as registered now.
            // - A view-only open proposal (no branch writes) may read them ONLY with an explicit
            //   complete Main manifest pin (`reads.linkedRevisions`) for report-only clash/point reads.
            const initial = await proposalLinkAdmission(modelId, branch.baseModelId);
            if (!initial) return { sources: [], note: COPY_LINKS_UNVERIFIED };
            if (initial === "read_only") {
              if (!pins?.length) return { sources: [], note: COPY_LINKS_UNVERIFIED };
              let admitted = false;
              const read = await ifcSurfaces(branch.baseModelId, async () => {
                admitted = (await proposalLinkAdmission(modelId, branch.baseModelId)) !== null;
                return admitted;
              }, points, pins);
              return admitted ? { ...read, reportOnly: true as const } : { sources: [], note: COPY_LINKS_UNVERIFIED };
            }
            let admitted = false;
            const read = await ifcSurfaces(branch.baseModelId, async () => {
              admitted = await canReadProposalLinks(modelId, branch.baseModelId);
              return admitted;
            }, points, pins ?? "current");
            return admitted ? read : { sources: [], note: COPY_LINKS_UNVERIFIED };
          }
          if (!modelId || branch || pins) {
            return { sources: [], note: COPY_LINKS_UNVERIFIED };
          }
          return ifcSurfaces(modelId, async () =>
            !!await accessTo(modelId) && await db.assistantGrantExists(grant.grantId), points);
        },
      } : {}),
      ...(cli ? {} : { previews: () => keptScripts }),
      ...(showcase ? { showcase } : {}),
      branches: branchActions,
      pullRequests: cli || !options.mergesFor ? undefined : {
        async read(modelId, selection) {
          const result = await review(modelId, selection === true ? { action: "pullList" } : { action: "pullGet", id: selection, live: true }, false);
          const rows = selection === true ? result.pulls : result.pull?.id === selection ? [result.pull] : [];
          const copy = parseBranchModelId(modelId);
          const visible = copy ? rows.filter(p => p.branchId === copy.branchId) : rows;
          if (selection !== true && !visible.length) throw new Error(NOT_YOURS);
          return visible.map(p => scriptPullRequestSchema.parse(p));
        },
        async comment(modelId, { id, version, body, threadId, anchor, purpose, image }) {
          const result = await review(modelId, { action: "pullComment", id, version, body, threadId, anchor, purpose, ...(image ? { image } : {}) }, true);
          if (!result.pull || result.pull.id !== id || result.pull.version <= version) throw new Error("Unconfirmed comment");
          return { id, version: result.pull.version };
        },
      },
      renderImages: async (_extra, args, model, requests, context) => {
        const id = model.modelId;
        if (args.model_id !== id && args.model_id !== baseModelOf(id)) throw new Error("The model is no longer available.");
        const branch = parseBranchModelId(id);
        const pinned = context?.pinnedSheet;
        const plans = planSource(id, pinned);
        // A proposal can lose access to Main's linked geometry while its own model stays readable.
        let showsMain = !!context?.linkedSources?.length;
        const allowed = pinned?.verify ?? (async () => branch && showsMain
          ? canReadProposalLinks(id, branch.baseModelId)
          : !!await accessTo(id) && await db.assistantGrantExists(grant.grantId));
        const loadBackgrounds = async (views: readonly ViewElement[], signal?: AbortSignal): Promise<ViewBackgrounds> => {
          const refuse: HostedPlans = async () => { throw new PlanCutFailure("connection"); };
          try {
            const drawn = await scriptPlans(model, views, plans?.read ?? refuse, async () => !signal?.aborted && await allowed(), context?.onNote);
            if (Object.values(drawn).some(cuts => cuts.length)) showsMain = true;
            return drawn;
          } catch (err) {
            if (!(err instanceof PlanCutFailure) || !err.notAdmitted) throw err;
            context?.onNote?.(`Any linked plan underlays are left out of these pictures. ${err.message}`);
            return {};
          }
        };
        // In a process of its own: a heavy view must never hold up everyone else on this server.
        const images = await renderViewsApart(model, requests, {
          ...(context?.signal ? { signal: context.signal } : {}),
          ...(context?.onNote ? { onNote: context.onNote } : {}),
          ...(context?.linkedSources ? { linked3d: context.linkedSources } : {}),
          ...(options.ifcPlans ? { loadBackgrounds } : {}),
        });
        if (!await allowed()) throw new Error("The model is no longer available.");
        return images;
      },
      ...(options.runAnalyses ? { runAnalyses: options.runAnalyses } : {}),
      ...(saveExport
        ? {
            exportDestinationIssue: (args) => hostedExportDestinationIssue(args.model_id),
            exportFiles: async (_extra, args, model, requests, context) => {
              const modelId = args.model_id;
              const issue = hostedExportDestinationIssue(modelId);
              if (!modelId || issue) throw new Error(issue);
              if (modelId !== model.modelId) throw new Error("The generated file's source is not the selected model or copy.");
              const authorizeDownload = async () => {
                const found = await accessTo(modelId);
                if (!found || !await db.assistantGrantExists(grant.grantId)) throw new Error(NOT_YOURS);
                if (context?.approvedWrite && found.access === "view") throw new Error(viewOnlyWords(found.model.name));
                return found.model.name;
              };
              const modelName = await authorizeDownload();
              if (parseBranchModelId(modelId) && !await options.keepCopyExportBasis?.(modelId, model.revision)) {
                throw new Error("The copy's exact saved revision is no longer available. Preview the export again.");
              }
              const plans = planSource(modelId, context?.pinnedSheet);
              const verifySource = plans?.verify;
              const access = async () => !!await accessTo(modelId) && await db.assistantGrantExists(grant.grantId);
              const allowed = verifySource ?? access;
              const previewStill = context?.approvedWrite === false && requests.some(r => r.render?.kind === "still");
              const files = await exportScriptRequests(model, requests, {
                previewStill,
                // In a process of its own, as pictures are: a long sheet set must never hold up everyone else on this server.
                pdfPrinter: printPdfsApart,
                imageRenderer: renderViewsApart,
                ...(context?.linkedSources?.length ? { linked3d: context.linkedSources } : {}),
                ...(context?.signal ? { signal: context.signal } : {}),
                ...(requests.some(r => r.target === "pdf" || r.target === "dwg" || r.target === "dxf") ? { project: { id: modelId, name: modelName } } : {}),
                ...(options.renderer ? { renderer: options.renderer } : {}),
                async loadBackgrounds(views, signal) {
                  if (!options.ifcPlans) return {};
                  if (!plans) throw new PlanCutFailure("connection");
                  // The reader rechecks Main's links itself. The whole registration is checked again before the file is kept.
                  const admitted = context?.pinnedSheet?.verify ?? access;
                  return scriptPlans(model, views, plans.read, async () => !signal?.aborted && await admitted());
                },
                async persist(artifact) {
                  await authorizeDownload();
                  const isDrawing = artifact.request.target === "pdf" || artifact.request.target === "png";
                  if (isDrawing && !await allowed()) throw new Error(NOT_YOURS);
                  const saved = await saveExport({
                    personId: person.id,
                    modelId,
                    target: artifact.request.target,
                    scopeKind: artifact.request.scope.kind,
                    label: artifact.request.label,
                    fileName: artifact.fileName,
                    mime: artifact.mime,
                    bytes: artifact.bytes,
                    sha256: artifact.sha256,
                    revision: artifact.revision,
                    approvedWrite: context?.approvedWrite === true,
                    ...(isDrawing && verifySource ? { verifySource } : {}),
                  });
                  const acceptsBearer = options.bearerExportDownloads && (!cli || cli.target === modelId)
                    && isBearerExport(modelExportKind(artifact.request.target, artifact.request.scope.kind), artifact.mime);
                  return { downloadUrl: saved.downloadUrl, ...(acceptsBearer ? { downloadAuth: DOWNLOAD_AUTH } : {}) };
                },
              });
              // The image, unlike a download link, is immediately readable.
              if (previewStill) await authorizeDownload();
              return files;
            },
          }
        : {}),
    };
  }

  /** Both the waiting call and the page recheck permission inside the same per-person queue. */
  function forwardApproved(person: UserRow, landing: ForwardLanding, who: { agentName: string; runId: string }): Promise<CallToolResult> {
    const { alias, tool, args } = landing.forward;
    return inTurn(person.id, async () => {
      const linked = options.linked;
      const row = await linked?.byAlias(person.id, alias);
      const refuse = (message: string): CallToolResult => ({
        isError: true, content: [{ type: "text", text: JSON.stringify({ status: "refused", code: "forbidden", message, model_id: alias }) }],
      });
      if (!linked || !row?.can_edit) return refuse("You no longer have edit access to that linked model.");
      if (!await db.assistantGrantExists(landing.grantId)) return refuse(DISCONNECTED);
      return linked.call(person, row, tool, args, who).catch((err: unknown) => linkedRefusal(err, alias));
    });
  }

  function linkedOutcome(result: CallToolResult, hostName: string): LandingOutcome {
    const why = notApplied(result, true);
    if (why?.unconfirmed) return { applied: false, unconfirmed: true, words: `Approved, but ${hostName} hasn't confirmed it yet. Check the model there before asking again.` };
    return why ? { applied: false, words: `Approved, but ${hostName} didn't apply it: ${why.reason}` } : { applied: true, words: `Approved and applied in ${hostName}.` };
  }

  /** Lands an edit the person approved on the page after its tool call returned (also after a restart). */
  approvals.setLander(async (item) => {
    const person = await db.userById(item.userId);
    const no = (words: string): LandingOutcome => ({ applied: false, words });
    if (!person) return no("That account is gone, so nothing changed.");
    const noteResult = await options.landNotePublication?.(item, person);
    if (noteResult) return noteResult;
    // An older stored edit without a connection ID cannot prove that its sender still has permission.
    if (!item.landing || typeof item.landing !== "object" || !("grantId" in item.landing) || typeof item.landing.grantId !== "string") {
      return no("This request predates connection checks. Nothing changed. Ask your assistant for a new preview.");
    }
    if (isForwardLanding(item.landing)) {
      const { alias } = item.landing.forward;
      const row = options.linked ? await options.linked.byAlias(person.id, alias) : null;
      const provider = row ? options.linked?.provider(row.provider) : null;
      if (!row || !provider || !options.linked) return no("That linked model isn't available to you any more, so nothing changed.");
      const hostName = provider.label.replace(/^Log in with /i, "");
      if (!row.can_edit) return no(`You can only view “${row.label}” in ${hostName}, so nothing changed.`);
      const result = await forwardApproved(person, item.landing, { agentName: item.clientName, runId: `web-approved-${randomUUID().slice(0, 8)}` });
      return linkedOutcome(result, hostName);
    }
    if (!isLanding(item.landing)) throw new Error("the approved change wasn't kept in a form that can be applied");
    const found = await accessToCopy(person.id, item.modelId);
    if (!found) return no(NOT_YOURS);
    if (found.access === "view") return no(viewOnlyWords(found.model.name));
    const runId = `web-approved-${randomUUID().slice(0, 8)}`;
    const ownModelIds = (await db.modelsOf(person.id)).map((m) => m.id);
    const who = await localCaller({ server: personModelServer(person, agentActorId(person.id, runId), ownModelIds), person: person.id, runId, agentName: item.clientName })({}, "", true);
    const session = await who.open(item.modelId, undefined);
    try {
      const { grantId, command, idempotencyKey, baseRevision } = item.landing;
      if (!await db.assistantGrantExists(grantId)) return no(DISCONNECTED);
      return editOutcome(await session.edit(command, { idempotencyKey, ...(baseRevision !== undefined ? { baseRevision } : {}) }));
    } finally {
      session.close();
    }
  });

  /** The words an assistant reads for linked models, or why there are none (never fails the session). */
  async function linkedLine(person: UserRow, page?: number): Promise<string> {
    if (!options.linked) return "";
    try {
      return await options.linked.assistantLine(person, page);
    } catch (err) {
      console.error("[mutinybim-web] listing linked models for an assistant failed", { userId: person.id, err });
      return "Linked projects couldn't be listed just now.";
    }
  }

  /** Answers a core tool call that names a linked model; every other call goes on as it is. */
  function linkedRouter(person: UserRow, grant: AssistantGrant, runId: string, server: () => McpServer): ToolCallWrapper | undefined {
    const linked = options.linked;
    if (!linked) return undefined;
    const refusedLinked = (code: string, message: string, modelId: string) => ({ content: [{ type: "text" as const, text: JSON.stringify({ status: "refused", code, message, element_ids: [], model_id: modelId }) }], isError: true });
    return (name, next) =>
      (async (args: unknown, extra: unknown) => {
        const sent = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : null;
        const modelId = sent && typeof sent.model_id === "string" ? sent.model_id : null;
        if (!sent || !modelId || !isLinkedAlias(modelId)) return (next as (a: unknown, e: unknown) => unknown)(args, extra);
        const given = await withScriptText(person, sent);
        const row = await linked.byAlias(person.id, modelId);
        const provider = row ? linked.provider(row.provider) : null;
        const hostName = provider ? provider.label.replace(/^Log in with /i, "") : "the linked host";
        if (!row || !provider) {
          return refusedLinked("forbidden", `That linked model ID is no longer available. Refresh the list using bim_model_summary with model_id set to 'list'. Select the current ID for the exact linked project and model and keep the same branch. Never choose by name alone or retry an edit. If the project is missing, check My models at ${origin}/models.`, modelId);
        }
        if (!LINKED_FORWARDED.has(name) && !LINKED_GATED.has(name)) {
          return refusedLinked("not_here", `${name} doesn't reach ${hostName} models from here. Use the core tools (a script does almost everything), or open “${row.label}” in ${hostName}${row.open_url ? ` at ${row.open_url}` : ""} for that.`, modelId);
        }
        const who = { agentName: grant.clientName, runId };
        const forward = () => linked.call(person, row, name, given, who).catch((err: unknown) => linkedRefusal(err, modelId));
        if (LINKED_FORWARDED.has(name)) {
          if (name === "bim_check_output") return linkedScriptCheck(await inTurn(person.id, forward));
          return name === "bim_run_script" ? inTurn(person.id, forward) : forward();
        }
        if (!row.can_edit) return refusedLinked("forbidden", `You can only view “${row.label}” in ${hostName}, so nothing was changed. Ask a project lead there for edit access.`, modelId);
        const landing: ForwardLanding = { grantId: grant.grantId, forward: { alias: row.alias_id, tool: name, args: given } };
        const edit = name === "bim_apply_output" ? linkedEditContext(row.label, hostName, modelId, given) : null;
        const details = linkedChangeDetails(given);
        const asked = await askPerson(server(), extra, person, grant.clientName, {
          modelId, modelName: edit?.modelName ?? row.label, summary: linkedChangeSummary(name, given),
          details: edit ? [edit.scope, edit.instruction, ...details] : details,
          elicitationDetails: edit ? [edit.scope, edit.instruction] : [], kind: "edit", key: null, landing,
        });
        if (asked.answer === "declined") return refusedLinked("not_approved", `${person.display_name} declined it. Nothing changed.`, modelId);
        if (asked.answer === "waiting") {
          return refusedLinked("awaiting_approval", `Waiting for ${person.display_name} to approve it at ${origin}/approvals/${asked.item.id}. Tell them to open that link: it lands the moment they press Approve (within 30 minutes), so don't send it again. Nothing changed yet.`, modelId);
        }
        const result = await forwardApproved(person, landing, who);
        // A remote pending answer has no local apply ledger to settle the page later.
        if (asked.item) await settleEdit(person.id, asked.item.id, linkedOutcome(result, hostName));
        return result;
      });
  }

  async function newServer(person: UserRow, grant: AssistantGrant, family: string, runId: string, turnedOn: readonly string[], linkedWords = ""): Promise<McpServer> {
    let made: McpServer | null = null;
    const ownModelIds = (await db.modelsOf(person.id)).map((m) => m.id);
    const sessionProvenance = new SessionProvenanceTracker();
    const host = makeHost(person, grant, runId, ownModelIds, () => {
      if (!made) throw new Error("the tool server isn't ready yet");
      return made;
    }, sessionProvenance);
    const aroundTool = linkedRouter(person, grant, runId, () => {
      if (!made) throw new Error("the tool server isn't ready yet");
      return made;
    });
    const { cli } = grant;
    const shared = !cli && options.modelHead ? {
      projectId: HOSTED_PROJECT_ID, grantId: grant.grantId, runId, approvals: host.approvals,
      async access(model: string) {
        if (isLinkedAlias(model)) return null;
        const found = await accessToCopy(person.id, model);
        return found && await db.assistantGrantExists(grant.grantId) ? found.access : null;
      },
      revision: async (model: string) => (await options.modelHead?.(model))?.revision,
    } : undefined;
    const modelAccess = !cli && options.modelAccess ? modelAccessScript({
      projectId: HOSTED_PROJECT_ID, grantId: grant.grantId, person, approvals: host.approvals,
      run: options.modelAccess, previews: accessPreviews, standingPermission: options.standingPermission,
      async recheck() {
        if (!await db.assistantGrantExists(grant.grantId)) throw new ModelAccessRefusal(403, DISCONNECTED);
      },
    }) : undefined;
    const placement = shared && options.ifcPlacement ? placementScript({ ...options.ifcPlacement, ...shared, person }) : undefined;
    const linkIfc = shared && ifcLink ? ifcLink({ ...shared, person }) : undefined;
    const coverUpload = !cli && options.stageCover ? coverUploadScript(options.stageCover, person, grant.grantId, HOSTED_PROJECT_ID) : undefined;
    const upload = shared && pdf ? pdf({ ...shared, user: person.id }) : undefined;
    const reconciliation = shared && options.reconciliation ? reconciliationScript(options.reconciliation, {
      ...shared, user: person.id, agent: grant.clientName, previews: accessPreviews,
    }) : undefined;
    const folders = shared && options.uploadFolders ? uploadFolderScript(options.uploadFolders, {
      ...shared, user: person.id, previews: accessPreviews,
    }) : undefined;
    const estimate = shared && options.canEditCopy ? privateEstimateScript(db.privateEstimates, {
      head: async model => await options.modelHead?.(model) ?? null,
      ...shared, user: person.id, previews: accessPreviews,
      async unattended(model, branch) {
        // A model manager cannot waive approvals on somebody else's private book.
        const root = await db.accessTo(person.id, model);
        if (root?.access !== "owner" || root.model.owner_id !== person.id) return false;
        const copy = await options.canEditCopy?.(person.id, branchModelId(model, branch), root.access);
        if (!copy?.canWrite || !(copy.openProposalLine || copy.openProposalWithMergedAncestor)) return false;
        const main = await options.modelHead?.(model);
        const rule = branchApprovalsOf(main?.settings);
        return main?.modelId === model && (rule === "none" || rule === "none_including_merges") && await db.assistantGrantExists(grant.grantId);
      },
    }) : undefined;
    const hostedHelp = [estimate && privateEstimateHelp, folders && uploadFolderHelp, modelAccess && modelAccessHelp, placement && placementHelp, linkIfc && ifcLinkHelp, upload && pdfHelp, coverUpload && coverHelp].filter(Boolean).join(" ");
    const instructions = cli ? "Use the authorized model ID. Script edits require approval in the browser." :
      `Hosted MutinyBIM at ${origin}, signed in as ${person.display_name}. ${await modelsLine(person)}${linkedWords ? ` ${linkedWords}` : ""} This app has no projects: leave project_id out where you can, and where a tool needs one pass ${HOSTED_PROJECT_ID}. ` +
      `Scripts run ${options.scripts.where}: preview with bim_run_script, then land the result with bim_apply_output. ` +
      (hostedHelp ? hostedHelp + " " : "") +
      `When a preview reports standingApproval, apply the requested change without asking again. Other changes may need approval in your approval box or on ${origin}/approvals. Use bim_script_reference({search:"assistant permissions"}) to read standing permissions and get the settings link for this connection. To propose a template or action list use host.assistant-permissions. Only the person can approve the returned review link. Models shared view-only can be read, never changed.`;
    const linkedTool = aroundTool;
    // Not every assistant shows its model the instructions above, so the model list is also one call away.
    const withModelList: ToolCallWrapper = (name, next) => {
      const routed = !cli && linkedTool ? linkedTool(name, next) : next;
      // A change approved on the approvals page while this call waited is marked applied (or not) when the call ends.
      const inner = async (args: unknown, extra: unknown): Promise<unknown> => {
        // Staged bytes must never reach the runner, script history or provenance.
        const staging = coverUpload?.(name, args);
        if (staging) return staging;
        const approved = new Set<string>();
        const settle = async (why: ReturnType<typeof notApplied>, revision?: number) => {
          const words = why === null
            ? "Approved and applied by your assistant."
            : why.unconfirmed
              ? "Approved, but the model server hasn't confirmed it yet. Check the model before asking again."
              : `Approved, but it wasn't applied: ${why.reason.replace(/\.$/, "")}. Ask your assistant again.`;
          for (const id of approved) await approvals.settle(person.id, id, why === null, words, undefined, revision);
        };
        try {
          const result: unknown = await approvedInCall.run(approved, () => estimate?.(name, args, extra) ?? reconciliation?.(name, args, extra) ?? modelAccess?.(name, args, extra) ?? folders?.(name, args, extra) ?? upload?.(name, args, extra) ?? placement?.(name, args, extra) ?? linkIfc?.(name, args, extra) ?? (routed as (a: unknown, e: unknown) => unknown)(args, extra));
          await sessionProvenance.observe(name, args, result);
          // Still running (bim_apply_output answered pending): what it approved is settled when it ends.
          if (isPendingAnswer(result) && typeof extra === "object" && extra !== null) {
            const already = endedFirst.get(extra);
            endedFirst.delete(extra);
            if (already !== undefined) await settle(notApplied(already), savedRevision(already));
            else settleWhenEnded.set(extra, async (ended) => settle(notApplied(ended), savedRevision(ended)));
          } else await settle(notApplied(result), savedRevision(result));
          return result;
        } catch (err) {
          if (approved.size > 0) console.error("[mutinybim-web] a tool call failed after its change was approved", { tool: name, userId: person.id, err });
          await settle({ reason: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      };
      // The SDK hands back an event stream before the actual tool finishes.
      const run = async (args: unknown, extra: unknown) => {
        if (closing) throw new Error("The server is restarting. Please reconnect.");
        const given = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : null;
        if (cli) {
          if (Date.parse(grant.accessExpiresAt) <= Date.now() || !(await db.assistantGrantExists(grant.grantId))) {
            return { isError: true, content: [{ type: "text", text: "This CLI login expired or was revoked. Sign in again." }] };
          }
          if (!given || !permitsTool(cli, name, given) || !await accessToCopy(person.id, String(given.model_id), cli.kind === "branch")) {
            return { isError: true, content: [{ type: "text", text: "Outside the access granted to this CLI." }] };
          }
          return inner(args, extra);
        }
        if (options.permissionProposals && ["bim_check_output", "bim_run_script", "bim_apply_output"].includes(name) &&
            z.object({ key: z.literal("host.assistant-permissions") }).safeParse(given?.script).success) {
          return options.permissionProposals.preview(name, args, origin, HOSTED_PROJECT_ID, person.id, grant.grantId,
            () => db.assistantGrantsOf(person.id));
        }
        if (name === "bim_script_reference" && options.standingPermission) {
          const info = permissionReference(args, origin, person.id, grant.grantId, options.standingPermission);
          if (info) return info;
        }
        const asked = given && typeof given.model_id === "string" ? given.model_id.trim().toLowerCase() : null;
        if (asked !== LIST_MODELS_WORD) {
          const more = name === "bim_model_summary" && asked?.match(/^list:([1-9][0-9]*)$/);
          if (!more || Number(more[1]) < 2 || !Number.isSafeInteger(Number(more[1]))) return inner(args, extra);
          const page = Number(more[1]);
          const text = [await modelsLine(person, page), await linkedLine(person, page)].filter(Boolean).join(" ");
          return { content: [{ type: "text" as const, text: text || 'No models on this page. Pass model_id "list" to start again.' }] };
        }
        const linkedNow = await linkedLine(person, 1);
        return { content: [{ type: "text" as const, text: `${await modelsLine(person)}${linkedNow ? ` ${linkedNow}` : ""} Call again with one of these model ids. New models are made under My models at ${origin}/models.${modelAccess ? " " + modelAccessHelp : ""}` }] };
      };
      return (args: unknown, extra: unknown) => track(run(args, extra));
    };
    const filesDir = path.join(options.dataDir, "assistant-files", person.id);
    const hostedDrawingLinkSeconds = 24 * 60 * 60;
    const safeDrawingFileName = (raw: string, ext: string): string => {
      const cleaned = raw.normalize("NFKD").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "").slice(0, 100);
      const base = cleaned || `drawing${ext}`;
      return base.toLowerCase().endsWith(ext) ? base : `${base}${ext}`;
    };
    const hostedStoreDrawing = async (bytes: Uint8Array, mime: string, meta: StoredDrawingMeta | undefined) => {
      if (!options.saveExport || !meta?.modelId) {
        throw new Error("This hosted server cannot save a drawing without its model ID.");
      }
      const issue = hostedExportDestinationIssue(meta.modelId);
      if (issue) throw new Error(issue);
      const found = await accessToCopy(person.id, meta.modelId, cli?.kind === "branch");
      if (!found || !await db.assistantGrantExists(grant.grantId)) throw new Error(NOT_YOURS);
      if (parseBranchModelId(meta.modelId) && !await options.keepCopyExportBasis?.(meta.modelId, meta.revision)) {
        throw new Error("The copy's exact saved revision is no longer available. Try again.");
      }
      const ext = mime === "image/png" ? ".png" : ".pdf";
      const fileName = safeDrawingFileName(meta.fileName, ext);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const saved = await options.saveExport({
        personId: person.id,
        modelId: meta.modelId,
        target: meta.target,
        label: meta.label,
        fileName,
        mime,
        bytes,
        sha256,
        revision: meta.revision,
        approvedWrite: false,
      });
      return { existed: false, downloadUrl: saved.downloadUrl, expiresInSeconds: hostedDrawingLinkSeconds };
    };
    // Sets and legacy single-sheet/view prints & kept PNGs go through the app's own export store (disk or S3),
    // which lists them on the exact model or copy's Files page with authenticated downloads.
    const packsHost = {
      ...(options.setFiles ? {
        drawingSet: localDrawingSetToolsHost(filesDir, {
          setFiles: options.setFiles(person.id),
          setFilesRefusal: async (_extra, _projectId, modelId) => {
            if (!await accessToCopy(person.id, modelId)) return NOT_YOURS;
            if (options.canPublishFilesFrom && !await options.canPublishFilesFrom(modelId)) {
              return "This copy does not publish to the model's shared Files page. Use an approved shared copy to publish files.";
            }
            return null;
          },
        }),
      } : {}),
      ...(options.saveExport ? {
        views: localViewToolsHost(filesDir, {
          storeSheetPdf: (_extra, _projectId, _path, bytes, meta) => hostedStoreDrawing(bytes, "application/pdf", meta),
        }),
        render: localRenderToolsHost(filesDir, {
          storeSheetPdf: (_extra, _projectId, _path, bytes, meta) => hostedStoreDrawing(bytes, "application/pdf", meta),
          storeProjectFile: (_extra, _projectId, _path, bytes, contentType, meta) => hostedStoreDrawing(bytes, contentType, meta),
        }),
      } : {}),
    };
    made = createBimToolServer({
      host,
      schemas: hostedHelp ? { ...HOSTED_SCHEMAS, scripts: { project_id: LOCAL_SCHEMAS.scripts.project_id.describe(hostedHelp) } } : HOSTED_SCHEMAS,
      runsWhere: options.scripts.where,
      instructions,
      families: [...new Set([family, ...turnedOn].filter((f) => f.length > 0))],
      packs: [localToolPacks(host, filesDir, packsHost)],
      aroundTool: withModelList,
    });
    return made;
  }

  /** A session's transport; its id is fixed when the session is restored from the database. */
  function sessionTransport(id: () => string, live: { session: Session | null }): WebStandardStreamableHTTPServerTransport {
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: id,
      onsessioninitialized: async (sessionId) => {
        // A restore or initialize admitted before shutdown can finish after close's session snapshot.
        if (closing) { await transport.close(); return; }
        if (live.session) sessions.set(sessionId, live.session);
      },
      onsessionclosed: (sessionId) => {
        // The assistant ended the session itself: it won't come back.
        sessions.delete(sessionId);
        void track(db.deleteAssistantSession(sessionId).catch((err: unknown) => console.error("[mutinybim-web] deleting an assistant session failed", { sessionId, err })));
      },
      enableDnsRebindingProtection: true,
      allowedHosts: [allowedHost],
    });
    const send = transport.send.bind(transport);
    transport.send = (message, sendOptions) => {
      // Settled first: the last answer of a response closes its stream.
      if (!("method" in message) && "id" in message) openCalls.settle(transport, message.id);
      return send(message, sendOptions);
    };
    transport.onclose = () => {
      if (transport.sessionId && sessions.get(transport.sessionId)?.transport === transport) sessions.delete(transport.sessionId);
    };
    return transport;
  }

  /** The trim keeps the records seen last. A busy session is being used however long ago its call started, so it counts as seen now. */
  async function markBusySeen(userId: string): Promise<void> {
    const nowMs = Date.now();
    await Promise.all([...sessions.values()].filter((s) => s.userId === userId && work.busy(s.server)).map(async (s) => {
      if (!s.row) return;
      await db.touchAssistantSession(s.row.id, nowMs);
      s.touched = nowMs;
    }));
  }

  /** Makes room for one more open session of this person: the longest unused close, and stay restorable. False when too many are working. */
  async function roomFor(userId: string): Promise<boolean> {
    const mine = [...sessions.entries()].filter(([, s]) => s.userId === userId).sort((a, b) => a[1].lastSeen - b[1].lastSeen);
    let open = mine.length;
    for (const [id, s] of mine) {
      if (open < SESSIONS_PER_PERSON) break;
      // Asked for each one just before it closes: a call can start on it while another closes.
      if (work.busy(s.server)) continue;
      await closeSession(id);
      open -= 1;
    }
    return open < BUSY_SESSIONS_PER_PERSON;
  }

  /**
   * A session the server no longer has open (a restart, or closed while
   * idle), brought back from the database: the same agent run, the same
   * families on, the assistant's initialize replayed so its approval box
   * and links work as before.
   */
  async function restore(id: string, signedIn: AssistantGrant): Promise<Session | "full" | null> {
    const row = await db.assistantSession(id);
    if (!row || row.user_id !== signedIn.user.id || row.grant_id !== signedIn.grantId || !isInitializeRequest(row.init)) return null;
    if (!await roomFor(signedIn.user.id)) return "full";
    const server = await newServer(signedIn.user, signedIn, row.family, row.run_id, row.families, await linkedLine(signedIn.user));
    const live: { session: Session | null } = { session: null };
    const transport = sessionTransport(() => row.id, live);
    const now = Date.now();
    live.session = { transport, server, userId: signedIn.user.id, grantId: signedIn.grantId, row, lastSeen: now, touched: now };
    await server.connect(transport);
    const headers = { host: allowedHost, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const init = await transport.handleRequest(new Request(`${origin}/mcp`, { method: "POST", headers, body: JSON.stringify(row.init) }), { parsedBody: row.init });
    await init.text();
    const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
    const done = await transport.handleRequest(new Request(`${origin}/mcp`, { method: "POST", headers: { ...headers, "mcp-session-id": row.id }, body: JSON.stringify(initialized) }), { parsedBody: initialized });
    await done.text();
    if (!sessions.has(row.id)) {
      console.error("[mutinybim-web] an assistant session couldn't be restored", { id, status: init.status });
      await closeSession(row.id);
      return null;
    }
    console.log("[mutinybim-web] an assistant session came back", { userId: signedIn.user.id, family: row.family || "core", families: row.families });
    return live.session;
  }

  /** One tool request. When our own records don't answer in time, the assistant reads what to do next, not the site's error page. */
  async function answerMcp(req: IncomingMessage, res: ServerResponse, family: string): Promise<void> {
    const call: McpCall = { body: undefined, handedOver: false };
    try {
      await handleMcp(req, res, family, call);
    } catch (err) {
      const late = typeof err === "object" && err !== null && "name" in err && err.name === "TimeoutError";
      if (call.handedOver || res.headersSent || !late) throw err;
      // The sign-in is checked before the body is read.
      if (req.method === "POST" && !req.readableEnded) call.body = await readRaw(req, BODY_LIMIT).then((raw) => JSON.parse(raw ?? "null") as unknown).catch(() => undefined);
      const id = toolCallId(call.body);
      console.error("[mutinybim-web] a tool request ended before it ran: the database didn't answer in time", { method: req.method });
      const words = `The server's records didn't answer in time, so this ${id === null ? "request" : "call"} wasn't run and nothing changed. Send it again.`;
      if (id === null) return rpcError(res, 503, -32000, words, { "retry-after": "2" });
      sendJson(res, 200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: words }], isError: true } });
    }
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse, family: string, call: McpCall): Promise<void> {
    const method = req.method ?? "GET";
    if (method === "OPTIONS") {
      res.writeHead(204, CORS);
      return void res.end();
    }
    if (closing) return rpcError(res, 503, -32000, "This server is restarting. Try again in a moment; your session carries on.", { "retry-after": "5" });
    const signedIn = await verifyAccessToken(req.headers.authorization, auth);
    if (!signedIn) {
      const hadToken = typeof req.headers.authorization === "string" && req.headers.authorization.length > 0;
      return rpcError(res, 401, -32001, "Sign in first: this MutinyBIM tool server needs you to sign in through your assistant.", { "www-authenticate": bearerChallenge(origin, family, hadToken ? "invalid_token" : undefined) });
    }
    for (const [name, value] of Object.entries(CORS)) res.setHeader(name, value);
    if (method !== "POST" && method !== "GET" && method !== "DELETE") return rpcError(res, 405, -32000, "Use POST, GET or DELETE.");
    const sessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : undefined;
    let raw: string | undefined;
    let body: unknown;
    let answering: Session | undefined;
    let left = false;
    // Its answer was sent, or its connection dropped: either way nothing waits on these calls any more.
    res.once("close", () => {
      left = true;
      if (answering) for (const id of callsIn(body).started) work.end(answering.server, id);
    });
    if (method === "POST") {
      const read = await readRaw(req, BODY_LIMIT);
      if (read === null) return rpcError(res, 413, -32000, "That request is larger than 4 MB.");
      raw = read;
      try {
        body = raw.length > 0 ? JSON.parse(raw) : undefined;
      } catch (err) {
        console.error("[mutinybim-web] an assistant sent JSON that didn't parse", { err });
        return rpcError(res, 400, -32700, "That request isn't JSON.");
      }
      call.body = body;
      res.once("close", startToolCall(body));
      if (!openCalls.open(res, body)) return;
    }
    const abort = new AbortController();
    if (sessionId) {
      // Concurrent first requests must share one restored server. Order whole-row
      // saves too, so an earlier family list can't overwrite a later one.
      const known = await prepareSession(sessionId, async () => {
        const session = sessions.get(sessionId) ?? await restore(sessionId, signedIn);
        if (session === "full") return session;
        if (!session || session.userId !== signedIn.user.id || session.grantId !== signedIn.grantId) return null;
        const calls = callsIn(body);
        for (const id of calls.cancelled) {
          work.end(session.server, id);
          openCalls.settle(session.transport, id);
        }
        if (!left) {
          answering = session;
          for (const id of calls.started) work.start(session.server, id);
        }
        const nowMs = Date.now();
        session.lastSeen = nowMs;
        const row = session.row;
        if (!row) return session;
        const turnedOn = familiesTurnedOn(body).filter((f) => !row.families.includes(f));
        if (turnedOn.length > 0) {
          const updated = { ...row, families: [...row.families, ...turnedOn], last_seen_at: nowMs };
          await db.saveAssistantSession(updated);
          session.row = updated;
          session.touched = nowMs;
        } else if (nowMs - session.touched > SESSION_TOUCH_MS) {
          await db.touchAssistantSession(row.id, nowMs);
          session.touched = nowMs;
        }
        return session;
      });
      if (res.writableEnded || res.destroyed) return;
      if (known === "full") return tooBusy(res);
      if (!known) return rpcError(res, 404, -32001, "That session ended or isn't yours. Start a new one.");
      if (!openCalls.handOver(res, known.transport)) return;
      // An approval response must be able to reach a tool call that is still running.
      call.handedOver = true;
      return sendWeb(res, await connectionClosed.run(abort.signal, () => known.transport.handleRequest(webRequest(req, raw, abort.signal), { parsedBody: body })), abort, () => openCalls.finish(res));
    }
    if (method !== "POST") return rpcError(res, 400, -32000, "No session: start with an initialize request.");
    if (!isInitializeRequest(body)) return rpcError(res, 400, -32000, "No session: start with an initialize request (or the session ended; reconnect).");
    if (!await roomFor(signedIn.user.id)) return tooBusy(res);
    const runId = `web-${randomUUID().slice(0, 12)}`;
    const server = await newServer(signedIn.user, signedIn, family, runId, [], await linkedLine(signedIn.user));
    const live: { session: Session | null } = { session: null };
    const newId = randomUUID();
    const transport = sessionTransport(() => newId, live);
    const nowMs = Date.now();
    const row: AssistantSessionRow = { id: newId, user_id: signedIn.user.id, grant_id: signedIn.grantId, family, families: [], run_id: runId, init: body, last_seen_at: nowMs };
    live.session = { transport, server, userId: signedIn.user.id, grantId: signedIn.grantId, row, lastSeen: nowMs, touched: nowMs };
    await server.connect(transport);
    if (!openCalls.handOver(res, transport)) return;
    call.handedOver = true;
    const response = await transport.handleRequest(webRequest(req, raw, abort.signal), { parsedBody: body });
    if (sessions.has(newId)) {
      await db.saveAssistantSession(row);
      await markBusySeen(signedIn.user.id);
      await db.trimAssistantSessions(signedIn.user.id, SESSIONS_KEPT_PER_PERSON);
      console.log("[mutinybim-web] an assistant session started", { userId: signedIn.user.id, family: family || "core" });
    }
    return sendWeb(res, response, abort, () => openCalls.finish(res));
  }

  function allowRegistration(req: IncomingMessage): boolean {
    const key = options.clientIp ? options.clientIp(req) : (req.socket.remoteAddress ?? "?");
    const nowMs = Date.now();
    const entry = registrations.get(key);
    if (!entry || entry.until < nowMs) {
      registrations.set(key, { count: 1, until: nowMs + 60 * 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= 30;
  }

  function endGrant(grantId: string): void {
    for (const [id, s] of sessions) if (s.grantId === grantId) void track(closeSession(id));
  }

  function endUser(userId: string): void {
    for (const [id, s] of sessions) if (s.userId === userId) void track(closeSession(id));
  }

  return {
    endGrant,
    endUser,
    async handle(req, res, url) {
      const { pathname } = url;
      const method = req.method ?? "GET";
      if ((pathname === "/cli/account" || pathname === "/cli/snapshot") && method === "GET") {
        const signed = await verifyAccessToken(req.headers.authorization, auth);
        if (!signed) return (sendJson(res, 401, { error: "Sign in again." }), true);
        const { user, scope, cli } = signed;
        if (!cli) return (sendJson(res, 403, { error: "Use a CLI grant." }), true);
        if (pathname === "/cli/snapshot") {
          const id = url.searchParams.get("model");
          const allowed = () => id && (!cli.target || cli.target === id) && accessToCopy(user.id, id, cli.kind === "branch");
          const head = id && await allowed() ? await options.modelHead?.(id) : null;
          if (!head || !await allowed() || Date.parse(signed.accessExpiresAt) <= Date.now() || !await db.assistantGrantExists(signed.grantId)) return (sendJson(res, 403, { error: "Model unavailable." }), true);
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(withoutInternalNotesOnWire(JSON.stringify(head)));
          return true;
        }
        const target = cli.target;
        const one = target ? await accessToCopy(user.id, target, cli.kind === "branch") : null;
        const models = target
          ? (one ? [{ id: target, name: one.model.name, access: one.access }] : [])
          : [
              ...(await db.modelsOf(user.id)).map(({ id, name }) => ({ id, name, access: "owner" })),
              ...(await db.sharedWith(user.id)).map(({ id, name, role }) => ({ id, name, access: role })),
            ];
        sendJson(res, 200, { name: user.display_name, scope, models, project_id: HOSTED_PROJECT_ID }, { "cache-control": "no-store" });
        return true;
      }
      const wellKnown = /^\/\.well-known\/oauth-protected-resource(\/.*)?$/.exec(pathname);
      if (wellKnown) {
        const family = wellKnown[1] ? toolPathOf(wellKnown[1], auth.families) : "";
        if (family === null) return false;
        if (method === "OPTIONS") return (res.writeHead(204, CORS), res.end(), true);
        sendJson(res, 200, protectedResourceMetadata(origin, family), { "cache-control": "public, max-age=300" });
        return true;
      }
      if (pathname === "/.well-known/oauth-authorization-server") {
        if (method === "OPTIONS") return (res.writeHead(204, CORS), res.end(), true);
        sendJson(res, 200, authorizationServerMetadata(origin), { "cache-control": "public, max-age=300" });
        return true;
      }
      if (pathname === "/oauth/register" || pathname === "/oauth/token" || pathname === "/oauth/revoke") {
        if (method === "OPTIONS") return (res.writeHead(204, CORS), res.end(), true);
        if (method !== "POST") return (sendJson(res, 405, { error: "invalid_request", error_description: "Use POST." }), true);
        const raw = await readRaw(req, 64 * 1024);
        if (raw === null) return (sendJson(res, 413, { error: "invalid_request", error_description: "That request is too large." }), true);
        if (pathname === "/oauth/register") {
          if (!allowRegistration(req)) return (sendJson(res, 429, { error: "temporarily_unavailable", error_description: "Too many registrations from here. Try again in an hour." }), true);
          let body: unknown = null;
          try {
            body = JSON.parse(raw);
          } catch (err) {
            console.error("[mutinybim-web] an assistant registration wasn't JSON", { err });
          }
          const answer = await registerClient(db, body);
          sendJson(res, answer.status, answer.body);
          return true;
        }
        const form = new URLSearchParams(raw);
        if (pathname === "/oauth/token") {
          const answer = await exchangeToken(form, auth, req.headers.authorization);
          sendJson(res, answer.status, answer.body, answer.status === 401 ? { "www-authenticate": 'Basic realm="mutinybim"' } : {});
          return true;
        }
        const token = form.get("token");
        const ended = token
          ? ((await db.revokeAssistantToken(assistantTokenDigest(token))) ?? (await db.revokeAssistantToken(digest(token))))
          : null;
        if (ended) endGrant(ended);
        sendJson(res, 200, {});
        return true;
      }
      const family = toolPathOf(pathname, auth.families);
      if (family === null) return false;
      await answerMcp(req, res, family);
      return true;
    },
    answerWaiting() {
      closing = true;
      return openCalls.restart(options.restartGraceMs ?? RESTART_GRACE_MS, RESTART_FLUSH_MS);
    },
    async close() {
      closing = true;
      clearInterval(sweep);
      for (const id of [...sessions.keys()]) await closeSession(id);
    },
  };
}


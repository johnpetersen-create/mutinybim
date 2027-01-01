/**
 * The hosted MutinyBIM web app: accounts, a person's models and the ones
 * shared with them, the editor, the model server those models sync through,
 * bring-your-own-AI settings, the page for connecting an outside assistant,
 * and an optional quote link.
 * One Node process, no framework; see README.md.
 */
import { decideForkRequest, describeRequest, forkRequestForm, forkRequestsFor, isForkDecision, recipientForkStatus } from "./fork-request-actions";
import { forkUpdates, type ForkUpdate } from "./fork-permissions";
import { mainDrawing } from "./model-file-store";
import { renderCover } from "./showcase-render";
import { drawing, Showcases } from "./showcases";
import { ReleaseRefusal, showcaseActions } from "./showcase-actions";
import { showcaseRequestSchema } from "@permitzip/bim-script";
import { Bookings, BookingError } from "./bookings";
import { bookingAsk } from "./booking-contract";
import { googleCalendar } from "./booking-google";
import { GuestLinks, guestClosing, type Admission } from "./guest-links";
import { GUEST_CLOSED, GUEST_LINE, personAsked, shapeAsked } from "./walk-contract";
import { catalogPage, visibleFolders } from "./upload-catalog";
import { folderChange } from "./upload-folders";
import { z } from "zod";
import { reconciliationSources, hostedReconciliation, reconcileModels, reconcileRequest, reconciliationRole, prepareUnlink, unlinkRequest } from "./reconciliation";
import { byteRange, canReadUpload, mediaType, uploadAudienceChange, uploadInput } from "./uploads";
import { copyMeshFiles, GUEST_FILE_READS, hasMeshFile, importMeshFiles, MESH_FILE_READS, meshFilesToCopy, MeshFileReads, namedMeshFile, type ModelMeshFiles } from "./model-mesh-files";
import { showcaseMeshFile } from "@permitzip/bim-first-party/seed";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import postcss from "postcss";
import { WebSocketServer, type WebSocket } from "ws";
import {
  createPortableNativePackage,
  meshFileNamed,
  parseAgentSubject,
  baseModelOf,
  parseBranchModelId,
  PORTABLE_NATIVE_PACKAGE_FORMAT,
  PORTABLE_PACKAGE_LIMITS,
  readPortableNativePackage,
  REVIEW_PICTURE_LIMIT,
  serializePortableNativePackage,
  storedFileInfoOf,
  timedWork,
  type PortablePackageMeshInput,
} from "@permitzip/bim-kernel";
import {
  BodyTooLargeError,
  parseMultipartForm,
  portablePackageFilename,
  readBodyBytes,
  restorePortableAssets,
  webAvailablePackIds,
  type PortableExportTargets,
  type PortableRevisionReadOutcome,
} from "./portable-package";
import { CHILD_SHARES, childMemory, createDefaultThermalAnalysisRunner, RenderJobError, renderServiceRenderer, resolveThermalWorkerEnv, scriptMachineRunner, TOOL_FAMILIES, type PresentationRenderer, type RenderServiceClientOptions, type ScriptMachineClientOptions } from "@permitzip/bim-mcp";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  AnalyticalDesignDaySolver,
  HttpThermalSolver,
  compileModelToEpJson,
  extractThermalEnvelopeAndAssumptions,
  preflightEpJson,
} from "@permitzip/bim-pack-thermal";
import { previewPart } from "@permitzip/bim-script-runner";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { presenceSender, principalForAgentKey, readClientMessage, type ClientMessage, type ConnectionPrincipal, type HubConnection } from "@permitzip/bim-sync";
import { configuredRoomStudy, roomStudyRequest } from "../../../packages/bim-editor/demo/room-study";
import { releasedRoomField } from "../../../packages/bim-editor/demo/room-field-store";
import { createEditorDemo, type EditorDemo } from "../../../packages/bim-editor/demo/server";
import { PlanCutFailure } from "./ifc-plan-backgrounds";
import { VIEW_ONLY_PROPOSE_REFUSAL, WebProposals, webProposalPreviewSchema, webProposalStartSchema, webProposalStopSchema, type WebLinkedReader } from "./ifc-proposals";
import { hostedEditorInputs } from "./editor-inputs";
import { BODY_LIMIT } from "./body-limit";
import { errorSummary, mergeLogin, MergeRefusal, mergeRequest } from "./hosted-merges";
import { approvalPosition, parseHostedApprovalDetail, parseHostedApprovalList, parseHostedApprovalPage, parseHostedApprovalSubmission, type HostedApprovalProvider, type HostedApprovalSubmission } from "./hosted-approvals";
import { ApprovalBook, approvalPicture, approvalTitle, hasReviewPicture, needsReviewAccess } from "./assistant-approvals";
import { PermissionProposals } from "./permission-proposals";
import { assistantAnchor, AssistantPermissions, eligibleAssistant } from "./assistant-permissions";
import { approveAuthorize, checkAuthorize, errorRedirect, verifyAccessToken, type AssistantAuthOptions } from "./assistant-auth";
import { modelAccessRequestSchema } from "@permitzip/bim-script";
import { accessPanel, companyAction, companyInventory, ownerSettingsAction, creationLimit, resolveAudience } from "./company-access";
import { modelAccessActions, ModelAccessRefusal, type ForkAction } from "./model-access-actions";
import { createAssistantTools, type AttachModel, type ModelEndpoint } from "./assistant-tools";
import { accountModelLimit, localScriptHost, meetingRelayAnswer, reservationLimit, type OAuthProviderConfig, type WebConfig } from "./config";
import { DEFAULT_RUNNER_DIR, localScripts, ScriptSandbox, scriptMachineIssue, scriptMachineScripts, scriptsOff, sealedScripts, type HostedScripts } from "./script-sandbox";
import { isColorScheme, isMainReviewMarker, openDb, type Db, type ModelAccess, type ModelRow, type UserRow } from "./db";
import { withoutInternalNotesOnWire } from "./internal-note-wire";
import { NotePublication } from "./note-publication";
import { openSupabaseStore } from "./db-supabase";
import { createThermalWorkerFetch } from "./thermal-fetch";
import { messagesNamed, startRequest } from "./loop-delay";
import { esc, formatWhen, setWaitingApprovals, withApprovalNotices, type Flash } from "./ui";
import { DEFAULT_STARTER, type ModelStore, isStarterKind, previewOfStarter, TEMPLATE_START } from "./models";
import { summarize } from "./model-summary";
import { ModelsBusy } from "./open-models";
import { createLocalWebStorage, type WebModelHub, type WebModels, type WebStorage, type WebStorageFactory } from "./web-storage";
import { watchReview } from "./review-watch";
import { parseReviewPublicationRequest, parseReviewPublicationResponse } from "./model-reviews";
import { parseReviewAlternativeRequest, parseReviewAlternativeResponse, parseReviewProposal } from "./model-reviews";
import { comparisonContextAvailable } from "./review-comparison";
import { parseReviewList, parseReviewListRequest, parseModelReviews, parseReviewDetail, parseReviewDetailRequest, parseReviewContext, parseReviewSelection, ReviewAccessDenied, ReviewContextChanged, type ModelReview, type ModelReviewProvider, type ReviewContext } from "./model-reviews";
import { createSiteContextHandler } from "@permitzip/bim-site-context";
import type { StoredObject } from "@permitzip/bim-object-store";
import type { ObjectStoreError } from "@permitzip/bim-object-store/errors";
import type { Result } from "@permitzip/bim-object-store/result";
import { downloadName, isBearerExport } from "./model-files";
import { finishSignIn, SignInError, startSignIn, type Fetch } from "./oauth";
import { createLinkedHosts, LINK_STATE_PREFIX, linkedReturnFor, readLinkKeys, type LinkedProvider, type LinkKeys } from "./linked-hosts";
import { readReviewFeedback, requestedPlanReview } from "./approval-feedback";
import { earlyAccessPage, invitationStatus, readChoice, type EarlyAccessProvider } from "./early-access";
import { approvalPlanMode } from "./approval-plan-view";
import { approvalPlanEvidence, approvalStanding, outdatedWords, type ApprovalPlanEvidence, type ApprovalStanding } from "./approval-plan";
import type { LargeModelFile } from "./model-file-size";
import { ANSWERED_WINDOW, buildModelAudience, SHARE_HISTORY_LIMIT } from "./model-audience";
import { companyCoversPage, releasesPage, organizationsPage, hostedApprovalUnavailablePage, hostedApprovalPage, approvalPage, approvalsPage, assistantConsentPage, confirmEmailPage, connectPage, permissionReviewPage, copyAccessPage, exportModelPage, filesPage, forgotPage, forkPage, importModelPage, importResultPage, invitationPage, landingPage, linkedOfferPage, loginPage, messagePage, savedVersionPage, savedVersionSharePage, notePublicationPage, privacyPage, quotePage, resetPage, settingsPage, sharePage, signupPage, supabaseResetPage, termsPage, type LinkedSwitch, type MeetRow, meetPage } from "./pages";
import { findSavedVersion, SavedSummaryUnavailable, savedVersionPath, SHARE_MARKER } from "./saved-version-summary";
import { assignableRole, capabilities, permissions, rolePolicy } from "./organization-permissions";
import { privateEstimateAnswer } from "@permitzip/bim-editor-contracts/bim/cost-source/private-book";
import { libraryRequest } from "./organization-library";
import type { Directory, OrganizationChange } from "./organizations";
import { modelsPage, type LinkedModelsView } from "./my-models";
import { openingSheet, openHref } from "./model-opening";
import { organizationMail, oneLine, confirmMail, EMAIL_SHAPE, invitationMail, resetMail, smtpMailer, type Mailer } from "./mailer";
import { INVITATION_DAYS, normalizeInviteEmail, type InvitationRole } from "./model-invitations";
import { handleIssuedSheetRecipient, handleIssuedSheetShareApi, parseIssuedSheetFormPost, type IssuedSheetShareRouteDeps } from "./issued-sheet-share-routes";
import { bindOAuthState, CONFIRM_LINK_HOURS, digest, digestSha512, hashPassword, issueEmailConfirmation, issuePasswordReset, pkcePair, randomToken, verifyPassword } from "./secrets";
import { exchangePkceCode, googleAuthorizeUrl, requestPasswordReset, signInWithPassword, signUpWithPassword, SupabaseAuthError, updatePassword, verifyTokenHash, type SupabaseUser } from "./supabase-auth";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, "..");
const SESSION_COOKIE = "mutinybim_session";
const OAUTH_BIND_COOKIE = "mutinybim_oauth_bind";
const SUPABASE_PKCE_COOKIE = "mutinybim_sb_pkce";
const SUPABASE_RECOVERY_COOKIE = "mutinybim_sb_recovery";
const SESSION_DAYS = 30;
const SESSION_TOUCH_MS = 5 * 60_000;
const PRE_AUTH_WS_BYTES = 64 * 1024;
const PRE_AUTH_WS_TIMEOUT_MS = 15_000;
/** After a linked sign-in, a password can be set without the old one for this long (the recovery path). */
const RECOVERY_WINDOW_MS = 10 * 60_000;

function safeDecodeUriComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Short, non-PII device/browser label derived from User-Agent for the active-sessions list. */
function browserLabel(req?: IncomingMessage): string {
  const ua = typeof req?.headers["user-agent"] === "string" ? req.headers["user-agent"] : "";
  if (!ua) return "Browser";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const osName = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Macintosh|Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return osName ? `${browser} on ${osName}` : browser;
}

/** Resolves the caller's IP for rate limiting, trusting Fly-Client-IP / X-Forwarded-For only behind a trusted proxy. */
function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fly = req.headers["fly-client-ip"];
    if (typeof fly === "string" && fly.trim() !== "") return fly.trim();
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string") {
      const first = forwarded.split(",")[0]?.trim();
      if (first) return first;
    }
  }
  return req.socket.remoteAddress ?? "?";
}

export type { HostedApprovalPage, HostedApprovalProvider, HostedApprovalTarget, HostedApprovalCard, HostedApprovalDetail, HostedApprovalSubmission } from "./hosted-approvals";
export type { ModelReview, ModelReviewProvider, ModelReviewTarget, ReviewDetail, ReviewProposal, ReviewAlternativeRequest, ReviewAlternativeResponse } from "./model-reviews";

/** Identity read from the app's existing native session, never from a request body. */
export interface VerifiedWebSession { readonly id: string; readonly userId: string }

export interface AppOptions<Models extends WebModels = ModelStore> {
  /** A prepared records backend, independent of the login provider. The app owns its lifetime. */
  readonly records?: (config: WebConfig) => Db;
  /** Run one HTTP request or socket message with its verified native session; null for other authentication. */
  readonly withVerifiedSession?: <T>(session: VerifiedWebSession | null, action: () => Promise<T>) => Promise<T>;
  /** A complete host storage bundle. Omit to retain the personal/self-hosted disk stores. */
  readonly storage?: WebStorageFactory<Models>;
  /** Optional reader for the signed-in person's published reviews of this exact model head. */
  readonly reviews?: ModelReviewProvider;
  /** Optional human checkpoints in the existing Approvals pages; absent in personal deployments. */
  readonly approvalProvider?: HostedApprovalProvider;
  /** Optional host contact list. Personal deployments have no invitation or signup routes. */
  readonly earlyAccess?: EarlyAccessProvider;
  /** Used by tests to answer the sign-in provider's addresses. */
  readonly fetchImpl?: Fetch;
  /** Skip the editor bundle (tests that only need accounts and sync). */
  readonly editor?: boolean;
  /** Used by tests to answer where an assistant's metadata address points. */
  readonly resolveHost?: (hostname: string) => Promise<readonly string[]>;
  /** How long an assistant's change waits on the approvals page inside its tool call (tests shorten it). */
  readonly approvalWaitMs?: number;
  /** How long an assistant's bim_apply_output works before it answers pending (tests shorten it; default from bim-mcp). */
  readonly applyAnswerMs?: number;
  /** On a restart, how long tool calls about to end may still answer for themselves (tests shorten it). */
  readonly restartGraceMs?: number;
  /** Where assistants' scripts run (tests pass a runner on this computer); default from the config. */
  readonly scripts?: HostedScripts;
  /** The key linked-host passes are kept under (tests); default MUTINYBIM_WEB_LINK_KEY. null: linked hosts off. */
  readonly calendar?: import("./booking-google").CalendarProvider | null;
  readonly linkKeys?: LinkKeys | null;
  /** Delivers the app's email (tests pass a recording mailer). Default: SMTP when MUTINYBIM_WEB_MAIL=smtp; null: none. */
  readonly mailer?: Mailer | null;
  /** Used by tests to swap out the child-process IFC reader for Propose changes. */
  readonly ifcProposalReader?: WebLinkedReader;
}

/**
 * Who makes presentation renders: the render machine when one is configured,
 * else (undefined) a render job on this machine, as before. A render machine
 * that can't be reached refuses the render in words unless the operator chose
 * MUTINYBIM_WEB_RENDER_FALLBACK=local: rendering here instead would load the
 * shared machine the render machine exists to spare, and hide the outage.
 */
export function renderMachineFor(
  config: Pick<WebConfig, "render">,
  log: (line: string) => void = (line) => console.warn(`[mutinybim-web] ${line}`),
  /** Tests shorten how long a stopped render machine is waited for. */
  client: Pick<RenderServiceClientOptions, "wakeMs"> = {},
): PresentationRenderer | undefined {
  const chosen = config.render;
  if (!chosen) return undefined;
  if ("issue" in chosen) {
    log(chosen.issue);
    return async () => {
      throw new RenderJobError(chosen.issue);
    };
  }
  return renderServiceRenderer({ ...client, url: chosen.url, secret: chosen.secret, fallback: chosen.fallback, ...(chosen.build ? { build: chosen.build } : {}), log });
}

/**
 * Sealed scripts on the script machine when one is configured, else
 * (undefined) in this machine's box, as before. A script machine that can't
 * be reached refuses the script in words unless the operator chose
 * MUTINYBIM_WEB_SCRIPT_FALLBACK=local: running here instead would load the
 * shared machine the script machine exists to spare, and hide the outage.
 */
export function scriptMachineFor(
  config: Pick<WebConfig, "scriptMachine" | "scripts">,
  /** This machine's own box: used only for MUTINYBIM_WEB_SCRIPT_FALLBACK=local. */
  local: () => Pick<ScriptSandbox, "runHere">,
  log: (line: string) => void = (line) => console.warn(`[mutinybim-web] ${line}`),
  /** Tests shorten how long a stopped script machine is waited for. */
  client: Pick<ScriptMachineClientOptions, "wakeMs"> = {},
): HostedScripts | undefined {
  const chosen = config.scriptMachine;
  if (!chosen || (config.scripts?.mode ?? "sealed") !== "sealed") return undefined;
  if ("issue" in chosen) {
    log(chosen.issue);
    return scriptMachineIssue(chosen.issue);
  }
  const box = chosen.fallback === "local" ? local() : null;
  const machine = scriptMachineRunner({ ...client, url: chosen.url, secret: chosen.secret, fallback: chosen.fallback, ...(box ? { local: { run: (request) => box.runHere(request) } } : {}), ...(chosen.build ? { build: chosen.build } : {}), log });
  return scriptMachineScripts(machine, { ...(config.scripts?.maxRunning ? { maxRunning: config.scripts.maxRunning } : {}) });
}

/** The scripts setting as a runner: the sealed box (default; on the script machine when one is set), off, or this computer's own runner (loopback servers only). */
function scriptsFor(config: WebConfig): { readonly scripts: HostedScripts; readonly dispose?: () => void } {
  const chosen = config.scripts ?? { mode: "sealed" };
  if (chosen.mode === "off") return { scripts: scriptsOff("Scripts are off on this server. Turn on a tool family with bim_enable_pack and use its tools, or run the script with the open-source kit on your own computer and send its output to bim_apply_output.") };
  if (chosen.mode === "local") {
    console.warn("[mutinybim-web] scripts run in plain local processes (MUTINYBIM_WEB_SCRIPTS=local): for one person's own computer only");
    const runner = new LocalScriptRunner({ repoRoot: path.resolve(APP_DIR, "../..") });
    return { scripts: localScripts(runner), dispose: () => runner.dispose() };
  }
  const box = () => new ScriptSandbox({ runnerDir: chosen.runnerDir ?? DEFAULT_RUNNER_DIR, workDir: path.join(os.tmpdir(), "mutinybim-script-requests"), holdMemory: () => childMemory.take(CHILD_SHARES.script), ...(chosen.maxRunning ? { maxRunning: chosen.maxRunning } : {}) });
  return { scripts: scriptMachineFor(config, box) ?? sealedScripts(box()) };
}

export interface App<Models extends WebModels = ModelStore> {
  readonly server: Server;
  readonly db: Db;
  readonly models: Models;
  listen(): Promise<void>;
  /** Waits for work the app finished after replying, such as sending email. */
  settled(): Promise<void>;
  close(): Promise<void>;
}

class Refusal extends Error {
  constructor(readonly status: number, readonly words: string) {
    super(words);
  }
}

/** Main has no branch parameter. A damaged link must not silently open a different model. */
function modelLinkBranch(url: URL): string | null {
  const branches = url.searchParams.getAll("branch");
  if (!branches.length) return null;
  const [branch] = branches;
  if (branches.length !== 1 || !branch?.trim()) {
    throw new Refusal(400, "This link needs a single branch. Open the model and choose the branch again.");
  }
  return branch;
}

/** An opened stored file, or a refusal saying the file store isn't answering (the failure is logged, never shown). */
function openedOrRefuse<T>(opened: Result<T, ObjectStoreError>, fileId: string): T {
  if (opened.ok) return opened.value;
  const { error } = opened;
  console.error("[mutinybim-web] a stored file couldn't be opened", {
    fileId, error: error._tag, ...(error._tag === "ObjectStoreUnavailable" ? { operation: error.operation, backend: error.backend, detail: error.detail } : {}),
  });
  throw new Refusal(503, "The file store isn't answering right now. Try the download again in a minute.");
}

/** RFC 8187 attr-char excludes these four characters left by encodeURIComponent. */
function uploadAttachment(name: string): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
  return "attachment; filename*=UTF-8''" + encoded;
}

/** Send an opened stored file as a private download. Its stream is cancelled when the response can't start. */
async function sendStored(res: ServerResponse, stored: StoredObject, headers: Record<string, string>, status = 200): Promise<void> {
  try {
    res.writeHead(status, { "content-length": String(stored.info.sizeBytes), "cache-control": "private, no-store", "x-content-type-options": "nosniff", ...headers });
  } catch (error) {
    await stored.body.cancel().catch(() => undefined);
    throw error;
  }
  // SAFETY: Node's web ReadableStream and the DOM lib's are the same runtime class; TypeScript sees two declarations.
  const body = Readable.fromWeb(stored.body as NodeReadableStream<Uint8Array>);
  // Someone cancelling a download isn't an error.
  await pipeline(body, res).catch((err: unknown) => {
    if (errorCode(err) !== "ERR_STREAM_PREMATURE_CLOSE") throw err;
  });
}

function send(res: ServerResponse, status: number, type: string, body: string | Uint8Array, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", ...headers });
  res.end(body);
}

function html(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}, uploadOrigin?: string): void {
  // Allow an explicitly configured local development bucket on upload pages only.
  const local = uploadOrigin && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/.test(uploadOrigin) ? " " + uploadOrigin : "";
  // connect-src has blob: because the 3D view fetches the pictures inside a GLB from blob addresses. Without it they turn plain white.
  send(res, status, "text/html; charset=utf-8", body, {
    "content-security-policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: ws: wss: https:" + local + "; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https:",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    ...headers,
  });
}

function uploadPage(url: URL) {
  const raw = url.searchParams.get("page");
  return raw && /^[0-9]{1,6}$/.test(raw) ? Number(raw) : 0;
}

const compress = promisify(gzip);

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, "application/json", JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(303, { location, "cache-control": "no-store", ...headers });
  res.end();
}

function cookies(req: IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const key = part.slice(0, at).trim();
    const raw = part.slice(at + 1).trim();
    out.set(key, safeDecodeUriComponent(raw) ?? raw);
  }
  return out;
}

async function readBody(req: IncomingMessage, limit = BODY_LIMIT): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > limit) throw new Refusal(413, "That form was too large.");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function submittedPolicy(value: string | null) {
  if (value !== null) {
    try {
      const result = rolePolicy.nullable().safeParse(JSON.parse(value));
      if (result.success) return result.data;
    } catch { /* Invalid form data */ }
  }
  throw new Refusal(400, "Reload the organization and review its role settings.");
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new URLSearchParams(await readBody(req));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const text = await readBody(req);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    console.error("[mutinybim-web] a JSON body didn't parse");
    return null;
  }
}

/** The `scheme` of a small JSON body (the editor's theme toggle), or null. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const parsed = await readJsonBody(req);
  return typeof parsed === "object" && parsed !== null && "scheme" in parsed ? parsed.scheme : null;
}

/** The path of the page a form was posted from, when it was this app. */
function refererPath(req: IncomingMessage): string | null {
  const referer = req.headers.referer;
  if (!referer) return null;
  try {
    const url = new URL(referer);
    return url.host === req.headers.host ? url.pathname + url.search : null;
  } catch (err) {
    console.error("[mutinybim-web] the referer wasn't an address", { err });
    return null;
  }
}

/** Only addresses inside this app may be a return target (no open redirect). */
function safeReturn(value: string | null | undefined, fallback = "/models"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || /[^!-~]|\\/.test(value)) return fallback;
  return value;
}

/**
 * For pages whose address holds a one-time token: the Referer header carries only
 * this app's origin, never the path with the token, even to this site. Not
 * "no-referrer", which makes browsers send `Origin: null` on the page's own form
 * posts, so the same-site check would refuse them.
 */
const TOKEN_PAGE = { "referrer-policy": "strict-origin" } as const;

/**
 * #2390: a saved version's summary. Not kept by the browser or any cache, not
 * indexed, and its address never leaves this site in a Referer header.
 * "same-origin" rather than "no-referrer" so the page's own Log out form keeps
 * its Origin header (see TOKEN_PAGE).
 */
const SAVED_VERSION_PAGE = { "cache-control": "private, no-store", "referrer-policy": "same-origin", "x-robots-tag": "noindex, nofollow" } as const;

/** An error's code or name, for logs that must not repeat its message. */
function errorCode(err: unknown): string {
  if (err instanceof Error) return "code" in err && (typeof err.code === "string" || typeof err.code === "number") ? String(err.code) : err.name;
  return typeof err;
}

/** Relay access outlives most meetings. The editor asks again before it runs out. */
const MEETING_RELAY_MS = 2 * 60 * 60_000;
/** A guest's page asks again when this runs out. */
const GUEST_RELAY_MS = 30 * 60_000;
/** What a guest may have sent that hasn't been read yet, while their building is being made. */
const GUEST_WAITING = { messages: 400, chars: 512 * 1024 };
/** A guest whose line is this far behind is let go: what they are owed is kept in memory until they take it. */
const GUEST_BEHIND_BYTES = 32 * 1024 * 1024;

/**
 * Sent many times a minute, and it changes nothing saved, so it isn't worth reading the accounts for each one.
 * Taking away someone's access or session closes their connection at once, which ends these too.
 */
function routine(message: ClientMessage): boolean {
  return message.type === "heartbeat" || message.type === "presence" ||
    (message.type === "meeting" && (message.act.kind === "signal" || message.act.kind === "flags"));
}

/** Per-address attempt counter for sign-in forms (resets each window). */
class Throttle {
  private readonly hits = new Map<string, { count: number; until: number }>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}
  allow(key: string, count = 1): boolean {
    if (count > this.limit) return false;
    const nowMs = Date.now();
    const entry = this.hits.get(key);
    if (!entry || entry.until < nowMs) {
      this.hits.set(key, { count, until: nowMs + this.windowMs });
      return true;
    }
    if (entry.count + count > this.limit) return false;
    entry.count += count;
    return true;
  }
}

export function createApp(config: WebConfig, options?: AppOptions): App;
export function createApp<Models extends WebModels>(config: WebConfig, options: AppOptions<Models> & { readonly storage: WebStorageFactory<Models> }): App<Models>;
export function createApp(config: WebConfig, options: AppOptions<WebModels> = {}): App<WebModels> {
  // Embedders can supply a WebConfig directly without going through readConfig.
  if (config.scripts?.mode === "local") config = { ...config, host: localScriptHost(config.host, config.origin) };
  installFirstPartyAddOns();
  const db: Db = options.records !== undefined ? options.records(config) : config.supabase?.secretKey
    ? openSupabaseStore({ url: config.supabase.url, secretKey: config.supabase.secretKey, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
    : openDb(path.join(config.dataDir, "accounts.sqlite"));
  let storage: WebStorage | undefined;
  try {
    storage = (options.storage === undefined ? createLocalWebStorage : options.storage)({ config, db });
    return buildApp(config, options, db, storage);
  } catch (err) {
    void closeStorage(db, storage).catch((problem: unknown) =>
      console.error("[mutinybim-web] startup cleanup failed", { code: errorCode(problem) }));
    throw err;
  }
}

async function closeStorage(db: Db, storage?: WebStorage): Promise<void> {
  try { if (storage) await storage.close(); }
  finally { await db.close(); }
}

function buildApp(config: WebConfig, options: AppOptions<WebModels>, db: Db, storage: WebStorage): App<WebModels> {
  const reviews = options.reviews;
  let closing: Promise<void> | undefined;
  // Closing a transport cannot cancel work already admitted to the backend.
  const roomStudy = configuredRoomStudy();
  const inFlight = new Set<Promise<unknown>>();
  function track(work: Promise<unknown>): void {
    inFlight.add(work);
    const done = () => { inFlight.delete(work); };
    void work.then(done, done);
  }
  const { models, creator, files: fileStore, library: libraryAssetStore, uploads, content, ifc, pictures, figures } = storage;
  const sharedFork = creator.forkShared?.bind(creator);
  const listForks = async (userId: string) => sharedFork && db.forks ? db.forks.list(userId).catch(() => {
    // Losing the optional copy controls must not hide models or prevent unsharing.
    console.error("[mutinybim-web] fork permissions unavailable");
    return null;
  }) : null;
  const templates = db.markTemplate && creator.fromTemplate && creator.template
    ? { start: creator.fromTemplate.bind(creator), save: creator.template.bind(creator) } : undefined;
  // The sample's own files are the same in every copy, so none is kept per model. Any other is this model's own upload.
  const meshFiles: ModelMeshFiles = async (modelId, digest) => showcaseMeshFile(digest) ?? await content?.read(modelId, digest) ?? null;
  const meshFileAsks = new Throttle(MESH_FILE_READS.perMinute, 60_000), meshFileReads = new MeshFileReads();
  const guestFileAsks = new Throttle(GUEST_FILE_READS.guest.perMinute, 60_000), guestFileReads = new MeshFileReads(GUEST_FILE_READS.guest.atOnce);
  const linkFileAsks = new Throttle(GUEST_FILE_READS.link.perMinute, 60_000), linkFileReads = new MeshFileReads(GUEST_FILE_READS.link.atOnce);
  const bucketTests = new Throttle(6, 60_000);
  const planCuts = new Throttle(30, 60_000);
  const folderChanges = new Throttle(60, 60_000);
  const fileUploads = new Throttle(30, 60_000);
  const proposalStarts = new Throttle(20, 60_000);
  const proposalSource = ifc?.proposalSource;
  const importLandDeps = models.importLandDeps?.bind(models);
  const hostedImportMeshes = content ? importMeshFiles({ content, db, accountQuota: Boolean(uploads) }) : undefined;
  const proposals = proposalSource && importLandDeps
    ? new WebProposals({
        source: (modelId, referenceId) => proposalSource(modelId, referenceId),
        mainHead: (modelId) => models.head(modelId),
        landDeps: (modelId) => {
          const deps = importLandDeps(modelId);
          if (!hostedImportMeshes) {
            const { meshFiles: _omitted, ...withoutMeshes } = deps;
            return withoutMeshes;
          }
          return deps.meshFiles ? deps : { ...deps, meshFiles: hostedImportMeshes };
        },
        ...(options.ifcProposalReader ? { read: options.ifcProposalReader } : {}),
      })
    : null;
  const meetingRelays = new Throttle(20, 10 * 60_000);
  const libraryWrites = new Throttle(60, 60_000);
  const libraryUploads = new Throttle(12, 60_000);
  const siteContextHandler = createSiteContextHandler();
  const assistantPermissions = new AssistantPermissions(path.join(config.dataDir, "assistant-permissions.sqlite"));
  const permissionProposals = new PermissionProposals(assistantPermissions);
  const showcases = new Showcases(path.join(config.dataDir, "showcases.sqlite"), db);
  const releaseWrites = new Throttle(6, 60_000);
  const releaseReads = new Throttle(120, 60_000);
  const releaseFeeds = new Throttle(24, 60_000);
  const guestLinks = new GuestLinks(db, models);
  const guestRelays = new Throttle(6, 10 * 60_000);
  const sheetShareLimit = new Throttle(60, 60 * 60_000);
  /** Joining again makes a new guest, so everyone on one link is counted together too: its six places in the meeting, a few times each. */
  const linkRelays = new Throttle(24, 10 * 60_000);
  const joins = new Throttle(60, 60_000);
  const starts = new Throttle(12, 60_000);
  const throttle = new Throttle(20, 10 * 60_000);
  const mailer = options.mailer !== undefined ? options.mailer : config.mail ? smtpMailer(config.mail) : null;
  // A few reset emails per address per hour, so nobody can flood an inbox or keep replacing its link.
  const resetMailLimit = new Throttle(3, 60 * 60_000);
  // The same for confirmation emails, which a signed-in person asks for about their own address.
  const confirmMailLimit = new Throttle(3, 60 * 60_000);
  // Invitations: a cap per sender on making them, and per invited address on emailing them.
  const inviteLimit = new Throttle(30, 60 * 60_000);
  const inviteMailLimit = new Throttle(3, 60 * 60_000);
  const afterReply = new Set<Promise<void>>();
  const ipOf = (req: IncomingMessage): string => clientIp(req, Boolean(config.trustProxy));
  const syncUrl = `${config.origin.replace(/^http/, "ws")}/sync`;
  const summaryOf = async (modelId: string) => models.summaryOf ? models.summaryOf(modelId) : summarize(await models.head(modelId));
  const upstreamFor = (userId: string, copyId?: string) =>
    forkUpdates(db, userId, async id => (await summaryOf(id)).revision, copyId);
  const revisionOf = async (baseModelId: string, modelId: string) => models.revisionOf
    ? models.revisionOf(baseModelId, modelId) : (await models.headFor(baseModelId, modelId))?.revision ?? null;
  const bookingReads = new Throttle(90,60_000);
  const bookingWrites = new Throttle(6,10*60_000);
  const bookings = new Bookings({
    file:path.join(config.dataDir,"bookings.sqlite"), records:db, models, meshes:meshFiles, revision:revisionOf,
    keys:options.linkKeys !== undefined ? options.linkKeys : readLinkKeys(),
    calendar: options.calendar === undefined ? googleCalendar(config.origin,options.fetchImpl) : options.calendar, origin:config.origin, direct:!config.meetingIce,
    async join(link,name,ticket,until) {
      const { model,base,owner } = link;
      const present = () => [...live.get(base) ?? []].find(c => c.modelId === model && c.active && c.userId === owner &&
        c.auth.kind === "session" && c.hub.inMeeting?.(c.connectionId));
      const host = present();
      if (!host) throw new BookingError(409,"Your host hasn’t entered Mutiny Meet yet. Try joining in a moment.");
      const result = await guestLinks.scheduled({model,base,owner,hub:host.hub,body:{}},name,
        {ticket,until,allowed:() => !!present() && bookings.admits(link.id,model,ticket)});
      if ("error" in result) throw new BookingError(result.status,result.error);
      return result;
    },
  });
  const releaseActions = showcaseActions({ bookings, origin: config.origin, db, models, revisionOf, fileStore, meshFiles,
    releases: showcases, allowSave: (id) => releaseWrites.allow(id) });
  const canReviewPlan = async (personId: string, modelId: string): Promise<boolean> => {
    const baseId = baseModelOf(modelId);
    const found = await db.accessTo(personId, baseId);
    return Boolean(found && (await models.copyAdmission(baseId, modelId, personId, found.access !== "view"))?.canWrite);
  };
  // #1401: compare with the exact model or branch the plan changes; later work that touches none of its ids leaves it approvable.
  const planStanding = async (review: ApprovalPlanEvidence, modelId: string): Promise<ApprovalStanding> => {
    const baseModelId = baseModelOf(modelId);
    return approvalStanding(review, modelId, await models.headFor(baseModelId, modelId),
      async (revision) => await models.changesSinceOn?.(baseModelId, modelId, revision) ?? null);
  };
  const approvals = new ApprovalBook(db, canReviewPlan, planStanding);
  // Whoever asked for it in a meeting, and everyone it is shown to there, hears the answer from here. The assistant may never ask for it.
  approvals.setAnswered((item, saved) => void models.openHub?.(item.modelId).then((hub) => hub?.approvalAnswered(item.id, saved))
    .catch((err: unknown) => console.error("[mutinybim-web] the meeting couldn't be told of an answer", { id: item.id, err })));
  const notePublication = new NotePublication(db, models);
  const linkedHosts = createLinkedHosts({ config, db, keys: options.linkKeys !== undefined ? options.linkKeys : readLinkKeys(), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
  const assistantAuth: AssistantAuthOptions = { origin: config.origin, families: TOOL_FAMILIES, db, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}) };

  const editor: EditorDemo | null =
    options.editor === false
      ? null
      : createEditorDemo({
          ...hostedEditorInputs,
          outDir: process.env.MUTINYBIM_WEB_BUILD ?? path.join(config.dataDir, "editor-build"),
          // The image's sources never change: don't stat every input on each editor request.
          watchSources: process.env.NODE_ENV !== "production",
          mainModelId: async () => "unused",
          authority: async () => ({ error: "Open the model from My models." }),
        });

  const scripts = new Map<string, Promise<string>>();
  const bundleClient = (name: "my-models" | "settings" | "uploads" | "showcase-cover"): Promise<string> => {
    const script = scripts.get(name) ?? build({ entryPoints: [path.join(APP_DIR, `client/${name}.ts`)], bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", minify: true, logLevel: "silent" })
      .then((r) => r.outputFiles[0]?.text ?? "")
      .catch((err: unknown) => {
        scripts.delete(name);
        throw err;
      });
    scripts.set(name, script);
    return script;
  };

  let appCss: Promise<string> | null = null;
  const bundleCss = (): Promise<string> => {
    const from = path.join(APP_DIR, "styles/app.css");
    appCss ??= Promise.all([readFile(from, "utf8"), import("@tailwindcss/postcss")])
      .then(([source, { default: tailwind }]) => postcss([tailwind({ base: APP_DIR })]).process(source, { from }))
      .then((r) => r.css)
      .catch((err: unknown) => {
        appCss = null;
        throw err;
      });
    return appCss;
  };

  const sessionTouchAt = new Map<string, number>();
  const touchSessionIfStale = (tokenHash: string): void => {
    const nowMs = Date.now();
    const last = sessionTouchAt.get(tokenHash);
    if (last !== undefined && nowMs - last < SESSION_TOUCH_MS) return;
    sessionTouchAt.set(tokenHash, nowMs);
    if (sessionTouchAt.size > 4096) sessionTouchAt.clear();
    track(db.touchSession(tokenHash).catch(() => {}));
  };

  const sessionToken = (req: IncomingMessage): string | null => cookies(req).get(SESSION_COOKIE) ?? null;
  const sessionUser = async (req: IncomingMessage): Promise<UserRow | null> => {
    const token = sessionToken(req);
    if (!token) return null;
    const hash = digest(token);
    const person = await db.userBySession(hash);
    if (person) touchSessionIfStale(hash);
    return person;
  };
  /** True when this session came from a linked sign-in in the last few minutes (setting a password needs no old one then). */
  const recentProviderSignIn = async (req: IncomingMessage): Promise<boolean> => {
    const token = sessionToken(req);
    const info = token ? await db.session(digest(token)) : null;
    return Boolean(info && info.via !== "password" && info.via !== "reset" && Date.now() - Date.parse(info.created_at) < RECOVERY_WINDOW_MS);
  };

  const makeCookie = (name: string, value: string, maxAgeS: number, cookiePath = "/"): string =>
    `${name}=${encodeURIComponent(value)}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${config.secure ? "; Secure" : ""}`;

  const sessionCookie = (token: string, maxAgeS: number): string => makeCookie(SESSION_COOKIE, token, maxAgeS, "/");

  const startSession = async (userId: string, via: string, req?: IncomingMessage): Promise<string> => {
    const token = randomToken();
    const hash = digest(token);
    await db.createSession(hash, userId, new Date(Date.now() + SESSION_DAYS * 86_400_000), via, { label: browserLabel(req) });
    sessionTouchAt.set(hash, Date.now());
    return sessionCookie(token, SESSION_DAYS * 86_400);
  };

  /**
   * Ensures a Supabase Auth user has a matching local user + identity row.
   * An existing account is attached by email only when this sign-in came
   * through Google and Google reported the address verified. Supabase marks
   * every address confirmed when its "Confirm email" setting is off, so a
   * password sign-up proves nothing. An emailed link isn't enough either: the
   * Supabase user behind it may carry a password someone else chose. For the
   * same reason the Supabase user must sign in only through Google: Supabase
   * merges a Google sign-in into an existing Supabase user with that address,
   * which may already hold someone else's password.
   */
  async function syncSupabaseUser(sbUser: SupabaseUser, options?: { readonly allowCreate?: boolean; readonly provenBy?: "google" }): Promise<{ readonly user: UserRow; readonly created: boolean } | "email_in_use" | null> {
    const isGoogle = sbUser.providers.includes("google");
    const byIdentity = await db.userByIdentity("supabase", sbUser.id);
    if (byIdentity) {
      if (isGoogle) await db.linkIdentity("google", sbUser.id, byIdentity.id);
      return { user: byIdentity, created: false };
    }
    const byEmail = await db.userByEmail(sbUser.email);
    let created = false;
    if (byEmail) {
      if (options?.provenBy !== "google" || !sbUser.emailConfirmed || !sbUser.googleVerifiedEmail) {
        console.warn("[mutinybim-web] a supabase sign-in used an existing account's email; not attached", { userId: byEmail.id });
        return "email_in_use";
      }
      await db.linkIdentity("supabase", sbUser.id, byEmail.id);
    } else {
      if (options?.allowCreate === false || !config.signupOpen) return null;
      created = await db.createSupabaseUser({ id: sbUser.id, email: sbUser.email, displayName: sbUser.displayName });
    }
    // A duplicate insert can lose to a different binding. Only the stored
    // subject owner can receive this session or its Google sign-in marker.
    const linked = await db.userByIdentity("supabase", sbUser.id);
    if (!linked || linked.id !== (byEmail?.id ?? sbUser.id)) return "email_in_use";
    if (isGoogle) await db.linkIdentity("google", sbUser.id, linked.id);
    if (created) console.log("[mutinybim-web] account synced from supabase", { userId: linked.id, google: isGoogle });
    return { user: linked, created };
  }

  /** A form post or cookie-authenticated WebSocket upgrade must come from this app's own origin. */
  const sameOrigin = (req: IncomingMessage): boolean => {
    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite !== undefined && fetchSite !== "same-origin") return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    if (origin === config.origin) return true;
    const host = req.headers.host;
    if (!host) return false;
    return origin === `${config.secure ? "https" : "http"}://${host}`;
  };

  const NOT_YOURS = "That model isn't in your account or shared with you. It may have been deleted, or its owner stopped sharing it.";
  // The same words whether the file never existed or its model isn't the person's to see.
  const FORK_FILES_DONT_FIT = uploads
    ? "The imported shapes in this model don't fit in your storage, so no copy was made. Settings, Storage shows what is using it."
    : "This server has no room for the imported shapes in this model, so no copy was made. Ask whoever runs it to free some space.";
  /** A deleted model stays deleted when what it kept can't be removed. */
  const freeContent = async (modelId: string) => content?.remove(modelId)
    .catch((err: unknown) => console.error("[mutinybim-web] a deleted model's imported shapes are still in storage", { modelId, err }));
  const NO_FILE = "That file isn't here. It may have been deleted with its model, or the model is no longer shared with you.";
  /** A model the person owns or that was shared with them. */
  async function copyExportAccess(personId: string, modelId: string) {
    const baseId = parseBranchModelId(modelId)?.baseModelId;
    if (!baseId) return null;
    const found = await db.accessTo(personId, baseId);
    return found ? models.copyAdmission(baseId, modelId, personId, found.access !== "view") : null;
  }

  /** A share can outlive a signed-out browser. Verify both after storage I/O. */
  async function liveFileGrant<T>(req: IncomingMessage, user: UserRow, lookup: Promise<T>): Promise<T | null> {
    const grant = await lookup;
    return grant && (await sessionUser(req))?.id === user.id ? grant : null;
  }

  /** Recheck the grant after bucket I/O, immediately before releasing a bearer URL. */
  async function redirectDownload(res: ServerResponse, fileId: string, key: string, name: string, contentType: string,
    stillAllowed: () => Promise<boolean>, expectedBytes?: number): Promise<void> {
    const store = fileStore.remoteDownloads;
    if (!store?.signReadUrl) throw new Refusal(503, "This store cannot sign download links.");
    const info = openedOrRefuse(await store.head(key), fileId);
    if (!info || (expectedBytes !== undefined && info.sizeBytes !== expectedBytes)) throw new Refusal(404, NO_FILE);
    const url = openedOrRefuse(await store.signReadUrl(key, { expiresInSeconds: 300, downloadName: name, contentType }), fileId);
    if (!await stillAllowed()) throw new Refusal(404, NO_FILE);
    res.writeHead(302, { location: url, "cache-control": "private, no-store", "referrer-policy": "no-referrer" });
    res.end();
  }

  /**
   * Who is asking for a stored file: the browser's signed-in person, or the
   * person behind an assistant's or CLI's bearer token, so an assistant can
   * fetch the `download_url` its own export returned. A bearer request never
   * falls back to the browser's cookie. A CLI grant reaches only the one model
   * or copy it names (a copy grant only a proposal or private copy, as its
   * tools do); a `models` grant reaches what its person can open. `current`
   * rechecks the session or grant after storage I/O, immediately before bytes
   * or a signed link leave the app.
   */
  interface FileReader {
    readonly person: UserRow;
    readonly exportsOnly: boolean;
    readonly reaches: (modelId: string, copyRole?: string) => boolean;
    readonly current: () => Promise<boolean>;
  }
  async function fileReader(req: IncomingMessage, user: UserRow | null): Promise<FileReader | "refused" | null> {
    // Only a bearer token is an assistant's. A browser behind a proxy's Basic sign-in still uses its cookie.
    const bearer = req.headers.authorization;
    if (bearer === undefined || !/^bearer(?:\s|$)/i.test(bearer)) {
      return user ? { person: user, exportsOnly: false, reaches: () => true, current: async () => (await sessionUser(req))?.id === user.id } : null;
    }
    // Scoped stores verify the browser session only; they take no bearer here, as uploads take none.
    const signed = options.withVerifiedSession ? null : await verifyAccessToken(bearer, assistantAuth);
    if (!signed) return "refused";
    const { cli } = signed;
    return {
      person: signed.user, exportsOnly: true,
      reaches: (modelId, copyRole) => !cli || (cli.target === modelId &&
        (cli.kind !== "branch" || copyRole === "proposal" || copyRole === "private_option")),
      current: async () => {
        const now = await verifyAccessToken(bearer, assistantAuth);
        return now?.grantId === signed.grantId && now.scope === signed.scope && now.user.id === signed.user.id;
      },
    };
  }

  /** A stored file's download (`/files/<id>`, its issue manifest, or a copy's export): true when this request was one. */
  async function serveStoredFile(req: IncomingMessage, res: ServerResponse, pathname: string, user: UserRow | null): Promise<boolean> {
    if (req.method !== "GET") return false;
    const copyFileRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/files\/copy\/([A-Za-z0-9_-]{1,64})\/(f-[0-9a-f]{32})$/);
    const fileRoute = copyFileRoute ? null : pathname.match(/^\/files\/(f-[0-9a-f]{32})(\/manifest)?$/);
    if (!copyFileRoute && !fileRoute) return false;
    const reader = await fileReader(req, user);
    if (reader === null) return false;
    if (reader === "refused") {
      res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store", "www-authenticate": 'Bearer error="invalid_token"' });
      res.end(JSON.stringify({ error: "This server did not accept that access token. It may have expired or been revoked. Reconnect the assistant, then fetch the link again." }));
      return true;
    }
    const person = reader.person;
    if (copyFileRoute?.[1] && copyFileRoute[2] && copyFileRoute[3]) {
      const scope = `${copyFileRoute[1]}~${copyFileRoute[2]}`;
      const readable = async () => {
        const copy = await copyExportAccess(person.id, scope);
        return Boolean(copy && reader.reaches(scope, copy.role));
      };
      if (!await readable()) throw new Refusal(404, NO_FILE);
      const file = await fileStore.copyExport(scope, copyFileRoute[3]);
      if (!file || (reader.exportsOnly && !isBearerExport(file.kind, file.content_type))) throw new Refusal(404, NO_FILE);
      const stillAllowed = async () => await readable() && await reader.current();
      if (fileStore.remoteDownloads?.signReadUrl) {
        await redirectDownload(res, file.id, file.storage_key, file.download_name, file.content_type, stillAllowed, file.size_bytes);
        return true;
      }
      const stored = openedOrRefuse(await fileStore.open(file), file.id);
      if (!stored) throw new Refusal(404, NO_FILE);
      let sendable = false;
      try {
        // Checked again after opening: access can change while the file opens.
        sendable = stored.info.sizeBytes === file.size_bytes && await stillAllowed();
      } finally {
        if (!sendable) await stored.body.cancel().catch(() => undefined);
      }
      if (!sendable) throw new Refusal(404, NO_FILE);
      await sendStored(res, stored, {
        "content-type": file.content_type,
        "content-disposition": `attachment; filename="${file.download_name}"`,
        etag: `"${file.sha256}"`,
      });
      return true;
    }
    if (!fileRoute?.[1]) return false;
    const file = await db.files.byId(fileRoute[1]);
    // A model export grant does not include printed sets, issued sets or their manifests.
    if (reader.exportsOnly && (!file || !isBearerExport(file.kind, file.content_type))) throw new Refusal(404, NO_FILE);
    const found = file && reader.reaches(file.model_id) ? await db.accessTo(person.id, file.model_id) : null;
    if (!file || !found) throw new Refusal(404, NO_FILE);
    const manifest = Boolean(fileRoute[2]);
    if (manifest && (file.kind !== "issued_set" || !/\/issues\/[^/]+\/[^/]+\.pdf$/.test(file.storage_key))) {
      throw new Refusal(404, NO_FILE);
    }
    const key = manifest ? file.storage_key.replace(/[^/]+$/, "manifest.json") : file.storage_key;
    const name = manifest ? "manifest.json" : downloadName(found.model.name, file);
    const contentType = manifest ? "application/json" : file.content_type;
    const stillAllowed = async () => Boolean(await db.accessTo(person.id, file.model_id)) && await reader.current();
    if (fileStore.remoteDownloads?.signReadUrl) {
      await redirectDownload(res, file.id, key, name, contentType, stillAllowed);
      return true;
    }
    const stored = openedOrRefuse(await fileStore.open({ storage_key: key }), file.id);
    if (!stored) {
      console.error("[mutinybim-web] a listed file's contents are missing from storage", { fileId: file.id, modelId: file.model_id });
      throw new Refusal(404, "That file's contents are no longer stored on this server. Print or issue the set again.");
    }
    // A share, session or grant may have changed while the file opened.
    let sendable = false;
    try { sendable = await stillAllowed(); }
    finally { if (!sendable) await stored.body.cancel().catch(() => undefined); }
    if (!sendable) throw new Refusal(404, NO_FILE);
    await sendStored(res, stored, {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${name}"`,
    });
    return true;
  }

  const reachableModel = async (user: UserRow, modelId: string): Promise<{ readonly model: ModelRow; readonly access: ModelAccess }> => {
    const found = await db.accessTo(user.id, modelId);
    if (!found) throw new Refusal(404, NOT_YOURS);
    return found;
  };

  async function reviewRevision(user: UserRow, modelId: string, branch: string | null): Promise<number> {
    const { model, access } = await reachableModel(user, modelId);
    const requested = branch === null ? model.id : `${model.id}~${branch}`;
    if (branch !== null && (!parseBranchModelId(requested) ||
        !await models.copyAdmission(model.id, requested, user.id, access !== "view"))) {
      throw new Refusal(404, NOT_YOURS);
    }
    const revision = await revisionOf(model.id, requested);
    if (revision === null) throw new Refusal(404, NOT_YOURS);
    return revision;
  }

  /** Renaming, deleting and managing existing access are the owner's alone. */
  const ownModel = async (user: UserRow, modelId: string): Promise<ModelRow> => {
    const found = await reachableModel(user, modelId);
    if (found.access !== "owner") throw new Refusal(403, `Only the owner can do that. You can ${found.access === "edit" ? "edit" : "view"} “${found.model.name}”.`);
    return found.model;
  };

  const providerOf = (id: string): OAuthProviderConfig => {
    const provider = config.providers.find((p) => p.id === id);
    if (!provider) throw new Refusal(404, "That way of signing in isn't set up on this server.");
    return provider;
  };

  const callbackUri = (provider: OAuthProviderConfig) => `${config.origin}/auth/${provider.id}/callback`;
  const supabaseCallbackUri = () => `${config.origin}/auth/supabase/callback`;

  const linkedProviderOf = (id: string): LinkedProvider => {
    const provider = linkedHosts.provider(id);
    if (!provider) throw new Refusal(404, "Projects from that sign-in aren't set up on this server.");
    return provider;
  };

  /** Right after a sign-in with a linked host, once: offer to show its models too (or go straight on). */
  const afterSignIn = async (userId: string, provider: OAuthProviderConfig, returnTo: string): Promise<string> => {
    const host = linkedHosts.provider(provider.id);
    if (!host || (await db.linkedGrant(userId, host.id)) || (await db.linkedOfferAnswered(userId, host.id))) return returnTo;
    return `/auth/${host.id}/models/offer?return_to=${encodeURIComponent(returnTo)}`;
  };

  /** The linked hosts' sections on My models: for each host this person signs in with (or already linked). */
  async function linkedModelsView(user: UserRow, fresh: boolean): Promise<LinkedModelsView> {
    const mine = await db.identitiesOf(user.id);
    const eligible: LinkedProvider[] = [];
    for (const p of linkedHosts.providers) {
      if (mine.includes(p.id) || (await db.linkedGrant(user.id, p.id))) eligible.push(p);
    }
    const sections = await Promise.all(eligible.map((p) => linkedHosts.view(user, p, { fresh })));
    const keyMissing = linkedHosts.keyMissing ? config.providers.filter((p) => p.models && mine.includes(p.id)) : [];
    const emailDomain = user.email.split("@")[1]?.toLowerCase() ?? "";
    const linkPrompts: OAuthProviderConfig[] = [];
    if (emailDomain) {
      for (const p of config.providers) {
        if (!p.domains?.includes(emailDomain) || mine.includes(p.id)) continue;
        if (await db.linkedOfferAnswered(user.id, `link-prompt:${p.id}`)) continue;
        linkPrompts.push(p);
      }
    }
    return { sections, keyMissing, linkPrompts };
  }

  async function linkedSwitches(user: UserRow): Promise<{ readonly provider: LinkedProvider; readonly state: LinkedSwitch }[]> {
    return Promise.all(
      linkedHosts.providers.map(async (provider) => {
        const grant = await db.linkedGrant(user.id, provider.id);
        return { provider, state: !grant ? "off" : grant.state === "reconnect" ? "reconnect" : "on" };
      }),
    );
  }

  async function modelLimit(owner: string, directory?: Directory): Promise<number | null> {
    if (!directory && config.unlimitedModelOrganizations?.size && !config.unlimitedModelOwners?.has(owner)) {
      directory = await db.organizations.read(owner);
    }
    return accountModelLimit(config, owner, directory);
  }

  async function modelsView(user: UserRow, flash: Flash | null, status = 200, fresh = false, response?: string | null, start?: string | null): Promise<{ status: number; body: string }> {
    const [own, shared, linked, pending, inbox, invitations, usage, early, directory, permissions, requests, companies, incoming] = await Promise.all([
      db.modelsOf(user.id), db.sharedWith(user.id), linkedModelsView(user, fresh), db.pendingCreations(user.id), db.transfers.inbox(user.id),
      // Invitations wait for a confirmed address: until then the account may not be the inbox's owner.
      user.email_confirmed_at ? db.invitations.inbox(user.email) : Promise.resolve([]),
      uploads?.usage(user.id),
      invitationStatus(options.earlyAccess, user.id),
      db.organizations.read(user.id),
      listForks(user.id), sharedFork ? forkRequestsFor(db, user.id) : null, db.companyModels.list(user.id),
      sharedFork ? db.companyModels.requests(user.id) : [],
    ]);
    const offer = early?.state === "invite" && (user.email_confirmed_at || mailer) ? options.earlyAccess?.offer : undefined;
    let notice: Flash = null;
    if (response === "later" && early?.state === "later") notice = { kind: "ok", text: "We’ll show the invitation again in two weeks. You can join sooner in Settings." };
    if (response === "decline" && early?.state === "declined") notice = { kind: "ok", text: "Invitation dismissed. You can join later in Settings." };
    if (response === "withdraw" && early?.state === "declined") notice = { kind: "ok", text: "You’re off the list. No signup details are on file." };
    const large = new Map<string, LargeModelFile>();
    for (const { id, is_template } of own) {
      // A size that can't be read costs the warning, never the list.
      const file = is_template ? null : await models.largeFile?.(id).catch((err: unknown) => {
        console.error("[mutinybim-web] a model file's size couldn't be read", { modelId: id, err });
        return null;
      });
      if (file) large.set(id, file);
    }
    const upstream = shared.length && own.length && permissions ? await upstreamFor(user.id).catch(() => {
      console.error("[mutinybim-web] fork origins unavailable");
      return new Map<string, ForkUpdate>();
    }) : new Map<string, ForkUpdate>();
    return { status, body: modelsPage(config, user, { models: own, shared, companies, directory, upstream,
      recoveries: directory.groups.some(g => g.role === "owner") ? await db.companyModels.recoveries(user.id) : [], forkRequests: [...(requests ?? []), ...incoming],
      forkable: new Map(permissions?.filter(pin => pin.recipientId === user.id).map(pin => [pin.modelId, pin.revision])), flash: flash ?? notice, linked, pending, inbox, invitations, usage, offer, large, start, templatesAvailable: !!templates, importAvailable: Boolean(creator.importPackage) }) };
  }

  /** One of the person's own templates. Null for any other model: a form can name any id. */
  async function ownTemplate(user: UserRow, modelId: string): Promise<ModelRow | null> {
    const model = await db.modelById(modelId);
    return model?.owner_id === user.id && model.is_template ? model : null;
  }

  /**
   * Gives a copy the files its records name, then opens it. They come after its record, because they belong to it. By
   * then the copy is in My models, and another request with the same form may have opened it. So a copy is never removed
   * here: one that lacks files stays, and sending the form again adds them.
   */
  async function finishCopy(user: UserRow, sourceId: string, copyId: string,
    approvedFiles?: ReturnType<typeof meshFilesToCopy>, templateCompany?: string): Promise<void> {
    const row = await db.modelById(copyId);
    if (!row) throw new Refusal(410, "That copy is gone. Open the original and use a fresh form.");
    let files: ReturnType<typeof meshFilesToCopy> = [];
    if (content && templateCompany) {
      // A teammate can already edit the destination. Only its original template
      // records may select files from the creator's private template, even on retry.
      const binding = await db.companyModels.read(user.id, copyId);
      if (binding?.team !== templateCompany || binding.creatorId !== user.id || !await ownTemplate(user, sourceId)) {
        throw new Refusal(403, "Company or template access changed. Check the new model on My models.");
      }
      const saved = await models.readRevision?.(copyId, null, 0, user.id);
      const initial = saved && typeof saved !== "string" ? saved.model : await models.head(copyId);
      if (initial.revision !== 0) throw new Refusal(409, "The original template revision is unavailable. Check the new model’s imported shapes.");
      files = meshFilesToCopy(initial, digest => showcaseMeshFile(digest) !== null);
    } else if (content && row.owner_id === user.id) {
      files = approvedFiles ?? meshFilesToCopy(await models.head(copyId), digest => showcaseMeshFile(digest) !== null);
    }
    const copied = !content || files.length === 0 ? "kept"
      : await copyMeshFiles(content, user.id, sourceId, copyId, files).catch((err: unknown) => {
        console.error("[mutinybim-web] a copy's imported shapes weren't stored", { modelId: copyId, err });
        return "failed" as const;
      });
    if (copied === "kept") return;
    if (copied === "busy") throw new Refusal(503, "This copy's imported shapes are still being stored. Submit the same form again in a moment.");
    const first = copied !== "full" ? "Go back and submit" : uploads ? "Free some storage first, then go back and submit"
      : "Ask whoever runs this server to free some space, then go back and submit";
    throw new Refusal(copied === "full" ? 409 : 503, `The copy is in My models, but some of its imported shapes could not be stored. Everything else is there. ${first} the same form to add them.`);
  }

  // The form and the connected script share the same access checks, receipt and file scope.
  const forkAction: ForkAction = async (user, modelId, request, apply, recheck, previousPermission) => {
    try {
      const { model: source, access } = await reachableModel(user, modelId);
      if (source.id !== modelId) throw new Refusal(404, NOT_YOURS);
      const owner = access === "owner";
      const managing = !owner && request.action !== "fork" && request.action !== "requestFork" &&
        request.action !== "cancelForkRequest" && (await db.companyModels.read(user.id, modelId))?.canManage === true;
      const assertManager = async () => {
        if (owner) return ownModel(user, modelId);
        if (!managing || !(await db.companyModels.read(user.id, modelId))?.canManage ||
            (await db.modelById(modelId))?.owner_id !== source.owner_id) throw new Refusal(403, "Only the owner or a company manager can manage forks.");
        return source;
      };
      const pins = owner && request.action === "fork" ? [] : await listForks(managing ? source.owner_id : user.id);
      const matching = pins?.filter(pin => pin.modelId === modelId && pin.ownerId === source.owner_id);
      const permission = owner ? undefined : matching?.find(pin => pin.recipientId === user.id);
      const action = request.action;
      if (action !== "fork") {
        if (!matching || !db.forks || source.is_template) throw new Refusal(404, "Fork permissions are unavailable.");
        const describe = (pin?: typeof permission) => pin ? { permissionId: pin.id, revision: pin.revision } : null;
        if (isForkDecision(request)) {
          return await decideForkRequest(db, user, source, request, matching,
            async () => (await summaryOf(modelId)).revision, apply, recheck, previousPermission, managing);
        }
        if (action === "forkStatus") {
          const requests = await forkRequestsFor(db, managing ? source.owner_id : user.id);
          const revision = (await summaryOf(modelId)).revision;
          const status = { action, modelId, name: source.name, revision, access, requestsAvailable: requests !== null };
          if (!owner && !managing) {
            const direct = await recipientForkStatus(db, user.id, source, requests);
            const current = await reachableModel(user, modelId);
            if (current.model.owner_id !== source.owner_id || current.access !== access) throw new Refusal(404, NOT_YOURS);
            return { ...status, ...direct, permission: describe(permission) };
          }
          const byGrant = new Map(requests?.filter(r => r.modelId === modelId && r.ownerId === source.owner_id).map(r => [r.grantId, r]));
          const shares = (await db.sharesOf(modelId)).map(({ user_id: recipientId, grant_id: grantId, email }) => ({
            forkRequest: describeRequest(byGrant.get(grantId)),
            recipientId, grantId, email, permission: describe(matching.find(pin => pin.grantId === grantId)),
          }));
          const upstream = (await upstreamFor(user.id, modelId)).get(modelId) ?? null;
          const direct = managing ? await recipientForkStatus(db, user.id, source, requests) : null;
          await assertManager();
          return { ...status, shares, upstream, ...direct, ...(managing && { canManage: true, permission: describe(permission) }) };
        }
        if ((!owner && !managing) || request.recipientId === user.id) throw new Refusal(403, "Only the owner or company manager can allow or stop forks for another person.");
        const { recipientId, grantId, revision } = request;
        const share = (await db.sharesOf(modelId)).find(row => row.user_id === recipientId && row.grant_id === grantId);
        const current = matching.find(pin => pin.grantId === grantId && pin.recipientId === recipientId);
        const stale = new Refusal(409, "The share or fork permission changed. Check access and try again.");
        if (!share) throw stale;
        if (action === "allowFork" && current) throw new Refusal(409,
          "A fork permission already exists. Check forkStatus and use stopFork on the old revision before allowing a new one.");
        if (action === "stopFork" && (current?.id !== request.permissionId || current.revision !== revision)) throw stale;
        const previous = action === "allowFork" ? (await db.forks.previous(source.owner_id, modelId)).get(grantId) ?? null : null;
        if (action === "allowFork" && (await summaryOf(modelId)).revision !== revision) {
          throw new Refusal(409, "Main changed. Review the new revision before allowing a fork.");
        }
        await assertManager();
        await recheck();
        const details = { ...request, modelId, name: source.name, email: share.email, previousPermission: previous };
        if (!apply) return details;
        const id = action === "allowFork" ? randomUUID() : request.permissionId;
        const pin = { id, ownerId: source.owner_id, modelId, recipientId, grantId, revision };
        const saved = managing ? await db.companyModels.fork(user.id, pin, action === "allowFork", previousPermission)
          : await db.forks.set(pin, action === "allowFork", previousPermission);
        if (!saved) throw stale;
        return { ...details, permissionId: id };
      }

      if (!owner && !permission) throw new Refusal(403, "Ask the owner to allow a fork on Share.");
      const { name, requestId: nonce, revision } = request;
      if (request.permissionId !== permission?.id || (permission && revision !== permission.revision)) {
        throw new Refusal(409, "The fork permission changed. Open the shared model again from My models.");
      }
      const details = { ...request, sourceId: modelId, sourceName: source.name, ownerId: source.owner_id,
        recipientId: user.id, grantId: permission?.grantId ?? null };
      async function complete(copyId: string, files?: ReturnType<typeof meshFilesToCopy>) {
        await ownModel(user, copyId);
        if (!apply) return details;
        await recheck();
        await finishCopy(user, modelId, copyId, files);
        await ownModel(user, copyId);
        return { ...details, modelId: copyId, url: config.origin + "/m/" + copyId + "?view=plan" };
      }
      const prior = await creator.forkReceipt(user.id, nonce, source.id, revision, permission?.id);
      if (prior && prior.name !== name) throw new Refusal(409, "Use a fresh request ID for a different fork name.");
      if (!permission && prior?.state === "ready" && prior.name === name) return complete(prior.model_id);
      const model = await models.head(source.id);
      if (model.revision !== revision) throw new Refusal(409, permission
        ? "Main changed. Check My models for an existing copy or ask the owner to allow the new revision."
        : "The original changed. Open the fork form again to review the saved revision.");
      if (!permission) await ownModel(user, source.id);
      if (!apply) return details;
      // A completed fork can itself have changed. Never use its later file references
      // to fetch additional content from another person's source on a retry.
      const files = content ? meshFilesToCopy(model, digest => showcaseMeshFile(digest) !== null) : [];
      if (permission && prior?.state === "ready" && prior.name === name) {
        const current = await listForks(user.id);
        await recheck();
        if (!current?.some(pin => pin.id === permission.id)) throw new Refusal(403, "This fork permission ended.");
        return complete(prior.model_id, files);
      }
      if (content) {
        const needed = files.reduce((sum, file) => sum + file.bytes, 0);
        if (needed > 0 && !await content.hasRoom(user.id, needed)) throw new Refusal(409, FORK_FILES_DONT_FIT);
      }
      const limit = reservationLimit(await modelLimit(user.id));
      await recheck();
      const result = permission && sharedFork
        ? await sharedFork(user.id, nonce, name, model, limit, permission)
        : await creator.fork(user.id, nonce, name, model, limit);
      if (result === "quota") throw new Refusal(409, "Your account has no free model slot for this fork.");
      if (result === "conflict") throw new Refusal(409, permission
        ? "The share or fork request changed. Return to My models and check with the owner."
        : "This form already requested a different model. Use a fresh fork form.");
      if (result === "busy") throw new Refusal(503, "This fork is still being created. Reopen My models or submit the same form again.");
      if (result.state === "abandoned") throw new Refusal(410, "The fork could not be saved. Reopen the original and use a fresh form.");
      return complete(result.model_id, permission ? files : undefined);
    } catch (error) {
      if (error instanceof Refusal) throw new ModelAccessRefusal(error.status, error.words);
      throw error;
    }
  };

  /** Opens the model a form just made, or says on My models why there is none. `sourceId` is the model or template it copies. */
  async function madeModel(res: ServerResponse, user: UserRow, result: Awaited<ReturnType<typeof creator.create>>, sourceId?: string, start?: string): Promise<void> {
    const refuse = async (status: number, text: string) => {
      const view = await modelsView(user, { kind: "error", text }, status, false, null, start);
      return html(res, view.status, view.body);
    };
    if (result === "quota") {
      return refuse(409, `A free account keeps up to ${config.modelLimit} ${config.modelLimit === 1 ? "model" : "models"}. Free a slot to make another.`);
    }
    if (result === "conflict") return refuse(409, "This form already requested a different model. Use a fresh form to make another.");
    if (result === "busy") {
      res.setHeader("retry-after", "1");
      return refuse(503, "Your model is being created. Reopen My models to see it.");
    }
    if (result.state === "abandoned") return refuse(410, "The starter could not be published. Use a fresh form to create the model.");
    if (sourceId) await finishCopy(user, sourceId, result.model_id, undefined,
      result.audience?.company_owned ? result.audience.organization_id : undefined);
    return redirect(res, `/m/${result.model_id}?view=plan`);
  }

  /** Runs work after the reply has gone; `settled()` and `close()` wait for it. */
  function afterReplying(work: () => Promise<void>): void {
    const running: Promise<void> = work()
      .catch((err: unknown) => console.error("[mutinybim-web] work after a reply failed", { code: errorCode(err) }))
      .finally(() => afterReply.delete(running));
    afterReply.add(running);
  }

  /** Emails a reset link when an account uses this address and its hourly limit allows. Never logs the link. */
  async function mailResetLink(email: string): Promise<void> {
    const links = db.resetMail;
    if (!mailer || !links) return;
    const person = await db.userByEmail(email);
    if (!person) return;
    // Checked before a new link is made, so an over-limit request leaves the last emailed link working.
    if (!resetMailLimit.allow(person.email)) {
      console.log("[mutinybim-web] reset email skipped: hourly limit for this address", { userId: person.id });
      return;
    }
    const token = await issuePasswordReset(links.stage, person.id);
    const tokenHash = digest(token);
    try {
      await mailer.send(resetMail(config.origin, person.email, token));
    } catch (err) {
      links.discard(tokenHash);
      // A transport's error can echo the message, so only its code is logged.
      console.error("[mutinybim-web] reset email failed", { userId: person.id, code: errorCode(err) });
      return;
    }
    links.delivered(tokenHash);
    console.log("[mutinybim-web] reset email sent", { userId: person.id });
  }

  /** Emails a link that confirms the account's current address, within its hourly limit. Never logs the link. */
  async function mailConfirmation(person: UserRow): Promise<void> {
    if (!mailer) return;
    if (!confirmMailLimit.allow(person.email)) {
      console.log("[mutinybim-web] confirmation email skipped: hourly limit for this address", { userId: person.id });
      return;
    }
    const token = await issueEmailConfirmation(db, person.id, person.email);
    const tokenHash = digest(token);
    try {
      await mailer.send(confirmMail(config.origin, person.email, token));
    } catch (err) {
      await db.finishEmailConfirmationMail(tokenHash, false);
      console.error("[mutinybim-web] confirmation email failed", { userId: person.id, code: errorCode(err) });
      return;
    }
    await db.finishEmailConfirmationMail(tokenHash, true);
    console.log("[mutinybim-web] confirmation email sent", { userId: person.id });
  }

  async function sendPersonalInvite(user: UserRow, modelId: string, email: string, role: InvitationRole) {
    if (!inviteLimit.allow(user.id)) throw new ModelAccessRefusal(429, "You've sent a lot of invitations this hour. Wait a while, then try again.");
    // Nothing here asks whether an account uses this address, so the reply is the same either way (#27).
    const id = randomUUID();
    const token = randomToken();
    const saved = await db.invitations.create({ id, modelId, inviterId: user.id, email, role, tokenHash: digest(token),
      expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000) });
    if (!saved) throw new ModelAccessRefusal(409, "Could not send this invitation. Check your access or ask the owner to check pending invitations.");
    console.log("[mutinybim-web] model invitation saved", { modelId, inviterId: user.id, invitationId: id, role });
    return { id, token };
  }

  /** Emails an invitation link within the invited address's hourly limit. Never logs the link or the address. */
  async function mailInvitation(invitationId: string, to: string, token: string, invite: { readonly inviter: string; readonly model: string; readonly role: InvitationRole }): Promise<void> {
    if (!mailer) return;
    if (!inviteMailLimit.allow(to)) {
      console.log("[mutinybim-web] invitation email skipped: hourly limit for this address", { invitationId });
      return;
    }
    try {
      await mailer.send(invitationMail(config.origin, to, token, invite));
      console.log("[mutinybim-web] invitation email sent", { invitationId });
    } catch (err) {
      console.error("[mutinybim-web] invitation email failed", { invitationId, code: errorCode(err) });
    }
  }

  async function managedForkOptions(model: ModelRow, hasShares: boolean) {
    const owner = model.owner_id;
    const permissions = hasShares && !model.is_template ? await listForks(owner) : null;
    if (!permissions) return undefined;
    const previous = db.forks ? await db.forks.previous(owner, model.id).catch(() => null) : null;
    const requests = await forkRequestsFor(db, owner);
    return {
      requests: requests?.filter(r => r.modelId === model.id && r.ownerId === owner),
      previous,
      revision: await summaryOf(model.id).then(summary => summary.revision).catch(() => null),
      permissions: permissions.filter(pin => pin.ownerId === owner && pin.modelId === model.id),
    };
  }

  /** Only the owner can see the full invitation history and ownership offer. */
  async function shareView(user: UserRow, model: ModelRow, options: { email?: string; flash?: Flash; link?: { readonly email: string; readonly url: string } } = {}, access?: ModelAccess): Promise<string> {
    const panel = model.is_template ? undefined : await accessPanel(db, user, model.id);
    if (model.owner_id !== user.id) {
      const companyCovers = (await releaseActions.companyPage(user, model.id)).length > 0;
      const permissions = await listForks(user.id);
      const pin = permissions?.find(item => item.recipientId === user.id && item.modelId === model.id);
      const requests = permissions && !model.is_template ? await forkRequestsFor(db, user.id) : null;
      const direct = await recipientForkStatus(db, user.id, model, requests);
      const revision = pin || direct ? await summaryOf(model.id).then(row => row.revision).catch(() => null) : null;
      const invitations = panel?.canManage ? await db.invitations.outgoing(model.id, model.owner_id) : [];
      const managed = panel?.canManage ? await managedForkOptions(model, panel.personal.length > 0) : undefined;
      const current = await reachableModel(user, model.id);
      if (panel?.canManage && !(await db.companyModels.read(user.id, model.id))?.canManage) throw new Refusal(404, NOT_YOURS);
      if (current.model.owner_id !== model.owner_id || current.access !== access) throw new Refusal(404, NOT_YOURS);
      return sharePage(config, user, model, [], { ...options, access, panel, invitations, forkOptions: managed, companyCovers,
        ...(direct && { directFork: { ...direct, revision } }),
        mayFork: permissions ? !!pin && pin.revision === revision : undefined, mail: mailer !== null });
    }
    const [shares, offer, invitations, teams, accepted, answered, shareEvents, files, directory] = await Promise.all([
      db.sharesOf(model.id), db.transfers.outgoing(model.id), db.invitations.outgoing(model.id, user.id), db.teamGrantsOf(model.id),
      db.invitations.accepted(model.id), db.invitations.answered(model.id, user.id, ANSWERED_WINDOW),
      db.shareHistoryOf(model.id, user.id, SHARE_HISTORY_LIMIT), db.files.of(model.id),
      db.organizations.read(user.id, model.id),
    ]);
    const forkOptions = await managedForkOptions(model, shares.length > 0);
    // A handover can complete while the owner-only records are being read.
    const current = await ownModel(user, model.id);
    const audience = buildModelAudience({ owner: user, shares, teams, accepted, answered, open: invitations, shareEvents, fileCount: files.length });
    return sharePage(config, user, current, shares, { ...options, panel, forkOptions, offer, invitations, audience, groups: directory.groups, mail: mailer !== null });
  }

  /** The Settings page, which knows whether this server sends email and lists active sessions. */
  const settings = (person: UserRow, linked: readonly string[], opts: Parameters<typeof settingsPage>[3] = {}): string => settingsPage(config, person, linked, { ...opts, mail: mailer !== null, earlyAccess: options.earlyAccess?.offer.name });

  async function settingsSessions(userId: string, req: IncomingMessage) {
    const token = sessionToken(req);
    const currentHash = token ? digest(token) : null;
    const rows = await db.sessionsOf(userId, currentHash);
    const byId = new Map<string, number>();
    for (const set of live.values()) {
      for (const entry of set) {
        if (entry.active && entry.userId === userId && entry.auth.kind === "session") {
          byId.set(entry.auth.sessionId, (byId.get(entry.auth.sessionId) ?? 0) + 1);
        }
      }
    }
    if (byId.size === 0) return rows;
    return rows.map((row) => ({ ...row, liveModels: byId.get(row.id) ?? 0 }));
  }

  async function renderSettings(
    person: UserRow,
    req: IncomingMessage,
    opts: {
      readonly flash?: Flash | null;
      readonly passwordFree?: boolean;
      readonly linkedModels?: NonNullable<Parameters<typeof settingsPage>[3]>["linkedModels"];
    } = {},
  ): Promise<string> {
    const [linked, linkedModels, sessions, usage] = await Promise.all([
      db.identitiesOf(person.id),
      opts.linkedModels ? Promise.resolve(opts.linkedModels) : linkedSwitches(person),
      settingsSessions(person.id, req),
      uploads?.usage(person.id),
    ]);
    return settings(person, linked, {
      ...(opts.flash ? { flash: opts.flash } : {}),
      ...(opts.passwordFree !== undefined ? { passwordFree: opts.passwordFree } : {}),
      linkedModels,
      usage,
      sessions,
    });
  }

  async function handleAuthCallback(req: IncomingMessage, res: ServerResponse, url: URL, provider: OAuthProviderConfig): Promise<void> {
    const clearBind = makeCookie(OAUTH_BIND_COOKIE, "", 0, `/auth/${provider.id}/callback`);
    const error = url.searchParams.get("error");
    if (error) {
      const words = error === "access_denied" ? `You didn't allow MutinyBIM on ${provider.label.replace(/^Log in with /i, "")}. Nothing changed.` : `${provider.label} sign-in stopped (${error}). Try again, or sign in with email.`;
      return html(res, 400, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: words } }), { "set-cookie": clearBind });
    }
    const code = url.searchParams.get("code");
    const stateParam = url.searchParams.get("state");
    const browserNonce = cookies(req).get(OAUTH_BIND_COOKIE) ?? null;
    const state = stateParam && browserNonce ? await db.takeOAuthState(bindOAuthState(stateParam, browserNonce)) : null;
    if (!code || !state || state.provider !== provider.id || state.return_to.startsWith(LINK_STATE_PREFIX)) {
      return html(res, 400, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: "That sign-in link expired, was already used, or was opened in a different browser. Start again." } }), { "set-cookie": clearBind });
    }
    const person = await finishSignIn({ provider, redirectUri: callbackUri(provider), code, codeVerifier: state.code_verifier, db, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
    const linking = state.return_to.startsWith("link:");
    const returnTo = safeReturn(linking ? state.return_to.slice(5) : state.return_to);
    const known = await db.userByIdentity(provider.id, person.subject);
    async function confirmProviderEmail(user: UserRow): Promise<void> {
      if (person.emailVerified && person.email && !user.email_confirmed_at) {
        await db.confirmIdentityEmail(provider.id, person.subject, user.id, person.email);
      }
    }
    if (linking) {
      const current = await sessionUser(req);
      if (!current) return redirect(res, "/login?return_to=%2Fsettings", { "set-cookie": clearBind });
      if (known && known.id !== current.id) {
        return html(res, 409, await renderSettings(current, req, { flash: { kind: "error", text: `That ${provider.label.replace(/^Log in with /i, "")} account is already linked to another MutinyBIM account.` } }), { "set-cookie": clearBind });
      }
      await db.linkIdentity(provider.id, person.subject, current.id);
      await confirmProviderEmail(current);
      console.log("[mutinybim-web] linked a sign-in", { provider: provider.id, userId: current.id });
      return redirect(res, await afterSignIn(current.id, provider, `${returnTo}${returnTo.includes("?") ? "&" : "?"}linked=${provider.id}`), { "set-cookie": clearBind });
    }
    if (known) {
      await confirmProviderEmail(known);
      console.log("[mutinybim-web] signed in", { provider: provider.id, userId: known.id });
      return redirect(res, await afterSignIn(known.id, provider, returnTo), { "set-cookie": [clearBind, await startSession(known.id, provider.id, req)] });
    }
    if (!person.email) return html(res, 400, loginPage(config, { returnTo, flash: { kind: "error", text: `${provider.label} didn't share an email address, which a MutinyBIM account needs. Sign up with email instead.` } }), { "set-cookie": clearBind });
    const sameEmail = await db.userByEmail(person.email);
    if (sameEmail) {
      const how = config.supabase?.google ? "Google or your password" : "its password";
      return html(res, 409, loginPage(config, { email: person.email, returnTo: "/settings", flash: { kind: "error", text: `A MutinyBIM account with ${person.email} already exists. Log in with ${how}, then link ${provider.label.replace(/^Log in with /i, "")} under Settings → Ways to log in.` } }), { "set-cookie": clearBind });
    }
    if (!config.signupOpen) return html(res, 403, loginPage(config, { returnTo, flash: { kind: "error", text: "New accounts can't be made on this server right now." } }), { "set-cookie": clearBind });
    const user = await db.createUser({ id: randomUUID(), email: person.email, displayName: person.name ?? person.email.split("@")[0] ?? "You", passwordHash: null });
    await db.linkIdentity(provider.id, person.subject, user.id);
    await confirmProviderEmail(user);
    console.log("[mutinybim-web] account made through a sign-in provider", { provider: provider.id, userId: user.id });
    return redirect(res, await afterSignIn(user.id, provider, returnTo), { "set-cookie": [clearBind, await startSession(user.id, provider.id, req)] });
  }

  /** Finishes a Supabase Auth callback (Google OAuth PKCE, email confirmation, or password recovery). */
  async function handleSupabaseCallback(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const sb = config.supabase;
    if (!sb) throw new Refusal(404, "Supabase sign-in isn't set up on this server.");
    const clearPkce = makeCookie(SUPABASE_PKCE_COOKIE, "", 0, "/auth/supabase/callback");
    const error = url.searchParams.get("error");
    if (error) {
      const desc = url.searchParams.get("error_description");
      const words = error === "access_denied" ? "You didn't allow Google sign-in. Nothing changed." : desc ? `Sign-in stopped: ${desc}` : `Sign-in stopped (${error}). Try again, or sign in with email.`;
      return html(res, 400, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: words } }), { "set-cookie": clearPkce });
    }
    const code = url.searchParams.get("code");
    const tokenHash = url.searchParams.get("token_hash");
    const rawType = url.searchParams.get("type");
    const pkceStateKey = cookies(req).get(SUPABASE_PKCE_COOKIE) ?? null;
    const state = pkceStateKey ? await db.takeOAuthState(pkceStateKey) : null;
    let verified: { readonly user: SupabaseUser; readonly accessToken: string };
    let flow: "google" | "signup" | "recovery" | "email" = "email";
    let viaPkce = false;
    let returnTo = "/models";
    try {
      if (code) {
        if (!state || !state.provider.startsWith("supabase-")) {
          return html(res, 400, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: "That sign-in link expired or was opened in a different browser. Start again." } }), { "set-cookie": clearPkce });
        }
        verified = await exchangePkceCode(sb, { code, codeVerifier: state.code_verifier }, options.fetchImpl);
        viaPkce = true;
        returnTo = safeReturn(state.return_to);
        if (state.provider === "supabase-google") flow = "google";
        else if (state.provider === "supabase-recovery") flow = "recovery";
        else if (state.provider === "supabase-signup") flow = "signup";
      } else if (tokenHash && (rawType === "signup" || rawType === "recovery" || rawType === "magiclink" || rawType === "email")) {
        verified = await verifyTokenHash(sb, { tokenHash, type: rawType }, options.fetchImpl);
        flow = rawType === "recovery" ? "recovery" : rawType === "signup" ? "signup" : "email";
        if (state) returnTo = safeReturn(state.return_to);
      } else {
        return html(res, 400, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: "That sign-in link was incomplete or expired. Start again." } }), { "set-cookie": clearPkce });
      }
    } catch (err) {
      if (!(err instanceof SupabaseAuthError)) throw err;
      console.error("[mutinybim-web] supabase callback verification failed", { code: err.code, status: err.status });
      return html(res, err.status, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: err.words } }), { "set-cookie": clearPkce });
    }
    const synced = await syncSupabaseUser(verified.user, flow === "google" ? { provenBy: "google" } : {});
    if (synced === "email_in_use") {
      return html(res, 409, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: "That email belongs to an existing MutinyBIM account. Log in with that account's password, or reset it." } }), { "set-cookie": clearPkce });
    }
    if (!synced) {
      return html(res, 403, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: "New accounts can't be made on this server right now." } }), { "set-cookie": clearPkce });
    }
    // Record a confirmed address only when the proof belongs to this browser's own sign-in: Google with no
    // password on the Supabase user and Google's own word for this address (the proof that attaches an
    // existing account), or a sign-up link opened in the browser that chose the password (PKCE).
    // A link opened anywhere else may confirm a Supabase user whose password someone else chose.
    // A local account that still holds a pre-migration password isn't confirmed this way either: whoever chose
    // that password keeps signing in with it. Its owner confirms with a mailed link after a password log-in.
    if (verified.user.emailConfirmed && !synced.user.password_hash
      && ((flow === "google" && verified.user.googleVerifiedEmail) || (flow === "signup" && viaPkce))) {
      await db.confirmIdentityEmail("supabase", verified.user.id, synced.user.id, verified.user.email);
    }
    if (flow === "recovery") {
      const cookiesOut = [
        clearPkce,
        await startSession(synced.user.id, "recovery", req),
        makeCookie(SUPABASE_RECOVERY_COOKIE, verified.accessToken, 600, "/reset-password"),
      ];
      return redirect(res, "/reset-password", { "set-cookie": cookiesOut });
    }
    const via = flow === "google" || verified.user.providers.includes("google") ? "google" : "supabase";
    const destination = synced.created && returnTo === "/models" ? "/models?welcome=1" : returnTo;
    return redirect(res, destination, { "set-cookie": [clearPkce, await startSession(synced.user.id, via, req)] });
  }

  /** Back from the linked host: keep its pass, then show its models. */
  async function handleLinkedCallback(req: IncomingMessage, res: ServerResponse, url: URL, provider: LinkedProvider): Promise<void> {
    const clearBind = makeCookie(OAUTH_BIND_COOKIE, "", 0, `/auth/${provider.id}/models/callback`);
    const current = await sessionUser(req);
    if (!current) return redirect(res, "/login?return_to=%2Fmodels", { "set-cookie": clearBind });
    const host = provider.label.replace(/^Log in with /i, "");
    const error = url.searchParams.get("error");
    if (error) {
      const words = error === "access_denied" ? `You didn't allow it on ${host}. Nothing changed; you can turn it on later under Settings.` : `${host} stopped the connection. Try again.`;
      const view = await modelsView(current, { kind: "error", text: words }, 400);
      return html(res, view.status, view.body, { "set-cookie": clearBind });
    }
    const code = url.searchParams.get("code");
    const stateParam = url.searchParams.get("state");
    const browserNonce = cookies(req).get(OAUTH_BIND_COOKIE) ?? null;
    const state = stateParam && browserNonce ? await db.takeOAuthState(bindOAuthState(stateParam, browserNonce)) : null;
    const linkedReturn = state ? linkedReturnFor(current, state.return_to) : null;
    if (!code || !state || state.provider !== provider.id || linkedReturn === null) {
      const view = await modelsView(current, { kind: "error", text: "That link expired, was already used, or was opened in a different browser. Start again." }, 400);
      return html(res, view.status, view.body, { "set-cookie": clearBind });
    }
    await linkedHosts.finish(provider, current, code, state.code_verifier);
    const returnTo = safeReturn(linkedReturn);
    return redirect(res, `${returnTo}${returnTo.includes("?") ? "&" : "?"}linked_models=${provider.id}`, { "set-cookie": clearBind });
  }

  /** Count a guest's read for them and for their link, until its answer is sent. Refuses when either reads too much. */
  function startGuestRead(guest: { readonly guest: string; readonly model: string }, res: ServerResponse): void {
    const done = guestFileAsks.allow(guest.guest) && linkFileAsks.allow(guest.model) ? guestFileReads.start(guest.guest) : null;
    if (done) res.once("close", done);
    const linkDone = done && linkFileReads.start(guest.model);
    if (!linkDone) {
      res.setHeader("retry-after", "1");
      throw new Refusal(429, "Too many shapes were asked for at once. Wait a moment, then try again.");
    }
    res.once("close", linkDone);
  }

  /** The people offered to whoever walks, or one of them. `named`: they may have one the list doesn't offer to everyone. `still`: whether they may still read it once it has been found. */
  async function sendPerson(res: ServerResponse, { id, file, named, still, cache, has }: { readonly id: string | undefined; readonly file: boolean; readonly named: boolean; readonly still: () => Promise<boolean>; readonly cache: string; readonly has?: string | undefined }): Promise<void> {
    if (!file || id === undefined) {
      const answer = id === undefined ? await figures?.forWalks() ?? { everyday: [], figures: [] } : { definition: await figures?.lookFor(id, named) ?? null };
      if (!await still()) throw new Refusal(404, NO_FILE);
      return json(res, 200, answer);
    }
    const found = await figures?.lookFile(id, named);
    if (!found || !await still()) throw new Refusal(404, NO_FILE);
    const headers = { "cache-control": cache, etag: `"${found.digest}"`, "x-content-type-options": "nosniff" };
    if (hasMeshFile(has, found.digest)) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, { ...headers, "content-type": "application/octet-stream", "content-length": found.bytes.byteLength,
      "content-disposition": "attachment", "cross-origin-resource-policy": "same-origin" });
    res.end(found.bytes);
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const { pathname } = url;
    const method = req.method ?? "GET";
    // Public reads never inspect an account cookie, even when the visitor has one.
    if (method === "GET" && pathname === "/api/showcases") {
      if (!releaseFeeds.allow(ipOf(req))) throw new Refusal(429, "Try the gallery again in a minute.");
      const organization = url.searchParams.get("organization") ?? "";
      const slug = url.searchParams.get("slug") ?? "";
      if ((url.searchParams.has("organization") && !/^[a-f0-9-]{36}$/.test(organization)) ||
          (slug && (!organization || !/^[a-z0-9-]{1,120}$/.test(slug)))) throw new Refusal(400, "Invalid portfolio.");
      const rows = await showcases.catalog(organization, slug);
      return send(res, 200, "application/json", JSON.stringify(rows), { "access-control-allow-origin": "*", "x-content-type-options": "nosniff" });
    }
    const visit = pathname.match(/^\/(showcase|showcase-preview)\/([a-f0-9-]{36})(?:\/(walk|drawings|shape|poster))?$/);
    if (method === "GET" && visit?.[2]) {
      const preview = visit[1] === "showcase-preview";
      const owner = preview ? await sessionUser(req) : null;
      if (preview && !owner) throw new Refusal(404, NO_FILE);
      if (visit[3] !== "shape" && !releaseReads.allow(ipOf(req))) throw new Refusal(429, "Please try again later.");
      if (visit[3] === "shape") startGuestRead({ guest: ipOf(req), model: visit[2] }, res);
      const item = await showcases.resolve(visit[2], owner?.id);
      if (!item) throw new Refusal(404, "This showcase is unavailable.");
      const headers = { "x-content-type-options": "nosniff", "x-robots-tag": "noindex", "referrer-policy": "no-referrer" };
      if (visit[3] === "poster") {
        const image = showcases.poster(item);
        if (!image) throw new Refusal(404, NO_FILE);
        return send(res, 200, "image/png", image, { ...headers,
          ...(preview ? { "cross-origin-resource-policy": "same-origin" }
            : { "cross-origin-resource-policy": "cross-origin", "access-control-allow-origin": "*" }),
        });
      }
      if (visit[3] === "drawings") {
        const file = item.file ? await db.files.byId(item.file) : null;
        if (!file || !drawing(file, item.model, item.revision) || file.sha256 !== item.fileHash || !await mainDrawing(fileStore, file)) throw new Refusal(404, NO_FILE);
        const stored = openedOrRefuse(await fileStore.open(file), file.id);
        if (!stored) throw new Refusal(404, NO_FILE);
        let allowed = false;
        try { allowed = await showcases.authorized(item) && showcases.current(item); }
        finally { if (!allowed) await stored.body.cancel().catch(() => undefined); }
        if (!allowed) throw new Refusal(404, NO_FILE);
        return sendStored(res, stored, { ...headers, "content-type": "application/pdf", "content-disposition": 'inline; filename="drawings.pdf"',
          "content-security-policy": "frame-ancestors 'self'; default-src 'none'" });
      }
      if (visit[3] === "shape") {
        const digest = url.searchParams.get("digest") ?? "";
        const bytes = digest && digest.length <= 200 && showcases.bytes(item, digest);
        if (!bytes) throw new Refusal(404, NO_FILE);
        return send(res, 200, "application/octet-stream", bytes, { ...headers, "cross-origin-resource-policy": "same-origin" });
      }
      if (visit[3] === "walk") {
        const bytes = showcases.bytes(item);
        if (!bytes) throw new Refusal(404, NO_FILE);
        return send(res, 200, "application/json", bytes, { ...headers, "content-encoding": "gzip", "cross-origin-resource-policy": "same-origin" });
      }
      if (!editor) throw new Refusal(404, NO_FILE);
      const data = JSON.stringify({ title: item.title, company: item.company, drawings: !!item.file }).replace(/</g, "\\u003c");
      const ancestors = preview ? "'none'" : "https: 'self'";
      // Match VisualAssetManager's pinned Draco and KTX2 paths without permitting arbitrary remote assets.
      const decoders = "https://www.gstatic.com/draco/versioned/decoders/1.5.7/ https://unpkg.com/three@0.187.0/examples/jsm/libs/basis/";
      return html(res, 200, editorHtml(item.title, data, "system", undefined, item.hasPoster ? pathname + "/poster" : undefined), { ...headers,
        "content-security-policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: " + decoders + "; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " + ancestors,
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
      });
    }
    const user = await sessionUser(req);
    const editorPage = pathname.match(/^\/m\/([a-z0-9-]+)\/?$/);
    const approvalRoute = pathname.match(/^\/approvals\/([0-9a-fA-F-]{36})$/);
    // Only server-rendered pages with waiting notices need the list. The approvals
    // page populates those notices from the same rows it shows below.
    if (user && !editorPage && !approvalRoute && !pathname.startsWith("/api/") && pathname !== "/approvals" &&
        !pathname.startsWith("/dist/") && !pathname.startsWith("/assets/") && !pathname.startsWith("/static/")) {
      setWaitingApprovals(user.id, await approvals.waiting(user.id));
    }

    // The tool server and its sign-in addresses take requests from assistants (other origins, bearer tokens, no cookies).
    if (!options.withVerifiedSession && await assistantTools.handle(req, res, url)) return;

    if (method === "POST" && !sameOrigin(req)) throw new Refusal(403, "That form came from another site, so it was not accepted. Reload this app and try again.");

    if (method === "GET" && pathname === "/meet/google/callback") {
      const ok = user && await bookings.callback(user.id,sessionToken(req) ?? "",url.searchParams.get("state") ?? "",url.searchParams.get("code") ?? "");
      return redirect(res,"/meet/settings?google="+(ok ? "connected" : "failed"),{"referrer-policy":"no-referrer"});
    }
    if (method === "GET" && ["/book","/appointment","/meet/settings","/meet/link"].includes(pathname)) {
      if (!user && pathname.startsWith("/meet/")) return redirect(res,"/login?return_to="+encodeURIComponent(pathname+url.search));
      return html(res,200,editorHtml("Mutiny Meet","{}",user?.color_scheme ?? "dark"),{
        "referrer-policy":"no-referrer","x-robots-tag":"noindex",
      });
    }
    if (method === "POST" && pathname === "/api/booking") {
      let body: unknown;
      try { body = JSON.parse(await readBody(req, user ? 1850000 : 220000)); } catch { return json(res,400,{ error:"Invalid booking request." }); }
      const parsed = bookingAsk.safeParse(body);
      if (!parsed.success) return json(res,400,{error:"Check the booking details and try again."});
      const ask = parsed.data;
      if (ask.action === "scene" && ask.digest) startGuestRead({ guest:ipOf(req), model:digestSha512(ask.key) },res);
      else if (!bookingReads.allow(ipOf(req)) || (ask.action === "reserve" && !bookingWrites.allow(ipOf(req))) ||
        (ask.action === "join" && !joins.allow(ipOf(req)))) return json(res,429,{error:"Too many requests. Wait a minute and try again."});
      try {
        const reply = await bookings.ask(ask,user?.id ?? null,sessionToken(req) ?? "");
        if ("bytes" in reply) return send(res,200,reply.compressed ? "application/json" : "application/octet-stream",reply.bytes,
          { "x-content-type-options":"nosniff", "cross-origin-resource-policy":"same-origin", ...(reply.compressed ? {"content-encoding":"gzip"} : {}) });
        return json(res,200,reply);
      } catch (err) {
        if (err instanceof BookingError) return json(res,err.status,{ error:err.message });
        return json(res,503,{error:"Unable to load this meeting. Please try again."});
      }
    }

    // The guest viewer also needs this static module before signing in.
    if (editor && method === "GET" && pathname === "/api/building-model/fragments-worker" && await editor.handle(req, res, url)) return;
    if (editor && method === "GET" && pathname === "/walk") {
      return html(res, 200, editorHtml("Guest", JSON.stringify({ direct: !config.meetingIce }), "system"), { "referrer-policy": "no-referrer", "x-robots-tag": "noindex" });
    }
    // A signed-in person's active rates belong to this exact model copy. No bearer, guest or shared-cache access.
    const estimate = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/private-estimate$/);
    if (estimate?.[1]) {
      if (method !== "GET") throw new Refusal(405, "Method not allowed.");
      if (!user || req.headers.authorization || req.headers["x-estimate-user"] !== user.id)
        return json(res, 403, { error: "Sign in again to load your estimate." });
      const model = estimate[1];
      const branches = url.searchParams.getAll("branch");
      const branch = branches[0];
      if (!branch || branches.length !== 1) throw new Refusal(400, "Choose one model branch.");
      const admitted = async () => {
        if (branch !== "main") return (await copyExportAccess(user.id, model + "~" + branch))?.canWrite === true;
        const access = await db.accessTo(user.id, model);
        return !!access && access.access !== "view";
      };
      if (!await admitted()) throw new Refusal(404, NOT_YOURS);
      const known = req.headers["x-estimate-revision"];
      if (known !== undefined && (typeof known !== "string" || known.length > 64)) throw new Refusal(400, "Check the estimate revision.");
      const record = await db.privateEstimates.read(user.id, model, branch, known);
      if (!await liveFileGrant(req, user, admitted())) throw new Refusal(404, NOT_YOURS);
      if (record.revision === known) {
        res.writeHead(304, { "cache-control": "private, no-store" }).end();
        return;
      }
      const result = privateEstimateAnswer.safeParse(record);
      if (!result.success) throw new Refusal(503, "Could not load your private estimate.");
      return json(res, 200, { revision: result.data.revision, book: result.data.book });
    }

    // An imported object's exact shape, for a guest who is in the building. Their session goes in the body, never in an address.
    if (method === "POST" && pathname === "/api/walk/shape") {
      let input: unknown;
      try { input = JSON.parse(await readBody(req)); }
      catch { throw new Refusal(400, "Open the link again."); }
      const asked = shapeAsked.safeParse(input);
      if (!asked.success) throw new Refusal(400, "Open the link again.");
      const { session, digest } = asked.data;
      // Every refusal reads the same, so an answer never says that a file, a link or a model exists.
      const guest = await guestLinks.inside(session);
      if (!guest) throw new Refusal(404, NO_FILE);
      startGuestRead(guest, res);
      const allowed = async () => (await guestLinks.inside(session))?.guest === guest.guest && await guest.names(digest);
      // Both have to name it: the building guests have now, and the model's own record.
      if (!await guest.names(digest)) throw new Refusal(404, NO_FILE);
      const bytes = await namedMeshFile(guest.base, await models.headFor(guest.base, guest.model), digest, meshFiles);
      if (!bytes || !await allowed()) throw new Refusal(404, NO_FILE);
      // Nothing of a visit is kept once it is over.
      res.writeHead(200, { "cache-control": "no-store", "x-content-type-options": "nosniff", "content-type": "application/octet-stream",
        "content-length": bytes.byteLength, "content-disposition": "attachment", "cross-origin-resource-policy": "same-origin" });
      res.end(bytes);
      return;
    }
    // Who a guest may walk as: the people offered to everyone who walks, and those the building's own walks name.
    if (method === "POST" && pathname === "/api/walk/people") {
      let input: unknown;
      try { input = JSON.parse(await readBody(req)); }
      catch { throw new Refusal(400, "Open the link again."); }
      const asked = personAsked.safeParse(input);
      if (!asked.success) throw new Refusal(400, "Open the link again.");
      const { session, id, file = false } = asked.data;
      const guest = await guestLinks.inside(session);
      if (!guest) throw new Refusal(404, NO_FILE);
      startGuestRead(guest, res);
      const still = async () => (await guestLinks.inside(session))?.guest === guest.guest;
      return sendPerson(res, { id, file, named: id !== undefined && await guest.wears(id), still, cache: "no-store" });
    }
    if (method === "POST" && (pathname === "/api/walk/join" || pathname === "/api/walk/ice")) {
      if (!joins.allow(ipOf(req))) throw new Refusal(429, "Too many guests at once. Try again in one minute.");
      const text = await readBody(req);
      let input: unknown;
      try { input = JSON.parse(text); }
      catch { throw new Refusal(400, "Open the link again."); }
      if (pathname === "/api/walk/join") {
        const result = await guestLinks.join(input);
        if ("error" in result) throw new Refusal(result.status, result.error);
        return json(res, 200, result);
      }
      // Relay access costs money and works for any call, so only someone who has a place in the meeting gets it, for a short time.
      const guest = guestLinks.inMeeting(input);
      if (!guest) throw new Refusal(403, "Join the meeting first.");
      if (!guestRelays.allow(guest.guest) || !linkRelays.allow(guest.link)) throw new Refusal(429, "You've joined a lot of times in a few minutes. Wait a while, then try again.");
      const expiresAt = Date.now() + GUEST_RELAY_MS;
      const answer = await meetingRelayAnswer(config.meetingIce, expiresAt);
      if (!answer) throw new Refusal(503, "Voice relay unavailable. Retry voice or use chat.");
      return json(res, 200, answer);
    }
    const walk = pathname.match(/^\/api\/models\/([a-z0-9-]+(?:~[A-Za-z0-9_-]{1,64})?)\/walk\/(copy|status|keep|end)$/);
    if (method === "POST" && walk?.[1] && walk[2]) {
      if (!user) throw new Refusal(401, "Sign in to manage guest links.");
      const session = walk[1], base = baseModelOf(session);
      await ownModel(user, base);
      if (walk[2] === "end") return json(res, 200, guestLinks.finish(session, user.id));
      const told = async ({ active }: Awaited<ReturnType<typeof guestLinks.status>>) =>
        json(res, 200, { active: active && { ...active, linkedModels: (await ifc?.session(base))?.length ?? 0, direct: !config.meetingIce } });
      if (walk[2] === "keep") {
        const kept = await guestLinks.extend(session, user.id);
        if ("error" in kept) throw new Refusal(kept.status, kept.error);
        return told(kept);
      }
      if (walk[2] === "status") return told(await guestLinks.status(session, user.id));
      if (!starts.allow(user.id)) throw new Refusal(429, "Wait a minute before copying again.");
      const text = await readBody(req);
      let body: unknown;
      try { body = text ? JSON.parse(text) : {}; }
      catch { throw new Refusal(400, "Reload the page, then copy the link again."); }
      const hub = await models.copyAdmission(base, session, user.id, true) && await models.hubFor(base, session);
      if (!hub) throw new Refusal(404, "That branch was closed or no longer exists. Switch back to Main.");
      const result = await guestLinks.copy({ base, model: session, owner: user.id, hub, body });
      if ("error" in result) throw new Refusal(result.status, result.error);
      return told(result);
    }

    // Who a signed-in person may walk as. A script can place any of them by name, so none is kept from them.
    if (method === "GET" && pathname === "/api/walk-people") {
      if (!user) return json(res, 401, { error: "Sign in first." });
      const readDone = meshFileAsks.allow(user.id) ? meshFileReads.start(user.id) : null;
      if (!readDone) {
        res.setHeader("retry-after", "1");
        throw new Refusal(429, "Too many shapes were asked for at once. Wait a moment, then try again.");
      }
      res.once("close", readDone);
      return sendPerson(res, { id: url.searchParams.get("id") ?? undefined, file: url.searchParams.has("file"), named: true, still: async () => true, cache: "private, no-cache", has: req.headers["if-none-match"] });
    }

    // An imported object's exact shape, for someone who can open the copy of the model that names it.
    const meshFile = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/mesh-files\/(.*)$/);
    if (meshFile?.[1]) {
      if (method !== "GET" && method !== "HEAD") throw new Refusal(405, "Method not allowed.");
      if (!user) return json(res, 401, { error: "Sign in first." });
      const readDone = meshFileAsks.allow(user.id) ? meshFileReads.start(user.id) : null;
      if (!readDone) {
        res.setHeader("retry-after", "1");
        throw new Refusal(429, "Too many shapes were asked for at once. Wait a moment, then try again.");
      }
      res.once("close", readDone);
      const base = meshFile[1], branch = url.searchParams.get("branch");
      const copy = branch === null ? base : `${base}~${branch}`;
      const admitted = async () => {
        const found = await db.accessTo(user.id, base);
        return found ? models.copyAdmission(base, copy, user.id, found.access !== "view") : null;
      };
      // Every refusal reads the same, so an answer never says that a file, a branch or a model exists.
      const digest = safeDecodeUriComponent(meshFile[2] ?? "");
      if (!digest || !await liveFileGrant(req, user, admitted())) throw new Refusal(404, NO_FILE);
      const head = await models.headFor(base, copy);
      // The browser keeps the file and asks each time, so access is checked each time without reading or sending it again.
      const has = hasMeshFile(req.headers["if-none-match"], digest) && head !== null && meshFileNamed(head.elements, digest) !== null;
      const bytes = has ? null : await namedMeshFile(base, head, digest, meshFiles);
      if ((!has && !bytes) || !await liveFileGrant(req, user, admitted())) throw new Refusal(404, NO_FILE);
      const headers = { "cache-control": "private, no-cache", etag: `"${digest}"`, "x-content-type-options": "nosniff" };
      if (!bytes) {
        res.writeHead(304, headers).end();
        return;
      }
      res.writeHead(200, { ...headers, "content-type": "application/octet-stream", "content-length": bytes.byteLength,
        "content-disposition": "attachment", "cross-origin-resource-policy": "same-origin" });
      res.end(method === "HEAD" ? undefined : bytes);
      return;
    }

    const reference = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/uploads\/ifc(?:\/([a-f0-9-]{36}))?$/);
    const organize = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/uploads\/folders$/);
    const upload = reference ?? organize ?? pathname.match(/^\/api\/models\/([a-z0-9-]+)\/uploads(?:\/([a-f0-9-]{36})(?:\/(commit|cancel|content|audience))?)?$/);
    const activeUploads = uploads ?? ifc?.ifcUploads;
    if ((uploads || ifc) && upload?.[1]) {
      // Bearer access is limited to this route and the named Main model.
      // Never fall back to ambient cookies when a bearer grant is invalid.
      const bearer = req.headers.authorization;
      const signed = bearer !== undefined && !options.withVerifiedSession ? await verifyAccessToken(bearer, assistantAuth) : null;
      if (bearer !== undefined && ((signed?.cli?.kind !== "links" && signed?.cli?.kind !== "files") || signed.cli.target !== upload[1])) {
        return json(res, 403, { error: "Authorize model files for this model." });
      }
      const actor = signed?.user ?? user;
      if (!actor) return json(res, 401, { error: "Sign in first." });
      const model = upload[1], id = upload[2], action = upload[3];
      const grant = async () => {
        const lookup = db.accessTo(actor.id, model);
        if (!signed) return liveFileGrant(req, actor, lookup);
        const access = await lookup;
        const now = await verifyAccessToken(bearer, assistantAuth);
        return now?.grantId === signed.grantId && now.scope === signed.scope && now.user.id === actor.id ? access : null;
      };
      const access = await grant();
      if (!access) throw new Refusal(404, NO_FILE);
      if (organize) {
        if (!uploads?.folders) throw new Refusal(404, NO_FILE);
        if (method !== "POST") throw new Refusal(405, "Method not allowed.");
        if (signed || req.headers.origin !== config.origin || access.access === "view")
          throw new Refusal(403, "Open Files with edit access to organize uploads.");
        if (!folderChanges.allow(actor.id)) throw new Refusal(429, "Wait a minute before organizing more files.");
        const raw = await readBody(req);
        let body: unknown;
        try { body = JSON.parse(raw); } catch { throw new Refusal(400, "Invalid folder details."); }
        const change = folderChange.safeParse(body);
        if (!change.success) throw new Refusal(400, "Use a folder name up to 100 characters without slashes or control characters.");
        if (!await canWrite()) throw new Refusal(403, "Edit access is required.");
        const result = await uploads.folders.change(actor.id, model, change.data);
        if (!result) throw new Refusal(409, "Check for duplicate names, nonempty folders or changes to access and location. Refresh Files and try again.");
        return json(res, 200, result);
      }
      if (reference) {
        if (!ifc) throw new Refusal(404, NO_FILE);
        if (method === "GET" && !id) {
          const result = url.searchParams.has("session") ? await ifc.session(model)
            : await ifc.panel(model, access.access !== "view" && (!signed || signed.cli?.kind === "links"));
          if (!await grant()) throw new Refusal(404, NO_FILE);
          return json(res, 200, result);
        }
        if (method === "GET" && id) {
          const stored = await ifc.open(model, id);
          if (!stored) throw new Refusal(404, NO_FILE);
          if (!await grant().catch(() => null)) {
            await stored.body.cancel();
            throw new Refusal(404, NO_FILE);
          }
          return sendStored(res, stored, { "content-type": "application/octet-stream", "content-disposition": "attachment" }, 200);
        }
        if (url.searchParams.has("plan")) {
          if (method !== "POST" || id || signed || req.headers.origin !== config.origin) throw new Refusal(403, "Open plans in this model.");
          if (!planCuts.allow(actor.id)) throw new Refusal(429, "Wait before requesting another cut.");
          let input: unknown;
          try { input = JSON.parse(await readBody(req)); } catch { throw new Refusal(400, "Invalid view settings."); }
          const result = await ifc.plans(model, input, async () => !res.destroyed && !!await grant())
            .catch((error: unknown) => error instanceof PlanCutFailure ? error : null);
          if (!result || !await grant()) return json(res, 409, { error: "The linked plan is unavailable. Check access and reload the view." });
          if (result instanceof PlanCutFailure) return json(res, 409, {
            error: result.message, code: result.phase === "busy" ? "plan_busy" : undefined,
          });
          return json(res, 200, result);
        }
        if (method !== "POST" || id) throw new Refusal(405, "Method not allowed.");
        if (access.access === "view" || (signed ? signed.cli?.kind !== "links" : req.headers.origin !== config.origin))
          throw new Refusal(403, "Authorize IFC changes for this model.");
        if (!fileUploads.allow(actor.id)) throw new Refusal(429, "Wait before changing another link.");
        const raw = await readBody(req);
        let body: unknown;
        try { body = JSON.parse(raw); } catch { throw new Refusal(400, "Invalid IFC details."); }
        const result = await ifc.change(model, actor.id, actor.display_name, body, canWrite).catch(() => null);
        if (!result) return json(res, 409, { error: "Couldn’t save this link. Check the IFC, refresh the list and retry when conversion is available." });
        return json(res, 200, result);
      }
      if (!activeUploads) throw new Refusal(404, NO_FILE);
      if (method === "PUT" && action === "content" && id) {
        if (access.access === "view" || !sameOrigin(req) || (!signed && req.headers.origin !== config.origin))
          throw new Refusal(403, "Edit access is required.");
        if (req.headers["if-none-match"] !== "*" || req.headers["content-type"] !== "application/octet-stream" ||
            !await activeUploads.receive(actor.id, model, id, Number(req.headers["content-length"]), req, canWrite))
          throw new Refusal(409, "Upload unavailable or incomplete.");
        return json(res, 201, { id });
      }
      if (method === "POST") {
        if (access.access === "view" || (!signed && req.headers.origin !== config.origin)) throw new Refusal(403, "Edit access is required.");
        if (!id) {
          if (!fileUploads.allow(actor.id)) throw new Refusal(429, "Wait a minute before uploading more files.");
          const raw = await readBody(req);
          let body: unknown;
          try { body = JSON.parse(raw); } catch { throw new Refusal(400, "Invalid file details."); }
          const input = uploadInput.safeParse(body);
          if (!input.success) throw new Refusal(400, "Choose a supported file up to 512 MiB, an IFC up to 150 MiB, or a plain-text brief (.txt) up to 1 MiB.");
          if (!uploads && input.data.category !== "ifc") throw new Refusal(400, "Choose an IFC file up to 150 MiB.");
          const target = await activeUploads.start(actor.id, model, input.data);
          if (target === "full") throw new Refusal(413, "There isn’t enough upload space for this file.");
          if (!target || !await canWrite()) throw new Refusal(404, NO_FILE);
          return json(res, 201, target);
        }
        if (action === "cancel") {
          await activeUploads.cancel(actor.id, model, id);
          return json(res, 200, { cancelled: true });
        }
        if (action === "commit") {
          const item = await activeUploads.find(model, id, access.access, actor.id);
          if (!item) throw new Refusal(404, NO_FILE);
          const finished = await activeUploads.finish(actor.id, item, canWrite);
          if (finished === "invalid_text") throw new Refusal(400, "Plain-text briefs must be valid UTF-8 text without binary bytes.");
          if (finished !== "ok") throw new Refusal(409, "Upload expired, incomplete or access changed.");
          return json(res, 200, { id });
        }
        if (action === "audience") {
          const raw = await readBody(req);
          let body: unknown;
          try { body = JSON.parse(raw); } catch { throw new Refusal(400, "Invalid audience details."); }
          const parsed = uploadAudienceChange.safeParse(body);
          if (!parsed.success) throw new Refusal(400, "Choose audience 'all' or 'editors'.");
          const item = await activeUploads.find(model, id, access.access);
          if (!item) throw new Refusal(404, NO_FILE);
          if (item.audience === "editors" && parsed.data.audience === "all" && parsed.data.confirm !== true) {
            throw new Refusal(409, "Confirm making this restricted file visible to all model readers before changing its audience.");
          }
          const updated = "list" in activeUploads
            ? await activeUploads.setAudience(actor.id, model, id, parsed.data.audience, canWrite)
            : await activeUploads.setAudience(actor.id, model, id, parsed.data, canWrite);
          if (updated === "confirm") throw new Refusal(409, "Confirm making this restricted file visible to all model readers before changing its audience.");
          if (updated === "denied") throw new Refusal(403, "Edit access is required.");
          if (updated === "missing") throw new Refusal(404, NO_FILE);
          return json(res, 200, { id, audience: parsed.data.audience });
        }
      }
      async function canWrite() {
        const current = await grant();
        return !!current && current.access !== "view";
      }
      if (method === "GET" && !id) {
        if (!uploads) throw new Refusal(404, NO_FILE);
        if (url.searchParams.get("tree") === "1") {
          const page = uploadPage(url);
          const folders = await visibleFolders(uploads, model, access.access);
          const result = await catalogPage(uploads, model, access.access, folders ?? [], page);
          if ((await grant())?.access !== access.access) throw new Refusal(404, NO_FILE);
          return json(res, 200, { ...result, canEdit: result.canEdit && !!folders && !signed });
        }
        const files = await uploads.list(model, access.access, uploadPage(url));
        const after = await grant();
        if (!after || (after.access === "view" && files.some(f => f.audience === "editors"))) throw new Refusal(404, NO_FILE);
        return json(res, 200, {
          more: files.length > 100,
          files: files.slice(0, 100).map(({ id, name, category, size_bytes, audience }) => ({
            id, name, category, sizeBytes: size_bytes, audience,
          })),
        });
      }
      if ((method === "GET" || method === "HEAD") && id && !action) {
        const item = await activeUploads.find(model, id, access.access);
        if (!item) throw new Refusal(404, NO_FILE);
        const stillReadable = async () => {
          const current = await grant();
          if (!current || !canReadUpload(item.audience, current.access)) return false;
          return !!uploads || (await activeUploads.find(model, id, current.access))?.audience === item.audience;
        };
        // Panel links expire when the reference is switched or unlinked. Ordinary Files downloads stay independent.
        // Without full Files uploads (default disk IFC store), only pinned current linked-IFC downloads are served.
        const pinned = url.searchParams.has("referenceId") || url.searchParams.has("versionId");
        if (!uploads && !pinned) throw new Refusal(404, NO_FILE);
        const currentSource = async () => !pinned || !!await ifc?.isCurrentSource(model, item, url.searchParams);
        if (!await currentSource()) throw new Refusal(404, NO_FILE);
        if (method === "GET" && url.searchParams.has("metadata")) {
          if (!await stillReadable()) throw new Refusal(404, NO_FILE);
          return json(res, 200, { id, name: item.name, sizeBytes: item.size_bytes, category: item.category, audience: item.audience });
        }
        const total = item.size_bytes;
        const range = req.headers.range ? byteRange(req.headers.range, total) : undefined;
        if (range === null) {
          if (!uploads && !await stillReadable()) throw new Refusal(404, NO_FILE);
          return send(res, 416, "application/octet-stream", "", { "content-range": `bytes */${total}` });
        }
        const isBrief = item.category === "brief";
        const inlineType = isBrief ? undefined : (mediaType(item.name) ?? (/\.png$/i.test(item.name) ? "image/png" : /\.jpe?g$/i.test(item.name) ? "image/jpeg" : undefined));
        const headers = {
          "content-type": isBrief ? "text/plain; charset=utf-8" : (inlineType ?? "application/octet-stream"),
          "accept-ranges": "bytes",
          "content-disposition": inlineType && !url.searchParams.has("download") ? "inline" : uploadAttachment(item.name),
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "cross-origin-resource-policy": "same-origin",
          ...(range && { "content-range": `bytes ${range.start}-${range.end}/${total}` }),
        };
        const stored = await activeUploads.open(item, range);
        if (!stored) throw new Refusal(404, NO_FILE);
        // Opening remote storage can outlast a version change, unlink, demotion or revocation.
        if (!await currentSource().catch(() => false) || !await stillReadable().catch(() => false)) {
          await stored.body.cancel();
          throw new Refusal(404, NO_FILE);
        }
        if (method === "HEAD") {
          await stored.body.cancel();
          res.writeHead(range ? 206 : 200, { ...headers, "cache-control": "private, no-store", "content-length": stored.info.sizeBytes });
          res.end();
          return;
        }
        return sendStored(res, stored, headers, range ? 206 : 200);
      }
      throw new Refusal(405, "Method not allowed.");
    }

    const nativeReview = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/reconcile$/);
    if (nativeReview?.[1] && importLandDeps) {
      const destination = nativeReview[1];
      if (!user || req.headers.authorization !== undefined) throw new Refusal(401, "Sign in first.");
      const grant = () => liveFileGrant(req, user, db.accessTo(user.id, destination));
      const access = await grant();
      if (!access || access.access === "view") throw new Refusal(403, "You need edit access to the destination.");
      res.setHeader("cache-control", "private, no-store");
      if (method === "GET") {
        const readAccess = async (id: string) => (await liveFileGrant(req, user, db.accessTo(user.id, id)))?.access ?? null;
        const result = await reconciliationSources(models, db, user.id, destination, readAccess, url.searchParams.get("updates") === "1");
        return json(res, 200, { sources: result.sources });
      }
      if (method !== "POST" || req.headers.origin !== config.origin ||
          req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") throw new Refusal(403, "Open reconciliation in this app.");
      if (!proposalStarts.allow(user.id)) throw new Refusal(429, "Wait a minute before comparing again.");
      let body: unknown;
      try { body = JSON.parse(await readBody(req, 512 * 1024)); } catch { throw new Refusal(400, "Check the selection."); }
      const unlink = unlinkRequest.safeParse(body);
      if (unlink.success) {
        try {
          const prepared = await prepareUnlink(models, db, user.id, destination, unlink.data, async () => (await grant())?.access ?? null);
          return json(res, 200, await prepared.save());
        } catch { throw new Refusal(409, "Check destination access and Main revision."); }
      }
      const parsed = reconcileRequest.safeParse(body);
      if (!parsed.success) throw new Refusal(400, "Check the source revision and selection.");
      const actor = { id: user.id, name: user.display_name, kind: "human" as const };
      try {
        const reply = await reconcileModels(models, db, actor, destination, parsed.data, async id => {
          // Reading a shared model alone does not confer permission to retain it.
          const source = await liveFileGrant(req, user, db.accessTo(user.id, id));
          const to = await grant();
          return reconciliationRole(source?.access, to?.access);
        });
        return json(res, 200, reply);
      } catch (err) {
        return json(res, 409, { error: err instanceof Error ? err.message : "Check access and compare again." });
      }
    }

    const proposeRoute = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/ifc-import\/(state|preview|start|stop|run\/([a-f0-9-]{36}))$/);
    if (proposals && proposeRoute?.[1]) {
      // Propose changes is browser-session people-only (never bearer tokens).
      if (req.headers.authorization !== undefined) return json(res, 403, { error: "Propose changes is available in the web app." });
      if (!user) return json(res, 401, { error: "Sign in first." });
      const model = proposeRoute[1], action = proposeRoute[2], runId = proposeRoute[3];
      const grant = () => liveFileGrant(req, user, db.accessTo(user.id, model));
      const access = await grant();
      if (!access) throw new Refusal(404, NO_FILE);
      const canWrite = async () => {
        const current = await grant();
        return !!current && current.access !== "view";
      };
      if (method === "GET" && action === "state") {
        const referenceId = url.searchParams.get("referenceId") ?? "";
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(referenceId)) {
          return json(res, 400, { error: "That request is missing the linked model." });
        }
        const reply = await proposals.state(model, referenceId, user.id, access.access !== "view");
        if (!await grant()) throw new Refusal(404, NO_FILE);
        return json(res, reply.status, reply.body);
      }
      if (method === "GET" && runId) {
        const reply = proposals.progress(model, user.id, runId);
        return json(res, reply.status, reply.body);
      }
      if (method !== "POST") throw new Refusal(405, "Method not allowed.");
      if (req.headers.origin !== config.origin) throw new Refusal(403, "Open Propose changes in this app.");
      if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
        return json(res, 400, { error: "That request wasn't readable. Reload the page and try again." });
      }
      let body: unknown;
      try { body = JSON.parse(await readBody(req)); } catch {
        return json(res, 400, { error: "That request wasn't readable. Reload the page and try again." });
      }
      if (action === "stop") {
        const parsed = webProposalStopSchema.safeParse(body);
        if (!parsed.success) return json(res, 400, { error: "That request is missing the proposal to stop." });
        const reply = proposals.stop(model, user.id, parsed.data.runId);
        return json(res, reply.status, reply.body);
      }
      if (access.access === "view") return json(res, 403, { error: VIEW_ONLY_PROPOSE_REFUSAL });
      if (!proposalStarts.allow(user.id)) throw new Refusal(429, "Wait a minute before starting another proposal.");
      const actor = { id: user.id, name: user.display_name, kind: "human" as const };
      if (action === "preview") {
        const parsed = webProposalPreviewSchema.safeParse(body);
        if (!parsed.success) return json(res, 400, { error: "That request is missing the linked model to preview. Reload the page and try again." });
        const reply = await proposals.preview(model, actor, parsed.data, canWrite);
        return json(res, reply.status, reply.body);
      }
      if (action === "start") {
        const parsed = webProposalStartSchema.safeParse(body);
        if (!parsed.success) return json(res, 400, { error: "That request is missing what it needs (the linked model and the branch's name, up to 70 characters)." });
        const reply = await proposals.start(model, actor, parsed.data, canWrite);
        return json(res, reply.status, reply.body);
      }
      throw new Refusal(404, NO_FILE);
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/media/showcase-flythrough-theme.ogg") {
      const theme = await readFile(path.join(APP_DIR, "../../packages/bim-devserver/assets/showcase-flythrough-theme.ogg"));
      const range = req.headers.range ? byteRange(req.headers.range, theme.length) : undefined;
      if (range === null) return send(res, 416, "audio/ogg", "", { "content-range": `bytes */${theme.length}` });
      const bytes = range ? theme.subarray(range.start, range.end + 1) : theme;
      return send(res, range ? 206 : 200, "audio/ogg", bytes, {
        "accept-ranges": "bytes", "content-length": String(bytes.length), "cache-control": "public, max-age=3600",
        ...(range && { "content-range": `bytes ${range.start}-${range.end}/${theme.length}` }),
      });
    }
    if (method === "GET" && pathname === "/healthz") return json(res, 200, { ok: true });
    if (method === "GET" && pathname === "/static/app.css") return send(res, 200, "text/css; charset=utf-8", await bundleCss(), { "cache-control": "public, max-age=300" });
    if (method === "GET" && pathname === "/static/confirm.js") return send(res, 200, "text/javascript; charset=utf-8", await readFile(path.join(APP_DIR, "public/confirm.js")), { "cache-control": "public, max-age=300" });
    if (method === "GET" && pathname === "/static/approvals.js") return send(res, 200, "text/javascript; charset=utf-8", await readFile(path.join(APP_DIR, "public/approvals.js")), { "cache-control": "public, max-age=300" });
    if (method === "GET" && pathname === "/static/menus.js") return send(res, 200, "text/javascript; charset=utf-8", await readFile(path.join(APP_DIR, "public/menus.js")), { "cache-control": "public, max-age=300" });
    if (method === "GET" && pathname === "/static/approval-feedback.js") return send(res, 200, "text/javascript; charset=utf-8", await readFile(path.join(APP_DIR, "public/approval-feedback.js")), { "cache-control": "public, max-age=300" });
    if (method === "GET" && pathname === "/static/my-models.js") return send(res, 200, "text/javascript; charset=utf-8", await bundleClient("my-models"), { "cache-control": "public, max-age=300" });
    if (method === "GET" && pathname === "/static/showcase-cover.js") return send(res, 200, "text/javascript; charset=utf-8", await bundleClient("showcase-cover"));
    if (method === "GET" && pathname === "/static/uploads.js") return send(res, 200, "text/javascript; charset=utf-8", await bundleClient("uploads"));
    if (method === "GET" && pathname === "/static/settings.js") return send(res, 200, "text/javascript; charset=utf-8", await bundleClient("settings"), { "cache-control": "public, max-age=300" });

    if (method === "GET" && pathname === "/") return user ? redirect(res, "/models") : html(res, 200, landingPage(config));

    if (pathname === "/login") {
      if (method === "GET") {
        const returnTo = safeReturn(url.searchParams.get("return_to"));
        const headers = returnTo.startsWith("/invitations/") || returnTo.startsWith("/shared-sheets/") ? TOKEN_PAGE : {};
        return user ? redirect(res, returnTo, headers) : html(res, 200, loginPage(config, { returnTo }), headers);
      }
      if (method === "POST") {
        const form = await readForm(req);
        const email = (form.get("email") ?? "").trim().toLowerCase();
        const password = form.get("password") ?? "";
        const returnTo = safeReturn(form.get("return_to"));
        if (!throttle.allow(`login:${ipOf(req)}`)) return html(res, 429, loginPage(config, { email, returnTo, flash: { kind: "error", text: "Too many tries from here. Wait ten minutes, then try again." } }));
        if (config.supabase) {
          // Pre-migration local accounts still hold an scrypt hash; the right password opens them without linking anything.
          const localAccount = async (): Promise<UserRow | null> => {
            const legacy = email ? await db.userByEmail(email) : null;
            return legacy?.password_hash && (await verifyPassword(password, legacy.password_hash)) ? legacy : null;
          };
          try {
            const signedIn = await signInWithPassword(config.supabase, { email, password }, options.fetchImpl);
            const synced = await syncSupabaseUser(signedIn.user);
            if (synced === "email_in_use") {
              // The Supabase user stays unattached, but whoever knows this account's own password is its owner.
              const legacy = await localAccount();
              if (legacy) return redirect(res, returnTo, { "set-cookie": await startSession(legacy.id, "password", req) });
              return html(res, 409, loginPage(config, { email, returnTo, flash: { kind: "error", text: "That email belongs to an existing MutinyBIM account. Log in with that account's password, or reset it." } }));
            }
            if (!synced) return html(res, 403, loginPage(config, { email, returnTo, flash: { kind: "error", text: "New accounts can't be made on this server right now." } }));
            return redirect(res, returnTo, { "set-cookie": await startSession(synced.user.id, "password", req) });
          } catch (err) {
            if (!(err instanceof SupabaseAuthError)) throw err;
            if (err.code === "invalid_credentials") {
              const legacy = await localAccount();
              if (legacy) return redirect(res, returnTo, { "set-cookie": await startSession(legacy.id, "password", req) });
            }
            return html(res, err.status, loginPage(config, { email, returnTo, flash: { kind: "error", text: err.words } }));
          }
        }
        const found = email ? await db.userByEmail(email) : null;
        const ok = found?.password_hash ? await verifyPassword(password, found.password_hash) : false;
        if (!found || !ok) {
          const words = found && !found.password_hash ? "This account signs in through a linked account (no password). Use the button below." : "That email and password don't match an account. Check both and try again.";
          return html(res, 401, loginPage(config, { email, returnTo, flash: { kind: "error", text: words } }));
        }
        return redirect(res, returnTo, { "set-cookie": await startSession(found.id, "password", req) });
      }
    }

    if (pathname === "/forgot") {
      const mail = mailer !== null;
      if (method === "GET") return user ? redirect(res, "/settings#password") : html(res, 200, forgotPage(config, { mail }));
      if (method === "POST" && (config.supabase || mail)) {
        const form = await readForm(req);
        const email = (form.get("email") ?? "").trim().toLowerCase();
        if (!throttle.allow(`forgot:${ipOf(req)}`)) return html(res, 429, forgotPage(config, { email, mail, flash: { kind: "error", text: "Too many reset requests from here. Wait ten minutes, then try again." } }));
        if (!EMAIL_SHAPE.test(email)) return html(res, 400, forgotPage(config, { email, mail, flash: { kind: "error", text: "Enter a full email address, like name@example.com." } }));
        const sent = `If an account uses ${email}, we sent a password reset link. Check your inbox.`;
        if (!config.supabase) {
          // Reply before the lookup, so the time it takes can't tell anyone whether the account exists.
          html(res, 200, forgotPage(config, { email, mail, flash: { kind: "ok", text: sent } }));
          return afterReplying(() => mailResetLink(email));
        }
        const { verifier, challenge } = pkcePair();
        const state = randomToken();
        await db.saveOAuthState({ state, provider: "supabase-recovery", codeVerifier: verifier, returnTo: "/reset-password" });
        try {
          await requestPasswordReset(config.supabase, { email, redirectTo: supabaseCallbackUri(), codeChallenge: challenge }, options.fetchImpl);
        } catch (err) {
          if (err instanceof SupabaseAuthError && err.status === 429) {
            return html(res, 429, forgotPage(config, { email, mail, flash: { kind: "error", text: err.words } }));
          }
          console.error("[mutinybim-web] supabase password reset request failed", { err });
        }
        return html(res, 200, forgotPage(config, { email, mail, flash: { kind: "ok", text: sent } }), {
          "set-cookie": makeCookie(SUPABASE_PKCE_COOKIE, state, 900, "/auth/supabase/callback"),
        });
      }
    }

    if (pathname === "/reset-password" && config.supabase) {
      const recoveryToken = cookies(req).get(SUPABASE_RECOVERY_COOKIE) ?? null;
      if (!user || !recoveryToken) return redirect(res, "/forgot");
      if (method === "GET") return html(res, 200, supabaseResetPage({ email: user.email }));
      if (method === "POST") {
        const password = (await readForm(req)).get("password") ?? "";
        if (password.length < 8) return html(res, 400, supabaseResetPage({ email: user.email, flash: { kind: "error", text: "Use a password of at least 8 characters." } }));
        try {
          await updatePassword(config.supabase, { accessToken: recoveryToken, password }, options.fetchImpl);
        } catch (err) {
          if (!(err instanceof SupabaseAuthError)) throw err;
          return html(res, err.status, supabaseResetPage({ email: user.email, flash: { kind: "error", text: err.words } }));
        }
        await revokeUserCredentials(user.id, null);
        console.log("[mutinybim-web] password reset through supabase recovery", { userId: user.id });
        return redirect(res, "/models?reset=1", {
          "set-cookie": [makeCookie(SUPABASE_RECOVERY_COOKIE, "", 0, "/reset-password"), await startSession(user.id, "reset", req)],
        });
      }
    }

    const reset = pathname.match(/^\/reset\/([A-Za-z0-9_-]{20,80})$/);
    if (reset?.[1]) {
      const tokenHash = digest(reset[1]);
      const person = await db.userByPasswordReset(tokenHash);
      if (method === "GET") return html(res, person ? 200 : 410, resetPage({ token: reset[1], email: person?.email ?? null }), TOKEN_PAGE);
      if (method === "POST") {
        if (!person) return html(res, 410, resetPage({ token: reset[1], email: null }), TOKEN_PAGE);
        const password = (await readForm(req)).get("password") ?? "";
        if (password.length < 8) return html(res, 400, resetPage({ token: reset[1], email: person.email, flash: { kind: "error", text: "Use a password of at least 8 characters." } }), TOKEN_PAGE);
        // The link is checked again where it is used up: of two uses at once, only one saves a password.
        const redeemed = await db.redeemPasswordReset(tokenHash, await hashPassword(password));
        if (!redeemed) return html(res, 410, resetPage({ token: reset[1], email: null }), TOKEN_PAGE);
        await revokeUserCredentials(redeemed.id, null);
        console.log("[mutinybim-web] password reset with a reset link", { userId: redeemed.id });
        return redirect(res, "/models?reset=1", { "set-cookie": await startSession(redeemed.id, "reset", req) });
      }
    }

    if (method === "GET" && pathname === "/terms") return html(res, 200, termsPage());
    if (method === "GET" && pathname === "/privacy") return html(res, 200, privacyPage());

    if (pathname === "/signup") {
      if (method === "GET") {
        const returnTo = safeReturn(url.searchParams.get("return_to"));
        const headers = returnTo.startsWith("/invitations/") || returnTo.startsWith("/shared-sheets/") ? TOKEN_PAGE : {};
        return user ? redirect(res, returnTo, headers) : html(res, 200, signupPage(config, { returnTo }), headers);
      }
      if (method === "POST") {
        const form = await readForm(req);
        const returnTo = safeReturn(form.get("return_to"));
        const headers = returnTo.startsWith("/invitations/") || returnTo.startsWith("/shared-sheets/") ? TOKEN_PAGE : {};
        if (!config.signupOpen) return html(res, 403, signupPage(config, { returnTo }), headers);
        const destination = returnTo === "/models" ? "/models?welcome=1" : returnTo;
        const email = (form.get("email") ?? "").trim().toLowerCase();
        const name = (form.get("name") ?? "").trim().slice(0, 80);
        const password = form.get("password") ?? "";
        const fail = (text: string, status = 400) => html(res, status, signupPage(config, { email, name, returnTo, flash: { kind: "error", text } }), headers);
        if (!throttle.allow(`signup:${ipOf(req)}`)) return fail("Too many sign-ups from here. Wait ten minutes, then try again.", 429);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("Enter a full email address, like name@example.com.");
        if (!name) return fail("Enter your name; it's what people editing with you see.");
        if (password.length < 8) return fail("Use a password of at least 8 characters.");
        // The sign-up page requires the agreement box (HTML `required`, so a
        // browser can't submit without it). A post that sends no `agree` field
        // at all, such as the app's own tests, is accepted; an explicit "no"
        // is refused.
        if (form.has("agree") && form.get("agree") !== "1") return fail("Tick the box to agree to the Terms of use and the Privacy notice.");
        if (config.supabase) {
          const { verifier, challenge } = pkcePair();
          const state = randomToken();
          await db.saveOAuthState({ state, provider: "supabase-signup", codeVerifier: verifier, returnTo });
          try {
            const signedUp = await signUpWithPassword(config.supabase, { email, password, displayName: name, redirectTo: supabaseCallbackUri(), codeChallenge: challenge }, options.fetchImpl);
            if (signedUp.alreadyExists) return fail("An account with that email already exists. Log in instead.", 409);
            if (signedUp.needsConfirmation) {
              return html(res, 200, loginPage(config, { email, returnTo, flash: { kind: "ok", text: `Check your email — we sent a confirmation link to ${email}. Open it to finish creating your account.` } }), {
                ...headers,
                "set-cookie": makeCookie(SUPABASE_PKCE_COOKIE, state, 900, "/auth/supabase/callback"),
              });
            }
            const synced = await syncSupabaseUser({ ...signedUp.user, displayName: name });
            if (synced === "email_in_use") return fail("An account with that email already exists. Log in instead.", 409);
            if (!synced) return fail("New accounts can't be made on this server right now.", 403);
            console.log("[mutinybim-web] account made", { userId: synced.user.id, auth: "supabase" });
            return redirect(res, destination, { "set-cookie": await startSession(synced.user.id, "password", req) });
          } catch (err) {
            if (!(err instanceof SupabaseAuthError)) throw err;
            return fail(err.words, err.status);
          }
        }
        if (await db.userByEmail(email)) return fail("An account with that email already exists. Log in instead.", 409);
        const created = await db.createUser({ id: randomUUID(), email, displayName: name, passwordHash: await hashPassword(password) });
        console.log("[mutinybim-web] account made", { userId: created.id });
        redirect(res, destination, { "set-cookie": await startSession(created.id, "password", req) });
        if (mailer) afterReplying(() => mailConfirmation(created));
        return;
      }
    }

    if (method === "POST" && pathname === "/logout") {
      const token = cookies(req).get(SESSION_COOKIE);
      if (token) {
        const hash = digest(token);
        await db.deleteSession(hash);
        disconnectSession(hash);
      }
      return redirect(res, "/", { "set-cookie": sessionCookie("", 0) });
    }

    if (method === "GET" && pathname === "/auth/supabase/google/start") {
      if (!config.supabase?.google) throw new Refusal(404, "Google sign-in isn't set up on this server.");
      const returnTo = safeReturn(url.searchParams.get("return_to"));
      const { verifier, challenge } = pkcePair();
      const state = randomToken();
      await db.saveOAuthState({ state, provider: "supabase-google", codeVerifier: verifier, returnTo });
      const target = googleAuthorizeUrl(config.supabase, { redirectTo: supabaseCallbackUri(), codeChallenge: challenge });
      return redirect(res, target, { "set-cookie": makeCookie(SUPABASE_PKCE_COOKIE, state, 900, "/auth/supabase/callback") });
    }

    if (method === "GET" && pathname === "/auth/supabase/callback") {
      return handleSupabaseCallback(req, res, url);
    }

    const authStart = pathname.match(/^\/auth\/([a-z0-9-]+)\/start$/);
    if (method === "GET" && authStart?.[1]) {
      const provider = providerOf(authStart[1]);
      const returnTo = safeReturn(url.searchParams.get("return_to"));
      const linking = url.searchParams.get("link") === "1";
      if (linking && !user) return redirect(res, "/login?return_to=%2Fsettings");
      try {
        const browserNonce = randomToken();
        const target = await startSignIn({ provider, redirectUri: callbackUri(provider), returnTo: linking ? `link:${returnTo}` : returnTo, db, browserNonce, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
        return redirect(res, target, { "set-cookie": makeCookie(OAUTH_BIND_COOKIE, browserNonce, 900, `/auth/${provider.id}/callback`) });
      } catch (err) {
        if (!(err instanceof SignInError)) throw err;
        console.error("[mutinybim-web] starting a provider sign-in failed", { provider: provider.id, err: err.message });
        return html(res, 502, loginPage(config, { returnTo, flash: { kind: "error", text: err.words } }));
      }
    }
    const linkPromptDismiss = pathname.match(/^\/auth\/([a-z0-9-]+)\/link-prompt\/dismiss$/);
    if (user && method === "POST" && linkPromptDismiss?.[1]) {
      const provider = providerOf(linkPromptDismiss[1]);
      await db.answerLinkedOffer(user.id, `link-prompt:${provider.id}`);
      return redirect(res, "/models");
    }
    const linkedRoute = pathname.match(/^\/auth\/([a-z0-9-]+)\/models\/(start|callback|offer)$/);
    if (linkedRoute?.[1] && linkedRoute[2]) {
      const provider = linkedProviderOf(linkedRoute[1]);
      if (!user) return redirect(res, `/login?return_to=${encodeURIComponent(linkedRoute[2] === "callback" ? "/models" : pathname + url.search)}`);
      const returnTo = safeReturn(url.searchParams.get("return_to"));
      try {
        if (method === "GET" && linkedRoute[2] === "offer") return html(res, 200, linkedOfferPage(config, user, provider, returnTo));
        if (method === "POST" && linkedRoute[2] === "offer") {
          await db.answerLinkedOffer(user.id, provider.id);
          return redirect(res, safeReturn((await readForm(req)).get("return_to")));
        }
        if (method === "GET" && linkedRoute[2] === "start") {
          await db.answerLinkedOffer(user.id, provider.id);
          const browserNonce = randomToken();
          return redirect(res, await linkedHosts.start(provider, user, returnTo, browserNonce), {
            "set-cookie": makeCookie(OAUTH_BIND_COOKIE, browserNonce, 900, `/auth/${provider.id}/models/callback`),
          });
        }
        if (method === "GET" && linkedRoute[2] === "callback") return await handleLinkedCallback(req, res, url, provider);
      } catch (err) {
        if (!(err instanceof SignInError)) throw err;
        console.error("[mutinybim-web] linking a host's models failed", { provider: provider.id, err: err.message });
        const view = await modelsView(user, { kind: "error", text: err.words }, 502);
        return html(res, view.status, view.body);
      }
    }
    const authCallback = pathname.match(/^\/auth\/([a-z0-9-]+)\/callback$/);
    if (method === "GET" && authCallback?.[1]) {
      const provider = providerOf(authCallback[1]);
      try {
        return await handleAuthCallback(req, res, url, provider);
      } catch (err) {
        if (!(err instanceof SignInError)) throw err;
        console.error("[mutinybim-web] finishing a provider sign-in failed", { provider: provider.id, err: err.message });
        return html(res, 502, loginPage(config, { returnTo: "/models", flash: { kind: "error", text: err.words } }));
      }
    }

    // Recipient-specific issued sheet links (#3237): require the designated authenticated recipient, never model access.
    const issuedSheetShareDeps: IssuedSheetShareRouteDeps = {
      config,
      db,
      fileStore,
      sessionUser,
      sameOrigin,
      allowCreate: (userId) => sheetShareLimit.allow(userId),
      readJsonBody,
      readForm,
      sendHtml: (response, status, body, headers) => html(response, status, body, headers),
      sendRedirect: (response, location, headers) => redirect(response, location, headers),
      sendStored,
      openedOrRefuse,
    };
    if (await handleIssuedSheetRecipient(issuedSheetShareDeps, req, res, pathname, user)) return;

    // Stored files answer a signed-in browser or an assistant's bearer token.
    if (await serveStoredFile(req, res, pathname, user)) return;

    // A review refresh must never mistake a login redirect or an ordinary
    // editor page for confirmation of an existing decision.
    const expectedVersion = editorPage && method === "GET" ? req.headers["x-approval-version"] : undefined;
    if (expectedVersion !== undefined) {
      if (!user) return json(res, 401, { current: false });
      if (!sameOrigin(req) || !options.approvalProvider || !url.searchParams.get("approval") ||
        typeof expectedVersion !== "string" || !/^[a-f0-9]{64}$/.test(expectedVersion)) return json(res, 409, { current: false });
    }
    // Everything below needs a signed-in person.
    if (!user) {
      if (pathname.startsWith("/api/")) return json(res, 401, { error: "You are signed out. Log in again." });
      if (method === "GET" && (pathname.startsWith("/m/") || pathname.startsWith("/models/") || pathname.startsWith("/files/") || ["/models", "/organizations", "/meet", "/settings", "/connect", "/quote", "/approvals"].includes(pathname) || pathname.startsWith("/approvals/") || pathname === "/oauth/authorize")) {
        return redirect(res, `/login?return_to=${encodeURIComponent(pathname + url.search)}`);
      }
    }

    if (user && pathname === "/api/hosted/merges") {
      if (method !== "POST") return json(res, 405, { error: "Use the editor to review a merge." });
      const token = sessionToken(req);
      if (!token || !req.headers.origin || req.headers["x-merge-user"] !== user.id ||
          req.headers["content-type"]?.split(";")[0] !== "application/json") {
        return json(res, 403, { error: "Reload the editor before reviewing merges." });
      }
      // Give only a validated comment picture extra room. Other merge actions
      // and the rest of the comment retain the ordinary form budget.
      const body = await readBody(req, BODY_LIMIT + REVIEW_PICTURE_LIMIT);
      let input;
      try { input = mergeRequest.parse(JSON.parse(body)); }
      catch { return json(res, 400, { error: "Invalid merge request." }); }
      const pictureChars = input.request.action === "pullComment" ? input.request.image?.dataUrl.length ?? 0 : 0;
      if (Buffer.byteLength(body) > BODY_LIMIT + pictureChars) throw new Refusal(413, "That form was too large.");
      const access = await db.accessTo(user.id, input.projectId);
      if (!access || access.access === "view") return json(res, 404, { error: "This merge isn't available to you." });
      try {
        const merges = await models.mergesFor?.(input.projectId);
        if (!merges) return json(res, 503, { error: "This host does not support branch review." });
        const result = await merges.handle({ userId: user.id, tokenHash: digest(token) }, input.request);
        // Only the on-demand comparison carries two full model snapshots.
        if ("comparison" in result && result.comparison && req.headers["accept-encoding"]?.split(",").some(v => v.trim() === "gzip")) {
          const compressed = await compress(JSON.stringify(result), { level: 1 });
          return send(res, 200, "application/json", compressed, { "content-encoding": "gzip", vary: "Accept-Encoding" });
        }
        return json(res, 200, result);
      } catch (err) {
        if (err instanceof MergeRefusal) return json(res, err.status, { error: err.message });
        console.error("[mutinybim-web] merge review unavailable", { action: input.request.action, ...errorSummary(err) });
        return json(res, 503, { error: "Merge review is unavailable. Try again." });
      }
    }

    if (user && pathname.startsWith("/api/library/")) {
      // Model sharing does not grant catalog publishing rights. Until the host
      // has a library role and verified team, only personal saves are allowed.
      if (await libraryAssetStore.handleNodeRequest(req, res, {
        actorUserId: user.id,
        actorTeamId: null,
        authorizeWrite: async (_request, scope) => {
          if (scope !== undefined && scope !== "personal") {
            return { ok: false, status: 403, error: "Shared library publishing is unavailable." };
          }
          if (!libraryWrites.allow(user.id) || (pathname === "/api/library/blobs" && !libraryUploads.allow(user.id))) {
            return { ok: false, status: 429, error: "Too many library writes. Try again in a minute." };
          }
          return { ok: true };
        },
      })) return;
    }

    if (user && pathname === "/api/site-context") {
      if (await siteContextHandler(req, res, url)) return;
    }

    if (options.earlyAccess && pathname === "/early-access") {
      const provider = options.earlyAccess;
      if (!user) return redirect(res, "/login?return_to=%2Fearly-access");
      if (method === "POST") {
        if (req.headers.origin !== config.origin || req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") {
          throw new Refusal(403, "Return to My models and try again.");
        }
        const choice = readChoice(await readForm(req), user, provider.offer);
        if (!choice || (await sessionUser(req))?.id !== user.id) {
          return html(res, 400, messagePage(config, user, "Check your signup", "Check your account, name, firm, role and contact permission.", { href: "/early-access", label: "Review details" }));
        }
        try {
          await provider.respond(user.id, choice);
        } catch {
          return html(res, 503, messagePage(config, user, "Couldn’t save your choice", "Try again in a moment.", { href: "/early-access", label: "Try again" }));
        }
        return redirect(res, choice.action === "join" ? "/early-access" : "/models?early=" + choice.action);
      }
      if (method === "GET") {
        const status = await invitationStatus(provider, user.id);
        if (!status) return html(res, 503, messagePage(config, user, "Early access is unavailable", "Try again later.", { href: "/models", label: "Back to my models" }));
        return html(res, 200, earlyAccessPage(config, user, provider.offer, status, url.searchParams));
      }
    }

    if (pathname === "/api/organization-library") {
      if (!user || req.headers["x-library-user"] !== user.id) return json(res, 403, { error: "Your account changed. Reload the editor." });
      if (method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) {
        return json(res, 400, { error: "Send a JSON library request." });
      }
      const text = await readBody(req, 2 * 1024 * 1024);
      let input: unknown;
      try { input = JSON.parse(text); }
      catch { return json(res, 400, { error: "Check the library file." }); }
      if (input && typeof input === "object" && "bundle" in input && !libraryUploads.allow(user.id)) {
        return json(res, 429, { error: "Too many library uploads. Try again in a minute." });
      }
      const result = await libraryRequest(db, user.id, input);
      return json(res, result.status, result.body);
    }
    if (user && pathname === "/organizations") {
      if (method === "GET") {
        const directory = await db.organizations.read(user.id, undefined, true);
        const [inventory, recoveries] = await Promise.all([
          companyInventory(db, user.id, directory),
          directory.groups.some(g => g.role === "owner") ? db.companyModels.recoveries(user.id) : [],
        ]);
        return html(res, 200, organizationsPage(config, user, directory, !!mailer, inventory, recoveries));
      }
      if (method === "POST") {
        const form = await readForm(req);
        const action = form.get("action");
        const team = form.get("team") ?? "";
        const id = form.get("id") ?? "";
        if (action === "ownerSettings") {
          const mode = form.get("ownerRecovery");
          const parsed = modelAccessRequestSchema.safeParse({ ...Object.fromEntries(form),
            ownerRecovery: mode === "true" ? true : mode === "false" ? false : null });
          if (!parsed.success || parsed.data.action !== "ownerSettings") {
            throw new Refusal(400, "Check the primary owner and recovery policy in Organizations.");
          }
          await ownerSettingsAction(db, user, parsed.data, true, async () => {
            if ((await sessionUser(req))?.id !== user.id) throw new Refusal(404, NOT_YOURS);
          });
          return redirect(res, `/organizations#org-${parsed.data.organization}`);
        }
        let change: OrganizationChange;
        if (action === "create") {
          const name = oneLine(form.get("name") ?? "", 81);
          if (!name || name.length > 80) throw new Refusal(400, "Give the organization a name up to 80 characters long.");
          if (!starts.allow(user.id)) throw new Refusal(429, "Wait a minute before creating another organization.");
          change = { action, name, team: randomUUID() };
        } else if (action === "invite") {
          const emails = [...new Set((form.get("emails") ?? "").split(/[\s,;]+/).filter(Boolean).map(normalizeInviteEmail))];
          if (!emails.length || emails.length > 30 || emails.some((e) => !EMAIL_SHAPE.test(e) || e.length > 254 || /[<>]/.test(e))) {
            throw new Refusal(400, "Check each email address. Paste up to 30 separated by commas or new lines.");
          }
          if (emails.includes(normalizeInviteEmail(user.email))) throw new Refusal(400, "You already belong to this organization. Remove your own address.");
          if (!inviteLimit.allow(user.id, emails.length)) throw new Refusal(429, "Too many invitations this hour. Try a smaller list or wait an hour.");
          change = { action, team, invitations: emails.map((email) => ({ id: randomUUID(), email })) };
        } else if (action === "accept" || action === "decline" || action === "cancel") {
          change = { action, id };
        } else if (action === "manageShare") {
          const model = form.get("model");
          const grant = form.get("grant");
          const previous = form.get("previous");
          if (!model || !team || !id || (grant !== "view" && grant !== "edit" && grant !== "remove") ||
              (previous !== "view" && previous !== "edit")) throw new Refusal(400, "Check the model and access level.");
          change = { action, team, model, id, grant: grant === "remove" ? null : grant, previous };
        } else if (action === "roles") {
          const included = form.getAll("includedRole");
          const tasks = form.getAll("includedCapability");
          const current = Object.keys(capabilities);
          const policy = rolePolicy.safeParse(Object.fromEntries(assignableRole.options.map(role => [role, form.getAll(role)])));
          if (!team || !policy.success || included.length !== assignableRole.options.length ||
              !assignableRole.options.every(role => included.includes(role)) ||
              tasks.length !== current.length || !current.every(task => tasks.includes(task))) {
            throw new Refusal(400, "Reload the page and review all permissions for each role.");
          }
          change = { action, team, previous: submittedPolicy(form.get("previous")), policy: policy.data };
        } else if (action === "assignRole" || action === "permissions" || action === "remove" || action === "promote" || action === "demote") {
          const person = form.get("person") ?? "";
          const since = form.get("since") ?? "";
          if (!person || !Number.isFinite(Date.parse(since))) throw new Refusal(400, "Reload the organization and try again.");
          if (action === "assignRole") {
            const role = assignableRole.safeParse(form.get("role"));
            if (!role.success) throw new Refusal(400, "Choose a valid organization role.");
            change = { action, team, person, since, role: role.data, previous: form.get("previous") ?? "",
              policy: submittedPolicy(form.get("policy")) };
          } else if (action === "permissions") {
            const rights = permissions.safeParse(form.getAll("permission"));
            if (!rights.success) throw new Refusal(400, "Choose valid organization permissions.");
            change = { action, team, person, since, previous: form.get("previous") ?? "", rights: rights.data,
              ...(form.has("policy") ? { policy: submittedPolicy(form.get("policy")) } : {}) };
          } else change = { action, team, person, since };
        } else throw new Refusal(400, "Choose an organization action.");
        if (!await db.organizations.change(user.id, change)) {
          throw new Refusal(409, "Access is unavailable or has changed. Check your confirmed email and reopen Organizations.");
        }
        if (change.action === "manageShare") await refreshOrganizationAccess(undefined, change.model);
        if (change.action === "accept" || change.action === "remove") {
          await refreshOrganizationAccess(change.action === "remove" ? change.person : user.id);
        }
        if (change.action === "invite" && mailer) {
          const invitations = change.invitations;
          afterReplying(async () => {
            for (const invite of invitations) {
              if (!inviteMailLimit.allow(invite.email)) continue;
              try {
                await mailer.send(organizationMail(config.origin, invite.email, user.display_name));
              } catch (err) {
                console.error("[mutinybim-web] organization invitation email failed", { id: invite.id, code: errorCode(err) });
              }
            }
          });
        }
        return redirect(res, action === "accept" || action === "decline" ? "/models" : "/organizations");
      }
    }
    const organizationShare = pathname.match(/^\/models\/([a-z0-9-]+)\/organizations$/);
    if (user && method === "POST" && organizationShare?.[1]) {
      const model = await ownModel(user, organizationShare[1]);
      const form = await readForm(req);
      const team = form.get("team") ?? "";
      const grant = form.get("grant");
      const previous = form.get("previous");
      const action = form.get("action");
      if (action === "delegate" || action === "revoke") {
        const id = action === "delegate" ? randomUUID() : form.get("id");
        if (!team || !id || (previous !== "view" && previous !== "edit")) throw new Refusal(400, "Check the current share.");
        if (!await db.organizations.change(user.id, { action, model: model.id, team, id, previous })) {
          throw new Refusal(409, "Could not change delegation. Reopen Share to check the current permissions.");
        }
        return redirect(res, `/models/${model.id}/share`);
      }
      if (!team || (grant !== "view" && grant !== "edit" && grant !== "remove") ||
          (previous !== "view" && previous !== "edit" && previous !== "")) throw new Refusal(400, "Check the organization and access level.");
      const saved = await db.organizations.change(user.id, { action: "share", team, model: model.id,
        grant: grant === "remove" ? null : grant, previous: previous || null });
      if (!saved) throw new Refusal(409, "Could not change access. Reopen Share to check the current organization and permissions.");
      await refreshOrganizationAccess(undefined, model.id);
      return redirect(res, `/models/${model.id}/share`);
    }
    if (user && pathname === "/models") {
      if (method === "GET") {
        const welcome = url.searchParams.get("welcome") === "1";
        await creator.recover(user.id);
        const deleted = url.searchParams.get("deleted");
        const joined = url.searchParams.get("joined");
        const flash = welcome ? { kind: "ok" as const, text: `Welcome, ${user.display_name}. Press New model to make your first one.` }
          : deleted ? { kind: "ok" as const, text: `Deleted “${deleted}”.` }
          : joined ? { kind: "ok" as const, text: `Accepted. “${joined.slice(0, 120)}” is in the list below.` }
          : url.searchParams.get("invitation") === "declined" ? { kind: "ok" as const, text: "Invitation declined. Nothing was shared." }
          : url.searchParams.get("reset") === "1" ? { kind: "ok" as const, text: "Your new password is saved. You were signed out everywhere else." }
          : null;
        const linkedId = url.searchParams.get("linked_models");
        const linkedProvider = linkedId ? linkedHosts.provider(linkedId) : null;
        const linkedSignInId = url.searchParams.get("linked");
        const linkedSignIn = linkedSignInId ? config.providers.find((p) => p.id === linkedSignInId) : null;
        const view = await modelsView(
          user,
          flash ??
            (linkedProvider
              ? { kind: "ok", text: `Done. Your ${linkedProvider.models.label} are below.` }
              : linkedSignIn
                ? { kind: "ok", text: `Linked. You can now log in with ${linkedSignIn.label.replace(/^Log in with /i, "")}.` }
                : null),
          200,
          url.searchParams.get("fresh") === "1" || Boolean(linkedProvider),
          url.searchParams.get("early"),
          url.searchParams.get("start"),
        );
        return html(res, view.status, view.body);
      }
      if (method === "POST") {
        const form = await readForm(req);
        const name = (form.get("name") ?? "").trim().slice(0, 120);
        // A stale link showed no selected starter. Only direct requests without a choice keep the blank default.
        const start = form.get("start") ?? (form.has("choose_start") ? "" : DEFAULT_STARTER);
        // The next form opens on the same start, or on none when that one is gone. It never moves to another one by itself.
        const refuse = async (text: string) => {
          const view = await modelsView(user, { kind: "error", text }, 400, false, null, start);
          return html(res, view.status, view.body);
        };
        if (!name) return refuse("Give the model a name.");
        const templateId = start.startsWith(TEMPLATE_START) ? start.slice(TEMPLATE_START.length) : null;
        if (templateId !== null && !templates) return refuse("Templates are unavailable on this host. Choose a different starting point.");
        const template = templateId && await ownTemplate(user, templateId) ? await models.head(templateId) : null;
        // Asked again after the read: a handover can finish while the template loads.
        if (templateId && !(template && await ownTemplate(user, templateId))) return refuse("That template is no longer yours to use. Press New model and choose another start.");
        if (!template && (!isStarterKind(start) || !previewOfStarter(start))) return refuse("That model starter is not available. Press New model and choose another start.");
        const key = form.get("creation_key") ?? randomUUID();
        if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) return refuse("Open My models and submit a fresh creation form.");
        const choice = form.get("audience");
        const directory = await db.organizations.read(user.id);
        const groups = user.email_confirmed_at ? directory.groups : [];
        const [kind, team, extra] = choice?.split(":") ?? [];
        if (choice && choice !== "personal" && (extra !== undefined || !team || (kind !== "company" && kind !== "view" && kind !== "edit"))) {
          return refuse("Choose a valid model owner.");
        }
        if (team && !groups.some(g => g.role && g.id === team)) return refuse("Check your membership of this organization.");
        const audience = resolveAudience(groups, choice === "" || choice === "personal" ? { ownership: "personal" }
          : !choice ? {} : kind === "company" ? { ownership: "company", organization: team }
          : { ownership: "personal", organization: team, grant: kind === "edit" ? "edit" : "view" });
        const limit = await creationLimit(db, modelLimit, user.id, directory, audience);
        const result = template && templates
          ? await templates.start(user.id, key, name, template, limit, audience)
          : await creator.create(user.id, key, name, isStarterKind(start) ? start : DEFAULT_STARTER, limit, audience);
        if (audience?.company_owned && typeof result !== "string" && result.state === "ready" &&
            (await db.companyModels.read(user.id, result.model_id))?.team !== audience.organization_id) {
          return refuse("Company access changed. Reopen My models and check the model owner.");
        }
        if (audience && !audience.company_owned && typeof result !== "string" && result.state === "ready" &&
            !(await db.organizations.read(user.id, result.model_id)).groups.some((g) => g.id === audience.organization_id && g.grant)) {
          return html(res, 409, messagePage(config, user, "Model created without organization access",
            "Your model is saved. Open Share to check its current access.", { href: "/models", label: "My models" }));
        }
        return madeModel(res, user, result, template?.modelId, start);
      }
    }
    if (user && method === "GET" && pathname === "/meet") return html(res, 200, meetPage(config, user, await meetRows(user)));
    // Loading the page never makes relay access, only joining does. A foreign site can't ask for it (checked for every POST above).
    const meetingIce = pathname.match(/^\/api\/models\/([a-z0-9-]+)\/meeting\/ice$/);
    if (user && meetingIce?.[1]) {
      if (method !== "POST") return json(res, 405, { error: "Method not allowed." });
      await reachableModel(user, meetingIce[1]);
      if (!meetingRelays.allow(user.id)) return json(res, 429, { error: "You've joined a lot of meetings in a few minutes. Wait a while, then try again." });
      const expiresAt = Date.now() + MEETING_RELAY_MS;
      const answer = await meetingRelayAnswer(config.meetingIce, expiresAt);
      if (!answer) throw new Refusal(503, "Voice relay unavailable. Retry voice or use chat.");
      return json(res, 200, answer);
    }
    if (user && method === "POST" && pathname === "/models/templates") {
      const form = await readForm(req);
      const refuse = async (text: string) => {
        const view = await modelsView(user, { kind: "error", text }, 400);
        return html(res, view.status, view.body);
      };
      const name = (form.get("name") ?? "").trim().slice(0, 120);
      if (!templates) return refuse("Templates are unavailable on this host. Your models are unchanged.");
      const from = form.get("from") ?? "";
      const keeps = form.get("keeps") ?? "setup";
      const key = form.get("creation_key") ?? "";
      if (!name) return refuse("Give the template a name.");
      if (keeps !== "setup" && keeps !== "everything") return refuse("Choose what the template keeps.");
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) return refuse("Open My models and submit a fresh template form.");
      const source = from ? await models.head((await ownModel(user, from)).id) : null;
      // Asked again after the read, as a fork does: a handover can finish while the model loads.
      if (from) await ownModel(user, from);
      const result = await templates.save(user.id, key, name, source, keeps, reservationLimit(await modelLimit(user.id)));
      if (result === "not-owned") return refuse("The model is no longer yours to save as a template. Check My models.");
      return madeModel(res, user, result, source?.modelId);
    }
    if (user && method === "POST" && pathname === "/models/creations/cancel") {
      const form = await readForm(req);
      const result = await creator.cancel(user.id, form.get("creation_key") ?? "");
      if (result === "busy") {
        const view = await modelsView(user, { kind: "error", text: "This model is being saved. Reopen My models to check its status." }, 409);
        return html(res, view.status, view.body);
      }
      return redirect(res, "/models");
    }

    if (user && pathname === "/models/import" && (method === "GET" || method === "POST")) {
      const wantsJson = (req.headers.accept ?? "").includes("application/json") || (req.headers["content-type"] ?? "").startsWith("application/json");
      if (!creator.importPackage) {
        if (wantsJson) return json(res, 503, { error: "Portable native model import is unavailable on this host." });
        throw new Refusal(503, "Portable native model import is unavailable on this host.");
      }
      const importPage = async (status: number) => {
        const [owned, pending, limit] = await Promise.all([db.countModelsOf(user.id), db.pendingCreations(user.id), modelLimit(user.id)]);
        const used = owned + pending.length;
        const full = limit !== null && used >= limit ? { full: { used, pending: pending.length, limit } } : {};
        return html(res, status, importModelPage(config, user, full));
      };
      if (method === "GET") return importPage(200);
      const refuseImport = (status: number, error: string, code?: string, defaultName?: string) => {
        if (wantsJson) return json(res, status, { error, ...(code ? { code } : {}) });
        if (code === "quota") return importPage(status);
        return html(res, status, importModelPage(config, user, {
          flash: { kind: "error", text: error },
          ...(defaultName ? { defaultName } : {}),
        }));
      };
      const contentType = req.headers["content-type"] ?? "";
      let rawPackageBytes: Buffer;
      let requestedName = "";
      let nonce = "";
      try {
        // Allow small multipart overhead above the serialized package cap.
        const bodyLimit = PORTABLE_PACKAGE_LIMITS.maxPackageBytes + 256 * 1024;
        const body = await readBodyBytes(req, bodyLimit);
        if (contentType.toLowerCase().startsWith("multipart/form-data")) {
          const parsedForm = parseMultipartForm(contentType, body);
          const filePart = parsedForm?.files.get("package");
          if (!parsedForm || !filePart || filePart.bytes.byteLength === 0) {
            return refuseImport(400, "Choose a portable native package (.mutinybim.json) to import.", "missing_file");
          }
          rawPackageBytes = filePart.bytes;
          requestedName = (parsedForm.fields.get("name") ?? "").trim();
          nonce = (parsedForm.fields.get("creation_key") ?? "").trim();
        } else if (contentType.toLowerCase().startsWith("application/json") || contentType.toLowerCase().startsWith("application/octet-stream")) {
          rawPackageBytes = body;
          requestedName = (url.searchParams.get("name") ?? "").trim();
          nonce = (url.searchParams.get("creation_key") ?? "").trim();
        } else {
          return refuseImport(415, "Upload the portable package using the import form or as application/json.", "unsupported_media_type");
        }
      } catch (err) {
        if (err instanceof BodyTooLargeError) return refuseImport(413, err.message, "too_large");
        throw err;
      }

      if (!nonce) nonce = randomUUID();
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(nonce)) {
        return refuseImport(400, "Open the import form again and submit a fresh upload.", "invalid_creation_key", requestedName);
      }

      const parsedPkg = await readPortableNativePackage(rawPackageBytes, {
        maxBytes: PORTABLE_PACKAGE_LIMITS.maxPackageBytes,
        availablePackIds: webAvailablePackIds(),
        isBuiltinMeshDigest: (digest) => showcaseMeshFile(digest) !== null,
      });
      if (!parsedPkg.ok) {
        return refuseImport(parsedPkg.code === "too_large" ? 413 : 400, parsedPkg.error, parsedPkg.code, requestedName);
      }

      const fallbackName = parsedPkg.source.scope === "branch" && parsedPkg.source.branchName
        ? `${parsedPkg.source.label ?? "Imported model"} (${parsedPkg.source.branchName})`
        : (parsedPkg.source.label ?? "Imported model");
      const finalName = (requestedName || fallbackName).trim().slice(0, 120) || "Imported model";

      const prior = creator.importReceipt ? await creator.importReceipt(user.id, nonce, parsedPkg.pkg.digest) : null;
      const result = prior?.state === "ready" && prior.name === finalName
        ? prior
        : await creator.importPackage(user.id, nonce, finalName, parsedPkg.model, parsedPkg.pkg.digest, reservationLimit(await modelLimit(user.id)));

      if (result === "quota") return refuseImport(409, "Your account has no free model slot for this import.", "quota", requestedName);
      if (result === "conflict") return refuseImport(409, "This form already requested a different import. Open a fresh import form.", "conflict", requestedName);
      if (result === "busy") return refuseImport(503, "This import is still being created. Reopen My models or submit the form again.", "busy", requestedName);
      if (result.state === "abandoned") return refuseImport(410, "The imported model could not be saved. Open a fresh import form and try again.", "abandoned", requestedName);

      const restored = await restorePortableAssets(content, user.id, result.model_id, parsedPkg.embeddedAssets, parsedPkg.issues);

      if (wantsJson) {
        return json(res, 201, {
          modelId: result.model_id,
          name: finalName,
          editUrl: `/m/${result.model_id}?view=plan`,
          format: PORTABLE_NATIVE_PACKAGE_FORMAT,
          digest: parsedPkg.pkg.digest,
          source: parsedPkg.source,
          restoredAssets: restored.restoredCount,
          issues: restored.issues,
          strippedForeignFields: parsedPkg.strippedForeignFields,
        });
      }
      if (restored.issues.length > 0) {
        return html(res, 200, importResultPage(config, user, {
          modelId: result.model_id,
          name: finalName,
          source: parsedPkg.source,
          restoredAssets: restored.restoredCount,
          issues: restored.issues,
        }));
      }
      return redirect(res, `/m/${result.model_id}?view=plan`);
    }

    const exportRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/export$/);
    if (user && exportRoute?.[1] && (method === "GET" || method === "POST")) {
      const source = await ownModel(user, exportRoute[1]);
      const loadTargets = async (): Promise<PortableExportTargets> => {
        if (models.exportTargets) return models.exportTargets(source.id, user.id);
        const [summary, savedVersions] = await Promise.all([
          summaryOf(source.id),
          models.savedVersions ? models.savedVersions(source.id) : Promise.resolve([]),
        ]);
        return { mainRevision: summary.revision, savedVersions, branches: [] };
      };
      if (method === "GET") {
        const targets = await loadTargets();
        return html(res, 200, exportModelPage(config, user, source, targets));
      }

      const contentType = req.headers["content-type"] ?? "";
      let targetRaw = "main";
      let branchParam: string | null = null;
      let revisionRaw = "";
      if (contentType.toLowerCase().startsWith("application/json")) {
        const body = await readJsonBody(req);
        if (typeof body === "object" && body !== null) {
          const rec = body as Record<string, unknown>;
          if (typeof rec.target === "string") targetRaw = rec.target.trim();
          if (typeof rec.branch === "string" && rec.branch.trim()) branchParam = rec.branch.trim();
          if (typeof rec.revision === "number" && Number.isSafeInteger(rec.revision)) revisionRaw = String(rec.revision);
          else if (typeof rec.revision === "string") revisionRaw = rec.revision.trim();
        }
      } else {
        const form = await readForm(req);
        targetRaw = (form.get("target") ?? "main").trim();
        const explicitBranch = (form.get("branch") ?? "").trim();
        if (explicitBranch) branchParam = explicitBranch;
        revisionRaw = (form.get("revision") ?? "").trim();
      }

      let branchId: string | null = null;
      let requestedRevision: number | null = null;
      if (branchParam && branchParam !== "main") {
        branchId = branchParam;
      } else if (targetRaw.startsWith("branch:")) {
        branchId = targetRaw.slice("branch:".length).trim() || null;
        if (!branchId) throw new Refusal(400, "Choose a valid branch to export.");
      } else if (targetRaw.startsWith("version:")) {
        const vRev = targetRaw.slice("version:".length).trim();
        if (!/^\d+$/.test(vRev)) throw new Refusal(400, "Choose a valid saved version to export.");
        requestedRevision = Number(vRev);
      } else if (targetRaw !== "" && targetRaw !== "main") {
        throw new Refusal(400, "Choose Main, a saved branch, or a saved version to export.");
      }

      if (revisionRaw !== "") {
        if (!/^\d+$/.test(revisionRaw) || !Number.isSafeInteger(Number(revisionRaw))) {
          throw new Refusal(400, "Enter a whole non-negative saved revision number.");
        }
        requestedRevision = Number(revisionRaw);
      }

      const resolved: PortableRevisionReadOutcome = models.readRevision
        ? await models.readRevision(source.id, branchId, requestedRevision, user.id)
        : branchId !== null
          ? "not_found"
          : await (async (): Promise<PortableRevisionReadOutcome> => {
            const head = await models.head(source.id);
            if (requestedRevision !== null && requestedRevision !== head.revision) return "revision_unavailable";
            return { scope: "main", revision: head.revision, model: head };
          })();

      if (resolved === "not_found") throw new Refusal(404, "That branch is not available on this model.");
      if (resolved === "revision_unavailable") throw new Refusal(409, "That saved revision is not available on the selected line.");
      if (resolved === "history_unavailable") throw new Refusal(409, "The history needed to rebuild that earlier saved revision is no longer kept.");

      // Re-check ownership after reading model state (an ownership transfer can complete mid-read).
      await ownModel(user, source.id);

      const builtinMeshDigests = new Set<string>();
      const meshFiles: PortablePackageMeshInput[] = [];
      for (const el of Object.values(resolved.model.elements)) {
        const info = storedFileInfoOf(el);
        if (!info) continue;
        if (showcaseMeshFile(info.digest) !== null) {
          builtinMeshDigests.add(info.digest);
          continue;
        }
        if (content) {
          const bytes = await content.read(source.id, info.digest);
          if (bytes) meshFiles.push({ digest: info.digest, format: info.format, bytes });
        }
      }

      const pkg = createPortableNativePackage({
        model: resolved.model,
        source: {
          label: source.name,
          scope: resolved.scope,
          ...(resolved.branchName ? { branchName: resolved.branchName } : {}),
          revision: resolved.revision,
        },
        meshFiles,
        builtinMeshDigests,
      });
      const serialized = serializePortableNativePackage(pkg);
      const filename = portablePackageFilename(source.name, resolved.scope, resolved.branchName, resolved.revision);
      return send(res, 200, "application/json; charset=utf-8", serialized, {
        "content-disposition": uploadAttachment(filename),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-mutinybim-package-format": PORTABLE_NATIVE_PACKAGE_FORMAT,
        "x-mutinybim-package-digest": pkg.digest,
      });
    }

    const companyRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/company-access$/);
    if (user && method === "POST" && companyRoute?.[1]) {
      if (!user.email_confirmed_at) throw new Refusal(403, "Confirm your email to manage this model.");
      const fields = Object.fromEntries(await readForm(req));
      const previousRequest = fields.action === "requestRecovery" ? fields.previousRequest || null : null;
      if (fields.action === "requestRecovery") delete fields.previousRequest;
      const input = modelAccessRequestSchema.safeParse(fields.action === "offerCompany" && ["true", "false"].includes(fields.active ?? "")
        ? { ...fields, active: fields.active === "true" } : fields);
      if (!input.success || (input.data.action !== "offerCompany" && input.data.action !== "companyShare" && input.data.action !== "adoptCompany" &&
          input.data.action !== "recoverCompany" && input.data.action !== "requestRecovery" && input.data.action !== "decideRecovery" && input.data.action !== "personalShare")) throw new Refusal(400, "Reopen Share and check the requested change.");
      const model = companyRoute[1];
      await companyAction(db, user, model, input.data, true, async () => {
        if ((await sessionUser(req))?.id !== user.id) throw new Refusal(404, NOT_YOURS);
      }, modelLimit, id => refreshOrganizationAccess(undefined, id), previousRequest);
      return redirect(res, `/models/${model}/share`);
    }
    const requestRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/fork-request$/);
    if (user && method === "POST" && requestRoute?.[1]) {
      const modelId = requestRoute[1];
      if (!sharedFork) throw new Refusal(404, NOT_YOURS);
      const form = await readForm(req);
      await forkAction(user, modelId, forkRequestForm(form), true, async () => {
        if ((await sessionUser(req))?.id !== user.id) throw new Refusal(404, NOT_YOURS);
      }, form.get("previous_request"));
      return redirect(res, `/models/${modelId}/share`);
    }
    const forkPermissionRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/fork-permission$/);
    if (user && method === "POST" && forkPermissionRoute?.[1]) {
      const { model } = await reachableModel(user, forkPermissionRoute[1]);
      if (!sharedFork || !db.forks || model.is_template) throw new Refusal(404, NOT_YOURS);
      const form = await readForm(req);
      const action = form.get("action");
      const raw = form.get("source_revision") ?? "";
      const revision = Number(raw);
      const recipientId = form.get("recipient") ?? "";
      const grantId = form.get("grant_id") ?? "";
      const id = form.get("fork_permission") ?? "";
      if ((action === "revoke" && !id) || !recipientId || !grantId || (action !== "allow" && action !== "revoke") ||
          !/^\d+$/.test(raw) || !Number.isSafeInteger(revision)) throw new Refusal(400, "Check the recipient and revision on Share.");
      const target = { recipientId, grantId, revision };
      await forkAction(user, model.id, action === "allow" ? { ...target, action: "allowFork" } :
        { ...target, action: "stopFork", permissionId: id }, true, async () => {
        if ((await sessionUser(req))?.id !== user.id) throw new Refusal(404, NOT_YOURS);
      }, form.get("previous_permission"));
      return redirect(res, `/models/${model.id}/share`);
    }
    const forkRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/fork$/);
    if (user && forkRoute?.[1] && (method === "GET" || method === "POST")) {
      const { model: source, access } = await reachableModel(user, forkRoute[1]);
      const permission = access === "owner" ? undefined : (await listForks(user.id))?.find(pin =>
        pin.modelId === source.id && pin.recipientId === user.id && pin.ownerId === source.owner_id);
      if (access !== "owner" && !permission) throw new Refusal(403, "Ask the owner to allow a fork on Share.");
      if (method === "GET") {
        const revision = (await summaryOf(source.id)).revision;
        if (permission && revision !== permission.revision) {
          throw new Refusal(409, "Main has changed. Ask the owner to allow a fork of the new revision on Share.");
        }
        return html(res, 200, forkPage(config, user, source, revision, permission?.id));
      }
      const form = await readForm(req);
      const nonce = form.get("creation_key") ?? "";
      const name = (form.get("name") ?? "").trim();
      const rawRevision = form.get("source_revision") ?? "";
      const revision = Number(rawRevision);
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(nonce) || !name || name.length > 120 || !/^\d+$/.test(rawRevision) || !Number.isSafeInteger(revision)) {
        throw new Refusal(400, "Open the fork form again, name the copy and confirm the source revision.");
      }
      const permissionId = form.get("fork_permission");
      const result = await forkAction(user, source.id, { action: "fork", name, requestId: nonce, revision,
        ...(permissionId !== null && { permissionId }) }, true, async () => {
        if ((await sessionUser(req))?.id !== user.id) throw new Refusal(404, NOT_YOURS);
      });
      if (typeof result.modelId !== "string") throw new Refusal(503, "Check My models for the copy.");
      return redirect(res, `/m/${result.modelId}?view=plan`);
    }
    const pictureRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/picture$/);
    if (user && method === "GET" && pictureRoute?.[1]) {
      const { model } = await reachableModel(user, pictureRoute[1]);
      const picture = await pictures?.read(model.id);
      // Access may have ended while it was read. The browser may keep it, but asks here before every use.
      if (!await liveFileGrant(req, user, db.accessTo(user.id, model.id))) throw new Refusal(404, NOT_YOURS);
      if (!picture) return send(res, 404, "text/plain; charset=utf-8", "This model has no picture yet.", { "retry-after": "5" });
      const headers = { etag: picture.etag, "cache-control": "private, no-cache", vary: "Cookie", "x-content-type-options": "nosniff" };
      if (req.headers["if-none-match"] === picture.etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      return send(res, 200, "image/png", picture.png, headers);
    }
    const modelAction = pathname.match(/^\/models\/([a-z0-9-]+)\/(rename|delete)$/);
    if (user && method === "POST" && modelAction?.[1]) {
      const model = await ownModel(user, modelAction[1]);
      if (modelAction[2] === "rename") {
        const name = ((await readForm(req)).get("name") ?? "").trim().slice(0, 120);
        if (!name) {
          const view = await modelsView(user, { kind: "error", text: "A model needs a name." }, 400);
          return html(res, view.status, view.body);
        }
        if (!(await db.renameModel(model.id, name, user.id))) throw new Refusal(404, NOT_YOURS);
        return redirect(res, "/models");
      }
      // Read before the delete takes the rows with it: they say where the model's stored files are.
      const stored = await db.files.of(model.id);
      if (!(await db.deleteModel(model.id, user.id))) throw new Refusal(404, NOT_YOURS);
      disconnect(model.id, null);
      proposals?.stopForModel(model.id);
      guestLinks.modelGone(model.id);
      bookings.forget(model.id,user.id);
      showcases.forget(model.id, user.id);
      // Before the model's own file is set aside: this never throws, so the files go even if that fails.
      await fileStore.removeStored(model.id, stored);
      await freeContent(model.id);
      await ifc?.removeModel?.(model.id).catch((err: unknown) => console.error("[mutinybim-web] linked IFC cleanup failed", { modelId: model.id, code: errorCode(err) }));
      try { await models.remove(model.id); }
      finally {
        // The row is gone. A cache failure must also leave any model file error intact.
        try { await pictures?.remove(model.id); }
        catch (err) {
          console.error("[mutinybim-web] model picture cleanup failed", { modelId: model.id, code: errorCode(err) });
        }
      }
      console.log("[mutinybim-web] model deleted", { modelId: model.id, userId: user.id, files: stored.length });
      return redirect(res, `/models?deleted=${encodeURIComponent(model.name)}`);
    }

    const offerRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/transfer$/);
    if (user && method === "POST" && offerRoute?.[1]) {
      const model = await ownModel(user, offerRoute[1]);
      const form = await readForm(req);
      const retained = form.get("retained") ?? "edit";
      if (retained !== "edit" && retained !== "view" && retained !== "none") throw new Refusal(400, "Choose your access after the transfer.");
      const result = await db.transfers.offer(randomUUID(), model.id, user.id, form.get("recipient") ?? "", retained);
      if (result === "unavailable") throw new Refusal(404, NOT_YOURS);
      if (result === "exists") throw new Refusal(409, "An offer is already open. Cancel it before sending another.");
      if (typeof result === "string") throw new Refusal(409, "Choose someone who has a direct share on this model.");
      return redirect(res, `/models/${model.id}/share`);
    }
    const receiptRoute = pathname.match(/^\/transfers\/([a-f0-9-]{36})\/receipt$/);
    if (user && method === "GET" && receiptRoute?.[1]) {
      const receipt = await db.transfers.forRecipient(receiptRoute[1], user.id);
      if (receipt?.state !== "accepted" || !receipt.accepted_at) throw new Refusal(404, "This transfer receipt is unavailable.");
      return html(res, 200, messagePage(config, user, "Ownership transfer accepted",
        `You accepted “${receipt.model_name}” from ${receipt.sender_name} on ${formatWhen(receipt.accepted_at)}.`,
        { href: "/models", label: "My models" }));
    }
    const answerRoute = pathname.match(/^\/transfers\/([a-f0-9-]{36})\/(accept|decline|cancel)$/);
    if (user && method === "POST" && answerRoute?.[1]) {
      const action = answerRoute[2];
      if (action !== "accept" && action !== "decline" && action !== "cancel") throw new Refusal(404, NOT_YOURS);
      // The database can commit even if its reply is lost. Identify the affected live sessions first.
      const candidate = action === "accept" ? await db.transfers.forRecipient(answerRoute[1], user.id) : null;
      let result;
      try {
        result = await db.transfers.respond(answerRoute[1], user.id, action, action === "accept" ? reservationLimit(await modelLimit(user.id)) : config.modelLimit);
      } catch (err) {
        if (candidate?.state === "open") {
          disconnect(candidate.model_id, candidate.sender_id);
          disconnect(candidate.model_id, candidate.recipient_id);
        }
        throw err;
      }
      if (result === "quota") {
        const view = await modelsView(user, { kind: "error", text: "Your account has no free model slot. Free a slot and accept this offer again before it expires." }, 409);
        return html(res, view.status, view.body);
      }
      if (typeof result === "string") throw new Refusal(404, "This transfer offer is unavailable.");
      const expected = action === "accept" ? "accepted" : action === "decline" ? "declined" : "cancelled";
      if (result.state !== expected) {
        const message = action === "accept"
          ? "Check My models for a newer offer. If you still need one, ask the model owner to send a new offer."
          : "Check My models for current offers.";
        return html(res, 409, messagePage(config, user, "Ownership offer ended", message, { href: "/models", label: "My models" }));
      }
      if (action === "accept") {
        if (candidate?.state === "open") {
          bookings.forget(result.model_id,result.sender_id);
          showcases.forget(result.model_id, result.sender_id);
          disconnect(result.model_id, result.sender_id);
          disconnect(result.model_id, result.recipient_id);
        }
        return redirect(res, `/transfers/${result.id}/receipt`);
      }
      return redirect(res, action === "cancel" ? `/models/${result.model_id}/share` : "/models");
    }
    const coverPreview = pathname.match(/^\/models\/([a-z0-9-]+)\/cover-preview\/([a-f0-9-]{36})$/);
    if (method === "GET" && coverPreview?.[1] && coverPreview[2]) {
      if (!user) throw new Refusal(401, "Sign in to review this cover.");
      if (!releaseReads.allow(ipOf(req))) throw new Refusal(429, "Please try again later.");
      const image = await releaseActions.previewCover(user, coverPreview[1], coverPreview[2]);
      return send(res, 200, "image/png", image, {
        "cache-control": "private, no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
      });
    }
    const coverRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/releases\/([a-f0-9-]{36})\/cover(?:\/(f-[a-f0-9]{32}))?$/);
    if (coverRoute?.[1] && coverRoute[2]) {
      if (!user) throw new Refusal(401, "Sign in to manage covers.");
      const model = coverRoute[1], id = coverRoute[2], fileId = coverRoute[3];
      if (method === "GET" && fileId) {
        await releaseActions.owner(user, model);
        const item = await showcases.resolve(id, user.id);
        if (!item || item.model !== model) throw new Refusal(404, NO_FILE);
        if (!releaseReads.allow(ipOf(req))) throw new Refusal(429, "Please try again later.");
        const file = await db.files.byId(fileId);
        const image = file && await renderCover(fileStore, file, model, item.revision);
        if (!image || !await showcases.authorized(item) || !showcases.current(item)) throw new Refusal(404, NO_FILE);
        return send(res, 200, "image/png", image, {
          "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
        });
      }
      if (method !== "POST" || fileId) throw new Refusal(404, NO_FILE);
      if (req.headers.origin !== config.origin) throw new Refusal(403, "Open releases in this app.");
      const headers = z.looseObject({
        "content-type": z.literal("application/octet-stream"),
        "x-cover-action": z.enum(["upload", "auto", "render"]),
        "x-cover-version": z.union([z.uuid(), z.literal("original")]),
        "x-cover-link": z.union([z.uuid(), z.literal("private")]),
        "x-cover-file": z.string().regex(/^f-[0-9a-f]{32}$/).optional(),
      }).safeParse(req.headers);
      if (!headers.success) throw new Refusal(400, "Invalid cover request.");
      const { "x-cover-action": source, "x-cover-version": coverVersion, "x-cover-link": key, "x-cover-file": file } = headers.data;
      if ((source === "render") !== !!file) throw new Refusal(400, "Select a render.");
      const link = key === "private" ? null : key;
      if (id !== link) await releaseActions.owner(user, model);
      else if (source === "render" || !(await releaseActions.companyPage(user, model)).some(r => r.link === link)) {
        throw new Refusal(404, NO_FILE);
      }
      const change = { action: "cover", id, link, coverVersion, consent: true } as const;
      const pixels = await readBodyBytes(req, source === "upload" ? 960 * 540 * 3 : 0).catch((error: unknown) => {
        if (error instanceof BodyTooLargeError) throw new Refusal(413, "Cover exceeds the image limit.");
        throw error;
      });
      await releaseActions.cover(user, model, source === "upload" ? { ...change, source, pixels } : { ...change, source, file },
        true, async () => {});
      return send(res, 204, "text/plain", "");
    }
    const releaseRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/releases$/);
    if (releaseRoute?.[1] && (method === "GET" || method === "POST")) {
      if (!user) throw new Refusal(401, "Sign in to manage releases.");
      const modelId = releaseRoute[1];
      if (method === "GET") {
        const access = await db.accessTo(user.id, modelId);
        if (access && access.access !== "owner") {
          const listings = await releaseActions.companyPage(user, modelId);
          if (!listings.length) throw new Refusal(403, "No public company covers available to manage on this model.");
          return html(res, 200, companyCoversPage(config, user, access.model, listings));
        }
        const { model, revision, files, groups, items, covers } = await releaseActions.options(user, modelId);
        return html(res, 200, releasesPage(config, user, model, revision, files, groups, items, covers));
      }
      if (req.headers.origin !== config.origin) throw new Refusal(403, "Open releases in this app.");
      const form = await readForm(req);
      const action = form.get("action");
      const id = form.get("id");
      const stale = new Refusal(409, "The snapshot or access changed. Reload releases and check again.");
      if (action === "discard") {
        await releaseActions.owner(user, modelId);
        const item = showcases.mine(modelId, user.id).find(r => r.id === id);
        if (!item || !showcases.discard(item)) throw stale;
      } else {
        const request = showcaseRequestSchema.safeParse(action === "save" ? {
          action, requestId: form.get("requestId") ?? randomUUID(), title: form.get("title"), description: form.get("description"),
          organization: form.get("organization") || undefined, slug: form.get("slug"), file: form.get("file") || undefined,
        } : action === "publish" ? {
          action, id, consent: form.get("consent") === "yes", listed: form.get("listed") === "yes", portfolio: form.get("portfolio") === "yes",
        } : { action, id, link: form.get("link") });
        if (!request.success) {
          if (action === "save") throw new Refusal(400, "Check the release title, description and project slug.");
          throw stale;
        }
        await releaseActions.run(user, modelId, Number(form.get("revision") ?? -1), request.data, true, async () => {});
      }
      return redirect(res, pathname);
    }
    const shareRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/share$/);
    if (user && shareRoute?.[1]) {
      const { model, access } = await reachableModel(user, shareRoute[1]);
      const renderShare = (options?: Parameters<typeof shareView>[2]) => shareView(user, model, options, access);
      if (method === "GET") return html(res, 200, await renderShare());
      if (method === "POST") {
        if (!user.email_confirmed_at) {
          return html(res, 403, await renderShare({ flash: { kind: "error", text: "Confirm your email before sending invitations." } }));
        }
        const form = await readForm(req);
        const email = normalizeInviteEmail(form.get("email") ?? "");
        const roles = form.getAll("role");
        const role = roles[0];
        const fail = async (status: number, text: string) => html(res, status, await renderShare({ email, flash: { kind: "error", text } }));
        if (roles.length !== 1 || (role !== "view" && role !== "edit")) return fail(400, "Choose View only or Edit.");
        if (access === "view" && role !== "view") return fail(403, "You can only invite people to view this model.");
        if (email.length > 254 || !EMAIL_SHAPE.test(email)) return fail(400, "Enter one email address, like colleague@example.com.");
        if (email === normalizeInviteEmail(user.email)) return fail(400, "You already have access to this model.");
        let saved;
        try { saved = await sendPersonalInvite(user, model.id, email, role); }
        catch (err) {
          if (err instanceof ModelAccessRefusal) return fail(err.status, err.words);
          throw err;
        }
        const { id, token } = saved;
        if (mailer) {
          html(res, 200, await renderShare({ flash: { kind: "ok", text: `Invitation saved. We're emailing a link to ${email}. Nothing is shared until they accept.` } }));
          return afterReplying(() => mailInvitation(id, email, token, { inviter: user.display_name, model: model.name, role }));
        }
        // With mail off the inviter sends the link. It's shown this once; only its digest is kept.
        return html(res, 200, await renderShare({ flash: { kind: "ok", text: `Invitation saved for ${email}. Nothing is shared until they accept.` },
          link: { email, url: `${config.origin}/invitations/${token}` } }));
      }
    }
    const roleRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/share\/([0-9a-f-]{36})\/role$/);
    if (user && method === "POST" && roleRoute?.[1] && roleRoute[2]) {
      const model = await ownModel(user, roleRoute[1]);
      const person = (await db.sharesOf(model.id)).find((s) => s.user_id === roleRoute[2]);
      if (!person) return html(res, 404, await shareView(user, model, { flash: { kind: "error", text: "That personal share was removed. Invite them again to give them access." } }));
      const form = await readForm(req);
      const role = form.get("role");
      if (role !== "view" && role !== "edit") throw new Refusal(400, "Choose View only or Can edit.");
      if (!(await db.changeShareRole(model.id, person.user_id, user.id, form.get("grant_id") ?? "", role))) {
        return html(res, 409, await shareView(user, model, { flash: { kind: "error", text: "That share changed. Check the current access before editing it again." } }));
      }
      await refreshMemberAccess(model.id, person.user_id);
      console.log("[mutinybim-web] model share changed", { modelId: model.id, ownerId: user.id, userId: person.user_id, role });
      return html(res, 200, await shareView(user, model, { flash: { kind: "ok", text: `Saved ${person.display_name}’s personal share as ${role === "edit" ? "Can edit" : "View only"}.` } }));
    }
    const cancelInvite = pathname.match(/^\/models\/([a-z0-9-]+)\/invitations\/([0-9a-f-]{36})\/cancel$/);
    if (user && method === "POST" && cancelInvite?.[1] && cancelInvite[2]) {
      const { model, access } = await reachableModel(user, cancelInvite[1]);
      if (access !== "owner" && !(await db.companyModels.read(user.id, model.id))?.canManage) throw new Refusal(403, NOT_YOURS);
      const cancelled = access === "owner"
        ? await db.invitations.cancel(cancelInvite[2], model.id, user.id)
        : await db.companyModels.cancelInvite(user.id, model.id, cancelInvite[2]);
      if (cancelled) console.log("[mutinybim-web] model invitation cancelled", { modelId: model.id, actorId: user.id, invitationId: cancelInvite[2] });
      return html(res, 200, await shareView(user, model, { flash: { kind: "ok",
        text: cancelled ? "Invitation cancelled. Its link no longer works." : "That invitation was already answered, replaced or cancelled." } }, access));
    }
    const unshareRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/share\/([0-9a-f-]{36})\/delete$/);
    if (user && method === "POST" && unshareRoute?.[1] && unshareRoute[2]) {
      const model = await ownModel(user, unshareRoute[1]);
      const removed = (await db.sharesOf(model.id)).find((s) => s.user_id === unshareRoute[2]);
      if (!(await db.unshare(model.id, unshareRoute[2], user.id))) throw new Refusal(404, NOT_YOURS);
      const access = await refreshMemberAccess(model.id, unshareRoute[2]);
      console.log("[mutinybim-web] model unshared", { modelId: model.id, ownerId: user.id, userId: unshareRoute[2] });
      const remaining = access === "edit" ? "They can still edit it." : access === "view" ? "They can still view it."
        : access === "owner" ? "They now own it." : "They no longer have access.";
      return html(res, 200, await shareView(user, model, {
        flash: { kind: "ok", text: removed ? `Removed ${removed.display_name}’s personal share. ${remaining}` : "There was no personal share to remove." } }));
    }

    // #2390: a read-only summary of one saved version, for someone the model is already shared with.
    const savedVersionRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/saved-versions\/([A-Za-z0-9_-]{1,100})\/(0|[1-9][0-9]{0,15})\/([A-Za-z0-9_-]{5,64})$/);
    if (user && method === "GET" && savedVersionRoute?.[1] && savedVersionRoute[2] && savedVersionRoute[3] && savedVersionRoute[4]) {
      const [, modelId, versionId, revisionText, last] = savedVersionRoute;
      const revision = Number(revisionText);
      const forOwner = last === "share";
      const pinned = { modelId, versionId, revision };
      const missing = () => html(res, 404, messagePage(config, user, "Saved version unavailable",
        "That saved version, or the share it was sent for, isn't available to this account.", { href: "/models", label: "Back to my models" }), SAVED_VERSION_PAGE);
      if (!forOwner && !SHARE_MARKER.test(last)) return missing();
      // The address names a share; it never grants one. Ask again after the slow read, so a share removed meanwhile counts.
      const allowedModel = async (): Promise<ModelRow | null> => {
        const found = await db.accessTo(user.id, modelId);
        if (!found) return null;
        if (forOwner) return found.access === "owner" ? found.model : null;
        const share = (await db.sharesOf(modelId)).find((row) => row.user_id === user.id);
        return share?.grant_id && savedVersionPath(pinned, share.grant_id) === pathname ? found.model : null;
      };
      if (!await allowedModel() || !models.savedVersionSummary) return missing();
      let read;
      try {
        read = await models.savedVersionSummary(modelId, versionId, revision);
      } catch (problem) {
        if (!(problem instanceof SavedSummaryUnavailable)) throw problem;
        if (!await allowedModel()) return missing();
        return html(res, 409, messagePage(config, user, "Saved version unavailable", problem.message,
          { href: "/models", label: "Back to my models" }), SAVED_VERSION_PAGE);
      }
      if (!read || !findSavedVersion([read.version], modelId, versionId, revision) || read.summary.revision !== revision) return missing();
      const shares = forOwner ? (await db.sharesOf(modelId)).filter((share) => share.grant_id) : [];
      // Ownership can change while reading the recipient list. Recheck before returning any names or links.
      const model = await allowedModel();
      if (!model) return missing();
      if (!forOwner) return html(res, 200, savedVersionPage(config, user, model, read.version, read.summary), SAVED_VERSION_PAGE);
      return html(res, 200, savedVersionSharePage(config, user, model, read.version, shares.map((share) => ({
        name: share.display_name, email: share.email, link: new URL(savedVersionPath(read.version, share.grant_id), config.origin).href,
      }))), SAVED_VERSION_PAGE);
    }

    // A model's stored files (#30): anyone who can open the model can list and download them, view-only included.
    const copyAccessRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/copy-access(?:\/([A-Za-z0-9_-]{1,64}))?$/);
    if (user && copyAccessRoute?.[1]) {
      const { model } = await reachableModel(user, copyAccessRoute[1]);
      const copies = await models.copySharing(model.id, user.id);
      if (method === "GET" && !copyAccessRoute[2]) {
        const usedIds = [...new Set(copies.flatMap((copy) => copy.shares.map((share) => share.userId)))];
        const people = new Map((await Promise.all(usedIds.map((id) => db.userById(id)))).flatMap((p) => p ? [[p.id, p] as const] : []));
        return html(res, 200, copyAccessPage(config, user, model, copies, people, url.searchParams.get("saved") === "1"), { "cache-control": "no-store" });
      }
      if (method === "POST" && copyAccessRoute[2]) {
        const copyId = copyAccessRoute[2];
        const copy = copies.find((item) => item.id === copyId);
        if (!copy) throw new Refusal(404, "There is no private working copy you created at that address.");
        const form = await readForm(req);
        const decision = form.get("copy_access");
        let target: string;
        if (decision === "remove") {
          target = form.get("recipient") ?? "";
          if (!copy.shares.some((share) => share.userId === target)) throw new Refusal(404, "There is no such copy share.");
        } else {
          if (decision !== "read" && decision !== "edit") throw new Refusal(400, "Choose whether this person can view or edit the copy.");
          const email = normalizeInviteEmail(form.get("email") ?? "");
          const recipient = EMAIL_SHAPE.test(email) ? await db.userByEmail(email) : null;
          if (!recipient || recipient.id === user.id || !recipient.email_confirmed_at || !await db.accessTo(recipient.id, model.id)) {
            throw new Refusal(400, "Choose another person with a confirmed email address and existing model access.");
          }
          target = recipient.id;
        }
        if (!await models.changeCopyShare(model.id, { copyId, creatorId: user.id, userId: target, capability: decision === "remove" ? null : decision })) {
          throw new Refusal(409, "That copy is no longer available for this sharing change.");
        }
        await refreshCopyAccess(model.id, target);
        return redirect(res, `/models/${model.id}/copy-access?saved=1`);
      }
    }

    const noteRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/publish-notes$/);
    if (user && noteRoute?.[1] && (method === "GET" || method === "POST")) {
      const owned = await db.accessTo(user.id, noteRoute[1]);
      if (owned?.access !== "owner") throw new Refusal(404, "You cannot publish notes on this model.");
      const notes = await notePublication.notes(owned.model.id, user.id);
      if (method === "GET") return html(res, 200, notePublicationPage(config, user, owned.model, notes), { "cache-control": "private, no-store" });
      const form = await readForm(req);
      const note = notes.find((row) => row.id === form.get("note_id") && row.digest === form.get("note_digest"));
      if (!note) throw new Refusal(409, "That note is not yours to publish at this revision. Review the current notes and try again.");
      const publicNote = form.get("public_note")?.trim() ?? "";
      if (!publicNote || publicNote.length > 1000) throw new Refusal(400, "Write the exact public wording, from 1 to 1000 characters.");
      const approval = await approvals.create({
        userId: user.id, clientName: "Your note review", modelId: owned.model.id, modelName: owned.model.name,
        summary: `Publish the reviewed wording for “${note.title}” on Main at Rev ${note.revision}`,
        details: [`Public wording (visible to everyone who can read the model): ${publicNote}`],
        kind: "edit", key: null, landing: { format: "mutiny-note-publication/v1", noteId: note.id, revision: note.revision, digest: note.digest, publicNote },
      });
      return redirect(res, `/approvals/${approval.id}`);
    }

    if (user && await handleIssuedSheetShareApi(issuedSheetShareDeps, req, res, pathname, url, user)) return;

    const filesRoute = pathname.match(/^\/models\/([a-z0-9-]+)\/files$/);
    const sheetShareFormRoute = filesRoute ? null : pathname.match(/^\/models\/([a-z0-9-]+)\/issued-sheet-shares(?:\/([0-9a-f-]{36})\/revoke)?$/);
    if (user && ((method === "GET" && filesRoute?.[1]) || (method === "POST" && sheetShareFormRoute?.[1]))) {
      const targetModelId = filesRoute?.[1] ?? sheetShareFormRoute?.[1] ?? "";
      const { model, access } = await reachableModel(user, targetModelId);
      const branchId = filesRoute ? url.searchParams.get("branch") : null;
      if (branchId !== null) {
        const scope = `${model.id}~${branchId}`;
        if (!await copyExportAccess(user.id, scope)) throw new Refusal(404, NO_FILE);
        const files = await fileStore.copyExports(scope);
        const copy = await liveFileGrant(req, user, copyExportAccess(user.id, scope));
        if (!copy) throw new Refusal(404, NO_FILE);
        return html(res, 200, filesPage(config, user, model, copy.canWrite ? "edit" : "view", files, new Map(), { id: branchId, name: copy.name }), { "cache-control": "private, no-store" });
      }
      let formOutcome: Awaited<ReturnType<typeof parseIssuedSheetFormPost>> | undefined;
      if (sheetShareFormRoute) {
        if (!user.email_confirmed_at) throw new Refusal(403, "Confirm your email address before managing issued sheet links.");
        if (access === "view") throw new Refusal(403, "Only model owners and editors can manage issued sheet links.");
        formOutcome = await parseIssuedSheetFormPost(
          issuedSheetShareDeps,
          req,
          user,
          model,
          sheetShareFormRoute[2] ? { kind: "revoke", grantId: sheetShareFormRoute[2] } : { kind: "create" },
        );
      }
      const files = await db.files.of(model.id);
      const page = uploadPage(url);
      const requested = url.searchParams.get("folder");
      const folderId = requested === null ? undefined : requested === "unfiled" ? null : requested;
      if (typeof folderId === "string" && !z.uuid().safeParse(folderId).success) throw new Refusal(404, NO_FILE);
      const catalog = (role: ModelAccess) => Promise.all([
        uploads?.list(model.id, role, page, folderId),
        uploads?.folders?.list(model.id, role),
      ]);
      const [details, initial, usage, sheetGrants] = await Promise.all([
        fileStore.describe(files),
        catalog(access),
        uploads?.usage(user.id),
        user.email_confirmed_at && access !== "view" ? db.issuedSheetShares.ofModel(model.id) : Promise.resolve(undefined),
      ]);
      let current = await liveFileGrant(req, user, db.accessTo(user.id, model.id));
      if (!current) throw new Refusal(404, NO_FILE);
      let [visibleItems, folders] = initial;
      if (current.access === "view" && access !== "view") {
        [visibleItems, folders] = await catalog(current.access);
        current = await liveFileGrant(req, user, db.accessTo(user.id, model.id));
        if (!current) throw new Refusal(404, NO_FILE);
      }
      if (folderId !== undefined && (!folders || (folderId !== null && !folders.some(f => f.id === folderId))))
        throw new Refusal(404, NO_FILE);
      const sheetShares = current.access !== "view" && sheetGrants
        ? {
            grants: sheetGrants,
            ...(formOutcome?.flash ? { flash: formOutcome.flash } : {}),
            ...(formOutcome?.createdLink ? { createdLink: formOutcome.createdLink } : {}),
            ...(formOutcome?.recipientEmail ? { recipientEmail: formOutcome.recipientEmail } : {}),
          }
        : undefined;
      const pageHeaders = formOutcome?.createdLink ? { ...TOKEN_PAGE, "cache-control": "private, no-store" } : {};
      return html(res, formOutcome?.status ?? 200, filesPage(config, user, current.model, current.access, files, details, undefined, visibleItems && usage ? { items: visibleItems, usage, page, ...(folders ? { folders, folderId } : {}) } : undefined, sheetShares), pageHeaders, uploads?.origin);
    }

    const inviteLink = pathname.match(/^\/invitations\/([A-Za-z0-9_-]{20,80})$/);
    if (inviteLink?.[1] && method === "GET") {
      if (!user) return redirect(res, `/login?return_to=${encodeURIComponent(pathname)}`, TOKEN_PAGE);
      const card = await db.invitations.byToken(digest(inviteLink[1]));
      // The link points at an invitation; it isn't the proof. Only the invited address, confirmed, can answer.
      if (!card || card.email !== normalizeInviteEmail(user.email) || card.invited_by === user.id) {
        return html(res, 404, invitationPage(user, { state: "unavailable" }), TOKEN_PAGE);
      }
      if (!user.email_confirmed_at) return html(res, 200, invitationPage(user, { state: "unconfirmed", mail: mailer !== null }), TOKEN_PAGE);
      return html(res, 200, invitationPage(user, { state: "open", card }), TOKEN_PAGE);
    }
    const inviteAnswer = pathname.match(/^\/invitations\/([0-9a-f-]{36})\/(accept|decline)$/);
    if (user && method === "POST" && inviteAnswer?.[1]) {
      const action = inviteAnswer[2] === "accept" ? "accept" : "decline";
      const card = user.email_confirmed_at ? (await db.invitations.inbox(user.email)).find((c) => c.id === inviteAnswer[1]) : undefined;
      const answer = card ? await db.invitations.respond(card.id, user.id, action) : "unavailable";
      if (!card || answer === "unavailable") {
        return html(res, 410, messagePage(config, user, "Invitation unavailable",
          "It may have been cancelled, replaced by a newer invitation, already answered or expired, or it's for a different address. Ask the model's owner to invite you again.",
          { href: "/models", label: "My models" }));
      }
      console.log("[mutinybim-web] model invitation answered", { modelId: card.model_id, userId: user.id, invitationId: card.id, answer });
      if (answer === "declined") return redirect(res, "/models?invitation=declined");
      const access = await refreshMemberAccess(card.model_id, user.id);
      return redirect(res, access ? `/m/${encodeURIComponent(card.model_id)}?view=plan` : "/models");
    }

    const confirmLink = pathname.match(/^\/confirm\/([A-Za-z0-9_-]{20,80})$/);
    const requestConfirmation = pathname === "/settings/confirm-email" && method === "POST";
    if (user && !user.email_confirmed_at && config.supabase && (confirmLink || requestConfirmation) && await db.identitySubject(user.id, "supabase")) {
      // An inbox-only session doesn't establish who chose the account password.
      const token = sessionToken(req);
      const session = token && await db.session(digest(token));
      if (!session || session.via !== "password") {
        return html(res, 403, loginPage(config, { email: user.email, returnTo: confirmLink ? pathname : "/settings",
          flash: { kind: "error", text: "Log in with your account password to confirm your email address. If you need a new password, log out and use Forgot your password." } }), TOKEN_PAGE);
      }
    }
    if (confirmLink?.[1]) {
      // The link confirms an address only for the account it was made for, opened while logged in to it.
      // Otherwise whoever reads the inbox could confirm an account someone else made with that address.
      if (!user) return redirect(res, `/login?return_to=${encodeURIComponent(pathname)}`, TOKEN_PAGE);
      if (method === "GET") return html(res, 200, confirmEmailPage(user, { token: confirmLink[1] }), TOKEN_PAGE);
      if (method === "POST") {
        if (await db.redeemEmailConfirmation(digest(confirmLink[1]), user.id)) {
          console.log("[mutinybim-web] email confirmed with a mailed link", { userId: user.id });
          return redirect(res, "/settings?confirmed=1");
        }
        return html(res, 410, confirmEmailPage(user, { token: confirmLink[1], refused: true }), TOKEN_PAGE);
      }
    }
    if (user && requestConfirmation) {
      const options = { passwordFree: await recentProviderSignIn(req) };
      if (!mailer) return html(res, 404, await renderSettings(user, req, { ...options, flash: { kind: "error", text: "This server sends no email." } }));
      if (user.email_confirmed_at) return html(res, 200, await renderSettings(user, req, { ...options, flash: { kind: "ok", text: "Your email is already confirmed." } }));
      html(res, 200, await renderSettings(user, req, { ...options, flash: { kind: "ok", text: `Check ${user.email} for your confirmation link. Open the latest link within ${CONFIRM_LINK_HOURS} hours while logged in to this account.` } }));
      return afterReplying(() => mailConfirmation(user));
    }

    if (user && pathname === "/settings" && method === "GET") {
      const linked = url.searchParams.get("linked");
      const provider = linked ? config.providers.find((p) => p.id === linked) : undefined;
      const linkedProvider = url.searchParams.get("linked_models") ? linkedHosts.provider(url.searchParams.get("linked_models") ?? "") : null;
      const flash: Flash | null = provider ? { kind: "ok", text: `Linked. You can now log in with ${provider.label.replace(/^Log in with /i, "")}.` } : linkedProvider ? { kind: "ok", text: `On. Your ${linkedProvider.models.label} show on My models.` } : url.searchParams.get("confirmed") === "1" && user.email_confirmed_at ? { kind: "ok", text: "Your email is confirmed." } : null;
      return html(res, 200, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash }));
    }
    const unlinkIdentityRoute = pathname.match(/^\/settings\/identities\/([a-z0-9-]+)\/unlink$/);
    if (user && method === "POST" && unlinkIdentityRoute?.[1]) {
      const provider = providerOf(unlinkIdentityRoute[1]);
      const name = provider.label.replace(/^Log in with /i, "");
      const outcome = await db.unlinkIdentity(user.id, provider.id);
      if (outcome === "last_auth_method") {
        return html(res, 409, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash: { kind: "error", text: `Can't unlink ${name}: it is your only way to log in. Set a password or link another account first.` } }));
      }
      if (outcome === "not_found") {
        return html(res, 404, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash: { kind: "error", text: `${name} isn't linked to your account.` } }));
      }
      const host = linkedHosts.provider(provider.id);
      if (host) await linkedHosts.unlink(user, host);
      console.log("[mutinybim-web] unlinked a sign-in", { provider: provider.id, userId: user.id });
      return html(res, 200, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash: { kind: "ok", text: `Unlinked ${name}. It can no longer sign in to this account.` } }));
    }
    if (user && pathname === "/settings/sessions/revoke-others" && method === "POST") {
      const token = sessionToken(req);
      const currentHash = token ? digest(token) : null;
      await db.deleteSessionsOf(user.id, currentHash);
      disconnectOtherSessions(user.id, currentHash);
      console.log("[mutinybim-web] signed out all other sessions", { userId: user.id });
      return html(res, 200, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash: { kind: "ok", text: "Signed out all other browsers and closed their open model tabs." } }));
    }
    const revokeSessionRoute = pathname.match(/^\/settings\/sessions\/([0-9a-f-]{36})\/revoke$/);
    if (user && method === "POST" && revokeSessionRoute?.[1]) {
      const targetId = revokeSessionRoute[1];
      const token = sessionToken(req);
      const currentInfo = token ? await db.session(digest(token)) : null;
      const revoked = await db.deleteSessionById(targetId, user.id);
      if (!revoked) {
        return html(res, 404, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash: { kind: "error", text: "That session is already signed out." } }));
      }
      disconnectSessionById(targetId);
      console.log("[mutinybim-web] revoked a browser session", { userId: user.id, sessionId: targetId });
      if (currentInfo?.id === targetId) {
        return redirect(res, "/login", { "set-cookie": sessionCookie("", 0) });
      }
      return html(res, 200, await renderSettings(user, req, { passwordFree: await recentProviderSignIn(req), flash: { kind: "ok", text: "Session revoked. That browser was signed out and its open model tabs were closed." } }));
    }
    const linkedOff = pathname.match(/^\/settings\/linked\/([a-z0-9-]+)\/off$/);
    if (user && method === "POST" && linkedOff?.[1]) {
      const provider = linkedProviderOf(linkedOff[1]);
      await linkedHosts.unlink(user, provider);
      return html(res, 200, await renderSettings(user, req, { flash: { kind: "ok", text: `Off. ${provider.models.label} no longer show here, and your assistants can't reach them through this app.` } }));
    }
    if (user && pathname === "/settings/profile" && method === "POST") {
      const name = ((await readForm(req)).get("name") ?? "").trim().slice(0, 80);
      if (!name) return html(res, 400, await renderSettings(user, req, { flash: { kind: "error", text: "Your name can't be empty." } }));
      await db.renameUser(user.id, name);
      const fresh = (await db.userById(user.id)) ?? user;
      return html(res, 200, await renderSettings(fresh, req, { flash: { kind: "ok", text: "Saved." } }));
    }
    if (user && pathname === "/settings/password" && method === "POST") {
      const form = await readForm(req);
      const password = form.get("password") ?? "";
      const passwordFree = await recentProviderSignIn(req);
      const fail = async (status: number, text: string) => html(res, status, await renderSettings(user, req, { passwordFree, flash: { kind: "error", text } }));
      if (!throttle.allow(`password:${user.id}`)) return fail(429, "Too many tries. Wait ten minutes, then try again.");
      if (password.length < 8) return fail(400, "Use a new password of at least 8 characters.");
      if (config.supabase) {
        const current = form.get("current") ?? "";
        if (!current) return fail(400, "Enter your current password. Signed up with Google? Log out and use Forgot your password to set an email password.");
        try {
          const verified = await signInWithPassword(config.supabase, { email: user.email, password: current }, options.fetchImpl);
          await updatePassword(config.supabase, { accessToken: verified.accessToken, password }, options.fetchImpl);
        } catch (err) {
          if (!(err instanceof SupabaseAuthError)) throw err;
          const words = err.code === "invalid_credentials" ? "Your current password isn't right. Forgot it? Log out, then use “Forgot your password?” on the log-in page." : err.words;
          return fail(err.status, words);
        }
        const token = sessionToken(req);
        await revokeUserCredentials(user.id, token ? digest(token) : null);
        console.log("[mutinybim-web] password updated in supabase", { userId: user.id });
        const fresh = (await db.userById(user.id)) ?? user;
        return html(res, 200, await renderSettings(fresh, req, { flash: { kind: "ok", text: "Password saved. All other browsers, agent keys, and AI assistant connections were signed out." } }));
      }
      if (user.password_hash && !passwordFree && !(await verifyPassword(form.get("current") ?? "", user.password_hash))) return fail(401, "Your current password isn't right. Forgot it? Log out, then use “Forgot your password?” on the log-in page.");
      await db.setPassword(user.id, await hashPassword(password));
      const token = sessionToken(req);
      await revokeUserCredentials(user.id, token ? digest(token) : null);
      console.log("[mutinybim-web] password set", { userId: user.id, recovery: passwordFree });
      const fresh = (await db.userById(user.id)) ?? user;
      return html(res, 200, await renderSettings(fresh, req, { flash: { kind: "ok", text: "Password saved. All other browsers, agent keys, and AI assistant connections were signed out." } }));
    }
    if (user && uploads?.personal && pathname === "/settings/storage" && method === "POST") {
      if (req.headers.origin !== config.origin || req.headers.authorization) throw new Refusal(403, "Open Settings to connect storage.");
      if (!bucketTests.allow(user.id)) throw new Refusal(429, "Wait a minute before testing another connection.");
      const action = await uploads.personal.configure(user.id, await readForm(req)).catch(() => null);
      if (action === "save" || action === "disconnect") return redirect(res, "/settings#storage");
      return html(res, action ? 200 : 400, messagePage(config, user, action ? "Connection verified" : "Couldn’t connect",
        action ? "This bucket supports create-only uploads. Save the connection to use it." :
          "Check your provider, region and keys. The bucket must support create-only writes and allow reads and deletes.",
        { href: "/settings#storage", label: "Storage settings" }), { "cache-control": "no-store" });
    }
    if (user && pathname === "/settings/scheme" && method === "POST") {
      const json = (req.headers["content-type"] ?? "").startsWith("application/json");
      const raw = json ? await readJson(req) : (await readForm(req)).get("scheme");
      if (!isColorScheme(raw)) {
        if (json) return send(res, 400, "application/json", JSON.stringify({ error: "Pick light, dark or system." }));
        throw new Refusal(400, "Pick light, dark or auto.");
      }
      await db.setColorScheme(user.id, raw);
      if (json) return send(res, 204, "text/plain", "");
      return redirect(res, safeReturn(refererPath(req), "/models"));
    }

    if (user && pathname === "/connect" && method === "GET") {
      const target = url.searchParams.get("assistant");
      if (target && /^assistant-[a-f0-9]{24}$/.test(target)) return redirect(res, "/connect#" + target);
      if (url.searchParams.has("review") || url.searchParams.has("template")) {
        const grants = await db.assistantGrantsOf(user.id);
        const id = url.searchParams.get("review") ?? permissionProposals.fromTemplate(
          user.id, grants, url.searchParams.get("template") ?? "", url.searchParams.get("scope") === "all",
        );
        const review = id && permissionProposals.review(user.id, grants, id);
        if (!review) throw new Refusal(409, "No current proposal for this account. Check your connections and open a fresh review.");
        return html(res, 200, permissionReviewPage(config, user, review), TOKEN_PAGE);
      }
      return html(res, 200, await connectView(user, null, undefined, url.searchParams.get("saved")));
    }
    if (user && method === "POST" && (pathname === "/connect/permissions" || pathname === "/connect/permissions/review")) {
      if (!sameOrigin(req) || req.headers.origin !== config.origin) throw new Refusal(403, "Open Connect in Mutiny BIM.");
      // Each active connection contributes a version and up to 15 names.
      const form = new URLSearchParams(await readBody(req, 1024 * 1024));
      const grants = await db.assistantGrantsOf(user.id);
      let focus = form.get("focus");
      if (pathname.endsWith("/review")) {
        const result = permissionProposals.submit(user.id, grants, form);
        if (!result) throw new Refusal(409, "Nothing saved. Select at least one connection and use a current review.");
        if (result.declined) return redirect(res, "/connect#assistant-permissions");
        focus = result.focus ?? null;
      } else if (!assistantPermissions.saveForm(user.id, grants, form)) {
        throw new Refusal(409, "Nothing saved. A connection or permission changed. Reload Connect and review the current settings.");
      }
      if (!focus) return redirect(res, "/connect#assistant-permissions");
      const receipt = digest(focus + assistantPermissions.read(user.id, focus).version);
      return redirect(res, "/connect?saved=" + receipt + "#" + assistantAnchor(focus));
    }
    const permissionRoute = pathname.match(/^\/connect\/assistants\/([0-9a-f-]{36})\/permissions$/);
    if (user && method === "POST" && permissionRoute?.[1]) {
      if (req.headers.origin !== config.origin) throw new Refusal(403, "Open Connect in Mutiny BIM.");
      const form = await readForm(req);
      const grant = (await db.assistantGrantsOf(user.id)).find(a => a.id === permissionRoute[1] && eligibleAssistant(a));
      if (!grant) throw new Refusal(404, "That assistant is no longer connected.");
      if (!assistantPermissions.save(user.id, grant.id, form)) throw new Refusal(409, "Reload Connect to review the current permissions.");
      return redirect(res, "/connect#" + assistantAnchor(grant.id));
    }
    const assistantDelete = pathname.match(/^\/connect\/assistants\/([0-9a-f-]{36})\/delete$/);
    if (user && method === "POST" && assistantDelete?.[1]) {
      await db.deleteAssistantGrant(assistantDelete[1], user.id);
      assistantTools.endGrant(assistantDelete[1]);
      assistantPermissions.forget(user.id, assistantDelete[1]);
      console.log("[mutinybim-web] an assistant was signed out", { userId: user.id });
      return html(res, 200, await connectView(user, null, { kind: "ok", text: "Signed out. That assistant can no longer reach your models; it asks you to sign in again next time." }));
    }

    if (pathname === "/oauth/authorize" && user && (method === "GET" || method === "POST")) {
      const form = method === "POST" ? await readForm(req) : null;
      const params = form ? new URLSearchParams(form.get("request") ?? "") : url.searchParams;
      const checked = await checkAuthorize(params, assistantAuth);
      if (!checked.ok && "show" in checked) return html(res, 400, messagePage(config, user, "This assistant can't connect", checked.show, { href: "/connect", label: "Connect an assistant" }));
      if (!checked.ok) return redirect(res, checked.redirect);
      const back = new URL(checked.request.redirectUri);
      const web = back.protocol === "https:" || back.protocol === "http:";
      if (!form) {
        // No form-action: the browser applies it to every redirect after the form posts, and an assistant's
        // callback can redirect on to its own app scheme (Cursor: www.cursor.com → cursor.com → cursor://),
        // which no source list can name in advance.
        const csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'`;
        const [ownModels, sharedModels] = await Promise.all([db.modelsOf(user.id), db.sharedWith(user.id)]);
        return html(res, 200, assistantConsentPage(config, user, { scope: checked.request.scope, clientName: checked.request.client.client_name, backTo: web ? back.host : back.protocol.replace(/:$/, ""), request: params.toString(), models: ownModels.length, shared: sharedModels.length }), { "content-security-policy": csp });
      }
      if (form.get("decision") !== "allow") {
        console.log("[mutinybim-web] a person declined an assistant", { userId: user.id, clientId: checked.request.client.client_id });
        return redirect(res, errorRedirect(config.origin, checked.request.redirectUri, checked.request.state, "access_denied", "The person declined."));
      }
      return redirect(res, await approveAuthorize(checked.request, user, assistantAuth));
    }

    const checkpointSession = async () => {
      if (!user || req.headers.authorization) throw new Error("Native sign-in required");
      const token = sessionToken(req);
      const loginHash = token ? digest(token) : null;
      const login = loginHash ? await db.session(loginHash) : null;
      if (!login || login.user.id !== user.id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(login.id)) throw new Error("Native sign-in required");
      return {
        target: { userId: user.id, sessionId: login.id },
        recheck: async () => {
          const current = loginHash ? await db.session(loginHash) : null;
          if (current?.user.id !== user.id || current.id !== login.id) throw new Error("Sign-in changed");
        },
      };
    };
    if (user && pathname === "/approvals" && method === "GET") {
      const started = performance.now();
      const { pending, waiting } = await approvals.forPage(user.id);
      const queueTiming = `assistant;dur=${Math.round(performance.now() - started)}`;
      setWaitingApprovals(user.id, waiting);
      if (!options.approvalProvider) {
        res.setHeader("Server-Timing", queueTiming);
        return html(res, 200, approvalsPage(config, user, pending));
      }
      try {
        const login = await checkpointSession();
        const provider = options.approvalProvider;
        const position = approvalPosition(url.searchParams);
        if (provider.listPage && !position.success) {
          return html(res, 400, messagePage(config, user, "Invalid request page", "Open Approvals to see current requests.", { href: "/approvals", label: "Back to approvals" }), { "cache-control": "no-store" });
        }
        const after = provider.listPage && position.data?.[0];
        let hosted: ReturnType<typeof parseHostedApprovalPage>;
        const reading = performance.now();
        // Only expose durations and fixed labels, never provider text or account data.
        let failure = "read failed";
        const timings = () => `${queueTiming}, checkpoints;dur=${Math.round(performance.now() - reading)}`;
        try {
          if (provider.listPage) {
            const page = await provider.listPage(login.target, after);
            failure = "invalid response";
            hosted = parseHostedApprovalPage(page, after);
          } else {
            const list = await provider.list(login.target);
            failure = "invalid response";
            hosted = { items: parseHostedApprovalList(list) };
          }
        } catch {
          const timing = timings();
          await login.recheck();
          res.setHeader("Server-Timing", `${timing};desc="${failure}"`);
          return html(res, 503, approvalsPage(config, user, pending, [], true), { "cache-control": "no-store" });
        }
        const timing = timings();
        await login.recheck();
        res.setHeader("Server-Timing", timing);
        const pendingIds = new Set(pending.map(item => item.id));
        const cards = hosted.items.filter(item => !pendingIds.has(item.id));
        return html(res, 200, approvalsPage(config, user, after ? [] : pending, cards, false, { back: !!after, next: hosted.next }), { "cache-control": "no-store" });
      } catch {
        return html(res, 503, messagePage(config, null, "Approvals unavailable", "Your project checkpoints could not be read. Reload this page to try again.", { href: "/approvals", label: "Reload approvals" }), { "cache-control": "no-store" });
      }
    }
    if (user && approvalRoute?.[1]) {
      const id = approvalRoute[1];
      const hidden = "That approval request isn't yours, or you no longer have access to review it. Nothing changed.";
      const headers = { "cache-control": "no-store" };
      const mode = approvalPlanMode(url.searchParams.get("view"));
      const wantsJson = method === "POST" && (req.headers.accept ?? "").includes("application/json");
      // Pruned and inaccessible links must give the same advice without disclosing a request.
      const unavailablePage = () => html(res, 404, messagePage(config, user, "Request unavailable",
        "This link may have expired or you may lack access. Check Approvals for the current request. If it’s missing, ask for a new link.",
        { href: "/approvals", label: "Approvals" }), headers);
      const notFound = () => wantsJson ? json(res, 404, { error: hidden }) : unavailablePage();
      if (method === "GET" || method === "POST") {
        const pending = await approvals.get(user.id, id);
        if (!pending) {
          if (!options.approvalProvider) return notFound();
          // The host receives only the persisted native identity. It must authorize the exact
          // action inside its transaction; neither this form nor a prior GET confers authority.
          let login: Awaited<ReturnType<typeof checkpointSession>> | undefined;
          let submission: HostedApprovalSubmission | undefined;
          try {
            login = await checkpointSession();
            if (method === "POST" && (req.headers.origin !== config.origin || !sameOrigin(req) || req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")) {
              return html(res, 403, messagePage(config, user, "Request unavailable", "Open this request in the app before submitting it.", { href: "/approvals", label: "Approvals" }), headers);
            }
            if (method === "POST") {
              const parsed = parseHostedApprovalSubmission(await readForm(req));
              await login.recheck();
              submission = parsed;
            }
            const detail = submission
              ? await options.approvalProvider.act(login.target, id, submission)
              : await options.approvalProvider.read(login.target, id);
            if (!detail) return unavailablePage();
            const checked = parseHostedApprovalDetail(detail, id);
            const { model, review } = checked;
            await login.recheck();
            if (review && model?.branchId) {
              if (!submission) return redirect(res, `/m/${encodeURIComponent(model.id)}?branch=${encodeURIComponent(model.branchId)}&view=3d&approval=${id}`);
              // The result is a receipt. Any further decision starts at a fresh comparison.
              return html(res, 200, messagePage(config, user, checked.title, checked.outcome ?? checked.summary,
                { href: "/approvals/" + id, label: "Review in model" }), headers);
            }
            return html(res, 200, hostedApprovalPage(config, user, checked), headers);
          } catch {
            // A transport failure after a decision does not prove that decision rolled back.
            // Only the original live sign-in may receive the exact retry controls.
            if (login && submission) {
              try { await login.recheck(); } catch { submission = undefined; }
            }
            return html(res, 409, hostedApprovalUnavailablePage(config, user, id, submission), headers);
          }
        }
        const form = method === "POST" ? await readForm(req) : null;
        let standing: ApprovalStanding = { state: "current" };
        const review = pending.kind === "retry" ? approvalPlanEvidence(pending.landing) : undefined;
        if (needsReviewAccess(pending) && !await canReviewPlan(user.id, pending.modelId)) return notFound();
        if (review) {
          const base = baseModelOf(pending.modelId);
          const head = await models.headFor(base, pending.modelId);
          if (!head) return notFound();
          standing = await approvalStanding(review, pending.modelId, head,
            async (revision) => await models.changesSinceOn?.(base, pending.modelId, revision) ?? null);
        }
        const outdated = outdatedWords(standing);
        if (!form) return html(res, 200, approvalPage(config, user, pending, mode, standing), headers);
        // The editor's notice answers in the background and reads the result as JSON; a page form gets the page.
        const decision = form.get("decision");
        if (decision !== "approve" && decision !== "decline" && decision !== "return") throw new Refusal(400, "Choose Approve, Decline or Return for changes. Nothing changed.");
        if (decision === "approve" && hasReviewPicture(pending) && (form.get("pictureReview") !== pending.id || !approvalPicture(pending))) {
          throw new Refusal(409, "Review the attached picture on the approval page before approving.");
        }
        if (decision !== "decline" && outdated) {
          return wantsJson ? json(res, 409, { error: outdated }) : html(res, 409, approvalPage(config, user, pending, mode, standing), headers);
        }
        if (decision === "return") {
          const recipient = requestedPlanReview(pending.landing)?.recipientGrant;
          if (!recipient || !await db.assistantGrantExists(recipient)) throw new Refusal(409, "The requesting assistant cannot receive feedback for this request. Nothing changed.");
          const feedback = readReviewFeedback(pending, form);
          if (typeof feedback === "string") throw new Refusal(400, feedback);
          const item = await approvals.returnForChanges(user.id, id, feedback);
          if (!item) throw new Refusal(409, "This request is not waiting for feedback. Nothing changed.");
          return wantsJson ? json(res, 200, { id: item.id, state: "returned", outcome: item.outcome, title: approvalTitle(item) }) : html(res, 200, approvalPage(config, user, item), headers);
        }
        const item = await approvals.answer(user.id, id, decision === "approve");
        if (!item) return notFound();
        console.log("[mutinybim-web] a person answered an assistant's change", { userId: user.id, approved: decision === "approve", state: item.state });
        if (wantsJson) return json(res, 200, { id: item.id, state: item.state, outcome: item.outcome, title: approvalTitle(item) });
        return html(res, 200, approvalPage(config, user, item), headers);
      }
    }

    if (user && pathname === "/connect/keys" && method === "POST") {
      const label = ((await readForm(req)).get("label") ?? "").trim().slice(0, 60) || "Assistant";
      if ((await db.agentKeysOf(user.id)).length >= 10) return html(res, 409, await connectView(user, null, { kind: "error", text: "You have 10 agent keys, the most one account keeps. Turn one off first." }));
      const key = randomToken("mbk_");
      await db.createAgentKey({ id: randomUUID(), userId: user.id, keyHash: digest(key), label, last4: key.slice(-4) });
      console.log("[mutinybim-web] agent key made", { userId: user.id });
      return html(res, 200, await connectView(user, key, { kind: "ok", text: `Made “${label}”.` }));
    }
    const keyDelete = pathname.match(/^\/connect\/keys\/([0-9a-f-]{36})\/delete$/);
    if (user && method === "POST" && keyDelete?.[1]) {
      await db.deleteAgentKey(keyDelete[1], user.id);
      disconnectAgentKey(keyDelete[1]);
      return html(res, 200, await connectView(user, null, { kind: "ok", text: "Turned off. Assistants using that key can no longer reach your models." }));
    }

    if (user && pathname === "/quote" && method === "GET") {
      // Off unless the deployment sets MUTINYBIM_WEB_QUOTE: then this page is an ordinary "not here".
      if (!config.quote) return html(res, 404, messagePage(config, user, "Not here", "There's no page at this address.", { href: "/models", label: "Back to my models" }));
      const list = await db.modelsOf(user.id);
      const wanted = url.searchParams.get("model");
      const chosen = (wanted ? list.find((m) => m.id === wanted) : undefined) ?? list[0] ?? null;
      let summary = null;
      if (chosen) {
        try {
          summary = await summaryOf(chosen.id);
        } catch (err) {
          console.error("[mutinybim-web] the quote page couldn't read the model summary; showing the page without it", { modelId: chosen.id, err });
        }
      }
      return html(res, 200, quotePage(config, config.quote, user, list, chosen, summary));
    }

    if (pathname === "/api/part-preview") {
      res.setHeader("cache-control", "no-store");
      if (!user || req.headers.origin !== config.origin || req.headers["x-part-user"] !== user.id) {
        return json(res, 403, { error: "Sign in again to preview a part." });
      }
      if (!hostedScripts.sealed) return json(res, 503, { error: "This server has no sealed runner. Import a part definition or runner JSON." });
      const answer = await previewPart(req, user.id, hostedScripts);
      return json(res, answer.status, answer.body);
    }

    // What is waiting for this person's answer (the editor's notice and the header count read it every few seconds).
    if (user && method === "GET" && pathname === "/api/hosted/approvals/waiting") return json(res, 200, { waiting: await approvals.waiting(user.id) });

    // Whether they have an assistant at all (a meeting offers to connect one). Never which.
    if (user && method === "GET" && pathname === "/api/hosted/assistants") {
      const [grants, keys] = await Promise.all([db.assistantGrantsOf(user.id), db.agentKeysOf(user.id)]);
      return json(res, 200, { connected: keys.length > 0 || grants.some((grant) => Date.parse(grant.refresh_expires_at) > Date.now()) });
    }

    const reviewRoute = pathname.match(/^\/api\/hosted\/models\/([a-z0-9-]+)\/reviews(\/detail|\/watch|\/list|\/alternative|\/publication)?$/);
    if (user && reviewRoute?.[1]) {
      if (!reviews) return json(res, 404, { error: "Reviews are not enabled." });
      if (reviews.listWatch && (!reviews.context || !reviews.detail || !reviews.watch ||
          !reviews.listWatch.read || !reviews.listWatch.watch)) {
        return json(res, 503, { error: "Live access checks are unavailable." });
      }
      const subroute = reviewRoute[2];
      const publishing = subroute === "/publication";
      if (publishing && (!reviews.publication || !reviews.context)) return json(res, 404, { error: "Publication is not enabled." });
      const responding = subroute === "/alternative";
      if (responding && (!reviews.alternative || !reviews.watch)) return json(res, 404, { error: "Responses are not enabled." });
      const listing = subroute === "/list";
      if (listing && !reviews.listWatch) return json(res, 404, { error: "Live access checks are not enabled." });
      const watching = reviewRoute[2] === "/watch";
      if (watching && !reviews.watch) return json(res, 404, { error: "Live access checks are not enabled." });
      if (subroute && !publishing && (!reviews.context || !reviews.detail)) return json(res, 404, { error: "Shared markups are not enabled." });
      if (subroute ? method !== "POST" : method !== "GET" && !(method === "POST" && reviews.context)) return json(res, 405, { error: "Method not allowed." });
      // The page ID only detects an account switch. The session owns the identity.
      if (!sameOrigin(req) || req.headers["x-review-user"] !== user.id) {
        return json(res, 403, { error: "Reload the editor before reading reviews." });
      }
      const modelId = reviewRoute[1];
      const branch = url.searchParams.get("branch");
      if (url.searchParams.size !== (branch === null ? 0 : 1)) return json(res, 400, { error: "Invalid review request." });
      // Two sign-ins for one account may have different review permissions.
      // Legacy sessions can have a shortened token hash in place of an ID.
      const token = sessionToken(req);
      const loginHash = token ? digest(token) : null;
      const login = loginHash ? await db.session(loginHash) : null;
      if (!login || login.user.id !== user.id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(login.id)) {
        return json(res, 401, { error: "Sign in again to read reviews." });
      }
      let selection, requested, responseRequest, publicationRequest;
      if (method === "POST") {
        if (!req.headers.origin || req.headers["content-type"]?.split(";")[0] !== "application/json") {
          return json(res, 400, { error: "Use the review controls in this editor." });
        }
        const body = await readBody(req);
        try {
          const input: unknown = JSON.parse(body);
          if (listing || (watching && input && typeof input === "object" && "listKey" in input)) {
            if (!reviews.listWatch) return json(res, 404, { error: "Live access checks are not enabled." });
            requested = parseReviewListRequest(input);
          } else if (publishing) {
            publicationRequest = parseReviewPublicationRequest(input);
          } else if (responding) {
            responseRequest = parseReviewAlternativeRequest(input);
            requested = responseRequest;
          } else if (subroute) requested = parseReviewDetailRequest(input);
          else selection = parseReviewSelection(input);
        }
        catch { return json(res, 400, { error: "Refresh and try again." }); }
      }
      const revision = await reviewRevision(user, modelId, branch);
      const target = { userId: user.id, sessionId: login.id, modelId, branch, revision };
      let context, detail, listKey;
      let responseFirm: string | undefined;
      const selectedName = (value: ReviewContext) => value.choices.find(choice => choice.key === value.selected)?.name;
      let denied = false;
      let items: readonly ModelReview[] = [];
      // A provider call may outlast the sign-in, a share, or the revision it described.
      const recheck = async () => {
        const current = loginHash ? await db.session(loginHash) : null;
        if (current?.user.id !== user.id || current.id !== login.id) throw new Refusal(401, "You are signed out. Log in again.");
        if (await reviewRevision(current.user, modelId, branch) !== revision || items.some(item => item.revision !== revision)) {
          throw new Refusal(409, "The reviews do not match this revision.");
        }
      };
      // A deferred write can outlive a share. Let the provider check again
      // inside its transaction, while the write can still be rolled back.
      const current = async () => {
        try {
          await recheck();
          return true;
        } catch {
          return false;
        }
      };
      // The publishing firm may have no recipient access. Do not read its
      // incoming reviews or infer permission to publish from that list.
      if (publishing) {
        if (!publicationRequest || !reviews.publication || !reviews.context) return json(res, 404, { error: "Publication is not enabled." });
        try {
          const active = parseReviewContext(await reviews.context(target));
          // The displayed name may change without a selection change. It
          // can invalidate a stale screen, never authorize a different firm.
          const firm = selectedName(active);
          if (!firm || req.headers["x-review-firm"] !== encodeURIComponent(firm) || active.version !== publicationRequest.version ||
              (publicationRequest.method !== "list" && publicationRequest.revision !== revision)) throw new ReviewContextChanged();
          await recheck();
          const reply = await reviews.publication(target, publicationRequest, current);
          const result = parseReviewPublicationResponse(reply, publicationRequest);
          if ("choices" in result && result.choices.some(choice => choice.revision !== revision)) throw new ReviewContextChanged();
          if ("choice" in result && result.detail.comparison) {
            const shownId = branch ? `${modelId}~${branch}` : modelId;
            const shown = await models.headFor(modelId, shownId);
            if (!shown || shown.modelId !== shownId || shown.revision !== revision ||
                !comparisonContextAvailable(result.detail.comparison, shown)) throw new ReviewContextChanged();
          }
          const latest = parseReviewContext(await reviews.context(target));
          if (latest.version !== active.version || latest.selected !== active.selected ||
              selectedName(latest) !== firm) throw new ReviewContextChanged();
          await recheck();
          return json(res, 200, result);
        } catch (error) {
          if (error instanceof Refusal) throw error;
          if (error instanceof ReviewContextChanged) return json(res, 409, { error: "Refresh and check the recorded review." });
          if (error instanceof ReviewAccessDenied) return json(res, 403, { error: "Check your access and reopen the model." });
          return json(res, 503, { error: "Reopen the model to check the review." });
        }
      }
      try {
        if (reviews.context) {
          context = parseReviewContext(await reviews.context(target, selection));
          if (selection && context.selected !== selection.key) throw new ReviewContextChanged();
        }
        // Pin the read to the displayed choice even if another tab changes firms.
        if (requested && (!context?.selected || context.version !== requested.version || revision !== requested.revision)) {
          throw new ReviewContextChanged();
        }
        if (reviews.listWatch && context?.selected && (!requested || "listKey" in requested)) {
          const list = parseReviewList(await reviews.listWatch.read(target, context.version));
          listKey = list.listKey;
          items = list.reviews;
          if (requested && requested.listKey !== listKey) throw new ReviewContextChanged();
        } else if (!context || context.selected) {
          items = parseModelReviews(await reviews(target, context?.version), !!(context && reviews.detail));
        }
        const detailKey = requested && "detailKey" in requested ? requested.detailKey : undefined;
        const card = detailKey && items.find(item => item.detailKey === detailKey && item.revision === revision);
        if (detailKey && !card) throw new ReviewContextChanged();
        if (requested && watching && reviews.watch) {
          const key = "listKey" in requested ? requested.listKey : requested.detailKey;
          const watch = "listKey" in requested ? reviews.listWatch?.watch.bind(reviews.listWatch) : reviews.watch.bind(reviews);
          if (!watch) throw new ReviewContextChanged();
          const version = requested.version;
          const controller = new AbortController();
          if (res.destroyed) return;
          res.once("close", () => controller.abort());
          return watchReview(controller, signal => watch(target, version, key, signal), async () => {
            const current = loginHash ? await db.session(loginHash) : null;
            if (current?.user.id !== user.id || current.id !== login.id ||
                await reviewRevision(current.user, modelId, branch) !== revision) throw new ReviewContextChanged();
            if (controller.signal.aborted) return;
            if (!res.headersSent) res.writeHead(200, {
              "content-type": "application/octet-stream", "cache-control": "private, no-store, no-transform",
              "x-content-type-options": "nosniff", "x-accel-buffering": "no",
            });
            if (!res.write(Uint8Array.of(1))) throw new Error("Review connection stalled");
          }, () => {
            if (res.headersSent) res.end();
            else json(res, 403, { error: "Check your access and reopen the model." });
          });
        }
        if (requested && "detailKey" in requested) {
          if (!card || !reviews.detail || !reviews.context) throw new ReviewContextChanged();
          detail = parseReviewDetail(await reviews.detail(target, requested.version, requested.detailKey), requested);
          if (detail.comparison) {
            // Read only this already-authorized copy. Never hydrate a private
            // catalog merely to render a provider's selected after geometry.
            const shownId = branch ? `${modelId}~${branch}` : modelId;
            const shown = await models.headFor(modelId, shownId);
            if (!shown || shown.modelId !== shownId || shown.revision !== revision || !comparisonContextAvailable(detail.comparison, shown)) {
              throw new ReviewContextChanged();
            }
          }
          items = [card];
          // A label can disqualify a stale choice, never authorize one.
          if (reviews.alternative && reviews.watch && context && selectedName(context) === card.firm) responseFirm = card.firm;
        }
        if (requested && reviews.context) {
          const latest = parseReviewContext(await reviews.context(target));
          if (latest.version !== requested.version || latest.selected !== context?.selected) throw new ReviewContextChanged();
          if (responseFirm !== selectedName(latest)) responseFirm = undefined;
        }
      } catch (error) {
        if (error instanceof ReviewContextChanged) return json(res, 409, { error: "Refresh and check the current firm." });
        if (!(error instanceof ReviewAccessDenied)) return json(res, 503, { error: "Reviews are unavailable right now." });
        denied = true;
      }
      await recheck();
      const publication = reviews.publication && context?.selected && (!subroute || listing) ? { publication: true } : {};
      if (denied) return json(res, 403, { context, ...publication, error: "Check your access and reopen the model." });
      if (responding) {
        if (!responseFirm || !responseRequest || !detail || !reviews.alternative || !reviews.context || !reviews.watch) {
          return json(res, 409, { error: "Reopen the sheet before responding." });
        }
        if (responseRequest.method !== "read") {
          try { parseReviewProposal(responseRequest.proposal, detail.sheet); }
          catch { return json(res, 400, { error: "Check the marks against this sheet." }); }
        }
        try {
          const result = parseReviewAlternativeResponse(await reviews.alternative(target, responseRequest, current), responseRequest, detail.sheet);
          const latest = parseReviewContext(await reviews.context(target));
          if (latest.version !== responseRequest.version || latest.selected !== context?.selected ||
              selectedName(latest) !== responseFirm) throw new ReviewContextChanged();
          await recheck();
          return json(res, 200, result);
        } catch (error) {
          if (error instanceof Refusal) throw error;
          if (error instanceof ReviewContextChanged) return json(res, 409, { error: "Refresh and check the current response." });
          if (error instanceof ReviewAccessDenied) return json(res, 403, { error: "Check your access and reopen the model." });
          return json(res, 503, { error: "Reopen the sheet to check the current response." });
        }
      }
      // Start a list subscription with the opaque snapshot only. The browser
      // reopens that exact list after the provider's first positive pulse.
      if (listKey) return json(res, 200, { context, ...publication, watch: true, listKey, revision, reviews: listing ? items : [] });
      return json(res, 200, { context, ...publication, reviews: items, detail,
        ...(responseFirm && { alternatives: true }),
        ...(reviews.watch && reviews.detail && reviews.context && { watch: true }) });
    }
    const summaryRoute = pathname.match(/^\/api\/hosted\/models\/([a-z0-9-]+)\/summary$/);
    if (user && method === "GET" && summaryRoute?.[1]) {
      const { model } = await reachableModel(user, summaryRoute[1]);
      return json(res, 200, await summaryOf(model.id));
    }
    const reviewMarkerRoute = pathname.match(/^\/api\/hosted\/models\/([a-z0-9-]+)\/(main-review-marker|review-marker)$/);
    if (reviewMarkerRoute?.[1] && reviewMarkerRoute[2] && (method === "GET" || method === "POST")) {
      if (!user) return json(res, 401, { error: "Sign in to see your personal review marker." });
      // Another tab can change the session cookie while the editor is open.
      // The page identity is a precondition only, never an authorization source.
      if (req.headers["x-expected-user-id"] !== user.id) return json(res, 409, { error: "Your sign-in changed. Reload the editor." });
      const legacyMainRoute = reviewMarkerRoute[2] === "main-review-marker";
      const branch = legacyMainRoute ? null : modelLinkBranch(url);
      if (url.searchParams.size !== (branch === null ? 0 : 1)) {
        return json(res, 400, { error: "Invalid review marker request." });
      }
      const { model, access } = await reachableModel(user, reviewMarkerRoute[1]);
      const targetModelId = branch === null ? model.id : `${model.id}~${branch}`;
      if (branch !== null && (!parseBranchModelId(targetModelId) ||
          !await models.copyAdmission(model.id, targetModelId, user.id, access !== "view"))) {
        return json(res, 404, { error: "No such branch on this model." });
      }
      const mainRead = db.mainReviewMarker;
      const mainWrite = db.setMainReviewMarker;
      const branchRead = db.branchReviewMarker;
      const branchWrite = db.setBranchReviewMarker;
      const markerStore = branch === null
        ? (mainRead && mainWrite ? {
          read: () => mainRead(user.id, model.id),
          write: (next: { readonly versionId: string; readonly revision: number }) => mainWrite(user.id, model.id, next),
        } : null)
        : (branchRead && branchWrite ? {
          read: () => branchRead(user.id, model.id, branch),
          write: (next: { readonly versionId: string; readonly revision: number }) => branchWrite(user.id, model.id, branch, next),
        } : null);
      if (!models.savedVersions || !markerStore) {
        if (method === "POST") return json(res, 409, { error: "This host can't keep a private review marker." });
        return json(res, 200, { marker: null });
      }
      const marker: unknown = method === "GET" ? await markerStore.read() : await readJsonBody(req);
      if (!isMainReviewMarker(marker)) {
        if (method === "POST") return json(res, 400, { error: branch === null ? "Choose an exact saved version of Main." : "Choose an exact saved version of this copy." });
        return json(res, 200, { marker: null });
      }
      const checkpoint = marker;
      const versions = await models.savedVersions(targetModelId);
      // Opening a cold model may take long enough for sign-out or share revocation.
      if ((await sessionUser(req))?.id !== user.id) return json(res, 401, { error: "Sign in again and reload the editor." });
      const latestAccess = await reachableModel(user, model.id);
      if (branch !== null && !await models.copyAdmission(model.id, targetModelId, user.id, latestAccess.access !== "view")) {
        return json(res, 404, { error: "No such branch on this model." });
      }
      if (!versions.some((version) => version.modelId === targetModelId && version.versionId === checkpoint.versionId && version.revision === checkpoint.revision)) {
        if (method === "POST") return json(res, 409, { error: "The exact saved version is no longer available." });
        return json(res, 200, { marker: null, missing: true });
      }
      if (method === "POST") await markerStore.write(checkpoint);
      return json(res, 200, { marker: { versionId: checkpoint.versionId, revision: checkpoint.revision } });
    }
    const buildingModel = pathname.match(/^\/api\/projects\/([^/]+)\/building-model$/);
    if (user && method === "GET" && buildingModel?.[1]) {
      const decodedModelId = safeDecodeUriComponent(buildingModel[1]);
      if (!decodedModelId) return json(res, 400, { error: "Invalid model id." });
      const { model, access } = await reachableModel(user, decodedModelId);
      const branch = modelLinkBranch(url);
      if (branch && !await models.copyAdmission(model.id, `${model.id}~${branch}`, user.id, access !== "view")) {
        return json(res, 404, { error: "No such branch on this model." });
      }
      return json(res, 200, { projectNumber: "", references: [], authority: branch ? { url: syncUrl, modelId: `${model.id}~${branch}`, mainModelId: model.id, branchId: branch } : { url: syncUrl, modelId: model.id } });
    }

    if (pathname === "/api/thermal/room-study") {
      res.setHeader("cache-control","private, no-store");
      const token = sessionToken(req);
      if (!user || !token) return json(res,401,{error:"Sign in to review this study."});
      if (!roomStudy) return json(res,404,{error:"The host has not enabled room studies."});
      if (!roomStudyRequest(req,config.origin)) return json(res,403,{error:"Use a secure editor session."});
      const copyId = url.searchParams.get("model");
      if (!copyId) return json(res,400,{error:"Choose a model copy."});
      const baseId = parseBranchModelId(copyId)?.baseModelId ?? copyId;
      const sessionHash = digest(token);
      const personId = user.id;
      const authorize = async () => {
        const active = await db.userBySession(sessionHash);
        if (active?.id!==personId) return null;
        const {model,access} = await reachableModel(active,baseId);
        return access!=="view" && (await models.copyAdmission(model.id,copyId,personId,true))?.canWrite ? model.id : null;
      };
      if (!await authorize()) return json(res,403,{error:"Editing access to this model copy is required."});
      let body: unknown;
      try { body = JSON.parse(await readBody(req,4096)); } catch { return json(res,400,{error:"Check the study request."}); }
      const current = async () => {
        const id = await authorize();
        if (!id) return null;
        const head = await models.headFor(id,copyId);
        return await authorize()===id ? head : null;
      };
      const reply = await roomStudy.dispatch({owner:sessionHash,copyId,current},body,req.headers["x-mutiny-room-operator"]);
      return json(res,reply.code,reply.body);
    }


    // Authenticated thermal simulation, ASHRAE 90.1/183 envelope summary, and EnergyPlus 26.1 epJSON export.
    if (pathname === "/api/thermal/room-field" || pathname === "/api/thermal/run" || pathname === "/api/thermal/envelope" || pathname === "/api/thermal/epjson") {
      if (!user) return json(res, 401, { error: "You are signed out. Log in again." });
      const rawModelId = (url.searchParams.get("model") ?? "").trim();
      if (!rawModelId) return json(res, 400, { error: "Pass ?model=<model id>." });
      const baseModelId = baseModelOf(rawModelId);
      const { model, access } = await reachableModel(user, baseModelId);
      if (!await models.copyAdmission(model.id, rawModelId, user.id, access !== "view")) return json(res, 404, { error: "No such branch on this model." });
      const head = await models.headFor(model.id, rawModelId);
      if (!head) return json(res, 404, { error: "No such branch on this model." });

      if (method === "GET" && pathname === "/api/thermal/room-field") {
        const field = await releasedRoomField(head,rawModelId);
        return send(res, field ? 200 : 204, "application/json", field ?? "", { "cache-control":"private, no-store" });
      }

      if (method === "POST" && pathname === "/api/thermal/run") {
        const compiled = compileModelToEpJson(head);
        const validation = preflightEpJson(compiled);
        if (!validation.ok) {
          return json(res, 422, { ok: false, engine: "epjson_compiler", errors: validation.errors, warnings: validation.warnings });
        }
        const remoteUrl = (process.env.MUTINYBIM_THERMAL_WORKER_URL ?? process.env.THERMAL_WORKER_URL ?? "").trim();
        if (remoteUrl) {
          const apiKey = (process.env.MUTINYBIM_THERMAL_WORKER_API_KEY ?? process.env.THERMAL_WORKER_API_KEY ?? "").trim();
          const httpSolver = new HttpThermalSolver({
            endpoint: remoteUrl,
            ...(apiKey ? { apiKey } : {}),
            fetchFn: createThermalWorkerFetch(),
          });
          const solved = await httpSolver.solve({ model: head });
          return json(res, solved.status === "succeeded" ? 200 : 502, {
            ok: solved.status === "succeeded",
            mode: "http_worker",
            engineVersion: solved.engineVersion,
            result: solved,
            counts: compiled.counts,
          });
        }
        const refSolver = new AnalyticalDesignDaySolver();
        const solved = await refSolver.solve({ model: head });
        return json(res, 200, {
          ok: solved.status === "succeeded",
          mode: "ashrae_design_day_reference",
          result: solved,
          counts: compiled.counts,
        });
      }

      if (method === "GET" && pathname === "/api/thermal/epjson") {
        const compiled = compileModelToEpJson(head);
        const safeName = (head.modelId || "mutinybim").replace(/[^A-Za-z0-9._-]+/g, "_");
        return send(res, 200, "application/json; charset=utf-8", compiled.jsonText, {
          "x-energyplus-digest": compiled.digest,
          "content-disposition": `attachment; filename="${safeName}-energyplus-26.1.epJSON"`,
        });
      }

      if (method === "GET" && pathname === "/api/thermal/envelope") {
        const report = extractThermalEnvelopeAndAssumptions(head);
        return json(res, 200, {
          assemblies: report.assemblies,
          byOrientation: report.byOrientation,
          totals: report.totals,
          spaceAssumptions: report.spaceAssumptions,
          simulationBasis: report.simulationBasis,
          warnings: report.warnings,
        });
      }
      return json(res, 405, { error: "Method not allowed." });
    }

    if (user && method === "GET" && editorPage?.[1]) {
      const { model, access } = await reachableModel(user, editorPage[1]);
      // Resolve only the model card's link, leaving direct and approval links untouched.
      if (url.search === "?opening=1") {
        const entries = process.env.MUTINYBIM_WEB_OPENING_SHEET ?? "";
        const target = openingSheet(model.id, entries);
        if (target && target.branch !== "main" && !await models.copyAdmission(model.id, `${model.id}~${target.branch}`, user.id, access !== "view")) {
          return redirect(res, `/m/${model.id}?view=plan`);
        }
        return redirect(res, openHref(model.id, entries));
      }
      const approvalId = url.searchParams.get("approval");
      // Reviews have their own check below so an outdated review can ask the reader to reopen it.
      const branch = approvalId && options.approvalProvider ? url.searchParams.get("branch") : modelLinkBranch(url);
      const copy = branch ? await models.copyAdmission(model.id, `${model.id}~${branch}`, user.id, access !== "view") : undefined;
      if (copy === null) return html(res, 404, messagePage(config, user, "Copy not found", "Switch back to Main, or open a copy shared with you."));
      if (!editor) return html(res, 503, messagePage(config, user, "The editor is off", "This server was started without the editor."));
      const owner = access === "owner" ? null : ((await db.userById(model.owner_id))?.display_name ?? "its owner");
      const pageAccess = copy ? (copy.canWrite ? (access === "owner" ? "owner" : "edit") : "view") : access;
      let branchReview;
      if (approvalId && options.approvalProvider) {
        const unavailable = () => expectedVersion !== undefined ? json(res, 409, { current: false }) : html(res, 409, messagePage(config, user, "Reopen this review",
          "Check your access and the latest revisions before deciding.", { href: "/approvals", label: "All approvals" }), { "cache-control": "no-store" });
        if (!branch || !/^[a-f0-9-]{36}$/i.test(approvalId) ||
            url.searchParams.getAll("branch").length !== 1 || url.searchParams.getAll("approval").length !== 1) return unavailable();
        try {
          const login = await checkpointSession();
          const detail = parseHostedApprovalDetail(await options.approvalProvider.read(login.target, approvalId), approvalId);
          const { model: target, review } = detail;
          if (!review || target?.id !== model.id || target.branchId !== branch) return unavailable();
          const main = await reviewRevision(user, model.id, null);
          const working = await reviewRevision(user, model.id, branch);
          if (main !== review.mainRevision || working !== target.revision) return unavailable();
          await login.recheck();
          // Operation IDs, confirmations and opaque choice keys are minted
          // per read. Compare the ordered, unambiguous choices a person sees.
          const actions = detail.actions.map(({ key, label, choices }) => ({ key, label, choices: choices?.map(choice => choice.label) }));
          const version = digest(JSON.stringify([login.target, detail.id, target, review, actions]));
          if (expectedVersion !== undefined) {
            if (expectedVersion !== version) return unavailable();
            return json(res, 200, { current: true });
          }
          branchReview = { version, id: detail.id, review, model: target, actions: detail.actions };
        } catch { return unavailable(); }
      }
      const pageData = JSON.stringify({ ...(branchReview && { branchReview }), canShareSavedVersions: pageAccess === "owner" && !!models.savedVersionSummary, accountReviewMarkers: !!(models.savedVersions && db.mainReviewMarker && db.setMainReviewMarker), accountBranchReviewMarkers: !!(models.savedVersions && db.branchReviewMarker && db.setBranchReviewMarker), modelId: model.id, modelName: model.name, userId: user.id, displayName: user.display_name, uploads: !!uploads, ifc: !!ifc, ifcImport: Boolean(proposals), reconciliation: !!importLandDeps && pageAccess !== "view", quoteLabel: config.quote?.label ?? null, access: pageAccess, mergeReviews: access !== "view", owner, colorScheme: user.color_scheme, ...(reviews && { reviewsEnabled: true }) }).replace(/</g, "\\u003c");
      const opening = branchReview && {
        title: branchReview.review.title, project: branchReview.review.project,
        mainRevision: branchReview.review.mainRevision, copyRevision: branchReview.model.revision,
      };
      return html(res, 200, editorHtml(model.name, pageData, user.color_scheme, opening), branchReview ? { "cache-control": "no-store" } : {}, uploads?.origin);
    }

    if (editor && (pathname.startsWith("/dist/") || pathname.startsWith("/assets/") || (pathname.startsWith("/mutinybim/") && !/^\/mutinybim\/[^/]+\/?$/.test(pathname)) || pathname.startsWith("/pdfjs/") || pathname.startsWith("/api/") || /\.(wasm|mjs)$/.test(pathname))) {
      if (pathname.startsWith("/api/") && !user) return json(res, 401, { error: "You are signed out. Log in again." });
      if (await editor.handle(req, res, url)) return;
    }
    if (pathname.startsWith("/assets/bim-ui/")) {
      const assetRel = safeDecodeUriComponent(pathname.slice("/assets/bim-ui/".length));
      const file = assetRel === null ? null : path.resolve(APP_DIR, "../../packages/bim-ui/assets", `.${path.sep}${assetRel}`);
      if (file && file.startsWith(path.resolve(APP_DIR, "../../packages/bim-ui/assets") + path.sep)) {
        try {
          return send(res, 200, file.endsWith(".svg") ? "image/svg+xml" : "image/png", await readFile(file), { "cache-control": "public, max-age=3600" });
        } catch (err) {
          console.error("[mutinybim-web] brand file missing", { pathname, err });
        }
      }
    }
    html(res, 404, messagePage(config, user, "Not here", "There's no page at this address.", { href: user ? "/models" : "/", label: user ? "Back to my models" : "Home" }));
  }

  function editorHtml(modelName: string, pageData: string, scheme: string, opening?: {
    title: string; project: string; mainRevision: number; copyRevision: number;
  }, poster?: string): string {
    // A single image spans the initial HTML, the walk fetch and the 3D build.
    // Only explicit loading states cover the page, never errors or a ready canvas.
    const cover = poster ? `<style>
#walk-cover{display:none}
#app:has(#loading,[data-walk-loading]) + #walk-cover{display:grid;position:fixed;inset:0;z-index:50;pointer-events:none;place-items:end center;background:#e8ecec url("${esc(poster)}") center/contain no-repeat}
#walk-cover span{margin:24px;padding:8px 14px;border-radius:30px;color:white;background:#182326e6;font:500 14px/1.4 system-ui,sans-serif}
</style>` : "";
    // The server has admitted this review. Keep decisions out of the loading
    // screen until the editor connects and rechecks this exact working copy.
    const loading = opening ? `<main id="loading" style="box-sizing:border-box;min-height:100dvh;display:grid;place-content:center;padding:24px;font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;color-scheme:${scheme === "dark" ? "dark" : scheme === "light" ? "light" : "light dark"};background:Canvas;color:CanvasText">
  <div style="max-width:30rem">
    <p role="status" style="display:flex;align-items:center;gap:10px;font-size:14px"><img width="24" height="24" src="/assets/bim-ui/mutiny-icon.svg" alt="">Opening review…</p>
    <h1 style="font-size:24px;font-weight:650;text-wrap:balance;line-height:1.25;margin:16px 0 6px">${esc(opening.title)}</h1>
    <p style="margin:0;font-size:14px">${esc(opening.project)} · Main ${opening.mainRevision} → Copy ${opening.copyRevision}</p>
    <p style="margin:18px 0 10px;text-wrap:pretty">We’ll check your access and both revisions before showing the comparison.</p>
    <a href="/approvals" style="display:inline-block;padding:10px 0;color:inherit;text-decoration:underline;text-underline-offset:3px">Back to Approvals</a>
  </div>
</main>` : '<p style="font:15px system-ui,sans-serif;padding:24px;color:#5d6670" id="loading">Opening MutinyBIM…</p>';
    return `<!doctype html>
<html lang="en" data-mutiny-scheme="${esc(scheme)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(modelName)} · MutinyBIM</title>
<link rel="icon" type="image/svg+xml" href="/assets/bim-ui/mutiny-icon.svg">
<link rel="stylesheet" href="/dist/styles.css">${cover}
<script type="application/json" id="mutinybim-page">${pageData}</script>
</head><body><div id="app">${loading}</div>${poster ? '<div id="walk-cover" aria-hidden="true"><span>Opening walkthrough…</span></div>' : ""}
<script type="module" src="/dist/app.js"></script></body></html>`;
  }

  async function requestWithSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", config.origin);
    // These files are public. Let the same static server handle cache and path
    // checks without looking up a signed-in viewer for every imported chunk.
    if (editor && req.method === "GET" && (url.pathname.startsWith("/dist/") || url.pathname.startsWith("/assets/bim-ui/"))) {
      if (await editor.handle(req, res, url)) return;
    }
    if (!options.withVerifiedSession) return handle(req, res, url);
    // Let the assistant router claim its own requests before touching any browser account.
    if (await options.withVerifiedSession(null, () => assistantTools.handle(req, res, url))) return;
    const token = sessionToken(req);
    const session = token ? await db.session(digest(token)) : null;
    return options.withVerifiedSession(session ? { id: session.id, userId: session.user.id } : null, () => handle(req, res, url));
  }
  const server = createServer((req, res) => {
    if (closing) { res.destroy(); return; }
    const answered = startRequest(req);
    track(withApprovalNotices(() => requestWithSession(req, res)).finally(answered).catch(async (err: unknown) => {
      if (err instanceof ModelsBusy) err = new Refusal(503, err.message);
      if (err instanceof Refusal || err instanceof ModelAccessRefusal || err instanceof ReleaseRefusal) {
        const user = await sessionUser(req).catch(() => null);
        if ((req.url ?? "").startsWith("/api/")) return json(res, err.status, { error: err.words });
        return html(res, err.status, messagePage(config, user, err.status === 404 ? "Not found" : "That didn't work", err.words, { href: user ? "/models" : "/", label: user ? "Back to my models" : "Home" }));
      }
      // Paths and return URLs may contain a live confirmation or reset token.
      console.error("[mutinybim-web] request failed", { method: req.method, route: req.url?.split(/[/?]/, 2)[1], code: errorCode(err) });
      if (res.headersSent) return res.end();
      const words = "The server hit an error it didn't expect. Try again; if it keeps happening, the server log has the details.";
      try {
        html(res, 500, messagePage(config, null, "Something broke", words, { href: "/", label: "Home" }));
      } catch (pageErr) {
        console.error("[mutinybim-web] the error page itself failed; answering in plain text", { pageErr });
        send(res, 500, "text/plain; charset=utf-8", words);
      }
    }));
  });

  server.on("close", () => roomStudy?.close());
  type ConnectionAuth =
    | { readonly kind: "session"; readonly sessionId: string; readonly tokenHash: string }
    | { readonly kind: "agentKey"; readonly keyId: string; readonly keyHash: string }
    | { readonly kind: "assistant" };

  // The model server: one address for every model and branch; the first hello names the model.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
  // Guests say little, so a long message is refused before it is read. Their session is in the offered protocols: answer with the name alone.
  const guestSockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false, handleProtocols: () => GUEST_LINE });
  server.on("upgrade", (req, socket, head) => {
    if (closing) { socket.destroy(); return; }
    const onPreUpgradeError = () => {
      socket.destroy();
    };
    socket.on("error", onPreUpgradeError);
    const rejectUpgrade = (status: number, reason: string, body: string) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(`HTTP/1.1 ${status} ${reason}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${body}`);
      }
      socket.destroy();
    };
    track((async () => {
      const url = new URL(req.url ?? "/", config.origin);
      if (url.pathname !== "/sync") {
        socket.destroy();
        return;
      }
      const offered = req.headers["sec-websocket-protocol"]?.split(",").map((part) => part.trim()) ?? [];
      if (offered.includes(GUEST_LINE)) {
        // A guest is never a signed-in person too: whatever cookie came along is not read.
        const session = offered.find((part) => part !== GUEST_LINE);
        // Each line is sent the whole building, so opening them is counted with joining.
        const admission = sameOrigin(req) && session && joins.allow(ipOf(req)) ? await guestLinks.admit(session) : null;
        if (!admission) return rejectUpgrade(401, "Unauthorized", "This link ended. Ask the host for a new one.");
        if (socket.destroyed || closing) { socket.destroy(); return; }
        socket.off("error", onPreUpgradeError);
        guestSockets.handleUpgrade(req, socket, head, (ws) => serveGuest(ws, req.socket, admission));
        return;
      }
      const key = url.searchParams.get("key");
      let person: UserRow | null = null;
      let auth: ConnectionAuth | null = null;
      if (key) {
        const keyHash = digest(key);
        const found = await db.agentKeyByHash(keyHash);
        if (found) {
          person = found.user;
          auth = { kind: "agentKey", keyId: found.key.id, keyHash };
        }
      } else {
        if (!sameOrigin(req)) {
          console.warn("[mutinybim-web] a browser model connection was refused: foreign origin");
          rejectUpgrade(403, "Forbidden", "Cross-origin WebSocket connections are not allowed.");
          return;
        }
        const token = sessionToken(req);
        if (token) {
          const tokenHash = digest(token);
          const info = await db.session(tokenHash);
          if (info) {
            touchSessionIfStale(tokenHash);
            person = info.user;
            auth = { kind: "session", sessionId: info.id, tokenHash };
          }
        }
      }
      if (!person || !auth) {
        console.warn("[mutinybim-web] a model connection was refused: not signed in", { agentKey: Boolean(key) });
        rejectUpgrade(401, "Unauthorized", "Sign in (or use an agent key from Connect an assistant) to open this model.");
        return;
      }
      if (socket.destroyed || closing) { socket.destroy(); return; }
      socket.off("error", onPreUpgradeError);
      const resolvedPerson = person;
      const resolvedAuth = auth;
      wss.handleUpgrade(req, socket, head, (ws) => serveSocket(ws, req.socket, resolvedPerson, url.searchParams.get("model"), resolvedAuth));
    })().catch((err: unknown) => {
      console.error("[mutinybim-web] model socket upgrade failed", { err });
      socket.destroy();
    }));
  });

  /** Open model connections, by base model, so losing access or revoking a session disconnects at once. */
  interface LiveModelConnection {
    readonly connectionId: string;
    readonly base: string;
    readonly modelId: string;
    readonly userId: string;
    readonly access: ModelAccess;
    canWrite: boolean;
    principal: ConnectionPrincipal;
    readonly auth: ConnectionAuth;
    active: boolean;
    readonly endpoint: ModelEndpoint;
    readonly hub: WebModelHub;
  }
  interface TrackedSocket {
    readonly ws: WebSocket;
    readonly userId: string;
    readonly auth: ConnectionAuth;
  }
  const live = new Map<string, Set<LiveModelConnection>>();
  const liveSockets = new Set<TrackedSocket>();

  function closeWith(entry: LiveModelConnection, code: number, reason: string): void {
    if (!entry.active) return;
    entry.active = false;
    entry.endpoint.close(code, reason);
  }
  function closeChanged(entry: LiveModelConnection): void {
    closeWith(entry, 4403, "Your access to this model changed. Reopen it from My models.");
  }
  function closeMatching(predicate: (userId: string, auth: ConnectionAuth) => boolean, code: number, reason: string): void {
    for (const set of live.values()) {
      for (const entry of set) {
        if (predicate(entry.userId, entry.auth)) closeWith(entry, code, reason);
      }
    }
    for (const tracked of liveSockets) {
      if (predicate(tracked.userId, tracked.auth)) {
        try {
          tracked.ws.close(code, reason);
        } catch {
          tracked.ws.terminate();
        }
      }
    }
  }
  function disconnectSession(tokenHash: string): void {
    sessionTouchAt.delete(tokenHash);
    closeMatching((_, auth) => auth.kind === "session" && auth.tokenHash === tokenHash, 4401, "You signed out.");
  }
  function disconnectSessionById(sessionId: string): void {
    closeMatching((_, auth) => auth.kind === "session" && auth.sessionId === sessionId, 4401, "This session was signed out.");
  }
  function disconnectOtherSessions(userId: string, exceptTokenHash: string | null): void {
    closeMatching(
      (uid, auth) => uid === userId && auth.kind === "session" && (!exceptTokenHash || auth.tokenHash !== exceptTokenHash),
      4401,
      "This session was signed out from another browser.",
    );
  }
  function disconnectAgentKey(keyId: string): void {
    closeMatching((_, auth) => auth.kind === "agentKey" && auth.keyId === keyId, 4401, "This agent key was turned off.");
  }
  async function revokeUserCredentials(userId: string, exceptSessionHash: string | null): Promise<void> {
    await db.revokeAccountCredentials(userId, exceptSessionHash);
    assistantTools.endUser(userId);
    closeMatching(
      (uid, auth) => uid === userId && !(auth.kind === "session" && exceptSessionHash && auth.tokenHash === exceptSessionHash),
      4401,
      "Your password changed. Sign in again to continue.",
    );
  }

  /** Closes connections to a model: everyone's (`userId` null, the model was deleted) or one person's. They reconnect and are checked again. */
  function disconnect(baseModelId: string, userId: string | null): void {
    for (const entry of live.get(baseModelId) ?? []) {
      if (userId === null || entry.userId === userId) closeChanged(entry);
    }
  }

  /** The models this person can open, their own templates aside, with the meetings on now (on Main, and on copies they can open). Only connected models are asked. */
  async function meetRows(user: UserRow): Promise<MeetRow[]> {
    const [own, shared] = await Promise.all([db.modelsOf(user.id), db.sharedWith(user.id)]);
    const rows = await Promise.all([
      ...own.filter((model) => !model.is_template).map((model) => ({ model, owner: null, access: "owner" as ModelAccess })),
      ...shared.map((model) => ({ model, owner: model.owner_name, access: model.role as ModelAccess })),
    ].map(async ({ model, owner, access }): Promise<MeetRow> => {
      const hubs = new Map<string, WebModelHub>();
      for (const entry of live.get(model.id) ?? []) if (entry.active) hubs.set(entry.modelId, entry.hub);
      const meetings: { modelId: string; people: number }[] = [];
      for (const [modelId, hub] of hubs) {
        const people = hub.meetingPeople?.() ?? 0;
        if (people > 0 && (modelId === model.id || await models.copyAdmission(model.id, modelId, user.id, access !== "view"))) meetings.push({ modelId, people });
      }
      return { id: model.id, name: model.name, owner, changed: model.updated_at, meetings };
    }));
    const people = (row: MeetRow) => row.meetings.reduce((sum, m) => sum + m.people, 0);
    return rows.sort((a, b) => people(b) - people(a) || b.changed.localeCompare(a.changed));
  }

  /**
   * Reconcile a live branch connection against fresh copy admission.
   * Keeps the socket open only when membership and read access still hold and either
   * write rights are unchanged or the branch itself ended (merged/closed), downgrading
   * the server principal to read-only in place so stale write rights never persist.
   */
  function reconcileCopyAdmission(entry: LiveModelConnection, copy: Awaited<ReturnType<WebModels["copyAdmission"]>>): boolean {
    if (!entry.active || !copy) return false;
    if (copy.canWrite === entry.canWrite) {
      if (entry.hub.setPrincipal) {
        entry.principal = { ...entry.principal, lineage: copy.lineage };
        entry.hub.setPrincipal(entry.connectionId, entry.principal);
      }
      return true;
    }
    if (!copy.canWrite && entry.canWrite && copy.state !== "open" && entry.hub.setPrincipal) {
      entry.canWrite = false;
      entry.principal = { ...entry.principal, canWrite: false, lineage: copy.lineage };
      entry.hub.setPrincipal(entry.connectionId, entry.principal);
      return true;
    }
    return false;
  }

  /** A copy grant changes only the live connections whose copy access changed. */
  async function refreshCopyAccess(modelId: string, userId: string): Promise<void> {
    await Promise.all([...(live.get(modelId) ?? [])].filter((entry) => entry.userId === userId && entry.modelId !== modelId)
      .map(async (entry) => {
        try {
          const next = await models.copyAdmission(modelId, entry.modelId, userId, entry.access !== "view");
          if (!reconcileCopyAdmission(entry, next)) closeChanged(entry);
        } catch (error) {
          closeChanged(entry);
          throw error;
        }
      }));
  }

  // Recheck only connected editors. Another grant can keep a member's effective role unchanged.
  async function refreshOrganizationAccess(person?: string, model?: string): Promise<void> {
    const checks: Promise<unknown>[] = [];
    for (const [base, connections] of live) {
      if (model && model !== base) continue;
      const people = new Set([...connections].map((entry) => entry.userId));
      for (const id of people) if (!person || person === id) checks.push(refreshMemberAccess(base, id));
    }
    await Promise.all(checks);
  }

  async function refreshMemberAccess(modelId: string, userId: string): Promise<ModelAccess | null> {
    try {
      const access = (await db.accessTo(userId, modelId))?.access ?? null;
      for (const entry of live.get(modelId) ?? []) {
        if (entry.userId === userId && entry.access !== access) closeChanged(entry);
      }
      return access;
    } catch (error) {
      disconnect(modelId, userId);
      throw error;
    }
  }

  /** The last text checked for each audience, until this turn ends: a change goes to everybody watching as one text. */
  const checked = new Map<boolean, { readonly data: string; readonly out: string }>();
  function readableOnce(data: string, privateNotes: boolean): string {
    const last = checked.get(privateNotes);
    if (last?.data === data) return last.out;
    const out = timedWork("hold back private notes", undefined, () => withoutInternalNotesOnWire(data, privateNotes));
    // Only what had to be changed is worth keeping. Text that passes as it is costs one look.
    if (out !== data) {
      if (checked.size === 0) setImmediate(() => checked.clear());
      checked.set(privateNotes, { data, out });
    }
    return out;
  }

  /**
   * One connection to the model server, for a person: the first hello names
   * the model, the person's access to it is checked, and the connection
   * joins that model's hub with a server-verified principal (never a wildcard
   * for agent keys), read-only when the model was shared with them to view.
   */
  function attachConnection(
    person: UserRow,
    actorId: string,
    modelFromUrl: string | null,
    endpoint: ModelEndpoint & Pick<HubConnection, "yieldAfterWalkJoin">,
    savedSnapshotReceipts: boolean | undefined,
    auth: ConnectionAuth,
    onJoined?: () => void,
  ): ReturnType<AttachModel> {
    let entry: LiveModelConnection | null = null;
    const seesPrivateNotes = () => entry?.access === "owner";
    // A view or edit grant does not include internal notes. Apply the same
    // rule to a complete welcome before the hub slices it into opaque text.
    const readable = (data: string) => readableOnce(data, seesPrivateNotes());
    const handOver = endpoint.welcome?.bind(endpoint);
    let conn: HubConnection = {
      id: randomUUID(),
      filterBeforeSplit: readable,
      filtersByField: true,
      send(data: string) {
        if (entry?.active === false) return;
        endpoint.send(readable(data));
      },
      ...(handOver ? { inProcess: { privateNotes: seesPrivateNotes, receive: (welcome) => { if (entry?.active !== false) handOver(welcome); } } } : {}),
      waitingBytes: () => endpoint.waitingBytes?.() ?? 0,
      yieldAfterWalkJoin: endpoint.yieldAfterWalkJoin,
    };
    let joined: WebModelHub | null = null;
    async function authStillValid(binding: LiveModelConnection): Promise<boolean> {
      if (binding.auth.kind === "session") {
        if (!(await db.session(binding.auth.tokenHash))) {
          closeWith(binding, 4401, "This session was signed out.");
          return false;
        }
      } else if (binding.auth.kind === "agentKey") {
        if (!(await db.agentKeyByHash(binding.auth.keyHash))) {
          closeWith(binding, 4401, "This agent key was turned off.");
          return false;
        }
      }
      return true;
    }
    async function current(binding: LiveModelConnection): Promise<boolean> {
      try {
        if (!(await authStillValid(binding))) return false;
        const access = await db.accessTo(person.id, binding.base);
        if (binding.active && access?.access === binding.access) {
          if (binding.modelId === binding.base) return true;
          const copy = await models.copyAdmission(binding.base, binding.modelId, person.id, access.access !== "view");
          if (reconcileCopyAdmission(binding, copy)) return true;
        }
      } catch (err) {
        closeChanged(binding);
        throw err;
      }
      closeChanged(binding);
      return false;
    }
    const deny = (reason: string) => conn.send(JSON.stringify({ type: "denied", reason }));
    return {
      async receive(raw) {
        if (entry?.active === false) return;
        if (!joined) {
          if (Buffer.byteLength(raw) > PRE_AUTH_WS_BYTES) {
            endpoint.close(1009, "Initial hello message is too large.");
            return;
          }
          if (!raw.startsWith('{"type":"hello"')) {
            conn.send(JSON.stringify({ type: "error", message: "Say hello first: this connection has not named a model yet." }));
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            conn.send(JSON.stringify({ type: "error", message: "Malformed hello message." }));
            return;
          }
          const helloModel = typeof parsed === "object" && parsed !== null && "modelId" in parsed && typeof parsed.modelId === "string" ? parsed.modelId : null;
          const requested = helloModel ?? modelFromUrl;
          if (!requested) return deny("Name a model: this server keeps many.");
          let resolvedActorId = actorId;
          let resolvedActorKind: "human" | "agent" = auth.kind === "session" ? "human" : parseAgentSubject(actorId) ? "agent" : "human";
          let canonicalActor: import("@permitzip/bim-kernel").Actor | undefined;
          if (auth.kind === "agentKey") {
            const rawActor = typeof parsed === "object" && parsed !== null && "actor" in parsed ? parsed.actor : undefined;
            if (
              typeof rawActor !== "object" ||
              rawActor === null ||
              typeof (rawActor as { id?: unknown }).id !== "string" ||
              typeof (rawActor as { name?: unknown }).name !== "string" ||
              ((rawActor as { kind?: unknown }).kind !== "human" && (rawActor as { kind?: unknown }).kind !== "agent")
            ) {
              return deny("Agent keys must send a valid actor in hello.");
            }
            const decision = principalForAgentKey(rawActor as import("@permitzip/bim-kernel").Actor, person.id, { allowLocalPlaceholder: true });
            if (!decision.ok) {
              console.warn("[mutinybim-web] an agent-key connection claimed a disallowed actor", { userId: person.id, reason: decision.reason });
              return deny(decision.reason);
            }
            resolvedActorId = decision.actor.id;
            resolvedActorKind = decision.actor.kind;
            canonicalActor = decision.actor;
          }
          const base = baseModelOf(requested);
          const found = await db.accessTo(person.id, base);
          if (!found) {
            console.warn("[mutinybim-web] a model connection asked for a model its person can't reach", { userId: person.id, actorId: resolvedActorId });
            return deny(NOT_YOURS);
          }
          // The first read of the model opens it. With no room for it now, the page or assistant hears why, and tries again.
          const admitted = await models.copyAdmission(base, requested, person.id, found.access !== "view")
            .catch((err: unknown) => {
              if (!(err instanceof ModelsBusy)) throw err;
              conn.send(JSON.stringify({ type: "error", message: err.message }));
              endpoint.close(1013, err.message);
              return undefined;
            });
          if (admitted === undefined) return;
          if (!admitted) return deny("That branch was closed or no longer exists. Switch back to Main.");
          const hub = await models.hubFor(base, requested);
          if (!hub) return deny("That branch was closed or no longer exists. Switch back to Main.");
          const verifiedNoteAccountId = requested === base && (resolvedActorId === person.id || parseAgentSubject(resolvedActorId)?.personSubject === person.id) ? person.id : undefined;
          const principal: ConnectionPrincipal = {
            actorId: resolvedActorId,
            fileAccountId: person.id,
            actorKind: resolvedActorKind,
            displayName: person.display_name,
            ...(canonicalActor ? { canonicalActor } : {}),
            canWrite: admitted.canWrite,
            canManage: found.access === "owner",
            ...(found.access === "owner" ? {} : { privateNotesHidden: true }),
            reportWriteAccess: true,
            lineage: admitted.lineage,
            ...(verifiedNoteAccountId ? { verifiedNoteAccountId } : {}),
          };
          entry = { base, modelId: requested, userId: person.id, access: found.access, canWrite: admitted.canWrite, connectionId: conn.id, principal, auth, active: true, endpoint, hub };
          const set = live.get(base) ?? new Set();
          set.add(entry);
          live.set(base, set);
          if (!(await current(entry))) return;
          if (savedSnapshotReceipts && requested === base && found.access !== "view") {
            const binding = entry;
            conn = { ...conn, confirmSavedSnapshot: async (revision) =>
              await current(binding) && await models.confirmSavedRevision(base, revision) && await current(binding) };
          }
          joined = hub;
          onJoined?.();
          joined.join(conn, entry.principal);
        } else if (entry) {
          const message = readClientMessage(raw);
          if (message.ok && !routine(message.message) && !(await current(entry))) return;
          if (message.ok && (message.message.type === "merge_preview" || message.message.type === "merge_apply") && auth.kind === "session") {
            const hub = joined;
            return mergeLogin.run({ userId: person.id, tokenHash: auth.tokenHash }, () => hub.handle(conn, raw));
          }
        }
        await joined.handle(conn, raw);
      },
      async leave() {
        if (entry) for (const set of live.values()) set.delete(entry);
        await joined?.leave(conn);
      },
    };
  }

  const attach: AttachModel = (person, actorId, modelFromUrl, endpoint, savedSnapshotReceipts) =>
    messagesNamed(attachConnection(person, actorId, modelFromUrl, endpoint, savedSnapshotReceipts, { kind: "assistant" }));

  const { scripts: hostedScripts, dispose: disposeScripts } = options.scripts ? { scripts: options.scripts, dispose: undefined } : scriptsFor(config);
  const renderer = renderMachineFor(config);
  const thermalAnalysisRunner = createDefaultThermalAnalysisRunner({
    resolveWorker: () => resolveThermalWorkerEnv(process.env),
    fetchImpl: createThermalWorkerFetch(),
  });
  const assistantTools = createAssistantTools({
    standingPermission: assistantPermissions.standing, permissionProposals,
    ...(models.mergesFor ? { mergesFor: (modelId: string) => {
      if (!models.mergesFor) throw new Error("This model store no longer lists pull requests.");
      return models.mergesFor(modelId);
    } } : {}),
    track,
    auth: assistantAuth, db, dataDir: config.dataDir, approvals, landNotePublication: (item, person) => notePublication.land(item, person), attach, scripts: hostedScripts, linked: linkedHosts, clientIp: ipOf,
    canEditCopy: async (personId, modelId, access) => models.copyAdmission(baseModelOf(modelId), modelId, personId, access !== "view"),
    keepCopyExportBasis: (modelId, revision) => models.keepExactCopyRevision(baseModelOf(modelId), modelId, revision),
    modelHead: modelId => models.headFor(baseModelOf(modelId), modelId),
    showcase: releaseActions.run,
    stageCover: releaseActions.stageCover,
    ...(importLandDeps ? { reconciliation: hostedReconciliation(models, db, user => proposalStarts.allow(user)) } : {}),
    modelAccess: modelAccessActions({
      fork: forkAction,
      refreshMember: refreshMemberAccess,
      async invite(sender, modelId, name, email, role) {
        const { id, token } = await sendPersonalInvite(sender, modelId, email, role);
        if (mailer) afterReplying(() => mailInvitation(id, email, token, { inviter: sender.display_name, model: name, role }));
        // An invited person can always answer in My models. Never give link credentials to a script.
        return id;
      },
      db, creator, modelLimit, origin: config.origin,
      refresh: id => refreshOrganizationAccess(undefined, id),
    }),
    canPublishFilesFrom: (modelId) => models.filesCanPublishFrom(modelId),
    bearerExportDownloads: !options.withVerifiedSession,
    describeFiles: fileStore.describe,
    setFiles: (personId) => fileStore.setFilesFor(personId), saveExport: (input) => fileStore.saveExport(input),
    ...(renderer ? { renderer } : {}),
    ...(ifc ? { ifcPlans: ifc.plans, ifcSurfaces: ifc.surfaces, ifcRegistrationEmpty: ifc.registrationEmpty, ifcRevisions: ifc.revisions } : {}),
    ...(uploads?.folders ? { uploadFolders: { uploads, allow: (user: string) => folderChanges.allow(user) } } : {}),
    ...(uploads?.savePdf ? { pdfUpload: { save: uploads.savePdf, allow: (user: string) => fileUploads.allow(user) } } : {}),
    ...(ifc ? { ifcPlacement: { references: ifc, allow: (user: string) => fileUploads.allow(user) } } : {}),
    ...(ifc && uploads ? {
      ...(ifc.changeOutcome && ifc.conversionStatus ? {
        ifcLink: {
          references: { panel: ifc.panel, changeOutcome: ifc.changeOutcome, conversionStatus: ifc.conversionStatus },
          uploads,
          allow: (user: string) => fileUploads.allow(user),
        },
      } : {}),
    } : {}),
    runAnalyses: thermalAnalysisRunner,
    ...(figures ? { figures } : {}),
    ...(options.approvalWaitMs !== undefined ? { approvalWaitMs: options.approvalWaitMs } : {}),
    ...(options.applyAnswerMs !== undefined ? { applyAnswerMs: options.applyAnswerMs } : {}),
    ...(options.restartGraceMs !== undefined ? { restartGraceMs: options.restartGraceMs } : {}),
  });

  async function connectView(user: UserRow, newKey: string | null, flash?: Flash, receipt?: string | null): Promise<string> {
    const linkedLabels: string[] = [];
    for (const p of linkedHosts.providers) {
      if ((await db.linkedGrant(user.id, p.id))?.state === "ok") linkedLabels.push(p.models.label);
    }
    const [ownModels, keys, assistants] = await Promise.all([db.modelsOf(user.id), db.agentKeysOf(user.id), db.assistantGrantsOf(user.id)]);
    const choices = new Map(assistants.filter(eligibleAssistant).map(a => [a.id, assistantPermissions.read(user.id, a.id)]));
    const savedAssistant = receipt && [...choices].find(([id, choice]) => digest(id + choice.version) === receipt)?.[0];
    return connectPage(config, user, { models: ownModels, keys, assistants, newKey, linkedLabels, choices,
      ...(savedAssistant && { savedAssistant }) }, flash);
  }

  function serveSocket(socket: WebSocket, stream: IncomingMessage["socket"], person: UserRow, modelFromUrl: string | null, auth: ConnectionAuth): void {
    const tracked: TrackedSocket = { ws: socket, userId: person.id, auth };
    liveSockets.add(tracked);
    let helloTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      helloTimer = null;
      socket.close(4408, "Timed out waiting for hello.");
    }, PRE_AUTH_WS_TIMEOUT_MS);
    helloTimer.unref?.();
    const clearHelloTimer = () => {
      if (helloTimer) {
        clearTimeout(helloTimer);
        helloTimer = null;
      }
    };
    const viaAgentKey = auth.kind === "agentKey";
    const attachment = messagesNamed(attachConnection(
      person,
      person.id,
      modelFromUrl,
      {
        send: presenceSender(socket, stream),
        close: (code, reason) => socket.close(code, reason),
        waitingBytes: () => socket.bufferedAmount,
        yieldAfterWalkJoin: true,
      },
      viaAgentKey ? true : undefined,
      auth,
      clearHelloTimer,
    ));
    const left = Promise.withResolvers<void>();
    track(left.promise);
    let sessionFailed = false;
    let queue: Promise<void> = Promise.resolve();
    socket.on("message", (data) => {
      const raw = data.toString();
      queue = queue.then(async () => {
        if (!options.withVerifiedSession) return attachment.receive(raw);
        let verified: VerifiedWebSession | null = null;
        if (auth.kind === "session") {
          // A failed lookup must end the subscription as well as reject this message.
          if (sessionFailed) return;
          let session;
          try { session = await db.session(auth.tokenHash); }
          catch (err) {
            sessionFailed = true;
            socket.close(1011, "Could not verify this session.");
            console.error("[mutinybim-web] socket session lookup failed", { code: errorCode(err) });
            return;
          }
          if (!session || session.id !== auth.sessionId || session.user.id !== person.id) {
            sessionFailed = true;
            socket.close(4401, "This session was signed out.");
            return;
          }
          verified = { id: session.id, userId: session.user.id };
        }
        return options.withVerifiedSession(verified, () => attachment.receive(raw));
      }).catch((err: unknown) => console.error("[mutinybim-web] model message failed", { err }));
    });
    socket.on("close", () => {
      clearHelloTimer();
      liveSockets.delete(tracked);
      queue = queue.then(() => attachment.leave()).catch((err: unknown) => console.error("[mutinybim-web] leaving a model failed", { err })).finally(left.resolve);
    });
    socket.on("error", (err) => console.error("[mutinybim-web] model socket error", { err }));
  }

  /** One guest's line: no account, no model to name, and only the hub their link is on (guest-links.ts). */
  function serveGuest(socket: WebSocket, stream: IncomingMessage["socket"], admission: Admission): void {
    const send = presenceSender(socket, stream);
    const conn: HubConnection = {
      id: randomUUID(),
      send(data: string) {
        if (socket.bufferedAmount > GUEST_BEHIND_BYTES) return socket.terminate();
        send(data);
      },
      waitingBytes: () => socket.bufferedAmount,
    };
    const left = Promise.withResolvers<void>();
    track(left.promise);
    const arrived = admission.arrive(conn, (why) => socket.close(GUEST_CLOSED, guestClosing(why)));
    const line = messagesNamed({ receive: (raw: string) => admission.receive(conn, raw) });
    let queue: Promise<void> = arrived.then(() => {});
    const failed = (err: unknown) => console.error("[mutinybim-web] a guest's message failed", { code: errorCode(err) });
    const unread = { messages: 0, chars: 0 };
    socket.on("message", (data) => {
      const raw = data.toString();
      unread.messages += 1;
      unread.chars += raw.length;
      if (unread.messages > GUEST_WAITING.messages || unread.chars > GUEST_WAITING.chars) return socket.terminate();
      queue = queue.then(() => line.receive(raw)).catch(failed).finally(() => {
        unread.messages -= 1;
        unread.chars -= raw.length;
      });
    });
    socket.on("close", () => {
      queue = queue.then(async () => (await arrived)()).catch(failed).finally(left.resolve);
    });
    socket.on("error", (err) => console.error("[mutinybim-web] a guest's line failed", { code: errorCode(err) }));
  }

  async function shutdown(): Promise<void> {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    proposals?.close();
    guestLinks.close();
    for (const client of [...wss.clients, ...guestSockets.clients]) client.terminate();
    // A tool call cut off here would reach its assistant as an empty answer.
    await assistantTools.answerWaiting();
    // Disconnect streams before draining their handlers.
    server.closeAllConnections();
    try {
      // A handler may be waiting on a failed write. End retries before draining.
      try { await storage.beginShutdown?.(); }
      finally { await assistantTools.close(); }
    } finally {
      await closed;
      while (inFlight.size || afterReply.size) await Promise.allSettled([...inFlight, ...afterReply]);
      bookings.close();
      assistantPermissions.close();
      showcases.close();
      disposeScripts?.();
      await closeStorage(db, storage);
    }
  }

  return {
    server,
    db,
    models,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
          editor?.warm();
          // Tries the script box once at start, so the log says whether scripts run here.
          void hostedScripts.availability();
          // Sets stored before the files table existed get their rows once, off the request path.
          afterReplying(async () => {
            const result = await fileStore.backfill();
            if (result !== "done_before" && result.found > 0) console.log("[mutinybim-web] stored sets listed for their models' Files pages", result);
          });
          resolve();
        });
      }),
    async settled() {
      while (afterReply.size > 0) await Promise.all(afterReply);
    },
    close() {
      closing ??= shutdown();
      return closing;
    },
  };
}

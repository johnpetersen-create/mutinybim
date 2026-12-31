import { z } from "zod";
import {
  addedInterest,
  branchAcceptsEdits,
  branchClosedMessage,
  changesetInInterest,
  elementCount,
  elementKindTable,
  elementValues,
  inProcessModel,
  beamDepthScale,
  isListFilter,
  isServerOnlyCommand,
  KINDS_ADDON_OWNED_FEATURE,
  lowerForOlderPeer,
  lowerPipeJointForOlderPeer,
  lowerFlythroughRevealForOlderPeer,
  lowerFlythroughThemeForOlderPeer,
  lowerWalkBehindForOlderPeer,
  lowerWalkWearForOlderPeer,
  partTypeProtocolFeatures,
  projectModelForAudience,
  knownHostingMode,
  readPartCategory,
  mergedPartTypeDefinitionSchema,
  type MergeConflict,
  HISTORY_UNDO_IMPORT_FEATURE,
  PIPES_ADDON_PRODUCTS_FEATURE,
  serverOnlyCommandRefusal,
  sliceChangeset,
  sliceModel,
  type Actor,
  type BimElement,
  type BranchRef,
  type BranchBase,
  type Changeset,
  type Command,
  type ElementKindTable,
  type Interest,
  type ModelState,
  type PartTypeDefinition,
  type PlayLeftOut,
  type Revision,
  timedWork,
  withCommissioningResults,
  withInstallRecord,
  withoutInternalNotesOnWire,
  writeModelSettings,
} from "@permitzip/bim-kernel";
import { activePackSet, modelPackSet, modelStatePackSet, withPackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import { agentOnBehalfOf } from "./agent-principal";
import { Budget } from "./budget";
import { GuestRoom } from "./guests/room";
import type { GuestLink, GuestOut } from "./guests/protocol";
import { ASKS_FEATURE, AskBook, MEETINGS_FEATURE, MeetingRoom, type MeetingActor } from "./meetings";
import { CAMERA_POSE_FLUSH_MS, messageErrorReply, readClientMessage, type ClientMessage, type Presence, type ServerMessage, type SessionReport, type WelcomeMessage } from "./protocol";
import { isCameraPresenceExpired } from "./camera-presence";
import { peerHas, peerProtocol, PROTOCOL_FEATURES, serverProtocol, type Protocol } from "./protocol-version";
import { thisServerReads } from "./upgrade-policy";
import { CellHoldBoard } from "./schedules/cell-holds";
import type { ScheduleEvaluator } from "./schedules/evaluator";
import { actorColor, type ActorRef, type ScheduleServerMessage } from "./schedules/protocol";
import { ScheduleSubscriptions, type ScheduleMetrics } from "./schedules/subscriptions";
import type { Sequencer } from "./sequencer";
import { StaleLeaseError, type CommitOutcome } from "./store";
import { BRANCHES_COORDINATION_FEATURE, BRANCHES_DISCARD_CHANGES_FEATURE, BRANCHES_REOPEN_FEATURE, BRANCHES_MERGE_INTO_FEATURE, BRANCHES_MERGE_REVERSAL_FEATURE, MERGE_SELECTION_FEATURE, BRANCHES_SESSIONS_FEATURE, BRANCHES_STATE_BROADCAST_FEATURE, BRANCHES_UNAVAILABLE, HISTORY_REVISION_READS_FEATURE, HISTORY_UNDO_READS_FEATURE, isBranchClientMessage } from "./branches/protocol";
import { BranchRefusal } from "./branches/registry";
import { answerUndoHistory } from "./branches/undo-history";
import type { PrincipalLineage } from "./authorization";
import { isLineageClientMessage, LINEAGE_OLDER_SERVER_WORDS, LINEAGES_ROLES_FEATURE } from "./lineages/protocol";
import type { LineageService } from "./lineages/service";
import { readOnlyWords } from "./lineages/rights";
import { HISTORY_COVERAGE_READ_FEATURE } from "./branches/coverage";
import { HISTORY_EDIT_PENDING, stateAtReadsThisCopy, type BranchService } from "./branches/service";
import { commandPartDefinitions } from "./part-command-definitions";
import { WalkDrivers } from "./walk-drivers";
import { WALK_ROUND_QUIET_MS, WALKER_GONE_MS, WalkLeases } from "./walk-leases";
import { MERGE_FEATURE, type MergeClientMessage, type MergeServerMessage } from "./merge/messages";
import { QUANTITY_DELTA_FEATURE, type QuantityDeltaRequest, type QuantityDeltaServerMessage } from "./delta/messages";

export interface HubConnection {
  /** Apply the host's visibility policy to a whole message before sending it in pieces. */
  readonly filterBeforeSplit?: (data: string) => string;
  /**
   * `filterBeforeSplit` goes by field names alone, at any depth, so it answers the same for a model given to it in pieces.
   * One hidden field then costs reading again the few records beside it, not the whole model.
   */
  readonly filtersByField?: true;
  readonly id: string;
  send(data: string): void;
  /**
   * For a client in this process: takes a whole model as records instead of text. The hub applies the private-note
   * rule for `privateNotes()` first, as `filterBeforeSplit` and `send` do for text, and the records can't be changed.
   */
  readonly inProcess?: {
    /** May this connection read private notes? */
    privateNotes(): boolean;
    receive(welcome: WelcomeMessage): void;
  };
  /** Optional file-backed host acknowledgement of this connection's precise committed revision. */
  readonly confirmSavedSnapshot?: (revision: number) => Promise<boolean>;
  /** Bytes written and not yet taken by the network, where the host's socket can say. */
  readonly waitingBytes?: () => number;
  /** Give other sockets a turn on walk entry. Only for hosts that queue leave after all accepted messages. */
  readonly yieldAfterWalkJoin?: boolean;
}

export interface HubMetrics {
  commits: number;
  rejections: number;
  broadcasts: number;
  /** Revision-only notices sent instead of a changeset to people whose areas it did not touch. */
  advances: number;
  droppedBroadcasts: number;
  /** Commands answered "not saved yet" (storage unreachable or lease lost). */
  unsaved: number;
  bytesOut: number;
  commitMs: number[];
  /** The last joins' cost per step, so a slow "open a zone" can be attributed (most recent last, capped). */
  joins: JoinTiming[];
  /** Open schedules (present when the hub evaluates schedules). */
  schedules?: ScheduleMetrics;
}

export interface JoinTiming {
  readonly authorizeMs: number;
  readonly headMs: number;
  readonly sliceMs: number;
  readonly serializeMs: number;
  readonly bytes: number;
  readonly elements: number;
}

/** A welcome longer than this goes out in parts of this size to a client that reads them. */
export const WELCOME_PART_CHARS = 256 * 1024;
/** Past this much unsent data, a connection is skipped for meeting notes the browser can send again. */
const MEETING_BEHIND_BYTES = 1024 * 1024;
/** What one person may say of a round, in characters: a whole one in several updates, and room for more around it. Each message costs something, however short. */
const ROUND_TALK_AT_ONCE = 128 * 1024;
const ROUND_TALK_PER_SECOND = 32 * 1024;
const ROUND_TALK_EACH = 200;
const JOIN_HISTORY = 50;
/** A welcome this hub just wrote, read back for a client in this process. */
const ownWelcome = z.custom<WelcomeMessage>((value) => typeof value === "object" && value !== null && "type" in value && value.type === "welcome");
const MAX_WELCOME_READS = 4;
/** A large whole copy that took this long to write is followed by a pause: requests waiting meanwhile are answered before the next one. */
const LONG_COPY_MS = 40;
const LARGE_COPY_RECORDS = 2000;
/** A new request needs several turns of the loop: to connect, to be read, to be answered. One long pause gives it one turn when the reader of the copy runs in it too. */
const PAUSE_TURNS = 5;
const PAUSE_TURN_MS = 5;
/** Set during that pause. One for the process: all its models share one thread. */
let pausing: Promise<void> | null = null;
async function pauseTurns(slow: boolean): Promise<void> {
  if (slow) {
    for (let turn = 0; turn < PAUSE_TURNS; turn++) await new Promise<void>((resolve) => setTimeout(resolve, PAUSE_TURN_MS));
  } else {
    // A cached copy can be quick by itself. Yield once between large welcomes
    // so a burst of cache hits cannot monopolize the event loop.
    await new Promise<void>((resolve) => {
      if (typeof setImmediate === "function") setImmediate(resolve);
      else setTimeout(resolve, 0);
    });
  }
  pausing = null;
}
function pauseAfterCopy(records: number, tookMs: number): void {
  if (records < LARGE_COPY_RECORDS) return;
  pausing = pauseTurns(tookMs >= LONG_COPY_MS);
}

/** Records written, and filtered, as one piece of a welcome. */
const RECORDS_PER_PIECE = 250;
const ELEMENTS_HERE = `elements-${globalThis.crypto.randomUUID()}`;

/** The message without its records, then the records in order, each piece JSON of its own. `joinPieces` makes the message of them. */
export function writeInPieces(message: { readonly type?: string; readonly model: { readonly elements: ModelState["elements"]; readonly settings?: unknown } }): string[] {
  const { elements } = message.model;
  const ids = Object.keys(elements);
  const pieces = [JSON.stringify({ ...message, model: { ...message.model, elements: ELEMENTS_HERE } })];
  for (let at = 0; at < ids.length; at += RECORDS_PER_PIECE) {
    pieces.push(JSON.stringify(Object.fromEntries(ids.slice(at, at + RECORDS_PER_PIECE).map((id) => [id, elements[id]]))));
  }
  return pieces;
}

/** A welcome as the host lets it out. The same string comes back when nothing had to be hidden. */
function filterWelcome(written: ModelText, ending: string, serialized: string, filter: (data: string) => string, byField = false): string {
  if (!byField) return filter(serialized);
  const pieces = written.pieces.map(filter), end = filter(ending);
  if (end === ending && pieces.every((piece, i) => piece === written.pieces[i])) return serialized;
  return `${joinPieces(pieces).slice(0, -1)},${end.slice(1)}`;
}

/** The text `JSON.stringify` gives for the whole message. */
export function joinPieces([message = "", ...records]: readonly string[]): string {
  const at = message.indexOf(`"${ELEMENTS_HERE}"`);
  if (at < 0) return message;
  const inside = records.filter((piece) => piece !== "{}").map((piece) => piece.slice(1, -1)).join(",");
  return `${message.slice(0, at)}{${inside}}${message.slice(at + ELEMENTS_HERE.length + 2)}`;
}
/** The text of a large model is kept this long after its last use: people who lost their line together come back together. */
const MODEL_TEXT_KEPT_MS = 5_000;
/** One saved revision, written out for everybody who may read the same of it. */
interface ModelText {
  readonly head: ModelState;
  /** The start of a welcome, up to the end of its model: in pieces, and whole. */
  readonly pieces: readonly string[];
  readonly text: string;
  /** Its parts as they go out, each a JSON string. */
  readonly parts: string[];
}
/** After a fresh copy runs out of reads (or a read fails), it is tried again after this delay, doubling up to the cap. */
const RECOVERY_RETRY_MS = 100;
const RECOVERY_RETRY_MAX_MS = 5_000;

/** Who a connection is, once its login has been checked for this model's project. */
export interface ConnectionPrincipal {
  readonly actorId: string;
  /**
   * Authoritative actor kind bound at authentication ("human" or "agent").
   * When omitted on a non-wildcard principal, `effectiveActorKind` derives it
   * from `actorId` (`agent:...` is always `"agent"`, anything else `"human"`).
   */
  readonly actorKind?: Actor["kind"];
  /**
   * Server-bound authoritative actor stamped onto hello, commands, presence,
   * merges, and lineage acts (used for agent-key connections where the host
   * binds the connection to `agent:<userId>:<runId>` regardless of local CLI defaults).
   */
  readonly canonicalActor?: Actor;
  /** The person's name from the host's own account record. Shown in meetings, where a claimed name could pass for somebody else. */
  readonly displayName?: string;
  readonly canWrite: boolean;
  /**
   * Let in by the owner's link, without an account: `actorId` is an id the host made up for them and
   * `displayName` what they typed. They get the walk, the meeting and the building to walk in, and
   * nothing else on this hub (guests/protocol.ts).
   */
  readonly guest?: true;
  /**
   * Holds the model manager role: may change records only a manager may (a
   * catalog row marked `managedOnly`, such as the firm's and the project's
   * check rule settings). False: any edit touching one is refused, an agent's
   * included. Absent: the host does not tell managers apart (a local server).
   */
  readonly canManage?: boolean;
  /** Only a host that verified this person's account may establish private-note origin. */
  readonly verifiedNoteAccountId?: string;
  /** Authenticated storage principal, including for an agent acting on this person's behalf. */
  readonly fileAccountId?: string;
  /** Set by a host that withholds private record notes from this connection. */
  readonly privateNotesHidden?: true;
  /** Tell the editor its effective permissions for this copy. Defaults to on for role-aware hosts. */
  readonly reportWriteAccess?: boolean;
  /** Round 11 (W11): what the person holds on the copy this hub serves and every copy above it. Absent: a host that decides per model only. */
  readonly lineage?: PrincipalLineage;
}

/** Send the same copy permissions on first open and on a manager-only role change. */
function visibleAccess(principal: ConnectionPrincipal | undefined, peer: Protocol | undefined) {
  if (!principal || !peerHas(peer, PROTOCOL_FEATURES.modelWriteAccess)) return undefined;
  const report = principal.reportWriteAccess ?? principal.canManage !== undefined;
  if (!report) return undefined;
  return { canWrite: principal.canWrite, ...(principal.canManage !== undefined ? { canManage: principal.canManage } : {}) };
}

/**
 * Authoritative actor kind for a connection principal, or null for an
 * unauthenticated local wildcard (`actorId === "*"`).
 */
export function effectiveActorKind(principal: ConnectionPrincipal): Actor["kind"] | null {
  if (principal.canonicalActor) return principal.canonicalActor.kind;
  if (principal.actorKind) return principal.actorKind;
  if (principal.actorId === "*") return null;
  return agentOnBehalfOf(principal.actorId) !== null ? "agent" : "human";
}

export type AuthorizeHello = (hello: Extract<ClientMessage, { type: "hello" }>) => Promise<
  { readonly ok: true; readonly principal: ConnectionPrincipal } | { readonly ok: false; readonly reason: string }
>;

export interface HubOptions {
  /** Only a durable authority that orders edits with membership changes supplies this reader. */
  readonly readSaveReceipt?: (connectionId: string, key: string, digest: string) => Promise<CommitOutcome | null>;
  /** False turns voice off in meetings on this model. The server then hands out no voice key, and pages send no sound without one. */
  readonly meetingVoice?: boolean;
  /** When set, every connection must pass this check before it can read or write. */
  readonly authorize?: AuthorizeHello;
  /** Another process took the model's lease: this hub must stop serving it. */
  readonly onLeaseLost?: (err: StaleLeaseError) => void;
  /** A session sent its measurements (regional sessions). */
  readonly onReport?: (input: { readonly connectionId: string; readonly actorId: string; readonly report: SessionReport }) => void;
  /**
   * Evaluates schedules over the whole model this hub serves (Stream E's row
   * engine). Absent: `schedule_open` is answered "not available here".
   */
  readonly schedules?: ScheduleEvaluator;
  /** What this server advertises in `welcome` (default: this release's `serverProtocol()`). */
  readonly protocol?: Protocol;
  /**
   * Branches, saved versions and history reads for this model (round 8b).
   * Absent: those requests are answered "not available here" and the
   * features are not advertised.
   */
  readonly branches?: BranchService;
  /**
   * Merge preview and apply on this model's branch session (round 8b). The
   * host recomputes everything from the model it holds and reads approvals as
   * the person on this connection. Absent: answered "not available here" and
   * `branches:merge` is not advertised.
   */
  readonly merge?: (msg: MergeClientMessage, from: { readonly connectionId: string; readonly principal: ConnectionPrincipal; readonly actor: Actor | null }) => Promise<MergeServerMessage>;
  /** Quantity change between revisions (or Main and this branch). Absent: not advertised, answered "not available". */
  readonly quantityDelta?: (msg: QuantityDeltaRequest) => Promise<QuantityDeltaServerMessage>;
  /** Round 11 (W11): copies with a purpose on this model. Absent: lineage requests are answered in the "older server" words and not advertised. */
  readonly lineages?: LineageService;
}

export const MERGE_UNAVAILABLE = "Merging isn't available on this model server yet.";
export const QUANTITY_DELTA_UNAVAILABLE = "Quantity comparisons aren't available on this model server yet.";

export const SCHEDULES_UNAVAILABLE = "Live schedules aren't available on this model server yet.";

export const NOT_SAVED_STORAGE = "Not saved yet: the server can't reach the database. Your change is kept and will be sent again automatically.";
export const NOT_SAVED_OWNER = "Not saved yet: this server no longer owns the model. Your change is kept and will be sent again when you reconnect.";
export const STORAGE_UNAVAILABLE = "The server can't reach the database right now. You are seeing the last saved state; edits wait until it is back.";

/**
 * Transport-agnostic server side of the protocol. The dev server and the
 * Postgres authority wire it to WebSockets; tests drive it directly.
 */
export class SyncHub {
  private readonly connections = new Map<string, HubConnection>();
  private readonly principals = new Map<string, ConnectionPrincipal>();
  private readonly walkers = new Set<string>();
  /** How often each walking person may still point at a spot. */
  private readonly pointing = new Map<string, Budget>();
  private readonly drivers = new WalkDrivers();
  /** Who runs which round of a game. */
  private readonly rounds = new WalkLeases(WALK_ROUND_QUIET_MS);
  /** When each walking member whose page can run a round was last heard, and the rounds members ran since one was here. */
  private readonly membersWalk = new Map<string, number>();
  private readonly memberRounds = new Set<string>();
  /** How much each walking person may still say about a round, in characters. */
  private readonly roundTalk = new Map<string, Budget>();
  private readonly presence = new Map<string, Presence>();
  /** Latest-wins 3D camera poses awaiting the next 10 Hz flush tick, keyed by connection id. */
  private readonly pendingCamera = new Map<string, Presence>();
  /** Epoch ms when each connection's current 3D camera pose arrived (for 30 s ghost expiry). */
  private readonly cameraUpdatedAt = new Map<string, number>();
  private cameraFlushTimer: ReturnType<typeof setTimeout> | null = null;
  /** Loaded areas per connection; absent means the whole model. */
  private readonly interests = new Map<string, Interest>();
  private dropNext = 0;
  /** Which connection sent each command still being decided or written. */
  private readonly origin = new Map<string, string>();
  /**
   * Changes held back per connection, in revision order. A person's own edit
   * reaches their connections only once it is durable (they treat it as
   * "saved"); anything after it waits behind it so every connection still
   * receives revisions in order.
   */
  private readonly held = new Map<string, Changeset[]>();
  /** Visibility also applies to connections that joined after the edit was decided, and to history reads. */
  private readonly pendingByActor = new Map<string, Set<number>>();
  private readonly pendingBySender = new Map<string, Set<number>>();
  private readonly pendingSenders = new Map<number, string>();
  private observedHead = -1;
  private headEpoch: string | undefined;
  /** Connections owed a fresh copy (a change they'd be sent can't be read there) that waits for their held changes to drain, so it never shows one before it is durable. */
  private readonly recovering = new Set<string>();
  private readonly recoveryReads = new Set<string>();
  /** A timed retry for a fresh copy that ran out of reads: a quiet model sends no durability callback to try again. */
  private readonly recoveryRetries = new Map<string, { timer: ReturnType<typeof setTimeout> | undefined; attempt: number }>();
  private durable = -1;
  /** The last large model written, with private notes left out (true) or not, for the next connection that is sent the same. */
  private readonly modelTexts = new Map<boolean, ModelText>();
  private modelTextTimer: ReturnType<typeof setTimeout> | undefined;
  /** Connections waiting for a welcome. It will hold every change up to then, so none is sent ahead of it. */
  private readonly awaitingWelcome = new Set<string>();
  readonly metrics: HubMetrics = { commits: 0, rejections: 0, broadcasts: 0, advances: 0, droppedBroadcasts: 0, unsaved: 0, bytesOut: 0, commitMs: [], joins: [] };
  /** Open schedules, evaluated over the whole model (null: this hub has no evaluator). */
  private readonly schedules: ScheduleSubscriptions | null;
  private readonly holds = new CellHoldBoard();
  private readonly meeting = new MeetingRoom({
    send: (id, message) => {
      const conn = this.connections.get(id);
      if (conn && this.principals.has(id)) this.sendTo(conn, message);
      else this.guests.pass(id, message);
    },
    announce: (message) => {
      this.broadcast(message, undefined, new Set(this.meetingReaders()));
      for (const id of this.guests.ids()) this.guests.pass(id, message);
    },
    behind: (id) => ((this.connections.get(id) ?? this.guests.connection(id))?.waitingBytes?.() ?? 0) > MEETING_BEHIND_BYTES,
    removed: (id) => {
      if (this.guests.has(id)) this.link?.removed(id);
    },
    now: () => Date.now(),
    voice: () => this.options.meetingVoice !== false,
    moved: () => this.asks.show(),
  });
  private readonly asks: AskBook = new AskBook({
    people: () => this.meeting.members(),
    send: (id, event) => {
      const conn = this.connections.get(id);
      if (conn) this.sendTo(conn, { type: "meeting", event });
    },
    asSeenBy: (id, changeset) => {
      const out = this.outgoing(id, changeset);
      return out && this.unreadableOutgoing(id, changeset, out) === null ? out : null;
    },
    plan: (id, command, actor) => this.planAsk(id, command, actor),
    now: () => Date.now(),
  });
  private readonly guests: GuestRoom;
  private link: GuestLink | null = null;
  /** Every connection that ever came in as a guest. Put out, it is still one: it never becomes a member's. */
  private readonly guestLines = new WeakSet<HubConnection>();
  /** Who each connection said it is in its hello (names on cell holds). */
  private readonly actors = new Map<string, Actor>();
  /** Schedule messages waiting behind a connection's held changesets (one revision on screen). */
  private readonly scheduleHeld = new Map<string, Array<{ readonly revision: number; readonly message: ScheduleServerMessage }>>();
  /** What each connection said it reads in its hello (version 1, no features, when it said nothing). */
  private readonly peers = new Map<string, Protocol>();
  /** Connections whose write access was suspended solely because this branch stopped accepting edits. */
  private readonly branchSuspendedWriteIds = new Set<string>();
  /** The model this hub serves, once its head has been read (its add-on set lowers records for older peers). */
  private modelId: string | null = null;
  /** Resolved from a trusted head. Undefined means the model's setup changed and must be reread. */
  private wirePacks: PackSet | null | undefined;
  private wirePackGeneration = 0;
  readonly protocol: Protocol;

  constructor(
    private readonly sequencer: Sequencer,
    private readonly options: HubOptions = {},
  ) {
    const base = options.protocol ?? serverProtocol();
    // Each feature is advertised only by a hub that serves it.
    const served = [
      ...(options.readSaveReceipt ? [PROTOCOL_FEATURES.saveReceipts] : []),
      HISTORY_UNDO_READS_FEATURE,
      HISTORY_UNDO_IMPORT_FEATURE,
      MEETINGS_FEATURE,
      ASKS_FEATURE,
      ...(options.branches ? [BRANCHES_SESSIONS_FEATURE, HISTORY_REVISION_READS_FEATURE, BRANCHES_STATE_BROADCAST_FEATURE, BRANCHES_DISCARD_CHANGES_FEATURE] : []),
      ...(options.branches?.servesCoverage() ? [HISTORY_COVERAGE_READ_FEATURE] : []),
      ...(options.branches?.servesReopen() ? [BRANCHES_REOPEN_FEATURE] : []),
      ...(options.branches?.servesMergeInto() ? [BRANCHES_MERGE_INTO_FEATURE, MERGE_SELECTION_FEATURE] : []),
      ...(options.branches?.servesCoordination() ? [BRANCHES_COORDINATION_FEATURE] : []),
      ...(options.branches?.servesMergeReversal() ? [BRANCHES_MERGE_REVERSAL_FEATURE] : []),
      ...(options.merge ? [MERGE_FEATURE] : []),
      ...(options.quantityDelta ? [QUANTITY_DELTA_FEATURE] : []),
      ...(options.lineages ? options.lineages.features() : []),
    ];
    this.protocol = served.length > 0 ? { ...base, features: [...new Set([...base.features, ...served])] } : base;
    this.guests = new GuestRoom({
      protocol: this.protocol,
      head: () => sequencer.head(),
      walk: (id, presence) => this.walk(id, presence),
      meet: (id, act) => {
        const actor = this.meetsAs(id);
        if (actor) this.meeting.handle(id, actor, act);
      },
      meetingStatus: () => this.meeting.status(),
      endsInMs: () => this.link?.endsInMs() ?? 0,
      bytesOut: (length) => { this.metrics.bytesOut += length; },
    });
    // A record upgrade that writes a gated shape runs only while this server and every connected peer read it.
    sequencer.setUpgradePolicy((feature) => this.everyoneReads(feature));
    // A branch closed or merged (here or, through the host, on another machine): every page that reads it hears once, in place.
    options.branches?.onStateChange((branch) => {
      this.announceBranchState(branch);
      if (!branchAcceptsEdits(branch.state)) {
        this.link?.closed();
        // Drop write rights in place for every live connection on this ended branch
        // so no observer retains stale write capability while keeping their socket open.
        for (const [id, principal] of this.principals) {
          if (principal.canWrite) {
            this.setPrincipal(id, { ...principal, canWrite: false });
            this.branchSuspendedWriteIds.add(id);
          }
        }
      } else {
        // Restore write rights for connections whose access was only suspended by closing the branch.
        for (const id of [...this.branchSuspendedWriteIds]) {
          this.branchSuspendedWriteIds.delete(id);
          const principal = this.principals.get(id);
          if (principal && !principal.canWrite) {
            this.setPrincipal(id, { ...principal, canWrite: true });
          }
        }
      }
    });
    this.schedules = options.schedules
      ? new ScheduleSubscriptions(options.schedules, (subscriber, revision, message) => this.deliverSchedule(subscriber, revision, message), {
          loadHead: () => sequencer.head(),
        })
      : null;
    if (this.schedules) this.metrics.schedules = this.schedules.metrics;
    sequencer.onCommit((changeset) => {
      const { revision, actor, idempotencyKey } = changeset;
      this.observedHead = Math.max(this.observedHead, revision);
      // Only settings or organization records can change a model's active packs.
      if (changeset.settings !== undefined || changeset.elements.some((el) => el.kind === "organization")
          || changeset.removedIds?.some((id) => changeset.before?.[id]?.kind === "organization")) {
        this.wirePacks = undefined;
        this.wirePackGeneration += 1;
      }
      if (revision > sequencer.durableRevision(revision)) {
        this.addPending(this.pendingByActor, actor.id, revision);
        const sender = this.origin.get(idempotencyKey);
        if (sender !== undefined) {
          this.pendingSenders.set(revision, sender);
          this.addPending(this.pendingBySender, sender, revision);
        }
      } else {
        // A serial commit is saved before this broadcast. Its durable callback runs afterwards.
        this.durable = Math.max(this.durable, revision);
      }
      // Schedules are evaluated here, on the server: a lost client broadcast (drill) does not skip them.
      this.schedules?.onCommit(changeset);
      this.guests.copies.edited([...changeset.elements.map((el) => el.id), ...(changeset.removedIds ?? [])]);
      if (this.dropNext > 0) {
        // Fault injection for the R6 drill: the broadcast is lost; nothing else follows.
        this.dropNext -= 1;
        this.metrics.droppedBroadcasts += 1;
        return;
      }
      this.metrics.broadcasts += 1;
      this.broadcastChangeset(changeset);
      this.asks.saved(changeset);
    });
    sequencer.onDurable((revision, committed) => {
      this.durable = Math.max(this.durable, revision);
      for (const cs of committed) {
        this.removePending(this.pendingByActor, cs.actor.id, cs.revision);
        const sender = this.pendingSenders.get(cs.revision);
        if (sender !== undefined) this.removePending(this.pendingBySender, sender, cs.revision);
        this.pendingSenders.delete(cs.revision);
      }
      this.releaseHeld();
    });
  }

  /** Drop the next N commit broadcasts (drill only). */
  dropNextBroadcasts(n = 1): void {
    this.dropNext += n;
  }

  /**
   * Add a connection. A host that authorized the login before choosing this hub
   * passes the principal here, and the hello is not authorized a second time.
   */
  join(conn: HubConnection, principal?: ConnectionPrincipal): void {
    if (principal?.guest) {
      this.guestLines.add(conn);
      return this.guests.join(conn, principal);
    }
    this.connections.set(conn.id, conn);
    if (principal) {
      this.principals.set(conn.id, principal);
      if (principal.canonicalActor) this.actors.set(conn.id, principal.canonicalActor);
    } else if (!this.options.authorize) {
      this.principals.set(conn.id, { actorId: "*", canWrite: true });
    }
  }

  /**
   * The owner opened a link on this model: make the building guests get.
   * Kept, and following the edits, until `closeToGuests`, which ends this with an error if it wasn't made yet.
   * Answers the view they start in: the one asked for, or else the one the model has for them.
   */
  openToGuests(link: GuestLink): Promise<string | null> {
    this.link = link;
    return this.guests.copies.open(link.startViewId);
  }

  /** What stays out of the building guests get, as it is now. An error once no link is open. */
  leftOutForGuests(): Promise<PlayLeftOut> {
    return this.guests.copies.leftOut();
  }

  /** Whether the building guests have now is drawn from this mesh file, so their page may ask for it. */
  namedForGuests(digest: string): Promise<boolean> {
    return this.guests.copies.names(digest);
  }

  /** Whether a walk of the building guests have now dresses somebody as this, so their page may ask the host for it. */
  wornForGuests(typeId: string): Promise<boolean> {
    return this.guests.copies.wears(typeId);
  }

  /** The link is over: everyone it let in is out of the walk and the meeting, and their copy goes. */
  closeToGuests(why: GuestOut): void {
    this.link = null;
    for (const id of [...this.guests.ids()]) this.putOut(id, why);
    this.guests.copies.close();
  }

  /** One guest is out of the walk and the meeting. The host closes their connection. */
  putOut(connectionId: string, why: GuestOut): void {
    if (!this.guests.has(connectionId)) return;
    this.meeting.gone(connectionId, "removed");
    this.stopWalking(connectionId);
    this.pointing.delete(connectionId);
    this.guests.putOut(connectionId, why);
  }

  /** The link lasts longer than its guests were told. */
  guestsKept(): void {
    this.guests.kept();
  }

  /** Whether someone who works on this model has it open, so guests aren't left to themselves. */
  membersHere(): boolean {
    return this.connections.size > 0;
  }

  /** Whether this connection has a place in the meeting now. */
  inMeeting(connectionId: string): boolean {
    return this.meeting.has(connectionId);
  }

  principalOf(connectionId: string): ConnectionPrincipal | null {
    return this.principals.get(connectionId) ?? null;
  }

  /** What a connection said it reads (version 1, no features, before its hello or when it said nothing). */
  peerProtocolOf(connectionId: string): Protocol {
    return peerProtocol(this.peers.get(connectionId));
  }

  private wantsSavedSnapshot(conn: HubConnection): boolean {
    return conn.confirmSavedSnapshot !== undefined && peerHas(this.peers.get(conn.id), PROTOCOL_FEATURES.savedSnapshotReceipts);
  }

  /** This server and every signed-in connection advertise `feature` (none connected: only this server). */
  everyoneReads(feature: string): boolean {
    if (!peerHas(this.protocol, feature)) return false;
    for (const id of this.principals.keys()) {
      if (!peerHas(this.peers.get(id), feature)) return false;
    }
    return true;
  }

  /** The person's access changed mid-session (for example edit removed, view kept). */
  setPrincipal(connectionId: string, principal: ConnectionPrincipal): void {
    this.branchSuspendedWriteIds.delete(connectionId);
    const conn = this.connections.get(connectionId);
    if (!conn) return;
    const before = this.principals.get(connectionId);
    this.principals.set(connectionId, principal);
    const access = visibleAccess(principal, this.peers.get(connectionId));
    if (access && (before?.canWrite !== principal.canWrite || before?.canManage !== principal.canManage)) {
      this.sendTo(conn, { type: "model_access", ...access });
    }
  }

  /** Access removed: say so plainly and stop serving this connection. The host closes the socket. */
  revoke(connectionId: string, reason: string): void {
    const conn = this.connections.get(connectionId);
    if (!conn) return;
    this.schedules?.closeAll(connectionId, "denied", reason);
    this.releaseHolds(connectionId);
    this.meeting.gone(connectionId, "access");
    this.principals.delete(connectionId);
    this.branchSuspendedWriteIds.delete(connectionId);
    this.clearPendingCamera(connectionId);
    this.sendTo(conn, { type: "denied", reason });
  }

  private halted: string | null = null;

  /**
   * Stop accepting commits at once (lease renewal failed): every later command is
   * answered "not saved yet" and kept by its client for the next owner.
   */
  halt(message: string): void {
    this.halted = message;
  }

  leave(conn: HubConnection): void {
    if (this.guestLines.has(conn)) {
      if (!this.guests.has(conn.id)) return;
      this.meeting.gone(conn.id);
      this.stopWalking(conn.id);
      this.pointing.delete(conn.id);
      this.guests.leave(conn.id);
      return;
    }
    this.connections.delete(conn.id);
    this.principals.delete(conn.id);
    this.branchSuspendedWriteIds.delete(conn.id);
    this.stopWalking(conn.id);
    this.pointing.delete(conn.id);
    this.presence.delete(conn.id);
    this.clearPendingCamera(conn.id);
    this.interests.delete(conn.id);
    this.peers.delete(conn.id);
    this.held.delete(conn.id);
    this.recovering.delete(conn.id);
    this.awaitingWelcome.delete(conn.id);
    this.recoveryReads.delete(conn.id);
    this.clearRecoveryRetry(conn.id);
    this.schedules?.drop(conn.id);
    this.scheduleHeld.delete(conn.id);
    this.releaseHolds(conn.id);
    this.meeting.gone(conn.id);
    this.asks.gone(conn.id);
    this.actors.delete(conn.id);
    this.broadcast({ type: "left", connectionId: conn.id });
  }

  /** Out of the walk. Guests hear only of people in it, so to them this person is gone. Members hear that of a guest. */
  private stopWalking(id: string): void {
    this.drivers.leave(id);
    this.rounds.leave(id);
    this.roundTalk.delete(id);
    if (this.membersWalk.delete(id) && this.membersWalk.size === 0) this.memberRounds.clear();
    if (!this.walkers.delete(id)) return;
    const left = { type: "left" as const, connectionId: id };
    if (this.guests.has(id)) this.broadcast(left);
    for (const to of this.guests.ids()) if (to !== id) this.guests.pass(to, left);
  }

  /** Where someone in the walk is, and what they do there. Everyone walking hears it; nobody else does, and nothing is written to the model. */
  private walk(id: string, presence: Presence): void | Promise<void> {
    const { activity, actor } = presence;
    if (activity.kind !== "idle" || !activity.walk) return this.stopWalking(id);
    const guest = this.guests.has(id);
    if (actor.kind !== "human") return;
    // A hub serves one model copy. Never replay a stale location in the
    // welcome roster or send positions to ordinary editors and scripts.
    const joining = !this.walkers.has(id);
    if (joining) {
      if (!guest) {
        const idle: Presence = { actor, activity: { kind: "idle" } };
        this.presence.set(id, idle);
        this.broadcast({ type: "presence", presence: idle, connectionId: id }, id);
      }
      this.walkers.add(id);
    }
    if (!guest && peerHas(this.peers.get(id), PROTOCOL_FEATURES.walkRound)) this.membersWalk.set(id, Date.now());
    const { states, ...walk } = activity.walk;
    const told = states && this.drivers.admit(id, states);
    const passed: Presence = told ? { actor, activity: { kind: "idle", walk: told.length > 0 ? { ...walk, states: told } : walk } } : presence;
    const message = { type: "presence" as const, presence: this.pointsWithin(id, this.roundWithin(id, passed)), connectionId: id, ...(guest ? { guest: true as const } : {}) };
    this.broadcast(message, id, this.walkers);
    for (const to of this.guests.ids()) if (to !== id && this.walkers.has(to)) this.guests.pass(to, message);
    // The first pose has gone out. Before the host drains this socket's
    // remaining messages, let other ready sockets register too. Two Node
    // check phases give I/O one poll even if this read ended the last poll.
    if (!joining) return;
    const conn = guest ? this.guests.connection(id) : this.connections.get(id);
    if (conn?.yieldAfterWalkJoin && typeof setImmediate === "function") {
      return new Promise<void>(resolve => { setImmediate(() => setImmediate(resolve)); });
    }
    return;
  }

  /** The same presence, without the spot it points at when this person points too often. Their walk goes on. */
  private pointsWithin(id: string, presence: Presence): Presence {
    const { activity } = presence;
    if (activity.kind !== "idle" || !activity.walk?.point) return presence;
    const now = Date.now();
    let left = this.pointing.get(id);
    if (!left) this.pointing.set(id, left = new Budget(3, 1, now));
    if (left.take(now)) return presence;
    const { point: _, ...walk } = activity.walk;
    return { ...presence, activity: { ...activity, walk } };
  }

  /** The same presence, without what it says of a round someone else runs, or once this person said too much. Their walk goes on. */
  private roundWithin(id: string, presence: Presence): Presence {
    const { activity } = presence;
    if (activity.kind !== "idle" || !activity.walk?.round) return presence;
    const { round, ...walk } = activity.walk;
    const now = Date.now();
    let left = this.roundTalk.get(id);
    if (!left) this.roundTalk.set(id, left = new Budget(ROUND_TALK_AT_ONCE, ROUND_TALK_PER_SECOND, now));
    if (left.take(now, round.said.length + ROUND_TALK_EACH)) {
      if (!round.runs) this.rounds.free(round.id, id, now);
      if (!round.runs || this.runRound(round.id, id, now)) return presence;
    }
    return { ...presence, activity: { ...activity, walk } };
  }

  /** Whoever runs a round says how it stands. A guest gives way to a member, and never says it of a round a member ran while one is still in the walk. */
  private runRound(round: string, id: string, now: number): boolean {
    const guest = this.guests.has(id);
    if (guest && this.memberRounds.has(round)) {
      for (const heardAt of this.membersWalk.values()) if (now - heardAt < WALKER_GONE_MS) return false;
      this.memberRounds.clear();
    }
    if (!this.rounds.hold(round, id, now, guest ? 0 : 1)) return false;
    if (!guest) this.memberRounds.add(round);
    return true;
  }

  /** Flush queued 3D camera poses now instead of waiting for the 10 Hz tick (also used by tests). */
  flushCameraPoses(): void {
    if (this.cameraFlushTimer) {
      clearTimeout(this.cameraFlushTimer);
      this.cameraFlushTimer = null;
    }
    if (this.pendingCamera.size === 0) return;
    const batch = [...this.pendingCamera.entries()];
    this.pendingCamera.clear();
    const readers = new Set<string>();
    for (const id of this.connections.keys()) {
      if (this.principals.has(id) && peerHas(this.peers.get(id), PROTOCOL_FEATURES.cameraPose)) readers.add(id);
    }
    if (readers.size === 0) return;
    for (const [id, presence] of batch) {
      if (!this.principals.has(id)) continue;
      this.broadcast({ type: "presence", presence, connectionId: id }, id, readers);
    }
  }

  private clearPendingCamera(connectionId: string): void {
    this.pendingCamera.delete(connectionId);
    this.cameraUpdatedAt.delete(connectionId);
    if (this.pendingCamera.size === 0 && this.cameraFlushTimer) {
      clearTimeout(this.cameraFlushTimer);
      this.cameraFlushTimer = null;
    }
  }

  private scheduleCameraFlush(): void {
    if (this.cameraFlushTimer) return;
    this.cameraFlushTimer = setTimeout(() => {
      this.cameraFlushTimer = null;
      this.flushCameraPoses();
    }, CAMERA_POSE_FLUSH_MS);
    if (typeof this.cameraFlushTimer === "object" && "unref" in this.cameraFlushTimer) this.cameraFlushTimer.unref();
  }

  /** Evaluate schedule commits received so far now instead of on the next tick (tests). */
  flushSchedules(): void {
    this.schedules?.flush();
  }

  /** Re-evaluate open policy-dependent schedules after a firm/project policy update. */
  refreshSchedulePolicy(): void {
    this.schedules?.refreshPolicy();
  }

  connectionCount(): number {
    return this.connections.size + this.guests.size;
  }

  /** How many people are in a meeting on this copy (0: none on). */
  meetingPeople(): number {
    return this.meeting.people();
  }

  /** Work out what a ready change would do. It is planned like a save, and nothing is saved. */
  private async planAsk(id: string, command: Command, actor: Actor): Promise<Changeset | null> {
    try {
      const decision = await this.sequencer.propose({ idempotencyKey: `ask-${id}`, baseRevision: 0 as Revision, actor, command });
      return decision.ok ? decision.changeset : null;
    } catch (err) {
      // The request itself is as it was: it is approved from the assistant's own preview.
      console.error("[bim-sync] couldn't work out a change to show in the meeting", { id, err });
      return null;
    }
  }

  /** The app's own approval was answered: a request in the meeting that waited for it goes with it. */
  approvalAnswered(approvalId: string, saved: boolean): void {
    this.asks.answered(approvalId, saved);
  }

  /** The run of a person's assistant this connection is, and whose requests it hears: null for someone the server can't name. */
  private assistantRun(connectionId: string, principal: ConnectionPrincipal): { readonly id: string; readonly hearer: string | null } | null {
    const verified = principal.actorId !== "*";
    const id = verified ? principal.actorId : this.actors.get(connectionId)?.id ?? "";
    const person = agentOnBehalfOf(id);
    return person === null ? null : { id, hearer: verified ? person : null };
  }

  /** Meetings are for people: a script or an agent on the same model hears nothing about them. */
  private meetsAs(connectionId: string): MeetingActor | null {
    const guest = this.guests.actorOf(connectionId);
    if (guest) return { actorId: guest.id, name: guest.name, verified: false, manages: false, guest: true };
    const principal = this.principals.get(connectionId);
    const said = this.actors.get(connectionId);
    if (!principal || !said || (effectiveActorKind(principal) ?? said.kind) !== "human") return null;
    const verified = principal.actorId !== "*";
    return {
      actorId: verified ? principal.actorId : said.id,
      name: principal.canonicalActor?.name ?? principal.displayName ?? (verified ? "Project member" : said.name),
      verified,
      manages: principal.canManage === true,
    };
  }

  private *meetingReaders(): Generator<string> {
    for (const id of this.connections.keys()) if (peerHas(this.peers.get(id), MEETINGS_FEATURE) && this.meetsAs(id)) yield id;
  }

  async handle(conn: HubConnection, raw: string): Promise<void> {
    if (this.guestLines.has(conn)) {
      await this.guests.handle(conn, raw).catch((err: unknown) => {
        console.error("[bim-sync] a guest's request failed", { id: conn.id, err });
        this.guests.unavailable(conn.id);
      });
      return;
    }
    try {
      await this.dispatch(conn, raw);
    } catch (err) {
      // A read (welcome, head, catch-up, area) needed durable storage and could not get it.
      if (err instanceof StaleLeaseError) {
        this.options.onLeaseLost?.(err);
        this.sendTo(conn, { type: "unavailable", message: NOT_SAVED_OWNER });
        return;
      }
      console.error("[bim-sync] request failed; told the client storage is unavailable", { id: conn.id, err });
      this.sendTo(conn, { type: "unavailable", message: STORAGE_UNAVAILABLE });
    }
  }

  private async dispatch(conn: HubConnection, raw: string): Promise<void> {
    let wirePacks: PackSet | null | undefined;
    if (this.principals.has(conn.id) && this.modelId !== null) {
      // The first welcome already read the scope. Refresh only after a setup edit.
      // Do not infer a scope from the caller's edit or apply it to unknown callers.
      while (this.wirePacks === undefined) {
        const generation = this.wirePackGeneration;
        const head = await this.sequencer.head();
        if (!this.principals.has(conn.id)) return;
        if (generation === this.wirePackGeneration) this.wirePacks = modelStatePackSet(head);
      }
      wirePacks = this.wirePacks;
    }
    const read = withPackSet(wirePacks, () => readClientMessage(raw));
    if (!read.ok) {
      this.sendTo(conn, messageErrorReply(read));
      return;
    }
    const msg = read.message;
    const authorizeStarted = performance.now();
    if (msg.type === "hello" && this.options.authorize && !this.principals.has(conn.id)) {
      const result = await this.options.authorize(msg);
      if (!result.ok) {
        console.error("[bim-sync] connection refused", { id: conn.id, reason: result.reason });
        this.sendTo(conn, { type: "denied", reason: result.reason });
        return;
      }
      this.principals.set(conn.id, result.principal);
    }
    const principal = this.principals.get(conn.id);
    if (!principal) {
      this.sendTo(conn, { type: "denied", reason: "Sign in to this project first" });
      return;
    }
    if (msg.type === "undo_history" && !this.options.branches) {
      // Main with no branch service: the history is this hub's own sequencer's (#1335).
      const read = { headRevision: async () => (await this.sequencer.head()).revision, changesBetween: async (from: number, to: number) => (await this.sequencer.changesSince(from)).filter((cs) => cs.revision <= to) };
      const reply = await answerUndoHistory(msg.requestId, msg.revision, read, null, (head) => this.visibleRevision(conn.id, head), msg.recent === true).catch((err: unknown) => {
        if (err instanceof BranchRefusal) return { type: "request_refused" as const, requestId: msg.requestId, reason: err.message };
        throw err;
      });
      const why = reply.type === "undo_history_result" ? this.unreadableHistory(conn.id, reply.changesets) : null;
      this.sendTo(conn, why ? { type: "request_refused", requestId: msg.requestId, reason: why } : this.historyFor(conn.id, reply));
      return;
    }
    if (isBranchClientMessage(msg)) {
      const branches = this.options.branches;
      const bound = this.boundActor(conn.id, principal);
      // A local demo admits everyone as "*". Attribute new branches, saved versions, and coordination records to the
      // hello actor there, without changing the principal used for access checks.
      const isCoordinationMsg = msg.type.startsWith("coordination_");
      const actorId = (msg.type === "branch_create" || msg.type === "branch_reverse_merge" || msg.type === "version_save" || isCoordinationMsg) && principal.actorId === "*"
        ? bound?.id ?? principal.actorId
        : principal.actorId;
      const actorName = principal.displayName ?? bound?.name;
      const canReadRestrictedSources = principal.privateNotesHidden !== true;
      const wildcardLocal = principal.actorId === "*";
      const reply = branches ? await branches.handle(msg, { ...principal, actorId, ...(actorName ? { actorName } : {}), canReadRestrictedSources, wildcardLocal, current: () => this.principalOf(conn.id) }, (head) => this.visibleRevision(conn.id, head)) : { type: "request_refused" as const, requestId: msg.requestId, reason: BRANCHES_UNAVAILABLE };
      if (reply.type === "branch_rebase_result" && reply.status === "rebased") {
        await this.broadcastWelcome();
      }
      if (branches && msg.type === "state_at" && stateAtReadsThisCopy(msg.model, branches.current()) && reply.type === "state_at_result" && this.visibleRevision(conn.id, reply.revision) < reply.revision) {
        this.sendTo(conn, { type: "request_refused", requestId: msg.requestId, reason: HISTORY_EDIT_PENDING });
        return;
      }
      const why = reply.type === "state_at_result"
        ? this.unreadableRecords(conn.id, Object.values(reply.elements).filter((el) => el !== null)) // full-scan-ok: bounded history reply for requested ids, including tombstones
        : reply.type === "undo_history_result"
          ? this.unreadableHistory(conn.id, reply.changesets)
          : reply.type === "branch_base_result"
            ? this.unreadableRecords(conn.id, Object.values(reply.base.elements).filter((el) => el !== null)) // full-scan-ok: bounded to the ids asked for
            : reply.type === "branch_rebase_result" || reply.type === "branch_merge_into_result" || reply.type === "branch_reverse_merge_result"
              ? this.unreadableConflicts(conn.id, reply.conflicts)
              : null;
      this.sendTo(conn, why ? { type: "request_refused", requestId: msg.requestId, reason: why } : this.historyFor(conn.id, reply));
      return;
    }
    if (isLineageClientMessage(msg)) {
      const lineages = this.options.lineages;
      const reply = lineages ? await lineages.handle(msg, { canManage: principal.canManage, actorId: principal.canonicalActor?.id ?? principal.actorId, connectionId: conn.id, actor: this.boundActor(conn.id, principal), ...(principal.lineage ? { lineage: principal.lineage } : {}) }) : { type: "request_refused" as const, requestId: msg.requestId, reason: LINEAGE_OLDER_SERVER_WORDS[LINEAGES_ROLES_FEATURE] ?? "" };
      if (reply.type === "lineage_compare_result") {
        for (const difference of reply.differences) {
          for (const field of difference.fields ?? []) {
            if (field.key !== "definition") continue;
            const why = this.unreadableDefinitions(conn.id, [field.before, field.after], difference.kind === "part_type");
            if (why) {
              this.sendTo(conn, { type: "request_refused", requestId: msg.requestId, reason: why });
              return;
            }
          }
        }
      }
      this.sendTo(conn, reply);
      return;
    }
    if (msg.type === "merge_preview" || msg.type === "merge_apply") {
      const merge = this.options.merge;
      const reply: MergeServerMessage = merge
        ? await merge(msg, { connectionId: conn.id, principal, actor: this.boundActor(conn.id, principal) })
        : { type: "merge_refused", requestId: msg.requestId, message: MERGE_UNAVAILABLE };
      const why = reply.type === "merge_preview_result" ? this.unreadableConflicts(conn.id, reply.preview.conflicts) : null;
      this.sendTo(conn, why ? { type: "merge_refused", requestId: msg.requestId, message: why } : reply);
      return;
    }
    if (msg.type === "quantity_delta") {
      const delta = this.options.quantityDelta;
      this.sendTo(conn, delta ? await delta(msg) : { type: "quantity_delta_refused", requestId: msg.requestId, reason: QUANTITY_DELTA_UNAVAILABLE });
      return;
    }
    switch (msg.type) {
      case "hello": {
        const expectedKind = effectiveActorKind(principal);
        const existing = this.actors.get(conn.id);
        if (principal.canonicalActor) {
          if (msg.actor.kind !== principal.canonicalActor.kind) {
            this.sendTo(conn, { type: "denied", reason: "You cannot change who you are on an open connection" });
            return;
          }
          this.actors.set(conn.id, principal.canonicalActor);
        } else {
          if (principal.actorId !== "*" && (msg.actor.id !== principal.actorId || (expectedKind !== null && msg.actor.kind !== expectedKind))) {
            this.sendTo(conn, { type: "denied", reason: existing ? "You cannot change who you are on an open connection" : "You can only edit as yourself" });
            return;
          }
          if (existing && (existing.id !== msg.actor.id || existing.kind !== msg.actor.kind || existing.provider !== msg.actor.provider)) {
            this.sendTo(conn, { type: "denied", reason: "You cannot change who you are on an open connection" });
            return;
          }
          this.actors.set(conn.id, msg.actor);
        }
        if (msg.protocol) this.peers.set(conn.id, msg.protocol);
        else this.peers.delete(conn.id);
        // Interest is set before reading the head, so every later commit is filtered the new way.
        if (msg.interest) this.interests.set(conn.id, msg.interest);
        else this.interests.delete(conn.id);
        await this.sendWelcome(conn, authorizeStarted, { join: true });
        const welcomeNow = Date.now();
        const readsCamera = peerHas(this.peers.get(conn.id), PROTOCOL_FEATURES.cameraPose);
        for (const [id, p] of [...this.presence.entries()]) {
          if (p.activity.kind === "camera") {
            const updatedAt = this.cameraUpdatedAt.get(id) ?? 0;
            if (isCameraPresenceExpired(updatedAt, p.activity.ttlMs, welcomeNow)) {
              this.presence.delete(id);
              this.clearPendingCamera(id);
              continue;
            }
            const shown: Presence = readsCamera ? p : { actor: p.actor, activity: { kind: "idle" } };
            this.sendTo(conn, { type: "presence", presence: shown, connectionId: id });
            continue;
          }
          this.sendTo(conn, { type: "presence", presence: p, connectionId: id });
        }
        for (const hold of this.holds.current(Date.now())) if (hold.connectionId !== conn.id) this.sendTo(conn, hold);
        if (this.meeting.people() > 0 && peerHas(this.peers.get(conn.id), MEETINGS_FEATURE) && this.meetsAs(conn.id)) this.sendTo(conn, this.meeting.status());
        return;
      }
      case "read_save_receipt": {
        if (!this.options.readSaveReceipt) {
          this.sendTo(conn, messageErrorReply({ ok: false, code: "unknown_message", messageType: msg.type }));
          return;
        }
        const outcome = await this.options.readSaveReceipt(conn.id, msg.idempotencyKey, msg.commandDigest);
        if (this.principals.has(conn.id)) this.sendTo(conn, { type: "save_receipt", idempotencyKey: msg.idempotencyKey, outcome });
        return;
      }
      case "command": {
        if (isServerOnlyCommand(msg.request.command)) {
          this.sendTo(conn, { type: "outcome", idempotencyKey: msg.request.idempotencyKey, outcome: { status: "rejected", error: { code: "forbidden", message: serverOnlyCommandRefusal(msg.request.command.type), elementIds: [] } } });
          return;
        }
        const expectedKind = effectiveActorKind(principal);
        const wrongActor = principal.canonicalActor
          ? msg.request.actor.kind !== principal.canonicalActor.kind
          : principal.actorId !== "*" && (principal.actorId !== msg.request.actor.id || (expectedKind !== null && msg.request.actor.kind !== expectedKind));
        const currentBranch = this.options.branches?.current();
        const readOnlyReason = principal.canWrite
          ? undefined
          : currentBranch && !branchAcceptsEdits(currentBranch.state)
            ? branchClosedMessage(currentBranch.state)
            : principal.lineage
              ? readOnlyWords(principal.lineage.rights, principal.lineage.lineageId)
              : "You can view this model but not edit it. Ask a project admin for model editing access.";
        const refusal = wrongActor ? "You can only edit as yourself" : this.options.readSaveReceipt ? undefined : readOnlyReason;
        if (refusal) {
          this.sendTo(conn, {
            type: "outcome",
            idempotencyKey: msg.request.idempotencyKey,
            outcome: {
              status: "rejected",
              error: {
                code: "forbidden",
                message: refusal,
                elementIds: [],
              },
            },
          });
          return;
        }
        const request = principal.canonicalActor ? { ...msg.request, actor: principal.canonicalActor } : msg.request;
        if (this.halted) {
          this.metrics.unsaved += 1;
          this.sendTo(conn, { type: "unsaved", idempotencyKey: request.idempotencyKey, reason: "not_owner", message: this.halted });
          return;
        }
        const started = performance.now();
        const key = request.idempotencyKey;
        // Kept with the edit: this connection may be gone, or say something else, when the edit is decided.
        const sender = this.peers.get(conn.id);
        // A level grip implies grade only if this server and its writer agreed on that meaning.
        const senderReads = (feature: string): boolean => peerHas(sender, feature) &&
          (feature !== PROTOCOL_FEATURES.routingDragGrade || peerHas(this.protocol, feature));
        this.origin.set(key, conn.id);
        let outcome;
        try {
          const restrictions = {
            ...(principal.canManage === false ? { managerRequired: true as const } : {}),
            ...(principal.privateNotesHidden ? { privateNotesHidden: true as const } : {}),
          };
          // A discard is decided on Main at this branch's start, read here, never sent by the client (#1335).
          const discard = request.command.type === "discard_branch_changes" ? await this.discardBase(request.command.ids) : {};
          const context = {
            ...restrictions, ...discard,
            // The records of a discard are Main's, read here: its sender can't have dropped anything from them.
            writerReads: request.command.type === "discard_branch_changes" ? thisServerReads : senderReads,
            ...(principal.fileAccountId ? { fileAccountId: principal.fileAccountId } : {}),
            ...(readOnlyReason ? { readOnlyReason } : principal.verifiedNoteAccountId ? { verifiedNoteAccountId: principal.verifiedNoteAccountId } : {}),
          };
          outcome = await this.sequencer.submit(request, context);
        } catch (err) {
          if (this.origin.get(key) === conn.id) this.origin.delete(key);
          // Not decided, not saved: say so plainly and let the client retry with the same key.
          const lost = err instanceof StaleLeaseError;
          if (lost) this.options.onLeaseLost?.(err);
          else console.error("[bim-sync] commit could not reach durable storage", { key: msg.request.idempotencyKey, err });
          this.metrics.unsaved += 1;
          this.sendTo(conn, {
            type: "unsaved",
            idempotencyKey: msg.request.idempotencyKey,
            reason: lost ? "not_owner" : "storage_unavailable",
            message: lost ? NOT_SAVED_OWNER : NOT_SAVED_STORAGE,
          });
          return;
        }
        if (this.origin.get(key) === conn.id) this.origin.delete(key);
        this.metrics.commitMs.push(performance.now() - started);
        if (outcome.status === "committed") {
          this.metrics.commits += 1;
          const run = this.assistantRun(conn.id, principal);
          if (run && "label" in request.command && request.command.label) this.asks.landed(run.id, run.hearer, request.command.label);
        } else this.metrics.rejections += 1;
        let savedSnapshot = false;
        if (outcome.status === "committed" && this.wantsSavedSnapshot(conn)) {
          try { savedSnapshot = await conn.confirmSavedSnapshot?.(outcome.revision) ?? false; }
          catch { console.warn("[bim-sync] the host could not confirm a saved snapshot", { revision: outcome.revision }); }
          if (!savedSnapshot) {
            this.metrics.unsaved += 1;
            this.sendTo(conn, { type: "unsaved", idempotencyKey: key, reason: "storage_unavailable", message: "The authority has not confirmed the saved snapshot for this edit. Check the model before trying again." });
            return;
          }
        }
        this.sendTo(conn, { type: "outcome", idempotencyKey: msg.request.idempotencyKey, outcome, ...(savedSnapshot ? { savedSnapshot: true } : {}) });
        return;
      }
      case "heartbeat": {
        const revision = (await this.sequencer.head()).revision;
        const visible = this.visibleRevision(conn.id, revision);
        this.sendTo(conn, {
          type: "head",
          revision: visible,
          serverTime: Date.now(),
          ...(msg.sentAt !== undefined ? { sentAt: msg.sentAt } : {}),
          durable: Math.min(this.sequencer.durableRevision(revision), visible),
        });
        return;
      }
      case "report":
        this.options.onReport?.({ connectionId: conn.id, actorId: principal.actorId, report: msg.report });
        return;
      case "sync": {
        const changes = await this.sequencer.changesSince(msg.fromRevision);
        if (this.recovering.has(conn.id) || this.awaitingWelcome.has(conn.id) || !this.principals.has(conn.id)) return;
        // Compute visibility after the read, as another edit can be decided while history is loading.
        const limit = this.visibleRevision(conn.id, Number.POSITIVE_INFINITY);
        const first = changes[0];
        if (first && first.revision > msg.fromRevision + 1) {
          // The changes this client is missing are older than the kept history (changeset retention): send a fresh copy instead.
          console.error("[bim-sync] catch-up is older than the kept history; sending a fresh copy", { id: conn.id, from: msg.fromRevision, oldestKept: first.revision });
          await this.sendWelcome(conn, performance.now());
          return;
        }
        // A change it would be sent with a part type it can't read (in the record, its before-image or its command): a fresh
        // copy instead, which is refused in words if the model as it stands has one too. With its own change held, the copy
        // waits for that to be durable (`releaseHeld`): a copy now would show it early.
        if (changes.some((cs) => cs.revision <= limit && this.unreadableOutgoing(conn.id, cs) !== null)) {
          await this.sendWelcome(conn, performance.now());
          return;
        }
        for (const changeset of changes) {
          if (!this.sendChangeset(conn, changeset)) return;
        }
        return;
      }
      case "interest": {
        const prev = this.interests.get(conn.id);
        this.interests.set(conn.id, msg.interest);
        const added = prev ? addedInterest(prev, msg.interest) : null;
        if (!added) return this.asks.refreshDrawings(conn.id); // The client already dropped what it no longer needs.
        const head = await this.sequencer.head();
        if (this.interests.get(conn.id) !== msg.interest || !this.principals.has(conn.id)) return;
        if (head.revision < this.observedHead || this.visibleRevision(conn.id, head.revision) < head.revision) {
          await this.sendWelcome(conn, performance.now());
          if (this.interests.get(conn.id) === msg.interest) this.asks.refreshDrawings(conn.id);
          return;
        }
        const slice = this.lowerModelFor(conn.id, sliceModel(head, added));
        const unreadable = this.unreadableRecords(conn.id, elementValues(slice.elements));
        if (unreadable) return this.revoke(conn.id, unreadable);
        this.sendTo(conn, {
          type: "area",
          revision: head.revision,
          interest: msg.interest,
          elements: elementValues(slice.elements),
          connections: slice.connections,
        });
        this.asks.refreshDrawings(conn.id);
        return;
      }
      case "presence": {
        let presence: Presence = msg.presence;
        if (principal.canonicalActor) {
          presence = { ...msg.presence, actor: principal.canonicalActor };
        } else if (principal.actorId !== "*") {
          const expectedKind = effectiveActorKind(principal);
          if (msg.presence.actor.id !== principal.actorId || (expectedKind !== null && msg.presence.actor.kind !== expectedKind)) {
            return;
          }
        }
        const turn = this.walk(conn.id, presence);
        if (presence.activity.kind === "idle" && presence.activity.walk) {
          this.clearPendingCamera(conn.id);
          return turn;
        }
        if (presence.activity.kind === "camera") {
          this.presence.set(conn.id, presence);
          this.cameraUpdatedAt.set(conn.id, Date.now());
          this.pendingCamera.set(conn.id, presence);
          this.scheduleCameraFlush();
          return;
        }
        this.clearPendingCamera(conn.id);
        this.presence.set(conn.id, presence);
        this.broadcast({ type: "presence", presence, connectionId: conn.id }, conn.id);
        return;
      }
      case "meeting": {
        const actor = this.meetsAs(conn.id);
        if (actor && (msg.act.kind === "ask" || msg.act.kind === "withdraw")) {
          const me = this.meeting.member(conn.id);
          const refused = !me ? "You aren't in the meeting."
            : me.guest || !principal.canWrite ? "You need to be able to edit this project to ask for a change."
              : this.asks.act(me, msg.act);
          if (refused) this.sendTo(conn, { type: "meeting", event: { kind: "refused", act: msg.act.kind, message: refused } });
        } else if (actor && msg.act.kind !== "ask" && msg.act.kind !== "withdraw") this.meeting.handle(conn.id, actor, msg.act);
        else this.sendTo(conn, { type: "meeting", event: { kind: "refused", act: msg.act.kind, message: "Meetings are for people signed in to this model." } });
        return;
      }
      case "asks_listen":
      case "ask_approval":
      case "ask_report": {
        const run = this.assistantRun(conn.id, principal);
        if (!run) this.sendTo(conn, { type: "request_refused", requestId: msg.requestId, reason: "Only a person's own assistant can hear what they ask for." });
        else {
          const editor = principal.canWrite ? principal.canonicalActor ?? this.actors.get(conn.id) : undefined;
          this.asks.handle(conn.id, run.id, run.hearer, msg, (answer) => this.sendTo(conn, answer), editor);
        }
        return;
      }
      case "schedule_open":
        if (!this.schedules) {
          this.sendTo(conn, { type: "schedule_closed", subscriptionId: msg.subscriptionId, reason: "closed", message: SCHEDULES_UNAVAILABLE });
          return;
        }
        await this.schedules.open(conn.id, msg.subscriptionId, msg.target, msg.window);
        return;
      case "schedule_window":
        this.schedules?.setWindow(conn.id, msg.subscriptionId, msg.window);
        return;
      case "schedule_close":
        this.schedules?.close(conn.id, msg.subscriptionId);
        return;
      case "editing_cell": {
        const claimed = this.holds.claim(conn.id, this.actorRef(conn.id, principal), msg, msg.ttlMs, Date.now());
        if (claimed) this.broadcast(claimed, conn.id);
        return;
      }
      case "editing_cell_release": {
        const released = this.holds.release(conn.id, msg);
        if (released) this.broadcast(released, conn.id);
        return;
      }
    }
  }

  /** A three-way conflict carries the whole part definition, including the
   * common base that may no longer appear on either branch. */
  private unreadableConflicts(connectionId: string, conflicts: readonly MergeConflict[]): string | null {
    for (const conflict of conflicts) {
      if (conflict.elementKind !== undefined && conflict.elementKind !== "part_type") continue;
      for (const field of conflict.fields ?? []) {
        if (field.path !== "definition") continue;
        const why = this.unreadableDefinitions(connectionId, [field.base, field.ours, field.theirs], conflict.elementKind === "part_type");
        if (why) return why;
      }
    }
    return null;
  }

  /** Both comparisons and merge conflicts carry full field values, including
   * definitions no longer present in the active model. The wire values stay intact. */
  private unreadableDefinitions(connectionId: string, values: readonly unknown[], knownPart: boolean): string | null {
    for (const value of values) {
      if (value == null) continue;
      // Older merge hosts can omit the kind. A comparison reports only the second side's kind.
      if (!knownPart && !(typeof value === "object" && "geometry" in value && "connectors" in value)) continue;
      const definition = mergedPartTypeDefinitionSchema.safeParse(value);
      if (!definition.success) return "One version has an unreadable part definition. Check the part in each version before trying again.";
      // A category or mounting a newer version wrote reads as generic or blank everywhere, so it is no reason to refuse.
      const { category, hosting, ...rest } = definition.data;
      const mode = knownHostingMode(hosting);
      const why = this.unreadableRecords(connectionId, [], [{ ...rest, category: readPartCategory(category)?.behavesAs ?? "generic", ...(mode ? { hosting: mode } : {}) }]);
      if (why) return why;
    }
    return null;
  }

  /** Check only records visible to this peer. Ask it to reload when ignoring a setting would change the printed drawing. */
  private unreadableRecords(connectionId: string, elements: Iterable<BimElement>, definitions: Iterable<PartTypeDefinition> = []): string | null {
    const peer = this.peers.get(connectionId);
    const readsBorders = peerHas(peer, PROTOCOL_FEATURES.documentsTitleBlockBorders);
    const unread = (def: PartTypeDefinition): string | null => (partTypeProtocolFeatures(def).some((f) => !peerHas(peer, f)) ? `This model has a part type (${def.typeName}) that this version of the app can't read. Reload the page to update the app, then open the model again` : null);
    const readsMarkerLevel = peerHas(peer, PROTOCOL_FEATURES.viewsMarkerLevel);
    const readsFixedUnits = peerHas(peer, PROTOCOL_FEATURES.annotationDimensionFixedUnits);
    const readsCount = peerHas(peer, PROTOCOL_FEATURES.scheduleAutoCount);
    const readsLists = peerHas(peer, PROTOCOL_FEATURES.schedulesListFilters);
    const readsSquareDepth = peerHas(peer, PROTOCOL_FEATURES.beamsDepthSquare);
    const readsBeamMounts = peerHas(peer, PROTOCOL_FEATURES.partsBeamFollowXY);
    for (const el of elements) {
      if (!readsMarkerLevel && el.kind === "view" && !el.deleted && el.props?.markerLevelId !== undefined) {
        return "This model has a section or elevation with a separate marker level. Reload the page to update the app, then open the model again";
      }
      if (!readsFixedUnits && el.kind === "drawing_item" && !el.deleted && el.dim?.style?.fixedUnits !== undefined) {
        return "This model has a dimension that keeps its own units. Reload the page to update the app, then open the model again";
      }
      if (!readsCount && el.kind === "view" && !el.deleted && el.props?.scheduleV2?.showAutoCount !== undefined) {
        return "This model sets the automatic Count column on a schedule. Reload the page to update the app, then open the model again";
      }
      if (!readsLists && el.kind === "view" && !el.deleted && el.props?.scheduleV2?.filters.some(isListFilter)) {
        return "This model has a schedule with a list filter that this version of the app can't read. Reload the page to update the app, then open the model again";
      }
      if (!readsBeamMounts && el.kind === "part" && el.host?.kind === "element" && el.host.followXY !== undefined) {
        return "This model has a setting for how a part moves with a beam. Reload the page to update the app, then open the model again";
      }
      // A level beam is the same either way, so an older app keeps working in a model with no sloped one.
      if (!readsSquareDepth && el.kind === "beam" && beamDepthScale(el) !== 1) {
        return "This model has a sloped beam whose depth is measured square to it. Reload the page to update the app, then open the model again";
      }
      if (!readsBorders && el.kind === "sheet" && !el.deleted && el.props?.titleBlockRow?.definition.borderStyles) {
        return "This model has custom sheet borders. Reload the page to update the app, then open the model again";
      }
      const why = el.kind === "part_type" ? unread(el.definition) : null;
      if (why) return why;
    }
    for (const def of definitions) {
      const why = unread(def);
      if (why) return why;
    }
    return null;
  }

  /**
   * The model sliced to the connection's areas, with this server's protocol. `join`: the page's first copy, sent on hello.
   * `recovery`: a fresh copy the page was owed (see `recovering`).
   */
  private async sendWelcome(conn: HubConnection, authorizeStarted: number, { join = false, recovery = false } = {}): Promise<void> {
    const headStarted = performance.now();
    let head: ModelState | undefined;
    let copyGeneration: string | undefined;
    this.awaitingWelcome.add(conn.id);
    try {
      for (let attempt = 0; attempt < MAX_WELCOME_READS; attempt++) {
        // Many can join, or be owed a fresh copy, at one moment. Written one straight after another, their copies would hold everybody up.
        while (pausing) await pausing;
        const startedEpoch = this.headEpoch;
        const snapshot = await this.sequencer.headSnapshot();
        if (!this.principals.has(conn.id)) return;
        // If another read already changed epochs, an in-flight snapshot from the previous one cannot change it back.
        if (startedEpoch !== this.headEpoch && snapshot.epoch !== this.headEpoch) continue;
        if (snapshot.epoch !== undefined && snapshot.epoch !== this.headEpoch) {
          if (this.headEpoch !== undefined) {
            this.observedHead = -1;
            this.durable = -1;
            this.pendingByActor.clear();
            this.pendingBySender.clear();
            this.pendingSenders.clear();
            this.held.clear();
            this.scheduleHeld.clear();
          }
          this.headEpoch = snapshot.epoch;
        }
        const latest = Math.max(snapshot.model.revision, this.observedHead);
        // Every welcome obeys the same visibility limit as a heartbeat. Otherwise a second session can see its
        // own pending edit in a welcome, then mistake the heartbeat's lower revision for a reset.
        // A replacement copy also waits for other people's edits to be durable. A new session without a held edit
        // can still see their work in progress, with durableRevision saying what has been saved.
        if (this.visibleRevision(conn.id, latest) < latest || (!join && this.sequencer.durableRevision(latest) < latest)) {
          this.recovering.add(conn.id);
          return;
        }
        if (snapshot.model.revision < latest) continue;
        // Another connection wrote its copy while this one read the head. Read it again after the pause.
        if (pausing) {
          attempt--;
          continue;
        }
        head = snapshot.model;
        copyGeneration = snapshot.copyGeneration;
        break;
      }
    } catch (err) {
      // A transient initial read can fail before the client has a welcomed revision to check.
      if (join && !(err instanceof StaleLeaseError) && this.connections.has(conn.id)) {
        this.recovering.add(conn.id);
        this.scheduleRecoveryRetry(conn.id);
      }
      throw err;
    } finally {
      this.awaitingWelcome.delete(conn.id);
      if (recovery) this.recoveryReads.delete(conn.id);
    }
    if (!head) {
      this.sendTo(conn, { type: "unavailable", message: STORAGE_UNAVAILABLE });
      // Still owed a fresh copy. The edits that made these reads stale may all be durable already, so no callback
      // would try again: retry on a timer.
      if (this.connections.has(conn.id)) {
        this.recovering.add(conn.id);
        this.scheduleRecoveryRetry(conn.id);
      }
      return;
    }
    this.observedHead = head.revision;
    this.recovering.delete(conn.id);
    this.clearRecoveryRetry(conn.id);
    const interest = this.interests.get(conn.id);
    const sliceStarted = performance.now();
    this.modelId = head.modelId;
    this.wirePacks = modelStatePackSet(head);
    const records = elementCount(head.elements);
    const model = timedWork("pick what a session may read", records, () => this.lowerModelFor(conn.id, sliceModel(head, interest)));
    const unreadable = this.unreadableRecords(conn.id, elementValues(model.elements));
    if (unreadable) return this.revoke(conn.id, unreadable);
    const serializeStarted = performance.now();
    const durableRevision = Math.min(this.sequencer.durableRevision(head.revision), head.revision);
    const branch = this.options.branches?.current() ?? null;
    const principal = this.principals.get(conn.id);
    const baseProtocol = copyGeneration ? this.protocol
      : { ...this.protocol, features: this.protocol.features.filter(feature => feature !== PROTOCOL_FEATURES.exactBatchCopyGeneration) };
    const protocol = this.wantsSavedSnapshot(conn)
      ? { ...baseProtocol, features: [...baseProtocol.features, PROTOCOL_FEATURES.savedSnapshotReceipts] } : baseProtocol;
    const sendsCopyGeneration = copyGeneration && peerHas(protocol, PROTOCOL_FEATURES.exactBatchCopyGeneration)
      && peerHas(this.peers.get(conn.id), PROTOCOL_FEATURES.exactBatchCopyGeneration);
    const welcome = { type: "welcome", model, ...(interest ? { interest } : {}), durableRevision, protocol,
      ...(sendsCopyGeneration ? { copyGeneration } : {}),
      ...(principal?.canonicalActor ? { actor: principal.canonicalActor } : {}),
      ...visibleAccess(principal, this.peers.get(conn.id)),
      ...(branch ? { branch } : {}) } satisfies ServerMessage;
    const { inProcess } = conn;
    if (inProcess) {
      const handed = timedWork("hand over a whole model", records, () => {
        const includePrivateNotes = inProcess.privateNotes();
        // Everything but the records is small: it takes the same round trip through text as on a socket.
        const rest = JSON.stringify({ ...welcome, model: { ...model, elements: {}, connections: [], settings: writeModelSettings(model.settings) } });
        const message = ownWelcome.parse(JSON.parse(withoutInternalNotesOnWire(rest, includePrivateNotes)));
        return { ...message, model: { ...message.model, ...inProcessModel(model, includePrivateNotes) } };
      });
      const sent = performance.now();
      inProcess.receive(handed);
      this.welcomed(conn, { authorizeMs: headStarted - authorizeStarted, headMs: sliceStarted - headStarted, sliceMs: serializeStarted - sliceStarted, serializeMs: sent - serializeStarted, bytes: 0, elements: elementCount(model.elements) });
      pauseAfterCopy(records, performance.now() - sliceStarted);
      return;
    }
    const written = this.writeModel(head, model, principal?.privateNotesHidden === true, records);
    const { type: _type, model: _model, ...own } = welcome;
    const ending = JSON.stringify(own);
    const serialized = `${written.text},${ending.slice(1)}`;
    // Filtering can shrink a multipart welcome to one ordinary message.
    const canSplit = serialized.length > WELCOME_PART_CHARS && peerHas(this.peers.get(conn.id), PROTOCOL_FEATURES.welcomeParts);
    const data = canSplit && conn.filterBeforeSplit ? filterWelcome(written, ending, serialized, conn.filterBeforeSplit, conn.filtersByField) : serialized;
    const sent = performance.now();
    let sentLength = data.length;
    if (canSplit && data.length > WELCOME_PART_CHARS) {
      const count = Math.ceil(data.length / WELCOME_PART_CHARS);
      sentLength = 0;
      // Where the filter had nothing to hide, all but the last of them are the same for everybody.
      const shared = data === serialized ? Math.floor(written.text.length / WELCOME_PART_CHARS) : 0;
      for (let index = 0; index < count; index += 1) {
        const part = () => JSON.stringify(data.slice(index * WELCOME_PART_CHARS, (index + 1) * WELCOME_PART_CHARS));
        const text = index < shared ? written.parts[index] ??= part() : part();
        const frame = `{"type":"welcome_part","index":${index},"count":${count},"text":${text}}`;
        sentLength += frame.length;
        conn.send(frame);
      }
    } else conn.send(data);
    this.welcomed(conn, {
      authorizeMs: headStarted - authorizeStarted,
      headMs: sliceStarted - headStarted,
      sliceMs: serializeStarted - sliceStarted,
      serializeMs: sent - serializeStarted,
      bytes: sentLength,
      elements: elementCount(model.elements),
    });
    pauseAfterCopy(records, performance.now() - sliceStarted);
  }

  private welcomed(conn: HubConnection, join: JoinTiming): void {
    this.metrics.bytesOut += join.bytes;
    this.metrics.joins.push(join);
    this.releaseScheduleHeld(conn.id, conn);
    if (this.metrics.joins.length > JOIN_HISTORY) this.metrics.joins.splice(0, this.metrics.joins.length - JOIN_HISTORY);
  }

  /**
   * The start of a welcome, with the model. A saved revision never changes, so everybody sent all of it shares one text:
   * after a lost line everybody asks at once. Private notes are left out of the records here, so that those who may not
   * read them share one too. The host's own filter still goes over it for each connection.
   */
  private writeModel(head: ModelState, model: ModelState, notesHidden: boolean, records: number): ModelText {
    const whole = model === head;
    const kept = (hidden: boolean) => {
      const text = whole ? this.modelTexts.get(hidden) : undefined;
      return text?.head === head ? text : undefined;
    };
    const shown = notesHidden && !kept(true) ? projectModelForAudience(model) : model;
    const written = kept(notesHidden) ?? (shown === model ? kept(false) : undefined) ?? timedWork("write a whole model", records, () => {
      const pieces = writeInPieces({ type: "welcome", model: { ...shown, settings: writeModelSettings(shown.settings) } });
      return { head, pieces, text: joinPieces(pieces).slice(0, -1), parts: [] };
    });
    if (whole && written.text.length > WELCOME_PART_CHARS) {
      this.modelTexts.set(notesHidden, written);
      clearTimeout(this.modelTextTimer);
      this.modelTextTimer = setTimeout(() => this.modelTexts.clear(), MODEL_TEXT_KEPT_MS);
      (this.modelTextTimer as { unref?: () => void }).unref?.();
    }
    return written;
  }

  /** Send a fresh welcome to every signed-in connection (used after a branch rebase replaces the branch head and base revision). */
  private async broadcastWelcome(): Promise<void> {
    const started = performance.now();
    this.held.clear();
    this.scheduleHeld.clear();
    this.pendingByActor.clear();
    this.pendingBySender.clear();
    this.pendingSenders.clear();
    this.recovering.clear();
    for (const id of [...this.recoveryRetries.keys()]) this.clearRecoveryRetry(id);
    const head = await this.sequencer.head();
    // Rebasing squashes branch commits onto Main's head, which can legitimately lower head.revision
    // below the pre-rebase observedHead. Re-anchor observedHead so welcome/join/heartbeat reads never stall.
    this.observedHead = head.revision;
    this.durable = this.sequencer.durableRevision(head.revision);
    this.schedules?.reset();
    this.guests.copies.restart();
    // Others get a turn between two large copies. An edit made then must not reach a page that still shows the branch as it was.
    const waiting = [...this.connections.values()].filter((conn) => this.principals.has(conn.id));
    for (const conn of waiting) this.awaitingWelcome.add(conn.id);
    try {
      for (const conn of waiting) if (this.principals.has(conn.id)) await this.sendWelcome(conn, started);
    } finally {
      for (const conn of waiting) this.awaitingWelcome.delete(conn.id);
    }
  }

  /**
   * Authoritative actor for this connection: canonicalActor when the host bound one,
   * otherwise the actor recorded from its verified hello (never a mismatched id or kind).
   */
  private boundActor(connectionId: string, principal: ConnectionPrincipal): Actor | null {
    if (principal.canonicalActor) return principal.canonicalActor;
    const said = this.actors.get(connectionId);
    if (!said) return null;
    if (principal.actorId !== "*") {
      const expectedKind = effectiveActorKind(principal);
      if (said.id !== principal.actorId || (expectedKind !== null && said.kind !== expectedKind)) return null;
    }
    return said;
  }

  /** The name and colour others see on this connection's cell holds. */
  private actorRef(connectionId: string, principal: ConnectionPrincipal): ActorRef {
    const actor = this.boundActor(connectionId, principal);
    const id = actor?.id ?? principal.canonicalActor?.id ?? principal.actorId;
    return { id, name: actor ? (actor.kind === "agent" ? `${actor.name} (agent)` : actor.name) : id, color: actorColor(id) };
  }

  private releaseHolds(connectionId: string): void {
    for (const released of this.holds.releaseAll(connectionId)) this.broadcast(released, connectionId);
  }

  /**
   * Schedule rows and patches for revision R reach a connection only after
   * changeset R has (a person's own unsaved edit holds its changesets back,
   * and the schedule waits with them), so geometry and schedules on one
   * screen show one revision. Revision -1: not tied to a revision (closed).
   */
  private deliverSchedule(connectionId: string, revision: number, message: ScheduleServerMessage): void {
    const conn = this.connections.get(connectionId);
    if (!conn || !this.principals.has(connectionId)) return;
    const waiting = this.scheduleHeld.get(connectionId);
    if (revision >= 0 && (this.visibleRevision(connectionId, revision) < revision || this.recovering.has(connectionId) || waiting?.length)) {
      if (waiting) waiting.push({ revision, message });
      else this.scheduleHeld.set(connectionId, [{ revision, message }]);
      return;
    }
    this.sendTo(conn, message);
  }

  private releaseScheduleHeld(connectionId: string, conn: HubConnection): void {
    const waiting = this.scheduleHeld.get(connectionId);
    if (!waiting) return;
    if (this.recovering.has(connectionId)) return;
    const visible = this.visibleRevision(connectionId, Number.POSITIVE_INFINITY);
    while (waiting.length > 0) {
      const next = waiting[0];
      if (!next || next.revision > visible) break;
      waiting.shift();
      this.sendTo(conn, next.message);
    }
    if (waiting.length === 0) this.scheduleHeld.delete(connectionId);
  }

  /**
   * Each person gets the part of a change inside their areas, or a
   * revision-only notice, at once; except that a person's own edit waits on
   * their connections until it is durable (see `held`).
   */
  private broadcastChangeset(cs: Changeset): void {
    const written = new Map<Changeset, string>();
    for (const conn of this.connections.values()) {
      if (!this.principals.has(conn.id) || this.recovering.has(conn.id) || this.awaitingWelcome.has(conn.id)) continue;
      const queue = this.held.get(conn.id);
      if (queue) queue.push(cs);
      else if (this.visibleRevision(conn.id, cs.revision) < cs.revision) this.held.set(conn.id, [cs]);
      else this.sendChangeset(conn, cs, written);
    }
  }

  private releaseHeld(): void {
    const written = new Map<Changeset, string>();
    for (const [id, queue] of this.held) {
      const conn = this.connections.get(id);
      if (!conn || !this.principals.has(id)) {
        this.held.delete(id);
        continue;
      }
      // What can go now: up to the first own change not yet durable.
      const visible = this.visibleRevision(id, Number.POSITIVE_INFINITY);
      let ready = 0;
      for (const cs of queue) {
        if (cs.revision > visible) break;
        ready++;
      }
      // A change in it the page can't read, or a fresh copy it is owed: once everything held is durable, a fresh copy of the
      // model as it then stands (refused in words only if that can't be read), never the changes one by one.
      if (this.recovering.has(id) || queue.slice(0, ready).some((cs) => this.unreadableOutgoing(id, cs) !== null)) {
        this.held.delete(id);
        this.recovering.add(id);
        continue;
      }
      for (const cs of queue.splice(0, ready)) {
        if (!this.sendChangeset(conn, cs, written)) {
          queue.length = 0;
          break;
        }
      }
      if (queue.length === 0) this.held.delete(id);
    }
    for (const id of this.recovering) {
      if (this.recoveryReads.has(id) || this.visibleRevision(id, this.observedHead) < this.observedHead) continue;
      const conn = this.connections.get(id);
      if (!conn) continue;
      this.recoveryReads.add(id);
      void this.sendWelcome(conn, performance.now(), { recovery: true })
        .catch((err: unknown) => {
          console.error("[bim-sync] fresh copy after held changes failed", { id, err });
          if (this.connections.has(id)) this.scheduleRecoveryRetry(id);
        });
    }
    for (const id of this.scheduleHeld.keys()) {
      const conn = this.connections.get(id);
      if (conn) this.releaseScheduleHeld(id, conn);
    }
  }

  private addPending(index: Map<string, Set<number>>, id: string, revision: number): void {
    const pending = index.get(id);
    if (pending) pending.add(revision);
    else index.set(id, new Set([revision]));
  }

  private removePending(index: Map<string, Set<number>>, id: string, revision: number): void {
    const pending = index.get(id);
    if (pending?.delete(revision) && pending.size === 0) index.delete(id);
  }

  private scheduleRecoveryRetry(id: string): void {
    const entry = this.recoveryRetries.get(id) ?? { timer: undefined, attempt: 0 };
    if (entry.timer !== undefined) return;
    const delay = Math.min(RECOVERY_RETRY_MAX_MS, RECOVERY_RETRY_MS * 2 ** entry.attempt);
    entry.attempt++;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (this.connections.has(id) && this.recovering.has(id)) this.releaseHeld();
    }, delay);
    (entry.timer as { unref?: () => void }).unref?.();
    this.recoveryRetries.set(id, entry);
  }

  private clearRecoveryRetry(id: string): void {
    const entry = this.recoveryRetries.get(id);
    if (entry?.timer !== undefined) clearTimeout(entry.timer);
    this.recoveryRetries.delete(id);
  }

  /** The newest revision this connection may be told about (its own unsaved edit holds it back). */
  private visibleRevision(connectionId: string, head: number): number {
    const principal = this.principals.get(connectionId);
    const actor = principal?.canonicalActor?.id ?? principal?.actorId;
    const own = actor === undefined || actor === "*" ? undefined : this.pendingByActor.get(actor)?.values().next().value;
    const sent = this.pendingBySender.get(connectionId)?.values().next().value;
    return Math.min(head, (own ?? Infinity) - 1, (sent ?? Infinity) - 1);
  }

  /** The changeset as this connection is sent it (sliced to its areas, lowered for its protocol), or null outside its areas. */
  private outgoing(connectionId: string, cs: Changeset): Changeset | null {
    const interest = this.interests.get(connectionId);
    return changesetInInterest(cs, interest) ? this.lowerChangesetFor(connectionId, sliceChangeset(cs, interest)) : null;
  }

  /** Why this connection can't be sent this changeset as it would get it, records and before-images both, or null. */
  private unreadableOutgoing(connectionId: string, cs: Changeset, out: Changeset | null = this.outgoing(connectionId, cs)): string | null {
    if (!out) return null;
    const definitions = commandPartDefinitions(out.command);
    if (definitions === null) return "This change carries an unreadable part definition. Reload the page to open the current model.";
    return this.unreadableRecords(connectionId, [...out.elements, ...Object.values(out.before ?? {}).filter((el): el is BimElement => el !== null)], definitions);
  }

  /** Main at this branch's start for a discard's ids, or nothing (on Main, or when it can't be read: the kernel then refuses in words). */
  private async discardBase(ids: readonly string[]): Promise<{ readonly branchBase?: BranchBase }> {
    try {
      const base = await this.options.branches?.branchBase(ids);
      return base ? { branchBase: base } : {};
    } catch (err) {
      console.error("[bim-sync] couldn't read the branch base for a discard", { err });
      return {};
    }
  }

  /** A late joiner may lack optional fields that every peer read at save time.
   * Use the same projection for welcome, changes, before-images and history. */
  private optionalFieldLowering(connectionId: string): ((el: BimElement) => BimElement) | null {
    const peer = this.peers.get(connectionId);
    const behind = !peerHas(peer, PROTOCOL_FEATURES.viewsWalkBehind);
    const wear = !peerHas(peer, PROTOCOL_FEATURES.viewsWalkWear);
    const flyTheme = !peerHas(peer, PROTOCOL_FEATURES.viewsFlythroughTheme);
    const flyReveal = !peerHas(peer, PROTOCOL_FEATURES.viewsFlythroughReveal);
    const status = !peerHas(peer, PROTOCOL_FEATURES.constructionInstallStatus);
    const cxResults = !peerHas(peer, PROTOCOL_FEATURES.commissioningResults);
    if (!behind && !wear && !flyTheme && !flyReveal && !status && !cxResults) return null;
    return (el) => {
      const own = behind ? lowerWalkBehindForOlderPeer(el) : el;
      const view = wear ? lowerWalkWearForOlderPeer(own) : own;
      const themed = flyTheme ? lowerFlythroughThemeForOlderPeer(view) : view;
      const revealed = flyReveal ? lowerFlythroughRevealForOlderPeer(themed) : themed;
      const inst = status ? withInstallRecord(revealed, null) : revealed;
      return cxResults ? withCommissioningResults(inst, null) : inst;
    };
  }

  /** History returns whole records. Match the optional fields seen on join and live,
   * without changing the stored history or the commands used for replay. */
  private historyFor(connectionId: string, reply: ServerMessage): ServerMessage {
    const lower = this.optionalFieldLowering(connectionId);
    if (!lower) return reply;
    const records = (elements: BranchBase["elements"]) => Object.fromEntries(
      Object.entries(elements).map(([id, el]) => [id, el && lower(el)]),
    );
    if (reply.type === "state_at_result") return { ...reply, elements: records(reply.elements) };
    if (reply.type === "branch_base_result") return { ...reply, base: { ...reply.base, elements: records(reply.base.elements) } };
    if (reply.type !== "undo_history_result") return reply;
    const changesets = reply.changesets.map((cs) => ({
      ...cs,
      elements: cs.elements.map(lower),
      ...(cs.before ? { before: records(cs.before) } : {}),
    }));
    return { ...reply, changesets };
  }

  /** Why this connection can't be sent these whole changesets (an `undo_history` answer), records and before-images both, or null. */
  private unreadableHistory(connectionId: string, changesets: readonly Changeset[]): string | null {
    for (const cs of changesets) {
      const definitions = commandPartDefinitions(cs.command);
      if (definitions === null) return "This history carries an unreadable part definition. Reload the page to open the current model.";
      const why = this.unreadableRecords(connectionId, [...cs.elements, ...Object.values(cs.before ?? {}).filter((el): el is BimElement => el !== null)], definitions);
      if (why) return why;
    }
    return null;
  }

  /**
   * The one place a changeset goes out (live, held, catch-up): what is sent is checked as sent, so a part type a page
   * can't read never reaches it, by an edit, an undo or a held change. False when the connection was refused instead.
   * `written` holds the changes already written for others in the same turn: whoever gets one whole gets the same text.
   */
  private sendChangeset(conn: HubConnection, cs: Changeset, written?: Map<Changeset, string>): boolean {
    if (!this.principals.has(conn.id) || this.visibleRevision(conn.id, cs.revision) < cs.revision) return false;
    const durable = this.durable >= 0 ? { durable: this.durable } : {};
    const out = this.outgoing(conn.id, cs);
    if (out) {
      const unreadable = this.unreadableOutgoing(conn.id, cs, out);
      if (unreadable) {
        this.revoke(conn.id, unreadable);
        return false;
      }
      const data = written?.get(out) ?? JSON.stringify({ type: "changeset", changeset: out, ...durable } satisfies ServerMessage);
      if (out === cs) written?.set(cs, data);
      this.sendText(conn, data);
      return true;
    }
    this.metrics.advances += 1;
    this.sendTo(conn, { type: "advance", revision: cs.revision, idempotencyKey: cs.idempotencyKey, committedAt: cs.committedAt, ...durable });
    return true;
  }

  /**
   * One `branch_state` per signed-in connection that reads it; nothing is
   * closed or reloaded (no reconnect storm). A page without the feature
   * learns on its next edit, which the write gate refuses in the same words.
   */
  private announceBranchState(branch: BranchRef): void {
    const data = JSON.stringify({ type: "branch_state", branch } satisfies ServerMessage);
    for (const conn of this.connections.values()) {
      if (!this.principals.has(conn.id) || !peerHas(this.peers.get(conn.id), BRANCHES_STATE_BROADCAST_FEATURE)) continue;
      this.metrics.bytesOut += data.length;
      conn.send(data);
    }
  }

  /**
   * The add-on kinds table for the records this hub sends, or null when this
   * connection reads `kinds:addon_owned` (it gets records as stored) or no
   * add-on owns a kind. A record lifted into the parameter form while every
   * connected peer read it would otherwise reach an older peer that joins later.
   */
  private olderPeerTable(connectionId: string, set: PackSet): ElementKindTable | null {
    if (peerHas(this.peers.get(connectionId), KINDS_ADDON_OWNED_FEATURE)) return null;
    const table = elementKindTable(set);
    return table.kinds.length > 0 ? table : null;
  }

  /**
   * How one record is lowered for this connection, or null when it gets
   * records as stored: add-on kinds into their stored form (A9) and, for a
   * peer without `pipes:addon_products`, a pipe fitting's joint kept by end
   * type back to its stored joint name (P10). A page before the saved walk camera
   * preference reads the body without startBehind; the authoritative record is untouched.
   */
  private olderPeerLowering(connectionId: string): { readonly set: PackSet; readonly lower: (el: BimElement) => BimElement } | null {
    const set = (this.modelId ? modelPackSet(this.modelId) : null) ?? activePackSet();
    const table = this.olderPeerTable(connectionId, set);
    const pipes = !peerHas(this.peers.get(connectionId), PIPES_ADDON_PRODUCTS_FEATURE);
    const optional = this.optionalFieldLowering(connectionId);
    if (!table && !pipes && !optional) return null;
    return {
      set,
      lower: (el) => {
        const kinds = table ? lowerForOlderPeer(el, table) : el;
        const joints = pipes ? lowerPipeJointForOlderPeer(kinds) : kinds;
        return optional ? optional(joints) : joints;
      },
    };
  }

  private lowerModelFor(connectionId: string, model: ModelState): ModelState {
    const lowering = this.olderPeerLowering(connectionId);
    if (!lowering) return model;
    const { set, lower } = lowering;
    return withPackSet(set, () => {
      const values = elementValues(model.elements);
      let changed = false;
      const out = values.map((el) => {
        const low = lower(el);
        if (low !== el) changed = true;
        return low;
      });
      if (!changed) return model;
      const elements: Record<string, BimElement> = {};
      for (const el of out) elements[el.id] = el;
      return { ...model, elements };
    });
  }

  private lowerChangesetFor(connectionId: string, cs: Changeset): Changeset {
    const lowering = this.olderPeerLowering(connectionId);
    if (!lowering) return cs;
    const { set, lower } = lowering;
    return withPackSet(set, () => {
      let changed = false;
      const elements = cs.elements.map((el) => {
        const out = lower(el);
        if (out !== el) changed = true;
        return out;
      });
      let before = cs.before;
      if (cs.before) {
        const next: Record<string, BimElement | null> = {};
        for (const [id, prior] of Object.entries(cs.before)) {
          const out = prior ? lower(prior) : prior;
          if (out !== prior) changed = true;
          next[id] = out;
        }
        before = next;
      }
      return changed ? { ...cs, elements, ...(before ? { before } : {}) } : cs;
    });
  }

  private broadcast(msg: ServerMessage, exceptId?: string, recipients?: ReadonlySet<string>): void {
    const data = JSON.stringify(msg);
    for (const conn of this.connections.values()) {
      if (conn.id === exceptId || !this.principals.has(conn.id) || (recipients && !recipients.has(conn.id))) continue;
      this.metrics.bytesOut += data.length;
      conn.send(data);
    }
  }

  private sendTo(conn: HubConnection, msg: ServerMessage): void {
    this.sendText(conn, JSON.stringify(msg));
  }

  private sendText(conn: HubConnection, data: string): void {
    this.metrics.bytesOut += data.length;
    conn.send(data);
  }
}

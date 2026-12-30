import { z } from "zod";
import { actorSchema, commandRequestSchema, driveControlValuesSchema, driveFloorSchema, drivePoseSchema, interestSchema, MAX_WALK_ACTIONS, MAX_WALK_ELAPSED_MS, saidLoadsSchema, WALK_USE_MAX_CHARS, type BimElement, type Connection, type Interest } from "@permitzip/bim-kernel";
import { protocolSchema, type Protocol } from "./protocol-version";
import { scheduleClientMessageSchemas, type ScheduleServerMessage } from "./schedules/protocol";
import { branchClientMessageSchemas, type BranchServerMessage } from "./branches/protocol";
import { mergeClientMessageSchemas, type MergeServerMessage } from "./merge/messages";
import { quantityDeltaRequestSchema, type QuantityDeltaServerMessage } from "./delta/messages";
import { lineageClientMessageSchemas, type LineageServerMessage } from "./lineages/protocol";
import { askClientMessageSchemas, type AskServerMessage } from "./meetings/ask-agent";
import { meetingClientMessageSchema, type MeetingServerMessage } from "./meetings/protocol";

/** The names a walk action had before anything could be used by any add-on. A new reader still takes them, with the limits they had. */
const OLD_WALK_KINDS = ["door", "thermostat", "part"] as const;

const walkUse = { id: z.string().trim().min(1).max(200), use: z.string().min(1).max(WALK_USE_MAX_CHARS), value: z.number().finite() };

/**
 * Where one thing stands: everything used so far, for someone who joins a walk
 * later, and what a person drives, with each pose they send.
 */
const walkStateSchema = z.object({
  ...walkUse,
  /** The newer reader gets this part's ordered history rather than a state-only greeting. */
  ordered: z.literal(true).optional(),
  /**
   * A part to drive: where it is, measured from where the model has it, the
   * floor its driver has under it there, its controls, and the steering they hold, 1 left to -1 right. Its `value` is 1 while the sender is at the wheel, else 0.
   * The hub lets one walker at a time be there (walk-leases.ts).
   */
  drive: z.object({ pose: drivePoseSchema, floor: driveFloorSchema, controls: driveControlValuesSchema.optional(),
    steer: z.number().min(-1).max(1).optional(),
    /**
     * Loads its forks have moved. Someone at the wheel of a truck with forks always says this, so an empty list means
     * nothing is on them. An older server or page drops it and shows loads where the model has them, and an older page
     * never says it: absent means nothing is known. Anyone may say where a truck set loads down, also of one that
     * someone else drives. What is on its forks is its driver's to say.
     */
    loads: saidLoadsSchema.optional().catch(undefined) }).optional(),
});
export type WalkState = z.infer<typeof walkStateSchema>;
export const MAX_WALK_STATES = 256;

/**
 * One use of something in a shared walk, never a command to a building
 * system: the element, which of its uses by id, and the state or level it is
 * now in. Whoever reads it knows that use's own limits and keeps to them.
 *
 * `kind` is how versions before this one named it. `walkUseMessage` writes
 * it wherever they could have, so people on both versions see each other.
 */
const walkInteractionSchema = z.object({
  id: walkUse.id,
  kind: z.enum(OLD_WALK_KINDS).optional(),
  use: walkUse.use.optional(),
  value: walkUse.value,
  seq: z.number().int().nonnegative(),
  /** Bounded simulation time in a greeting. Never supplied with a live press. */
  elapsedMs: z.number().int().nonnegative().max(MAX_WALK_ELAPSED_MS).optional(),
  /** Immutable origin and time, not a receiver's local frame time. */
  order: z.object({ at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), origin: z.string().min(1).max(80), seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), eye: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).readonly().optional() }).optional(),
  /** Where its signal left everything it reaches, so hearing of it twice moves nothing twice. Absent: it reaches nothing, or the sender didn't say. */
  reached: z.array(z.object(walkUse)).max(MAX_WALK_STATES).optional(),
}).refine(a => (a.kind === undefined ? a.use !== undefined : saidBefore(a.kind, a.use, a.value)) && (!a.order || (a.use !== undefined && a.order.seq === a.seq)));
export type WalkInteraction = z.infer<typeof walkInteractionSchema>;
/** Histories come in successive small messages; no silent prefix truncation. */
export const MAX_WALK_HISTORY = 4;
const historyPageSchema = z.object({
  serial: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  index: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  count: z.number().int().positive().max(Math.ceil(MAX_WALK_ACTIONS / MAX_WALK_HISTORY)),
}).refine(p => p.index < p.count);
export type WalkHistoryPage = z.infer<typeof historyPageSchema>;

/** Whether the older form has room for this. */
function saidBefore(kind: (typeof OLD_WALK_KINDS)[number], use: string | undefined, value: number): boolean {
  if (kind === "part") return use !== undefined && use.length <= 64 && Number.isInteger(value) && value >= 0 && value < 128;
  return kind === "door" ? value === 0 || value === 1 : value >= 32 && value <= 120;
}

/** A use as it goes to other walkers. `ofPart`: the part's own type says what it does, and wasn't given its use by an add-on. `reached`: where its signal left things; more than a message holds isn't said. */
export function walkUseMessage(use: { readonly id: string; readonly use: string; readonly value: number; readonly seq: number }, ofPart: boolean, reached: readonly WalkState[] = []): WalkInteraction {
  const kind = ofPart ? "part" : OLD_WALK_KINDS.find(k => k !== "part" && k === use.use);
  const told = reached.length > 0 && reached.length <= MAX_WALK_STATES ? { reached: [...reached] } : {};
  return kind !== undefined && saidBefore(kind, use.use, use.value) ? { kind, ...use, ...told } : { ...use, ...told };
}

/** The spot a walking person points at, scene metres. `seq` only grows, so hearing of one twice shows it once. */
const walkPointSchema = z.object({
  x: z.number().min(-1e8).max(1e8), y: z.number().min(-1e8).max(1e8), z: z.number().min(-1e8).max(1e8),
  seq: z.number().int().nonnegative(),
});
export type WalkPoint = z.infer<typeof walkPointSchema>;

/** The most one update of a round may take, and the most someone who doesn't run it may say about it. */
export const MAX_WALK_ROUND_CHARS = 32 * 1024;
export const MAX_WALK_ROUND_ASK_CHARS = 2 * 1024;
/**
 * A round that everyone in the walk is in: a saved game being played. The
 * server hands out who runs it, one person at a time (walk-leases.ts), and
 * passes on what only they say as `runs`. What is `said` is between the pages:
 * the server never reads it.
 */
const walkRoundSchema = z.object({
  /** What is being played: the saved view's id. */
  id: z.string().min(1).max(200),
  /** The sender runs it, or asks to. Without it, the one who had it lets go. */
  runs: z.literal(true).optional(),
  said: z.string().max(MAX_WALK_ROUND_CHARS),
}).refine((r) => r.runs || r.said.length <= MAX_WALK_ROUND_ASK_CHARS);
export type WalkRoundMessage = z.infer<typeof walkRoundSchema>;

const walkSpotSchema = z.object({ x: walkPointSchema.shape.x, y: walkPointSchema.shape.y, z: walkPointSchema.shape.z });
/** What someone climbing holds on to, scene metres: left hand, then right. A hand between holds has none. */
const walkClimbSchema = z.object({ hands: z.tuple([walkSpotSchema.nullable(), walkSpotSchema.nullable()]) });
export type WalkClimb = z.infer<typeof walkClimbSchema>;

/** Where someone's hand-held viewer is open: the spot in scene metres, and the way they look at it. Each page works out for itself what its own model has there. */
const walkInsideSchema = z.object({
  ...walkSpotSchema.shape,
  dx: z.number().min(-1).max(1), dy: z.number().min(-1).max(1), dz: z.number().min(-1).max(1),
}).refine(({ dx, dy, dz }) => Math.abs(Math.hypot(dx, dy, dz) - 1) < 0.01, "The way they look is one long");
export type WalkInside = z.infer<typeof walkInsideSchema>;

/** Clients and servers that share live 3D camera poses via presence (`activity.kind === "camera"`). */
export const CAMERA_POSE_PRESENCE_FEATURE = "presence:camera_pose";
/** Server-side coalescing tick for 3D camera pose broadcasts (10 Hz). */
export const CAMERA_POSE_FLUSH_MS = 100;
/** Default expiry for a shared 3D camera pose so disconnected or closed laptops don't leave ghosts (30 s). */
export const CAMERA_POSE_TTL_MS = 30_000;
/** Client-side keepalive cadence while a collaborator's 3D camera is still (15 s). */
export const CAMERA_POSE_HEARTBEAT_MS = 15_000;
/** Client-side rate limit when a collaborator's 3D camera is still (1 Hz). */
export const CAMERA_POSE_STILL_MS = 1_000;
/** Minimum camera position/target movement (world mm) before emitting a new pose. */
export const CAMERA_POSE_MOVE_DEADBAND_MM = 1;
/** Minimum viewing-direction change (degrees) before emitting a new pose. */
export const CAMERA_POSE_ANGLE_DEADBAND_DEG = 0.5;

const cameraVec3Schema = z.object({
  x: z.number().finite().min(-1e8).max(1e8),
  y: z.number().finite().min(-1e8).max(1e8),
  z: z.number().finite().min(-1e8).max(1e8),
});

/** Optional agent-side intent carried alongside a shared 3D camera pose. */
const cameraIntentSchema = z.object({
  phase: z.string().trim().min(1).max(40),
  summary: z.string().trim().min(1).max(200),
});

/**
 * A collaborator's live 3D camera pose (world mm, BCF-aligned eye/target/up/fov/clipping),
 * optionally carrying active level and agent intent/pending targets.
 */
export const cameraPresenceActivitySchema = z.object({
  kind: z.literal("camera"),
  position: cameraVec3Schema,
  target: cameraVec3Schema,
  fov: z.number().finite().min(5).max(150),
  up: cameraVec3Schema.optional(),
  level: z.string().trim().min(1).max(80).optional(),
  near: z.number().finite().positive().max(1e8).optional(),
  far: z.number().finite().positive().max(1e9).optional(),
  ttlMs: z.number().int().min(1000).max(120_000).optional(),
  intent: cameraIntentSchema.optional(),
  pendingTargets: z.array(z.string().min(1).max(200)).max(64).readonly().optional(),
}).refine(
  (c) => Math.hypot(c.target.x - c.position.x, c.target.y - c.position.y, c.target.z - c.position.z) > 1e-6,
  "Camera position and target must be distinct.",
).refine(
  (c) => c.near === undefined || c.far === undefined || c.far > c.near,
  "Camera far plane must exceed near plane.",
);
export type CameraPresenceActivity = z.infer<typeof cameraPresenceActivitySchema>;

/** Ephemeral activity: never persisted, never a model edit. */
export const presenceSchema = z.object({
  actor: actorSchema,
  activity: z.discriminatedUnion("kind", [
    // Older hubs strip this optional field and still understand ordinary idle presence.
    z.object({ kind: z.literal("idle"), walk: z.object({
      // Scene metres (east, up, south) at the feet, angles in radians.
      x: z.number().min(-1e8).max(1e8), y: z.number().min(-1e8).max(1e8), z: z.number().min(-1e8).max(1e8),
      yaw: z.number().min(-Math.PI).max(Math.PI), pitch: z.number().min(-Math.PI / 2).max(Math.PI / 2),
      eyeHeight: z.number().min(0.1).max(4),
      // Dressing. One this peer can't read costs the dressing, never the position.
      stance: z.enum(["crouch", "air"]).optional().catch(undefined),
      /** The part type this person wears, by id: never its shape. A reader whose model has no such type draws its own default. */
      avatar: z.string().min(1).max(200).optional().catch(undefined),
      action: walkInteractionSchema.refine((a) => a.elapsedMs === undefined).optional(),
      /** "Look at this", sent once. An older server or page drops it and shows nothing. */
      point: walkPointSchema.optional().catch(undefined),
      /** One that is too long or can't be read costs the round's update, never the position. */
      round: walkRoundSchema.optional().catch(undefined),
      /** Sent as a hand takes another hold, and now and then while they hang there; null once they are off. */
      climb: walkClimbSchema.nullable().optional().catch(undefined),
      /** Said in every pose while they hold the viewer up, so a pose without it closes theirs. An older server or page drops it and shows nothing. */
      inside: walkInsideSchema.optional().catch(undefined),
      /** Where everything used so far stands, sent when someone joins. A driver sends the one thing they drive each time. */
      states: z.array(walkStateSchema).max(MAX_WALK_STATES).optional(),
      /** Independent, already accepted actions for a late arrival. */
      /** Every capable pose says so, even when there is no history to send. Absent means use ordinary Walk. */
      orderedWalk: z.literal(true).optional().catch(undefined),
      history: z.array(walkInteractionSchema.refine((a) => a.order !== undefined)).max(MAX_WALK_HISTORY).optional().catch(undefined),
      historyPage: historyPageSchema.optional().catch(undefined),
      historyRequest: z.literal(true).optional().catch(undefined),
    }).optional() }),
    z.object({
      kind: z.literal("dragging_tap"),
      tapId: z.string(),
      s: z.number(),
      limited: z.boolean(),
      binding: z.string().nullable(),
    }),
    z.object({ kind: z.literal("working"), note: z.string().max(200) }),
    /** A soft lock: others see who is editing the note and can't start editing it (see note-locks). */
    z.object({ kind: z.literal("editing_note"), itemId: z.string().min(1).max(200), ownerId: z.string().min(1).max(200), ttlMs: z.number().int().min(1000).max(120000) }),
    /** Live 3D camera pose for collaborative 3D sessions (gated by `presence:camera_pose`). */
    cameraPresenceActivitySchema,
  ]),
});
export type Presence = z.infer<typeof presenceSchema>;

export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    actor: actorSchema,
    lastRevision: z.number().int().min(-1),
    /** Login token (e.g. a Supabase access token) for backends that authorize connections. */
    token: z.string().min(1).max(8192).optional(),
    modelId: z.string().min(1).max(200).optional(),
    /** The areas this person has loaded. Absent: the whole model. */
    interest: interestSchema.optional(),
    /** What this client reads (protocol-version.ts). Absent: version 1, no features. */
    protocol: protocolSchema.optional(),
  }),
  /** Change the loaded areas; the server sends only partitions not already covered. */
  z.object({ type: z.literal("interest"), interest: interestSchema }),
  z.object({ type: z.literal("command"), request: commandRequestSchema }),
  z.object({ type: z.literal("read_save_receipt"), idempotencyKey: commandRequestSchema.shape.idempotencyKey, commandDigest: z.string().regex(/^[0-9a-f]{16}$/) }),
  z.object({
    type: z.literal("heartbeat"),
    lastRevision: z.number().int().min(0),
    /** Client clock (epoch ms) when sent; echoed so the client can estimate its offset from the server clock. */
    sentAt: z.number().finite().optional(),
  }),
  z.object({ type: z.literal("sync"), fromRevision: z.number().int().min(0) }),
  z.object({ type: z.literal("presence"), presence: presenceSchema }),
  /** The meeting on this model (meetings/protocol.ts): never persisted, never a model edit. */
  meetingClientMessageSchema,
  /** An assistant hearing what its person asked for in a meeting (meetings/ask-agent.ts). */
  ...askClientMessageSchemas,
  /** What this session measured (regional sessions); the server logs it and shows totals on /metrics. */
  z.object({ type: z.literal("report"), report: z.lazy(() => sessionReportSchema) }),
  /** Schedule subscriptions and cell holds (schedules/protocol.ts). */
  ...scheduleClientMessageSchemas,
  /** Branches, saved versions and history reads (branches/protocol.ts). */
  ...branchClientMessageSchemas,
  /** Merging a branch into Main (merge/messages.ts). */
  ...mergeClientMessageSchemas,
  /** Quantity change between two revisions, or Main and this branch (delta/messages.ts). */
  quantityDeltaRequestSchema,
  /** Round 11 W11: copies with a purpose, compare, review, accept back (lineages/protocol.ts). */
  ...lineageClientMessageSchemas,
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

const percentilesSchema = z.object({
  count: z.number().int().min(0),
  p50: z.number().finite().nullable(),
  p95: z.number().finite().nullable(),
});
export type Percentiles = z.infer<typeof percentilesSchema>;

/**
 * One session's measurements. Times are milliseconds. `localPreview` is from
 * submitting an edit to the next painted frame; `commit` from sending an edit to
 * its saved answer; `remoteVisibility` from the server committing someone
 * else's edit to this browser receiving it (server clock, offset-corrected).
 */
export const sessionReportSchema = z.object({
  label: z.string().max(80).nullable(),
  clientSessionId: z.string().max(128),
  localPreview: percentilesSchema,
  commit: percentilesSchema,
  remoteVisibility: percentilesSchema,
  /** hello → welcome, per join (first join and every reconnect). */
  join: percentilesSchema,
  /** Round trip of the best heartbeat used for the clock offset, and the offset itself. */
  clockRttMs: z.number().finite().nullable(),
  clockOffsetMs: z.number().finite().nullable(),
  reconnects: z.number().int().min(0),
  environment: z.object({
    userAgent: z.string().max(400).nullable(),
    timeZone: z.string().max(80).nullable(),
    /** navigator.connection, where the browser offers it. */
    effectiveType: z.string().max(20).nullable(),
    downlinkMbps: z.number().finite().nullable(),
    networkRttMs: z.number().finite().nullable(),
    /** "warm" when the page itself came from the browser cache, "cold" when downloaded, null when unknown. */
    pageCache: z.enum(["cold", "warm"]).nullable(),
  }),
});
export type SessionReport = z.infer<typeof sessionReportSchema>;

export type WelcomeMessage = Extract<ServerMessage, { type: "welcome" }>;

/**
 * Server messages are produced by our own trusted code, so they are typed
 * rather than validated; clients still check revision continuity.
 */
export type ServerMessage =
  /** One piece of a large welcome, in order and with nothing between them: `text` of all `count` joined is the welcome message itself. */
  | { readonly type: "welcome_part"; readonly index: number; readonly count: number; readonly text: string }
  /** The model sliced to the connection's interest (whole model when it has none). */
  /**
   * `durableRevision`: everything up to it is in the database. With group
   * commit the model may run a few revisions ahead of it (edits shown to
   * people before their batch is written); see group-commit.ts.
   */
  /** `protocol`: what this server stores and forwards (absent from servers before round 5: version 1, no features). */
  /** `branch`: present when this session is on a branch (servers advertising `branches:sessions`). */
  /** `actor`: when the server canonicalized the connection's actor (e.g. an agent key), clients adopt it for edits and undo. */
  | { readonly type: "welcome"; readonly model: import("@permitzip/bim-kernel").ModelState; readonly interest?: Interest; readonly durableRevision?: number; readonly copyGeneration?: string; readonly protocol?: Protocol; readonly branch?: import("@permitzip/bim-kernel").BranchRef; readonly canWrite?: boolean; readonly canManage?: boolean; readonly actor?: import("@permitzip/bim-kernel").Actor }
  | { readonly type: "model_access"; readonly canWrite: boolean; readonly canManage?: boolean }
  /** `durable`: the server's durable revision when this was sent (may be below this changeset's). */
  | { readonly type: "changeset"; readonly changeset: import("@permitzip/bim-kernel").Changeset; readonly durable?: number }
  | { readonly type: "outcome"; readonly idempotencyKey: string; readonly outcome: import("./store").CommitOutcome; readonly savedSnapshot?: true }
  | { readonly type: "save_receipt"; readonly idempotencyKey: string; readonly outcome: import("./store").CommitOutcome | null }
  /** `serverTime` (epoch ms) and the echoed `sentAt` let the client estimate its clock offset. */
  | { readonly type: "head"; readonly revision: number; readonly serverTime?: number; readonly sentAt?: number; readonly durable?: number }
  /** Revision `revision` committed with nothing inside your areas: keeps every client's revision count contiguous. */
  | { readonly type: "advance"; readonly revision: number; readonly idempotencyKey: string; readonly committedAt?: string; readonly durable?: number }
  /**
   * Newly loaded partitions as of `revision`: elements and the connections
   * between them. Merged once the client's confirmed revision reaches it.
   */
  | {
      readonly type: "area";
      readonly revision: number;
      readonly interest: Interest;
      readonly elements: readonly BimElement[];
      readonly connections: readonly Connection[];
    }
  /** `guest`: let in by a link, under a name nobody checked. */
  | { readonly type: "presence"; readonly presence: Presence; readonly connectionId: string; readonly guest?: true }
  | { readonly type: "left"; readonly connectionId: string }
  | { readonly type: "denied"; readonly reason: string }
  /**
   * Your edit is NOT saved yet, and nothing was decided: the server could not
   * reach durable storage, or no longer owns the model. The client keeps the
   * edit and sends it again with the same key, so it is applied exactly once.
   */
  | { readonly type: "unsaved"; readonly idempotencyKey: string; readonly reason: UnsavedReason; readonly message: string }
  /** The server cannot read durable storage right now; what you see is the last saved state. */
  | { readonly type: "unavailable"; readonly message: string }
  /**
   * A message the server could not act on. `code` and `messageType` (round 5
   * on) say which: `unknown_message` is a type this server does not know (a
   * newer client), so the sender learns it was not acted on.
   */
  | { readonly type: "error"; readonly message: string; readonly code?: MessageErrorCode; readonly messageType?: string }
  | ScheduleServerMessage
  | BranchServerMessage
  /** Round 9: this session's branch was closed or merged (servers advertising `branches:state_broadcast`, to peers that read it). */
  | import("./branches/protocol").BranchStateMessage
  | MergeServerMessage
  | QuantityDeltaServerMessage
  /** Round 11 W11: answers to the lineage messages. */
  | LineageServerMessage
  /** The meeting on this model (servers advertising `presence:meetings`, to people whose page reads it). */
  | MeetingServerMessage
  | AskServerMessage;

export type UnsavedReason = "storage_unavailable" | "not_owner";

export type MessageErrorCode = "invalid_json" | "unknown_message" | "invalid_message";

export type ClientMessageRead =
  | { readonly ok: true; readonly message: ClientMessage }
  | { readonly ok: false; readonly code: MessageErrorCode; readonly messageType: string | null };

/** Every message type this server knows. */
export const KNOWN_CLIENT_TYPES: ReadonlySet<string> = new Set(
  clientMessageSchema.options.map((option) => option.shape.type.value),
);

/** Read one client message, saying why when it can't be acted on. */
export function readClientMessage(raw: string): ClientMessageRead {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    console.error("[bim-sync] client sent invalid JSON", err);
    return { ok: false, code: "invalid_json", messageType: null };
  }
  const messageType = typeof json === "object" && json !== null && "type" in json && typeof json.type === "string" ? json.type.slice(0, 100) : null;
  if (messageType === null || !KNOWN_CLIENT_TYPES.has(messageType)) {
    console.error("[bim-sync] client sent a message type this server does not know", { messageType });
    return { ok: false, code: "unknown_message", messageType };
  }
  const parsed = clientMessageSchema.safeParse(json);
  if (!parsed.success) {
    console.error("[bim-sync] client message failed validation", { messageType, issues: parsed.error.issues });
    return { ok: false, code: "invalid_message", messageType };
  }
  return { ok: true, message: parsed.data };
}

export function parseClientMessage(raw: string): ClientMessage | null {
  const read = readClientMessage(raw);
  return read.ok ? read.message : null;
}

/** The answer to a message that could not be acted on (never a silent drop). */
export function messageErrorReply(read: Extract<ClientMessageRead, { ok: false }>): Extract<ServerMessage, { type: "error" }> {
  const message =
    read.code === "unknown_message"
      ? `This model server does not understand "${read.messageType ?? "(no type)"}" messages yet, so nothing was done. Reload the page once the server is updated.`
      : read.code === "invalid_json"
        ? "Message not understood: it was not valid JSON, so nothing was done."
        : read.messageType === "command"
          ? "Message not understood: this model server can't read that edit (it may be older than this page), so it was not saved."
          : `Message not understood: the "${read.messageType ?? ""}" message was malformed, so nothing was done.`;
  return { type: "error", message, code: read.code, ...(read.messageType !== null ? { messageType: read.messageType } : {}) };
}

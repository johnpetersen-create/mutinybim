import { sentOf, type Actor, type BimElement, type Decided, type ModelState } from "@permitzip/bim-kernel";
import { readClientMessage, type ClientMessage, type Presence, type ServerMessage, type WalkInside, type WalkInteraction, type WalkRoundMessage, type WalkState } from "../protocol";
import type { Protocol } from "../protocol-version";
import type { MeetingAct } from "../meetings/protocol";

/**
 * People let in by a link the owner made: no account, a name they typed, and
 * only the walk and the meeting. This file is the whole of what one of them
 * may send and may be sent. Whatever isn't named here is refused, so a
 * message somebody adds later is refused too, until they decide otherwise.
 */

/** What a guest may send. */
export const GUEST_MAY_SEND = ["hello", "heartbeat", "presence", "meeting"] as const satisfies readonly ClientMessage["type"][];
/** What a guest may do in the meeting. Muting, removing, gathering and ending are for members. */
export const GUEST_MAY_DO = ["join", "leave", "flags", "signal", "chat"] as const satisfies readonly MeetingAct["kind"][];

export type GuestAct = Extract<MeetingAct, { kind: (typeof GUEST_MAY_DO)[number] }>;
const guestMayDo = (act: MeetingAct): act is GuestAct => (GUEST_MAY_DO as readonly string[]).includes(act.kind);

export type GuestClientMessage =
  | Extract<ClientMessage, { type: Exclude<(typeof GUEST_MAY_SEND)[number], "meeting"> }>
  | { readonly type: "meeting"; readonly act: GuestAct };

/** A voice note between two browsers is the longest thing a guest has to say. */
export const GUEST_MESSAGE_CHARS = 48 * 1024;
/** Things used, in one message from a guest: more than anyone uses in a walk, and little enough to pass on. */
export const GUEST_WALK_STATES = 64;

export type GuestServerMessage =
  /** Who the server says you are, at once. The building follows when it is made. */
  | { readonly type: "guest_welcome"; readonly actor: Actor; readonly protocol: Protocol }
  /** One piece of the building, in order: `data` of all `count` pieces is one gzipped `PlayCopyText` in base64. It replaces what you had. */
  | { readonly type: "play_copy"; readonly revision: number; readonly index: number; readonly count: number; readonly data: string }
  /** Somebody edited it. Only what a guest can see of that. */
  | { readonly type: "play_change"; readonly revision: number; readonly put: readonly BimElement[]; readonly removed: readonly string[] }
  | Extract<ServerMessage, { type: "presence" | "left" | "meeting" | "meeting_status" | "denied" | "unavailable" | "error" }>
  /** How long the link has left: once they are in, and whenever the host keeps it open longer. */
  | { readonly type: "guest_link"; readonly endsInMs: number }
  | { readonly type: "head"; readonly revision: number; readonly serverTime: number; readonly sentAt?: number };

/** The JSON inside `play_copy`. */
export interface PlayCopyText {
  readonly startViewId: string | null;
  readonly model: ModelState;
}

export type GuestRead = { readonly ok: true; readonly message: GuestClientMessage } | { readonly ok: false; readonly messageType: string | null };

type Walk = NonNullable<Extract<Presence["activity"], { kind: "idle" }>["walk"]>;
/** What people walking tell each other, to a guest and from one. A field added to a walk doesn't compile until somebody decides it here. */
const WALK: Decided<Walk> = { x: true, y: true, z: true, yaw: true, pitch: true, eyeHeight: true, stance: true, avatar: true, action: true, point: true, round: true, climb: true, inside: true, states: true, orderedWalk: true, history: true, historyPage: true, historyRequest: true };
const ACTION: Decided<WalkInteraction> = { id: true, kind: true, use: true, value: true, seq: true, reached: true, order: true, elapsedMs: true };
const STATE: Decided<WalkState> = { id: true, use: true, value: true, drive: true, ordered: true };
/** The server never reads what is said of a round. Every page checks it as anything else from outside. */
const ROUND: Decided<WalkRoundMessage> = { id: true, runs: true, said: true };
/** A spot and a way to look. What stands there each page reads from the copy it has. */
const INSIDE: Decided<WalkInside> = { x: true, y: true, z: true, dx: true, dy: true, dz: true };
const states = (from: readonly WalkState[]): WalkState[] => from.map((one) => sentOf(one, STATE));

/** The walk of an idle person, and nothing else they are doing. Null when they are doing something else. */
export function walkOnly({ activity }: Presence): Presence["activity"] | null {
  if (activity.kind !== "idle") return null;
  if (!activity.walk) return { kind: "idle" };
  const walk = sentOf(activity.walk, WALK);
  if (walk.action) {
    walk.action = sentOf(walk.action, ACTION);
    if (walk.action.reached) walk.action.reached = states(walk.action.reached);
  }
  if (walk.states) walk.states = states(walk.states);
  if (walk.history) walk.history = walk.history.map((action) => {
    const a = sentOf(action, ACTION);
    if (a.reached) a.reached = states(a.reached);
    return a;
  });
  if (walk.round) walk.round = sentOf(walk.round, ROUND);
  if (walk.inside) walk.inside = sentOf(walk.inside, INSIDE);
  return { kind: "idle", walk };
}

/** The same walk without a word about things guests don't have: what a member uses may be hidden from them. */
export function walkAmong(activity: Presence["activity"], has: (id: string) => boolean): Presence["activity"] {
  if (activity.kind !== "idle" || !activity.walk) return activity;
  const { action, states: stood, ...walk } = activity.walk;
  const kept = stood?.filter(({ id }) => has(id));
  return {
    kind: "idle",
    walk: {
      ...walk,
      ...(action && has(action.id) ? { action: action.reached ? { ...action, reached: action.reached.filter(({ id }) => has(id)) } : action } : {}),
      ...(kept?.length ? { states: kept } : {}),
    },
  };
}

/** A guest's own walk, with only so many things said about what they used. */
function guestPresence(presence: Presence): Presence | null {
  const activity = walkOnly(presence);
  if (!activity) return null;
  const walk = activity.kind === "idle" ? activity.walk : undefined;
  if (walk?.states) walk.states = walk.states.slice(0, GUEST_WALK_STATES);
  // Where a signal left the rest is only a hint: without it, people work that out for themselves.
  if ((walk?.action?.reached?.length ?? 0) > GUEST_WALK_STATES) delete walk?.action?.reached;
  return { actor: presence.actor, activity };
}

/** The one place anything from a guest comes in. */
export function readGuestMessage(raw: string): GuestRead {
  if (raw.length > GUEST_MESSAGE_CHARS) return { ok: false, messageType: null };
  const read = readClientMessage(raw);
  if (!read.ok) return { ok: false, messageType: null };
  const { message } = read;
  const refused: GuestRead = { ok: false, messageType: message.type };
  switch (message.type) {
    case "hello":
      // Who they are, which model and how much of it were decided when they were let in.
      return { ok: true, message: { type: "hello", actor: message.actor, lastRevision: message.lastRevision, ...(message.protocol ? { protocol: message.protocol } : {}) } };
    case "heartbeat":
      return { ok: true, message };
    case "presence": {
      const presence = guestPresence(message.presence);
      return presence ? { ok: true, message: { type: "presence", presence } } : refused;
    }
    case "meeting":
      return guestMayDo(message.act) ? { ok: true, message: { type: "meeting", act: message.act } } : refused;
    default:
      return refused;
  }
}

/** Why a guest is out, in the only words they are told it in. */
export const GUEST_OUT = {
  ended: "The host closed this link.",
  removed: "The host removed you.",
  expired: "This link has run out. Ask for a new one.",
  again: "You joined from somewhere else.",
} as const;
export type GuestOut = keyof typeof GUEST_OUT;

/** What the host that lets guests in gives the hub, and hears back from it. */
export interface GuestLink {
  /** Null requests the saved arrival or default model. An unavailable explicit view fails closed. */
  readonly startViewId: string | null;
  /** The meeting's host took this one out. Nothing is left of them here but their connection. */
  removed(connectionId: string): void;
  /** This branch was merged or closed. */
  closed(): void;
  /** How long the link has left. */
  endsInMs(): number;
}

export const GUEST_UNAVAILABLE = "The building can't be read right now. You still see it as it was.";
export const GUEST_NOT_UNDERSTOOD = "Guests can't do that, so nothing was done.";

/** A member's name as guests see it: some hosts show an email address where there is no name. */
export function nameForGuests(name: string): string {
  return name.split("@")[0]?.trim() || "Team member";
}


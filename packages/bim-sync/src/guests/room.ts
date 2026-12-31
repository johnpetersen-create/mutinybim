import { sentOf, type Actor, type Decided } from "@permitzip/bim-kernel";
import { Budget } from "../budget";
import type { ConnectionPrincipal, HubConnection } from "../hub";
import type { MeetingEvent, MeetingPerson, MeetingServerMessage } from "../meetings/protocol";
import type { Presence, ServerMessage } from "../protocol";
import type { Protocol } from "../protocol-version";
import { GuestsClosed, PlayCopies, type PlayCopiesPort } from "./play-copies";
import { GUEST_NOT_UNDERSTOOD, GUEST_OUT, GUEST_UNAVAILABLE, nameForGuests, readGuestMessage, walkAmong, walkOnly, type GuestAct, type GuestOut, type GuestServerMessage } from "./protocol";

/** What guests share with everyone else on the model: the walk and the meeting. Nothing else of the hub is within reach here. */
export interface GuestRoomPort extends Pick<PlayCopiesPort, "head"> {
  readonly protocol: Protocol;
  walk(id: string, presence: Presence): void | Promise<void>;
  meet(id: string, act: GuestAct): void;
  meetingStatus(): MeetingServerMessage;
  /** How long the link that let them in has left. */
  endsInMs(): number;
  bytesOut(length: number): void;
}

/** Someone walking sends about twelve poses a second. A guest gets twice that, and what is over is dropped. */
const budgets = (now: number) => ({ any: new Budget(460, 65, now), poses: new Budget(60, 25, now), others: new Budget(400, 40, now) });

/** Past this much unsent, a guest's line isn't keeping up. */
const BEHIND_BYTES = 1024 * 1024;
/** Past this much, edits stop being queued for them: once their line catches up they get the building as it is then. */
const STALE_BYTES = 4 * BEHIND_BYTES;
const TRY_AGAIN_MS = 5_000;

interface Guest {
  readonly conn: HubConnection;
  readonly actor: Actor;
  readonly spent: ReturnType<typeof budgets>;
  /** They said hello, so they may be told things. */
  greeted: boolean;
  /** They have the building, so they can be told what changed in it. */
  ready: boolean;
  /** Being sent it now. */
  sending: boolean;
  /** Not before this, when it couldn't be made. */
  againAt: number;
}

const waiting = ({ conn }: Guest): number => conn.waitingBytes?.() ?? 0;

/** An account's id means nothing to a guest and could be looked up elsewhere. The connection says who is who. */
function presenceForGuests({ presence, connectionId, guest }: Extract<ServerMessage, { type: "presence" }>, has: (id: string) => boolean): GuestServerMessage | null {
  const activity = walkOnly(presence);
  return activity && {
    type: "presence", connectionId, ...(guest ? { guest } : {}),
    presence: { actor: { id: connectionId, kind: "human", name: nameForGuests(presence.actor.name) }, activity: walkAmong(activity, has) },
  };
}

type EventOf<K extends MeetingEvent["kind"]> = Extract<MeetingEvent, { readonly kind: K }>;
const PERSON: Decided<MeetingPerson> = { id: true, actorId: false, name: false, guest: true, muted: true, talking: true, voice: true };
/** Everything the meeting says to a guest in it. The room itself never tells anyone what is only a member's to know. */
const EVENTS: { readonly [K in MeetingEvent["kind"]]: Decided<EventOf<K>> | null } = {
  state: { kind: true, you: true, host: true, startedAt: true, people: false, canEnd: true, voiceKey: true },
  key: { kind: true, voiceKey: true },
  person: { kind: true, person: false, was: true },
  gone: { kind: true, id: true },
  host: { kind: true, id: true },
  signal: { kind: true, from: true, data: true },
  chat: { kind: true, from: true, text: true },
  estimate: { kind: true, estimate: true },
  muted: { kind: true },
  gather: { kind: true, to: true },
  over: { kind: true, reason: true },
  refused: { kind: true, act: true, message: true },
  // What members ask their assistants for can name what a guest may not see.
  asks: null,
  ask_change: null,
};
const personForGuests = (p: MeetingPerson): MeetingPerson => ({ ...sentOf(p, PERSON), actorId: p.id, name: nameForGuests(p.name) });

function meetingForGuests(message: MeetingServerMessage): MeetingServerMessage | null {
  if (message.type !== "meeting") return { type: "meeting_status", people: message.people };
  const { event } = message;
  const fields = EVENTS[event.kind] as Decided<MeetingEvent> | null;
  if (!fields) return null;
  const sent = sentOf<MeetingEvent>(event, fields);
  if (event.kind === "state") return { type: "meeting", event: { ...sent, people: event.people.map(personForGuests) } as EventOf<"state"> };
  return { type: "meeting", event: event.kind === "person" ? { ...sent, person: personForGuests(event.person) } as EventOf<"person"> : sent };
}

/**
 * The guests on one open model. They are kept apart from its members, so
 * nothing the hub sends to "everyone" can reach them: a guest is only ever
 * sent what this file sends, and all of it is a `GuestServerMessage`.
 */
export class GuestRoom {
  private readonly guests = new Map<string, Guest>();
  readonly copies: PlayCopies;

  constructor(private readonly port: GuestRoomPort) {
    this.copies = new PlayCopies({
      head: port.head,
      changed: (text) => {
        for (const guest of this.guests.values()) {
          if (!guest.ready) continue;
          if (waiting(guest) > STALE_BYTES) guest.ready = false;
          else this.write(guest, text);
        }
      },
      replaced: () => {
        for (const guest of this.guests.values()) {
          if (!guest.greeted) continue;
          guest.ready = false;
          if (waiting(guest) <= STALE_BYTES) void this.sendBuilding(guest);
        }
      },
    });
  }

  has(id: string): boolean {
    return this.guests.has(id);
  }

  get size(): number {
    return this.guests.size;
  }

  ids(): IterableIterator<string> {
    return this.guests.keys();
  }

  connection(id: string): HubConnection | undefined {
    return this.guests.get(id)?.conn;
  }

  actorOf(id: string): Actor | undefined {
    return this.guests.get(id)?.actor;
  }

  /** Let someone in. Who they are comes from the server that did, never from them. */
  join(conn: HubConnection, principal: ConnectionPrincipal): void {
    const name = principal.displayName?.trim().slice(0, 80) || "Guest";
    this.guests.set(conn.id, { conn, actor: { id: principal.actorId, kind: "human", name }, spent: budgets(Date.now()), greeted: false, ready: false, sending: false, againAt: 0 });
  }

  leave(id: string): void {
    this.guests.delete(id);
  }

  /** Say why, then nothing more. The host closes the connection. */
  putOut(id: string, why: GuestOut): void {
    const guest = this.guests.get(id);
    if (!guest) return;
    this.tell(guest, { type: "denied", reason: GUEST_OUT[why] });
    this.guests.delete(id);
  }

  async handle(conn: HubConnection, raw: string): Promise<void> {
    const guest = this.guests.get(conn.id);
    if (!guest) return;
    const now = Date.now();
    // Counted before it is read, so a flood costs nothing to turn away.
    if (!guest.spent.any.take(now)) return;
    this.catchUp(guest, now);
    const read = readGuestMessage(raw);
    if (read.ok && read.message.type === "presence") {
      if (guest.greeted && guest.spent.poses.take(now)) return this.port.walk(conn.id, { ...read.message.presence, actor: guest.actor });
      return;
    }
    if (!guest.spent.others.take(now)) return;
    if (!read.ok) return this.tell(guest, { type: "error", message: GUEST_NOT_UNDERSTOOD });
    const { message } = read;
    if (message.type === "hello") {
      if (guest.greeted) return;
      guest.greeted = true;
      this.tell(guest, { type: "guest_welcome", actor: guest.actor, protocol: this.port.protocol });
      this.tell(guest, this.port.meetingStatus());
      this.tellLeft(guest);
      await this.sendBuilding(guest);
      return;
    }
    if (!guest.greeted) return;
    if (message.type === "meeting") return this.port.meet(conn.id, message.act);
    if (message.type !== "heartbeat") return;
    this.tell(guest, { type: "head", revision: (await this.port.head()).revision, serverTime: now, ...(message.sentAt !== undefined ? { sentAt: message.sentAt } : {}) });
  }

  /** Someone whose line fell behind, and has caught up: their building is out of date, so it is sent whole. */
  private catchUp(guest: Guest, now: number): void {
    if (guest.greeted && !guest.ready && !guest.sending && now >= guest.againAt && waiting(guest) === 0) void this.sendBuilding(guest);
  }

  private async sendBuilding(guest: Guest): Promise<void> {
    guest.sending = true;
    try {
      const { pieces, since } = await this.copies.current();
      if (guest.ready) return;
      for (const text of pieces) this.write(guest, text);
      for (const text of since) this.write(guest, text);
      guest.ready = true;
    } catch (err) {
      if (err instanceof GuestsClosed) return;
      console.error("[bim-sync] couldn't make the guests' copy of the building", { err });
      guest.againAt = Date.now() + TRY_AGAIN_MS;
      this.tell(guest, { type: "unavailable", message: GUEST_UNAVAILABLE });
    } finally {
      guest.sending = false;
    }
  }

  /** The link has a new end. */
  kept(): void {
    for (const guest of this.guests.values()) if (guest.greeted) this.tellLeft(guest);
  }

  private tellLeft(guest: Guest): void {
    this.tell(guest, { type: "guest_link", endsInMs: this.port.endsInMs() });
  }

  unavailable(id: string): void {
    const guest = this.guests.get(id);
    if (guest) this.tell(guest, { type: "unavailable", message: GUEST_UNAVAILABLE });
  }

  /** What the walk or the meeting says to one guest. */
  pass(id: string, message: Extract<ServerMessage, { type: "presence" | "left" }> | MeetingServerMessage): void {
    const guest = this.guests.get(id);
    if (!guest?.greeted) return;
    // The next position says it all again.
    if (message.type === "presence" && waiting(guest) > BEHIND_BYTES) return;
    const told = message.type === "presence" ? presenceForGuests(message, (one) => this.copies.has(one)) : message.type === "left" ? { type: message.type, connectionId: message.connectionId } : meetingForGuests(message);
    if (told) this.tell(guest, told);
  }

  private tell(guest: Guest, message: GuestServerMessage): void {
    this.write(guest, JSON.stringify(message));
  }

  private write(guest: Guest, text: string): void {
    // They left while this was being made.
    if (this.guests.get(guest.conn.id) !== guest) return;
    this.port.bytesOut(text.length);
    guest.conn.send(text);
  }
}

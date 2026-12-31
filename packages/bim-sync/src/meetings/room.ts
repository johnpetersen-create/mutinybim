import { Budget } from "../budget";
import { MEETING_MAX_GUESTS, MEETING_MAX_PEOPLE, type MeetingAct, type MeetingEvent, type MeetingKey, type MeetingOver, type MeetingPerson, type MeetingServerMessage } from "./protocol";

/** Who a connection is, decided by the server: its sign-in, or a guest it let in. Never by the browser. */
export interface MeetingActor {
  /** The account, or the id the server gave this guest. */
  readonly actorId: string;
  readonly name: string;
  /** False on a local server without sign-in, where every tab can be the same made-up person. */
  readonly verified: boolean;
  /** Manages the model, so may end a meeting on it. */
  readonly manages: boolean;
  /**
   * Someone the server let in without an account, under the name they typed. A guest needs no model
   * connection, only a connection id the port can send to. They join a meeting that is on, never host it,
   * and don't keep it going once every member has left.
   */
  readonly guest?: boolean;
}

export interface MeetingPort {
  send(connectionId: string, message: MeetingServerMessage): void;
  /** Tell everyone with the model open. */
  announce(message: MeetingServerMessage): void;
  /** This connection isn't keeping up, so skip what can be sent again. */
  behind(connectionId: string): boolean;
  /** The host took this person out. */
  removed?(connectionId: string): void;
  now(): number;
  /** Someone came or went, or their page started over. */
  moved?(): void;
  /** False: no voice on this server. People still meet, chat, follow and gather. */
  voice(): boolean;
}

/** Handled beside the meeting (asks.ts). */
type RoomAct = Exclude<MeetingAct, { kind: "ask" | "withdraw" }>;

interface Member extends MeetingPerson {
  readonly verified: boolean;
}

interface Live {
  readonly startedAt: number;
  /** The account that started it: host again when they come back. */
  readonly starter: string;
  /** In the order they joined, which is the order hosting passes on. */
  readonly people: Map<string, Member>;
  host: string;
  /** Accounts the host took out. They stay out until this meeting ends. */
  readonly removed: Set<string>;
  /** Held here and by the people in, and written nowhere. */
  voiceKey: MeetingKey | null;
}

/** Joining a full meeting sends about 110 notes and 90 KB, so each limit holds two full rounds. */
const budgets = (now: number) => ({
  notes: new Budget(300, 30, now),
  noteBytes: new Budget(512 * 1024, 32 * 1024, now),
  chat: new Budget(5, 1, now),
  acts: new Budget(20, 10, now),
});

const HOST_ONLY = "Only the host can do that.";

/**
 * The meeting on one open model. It lives in memory beside the connections, never in the model, and is
 * gone when the last person leaves. Every message costs at most one send per member. Only a change in
 * how many are in goes to everyone with the model open.
 */
export class MeetingRoom {
  private live: Live | null = null;
  private readonly spent = new Map<string, ReturnType<typeof budgets>>();

  constructor(private readonly port: MeetingPort) {}

  /** How many are in (0: no meeting). */
  people(): number {
    return this.live?.people.size ?? 0;
  }

  has(id: string): boolean {
    return this.live?.people.has(id) ?? false;
  }

  members(): Iterable<MeetingPerson & { readonly verified: boolean }> {
    return this.live?.people.values() ?? [];
  }

  member(id: string): (MeetingPerson & { readonly verified: boolean }) | null {
    return this.live?.people.get(id) ?? null;
  }

  status(): MeetingServerMessage {
    return { type: "meeting_status", people: this.people() };
  }

  handle(id: string, actor: MeetingActor, act: RoomAct): void {
    const now = this.port.now();
    let spent = this.spent.get(id);
    if (!spent) this.spent.set(id, spent = budgets(now));
    if (act.kind === "signal") return this.signal(id, act, spent, now);
    if (act.kind === "chat") {
      if (!this.live?.people.has(id)) return this.refuse(id, act, "You aren't in the meeting.");
      if (!spent.chat.take(now)) return this.refuse(id, act, "That's a lot of messages. Wait a moment, then send it again.");
      for (const to of this.live.people.keys()) if (!this.port.behind(to)) this.tell(to, { kind: "chat", from: id, text: act.text });
      return;
    }
    if (act.kind === "leave") return this.drop(id, "left");
    if (!spent.acts.take(now)) return this.refuse(id, act, "Too many requests. Wait a moment, then try again.");
    if (act.kind === "join") return this.join(id, actor, act.start, now);
    const live = this.live;
    if (!live) return this.refuse(id, act, "No meeting is on.");
    if (act.kind === "end") {
      if (live.host !== id && (actor.guest || !actor.manages)) return this.refuse(id, act, HOST_ONLY);
      return this.end(live);
    }
    const me = live.people.get(id);
    if (!me) return this.refuse(id, act, "You aren't in the meeting.");
    if (act.kind === "flags") {
      return this.change(live, me, { muted: act.muted, talking: act.talking && !act.muted });
    }
    if (live.host !== id) return this.refuse(id, act, HOST_ONLY);
    if (act.kind === "estimate") {
      // The host deliberately shares with the people here now. A late arrival
      // needs a new share. No replay, room history, model write or public link.
      if (actor.guest) return this.refuse(id, act, HOST_ONLY);
      for (const to of live.people.keys()) this.tell(to, {kind:"estimate", estimate:act.estimate});
      return;
    }
    if (act.kind === "gather") {
      for (const to of live.people.keys()) if (to !== id) this.tell(to, { kind: "gather", to: id });
      return;
    }
    const them = live.people.get(act.id);
    if (!them || act.id === id) return this.refuse(id, act, "They already left.");
    if (act.kind === "mute") {
      this.tell(them.id, { kind: "muted" });
      return this.change(live, them, { muted: true, talking: false });
    }
    if (them.verified) live.removed.add(them.actorId);
    this.drop(them.id, "removed");
    this.port.removed?.(them.id);
  }

  /** The connection closed or lost its access. It hears nothing more about the meeting. */
  gone(id: string, reason: MeetingOver = "left"): void {
    this.drop(id, reason);
    this.spent.delete(id);
  }

  private join(id: string, actor: MeetingActor, start: boolean, now: number): void {
    let live = this.live;
    if (!live) {
      if (!start || actor.guest) return this.tell(id, { kind: "over", reason: "ended" });
      live = this.live = { startedAt: now, starter: actor.actorId, people: new Map(), host: id, removed: new Set(), voiceKey: this.port.voice() ? nextKey(0) : null };
    }
    const again = live.people.get(id);
    if (again) {
      // Their page starts its voice over, and its frame counter with it, so its voice needs a new name too.
      const renamed = { ...again, voice: crypto.randomUUID() };
      live.people.set(id, renamed);
      for (const to of live.people.keys()) this.tell(to, to === id ? this.state(live, id, actor) : { kind: "person", person: wire(renamed) });
      this.port.moved?.();
      return;
    }
    if (actor.verified && live.removed.has(actor.actorId)) {
      return this.refuse(id, { kind: "join" }, "The host removed you from this meeting.");
    }
    // The same account on another tab or device takes its own place over, so nobody hears themselves.
    const before = actor.verified ? [...live.people.values()].find((p) => p.actorId === actor.actorId) : undefined;
    if (!before && live.people.size >= MEETING_MAX_PEOPLE) {
      return this.refuse(id, { kind: "join" }, `This meeting is full. It holds ${MEETING_MAX_PEOPLE} people.`);
    }
    if (actor.guest && [...live.people.values()].filter((p) => p.guest).length >= MEETING_MAX_GUESTS) {
      return this.refuse(id, { kind: "join" }, `All ${MEETING_MAX_GUESTS} places for guests are taken. You can still walk and play, and join when somebody leaves.`);
    }
    const person: Member = { id, actorId: actor.actorId, name: actor.name, muted: true, talking: false, voice: crypto.randomUUID(), verified: actor.verified, ...(actor.guest ? { guest: true } : {}) };
    live.people.set(id, person);
    if (before) {
      live.people.delete(before.id);
      if (live.host === before.id) live.host = id;
      this.tell(before.id, { kind: "over", reason: "moved" });
      this.rekey(live, id);
    }
    if (actor.verified && actor.actorId === live.starter) live.host = id;
    this.tell(id, this.state(live, id, actor));
    for (const to of live.people.keys()) {
      if (to === id) continue;
      this.tell(to, { kind: "person", person: wire(person), ...(before ? { was: before.id } : {}) });
      if (before) this.tell(to, { kind: "gone", id: before.id });
      if (live.host === id) this.tell(to, { kind: "host", id });
    }
    if (!before) this.port.announce(this.status());
    this.port.moved?.();
  }

  private state(live: Live, you: string, actor: MeetingActor): MeetingEvent {
    return { kind: "state", you, host: live.host, startedAt: live.startedAt, people: [...live.people.values()].map(wire), canEnd: actor.manages && !actor.guest, ...(live.voiceKey ? { voiceKey: live.voiceKey } : {}) };
  }

  private drop(id: string, reason: MeetingOver): void {
    const live = this.live;
    if (!live?.people.delete(id)) return;
    this.tell(id, { kind: "over", reason });
    const next = [...live.people.values()].find((p) => !p.guest)?.id;
    if (next === undefined) return this.end(live);
    // The member who has been here longest hosts next.
    const passed = live.host === id;
    if (passed) live.host = next;
    this.rekey(live);
    for (const to of live.people.keys()) {
      this.tell(to, { kind: "gone", id });
      if (passed) this.tell(to, { kind: "host", id: next });
    }
    this.port.announce(this.status());
    this.port.moved?.();
  }

  /** Somebody is out, so whoever is still in gets a key they never had. `except` gets it with their state. */
  private rekey(live: Live, except?: string): void {
    if (!live.voiceKey) return;
    live.voiceKey = nextKey(live.voiceKey.epoch);
    for (const to of live.people.keys()) if (to !== except) this.tell(to, { kind: "key", voiceKey: live.voiceKey });
  }

  private end(live: Live): void {
    this.live = null;
    for (const id of live.people.keys()) this.tell(id, { kind: "over", reason: "ended" });
    this.port.announce(this.status());
    this.port.moved?.();
  }

  private change(live: Live, person: Member, next: Partial<Pick<MeetingPerson, "muted" | "talking">>): void {
    const changed = { ...person, ...next };
    if (changed.muted === person.muted && changed.talking === person.talking) return;
    live.people.set(person.id, changed);
    for (const to of live.people.keys()) this.tell(to, { kind: "person", person: wire(changed) });
  }

  /** Only between two people who are both in now. A dropped note costs one automatic retry in the browser. */
  private signal(id: string, act: Extract<MeetingAct, { kind: "signal" }>, spent: ReturnType<typeof budgets>, now: number): void {
    const people = this.live?.people;
    if (!this.port.voice() || act.to === id || !people?.has(id) || !people.has(act.to) || this.port.behind(act.to)) return;
    const size = act.data.type === "ice" ? act.data.candidate.candidate.length : "sdp" in act.data ? act.data.sdp.length : 0;
    if (!spent.notes.take(now) || !spent.noteBytes.take(now, size)) {
      return this.refuse(id, act, "Too many connection messages. Voice will try again shortly.");
    }
    this.tell(act.to, { kind: "signal", from: id, data: act.data });
  }

  private refuse(id: string, act: { readonly kind: string }, message: string): void {
    this.tell(id, { kind: "refused", act: act.kind, message });
  }

  private tell(id: string, event: MeetingEvent): void {
    this.port.send(id, { type: "meeting", event });
  }
}

function nextKey(after: number): MeetingKey {
  return { epoch: after + 1, key: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))) };
}

function wire({ verified: _, ...person }: Member): MeetingPerson {
  return person;
}

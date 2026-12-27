import { Budget } from "../budget";
import type { Actor, Changeset, Command } from "@permitzip/bim-kernel";
import type { AskClientMessage, AskServerMessage, HeardAsk } from "./ask-agent";
import { ASK_DRAWN_CHARS, ASK_DRAWN_ELEMENTS, type AskChange, type AskPlace, type MeetingAsk } from "./ask-protocol";
import type { MeetingAct, MeetingEvent } from "./protocol";

/** An approval on the hosted app lasts this long, so a request does too. */
const KEPT_MS = 30 * 60_000;
/** Given out this often without a change coming back, a request is over. */
const TRIES = 2;

/** What an approval would save. Every report of a ready change makes a new one, so what is worked out for an older one is dropped. */
interface Proposal {
  readonly command: Command;
  /** The assistant that would save it. */
  readonly actor: Actor;
  /** What it would change. Null when it can't be saved on the model as it is now, absent until that is known. */
  changeset?: Changeset | null;
}

interface Open {
  readonly id: string;
  /** Whose assistant hears it: that account, or null for someone the server can't name. */
  readonly hearer: string | null;
  readonly text: string;
  readonly place?: AskPlace;
  readonly askedAt: number;
  state: "waiting" | "working" | "ready" | "stopped";
  change?: string;
  /** Where the app waits for its person to approve that. */
  approval?: string;
  given: number;
  /** The run of the assistant that has it. Another assistant of theirs is not told of it. */
  taker?: string;
  /** What names the result it brought, so an answer about another one isn't taken for it. */
  result?: string;
  proposal?: Proposal;
  /** Being worked out now: what was saved meanwhile, or null when nothing is. One at a time, however often it is asked for. */
  working: Changeset[] | null;
  /** The connections that have its present proposal. */
  readonly drawnFor: Set<string>;
}

interface Listener {
  readonly connectionId: string;
  readonly run: string;
  answer(asks: readonly HeardAsk[], replaced?: true): void;
}

/** Someone in the meeting now: the connection it knows them by, and their account. */
export interface AskPerson {
  readonly id: string;
  readonly actorId: string;
  /** The server knows this account. False on a local server without sign-in. */
  readonly verified: boolean;
  readonly guest?: boolean;
}

export interface AskPort {
  people(): Iterable<AskPerson>;
  send(connectionId: string, event: MeetingEvent): void;
  /** A changeset as this connection would be sent it if it were saved, or null when nothing of it is theirs to see. */
  asSeenBy(connectionId: string, changeset: Changeset): Pick<Changeset, "elements" | "removedIds"> | null;
  /** What a command would change if it were saved now, or null when it can't be. Saves nothing. */
  plan(id: string, command: Command, actor: Actor): Promise<Changeset | null>;
  now(): number;
}

/**
 * What people in a meeting asked their own assistants for. It is held in memory, never in the model, and
 * is no permission for anything: the change goes through the same preview and approval as any other.
 *
 * An assistant is told of its own person's requests only. `hearer` is that account, or null on a local
 * server without sign-in, where nobody has one.
 */
export class AskBook {
  private readonly open = new Map<string, Open>();
  private readonly listeners = new Map<string | null, Listener & { readonly timer: ReturnType<typeof setTimeout> }>();
  private readonly spent = new Map<string, Budget>();
  private shown = false;
  private forgets: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly port: AskPort) {}

  /** What a person in the meeting said. The hub has checked that they are in it and may edit. */
  act(person: AskPerson, act: Extract<MeetingAct, { kind: "ask" | "withdraw" }>): string | null {
    const now = this.port.now();
    if (act.kind === "withdraw") {
      if (this.open.delete(person.actorId)) this.show();
      return null;
    }
    let spent = this.spent.get(person.actorId);
    if (!spent) this.spent.set(person.actorId, spent = new Budget(5, 0.2, now));
    if (!spent.take(now)) return "That's a lot of requests. Wait a moment, then ask again.";
    const hearer = person.verified ? person.actorId : null;
    this.open.set(person.actorId, { id: crypto.randomUUID(), hearer, text: act.text, ...(act.place ? { place: act.place } : {}), askedAt: now, state: "waiting", given: 0, working: null, drawnFor: new Set() });
    const listener = this.listeners.get(hearer);
    if (listener) {
      this.listeners.delete(hearer);
      clearTimeout(listener.timer);
      listener.answer(this.give(hearer, listener.run));
    }
    this.show();
    return null;
  }

  /** An assistant asks what its person wants, or says how it is going. `run` stays the same over its connections. */
  handle(connectionId: string, run: string, hearer: string | null, msg: AskClientMessage, send: (message: AskServerMessage) => void, editor?: Actor): void {
    this.forgetOld();
    const { requestId } = msg;
    if (msg.type === "ask_approval") {
      const ask = this.asksOf(hearer).find((a) => this.brought(a, run, msg.result));
      if (ask && ask.approval !== msg.at) {
        ask.approval = msg.at;
        this.show();
      }
      return send({ type: "ask_reported", requestId, open: ask !== undefined });
    }
    if (msg.type === "ask_report") {
      const ask = this.asksOf(hearer).find((a) => msg.id === undefined
        ? this.brought(a, run, msg.result)
        : a.id === msg.id && (a.taker === undefined || a.taker === run));
      if (ask) {
        ask.state = msg.state;
        ask.taker = run;
        if (msg.change === undefined) delete ask.change;
        else ask.change = msg.change;
        if (msg.result === undefined) delete ask.result;
        else ask.result = msg.result;
        delete ask.approval;
        delete ask.proposal;
        ask.drawnFor.clear();
        this.show();
        if (editor && msg.id && msg.command && msg.state === "ready") this.propose(ask.id, msg.command, editor);
      }
      return send({ type: "ask_reported", requestId, open: ask !== undefined });
    }
    // It listens again, so it is done with the change it brought: that was kept or dropped where they approve it.
    const done = this.end((ask) => ask.hearer === hearer && ask.state === "ready" && ask.taker === run);
    const answer = (asks: readonly HeardAsk[], replaced?: true) => send({ type: "asks_heard", requestId, asks, ...(replaced ? { replaced } : {}) });
    const asks = this.give(hearer, run);
    if (done || asks.length > 0) this.show();
    if (asks.length > 0 || msg.waitMs === 0) return answer(asks);
    // One call waits for each person. A newer one takes over, and the older is told so: two assistants that both
    // listened again at once would go on ending each other's calls.
    const before = this.listeners.get(hearer);
    if (before) {
      clearTimeout(before.timer);
      before.answer([], true);
    }
    const timer = setTimeout(() => {
      this.listeners.delete(hearer);
      answer([]);
    }, msg.waitMs);
    this.listeners.set(hearer, { connectionId, run, answer, timer });
  }

  /** An assistant's change was saved here. Only its own matching requests are over. */
  landed(run: string, hearer: string | null, change: string): void {
    if (this.end((ask) => ask.hearer === hearer && ask.state === "ready" && ask.taker === run && ask.change === change)) this.show();
  }

  /** Whether this assistant's person still wants what they asked for. */
  wants(hearer: string | null, id: string): boolean {
    return this.asksOf(hearer).some((ask) => ask.id === id);
  }

  /** Show what a ready change would do, worked out on the model as it is now. */
  propose(id: string, command: Command, actor: Actor): void {
    const ask = [...this.open.values()].find((a) => a.id === id);
    if (ask?.state !== "ready") return;
    ask.proposal = { command, actor };
    void this.workOut(ask);
  }

  /** One plan at a time for each request. What came in meanwhile is planned once, after it. */
  private async workOut(ask: Open): Promise<void> {
    if (ask.working) return;
    try {
      while (ask.proposal && this.wants(ask.hearer, ask.id)) {
        const { proposal } = ask;
        const saved: Changeset[] = ask.working = [];
        const changeset = await this.port.plan(ask.id, proposal.command, proposal.actor);
        // It brought something else meanwhile, or none of it is wanted any more.
        if (ask.proposal !== proposal) continue;
        proposal.changeset = changeset;
        ask.drawnFor.clear();
        this.show();
        if (!saved.some((cs) => touches(cs, changeset))) return;
      }
    } finally {
      ask.working = null;
    }
  }

  /** Somebody saved an edit. The changes in view that it touches are worked out again. The rest stay as they are. */
  saved(changeset: Changeset): void {
    for (const ask of this.open.values()) {
      if (ask.working) ask.working.push(changeset);
      else if (touches(changeset, ask.proposal?.changeset)) void this.workOut(ask);
    }
  }

  /** The connection closed. A request stays open: its person may be back in a second. */
  gone(connectionId: string): void {
    for (const [hearer, listener] of this.listeners) {
      if (listener.connectionId !== connectionId) continue;
      clearTimeout(listener.timer);
      this.listeners.delete(hearer);
    }
  }

  /** Tell everyone signed in to the meeting what is open. Also for when somebody joins or leaves. A request can name what a guest may not see, so they hear nothing of it. */
  show(): void {
    this.forgetOld();
    const people = [...this.port.people()].filter((p) => !p.guest);
    // When the asker leaves, everyone drops the drawing along with the request.
    for (const [actorId, ask] of this.open) {
      if (ask.drawnFor.size && !people.some((p) => p.actorId === actorId)) ask.drawnFor.clear();
    }
    const asks = people.flatMap((p) => {
      const ask = this.open.get(p.actorId);
      return ask ? [{ ask, from: p.id, actorId: p.actorId }] : [];
    });
    if (asks.length === 0 && !this.shown) return;
    this.shown = asks.length > 0;
    for (const { id, actorId } of people) this.port.send(id, { kind: "asks", asks: asks.map(({ ask, from, actorId: whose }) => seen(ask, from, whose === actorId)) });
    for (const { ask } of asks) {
      for (const gone of ask.drawnFor) if (!people.some((p) => p.id === gone)) ask.drawnFor.delete(gone);
      const changeset = ask.proposal?.changeset;
      if (changeset === undefined) continue;
      for (const { id } of people) {
        if (ask.drawnFor.has(id)) continue;
        ask.drawnFor.add(id);
        this.sendChange(id, ask.id, changeset);
      }
    }
  }

  /** This connection changed which part of the building it sees. Only refresh drawings it already received. */
  refreshDrawings(id: string): void {
    for (const ask of this.open.values()) {
      const changeset = ask.proposal?.changeset;
      if (changeset && ask.drawnFor.has(id)) this.sendChange(id, ask.id, changeset);
    }
  }

  private sendChange(id: string, request: string, changeset: Changeset | null): void {
    this.port.send(id, { kind: "ask_change", id: request, ...drawnOf(changeset && this.port.asSeenBy(id, changeset)) });
  }

  /** What an assistant hasn't brought a change for yet, handed out once more. */
  private give(hearer: string | null, run: string): readonly HeardAsk[] {
    const out: HeardAsk[] = [];
    for (const ask of this.asksOf(hearer)) {
      if (ask.state !== "waiting" && !(ask.state === "working" && ask.taker === run)) continue;
      if (ask.given >= TRIES) {
        ask.state = "stopped";
        this.show();
        continue;
      }
      ask.given += 1;
      ask.taker = run;
      ask.state = "working";
      out.push({ id: ask.id, text: ask.text, ...(ask.place ? { place: ask.place } : {}), askedAt: ask.askedAt, ...(ask.given > 1 ? { again: true as const } : {}) });
    }
    return out;
  }

  /** Its person answered where the app asked them: they said no, or it was saved. */
  answered(approvalId: string, saved: boolean): void {
    for (const [person, ask] of this.open) {
      if (!ask.approval?.endsWith(`/${approvalId}`)) continue;
      if (saved) this.open.delete(person);
      else {
        ask.state = "stopped";
        for (const brought of ["change", "result", "approval", "proposal"] as const) delete ask[brought];
      }
      this.show();
    }
  }

  /** Whether this is the ready change that came with that result. */
  private brought(ask: Open, run: string, result: string | undefined): boolean {
    return result !== undefined && ask.state === "ready" && ask.taker === run && ask.result === result;
  }

  private end(over: (ask: Open) => boolean): boolean {
    let any = false;
    for (const [person, ask] of this.open) if (over(ask)) any = this.open.delete(person);
    return any;
  }

  private asksOf(hearer: string | null): readonly Open[] {
    return [...this.open.values()].filter((ask) => ask.hearer === hearer);
  }

  private forgetOld(): void {
    const now = this.port.now();
    for (const [person, ask] of this.open) if (ask.askedAt < now - KEPT_MS) this.open.delete(person);
    // It goes from a quiet room as well, where nothing else would look.
    clearTimeout(this.forgets);
    if (this.open.size > 0) {
      this.forgets = setTimeout(() => this.show(), Math.min(...[...this.open.values()].map((ask) => ask.askedAt)) + KEPT_MS + 1 - now);
      (this.forgets as { unref?: () => void }).unref?.();
    }
    // A person's budget is full again long before this, so only people with something open need keeping.
    if (this.spent.size > 256) for (const person of this.spent.keys()) if (!this.open.has(person)) this.spent.delete(person);
  }
}

/** Whether a saved edit changed something that this change reads or writes. */
function touches(saved: Changeset, change: Changeset | null | undefined): boolean {
  if (!change) return false;
  const own = new Set([...change.elements.map((el) => el.id), ...(change.removedIds ?? []), ...Object.keys(change.readSet)]);
  return saved.elements.some((el) => own.has(el.id)) || (saved.removedIds ?? []).some((id) => own.has(id));
}

function seen({ id, state, text, change, approval }: Open, from: string, own: boolean): MeetingAsk {
  return { id, from, state, text, ...(change ? { change } : {}), ...(own && approval ? { approval } : {}) };
}

/** What one person is sent of a change: the elements, or only how many when there is too much to draw. */
function drawnOf(seenOf: Pick<Changeset, "elements" | "removedIds"> | null): Omit<AskChange, "id"> {
  if (!seenOf) return { count: 0, drawn: null };
  const { elements } = seenOf;
  const removed = [...(seenOf.removedIds ?? [])];
  const gone = new Set<string>(removed);
  const count = elements.filter((el) => !gone.has(el.id)).length + gone.size;
  // A few parts with heavy bodies can weigh more than thousands of walls.
  const fits = count <= ASK_DRAWN_ELEMENTS && JSON.stringify(elements).length <= ASK_DRAWN_CHARS;
  return { count, drawn: fits ? { elements, removed } : null };
}

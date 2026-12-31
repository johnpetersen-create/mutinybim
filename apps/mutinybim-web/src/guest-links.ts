import { randomUUID } from "node:crypto";
import { GuestViewUnavailable } from "@permitzip/bim-kernel";
import { GUEST_OUT, type GuestOut, type HubConnection } from "@permitzip/bim-sync";
import { z } from "zod";
import { digestSha512, randomToken } from "./secrets";
import { guestName, walkKey } from "./walk-contract";
import type { WebStore } from "./db";
import type { WebModelHub, WebModels } from "./web-storage";

/**
 * Links that let people without an account into a model's walk and meeting.
 * This decides who gets in and for how long. What they get there is the
 * hub's to say (bim-sync `guests/protocol.ts`): the building to walk in, the
 * walk and the meeting.
 *
 * Kept in memory, so a restart closes every link.
 */

/** From when it was made, or last kept open. */
const LASTS_MS = 2 * 60 * 60_000;
export const MAX_GUESTS = 32;
const MAX_LINKS = 64;
/** How often a link with people on it asks whether its owner still has the model. */
const CHECK_MS = 5_000;
/** A place is kept this long for someone whose line dropped or whose page is still loading. */
const AWAY_MS = 2 * 60_000;
const gone = { status: 410, error: "This link ended or isn't complete. Ask the host for a new one." };

const joining = z.strictObject({ key: walkKey, name: guestName });
const asking = z.strictObject({ startViewId: z.string().min(1).max(200).nullish() });

/** Hosts whose model server has no guests simply have no links. */
type GuestHub = WebModelHub & Required<Pick<WebModelHub, "openToGuests" | "leftOutForGuests" | "closeToGuests" | "guestsKept" | "membersHere" | "putOut" | "inMeeting">>;
const takesGuests = (hub: WebModelHub): hub is GuestHub => Boolean(hub.openToGuests && hub.leftOutForGuests && hub.closeToGuests && hub.guestsKept && hub.membersHere && hub.putOut && hub.inMeeting);

interface Guest {
  readonly scheduled?: { ticket: string; until: number; allowed: () => boolean };
  /** Made up here. It says nothing about them and is in no other list. */
  readonly id: string;
  readonly name: string;
  /** Their page's line to the model now. One each: a second one takes the first one's place. */
  line: { readonly connectionId: string; close(why: GuestOut): void } | null;
  awaySince: number;
}

interface Link {
  readonly base: string;
  /** Main or the branch the owner was in. Nobody on the link can ask for another. */
  readonly model: string;
  readonly owner: string;
  readonly hub: GuestHub;
  /** The view they start in: the one the owner shared, or, once the building is made, the one the model has for guests. */
  startViewId: string | null;
  /** Null once it lets nobody else in. Whoever is in stays. */
  key: string | null;
  expires: number;
  timer?: NodeJS.Timeout;
  /** By the digest of the only thing that proves it is them. */
  readonly guests: Map<string, Guest>;
  /** The building they get is made. */
  ready: Promise<void>;
}

export interface Admission {
  readonly name: string;
  /** Their page is on the line. Answers what must run when it drops. */
  arrive(conn: HubConnection, close: (why: GuestOut) => void): Promise<() => Promise<void>>;
  receive(conn: HubConnection, raw: string): Promise<void>;
}

/** A guest who has the building now, and what they may be given of it besides. */
export interface GuestInside {
  readonly guest: string;
  readonly base: string;
  /** Main or the branch the link is for. */
  readonly model: string;
  /** Whether the building guests have now is drawn from this mesh file. */
  names(digest: string): Promise<boolean>;
  /** Whether a walk of that building dresses somebody as this one of the host's people. */
  wears(id: string): Promise<boolean>;
}

export interface OpenLink {
  readonly base: string;
  readonly model: string;
  readonly owner: string;
  readonly hub: WebModelHub;
  readonly body: unknown;
}

export class GuestLinks {
  private readonly links = new Map<string, Link>();
  private readonly removedTickets = new Map<string, number>();
  private checking: NodeJS.Timeout | undefined;

  constructor(private readonly db: Pick<WebStore, "modelById">, private readonly models: Pick<WebModels, "hubFor">, private readonly now = Date.now) {}

  private end(link: Link, why: GuestOut): void {
    clearTimeout(link.timer);
    if (this.links.get(link.model) !== link) return;
    this.links.delete(link.model);
    // The walk, the meeting and the voice first, so nothing is said to a line that is already closed.
    link.hub.closeToGuests(why);
    for (const guest of link.guests.values()) guest.line?.close(why);
    link.guests.clear();
  }

  private owned = async (link: Link): Promise<boolean> => {
    const owner = (await this.db.modelById(link.base))?.owner_id;
    // Deleted, closed or opened afresh, the model isn't where these people are any more, and nobody else would be with them.
    if (owner !== link.owner || await this.models.hubFor(link.base, link.model) !== link.hub) this.end(link, "ended");
    return this.links.get(link.model) === link;
  };

  /** The owner may lose the model while people walk in it. */
  private watch(): void {
    this.checking ??= setInterval(() => {
      if (this.links.size === 0) {
        clearInterval(this.checking);
        this.checking = undefined;
        return;
      }
      for (const [key,end] of this.removedTickets) if (end <= this.now()) this.removedTickets.delete(key);
      for (const link of this.links.values()) {
        for (const [token, guest] of link.guests) if (guest.scheduled &&
          (this.now() >= guest.scheduled.until || !guest.scheduled.allowed())) {
          link.guests.delete(token);
          if (guest.line) {
            link.hub.putOut(guest.line.connectionId, "removed");
            guest.line.close("ended");
          }
        }
        for (const [token, guest] of link.guests) if (!guest.line && this.now() - guest.awaySince > AWAY_MS) link.guests.delete(token);
        // A database that can't answer for a moment isn't a reason to throw everyone out. The next check is soon.
        void this.owned(link).catch((err: unknown) => console.error("[mutinybim-web] couldn't check who owns a model guests are in", { err }));
      }
    }, CHECK_MS).unref();
  }

  /** For the model's owner, who the caller has already signed in and checked. */
  async copy({ base, model, owner, hub, body }: OpenLink) {
    const asked = asking.safeParse(body);
    if (!asked.success) return { status: 400, error: "Reload the page, then copy the link again." };
    if (!takesGuests(hub)) return { status: 501, error: "This model server can't let guests in yet." };
    const before = this.links.get(model);
    if (before && (before.owner !== owner || before.hub !== hub)) this.end(before, "ended");
    const startViewId = asked.data.startViewId ?? null;
    let link = this.links.get(model);
    // A link and the guests already on it belong to one view. With no 3D view open, the owner asks for that link again.
    if (link && startViewId !== null) {
      // The saved arrival is known only after the first copy completes. Never
      // follow a pending request into a replacement link, even for the same view.
      try { await link.ready; }
      catch { return gone; }
      if (this.links.get(model) !== link) return gone;
      if (link.startViewId !== startViewId) {
        return { status: 409, error: "The current guest link opens a different view. End it before sharing this view." };
      }
    }
    if (!link) {
      if (this.links.size >= MAX_LINKS) return { status: 503, error: "Too many guest links are open on this server. Try again later." };
      link = { base, model, owner, hub, startViewId, key: null, expires: 0, guests: new Map(), ready: Promise.resolve() };
      this.links.set(model, link);
      this.watch();
    }
    const open = link;
    if (!open.key) {
      open.key = randomToken();
      open.expires = 0;
      open.ready = hub.openToGuests({
        startViewId: open.startViewId,
        removed: (connectionId) => this.removed(open, connectionId),
        closed: () => this.end(open, "ended"),
        endsInMs: () => Math.max(0, open.expires - this.now()),
      }).then((opens) => { open.startViewId = opens; });
    }
    if (open.expires === 0 || hub.membersHere()) this.keep(open);
    try { await open.ready; }
    catch (err) {
      if (this.links.get(model) !== open) return gone;
      this.end(open, "ended");
      if (err instanceof GuestViewUnavailable) return { status: 409, error: err.message };
      throw err;
    }
    const active = await this.owned(open) && await this.told(open, true);
    return active ? { active } : gone;
  }

  /** Two hours from now, for the same link and everyone on it. */
  private keep(link: Link): void {
    link.expires = this.now() + LASTS_MS;
    clearTimeout(link.timer);
    link.timer = setTimeout(() => this.end(link, "expired"), LASTS_MS).unref();
    link.hub.guestsKept();
  }

  /** The owner wants it to last longer. It goes on only while someone who works on the model is here with the guests. */
  async extend(model: string, owner: string) {
    const link = this.links.get(model);
    if (link?.owner !== owner || !await this.owned(link)) return gone;
    if (!link.hub.membersHere()) return { status: 409, error: "Open the model first, so someone is there with your guests." };
    this.keep(link);
    const active = await this.told(link, false);
    return active ? { active } : gone;
  }

  /** Null once the link is over, which can be while this waits for the building. */
  private async told(link: Link, withKey: boolean) {
    const over = () => this.links.get(link.model) !== link;
    const leftOut = await link.hub.leftOutForGuests().catch((err: unknown) => {
      if (over()) return null;
      if (err instanceof GuestViewUnavailable) {
        this.end(link, "ended");
        return null;
      }
      throw err;
    });
    if (!leftOut || over()) return null;
    return { expires: link.expires, open: link.key !== null, guests: link.guests.size, leftOut, ...(withKey && link.key ? { key: link.key } : {}) };
  }

  async status(model: string, owner: string) {
    const link = this.links.get(model);
    return { active: link?.owner === owner ? await this.told(link, false) : null };
  }

  /** The model is gone, with its branches. */
  modelGone(base: string): void {
    for (const link of [...this.links.values()]) if (link.base === base) this.end(link, "ended");
  }

  finish(model: string, owner: string) {
    const link = this.links.get(model);
    if (link?.owner === owner) this.end(link, "ended");
    return { active: null };
  }

  /** The host took one out. A new session costs the same person a click, so the link stops letting anyone in too. */
  private removed(link: Link, connectionId: string): void {
    for (const [token, guest] of link.guests) {
      if (guest.line?.connectionId !== connectionId) continue;
      link.guests.delete(token);
      if (guest.scheduled) this.removedTickets.set(guest.scheduled.ticket,guest.scheduled.until);
      link.key = null;
      link.hub.putOut(connectionId, "removed");
      guest.line.close("removed");
    }
  }

  /** A confirmed calendar ticket never reveals the general-purpose guest key.
   * Host presence is checked by the caller and again while the guest is here. */
  async scheduled(input: OpenLink, name: string, scheduled: NonNullable<Guest["scheduled"]>) {
    if (this.removedTickets.has(scheduled.ticket) || !scheduled.allowed()) return gone;
    const existing = this.links.get(input.model);
    if (existing && (!existing.key || existing.startViewId && existing.startViewId !== "guest-start")) return gone;
    const opened = existing ? { active: true } : await this.copy(input);
    if ("error" in opened) return opened;
    const link = this.links.get(input.model);
    if (!link || link.owner !== input.owner || link.hub !== input.hub || !link.key || !await this.owned(link)) return gone;
    await link.ready;
    if (!scheduled.allowed() || scheduled.until <= this.now() || this.links.get(input.model) !== link ||
      this.removedTickets.has(scheduled.ticket) || link.guests.size >= MAX_GUESTS) return gone;
    const session = randomToken();
    link.guests.set(digestSha512(session), { id:"guest:"+randomUUID(), name, scheduled, line:null, awaySince:this.now() });
    return { session, expires:Math.min(scheduled.until,link.expires) };
  }

  /** Someone opened the link and typed a name. */
  async join(body: unknown) {
    const input = joining.safeParse(body);
    if (!input.success) return { status: 400, error: "Use the complete link and enter a name of up to 40 characters." };
    const { key, name } = input.data;
    // Compared as digests, so how long it takes says nothing about how much of a key was right.
    const wanted = digestSha512(key);
    const link = [...this.links.values()].find((l) => l.key !== null && digestSha512(l.key) === wanted);
    if (!link || !await this.owned(link)) return gone;
    if (link.guests.size >= MAX_GUESTS) return { status: 429, error: "This building is full of guests. Try again in a few minutes." };
    const session = randomToken();
    link.guests.set(digestSha512(session), { id: `guest:${randomUUID()}`, name, line: null, awaySince: this.now() });
    return { session, expires: link.expires };
  }

  private find(session: string): { readonly link: Link; readonly guest: Guest } | null {
    const token = digestSha512(session);
    for (const link of this.links.values()) {
      const guest = link.guests.get(token);
      if (guest) return { link, guest };
    }
    return null;
  }

  /** Whoever this proves to be, or null. Asked before their page's line opens. */
  async admit(session: string): Promise<Admission | null> {
    const found = walkKey.safeParse(session).success ? this.find(session) : null;
    if (!found || !await this.owned(found.link)) return null;
    const { link, guest } = found;
    const isIn = () => (!guest.scheduled || guest.scheduled.until > this.now() && guest.scheduled.allowed()) && this.links.get(link.model) === link && [...link.guests.values()].includes(guest);
    return {
      name: guest.name,
      arrive: async (conn, close) => {
        if (!isIn()) {
          close("ended");
          return async () => {};
        }
        const before = guest.line;
        const line = { connectionId: conn.id, close };
        guest.line = line;
        if (before) {
          link.hub.putOut(before.connectionId, "again");
          before.close("again");
        }
        link.hub.join(conn, { actorId: guest.id, displayName: guest.name, canWrite: false, guest: true });
        return async () => {
          if (guest.line === line) {
            guest.line = null;
            guest.awaySince = this.now();
          }
          await link.hub.leave(conn);
        };
      },
      receive: async (conn, raw) => {
        if (guest.line?.connectionId === conn.id && isIn()) await link.hub.handle(conn, raw);
      },
    };
  }

  /**
   * The guest this proves to be, when they may have the building now: let in, on a link that is still open and still its
   * owner's, with their page on the line, which is how the building reaches them. Null for anybody else. Any of that can
   * end while a file is read, so ask again before sending it.
   */
  async inside(session: string): Promise<GuestInside | null> {
    const found = walkKey.safeParse(session).success ? this.find(session) : null;
    if (!found?.guest.line || !await this.owned(found.link)) return null;
    const { link, guest } = found;
    // They may have left, or been taken out, while the database answered.
    if (!guest.line || this.find(session)?.guest !== guest) return null;
    return { guest: guest.id, base: link.base, model: link.model, names: async (digest) => await link.hub.namedForGuests?.(digest) ?? false, wears: async (id) => await link.hub.wornForGuests?.(id) ?? false };
  }

  /** Who may use the relay: a guest who has a place in the meeting now. Answers them and their link, to count how often each asks. */
  inMeeting(session: unknown): { readonly guest: string; readonly link: string } | null {
    const read = z.strictObject({ session: walkKey }).safeParse(session);
    const found = read.success ? this.find(read.data.session) : null;
    return found?.guest.line && found.link.hub.inMeeting(found.guest.line.connectionId) ? { guest: found.guest.id, link: found.link.model } : null;
  }

  close(): void {
    clearInterval(this.checking);
    for (const link of this.links.values()) clearTimeout(link.timer);
    this.links.clear();
  }
}

/** What a line says as it closes. */
export const guestClosing = (why: GuestOut): string => GUEST_OUT[why];

import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import type { RunPoint } from "../routing/types";
import { WALK_ROLE_MAX_PEOPLE, type WalkGame } from "./game";
import type { WalkFoot, WalkGameEffect, WalkGamePlay, WalkStands } from "./game-play";
import { readWalkState, walkSoundMark, walkSoundsOf, WalkStateSent, WALK_STATE_MAX_ENTRIES, WALK_STATE_MAX_KEY_CHARS, type WalkGameState, type WalkStateValue } from "./round";
import { walkRoleOf, WALK_GAME_MAX_SECONDS, WALK_SAY_MAX_CHARS, WALK_USE_MAX_CHARS } from "./words";

/** Whoever runs a round tells what changed at most this often, and that they are still there at least this often. */
const TELL_MS = 125;
export const WALK_ROUND_BEAT_MS = 400;
/** Nothing heard from the one who runs it for this long: someone else goes on. A little longer than a server lets them keep it. */
export const WALK_ROUND_LOST_MS = 1600;
/** When several could go on, each waits this much longer than the one before. */
const TURN_MS = 250;
const LAST_TURN_MS = 1500;
/** Said again when nothing shows that it was heard. */
const ASK_AGAIN_MS = 1000;
const WHOLE_AGAIN_MS = 500;
/** A guest's page begins on its own when no member's does for this long. */
const MEMBER_BEGINS_MS = 4000;
/** Several who come in at once get one whole state together. */
const WHOLE_AT_MOST_MS = 250;
/** What one update holds of the state, in characters. More goes in the next, so no message is long however big the game. */
const PIECE_CHARS = 20_000;
const MAX_ASKS = 16;
/** Things said in one update, and how long they may be together: room for ten of the longest lines. */
const MAX_SAID = 32;
const MAX_SAID_CHARS = 2000;
/** People who play or watch one round. */
const MAX_PEOPLE = 4 * WALK_ROLE_MAX_PEOPLE;

const spot = z.number().int().min(-1e9).max(1e9);
const count = z.number().int().min(0).max(1e9);
const token = z.string().min(1).max(16);
const forSeconds = z.number().min(0).max(600);
const seat = z.string().max(48);
/**
 * Something said, by an NPC or at a place or to everyone; with no seconds, a sound. The words themselves, since pages
 * can hold different versions of a game for a moment while someone changes it. A sound goes by its `walkSoundMark`.
 * Last, when it is only for some: whether for those who asked for a gentle game.
 */
const words = z.string().min(1).max(MAX_SAID_CHARS);
const some = z.union([z.literal(0), z.literal(1)]);
const saidSchema = z.union([
  z.tuple([words, forSeconds, seat]), z.tuple([words, forSeconds, seat, some]),
  z.tuple([words, forSeconds, seat, spot, spot, spot]), z.tuple([words, forSeconds, seat, spot, spot, spot, some]),
]);
type Said = z.infer<typeof saidSchema>;
/** Someone in the round: their page, their connection ("" for the sender), who they are in the play, the last thing they asked that was done, and whether they only want to watch. */
const personSchema = z.tuple([token, z.string().max(200), seat, count, z.union([z.literal(0), z.literal(1)])]);

const newsSchema = z.object({
  /** Which round, and the number of this update in the sender's own count. */
  r: token,
  n: count,
  /** Seconds played. */
  t: z.number().min(0).max(WALK_GAME_MAX_SECONDS),
  /** `set` is the whole state, or its first part when there is `more` in the next update. `began`: the round begins with it. */
  all: z.literal(1).optional(),
  more: z.literal(1).optional(),
  began: z.literal(1).optional(),
  set: z.unknown().optional(),
  gone: z.array(z.string().max(WALK_STATE_MAX_KEY_CHARS)).max(WALK_STATE_MAX_ENTRIES).optional(),
  who: z.array(personSchema).max(MAX_PEOPLE).optional(),
  say: z.array(saidSchema).max(MAX_SAID).optional(),
});
type News = z.infer<typeof newsSchema>;

const askSchema = z.object({
  me: token,
  /** They have none of it, or missed an update. */
  all: z.literal(1).optional(),
  /** What they did, numbered: come in (as a role), only watch, play again, take a thing, set down what they have, lean it on its foot somewhere, try what can't be done. */
  did: z.array(z.union([
    z.tuple([count, z.enum(["in", "out", "again"]), seat]),
    z.tuple([count, z.enum(["take", "put"]), z.string().max(200), spot, spot, spot]),
    z.tuple([count, z.literal("try"), z.string().max(200), z.string().max(WALK_USE_MAX_CHARS)]),
    z.tuple([count, z.literal("toss"), z.string().max(200), spot, spot, spot, z.number().min(-180).max(180), z.number().min(-90).max(90)]),
    z.tuple([count, z.literal("lean"), z.string().max(200), spot, spot, spot, spot, spot, spot, z.number().min(-720).max(720), z.number().min(0).max(90)]),
  ])).max(MAX_ASKS).optional(),
  /** They ran it, and can't go on, or it is over for good. */
  bye: z.enum(["on", "end"]).optional(),
});
type Ask = z.infer<typeof askSchema>;
type Did = NonNullable<Ask["did"]>[number];

interface Person {
  /** How the server names them; "" for this page. */
  conn: string;
  seat: string;
  heard: number;
  out: boolean;
  /** The role they last asked for. */
  wants: string;
}

/** What a round needs from the screen it is played on. */
export interface WalkRoundHost {
  /** A new play of the game, with nobody in it, on the model as it is now. */
  fresh(): WalkGamePlay;
  /** A round begins: put back whatever people moved. */
  reset(): void;
  /** Tell everyone in the walk. `runs`: as the one who runs the round. A server passes that on for one person at a time. */
  send(said: string, runs: boolean): void;
  /** Whether that person came in by a guest link; "" for this page. A guest runs a round only while no member is in the walk. */
  guest?(connection: string): boolean;
  /** Whether this page can carry out what the game's rules do. Until it can, it neither begins a round nor goes on with one. */
  ready?(): boolean;
}

function read<T>(schema: z.ZodType<T>, said: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(said));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Whether someone asks to play, and doesn't only ask how things stand. */
export function asksToPlay(said: string): boolean {
  return begins(read(askSchema, said));
}
const begins = (ask: Ask | null) => ask?.did?.some(([, what]) => what === "in" || what === "out") ?? false;

const whole = ({ x, y, z }: RunPoint): [number, number, number] => [Math.round(x), Math.round(y), Math.round(z)];

/** A state in parts short enough to send. One part at least. */
function pieces(state: WalkGameState): WalkGameState[] {
  const out: Record<string, WalkStateValue>[] = [{}];
  let chars = 0;
  for (const [key, value] of Object.entries(state)) {
    const more = key.length + JSON.stringify(value).length + 4;
    if (chars + more > PIECE_CHARS && chars > 0) {
      out.push({});
      chars = 0;
    }
    chars += more;
    const last = out[out.length - 1];
    if (last) last[key] = value;
  }
  return out;
}

/**
 * One round of a game, with everyone in the walk in it.
 *
 * One page at a time plays it and tells the others what changed; they show
 * that, and tell what they did. When it is gone or goes quiet, the next page
 * goes on from the same state. Everyone who is there gets a free seat without
 * asking. This knows no network and draws nothing: `hear` what others send,
 * `step` with where everyone stands.
 *
 * Updates are numbered. A page that missed one asks for the whole state and
 * takes no later change until it has it, so nobody plays on with a hole.
 */
export class WalkRound {
  private play: WalkGamePlay | null = null;
  private id = "";
  /** The addresses this page's copy of the game has sounds from, by what each goes by. */
  private sounds: ReadonlyMap<string, string>;
  /** Everyone in the round, by their page. */
  private readonly people = new Map<string, Person>();
  /** Pages whose person left while someone else ran the round. */
  private readonly left = new Set<string>();
  private runs = false;
  /** The connection of the one who runs it, when that is someone else. */
  private runner: string | null = null;
  private heardAt = 0;
  /** The last update sent, or heard. */
  private number = 0;
  private news = new WalkStateSent();
  private toldAt = -Infinity;
  private toldWho = "";
  private wholeWanted = false;
  private wholeAt = -Infinity;
  private said: Said[] = [];
  private again = false;
  /** What this page did that nothing shows was heard yet. */
  private asks: Did[] = [];
  private asked = 0;
  private askedAt = -Infinity;
  private missed = true;
  /** After an edit, ask for a fresh copy but keep a complete round eligible for handoff. */
  private refresh = false;
  /** The parts of a whole state heard so far. */
  private parts: Record<string, WalkStateValue> | null = null;
  private began = false;
  private missedAt = -Infinity;
  private watching = false;
  private wants = "";
  /** A round was asked for and hasn't begun: this page isn't ready, or someone else's is on its way here. */
  private asksForOne = false;
  private hidden = false;
  private heard: WalkGameEffect[] = [];
  /** Where everyone in the walk stood last, by connection. */
  private here: ReadonlyMap<string, RunPoint> = new Map();
  /** Since when a guest waits for a member's page to begin the round. */
  private waitsSince: number | null = null;

  /** `me` names this page in the round, and nothing else. `newId` makes a short name nobody else has. */
  constructor(game: WalkGame, private readonly host: WalkRoundHost, private readonly me: string, private readonly newId: () => string) {
    this.sounds = walkSoundsOf(game);
  }

  /** The play as it stands here; null while there is no round. */
  now(): WalkGamePlay | null {
    return this.play;
  }

  /** Which round this is: another began when it changes. */
  round(): string {
    return this.id;
  }

  /** Who this person is in the play; null while they watch. */
  seat(): string | null {
    return this.people.get(this.me)?.seat || null;
  }

  /** Whether they want to play and every seat is taken. */
  waits(): boolean {
    return this.play !== null && !this.watching && this.people.has(this.me) && this.seat() === null;
  }

  /** Whether this page plays the round for everyone. */
  running(): boolean {
    return this.runs;
  }

  /** Who someone else in the walk is in the play. */
  seatOf(connection: string): string | null {
    for (const [page, person] of this.people) if (page !== this.me && person.conn === connection) return person.seat || null;
    return null;
  }

  /** The others who play or watch. */
  others(): number {
    return this.people.size - (this.people.has(this.me) ? 1 : 0);
  }

  /** Whether a round that was asked for is still to begin. */
  opening(): boolean {
    return this.asksForOne;
  }

  /** Play, as this role when it is free; null to watch. It begins a round when there is none, or the last one is over. */
  begin(role: string | null, now: number): void {
    this.watching = role === null;
    this.wants = role ?? "";
    const over = this.play !== null && !this.play.playing();
    // Alone, it is always from the beginning.
    if (!this.play && this.memberIsHere()) {
      this.waitsSince = now;
      this.did([++this.asked, role === null ? "out" : "in", this.wants], now);
    } else if (!this.play || (this.runs && (over || this.others() === 0))) this.open(now);
    else if (this.runs) this.come(this.me, role);
    else {
      this.did([++this.asked, role === null ? "out" : "in", role ?? ""], now);
      if (over) this.did([++this.asked, "again", ""], now);
    }
  }

  /** Stop playing: watch while others are in it, else the round is over. */
  stop(now: number): void {
    const opening = this.asksForOne;
    this.asksForOne = false;
    if (opening && !this.play && this.others() === 0) {
      // Someone else's may be on its way here, and they don't want a seat in it any more.
      this.watching = this.runner !== null;
      return;
    }
    if (this.others() > 0) {
      this.watching = true;
      if (this.runs) this.come(this.me, null);
      else this.did([++this.asked, "out", ""], now);
      return;
    }
    if (this.runs) this.ask({ me: this.me, bye: "end" });
    this.close();
  }

  /** The game was changed, or the building where it is played. The round goes on in the new one. */
  change(game: WalkGame, now: number): void {
    this.sounds = walkSoundsOf(game);
    const was = this.play;
    if (!was) return;
    const play = (this.play = this.host.fresh());
    play.goOnFrom(was);
    const here = new Set(play.players().map(({ id }) => id));
    for (const person of this.people.values()) if (person.seat && !here.has(person.seat)) person.seat = "";
    if (!this.runs) {
      // The one who runs it may have had the change before this page.
      this.refresh = true;
      this.parts = null;
      this.missedAt = now - WHOLE_AGAIN_MS;
      return;
    }
    this.wholeWanted = true;
  }

  /** This page can't play on for now, or comes back: it is hidden, or out of the walk. Someone else goes on at once. */
  hide(hidden: boolean, now: number): void {
    if (hidden === this.hidden) return;
    // Nobody would go on with it, so it waits for them.
    if (hidden && this.runs && this.others() === 0) return;
    this.hidden = hidden;
    this.heardAt = now;
    if (!hidden || !this.runs) return;
    this.tell(now, true);
    this.ask({ me: this.me, bye: "on" });
    this.runs = false;
    this.runner = null;
  }

  /** Take this thing. When someone else runs the round it is theirs once that page says so: whoever was first has it. */
  pickUp(partId: string, at: RunPoint, now: number): boolean {
    return this.act("take", partId, at, now);
  }

  putDown(partId: string, at: RunPoint, now: number): boolean {
    return this.act("put", partId, at, now);
  }

  toss(partId: string, at: RunPoint, heading: number, pitch: number, now: number): boolean {
    return this.does([++this.asked, "toss", partId, ...whole(at), heading, pitch], now);
  }

  /** Lean this on its foot there. */
  leanIt(partId: string, at: RunPoint, stands: WalkStands, now: number): boolean {
    return this.does([++this.asked, "lean", partId, ...whole(at), ...whole(stands.at), Math.round(stands.turnDeg * 10) / 10, Math.round(stands.tiltDeg * 10) / 10], now);
  }

  /** They tried this and couldn't. `interaction` absent: to pick it up, or to stand it somewhere. False: nothing is known to stop it. */
  tried(partId: string, interaction: string | undefined, now: number): boolean {
    return this.play?.stopOf(partId, interaction, this.seat() ?? undefined) ? this.does([++this.asked, "try", partId, interaction ?? ""], now) : false;
  }

  /** What someone else in the walk says of this round. `runs`: the server lets them run it. */
  hear(from: string, said: string, runs: boolean, now: number): void {
    if (runs) {
      const news = read(newsSchema, said);
      if (news) this.follow(from, news, now);
      return;
    }
    const ask = read(askSchema, said);
    if (!ask) return;
    if (ask.bye && from === this.runner) {
      if (ask.bye === "end") {
        const opening = this.asksForOne;
        this.close();
        this.asksForOne = opening;
      }
      else this.lost(now);
      return;
    }
    if (!this.runs && !this.play && !this.hidden && this.isGuest(from) && !this.isGuest("") && begins(ask)) {
      // A guest wants to play. A member's page plays it for everyone, and this person watches until they take a role.
      this.watching = true;
      this.open(now);
    }
    if (this.runs) this.answer(from, ask);
  }

  /** Someone left the walk, or their page went quiet. */
  gone(from: string, now: number): void {
    for (const [page, person] of this.people) {
      if (page === this.me || person.conn !== from) continue;
      if (this.runs) this.drop(page, person);
      else this.left.add(page);
    }
    const alone = [...this.people.keys()].every((page) => page === this.me || this.left.has(page));
    if (!this.runs && (from === this.runner || alone)) this.lost(now);
  }

  /** Time passes. `feet`: where everyone in the walk stands, by connection, and this person by "". */
  step(seconds: number, feet: ReadonlyMap<string, WalkFoot>, now: number): readonly WalkGameEffect[] {
    this.here = feet;
    this.beginWhenReady(now);
    if (!this.runs) {
      if (this.waitsSince !== null && now - this.waitsSince >= MEMBER_BEGINS_MS) {
        this.waitsSince = null;
        this.open(now);
      }
      if (this.asks.length > 0 && now - this.askedAt >= ASK_AGAIN_MS) this.askAgain(now);
      // Once on coming in. After that only of someone who runs one.
      if ((this.missed || this.refresh) && now - this.missedAt >= WHOLE_AGAIN_MS && (this.runner !== null || this.missedAt === -Infinity)) {
        this.missedAt = now;
        this.ask({ me: this.me, all: 1 });
      }
      const over = this.runner !== null && now - this.wholeAt >= this.turn() && this.isGuest(this.runner) && !this.isGuest("");
      if (this.play && !this.hidden && !this.missed && this.ready() && (over || now - this.heardAt >= WALK_ROUND_LOST_MS + this.turn())) this.goOn(now);
    }
    const heard = this.heard.splice(0);
    const { play } = this;
    if (!play) return heard;
    const at = new Map<string, WalkFoot>();
    for (const { conn, seat: who } of this.people.values()) {
      const stands = who ? feet.get(conn) : undefined;
      if (stands) at.set(who, stands);
    }
    if (!this.runs) return [...heard, ...play.follow(seconds, at)];
    const effects = play.step(seconds, at);
    this.fill(play);
    this.pass(effects);
    this.tell(now, false);
    return [...heard, ...effects];
  }

  private isGuest(connection: string): boolean {
    return this.host.guest?.(connection) ?? false;
  }

  /** Whether this page is a guest's and someone in the walk isn't one. */
  private memberIsHere(): boolean {
    return this.isGuest("") && [...this.here.keys()].some((connection) => connection !== "" && !this.isGuest(connection));
  }

  private open(now: number): void {
    this.asksForOne = true;
    this.beginWhenReady(now);
  }

  private ready(): boolean {
    return this.host.ready?.() ?? true;
  }

  /** Begin the round this person asked for, unless someone else's began in the meantime: they are in that one. */
  private beginWhenReady(now: number): void {
    if (!this.asksForOne || this.hidden || !this.ready()) return;
    if (this.runner !== null && now - this.heardAt < WALK_ROUND_LOST_MS) return;
    this.start(now);
  }

  private start(now: number): void {
    this.asksForOne = false;
    this.id = this.newId();
    this.waitsSince = null;
    this.runs = true;
    this.runner = null;
    this.missed = false;
    this.refresh = false;
    this.parts = null;
    this.asks = [];
    this.said = [];
    this.host.reset();
    this.play = this.host.fresh();
    const mine = this.mine();
    mine.out = this.watching;
    mine.wants = this.wants;
    // Whoever began it has first choice.
    for (const [page, person] of [...this.people].sort(([a], [b]) => Number(b === this.me) - Number(a === this.me))) {
      const role = person.wants || (person.seat && walkRoleOf(person.seat));
      person.seat = "";
      if (!person.out) this.come(page, role);
    }
    this.wholeWanted = true;
    this.tell(now, true, true);
  }

  private close(): void {
    this.asksForOne = false;
    this.play = null;
    this.waitsSince = null;
    this.id = "";
    this.runs = false;
    this.runner = null;
    this.people.clear();
    this.left.clear();
    this.asks = [];
    this.said = [];
    this.missed = false;
    this.refresh = false;
    this.parts = null;
  }

  private mine(): Person {
    let person = this.people.get(this.me);
    if (!person) this.people.set(this.me, (person = { conn: "", seat: "", heard: 0, out: this.watching, wants: this.wants }));
    return person;
  }

  /** Someone takes a seat, in the role they want when it is free. Null: they only watch. */
  private come(page: string, role: string | null): void {
    const person = this.people.get(page);
    const { play } = this;
    if (!person || !play) return;
    person.out = role === null;
    person.wants = role ?? "";
    const elsewhere = role !== null && role !== "" && role !== walkRoleOf(person.seat) && play.free().includes(role);
    if (person.seat && (role === null || elsewhere)) {
      play.leave(person.seat);
      person.seat = "";
    }
    if (role === null || person.seat) return;
    const free = play.free();
    const seatIn = free.includes(role) ? role : free[0];
    person.seat = (seatIn !== undefined && play.join(seatIn)) || "";
  }

  /** Seats that came free go to whoever waits for one. */
  private fill(play: WalkGamePlay): void {
    for (const [page, person] of this.people) if (!person.seat && !person.out && play.free().length > 0) this.come(page, person.wants);
  }

  private drop(page: string, person: Person): void {
    if (person.seat) this.play?.leave(person.seat);
    this.people.delete(page);
  }

  private act(what: "take" | "put", partId: string, at: RunPoint, now: number): boolean {
    return this.does([++this.asked, what, partId, ...whole(at)], now);
  }

  private does(act: Did, now: number): boolean {
    if (this.seat() === null || !this.play) return false;
    if (this.runs) return this.carryOut(this.me, act);
    this.did(act, now);
    return true;
  }

  private answer(from: string, { me: page, all, did = [] }: Ask): void {
    if (page === this.me) return;
    let person = this.people.get(page);
    // Pages say who they are themselves. A guest's can't speak for one that is still here.
    if (person && person.conn !== from && this.isGuest(from) && this.here.has(person.conn)) return;
    if (!person) {
      // One person each, however many pages a connection names.
      for (const [before, one] of this.people) if (one.conn === from) this.drop(before, one);
      if (this.people.size >= MAX_PEOPLE) return;
      this.people.set(page, (person = { conn: from, seat: "", heard: 0, out: true, wants: "" }));
    }
    person.conn = from;
    if (all) this.wholeWanted = true;
    for (const act of did) {
      if (act[0] <= person.heard) continue;
      person.heard = act[0];
      this.carryOut(page, act);
    }
  }

  private carryOut(page: string, act: Did): boolean {
    const { play } = this;
    const who = this.people.get(page)?.seat;
    if (!play) return false;
    switch (act[1]) {
      case "in":
      case "out":
        this.come(page, act[1] === "in" ? act[2] : null);
        return true;
      case "again":
        this.again ||= !play.playing();
        return true;
      case "try":
        return who ? play.tried(act[2], act[3] || undefined, who) : false;
      case "toss": {
        const [, , partId, x, y, z, heading, pitch] = act;
        return who ? play.toss(who, partId, heading, pitch, { x, y, z }) : false;
      }
      case "lean": {
        const [, , partId, x, y, z, footX, footY, footZ, turnDeg, tiltDeg] = act;
        return who ? play.putDown(who, { x, y, z }, partId, { at: { x: footX, y: footY, z: footZ }, turnDeg, tiltDeg }) : false;
      }
      default: {
        const [, what, partId, x, y, z] = act;
        if (!who) return false;
        return what === "take" ? play.pickUp(who, partId, { x, y, z }) : play.putDown(who, { x, y, z }, partId);
      }
    }
  }

  private pass(effects: readonly WalkGameEffect[]): void {
    for (const effect of effects) {
      if (this.said.length >= MAX_SAID || (effect.type !== "say" && effect.type !== "sound")) continue;
      const text = effect.type === "say" ? effect.text.slice(0, WALK_SAY_MAX_CHARS) : this.markOf(effect.sound);
      if (text.length + this.said.reduce((n, [said]) => n + said.length, 0) > MAX_SAID_CHARS) continue;
      const head: [string, number, string] = [text, effect.type === "say" ? effect.seconds : 0, (effect.type === "say" && effect.role) || ""];
      const { gentle } = effect;
      const only: 0 | 1 = gentle ? 1 : 0;
      if (effect.at) this.said.push(gentle === undefined ? [...head, ...whole(effect.at)] : [...head, ...whole(effect.at), only]);
      else this.said.push(gentle === undefined ? head : [...head, only]);
    }
  }

  private tell(now: number, atOnce: boolean, began = false): void {
    const { play } = this;
    if (!play) return;
    if (this.again) {
      this.again = false;
      this.asksForOne = true;
      this.beginWhenReady(now);
      if (!this.asksForOne) return;
    }
    if (!atOnce && now - this.toldAt < TELL_MS) return;
    const who = [...this.people].map(([page, { conn, seat: is, heard, out }]): z.infer<typeof personSchema> => [page, conn, is, heard, out ? 1 : 0]);
    const whoNow = JSON.stringify(who);
    const news: Partial<News> = {};
    let set: WalkGameState = {};
    const all = this.wholeWanted && (atOnce || now - this.wholeAt >= WHOLE_AT_MOST_MS);
    if (all) {
      this.wholeWanted = false;
      this.wholeAt = now;
      this.news = new WalkStateSent();
      ({ set } = this.news.changes(play.save()));
      news.all = 1;
      if (began) news.began = 1;
      news.who = who;
    } else if (this.others() > 0) {
      // Whoever comes later asks for all of it.
      const change = this.news.changes(play.save());
      ({ set } = change);
      if (change.gone.length > 0) news.gone = [...change.gone];
      if (whoNow !== this.toldWho) news.who = who;
      if (this.said.length > 0) news.say = this.said;
    }
    this.said = [];
    const changed = all || Object.keys(news).length > 0 || Object.keys(set).length > 0;
    if (!changed && !atOnce && now - this.toldAt < WALK_ROUND_BEAT_MS) return;
    this.toldAt = now;
    this.toldWho = whoNow;
    const t = Math.round(play.secondsPlayed() * 1000) / 1000;
    const send = (more: Partial<News>) => { this.host.send(JSON.stringify({ r: this.id, n: this.number, t, ...more }), true); };
    if (!changed) {
      send({});
      return;
    }
    pieces(set).forEach((piece, i, { length }) => {
      this.number++;
      send({ ...(i === 0 ? news : {}), ...(all && i < length - 1 ? { more: 1 } : {}), ...(Object.keys(piece).length > 0 ? { set: piece } : {}) });
    });
  }

  private follow(from: string, news: News, now: number): void {
    const other = this.runs || from !== this.runner;
    if (this.runs) this.asks = [];
    this.runs = false;
    this.runner = from;
    this.heardAt = now;
    // What the one before may not have heard is said to this one.
    if (other) this.askedAt = -Infinity;
    if (!news.all && (other || (this.missed && !this.parts) || news.r !== this.id || news.n > this.number + 1)) {
      this.missed = true;
      this.parts = null;
      return;
    }
    if (!news.all && news.n <= this.number) {
      // Heard before, or nothing new but the time.
      if (news.n === this.number && !this.parts) this.play?.apply({ set: {}, gone: [] }, news.t);
      return;
    }
    const set: WalkGameState | null = news.set === undefined ? {} : readWalkState(news.set);
    if (!set) {
      this.missed = true;
      this.parts = null;
      return;
    }
    if (news.all) {
      this.parts = {};
      this.missed = true;
      this.began = news.began === 1 && news.r !== this.id;
      if (news.r !== this.id) this.play = null;
      this.id = news.r;
    }
    if (news.who) this.who(from, news.who);
    if (!this.parts) this.play?.apply({ set, gone: news.gone ?? [] }, news.t);
    else {
      Object.assign(this.parts, set);
      if (Object.keys(this.parts).length > WALK_STATE_MAX_ENTRIES) {
        this.parts = null;
        return;
      }
      if (!news.more) this.adopt(this.parts, news.t, now);
    }
    this.number = news.n;
    for (const said of news.say ?? []) this.heard.push(...this.effectOf(said));
    const mine = this.people.get(this.me);
    this.asks = this.asks.filter(([n]) => n > (mine?.heard ?? 0));
    if (mine?.out !== this.watching && !this.asks.some(([, what]) => what === "in" || what === "out")) this.did([++this.asked, this.watching ? "out" : "in", this.wants], now);
  }

  /** All of a round is here: show it from now on. */
  private adopt(state: WalkGameState, seconds: number, now: number): void {
    this.parts = null;
    this.missed = false;
    this.refresh = false;
    this.waitsSince = null;
    this.wholeAt = now;
    if (!this.play) {
      if (this.began) this.host.reset();
      this.play = this.host.fresh();
      this.heard = [];
    }
    this.play.restore(state, seconds);
    if (!this.asksForOne) return;
    this.asksForOne = false;
    if (!this.play.playing()) this.did([++this.asked, "again", ""], now);
  }

  private who(from: string, rows: NonNullable<News["who"]>): void {
    this.people.clear();
    this.left.clear();
    for (const [page, conn, is, heard, out] of rows) this.people.set(page, { conn: page === this.me ? "" : conn || from, seat: is, heard, out: out === 1, wants: is && walkRoleOf(is) });
  }

  private effectOf([text, seconds, role, ...more]: Said): WalkGameEffect[] {
    const only = more.length === 1 ? more[0] : more[3];
    const [x, y, z] = more.length > 1 ? more : [];
    const some = only === undefined ? {} : { gentle: only === 1 };
    const at = x !== undefined && y !== undefined && z !== undefined ? { at: { x, y, z } } : {};
    if (seconds > 0) return [{ type: "say", text: text.slice(0, WALK_SAY_MAX_CHARS), seconds, ...(role ? { role } : {}), ...at, ...some }];
    const sound = isRegistryIdShape(text) ? text : this.sounds.get(text);
    return sound === undefined ? [] : [{ type: "sound", sound, ...at, ...some }];
  }

  private markOf(sound: string): string {
    for (const [mark, one] of this.sounds) if (one === sound) return mark;
    return walkSoundMark(sound);
  }

  /** How long this page waits for the ones before it to go on. */
  private turn(): number {
    const guest = this.isGuest("");
    let before = 0;
    let passed = false;
    for (const [page, { conn }] of this.people) {
      if (page === this.me) passed = true;
      // Members go first, wherever they are in the list.
      else if (conn !== this.runner && !this.left.has(page) && (this.isGuest(conn) === guest ? !passed : guest)) before++;
    }
    return passed ? Math.min(LAST_TURN_MS, before * TURN_MS) : LAST_TURN_MS;
  }

  /** Nobody runs it now, so there is nobody to wait for. */
  private lost(now: number): void {
    this.heardAt = now - WALK_ROUND_LOST_MS;
  }

  private goOn(now: number): void {
    this.refresh = false;
    this.runs = true;
    this.runner = null;
    const mine = this.mine();
    for (const page of this.left) {
      const person = this.people.get(page);
      if (person) this.drop(page, person);
    }
    this.left.clear();
    // What this page asked for last is now its own to do.
    for (const act of this.asks) if (act[0] > mine.heard) this.carryOut(this.me, act);
    this.asks = [];
    this.wholeWanted = true;
    this.tell(now, true);
  }

  private did(act: Did, now: number): void {
    if (this.asks.length >= MAX_ASKS) this.asks.shift();
    this.asks.push(act);
    this.askAgain(now);
  }

  private askAgain(now: number): void {
    this.askedAt = now;
    this.ask({ me: this.me, did: this.asks });
  }

  private ask(ask: Ask): void {
    this.host.send(JSON.stringify(ask), false);
  }
}
